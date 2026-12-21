const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const ASSETS_DIR = path.join(ROOT, 'assets');
const WSS = WebSocket.WebSocketServer || WebSocket.Server;

const MAX_PAYLOAD = 64 * 1024; // 64 KB (supports WebRTC SDP/ICE & game snapshots)
const MAX_ROOMS = 500;
const MAX_PEERS_PER_ROOM = 16; // Covers 8-player cap cleanly and lets host handle "full"
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg'
};

// Block server source, config, and hidden files from being served over HTTP
const BLOCKED_NAMES = new Set(['server.js', 'package.json', 'package-lock.json', 'yarn.lock']);

function safeResolve(baseDir, relPath) {
  const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.resolve(baseDir, normalized);
  if (full !== baseDir && !full.startsWith(baseDir + path.sep)) return null;
  return full;
}

function findStaticFile(urlPath) {
  let clean;
  try {
    clean = decodeURIComponent(urlPath.split('?')[0]);
  } catch (e) {
    return null;
  }

  // Page routes
  if (clean === '/' || clean === '/ludo' || clean === '/ludo/') {
    clean = '/index.html';
  } else if (clean === '/spy' || clean === '/spy/' || clean === '/traitor' || clean === '/traitor/') {
    clean = '/spy.html';
  }

  const rel = clean.replace(/^\/+/, '');
  if (!rel) return null;

  const baseName = path.basename(rel).toLowerCase();
  if (baseName.startsWith('.') || BLOCKED_NAMES.has(baseName)) return null;

  const ext = path.extname(baseName);
  if (!MIME[ext]) return null;

  // Build candidate paths so both /assets/foo and /foo work regardless of folder layout
  const candidates = [safeResolve(ROOT, rel)];
  if (rel.startsWith('assets/')) {
    candidates.push(safeResolve(ROOT, rel.slice('assets/'.length)));
  } else {
    candidates.push(safeResolve(ASSETS_DIR, rel));
  }

  for (const filePath of candidates) {
    if (!filePath) continue;
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile()) return { filePath, ext, stat };
    } catch (e) {
      // Try next candidate
    }
  }
  return null;
}

const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  const reqUrl = (req.url || '/').split('?')[0];

  if (reqUrl === '/health' || reqUrl === '/ping') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('ok');
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const found = findStaticFile(reqUrl);
  if (!found) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const isHtml = found.ext === '.html' || found.ext === '.htm';
  const headers = {
    'Content-Type': MIME[found.ext] || 'application/octet-stream',
    'Content-Length': found.stat.size,
    'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff'
  };

  res.writeHead(200, headers);
  if (method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(found.filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
});

// Low-latency WebSocket relay + WebRTC signaling server
// perMessageDeflate: false avoids zlib CPU overhead on Render free instances
const wss = new WSS({
  server,
  perMessageDeflate: false,
  maxPayload: MAX_PAYLOAD
});

const rooms = new Map(); // code -> { host: ws, guests: Map<id, ws>, nextId: number }

function sendJSON(ws, obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(obj));
    return true;
  } catch (e) {
    return false;
  }
}

function makeRoomCode() {
  for (let attempt = 0; attempt < 40; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(5);
    for (let i = 0; i < 5; i++) {
      code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
}

function leaveCurrentRoom(ws) {
  const code = ws._roomCode;
  if (!code) return;

  ws._roomCode = null;
  const room = rooms.get(code);
  if (!room) return;

  if (ws._isHost && room.host === ws) {
    rooms.delete(code);
    for (const guest of room.guests.values()) {
      guest._roomCode = null;
      sendJSON(guest, { t: 'hostleft' });
      try {
        guest.close(1000, 'Host left');
      } catch (e) {}
    }
    room.guests.clear();
  } else if (ws._peerId) {
    const id = ws._peerId;
    if (room.guests.get(id) === ws) {
      room.guests.delete(id);
      sendJSON(room.host, { t: 'peerleft', id });
    }
    ws._peerId = null;
  }
}

wss.on('connection', (ws, req) => {
  // Flush small packets immediately instead of waiting on Nagle's buffering
  if (req && req.socket && typeof req.socket.setNoDelay === 'function') {
    req.socket.setNoDelay(true);
  }

  ws.isAlive = true;
  ws._roomCode = null;
  ws._isHost = false;
  ws._peerId = null;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    ws.isAlive = true;
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch (e) {
      return;
    }
    if (!m || typeof m !== 'object') return;

    const t = m.t;

    if (t === 'ping') {
      sendJSON(ws, { t: 'pong' });
      return;
    }

    if (t === 'create') {
      if (ws._roomCode) leaveCurrentRoom(ws);
      if (rooms.size >= MAX_ROOMS) {
        sendJSON(ws, { t: 'nojoin' });
        return;
      }
      const code = makeRoomCode();
      const room = { host: ws, guests: new Map(), nextId: 1 };
      rooms.set(code, room);
      ws._roomCode = code;
      ws._isHost = true;
      ws._peerId = 'host';
      sendJSON(ws, { t: 'created', code });
      return;
    }

    if (t === 'join') {
      if (ws._roomCode) leaveCurrentRoom(ws);
      const code = String(m.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room || !room.host || room.host.readyState !== WebSocket.OPEN || room.guests.size >= MAX_PEERS_PER_ROOM) {
        sendJSON(ws, { t: 'nojoin' });
        return;
      }
      const id = String(room.nextId++);
      room.guests.set(id, ws);
      ws._roomCode = code;
      ws._isHost = false;
      ws._peerId = id;
      sendJSON(ws, { t: 'joined', code });
      sendJSON(room.host, { t: 'peerjoin', id });
      return;
    }

    if (t === 'toHost') {
      const room = ws._roomCode && rooms.get(ws._roomCode);
      if (!room || ws._isHost || !ws._peerId) return;
      sendJSON(room.host, { t: 'from', id: ws._peerId, d: m.d });
      return;
    }

    if (t === 'toGuest') {
      const room = ws._roomCode && rooms.get(ws._roomCode);
      if (!room || !ws._isHost) return;
      const guest = room.guests.get(String(m.to));
      if (!guest) return;
      sendJSON(guest, { t: 'data', d: m.d });
      return;
    }

    if (t === 'kick') {
      const room = ws._roomCode && rooms.get(ws._roomCode);
      if (!room || !ws._isHost) return;
      const id = String(m.id);
      const guest = room.guests.get(id);
      if (!guest) return;
      room.guests.delete(id);
      guest._roomCode = null;
      guest._peerId = null;
      // Delay close briefly so any preceding { t: 'full' } message finishes flushing
      setTimeout(() => {
        try {
          if (guest.readyState === WebSocket.OPEN) guest.close(1000, 'Removed from room');
        } catch (e) {}
      }, 150);
      return;
    }
  });

  ws.on('close', () => {
    leaveCurrentRoom(ws);
  });

  ws.on('error', () => {
    leaveCurrentRoom(ws);
  });
});

// Terminate silently dead connections (e.g., mobile devices losing signal)
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      leaveCurrentRoom(ws);
      try {
        ws.terminate();
      } catch (e) {}
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch (e) {}
  }
}, 25000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Ludo server is running on port ' + PORT);
});
