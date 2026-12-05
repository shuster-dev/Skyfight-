// The planes, modelled from real shapes: fuselages lofted through
// cross-sections (round on the piston fighter, boxy on the heavy twin, chined
// on the stealth), wings and fins with a true airfoil, bubble canopies that
// catch the sky, and paint drawn on canvas — camouflage, panel lines, the
// squadron insignia and a number on the tail.
//
// Every model faces -z with y up and x to the right.
// userData: props (spin), flames (scale with the burner), guns (muzzles, for
// tracers and flashes), tips (wingtips, for vapour), missiles (meshes under
// the wings, shown one per missile ready, of the model carried), barrels (the
// carried gun's muzzles), load ({ missile, gun }).
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, ConeGeometry, CylinderGeometry, Group, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, SphereGeometry, SRGBColorSpace, Vector3, BoxGeometry, TorusGeometry, Color, PlaneGeometry, MeshPhysicalMaterial, EdgesGeometry, InstancedMesh, Matrix4, Quaternion,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { bakeInPlace } from './bake.js';
import { modelPlane } from './models.js';
import { PAINTS, PLANES } from '../../shared/planes.js';
import { buildMissile } from './arms.js';

// ---- shapes -------------------------------------------------------------------

/**
 * A body lofted through cross-sections, nose (-z) to tail (+z). Each station
 * is { z, w, h, y = 0, p = 2 }: width, height, centre height, and the
 * squareness of the section (2 an ellipse, higher boxier). UVs: u round the
 * section from the belly (0) up the right side to the spine (0.5); v along.
 */
function loft(stations, R = 20) {
  const pos = [], uv = [], idx = [];
  const z0 = stations[0].z, z1 = stations[stations.length - 1].z;
  for (const s of stations) {
    const p = s.p || 2;
    for (let i = 0; i <= R; i++) {
      const th = (i / R) * Math.PI * 2;
      const sn = Math.sin(th), cs = Math.cos(th);
      const x = (s.w / 2) * Math.sign(sn) * Math.abs(sn) ** (2 / p);
      const y = (s.y || 0) - (s.h / 2) * Math.sign(cs) * Math.abs(cs) ** (2 / p);
      pos.push(x, y, s.z);
      uv.push(i / R, (s.z - z0) / (z1 - z0));
    }
  }
  const row = R + 1;
  for (let k = 0; k < stations.length - 1; k++) {
    for (let i = 0; i < R; i++) {
      const a = k * row + i, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  // close the tail
  const last = (stations.length - 1) * row, centre = pos.length / 3, t = stations[stations.length - 1];
  pos.push(0, t.y || 0, t.z); uv.push(0.5, 1);
  for (let i = 0; i < R; i++) idx.push(last + i + 1, last + i, centre);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// a symmetric airfoil (NACA 00xx), as chord stations from the leading edge
const FOIL = [0, 0.02, 0.06, 0.12, 0.22, 0.34, 0.48, 0.62, 0.76, 0.88, 1];
const thickAt = (x) => 5 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);

/**
 * A lifting surface: `at(t, xc, side)` places the point at span fraction t
 * (0 root, 1 tip), chord fraction xc and side (+1 upper, -1 lower), given the
 * airfoil half-thickness `yt` in chords. UV: u = t, v = xc on the top half
 * (0..0.5) and the bottom half (0.5..1), so paint can tell them apart.
 */
function surface(n, at, mirror = false) {
  const pos = [], uv = [], idx = [];
  const ring = [];
  for (let j = FOIL.length - 1; j >= 0; j--) ring.push([FOIL[j], 1]);
  for (let j = 1; j < FOIL.length; j++) ring.push([FOIL[j], -1]);
  const R = ring.length;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    for (const [xc, side] of ring) {
      const [x, y, z] = at(t, xc, side * thickAt(xc));
      pos.push(mirror ? -x : x, y, z);
      uv.push(t, side > 0 ? xc * 0.5 : 0.5 + xc * 0.5);
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < R - 1; j++) {
    const a = i * R + j, b = a + 1, c = a + R, d = c + 1;
    if (mirror) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
  }
  // cap the tip
  const tip = n * R, centre = pos.length / 3;
  const [cx, cy, cz] = at(1, 0.4, 0);
  pos.push(mirror ? -cx : cx, cy, cz); uv.push(1, 0.2);
  for (let j = 0; j < R - 1; j++) mirror ? idx.push(tip + j, tip + j + 1, centre) : idx.push(tip + j + 1, tip + j, centre);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A pair of wings (or tailplanes). Chord and leading edge as functions of t. */
function wings({ x0, span, chord, le, y0 = 0, dihedral = 0, thick = 0.12, n = 6 }) {
  const at = (t, xc, yt) => [x0 + t * span, y0 + t * span * Math.tan(dihedral) + yt * chord(t) * thick, le(t) + xc * chord(t)];
  return [surface(n, at), surface(n, at, true)];
}

/** A fin standing up from (x0, y0), canted outward by `cant`. */
function fin({ x0 = 0, y0, height, chord, le, thick = 0.09, cant = 0, n = 4 }) {
  const at = (t, xc, yt) => {
    const h = t * height;
    return [x0 + yt * chord(t) * thick + Math.sin(cant) * h, y0 + Math.cos(cant) * h, le(t) + xc * chord(t)];
  };
  return surface(n, at);
}

// ---- paint --------------------------------------------------------------------

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

/** The squadron insignia: a ring, a disc, a chevron. Low-vis on the modern ones. */
function roundel(g, x, y, r, low) {
  g.save();
  g.translate(x, y);
  g.fillStyle = low ? '#6d747c' : '#f4f4f0'; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = low ? '#555b62' : '#1c3f8a'; g.beginPath(); g.arc(0, 0, r * 0.78, 0, Math.PI * 2); g.fill();
  g.fillStyle = low ? '#7a828b' : '#2fd3bd';
  g.beginPath(); g.moveTo(-r * 0.5, -r * 0.05); g.lineTo(0, -r * 0.5); g.lineTo(r * 0.5, -r * 0.05); g.lineTo(r * 0.5, r * 0.25); g.lineTo(0, -r * 0.2); g.lineTo(-r * 0.5, r * 0.25); g.closePath(); g.fill();
  g.restore();
}

/** Blotches of camouflage: soft-edged shapes in the given colours. */
function camo(g, W, H, colors, seed, scale = 1, y0 = 0, y1 = H) {
  const r = rng(seed);
  for (const col of colors) {
    g.fillStyle = col;
    for (let i = 0; i < 26 * scale; i++) {
      const x = r() * W, y = y0 + r() * (y1 - y0), rx = (20 + r() * 50) / scale, ry = (10 + r() * 26) / scale;
      g.beginPath();
      // a lumpy blob: an ellipse with a wobbling edge
      for (let a = 0; a <= 12; a++) {
        const t = (a / 12) * Math.PI * 2, k = 0.75 + r() * 0.5;
        const px = x + Math.cos(t) * rx * k, py = y + Math.sin(t) * ry * k;
        a ? g.lineTo(px, py) : g.moveTo(px, py);
      }
      g.closePath(); g.fill();
    }
  }
}

/** Panel lines and rivets: the plane is built of plates, not cast in one piece. */
function panels(g, W, H, seed, alpha = 0.22, dense = 1) {
  const r = rng(seed);
  g.strokeStyle = `rgba(20,22,26,${alpha})`;
  g.lineWidth = 1.2;
  for (let i = 0; i < 18 * dense; i++) { const y = r() * H; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y + (r() - 0.5) * 6); g.stroke(); }
  for (let i = 0; i < 26 * dense; i++) { const x = r() * W, y = r() * H, l = 30 + r() * 90; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + l); g.stroke(); }
  g.fillStyle = `rgba(20,22,26,${alpha * 0.6})`;
  for (let i = 0; i < 500 * dense; i++) g.fillRect(r() * W, r() * H, 1.2, 1.2);
}

// v runs down the canvas as drawn (nose at the top, upper surfaces on the top half)
const tex = (cv) => { const t = new CanvasTexture(cv); t.colorSpace = SRGBColorSpace; t.anisotropy = 4; t.flipY = false; return t; };
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; };

/**
 * The paint schemes. Body: x is u (round the section, belly at the edges and
 * spine in the middle), y is v (nose at the top). Wing: x is span (root at
 * 0), top half the upper surface, bottom half the lower.
 */
const SCHEMES = {
  // the strongest in the game: a deep sweep of cyan to violet to magenta, a white belly, the flag on both tails
  shuster: { top: '#3a3fd6', grad: ['#00e1ff', '#5b4bff', '#ff2fa8'], blot: [], under: '#eef1f6', metal: 0.55, rough: 0.22, band: '#ffd25e', low: false, num: '1', ace: '#ff4fd8', hi: true },
  // the B-2: smooth stealth grey all over, low-vis markings
  b2: { top: '#3c4047', blot: [], under: '#353940', metal: 0.3, rough: 0.48, low: true, num: '', ace: '#7fd0ff' },
  // the king's attack helicopter: dark olive, a gold band, the flag on both flanks
  alfasi: { top: '#3f4a2c', blot: ['#343d24', '#4a5634'], under: '#4b5636', metal: 0.25, rough: 0.55, band: '#e8c04a', low: false, num: '1', ace: '#f2c230' },
  // olive drab over neutral grey, yellow nose band — late war
  sparrow: { top: '#4d5730', blot: ['#3d4526', '#5b6438'], under: '#9fa197', metal: 0.15, rough: 0.6, nose: '#e2b52c', low: false, num: '17' },
  // the Mustang: bare metal, an olive glare panel, a blue-and-white rudder band
  mustang: { top: '#bfc4ca', blot: [], under: '#b4b9bf', metal: 0.62, rough: 0.3, nose: '#2f5fb3', band: '#2f5fb3', glare: true, low: false, num: '41' },
  // the Ouragan: silver, with the black-and-yellow Suez stripes
  ouragan: { top: '#b7bcc2', blot: [], under: '#adb2b8', metal: 0.55, rough: 0.34, band: '#e5bd2b', low: false, num: '05' },
  // the Mystère: desert camouflage of 1967, light blue under
  mystere: { top: '#b39566', blot: ['#6c6b45', '#7f5e3c'], under: '#9fb5c6', metal: 0.18, rough: 0.55, low: false, num: '61' },
  // the Super Mystère: three-tone desert, a red nose
  smystere: { top: '#b49c6c', blot: ['#5e6a49', '#8a6b47'], under: '#a2b6c6', metal: 0.18, rough: 0.55, nose: '#c4262e', low: false, num: '17' },
  // the Nesher: sand, brown and green, the yellow-and-black triangles
  nesher: { top: '#c3a26c', blot: ['#7d6a46', '#5f6b4a'], under: '#a8bac7', metal: 0.2, rough: 0.5, band: '#f2c230', low: false, num: '510' },
  // bare polished aluminium, black glare panel, a yellow band
  hornet: { top: '#c4c8cd', blot: [], under: '#b9bdc2', metal: 0.6, rough: 0.32, band: '#e5bd2b', glare: true, low: false, num: '43' },
  // two greys in splinters, low-vis markings
  bulldog: { top: '#8794a1', blot: ['#6e7a87', '#7d8995'], under: '#a6b0ba', metal: 0.2, rough: 0.55, low: true, num: '688', splinter: true },
  // desert: sand, brown and green over light blue
  viper: { top: '#c3a26c', blot: ['#8a683d', '#6f7350'], under: '#a8bac7', metal: 0.15, rough: 0.6, low: false, num: '874' },
  // dark sea blue, gloss: the gull-winged naval fighter
  gull: { top: '#2b3f5c', blot: [], under: '#33496a', metal: 0.3, rough: 0.35, nose: '#e8e6dc', low: false, num: '22' },
  // the Six-Day War delta: sand and two browns, the yellow-and-black ID triangles
  shahak: { top: '#c9a66b', blot: ['#8e6a3e', '#6e5636'], under: '#9fb4c4', metal: 0.25, rough: 0.4, band: '#f2c230', low: false, num: '159', ace: '#f2c230' },
  // the little attack jet: two-tone desert, a long refuelling probe
  skyhawk: { top: '#b89a63', blot: ['#7a6440', '#8c8a5e'], under: '#a9bccb', metal: 0.15, rough: 0.6, low: false, num: '311' },
  // the F-16I: two greys, glossy, the squadron's red tail flash
  sufa: { top: '#7d8894', blot: ['#66717d'], under: '#b3bcc5', metal: 0.35, rough: 0.32, band: '#c4262e', low: true, num: '493', ace: '#c4262e' },
  // the Lavi: light grey with a blue spine, the plane that almost was
  lavi: { top: '#a9b3bd', blot: ['#8f9aa5'], under: '#c5ccd3', metal: 0.3, rough: 0.4, band: '#2f6fd1', low: false, num: 'B-01' },
  // radar-absorbent dark grey with darker saw-toothed panel edges
  phantom: { top: '#62686f', blot: [], under: '#5c6268', metal: 0.25, rough: 0.5, low: true, num: '901', stealth: true },
};

/** A canvas for a paint: twice as fine for a plane that asks for it (S.hi), drawn on the same 512 grid. */
function paintCanvas(S, n) {
  const k = S.hi ? 4 : 1, [c, g] = canvas(n * k, n * k);
  g.scale(k, k);
  return [c, g];
}
/** The top colour: flat, or a sweep across it (S.grad). */
function topFill(S, g, x0, y0, x1, y1) {
  if (!S.grad) return S.top;
  const gr = g.createLinearGradient(x0, y0, x1, y1);
  S.grad.forEach((col, i) => gr.addColorStop(i / (S.grad.length - 1), col));
  return gr;
}

function paintBody(S) {
  const [c, g] = paintCanvas(S, 512), W = 512, H = 512;
  g.fillStyle = S.under; g.fillRect(0, 0, W, H);
  // the upper half of the section: u from 0.25 to 0.75
  const t0 = W * 0.22, t1 = W * 0.78;
  g.fillStyle = topFill(S, g, 0, 0, 0, H); g.fillRect(t0, 0, t1 - t0, H);
  if (S.blot.length) {
    g.save(); g.beginPath(); g.rect(t0, 0, t1 - t0, H); g.clip();
    S.splinter ? splinters(g, t0, t1, H, S.blot, 7) : camo(g, W, H, S.blot, 7, 1.4);
    g.restore();
  }
  if (S.stealth) sawtooth(g, W, H);
  panels(g, W, H, 3, S.low ? 0.25 : 0.2);
  if (S.nose) { g.fillStyle = S.nose; g.fillRect(0, 0, W, H * 0.07); }
  if (S.band) { g.fillStyle = '#1a1a1a'; g.fillRect(0, H * 0.555, W, H * 0.07); g.fillStyle = S.band; g.fillRect(0, H * 0.565, W, H * 0.05); }
  if (S.glare) { g.fillStyle = '#1b1d20'; g.fillRect(W * 0.42, 0, W * 0.16, H * 0.24); }
  // the insignia on both flanks, and a number
  roundel(g, W * 0.25, H * 0.66, 34, S.low);
  roundel(g, W * 0.75, H * 0.66, 34, S.low);
  return tex(c);
}

function paintWing(S) {
  const [c, g] = paintCanvas(S, 512), W = 512, H = 512;
  g.fillStyle = topFill(S, g, 0, 0, W, 0); g.fillRect(0, 0, W, H / 2);
  g.fillStyle = S.under; g.fillRect(0, H / 2, W, H / 2);
  if (S.blot.length) {
    g.save(); g.beginPath(); g.rect(0, 0, W, H / 2); g.clip();
    S.splinter ? splinters(g, 0, W, H / 2, S.blot, 11) : camo(g, W, H / 2, S.blot, 11, 1);
    g.restore();
  }
  if (S.stealth) sawtooth(g, W, H / 2);
  panels(g, W, H, 9, 0.18, 0.8);
  // insignia on the outer wing, above and below; on the tip, a coloured band
  roundel(g, W * 0.7, H * 0.25, 46, S.low);
  roundel(g, W * 0.7, H * 0.75, 46, S.low);
  if (S.nose) { g.fillStyle = S.nose; g.fillRect(W * 0.94, 0, W * 0.06, H); }
  return tex(c);
}

function paintFin(S) {
  const [c, g] = paintCanvas(S, 256), W = 256, H = 256;
  g.fillStyle = topFill(S, g, 0, 0, W, H); g.fillRect(0, 0, W, H);
  if (S.blot.length) S.splinter ? splinters(g, 0, W, H, S.blot, 5) : camo(g, W, H, S.blot, 5, 2);
  if (S.band) { g.fillStyle = S.band; g.fillRect(W * 0.7, 0, W * 0.12, H); }
  panels(g, W, H, 13, 0.2, 0.4);
  // the tail number on both sides (each side is one half of the chord, v)
  for (const [y, flip] of [[H * 0.3, 1], [H * 0.7, -1]]) {
    g.save();
    g.translate(W * 0.36, y);
    g.rotate(Math.PI / 2 * flip);
    g.scale(-1, 1); // the fin's chord runs against the canvas: unmirror
    g.fillStyle = S.low ? '#3f454c' : '#16181b';
    g.font = 'bold 40px Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(S.num, 0, 0);
    g.restore();
  }
  return tex(c);
}

function splinters(g, x0, x1, H, colors, seed) {
  const r = rng(seed);
  for (const col of colors) {
    g.fillStyle = col;
    for (let i = 0; i < 9; i++) {
      const x = x0 + r() * (x1 - x0), y = r() * H;
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 4; k++) g.lineTo(x + (r() - 0.3) * 160, y + (r() - 0.3) * 120);
      g.closePath(); g.fill();
    }
  }
}

function sawtooth(g, W, H) {
  g.strokeStyle = 'rgba(30,33,37,0.65)';
  g.lineWidth = 3;
  for (let k = 0; k < 6; k++) {
    const y = 40 + k * (H - 80) / 5;
    g.beginPath();
    for (let x = 0; x <= W; x += 24) g.lineTo(x, y + ((x / 24) % 2 ? 10 : -10));
    g.stroke();
  }
}

// ---- parts ----------------------------------------------------------------------

const GLASS = () => new MeshStandardMaterial({ color: 0x1a2a3a, roughness: 0.04, metalness: 0.95, transparent: true, opacity: 0.88 });
const DARK = () => new MeshStandardMaterial({ color: 0x24272c, roughness: 0.6, metalness: 0.4 });
const STEEL = () => new MeshStandardMaterial({ color: 0x5d6168, roughness: 0.35, metalness: 0.9 });

function canopy(z, y, len, w, h, framed) {
  const g = new Group();
  const m = new Mesh(new SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), GLASS());
  m.scale.set(w, h, len);
  m.position.set(0, y, z);
  g.add(m);
  if (framed) {
    // the frame hoops of an old canopy
    for (const k of [-0.45, 0.3]) {
      const ring = new Mesh(new TorusGeometry(1, 0.035, 6, 20, Math.PI), DARK());
      ring.scale.set(w * Math.sqrt(1 - k * k), h * Math.sqrt(1 - k * k), 1);
      ring.position.set(0, y, z + k * len);
      g.add(ring);
    }
  }
  return g;
}

function flame(x, y, z, r, color = 0xffa040) {
  const geo = new ConeGeometry(r, 1, 12, 1, true);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, 0.5);
  const m = new Mesh(geo, new MeshBasicMaterial({ color: new Color(color).multiplyScalar(4.5), transparent: true, opacity: 0.85, blending: AdditiveBlending, depthWrite: false }));
  m.position.set(x, y, z);
  m.scale.set(1, 1, 1.2);
  return m;
}

/** A jet of light straight down (for a plane that hovers): hidden until it does. */
function liftJet(x, y, z) {
  const j = flame(x, y, z, 0.4, 0x7fe8ff);
  j.rotation.set(Math.PI / 2, 0, 0);
  return j;
}

function nozzle(x, y, z, r, len = 1.4) {
  const g = new Group();
  const n = new Mesh(new CylinderGeometry(r * 0.92, r, len, 18, 1, true).rotateX(Math.PI / 2), STEEL());
  n.position.set(x, y, z);
  const inner = new Mesh(new CylinderGeometry(r * 0.7, r * 0.7, 0.1, 18).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: 0x1a1a1a, emissive: 0x401a08, roughness: 1 }));
  inner.position.set(x, y, z - len * 0.2);
  g.add(n, inner);
  return g;
}

function propeller(z, y, blades, r, spinner) {
  const g = new Group();
  const hub = new Mesh(new ConeGeometry(0.42, 1.2, 16).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: spinner, roughness: 0.4, metalness: 0.3 }));
  hub.position.z = -0.4;
  g.add(hub);
  const bladeM = new MeshStandardMaterial({ color: 0x17181b, roughness: 0.5 });
  const tipM = new MeshStandardMaterial({ color: 0xe2b52c, roughness: 0.5 });
  for (let i = 0; i < blades; i++) {
    const arm = new Group();
    arm.rotation.z = (i / blades) * Math.PI * 2;
    const b = new Mesh(new BoxGeometry(0.26, r, 0.07), bladeM);
    b.position.y = r / 2; b.rotation.y = 0.35;
    const tip = new Mesh(new BoxGeometry(0.27, 0.22, 0.075), tipM);
    tip.position.y = r - 0.11; tip.rotation.y = 0.35;
    arm.add(b, tip);
    g.add(arm);
  }
  const disc = new Mesh(new CylinderGeometry(r, r, 0.02, 32).rotateX(Math.PI / 2), new MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.12, depthWrite: false }));
  g.add(disc);
  g.position.set(0, y, z);
  return g;
}

/** A missile of a model hung under the wing on its pylon (the models are arms.js's). */
function store(x, y, z, model = 'm1') {
  const g = new Group();
  const m = buildMissile(model);
  g.add(m);
  const pylon = new Mesh(new BoxGeometry(0.07, 0.24, Math.min(1.2, m.userData.len * 0.4)), DARK());
  pylon.position.y = 0.17;
  g.add(pylon);
  g.position.set(x, y, z);
  g.userData.model = model;
  return g;
}

/**
 * The gun's muzzle, out where the rounds leave: a thin barrel for the light
 * gun, heavier ones up the range, a ring of six for the rotary cannon.
 */
const GUN_LOOK = {
  g1: { n: 1, r: 0.035, len: 0.5, color: 0x2b2d31 },
  g2: { n: 1, r: 0.05, len: 0.7, color: 0x2b2d31 },
  g3: { n: 1, r: 0.07, len: 0.85, color: 0x3a3d42, brake: true },
  g4: { n: 6, r: 0.03, len: 0.9, color: 0x45484e, ring: 0.09 },
  g5: { n: 1, r: 0.09, len: 1.2, color: 0x30333a, brake: true },
};
function barrel(at, model = 'g1') {
  const L = GUN_LOOK[model] || GUN_LOOK.g1, g = new Group();
  const m = new MeshStandardMaterial({ color: L.color, roughness: 0.35, metalness: 0.85 });
  for (let i = 0; i < L.n; i++) {
    const b = new Mesh(new CylinderGeometry(L.r, L.r, L.len, 8).rotateX(Math.PI / 2), m);
    if (L.n > 1) { const a = (i / L.n) * Math.PI * 2; b.position.set(Math.cos(a) * L.ring, Math.sin(a) * L.ring, 0); }
    g.add(b);
  }
  if (L.brake) {
    const k = new Mesh(new CylinderGeometry(L.r * 1.5, L.r * 1.5, 0.16, 8).rotateX(Math.PI / 2), m);
    k.position.z = -L.len / 2;
    g.add(k);
  }
  g.position.set(at.x, at.y, at.z + L.len / 2 - 0.1);
  return g;
}

// ---- the five -------------------------------------------------------------------

// one set of painted materials per plane and paint, shared by every copy
const MATS = new Map();
let PAINT = 'stock';
// what the plane being built carries: { missile, gun }
let LOAD = { missile: 'm1', gun: 'g1' };
function mats(id) {
  const key = `${id}:${PAINT}`;
  if (MATS.has(key)) return MATS.get(key);
  const p = PAINTS[PAINT];
  // a paint replaces the colours and the finish; markings stay the plane's
  const S = p && p.top ? { ...SCHEMES[id], grad: null, top: p.top, blot: p.blot, under: p.under, metal: p.metal, rough: p.rough, splinter: !!p.splinter, stealth: false, nose: p.nose ?? SCHEMES[id].nose, band: p.band ?? SCHEMES[id].band } : SCHEMES[id];
  const base = { roughness: S.rough, metalness: S.metal };
  const m = {
    body: new MeshStandardMaterial({ map: paintBody(S), ...base }),
    wing: new MeshStandardMaterial({ map: paintWing(S), ...base }),
    fin: new MeshStandardMaterial({ map: paintFin(S), ...base }),
  };
  MATS.set(key, m);
  return m;
}

/** The flag of Israel, as a decal: white, two blue stripes, the Star of David. */
let FLAG = null;
function flagDecal(w, h) {
  if (!FLAG) {
    const [c, g] = canvas(330, 240), W = 330, H = 240, blue = '#1d3f9e';
    g.fillStyle = '#fafafa'; g.fillRect(0, 0, W, H);
    g.fillStyle = blue; g.fillRect(0, H * 0.1, W, H * 0.15); g.fillRect(0, H * 0.75, W, H * 0.15);
    g.strokeStyle = blue; g.lineWidth = 9;
    for (const flip of [1, -1]) {
      g.beginPath();
      for (let i = 0; i < 3; i++) {
        const a = -Math.PI / 2 * flip + (i * 2 * Math.PI) / 3, x = W / 2 + Math.cos(a) * 46, y = H / 2 + Math.sin(a) * 46;
        i ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.closePath(); g.stroke();
    }
    FLAG = new MeshStandardMaterial({ map: tex(c), roughness: 0.5, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -2 });
  }
  return new Mesh(new PlaneGeometry(w, h), FLAG);
}

/** Stations in between the given ones, eased: a body with no facets. */
function smooth(st, per = 4) {
  const out = [];
  const ease = (t) => t * t * (3 - 2 * t);
  for (let i = 0; i < st.length - 1; i++) {
    const a = st[i], b = st[i + 1];
    for (let k = 0; k < per; k++) {
      const t = k / per, e = ease(t), mix = (u, v, d = 0) => (u ?? d) + ((v ?? d) - (u ?? d)) * e;
      out.push({ z: a.z + (b.z - a.z) * t, w: mix(a.w, b.w), h: mix(a.h, b.h), y: mix(a.y, b.y), p: mix(a.p, b.p, 2) });
    }
  }
  out.push(st[st.length - 1]);
  return out;
}
/** A line of light: a thin glowing rod from a to b. */
function neonLine(a, b, color, r = 0.035) {
  const d = new Vector3().subVectors(b, a), len = d.length();
  const m = new Mesh(new CylinderGeometry(r, r, len, 6), new MeshBasicMaterial({ color, toneMapped: false }));
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), d.normalize());
  return m;
}

/**
 * A flying wing: one smooth skin from tip to tip, no body apart from it.
 * `le(x)` and `te(x)` are where the leading and trailing edges are at a
 * distance x out from the middle (z, nose toward -z), `thick(x)` how deep
 * the wing is there; `kinks` are spans where an edge turns, so its corners
 * stay sharp. Built for one half and mirrored. UVs as a wing's paint wants:
 * u out along the span, v down the chord, the upper skin in the top half.
 */
function flyingWing({ half, le, te, thick, kinks = [], camber = 0.68, nx = 30, nc = 22 }) {
  // a symmetric airfoil's thickness, 0..1, closed at both edges
  const yt = (s) => 10 * Math.max(0, 0.2969 * Math.sqrt(s) - 0.126 * s - 0.3516 * s * s + 0.2843 * s ** 3 - 0.1036 * s ** 4) / 1.0;
  const xs = [...new Set([...Array.from({ length: nx + 1 }, (_, i) => half * (i / nx) ** 1.3), ...kinks])].sort((a, b) => a - b);
  const pos = [], uv = [], idx = [];
  for (const side of [1, -1]) {
    const base = pos.length / 3;
    for (const x of xs) {
      const z0 = le(x), z1 = te(x), th = thick(x);
      for (let j = 0; j <= nc; j++) {
        const sc = (1 - Math.cos(Math.PI * j / nc)) / 2, z = z0 + (z1 - z0) * sc, h = th * yt(sc);
        pos.push(side * x, h * camber, z); uv.push(x / half, sc * 0.5);
        pos.push(side * x, -h * (1 - camber), z); uv.push(x / half, 0.5 + sc * 0.5);
      }
    }
    const at = (i, j, b) => base + (i * (nc + 1) + j) * 2 + b;
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < nc; j++) {
      const q = (b) => [at(i, j, b), at(i + 1, j, b), at(i + 1, j + 1, b), at(i, j + 1, b)];
      const [a, b, c, d] = q(0), [e, f, g, h] = q(1);
      // the upper skin faces up, the lower down; the mirrored half winds the other way
      if (side > 0) idx.push(a, d, b, b, d, c, e, f, h, f, g, h);
      else idx.push(a, b, d, b, c, d, e, h, f, f, h, g);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

const BUILD = {
  // the B-2 (gift code only): a flying wing, nothing but wing — the leading
  // edge one straight sweep to each tip, the trailing edge the sawtooth
  // double W, the middle swelling into the cockpit and the engine humps,
  // the exhausts on top near the trailing edge, stealth grey all over
  b2() {
    const M = mats('b2'), g = new Group();
    const half = 8.6, sweep = 0.72;
    const le = (x) => -4.6 + sweep * x - 0.35 * Math.exp(-((x / 0.9) ** 2)) + 0.35;
    // the trailing edge, worked in from the tip: point, notch, point, the notch in the middle — every edge parallel to a leading edge
    const tip = le(half) + 0.35, TE = [[half, tip]];
    for (const [x, dir] of [[5.6, 1], [3.6, -1], [1.8, 1], [0, -1]]) { const [px, pz] = TE[0]; TE.unshift([x, pz + dir * (px - x) * sweep]); }
    const te = (x) => { for (let i = 1; i < TE.length; i++) if (x <= TE[i][0]) { const [x0, z0] = TE[i - 1], [x1, z1] = TE[i]; return z0 + (z1 - z0) * (x - x0) / (x1 - x0); } return tip; };
    const thick = (x) => 1.25 * Math.exp(-((x / 1.9) ** 2)) + 0.22 * (1 - x / half) ** 1.2;
    g.add(new Mesh(flyingWing({ half, le, te, thick, kinks: TE.map((p) => p[0]) }), M.wing));
    // the cockpit's dark windows in the hump, and its little cap
    const glass = new MeshPhysicalMaterial({ color: 0x0c1218, roughness: 0.05, metalness: 0.9, clearcoat: 1 });
    for (const sx of [-1, 1]) {
      const w = new Mesh(new PlaneGeometry(0.42, 0.26), glass);
      w.position.set(sx * 0.3, 1.02, -2.62); w.rotation.set(-1.05, sx * 0.32, 0);
      g.add(w);
    }
    // the engines: a long hump each side of the middle, a dark intake at the front, a flat exhaust trough behind
    const dark = DARK();
    for (const sx of [-1, 1]) {
      const hump = new Mesh(new SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), M.wing);
      hump.scale.set(0.72, 0.36, 2.7); hump.position.set(sx * 1.75, 0.36, -0.3);
      const intake = new Mesh(new BoxGeometry(1.05, 0.16, 0.5), dark);
      intake.position.set(sx * 1.75, 0.62, -2.35); intake.rotation.x = -0.32;
      // (sunk in the skin, ending short of the trailing edge)
      const trough = new Mesh(new BoxGeometry(1.15, 0.05, 1.0), dark);
      trough.position.set(sx * 1.85, 0.17, te(1.85) - 1.25);
      g.add(hump, intake, trough);
    }
    // the burners: flat, wide, out of the troughs; in a hover, jets of light straight down
    const flames = [], lift = [];
    for (const sx of [-1, 1]) {
      const f = flame(sx * 1.85, 0.2, te(1.85) - 0.75, 0.34, 0x8fe0ff);
      f.scale.set(1.9, 0.35, 1.2);
      g.add(f); flames.push(f);
    }
    for (const [lx, lz] of [[-1.75, 0.4], [1.75, 0.4], [-4.2, 1.6], [4.2, 1.6]]) {
      const j = flame(lx, -0.45, lz, 0.4, 0x7fe8ff);
      j.rotation.set(Math.PI / 2, 0, 0);
      j.visible = false;
      g.add(j); lift.push(j);
    }
    // the load, half sunk in the bays under the middle
    const missiles = [store(1.1, -0.55, 0.6, LOAD.missile), store(-1.1, -0.55, 0.6, LOAD.missile), store(2.5, -0.4, 1.4, LOAD.missile), store(-2.5, -0.4, 1.4, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.9, 0.0, -3.7), new Vector3(0.9, 0.0, -3.7)];
    g.userData = { props: [], flames, lift, guns, tips: [new Vector3(-half + 0.1, 0, tip - 0.15), new Vector3(half - 0.1, 0, tip - 0.15)], missiles, len: 15, ace: true };
    return g;
  },


  // the strongest plane (gift code only): a long smooth body with chined
  // nose and canards, a cranked delta, twin canted tails with the flag of
  // Israel, twin engines burning blue, a gradient paint under a glossy
  // clear coat, and lines of light along its edges
  shuster() {
    const M0 = mats('shuster'), g = new Group();
    const gloss = (m) => new MeshPhysicalMaterial({ map: m.map, metalness: 0.45, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.04, iridescence: 0.55, iridescenceIOR: 1.6 });
    const M = { body: gloss(M0.body), wing: gloss(M0.wing), fin: gloss(M0.fin) };
    g.add(new Mesh(loft(smooth([
      { z: -8.4, w: 0.04, h: 0.03, p: 2 }, { z: -7.4, w: 0.6, h: 0.42, p: 2.4 }, { z: -5.6, w: 1.4, h: 0.95, y: 0.05, p: 3 }, { z: -3.6, w: 2.1, h: 1.3, y: 0.1, p: 3.6 },
      { z: -1.0, w: 2.7, h: 1.4, y: 0.06, p: 4 }, { z: 2.2, w: 2.9, h: 1.3, p: 4 }, { z: 4.8, w: 2.4, h: 1.15, p: 3.4 }, { z: 6.4, w: 2.0, h: 1.0, p: 3 },
    ], 5), 48), M.body));
    // the intakes, smooth and set into the sides
    for (const sx of [-1, 1]) {
      const it = new Mesh(loft(smooth([{ z: -3.2, w: 0.1, h: 0.75, p: 1.4 }, { z: -2.6, w: 0.8, h: 0.95, p: 1.8 }, { z: 1.2, w: 0.8, h: 0.95, p: 2.2 }, { z: 2.4, w: 0.2, h: 0.5 }], 4), 24), M.body);
      it.position.set(sx * 1.45, -0.12, 0);
      g.add(it);
    }
    // a cranked delta, canards, twin tails canted out
    for (const w of wings({ x0: 1.2, span: 5.0, chord: (t) => (t < 0.35 ? 7.2 - 6 * t : 5.1 - 3.4 * (t - 0.35)), le: (t) => (t < 0.35 ? -1.6 + 5.2 * t : 0.22 + 2.2 * (t - 0.35)), y0: -0.05, thick: 0.045, n: 18 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.9, span: 1.6, chord: (t) => 1.6 - 0.9 * t, le: (t) => -4.4 + 0.9 * t, y0: 0.18, dihedral: 0.08, thick: 0.05, n: 10 })) g.add(new Mesh(w, M.wing));
    for (const sx of [-1, 1]) g.add(new Mesh(fin({ x0: sx * 1.05, y0: 0.5, height: 2.6, chord: (t) => 2.8 - 1.5 * t, le: (t) => 3.0 + 1.8 * t, cant: sx * 0.36, n: 10 }), M.fin));
    // the flag on both faces of each tail
    for (const sx of [-1, 1]) for (const face of [-1, 1]) {
      const f = flagDecal(1.15, 0.8);
      f.position.set(sx * 1.05 + sx * Math.sin(0.36) * 1.4 + face * 0.08 * Math.cos(0.36), 0.5 + Math.cos(0.36) * 1.4, 4.7);
      f.rotation.set(0, face * Math.PI / 2, 0);
      f.rotateX(sx * -0.36 * face);
      g.add(f);
    }
    // a long bubble canopy, gold-tinted
    const cnp = canopy(-4.6, 0.6, 1.9, 0.58, 0.6, false);
    cnp.children[0].material = new MeshPhysicalMaterial({ color: 0x8a6a20, roughness: 0.02, metalness: 1, clearcoat: 1, transparent: true, opacity: 0.9 });
    g.add(cnp);
    // twin engines burning blue; in a hover, jets of light straight down
    // under the engines and the wing roots instead
    const flames = [], lift = [];
    for (const [lx, lz] of [[-0.62, 5.6], [0.62, 5.6], [-1.6, -0.6], [1.6, -0.6]]) {
      const j = flame(lx, -0.6, lz, 0.42, 0x7fe8ff);
      j.rotation.set(Math.PI / 2, 0, 0);
      j.visible = false;
      g.add(j); lift.push(j);
    }
    for (const sx of [-1, 1]) {
      g.add(nozzle(sx * 0.62, -0.05, 6.6, 0.5, 0.9));
      const f = flame(sx * 0.62, -0.05, 7.0, 0.46, 0x5fd8ff);
      g.add(f); flames.push(f);
    }
    // lines of light: the leading edges, the spine, the chines
    const c1 = 0x00e1ff, c2 = 0xff2fa8;
    for (const sx of [-1, 1]) {
      g.add(neonLine(new Vector3(sx * 1.2, -0.02, -1.6), new Vector3(sx * 2.95, -0.02, 0.22), c1));
      g.add(neonLine(new Vector3(sx * 2.95, -0.02, 0.22), new Vector3(sx * 6.2, -0.02, 3.1), c1));
      g.add(neonLine(new Vector3(sx * 0.3, 0.02, -7.3), new Vector3(sx * 1.04, 0.1, -3.6), c2, 0.03));
      g.add(neonLine(new Vector3(sx * 1.25, 0.5, 3.0), new Vector3(sx * (1.25 + Math.sin(0.36) * 2.6), 0.5 + Math.cos(0.36) * 2.6, 4.8), c2, 0.03));
    }
    g.add(neonLine(new Vector3(0, 0.78, -2.6), new Vector3(0, 0.72, 5.6), c2, 0.03));
    const missiles = [store(4.2, -0.3, 1.8, LOAD.missile), store(-4.2, -0.3, 1.8, LOAD.missile), store(2.6, -0.38, 1.0, LOAD.missile), store(-2.6, -0.38, 1.0, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    // two guns, one in each wing root
    const guns = [new Vector3(-1.5, 0.05, -2.2), new Vector3(1.5, 0.05, -2.2)];
    g.userData = { props: [], flames, lift, guns, tips: [new Vector3(-6.2, -0.02, 3.1), new Vector3(6.2, -0.02, 3.1)], missiles, len: 15.4, ace: true };
    return g;
  },

  // the king's attack helicopter (gift code only): a narrow armoured body, a
  // stepped two-seat canopy, a four-blade rotor, stub wings with a heavy gun
  // and missiles on each, the flag on both flanks
  alfasi() {
    const M = mats('alfasi'), g = new Group();
    g.add(new Mesh(loft([
      { z: -5.4, w: 0.45, h: 0.55, y: -0.15 }, { z: -4.9, w: 0.95, h: 1.05, y: -0.1 }, { z: -3.4, w: 1.2, h: 1.55 }, { z: -1.2, w: 1.45, h: 1.95, y: 0.12 },
      { z: 0.9, w: 1.45, h: 1.85, y: 0.12 }, { z: 2.3, w: 0.95, h: 1.15, y: 0.3 }, { z: 4.4, w: 0.5, h: 0.6, y: 0.48 }, { z: 7.3, w: 0.32, h: 0.42, y: 0.58 }, { z: 7.9, w: 0.2, h: 0.3, y: 0.62 },
    ]), M.body));
    // the sensor ball on the nose, and the chin gun under it
    const ball = new Mesh(new SphereGeometry(0.5, 16, 12), DARK());
    ball.position.set(0, -0.15, -5.3);
    const eye = new Mesh(new SphereGeometry(0.2, 12, 8), GLASS());
    eye.position.set(0, -0.1, -5.72);
    const chin = new Mesh(new CylinderGeometry(0.07, 0.07, 1.3, 8).rotateX(Math.PI / 2), STEEL());
    chin.position.set(0, -0.75, -4.6);
    g.add(ball, eye, chin);
    // the stepped canopy: the gunner low in front, the pilot behind and above
    g.add(canopy(-3.5, 0.5, 0.95, 0.55, 0.45, true), canopy(-1.9, 0.85, 1.0, 0.6, 0.52, true));
    // the engines either side of the mast, with their exhausts turned out
    for (const sx of [-1, 1]) {
      const e = new Mesh(new CylinderGeometry(0.4, 0.44, 2.4, 14).rotateX(Math.PI / 2), M.body);
      e.position.set(sx * 0.9, 0.95, 0.5);
      const ex = new Mesh(new CylinderGeometry(0.26, 0.3, 0.5, 10).rotateX(Math.PI / 2), STEEL());
      ex.position.set(sx * 1.05, 0.95, 1.85);
      g.add(e, ex);
    }
    // the mast and the main rotor, flat over the top
    const mast = new Mesh(new CylinderGeometry(0.16, 0.22, 0.9, 10), STEEL());
    mast.position.set(0, 1.55, -0.2);
    g.add(mast);
    const rotor = propeller(0, 0, 4, 6.4, 0x2b2d31);
    const head = new Group();
    head.rotation.x = -Math.PI / 2; head.position.set(0, 2.05, -0.2);
    head.add(rotor);
    g.add(head);
    // the tail: a fin, a small tailplane, the tail rotor on the right
    g.add(new Mesh(fin({ y0: 0.5, height: 1.7, chord: (t) => 1.3 - 0.45 * t, le: (t) => 6.5 + 0.6 * t }), M.fin));
    for (const w of wings({ x0: 0.15, span: 1.3, chord: () => 0.75, le: () => 6.6, y0: 0.5, thick: 0.08 })) g.add(new Mesh(w, M.wing));
    const tailRotor = propeller(0, 0, 4, 0.9, 0x2b2d31);
    const th = new Group();
    th.rotation.y = Math.PI / 2; th.position.set(0.35, 1.25, 7.6);
    th.add(tailRotor);
    g.add(th);
    // stub wings, a heavy gun pod at each tip, two missiles under each
    for (const w of wings({ x0: 0.7, span: 1.8, chord: (t) => 1.1 - 0.25 * t, le: () => -0.7, y0: -0.15, dihedral: -0.04, thick: 0.14 })) g.add(new Mesh(w, M.wing));
    for (const sx of [-1, 1]) {
      const pod = new Mesh(new CylinderGeometry(0.22, 0.26, 1.6, 12).rotateX(Math.PI / 2), DARK());
      pod.position.set(sx * 2.55, -0.25, -0.5);
      g.add(pod);
    }
    const missiles = [store(1.55, -0.55, -0.1, LOAD.missile), store(-1.55, -0.55, -0.1, LOAD.missile), store(2.05, -0.55, -0.1, LOAD.missile), store(-2.05, -0.55, -0.1, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-2.55, -0.25, -1.35), new Vector3(2.55, -0.25, -1.35)];
    // the skids
    for (const sx of [-1, 1]) {
      const sk = new Mesh(new CylinderGeometry(0.07, 0.07, 4.6, 8).rotateX(Math.PI / 2), DARK());
      sk.position.set(sx * 0.85, -1.25, -0.6);
      const st1 = new Mesh(new CylinderGeometry(0.05, 0.05, 0.6, 6), DARK()), st2 = st1.clone();
      st1.position.set(sx * 0.8, -0.98, -1.8); st2.position.set(sx * 0.8, -0.98, 0.6);
      g.add(sk, st1, st2);
    }
    // the flag of Israel on both flanks of the cabin
    for (const sx of [-1, 1]) {
      const f = flagDecal(1.25, 0.9);
      f.position.set(sx * 0.74, 0.25, 0.1);
      f.rotation.y = sx * Math.PI / 2;
      g.add(f);
    }
    g.userData = { props: [rotor, tailRotor], flames: [], guns, tips: [new Vector3(-2.6, -0.25, 0.3), new Vector3(2.6, -0.25, 0.3)], missiles, len: 13.3, ace: true, heli: true };
    return g;
  },

  // the last of the piston fighters: round nose, four blades, straight tapered wing
  sparrow() {
    const M = mats('sparrow'), g = new Group();
    g.add(new Mesh(loft([
      { z: -4.6, w: 1.1, h: 1.15 }, { z: -4.3, w: 1.25, h: 1.35 }, { z: -2.8, w: 1.25, h: 1.5 }, { z: -1.0, w: 1.15, h: 1.55, y: 0.05 },
      { z: 0.6, w: 1.0, h: 1.5, y: 0.0 }, { z: 1.5, w: 0.95, h: 1.7, y: -0.15 }, { z: 2.4, w: 0.7, h: 1.2, y: 0 },
      { z: 3.8, w: 0.4, h: 0.8, y: 0.1 }, { z: 4.8, w: 0.12, h: 0.35, y: 0.18 },
    ]), M.body));
    // the radiator scoop under the belly
    const scoop = new Mesh(loft([{ z: 0.4, w: 0.7, h: 0.1, y: -0.75 }, { z: 0.9, w: 0.75, h: 0.45, y: -0.95 }, { z: 1.9, w: 0.72, h: 0.5, y: -0.95 }, { z: 2.6, w: 0.5, h: 0.2, y: -0.85 }], 14), M.body);
    g.add(scoop);
    for (const w of wings({ x0: 0.45, span: 5.2, chord: (t) => 2.55 - 1.3 * t, le: (t) => -1.15 + 0.3 * t, y0: -0.45, dihedral: 0.09, thick: 0.15 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.2, span: 2.0, chord: (t) => 1.25 - 0.55 * t, le: (t) => 3.6 + 0.2 * t, y0: 0.15, thick: 0.09 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.3, height: 1.7, chord: (t) => 1.6 - 0.85 * t, le: (t) => 3.3 + 0.8 * t }), M.fin));
    g.add(canopy(-0.3, 0.72, 1.2, 0.48, 0.62, true));
    const prop = propeller(-4.7, 0, 4, 1.8, 0xd9b52c);
    g.add(prop);
    const missiles = [store(2.6, -0.85, -0.6, LOAD.missile), store(-2.6, -0.85, -0.6, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [-1.6, -1.9, -2.2, 1.6, 1.9, 2.2].map((x) => new Vector3(x, -0.4, -1.3));
    g.userData = { props: [prop], flames: [], guns, tips: [new Vector3(-5.6, 0, 0), new Vector3(5.6, 0, 0)], missiles, len: 9.6 };
    return g;
  },
  // the P-51 Mustang: a slim nose, the big scoop under the belly well aft, a bubble canopy, square-tipped wings
  mustang() {
    const M = mats('mustang'), g = new Group();
    g.add(new Mesh(loft(smooth([
      { z: -4.9, w: 0.9, h: 1.0, y: 0.05 }, { z: -4.5, w: 1.1, h: 1.3, y: 0.05 }, { z: -2.6, w: 1.1, h: 1.45 }, { z: -0.6, w: 1.05, h: 1.6, y: 0.05 },
      { z: 1.2, w: 0.85, h: 1.45, y: 0.05 }, { z: 3.0, w: 0.5, h: 1.0, y: 0.15 }, { z: 4.8, w: 0.12, h: 0.4, y: 0.25 },
    ], 3)), M.body));
    const scoop = new Mesh(loft([{ z: -0.2, w: 0.55, h: 0.12, y: -0.78 }, { z: 0.3, w: 0.7, h: 0.55, y: -1.0 }, { z: 1.9, w: 0.7, h: 0.6, y: -1.0 }, { z: 2.9, w: 0.4, h: 0.2, y: -0.8 }], 14), M.body);
    g.add(scoop);
    const lipM = new MeshStandardMaterial({ color: 0x111214, roughness: 1 });
    const mouth = new Mesh(new BoxGeometry(0.6, 0.45, 0.05), lipM);
    mouth.position.set(0, -1.0, 0.28);
    g.add(mouth);
    for (const w of wings({ x0: 0.45, span: 5.3, chord: (t) => 2.6 - 1.45 * t, le: (t) => -1.3 + 0.55 * t, y0: -0.5, dihedral: 0.08, thick: 0.15 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.15, span: 2.0, chord: (t) => 1.2 - 0.5 * t, le: (t) => 3.7 + 0.25 * t, y0: 0.2, thick: 0.09 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.35, height: 1.75, chord: (t) => 1.7 - 0.95 * t, le: (t) => 3.2 + 0.85 * t }), M.fin));
    g.add(canopy(-0.4, 0.74, 1.15, 0.45, 0.6, false));
    const prop = propeller(-5.0, 0.05, 4, 1.75, 0x2f5fb3);
    g.add(prop);
    const missiles = [store(2.8, -0.85, -0.6, LOAD.missile), store(-2.8, -0.85, -0.6, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [1.8, 2.05, 2.3, -1.8, -2.05, -2.3].map((x) => new Vector3(x, -0.45, -1.4));
    g.userData = { props: [prop], flames: [], guns, tips: [new Vector3(-5.75, 0, -0.1), new Vector3(5.75, 0, -0.1)], missiles, len: 9.8 };
    return g;
  },
  // the Ouragan: a stubby round body, the intake in the nose, a straight wing with tanks on the tips
  ouragan() {
    const M = mats('ouragan'), g = new Group();
    g.add(new Mesh(loft(smooth([
      { z: -4.9, w: 1.05, h: 1.05 }, { z: -4.4, w: 1.4, h: 1.4 }, { z: -2.4, w: 1.55, h: 1.6, y: 0.05 }, { z: 0.2, w: 1.5, h: 1.55 },
      { z: 2.6, w: 1.15, h: 1.15 }, { z: 4.4, w: 0.75, h: 0.75 },
    ], 3)), M.body));
    const mouth = new Mesh(new CylinderGeometry(0.46, 0.46, 0.3, 20).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1 }));
    mouth.position.z = -4.85;
    g.add(mouth);
    for (const w of wings({ x0: 0.65, span: 5.0, chord: (t) => 2.7 - 0.9 * t, le: (t) => -1.0 + 0.35 * t, y0: -0.3, dihedral: 0.03, thick: 0.12 })) g.add(new Mesh(w, M.wing));
    // the tip tanks
    for (const s of [-1, 1]) {
      const tank = new Mesh(loft(smooth([{ z: -1.9, w: 0.05, h: 0.05 }, { z: -1.2, w: 0.5, h: 0.5 }, { z: 0.6, w: 0.55, h: 0.55 }, { z: 1.8, w: 0.08, h: 0.08 }], 3), 14), M.body);
      tank.position.set(s * 5.7, -0.15, -0.1);
      g.add(tank);
    }
    for (const w of wings({ x0: 0.25, span: 1.9, chord: (t) => 1.3 - 0.5 * t, le: (t) => 3.5 + 0.5 * t, y0: 0.9, thick: 0.08 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.4, height: 2.0, chord: (t) => 2.1 - 1.1 * t, le: (t) => 2.6 + 1.5 * t }), M.fin));
    g.add(canopy(-2.6, 0.72, 1.2, 0.5, 0.6, true));
    g.add(nozzle(0, 0, 4.5, 0.38, 0.5));
    const f = flame(0, 0, 4.7, 0.34);
    g.add(f);
    const missiles = [store(2.9, -0.7, -0.1, LOAD.missile), store(-2.9, -0.7, -0.1, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.5, -0.5, -3.6), new Vector3(0.5, -0.5, -3.6), new Vector3(-0.35, -0.65, -3.4), new Vector3(0.35, -0.65, -3.4)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-5.7, -0.15, 1.7), new Vector3(5.7, -0.15, 1.7)], missiles, len: 9.6 };
    return g;
  },
  // the Mystère IV: a nose intake, a thin swept wing, the tailplane high on a swept fin
  mystere() {
    const M = mats('mystere'), g = new Group();
    g.add(new Mesh(loft(smooth([
      { z: -5.8, w: 1.0, h: 1.05 }, { z: -5.2, w: 1.3, h: 1.4 }, { z: -3.0, w: 1.45, h: 1.6, y: 0.05 }, { z: -0.4, w: 1.5, h: 1.65 },
      { z: 2.2, w: 1.3, h: 1.4 }, { z: 4.6, w: 0.9, h: 0.95 }, { z: 5.6, w: 0.75, h: 0.75 },
    ], 3)), M.body));
    const mouth = new Mesh(new CylinderGeometry(0.44, 0.44, 0.3, 20).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1 }));
    mouth.position.z = -5.75;
    const lip = new Mesh(new TorusGeometry(0.5, 0.05, 8, 24), new MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.35, metalness: 0.7 }));
    lip.position.z = -5.82;
    g.add(mouth, lip);
    for (const w of wings({ x0: 0.65, span: 4.7, chord: (t) => 3.2 - 1.75 * t, le: (t) => -1.3 + 3.1 * t, y0: -0.25, dihedral: -0.02, thick: 0.08 })) g.add(new Mesh(w, M.wing));
    // the fin, and the tailplane a third of the way up it
    g.add(new Mesh(fin({ y0: 0.45, height: 2.4, chord: (t) => 2.4 - 1.25 * t, le: (t) => 2.4 + 2.4 * t }), M.fin));
    for (const w of wings({ x0: 0.08, span: 1.9, chord: (t) => 1.3 - 0.6 * t, le: (t) => 4.0 + 1.1 * t, y0: 1.2, thick: 0.07 })) g.add(new Mesh(w, M.wing));
    g.add(canopy(-3.0, 0.72, 1.25, 0.48, 0.58, true));
    g.add(nozzle(0, 0, 5.7, 0.38, 0.5));
    const f = flame(0, 0, 5.9, 0.35);
    g.add(f);
    const missiles = [store(2.8, -0.6, 0.6, LOAD.missile), store(-2.8, -0.6, 0.6, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.55, -0.55, -3.4), new Vector3(0.55, -0.55, -3.4)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-5.3, -0.2, 3.0), new Vector3(5.3, -0.2, 3.0)], missiles, len: 11.4 };
    return g;
  },
  // the Super Mystère: a long pointed nose over an oval chin intake, a sharply swept wing, the burner
  smystere() {
    const M = mats('smystere'), g = new Group();
    g.add(new Mesh(loft(smooth([
      { z: -7.0, w: 0.06, h: 0.06, y: 0.2 }, { z: -6.2, w: 0.6, h: 0.55, y: 0.2 }, { z: -4.6, w: 1.15, h: 1.3, y: 0.05 }, { z: -2.6, w: 1.45, h: 1.7 },
      { z: 0.2, w: 1.5, h: 1.65 }, { z: 3.0, w: 1.25, h: 1.3 }, { z: 5.2, w: 0.95, h: 0.95 }, { z: 6.0, w: 0.85, h: 0.85 },
    ], 3)), M.body));
    // the oval chin intake under the nose
    const chin = new Mesh(new CylinderGeometry(0.42, 0.42, 0.25, 20).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1 }));
    chin.scale.set(1.25, 0.75, 1);
    chin.position.set(0, -0.35, -4.7);
    g.add(chin);
    for (const w of wings({ x0: 0.7, span: 4.5, chord: (t) => 3.6 - 2.2 * t, le: (t) => -1.2 + 3.9 * t, y0: -0.2, dihedral: -0.03, thick: 0.065 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.3, span: 2.0, chord: (t) => 1.5 - 0.75 * t, le: (t) => 4.2 + 1.3 * t, y0: 0.05, thick: 0.06 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.5, height: 2.4, chord: (t) => 2.6 - 1.5 * t, le: (t) => 2.8 + 2.4 * t }), M.fin));
    g.add(canopy(-3.4, 0.82, 1.3, 0.48, 0.55, true));
    g.add(nozzle(0, 0, 6.1, 0.42, 0.7));
    const f = flame(0, 0, 6.4, 0.4, 0xff8a3a);
    g.add(f);
    const missiles = [store(3.1, -0.55, 1.2, LOAD.missile), store(-3.1, -0.55, 1.2, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.6, -0.6, -2.6), new Vector3(0.6, -0.6, -2.6)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-5.2, -0.2, 3.4), new Vector3(5.2, -0.2, 3.4)], missiles, len: 13.0 };
    return g;
  },
  // the Nesher: the Mirage delta with a longer, slimmer nose and no radar bulge
  nesher() {
    const M = mats('nesher'), g = new Group();
    g.add(new Mesh(loft(smooth([
      { z: -8.8, w: 0.04, h: 0.04 }, { z: -7.4, w: 0.45, h: 0.45 }, { z: -5.2, w: 0.9, h: 1.0 }, { z: -3.0, w: 1.2, h: 1.4, y: 0.12 },
      { z: -0.4, w: 1.35, h: 1.4, y: 0.05 }, { z: 2.6, w: 1.25, h: 1.25 }, { z: 5.0, w: 1.05, h: 1.05 }, { z: 5.8, w: 0.95, h: 0.95 },
    ], 3)), M.body));
    for (const s of [-1, 1]) {
      const it = new Mesh(loft([{ z: -3.2, w: 0.1, h: 0.4 }, { z: -2.8, w: 0.5, h: 0.85 }, { z: 0.4, w: 0.55, h: 0.85 }, { z: 1.6, w: 0.2, h: 0.5 }], 14), M.body);
      it.position.set(s * 0.8, 0, 0);
      g.add(it);
      const cone = new Mesh(new ConeGeometry(0.2, 0.55, 12).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.4, metalness: 0.6 }));
      cone.position.set(s * 0.8, 0, -3.2);
      g.add(cone);
    }
    for (const w of wings({ x0: 0.55, span: 3.95, chord: (t) => 7.9 - 7.0 * t, le: (t) => -2.7 + 6.7 * t, y0: -0.2, thick: 0.045, n: 5 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.45, height: 2.75, chord: (t) => 3.8 - 2.7 * t, le: (t) => 1.4 + 3.0 * t }), M.fin));
    g.add(canopy(-3.6, 0.72, 1.3, 0.48, 0.56, true));
    g.add(nozzle(0, 0, 6.0, 0.48, 0.8));
    const f = flame(0, 0, 6.4, 0.44, 0xff8a3a);
    g.add(f);
    const missiles = [store(3.4, -0.45, 1.6, LOAD.missile), store(-3.4, -0.45, 1.6, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.75, -0.4, -2.4), new Vector3(0.75, -0.4, -2.4)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-4.5, 0, 3.6), new Vector3(4.5, 0, 3.6)], missiles, len: 14.6 };
    return g;
  },
  // the first swept-wing jets: nose intake, bubble canopy, bare metal
  hornet() {
    const M = mats('hornet'), g = new Group();
    g.add(new Mesh(loft([
      { z: -5.2, w: 1.15, h: 1.15 }, { z: -4.6, w: 1.4, h: 1.45 }, { z: -2.8, w: 1.5, h: 1.65, y: 0.05 }, { z: -0.6, w: 1.55, h: 1.7 },
      { z: 1.6, w: 1.35, h: 1.5 }, { z: 3.6, w: 1.0, h: 1.15 }, { z: 5.2, w: 0.8, h: 0.85 },
    ]), M.body));
    // the open mouth of the intake
    const mouth = new Mesh(new CylinderGeometry(0.5, 0.5, 0.3, 20).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1 }));
    mouth.position.z = -5.15;
    const lip = new Mesh(new TorusGeometry(0.55, 0.06, 8, 24), new MeshStandardMaterial({ color: 0xb0261c, roughness: 0.4 }));
    lip.position.z = -5.22;
    g.add(mouth, lip);
    for (const w of wings({ x0: 0.6, span: 4.9, chord: (t) => 3.0 - 1.6 * t, le: (t) => -1.2 + 2.6 * t, y0: -0.35, dihedral: 0.05, thick: 0.1 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.3, span: 2.0, chord: (t) => 1.4 - 0.7 * t, le: (t) => 3.6 + 1.0 * t, y0: 0.35, thick: 0.08 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.4, height: 2.1, chord: (t) => 2.2 - 1.2 * t, le: (t) => 2.6 + 1.9 * t }), M.fin));
    g.add(canopy(-2.6, 0.68, 1.3, 0.5, 0.6, false));
    g.add(nozzle(0, 0, 5.3, 0.42, 0.6));
    const f = flame(0, 0, 5.5, 0.38);
    g.add(f);
    const missiles = [store(2.7, -0.7, 0.4, LOAD.missile), store(-2.7, -0.7, 0.4, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [-0.55, -0.62, -0.69, 0.55, 0.62, 0.69].map((x, i) => new Vector3(x, 0.1 - (i % 3) * 0.15, -4.4));
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-5.5, 0, 2.6), new Vector3(5.5, 0, 2.6)], missiles, len: 10.7 };
    return g;
  },
  // the heavy twin: boxy intakes, broad wing, two tails, two engines
  bulldog() {
    const M = mats('bulldog'), g = new Group();
    // the slim nose and cockpit
    g.add(new Mesh(loft([
      { z: -8.0, w: 0.08, h: 0.08 }, { z: -7.2, w: 0.75, h: 0.75 }, { z: -5.4, w: 1.3, h: 1.35, y: 0.05 }, { z: -3.4, w: 1.55, h: 1.6, y: 0.15, p: 2.4 },
      { z: -1.5, w: 1.6, h: 1.4, y: 0.2, p: 2.6 }, { z: 1.0, w: 1.4, h: 1.0, y: 0.25, p: 3 }, { z: 4.0, w: 1.0, h: 0.7, y: 0.25, p: 3 }, { z: 5.0, w: 0.6, h: 0.5, y: 0.25 },
    ]), M.body));
    // the two engine bodies, with the square intakes up front
    for (const s of [-1, 1]) {
      const e = new Mesh(loft([
        { z: -3.6, w: 1.25, h: 1.5, p: 6 }, { z: -2.0, w: 1.35, h: 1.45, p: 5 }, { z: 1.0, w: 1.3, h: 1.3, p: 3.5 }, { z: 4.4, w: 1.05, h: 1.05, p: 2.2 }, { z: 6.1, w: 0.95, h: 0.95 },
      ], 18), M.body);
      e.position.x = s * 1.2; e.position.y = -0.2;
      g.add(e);
      const mouth = new Mesh(new BoxGeometry(1.0, 1.25, 0.1), new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1 }));
      mouth.position.set(s * 1.2, -0.2, -3.62);
      g.add(mouth);
      g.add(nozzle(s * 1.2, -0.2, 6.3, 0.48, 0.8));
    }
    for (const w of wings({ x0: 1.6, span: 4.8, chord: (t) => 5.4 - 3.6 * t, le: (t) => -1.4 + 3.4 * t, y0: 0.0, dihedral: -0.02, thick: 0.06 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 1.7, span: 2.2, chord: (t) => 2.3 - 1.1 * t, le: (t) => 4.2 + 1.0 * t, y0: -0.1, thick: 0.05 })) g.add(new Mesh(w, M.wing));
    for (const s of [-1, 1]) {
      const f = new Mesh(fin({ x0: s * 1.25, y0: 0.4, height: 3.0, chord: (t) => 2.4 - 1.2 * t, le: (t) => 2.8 + 1.7 * t, cant: s * 0.08 }), M.fin);
      g.add(f);
    }
    g.add(canopy(-4.6, 0.85, 1.6, 0.6, 0.66, false));
    const f1 = flame(-1.2, -0.2, 6.6, 0.42), f2 = flame(1.2, -0.2, 6.6, 0.42);
    g.add(f1, f2);
    const missiles = [store(3.6, -0.45, 0.6, LOAD.missile), store(-3.6, -0.45, 0.6, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(1.9, 0.3, -2.0)];
    g.userData = { props: [], flames: [f1, f2], guns, tips: [new Vector3(-6.4, 0, 2.2), new Vector3(6.4, 0, 2.2)], missiles, len: 14.3 };
    return g;
  },
  // the delta: long needle nose, canards, one big triangle of wing
  viper() {
    const M = mats('viper'), g = new Group();
    g.add(new Mesh(loft([
      { z: -8.2, w: 0.05, h: 0.05 }, { z: -7.0, w: 0.5, h: 0.5 }, { z: -5.0, w: 1.0, h: 1.1 }, { z: -3.3, w: 1.25, h: 1.45, y: 0.1 },
      { z: -1.0, w: 1.55, h: 1.5, y: 0.05, p: 2.4 }, { z: 2.0, w: 1.45, h: 1.35, p: 2.2 }, { z: 4.6, w: 1.1, h: 1.1 }, { z: 5.6, w: 0.95, h: 0.95 },
    ]), M.body));
    // the half-cone intakes on the flanks
    for (const s of [-1, 1]) {
      const it = new Mesh(loft([{ z: -2.8, w: 0.1, h: 0.5 }, { z: -2.4, w: 0.55, h: 0.95 }, { z: 0.2, w: 0.6, h: 0.95 }, { z: 1.4, w: 0.25, h: 0.6 }], 14), M.body);
      it.position.set(s * 0.85, -0.05, 0);
      g.add(it);
    }
    for (const w of wings({ x0: 0.6, span: 3.9, chord: (t) => 7.4 - 6.3 * t, le: (t) => -2.4 + 6.0 * t, y0: -0.25, thick: 0.045, n: 5 })) g.add(new Mesh(w, M.wing));
    // canards
    for (const w of wings({ x0: 0.7, span: 1.25, chord: (t) => 1.6 - 1.1 * t, le: (t) => -2.9 + 1.0 * t, y0: 0.25, thick: 0.05 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.45, height: 2.6, chord: (t) => 3.6 - 2.6 * t, le: (t) => 1.6 + 2.8 * t }), M.fin));
    g.add(canopy(-3.6, 0.72, 1.3, 0.5, 0.58, true));
    g.add(nozzle(0, 0, 5.8, 0.46, 0.7));
    const f = flame(0, 0, 6.1, 0.42, 0xff7a3a);
    g.add(f);
    const missiles = [store(3.6, -0.5, 1.8, LOAD.missile), store(-3.6, -0.5, 1.8, LOAD.missile), store(2.1, -0.55, 1.0, LOAD.missile), store(-2.1, -0.55, 1.0, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.8, -0.45, -1.8), new Vector3(0.8, -0.45, -1.8)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-4.5, 0, 3.8), new Vector3(4.5, 0, 3.8)], missiles, len: 13.8 };
    return g;
  },
  // the gull-winged naval fighter: a long nose, a big three-blade prop, wings bent down then up
  gull() {
    const M = mats('gull'), g = new Group();
    g.add(new Mesh(loft([
      { z: -5.2, w: 1.35, h: 1.4 }, { z: -4.8, w: 1.5, h: 1.55 }, { z: -2.6, w: 1.45, h: 1.6 }, { z: -0.6, w: 1.3, h: 1.65, y: 0.08 },
      { z: 1.2, w: 1.05, h: 1.4, y: 0.05 }, { z: 3.2, w: 0.55, h: 0.95, y: 0.12 }, { z: 4.9, w: 0.14, h: 0.4, y: 0.2 },
    ]), M.body));
    // the bent wing: down to the leg, then up and out
    for (const w of wings({ x0: 0.55, span: 1.7, chord: (t) => 2.8 - 0.2 * t, le: (t) => -1.5 + 0.05 * t, y0: -0.2, dihedral: -0.42, thick: 0.15 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 2.25, span: 3.6, chord: (t) => 2.6 - 1.3 * t, le: (t) => -1.45 + 0.35 * t, y0: -0.2 - 1.7 * Math.tan(0.42), dihedral: 0.2, thick: 0.13 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.2, span: 2.2, chord: (t) => 1.35 - 0.55 * t, le: (t) => 3.7 + 0.2 * t, y0: 0.2, thick: 0.09 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.35, height: 1.9, chord: (t) => 1.8 - 0.9 * t, le: (t) => 3.3 + 0.9 * t }), M.fin));
    g.add(canopy(0.2, 0.78, 1.3, 0.5, 0.62, true));
    const prop = propeller(-5.3, 0, 3, 2.1, 0xd9d4c4);
    g.add(prop);
    const missiles = [store(3.0, -1.05, -0.4, LOAD.missile), store(-3.0, -1.05, -0.4, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [2.6, 2.9, 3.2, -2.6, -2.9, -3.2].map((x) => new Vector3(x, -0.75, -1.5));
    g.userData = { props: [prop], flames: [], guns, tips: [new Vector3(-5.8, 0, 0), new Vector3(5.8, 0, 0)], missiles, len: 10.2 };
    return g;
  },
  // the Mirage delta: a needle nose, half-cone intakes, one great triangle, no tailplane
  shahak() {
    const M = mats('shahak'), g = new Group();
    g.add(new Mesh(loft([
      { z: -8.0, w: 0.05, h: 0.05 }, { z: -6.6, w: 0.55, h: 0.55 }, { z: -4.6, w: 1.0, h: 1.1 }, { z: -2.8, w: 1.2, h: 1.4, y: 0.12 },
      { z: -0.4, w: 1.35, h: 1.4, y: 0.05 }, { z: 2.6, w: 1.25, h: 1.25 }, { z: 5.0, w: 1.05, h: 1.05 }, { z: 5.8, w: 0.95, h: 0.95 },
    ]), M.body));
    for (const s of [-1, 1]) {
      const it = new Mesh(loft([{ z: -3.0, w: 0.1, h: 0.4 }, { z: -2.6, w: 0.5, h: 0.85 }, { z: 0.4, w: 0.55, h: 0.85 }, { z: 1.6, w: 0.2, h: 0.5 }], 14), M.body);
      it.position.set(s * 0.8, 0, 0);
      g.add(it);
      // the shock cone in each intake
      const cone = new Mesh(new ConeGeometry(0.2, 0.55, 12).rotateX(-Math.PI / 2), new MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.4, metalness: 0.6 }));
      cone.position.set(s * 0.8, 0, -3.0);
      g.add(cone);
    }
    for (const w of wings({ x0: 0.55, span: 3.9, chord: (t) => 7.8 - 6.9 * t, le: (t) => -2.6 + 6.6 * t, y0: -0.2, thick: 0.045, n: 5 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.45, height: 2.7, chord: (t) => 3.8 - 2.7 * t, le: (t) => 1.4 + 3.0 * t }), M.fin));
    g.add(canopy(-3.4, 0.72, 1.3, 0.48, 0.56, true));
    g.add(nozzle(0, 0, 6.0, 0.48, 0.8));
    const f = flame(0, 0, 6.4, 0.44, 0xff8a3a);
    g.add(f);
    const missiles = [store(3.4, -0.45, 1.6, LOAD.missile), store(-3.4, -0.45, 1.6, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.75, -0.4, -2.2), new Vector3(0.75, -0.4, -2.2)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-4.4, 0, 3.6), new Vector3(4.4, 0, 3.6)], missiles, len: 13.8, ace: true };
    return g;
  },
  // the Skyhawk: small, a hump behind the canopy, a long probe, low swept wings
  skyhawk() {
    const M = mats('skyhawk'), g = new Group();
    g.add(new Mesh(loft([
      { z: -5.4, w: 0.12, h: 0.12 }, { z: -4.6, w: 0.75, h: 0.85 }, { z: -2.8, w: 1.05, h: 1.25, y: 0.1 }, { z: -0.8, w: 1.25, h: 1.55, y: 0.25 },
      { z: 1.4, w: 1.15, h: 1.35, y: 0.18 }, { z: 3.6, w: 0.8, h: 0.95, y: 0.1 }, { z: 4.8, w: 0.6, h: 0.65 },
    ]), M.body));
    // the refuelling probe, out to the right of the nose
    const probe = new Mesh(new CylinderGeometry(0.05, 0.05, 2.4, 8).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.8, roughness: 0.3 }));
    probe.position.set(0.45, 0.1, -5.2);
    g.add(probe);
    for (const s of [-1, 1]) {
      const it = new Mesh(loft([{ z: -2.6, w: 0.1, h: 0.5 }, { z: -2.2, w: 0.45, h: 0.7 }, { z: 0.4, w: 0.45, h: 0.7 }, { z: 1.2, w: 0.15, h: 0.4 }], 12), M.body);
      it.position.set(s * 0.7, 0.15, 0);
      g.add(it);
    }
    for (const w of wings({ x0: 0.5, span: 3.6, chord: (t) => 3.6 - 2.1 * t, le: (t) => -1.4 + 2.4 * t, y0: -0.4, dihedral: -0.04, thick: 0.09 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.25, span: 1.6, chord: (t) => 1.3 - 0.6 * t, le: (t) => 3.4 + 0.8 * t, y0: 0.85, thick: 0.07 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.6, height: 1.8, chord: (t) => 2.0 - 1.2 * t, le: (t) => 2.8 + 1.4 * t }), M.fin));
    g.add(canopy(-2.6, 0.78, 1.1, 0.46, 0.55, true));
    g.add(nozzle(0, 0.05, 4.9, 0.36, 0.5));
    const f = flame(0, 0.05, 5.1, 0.33);
    g.add(f);
    const missiles = [store(2.6, -0.7, 0.4, LOAD.missile), store(-2.6, -0.7, 0.4, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.65, -0.3, -1.6), new Vector3(0.65, -0.3, -1.6)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-4.1, 0, 2.2), new Vector3(4.1, 0, 2.2)], missiles, len: 10.4 };
    return g;
  },
  // the F-16I Sufa: the chin intake, a blended body with conformal tanks, a big bubble canopy, a dorsal spine
  sufa() {
    const M = mats('sufa'), g = new Group();
    g.add(new Mesh(loft([
      { z: -7.2, w: 0.06, h: 0.06 }, { z: -6.0, w: 0.75, h: 0.8 }, { z: -4.2, w: 1.15, h: 1.25, y: 0.2 }, { z: -2.2, w: 1.5, h: 1.45, y: 0.25 },
      { z: 0.4, w: 2.1, h: 1.35, y: 0.2, p: 2.6 }, { z: 3.0, w: 1.8, h: 1.15, y: 0.1, p: 2.4 }, { z: 5.0, w: 1.1, h: 0.95 }, { z: 6.0, w: 0.95, h: 0.9 },
    ]), M.body));
    // the dorsal spine of the two-seater, and the chin intake
    g.add(new Mesh(loft([{ z: -2.0, w: 0.3, h: 0.2, y: 0.95 }, { z: -1.2, w: 0.8, h: 0.6, y: 0.95 }, { z: 2.6, w: 0.7, h: 0.5, y: 0.7 }, { z: 4.4, w: 0.2, h: 0.15, y: 0.5 }], 12), M.body));
    const chin = new Mesh(loft([{ z: -3.4, w: 1.1, h: 0.75, y: -0.75, p: 3 }, { z: -2.2, w: 1.1, h: 0.75, y: -0.7, p: 3 }, { z: 0.2, w: 0.9, h: 0.5, y: -0.55 }], 14), M.body);
    g.add(chin);
    const mouth = new Mesh(new BoxGeometry(1.0, 0.65, 0.1), new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1 }));
    mouth.position.set(0, -0.75, -3.42);
    g.add(mouth);
    for (const w of wings({ x0: 0.9, span: 4.0, chord: (t) => 4.6 - 3.3 * t, le: (t) => -0.8 + 3.1 * t, y0: 0.05, thick: 0.05 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.8, span: 2.2, chord: (t) => 2.3 - 1.2 * t, le: (t) => 4.0 + 1.0 * t, y0: 0.0, dihedral: -0.08, thick: 0.045 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.75, height: 2.6, chord: (t) => 2.8 - 1.6 * t, le: (t) => 2.8 + 1.6 * t }), M.fin));
    g.add(canopy(-3.6, 0.95, 2.0, 0.55, 0.62, false));
    g.add(nozzle(0, 0.1, 6.1, 0.5, 0.8));
    const f = flame(0, 0.1, 6.5, 0.46, 0xff9a4a);
    g.add(f);
    const missiles = [store(4.95, 0.05, 1.8, LOAD.missile), store(-4.95, 0.05, 1.8, LOAD.missile), store(3.2, -0.3, 1.0, LOAD.missile), store(-3.2, -0.3, 1.0, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-0.85, 0.5, -2.4)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-4.95, 0, 2.6), new Vector3(4.95, 0, 2.6)], missiles, len: 13.4, ace: true };
    return g;
  },
  // the Lavi: canards close behind the canopy, a cranked delta, a chin intake
  lavi() {
    const M = mats('lavi'), g = new Group();
    g.add(new Mesh(loft([
      { z: -7.0, w: 0.05, h: 0.05 }, { z: -5.8, w: 0.7, h: 0.75 }, { z: -3.8, w: 1.15, h: 1.3, y: 0.2 }, { z: -1.6, w: 1.45, h: 1.4, y: 0.2 },
      { z: 1.0, w: 1.6, h: 1.3, y: 0.12, p: 2.4 }, { z: 3.6, w: 1.3, h: 1.1 }, { z: 5.4, w: 0.95, h: 0.95 },
    ]), M.body));
    const chin = new Mesh(loft([{ z: -2.6, w: 1.0, h: 0.7, y: -0.7, p: 3.4 }, { z: -1.2, w: 1.05, h: 0.75, y: -0.65, p: 3 }, { z: 1.2, w: 0.8, h: 0.5, y: -0.5 }], 14), M.body);
    g.add(chin);
    const mouth = new Mesh(new BoxGeometry(0.9, 0.6, 0.1), new MeshStandardMaterial({ color: 0x0c0c0d, roughness: 1 }));
    mouth.position.set(0, -0.7, -2.62);
    g.add(mouth);
    // the cranked delta and the big canards
    for (const w of wings({ x0: 0.7, span: 4.0, chord: (t) => 6.2 - 4.9 * t, le: (t) => -1.0 + 4.6 * t, y0: -0.15, thick: 0.045, n: 5 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 0.7, span: 1.8, chord: (t) => 2.0 - 1.3 * t, le: (t) => -2.4 + 1.4 * t, y0: 0.35, thick: 0.05 })) g.add(new Mesh(w, M.wing));
    g.add(new Mesh(fin({ y0: 0.6, height: 2.5, chord: (t) => 3.0 - 1.9 * t, le: (t) => 2.0 + 2.2 * t }), M.fin));
    g.add(canopy(-3.4, 0.9, 1.4, 0.5, 0.58, false));
    g.add(nozzle(0, 0.05, 5.6, 0.46, 0.7));
    const f = flame(0, 0.05, 6.0, 0.42, 0xff8a3a);
    g.add(f);
    const missiles = [store(4.6, -0.2, 2.0, LOAD.missile), store(-4.6, -0.2, 2.0, LOAD.missile), store(2.8, -0.4, 1.2, LOAD.missile), store(-2.8, -0.4, 1.2, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(0.8, -0.3, -1.6)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-4.7, 0, 3.4), new Vector3(4.7, 0, 3.4)], missiles, len: 12.6 };
    return g;
  },
  // fifth generation: chined nose, faceted body, canted twin tails
  phantom() {
    const M = mats('phantom'), g = new Group();
    g.add(new Mesh(loft([
      { z: -7.6, w: 0.06, h: 0.04 }, { z: -6.4, w: 0.9, h: 0.55, p: 2.6 }, { z: -4.6, w: 1.7, h: 1.1, y: 0.05, p: 3 }, { z: -2.6, w: 2.4, h: 1.4, y: 0.1, p: 3.4 },
      { z: 0.0, w: 2.8, h: 1.45, y: 0.05, p: 4 }, { z: 3.0, w: 2.4, h: 1.25, p: 4 }, { z: 5.0, w: 1.4, h: 1.0, p: 2.6 }, { z: 6.0, w: 1.15, h: 0.95 },
    ], 24), M.body));
    // diamond intakes
    for (const s of [-1, 1]) {
      const it = new Mesh(loft([{ z: -3.0, w: 0.1, h: 0.8, p: 1.2 }, { z: -2.6, w: 0.75, h: 1.0, p: 1.4 }, { z: 0.5, w: 0.7, h: 0.95, p: 1.6 }, { z: 1.6, w: 0.2, h: 0.5 }], 14), M.body);
      it.position.set(s * 1.35, -0.05, 0);
      g.add(it);
    }
    for (const w of wings({ x0: 1.2, span: 4.2, chord: (t) => 5.6 - 3.6 * t, le: (t) => -1.3 + 3.0 * t, y0: -0.05, thick: 0.05 })) g.add(new Mesh(w, M.wing));
    for (const w of wings({ x0: 1.0, span: 2.2, chord: (t) => 2.4 - 1.3 * t, le: (t) => 4.2 + 1.1 * t, y0: 0.0, thick: 0.045 })) g.add(new Mesh(w, M.wing));
    for (const s of [-1, 1]) g.add(new Mesh(fin({ x0: s * 1.1, y0: 0.45, height: 2.4, chord: (t) => 2.6 - 1.3 * t, le: (t) => 2.6 + 1.6 * t, cant: s * 0.42 }), M.fin));
    // the gold-tinted canopy of a stealth fighter
    const cnp = canopy(-3.8, 0.72, 1.6, 0.55, 0.55, false);
    cnp.children[0].material = new MeshStandardMaterial({ color: 0x5a4a22, roughness: 0.05, metalness: 1, transparent: true, opacity: 0.92 });
    g.add(cnp);
    g.add(nozzle(0, 0, 6.2, 0.55, 0.9));
    const f = flame(0, 0, 6.6, 0.5, 0x7fd8ff);
    g.add(f);
    // stealth would carry inside; here the load is hung out to be seen
    const missiles = [store(3.4, -0.35, 1.6, LOAD.missile), store(-3.4, -0.35, 1.6, LOAD.missile), store(2.2, -0.4, 0.9, LOAD.missile), store(-2.2, -0.4, 0.9, LOAD.missile)];
    missiles.forEach((m) => g.add(m));
    const guns = [new Vector3(-1.0, 0.3, -2.4)];
    g.userData = { props: [], flames: [f], guns, tips: [new Vector3(-5.4, 0, 2.6), new Vector3(5.4, 0, 2.6)], missiles, len: 13.6, ace: true };
    return g;
  },
};

/**
 * The bomber: four engines on a long straight wing, a glazed nose, gun
 * turrets top and bottom, bare metal with a black tail band. About 30 m
 * long and 44 m across: big enough to read from a long way off.
 */
export function buildBomber() {
  const S = { top: '#b8bcc0', blot: [], under: '#aeb2b6', metal: 0.75, rough: 0.32, low: false, num: '42', band: '#1c1d20' };
  const M = { body: new MeshStandardMaterial({ map: paintBody(S), roughness: S.rough, metalness: S.metal }), wing: new MeshStandardMaterial({ map: paintWing(S), roughness: S.rough, metalness: S.metal }), fin: new MeshStandardMaterial({ map: paintFin(S), roughness: S.rough, metalness: S.metal }) };
  const g = new Group();
  g.add(new Mesh(loft([
    { z: -15, w: 0.4, h: 0.4 }, { z: -14.2, w: 2.6, h: 2.6 }, { z: -12.5, w: 3.2, h: 3.2 }, { z: 6, w: 3.2, h: 3.2 },
    { z: 11, w: 2.4, h: 2.6, y: 0.3 }, { z: 15, w: 0.9, h: 1.4, y: 0.6 },
  ], 24), M.body));
  const nose = new Mesh(new SphereGeometry(1.45, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(-Math.PI / 2), GLASS());
  nose.position.z = -14.3;
  g.add(nose);
  for (const w of wings({ x0: 1.4, span: 20.5, chord: (t) => 5.2 - 3.0 * t, le: (t) => -3.4 + 1.2 * t, y0: 0.4, dihedral: 0.06, thick: 0.15, n: 6 })) g.add(new Mesh(w, M.wing));
  for (const w of wings({ x0: 0.6, span: 6.5, chord: (t) => 3.4 - 1.6 * t, le: (t) => 11.6 + 0.6 * t, y0: 0.6, thick: 0.1 })) g.add(new Mesh(w, M.wing));
  g.add(new Mesh(fin({ y0: 1.4, height: 6.6, chord: (t) => 5 - 2.6 * t, le: (t) => 9.6 + 2.2 * t, thick: 0.1 }), M.fin));
  const props = [];
  for (const x of [-12.5, -6.5, 6.5, 12.5]) {
    const n = new Mesh(loft([{ z: -2.6, w: 1.5, h: 1.5 }, { z: -1.6, w: 1.7, h: 1.7 }, { z: 2.4, w: 1.4, h: 1.4 }, { z: 4.2, w: 0.5, h: 0.6 }], 14), M.body);
    n.position.set(x, 0.25, -2.0);
    g.add(n);
    const pr = propeller(-4.9, 0.25, 4, 2.4, 0x2a2b2e);
    pr.position.x = x;
    g.add(pr);
    props.push(pr);
  }
  // gun turrets: a dome on the spine, one under the belly, one in the tail
  for (const [y, z, flip] of [[1.6, -6, 1], [-1.6, 2, -1], [1.7, 4, 1]]) {
    const t = new Mesh(new SphereGeometry(0.75, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), GLASS());
    t.position.set(0, y, z); if (flip < 0) t.rotation.x = Math.PI;
    g.add(t);
    const gun = new Mesh(new CylinderGeometry(0.08, 0.08, 1.8, 6).rotateX(Math.PI / 2), DARK());
    gun.position.set(0, y + 0.3 * flip, z - 1);
    g.add(gun);
  }
  g.userData = { props, flames: [], guns: [], tips: [], missiles: [], len: 30 };
  return g;
}

/** A plane of a kind, ready to fly. */
export function buildPlane(kind, paint = 'stock', load = {}) {
  const id = PLANES[kind] ? kind : 'sparrow';
  PAINT = PAINTS[paint] ? paint : 'stock';
  LOAD = { missile: /^m[1-5]$/.test(load.missile || '') ? load.missile : 'm1', gun: GUN_LOOK[load.gun] ? load.gun : 'g1' };
  // a real model where there is one (models.js), else built here
  const g = modelPlane(id, PAINT, { flame, lightFlame: liftJet }) || BUILD[id]();
  // the gun carried, at every muzzle (a model has its own guns, or none to see)
  g.userData.barrels = g.userData.noBarrels ? [] : g.userData.guns.map((v) => barrel(v, LOAD.gun));
  g.userData.barrels.forEach((b) => g.add(b));
  g.userData.load = { ...LOAD };
  // neon (the NEON code): whatever it wears glows, in its own colours
  if (load.neon) {
    // the paint's own colour, as bright as it goes: tubes of light along every edge, and a halo round them
    const S = SCHEMES[id], P = PAINTS[PAINT];
    const tube = new Color(P?.top || S.grad?.[0] || S.top);
    const hsl = {}; tube.getHSL(hsl); tube.setHSL(hsl.h, 1, 0.62);
    const mats = [], segs = [];
    const painted = [];
    g.updateMatrixWorld(true);
    g.traverse((o) => { if (o.isMesh && o.material?.map && o.material.isMeshStandardMaterial) painted.push(o); });
    const a = new Vector3(), b = new Vector3();
    for (const o of painted) {
      const m = o.material.clone();
      m.emissive = new Color(0xffffff); m.emissiveMap = m.map; m.emissiveIntensity = 1.4;
      m.toneMapped = false;
      o.material = m;
      mats.push(m);
      const e = new EdgesGeometry(o.geometry, 28).attributes.position;
      for (let i = 0; i < e.count; i += 2) {
        a.fromBufferAttribute(e, i).applyMatrix4(o.matrixWorld); b.fromBufferAttribute(e, i + 1).applyMatrix4(o.matrixWorld);
        if (a.distanceTo(b) > 0.02) segs.push([a.clone(), b.clone()]);
      }
    }
    const up = new Vector3(0, 1, 0), M = new Matrix4(), q = new Quaternion(), sc = new Vector3(), mid = new Vector3(), dir = new Vector3();
    for (const [r, op] of [[0.045, 1], [0.16, 0.22]]) {
      const im = new InstancedMesh(new CylinderGeometry(r, r, 1, 6, 1, true), new MeshBasicMaterial({ color: tube, transparent: true, opacity: op, blending: AdditiveBlending, depthWrite: false, toneMapped: false }), segs.length);
      segs.forEach(([p0, p1], i) => {
        dir.subVectors(p1, p0); const len = dir.length();
        q.setFromUnitVectors(up, dir.normalize()); mid.addVectors(p0, p1).multiplyScalar(0.5); sc.set(1, len, 1);
        im.setMatrixAt(i, M.compose(mid, q, sc));
      });
      g.add(im);
    }
    g.userData.neon = mats;
  }
  // an elite plane shows it: steady wingtip lights in its own colour
  if (g.userData.ace) {
    const c = new Color(SCHEMES[id].ace || '#6fe6ff');
    for (const tip of g.userData.tips) {
      const l = new Mesh(new SphereGeometry(0.16, 10, 8), new MeshBasicMaterial({ color: c }));
      const h = new Mesh(new SphereGeometry(0.42, 10, 8), new MeshBasicMaterial({ color: c, transparent: true, opacity: 0.35, blending: AdditiveBlending, depthWrite: false }));
      l.position.copy(tip); h.position.copy(tip);
      g.add(l, h);
    }
  }
  // the still parts merged, look by look: what turns, burns or is fired stays its own
  if (!g.userData.neon) {
    const u = g.userData, units = [...(u.missiles || []), ...(u.barrels || [])];
    const own = new Set([...(u.props || []), ...(u.flames || []), ...(u.lift || []), ...(u.ownGear || []), ...units]);
    bakeInPlace(g, (o) => own.has(o));
    for (const m of [...units, ...(u.props || [])]) bakeInPlace(m);
  }
  return g;
}

// ---- far off: one mesh for the whole plane ---------------------------------

// A painted part's colour seen from far off: the average of its texture
const meanOf = new WeakMap();
function meanColor(map) {
  if (meanOf.has(map)) return meanOf.get(map);
  const c = new Color(1, 1, 1);
  try {
    const img = map.image, cv = document.createElement('canvas');
    cv.width = cv.height = 8;
    const x = cv.getContext('2d');
    x.drawImage(img, 0, 0, 8, 8);
    const d = x.getImageData(0, 0, 8, 8).data;
    let r = 0, gr = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) r += d[i], gr += d[i + 1], b += d[i + 2];
    c.setRGB(r / 16320, gr / 16320, b / 16320, SRGBColorSpace);
  } catch {}
  meanOf.set(map, c);
  return c;
}

/**
 * The same plane as a single mesh: every solid part, in its colour, merged
 * (what spins, burns or glows is left out). A plane a few hundred metres off
 * is a handful of pixels, and costs one draw instead of forty.
 */
function farMesh(g) {
  // a model brings its own far copy, a few hundred triangles: built from that
  const src = g.userData.farSource || g;
  src.updateMatrixWorld(true);
  const inv = src === g ? new Matrix4().copy(g.matrixWorld).invert() : new Matrix4(), M = new Matrix4(), skip = new Set([...(g.userData.props || []), ...(g.userData.flames || []), ...(g.userData.lift || [])]);
  const parts = [];
  src.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || Array.isArray(o.material)) return;
    for (let a = o; a && a !== src; a = a.parent) if (skip.has(a) || !a.visible) return;
    const m = o.material;
    if (m.transparent || m.blending === AdditiveBlending || !m.color) return;
    const geo = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone());
    for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal') geo.deleteAttribute(k);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    geo.applyMatrix4(M.multiplyMatrices(inv, o.matrixWorld));
    const c = m.color.clone();
    if (m.map?.image) c.multiply(meanColor(m.map));
    const n = geo.attributes.position.count, col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col[i * 3] = c.r, col[i * 3 + 1] = c.g, col[i * 3 + 2] = c.b;
    geo.setAttribute('color', new BufferAttribute(col, 3));
    parts.push(geo);
  });
  const merged = parts.length ? mergeGeometries(parts) : null;
  parts.forEach((p) => p.dispose());
  if (!merged) return null;
  const mesh = new Mesh(merged, new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
  mesh.name = 'farLook';
  mesh.visible = false;
  return mesh;
}

/**
 * Near or far: the full plane, or its one-mesh stand-in. A margin either way
 * so a plane at the edge does not flicker between the two.
 */
export const FAR_AT = 260;
export function lodPlane(g, dist) {
  const u = g.userData;
  const far = u.far ? dist > FAR_AT - 30 : dist > FAR_AT + 30;
  if (far === !!u.far) return;
  if (far && u.farMesh === undefined) { u.farMesh = farMesh(g); if (u.farMesh) g.add(u.farMesh); }
  if (!u.farMesh) return;
  u.far = far;
  for (const c of g.children) c.visible = c === u.farMesh ? far : !far;
  // back near: what was hidden comes back as it should be
  if (!far) { u.missiles?.forEach((m) => (m.visible = m.userData.shown !== false)); if (u.lift) for (const j of u.lift) j.visible = false; }
}

/** Per frame: props turn, flames burn with the burner, missiles hang while they are there. */
export function animatePlane(g, dt, { boost = false, speed = 60, time = 0, ammo = null, ammoMax = 1, hover = false } = {}) {
  const u = g.userData;
  if (u.far) {
    // far off only the count of missiles is kept, for when it comes back near
    if (ammo !== null && u.missiles?.length) {
      const n = Math.round(u.missiles.length * ammo / Math.max(1, ammoMax || 1) / 2) * 2;
      u.missiles.forEach((m, i) => (m.userData.shown = i < n));
    }
    return;
  }
  // a hover: the jets down roar, the ones behind idle
  if (u.lift) {
    for (const j of u.lift) { j.visible = hover; j.scale.z = 2.6 + Math.sin(time * 37 + j.position.x) * 0.4; }
    for (const f of u.flames) f.visible = !hover;
  }
  for (const p of u.props || []) p.rotation.z += dt * (40 + speed * 0.4);
  // neon breathes
  if (u.neon) { const k = 1.3 + Math.sin(time * 3) * 0.35; for (const m of u.neon) m.emissiveIntensity = k; }
  for (const f of u.flames || []) {
    const k = (boost ? 3.4 : 0.9) * (0.9 + Math.sin(time * 40 + f.position.x) * 0.1);
    f.scale.z += (k - f.scale.z) * Math.min(1, dt * 10);
    f.material.opacity = boost ? 0.95 : 0.45;
  }
  // the missiles under the wings go as they are fired (in pairs, kept even)
  if (ammo !== null && u.missiles?.length) {
    const n = Math.round(u.missiles.length * ammo / Math.max(1, ammoMax || 1) / 2) * 2;
    u.missiles.forEach((m, i) => (m.visible = m.userData.shown = i < n));
  }
}
