// Light from a real sky. A photographed panorama (an HDRI: one for noon, one
// for sunset, both from Poly Haven, CC0) is what every shiny surface reflects
// — paint, canopies, glass towers — so they catch a horizon, ground below
// and bright sky above rather than one flat colour. Shrunk to 512×256 (a
// reflection needs no more) and with the photographed sun turned down: the
// game's own sun gives the glint.
import { PMREMGenerator } from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';

/**
 * Where each picture's sun is, round the horizon, as three.js reads the
 * panorama (u = 0.6 in both): turned by `rotFor` to stand where the game's
 * sun does, so the bright side of a reflection is the lit side of the plane.
 */
const SUN_U = { day: 0.6, sunset: 0.6 };
export function rotFor(name, sunDir) {
  const want = Math.atan2(sunDir.z, sunDir.x), has = (SUN_U[name] - 0.5) * Math.PI * 2;
  return has - want;
}

const cache = new Map();
/** The panorama as an environment map, ready for any scene (loaded once). */
export function loadEnv(renderer, name) {
  if (!cache.has(name)) {
    cache.set(name, new Promise((resolve, reject) => {
      new HDRLoader().load(`./env-${name}.hdr`, (tex) => {
        const pm = new PMREMGenerator(renderer);
        const env = pm.fromEquirectangular(tex).texture;
        tex.dispose(); pm.dispose();
        resolve(env);
      }, undefined, reject);
    }));
  }
  return cache.get(name);
}
