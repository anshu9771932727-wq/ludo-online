// Crewmate special roles. Everything here runs on the server: clients only ask, this file decides.
// p.role stays 'crew' / 'imp' (the team, used by win checks, kills and tasks).
// p.spec is the living crew role, p.ghost is the role gained after death.
const crypto = require('crypto');

/* key, label, default, min, max — the lobby UI is built from this list */
const num = (key, label, def, min, max, step = 1) => ({ key, label, def, min, max, step });
const common = [num('max', 'Max players', 1, 1, 5), num('chance', 'Chance %', 100, 0, 100, 10)];
const DEFS = {
  engineer: { name: 'Engineer', opts: [...common, num('cd', 'Vent cooldown s', 20, 5, 60, 5), num('dur', 'Max time in vent s', 10, 3, 30)] },
  scientist: { name: 'Scientist', opts: [...common, num('battery', 'Battery s', 15, 5, 60, 5), num('recharge', 'Recharge per task s', 8, 0, 30)] },
  tracker: { name: 'Tracker', opts: [...common, num('cd', 'Track cooldown s', 30, 10, 90, 5), num('dur', 'Track time s', 15, 5, 40, 5)] },
  noisemaker: { name: 'Noisemaker', opts: [...common, num('dur', 'Alert time s', 8, 3, 20), num('imps', 'Traitors see alert (1 = yes)', 1, 0, 1)] },
  influencer: { name: 'Influencer (ghost)', opts: [...common, num('msgs', 'Messages', 3, 1, 8), num('cd', 'Message cooldown s', 20, 5, 90, 5), num('refresh', 'Picture re-rolls', 2, 0, 5)] }
};
const LIVING = ['engineer', 'scientist', 'tracker', 'noisemaker'];
const PICTURES = 12; // ids 0..11, drawn in roles-ui.js

function clean(raw) {
  const out = {};
  for (const [id, def] of Object.entries(DEFS)) {
    const src = raw && typeof raw[id] === 'object' && raw[id] ? raw[id] : {};
    const o = { on: src.on === true };
    for (const f of def.opts) {
      const v = Number(src[f.key]);
      o[f.key] = src[f.key] != null && Number.isFinite(v) ? Math.round(Math.max(f.min, Math.min(f.max, v))) : f.def;
    }
    out[id] = o;
  }
  return out;
}

const roll = pct => crypto.randomInt(100) < pct;
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function deal(p) {
  p.hand = shuffle([...Array(PICTURES).keys()]).slice(0, 3);
}

/* One special role per player, only for crew, only roles the host enabled. */
function assign(G, cfg) {
  G.roles = cfg; G.noise = null; G.publicDead = new Set(); G.clueSeq = 0;
  G.pl.forEach(p => {
    Object.assign(p, { spec: 'crew', ghost: null, vcd: 0, vleft: 0, bat: 0, vitals: false, trk: null, tcd: 0, msgs: 0, icd: 0, hand: [], refresh: 0, clue: null });
  });
  const slots = [];
  for (const id of LIVING) {
    if (!cfg[id].on) continue;
    for (let i = 0; i < cfg[id].max; i++) if (roll(cfg[id].chance)) slots.push(id);
  }
  const crew = shuffle(G.pl.filter(p => p.role === 'crew'));
  shuffle(slots).slice(0, crew.length).forEach((spec, i) => {
    crew[i].spec = spec;
    if (spec === 'scientist') crew[i].bat = cfg.scientist.battery;
  });
}

/* Ghost roles are only ever given at the moment of death. The ghost role replaces the living one. */
function onDeath(G, p) {
  p.vitals = false; p.trk = null; p.vent = null; p.vleft = 0;
  const c = G.roles.influencer;
  if (p.role !== 'crew' || p.ghost || !c.on) return;
  if (G.pl.filter(q => q.ghost === 'influencer').length >= c.max || !roll(c.chance)) return;
  p.ghost = 'influencer'; p.msgs = c.msgs; p.refresh = c.refresh; p.icd = c.cd;
  deal(p);
}

function onKill(G, v) {
  if (v.spec === 'noisemaker') {
    G.noise = { q: (G.noise ? G.noise.q : 0) + 1, x: Math.round(v.x), y: Math.round(v.y), n: v.n, c: v.c, left: G.roles.noisemaker.dur };
  }
  onDeath(G, v);
}

/* ---- venting (the server.js vent handler calls these) ---- */
const canVent = p => p.alive && (p.role === 'imp' || p.spec === 'engineer');
const mayEnterVent = p => p.role === 'imp' || p.vcd <= 0;
function enterVent(G, p) {
  p.doing = null; p.vitals = false;
  if (p.spec === 'engineer') p.vleft = G.roles.engineer.dur;
}
function exitVent(G, p) {
  p.vent = null; p.inp = { x: 0, y: 0 };
  if (p.spec === 'engineer') { p.vleft = 0; p.vcd = G.roles.engineer.cd; }
}

/* ---- per tick. Returns true when something changed that needs a full snapshot ---- */
function tick(G, dt) {
  let changed = false;
  if (G.noise) { G.noise.left -= dt; if (G.noise.left <= 0) { G.noise = null; changed = true; } }
  for (const p of G.pl) {
    if (p.spec === 'engineer') {
      if (p.vent != null) { p.vleft -= dt; if (p.vleft <= 0) { exitVent(G, p); changed = true; } }
      else p.vcd = Math.max(0, p.vcd - dt);
    }
    if (p.vitals) { p.bat = Math.max(0, p.bat - dt); if (p.bat <= 0 || !p.alive) { p.vitals = false; changed = true; } }
    if (p.trk) {
      const t = G.pl.find(q => q.id === p.trk.id);
      // the dot freezes while the target is in a vent or dead, so it never reveals either
      if (t && t.alive && t.vent == null) { p.trk.x = Math.round(t.x); p.trk.y = Math.round(t.y); }
      p.trk.left -= dt;
      if (p.trk.left <= 0 || !p.alive) { p.trk = null; p.tcd = G.roles.tracker.cd; changed = true; }
    } else p.tcd = Math.max(0, p.tcd - dt);
    if (p.ghost) p.icd = Math.max(0, p.icd - dt);
  }
  return changed;
}

/* ---- ability requests. Returns true if the request was accepted ---- */
function handle(G, p, d) {
  if (G.ph !== 'play') return false;
  if (d.t === 'vitals') {
    if (p.spec !== 'scientist' || !p.alive) return false;
    const on = d.on === true && p.bat >= 1 && p.vent == null;
    if (on) { p.inp = { x: 0, y: 0 }; p.doing = null; }
    p.vitals = on;
    return true;
  }
  if (d.t === 'track') {
    if (p.spec !== 'tracker' || !p.alive || p.vent != null || p.trk || p.tcd > 0) return false;
    const t = G.pl.find(q => q.id === d.to);
    if (!t || t === p || G.publicDead.has(t.id)) return false;
    const seen = t.alive && t.vent == null; // no dot until the target can be located
    p.trk = { id: t.id, n: t.n, c: t.c, x: seen ? Math.round(t.x) : null, y: seen ? Math.round(t.y) : null, left: G.roles.tracker.dur };
    return true;
  }
  if (d.t === 'clueRefresh') {
    if (p.ghost !== 'influencer' || p.alive || p.refresh <= 0 || p.msgs <= 0) return false;
    p.refresh--; deal(p);
    return true;
  }
  if (d.t === 'clue') {
    if (p.ghost !== 'influencer' || p.alive || p.msgs <= 0 || p.icd > 0 || !p.hand.includes(d.pic)) return false;
    const t = G.pl.find(q => q.id === d.to);
    if (!t || !t.alive) return false;
    // A pick on a Traitor is accepted but not delivered, so the ghost can't use this to test who is a Traitor.
    if (t.role === 'crew') t.clue = { q: ++G.clueSeq, pic: d.pic };
    p.msgs--; p.icd = G.roles.influencer.cd; deal(p);
    return true;
  }
  return false;
}

function onTask(G, p) {
  if (p.spec === 'scientist') p.bat = Math.min(G.roles.scientist.battery, p.bat + G.roles.scientist.recharge);
}

/* A meeting ends every running ability. Deaths become public knowledge here. */
function onMeeting(G) {
  G.noise = null;
  G.pl.forEach(p => {
    if (p.vent != null && p.spec === 'engineer') p.vcd = G.roles.engineer.cd;
    if (p.trk) p.tcd = G.roles.tracker.cd;
    p.trk = null; p.vleft = 0; p.vitals = false; p.clue = null;
    if (!p.alive) G.publicDead.add(p.id);
  });
}

/* Only the owner of an ability ever receives this. */
function privateState(G, p) {
  const s = { spec: p.spec, ghost: p.ghost };
  const c = G.roles;
  if (G.noise && ((p.alive && p.role === 'crew') || (p.alive && p.role === 'imp' && c.noisemaker.imps))) {
    s.noise = { q: G.noise.q, x: G.noise.x, y: G.noise.y, n: G.noise.n, c: G.noise.c, left: Math.ceil(G.noise.left) };
  }
  if (p.clue && p.alive) s.clue = p.clue;
  if (p.ghost === 'influencer') {
    Object.assign(s, { msgs: p.msgs, icd: Math.ceil(p.icd), icdMax: c.influencer.cd, hand: p.hand, refresh: p.refresh });
    s.targets = G.pl.filter(q => q.alive).map(q => ({ id: q.id, n: q.n, c: q.c }));
  } else if (p.alive && p.spec === 'engineer') {
    Object.assign(s, { vcd: Math.ceil(p.vcd), vcdMax: c.engineer.cd, vleft: Math.ceil(p.vleft), vdur: c.engineer.dur });
  } else if (p.alive && p.spec === 'scientist') {
    Object.assign(s, { bat: Math.ceil(p.bat), batMax: c.scientist.battery, open: p.vitals });
    if (p.vitals) s.vitals = G.pl.map(q => ({ n: q.n, c: q.c, a: q.alive }));
  } else if (p.alive && p.spec === 'tracker') {
    Object.assign(s, { tcd: Math.ceil(p.tcd), tcdMax: c.tracker.cd, tleft: p.trk ? Math.ceil(p.trk.left) : 0, tdur: c.tracker.dur });
    if (p.trk) s.track = { n: p.trk.n, c: p.trk.c, x: p.trk.x, y: p.trk.y };
    s.targets = G.pl.filter(q => q !== p && !G.publicDead.has(q.id)).map(q => ({ id: q.id, n: q.n, c: q.c }));
  }
  return s;
}

module.exports = { DEFS, clean, assign, onDeath, onKill, onTask, onMeeting, canVent, mayEnterVent, enterVent, exitVent, tick, handle, privateState };
