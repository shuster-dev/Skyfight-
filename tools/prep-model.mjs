// A plane model from Sketchfab (or anywhere), made ready for a phone: wire
// lines and spare UV sets out, duplicates merged, the mesh simplified to a
// triangle budget, textures down to WebP, the geometry meshopt-compressed
// (models.js unpacks it). With `far`: a far copy, no pictures (each surface
// its picture's average colour), a few hundred triangles, coarsely if it must.
//
// Its tools are not the game's, so they are installed only to run this:
//   npm i --no-save @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer sharp
//   node tools/prep-model.mjs in.glb out.glb <maxTriangles> [error] [join] [dropRegex] [far]
// Env:
//   STRIP_MAPS=1   the colour picture only (bump, shade, gloss maps out)
//   TEX=384        texture size (default 512)
//   REWELD=1       a sharp-edged model: normals out, welded, folded, smooth normals made again
//   GEAR_LOW=0.025 the parts that reach the ground named "gear" (split out of bigger parts)
//   DROP_GEAR=1    those left out (for a far copy)
//   PALETTE_K=28   flat colours gathered into that many (k-means in sRGB)
//   ROTOR=cx,cz,ymin,r  a helicopter's rotor split out of the body: the loose pieces above
//                  ymin within r of the mast (file's frame), as a part named "rotor"
//
// The ones in src/client/models were made so (near; far as noted):
//   STRIP_MAPS=1 GEAR_LOW=0.03 TEX=512 ... sparrow.glb 12000 0.01            far: 900, DROP_GEAR
//   STRIP_MAPS=1 TEX=512 ... gull.glb 8000 0.01                              far: 800
//   STRIP_MAPS=1 TEX=512 ... mustang.glb 12000 0.01                          far: 900 0.05 join '^(propeler|PROPELER|back_wheels)'
//   STRIP_MAPS=1 GEAR_LOW=0.025 TEX=256 ... hornet.glb / mystere.glb 12000 0.02
//   STRIP_MAPS=1 GEAR_LOW=0.025 TEX=512 ... viper.glb 14000 0.02 / bulldog.glb 20000 0.01
//   STRIP_MAPS=1 TEX=384 ROTOR=0.27,0,0.115,1.05 ... alfasi.glb 14000 0.02
//   STRIP_MAPS=1 REWELD=1 GEAR_LOW=0.025 TEX=384 ... skyhawk 14000, smystere 14000, ouragan 14000, shahak 16000, phantom 18000 (0.01 join)
//   STRIP_MAPS=1 REWELD=1 GEAR_LOW=0.025 TEX=256 ... nesher.glb 16000 0.01 join
//   STRIP_MAPS=1 REWELD=1 GEAR_LOW=0.025 PALETTE_K=28 ... sufa.glb 20000 0.01 join
//   ... b2.glb 24000;  far: b2.glb 1200 0.05 join '^(gear|door)' far
//   far for the rest: <name>.glb 1500 0.08 join '' far, with GEAR_LOW=0.025 DROP_GEAR=1 where they have gear
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, weld, simplify, textureCompress, reorder, quantize, flatten, join, getBounds, normals, metalRough } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [src, dst, budget = '30000', errArg = '0.004', joinArg = '', dropArg = '', farArg = ''] = process.argv.slice(2);
await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(src);
const root = doc.getRoot();

// an old-style material (specular-glossiness, which three.js no longer
// reads: the plane comes out white) turned into the usual kind first
if (root.listExtensionsUsed().some((e) => e.extensionName === 'KHR_materials_pbrSpecularGlossiness')) await doc.transform(metalRough());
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
      const ch = (i) => lin(st.channels[Math.min(i, st.channels.length - 1)].mean); // (a grey picture has one channel)
      m.setBaseColorFactor([f[0] * ch(0), f[1] * ch(1), f[2] * ch(2), f[3]]);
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
// a helicopter's main rotor, glued into the body in the file: the loose
// pieces above ymin and within r of the mast (cx, cz), in the file's frame,
// split out into a part of their own named "rotor" (the game turns it)
if (process.env.ROTOR) {
  const [cx, cz, ymin, rad] = process.env.ROTOR.split(',').map(Number);
  for (const n of [...root.listNodes()]) {
    if (!n.getMesh() || n.getName() === 'gear') continue;
    const W = n.getWorldMatrix();
    for (const p of n.getMesh().listPrimitives()) {
      const ix = p.getIndices(), pos = p.getAttribute('POSITION');
      if (!ix || !pos) continue;
      const I = ix.getArray(), nv = pos.getCount(), par = new Int32Array(nv).map((_, i) => i);
      const find = (a) => { while (par[a] !== a) a = par[a] = par[par[a]]; return a; };
      // (points at one place joined first: a picture's seams split a piece)
      const at = new Map(), v = [0, 0, 0];
      for (let i = 0; i < nv; i++) { pos.getElement(i, v); const k = v.map((x) => x.toFixed(4)).join(); if (at.has(k)) par[find(i)] = find(at.get(k)); else at.set(k, i); }
      for (let t = 0; t < I.length; t += 3) { const a = find(I[t]), b = find(I[t + 1]), c = find(I[t + 2]); par[b] = a; par[c] = a; }
      // a piece is rotor if every point of it is high and near the mast
      const out = new Set();
      for (let i = 0; i < nv; i++) {
        pos.getElement(i, v);
        const w = [0, 1, 2].map((r) => W[r] * v[0] + W[4 + r] * v[1] + W[8 + r] * v[2] + W[12 + r]);
        if (w[1] < ymin || Math.hypot(w[0] - cx, w[2] - cz) > rad) out.add(find(i));
      }
      const keep = [], spin = [];
      for (let t = 0; t < I.length; t += 3) (out.has(find(I[t])) ? keep : spin).push(I[t], I[t + 1], I[t + 2]);
      if (!spin.length) continue;
      ix.setArray(new Uint32Array(keep));
      const rp = p.clone().setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(spin)).setBuffer(ix.getBuffer()));
      root.listScenes()[0].addChild(doc.createNode('rotor').setMesh(doc.createMesh('rotor').addPrimitive(rp)).setMatrix(W));
    }
  }
}
// many flat colours: gathered into a few (k-means, in the eye's sRGB, so a
// hue stays itself), one finish, so the parts can merge into a few meshes
// a far copy flies with its wheels up
if (process.env.DROP_GEAR) { for (const n of root.listNodes()) if (n.getName() === 'gear') n.dispose(); await doc.transform(prune()); }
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
// a phone needs the colour picture only: the bump, shade and gloss maps are
// dropped (the game sets its own finish) — most of a file's weight
if (process.env.STRIP_MAPS) {
  for (const m of root.listMaterials()) {
    // (a glow drawn by its picture: without the picture, no glow — a full
    // white glow factor left behind would light the whole plane white)
    if (m.getEmissiveTexture()) m.setEmissiveFactor([0, 0, 0]);
    for (const k of ['setNormalTexture', 'setOcclusionTexture', 'setMetallicRoughnessTexture', 'setEmissiveTexture']) m[k](null);
  }
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) if (p.getAttribute('TANGENT')) p.setAttribute('TANGENT', null);
  await doc.transform(prune());
}
const before = tris();
// (a mesh stored without an index, every triangle its own three points, is
// given one first: weld and simplify work only on indexed meshes)
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
  if (p.getIndices()) continue;
  const n = p.getAttribute('POSITION').getCount();
  p.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(n).map((_, i) => i)).setBuffer(root.listBuffers()[0]));
}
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
// smooth normals made on the welded mesh, in place (the library's normals()
// splits every triangle apart first, tripling the points): each point's
// normal the area-weighted sum of its triangles'
if (REWELD) for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
  if (p.getAttribute('NORMAL')) continue;
  const pos = p.getAttribute('POSITION'), I = p.getIndices().getArray(), n = pos.getCount();
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), v = [0, 0, 0];
  for (let i = 0; i < n; i++) { pos.getElement(i, v); P[i * 3] = v[0]; P[i * 3 + 1] = v[1]; P[i * 3 + 2] = v[2]; }
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
  }
  for (let i = 0; i < n * 3; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  p.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(N).setBuffer(root.listBuffers()[0]));
}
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
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [Number(process.env.TEX || 512), Number(process.env.TEX || 512)], quality: 80 }),
  prune(), dedup(), reorder({ encoder: MeshoptEncoder }), quantize(),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
await io.write(dst, doc);
const nodes = root.listNodes().filter((n) => n.getMesh()).map((n) => n.getName());
console.log(JSON.stringify({ rotorNodes: root.listNodes().filter((n) => n.getName() === 'rotor').length, gearNodes: root.listNodes().filter((n) => n.getName() === 'gear').length, src: src.split('/').pop(), trianglesBefore: Math.round(before), trianglesAfter: Math.round(tris()), materials: root.listMaterials().length, textures: root.listTextures().length, meshNodes: nodes.length, names: nodes.slice(0, 40) }));
