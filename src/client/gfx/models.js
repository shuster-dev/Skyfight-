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
 * Per plane: its file (and `-far` copy), its length in metres, the parts
 * that are landing gear (and doors) or the propeller, by name; and where
 * its muzzles and burners are, as fractions of the plane — x of the half
 * span (+ right), y of the half height (+ up), z of the half length (+ tail).
 */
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
};

/** Who made what, as the licence asks: shown in the settings. */
export const CREDITS = [
  { plane: 'B-2', title: 'Northrop B-2 Spirit', author: 'Rhine_Lab_Muelsyse', url: 'https://sketchfab.com/3d-models/northrop-b-2-spirit-cb78a3b80e134f3db0ee83275c9f66c5' },
  { plane: 'מוסטנג', title: 'P-51 Mustang', author: 'UlissesVinicios', url: 'https://sketchfab.com/3d-models/p-51-mustang-36f0f3e71d2a4c18b479db1ae8f9e7a7' },
  { plane: 'סופה', title: 'Israeli F-16C Barak I', author: '42manako', url: 'https://sketchfab.com/3d-models/israeli-f-16c-barak-i-902ba68829a048ed8149fac6da72d14c' },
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

/** Centred, nose toward -z, scaled to length: the box (in the file's units) to place by. */
function place(scene, box, len) {
  const c = box.getCenter(new Vector3()), k = len / (box.max.z - box.min.z);
  const mid = new Group();
  mid.rotation.y = Math.PI; // the files face +z
  mid.scale.setScalar(k);
  scene.position.sub(c);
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
      near.updateMatrixWorld(true);
      const box = new Box3();
      near.traverse((o) => { if (o.isMesh && !M.gear.test(o.name)) box.expandByObject(o); });
      ready.set(kind, { near: place(near, box, M.len), far: place(far, box, M.len) });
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
  const gear = [], props = [], box = new Box3();
  g.traverse((o) => {
    if (!o.isMesh) return;
    if (M.gear.test(o.name)) gear.push(o);
    else if (M.prop?.test(o.name)) props.push(o);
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
    if (!o.isMesh || gear.includes(o) || props.includes(o)) return;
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
    ownGear: gear, farSource: far, noBarrels: true, model: kind,
  };
  return g;
}
