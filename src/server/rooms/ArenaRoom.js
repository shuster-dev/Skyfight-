// The arena: everyone against everyone, in one sky.
//
// Who decides what. A pilot's own plane flies on their own screen — waiting a
// round trip for every touch of the stick is what makes a flying game feel
// like mud — and the room checks every pose it is sent against what that
// plane could have flown. Everything that hurts is the room's alone: rounds
// and missiles fly here, hit here, and the kill and its pay are decided here.
//
// Bots fill the sky when it is empty, so a pilot who comes alone has someone
// to fight; they step out as real pilots come in.
import { presence } from '../presence.js';
import { Room } from '@colyseus/core';
import { verifyToken } from '../auth.js';
import { Bomber } from '../boss.js';
import { normalize, payKill, view } from '../pilot.js';
import { GUNS, GUN_ORDER, MISSILES, MISSILE_ORDER, PAINT_ORDER, PLANES, PLANE_ORDER, UPGRADE_ORDER, aimHelp, displayName, levelOf, statsOf, tiersOf, killReward } from '../../shared/planes.js';
import { ARENA, hitsSolid, spawnPoint, surfaceAt, HEAL, HEALS, healAt } from '../../shared/arena.js';
import { pickSpawn } from '../../shared/spawn.js';
import { Q, fly, forward, newBody } from '../../shared/flight.js';
import { ASSIST_SHARE, CREDIT_MS, FLARE, GUN, MISSILE, RAM, REPAIR, RESPAWN, ROUND, ramDamage, aimDir, closestOn, DODGE, dodgeChance, gunTarget, missileHurt, offNose, pickTarget, segmentHit, steerMissile } from '../../shared/combat.js';

/** Every arena open on this server: the admin reaches a pilot in any of them. */
export const ROOMS = new Set();
const TICK_MS = 1000 / 30;
const SNAP_EVERY = 2;          // 15 snapshots a second
const MAX_POSES_PER_SEC = 40;
const IDLE_MS = 20000;
/** Seconds a dropped pilot's plane waits for them to reconnect. */
const RECONNECT_S = 20;
const BOT_NAMES = ['נץ', 'עיט', 'ברק', 'סערה', 'שחף', 'רעם', 'Falcon', 'Ghost', 'Raven', 'Blaze', 'Nomad', 'Hawk', 'Comet', 'Storm'];
/** How many planes the room wants in the air; bots make up the difference. */
/** Every sky has this many planes: bots fill what people do not. Teams are half each. */
export const SKY_SIZE = 10;
/** And at most this many of them bots, graded from easy up to a fair match, never above you. */
export const MAX_BOTS = 7;

const q = (v, k = 10) => Math.round(v * k);
/** Bots' rounds on people count for this much (bots on bots, people on anyone: in full). */
const BOT_VS_PEOPLE = 0.85;
/** How quickly a bot takes in a change of its target's course (1/s): about half a second. */
const BOT_REACT = 2.2;
/** A party: up to this many people flying together in a sky of everyone-for-themselves. */
export const PARTY_MAX = 5;
const INVITE_MS = 30000;
// how a bot likes to fight: how long it will go round with someone before it
// breaks off (s), how long it runs before coming back (s), and how much
// higher than its target it likes to come in from (m)
const BOT_STYLES = {
  boom: { circle: 3.5, extend: 4.5, alt: 140 },
  turn: { circle: 7, extend: 2.5, alt: 0 },
  sniper: { circle: 4.5, extend: 4, alt: 60 },
  hunter: { circle: 5.5, extend: 3, alt: 30 },
};
/** A round's way off true: a little scatter round the aim, as a real gun has. */
function scatter(d, spread = GUN.spread) {
  const a = Math.random() * Math.PI * 2, r = spread * Math.sqrt(Math.random());
  // two directions square to d, to push it off along
  const ux = Math.abs(d.y) < 0.9 ? 0 : 1, uy = Math.abs(d.y) < 0.9 ? 1 : 0;
  let px = d.y * 0 - d.z * uy, py = d.z * ux - d.x * 0, pz = d.x * uy - d.y * ux;
  const pn = Math.hypot(px, py, pz) || 1; px /= pn; py /= pn; pz /= pn;
  const qx = d.y * pz - d.z * py, qy = d.z * px - d.x * pz, qz = d.x * py - d.y * px;
  const x = d.x + (px * Math.cos(a) + qx * Math.sin(a)) * r, y = d.y + (py * Math.cos(a) + qy * Math.sin(a)) * r, z = d.z + (pz * Math.cos(a) + qz * Math.sin(a)) * r;
  const n = Math.hypot(x, y, z);
  return { x: x / n, y: y / n, z: z / n };
}

export class ArenaRoom extends Room {
  maxClients = SKY_SIZE;

  onCreate(opts = {}) {
    ROOMS.add(this);
    this.store = opts.store;
    this.planes = new Map();   // key -> plane
    this.bySession = new Map(); // sessionId -> key
    this.bullets = [];
    this.missiles = [];
    this.startHp = opts.startHp || 0;
    this.healReady = HEALS.map(() => 0); // when each repair pad is ready again
    this.seq = 0;
    this.tickN = 0;
    this.now = Date.now();
    this.rosterDirty = true;
    this.noBots = !!opts.noBots;
    // 'teams': blue against red, no friendly fire; otherwise everyone for themselves
    this.teams = opts.mode === 'teams';
    this.score = { b: 0, r: 0 };
    // rounds: so long, then a podium and a pause (the tests' rooms set their own)
    this.roundLen = (opts.round ?? ROUND.length) * 1000;
    this.roundPause = (opts.roundPause ?? ROUND.pause) * 1000;
    this.roundEnds = 0; this.pauseUntil = 0;
    this.setMetadata({ mode: this.teams ? 'teams' : 'ffa' });
    // the bomber event (server/boss.js); the tests' rooms turn it off or hurry it
    this.bomber = new Bomber(this, opts.boss === false ? { first: Infinity } : opts.bossFirst ? { first: opts.bossFirst, stays: opts.bossStays, hp: opts.bossHp, hpPerPilot: opts.bossHp ? 0 : undefined } : {});
    this.setSimulationInterval((dt) => this.tick(Math.min(dt, 100) / 1000), TICK_MS);

    this.onMessage('pose', (client, m) => this.onPose(client, m));
    this.onMessage('flare', (client) => {
      const p = this.planeOf(client);
      p && this.flare(p);
    });
    this.onMessage('missile', (client) => {
      const p = this.planeOf(client);
      p && this.launch(p);
    });
    // the client felt it hit something: the room calls it if the plane is
    // where the client says, against something solid (a roof the client
    // stops on sits a metre or so above it: hence the slack)
    this.onMessage('crash', (client) => {
      const p = this.planeOf(client);
      if (!p?.alive) return;
      const into = hitsSolid(p.x, p.y, p.z, 4);
      if (into) this.down(p, '', 'crash', into);
    });
    this.onMessage('hello', (client) => this.hello(client));
    this.onMessage('ping', (client, t) => client.send('pong', t));
    // the first-flight lesson: while it runs (a minute at most) bots pick on someone else
    this.onMessage('tut', (client, m) => {
      const p = this.planes.get(this.bySession.get(client.sessionId));
      if (p && !p.bot && !p.tutored) p.learning = m?.on ? this.now + 60000 : 0, p.tutored = !m?.on;
    });
    // parties: an invitation, its answer, and leaving
    this.parties = new Map();  // id -> { id, color, members: Set of plane keys }
    this.invites = new Map();  // invited key -> { from, at }
    this.onMessage('pinvite', (client, m) => this.partyInvite(this.planes.get(this.bySession.get(client.sessionId)), String(m?.to || '')));
    this.onMessage('paccept', (client, m) => this.partyAccept(this.planes.get(this.bySession.get(client.sessionId)), String(m?.from || '')));
    this.onMessage('pdecline', (client) => { const p = this.planes.get(this.bySession.get(client.sessionId)); p && this.invites.delete(p.key); });
    // voice: who has it on, and the handshake between two who both do, passed
    // from one to the other (the voice itself goes straight between them)
    this.onMessage('vc', (client, m) => {
      const p = this.planes.get(this.bySession.get(client.sessionId));
      if (p && !p.bot && p.voice !== !!m?.on) p.voice = !!m?.on, this.rosterDirty = true;
    });
    this.onMessage('rtc', (client, m) => {
      const p = this.planes.get(this.bySession.get(client.sessionId)), t = this.planes.get(String(m?.to || ''));
      if (!p?.voice || !t?.voice || t === p || t.bot) return;
      const d = m?.d;
      if (!d || typeof d !== 'object' || JSON.stringify(d).length > 12000) return;
      this.sendTo(t, 'rtc', { from: p.key, d });
    });
    this.onMessage('pleave', (client) => this.partyLeave(this.planes.get(this.bySession.get(client.sessionId))));
  }

  async onAuth(client, options = {}) {
    const claims = verifyToken(options.token);
    if (!claims) throw new Error('unauthorized');
    const pilot = await this.store.getPilot(claims.sub);
    if (!pilot || !pilot.name) throw new Error('no_pilot');
    // turned away by the admin: blocked, or flying under a name that must go
    if (pilot.banned) throw new Error('banned');
    if (pilot.mustRename) throw new Error('rename');
    normalize(pilot);
    return { id: claims.sub, pilot };
  }

  onJoin(client, _opts, auth) {
    // the same pilot twice (a second tab): the older one leaves
    for (const p of this.planes.values()) if (p.uid === auth.id && p.sid) {
      const old = this.clients.find((c) => c.sessionId === p.sid);
      old?.leave(4000);
      this.drop(p.key);
    }
    const pilot = auth.pilot;
    const p = this.addPlane({ uid: auth.id, sid: client.sessionId, name: displayName(pilot), plane: pilot.plane, paint: pilot.paint, neon: !!pilot.neonOf?.[pilot.plane], level: pilot.level, upgrades: tiersOf(pilot, pilot.plane), arms: pilot.loadout?.[pilot.plane] || {}, pilot, team: this.pickTeam(true) });
    this.bySession.set(client.sessionId, p.key);
    presence.enter(auth.id, this.roomId, this.teams ? 'teams' : 'ffa');
    this.fillBots();
  }

  /**
   * The client is listening: now it is told who it is and put in the air.
   * (Anything sent from onJoin can arrive before the page has said what to
   * do with it, and is lost.)
   */
  hello(client) {
    const p = this.planes.get(this.bySession.get(client.sessionId));
    if (!p || p.greeted) return;
    p.greeted = true;
    client.send('welcome', { key: p.key, stats: p.stats, roster: this.roster(), pilot: view(p.pilot), mode: this.teams ? 'teams' : 'ffa', team: p.team, score: this.score, round: this.roundInfo(), room: this.roomId, pads: this.healReady.map((t) => Math.max(0, Math.ceil((t - Date.now()) / 1000))) });
    this.spawn(p);
    // the king's helicopter takes off: everyone in the sky is told
    const banner = PLANES[p.pilot?.plane]?.banner;
    if (banner) this.broadcast('royal', { name: p.name, text: banner });
    // friends already in this sky hear that you came
    for (const q of this.planes.values()) if (q !== p && q.pilot?.friends?.includes(p.uid)) this.sendTo(q, 'friendIn', { name: p.name });
  }

  async onLeave(client, consented) {
    const key0 = this.bySession.get(client.sessionId), p0 = key0 && this.planes.get(key0);
    // dropped, not gone (a phone between masts, a tunnel): the plane waits a
    // little for its pilot to come back to it
    if (p0 && !consented && !p0.kicked) {
      try {
        p0.away = true;
        await this.allowReconnection(client, RECONNECT_S);
        p0.away = false; p0.poseAt = Date.now(); p0.moveBudget = undefined;
        return;
      } catch { p0.away = false; /* not back in time: it leaves */ }
    }
    const key = this.bySession.get(client.sessionId);
    this.bySession.delete(client.sessionId);
    const p = key && this.planes.get(key);
    if (p?.pilot) this.store.savePilot(p.pilot);
    if (p?.uid) presence.leave(p.uid, this.roomId), presence.seen(p.uid);
    key && this.drop(key);
    this.fillBots();
  }

  async onDispose() {
    ROOMS.delete(this);
    for (const p of this.planes.values()) if (p.uid) presence.leave(p.uid, this.roomId);
    for (const p of this.planes.values()) if (p.pilot) await this.store.savePilot(p.pilot);
  }

  /**
   * The admin sends a pilot out of the sky (4003 kicked, 4004 to choose a new
   * name, 4005 blocked): no waiting for them to come back to the plane.
   */
  sendOff(uid, code) {
    let n = 0;
    for (const p of this.planes.values()) {
      if (p.uid !== uid || !p.sid) continue;
      const c = this.clients.find((c) => c.sessionId === p.sid);
      if (c) p.kicked = true, c.leave(code), n++;
    }
    return n;
  }

  // ---- planes -------------------------------------------------------------

  addPlane({ uid = '', sid = '', name, plane, paint = 'stock', neon = false, level, upgrades = {}, arms = {}, pilot = null, bot = null, team = '' }) {
    const key = (++this.seq).toString(36);
    const stats = statsOf(plane, upgrades, arms);
    // a newcomer's guns are helped onto a target more (fading out by level 10)
    if (!bot) stats.gunAssist *= aimHelp(level), stats.aimHelp = aimHelp(level);
    const p = {
      key, uid, sid, name, plane, paint, neon, team, level, bot, pilot, stats,
      hp: stats.hp, alive: false, respawnAt: 0, shieldUntil: 0,
      ...newBody(spawnPoint(0), stats),
      vel: { x: 0, y: 0, z: 0 },
      firing: false, fireT: 0, gun: 0,
      ammo: stats.missiles, reloadT: 0, flares: stats.flares, flareT: 0,
      lastHurt: 0, damagers: new Map(),
      kills: 0, deaths: 0, streak: 0,
      poseAt: 0, poses: 0, poseWindow: 0, strikes: 0,
    };
    this.planes.set(key, p);
    this.rosterDirty = true;
    return p;
  }

  drop(key) {
    const gone = this.planes.get(key);
    if (gone) this.partyLeave(gone);
    this.invites.delete(key);
    this.planes.delete(key);
    this.bullets = this.bullets.filter((b) => b.owner !== key);
    for (const m of this.missiles) if (m.target === key) m.target = '';
    this.rosterDirty = true;
  }

  planeOf(client) {
    const p = this.planes.get(this.bySession.get(client.sessionId));
    return p && p.alive ? p : null;
  }

  /** Bring a plane in at the spawn point furthest from anyone who can shoot. */
  spawn(p) {
    // safe from the enemies, near the fight, facing it; in teams on its own side
    const best = pickSpawn(this.foes(p).filter((o) => o !== p && o.alive), this.teams ? p.team : '');
    Object.assign(p, newBody(best, p.stats));
    p.q = null;
    // (the tests' pad room sends planes up already hurt)
    p.hp = p.stats.hp * (this.startHp || 1); p.alive = true; p.firing = false;
    p.shieldUntil = this.now + RESPAWN.shield * 1000;
    p.ammo = p.stats.missiles; p.reloadT = 0; p.flares = p.stats.flares; p.flareT = 0;
    p.damagers.clear(); p.lastHurt = 0;
    p.poseAt = Date.now(); p.moveBudget = undefined;
    if (p.bot) p.bot.target = '', p.bot.think = 0;
    const c = p.sid && this.clients.find((x) => x.sessionId === p.sid);
    c && c.send('spawn', { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: 0, shield: RESPAWN.shield, hp: p.hp, ammo: p.ammo, flares: p.flares });
  }

  // ---- what clients say ---------------------------------------------------

  /** A pose from a pilot's own screen: [x, y, z, yaw, pitch, roll, speed, flags]. */
  onPose(client, m) {
    const p = this.planes.get(this.bySession.get(client.sessionId));
    if (!p || !p.alive || !Array.isArray(m) || m.length < 8) return;
    // a flood is ignored, not obeyed
    if (Date.now() - p.poseWindow > 1000) p.poseWindow = Date.now(), p.poses = 0;
    if (++p.poses > MAX_POSES_PER_SEC) return;
    const [x, y, z, yaw, pitch, roll, speed, flags, qx, qy, qz, qw] = m.map(Number);
    if (![x, y, z, yaw, pitch, roll, speed].every(Number.isFinite)) return;
    // the wall clock, not the tick's: two poses can land within one tick
    const now = Date.now();
    // how far it may have come: a budget of distance that fills while time
    // passes (at its top speed and a third, plus the 12 m a pose the old
    // per-pose check allowed at 20 a second) and that each pose spends. A
    // phone's network holds poses back and lets them go in a bunch; the time
    // between them was still flown, so a bunch is not a cheat.
    const fast = p.stats.boost * 1.35 + 240, cap = fast * 1.5;
    p.moveBudget = Math.min(cap, (p.moveBudget ?? cap) + fast * Math.min(1.5, (now - p.poseAt) / 1000));
    p.poseAt = now;
    const d = Math.hypot(x - p.x, y - p.y, z - p.z);
    if (d > p.moveBudget + 12 || Math.hypot(x, z) > ARENA.radius + 160 || y > ARENA.ceiling + 5) {
      // not something that plane could have flown: put it back where it was
      if (process.env.DEBUG_POSE) console.log('[fix]', p.key, { from: [p.x, p.y, p.z], to: [x, y, z], d, budget: p.moveBudget });
      if (++p.strikes > 60) return p.kicked = true, client.leave(4001);
      client.send('fix', { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch });
      return;
    }
    p.moveBudget -= d;
    p.strikes = Math.max(0, p.strikes - 0.5);
    // its velocity from the way it points and its speed, not from the jump
    // between two poses (a bunch of them would make it look like a rocket,
    // and every gun leading it would miss)
    const sp = Math.max(0, Math.min(p.stats.boost * 1.1, speed)), fv = forward(yaw, pitch);
    p.vel.x = fv.x * sp; p.vel.y = fv.y * sp; p.vel.z = fv.z * sp;
    p.x = x; p.y = y; p.z = z;
    p.yaw = yaw; p.pitch = Math.max(-1.58, Math.min(1.58, pitch)); p.roll = roll;
    // the attitude, any way up (loops): as sent, or from the angles
    p.q = [qx, qy, qz, qw].every(Number.isFinite) && Math.abs(Math.hypot(qx, qy, qz, qw) - 1) < 0.05 ? { x: qx, y: qy, z: qz, w: qw } : null;
    p.speed = sp;
    p.firing = !!(flags & 1);
    p.boosting = !!(flags & 2);
    p.hovering = !!(flags & 4) && !!p.stats.vtol;
    // into something solid (a little slack: the client's own check is first)
    const into = hitsSolid(x, y + 1.5, z, 0.5);
    if (into) this.down(p, '', 'crash', into);
  }

  // ---- the tick -----------------------------------------------------------

  tick(dt) {
    this.now = Date.now();
    this.tickN++;
    for (const p of this.planes.values()) {
      if (!p.alive) {
        if (this.now >= p.respawnAt && (p.bot || p.greeted)) this.spawn(p);
        continue;
      }
      if (p.bot) this.botFly(p, dt);
      else if (this.now - p.poseAt > 1000) {
        // a pilot whose screen has gone quiet stops shooting, and after a
        // while is sent back to the hangar rather than left hanging there
        p.firing = false;
        if (!p.away && this.now - p.poseAt > IDLE_MS) { const c = this.clients.find((c) => c.sessionId === p.sid); if (c) p.kicked = true, c.leave(4002); continue; }
      }
      this.heading(p);
      this.repair(p);
      this.guns(p, dt);
      this.reload(p, dt);
      if (p.hp < p.stats.hp && this.now - p.lastHurt > REPAIR.after * 1000) p.hp = Math.min(p.stats.hp, p.hp + REPAIR.perSec * dt);
    }
    this.collisions();
    this.bomber.tick(dt, this.now);
    this.moveBullets(dt);
    this.moveMissiles(dt);
    this.rounds();
    if (this.tickN % 60 === 0) this.fillBots();
    if (this.tickN % SNAP_EVERY === 0) this.snapshot();
    if (this.rosterDirty && this.tickN % 6 === 0) this.rosterDirty = false, this.broadcast('roster', this.roster());
  }

  // ---- rounds ----------------------------------------------------------------

  /** The clock: a round starts with the first person in; at its end, the podium; after the pause, the next. */
  rounds() {
    if (![...this.planes.values()].some((p) => !p.bot)) { this.roundEnds = 0; this.pauseUntil = 0; return; }
    if (!this.roundEnds) return this.startRound(false);
    if (this.pauseUntil) { if (this.now >= this.pauseUntil) this.startRound(true); }
    else if (this.now >= this.roundEnds) this.endRound();
  }

  roundInfo() {
    return this.pauseUntil ? { left: 0, pause: Math.max(0, (this.pauseUntil - this.now) / 1000) }
      : { left: this.roundEnds ? Math.max(0, (this.roundEnds - this.now) / 1000) : this.roundLen / 1000, pause: 0 };
  }

  /** A new round: every score back to nothing, everyone up again from a fresh spawn. */
  startRound(fresh) {
    this.pauseUntil = 0;
    this.roundEnds = this.now + this.roundLen;
    if (fresh) {
      // (nothing from the last round still in the air)
      this.bullets = []; this.missiles = [];
      this.score = { b: 0, r: 0 };
      this.broadcast('score', this.score);
      for (const p of this.planes.values()) {
        p.kills = 0; p.deaths = 0; p.streak = 0;
        if (p.bot || p.greeted) this.spawn(p);
      }
      this.rosterDirty = true;
    }
    this.broadcast('round', this.roundInfo());
  }

  /** Time: the top three, by kills and then fewest deaths, on the podium; the people among them paid. */
  endRound() {
    this.pauseUntil = this.now + this.roundPause;
    const ranked = [...this.planes.values()].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    const top = ranked.slice(0, 3);
    top.forEach((p, i) => {
      if (!p.pilot || p.kills < 1) return;
      const gold = ROUND.prize[i];
      p.pilot.gold += gold;
      this.store.savePilot(p.pilot);
      this.sendTo(p, 'prize', { place: i + 1, gold, pilot: view(p.pilot) });
    });
    const winner = !this.teams ? '' : this.score.b > this.score.r ? 'b' : this.score.r > this.score.b ? 'r' : '';
    this.broadcast('roundEnd', {
      top: top.map((p) => ({ key: p.key, name: p.name, plane: p.plane, kills: p.kills, deaths: p.deaths, bot: !!p.bot, team: p.team })),
      winner, score: this.score, pause: this.roundPause / 1000,
    });
  }

  guns(p, dt) {
    const every = 1 / p.stats.rate;
    if (!p.firing) { p.fireT = Math.min(every, p.fireT + dt); return; }
    p.fireT += dt;
    const others = this.targets(p);
    while (p.fireT >= every) {
      p.fireT -= every;
      const f = forward(p.yaw, p.pitch);
      // the aim help is for people: a bot gets a sliver of it
      // a person's gun helps them onto a target in its own cone: wider the better the gun
      const target = p.bot ? pickTarget(p, others, GUN.assistCone * 0.4, p.stats.gunRange) : gunTarget(p, others, p.stats.gunAssist, p.stats.gunRange);
      // a bot leads its target by the way it has been flying the last half
      // second or so, not the way it is flying now: break hard, and the
      // stream goes where you were going
      const d = scatter(aimDir(p, p.bot && target?.vel ? { ...target, vel: p.bot.seen || target.vel } : target), p.bot ? GUN.botSpread : p.stats.gunSpread);
      // from the wing the barrel is on, alternating
      const side = (p.gun++ % 2 ? 1 : -1) * 2.2, rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
      this.bullets.push({
        owner: p.key, team: p.team, party: p.party || '', t: 0, dmg: p.stats.dmg, r: p.bot ? GUN.botHitR : GUN.hitR * (1 + ((p.stats.aimHelp || 1) - 1) * 0.5), life: p.stats.gunRange / GUN.speed,
        x: p.x + f.x * 5 + rx * side, y: p.y + f.y * 5, z: p.z + f.z * 5 + rz * side,
        vx: d.x * GUN.speed + f.x * p.speed, vy: d.y * GUN.speed + f.y * p.speed, vz: d.z * GUN.speed + f.z * p.speed,
      });
    }
  }

  /** Flares out: every missile on this plane's tail may go for them instead. */
  flare(p) {
    if (p.flares < 1) return;
    p.flares--;
    let pulled = 0;
    for (const m of this.missiles) {
      if (m.target !== p.key) continue;
      // some seekers need more than one flare: each counts, the last may fool it
      if ((m.flared = (m.flared || 0) + 1) < (m.shake || 1)) continue;
      // past what it needs for certain, it is fooled; before that, one time in two
      const odds = m.shakeSure ? (m.flared >= m.shakeSure ? 1 : 0.5) : FLARE.decoy * (m.shake > 1 ? 1 : 1 - (m.ccm || 0));
      if (Math.random() >= odds) continue;
      // it goes for the flare, falling away behind, and bursts on it
      m.target = ''; m.ignore = p.key; pulled++;
      m.decoy = { x: p.x - p.vel.x * 0.15, y: p.y - 2, z: p.z - p.vel.z * 0.15, vx: p.vel.x * 0.25, vy: -4, vz: p.vel.z * 0.25, t: 0 };
    }
    this.broadcast('flare', { k: p.key });
    this.sendTo(p, 'flared', { flares: p.flares, pulled });
  }

  reload(p, dt) {
    if (p.flares < p.stats.flares) {
      p.flareT += dt;
      if (p.flareT >= p.stats.flareReload) p.flares++, p.flareT = 0;
    }
    if (p.ammo >= p.stats.missiles) return void (p.reloadT = 0);
    p.reloadT += dt;
    if (p.reloadT >= p.stats.reload) p.ammo++, p.reloadT = 0;
  }

  moveBullets(dt) {
    const alive = [...this.planes.values()].filter((p) => p.alive);
    const keep = [];
    for (const b of this.bullets) {
      const nx = b.x + b.vx * dt, ny = b.y + b.vy * dt, nz = b.z + b.vz * dt;
      let hit = null, tBest = 2;
      for (const p of alive) {
        if (p.key === b.owner || (b.team && p.team === b.team) || (b.party && p.party === b.party)) continue; // teammates' (and party mates') rounds pass through
        // where the target was when the shooter saw it is a little behind
        // where it is: the sphere is fat enough to cover that
        const t = segmentHit(b.x, b.y, b.z, nx, ny, nz, p.x, p.y, p.z, b.r || GUN.hitR);
        if (t >= 0 && t < tBest) tBest = t, hit = p;
      }
      if (hit) {
        // bots hit people a little softer than people hit each other
        const soft = !hit.bot && this.planes.get(b.owner)?.bot ? BOT_VS_PEOPLE : 1;
        this.hurt(hit, b.owner, b.dmg * soft, 'guns');
        continue;
      }
      if (b.owner !== 'boss' && this.bomber.hitBy(b.x, b.y, b.z, nx, ny, nz)) { this.bomber.hurt(b.owner, b.dmg); continue; }
      b.x = nx; b.y = ny; b.z = nz; b.t += dt;
      // a round stops in whatever solid thing it flies into
      if (b.t < (b.life || GUN.life) && (b.y > 270 || !hitsSolid(b.x, b.y, b.z, 0))) keep.push(b);
    }
    this.bullets = keep;
  }

  launch(p) {
    if (p.ammo < 1) return;
    // some racks fire a missile at most every so often
    if (p.stats.launchGap && this.now - (p.launchedAt || 0) < p.stats.launchGap * 1000) return;
    p.launchedAt = this.now;
    const target = pickTarget(p, this.targets(p), MISSILE.lockCone, p.stats.mRange);
    p.ammo--;
    const f = forward(p.yaw, p.pitch);
    // its model's flight and punch; fuel for half again its reach
    const st = p.stats;
    // it leaves at the plane's own speed plus its motor's: always faster than whoever it is after
    const speed = st.mSpeed + Math.max(0, p.speed || 0);
    // (a bot's seeker is half as hard to fool: flares and a late break work better on a bot's missile)
    const m = { id: (++this.seq).toString(36), owner: p.key, target: target?.key || '', t: 0, speed, turn: st.mTurn, dmg: st.mDmg, ccm: (st.mCcm || 0) * (p.bot ? 0.5 : 1), shake: st.shake || 1, shakeSure: st.shakeSure || 0, oneShot: !!st.oneShot, life: Math.min(16, (st.mRange * 2.5) / speed), x: p.x + f.x * 4, y: p.y + f.y * 4 - 1, z: p.z + f.z * 4, yaw: p.yaw, pitch: p.pitch };
    this.missiles.push(m);
    if (target?.sid) this.sendTo(target, 'incoming', { from: p.key });
    const me = p.sid && this.clients.find((c) => c.sessionId === p.sid);
    me && me.send('fired', { target: m.target, ammo: p.ammo });
  }

  moveMissiles(dt) {
    const keep = [];
    for (const m of this.missiles) {
      const px = m.x, py = m.y, pz = m.z;
      const d = m.decoy;
      if (d) {
        d.t += dt; d.vy -= 9 * dt;
        d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
      }
      const prey = m.target === 'boss' ? this.bomber.target : this.planes.get(m.target);
      steerMissile(m, d ? { x: d.x, y: d.y, z: d.z, alive: true } : prey, dt);
      m.t += dt;
      if (prey && prey.key !== 'boss') this.dodge(m, prey);
      if (d && (d.t > 2.4 || Math.hypot(d.x - m.x, d.y - m.y, d.z - m.z) < 8)) {
        // on the flare: it bursts there, harmless to the one who threw it
        this.burst(m, { x: m.x, y: m.y, z: m.z });
        continue;
      }
      // the fuse: the first plane it passes close by, whoever it is
      let at = null;
      if (m.t > MISSILE.arm) {
        let best = 2;
        for (const p of this.planes.values()) {
          if (!p.alive || p.key === m.owner || p.key === m.ignore) continue;
          const t = closestOn(px, py, pz, m.x, m.y, m.z, p.x, p.y, p.z);
          const x = px + (m.x - px) * t, y = py + (m.y - py) * t, z = pz + (m.z - pz) * t;
          if (t < best && Math.hypot(p.x - x, p.y - y, p.z - z) < MISSILE.fuse) best = t, at = { x, y, z };
        }
        if (!at && this.bomber.hitBy(px, py, pz, m.x, m.y, m.z, 4)) at = { x: m.x, y: m.y, z: m.z, boss: true };
      }
      if (at) {
        this.burst(m, at);
        if (at.boss) this.bomber.hurt(m.owner, m.dmg);
        continue;
      }
      if (m.t > (m.life || MISSILE.life) || hitsSolid(m.x, m.y, m.z, 0)) {
        this.broadcast('boom', [q(m.x), q(m.y), q(m.z)]);
        continue;
      }
      keep.push(m);
    }
    this.missiles = keep;
  }

  /** Through a repair pad that is ready, short of anything: health, missiles and flares all back to full. */
  repair(p) {
    const short = p.hp < p.stats.hp || p.ammo < p.stats.missiles || p.flares < p.stats.flares;
    if (!short) return;
    const i = healAt(p.x, p.y, p.z);
    if (i < 0 || this.now < (this.healReady[i] || 0)) return;
    this.healReady[i] = this.now + HEAL.every * 1000;
    // everything back: the airframe, the missiles on the rails, the flares
    const was = p.hp;
    p.hp = p.stats.hp;
    p.ammo = p.stats.missiles; p.reloadT = 0;
    p.flares = p.stats.flares; p.flareT = 0;
    this.sendTo(p, 'healed', { hp: Math.round(p.hp), gain: Math.round(p.hp - was), ammo: p.ammo, flares: p.flares });
    this.broadcast('pad', { i, s: HEAL.every });
  }

  /** A missile goes off: everyone near takes some, the nearest the most. */
  burst(m, at) {
    this.broadcast('boom', [q(at.x), q(at.y), q(at.z)]);
    for (const p of [...this.planes.values()]) {
      if (!p.alive || p.key === m.owner || p.key === m.ignore) continue;
      const d = Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z);
      // a one-shot missile: the plane it was after goes down, whatever is left of it
      const dmg = m.oneShot && p.key === m.target && d <= MISSILE.blast ? p.hp + 1 : missileHurt(d, m.dmg, p.stats.hp);
      if (dmg > 0) this.hurt(p, m.owner, dmg, 'missile');
    }
  }

  /** Where each plane's nose has been pointing, the last moment or so: a hard break shows in it. */
  heading(p) {
    const f = forward(p.yaw, p.pitch), h = (p.hdg ||= []);
    h.push([this.now, f.x, f.y, f.z]);
    while (h.length > 2 && this.now - h[1][0] > DODGE.over * 1000) h.shift();
  }

  /** How far the nose has swung over the last DODGE.over seconds, radians. */
  broke(p) {
    const h = p.hdg;
    if (!h || h.length < 2) return 0;
    const [, ax, ay, az] = h[0], [, bx, by, bz] = h[h.length - 1];
    return Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz)));
  }

  /**
   * The missile closing on its prey: a hard break inside the window may
   * shake it off. It then flies on past, blind, and will not go off by the
   * one it lost.
   */
  dodge(m, p) {
    if (m.tried || m.shake > 1) return; // only flares shake a seeker like that
    const d = Math.hypot(p.x - m.x, p.y - m.y, p.z - m.z);
    if (d > DODGE.far || d < DODGE.near || this.broke(p) < DODGE.turn) return;
    m.tried = true;
    if (Math.random() >= dodgeChance(d) * (1 - (m.ccm || 0))) return;
    m.target = ''; m.ignore = p.key;
    this.sendTo(p, 'dodged', { d: Math.round(d) });
    const by = this.planes.get(m.owner);
    by && this.sendTo(by, 'missed', { v: p.key });
  }

  // ---- planes meeting in the air ------------------------------------------

  /**
   * Any two planes that have flown into each other. Both are hurt by the
   * speed they met at; one that survives is credited with the other (a ram
   * is a kill), and when both go down nobody is paid.
   */
  collisions() {
    const list = [...this.planes.values()].filter((p) => p.alive && this.now >= p.shieldUntil);
    this.rammed ||= new Map();
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (!a.alive || !b.alive) continue;
        const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
        if (dx * dx + dy * dy + dz * dz > RAM.r * RAM.r) continue;
        const pair = a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`;
        if (this.now - (this.rammed.get(pair) || 0) < RAM.cooldown) continue;
        this.rammed.set(pair, this.now);
        const closing = Math.hypot(a.vel.x - b.vel.x, a.vel.y - b.vel.y, a.vel.z - b.vel.z);
        const dmg = ramDamage(closing);
        const mid = [q((a.x + b.x) / 2), q((a.y + b.y) / 2), q((a.z + b.z) / 2)];
        this.broadcast('ram', { a: a.key, b: b.key, d: Math.round(dmg), at: mid });
        if (dmg >= a.hp && dmg >= b.hp) {
          // both gone: a collision, nobody's kill
          a.damagers.delete(b.key); b.damagers.delete(a.key);
          a.hp = b.hp = 0;
          this.down(a, '', 'collision');
          this.down(b, '', 'collision');
          continue;
        }
        this.hurt(a, b.key, dmg, 'collision');
        this.hurt(b, a.key, dmg, 'collision');
      }
    }
    if (this.rammed.size > 400) for (const [k, t] of this.rammed) if (this.now - t > RAM.cooldown) this.rammed.delete(k);
  }

  // ---- hurting and going down --------------------------------------------

  hurt(p, by, dmg, how) {
    // (between rounds no one is hurt: the podium is up)
    if (!p.alive || this.now < p.shieldUntil || this.pauseUntil) return;
    const from = this.planes.get(by);
    if (this.teams && how !== 'collision' && from && from.team === p.team) return;
    // a party flies together: no harm from one to another
    if (how !== 'collision' && from?.party && from.party === p.party) return;
    p.hp -= dmg;
    p.lastHurt = this.now;
    const d = p.damagers.get(by) || { dmg: 0, at: 0 };
    d.dmg += dmg; d.at = this.now;
    p.damagers.set(by, d);
    const shooter = this.planes.get(by);
    shooter && this.sendTo(shooter, 'hit', { v: p.key, d: Math.round(dmg), how, hp: Math.max(0, Math.round((p.hp / p.stats.hp) * 100)) });
    this.sendTo(p, 'hurt', { by, d: Math.round(dmg), hp: Math.max(0, Math.round(p.hp)), how });
    if (shooter?.bot) shooter.bot.lastHit = this.now;
    if (p.bot) p.bot.hurtAt = this.now, p.bot.attacker = by;
    if (p.hp <= 0) this.down(p, by, how);
  }

  /**
   * A plane goes down. Whoever did it is paid; so is anyone who did a fair
   * share of it. A crash with someone on your tail is their kill.
   */
  down(p, by, how, into = '') {
    if (!p.alive) return;
    p.alive = false; p.hp = 0; p.firing = false;
    p.respawnAt = this.now + RESPAWN.delay * 1000;
    p.deaths++; p.streak = 0;
    if (p.pilot) p.pilot.deaths++, this.store.savePilot(p.pilot);
    const recent = [...p.damagers.entries()].filter(([, d]) => this.now - d.at < CREDIT_MS);
    if (!by && recent.length) by = recent.sort((a, b) => b[1].at - a[1].at)[0][0];
    const killer = by && this.planes.get(by);
    const assists = recent.filter(([k, d]) => k !== by && d.dmg >= p.stats.hp * ASSIST_SHARE).map(([k]) => this.planes.get(k)).filter(Boolean);
    const victim = { level: p.level, bot: !!p.bot };
    if (killer && killer !== p) {
      killer.kills++; killer.streak++;
      if (this.teams && killer.team && killer.team !== p.team) this.score[killer.team]++, this.broadcast('score', this.score);
      this.pay(killer, victim, { streak: killer.streak - 1 });
    }
    for (const a of assists) this.pay(a, victim, { assist: true });
    p.damagers.clear();
    this.broadcast('down', { v: p.key, k: killer && killer !== p ? killer.key : by === 'boss' ? 'boss' : '', how, into, a: assists.map((a) => a.key), x: q(p.x), y: q(p.y), z: q(p.z) });
    this.rosterDirty = true;
  }

  pay(p, victim, opt) {
    if (p.pilot) {
      const r = payKill(p.pilot, victim, opt);
      p.level = p.pilot.level;
      p.pilot.best = Math.max(p.pilot.best || 0, p.streak);
      this.store.savePilot(p.pilot);
      this.sendTo(p, 'reward', { ...r, assist: !!opt.assist, streak: p.streak, pilot: view(p.pilot) });
    } else if (p.bot) {
      // bots grow a little too, so a long-lived one is a real threat
      p.bot.xp += killReward(victim.level, { bot: victim.bot, ...opt }).xp;
      // (but never past the person they were made for)
      const cap = Math.max(1, (this.planes.get(p.bot.forKey)?.level || 30) - 1);
      p.level = Math.min(cap, Math.max(p.level, levelOf(p.bot.xp)));
    }
  }

  sendTo(p, type, msg) {
    if (!p?.sid) return;
    const c = this.clients.find((x) => x.sessionId === p.sid);
    c && c.send(type, msg);
  }

  // ---- what everyone sees -------------------------------------------------

  snapshot() {
    const ps = [];
    for (const p of this.planes.values()) {
      const flags = (p.alive ? 1 : 0) | (p.firing ? 2 : 0) | (p.boosting ? 4 : 0) | (this.now < p.shieldUntil ? 8 : 0) | (p.hovering ? 16 : 0);
      const a = p.q || Q.euler(p.yaw, p.pitch, p.roll);
      ps.push([p.key, q(p.x), q(p.y), q(p.z), q(p.yaw, 1000), q(p.pitch, 1000), q(p.roll, 1000), Math.round(Math.max(0, p.hp) / p.stats.hp * 100), flags, q(p.speed), q(a.x, 1000), q(a.y, 1000), q(a.z, 1000), q(a.w, 1000)]);
    }
    const ms = this.missiles.map((m) => [m.id, q(m.x), q(m.y), q(m.z), q(m.yaw, 1000), q(m.pitch, 1000), m.target, Math.round(m.speed || MISSILE.speed)]);
    this.broadcast('s', { t: this.now, p: ps, m: ms, b: this.bomber.snap() });
  }

  /** What this plane's guns and missiles may go for: its foes, and the bomber. */
  targets(p) {
    const t = this.foes(p), b = this.bomber.target;
    return b ? [...t, b] : t;
  }

  /** Who this plane may shoot at: everyone, or in teams the other side. */
  foes(p) {
    const all = [...this.planes.values()];
    return this.teams ? all.filter((o) => o.team !== p.team) : all.filter((o) => !p.party || o.party !== p.party);
  }

  // ---- parties ------------------------------------------------------------
  // In a sky of everyone-for-themselves, up to five people can fly as one:
  // they cannot hurt each other, and everyone sees them in their party's
  // colour. A party lasts as long as its people stay in this sky.

  partyInvite(p, to) {
    const t = this.planes.get(to);
    if (!p || !t || this.teams || p.bot || t.bot || t === p) return;
    const mine = p.party && this.parties.get(p.party);
    if (mine && mine.members.has(t.key)) return;
    if (mine && mine.members.size >= PARTY_MAX) return void this.sendTo(p, 'party', { error: 'full' });
    this.invites.set(t.key, { from: p.key, at: this.now });
    this.sendTo(t, 'pinvite', { from: p.key, name: p.name });
    this.sendTo(p, 'party', { invited: t.key });
  }

  partyAccept(p, from) {
    const inv = p && this.invites.get(p.key);
    const f = this.planes.get(from);
    if (!inv || inv.from !== from || !f || this.now - inv.at > INVITE_MS) return void (p && this.sendTo(p, 'party', { error: 'expired' }));
    this.invites.delete(p.key);
    let party = f.party && this.parties.get(f.party);
    if (party && party.members.size >= PARTY_MAX) return void this.sendTo(p, 'party', { error: 'full' });
    if (p.party) this.partyLeave(p);
    if (!party) {
      // a colour no other party in this sky is wearing
      const used = new Set([...this.parties.values()].map((x) => x.color));
      let color = 0;
      while (used.has(color)) color++;
      party = { id: (++this.seq).toString(36), color, members: new Set() };
      this.parties.set(party.id, party);
      party.members.add(f.key); f.party = party.id;
    }
    party.members.add(p.key); p.party = party.id;
    this.rosterDirty = true;
    for (const k of party.members) { const m = this.planes.get(k); m && this.sendTo(m, 'party', { joined: p.key }); }
  }

  partyLeave(p) {
    const party = p?.party && this.parties.get(p.party);
    if (!party) return;
    party.members.delete(p.key);
    p.party = '';
    // one left alone is not a party
    if (party.members.size < 2) {
      for (const k of party.members) { const m = this.planes.get(k); if (m) m.party = '', this.sendTo(m, 'party', { ended: true }); }
      this.parties.delete(party.id);
    } else for (const k of party.members) { const m = this.planes.get(k); m && this.sendTo(m, 'party', { left: p.key }); }
    this.rosterDirty = true;
  }

  /** The side a newcomer joins: fewer people first, then fewer planes. */
  pickTeam(human) {
    if (!this.teams) return '';
    const n = { b: 0, r: 0 }, h = { b: 0, r: 0 };
    for (const p of this.planes.values()) if (p.team) n[p.team]++, p.bot || h[p.team]++;
    if (human && h.b !== h.r) return h.b < h.r ? 'b' : 'r';
    return n.b <= n.r ? 'b' : 'r';
  }

  roster() {
    return [...this.planes.values()].map((p) => ({ key: p.key, name: p.name, plane: p.plane, paint: p.paint, neon: !!p.neon, gun: p.stats.gun, missile: p.stats.missile, team: p.team, level: p.level, bot: !!p.bot, kills: p.kills, deaths: p.deaths, streak: p.streak, v: !!p.voice, party: p.party || '', pc: p.party ? this.parties.get(p.party)?.color ?? -1 : -1 }));
  }

  // ---- bots ---------------------------------------------------------------

  /**
   * Keep the sky at SKY_SIZE planes: a bot for every seat no person has —
   * two pilots in, eight bots. In teams each side is kept at half, so a
   * person who joins blue sends a blue bot home. With nobody in, no bots.
   */
  fillBots() {
    const all = [...this.planes.values()];
    const humans = all.filter((p) => !p.bot);
    const sides = this.teams ? ['b', 'r'] : [''];
    const seats = this.teams ? SKY_SIZE / 2 : SKY_SIZE;
    const people = Object.fromEntries(sides.map((side) => [side, humans.filter((p) => !this.teams || p.team === side).length]));
    const want = Object.fromEntries(sides.map((side) => [side, this.noBots || !humans.length ? 0 : Math.max(0, seats - people[side])]));
    // no more than MAX_BOTS in all: taken from the bigger side, so teams stay even
    const size = (side) => people[side] + want[side];
    while (sides.reduce((n, side) => n + want[side], 0) > MAX_BOTS) {
      const side = sides.slice().sort((a, b) => size(b) - size(a) || want[b] - want[a])[0];
      want[side]--;
    }
    for (const side of sides) {
      const mine = (p) => !this.teams || p.team === side;
      const bots = all.filter((p) => p.bot && mine(p));
      // the one doing worst goes home first
      bots.sort((a, b) => a.kills - b.kills);
      while (bots.length > want[side]) this.drop(bots.shift().key);
      for (let n = bots.length; n < want[side]; n++) this.addBot(side, humans);
    }
    this.rebalanceBots(humans);
  }

  /**
   * Each person in the sky has a share of the bots made for them, at their
   * own level: the newcomer's are newcomers, the ace's are aces. When people
   * come and go the shares drift apart; a bot that is down (between lives,
   * so nobody sees it vanish) is then remade for whoever has fewest.
   */
  rebalanceBots(humans) {
    if (!humans.length) return;
    // a bot can be remade where nobody sees it go: down between lives, or out
    // of any fight (not hurt lately, no person near it)
    const unseen = (b) => !b.alive || (this.now - (b.lastHurt || 0) > 8000 && humans.every((h) => !h.alive || Math.hypot(h.x - b.x, h.y - b.y, h.z - b.z) > 700));
    // a few at a time: orphans first (their person left), then from the best-served
    for (let n = 0; n < 3; n++) {
      const list = [...this.planes.values()].filter((p) => p.bot);
      const sh = new Map(humans.map((h) => [h.key, 0]));
      for (const b of list) if (sh.has(b.bot.forKey)) sh.set(b.bot.forKey, sh.get(b.bot.forKey) + 1);
      const c = [...sh.values()], h0 = Math.max(...c), l0 = Math.min(...c);
      const out = list.find((b) => !sh.has(b.bot.forKey) && unseen(b)) || (h0 - l0 >= 2 && list.find((b) => sh.get(b.bot.forKey) === h0 && unseen(b)));
      if (!out) return;
      const team = out.team;
      this.drop(out.key);
      this.addBot(team, humans);
    }
  }

  /**
   * A bot of its own make, for one person in the sky (the one with fewest
   * bots of their own). Each person's bots are a ladder, from easy up to
   * about a fair match and never above them: the first a good few levels
   * under, slow to aim; the last a level or so under, sharp. The plane,
   * upgrades and weapons follow the bot's level, the pilot's eye its rung.
   */
  addBot(team, humans) {
    const share = new Map(humans.map((h) => [h.key, 0]));
    for (const b of this.planes.values()) if (b.bot && share.has(b.bot.forKey)) share.set(b.bot.forKey, share.get(b.bot.forKey) + 1);
    const forH = humans.slice().sort((a, b) => share.get(a.key) - share.get(b.key) || a.level - b.level)[0];
    const lv = forH?.level || 1;
    const used = new Set([...this.planes.values()].map((p) => p.name));
    const free = BOT_NAMES.filter((x) => !used.has(x));
    const name = free[Math.floor(Math.random() * free.length)] || 'Bot';
    // the lowest rung of this person's ladder not yet taken: 0 is the easiest
    const rungs = new Set([...this.planes.values()].filter((b) => b.bot && b.bot.forKey === forH?.key).map((b) => b.bot.rung));
    let rung = 0;
    while (rungs.has(rung)) rung++;
    const d = Math.min(1, rung / (MAX_BOTS - 1));
    const level = Math.max(1, Math.min(30, lv - 1 - Math.round((1 - d) * 6) - Math.floor(Math.random() * 2)));
    const pick = (list) => list[Math.floor(Math.random() * list.length)];
    // one of the last few planes its level opens, not a starter at level 25
    const plane = pick(PLANE_ORDER.filter((k) => PLANES[k].level <= level).slice(-4));
    // a tier or two short of what the level allows, or right up to it
    const top = Math.min(5, Math.floor(level / 4));
    const upgrades = Object.fromEntries(UPGRADE_ORDER.map((k) => [k, Math.max(0, top - Math.floor(Math.random() * 3))]));
    const arms = { gun: pick(GUN_ORDER.filter((k) => GUNS[k].level <= level)), missile: pick(MISSILE_ORDER.filter((k) => MISSILES[k].level <= level)) };
    // some bots fly in paint, as pilots who have earned it would
    const paint = Math.random() < 0.4 ? PAINT_ORDER[1 + Math.floor(Math.random() * (PAINT_ORDER.length - 2))] : 'stock';
    // the eye: a beginner's bots are clumsy whatever their rung; a veteran's go from fair to sharp
    const skill = Math.min(0.62, 0.22 + 0.2 * Math.min(1, lv / 20) + 0.2 * d + Math.random() * 0.06);
    const p = this.addPlane({ team, name, plane, paint, level, upgrades, arms, bot: { forKey: forH?.key || '', rung, xp: 0, skill, target: '', think: 0, jink: 0, jinkDir: 1, hurtAt: 0, style: pick(Object.keys(BOT_STYLES)), mode: 'attack', modeT: 0, circleT: 0, side: Math.random() < 0.5 ? -1 : 1 } });
    this.spawn(p);
  }

  /**
   * A bot's stick. It picks someone, chases where they will be, fires when
   * they are in front of it, breaks off when hit, and above all does not fly
   * into the ground.
   */
  botFly(p, dt) {
    const ai = p.bot;
    ai.think -= dt;
    let t = ai.target === 'boss' ? this.bomber.target : this.planes.get(ai.target);
    if (ai.think <= 0 || !t || !t.alive) {
      ai.think = 1.5 + Math.random() * 1.5;
      // the nearest, but one already hunted by others counts as further:
      // a pack of bots on one pilot is no fun for that pilot
      const hunted = new Map();
      for (const o of this.planes.values()) if (o.bot && o !== p && o.bot.target) hunted.set(o.bot.target, (hunted.get(o.bot.target) || 0) + 1);
      let best = null, bestD = Infinity;
      for (const o of this.planes.values()) {
        if (o === p || !o.alive || this.now < o.shieldUntil || (this.teams && o.team === p.team)) continue;
        // someone on their first flight, learning the stick: left alone a while
        if (this.now < (o.learning || 0)) continue;
        // a fight of its own size: the further apart in level, the further off it seems
        const gap = Math.max(0, Math.abs((o.level || 1) - (p.level || 1)) - 3);
        const d = Math.hypot(o.x - p.x, o.y - p.y, o.z - p.z) * (1 + (o.bot ? 0.8 : 1.6) * (hunted.get(o.key) || 0)) * (1 + gap * 0.35);
        if (d < bestD) bestD = d, best = o;
      }
      // the bomber, now and then, when it is about and not too far
      const bb = this.bomber.target;
      if (bb && Math.random() < 0.35 && Math.hypot(bb.x - p.x, bb.z - p.z) < 1000) best = bb;
      // whoever is shooting at it, if they are close
      const att = this.planes.get(ai.attacker);
      if (att?.alive && this.now - ai.hurtAt < 4000 && Math.random() < 0.5) best = att;
      if ((best?.key || '') !== ai.target) ai.seen = null;
      ai.target = best?.key || '';
      t = best;
    }
    const input = { turn: 0, climb: 0, boost: false };
    let fire = false;
    // what the bot has made of its target's flight: it catches up with a
    // change of course over about half a second (its reaction)
    if (t?.vel) {
      const k = Math.min(1, dt * BOT_REACT), s0 = (ai.seen ||= { ...t.vel });
      s0.x += (t.vel.x - s0.x) * k; s0.y += (t.vel.y - s0.y) * k; s0.z += (t.vel.z - s0.z) * k;
    }
    // the stick towards a heading, with a worse pilot's hand a little off
    const steer = (wantYaw, wantPitch) => {
      const wobble = (1 - ai.skill) * 0.35 * Math.sin(this.now / 700 + p.key.charCodeAt(0));
      const dy = Math.atan2(Math.sin(wantYaw + wobble - p.yaw), Math.cos(wantYaw + wobble - p.yaw));
      input.turn = Math.max(-1, Math.min(1, -dy * 2.4));
      input.climb = Math.max(-1, Math.min(1, (wantPitch - p.pitch) * 2.4));
    };
    const style = BOT_STYLES[ai.style] || BOT_STYLES.hunter;
    if (t) {
      const dist = Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z);
      const off = offNose(p, p.yaw, p.pitch, t);
      if (ai.mode === 'break') {
        ai.modeT -= dt;
        input.turn = ai.breakDir; input.climb = ai.breakClimb; input.boost = p.fuel > 0.3;
        if (ai.modeT <= 0) ai.mode = 'attack';
      } else if (ai.mode === 'extend') {
        // run: away and up, fast, then turn back and come in again from
        // another side — not chase its tail round and round
        ai.modeT -= dt;
        // someone sitting on its tail: no straight line for them to shoot
        // down — weave, and if they stay there, turn round and fight them
        let chaser = null;
        for (const o of this.planes.values()) {
          if (o === p || !o.alive || (this.teams && o.team === p.team)) continue;
          if (Math.hypot(o.x - p.x, o.y - p.y, o.z - p.z) < 550 && offNose(o, o.yaw, o.pitch, p) < 0.3) { chaser = o; break; }
        }
        ai.chasedT = chaser ? (ai.chasedT || 0) + dt : 0;
        const weave = Math.sin(this.now / 420 + p.key.charCodeAt(0)) * (chaser ? 1 : 0.4);
        steer(ai.extYaw + weave * 0.9, (style.alt > 50 ? 0.3 : 0.12) + weave * 0.25);
        input.boost = p.fuel > 0.3;
        if (ai.chasedT > 0.6 + ai.skill * 0.6) ai.target = chaser.key, ai.seen = null, ai.modeT = 0, ai.think = 2;
        if (ai.modeT <= 0 || dist > 850) ai.mode = 'attack', ai.circleT = 0, ai.chasedT = 0, ai.side = -ai.side, ai.think = Math.min(ai.think, 0.3);
      } else {
        // come in from its own side and height when still far, so two bots
        // on one pilot do not fly nose to tail; straight in when close
        const d = aimDir(p, t), far = Math.max(0, Math.min(1, (dist - 300) / 600));
        if (far > 0) {
          const lx = t.x - p.x, lz = t.z - p.z, lh = Math.hypot(lx, lz) || 1;
          const ax = d.x * dist + (-lz / lh) * ai.side * 260 * far, ay = d.y * dist + style.alt * far, az = d.z * dist + (lx / lh) * ai.side * 260 * far;
          const al = Math.hypot(ax, ay, az) || 1;
          d.x = ax / al; d.y = ay / al; d.z = az / al;
        }
        steer(Math.atan2(-d.x, -d.z), Math.asin(Math.max(-1, Math.min(1, d.y))));
        input.boost = dist > 450 && p.fuel > 0.5;
        // close, and its nose will not come round: they are going round in
        // circles — break off (sooner for one who fights fast and high)
        if (dist < 550 && off > 0.45) ai.circleT += dt;
        else ai.circleT = Math.max(0, ai.circleT - dt * 0.5);
        // is it on this bot's tail? then running in a straight line is the
        // worst thing to do: reverse the turn and go up or down instead
        const onTail = t.key !== 'boss' && dist < 600 && offNose(t, t.yaw, t.pitch, p) < 0.35;
        if (onTail && ai.circleT > style.circle * 0.6) {
          ai.mode = 'break'; ai.modeT = 1 + Math.random() * 0.8; ai.circleT = 0;
          ai.breakDir = input.turn > 0 ? -1 : 1; ai.breakClimb = p.y > surfaceAt(p.x, p.z) + 250 && Math.random() < 0.5 ? -0.7 : 0.8;
        }
        // flown past it (a head-on pass, an overshoot): break off and come back
        const past = !onTail && dist < 160 && off > 1.5;
        if (ai.mode === 'attack' && (past || (!onTail && ai.circleT > style.circle))) {
          ai.mode = 'extend';
          ai.modeT = (past ? 0.6 : 1) * (style.extend + Math.random() * 1.5);
          // away from it, give or take, and not so hard a turn it loses its speed
          ai.extYaw = Math.atan2(t.x - p.x, t.z - p.z) + (Math.random() - 0.5) * 1.4;
          ai.extYaw = p.yaw + Math.atan2(Math.sin(ai.extYaw - p.yaw), Math.cos(ai.extYaw - p.yaw)) * 0.5;
        }
      }
      fire = dist < p.stats.gunRange * 0.95 && off < 0.09 + (1 - ai.skill) * 0.08;
      if (p.ammo > 0 && dist < p.stats.mRange * 0.9 && off < MISSILE.lockCone * 0.7 && Math.random() < dt * 0.25 * ai.skill) this.launch(p);
    }
    // a missile on its tail: flares, if it keeps its head
    // once a missile closes in it decides, once: some keep their heads and
    // flare, some do not see it in time
    for (const m of this.missiles) {
      if (m.target !== p.key || m.botSaw || Math.hypot(m.x - p.x, m.y - p.y, m.z - p.z) > 260) continue;
      m.botSaw = true;
      if (p.flares > 0 && Math.random() < 0.25 + 0.4 * ai.skill) this.flare(p);
      else if (Math.random() < 0.3 * ai.skill) ai.jink = 0.9, ai.jinkDir = Math.random() < 0.5 ? -1 : 1;
    }
    // hit: break hard one way for a moment — and then fly on a while before
    // the next break, so a pilot who stays on its tail can finish it
    if (this.now - ai.hurtAt < 300 && ai.jink <= 0 && this.now > (ai.jinkNext || 0)) {
      ai.jinkNext = this.now + 2500 + Math.random() * 2000;
      if (Math.random() < 0.35 + 0.3 * ai.skill) ai.jink = 0.7 + Math.random() * 0.6, ai.jinkDir = Math.random() < 0.5 ? -1 : 1;
    }
    // about to fly into it: pull up and away rather than ram (a collision
    // hurts both, and nobody enjoys being rammed by a bot)
    if (t && t.key !== 'boss' && ai.jink <= 0) {
      const dx = t.x - p.x, dy = t.y - p.y, dz = t.z - p.z, dd = Math.hypot(dx, dy, dz);
      const closing = ((p.vel?.x || 0) - (t.vel?.x || 0)) * dx + ((p.vel?.y || 0) - (t.vel?.y || 0)) * dy + ((p.vel?.z || 0) - (t.vel?.z || 0)) * dz > 0;
      if (dd < 45 && closing) ai.jink = 0.7, ai.jinkDir = Math.random() < 0.5 ? -1 : 1;
    }
    if (ai.jink > 0) ai.jink -= dt, input.turn = ai.jinkDir, input.climb = 0.4, fire = false;
    // the ground, two and a half seconds ahead, and right under it
    const f = forward(p.yaw, p.pitch), look = Math.max(60, p.speed * 2.5);
    const ahead = Math.max(surfaceAt(p.x + f.x * look, p.z + f.z * look), surfaceAt(p.x + f.x * look * 0.5, p.z + f.z * look * 0.5)), under = surfaceAt(p.x, p.z);
    if (p.y + f.y * look < ahead + 45 || p.y < under + 50) input.climb = 1, fire = false;
    if (p.y > ARENA.ceiling - 30) input.climb = Math.min(input.climb, -0.4);
    p.firing = fire;
    const r = fly(p, input, p.stats, dt);
    const fv = forward(p.yaw, p.pitch);
    p.vel.x = fv.x * p.speed; p.vel.y = fv.y * p.speed; p.vel.z = fv.z * p.speed;
    if (r === 'crash') this.down(p, '', 'crash', p.hit);
  }
}
