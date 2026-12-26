// Carrom King (Anshu's Game) plug-in server module
// Safe to upload alongside your existing Ludo / Traitor Station server.js!
// Adds /carrom, /carrom.html, /pocket.mp3, and WebSocket /carrom-ws
// without interfering with '/', '/spy', or any existing WebSocket routes.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const ROOT = __dirname;
const ASSETS_DIR = path.join(ROOT, 'assets');
const WSS = WebSocket.WebSocketServer || WebSocket.Server;

const MAX_PAYLOAD = 64 * 1024;
const MAX_ROOMS = 300;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// ==================== BOARD & PHYSICS CONSTANTS ====================
const PLAY_MIN = 76;
const PLAY_MAX = 924;
const CENTER = 500;
const COIN_R = 18.0;
const STRIKER_R = 23.0;
const POCKET_R = 34.0;
const POCKET_OFFSET = 25.0;
const POCKETS = [
  [PLAY_MIN + POCKET_OFFSET, PLAY_MIN + POCKET_OFFSET], // 0: TL
  [PLAY_MAX - POCKET_OFFSET, PLAY_MIN + POCKET_OFFSET], // 1: TR
  [PLAY_MAX - POCKET_OFFSET, PLAY_MAX - POCKET_OFFSET], // 2: BR
  [PLAY_MIN + POCKET_OFFSET, PLAY_MAX - POCKET_OFFSET]  // 3: BL
];
const BASE_DIST = 306.0;
const BASE_HALF = 252.0;
const MAX_POWER_SPEED = 1480.0;
const MIN_SHOT_SPEED = 140.0;
const COIN_MASS = 1.0;
const STRIKER_MASS = 2.15;
const REST_COIN = 0.87;
const REST_STRIKER = 0.90;
const REST_WALL = 0.80;
const TANGENT_MU = 0.08;
const COIN_LIN_FRIC = 240.0;
const COIN_VIS_FRIC = 0.25;
const STRIKER_LIN_FRIC = 205.0;
const STRIKER_VIS_FRIC = 0.24;
const STOP_SPEED = 7.0;
const CAPTURE_R_COIN = POCKET_R * 0.88;
const CAPTURE_R_STRIKER = POCKET_R * 0.82;
const TURN_SECONDS = 25;
const TICK_MS = 33;          // ~30 Hz broadcast while pieces move; 0% CPU when idle
const SUB_STEPS = 6;         // ~180Hz-480Hz effective collision solver (zero tunneling)
const MAX_SIM_SECONDS = 12;
const FREESTYLE_TARGET_24 = 120;
const FREESTYLE_TARGET_3 = 100;

const STRIKER_PALETTE = [
  { name: 'Royal Ivory',    body: '#f6efe0', rim: '#d4af37', accent: '#7c2d12', glow: '#fde68a' },
  { name: 'Crimson Ruby',   body: '#dc2626', rim: '#fbbf24', accent: '#7f1d1d', glow: '#fca5a5' },
  { name: 'Sapphire Blue',  body: '#2563eb', rim: '#e2e8f0', accent: '#1e3a8a', glow: '#93c5fd' },
  { name: 'Emerald Jade',   body: '#059669', rim: '#facc15', accent: '#064e3b', glow: '#6ee7b7' },
  { name: 'Solar Gold',     body: '#f59e0b', rim: '#fef08a', accent: '#78350f', glow: '#fde047' },
  { name: 'Amethyst Royal', body: '#7c3aed', rim: '#f9a8d4', accent: '#4c1d95', glow: '#c4b5fd' },
  { name: 'Obsidian Onyx',  body: '#1e293b', rim: '#22d3ee', accent: '#0f172a', glow: '#67e8f9' },
  { name: 'Electric Cyan',  body: '#06b6d4', rim: '#f8fafc', accent: '#164e63', glow: '#a5f3fc' },
  { name: 'Rose Quartz',    body: '#ec4899', rim: '#fef3c7', accent: '#831843', glow: '#f9a8d4' },
  { name: 'Sunset Copper',  body: '#ea580c', rim: '#fcd34d', accent: '#7c2d12', glow: '#fdba74' }
];

const BOT_NAMES = ['Vikram AI', 'Aarav AI', 'Meera AI', 'Kabir AI'];


const CARROM_PAGE_ROUTES = new Set(['/carrom', '/carrom/', '/carrom-king', '/carrom-king/', '/carrom.html']);
const CARROM_WS_ROUTES = new Set(['/carrom-ws', '/carrom-ws/']);

function safeResolve(baseDir, relPath) {
  const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.resolve(baseDir, normalized);
  if (full !== baseDir && !full.startsWith(baseDir + path.sep)) return null;
  return full;
}

function serveFile(req, res, relNames, contentType, cacheControl) {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return true;
  }
  const candidates = [];
  for (const name of relNames) {
    candidates.push(safeResolve(ROOT, name));
    candidates.push(safeResolve(ASSETS_DIR, name));
  }
  for (const fp of candidates) {
    if (!fp) continue;
    try {
      const stat = fs.statSync(fp);
      if (!stat.isFile()) continue;
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff'
      });
      if (method === 'HEAD') { res.end(); return true; }
      const stream = fs.createReadStream(fp);
      stream.on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); });
      stream.pipe(res);
      return true;
    } catch (e) {}
  }
  return false;
}

function handleHttp(req, res) {
  let clean;
  try {
    clean = decodeURIComponent(String(req.url || '/').split('?')[0]);
  } catch (e) {
    return false;
  }
  if (CARROM_PAGE_ROUTES.has(clean)) {
    const served = serveFile(req, res, ['carrom.html'], 'text/html; charset=utf-8', 'no-cache');
    if (served) return true;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('carrom.html not found');
    return true;
  }
  if (clean === '/pocket.mp3' || clean === '/assets/pocket.mp3') {
    return serveFile(req, res, ['pocket.mp3'], 'audio/mpeg', 'public, max-age=86400');
  }
  return false;
}

const wss = new WSS({
  noServer: true,
  perMessageDeflate: false, // avoids zlib CPU overhead on Render free tier
  maxPayload: MAX_PAYLOAD
});

const rooms = new Map();

function sendJSON(ws, obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try { ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
}

function broadcastRoom(room, obj, exceptId = null) {
  const raw = JSON.stringify(obj);
  for (const p of room.players) {
    if (p.isBot || !p.ws || p.id === exceptId) continue;
    if (p.ws.readyState === WebSocket.OPEN) {
      try { p.ws.send(raw); } catch (e) {}
    }
  }
}

function broadcastRoomVolatile(room, obj) {
  const raw = JSON.stringify(obj);
  for (const p of room.players) {
    if (p.isBot || !p.ws) continue;
    if (p.ws.readyState === WebSocket.OPEN && p.ws.bufferedAmount < 4096) {
      try { p.ws.send(raw); } catch (e) {}
    }
  }
}

function makeRoomCode() {
  for (let i = 0; i < 40; i++) {
    const bytes = crypto.randomBytes(5);
    let code = '';
    for (let j = 0; j < 5; j++) code += CODE_CHARS[bytes[j] % CODE_CHARS.length];
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
}

function cleanName(raw, fallback) {
  const s = String(raw || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 14);
  return s || fallback;
}

function clampColor(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 && n < STRIKER_PALETTE.length ? n : 0;
}

function sidesForCount(n) {
  if (n === 2) return [0, 2];
  if (n === 3) return [0, 1, 2];
  return [0, 1, 2, 3];
}

function baselinePos(side, u) {
  const uc = Math.max(-1, Math.min(1, Number(u) || 0));
  if (side === 0) return { x: CENTER + uc * BASE_HALF, y: CENTER + BASE_DIST };
  if (side === 1) return { x: CENTER + BASE_DIST, y: CENTER - uc * BASE_HALF };
  if (side === 2) return { x: CENTER - uc * BASE_HALF, y: CENTER - BASE_DIST };
  return { x: CENTER - BASE_DIST, y: CENTER + uc * BASE_HALF };
}

function createRackPieces() {
  const pieces = [
    { id: 0, c: 's', x: CENTER, y: CENTER + BASE_DIST, vx: 0, vy: 0, r: STRIKER_R, m: STRIKER_MASS, active: true },
    { id: 1, c: 'q', x: CENTER, y: CENTER, vx: 0, vy: 0, r: COIN_R, m: COIN_MASS, active: true }
  ];
  let id = 2;
  const d = COIN_R * 2 + 1.0;
  for (let i = 0; i < 6; i++) {
    const ang = (i * 60) * Math.PI / 180;
    pieces.push({
      id: id++, c: i % 2 === 0 ? 'w' : 'b',
      x: CENTER + Math.cos(ang) * d, y: CENTER + Math.sin(ang) * d,
      vx: 0, vy: 0, r: COIN_R, m: COIN_MASS, active: true
    });
  }
  const rCorner = 2 * d;
  const rMid = Math.sqrt(3) * d;
  for (let i = 0; i < 6; i++) {
    const aC = (i * 60) * Math.PI / 180;
    const aM = (i * 60 + 30) * Math.PI / 180;
    pieces.push({
      id: id++, c: 'w',
      x: CENTER + Math.cos(aC) * rCorner, y: CENTER + Math.sin(aC) * rCorner,
      vx: 0, vy: 0, r: COIN_R, m: COIN_MASS, active: true
    });
    pieces.push({
      id: id++, c: 'b',
      x: CENTER + Math.cos(aM) * rMid, y: CENTER + Math.sin(aM) * rMid,
      vx: 0, vy: 0, r: COIN_R, m: COIN_MASS, active: true
    });
  }
  return pieces;
}

function isSpotClear(pieces, x, y, rad, ignoreId = -1) {
  if (x < PLAY_MIN + rad || x > PLAY_MAX - rad || y < PLAY_MIN + rad || y > PLAY_MAX - rad) return false;
  for (const pc of pieces) {
    if (!pc.active || pc.id === ignoreId) continue;
    if (Math.hypot(pc.x - x, pc.y - y) < pc.r + rad + 0.8) return false;
  }
  return true;
}

function findValidBaselinePos(pieces, side, preferredU) {
  const pref = Math.max(-1, Math.min(1, Number(preferredU) || 0));
  const pos = baselinePos(side, pref);
  if (isSpotClear(pieces, pos.x, pos.y, STRIKER_R, 0)) return { u: pref, x: pos.x, y: pos.y };
  for (let step = 1; step <= 50; step++) {
    const du = step * 0.04;
    for (const dir of [-1, 1]) {
      const candU = pref + dir * du;
      if (candU < -1 || candU > 1) continue;
      const p = baselinePos(side, candU);
      if (isSpotClear(pieces, p.x, p.y, STRIKER_R, 0)) return { u: candU, x: p.x, y: p.y };
    }
  }
  return { u: pref, x: pos.x, y: pos.y };
}

function placeCoinNearCenter(pieces, color) {
  const target = pieces.find(p => p.c === color && !p.active);
  if (!target) return null;
  let cx = CENTER, cy = CENTER;
  if (!isSpotClear(pieces, cx, cy, target.r, target.id)) {
    let placed = false;
    for (let ring = 1; ring <= 14 && !placed; ring++) {
      const r = ring * 14;
      const count = 8 + ring * 4;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const px = CENTER + Math.cos(a) * r;
        const py = CENTER + Math.sin(a) * r;
        if (isSpotClear(pieces, px, py, target.r, target.id)) {
          cx = px; cy = py; placed = true; break;
        }
      }
    }
  }
  target.x = cx; target.y = cy; target.vx = 0; target.vy = 0; target.active = true;
  return target;
}

function sysChat(room, text) {
  const msg = { t: 'chat', id: 'sys', name: 'Board', color: '#fbbf24', text: String(text).slice(0, 140), sys: true, ts: Date.now() };
  room.chat.push(msg);
  if (room.chat.length > 40) room.chat.shift();
  broadcastRoom(room, msg);
}

function lobbySnapshot(room) {
  const effMode = room.maxPlayers === 3 ? 'freestyle' : room.mode;
  const sideArr = sidesForCount(Math.max(room.maxPlayers, room.players.length));
  return {
    t: 'lobby',
    code: room.code,
    hostId: room.hostId,
    maxPlayers: room.maxPlayers,
    mode: effMode,
    state: room.state,
    players: room.players.map((p, idx) => ({
      id: p.id, name: p.name, color: p.color,
      isBot: !!p.isBot, isHost: p.id === room.hostId,
      mic: !!p.micOn, side: sideArr[idx] ?? idx
    }))
  };
}

function gameSnapshot(room) {
  const g = room.game;
  if (!g) return null;
  return {
    t: 'snap',
    mode: g.mode,
    target: g.target,
    phase: g.phase,
    turn: g.turn,
    turnEnd: g.turnEnd,
    queenPendingBy: g.queenPendingBy,
    queenClaimedBy: g.queenClaimedBy,
    strikerU: g.strikerU,
    sides: g.sides,
    players: room.players.map((p, i) => ({
      id: p.id, name: p.name, color: p.color,
      isBot: !!p.isBot, mic: !!p.micOn,
      seat: i, side: g.sides[i],
      team: g.mode === 'classic' ? (i % 2 === 0 ? 0 : 1) : i,
      assignedColor: g.mode === 'classic' ? (i % 2 === 0 ? 'w' : 'b') : null,
      score: g.scores[i] || 0,
      pocketed: g.pocketedBySeat[i] || 0,
      connected: p.isBot || (p.ws && p.ws.readyState === WebSocket.OPEN)
    })),
    teamScores: g.teamScores,
    pieces: g.pieces.map(pc => ({
      id: pc.id, c: pc.c,
      x: Math.round(pc.x * 10) / 10,
      y: Math.round(pc.y * 10) / 10,
      active: pc.active
    })),
    winner: g.winner || null
  };
}

function clearRoomTimers(room) {
  if (room.physTimer) { clearInterval(room.physTimer); room.physTimer = null; }
  if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = null; }
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  if (room.botShotTimer) { clearTimeout(room.botShotTimer); room.botShotTimer = null; }
}

function startGame(room) {
  if (room.players.length < 2) return;
  clearRoomTimers(room);
  const count = room.players.length;
  const effMode = count === 3 ? 'freestyle' : room.mode;
  const sides = sidesForCount(count);
  const target = count === 3 ? FREESTYLE_TARGET_3 : FREESTYLE_TARGET_24;

  room.state = 'playing';
  room.game = {
    mode: effMode, target, sides,
    phase: 'aiming', turn: 0,
    turnEnd: Date.now() + TURN_SECONDS * 1000,
    pieces: createRackPieces(),
    scores: room.players.map(() => 0),
    pocketedBySeat: room.players.map(() => 0),
    teamScores: [0, 0],
    teamPocketedW: 0, teamPocketedB: 0,
    queenPendingBy: null, queenClaimedBy: null,
    strikerU: 0, shotSeq: 0, shotSummary: null,
    lastColEmit: 0, simElapsed: 0, lastTickMs: 0, winner: null
  };
  setupStrikerForTurn(room);
  broadcastRoom(room, gameSnapshot(room));
  sysChat(room, effMode === 'classic'
    ? 'Match started! Classic mode: sink your color coins & cover the Queen.'
    : `Match started! Freestyle: White=20, Black=10, Queen=50. First to ${target} pts!`);
  scheduleTurnOrBot(room);
}

function setupStrikerForTurn(room) {
  const g = room.game;
  const striker = g.pieces[0];
  striker.vx = 0; striker.vy = 0; striker.active = true;
  const spot = findValidBaselinePos(g.pieces, g.sides[g.turn], 0);
  striker.x = spot.x; striker.y = spot.y;
  g.strikerU = spot.u;
  g.turnEnd = Date.now() + TURN_SECONDS * 1000;
}

function scheduleTurnOrBot(room) {
  if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = null; }
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  if (room.botShotTimer) { clearTimeout(room.botShotTimer); room.botShotTimer = null; }
  const g = room.game;
  if (!g || g.phase !== 'aiming') return;
  const activePlayer = room.players[g.turn];
  if (!activePlayer) return;

  if (!activePlayer.isBot && (!activePlayer.ws || activePlayer.ws.readyState !== WebSocket.OPEN)) {
    room.turnTimer = setTimeout(() => advanceTurn(room, false, `${activePlayer.name} offline — skipped`), 600);
    return;
  }

  room.turnTimer = setTimeout(() => {
    if (!room.game || room.game.phase !== 'aiming') return;
    if (g.queenPendingBy === g.turn) returnQueenToCenter(room, 'Time up — Queen returned');
    advanceTurn(room, false, `${activePlayer.name} ran out of time`);
  }, TURN_SECONDS * 1000 + 400);

  if (activePlayer.isBot) {
    room.botTimer = setTimeout(() => runBotTurn(room), 950);
  }
}

function returnQueenToCenter(room, reason) {
  const g = room.game;
  const q = placeCoinNearCenter(g.pieces, 'q');
  g.queenPendingBy = null;
  if (q) {
    broadcastRoom(room, { t: 'ev', k: 'qret', id: q.id, x: q.x, y: q.y, text: reason || 'QUEEN RETURNED!' });
    sysChat(room, reason || 'Queen returned to the center.');
  }
}

function runBotTurn(room) {
  const g = room.game;
  if (!g || g.phase !== 'aiming') return;
  const bot = room.players[g.turn];
  if (!bot || !bot.isBot) return;

  const side = g.sides[g.turn];
  const myColor = g.mode === 'classic' ? (g.turn % 2 === 0 ? 'w' : 'b') : null;
  const targets = g.pieces.filter(p => {
    if (!p.active || p.c === 's') return false;
    if (g.mode === 'classic') {
      if (g.queenPendingBy === g.turn) return p.c === myColor;
      return p.c === myColor || p.c === 'q';
    }
    return true;
  });
  if (!targets.length) return;

  const segClear = (ax, ay, bx, by, ignoreIds) => {
    const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
    const steps = Math.max(2, Math.ceil(d / 22));
    for (let s = 1; s < steps; s++) {
      const tx = ax + dx * (s / steps), ty = ay + dy * (s / steps);
      for (const pc of g.pieces) {
        if (!pc.active || ignoreIds.includes(pc.id)) continue;
        if (Math.hypot(pc.x - tx, pc.y - ty) < pc.r + COIN_R * 0.72) return false;
      }
    }
    return true;
  };

  let best = null;
  const uSamples = [-0.85, -0.5, -0.18, 0.18, 0.5, 0.85];
  for (const coin of targets) {
    const weight = coin.c === 'q' ? 2.1 : coin.c === 'w' ? 1.35 : 1.0;
    for (const pk of POCKETS) {
      const pdx = pk[0] - coin.x, pdy = pk[1] - coin.y;
      const pdist = Math.hypot(pdx, pdy);
      if (pdist < 10) continue;
      const dirX = pdx / pdist, dirY = pdy / pdist;
      const gx = coin.x - dirX * (COIN_R + STRIKER_R);
      const gy = coin.y - dirY * (COIN_R + STRIKER_R);
      if (!segClear(coin.x, coin.y, pk[0], pk[1], [0, coin.id])) continue;
      for (const u of uSamples) {
        const bp = findValidBaselinePos(g.pieces, side, u);
        if (!isSpotClear(g.pieces, bp.x, bp.y, STRIKER_R, 0)) continue;
        const sdx = gx - bp.x, sdy = gy - bp.y;
        const sdist = Math.hypot(sdx, sdy);
        if (sdist < 30) continue;
        const align = (sdx / sdist) * dirX + (sdy / sdist) * dirY;
        if (align < 0.28) continue;
        if (!segClear(bp.x, bp.y, gx, gy, [0, coin.id])) continue;
        const score = align * weight * 1.4 - (sdist + pdist) * 0.0005;
        if (!best || score > best.score) {
          best = {
            score, u: bp.u, sx: bp.x, sy: bp.y, dx: sdx / sdist, dy: sdy / sdist,
            power: Math.min(0.95, Math.max(0.45, (sdist + pdist * 0.85) / 860))
          };
        }
      }
    }
  }

  if (!best) {
    const coin = targets[Math.floor(Math.random() * targets.length)];
    const bp = findValidBaselinePos(g.pieces, side, (Math.random() * 1.2) - 0.6);
    const dx = coin.x - bp.x, dy = coin.y - bp.y;
    const L = Math.hypot(dx, dy) || 1;
    best = { u: bp.u, sx: bp.x, sy: bp.y, dx: dx / L, dy: dy / L, power: 0.72 + Math.random() * 0.24 };
  }

  const striker = g.pieces[0];
  striker.x = best.sx; striker.y = best.sy; g.strikerU = best.u;
  broadcastRoom(room, { t: 'slide', u: best.u, x: striker.x, y: striker.y, valid: true });

  const ang = Math.atan2(best.dy, best.dx) + (Math.random() - 0.5) * 0.07;
  room.botShotTimer = setTimeout(() => {
    if (!room.game || room.game.phase !== 'aiming') return;
    executeShot(room, Math.cos(ang), Math.sin(ang), best.power);
  }, 550);
}

function executeShot(room, dirX, dirY, power) {
  const g = room.game;
  if (!g || g.phase !== 'aiming') return;
  const striker = g.pieces[0];
  if (!isSpotClear(g.pieces, striker.x, striker.y, STRIKER_R, 0)) {
    const fixed = findValidBaselinePos(g.pieces, g.sides[g.turn], g.strikerU);
    striker.x = fixed.x; striker.y = fixed.y; g.strikerU = fixed.u;
  }
  const L = Math.hypot(dirX, dirY);
  if (!Number.isFinite(L) || L < 0.001) return;
  const p = Math.max(0.05, Math.min(1.0, Number(power) || 0.5));
  const speed = MIN_SHOT_SPEED + p * (MAX_POWER_SPEED - MIN_SHOT_SPEED);
  striker.vx = (dirX / L) * speed;
  striker.vy = (dirY / L) * speed;
  striker.active = true;

  if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = null; }
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  if (room.botShotTimer) { clearTimeout(room.botShotTimer); room.botShotTimer = null; }

  g.phase = 'moving';
  g.shotSeq++;
  g.simElapsed = 0;
  g.lastTickMs = Date.now();
  g.shotSummary = { strikerPocketed: false, queenPocketed: false, pocketedColors: [] };

  broadcastRoom(room, { t: 'shot', by: g.turn, x: striker.x, y: striker.y, vx: striker.vx, vy: striker.vy, power: p });

  if (room.physTimer) clearInterval(room.physTimer);
  room.physTimer = setInterval(() => physicsTick(room), TICK_MS);
}

function physicsTick(room) {
  const g = room.game;
  if (!g || g.phase !== 'moving') {
    if (room.physTimer) { clearInterval(room.physTimer); room.physTimer = null; }
    return;
  }
  const now = Date.now();
  const frameDt = Math.min(0.05, Math.max(0.004, (now - g.lastTickMs) / 1000));
  g.lastTickMs = now;
  g.simElapsed += frameDt;

  const subDt = frameDt / SUB_STEPS;
  const pieces = g.pieces;
  let maxImpact = 0;
  let impactKind = 'c';

  for (let sub = 0; sub < SUB_STEPS; sub++) {
    for (let i = 0; i < pieces.length; i++) {
      const a = pieces[i];
      if (!a.active) continue;
      const sp = Math.hypot(a.vx, a.vy);
      if (sp > 0) {
        a.x += a.vx * subDt;
        a.y += a.vy * subDt;
        const cLin = a.c === 's' ? STRIKER_LIN_FRIC : COIN_LIN_FRIC;
        const cVis = a.c === 's' ? STRIKER_VIS_FRIC : COIN_VIS_FRIC;
        const nSp = sp - (cLin + sp * cVis) * subDt;
        if (nSp <= STOP_SPEED) { a.vx = 0; a.vy = 0; }
        else { const k = nSp / sp; a.vx *= k; a.vy *= k; }
      }
    }

    for (let i = 0; i < pieces.length; i++) {
      const a = pieces[i];
      if (!a.active) continue;
      for (let j = i + 1; j < pieces.length; j++) {
        const b = pieces[j];
        if (!b.active) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const minD = a.r + b.r;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d, ny = dy / d;
        const overlap = minD - d;
        const invA = 1 / a.m, invB = 1 / b.m, invSum = invA + invB;

        const corr = (overlap * 1.02) / invSum;
        a.x -= nx * corr * invA; a.y -= ny * corr * invA;
        b.x += nx * corr * invB; b.y += ny * corr * invB;

        const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn >= 0) continue;

        const e = (a.c === 's' || b.c === 's') ? REST_STRIKER : REST_COIN;
        const imp = (-(1 + e) * vn) / invSum;
        a.vx -= imp * nx * invA; a.vy -= imp * ny * invA;
        b.vx += imp * nx * invB; b.vy += imp * ny * invB;

        const tx = -ny, ty = nx;
        const vt = rvx * tx + rvy * ty;
        let jt = -vt / invSum;
        const maxJt = imp * TANGENT_MU;
        if (jt > maxJt) jt = maxJt;
        if (jt < -maxJt) jt = -maxJt;
        a.vx -= jt * tx * invA; a.vy -= jt * ty * invA;
        b.vx += jt * tx * invB; b.vy += jt * ty * invB;

        const mag = Math.abs(vn);
        if (mag > maxImpact) {
          maxImpact = mag;
          impactKind = (a.c === 's' || b.c === 's') ? 'sc' : 'c';
        }
      }
    }

    for (let i = 0; i < pieces.length; i++) {
      const a = pieces[i];
      if (!a.active) continue;
      const capR = a.c === 's' ? CAPTURE_R_STRIKER : CAPTURE_R_COIN;
      let pocketedIdx = -1;
      for (let pIdx = 0; pIdx < 4; pIdx++) {
        const px = POCKETS[pIdx][0], py = POCKETS[pIdx][1];
        const dd = Math.hypot(a.x - px, a.y - py);
        if (dd <= capR) { pocketedIdx = pIdx; break; }
        if (dd < POCKET_R * 1.12 && dd > 0.1) {
          a.vx += ((px - a.x) / dd) * 110 * subDt;
          a.vy += ((py - a.y) / dd) * 110 * subDt;
        }
      }
      if (pocketedIdx >= 0) {
        onPiecePocketed(room, a, pocketedIdx);
        continue;
      }

      const pocketSkip = POCKET_R + a.r * 1.12;
      let inMouth = false;
      for (let pIdx = 0; pIdx < 4; pIdx++) {
        if (Math.hypot(a.x - POCKETS[pIdx][0], a.y - POCKETS[pIdx][1]) < pocketSkip) { inMouth = true; break; }
      }
      if (!inMouth) {
        let hitWall = false, wImp = 0;
        if (a.x < PLAY_MIN + a.r) { wImp = Math.max(wImp, Math.abs(a.vx)); a.x = PLAY_MIN + a.r; a.vx = Math.abs(a.vx) * REST_WALL; hitWall = true; }
        else if (a.x > PLAY_MAX - a.r) { wImp = Math.max(wImp, Math.abs(a.vx)); a.x = PLAY_MAX - a.r; a.vx = -Math.abs(a.vx) * REST_WALL; hitWall = true; }
        if (a.y < PLAY_MIN + a.r) { wImp = Math.max(wImp, Math.abs(a.vy)); a.y = PLAY_MIN + a.r; a.vy = Math.abs(a.vy) * REST_WALL; hitWall = true; }
        else if (a.y > PLAY_MAX - a.r) { wImp = Math.max(wImp, Math.abs(a.vy)); a.y = PLAY_MAX - a.r; a.vy = -Math.abs(a.vy) * REST_WALL; hitWall = true; }
        if (hitWall && wImp > maxImpact) { maxImpact = wImp; impactKind = 'w'; }
      } else {
        const minEdge = PLAY_MIN + a.r * 0.35;
        const maxEdge = PLAY_MAX - a.r * 0.35;
        if (a.x < minEdge) { a.x = minEdge; a.vx = Math.abs(a.vx) * 0.35; }
        if (a.x > maxEdge) { a.x = maxEdge; a.vx = -Math.abs(a.vx) * 0.35; }
        if (a.y < minEdge) { a.y = minEdge; a.vy = Math.abs(a.vy) * 0.35; }
        if (a.y > maxEdge) { a.y = maxEdge; a.vy = -Math.abs(a.vy) * 0.35; }
      }
    }
  }

  if (maxImpact > 65 && now - g.lastColEmit > 32) {
    g.lastColEmit = now;
    broadcastRoomVolatile(room, { t: 'col', k: impactKind, v: Math.min(1, maxImpact / 900) });
  }

  const moving = [];
  let anyMoving = false;
  for (const a of pieces) {
    if (!a.active) continue;
    if (a.vx !== 0 || a.vy !== 0) {
      anyMoving = true;
      moving.push([a.id, Math.round(a.x * 10), Math.round(a.y * 10)]);
    }
  }
  if (moving.length) broadcastRoomVolatile(room, { t: 'st', f: moving });

  if (!anyMoving || g.simElapsed >= MAX_SIM_SECONDS) {
    for (const a of pieces) { a.vx = 0; a.vy = 0; }
    clearInterval(room.physTimer);
    room.physTimer = null;
    resolveShot(room);
  }
}

function onPiecePocketed(room, pc, pIdx) {
  const g = room.game;
  pc.active = false; pc.vx = 0; pc.vy = 0;
  const px = POCKETS[pIdx][0], py = POCKETS[pIdx][1];
  if (pc.c === 's') {
    g.shotSummary.strikerPocketed = true;
    broadcastRoom(room, { t: 'pk', pieceId: pc.id, c: 's', pIdx, by: g.turn, foul: true, x: pc.x, y: pc.y, tx: px, ty: py });
    return;
  }
  if (pc.c === 'q') g.shotSummary.queenPocketed = true;
  else g.shotSummary.pocketedColors.push(pc.c);
  broadcastRoom(room, { t: 'pk', pieceId: pc.id, c: pc.c, pIdx, by: g.turn, foul: false, x: pc.x, y: pc.y, tx: px, ty: py });
}

function resolveShot(room) {
  const g = room.game;
  if (!g) return;
  const s = g.shotSummary;
  const seat = g.turn;
  const side = g.sides[seat];
  const shooter = room.players[seat];
  const myTeam = g.mode === 'classic' ? (seat % 2 === 0 ? 0 : 1) : seat;
  const myColor = g.mode === 'classic' ? (myTeam === 0 ? 'w' : 'b') : null;

  let ownPocketed = 0;
  let keepTurn = false;
  const notes = [];

  if (g.mode === 'classic') {
    let wCount = 0, bCount = 0;
    for (const col of s.pocketedColors) {
      if (col === 'w') wCount++;
      else if (col === 'b') bCount++;
    }
    g.teamPocketedW += wCount;
    g.teamPocketedB += bCount;
    g.teamScores[0] = g.teamPocketedW;
    g.teamScores[1] = g.teamPocketedB;
    g.pocketedBySeat[seat] += (myColor === 'w' ? wCount : bCount);
    ownPocketed = myColor === 'w' ? wCount : bCount;

    const queenOnBoard = g.pieces.some(p => p.c === 'q' && p.active);
    const myRemaining = g.pieces.filter(p => p.c === myColor && p.active).length;

    if (g.queenPendingBy === seat) {
      if (!s.strikerPocketed && ownPocketed > 0) {
        g.queenClaimedBy = myTeam; g.queenPendingBy = null;
        notes.push(`${shooter.name} covered the Queen!`);
        broadcastRoom(room, { t: 'ev', k: 'qcover', by: seat, text: 'QUEEN COVERED!' });
      } else {
        returnQueenToCenter(room, `${shooter.name} missed Queen cover`);
      }
    } else if (s.queenPocketed) {
      if (!s.strikerPocketed && (ownPocketed > 0 || myRemaining === 0)) {
        g.queenClaimedBy = myTeam; g.queenPendingBy = null;
        notes.push(`${shooter.name} won the Queen!`);
        broadcastRoom(room, { t: 'ev', k: 'qcover', by: seat, text: 'QUEEN CLAIMED!' });
      } else if (s.strikerPocketed) {
        returnQueenToCenter(room, 'Foul! Queen returned');
      } else {
        g.queenPendingBy = seat; keepTurn = true;
        broadcastRoom(room, { t: 'ev', k: 'qpend', by: seat, text: 'COVER THE QUEEN!' });
        notes.push(`${shooter.name} pocketed the Queen — cover it next shot!`);
      }
    }

    if (queenOnBoard && myRemaining === 0 && g.queenClaimedBy === null && !s.queenPocketed) {
      const ret = placeCoinNearCenter(g.pieces, myColor);
      if (ret) {
        if (myColor === 'w') { g.teamPocketedW = Math.max(0, g.teamPocketedW - 1); g.teamScores[0] = g.teamPocketedW; }
        else { g.teamPocketedB = Math.max(0, g.teamPocketedB - 1); g.teamScores[1] = g.teamPocketedB; }
        g.pocketedBySeat[seat] = Math.max(0, g.pocketedBySeat[seat] - 1);
        notes.push('Pocket the Queen before clearing your last coin!');
        broadcastRoom(room, { t: 'ev', k: 'warn', by: seat, text: 'QUEEN STILL ON BOARD!' });
      }
    }

    if (s.strikerPocketed) {
      notes.push(`Foul! ${shooter.name} pocketed the striker.`);
      const haveCount = myColor === 'w' ? g.teamPocketedW : g.teamPocketedB;
      if (haveCount > 0) {
        const ret = placeCoinNearCenter(g.pieces, myColor);
        if (ret) {
          if (myColor === 'w') { g.teamPocketedW--; g.teamScores[0] = g.teamPocketedW; }
          else { g.teamPocketedB--; g.teamScores[1] = g.teamPocketedB; }
          g.pocketedBySeat[seat] = Math.max(0, g.pocketedBySeat[seat] - 1);
        }
      }
      broadcastRoom(room, { t: 'ev', k: 'foul', by: seat, text: 'FOUL! -1 COIN' });
      keepTurn = false;
    } else if (ownPocketed > 0) {
      keepTurn = true;
    }

    const remW = g.pieces.filter(p => p.c === 'w' && p.active).length;
    const remB = g.pieces.filter(p => p.c === 'b' && p.active).length;
    if (remW === 0 && !g.pieces.some(p => p.c === 'q' && p.active)) {
      finishGame(room, { team: 0, label: 'White Team Wins!' }); return;
    }
    if (remB === 0 && !g.pieces.some(p => p.c === 'q' && p.active)) {
      finishGame(room, { team: 1, label: 'Black Team Wins!' }); return;
    }
  } else {
    let pts = 0;
    for (const col of s.pocketedColors) { pts += (col === 'w' ? 20 : 10); ownPocketed++; }
    g.scores[seat] += pts;
    g.pocketedBySeat[seat] += ownPocketed;
    const coinsLeft = g.pieces.filter(p => (p.c === 'w' || p.c === 'b') && p.active).length;

    if (g.queenPendingBy === seat) {
      if (!s.strikerPocketed && ownPocketed > 0) {
        g.scores[seat] += 50; g.queenClaimedBy = seat; g.queenPendingBy = null;
        notes.push(`${shooter.name} covered the Queen (+50)!`);
        broadcastRoom(room, { t: 'ev', k: 'qcover', by: seat, text: '+50 QUEEN COVERED!' });
      } else {
        returnQueenToCenter(room, `${shooter.name} missed Queen cover`);
      }
    } else if (s.queenPocketed) {
      if (!s.strikerPocketed && (ownPocketed > 0 || coinsLeft === 0)) {
        g.scores[seat] += 50; g.queenClaimedBy = seat; g.queenPendingBy = null;
        notes.push(`${shooter.name} claimed the Queen (+50)!`);
        broadcastRoom(room, { t: 'ev', k: 'qcover', by: seat, text: '+50 QUEEN!' });
      } else if (s.strikerPocketed) {
        returnQueenToCenter(room, 'Foul! Queen returned');
      } else {
        g.queenPendingBy = seat; keepTurn = true;
        broadcastRoom(room, { t: 'ev', k: 'qpend', by: seat, text: 'COVER THE QUEEN!' });
        notes.push(`${shooter.name} pocketed the Queen — cover it next shot!`);
      }
    }

    if (s.strikerPocketed) {
      g.scores[seat] = Math.max(0, g.scores[seat] - 10);
      notes.push(`Foul! ${shooter.name} scratched (-10 pts).`);
      broadcastRoom(room, { t: 'ev', k: 'foul', by: seat, text: 'FOUL! -10' });
      keepTurn = false;
    } else if (ownPocketed > 0) {
      keepTurn = true;
    }

    const maxScore = Math.max(...g.scores);
    const anyCoins = g.pieces.some(p => (p.c === 'w' || p.c === 'b' || p.c === 'q') && p.active);
    if (g.scores[seat] >= g.target && g.queenPendingBy !== seat) {
      finishGame(room, { seat, label: `${shooter.name} Wins!` }); return;
    }
    if (!anyCoins) {
      const topIdx = g.scores.indexOf(maxScore);
      const topCount = g.scores.filter(sc => sc === maxScore).length;
      finishGame(room, topCount > 1
        ? { tie: true, label: "It's a Tie!" }
        : { seat: topIdx, label: `${room.players[topIdx].name} Wins!` });
      return;
    }
  }

  for (const n of notes) sysChat(room, n);
  advanceTurn(room, keepTurn);
}

function advanceTurn(room, keepTurn, skipMsg) {
  const g = room.game;
  if (!g) return;
  if (skipMsg) sysChat(room, skipMsg);
  if (!keepTurn) g.turn = (g.turn + 1) % room.players.length;
  g.phase = 'aiming';
  setupStrikerForTurn(room);
  broadcastRoom(room, gameSnapshot(room));
  scheduleTurnOrBot(room);
}

function finishGame(room, winner) {
  const g = room.game;
  if (!g) return;
  clearRoomTimers(room);
  g.phase = 'over'; g.winner = winner;
  room.state = 'over';
  broadcastRoom(room, gameSnapshot(room));
  sysChat(room, `Game Over — ${winner.label}`);
}

function removePlayerFromRoom(ws) {
  const code = ws._roomCode;
  if (!code) return;
  ws._roomCode = null;
  const room = rooms.get(code);
  if (!room) return;
  const idx = room.players.findIndex(p => p.id === ws._pid);
  if (idx < 0) return;
  const removed = room.players[idx];

  if (room.state === 'lobby' || room.state === 'over') {
    room.players.splice(idx, 1);
    const humansLeft = room.players.filter(p => !p.isBot);
    if (humansLeft.length === 0) { clearRoomTimers(room); rooms.delete(code); return; }
    if (room.hostId === removed.id) {
      room.hostId = humansLeft[0].id;
      sysChat(room, `${humansLeft[0].name} is now the host.`);
    }
    broadcastRoom(room, { t: 'rtc-left', id: removed.id });
    broadcastRoom(room, lobbySnapshot(room));
    sysChat(room, `${removed.name} left the room.`);
  } else {
    removed.ws = null; removed.micOn = false;
    const humansOnline = room.players.filter(p => !p.isBot && p.ws && p.ws.readyState === WebSocket.OPEN);
    broadcastRoom(room, { t: 'rtc-left', id: removed.id });
    broadcastRoom(room, { t: 'mic', id: removed.id, on: false });
    sysChat(room, `${removed.name} disconnected.`);
    if (humansOnline.length === 0) { clearRoomTimers(room); rooms.delete(code); return; }
    if (room.hostId === removed.id) room.hostId = humansOnline[0].id;

    const aliveComp = room.players.filter(p => p.isBot || (p.ws && p.ws.readyState === WebSocket.OPEN));
    if (aliveComp.length < 2) {
      const wIdx = room.players.indexOf(humansOnline[0]);
      finishGame(room, { seat: wIdx, label: `${humansOnline[0].name} Wins (opponent left)!` });
      return;
    }
    if (room.game && room.game.phase === 'aiming' && room.game.turn === idx) {
      if (room.game.queenPendingBy === idx) returnQueenToCenter(room, 'Player left — Queen returned');
      advanceTurn(room, false);
    } else if (room.game) {
      broadcastRoom(room, gameSnapshot(room));
    }
  }
}

// ==================== WEBSOCKET MESSAGE HANDLER ====================
wss.on('connection', (ws, req) => {
  if (req && req.socket && typeof req.socket.setNoDelay === 'function') req.socket.setNoDelay(true);
  ws.isAlive = true; ws._roomCode = null; ws._pid = null; ws._chatTimes = [];
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    ws.isAlive = true;
    let m;
    try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    const t = m.t;

    if (t === 'ping') { sendJSON(ws, { t: 'pong', ts: Number(m.ts) || 0 }); return; }

    if (t === 'create') {
      if (ws._roomCode) removePlayerFromRoom(ws);
      if (rooms.size >= MAX_ROOMS) { sendJSON(ws, { t: 'err', msg: 'Server busy. Try again shortly.' }); return; }
      const maxP = [2, 3, 4].includes(Number(m.maxPlayers)) ? Number(m.maxPlayers) : 2;
      const mode = maxP === 3 ? 'freestyle' : (m.mode === 'freestyle' ? 'freestyle' : 'classic');
      const code = makeRoomCode();
      const pid = crypto.randomBytes(4).toString('hex');
      const hostPlayer = {
        id: pid, name: cleanName(m.name, 'Player 1'),
        color: clampColor(m.color), ws, isBot: false, micOn: false
      };
      const room = {
        code, hostId: pid, maxPlayers: maxP, mode, state: 'lobby',
        players: [hostPlayer], chat: [], game: null,
        physTimer: null, turnTimer: null, botTimer: null, botShotTimer: null
      };
      rooms.set(code, room);
      ws._roomCode = code; ws._pid = pid;
      sendJSON(ws, { t: 'joined', code, myId: pid, palette: STRIKER_PALETTE });
      sendJSON(ws, lobbySnapshot(room));
      sysChat(room, `${hostPlayer.name} created a ${maxP}-player room.`);
      return;
    }

    if (t === 'join') {
      if (ws._roomCode) removePlayerFromRoom(ws);
      const code = String(m.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) { sendJSON(ws, { t: 'nojoin', msg: 'Room not found. Check the 5-letter code.' }); return; }
      if (room.state !== 'lobby') { sendJSON(ws, { t: 'nojoin', msg: 'That match has already started.' }); return; }
      if (room.players.length >= room.maxPlayers) { sendJSON(ws, { t: 'nojoin', msg: 'That room is full.' }); return; }
      const pid = crypto.randomBytes(4).toString('hex');
      const player = {
        id: pid, name: cleanName(m.name, `Player ${room.players.length + 1}`),
        color: clampColor(m.color), ws, isBot: false, micOn: false
      };
      room.players.push(player);
      ws._roomCode = code; ws._pid = pid;
      sendJSON(ws, { t: 'joined', code, myId: pid, palette: STRIKER_PALETTE });
      for (const cm of room.chat.slice(-15)) sendJSON(ws, cm);
      broadcastRoom(room, { t: 'rtc-peer', id: pid }, pid);
      broadcastRoom(room, lobbySnapshot(room));
      sysChat(room, `${player.name} joined the match!`);
      return;
    }

    const room = ws._roomCode && rooms.get(ws._roomCode);
    if (!room) return;
    const myIdx = room.players.findIndex(p => p.id === ws._pid);
    if (myIdx < 0) return;
    const me = room.players[myIdx];

    if (t === 'color') {
      if (room.state === 'lobby' || room.state === 'over') {
        me.color = clampColor(m.color);
        broadcastRoom(room, lobbySnapshot(room));
      }
      return;
    }

    if (t === 'cfg' && room.hostId === me.id && room.state === 'lobby') {
      if ([2, 3, 4].includes(Number(m.maxPlayers)) && Number(m.maxPlayers) >= room.players.length) {
        room.maxPlayers = Number(m.maxPlayers);
      }
      if (m.mode === 'classic' || m.mode === 'freestyle') room.mode = m.mode;
      if (room.maxPlayers === 3) room.mode = 'freestyle';
      broadcastRoom(room, lobbySnapshot(room));
      return;
    }

    if (t === 'addBot' && room.hostId === me.id && room.state === 'lobby') {
      if (room.players.length >= room.maxPlayers) return;
      const used = new Set(room.players.map(p => p.color));
      let botCol = 0;
      for (let i = 0; i < STRIKER_PALETTE.length; i++) { if (!used.has(i)) { botCol = i; break; } }
      const bNum = room.players.filter(p => p.isBot).length;
      const bot = { id: 'bot_' + crypto.randomBytes(3).toString('hex'), name: BOT_NAMES[bNum % BOT_NAMES.length], color: botCol, ws: null, isBot: true, micOn: false };
      room.players.push(bot);
      broadcastRoom(room, lobbySnapshot(room));
      sysChat(room, `${bot.name} joined.`);
      return;
    }

    if (t === 'remBot' && room.hostId === me.id && room.state === 'lobby') {
      const bIdx = room.players.findIndex(p => p.id === m.id && p.isBot);
      if (bIdx >= 0) {
        const [rm] = room.players.splice(bIdx, 1);
        broadcastRoom(room, lobbySnapshot(room));
        sysChat(room, `${rm.name} removed.`);
      }
      return;
    }

    if (t === 'start' && room.hostId === me.id && (room.state === 'lobby' || room.state === 'over')) {
      if (room.players.length < 2) { sendJSON(ws, { t: 'err', msg: 'Need at least 2 players (or add a Bot) to start.' }); return; }
      startGame(room);
      return;
    }

    if (t === 'backLobby' && room.hostId === me.id && room.state === 'over') {
      clearRoomTimers(room); room.state = 'lobby'; room.game = null;
      broadcastRoom(room, lobbySnapshot(room));
      return;
    }

    if (t === 'slide' && room.state === 'playing' && room.game && room.game.phase === 'aiming' && room.game.turn === myIdx) {
      const g = room.game, striker = g.pieces[0];
      const u = Math.max(-1, Math.min(1, Number(m.u) || 0));
      const pos = baselinePos(g.sides[myIdx], u);
      striker.x = pos.x; striker.y = pos.y; g.strikerU = u;
      broadcastRoomVolatile(room, { t: 'slide', u, x: striker.x, y: striker.y, valid: isSpotClear(g.pieces, striker.x, striker.y, STRIKER_R, 0) });
      return;
    }

    if (t === 'shoot' && room.state === 'playing' && room.game && room.game.phase === 'aiming' && room.game.turn === myIdx) {
      const g = room.game, striker = g.pieces[0];
      if (!isSpotClear(g.pieces, striker.x, striker.y, STRIKER_R, 0)) {
        sendJSON(ws, { t: 'ev', k: 'warn', by: myIdx, text: 'MOVE STRIKER OFF COIN!' });
        return;
      }
      executeShot(room, Number(m.dx) || 0, Number(m.dy) || 0, Number(m.power) || 0);
      return;
    }

    if (t === 'chat') {
      const now = Date.now();
      ws._chatTimes = ws._chatTimes.filter(ts => now - ts < 3000);
      if (ws._chatTimes.length >= 6) return;
      ws._chatTimes.push(now);
      const text = String(m.text || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 140);
      if (!text) return;
      const msg = { t: 'chat', id: me.id, name: me.name, color: STRIKER_PALETTE[me.color].glow, text, sys: false, ts: now };
      room.chat.push(msg);
      if (room.chat.length > 40) room.chat.shift();
      broadcastRoom(room, msg);
      return;
    }

    if (t === 'mic') {
      me.micOn = !!m.on;
      broadcastRoom(room, { t: 'mic', id: me.id, on: me.micOn });
      return;
    }

    if (t === 'rtc-offer' || t === 'rtc-answer' || t === 'rtc-ice') {
      const target = room.players.find(p => p.id === m.to && !p.isBot && p.ws);
      if (!target) return;
      sendJSON(target.ws, { t, from: me.id, sdp: m.sdp, c: m.c });
      return;
    }
  });

  ws.on('close', () => removePlayerFromRoom(ws));
  ws.on('error', () => removePlayerFromRoom(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      removePlayerFromRoom(ws);
      try { ws.terminate(); } catch (e) {}
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  }
}, 25000);

wss.on('close', () => clearInterval(heartbeat));


function attachCarrom(server) {
  if (!server || server.__carromAttached) return api;
  server.__carromAttached = true;

  // Intercept only /carrom, /carrom.html, and /pocket.mp3; pass all other routes through
  const prevRequestListeners = server.listeners('request').slice();
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    if (handleHttp(req, res)) return;
    for (const fn of prevRequestListeners) fn.call(server, req, res);
  });

  // Intercept only /carrom-ws WebSocket upgrades; pass '/' and other paths through
  const prevUpgradeListeners = server.listeners('upgrade').slice();
  server.removeAllListeners('upgrade');
  server.on('upgrade', (req, socket, head) => {
    const pathname = String(req.url || '/').split('?')[0];
    if (CARROM_WS_ROUTES.has(pathname)) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
      return;
    }
    for (const fn of prevUpgradeListeners) fn.call(server, req, socket, head);
  });

  server.on('close', () => {
    clearInterval(heartbeat);
    for (const room of rooms.values()) clearRoomTimers(room);
    rooms.clear();
  });

  console.log("Carrom King (Anshu's Game) ready at /carrom (ws: /carrom-ws)");
  return api;
}

const api = attachCarrom;
api.attach = attachCarrom;
api.handleHttp = handleHttp;
api.wss = wss;

module.exports = api;
