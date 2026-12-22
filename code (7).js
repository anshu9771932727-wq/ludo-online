// Traitor Station online: serves the static files AND runs the whole game on the server.
// Clients only send inputs and render the snapshots the server sends back, so every
// action is a single client <-> server round trip (no host browser in the middle).
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const FILES = {
  '/capture.mp3': ['capture.mp3', 'audio/mpeg'],
  '/kill.mp3': ['kill.mp3', 'audio/mpeg'],
  '/assets/skeld.jpg': ['skeld.jpg', 'image/jpeg'],
  '/skeld.jpg': ['skeld.jpg', 'image/jpeg'],
  '/assets/skeld_mask.png': ['skeld_mask.png', 'image/png'],
  '/skeld_mask.png': ['skeld_mask.png', 'image/png']
};

function sendHtml(res, file, fallback) {
  try {
    const b = fs.readFileSync(path.join(__dirname, file));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(b);
  } catch (e) {
    if (fallback) return sendHtml(res, fallback, null);
    res.writeHead(404);
    res.end('Not found');
  }
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.end('ok'); return; }
  if (url === '/spy') { sendHtml(res, 'spy.html', null); return; }
  const au = FILES[url];
  if (au) {
    try {
      const b = fs.readFileSync(path.join(__dirname, au[0]));
      res.writeHead(200, { 'Content-Type': au[1], 'Content-Length': b.length, 'Cache-Control': 'public, max-age=86400' });
      res.end(b);
    } catch (e) { res.writeHead(404); res.end(); }
    return;
  }
  sendHtml(res, 'index.html', 'spy.html');
});

/* ================= shared constants (must match spy.html) ================= */
const COL = [
  '#e0453b', '#3b82e0', '#2fa45b', '#f2c230', '#a855f7',
  '#f97316', '#ec4899', '#22d3ee', '#84cc16', '#92400e',
  '#e2e8f0', '#475569', '#14b8a6', '#fb7185', '#818cf8'
];
const W = 5145, H = 3051, SP = 300, PR = 17, MW = 1287, MH = 763, CELL = 4;
const ST = [[402, 1650], [778, 566], [662, 1978], [1330, 1302], [1802, 1150], [1794, 1942], [2482, 2494], [2302, 502], [3226, 1726], [3250, 2650], [3902, 2350], [3806, 606], [3450, 1250], [4750, 1350]];
const VENTS = [[378, 1118], [782, 978], [1702, 1402], [3950, 850], [4726, 1194], [3702, 2450], [1750, 1802], [722, 1950]];
const LP = [1894, 1942], RP = [[450, 1502], [930, 1002]], SPAWN = [2722, 1002];
const MAX_PLAYERS = 15, FAST_MS = 60, TICK_MS = 40;

/* ================= collision mask (skeld_mask.png -> walkable grid) ================= */
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8, w = 0, h = 0, bd = 0, ct = 0, interlace = 0, plte = null, trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (interlace) throw new Error('interlaced PNG not supported');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  if (!ch || !w || !h) throw new Error('bad PNG header');
  const bitsPP = ch * bd, bpp = Math.max(1, bitsPP >> 3), stride = (w * bitsPP + 7) >> 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? px[dst + i - bpp] : 0;
      const b = y > 0 ? px[dst - stride + i] : 0;
      const c = (i >= bpp && y > 0) ? px[dst - stride + i - bpp] : 0;
      let v;
      switch (ft) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: throw new Error('bad PNG filter');
      }
      px[dst + i] = v & 255;
    }
  }
  const out = new Uint8Array(w * h), bps = bd >> 3, maxv = (1 << Math.min(bd, 8)) - 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v, al = 255;
      if (bd >= 8) { const o = y * stride + x * ch * bps; v = px[o]; if (ct === 4 || ct === 6) al = px[o + (ch - 1) * bps]; }
      else { const bit = x * bd; v = (px[y * stride + (bit >> 3)] >> (8 - bd - (bit & 7))) & maxv; }
      if (ct === 3) { al = trns && v < trns.length ? trns[v] : 255; v = plte ? plte[v * 3] : 0; }
      else if (bd < 8) v = Math.round(v * 255 / maxv);
      out[y * w + x] = al === 0 ? 0 : v;
    }
  }
  return { w, h, red: out };
}

let WALK = null;
function loadMask() {
  const buf = fs.readFileSync(path.join(__dirname, 'skeld_mask.png'));
  let img;
  try { img = decodePng(buf); }
  catch (e) {
    const { PNG } = require('pngjs'), p = PNG.sync.read(buf);
    const red = new Uint8Array(p.width * p.height);
    for (let i = 0; i < red.length; i++) red[i] = p.data[i * 4 + 3] === 0 ? 0 : p.data[i * 4];
    img = { w: p.width, h: p.height, red };
  }
  const w = new Uint8Array(MW * MH);
  const sx = img.w / MW, sy = img.h / MH;
  for (let y = 0; y < MH; y++) {
    const iy = Math.min(img.h - 1, Math.floor(y * sy));
    for (let x = 0; x < MW; x++) {
      const ix = Math.min(img.w - 1, Math.floor(x * sx));
      w[y * MW + x] = img.red[iy * img.w + ix] > 127 ? 1 : 0;
    }
  }
  WALK = w;
}
try { loadMask(); console.log('Collision mask loaded'); } catch (e) { console.error('Could not load skeld_mask.png:', e.message); }

/* ================= helpers ================= */
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const newCode = () => Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
const newId = () => 'p' + crypto.randomBytes(4).toString('hex');
const dist = (a, b, x, y) => Math.hypot(a - x, b - y);
const cleanName = (name, def) => String(name || def).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 14) || def;
const isBadAnshuName = name => {
  const low = String(name || '').trim().toLowerCase();
  const compact = low.replace(/[^a-z]/g, '');
  return compact.includes('anshu') && low !== 'anshu';
};
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const cleanHex = (v, d) => (typeof v === 'string' && HEX_RE.test(v)) ? v.toLowerCase() : d;
const cleanInt = (v, lo, hi, d) => { v = Math.round(+v); return isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };

function defaultOutfit(r) {
  const used = new Set([...r.players.values()].map(w => w.outfit && w.outfit.c));
  const idx = r.players.size;
  const c = COL.find(col => !used.has(col)) || COL[idx % COL.length];
  return { c, hat: idx % 8, hatCol: c, mask: 0, maskCol: '#7dd3fc' };
}
function cleanOutfit(o, prev) {
  o = o && typeof o === 'object' ? o : {};
  return {
    c: cleanHex(o.c, prev.c),
    hat: cleanInt(o.hat, -1, 7, prev.hat),
    hatCol: cleanHex(o.hatCol, prev.hatCol),
    mask: cleanInt(o.mask, 0, 4, prev.mask),
    maskCol: cleanHex(o.maskCol, prev.maskCol)
  };
}

function fisherYates(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function pickTraitors(r, ids, count) {
  const nonRep = ids.filter(id => !r.lastImps.has(id)), rep = ids.filter(id => r.lastImps.has(id));
  const orderTier = list => {
    const buckets = new Map();
    list.forEach(id => { const c = r.impHistory.get(id) || 0; if (!buckets.has(c)) buckets.set(c, []); buckets.get(c).push(id); });
    const out = [];
    [...buckets.keys()].sort((a, b) => a - b).forEach(k => out.push(...fisherYates(buckets.get(k))));
    return out;
  };
  const chosen = [...orderTier(nonRep), ...orderTier(rep)].slice(0, count);
  r.lastImps = new Set(chosen);
  chosen.forEach(id => r.impHistory.set(id, (r.impHistory.get(id) || 0) + 1));
  return chosen;
}
const cleanSet = s => {
  s = s && typeof s === 'object' ? s : {};
  const num = (v, lo, hi, d) => { v = +v; return isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
  return { speed: Math.round(num(s.speed, .5, 2, 1) * 10) / 10, imps: Math.round(num(s.imps, 1, 3, 1)), kcd: Math.round(num(s.kcd, 5, 60, 20)), tasks: Math.round(num(s.tasks, 1, 8, 4)) };
};
const sumTxt = t => `Speed ${t.speed.toFixed(1)}x, ${t.imps} traitor${t.imps > 1 ? 's' : ''}, kill cooldown ${t.kcd}s, ${t.tasks} tasks each`;

/* ================= game physics ================= */
const hitPt = (x, y) => !WALK || x < 0 || y < 0 || x >= MW * CELL || y >= MH * CELL || !WALK[(y / CELL | 0) * MW + (x / CELL | 0)];
const hit = (x, y) => hitPt(x, y) || hitPt(x - PR, y) || hitPt(x + PR, y) || hitPt(x, y - PR) || hitPt(x, y + PR);
function step(G, p, dx, dy, dt) {
  const spd = SP * G.set.speed;
  const nx = p.x + dx * spd * dt, ny = p.y + dy * spd * dt;
  if (!p.alive) {
    p.x = Math.max(40, Math.min(W - 40, nx));
    p.y = Math.max(40, Math.min(H - 40, ny));
    return;
  }
  const stuck = hit(p.x, p.y);
  if (!hit(nx, p.y) || (stuck && !hitPt(nx, p.y))) p.x = nx;
  if (!hit(p.x, ny) || (stuck && !hitPt(p.x, ny))) p.y = ny;
}

/* ================= rooms ================= */
const rooms = new Map();

function addPlayer(r, ws, pname) {
  ws.room = r.code; ws.pid = newId(); ws.pname = pname; ws.outfit = defaultOutfit(r);
  r.players.set(ws.pid, ws);
}
function sendLobby(r) {
  const list = [...r.players.values()];
  const names = list.map(w => w.pname + (w.pid === r.hostId ? ' (host)' : ''));
  const colors = list.map(w => w.outfit ? w.outfit.c : COL[0]);
  const txt = sumTxt(r.set);
  list.forEach(w => send(w, { t: 'lobby', names, colors, myOutfit: w.outfit, set: txt, n: names.length, ok: !!WALK }));
}
function closeRoom(r) { clearInterval(r.loop); r.G = null; rooms.delete(r.code); }

/* ================= game logic ================= */
function spawn(G) {
  G.pl.forEach((p, k) => {
    const a = k / G.pl.length * 6.283;
    p.x = SPAWN[0] + Math.cos(a) * 145; p.y = SPAWN[1] + Math.sin(a) * 145; p.vx = 0; p.vy = 0;
    p.inp = { x: 0, y: 0 }; p.doing = null;
  });
}
function startGame(r) {
  const hs = [...r.players.values()].slice(0, MAX_PLAYERS).map(w => ({ id: w.pid, n: w.pname, o: w.outfit }));
  if (hs.length < 3 || !WALK) return;
  const set = { ...r.set }, ni = Math.max(1, Math.min(set.imps, Math.floor((hs.length - 1) / 2)));
  const imps = pickTraitors(r, hs.map(h => h.id), ni);
  const G = r.G = {
    ph: 'play', gid: Date.now(), set,
    pl: hs.map((h, k) => {
      const o = h.o || { c: COL[k % COL.length], hat: k % 8, hatCol: COL[k % COL.length], mask: 0, maskCol: '#7dd3fc' };
      return { id: h.id, n: h.n, c: o.c, hat: o.hat, hatCol: o.hatCol, mask: o.mask, maskCol: o.maskCol, alive: true, role: imps.includes(h.id) ? 'imp' : 'crew', tasks: [], kcd: Math.min(set.kcd, 15), vote: null, vent: null, emLeft: 1, vx: 0, vy: 0 };
    }),
    bodies: [], meet: null, res: null, over: null, done: 0, total: 0, sab: null, scd: 20, ecd: 15, ev: [], seq: 0
  };
  G.pl.forEach(p => {
    if (p.role === 'crew') {
      p.tasks = fisherYates(ST.map((_, i) => i)).slice(0, set.tasks).map(s => ({ s, d: false }));
      G.total += set.tasks;
    }
  });
  spawn(G);
  r.last = Date.now(); r.dirty = true; r.lastFull = 0; r.lastFast = 0;
  clearInterval(r.loop);
  r.loop = setInterval(() => { try { tick(r); } catch (e) { console.error('tick error', e); } }, TICK_MS);
  broadcast(r, true);
}
function winner(G) {
  const im = G.pl.filter(p => p.alive && p.role === 'imp').length, cr = G.pl.filter(p => p.alive && p.role === 'crew').length;
  return im === 0 ? 'crew' : im >= cr ? 'imp' : G.done >= G.total ? 'crew' : null;
}
function tick(r) {
  const G = r.G; if (!G) return;
  const now = Date.now(), dt = Math.min(.1, (now - r.last) / 1000); r.last = now;
  if (G.ph === 'play') {
    G.scd = Math.max(0, G.scd - dt);
    G.ecd = Math.max(0, G.ecd - dt);
    if (G.sab && now >= G.sab.end) { if (G.sab.type === 'reactor') { G.ph = 'over'; G.over = { win: 'imp' }; } else G.sab = null; r.dirty = true; }
    G.pl.forEach(p => {
      p.kcd = Math.max(0, p.kcd - dt);
      const ox = p.x, oy = p.y;
      if (p.vent == null && (p.inp.x || p.inp.y)) {
        step(G, p, p.inp.x, p.inp.y, dt);
        if (p.doing) { p.doing = null; r.dirty = true; }
      }
      p.vx = dt > 0.001 ? (p.x - ox) / dt : 0;
      p.vy = dt > 0.001 ? (p.y - oy) / dt : 0;
    });
    if (r.dirty || now - r.lastFull > 2200) broadcast(r, true);
    else if (now - r.lastFast >= FAST_MS) broadcast(r, false);
  } else if (G.ph === 'meeting') {
    if (now >= G.meet.end) { tally(r); broadcast(r, true); }
    else if (r.dirty || now - r.lastFull > 650) broadcast(r, true);
  } else if (G.ph === 'result') {
    if (now >= G.res.end) {
      if (G.res.win) { G.ph = 'over'; G.over = { win: G.res.win }; }
      else { G.ph = 'play'; G.ecd = 15; spawn(G); G.pl.forEach(p => p.kcd = Math.max(p.kcd, 10)); }
      broadcast(r, true);
    } else if (r.dirty) broadcast(r, true);
  } else if (r.dirty) {
    broadcast(r, true);
  }
}
function meeting(r, by, kind) {
  const G = r.G;
  G.ph = 'meeting';
  G.meet = { end: Date.now() + 42000, msgs: [], by: by.n, byc: by.c, kind: kind || 'report' };
  G.bodies = [];
  G.pl.forEach(p => { p.vote = null; p.vent = null; p.doing = null; });
  G.sab = null; spawn(G); r.dirty = true;
}
function tally(r) {
  const G = r.G;
  const n = {}; G.pl.forEach(p => { if (p.alive && p.vote) n[p.vote] = (n[p.vote] || 0) + 1; });
  const top = Object.entries(n).sort((a, b) => b[1] - a[1]);
  let txt = 'No one was ejected. (Skipped / Tie)', ej = null;
  if (top.length && top[0][0] !== 'skip' && (top.length < 2 || top[0][1] > top[1][1])) {
    const e = G.pl.find(p => p.id === top[0][0]);
    if (e) { e.alive = false; ej = { n: e.n, c: e.c, r: e.role }; txt = `${e.n} was ejected. They were ${e.role === 'imp' ? 'a Traitor' : 'a Crewmate'}.`; }
  }
  G.ph = 'result'; G.res = { end: Date.now() + 5600, txt, ej, win: winner(G) }; r.dirty = true;
}
function canDoTarget(G, p, s) {
  if (typeof s === 'number' && ST[s]) return p.role === 'crew' && p.tasks.some(q => q.s === s && !q.d) && dist(ST[s][0], ST[s][1], p.x, p.y) < 215;
  if (s === 'L') return p.alive && G.sab && G.sab.type === 'lights' && dist(LP[0], LP[1], p.x, p.y) < 215;
  if (typeof s === 'string' && s[0] === 'R') {
    const idx = +s[1];
    return p.alive && G.sab && G.sab.type === 'reactor' && RP[idx] && !G.sab.fix[idx] && dist(RP[idx][0], RP[idx][1], p.x, p.y) < 215;
  }
  return false;
}
function handle(r, id, d) {
  const G = r.G;
  const p = G && G.pl.find(q => q.id === id); if (!p || !d || typeof d !== 'object') return;
  const me = Date.now();
  if (d.t === 'in' && G.ph === 'play') {
    let x = +d.x || 0, y = +d.y || 0; const l = Math.hypot(x, y);
    if (!isFinite(l)) { x = y = 0; } else if (l > 1) { x /= l; y /= l; }
    p.inp = { x, y };
  } else if (d.t === 'taskStart' && G.ph === 'play') {
    if (canDoTarget(G, p, d.s)) { p.doing = { s: d.s }; r.dirty = true; }
  } else if (d.t === 'taskCancel' && G.ph === 'play') {
    if (p.doing) { p.doing = null; r.dirty = true; }
  } else if (d.t === 'taskDone' && G.ph === 'play') {
    if (canDoTarget(G, p, d.s)) {
      p.doing = null;
      if (typeof d.s === 'number') {
        const t = p.tasks.find(q => q.s === d.s);
        if (t && !t.d) { t.d = true; G.done++; }
      } else if (d.s === 'L' && G.sab && G.sab.type === 'lights') {
        G.sab = null;
      } else if (typeof d.s === 'string' && d.s[0] === 'R' && G.sab && G.sab.type === 'reactor') {
        G.sab.fix[+d.s[1]] = true;
        if (G.sab.fix[0] && G.sab.fix[1]) G.sab = null;
      }
      const w = winner(G); if (w && G.ph === 'play') { G.ph = 'over'; G.over = { win: w }; }
      r.dirty = true; broadcast(r, true);
    }
  } else if (d.t === 'use' && G.ph === 'play') {
    if (p.role === 'imp' && p.vent != null && p.alive) {
      p.vent = (p.vent + 1) % VENTS.length; p.x = VENTS[p.vent][0]; p.y = VENTS[p.vent][1]; r.dirty = true; broadcast(r, true);
    }
  } else if (d.t === 'vent' && G.ph === 'play' && p.role === 'imp' && p.alive) {
    if (p.vent == null) {
      const i = VENTS.findIndex(([x, y]) => dist(x, y, p.x, p.y) < 165);
      if (i >= 0) { p.vent = i; p.x = VENTS[i][0]; p.y = VENTS[i][1]; p.inp = { x: 0, y: 0 }; p.vx = p.vy = 0; r.dirty = true; broadcast(r, true); }
    } else { p.vent = null; r.dirty = true; broadcast(r, true); }
  } else if (d.t === 'sab' && G.ph === 'play' && p.role === 'imp' && p.alive && G.scd <= 0 && !G.sab && (d.k === 'lights' || d.k === 'reactor')) {
    G.sab = d.k === 'lights' ? { type: 'lights', end: me + 28000 } : { type: 'reactor', end: me + 45000, fix: [false, false] }; G.scd = 30; r.dirty = true; broadcast(r, true);
  } else if (d.t === 'kill' && G.ph === 'play' && p.role === 'imp' && p.alive && p.vent == null && p.kcd <= 0) {
    let v = null, b = 195;
    G.pl.forEach(q => { if (q.alive && q.role === 'crew' && dist(q.x, q.y, p.x, p.y) < b) { b = dist(q.x, q.y, p.x, p.y); v = q; } });
    if (v) {
      v.alive = false; v.doing = null; v.vx = v.vy = 0; G.bodies.push({ x: v.x, y: v.y, c: v.c, id: v.id }); p.x = v.x; p.y = v.y; p.kcd = G.set.kcd;
      G.ev.push({ q: ++G.seq, v: v.id, vc: v.c, vn: v.n, kc: p.c, kn: p.n });
      const w = winner(G); if (w) { G.ph = 'over'; G.over = { win: w }; }
      r.dirty = true; broadcast(r, true);
    }
  } else if (d.t === 'report' && G.ph === 'play' && p.alive && p.vent == null && G.bodies.some(b => dist(b.x, b.y, p.x, p.y) < 300)) {
    meeting(r, p, 'report'); broadcast(r, true);
  } else if (d.t === 'emergency' && G.ph === 'play' && p.alive && p.vent == null && !G.sab && p.emLeft > 0 && G.ecd <= 0 && dist(SPAWN[0], SPAWN[1], p.x, p.y) < 210) {
    p.emLeft--; meeting(r, p, 'emergency'); broadcast(r, true);
  } else if (d.t === 'vote' && G.ph === 'meeting' && p.alive && !p.vote) {
    if (d.to === 'skip' || G.pl.some(q => q.id === d.to && q.alive)) p.vote = d.to;
    if (G.pl.filter(q => q.alive).every(q => q.vote)) tally(r);
    r.dirty = true; broadcast(r, true);
  } else if (d.t === 'chat' && G.ph === 'meeting' && p.alive) {
    G.meet.msgs.push({ n: p.n, c: p.c, m: String(d.m || '').slice(0, 80) }); G.meet.msgs = G.meet.msgs.slice(-14); r.dirty = true; broadcast(r, true);
  }
}

/* ================= snapshots ================= */
function snapFor(G, p) {
  const over = G.ph === 'over', now = Date.now(), isImp = p.role === 'imp';
  const myEv = G.ev.filter(e => isImp || e.v === p.id);
  const lastEv = myEv.length ? myEv[myEv.length - 1] : null;
  return {
    ph: G.ph, gid: G.gid, spd: G.set.speed,
    pl: G.pl.map(q => {
      const hid = q.vent != null && !isImp;
      return { id: q.id, n: q.n, c: q.c, hat: q.hat, hc: q.hatCol, mk: q.mask, mc: q.maskCol, x: hid ? 0 : Math.round(q.x), y: hid ? 0 : Math.round(q.y), a: q.alive, h: q.vent != null ? 1 : 0, wk: q.doing ? 1 : 0, r: (over || (isImp && q.role === 'imp')) ? q.role : undefined };
    }),
    bodies: G.bodies,
    me: { id: p.id, role: p.role, tasks: p.tasks, doing: p.doing ? { s: p.doing.s } : null, kcd: Math.ceil(p.kcd), kcdMax: G.set.kcd, scd: Math.ceil(G.scd), ecd: Math.ceil(G.ecd), emLeft: p.emLeft, vent: p.vent, ks: lastEv ? lastEv.q : 0, kev: lastEv },
    prog: [G.done, G.total],
    sab: G.sab && { type: G.sab.type, left: Math.max(0, G.sab.end - now) / 1000 | 0, fix: G.sab.fix },
    meet: G.meet && { left: Math.max(0, G.meet.end - now) / 1000 | 0, msgs: G.meet.msgs, voted: G.pl.filter(q => q.vote).map(q => q.id), mine: p.vote, by: G.meet.by, byc: G.meet.byc, kind: G.meet.kind },
    res: G.res && { txt: G.res.txt, ej: G.res.ej }, over: G.over
  };
}
function broadcast(r, full) {
  const G = r.G; if (!G) return;
  const now = Date.now();
  if (full) {
    r.dirty = false; r.lastFull = now; r.lastFast = now;
    r.players.forEach(w => { const p = G.pl.find(q => q.id === w.pid); if (p) send(w, { t: 's', s: snapFor(G, p) }); });
    return;
  }
  r.lastFast = now;
  const mk = hide => G.pl.map(q => (hide && q.vent != null)
    ? [0, 0, 0, 0, (q.alive ? 1 : 0) | 2]
    : [Math.round(q.x), Math.round(q.y), Math.round(q.vx || 0), Math.round(q.vy || 0), (q.alive ? 1 : 0) | (q.vent != null ? 2 : 0) | (q.doing ? 4 : 0)]);
  const pc = mk(true), pi = mk(false), sl = G.sab ? (Math.max(0, G.sab.end - now) / 1000 | 0) : -1;
  r.players.forEach(w => {
    if (w.bufferedAmount > 4096) return;
    const p = G.pl.find(q => q.id === w.pid); if (!p) return;
    send(w, { t: 's', s: { f: 1, g: G.gid, p: p.role === 'imp' ? pi : pc, k: Math.ceil(p.kcd), sc: Math.ceil(G.scd), ec: Math.ceil(G.ecd), sl } });
  });
}
function onLeave(r, pid) {
  const G = r.G;
  if (!G) { sendLobby(r); return; }
  const p = G.pl.find(q => q.id === pid);
  if (p && p.alive) {
    p.alive = false;
    if (G.ph === 'play') { G.bodies.push({ x: p.x, y: p.y, c: p.c, id: p.id }); const w = winner(G); if (w) { G.ph = 'over'; G.over = { win: w }; } }
    else if (G.ph === 'meeting' && G.pl.filter(q => q.alive).every(q => q.vote)) tally(r);
    r.dirty = true; broadcast(r, true);
  }
  if (G.ph === 'over') sendLobby(r);
}

/* ================= websocket ================= */
const wss = new WebSocketServer({ server, perMessageDeflate: false });

wss.on('connection', (ws, req) => {
  try { req.socket.setNoDelay(true); } catch (e) {}
  ws.alive = true; ws.winStart = 0; ws.winCnt = 0;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', raw => {
    if (raw.length > 4096) return;
    const now = Date.now();
    if (now - ws.winStart > 1000) { ws.winStart = now; ws.winCnt = 0; }
    if (++ws.winCnt > 90) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    try {
      if (m.t === 'ping') return send(ws, { t: 'pong', ts: +m.ts || 0 });

      if (m.t === 'create' && !ws.room) {
        const pname = cleanName(m.name, 'Host');
        if (isBadAnshuName(pname)) return send(ws, { t: 'nojoin', why: 'anshu' });
        let c; do { c = newCode(); } while (rooms.has(c));
        const r = { code: c, hostId: null, players: new Map(), set: cleanSet(), G: null, loop: null, impHistory: new Map(), lastImps: new Set(), dirty: false, last: 0, lastFull: 0, lastFast: 0 };
        rooms.set(c, r);
        addPlayer(r, ws, pname); r.hostId = ws.pid;
        send(ws, { t: 'created', code: c });
        return sendLobby(r);
      }
      if (m.t === 'join' && !ws.room) {
        const pname = cleanName(m.name, 'Friend');
        if (isBadAnshuName(pname)) return send(ws, { t: 'nojoin', why: 'anshu' });
        const code = String(m.code || '').toUpperCase(), r = rooms.get(code);
        if (!r) return send(ws, { t: 'nojoin' });
        if (r.G && r.G.ph !== 'over') return send(ws, { t: 'nojoin', why: 'started' });
        if (r.players.size >= MAX_PLAYERS) return send(ws, { t: 'nojoin', why: 'full' });
        const low = pname.toLowerCase();
        for (const w of r.players.values()) {
          if (w.pname.toLowerCase() === low) return send(ws, { t: 'nojoin', why: 'dupname' });
        }
        addPlayer(r, ws, pname);
        send(ws, { t: 'joined', code });
        return sendLobby(r);
      }

      const r = rooms.get(ws.room);
      if (!r) return;
      const idle = !r.G || r.G.ph === 'over';
      if (m.t === 'settings') { if (ws.pid === r.hostId && idle) { r.set = cleanSet(m.set); sendLobby(r); } return; }
      if (m.t === 'outfit') { if (idle) { ws.outfit = cleanOutfit(m.outfit, ws.outfit || defaultOutfit(r)); sendLobby(r); } return; }
      if (m.t === 'start') { if (ws.pid === r.hostId && idle) startGame(r); return; }
      if (r.G) handle(r, ws.pid, m);
    } catch (e) { console.error('message error', e); }
  });

  ws.on('close', () => {
    const r = rooms.get(ws.room);
    if (!r || r.players.get(ws.pid) !== ws) return;
    if (ws.pid === r.hostId) {
      r.players.forEach(g => { if (g !== ws) { send(g, { t: 'hostleft' }); g.close(); } });
      closeRoom(r);
    } else {
      r.players.delete(ws.pid);
      onLeave(r, ws.pid);
    }
  });
});

setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false; ws.ping();
}), 25000);

server.listen(process.env.PORT || 3000, () => console.log('Traitor Station server is running'));
