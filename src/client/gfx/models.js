// Real planes. For the planes that have one, a model an artist made
// (Sketchfab, CC BY 4.0 — see CREDITS) replaces the plane built in code:
// shrunk for phones (tools/prep-model.mjs), loaded once at start, turned to
// face the way the game's planes do (nose toward -z), centred and scaled to
// the plane's length. What the game needs on it — gun muzzles, wingtips,
// burner flames, a propeller that turns, landing gear only on the ground —
// is found on it or placed by the numbers below. A far copy, a few hundred
// triangles in flat colours, is what is drawn of it a few hundred metres off.
// Until its file arrives (or if it never does) a plane is built as before.
// A file is fetched only when its plane is first wanted (want()).
import { Box3, BufferAttribute, Color, Group, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { PAINTS } from '../../shared/planes.js';

/**
 * Per plane: its file (and `-far` copy), its length in metres, which way
 * its nose points in the file (`nose`, x and z; +z if not said), the parts
 * that are landing gear (and doors), the propeller, or a helicopter's rotor
 * (which turns about the upright), by name; and where its muzzles and
 * burners are, as fractions of the plane — x of the half span (+ right),
 * y of the half height (+ up), z of the half length (+ tail).
 * (`gear` "gear" parts were found by tools/prep-model.mjs: what reaches the ground.)
 */
const GEAR = /^gear(_\d+)?$/;
const JET = (y = -0.2, r = 0.42) => [[0, y, 0.98, r]];
export const MODELS = {
  b2: {
    // (the file's grey is lighter than the real thing: darkened, so it reads as stealth black)
    file: 'b2', len: 15, gear: /^(gear|door)/, shade: 0.5,
    guns: [[-0.06, -0.1, -0.7], [0.06, -0.1, -0.7]],
    // the four exhausts on top of the wing, ahead of the trailing edge
    flames: [[-0.2, 0.3, 0.3, 0.16], [0.2, 0.3, 0.3, 0.16]], flameColor: 0x8fe0ff, flameFlat: true,
    lift: [[-0.14, -0.6, 0.05], [0.14, -0.6, 0.05], [-0.36, -0.4, 0.3], [0.36, -0.4, 0.3]],
  },
  mustang: {
    file: 'mustang', len: 9.8, gear: /^back_wheels/, prop: /^(propeler|PROPELER)/i,
    guns: [[-0.45, -0.25, -0.43], [0.45, -0.25, -0.43]],
    flames: [],
  },
  sufa: {
    // (matte: its flat colours on smooth-shaded panels catch the hangar's spotlight wide)
    file: 'sufa', len: 14.5, gear: /^gear(_\d+)?$/, rough: 0.85, shade: 0.85,
    guns: [[-0.06, 0.1, -0.55], [0.06, 0.1, -0.55]],
    flames: [[0, 0.02, 0.98, 0.4]], flameColor: 0xffa040,
  },
  sparrow: { file: 'sparrow', len: 9.6, gear: GEAR, guns: [[-0.4, -0.2, -0.3], [0.4, -0.2, -0.3]], flames: [] },
  gull: { file: 'gull', len: 10.2, gear: /^$/, prop: /^Prop_Blade/, guns: [[-0.45, -0.2, -0.35], [0.45, -0.2, -0.35]], flames: [] },
  // the F-86 lies at a slant in its file
  hornet: { file: 'hornet', len: 10.7, nose: [-0.73, 0.68], gear: GEAR, guns: [[-0.08, -0.1, -0.75], [0.08, -0.1, -0.75]], flames: JET(-0.25, 0.4) },
  mystere: { file: 'mystere', len: 11.4, nose: [-1, 0], gear: GEAR, guns: [[-0.08, -0.2, -0.6], [0.08, -0.2, -0.6]], flames: JET(-0.15, 0.42) },
  shahak: { file: 'shahak', len: 13.8, gear: GEAR, guns: [[-0.1, -0.2, -0.45], [0.1, -0.2, -0.45]], flames: JET(-0.25, 0.42) },
  nesher: { file: 'nesher', len: 14.6, nose: [-1, 0], gear: GEAR, guns: [[-0.1, -0.2, -0.45], [0.1, -0.2, -0.45]], flames: JET(-0.15, 0.42) },
  viper: { file: 'viper', len: 13.8, gear: GEAR, guns: [[-0.1, -0.2, -0.45], [0.1, -0.2, -0.45]], flames: JET(-0.25, 0.42) },
  phantom: { file: 'phantom', len: 13.6, gear: GEAR, guns: [[-0.1, 0, -0.5], [0.1, 0, -0.5]], flames: JET(-0.1, 0.48) },
  bulldog: { file: 'bulldog', len: 14.3, nose: [1, 0], gear: GEAR, guns: [[-0.12, 0, -0.5], [0.12, 0, -0.5]], flames: [[-0.09, -0.2, 0.98, 0.4], [0.09, -0.2, 0.98, 0.4]] },
  ouragan: { file: 'ouragan', len: 9.6, gear: GEAR, guns: [[-0.08, -0.2, -0.75], [0.08, -0.2, -0.75]], flames: JET(-0.15, 0.4) },
  smystere: { file: 'smystere', len: 13.0, gear: GEAR, guns: [[-0.08, -0.2, -0.6], [0.08, -0.2, -0.6]], flames: JET(-0.1, 0.42) },
  skyhawk: { file: 'skyhawk', len: 10.4, gear: GEAR, guns: [[-0.12, -0.15, -0.35], [0.12, -0.15, -0.35]], flames: JET(-0.1, 0.38) },
  // the Apache: its wheels stay down (a helicopter's are fixed); its rotor (split out of the body
  // by tools/prep-model.mjs, ROTOR) turns about the upright
  alfasi: { file: 'alfasi', len: 13.3, nose: [1, 0], gear: /^$/, rotor: /^rotor(_\d+)?$/, guns: [[-0.25, -0.3, -0.3], [0.25, -0.3, -0.3]], flames: [] },
};

/** Who made what, as the licence asks: shown in the settings. */
export const CREDITS = [
  { plane: 'B-2', title: 'Northrop B-2 Spirit', author: 'Rhine_Lab_Muelsyse', url: 'https://sketchfab.com/3d-models/northrop-b-2-spirit-cb78a3b80e134f3db0ee83275c9f66c5' },
  { plane: 'מוסטנג', title: 'P-51 Mustang', author: 'UlissesVinicios', url: 'https://sketchfab.com/3d-models/p-51-mustang-36f0f3e71d2a4c18b479db1ae8f9e7a7' },
  { plane: 'סופה', title: 'Israeli F-16C Barak I', author: '42manako', url: 'https://sketchfab.com/3d-models/israeli-f-16c-barak-i-902ba68829a048ed8149fac6da72d14c' },
  { plane: 'סער', title: 'Spitfire Mk IXe', author: 'martinsifrar', url: 'https://sketchfab.com/3d-models/spitfire-mk-ixe-4bfb316cfc65457e9bc97346b3ccf591' },
  { plane: 'שחף', title: 'F4U-1A Corsair', author: 'PBC33', url: 'https://sketchfab.com/3d-models/f4u-1a-corsair-db935aad8a314805b973b5f8591261ef' },
  { plane: 'ברק', title: 'F86', author: 'manilov.ap', url: 'https://sketchfab.com/3d-models/f86-e1cd8975123a47599423e4da19a8910b' },
  { plane: 'מיסטר', title: 'Dassault MD-454 Mystere IV', author: 'helijah', url: 'https://sketchfab.com/3d-models/dassault-md-454-mystere-iv-20bfa124df9c4cee84c16e6efa2ddb82' },
  { plane: 'שחק', title: 'Dassault Mirage IIIE — 538 / 3-QH', author: 'mgg8', url: 'https://sketchfab.com/3d-models/dassault-mirage-iiie-538-3-qh-f3f1df902ae94101983774a288a7eaa1', license: 'CC0' },
  { plane: 'נשר', title: 'Dassault Mirage 5', author: 'helijah', url: 'https://sketchfab.com/3d-models/dassault-mirage-5-f0773e28da464309957c942543564305' },
  { plane: 'כפיר', title: 'Israeli Kfir C.10', author: '42manako', url: 'https://sketchfab.com/3d-models/israeli-kfir-c10-8ee09811858c47aba9b91882f62cc38e' },
  { plane: 'רעם', title: 'F-15 Model', author: 'AConnorB', url: 'https://sketchfab.com/3d-models/f-15-model-f945dc1fc12e4fd9a3c88a9676ff60a0' },
  { plane: 'אדיר', title: 'Lockheed Martin F35 Lightning II', author: 'andertan', url: 'https://sketchfab.com/3d-models/lockheed-martin-f35-lightning-ii-db911de503c74285a8d506951df786d6' },
  { plane: 'אורגן', title: "Isn'treal M.D.450B Ouragan (War Thunder)", author: 'KojfDiscord', url: 'https://sketchfab.com/3d-models/isntreal-md450b-ouragan-war-thunder-d5a642a7b853440d886b967fa5c42739' },
  { plane: 'סופר מיסטר', title: 'Super Mystere B2 (War Thunder)', author: 'KojfDiscord', url: 'https://sketchfab.com/3d-models/super-mystere-b2-war-thunder-dcfa8794c37e451dbe4894721374d0c4' },
  { plane: 'עיט', title: 'A-4E Skyhawk of IDF with Mk.84 bomb', author: 'Jeyhun1985', url: 'https://sketchfab.com/3d-models/a-4e-skyhawk-of-idf-with-mk84-bomb-9d339514e55349e5820111eb14c1af8b' },
  { plane: 'אלפסי', title: 'Boeing AH-64D Apache Combat Helicopter', author: 'Muhamad Mirza Arrafi', url: 'https://sketchfab.com/3d-models/boeing-ah-64d-apache-combat-helicopter-c3b58008c46b45048fdd7dd283a3c8c8' },
];

const ready = new Map(); // kind -> { near, far, box }

/**
 * The file's numbers are packed small (positions as short integers, scaled
 * by their node): unpacked to plain floats once, so the parts can be merged
 * and moved like any other.
 */
function unpack(root, shade = 1, rough = 0) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    // (files often come fully metal and glossy from their own maps: under the
    // hangar's lights and a bright sky that is a mirror, and a dark plane
    // reads white — painted metal instead, a satin finish, like the others)
    const m = o.material;
    if (m.isMeshStandardMaterial) {
      m.metalnessMap = null; m.roughnessMap = null;
      m.metalness = Math.min(m.metalness, 0.25); m.roughness = Math.max(0.5, Math.min(m.roughness, 0.7));
      m.envMapIntensity = 0.8; m.needsUpdate = true;
    }
    if (shade !== 1 && m.color) m.color.multiplyScalar(shade);
    if (rough && m.isMeshStandardMaterial) m.roughness = rough;
    const g = o.geometry;
    for (const [k, a] of Object.entries(g.attributes)) {
      if (a.array instanceof Float32Array && !a.normalized) continue;
      const n = a.count, s = a.itemSize, out = new Float32Array(n * s);
      for (let i = 0; i < n; i++) for (let j = 0; j < s; j++) out[i * s + j] = a.getComponent(i, j);
      g.setAttribute(k, new BufferAttribute(out, s));
    }
  });
}

/**
 * Turned nose toward -z, centred, scaled to length. Measured once on the
 * near copy (`fit`, without its gear) and the same placing used for the far.
 */
function fit(scene, M) {
  const [nx, nz] = M.nose || [0, 1];
  const turn = Math.PI - Math.atan2(nx, nz);
  const probe = new Group();
  probe.rotation.y = turn;
  probe.add(scene);
  probe.updateMatrixWorld(true);
  const box = new Box3();
  scene.traverse((o) => { if (o.isMesh && !M.gear.test(o.name)) box.expandByObject(o); });
  probe.remove(scene);
  return { turn, k: M.len / (box.max.z - box.min.z), c: box.getCenter(new Vector3()) };
}
function place(scene, { turn, k, c }) {
  const mid = new Group();
  mid.rotation.y = turn;
  mid.scale.setScalar(k);
  mid.position.copy(c).multiplyScalar(-k);
  mid.add(scene);
  const root = new Group();
  root.add(mid);
  root.updateMatrixWorld(true);
  return root;
}

/**
 * Each model is fetched only when it is wanted — its plane on the hangar's
 * table, or flying in the sky — so nobody downloads a plane they never
 * meet. `onLand(kind)` is told as each arrives, so what is already built
 * of that plane can be swapped for it.
 */
const pending = new Map();
let onLand = () => {};
export function onModel(fn) { onLand = fn; }
export function want(kind) {
  const M = MODELS[kind];
  if (!M) return Promise.resolve(false);
  if (ready.has(kind)) return Promise.resolve(true);
  if (pending.has(kind)) return pending.get(kind);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const get = (f) => loader.loadAsync(`./models/${f}.glb`).then((g) => (unpack(g.scene, M.shade, M.rough), g.scene));
  const p = (async () => {
    try {
      const [near, far] = await Promise.all([get(M.file), get(`${M.file}-far`)]);
      // its size without the gear down (that hangs below in the file)
      const f = fit(near, M);
      ready.set(kind, { near: place(near, f), far: place(far, f) });
      onLand(kind);
      return true;
    } catch { return false; /* no model: the plane built in code flies instead */ }
  })();
  pending.set(kind, p);
  return p;
}
export const hasModel = (kind) => ready.has(kind);

// painted copies of the materials, one set per plane and paint
const TINTS = new Map();
function tint(root, kind, paint) {
  const P = PAINTS[paint];
  if (!P?.top) return;
  const key = `${kind}:${paint}`;
  if (!TINTS.has(key)) TINTS.set(key, new Map());
  const cache = TINTS.get(key), top = new Color(P.top), white = new Color(1, 1, 1);
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (!cache.has(o.material)) {
      const m = o.material.clone();
      // a picture is tinted toward the paint; a flat colour mixed with it
      (m.map ? m.color.copy(white) : m.color).lerp(top, 0.62);
      cache.set(o.material, m);
    }
    o.material = cache.get(o.material);
  });
}

/**
 * The plane from its model, ready for buildPlane to finish (barrels, neon,
 * merging): its userData as the planes built in code have it. Null when the
 * plane has no model, or it has not arrived yet.
 */
export function modelPlane(kind, paint, { flame, lightFlame }) {
  const R = ready.get(kind), M = MODELS[kind];
  // not here yet: built in code this time, and fetched (it swaps in when it lands)
  if (!R) { if (M) want(kind); return null; }
  const g = R.near.clone(true), far = R.far.clone(true);
  if (paint && paint !== 'stock') tint(g, kind, paint), tint(far, kind, paint);
  // the plane's own measure, for the numbers above
  g.updateMatrixWorld(true);
  const gear = [], props = [], rotor = [], box = new Box3();
  g.traverse((o) => {
    if (!o.isMesh) return;
    if (M.gear.test(o.name)) gear.push(o);
    else if (M.prop?.test(o.name)) props.push(o);
    else if (M.rotor?.test(o.name)) rotor.push(o);
    else box.expandByObject(o);
  });
  const half = box.getSize(new Vector3()).multiplyScalar(0.5), mid = box.getCenter(new Vector3());
  const at = ([x, y, z]) => new Vector3(mid.x + x * half.x, mid.y + y * half.y, mid.z + z * half.z);
  // the gear is down only on the ground (the hangar shows it)
  for (const p of gear) p.visible = false;
  // the propeller: its parts on a hub that turns about the plane's axis
  const turn = [];
  if (props.length) {
    const pb = new Box3();
    for (const p of props) pb.expandByObject(p);
    const hub = new Group();
    hub.position.copy(pb.getCenter(new Vector3()));
    g.add(hub);
    hub.updateMatrixWorld(true);
    for (const p of props) hub.attach(p);
    turn.push(hub);
  }
  // a rotor: on a hub whose own axis stands upright, so it turns flat
  if (rotor.length) {
    const rb = new Box3();
    for (const p of rotor) rb.expandByObject(p);
    const hub = new Group();
    hub.position.copy(rb.getCenter(new Vector3()));
    hub.rotation.x = -Math.PI / 2;
    g.add(hub);
    hub.updateMatrixWorld(true);
    for (const p of rotor) hub.attach(p);
    turn.push(hub);
  }
  // the burners, and for a plane that hovers, the jets that hold it up
  const flames = (M.flames || []).map(([x, y, z, r]) => {
    const f = flame(...at([x, y, z]).toArray(), r, M.flameColor);
    if (M.flameFlat) f.scale.set(1.6, 0.3, 1.2);
    g.add(f);
    return f;
  });
  const lift = (M.lift || []).map((p) => {
    const j = lightFlame(...at(p).toArray());
    j.visible = false;
    g.add(j);
    return j;
  });
  // the wingtips: the points farthest out on each side
  const tips = [new Vector3(box.min.x + 0.15, mid.y, 0), new Vector3(box.max.x - 0.15, mid.y, 0)];
  const tipZ = [-Infinity, -Infinity];
  const V = new Vector3();
  g.traverse((o) => {
    if (!o.isMesh || gear.includes(o) || props.includes(o) || rotor.includes(o)) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      V.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      if (V.x < tips[0].x + 0.4 && V.z > tipZ[0]) tipZ[0] = V.z, tips[0].y = V.y;
      if (V.x > tips[1].x - 0.4 && V.z > tipZ[1]) tipZ[1] = V.z, tips[1].y = V.y;
    }
  });
  tips[0].z = Number.isFinite(tipZ[0]) ? tipZ[0] - 0.2 : 0; tips[1].z = Number.isFinite(tipZ[1]) ? tipZ[1] - 0.2 : 0;
  g.userData = {
    props: turn, flames, lift, guns: (M.guns || []).map(at), tips, missiles: [], len: M.len,
    ownGear: gear, farSource: far, noBarrels: true, realModel: kind,
  };
  return g;
}
