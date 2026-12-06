// Where a pilot comes back into the sky. Not a fixed ring: of the spawn
// points round the fighting (arena.js SPAWNS), the one that is safe — no
// enemy within SAFE, none pointing its nose at it — and yet near the fight,
// about IDEAL from the nearest enemy, so a pilot is back in it in half a
// minute rather than lost in a corner of the map or shot on arrival. Facing
// the fight. In teams only the pilot's own side's points are used.
import { ACTION, SPAWNS, yawTo } from './arena.js';
import { forward } from './flight.js';

export const SPAWN = { safe: 550, ideal: 900, aimed: 1100, aimedCos: Math.cos(35 * Math.PI / 180) };

/**
 * `enemies`: those who could shoot the pilot, alive ({ x, y, z, yaw, pitch }).
 * `side`: 'b' or 'r' in teams, '' for everyone against everyone.
 */
export function pickSpawn(enemies, side = '', rand = Math.random) {
  const list = side ? SPAWNS.filter((s) => s.side === side) : SPAWNS;
  let best = null, bestScore = -Infinity;
  for (const s of list) {
    let d = Infinity, aimed = 0;
    for (const e of enemies) {
      const dx = s.x - e.x, dy = s.y - e.y, dz = s.z - e.z, r = Math.hypot(dx, dy, dz);
      d = Math.min(d, r);
      if (r < SPAWN.aimed) {
        const f = forward(e.yaw || 0, e.pitch || 0);
        if ((f.x * dx + f.y * dy + f.z * dz) / (r || 1) > SPAWN.aimedCos) aimed++;
      }
    }
    // no one about: anywhere will do; else near the fight but safe from it
    let score = enemies.length ? (d < SPAWN.safe ? -10000 + d : -Math.abs(d - SPAWN.ideal)) : 0;
    score -= aimed * 500;
    score += (rand() - 0.5) * 200; // so two who go down together are not reunited
    if (score > bestScore) bestScore = score, best = s;
  }
  // facing the fight: the enemies near it, else the nearest, else the middle
  let tx = ACTION.x, tz = ACTION.z, n = 0, sx = 0, sz = 0, near = null, nd = Infinity;
  for (const e of enemies) {
    const r = Math.hypot(e.x - best.x, e.z - best.z);
    if (r < 1600) sx += e.x, sz += e.z, n++;
    if (r < nd) nd = r, near = e;
  }
  if (n) tx = sx / n, tz = sz / n;
  else if (near) tx = near.x, tz = near.z;
  return { x: best.x, y: best.y, z: best.z, yaw: yawTo(best.x, best.z, tx, tz), pitch: 0 };
}
