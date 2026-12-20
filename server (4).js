// Ludo online: serves index.html and relays messages between players in a room.
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');

const FILES = { '/capture.mp3': ['capture.mp3', 'audio/mpeg'], '/kill.mp3': ['kill.mp3', 'audio/mpeg'], '/assets/skeld.jpg': ['skeld.jpg', 'image/jpeg'], '/assets/skeld_mask.png': ['skeld_mask.png', 'image/png'] };
const server = http.createServer((req, res) => {
  if (req.url === '/healthz') { res.end('ok'); return; }
  if (req.url.split('?')[0] === '/spy') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'spy.html')));
    return;
  }
  const au = FILES[req.url.split('?')[0]];
  if (au) {
    try {
      const b = fs.readFileSync(path.join(__dirname, au[0]));
      res.writeHead(200, { 'Content-Type': au[1], 'Content-Length': b.length, 'Cache-Control': 'public, max-age=86400' });
      res.end(b);
    } catch (e) { res.writeHead(404); res.end(); }
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
});

const wss = new WebSocketServer({ server, perMessageDeflate: false }); // compression adds CPU + latency the free 0.1-CPU instance can't spare
const rooms = new Map(); // code -> { host: ws, guests: Map(id -> ws) }
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const newCode = () => Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.random() * 32 | 0]).join('');

wss.on('connection', (ws, req) => {
  try { req.socket.setNoDelay(true); } catch (e) {} // disable Nagle's algorithm: send small game packets immediately instead of buffering them
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', raw => {
    if (raw.length > 20000) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') return send(ws, { t: 'pong' });

    if (m.t === 'create' && !ws.room) {
      let c; do { c = newCode(); } while (rooms.has(c));
      rooms.set(c, { host: ws, guests: new Map() });
      ws.room = c; ws.role = 'host';
      return send(ws, { t: 'created', code: c });
    }
    if (m.t === 'join' && !ws.room) {
      const code = String(m.code || '').toUpperCase(), r = rooms.get(code);
      if (!r || r.guests.size >= 7) return send(ws, { t: 'nojoin' });
      const id = 'g' + Math.random().toString(36).slice(2, 9);
      ws.room = code; ws.role = 'guest'; ws.gid = id;
      r.guests.set(id, ws);
      send(ws, { t: 'joined', id });
      return send(r.host, { t: 'peerjoin', id });
    }

    const r = rooms.get(ws.room);
    if (!r) return;
    if (ws.role === 'guest' && m.t === 'toHost') send(r.host, { t: 'from', id: ws.gid, d: m.d });
    else if (ws.role === 'host') {
      if (m.t === 'toGuest') send(r.guests.get(m.to), { t: 'data', d: m.d });
      else if (m.t === 'kick') { const g = r.guests.get(m.id); if (g) g.close(); }
    }
  });

  ws.on('close', () => {
    const r = rooms.get(ws.room);
    if (!r) return;
    if (ws.role === 'guest') { r.guests.delete(ws.gid); send(r.host, { t: 'peerleft', id: ws.gid }); }
    else { r.guests.forEach(g => { send(g, { t: 'hostleft' }); g.close(); }); rooms.delete(ws.room); }
  });
});

// Drop dead connections
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false; ws.ping();
}), 25000);

server.listen(process.env.PORT || 3000, () => console.log('Ludo server is running'));
