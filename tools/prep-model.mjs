// A plane model from Sketchfab (or anywhere), made ready for a phone: wire
// lines and spare UV sets out, duplicates merged, the mesh simplified to a
// triangle budget, textures down to 512 px WebP, the geometry
// meshopt-compressed (models.js unpacks it). With `far`: a far copy, no
// pictures (each surface its picture's average colour), a few hundred
// triangles, coarsely if it must.
//
// Its tools are not the game's, so they are installed only to run this:
//   npm i --no-save @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer sharp
//   node tools/prep-model.mjs in.glb out.glb <maxTriangles> [error] [join] [dropRegex] [far]
// Env: GEAR_LOW=0.025 names the parts reaching the ground "gear" (split from
// a bigger part if they are loose pieces in it); PALETTE_K=28 gathers flat
// colours into that many (k-means in sRGB, hues kept); PALETTE=0.015 rounds
// them instead; REWELD=1 drops normals so a sharp-edged model can fold,
// then makes smooth ones.
//
// The ones in src/client/models were made so:
//   node tools/prep-model.mjs b2.glb b2.glb 24000
//   node tools/prep-model.mjs b2.glb b2-far.glb 1200 0.05 join '^(gear|door)' far
//   node tools/prep-model.mjs mustang.glb mustang.glb 12000
//   node tools/prep-model.mjs mustang.glb mustang-far.glb 900 0.05 join '^(propeler|PROPELER|back_wheels)' far
//   REWELD=1 GEAR_LOW=0.025 PALETTE_K=28 node tools/prep-model.mjs sufa.glb sufa.glb 26000 0.01 join
//   node tools/prep-model.mjs sufa.glb sufa-far.glb 2500 0.12 join '^(Material2_21|Material3_20|Material3_21)$' far
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, weld, simplify, textureCompress, reorder, quantize, flatten, join, getBounds, normals } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [src, dst, budget = '30000', errArg = '0.004', joinArg = '', dropArg = '', farArg = ''] = process.argv.slice(2);
await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(src);
const root = doc.getRoot();

const tris = () => root.listMeshes().reduce((n, m) => n + m.listPrimitives().reduce((k, p) => k + (p.getMode() === 4 ? (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3 : 0), 0), 0);
// lines and points are a modelling program's wireframe, not the plane
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
  if (p.getMode() !== 4) { m.removePrimitive(p); p.dispose(); continue; }
  for (const s of p.listSemantics()) if (/^TEXCOORD_[1-9]|^COLOR_[1-9]/.test(s)) p.setAttribute(s, null);
}
// parts left out altogether (a far copy needs no landing gear)
if (dropArg) { const re = new RegExp(dropArg); for (const n of root.listNodes()) if (n.getMesh() && re.test(n.getName())) n.dispose(); }
// far: no pictures — each surface the average colour of its picture, so it weighs nothing
if (farArg === 'far') {
  for (const m of root.listMaterials()) {
    const t = m.getBaseColorTexture();
    if (t) {
      const st = await sharp(Buffer.from(t.getImage())).stats();
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      const f = m.getBaseColorFactor();
      m.setBaseColorFactor([f[0] * lin(st.channels[0].mean), f[1] * lin(st.channels[1].mean), f[2] * lin(st.channels[2].mean), f[3]]);
    }
    for (const k of ['setBaseColorTexture', 'setNormalTexture', 'setOcclusionTexture', 'setMetallicRoughnessTexture', 'setEmissiveTexture']) m[k](null);
  }
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) for (const s of p.listSemantics()) if (/^(TEXCOORD|TANGENT)/.test(s)) p.setAttribute(s, null);
}
// landing gear known by where it is: the parts that reach down to the
// ground. Named "gear" and given materials of their own, so no merging
// takes them into the body (the game hides them in flight)
if (process.env.GEAR_LOW) {
  const all = getBounds(root.listScenes()[0]), h = all.max[1] - all.min[1], lim = all.min[1] + h * Number(process.env.GEAR_LOW);
  for (const n of [...root.listNodes()]) {
    if (!n.getMesh() || getBounds(n).min[1] > lim) continue;
    // a whole part low down is gear; a part with a wheel in it among other
    // pieces is split: the loose pieces that reach the ground go to the gear
    const whole = getBounds(n).max[1] < all.min[1] + h * 0.45;
    if (whole) {
      n.setName('gear');
      for (const p of n.getMesh().listPrimitives()) p.setMaterial(p.getMaterial().clone().setName('gear'));
      continue;
    }
    const W = n.getWorldMatrix();
    for (const p of n.getMesh().listPrimitives()) {
      const ix = p.getIndices(), pos = p.getAttribute('POSITION');
      if (!ix || !pos) continue;
      const I = ix.getArray(), nv = pos.getCount(), par = new Int32Array(nv).map((_, i) => i);
      const find = (a) => { while (par[a] !== a) a = par[a] = par[par[a]]; return a; };
      for (let t = 0; t < I.length; t += 3) { const a = find(I[t]), b = find(I[t + 1]), c = find(I[t + 2]); par[b] = a; par[c] = a; }
      // each piece's lowest point, in the scene's frame
      const low = new Map(), v = [0, 0, 0];
      for (let i = 0; i < nv; i++) {
        pos.getElement(i, v);
        const y = W[1] * v[0] + W[5] * v[1] + W[9] * v[2] + W[13], r = find(i);
        low.set(r, Math.min(low.get(r) ?? Infinity, y));
      }
      const keep = [], drop = [];
      for (let t = 0; t < I.length; t += 3) (low.get(find(I[t])) < lim ? drop : keep).push(I[t], I[t + 1], I[t + 2]);
      if (!drop.length) continue;
      ix.setArray(new Uint32Array(keep));
      const gp = p.clone().setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(drop)).setBuffer(ix.getBuffer()));
      gp.setMaterial(p.getMaterial().clone().setName('gear'));
      const gn = doc.createNode('gear').setMesh(doc.createMesh('gear').addPrimitive(gp)).setMatrix(W);
      root.listScenes()[0].addChild(gn);
    }
  }
}
// many flat colours: gathered into a few (k-means, in the eye's sRGB, so a
// hue stays itself), one finish, so the parts can merge into a few meshes
if (process.env.PALETTE_K) {
  const K = Number(process.env.PALETTE_K);
  const enc = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055), dec = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const mats = root.listMaterials().filter((m) => m.getName() !== 'gear' && !m.getBaseColorTexture());
  const pts = mats.map((m) => m.getBaseColorFactor().slice(0, 3).map(enc));
  // seeds spread over the colours (farthest-first), then a few rounds
  const C = [pts[0]];
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  while (C.length < Math.min(K, pts.length)) C.push(pts.reduce((best, p) => (Math.min(...C.map((c) => d2(p, c))) > Math.min(...C.map((c) => d2(best, c))) ? p : best)));
  let lab = [];
  for (let it = 0; it < 12; it++) {
    lab = pts.map((p) => C.reduce((bi, c, i) => (d2(p, c) < d2(p, C[bi]) ? i : bi), 0));
    C.forEach((c, i) => { const g = pts.filter((_, j) => lab[j] === i); if (g.length) C[i] = [0, 1, 2].map((k) => g.reduce((a, p) => a + p[k], 0) / g.length); });
  }
  mats.forEach((m, j) => {
    for (const e of m.listExtensions()) m.setExtension(e.extensionName, null);
    const a = m.getBaseColorFactor()[3];
    m.setBaseColorFactor([...C[lab[j]].map(dec), a]).setRoughnessFactor(0.6).setMetallicFactor(0).setName('');
  });
  await doc.transform(dedup({ propertyTypes: ['Material'] }));
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
    const mt = p.getMaterial();
    if (mt && !mt.getBaseColorTexture() && !mt.getNormalTexture()) for (const s of p.listSemantics()) if (/^(TEXCOORD|TANGENT)/.test(s)) p.setAttribute(s, null);
  }
}
// many flat colours that are nearly the same: one colour each, one finish,
// so the parts can merge into a few meshes
if (process.env.PALETTE) {
  const step = Number(process.env.PALETTE);
  for (const m of root.listMaterials()) {
    if (m.getName() === 'gear') continue;
    for (const e of m.listExtensions()) m.setExtension(e.extensionName, null);
    if (!m.getBaseColorTexture()) m.setBaseColorFactor(m.getBaseColorFactor().map((v, i) => (i < 3 ? Math.round(v / step) * step : v)));
    m.setRoughnessFactor(0.6).setMetallicFactor(0).setName('');
  }
  await doc.transform(dedup({ propertyTypes: ['Material'] }));
  // (a part with no picture needs no picture coordinates: then like parts can join)
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
    const mt = p.getMaterial();
    if (mt && !mt.getBaseColorTexture() && !mt.getNormalTexture()) for (const s of p.listSemantics()) if (/^(TEXCOORD|TANGENT)/.test(s)) p.setAttribute(s, null);
  }
}
const before = tris();
await doc.transform(prune(), dedup(), weld());
const ratio = Math.min(1, Number(budget) / tris());
// (a model of many loose pieces sharing a few colours: one mesh per colour)
if (joinArg === 'join') {
  // (only the gear keeps a name: join leaves named nodes alone)
  for (const n of root.listNodes()) if (n.getName() !== 'gear') n.setName('');
  await doc.transform(flatten(), join({ keepNamed: true }), weld());
}
// a model drawn with every edge sharp has each triangle's corners apart (a
// normal each), and nothing can be folded: the normals out, the corners
// welded by place, folded, and smooth normals made again
const REWELD = !!process.env.REWELD;
if (REWELD && ratio < 1) {
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) if (!p.getMaterial()?.getNormalTexture()) p.setAttribute('NORMAL', null);
  await doc.transform(weld());
}
if (ratio < 1) await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: Math.min(1, Number(budget) / tris()), error: Number(errArg), lockBorder: false }));
if (REWELD) await doc.transform(normals({ overwrite: false }));
// still over budget (a model of many small loose pieces will not fold up):
// for the far copy, the coarse way — points that are near become one
if (farArg === 'far' && tris() > Number(budget)) {
  const k = Number(budget) / tris();
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
    const ix = p.getIndices(), pos = p.getAttribute('POSITION');
    if (!ix || !pos) continue;
    const idx = Uint32Array.from(ix.getArray()), P = Float32Array.from(pos.getArray());
    const want = Math.min(idx.length, Math.max(12, Math.floor(idx.length / 3 * k) * 3));
    const [out] = MeshoptSimplifier.simplifySloppy(idx, P, 3, null, want, 0.05);
    if (out.length) ix.setArray(Uint32Array.from(out)); else { m.removePrimitive(p); p.dispose(); }
  }
  await doc.transform(prune());
}
await doc.transform(
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [512, 512], quality: 82 }),
  prune(), dedup(), reorder({ encoder: MeshoptEncoder }), quantize(),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
await io.write(dst, doc);
const nodes = root.listNodes().filter((n) => n.getMesh()).map((n) => n.getName());
console.log(JSON.stringify({ gearNodes: root.listNodes().filter((n) => n.getName() === 'gear').length, src: src.split('/').pop(), trianglesBefore: Math.round(before), trianglesAfter: Math.round(tris()), materials: root.listMaterials().length, textures: root.listTextures().length, meshNodes: nodes.length, names: nodes.slice(0, 40) }));
