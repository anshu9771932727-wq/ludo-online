// Traitor Station 3D — Single-file server (serves Ludo index.html, embedded 3D /spy client,
// model.dae + 46 textures directly from AmongUs+-+Mapa+Final.zip or unzipped folder, and WebSocket game engine).
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const FILES = {
  '/capture.mp3': ['capture.mp3', 'audio/mpeg'],
  '/kill.mp3': ['kill.mp3', 'audio/mpeg'],
  '/assets/skeld.jpg': ['skeld.jpg', 'image/jpeg'],
  '/assets/skeld_mask.png': ['skeld_mask.png', 'image/png']
};
const MIME = {
  '.dae': 'model/vnd.collada+xml; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

/* ================= 3D map loader (supports .zip archive OR unzipped model.dae + model/) ================= */
let zipCache = null, daeGzipCache = null;

function loadZipMap() {
  if (zipCache !== null) return zipCache;
  zipCache = { buf: null, map: new Map() };
  const baseRoot = path.resolve(__dirname);
  const searchDirs = [baseRoot, path.join(baseRoot, 'assets')];
  let zipPath = null;
  for (const dir of searchDirs) {
    try {
      const names = fs.readdirSync(dir);
      const found = names.find(n => /among.*us.*\.zip$/i.test(n)) || names.find(n => /\.zip$/i.test(n));
      if (found) { zipPath = path.join(dir, found); break; }
    } catch (e) {}
  }
  if (!zipPath) return zipCache;
  try {
    const buf = fs.readFileSync(zipPath);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return zipCache;
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    for (let i = 0; i < count && p + 46 <= buf.length; i++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) break;
      const method = buf.readUInt16LE(p + 10);
      const compSize = buf.readUInt32LE(p + 20);
      const nLen = buf.readUInt16LE(p + 28), eLen = buf.readUInt16LE(p + 30), cLen = buf.readUInt16LE(p + 32);
      const localOff = buf.readUInt32LE(p + 42);
      const rawName = buf.toString('utf8', p + 46, p + 46 + nLen).replace(/\\/g, '/');
      const m = rawName.match(/(?:^|\/)(model\.dae|model\/.+)$/i);
      if (m) zipCache.map.set(m[1].toLowerCase(), { method, compSize, localOff });
      p += 46 + nLen + eLen + cLen;
    }
    zipCache.buf = buf;
    console.log(`Loaded 3D map archive: ${path.basename(zipPath)} (${zipCache.map.size} files)`);
  } catch (e) { console.error('Zip load error:', e.message); }
  return zipCache;
}

function sendModelPayload(req, res, ext, buf) {
  const ct = MIME[ext] || 'application/octet-stream';
  const wantsGzip = ext === '.dae' && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  if (wantsGzip) {
    if (!daeGzipCache) daeGzipCache = zlib.gzipSync(buf, { level: 6 });
    res.writeHead(200, { 'Content-Type': ct, 'Content-Encoding': 'gzip', 'Content-Length': daeGzipCache.length, 'Cache-Control': 'public, max-age=86400' });
    res.end(daeGzipCache);
    return;
  }
  res.writeHead(200, { 'Content-Type': ct, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
  res.end(buf);
}

function serveModelFile(urlPath, req, res) {
  let clean;
  try { clean = decodeURIComponent(urlPath); } catch (e) { return false; }
  const stripped = clean.replace(/^\/assets(?=\/model(?:\/|\.dae$))/, '');
  if (stripped !== '/model.dae' && !stripped.startsWith('/model/')) return false;
  const rel = stripped.slice(1);
  const ext = path.extname(rel).toLowerCase();
  const baseRoot = path.resolve(__dirname);
  const dirs = [baseRoot, path.join(baseRoot, 'assets')];
  try {
    for (const d of fs.readdirSync(baseRoot, { withFileTypes: true })) {
      if (d.isDirectory() && d.name !== 'node_modules' && d.name !== '.git' && d.name !== 'model') {
        dirs.push(path.join(baseRoot, d.name));
      }
    }
  } catch (e) {}

  for (const dir of dirs) {
    const full = path.resolve(dir, rel);
    if (!full.startsWith(baseRoot + path.sep)) continue;
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      if (ext === '.dae' && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) {
        sendModelPayload(req, res, ext, daeGzipCache ? Buffer.alloc(0) : fs.readFileSync(full));
        return true;
      }
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'public, max-age=86400' });
      fs.createReadStream(full).pipe(res);
      return true;
    } catch (e) {}
  }

  const z = loadZipMap(), entry = z.map.get(rel.toLowerCase());
  if (entry && z.buf) {
    try {
      if (ext === '.dae' && daeGzipCache && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) {
        sendModelPayload(req, res, ext, Buffer.alloc(0));
        return true;
      }
      const o = entry.localOff;
      const start = o + 30 + z.buf.readUInt16LE(o + 26) + z.buf.readUInt16LE(o + 28);
      const raw = z.buf.subarray(start, start + entry.compSize);
      const out = entry.method === 0 ? raw : zlib.inflateRawSync(raw);
      sendModelPayload(req, res, ext, out);
      return true;
    } catch (e) { console.error('Zip read error:', e.message); }
  }

  res.writeHead(404);
  res.end();
  return true;
}

/* ================= embedded /spy client (all 3D map, lighting, 15-player, area labels & UI fixes) ================= */
const SPY_HTML = (function () {/*
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Traitor Station 3D</title>
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}[hidden]{display:none!important}
html,body{margin:0;height:100%;background:#04070d;color:#eef3f8;font-family:"Avenir Next","Segoe UI",Roboto,system-ui,sans-serif;overflow:hidden;touch-action:none;user-select:none}
#gl{position:fixed;inset:0;width:100vw;height:100vh;display:block;z-index:0}
#hudcv{position:fixed;inset:0;width:100vw;height:100vh;display:block;z-index:1;pointer-events:none}

.panel{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:safe center;gap:12px;background:radial-gradient(circle at 50% 25%,rgba(22,38,58,.90),rgba(5,9,16,.96));backdrop-filter:blur(6px);padding:20px;text-align:center;overflow:auto;z-index:8;animation:fadeIn .25s ease}
h1{font:900 clamp(34px,7vw,54px) Georgia,serif;margin:0;letter-spacing:.05em;text-shadow:0 6px 28px rgba(0,0,0,.7),0 0 28px rgba(56,189,248,.25)}
h2{margin:0}
.badge3d{display:inline-block;padding:3px 10px;border-radius:99px;background:linear-gradient(90deg,#0284c7,#6366f1);font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;box-shadow:0 0 18px rgba(56,189,248,.4)}
input,button,select{font:inherit;padding:11px 14px;border-radius:12px;border:1px solid #44566c;background:#192331;color:inherit;width:min(86vw,330px);transition:transform .08s ease,background .15s ease,border-color .15s ease,box-shadow .15s ease}
input:focus,select:focus{outline:none;border-color:#7dd3fc;box-shadow:0 0 0 3px rgba(125,211,252,.2)}
button{background:linear-gradient(180deg,#f8fafc,#d3dfec);color:#0f1722;font-weight:800;cursor:pointer;border:none;box-shadow:0 4px 16px rgba(0,0,0,.4)}
button:active:not(:disabled){transform:scale(.96)}
button:disabled{opacity:.42;cursor:not-allowed}
button.g{background:#1d293a;color:#e8edf2;border:1px solid #3f5166;box-shadow:none}
.row{display:flex;gap:8px;width:min(86vw,330px)}.row input{flex:1;width:auto}.row button{width:auto;min-width:86px}
#err{color:#ff948a;min-height:18px;font-size:14px}
small{color:#94a3b8}
.rc{font:900 42px "Courier New",monospace;letter-spacing:.22em;padding:8px 20px;border-radius:14px;background:#0a111b;border:1px solid #38bdf866;text-shadow:0 0 20px rgba(56,189,248,.45)}
ul{list-style:none;padding:0;margin:4px 0;display:grid;gap:6px;width:min(86vw,330px)}
#pl{flex:0 0 auto;max-height:24vh;overflow-y:auto;padding-right:2px}
#pl li{display:flex;align-items:center;gap:10px;background:#16202e;border:1px solid #2b3c52;padding:7px 12px;border-radius:10px;font-weight:600;text-align:left}

#hud{position:fixed;left:14px;top:12px;pointer-events:none;width:min(58vw,285px);z-index:3;background:rgba(8,14,24,.64);backdrop-filter:blur(8px);border:1px solid rgba(148,163,184,.24);border-radius:14px;padding:10px 12px;box-shadow:0 10px 26px rgba(0,0,0,.45)}
#bar{height:12px;background:rgba(0,0,0,.6);border-radius:99px;overflow:hidden;border:1px solid rgba(255,255,255,.12)}
#bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#22c55e,#86efac);box-shadow:0 0 12px rgba(74,222,128,.7);transition:width .35s cubic-bezier(.22,1,.36,1)}
#role{font-weight:800;font-size:13px;letter-spacing:.04em;margin-top:8px;text-shadow:0 1px 4px #000}
#tl{margin-top:5px;font-size:13px;line-height:1.45;color:#dbe4ee;text-shadow:0 1px 3px #000}
#tl .done{color:#6ee7b7;text-decoration:line-through;opacity:.75}

#topctrl{position:fixed;right:14px;top:12px;z-index:4;display:flex;gap:8px;align-items:center}
#topctrl button{width:auto;padding:7px 11px;font-size:12px;border-radius:10px;background:rgba(15,23,36,.78);color:#e2e8f0;border:1px solid rgba(148,163,184,.3);backdrop-filter:blur(6px)}
#ping{padding:6px 9px;font-size:11px;font-weight:800;border-radius:9px;background:rgba(10,16,28,.78);border:1px solid rgba(148,163,184,.28);color:#4ade80;pointer-events:none;letter-spacing:.03em}
#ping.mid{color:#facc15}#ping.bad{color:#f87171}

#btns{position:fixed;right:12px;bottom:12px;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;max-width:276px;z-index:4}
#btns button{position:relative;overflow:hidden;width:76px;height:76px;border-radius:50%;padding:0;font-size:11px;font-weight:900;letter-spacing:.03em;border:2px solid rgba(255,255,255,.38);box-shadow:0 8px 20px rgba(0,0,0,.55);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
#btns button span.kb{font-size:10px;opacity:.72;font-weight:700}
#btns button span.cd{position:absolute;inset:0;background:rgba(0,0,0,.6);transform-origin:bottom;pointer-events:none}
#btns button .lbl{position:relative;z-index:1;line-height:1.1;white-space:pre-line}
#btns button.k{background:radial-gradient(circle at 35% 30%,#ff695f,#b91c1c)!important;color:#fff!important}
#btns button.u{background:radial-gradient(circle at 35% 30%,#ffffff,#cbd5e1)!important;color:#0f172a!important}
#btns button.em{background:radial-gradient(circle at 35% 30%,#fbbf24,#d97706)!important;color:#111827!important}
#btns button.rdy{box-shadow:0 0 0 3px #fef08a,0 0 24px rgba(250,204,21,.7),0 8px 20px rgba(0,0,0,.55)!important;animation:btnPulse 1.05s infinite ease-in-out}
#btns button.k.rdy{box-shadow:0 0 0 3px #fca5a5,0 0 24px rgba(239,68,68,.8),0 8px 20px rgba(0,0,0,.55)!important}
#btns button.off{opacity:.36;filter:grayscale(.55);box-shadow:0 3px 10px rgba(0,0,0,.35)}
@media (hover:none) and (pointer:coarse){#btns button span.kb{display:none}}

label{display:flex;justify-content:space-between;align-items:center;gap:10px;width:min(86vw,330px);font-size:14px}
#set{display:grid;gap:8px;padding:12px;border-radius:14px;background:rgba(15,23,34,.75);border:1px solid #2c3e54}
#alert{position:fixed;top:12px;left:50%;transform:translateX(-50%);background:linear-gradient(90deg,#991b1b,#dc2626,#991b1b);color:#fff;font-weight:800;font-size:13px;letter-spacing:.04em;padding:9px 18px;border-radius:12px;border:1px solid rgba(255,255,255,.28);z-index:4;pointer-events:none;text-align:center;box-shadow:0 6px 26px rgba(220,38,38,.55);animation:alertPulse .85s infinite alternate}
#alert.lights{background:linear-gradient(90deg,#713f12,#ca8a04,#713f12);box-shadow:0 6px 26px rgba(202,138,4,.5)}

#taskmodal{position:fixed;inset:0;z-index:7;background:rgba(4,8,15,.72);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:14px;animation:fadeIn .18s ease}
.tablet{position:relative;width:min(94vw,430px);background:linear-gradient(180deg,#1a2433,#0f1622);border:2px solid #475d78;border-radius:20px;padding:16px;box-shadow:0 24px 60px rgba(0,0,0,.75),inset 0 1px 0 rgba(255,255,255,.12);text-align:center}
.tabhead{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #2a3a4f}
.tabhead h3{margin:0;font-size:16px;letter-spacing:.05em;text-transform:uppercase;color:#7dd3fc}
.tabclose{width:34px!important;height:34px;padding:0!important;border-radius:10px!important;background:#263447!important;color:#e2e8f0!important;font-size:16px;box-shadow:none!important}
.tabmsg{min-height:20px;font-size:13px;font-weight:700;margin-top:8px;color:#cbd5e1}
.tabmsg.ok{color:#4ade80}.tabmsg.bad{color:#f87171}

.wire-box{position:relative;display:flex;justify-content:space-between;align-items:center;height:220px;padding:10px 6px;background:#090e17;border-radius:12px;border:1px solid #26354a;overflow:hidden}
.wire-col{display:flex;flex-direction:column;justify-content:space-between;height:100%;z-index:2}
.wire-node{width:54px;height:36px;border-radius:8px;border:2px solid rgba(255,255,255,.35);cursor:pointer;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:12px;color:#0b0f14;box-shadow:0 3px 10px rgba(0,0,0,.4)}
.wire-node.sel{transform:scale(1.1);box-shadow:0 0 0 3px #fff}
.wire-node.done{opacity:.85;box-shadow:0 0 14px #4ade80}
.wire-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1}

.swipe-track{position:relative;height:110px;background:linear-gradient(180deg,#111a28,#090e17);border:2px solid #33465e;border-radius:14px;overflow:hidden;margin:12px 0}
.swipe-slot{position:absolute;left:12px;right:12px;top:16px;height:14px;background:#020408;border-radius:99px;border:1px solid #334155}
.swipe-card{position:absolute;left:12px;top:24px;width:96px;height:66px;border-radius:10px;background:linear-gradient(135deg,#38bdf8,#1d4ed8);border:2px solid #e0f2fe;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:900;font-size:11px;color:#fff;cursor:grab;box-shadow:0 8px 20px rgba(0,0,0,.5)}
.swipe-card:active{cursor:grabbing}
.swipe-leds{display:flex;justify-content:flex-end;gap:8px;padding:6px 12px}
.led{width:12px;height:12px;border-radius:50%;background:#334155;border:1px solid #000}
.led.g{background:#4ade80;box-shadow:0 0 10px #4ade80}.led.r{background:#ef4444;box-shadow:0 0 10px #ef4444}

.kp-wrap{display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap}
.sticky{background:#fef08a;color:#1e293b;padding:10px 14px;border-radius:6px;font-family:"Courier New",monospace;font-weight:900;font-size:20px;letter-spacing:.14em;transform:rotate(-3deg);box-shadow:0 6px 16px rgba(0,0,0,.4)}
.kp-disp{background:#041a10;color:#4ade80;font-family:"Courier New",monospace;font-size:24px;font-weight:900;letter-spacing:.2em;padding:8px 12px;border-radius:8px;border:1px solid #166534;margin-bottom:8px;min-height:44px}
.kp-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;width:210px;margin:0 auto}
.kp-grid button{width:100%;padding:12px 0;font-size:18px;border-radius:10px;background:#243246;color:#f8fafc;border:1px solid #415570;box-shadow:none}

.simon-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;width:220px;margin:10px auto}
.simon-cell{aspect-ratio:1;border-radius:12px;background:#1e2c40;border:2px solid #354b68;cursor:pointer;transition:background .1s,box-shadow .1s,transform .08s}
.simon-cell.lit{background:#38bdf8;border-color:#e0f2fe;box-shadow:0 0 22px #38bdf8;transform:scale(1.04)}
.simon-cell.err{background:#ef4444;box-shadow:0 0 22px #ef4444}

.hold-gauge{height:34px;background:#080d15;border:2px solid #33465e;border-radius:12px;overflow:hidden;margin:12px 0}
.hold-fill{height:100%;width:0%;background:linear-gradient(90deg,#f59e0b,#4ade80);transition:width .05s linear}
.hold-btn{width:100%!important;padding:18px!important;font-size:16px!important;border-radius:14px!important;background:linear-gradient(180deg,#fbbf24,#d97706)!important;color:#111827!important}

.sw-row{display:flex;justify-content:center;gap:12px;margin:16px 0}
.sw-col{display:flex;flex-direction:column;align-items:center;gap:8px}
.sw-btn{width:48px!important;height:78px;border-radius:10px!important;background:#1e293b!important;border:2px solid #475569!important;position:relative;padding:0!important}
.sw-btn::after{content:"";position:absolute;left:6px;right:6px;height:30px;border-radius:6px;background:#cbd5e1;top:38px;transition:top .15s,background .15s}
.sw-btn.on::after{top:6px;background:#4ade80;box-shadow:0 0 12px #4ade80}

.hand-pad{width:140px;height:150px;margin:12px auto;border-radius:20px;border:3px solid #ef4444;background:radial-gradient(circle,#2b1015,#0e070a);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;cursor:pointer;font-size:44px;box-shadow:0 0 26px rgba(239,68,68,.35)}
.hand-pad.active{border-color:#4ade80;background:radial-gradient(circle,#103320,#07140d);box-shadow:0 0 28px rgba(74,222,128,.55)}

.scan-box{position:relative;height:170px;background:#07131a;border:2px solid #0ea5e9;border-radius:14px;overflow:hidden;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;margin:10px 0}
.scan-beam{position:absolute;left:0;right:0;height:6px;background:#38bdf8;box-shadow:0 0 18px #38bdf8;animation:scanMove 1.4s ease-in-out infinite alternate}
@keyframes scanMove{from{top:8px}to{top:156px}}

#astcv{width:100%;height:220px;background:#040812;border:2px solid #1e3a5f;border-radius:12px;display:block;cursor:crosshair}

#ov{position:fixed;inset:0;background:rgba(6,10,18,.92);backdrop-filter:blur(8px);z-index:6;display:flex;flex-direction:column;align-items:center;justify-content:safe center;gap:10px;padding:16px;text-align:center;overflow:auto;animation:fadeIn .22s ease}
#mv{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:7px;width:min(94vw,560px);max-height:42vh;overflow-y:auto;padding-right:2px}
#mv button{display:flex;align-items:center;gap:10px;width:100%;justify-content:flex-start;background:#1e293b;color:#f1f5f9;border:1px solid #334155;box-shadow:none;padding:9px 12px}
#mv button:hover:not(:disabled){background:#2a3a52;border-color:#64748b}
#mv button.voted{border-color:#4ade80;background:#132f23}
#mv button.skipbtn{grid-column:1/-1;justify-content:center}
.dot{width:14px;height:14px;border-radius:50%;display:inline-block;flex:none;border:2px solid rgba(0,0,0,.4)}
#mc{width:min(94vw,560px);height:118px;overflow:auto;text-align:left;font-size:14px;background:rgba(0,0,0,.42);border:1px solid #2b3a4f;border-radius:10px;padding:9px;display:flex;flex-direction:column;gap:4px}
#ov .row{width:min(94vw,560px)}
#ejectcv{width:min(94vw,520px);height:210px;border-radius:16px;border:1px solid #2b3b52;background:#03060c}

#reveal,#cutscene{position:fixed;inset:0;z-index:10;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;text-align:center;padding:20px;cursor:pointer;animation:fadeIn .2s ease}
#reveal.crew{background:radial-gradient(circle,#145337,#040e09)}
#reveal.imp{background:radial-gradient(circle,#681212,#0a0202)}
#reveal h1{font-size:clamp(42px,12vw,108px);margin:0;letter-spacing:.08em;animation:revealZoom .45s cubic-bezier(.16,1,.3,1)}
#reveal.imp h1{color:#ff5b52;text-shadow:0 0 40px rgba(255,60,50,.6)}
#reveal.crew h1{color:#6ee7a3;text-shadow:0 0 40px rgba(74,222,128,.5)}
#reveal p{max-width:440px;font-size:18px;line-height:1.5;margin:0}

#cutscene{pointer-events:none;background:radial-gradient(circle,rgba(120,16,16,.92),rgba(8,4,8,.96))}
#cutscene.meet{background:radial-gradient(circle,rgba(180,83,9,.92),rgba(12,8,4,.95))}
#cutscene h1{font-size:clamp(34px,9vw,78px);color:#fff;text-shadow:0 0 34px rgba(255,80,70,.8);animation:revealZoom .35s cubic-bezier(.16,1,.3,1)}
.slashbar{position:absolute;width:130vw;height:14px;background:linear-gradient(90deg,transparent,#fff,#ef4444,#fff,transparent);transform:rotate(-18deg);box-shadow:0 0 30px #ef4444;animation:slashAnim .55s ease-out forwards}

@keyframes fadeIn{from{opacity:0}to{opacity:1}}
@keyframes revealZoom{from{opacity:0;transform:scale(1.25);letter-spacing:.18em}to{opacity:1;transform:scale(1);letter-spacing:.08em}}
@keyframes btnPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.06)}}
@keyframes alertPulse{from{opacity:.88;transform:translateX(-50%) scale(.99)}to{opacity:1;transform:translateX(-50%) scale(1.02)}}
@keyframes slashAnim{from{opacity:1;transform:rotate(-18deg) scaleX(.1)}to{opacity:0;transform:rotate(-18deg) scaleX(1.2)}}
</style>
<script type="importmap">
{
  "imports": {
    "three": "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"
  }
}
</script>
</head>
<body>
<canvas id="gl"></canvas>
<canvas id="hudcv"></canvas>

<div class="panel" id="menu">
  <span class="badge3d">3D HD Edition</span>
  <h1>Traitor Station</h1>
  <small>3 to 15 players. Solve interactive tasks, explore in 3D, and catch the traitors.</small>
  <input id="name" placeholder="Your name" maxlength="14" autocomplete="off">
  <button id="mk">Create room</button>
  <div class="row"><input id="code" placeholder="Room code" maxlength="5" autocomplete="off" style="text-transform:uppercase"><button id="jn">Join</button></div>
  <div id="err"></div>
  <small id="mapstat">Loading 3D map…</small>
</div>

<div class="panel" id="lobby" hidden>
  <small>Room code</small><div class="rc" id="rc"></div>
  <button class="g" id="cpy">Copy invite</button>
  <ul id="pl"></ul>
  <small id="ss"></small>
  <div id="set" hidden>
    <label>Player speed <span id="sv">1.0x</span><input type="range" id="sp" min="0.5" max="2" step="0.1" value="1" style="width:150px"></label>
    <label>Traitors <select id="si" style="width:150px"><option>1</option><option>2</option><option>3</option></select></label>
    <label>Kill cooldown <select id="sk" style="width:150px"><option value="10">10 s</option><option value="20" selected>20 s</option><option value="30">30 s</option><option value="40">40 s</option></select></label>
    <label>Tasks each <select id="st" style="width:150px"><option>3</option><option selected>4</option><option>5</option><option>6</option></select></label>
  </div>
  <button id="go" hidden>Start game</button>
  <small id="lstat"></small>
  <small id="wait" hidden>Waiting for the host to start. Need at least 3 players.</small>
  <button class="g" onclick="location.reload()">Leave</button>
</div>

<div id="hud" hidden><div id="bar"><i></i></div><div id="role"></div><div id="tl"></div></div>
<div id="topctrl" hidden>
  <span id="ping">HOST</span>
  <button id="gfxBtn" title="Switch graphics quality">GFX: High</button>
  <button id="camBtn" title="Switch 3D camera angle (C)">Cam: 3D</button>
  <button id="mapBtn" title="Toggle Map (M)">Map</button>
</div>
<div id="alert" hidden></div>

<div id="btns" hidden>
  <button id="bs1" class="k"><span class="cd"></span><span class="lbl">LIGHTS</span><span class="kb">F</span></button>
  <button id="bs2" class="k"><span class="cd"></span><span class="lbl">REACTOR</span><span class="kb">G</span></button>
  <button id="bv" class="k"><span class="cd"></span><span class="lbl">VENT</span><span class="kb">V</span></button>
  <button id="bk" class="k"><span class="cd"></span><span class="lbl">KILL</span><span class="kb">Q</span></button>
  <button id="bem" class="em"><span class="cd"></span><span class="lbl">MEET</span><span class="kb">B</span></button>
  <button id="br" class="u"><span class="cd"></span><span class="lbl">REPORT</span><span class="kb">R</span></button>
  <button id="bu" class="u"><span class="cd"></span><span class="lbl">USE</span><span class="kb">E</span></button>
</div>

<div id="taskmodal" hidden></div>
<div id="ov" hidden></div>
<div id="reveal" hidden></div>
<div id="cutscene" hidden></div>

<script type="module">
import * as THREE from 'three';
import { ColladaLoader } from 'three/addons/loaders/ColladaLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $=id=>document.getElementById(id);
const glCv=$('gl'),hudCv=$('hudcv'),hc=hudCv.getContext('2d');
const esc=s=>String(s).replace(/[&<>"']/g,x=>'&#'+x.charCodeAt(0)+';');
const COL=[
  '#e0453b','#3b82e0','#2fa45b','#f2c230','#a855f7',
  '#f97316','#ec4899','#22d3ee','#84cc16','#92400e',
  '#e2e8f0','#475569','#9f1239','#fb7185','#d6b88d'
];
const W=5145,H=3051,SP=300,PR=17,MW=1287,MH=763,CELL=4;
const S=0.05;

const ST=[
  [402,1650,"Reactor core","simon"],
  [778,566,"Upper engine","hold"],
  [662,1978,"Lower engine","hold"],
  [1330,1302,"Security cams","swipe"],
  [1802,1150,"Medbay scan","scan"],
  [1794,1942,"Wiring","wires"],
  [2482,2494,"Fuel","hold"],
  [2302,502,"Trash chute","hold"],
  [3226,1726,"Admin card","swipe"],
  [3250,2650,"Comms","wires"],
  [3902,2350,"Shields","wires"],
  [3806,606,"Weapons","asteroids"],
  [3450,1250,"Oxygen","keypad"],
  [4750,1350,"Navigation","keypad"]
];

const ROOMS=[
  [540,1410,"REACTOR"],
  [890,670,"UPPER ENGINE"],
  [890,2170,"LOWER ENGINE"],
  [1350,1360,"SECURITY"],
  [1860,1170,"MEDBAY"],
  [1860,2030,"ELECTRICAL"],
  [2720,820,"CAFETERIA"],
  [2560,2240,"STORAGE"],
  [3280,1740,"ADMIN"],
  [3290,2600,"COMMS"],
  [3850,660,"WEAPONS"],
  [3480,1250,"O2"],
  [3900,2310,"SHIELDS"],
  [4680,1380,"NAVIGATION"]
];

const VENTS=[[378,1118],[782,978],[1702,1402],[3950,850],[4726,1194],[3702,2450],[1750,1802],[722,1950]];
const LP=[1894,1942],RP=[[450,1502],[930,1002]],SPAWN=[2722,1002];

function getAreaName(x,y){
  let best='',bd=1e9;
  for(let i=0;i<ROOMS.length;i++){
    const d=Math.hypot(x-ROOMS[i][0],y-ROOMS[i][1]);
    if(d<bd){bd=d;best=ROOMS[i][2]}
  }
  return best;
}

function cryptoRand(){
  if(window.crypto&&crypto.getRandomValues){const a=new Uint32Array(1);crypto.getRandomValues(a);return a[0]/4294967296}
  return Math.random();
}
function fisherYates(arr){
  const a=arr.slice();
  for(let i=a.length-1;i>0;i--){const j=Math.floor(cryptoRand()*(i+1));[a[i],a[j]]=[a[j],a[i]]}
  return a;
}

let WALK=null,miniCv=null,maskFailed=false,mapReady=false,mapFailed=false;
let maskBounds={minX:160*S,maxX:4940*S,minZ:200*S,maxZ:2850*S};

async function fetchWithFallback(urls){
  for(const u of urls){
    try{const r=await fetch(u);if(r.ok)return r}catch(e){}
  }
  throw new Error('not found');
}

function buildMinimap(w){
  const sc=5,mw=Math.ceil(MW/sc),mh=Math.ceil(MH/sc);
  const mc=document.createElement('canvas');mc.width=mw;mc.height=mh;
  const x=mc.getContext('2d');
  x.fillStyle='rgba(6,12,22,0.90)';x.beginPath();x.roundRect(0,0,mw,mh,10);x.fill();
  const id=x.getImageData(0,0,mw,mh),d=id.data;
  for(let y=1;y<mh-1;y++){
    for(let px=1;px<mw-1;px++){
      const sy=y*sc,sx=px*sc;
      if(!w[sy*MW+sx])continue;
      const edge=!w[(sy-sc)*MW+sx]||!w[(sy+sc)*MW+sx]||!w[sy*MW+(sx-sc)]||!w[sy*MW+(sx+sc)];
      const idx=(y*mw+px)*4;
      if(edge){d[idx]=125;d[idx+1]=211;d[idx+2]=252;d[idx+3]=245}
      else{d[idx]=34;d[idx+1]=54;d[idx+2]=80;d[idx+3]=230}
    }
  }
  x.putImageData(id,0,0);
  x.strokeStyle='rgba(56,189,248,0.5)';x.lineWidth=2;
  x.beginPath();x.roundRect(1,1,mw-2,mh-2,10);x.stroke();
  miniCv=mc;
}

fetchWithFallback(['/assets/skeld_mask.png','/skeld_mask.png']).then(r=>r.blob()).then(b=>createImageBitmap(b)).then(bm=>{
  const cc=document.createElement('canvas');cc.width=MW;cc.height=MH;
  const x=cc.getContext('2d');x.drawImage(bm,0,0);
  const d=x.getImageData(0,0,MW,MH).data,w=new Uint8Array(MW*MH);
  let minGX=MW,maxGX=0,minGY=MH,maxGY=0;
  for(let gy=0;gy<MH;gy++){
    for(let gx=0;gx<MW;gx++){
      const ok=d[(gy*MW+gx)*4]>127?1:0;
      w[gy*MW+gx]=ok;
      if(ok){
        if(gx<minGX)minGX=gx;if(gx>maxGX)maxGX=gx;
        if(gy<minGY)minGY=gy;if(gy>maxGY)maxGY=gy;
      }
    }
  }
  WALK=w;
  const padX=(maxGX-minGX)*0.025*CELL*S,padZ=(maxGY-minGY)*0.025*CELL*S;
  maskBounds={
    minX:minGX*CELL*S-padX,
    maxX:maxGX*CELL*S+padX,
    minZ:minGY*CELL*S-padZ,
    maxZ:maxGY*CELL*S+padZ
  };
  buildMinimap(w);
  alignLoadedMap();
  updateLobbyState();
}).catch(()=>{maskFailed=true;updateLobbyState()});

const SET=()=>({speed:Math.max(.5,Math.min(2,+$('sp').value||1)),imps:+$('si').value||1,kcd:+$('sk').value||20,tasks:+$('st').value||4});
const spd=()=>SP*(V&&V.spd?V.spd:1);
const hitPt=(x,y)=>!WALK||x<0||y<0||x>=MW*CELL||y>=MH*CELL||!WALK[(y/CELL|0)*MW+(x/CELL|0)];
const hit=(x,y)=>hitPt(x,y)||hitPt(x-PR,y)||hitPt(x+PR,y)||hitPt(x,y-PR)||hitPt(x,y+PR);
function step(p,dx,dy,dt){
  const nx=p.x+dx*spd()*dt,ny=p.y+dy*spd()*dt;
  if(!p.alive){
    p.x=Math.max(40,Math.min(W-40,nx));
    p.y=Math.max(40,Math.min(H-40,ny));
    return;
  }
  const stuck=hit(p.x,p.y);
  if(!hit(nx,p.y)||(stuck&&!hitPt(nx,p.y)))p.x=nx;
  if(!hit(p.x,ny)||(stuck&&!hitPt(p.x,ny)))p.y=ny;
}
function hasLOS(ax,ay,bx,by){
  if(!WALK)return true;
  const dx=bx-ax,dy=by-ay,d=Math.hypot(dx,dy);
  if(d<45)return true;
  const steps=Math.min(48,Math.ceil(d/26));
  for(let i=1;i<steps;i++){
    const px=ax+dx*(i/steps),py=ay+dy*(i/steps);
    if(hitPt(px,py))return false;
  }
  return true;
}
const dist=(a,b,x,y)=>Math.hypot(a-x,b-y);

let lastKs=null,ws=null,pingIv=0,rttMs=80,rttInit=false,lobbyN=0,srvOk=true,mode='menu',V=null;
const D={};

const err=t=>{$('err').textContent=t||''};
const show=id=>['menu','lobby'].forEach(s=>$(s).hidden=s!==id);
const send=d=>{ws&&ws.readyState===1&&ws.send(JSON.stringify(d))};
const nm=()=>$('name').value.trim().slice(0,14);
function connect(onopen){
  if(!/^https?:$/.test(location.protocol)){mode='menu';err('Open the game from your server link, not directly from the file.');return}
  const sock=ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host);
  sock.onopen=()=>{onopen();startPing()};
  sock.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch(x){return}onServer(m)};
  sock.onclose=()=>{if(ws!==sock)return;clearInterval(pingIv);if(mode!=='menu')reset('Connection lost.')};
}
function startPing(){
  clearInterval(pingIv);
  const sp=()=>send({t:'ping',ts:Math.round(performance.now())});
  setTimeout(sp,300);pingIv=setInterval(sp,2000);
}
function reset(t){
  clearInterval(pingIv);rttMs=80;rttInit=false;lobbyN=0;srvOk=true;V=null;lastKs=null;mode='menu';
  closeTaskModal(false);joy=null;miniBig=false;camInit=false;lastTlHtml='';lastRoleTxt='';lastBarW='';lastAlertTxt='';lastAlertCls='';lastIn='';for(const k in btnCache)delete btnCache[k];
  const w=ws;ws=null;try{w&&w.close()}catch(e){}
  ['hud','topctrl','btns','ov','set','alert','reveal','cutscene','taskmodal'].forEach(i=>$(i).hidden=true);
  show('menu');err(t);
}
function updateLobbyState(){
  if(mode!=='host')return;
  const n=lobbyN;
  $('go').disabled=n<3||!WALK||!srvOk;
  $('lstat').textContent=maskFailed?'Map collision mask failed to load.':!srvOk?'Server could not load the map mask.':!WALK?'Loading collision mask\u2026':mapFailed?'Upload AmongUs+-+Mapa+Final.zip (or model.dae) to your repo.':!mapReady?'Loading high-res 3D map\u2026':n<3?`Need ${3-n} more player${3-n>1?'s':''} to start. (${n}/15)`:`3D Station ready (${n}/15) \u2014 launch when ready!`;
}
function lobbyList(n){
  $('pl').innerHTML=n.map((s,i)=>`<li><span class="dot" style="background:${COL[i%COL.length]}"></span>${esc(s)}</li>`).join('');
}
['sp','si','sk','st'].forEach(i=>$(i).addEventListener('input',()=>{$('sv').textContent=(+$('sp').value).toFixed(1)+'x';if(mode==='host')send({t:'settings',set:SET()})}));
function onServer(m){
  if(m.t==='s'){
    const s=m.s;
    if(s&&s.f===1)applyFast(s);else if(s){V=s;onSnap()}
  }else if(m.t==='pong'){
    const rtt=Math.max(1,Math.round(performance.now()-(+m.ts||0)));
    rttMs=rttInit?Math.round(rttMs*.65+rtt*.35):rtt;rttInit=true;
    const el=$('ping');el.textContent=rttMs+' ms';el.className=rttMs<110?'':rttMs<230?'mid':'bad';
  }else if(m.t==='lobby'){
    lobbyN=m.n|0;srvOk=m.ok!==false;lobbyList(m.names||[]);$('ss').textContent=m.set||'';updateLobbyState();
  }else if(m.t==='created'){
    err('');show('lobby');$('rc').textContent=m.code;$('go').hidden=false;$('set').hidden=false;$('wait').hidden=true;
    $('ping').textContent='\u2026';$('ping').className='';
    send({t:'settings',set:SET()});
  }else if(m.t==='joined'){
    err('');show('lobby');$('rc').textContent=m.code;$('go').hidden=true;$('set').hidden=true;$('wait').hidden=false;
    $('ping').textContent='\u2026';$('ping').className='';
  }else if(m.t==='nojoin'){
    reset(
      m.why==='started'?'That game has already started.':
      m.why==='full'?'That room is full (max 15 players).':
      m.why==='name'?'That name is already taken in this room. Choose a different name.':
      'Room not found. Check the code.'
    );
  }else if(m.t==='hostleft'){
    reset('The host left the game.');
  }
}
$('mk').onclick=()=>{
  mode='host';err('Connecting\u2026 the server can take up to a minute to wake up.');
  connect(()=>send({t:'create',name:nm()||'Host'}));
};
$('jn').onclick=()=>{
  const code=$('code').value.trim().toUpperCase();
  if(code.length<4)return err('Enter the 5-letter room code.');
  mode='guest';err('Connecting\u2026 the server can take up to a minute to wake up.');
  connect(()=>send({t:'join',code,name:nm()||'Friend'}));
};
$('go').onclick=()=>{if(lobbyN<3||!WALK)return;send({t:'start'})};
$('cpy').onclick=()=>{try{navigator.clipboard.writeText(`Join my Traitor Station 3D game: open ${location.origin}/spy , enter your name, type room code ${$('rc').textContent} and press Join.`)}catch(e){}$('cpy').textContent='Copied!'};

let AC=null,killBuf=null,master=null;
function ac(){
  if(!AC){
    try{AC=new(window.AudioContext||window.webkitAudioContext)()}catch(e){return null}
    master=AC.createGain();master.gain.value=.9;master.connect(AC.destination);
    fetchWithFallback(['/kill.mp3','/assets/kill.mp3']).then(r=>r.arrayBuffer()).then(b=>AC.decodeAudioData(b)).then(b=>{killBuf=b}).catch(()=>{});
  }
  if(AC.state==='suspended')AC.resume();
  return AC;
}
['pointerdown','keydown'].forEach(ev=>addEventListener(ev,ac,{passive:true}));
function outNode(pan){
  if(!pan||!AC.createStereoPanner)return master;
  const p=AC.createStereoPanner();p.pan.value=Math.max(-1,Math.min(1,pan));p.connect(master);return p;
}
function tone(f,d,type,v,delay=0,pan=0,f2=0){
  if(!ac())return;
  const t=AC.currentTime+delay,o=AC.createOscillator(),g=AC.createGain();
  o.type=type;o.frequency.setValueAtTime(f,t);if(f2)o.frequency.exponentialRampToValueAtTime(f2,t+d);
  g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(v,t+.01);g.gain.exponentialRampToValueAtTime(.0001,t+d);
  o.connect(g);g.connect(outNode(pan));o.start(t);o.stop(t+d+.02);
}
function thump(v,pan,freq,dur){
  if(!ac())return;
  const len=Math.max(1,AC.sampleRate*dur|0),b=AC.createBuffer(1,len,AC.sampleRate),d=b.getChannelData(0);
  for(let i=0;i<len;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/len,2.5);
  const s=AC.createBufferSource(),f=AC.createBiquadFilter(),g=AC.createGain();
  s.buffer=b;f.type='lowpass';f.frequency.value=freq;g.gain.value=v;s.connect(f);f.connect(g);g.connect(outNode(pan));s.start();
}
const sfx={
  step:(v,pan)=>thump(v,pan,420+Math.random()*250,.08),
  click:()=>tone(780,.04,'triangle',.12),
  zap:()=>tone(520,.08,'sawtooth',.14,0,0,980),
  laser:()=>tone(940,.11,'sawtooth',.12,0,0,220),
  err:()=>tone(180,.2,'sawtooth',.16,0,0,120),
  done:()=>{tone(660,.15,'triangle',.22);tone(990,.26,'triangle',.22,.12)},
  alarm:()=>{tone(520,.3,'sawtooth',.16,0,0,380);tone(520,.3,'sawtooth',.16,.35,0,380)},
  fix:()=>{tone(440,.12,'triangle',.2);tone(660,.12,'triangle',.2,.1);tone(880,.3,'triangle',.2,.2)},
  meet:()=>{for(let i=0;i<4;i++)tone(320,.18,'square',.15,i*.22,0,240)},
  reveal:imp=>{if(imp){tone(110,.9,'sawtooth',.22,0,0,70);tone(165,.9,'sawtooth',.14,0,0,90)}else{tone(392,.2,'triangle',.2);tone(523,.2,'triangle',.2,.18);tone(659,.4,'triangle',.2,.36)}},
  vent:()=>{thump(.5,0,900,.12);tone(160,.15,'square',.1,0,0,90)},
  win:()=>{[523,659,784,1047].forEach((f,i)=>tone(f,.25,'triangle',.22,i*.15))},
  lose:()=>{[392,330,262,196].forEach((f,i)=>tone(f,.3,'sawtooth',.16,i*.2))},
  kill:()=>{
    if(!ac())return;
    if(killBuf){const s=AC.createBufferSource();s.buffer=killBuf;s.connect(master);s.start()}
    else{thump(.75,0,240,.24);tone(180,.28,'sawtooth',.26,0,0,48)}
  }
};

// THREE.JS 3D Engine
const renderer=new THREE.WebGLRenderer({canvas:glCv,antialias:true,powerPreference:'high-performance'});
let gfxHigh=true;
renderer.setPixelRatio(Math.min(1.75,devicePixelRatio||1));
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.shadowMap.enabled=true;
renderer.shadowMap.autoUpdate=false;
renderer.shadowMap.type=THREE.PCFSoftShadowMap;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.18;

const scene=new THREE.Scene();
scene.background=new THREE.Color(0x03060c);
scene.fog=new THREE.Fog(0x03060c,125,360);

const pmrem=new THREE.PMREMGenerator(renderer);
const envRT=pmrem.fromScene(new RoomEnvironment(),0.04);
scene.environment=envRT.texture;
pmrem.dispose();

const camera=new THREE.PerspectiveCamera(42,innerWidth/innerHeight,0.5,600);
let camMode=0;
const CAM_CFG=[{h:22,z:16,fov:42,label:'Cam: 3D'},{h:31,z:7.5,fov:40,label:'Cam: Top'}];
$('camBtn').onclick=()=>{
  camMode=(camMode+1)%CAM_CFG.length;
  camera.fov=CAM_CFG[camMode].fov;camera.updateProjectionMatrix();
  $('camBtn').textContent=CAM_CFG[camMode].label;
  sfx.click();
};
$('gfxBtn').onclick=()=>{
  gfxHigh=!gfxHigh;
  $('gfxBtn').textContent=gfxHigh?'GFX: High':'GFX: Smooth';
  renderer.setPixelRatio(Math.min(gfxHigh?1.75:1.15,devicePixelRatio||1));
  dirLight.shadow.mapSize.set(gfxHigh?2048:1024,gfxHigh?2048:1024);
  if(dirLight.shadow.map){dirLight.shadow.map.dispose();dirLight.shadow.map=null}
  renderer.setSize(innerWidth,innerHeight,false);
  renderer.shadowMap.needsUpdate=true;
  sfx.click();
};
$('mapBtn').onclick=()=>{miniBig=!miniBig;sfx.click()};

const hemiLight=new THREE.HemisphereLight(0xf1f7ff,0x1e2c42,1.15);
scene.add(hemiLight);

const dirLight=new THREE.DirectionalLight(0xfff9f0,1.75);
dirLight.castShadow=true;
dirLight.shadow.mapSize.set(2048,2048);
dirLight.shadow.camera.near=2;dirLight.shadow.camera.far=120;
const shBox=30;
dirLight.shadow.camera.left=-shBox;dirLight.shadow.camera.right=shBox;
dirLight.shadow.camera.top=shBox;dirLight.shadow.camera.bottom=-shBox;
dirLight.shadow.bias=-0.0005;
dirLight.shadow.normalBias=0.04;
scene.add(dirLight);
scene.add(dirLight.target);

const rimLight=new THREE.DirectionalLight(0x7dd3fc,0.52);
rimLight.position.set(-40,34,-28);
scene.add(rimLight);

const playerLight=new THREE.PointLight(0xeef6ff,24,38,1.0);
playerLight.position.set(SPAWN[0]*S,6.8,SPAWN[1]*S);
scene.add(playerLight);

const sabLight=new THREE.PointLight(0xff2222,0,62,1.0);
scene.add(sabLight);

function buildStarfield(){
  const n=900,pos=new Float32Array(n*3),col=new Float32Array(n*3);
  for(let i=0;i<n;i++){
    pos[i*3]=(Math.random()-.5)*480+W*S*.5;
    pos[i*3+1]=-22-Math.random()*75;
    pos[i*3+2]=(Math.random()-.5)*380+H*S*.5;
    const t=Math.random();
    col[i*3]=.75+.25*t;col[i*3+1]=.85+.15*t;col[i*3+2]=1;
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.BufferAttribute(pos,3));
  g.setAttribute('color',new THREE.BufferAttribute(col,3));
  const m=new THREE.PointsMaterial({size:1.15,vertexColors:true,transparent:true,opacity:.88});
  const pts=new THREE.Points(g,m);
  scene.add(pts);
  return pts;
}
const starField=buildStarfield();

// Load Collada 3D Map (model.dae + model/* textures)
let mapRoot=null,daeModel=null,mapInfo=null;
const maxAniso=renderer.capabilities.getMaxAnisotropy();

function texHint(mat,mesh){
  const parts=[
    mat&&mat.name||'',
    mat&&mat.map&&mat.map.name||'',
    mat&&mat.map&&mat.map.image&&(mat.map.image.currentSrc||mat.map.image.src)||'',
    mesh&&mesh.name||''
  ];
  return parts.join(' ').toLowerCase();
}

function upgradeTexture(tex){
  if(!tex)return;
  tex.colorSpace=THREE.SRGBColorSpace;
  tex.anisotropy=maxAniso;
  tex.generateMipmaps=true;
  tex.minFilter=THREE.LinearMipmapLinearFilter;
  tex.magFilter=THREE.LinearFilter;
  tex.needsUpdate=true;
}

function upgradeMaterial(m,mesh){
  if(!m)return m;
  const h=texHint(m,mesh);
  const isStars=h.includes('stars');
  const isFloor=h.includes('piso')||h.includes('groundcover')||h.includes('motores-piso')||h.includes('quartz');
  const isScreen=h.includes('monitor')||h.includes('test-medicina')||h.includes('text-')||h.includes('textura-mapa');
  const isWall=h.includes('pared')||h.includes('muro')||h.includes('metal')||h.includes('reactor')||h.includes('separador');
  const isWater=h.includes('water');

  if(m.map)upgradeTexture(m.map);
  if(m.emissiveMap)upgradeTexture(m.emissiveMap);

  const std=new THREE.MeshStandardMaterial({
    name:m.name,
    color:m.color?m.color.clone():new THREE.Color(0xffffff),
    map:m.map||null,
    transparent:!!m.transparent||(m.opacity!==undefined&&m.opacity<0.99),
    opacity:m.opacity!==undefined?m.opacity:1,
    alphaTest:m.alphaTest||0,
    side:m.side!==undefined?m.side:THREE.FrontSide,
    roughness:isStars?1.0:isWater?0.18:isScreen?0.22:isWall?0.44:isFloor?0.64:0.52,
    metalness:isStars?0.0:isWater?0.25:isWall?0.34:isFloor?0.12:0.18,
    envMapIntensity:isStars?0.0:isWall?1.15:0.85
  });
  if(isScreen&&std.map){
    std.emissive=new THREE.Color(0xffffff);
    std.emissiveMap=std.map;
    std.emissiveIntensity=0.48;
  }else if(isStars&&std.map){
    std.emissive=new THREE.Color(0xffffff);
    std.emissiveMap=std.map;
    std.emissiveIntensity=0.9;
  }else if(m.emissive&&(m.emissive.r+m.emissive.g+m.emissive.b)>0.01){
    std.emissive=m.emissive.clone();
    std.emissiveIntensity=0.45;
  }
  return std;
}

function alignLoadedMap(){
  if(!mapRoot||!daeModel||!mapInfo)return;
  mapRoot.matrixAutoUpdate=true;
  daeModel.matrixAutoUpdate=true;
  mapRoot.position.set(0,0,0);
  mapRoot.scale.set(1,1,1);
  mapRoot.rotation.set(0,0,0);
  daeModel.position.set(0,0,0);
  daeModel.scale.set(1,1,1);
  daeModel.rotation.set(0,0,0);
  mapRoot.traverse(o=>{o.matrixAutoUpdate=true});
  mapRoot.updateMatrixWorld(true);

  const measureShip=()=>{
    mapRoot.updateMatrixWorld(true);
    const box=new THREE.Box3();
    const tmp=new THREE.Box3();
    let count=0;
    const marks={reactor:[],nav:[],cafe:[],comms:[]};
    const floorYs=[];
    mapInfo.meshes.forEach(item=>{
      if(item.isStars)return;
      tmp.setFromObject(item.mesh);
      if(tmp.isEmpty())return;
      box.union(tmp);count++;
      const c=tmp.getCenter(new THREE.Vector3());
      if(item.isFloor)floorYs.push(tmp.max.y);
      if(item.tag==='reactor')marks.reactor.push(c);
      else if(item.tag==='nav')marks.nav.push(c);
      else if(item.tag==='cafe')marks.cafe.push(c);
      else if(item.tag==='comms')marks.comms.push(c);
    });
    if(!count)box.setFromObject(daeModel);
    return {box,marks,floorYs};
  };

  let m=measureShip();
  const sz=m.box.getSize(new THREE.Vector3());
  if(sz.z>sz.x*1.12){
    daeModel.rotation.y=Math.PI/2;
    m=measureShip();
  }

  const avg=(arr,axis)=>arr.length?arr.reduce((s,v)=>s+v[axis],0)/arr.length:null;
  const rx=avg(m.marks.reactor,'x'),nx=avg(m.marks.nav,'x');
  const cz=avg(m.marks.cafe,'z'),cmz=avg(m.marks.comms,'z');
  const flipX=(rx!==null&&nx!==null&&rx>nx);
  const flipZ=(cz!==null&&cmz!==null&&cz>cmz);
  if(flipX&&flipZ){
    daeModel.rotation.y+=Math.PI;
    m=measureShip();
  }else if(flipX||flipZ){
    if(flipX)daeModel.scale.x*=-1;
    if(flipZ)daeModel.scale.z*=-1;
    mapInfo.meshes.forEach(({mesh})=>{
      const mats=Array.isArray(mesh.material)?mesh.material:[mesh.material];
      mats.forEach(mt=>{if(mt)mt.side=THREE.DoubleSide});
    });
    m=measureShip();
  }

  const size=m.box.getSize(new THREE.Vector3());
  const targetW=maskBounds.maxX-maskBounds.minX;
  const targetD=maskBounds.maxZ-maskBounds.minZ;
  const sx=size.x>1e-4?targetW/size.x:1;
  const szScale=size.z>1e-4?targetD/size.z:1;
  const sy=(sx+szScale)*0.5;
  mapRoot.scale.set(sx,sy,szScale);

  m=measureShip();
  const center=m.box.getCenter(new THREE.Vector3());
  const targetCX=(maskBounds.minX+maskBounds.maxX)*0.5;
  const targetCZ=(maskBounds.minZ+maskBounds.maxZ)*0.5;

  let floorY=m.box.min.y;
  if(m.floorYs.length){
    const maxAllowed=m.box.min.y+(m.box.max.y-m.box.min.y)*0.38;
    const lowFloors=m.floorYs.filter(y=>y<=maxAllowed).sort((a,b)=>a-b);
    if(lowFloors.length)floorY=lowFloors[Math.floor(lowFloors.length*0.5)];
  }

  mapRoot.position.set(targetCX-center.x,-floorY,targetCZ-center.z);
  mapRoot.updateMatrixWorld(true);

  mapRoot.traverse(o=>{o.matrixAutoUpdate=false});
  renderer.shadowMap.needsUpdate=true;
}

function load3DMap(){
  const loader=new ColladaLoader();
  const urls=['/model.dae','/assets/model.dae'];
  let idx=0;
  function tryNext(){
    if(idx>=urls.length){
      mapFailed=true;
      $('mapstat').textContent='Upload AmongUs+-+Mapa+Final.zip to your repo to show the 3D map.';
      updateLobbyState();
      return;
    }
    const url=urls[idx++];
    loader.load(url,collada=>{
      daeModel=collada.scene;
      const removeList=[];
      const meshes=[];
      daeModel.traverse(obj=>{
        if(obj.isLight||obj.isCamera){removeList.push(obj);return}
        if(!obj.isMesh)return;
        if(obj.geometry&&!obj.geometry.attributes.normal)obj.geometry.computeVertexNormals();
        const orig=Array.isArray(obj.material)?obj.material:[obj.material];
        let isStars=false,isFloor=false,tag='';
        const upgraded=orig.map(mat=>{
          const h=texHint(mat,obj);
          if(h.includes('stars'))isStars=true;
          if(h.includes('piso')||h.includes('groundcover')||h.includes('motores-piso'))isFloor=true;
          if(h.includes('reactor'))tag='reactor';
          else if(h.includes('navegacion'))tag='nav';
          else if(h.includes('cafeteria'))tag='cafe';
          else if(h.includes('comunicacion'))tag='comms';
          return upgradeMaterial(mat,obj);
        });
        obj.material=Array.isArray(obj.material)?upgraded:upgraded[0];
        obj.castShadow=!isStars&&!isFloor;
        obj.receiveShadow=!isStars;
        obj.frustumCulled=true;
        meshes.push({mesh:obj,isStars,isFloor,tag});
      });
      removeList.forEach(o=>o.parent&&o.parent.remove(o));

      if(mapRoot)scene.remove(mapRoot);
      mapRoot=new THREE.Group();
      mapRoot.add(daeModel);
      scene.add(mapRoot);
      mapInfo={meshes};
      alignLoadedMap();

      mapReady=true;
      $('mapstat').textContent='3D Map Ready (HD Textures & Lighting)';
      updateLobbyState();
    },xhr=>{
      if(xhr.total>0){
        const pct=Math.min(100,Math.round(xhr.loaded/xhr.total*100));
        $('mapstat').textContent=`Loading 3D map… ${pct}%`;
      }
    },()=>{tryNext()});
  }
  tryNext();
}
load3DMap();

// 3D Props: Vents, Stations, Emergency Ring, Sabotage Beacons
const ventMeshes=VENTS.map(([x,y])=>{
  const g=new THREE.Group();
  g.position.set(x*S,0.08,y*S);
  const hole=new THREE.Mesh(new THREE.BoxGeometry(4.4,0.12,2.9),new THREE.MeshStandardMaterial({color:0x05080d,roughness:0.9}));
  const frame=new THREE.Mesh(new THREE.BoxGeometry(4.8,0.2,3.3),new THREE.MeshStandardMaterial({color:0x52657d,metalness:0.75,roughness:0.35}));
  frame.position.y=-0.04;
  const lidPivot=new THREE.Group();
  lidPivot.position.set(0,0.1,-1.4);
  const lid=new THREE.Mesh(new THREE.BoxGeometry(4.2,0.16,2.8),new THREE.MeshStandardMaterial({color:0x3b4d63,metalness:0.7,roughness:0.35}));
  lid.position.set(0,0,1.4);lid.castShadow=true;
  lidPivot.add(lid);
  for(let j=-1;j<=1;j++){
    const slat=new THREE.Mesh(new THREE.BoxGeometry(3.4,0.19,0.22),new THREE.MeshStandardMaterial({color:0x0f1722}));
    slat.position.set(0,0.01,1.4+j*0.7);lidPivot.add(slat);
  }
  const ring=new THREE.Mesh(new THREE.RingGeometry(2.6,3.2,28),new THREE.MeshBasicMaterial({color:0xfb923c,side:THREE.DoubleSide,transparent:true,opacity:0}));
  ring.rotation.x=-Math.PI/2;ring.position.y=0.06;
  g.add(frame,hole,lidPivot,ring);
  scene.add(g);
  return {g,lidPivot,ring,open:0};
});

const stationMeshes=ST.map(([x,y])=>{
  const g=new THREE.Group();
  g.position.set(x*S,0.05,y*S);
  const beaconMat=new THREE.MeshBasicMaterial({color:0xfacc15,transparent:true,opacity:0});
  const beacon=new THREE.Mesh(new THREE.OctahedronGeometry(0.62,0),beaconMat);
  beacon.position.y=3.5;
  const ringMat=new THREE.MeshBasicMaterial({color:0xfacc15,side:THREE.DoubleSide,transparent:true,opacity:0});
  const ring=new THREE.Mesh(new THREE.RingGeometry(1.8,2.45,32),ringMat);
  ring.rotation.x=-Math.PI/2;ring.position.y=0.12;
  g.add(beacon,ring);
  scene.add(g);
  return {g,beacon,beaconMat,ring,ringMat};
});

const emGroup=new THREE.Group();
emGroup.position.set(SPAWN[0]*S,0.08,SPAWN[1]*S);
const emRing=new THREE.Mesh(new THREE.RingGeometry(2.1,2.65,28),new THREE.MeshBasicMaterial({color:0xfbbf24,side:THREE.DoubleSide,transparent:true,opacity:0.35}));
emRing.rotation.x=-Math.PI/2;emRing.position.y=0.07;
emGroup.add(emRing);
scene.add(emGroup);

function makeSabBeacon(x,y){
  const g=new THREE.Group();g.position.set(x*S,0.06,y*S);g.visible=false;
  const orbMat=new THREE.MeshBasicMaterial({color:0xef4444});
  const orb=new THREE.Mesh(new THREE.SphereGeometry(0.75,16,12),orbMat);orb.position.y=2.8;
  const ringMat=new THREE.MeshBasicMaterial({color:0xef4444,side:THREE.DoubleSide,transparent:true,opacity:0.75});
  const ring=new THREE.Mesh(new THREE.RingGeometry(2.1,2.8,28),ringMat);ring.rotation.x=-Math.PI/2;ring.position.y=0.12;
  g.add(orb,ring);scene.add(g);
  return {g,orbMat,ring,ringMat};
}
const sabLightsMesh=makeSabBeacon(LP[0],LP[1]);
const sabReactorMeshes=RP.map(([x,y])=>makeSabBeacon(x,y));

// 3D Crewmate & Dead Body Builders
function makeNameSprite(text,isImp){
  const cv=document.createElement('canvas');cv.width=320;cv.height=72;
  const x=cv.getContext('2d');
  x.font='800 30px "Avenir Next","Segoe UI",sans-serif';x.textAlign='center';x.textBaseline='middle';
  const tw=Math.min(300,x.measureText(text).width+30);
  x.fillStyle='rgba(7,12,20,0.72)';
  x.beginPath();x.roundRect(160-tw/2,12,tw,48,14);x.fill();
  x.strokeStyle=isImp?'rgba(248,113,113,0.65)':'rgba(148,163,184,0.35)';x.lineWidth=3;x.stroke();
  x.fillStyle=isImp?'#ff7b72':'#f8fafc';
  x.fillText(text,160,36,286);
  const tex=new THREE.CanvasTexture(cv);tex.colorSpace=THREE.SRGBColorSpace;
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,transparent:true,depthTest:false}));
  sp.scale.set(5.8,1.3,1);sp.position.y=4.25;
  return sp;
}

function addHat3D(parent,rawIdx,colHex){
  const ci=((rawIdx%8)+8)%8;
  const hat=new THREE.Group();hat.position.y=2.62;
  const dark=new THREE.MeshStandardMaterial({color:0x1e293b,roughness:0.4});
  if(ci===0){
    const stem=new THREE.Mesh(new THREE.CylinderGeometry(0.08,0.08,0.75,8),new THREE.MeshStandardMaterial({color:colHex}));
    stem.position.y=0.35;
    const bulb=new THREE.Mesh(new THREE.SphereGeometry(0.24,12,10),new THREE.MeshStandardMaterial({color:colHex,emissive:colHex,emissiveIntensity:0.6}));
    bulb.position.y=0.75;hat.add(stem,bulb);
  }else if(ci===1){
    const cap=new THREE.Mesh(new THREE.CylinderGeometry(0.7,0.75,0.45,16),new THREE.MeshStandardMaterial({color:0x1e3a5f,roughness:0.4}));
    cap.position.y=0.18;
    const brim=new THREE.Mesh(new THREE.BoxGeometry(1.1,0.12,0.7),dark);brim.position.set(0,0.02,0.52);
    const badge=new THREE.Mesh(new THREE.SphereGeometry(0.14,8,8),new THREE.MeshStandardMaterial({color:0xfacc15,metalness:0.8}));badge.position.set(0,0.22,0.72);
    hat.add(cap,brim,badge);
  }else if(ci===2){
    const st=new THREE.Mesh(new THREE.CylinderGeometry(0.07,0.09,0.55,8),new THREE.MeshStandardMaterial({color:0x15803d}));st.position.y=0.25;
    const lMat=new THREE.MeshStandardMaterial({color:0x4ade80,roughness:0.4});
    const l1=new THREE.Mesh(new THREE.SphereGeometry(0.32,10,8),lMat);l1.scale.set(1.2,0.3,0.7);l1.position.set(-0.34,0.56,0);l1.rotation.z=0.35;
    const l2=l1.clone();l2.position.x=0.34;l2.rotation.z=-0.35;
    hat.add(st,l1,l2);
  }else if(ci===3){
    const gMat=new THREE.MeshStandardMaterial({color:0xfacc15,metalness:0.8,roughness:0.2});
    const base=new THREE.Mesh(new THREE.CylinderGeometry(0.62,0.56,0.32,12),gMat);base.position.y=0.16;
    hat.add(base);
    for(let k=0;k<5;k++){
      const a=k/5*Math.PI*2;
      const spike=new THREE.Mesh(new THREE.ConeGeometry(0.16,0.42,6),gMat);
      spike.position.set(Math.cos(a)*0.48,0.46,Math.sin(a)*0.48);hat.add(spike);
    }
  }else if(ci===4){
    const hMat=new THREE.MeshStandardMaterial({color:0x991b1b,roughness:0.3});
    const h1=new THREE.Mesh(new THREE.ConeGeometry(0.22,0.72,10),hMat);h1.position.set(-0.46,0.28,0);h1.rotation.z=0.32;
    const h2=h1.clone();h2.position.x=0.46;h2.rotation.z=-0.32;hat.add(h1,h2);
  }else if(ci===5){
    const band=new THREE.Mesh(new THREE.TorusGeometry(0.84,0.09,8,20,Math.PI),dark);band.position.y=-0.32;
    const e1=new THREE.Mesh(new THREE.CylinderGeometry(0.28,0.28,0.22,12),new THREE.MeshStandardMaterial({color:0x38bdf8,metalness:0.5}));
    e1.rotation.z=Math.PI/2;e1.position.set(-0.85,-0.32,0);
    const e2=e1.clone();e2.position.x=0.85;hat.add(band,e1,e2);
  }else if(ci===6){
    const pMat=new THREE.MeshStandardMaterial({color:0xf472b6,roughness:0.35});
    const b1=new THREE.Mesh(new THREE.ConeGeometry(0.32,0.58,8),pMat);b1.rotation.z=-Math.PI/2;b1.position.set(-0.28,0.22,0);
    const b2=b1.clone();b2.rotation.z=Math.PI/2;b2.position.x=0.28;
    const c0=new THREE.Mesh(new THREE.SphereGeometry(0.18,10,8),pMat);c0.position.y=0.22;hat.add(b1,b2,c0);
  }else{
    const puff=new THREE.Mesh(new THREE.SphereGeometry(0.68,14,12),new THREE.MeshStandardMaterial({color:0xf8fafc,roughness:0.5}));
    puff.scale.set(1.05,0.68,1.05);puff.position.y=0.3;
    const rim=new THREE.Mesh(new THREE.CylinderGeometry(0.66,0.66,0.24,16),new THREE.MeshStandardMaterial({color:0xe2e8f0}));rim.position.y=0.06;
    hat.add(rim,puff);
  }
  parent.add(hat);
}

const playerMeshes=new Map();
function getOrCreatePlayerMesh(p,isImpTag){
  const tagKey=p.n+(isImpTag?'*':'');
  let obj=playerMeshes.get(p.id);
  if(obj){
    if(obj.tagKey!==tagKey){
      obj.root.remove(obj.label);
      obj.label=makeNameSprite(p.n+(isImpTag?' (Traitor)':''),isImpTag);
      obj.root.add(obj.label);obj.tagKey=tagKey;
    }
    return obj;
  }
  const root=new THREE.Group();
  const body=new THREE.Group();
  root.add(body);

  const suitColor=new THREE.Color(p.c);
  const suitMat=new THREE.MeshStandardMaterial({color:suitColor,roughness:0.34,metalness:0.14});
  const packMat=new THREE.MeshStandardMaterial({color:suitColor.clone().multiplyScalar(0.8),roughness:0.42,metalness:0.18});
  const visorMat=new THREE.MeshStandardMaterial({color:0x7dd3fc,roughness:0.06,metalness:0.42,emissive:0x0c4a6e,emissiveIntensity:0.42});

  const torso=new THREE.Mesh(new THREE.CapsuleGeometry(0.76,0.92,10,20),suitMat);
  torso.position.y=1.62;torso.castShadow=true;torso.receiveShadow=true;
  body.add(torso);

  const pack=new THREE.Mesh(new THREE.BoxGeometry(0.94,1.16,0.52),packMat);
  pack.position.set(0,1.56,-0.74);pack.castShadow=true;
  body.add(pack);

  const visor=new THREE.Mesh(new THREE.SphereGeometry(0.56,18,14),visorMat);
  visor.scale.set(1.12,0.72,0.58);visor.position.set(0,1.98,0.54);
  body.add(visor);

  const gleam=new THREE.Mesh(new THREE.SphereGeometry(0.18,10,8),new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:0.85}));
  gleam.scale.set(1.6,0.7,0.5);gleam.position.set(-0.24,2.14,0.83);
  body.add(gleam);

  const legGeo=new THREE.CapsuleGeometry(0.28,0.46,6,12);
  const legL=new THREE.Group();legL.position.set(-0.34,0.9,0);
  const legLm=new THREE.Mesh(legGeo,packMat);legLm.position.y=-0.35;legLm.castShadow=true;legL.add(legLm);
  const legR=new THREE.Group();legR.position.set(0.34,0.9,0);
  const legRm=new THREE.Mesh(legGeo,packMat);legRm.position.y=-0.35;legRm.castShadow=true;legR.add(legRm);
  body.add(legL,legR);

  const ghostTail=new THREE.Mesh(new THREE.ConeGeometry(0.72,0.95,12,1,true),new THREE.MeshStandardMaterial({color:suitColor,transparent:true,opacity:0.42,side:THREE.DoubleSide}));
  ghostTail.rotation.x=Math.PI;ghostTail.position.y=0.62;ghostTail.visible=false;
  body.add(ghostTail);

  addHat3D(body,Math.max(0,COL.indexOf(p.c)),p.c);

  const selfRing=new THREE.Mesh(new THREE.RingGeometry(1.15,1.45,28),new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide,transparent:true,opacity:0}));
  selfRing.rotation.x=-Math.PI/2;selfRing.position.y=0.1;
  root.add(selfRing);

  const scanRing=new THREE.Mesh(new THREE.TorusGeometry(1.2,0.08,8,28),new THREE.MeshBasicMaterial({color:0x38bdf8,transparent:true,opacity:0.85}));
  scanRing.rotation.x=Math.PI/2;scanRing.visible=false;
  root.add(scanRing);

  const label=makeNameSprite(p.n+(isImpTag?' (Traitor)':''),isImpTag);
  root.add(label);

  scene.add(root);
  obj={root,body,legL,legR,ghostTail,suitMat,packMat,visorMat,selfRing,scanRing,label,tagKey,visAlpha:1};
  playerMeshes.set(p.id,obj);
  return obj;
}

const bodyMeshes=[];
function syncBodyMeshes(){
  while(bodyMeshes.length>V.bodies.length){scene.remove(bodyMeshes.pop().g)}
  while(bodyMeshes.length<V.bodies.length){
    const b=V.bodies[bodyMeshes.length];
    const g=new THREE.Group();
    g.position.set(b.x*S,0.06,b.y*S);
    const col=new THREE.Color(b.c);
    const puddle=new THREE.Mesh(new THREE.CircleGeometry(1.65,20),new THREE.MeshBasicMaterial({color:0x991b1b,transparent:true,opacity:0.75}));
    puddle.rotation.x=-Math.PI/2;puddle.position.y=0.05;
    const half=new THREE.Mesh(new THREE.CylinderGeometry(0.75,0.75,0.95,16),new THREE.MeshStandardMaterial({color:col,roughness:0.4}));
    half.position.y=0.48;half.castShadow=true;
    const boneMat=new THREE.MeshStandardMaterial({color:0xf8fafc,roughness:0.35});
    const shaft=new THREE.Mesh(new THREE.CylinderGeometry(0.14,0.14,0.85,10),boneMat);shaft.position.y=1.22;
    const k1=new THREE.Mesh(new THREE.SphereGeometry(0.19,10,8),boneMat);k1.position.set(-0.14,1.62,0);
    const k2=k1.clone();k2.position.x=0.14;
    const ring=new THREE.Mesh(new THREE.RingGeometry(1.75,2.15,28),new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide,transparent:true,opacity:0}));
    ring.rotation.x=-Math.PI/2;ring.position.y=0.08;
    g.add(puddle,half,shaft,k1,k2,ring);
    scene.add(g);
    bodyMeshes.push({g,ring,x:b.x,y:b.y});
  }
}

// 3D Particles
const p3d=[];
const pGeo=new THREE.SphereGeometry(0.22,5,5);
for(let i=0;i<64;i++){
  const m=new THREE.Mesh(pGeo,new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:0.8}));
  m.visible=false;scene.add(m);
  p3d.push({m,active:false,vx:0,vy:0,vz:0,life:0,max:1,g:0});
}
let pCursor=0;
function allocPart(){
  for(let i=0;i<p3d.length;i++){const pt=p3d[(pCursor+i)%p3d.length];if(!pt.active){pCursor=(pCursor+i+1)%p3d.length;return pt}}
  const pt=p3d[pCursor];pCursor=(pCursor+1)%p3d.length;return pt;
}
function spawn3DBurst(wx,wy,colHex,n,spdMin,spdMax,lifeMin,lifeMax,grav=-16){
  const lim=Math.min(n,18);
  for(let i=0;i<lim;i++){
    const pt=allocPart();pt.active=true;pt.m.visible=true;pt.m.material.color.setHex(colHex);pt.m.material.opacity=0.9;
    pt.m.position.set(wx*S,1.2,wy*S);
    const a=Math.random()*Math.PI*2,sp=spdMin+Math.random()*(spdMax-spdMin);
    pt.vx=Math.cos(a)*sp;pt.vy=3+Math.random()*6;pt.vz=Math.sin(a)*sp;
    pt.life=pt.max=lifeMin+Math.random()*(lifeMax-lifeMin);pt.g=grav;
  }
}
function spawn3DDust(wx,wy){
  const pt=allocPart();pt.active=true;pt.m.visible=true;pt.m.material.color.setHex(0xdbeafe);pt.m.material.opacity=0.42;
  pt.m.position.set(wx*S+(Math.random()-.5)*.6,0.2,wy*S+(Math.random()-.5)*.6);
  pt.m.scale.setScalar(0.8);pt.vx=(Math.random()-.5)*1.5;pt.vy=1.1+Math.random()*1.2;pt.vz=(Math.random()-.5)*1.5;
  pt.life=pt.max=.30;pt.g=0;
}

// Interactive Task Minigames
let activeTask=null,taskCleanup=null;
function closeTaskModal(notify=true){
  if(taskCleanup){try{taskCleanup()}catch(e){}taskCleanup=null}
  if(notify&&activeTask!==null)send({t:'taskCancel'});
  activeTask=null;
  $('taskmodal').hidden=true;
  $('taskmodal').innerHTML='';
}
function completeActiveTask(){
  if(activeTask===null)return;
  const s=activeTask;
  sfx.done();
  const me=V&&V.pl.find(p=>p.id===V.me.id);
  if(me)spawn3DBurst(me.x,me.y,0x4ade80,20,3,9,.35,.75,-10);
  send({t:'taskDone',s});
  setTimeout(()=>closeTaskModal(false),420);
}

function openTaskModal(s,title,kind){
  if(activeTask!==null)return;
  activeTask=s;
  pushInput(true);
  send({t:'taskStart',s});
  const mod=$('taskmodal');
  mod.hidden=false;
  mod.innerHTML=`<div class="tablet"><div class="tabhead"><h3>${esc(title)}</h3><button class="tabclose" id="tclose">\u2715</button></div><div id="tbody"></div><div class="tabmsg" id="tmsg"></div></div>`;
  $('tclose').onclick=()=>closeTaskModal(true);
  const body=$('tbody'),msg=$('tmsg');

  if(kind==='wires'){
    const cols=[['#ef4444','R'],['#3b82f6','B'],['#facc15','Y'],['#ec4899','P']];
    const left=fisherYates([0,1,2,3]),right=fisherYates([0,1,2,3]);
    body.innerHTML=`<div class="wire-box" id="wbox"><svg class="wire-svg" id="wsvg"></svg><div class="wire-col" id="wL"></div><div class="wire-col" id="wR"></div></div>`;
    msg.textContent='Tap a left wire, then tap its matching color on the right.';
    const wL=$('wL'),wR=$('wR'),wsvg=$('wsvg'),wbox=$('wbox');
    let sel=null;const paired=new Map();
    left.forEach(c=>{
      const b=document.createElement('div');b.className='wire-node';b.style.background=cols[c][0];b.textContent=cols[c][1];b.dataset.c=c;
      b.onclick=()=>{if(paired.has(c))return;sfx.click();wL.querySelectorAll('.wire-node').forEach(n=>n.classList.remove('sel'));sel=c;b.classList.add('sel')};
      wL.appendChild(b);
    });
    right.forEach(c=>{
      const b=document.createElement('div');b.className='wire-node';b.style.background=cols[c][0];b.textContent=cols[c][1];b.dataset.c=c;
      b.onclick=()=>{
        if(sel===null||paired.has(c))return;
        if(sel===c){
          paired.set(c,true);sfx.zap();
          wL.querySelector(`[data-c="${c}"]`).classList.remove('sel');
          wL.querySelector(`[data-c="${c}"]`).classList.add('done');
          b.classList.add('done');sel=null;drawWires();
          if(paired.size===4){msg.textContent='WIRING COMPLETE!';msg.className='tabmsg ok';completeActiveTask()}
        }else{sfx.err();msg.textContent='Wrong terminal! Match the colors.';msg.className='tabmsg bad'}
      };
      wR.appendChild(b);
    });
    function drawWires(){
      const br=wbox.getBoundingClientRect();
      wsvg.innerHTML='';
      paired.forEach((_,c)=>{
        const lEl=wL.querySelector(`[data-c="${c}"]`).getBoundingClientRect();
        const rEl=wR.querySelector(`[data-c="${c}"]`).getBoundingClientRect();
        const x1=lEl.right-br.left,y1=lEl.top+lEl.height/2-br.top;
        const x2=rEl.left-br.left,y2=rEl.top+rEl.height/2-br.top;
        const mx=(x1+x2)/2;
        wsvg.innerHTML+=`<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" stroke="${cols[c][0]}" stroke-width="8" fill="none" stroke-linecap="round"/>`;
      });
    }
  }else if(kind==='swipe'){
    body.innerHTML=`<div class="swipe-leds"><span class="led" id="ledR"></span><span class="led" id="ledG"></span></div><div class="swipe-track" id="strack"><div class="swipe-slot"></div><div class="swipe-card" id="scard">CREW ID<br><small style="color:#e0f2fe">DRAG \u2192</small></div></div>`;
    msg.textContent='Swipe the ID card steadily from left to right.';
    const card=$('scard'),track=$('strack');
    let drag=false,startX=0,startT=0,maxX=0;
    const onDown=e=>{drag=true;startX=e.clientX;startT=performance.now();maxX=track.clientWidth-card.offsetWidth-24;card.setPointerCapture(e.pointerId);sfx.click()};
    const onMove=e=>{if(!drag)return;const dx=Math.max(0,Math.min(maxX,e.clientX-startX));card.style.left=(12+dx)+'px'};
    const onUp=e=>{
      if(!drag)return;drag=false;
      const dx=e.clientX-startX,dur=performance.now()-startT;
      if(dx<maxX*0.82){msg.textContent='Incomplete swipe. Drag all the way right.';msg.className='tabmsg bad';$('ledR').className='led r';sfx.err()}
      else if(dur<220){msg.textContent='Too fast! Swipe a little smoother.';msg.className='tabmsg bad';$('ledR').className='led r';sfx.err()}
      else if(dur>1350){msg.textContent='Too slow! Swipe a little quicker.';msg.className='tabmsg bad';$('ledR').className='led r';sfx.err()}
      else{$('ledR').className='led';$('ledG').className='led g';msg.textContent='CARD ACCEPTED!';msg.className='tabmsg ok';completeActiveTask();return}
      card.style.left='12px';
    };
    card.addEventListener('pointerdown',onDown);card.addEventListener('pointermove',onMove);card.addEventListener('pointerup',onUp);card.addEventListener('pointercancel',()=>{drag=false;card.style.left='12px'});
  }else if(kind==='keypad'){
    const code=String(Math.floor(10000+cryptoRand()*90000));
    let val='';
    body.innerHTML=`<div class="kp-wrap"><div class="sticky">CODE<br>${code}</div><div><div class="kp-disp" id="kpv">-----</div><div class="kp-grid" id="kpg"></div></div></div>`;
    msg.textContent='Enter the 5-digit security code.';
    const kpg=$('kpg'),kpv=$('kpv');
    ['1','2','3','4','5','6','7','8','9','C','0','\u2713'].forEach(k=>{
      const b=document.createElement('button');b.textContent=k;
      b.onclick=()=>{
        if(k==='C'){val='';sfx.click()}
        else if(k==='\u2713'){
          if(val===code){msg.textContent='CODE ACCEPTED!';msg.className='tabmsg ok';completeActiveTask()}
          else{val='';sfx.err();msg.textContent='Incorrect code — check sticky note!';msg.className='tabmsg bad'}
        }else if(val.length<5){val+=k;sfx.click()}
        kpv.textContent=val.padEnd(5,'-');
      };
      kpg.appendChild(b);
    });
  }else if(kind==='simon'){
    const seq=[0,1,2,3].map(()=>Math.floor(cryptoRand()*9));
    let stepIdx=0,showing=true,timers=[];
    body.innerHTML=`<div class="simon-grid" id="sgrid"></div>`;
    msg.textContent='Watch the reactor sequence…';
    const sg=$('sgrid'),cells=[];
    for(let i=0;i<9;i++){
      const d=document.createElement('div');d.className='simon-cell';
      d.onclick=()=>{
        if(showing)return;
        if(i===seq[stepIdx]){
          d.classList.add('lit');tone(420+i*55,.12,'triangle',.16);
          setTimeout(()=>d.classList.remove('lit'),220);
          stepIdx++;
          if(stepIdx>=seq.length){showing=true;msg.textContent='REACTOR CALIBRATED!';msg.className='tabmsg ok';completeActiveTask()}
        }else{
          d.classList.add('err');sfx.err();msg.textContent='Wrong tile! Replaying sequence…';msg.className='tabmsg bad';
          setTimeout(()=>{d.classList.remove('err');playSeq()},500);
        }
      };
      sg.appendChild(d);cells.push(d);
    }
    function playSeq(){
      showing=true;stepIdx=0;msg.textContent='Watch the glowing tiles…';msg.className='tabmsg';
      seq.forEach((idx,k)=>{
        timers.push(setTimeout(()=>{
          cells[idx].classList.add('lit');tone(420+idx*55,.16,'triangle',.16);
          timers.push(setTimeout(()=>cells[idx].classList.remove('lit'),320));
          if(k===seq.length-1)timers.push(setTimeout(()=>{showing=false;msg.textContent='Now tap the 4 tiles in order!'},420));
        },450+k*520));
      });
    }
    playSeq();
    taskCleanup=()=>timers.forEach(clearTimeout);
  }else if(kind==='hold'){
    body.innerHTML=`<div class="hold-gauge"><div class="hold-fill" id="hfill"></div></div><button class="hold-btn" id="hbtn">HOLD TO ENGAGE</button>`;
    msg.textContent='Press and hold until gauge reaches 100%.';
    let pct=0,down=false;
    const btn=$('hbtn'),fill=$('hfill');
    btn.onpointerdown=()=>{down=true;sfx.click()};
    const stop=()=>{down=false};
    btn.onpointerup=stop;btn.onpointerleave=stop;btn.onpointercancel=stop;
    const iv=setInterval(()=>{
      if(down){pct=Math.min(100,pct+2.4);if(Math.random()<.28)tone(240+pct*5,.05,'sawtooth',.04)}
      else pct=Math.max(0,pct-1.2);
      fill.style.width=pct+'%';
      if(pct>=100){clearInterval(iv);msg.textContent='SYSTEM CHARGED!';msg.className='tabmsg ok';completeActiveTask()}
    },45);
    taskCleanup=()=>clearInterval(iv);
  }else if(kind==='scan'){
    body.innerHTML=`<div class="scan-box"><div class="scan-beam"></div><div style="font-size:44px">\uD83E\uDDEC</div><div id="scantxt" style="font-family:monospace;color:#7dd3fc;font-size:13px">Initializing Bio-Scan…</div></div><div class="hold-gauge"><div class="hold-fill" id="sfill"></div></div>`;
    msg.textContent='Hold still while Medbay scans your suit…';
    let pct=0;
    const notes=['Checking O2 pressure…','Analyzing crew DNA…','Verifying suit seal…','Finalizing medical log…'];
    const iv=setInterval(()=>{
      pct=Math.min(100,pct+2.0);
      $('sfill').style.width=pct+'%';
      $('scantxt').textContent=notes[Math.min(3,Math.floor(pct/25))]+' '+Math.round(pct)+'%';
      if(Math.round(pct)%20===0)tone(620+pct*3,.06,'sine',.08);
      if(pct>=100){clearInterval(iv);msg.textContent='BIO-SCAN VERIFIED!';msg.className='tabmsg ok';completeActiveTask()}
    },60);
    taskCleanup=()=>clearInterval(iv);
  }else if(kind==='asteroids'){
    body.innerHTML=`<canvas id="astcv" width="380" height="220"></canvas>`;
    msg.textContent='Tap/click 6 asteroids to blast them! (0 / 6)';
    const acv=$('astcv'),ax=acv.getContext('2d');
    let hits=0,lasers=[],rocks=[],rafId=0;
    const spawnRock=()=>rocks.push({x:acv.width+20,y:28+Math.random()*(acv.height-56),vx:-1.8-Math.random()*2.1,vy:(Math.random()-.5)*.9,r:17+Math.random()*11,rot:Math.random()*6});
    for(let i=0;i<4;i++){spawnRock();rocks[i].x=90+i*85}
    acv.onpointerdown=e=>{
      const r=acv.getBoundingClientRect(),px=(e.clientX-r.left)*(acv.width/r.width),py=(e.clientY-r.top)*(acv.height/r.height);
      sfx.laser();lasers.push({x:px,y:py,l:1});
      for(let i=rocks.length-1;i>=0;i--){
        if(Math.hypot(rocks[i].x-px,rocks[i].y-py)<rocks[i].r+14){
          rocks.splice(i,1);hits++;spawnRock();
          msg.textContent=`Destroyed ${hits} / 6 asteroids!`;
          if(hits>=6){msg.textContent='SECTOR CLEAR!';msg.className='tabmsg ok';completeActiveTask()}
          break;
        }
      }
    };
    function loopAst(){
      rafId=requestAnimationFrame(loopAst);
      ax.fillStyle='#040812';ax.fillRect(0,0,acv.width,acv.height);
      ax.strokeStyle='rgba(56,189,248,0.12)';ax.lineWidth=1;
      for(let x=0;x<acv.width;x+=38){ax.beginPath();ax.moveTo(x,0);ax.lineTo(x,acv.height);ax.stroke()}
      for(let y=0;y<acv.height;y+=38){ax.beginPath();ax.moveTo(0,y);ax.lineTo(acv.width,y);ax.stroke()}
      if(rocks.length<4)spawnRock();
      rocks.forEach(rk=>{
        rk.x+=rk.vx;rk.y+=rk.vy;rk.rot+=.03;
        if(rk.x<-30){rk.x=acv.width+25;rk.y=28+Math.random()*(acv.height-56)}
        ax.save();ax.translate(rk.x,rk.y);ax.rotate(rk.rot);
        ax.fillStyle='#64748b';ax.strokeStyle='#cbd5e1';ax.lineWidth=2;
        ax.beginPath();
        for(let k=0;k<7;k++){const a=k/7*6.283,rr=rk.r*(k%2?.78:1.05);if(k===0)ax.moveTo(Math.cos(a)*rr,Math.sin(a)*rr);else ax.lineTo(Math.cos(a)*rr,Math.sin(a)*rr)}
        ax.closePath();ax.fill();ax.stroke();ax.restore();
      });
      for(let i=lasers.length-1;i>=0;i--){
        const l=lasers[i];l.l-=.12;if(l.l<=0){lasers.splice(i,1);continue}
        ax.strokeStyle=`rgba(74,222,128,${l.l})`;ax.lineWidth=3;
        ax.beginPath();ax.moveTo(0,acv.height);ax.lineTo(l.x,l.y);ax.moveTo(acv.width,acv.height);ax.lineTo(l.x,l.y);ax.stroke();
      }
    }
    loopAst();
    taskCleanup=()=>cancelAnimationFrame(rafId);
  }else if(kind==='lights'){
    const st=[0,1,2,3,4].map(()=>cryptoRand()>.6);
    if(st.every(Boolean))st[Math.floor(cryptoRand()*5)]=false;
    body.innerHTML=`<div class="sw-row" id="swr"></div>`;
    msg.textContent='Flip all 5 breakers ON to restore ship power!';
    const swr=$('swr');
    function renderSw(){
      swr.innerHTML='';
      st.forEach((on,i)=>{
        const col=document.createElement('div');col.className='sw-col';
        col.innerHTML=`<span class="led ${on?'g':''}"></span><button class="sw-btn ${on?'on':''}"></button>`;
        col.querySelector('button').onclick=()=>{
          st[i]=!st[i];sfx.click();renderSw();
          if(st.every(Boolean)){msg.textContent='POWER RESTORED!';msg.className='tabmsg ok';completeActiveTask()}
        };
        swr.appendChild(col);
      });
    }
    renderSw();
  }else if(kind==='reactor'){
    body.innerHTML=`<div class="hand-pad" id="hpad">\uD83D\uDD90\uFE0F<small style="font-size:12px;color:#fff">HOLD PALM</small></div><div class="hold-gauge"><div class="hold-fill" id="rfill"></div></div>`;
    msg.textContent='Hold the biometric handprint to stabilize the reactor!';
    const pad=$('hpad'),fill=$('rfill');
    let pct=0,down=false;
    pad.onpointerdown=()=>{down=true;pad.classList.add('active');sfx.click()};
    const stop=()=>{down=false;pad.classList.remove('active')};
    pad.onpointerup=stop;pad.onpointerleave=stop;pad.onpointercancel=stop;
    const iv=setInterval(()=>{
      if(down)pct=Math.min(100,pct+2.8);else pct=Math.max(0,pct-2);
      fill.style.width=pct+'%';
      if(pct>=100){clearInterval(iv);msg.textContent='PANEL STABILIZED!';msg.className='tabmsg ok';completeActiveTask()}
    },45);
    taskCleanup=()=>clearInterval(iv);
  }
}

function tryUse(){
  if(!V||V.ph!=='play'||activeTask!==null)return;
  const me=V.pl.find(p=>p.id===V.me.id);if(!me)return;
  const px=D[me.id]?D[me.id].x:me.x,py=D[me.id]?D[me.id].y:me.y;
  if(V.me.role==='imp'){
    if(V.me.vent!=null&&me.a)send({t:'use'});
    return;
  }
  if(V.sab&&me.a){
    if(V.sab.type==='lights'&&dist(LP[0],LP[1],px,py)<155){openTaskModal('L','Restore Electrical Lights','lights');return}
    if(V.sab.type==='reactor'){
      for(let i=0;i<RP.length;i++){
        if(!V.sab.fix[i]&&dist(RP[i][0],RP[i][1],px,py)<155){openTaskModal('R'+i,'Stabilize Reactor Panel '+(i+1),'reactor');return}
      }
    }
  }
  const tk=V.me.tasks.find(q=>!q.d&&dist(ST[q.s][0],ST[q.s][1],px,py)<155);
  if(tk)openTaskModal(tk.s,ST[tk.s][2],ST[tk.s][3]);
}

// Cutscenes, Role Reveal, Ejection
let cutTimer=0,ejectRaf=0;
function showCutscene(title,sub,cls,dur=1500,slash=false){
  const cs=$('cutscene');
  cs.className=cls||'';
  cs.innerHTML=(slash?'<div class="slashbar"></div>':'')+`<h1>${esc(title)}</h1><p style="font-size:18px;font-weight:700;margin:0">${esc(sub||'')}</p>`;
  cs.hidden=false;
  clearTimeout(cutTimer);cutTimer=setTimeout(()=>{cs.hidden=true},dur);
}

function startEjectionAnim(ej,txt){
  cancelAnimationFrame(ejectRaf);
  const cv=$('ejectcv');if(!cv)return;
  const x=cv.getContext('2d'),w=cv.width,h=cv.height;
  const st=[];for(let i=0;i<75;i++)st.push({x:Math.random()*w,y:Math.random()*h,r:.8+Math.random()*1.8,s:.3+Math.random()*1.2});
  const t0=performance.now();
  function draw(){
    if($('ov').dataset.k!=='r')return;
    ejectRaf=requestAnimationFrame(draw);
    const el=(performance.now()-t0)/1000;
    x.fillStyle='#03060c';x.fillRect(0,0,w,h);
    st.forEach(s=>{
      s.x=(s.x-s.s+w)%w;
      x.fillStyle='rgba(220,238,255,0.85)';x.beginPath();x.arc(s.x,s.y,s.r,0,7);x.fill();
    });
    if(ej){
      const px=-40+el*(w+120)/4.6,py=h*.44+Math.sin(el*2.5)*14;
      x.save();x.translate(px,py);x.rotate(el*3.4);
      x.fillStyle=ej.c;x.strokeStyle='#0d121a';x.lineWidth=3;
      x.beginPath();x.roundRect(-16,-22,32,38,14);x.fill();x.stroke();
      x.fillStyle='#7dd3fc';x.beginPath();x.roundRect(-2,-14,18,12,6);x.fill();x.stroke();
      x.restore();
    }
    const shown=txt.slice(0,Math.floor(el*28));
    x.fillStyle='#f8fafc';x.font='800 18px "Avenir Next","Segoe UI",sans-serif';x.textAlign='center';
    x.fillText(shown,w/2,h-26);
  }
  draw();
}

// Client UI & Snapshots
const prev={gid:null,ph:null,sab:null,done:-1,vent:null,over:false};
const btnCache={};
function setBtn(id,label,cdPct,ready,off){
  const c0=Math.round(Math.max(0,Math.min(1,cdPct))*50)/50;
  const sig=label+'|'+c0+'|'+(ready?1:0)+'|'+(off?1:0);
  if(btnCache[id]===sig)return;
  btnCache[id]=sig;
  const el=$(id);
  el.querySelector('.lbl').textContent=label;
  el.querySelector('.cd').style.transform=`scaleY(${c0})`;
  el.classList.toggle('rdy',!!ready);
  el.classList.toggle('off',!!off);
}
function reveal(){
  const imp=V.me.role==='imp',me=V.pl.find(p=>p.id===V.me.id),mates=V.pl.filter(p=>p.r==='imp'&&p.id!==V.me.id).map(p=>p.n);
  const r=$('reveal');r.className=imp?'imp':'crew';
  r.innerHTML=`<small>You are</small><h1>${imp?'TRAITOR':'CREWMATE'}</h1><span class="dot" style="background:${me?me.c:'#fff'};width:36px;height:36px"></span><p>${imp?'Eliminate the crew without being caught.'+(mates.length?'<br>Your partner'+(mates.length>1?'s':'')+': <b>'+esc(mates.join(', '))+'</b>':''):'Solve interactive tasks around the 3D station and find the traitors.'}</p><small>Tap to continue</small>`;
  r.hidden=false;sfx.reveal(imp);
  clearTimeout(reveal.t);reveal.t=setTimeout(()=>{r.hidden=true},5500);
}
$('reveal').onclick=()=>{$('reveal').hidden=true};

let prevBodyCnt=0,camShake=0,camInit=false;
const camPos=new THREE.Vector3(SPAWN[0]*S,22,SPAWN[1]*S+16);
const camLook=new THREE.Vector3(SPAWN[0]*S,1,SPAWN[1]*S);

function events(){
  const m=V.me,P=prev;
  if(V.gid!==P.gid){
    P.gid=V.gid;P.ph=null;P.sab=null;P.done=-1;P.vent=null;P.over=false;
    prevBodyCnt=0;camInit=false;closeTaskModal(false);
    playerMeshes.forEach(obj=>scene.remove(obj.root));playerMeshes.clear();
    if(V.ph==='play')reveal();
  }
  const doneCnt=m.tasks.filter(t=>t.d).length;
  P.done=doneCnt;

  const sab=V.sab&&V.ph==='play'?V.sab.type:null;
  if(sab&&!P.sab){sfx.alarm();camShake=1.1}
  else if(!sab&&P.sab&&V.ph==='play'){sfx.fix()}
  P.sab=sab;

  if((m.vent!=null)!==(P.vent!=null))sfx.vent();
  P.vent=m.vent;

  if(V.ph==='meeting'&&P.ph!=='meeting'){
    closeTaskModal(false);sfx.meet();camShake=1.5;prevBodyCnt=0;
    const isEm=V.meet&&V.meet.kind==='emergency';
    showCutscene(isEm?'EMERGENCY MEETING!':'DEAD BODY REPORTED!',`Called by ${V.meet?V.meet.by:''}`,'meet',1700,false);
  }
  if(V.ph==='play'&&V.bodies.length>prevBodyCnt){
    for(let i=prevBodyCnt;i<V.bodies.length;i++)spawn3DBurst(V.bodies[i].x,V.bodies[i].y,0xef4444,24,3,10,.35,.75,-18);
  }
  prevBodyCnt=V.bodies.length;

  if(V.ph==='play'&&P.ph!=='play'){
    V.pl.forEach(p=>{if(D[p.id]){D[p.id].x=p.x;D[p.id].y=p.y;D[p.id].sx=p.x;D[p.id].sy=p.y;D[p.id].smv=false}});
  }
  if(V.ph==='over'&&!P.over){
    closeTaskModal(false);P.over=true;
    (V.over.win===(m.role==='imp'?'imp':'crew')?sfx.win:sfx.lose)();
  }
  P.ph=V.ph;
}

let lastTlHtml='',lastRoleTxt='',lastBarW='',lastAlertTxt='',lastAlertCls='';
function applyFast(s){
  if(!V||V.gid!==s.g||V.ph!=='play'||!s.p||s.p.length!==V.pl.length)return;
  const now=performance.now();
  for(let i=0;i<s.p.length;i++){
    const q=V.pl[i],arr=s.p[i],fl=arr[4];
    q.x=arr[0];q.y=arr[1];q.a=!!(fl&1);q.h=(fl&2)?1:0;q.wk=(fl&4)?1:0;
    const d=D[q.id];
    if(d){
      d.rx=q.x;d.ry=q.y;d.rvx=arr[2];d.rvy=arr[3];d.rTime=now;
      d.smv=Math.hypot(arr[2],arr[3])>10;
    }
  }
  V.me.kcd=s.k;V.me.scd=s.sc;V.me.ecd=s.ec;
  if(V.sab&&s.sl>=0){
    V.sab.left=s.sl;
    if(V.sab.type==='reactor'){
      const aTxt=`REACTOR MELTDOWN ${s.sl}s — hold both scanners`;
      if(aTxt!==lastAlertTxt){lastAlertTxt=aTxt;$('alert').textContent=aTxt}
    }
  }
}
function onSnap(){
  if(!V)return;
  $('menu').hidden=$('lobby').hidden=true;
  $('hud').hidden=$('topctrl').hidden=$('btns').hidden=false;
  const m=V.me,imp=m.role==='imp',meP=V.pl.find(p=>p.id===m.id),alive=!!(meP&&meP.a);
  if(!alive&&activeTask!==null&&typeof activeTask!=='number')closeTaskModal(false);

  const rTxt=!alive?(imp?'GHOST TRAITOR':'GHOST — finish your tasks'):(imp?'TRAITOR: eliminate the crew':'CREW: solve your tasks');
  if(rTxt!==lastRoleTxt){
    lastRoleTxt=rTxt;$('role').textContent=rTxt;
    $('role').style.color=!alive?'#94a3b8':(imp?'#ff6b6b':'#7ee2a8');
  }
  const barW=(V.prog[1]?Math.round(V.prog[0]/V.prog[1]*100):0)+'%';
  if(barW!==lastBarW){lastBarW=barW;$('bar').firstChild.style.width=barW}
  const tlHtml=imp?(m.vent!=null?'In vent: USE \u2192 next, VENT \u2192 exit':'Fake tasks, vent & sabotage.'):m.tasks.map(t=>`<div class="${t.d?'done':''}">${t.d?'\u2713 ':'\u2022 '}${esc(ST[t.s][2])}</div>`).join('');
  if(tlHtml!==lastTlHtml){lastTlHtml=tlHtml;$('tl').innerHTML=tlHtml}

  ['bk','bv','bs1','bs2'].forEach(i=>$(i).hidden=!(imp&&alive));
  $('br').hidden=!alive;
  $('bem').hidden=!alive;

  const a=$('alert');
  if(V.sab&&V.ph==='play'){
    const aCls=V.sab.type==='lights'?'lights':'';
    const aTxt=V.sab.type==='lights'?'LIGHTS OUT — fix electrical switches':`REACTOR MELTDOWN ${V.sab.left}s — hold both scanners`;
    if(a.hidden)a.hidden=false;
    if(aCls!==lastAlertCls){lastAlertCls=aCls;a.className=aCls}
    if(aTxt!==lastAlertTxt){lastAlertTxt=aTxt;a.textContent=aTxt}
  }else if(!a.hidden){a.hidden=true;lastAlertTxt=''}

  const now=performance.now();
  V.pl.forEach(p=>{
    const d=D[p.id];
    if(d){
      const sm=Math.hypot(p.x-(d.sx??p.x),p.y-(d.sy??p.y));
      d.smv=sm>1.5;d.rx=p.x;d.ry=p.y;d.rvx=d.rvx||0;d.rvy=d.rvy||0;d.rTime=now;d.sx=p.x;d.sy=p.y;
    }
  });
  if(lastKs===null||m.ks<lastKs)lastKs=m.ks;
  else if(m.ks>lastKs){
    lastKs=m.ks;sfx.kill();camShake=2.2;
    if(meP&&D[meP.id]){D[meP.id].x=meP.x;D[meP.id].y=meP.y}
    if(m.kev&&m.kev.v===m.id){
      closeTaskModal(false);
      showCutscene('ELIMINATED!',`Taken out by ${m.kev.kn}`,'',1500,true);
    }else if(m.kev&&imp){
      showCutscene('ELIMINATION!',`${m.kev.vn} eliminated`,'',950,true);
    }
  }
  syncBodyMeshes();
  events();
  overlay();
}

function overlay(){
  const ov=$('ov');
  if(V.ph==='play'){ov.hidden=true;ov.dataset.k='';cancelAnimationFrame(ejectRaf);return}
  ov.hidden=false;
  const me=V.pl.find(p=>p.id===V.me.id);
  if(V.ph==='meeting'){
    const mt=V.meet;
    if(ov.dataset.k!=='m'){
      ov.dataset.k='m';ov.dataset.sig='';
      ov.innerHTML='<h2 id="mh"></h2><div id="mv"></div><div id="mc"></div><div class="row"><input id="mi" maxlength="80" placeholder="Discuss who is sus…"><button id="ms">Send</button></div>';
    }
    $('mh').textContent=`${mt.kind==='emergency'?'Emergency Meeting':'Body Reported'} — ${mt.by} (${mt.left}s)`;
    const sig=JSON.stringify([mt.voted,mt.mine,V.pl.map(p=>p.a),mt.msgs.length]);
    if(ov.dataset.sig!==sig){
      ov.dataset.sig=sig;
      $('mv').innerHTML=V.pl.map(p=>`<button class="${mt.mine===p.id?'voted':''}" data-to="${esc(p.id)}" ${!me.a||mt.mine||!p.a?'disabled':''}><span class="dot" style="background:${p.c}"></span><span style="flex:1;text-align:left">${esc(p.n)}${p.a?'':' (out)'}</span><span>${mt.voted.includes(p.id)?'\u2713':''}</span></button>`).join('')+`<button class="g skipbtn ${mt.mine==='skip'?'voted':''}" data-to="skip" ${!me.a||mt.mine?'disabled':''}>Skip vote</button>`;
      $('mc').innerHTML=mt.msgs.map(x=>`<div><b style="color:${x.c}">${esc(x.n)}:</b> ${esc(x.m)}</div>`).join('');
      $('mc').scrollTop=1e9;
    }
  }else if(V.ph==='result'){
    if(ov.dataset.k!=='r'){
      ov.dataset.k='r';
      ov.innerHTML='<canvas id="ejectcv" width="520" height="210"></canvas>';
      startEjectionAnim(V.res.ej,V.res.txt);
    }
  }else if(V.ph==='over'){
    if(ov.dataset.k!=='o'){
      ov.dataset.k='o';cancelAnimationFrame(ejectRaf);
      ov.innerHTML=`<h1 style="color:${V.over.win==='crew'?'#6ee7a3':'#ff6b6b'}">${V.over.win==='crew'?'Crew wins!':'Traitors win!'}</h1><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:6px 14px;width:min(92vw,520px);max-height:42vh;overflow:auto">`+V.pl.map(p=>`<div style="display:flex;align-items:center;gap:8px;font-weight:600"><span class="dot" style="background:${p.c}"></span> ${esc(p.n)}: <span style="color:${p.r==='imp'?'#ff8078':'#86efac'}">${p.r==='imp'?'Traitor':'Crewmate'}</span></div>`).join('')+'</div>'+(mode==='host'?'<button id="again">Play again</button>':'<small>Waiting for the host\u2026</small>')+'<button class="g" onclick="location.reload()">Leave</button>';
    }
  }
}
$('ov').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.to)send({t:'vote',to:b.dataset.to});
  else if(b.id==='ms')chat();
  else if(b.id==='again'&&mode==='host')send({t:'start'});
};
function chat(){const i=$('mi');if(i&&i.value.trim()){send({t:'chat',m:i.value.trim()});i.value=''}}
document.addEventListener('keydown',e=>{if(e.target.id==='mi'&&e.key==='Enter')chat()});

// Input & Touch Joystick
const keys={};let joy=null,lastIn='',lastSend=0,miniBig=false,miniRect={x:0,y:0,w:0,h:0};
function getMoveInput(){
  if(!V||V.ph!=='play'||activeTask!==null)return[0,0];
  let x=(keys.d||keys.arrowright?1:0)-(keys.a||keys.arrowleft?1:0);
  let y=(keys.s||keys.arrowdown?1:0)-(keys.w||keys.arrowup?1:0);
  if(!x&&!y&&joy){x=joy.dx;y=joy.dy}
  const l=Math.hypot(x,y);
  if(l>1){x/=l;y/=l}
  return[x,y];
}
function pushInput(force=false){
  if(!V||V.ph!=='play')return;
  const[rx,ry]=getMoveInput();
  const x=Math.round(rx*10)/10,y=Math.round(ry*10)/10;
  const s=x+','+y;
  const n=Date.now();
  const isStop=x===0&&y===0;
  if(ws&&ws.bufferedAmount>1024&&!force&&!isStop)return;
  if(force||s!==lastIn||n-lastSend>400){lastIn=s;lastSend=n;send({t:'in',x,y})}
}
function clearInputs(){for(const k in keys)keys[k]=false;joy=null;pushInput(true)}
addEventListener('blur',clearInputs);
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearInputs()});
addEventListener('keydown',e=>{
  if(e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA')return;
  if(e.key==='Escape'){
    if(activeTask!==null){closeTaskModal(true);return}
    if(miniBig){miniBig=false;return}
  }
  if(activeTask!==null)return;
  const k=e.key.toLowerCase();
  if(k==='arrowup'||k==='arrowdown'||k==='arrowleft'||k==='arrowright'||k===' ')e.preventDefault();
  const was=!!keys[k];keys[k]=true;
  if(!was)pushInput();
  if(e.repeat)return;
  if(k==='e')tryUse();
  else if(k==='r')send({t:'report'});
  else if(k==='b')send({t:'emergency'});
  else if(k==='v')send({t:'vent'});
  else if(k==='f')send({t:'sab',k:'lights'});
  else if(k==='g')send({t:'sab',k:'reactor'});
  else if(k==='m')miniBig=!miniBig;
  else if(k==='c')$('camBtn').click();
  else if(k==='q'||k===' ')send({t:'kill'});
});
addEventListener('keyup',e=>{
  const k=e.key.toLowerCase();
  if(keys[k]){keys[k]=false;pushInput()}
});

glCv.addEventListener('pointerdown',e=>{
  if(activeTask!==null||!V||V.ph!=='play')return;
  const dpr=hudCv.width/innerWidth,px=e.clientX*dpr,py=e.clientY*dpr;
  if(miniCv&&px>=miniRect.x&&px<=miniRect.x+miniRect.w&&py>=miniRect.y&&py<=miniRect.y+miniRect.h){
    miniBig=!miniBig;return;
  }
  if(miniBig){miniBig=false;return}
  if(joy===null){joy={id:e.pointerId,x:e.clientX,y:e.clientY,cx:e.clientX,cy:e.clientY,dx:0,dy:0}}
});
addEventListener('pointermove',e=>{
  if(joy&&e.pointerId===joy.id){
    const rx=e.clientX-joy.x,ry=e.clientY-joy.y,len=Math.hypot(rx,ry),maxR=56;
    const cl=len>maxR?maxR/len:1;
    joy.cx=joy.x+rx*cl;joy.cy=joy.y+ry*cl;
    joy.dx=len>6?Math.round(((rx*cl)/maxR)*10)/10:0;joy.dy=len>6?Math.round(((ry*cl)/maxR)*10)/10:0;
    if(Date.now()-lastSend>=60)pushInput();
  }
});
function endJoy(e){if(joy&&e.pointerId===joy.id){joy=null;pushInput(true)}}
addEventListener('pointerup',endJoy);addEventListener('pointercancel',endJoy);

$('bu').onclick=()=>tryUse();
$('br').onclick=()=>send({t:'report'});
$('bem').onclick=()=>send({t:'emergency'});
$('bk').onclick=()=>send({t:'kill'});
$('bv').onclick=()=>send({t:'vent'});
$('bs1').onclick=()=>send({t:'sab',k:'lights'});
$('bs2').onclick=()=>send({t:'sab',k:'reactor'});

setInterval(()=>pushInput(false),65);

// 2D HUD Overlay (Minimap with Area Names, Arrows, Darkness, Joystick)
function drawMinimap(cx,cy,dpr,t){
  if(!miniCv)return;
  const maxW=miniBig?Math.min(hudCv.width*.84,760*dpr):Math.min(hudCv.width*.26,205*dpr);
  const mw=maxW,mh=mw*(miniCv.height/miniCv.width);
  const mx=miniBig?(hudCv.width-mw)/2:hudCv.width-mw-14*dpr;
  const my=miniBig?(hudCv.height-mh)/2:54*dpr;
  miniRect={x:mx,y:my,w:mw,h:mh};

  hc.save();
  if(miniBig){
    hc.fillStyle='rgba(3,7,14,0.62)';
    hc.fillRect(0,0,hudCv.width,hudCv.height);
  }
  hc.globalAlpha=miniBig?.97:.86;
  hc.fillStyle='rgba(0,0,0,.55)';
  hc.beginPath();hc.roundRect(mx-3*dpr,my+4*dpr,mw+6*dpr,mh+4*dpr,12*dpr);hc.fill();
  hc.drawImage(miniCv,mx,my,mw,mh);

  const tx=wx=>mx+(wx/(MW*CELL))*mw,ty=wy=>my+(wy/(MH*CELL))*mh;
  const pl=.5+.5*Math.sin(t/220);

  if(V.me.role==='imp'){
    hc.fillStyle='rgba(251,146,60,.9)';
    VENTS.forEach(([vx,vy])=>hc.fillRect(tx(vx)-(miniBig?3.5:2)*dpr,ty(vy)-(miniBig?3.5:2)*dpr,(miniBig?7:4)*dpr,(miniBig?7:4)*dpr));
  }
  if(V.me.role==='crew'){
    V.me.tasks.forEach(tk=>{
      if(tk.d)return;const [sx,sy]=ST[tk.s];
      hc.fillStyle='#facc15';hc.strokeStyle='#000';hc.lineWidth=1.5*dpr;
      hc.beginPath();hc.arc(tx(sx),ty(sy),(miniBig?6.5:3.5)*dpr,0,7);hc.fill();if(miniBig)hc.stroke();
    });
  }
  if(V.sab){
    const ps=V.sab.type==='lights'?[LP]:RP.filter((_,i)=>!V.sab.fix[i]);
    ps.forEach(([sx,sy])=>{
      hc.fillStyle=`rgba(239,68,68,${.55+.45*pl})`;
      hc.beginPath();hc.arc(tx(sx),ty(sy),(miniBig?11:5.5)*dpr*(1+.2*pl),0,7);hc.fill();
    });
  }

  if(miniBig){
    const fs=Math.max(9*dpr,Math.min(13.5*dpr,mw*0.02));
    hc.font=`800 ${fs}px "Avenir Next","Segoe UI",sans-serif`;
    hc.textAlign='center';hc.textBaseline='middle';
    for(let i=0;i<ROOMS.length;i++){
      const [rx,ry,label]=ROOMS[i];
      const px=tx(rx),py=ty(ry);
      const padX=6*dpr,tw=hc.measureText(label).width+padX*2,th=fs+7*dpr;
      hc.fillStyle='rgba(6,13,24,0.82)';
      hc.strokeStyle='rgba(125,211,252,0.48)';
      hc.lineWidth=1.2*dpr;
      hc.beginPath();hc.roundRect(px-tw/2,py-th/2,tw,th,5*dpr);hc.fill();hc.stroke();
      hc.fillStyle='#f8fafc';
      hc.fillText(label,px,py+0.5*dpr);
    }
    const hfs=Math.round(14*dpr);
    hc.font=`800 ${hfs}px "Avenir Next","Segoe UI",sans-serif`;
    hc.textAlign='center';hc.textBaseline='bottom';
    hc.fillStyle='#e2e8f0';
    hc.fillText('STATION MAP — Press M or tap to close',mx+mw/2,my-10*dpr);
  }else{
    const cur=getAreaName(cx,cy);
    if(cur){
      const bfs=Math.round(10.5*dpr);
      hc.font=`800 ${bfs}px "Avenir Next","Segoe UI",sans-serif`;
      hc.textAlign='center';hc.textBaseline='top';
      hc.fillStyle='rgba(8,14,24,0.78)';
      const bw=hc.measureText(cur).width+14*dpr;
      hc.beginPath();hc.roundRect(mx+mw/2-bw/2,my+mh+5*dpr,bw,bfs+7*dpr,6*dpr);hc.fill();
      hc.fillStyle='#bae6fd';
      hc.fillText(cur,mx+mw/2,my+mh+8.5*dpr);
    }
  }

  hc.fillStyle='#38bdf8';hc.strokeStyle='#ffffff';hc.lineWidth=2.2*dpr;
  hc.beginPath();hc.arc(tx(cx),ty(cy),(miniBig?7:4.2)*dpr,0,7);hc.fill();hc.stroke();
  hc.restore();
}

function draw3DArrow(wx,wy,label,col,cx,cy,dpr,t){
  const v=new THREE.Vector3(wx*S,2.2,wy*S).project(camera);
  const w=hudCv.width,h=hudCv.height,M=Math.max(48,.075*Math.min(w,h));
  const distM=Math.round(Math.hypot(wx-cx,wy-cy)/100);
  if(distM<3)return;
  let sx=(v.x*0.5+0.5)*w,sy=(-v.y*0.5+0.5)*h;
  const behind=v.z>1;
  if(behind){sx=w-sx;sy=h-sy}
  const dx=sx-w/2,dy=sy-h/2;
  const fs=Math.round(13*dpr);
  hc.font=`800 ${fs}px "Avenir Next","Segoe UI",sans-serif`;hc.textAlign='center';

  if(!behind&&Math.abs(dx)<w/2-M&&Math.abs(dy)<h/2-M){
    const by=sy-28*dpr+Math.sin(t/180)*7*dpr;
    hc.fillStyle=col;hc.strokeStyle='#000';hc.lineWidth=3*dpr;
    hc.beginPath();hc.moveTo(sx-11*dpr,by-18*dpr);hc.lineTo(sx+11*dpr,by-18*dpr);hc.lineTo(sx,by);hc.closePath();
    hc.stroke();hc.fill();
    return;
  }
  const s=Math.min((w/2-M)/Math.max(Math.abs(dx),1e-4),(h/2-M)/Math.max(Math.abs(dy),1e-4));
  const ex=w/2+dx*s,ey=h/2+dy*s,a=Math.atan2(dy,dx),sz=fs*1.25*(1+.08*Math.sin(t/200));
  hc.save();hc.translate(ex,ey);hc.rotate(a);
  hc.beginPath();hc.moveTo(sz,0);hc.lineTo(-sz*.7,-sz*.78);hc.lineTo(-sz*.3,0);hc.lineTo(-sz*.7,sz*.78);hc.closePath();
  hc.lineWidth=3*dpr;hc.strokeStyle='#000';hc.stroke();hc.fillStyle=col;hc.fill();hc.restore();
  const lx=Math.max(M*1.7,Math.min(w-M*1.7,ex-Math.cos(a)*sz*2.6)),ly=Math.max(M,Math.min(h-M,ey-Math.sin(a)*sz*2.6));
  hc.lineWidth=4*dpr;hc.strokeStyle='rgba(0,0,0,.9)';hc.strokeText(label+' '+distM+'m',lx,ly);
  hc.fillStyle=col;hc.fillText(label+' '+distM+'m',lx,ly);
}

// Resize & Main 3D Render Loop
function resize(){
  const dpr=Math.min(gfxHigh?1.75:1.15,devicePixelRatio||1);
  renderer.setSize(innerWidth,innerHeight,false);
  camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();
  hudCv.width=Math.max(1,Math.floor(innerWidth*dpr));
  hudCv.height=Math.max(1,Math.floor(innerHeight*dpr));
}
addEventListener('resize',resize);resize();

let lastT=0,alarmT=0,shTick=0,vCacheKey='',vCacheGrad=null;
const wantPos=new THREE.Vector3(),wantLook=new THREE.Vector3();

function frame(t){
  requestAnimationFrame(frame);
  const dtf=Math.min(.05,Math.max(.001,(t-lastT)/1000||.016));lastT=t;
  const dpr=hudCv.width/innerWidth;

  starField.rotation.y=t*0.000012;

  if(!V||V.ph==='lobby'){
    const a=t*0.00018;
    camera.position.set(SPAWN[0]*S+Math.cos(a)*54,44,SPAWN[1]*S+Math.sin(a)*54);
    camera.lookAt(SPAWN[0]*S,0,SPAWN[1]*S);
    renderer.render(scene,camera);
    hc.clearRect(0,0,hudCv.width,hudCv.height);
    return;
  }

  const me=V.pl.find(p=>p.id===V.me.id);if(!me)return;
  const imp=V.me.role==='imp',ghost=!me.a;

  const lerpK=1-Math.exp(-12*dtf);
  const[inX,inY]=getMoveInput();
  const allowErr=spd()*Math.max(0.32,(rttMs/1000)*1.2)+60;
  V.pl.forEach(p=>{
    const d=D[p.id]||(D[p.id]={x:p.x,y:p.y,rx:p.x,ry:p.y,rvx:0,rvy:0,rTime:t,sx:p.x,sy:p.y,smv:false,ang:0,w:0,h:0,st:0,pop:0,mv:false});
    if(p.h&&p.id!==me.id&&!imp)return;
    if(d.h!==p.h){
      d.pop=1;
      d.x=d.rx=p.x;d.y=d.ry=p.y;d.rvx=d.rvy=0;
      spawn3DBurst(p.x,p.y,0x94a3b8,14,2,7,.28,.55,-6);
    }
    d.h=p.h;
    if(p.id===me.id&&V.ph==='play'&&!p.h&&WALK){
      const ox=d.x,oy=d.y;
      const hasIn=Math.hypot(inX,inY)>0.02;
      if(hasIn){
        d.alive=p.a;
        step(d,inX,inY,dtf);
      }
      const errX=p.x-d.x,errY=p.y-d.y,errD=Math.hypot(errX,errY);
      if(errD>Math.max(380,spd()*1.25)){
        d.x=p.x;d.y=p.y;
      }else if(!hasIn&&!d.smv){
        const settle=1-Math.exp(-10*dtf);
        d.x+=errX*settle;d.y+=errY*settle;
      }else if(hasIn&&errD>allowErr){
        const pull=1-Math.exp(-3.5*dtf);
        d.x+=errX*pull;d.y+=errY*pull;
      }
      const mx=d.x-ox,my=d.y-oy;
      d.mv=hasIn&&Math.hypot(mx,my)>0.22;
      if(d.mv){
        d.w+=dtf*13.5;
        const targetAng=Math.atan2(inX,inY);
        let diff=targetAng-d.ang;
        while(diff>Math.PI)diff-=Math.PI*2;while(diff<-Math.PI)diff+=Math.PI*2;
        d.ang+=diff*(1-Math.exp(-18*dtf));
      }
    }else{
      const age=Math.min(0.18,Math.max(0,(performance.now()-(d.rTime||performance.now()))/1000));
      let tx=(d.rx??p.x)+(d.rvx||0)*age,ty=(d.ry??p.y)+(d.rvy||0)*age;
      if(WALK&&p.a&&hitPt(tx,ty)){tx=d.rx??p.x;ty=d.ry??p.y}
      if(Math.hypot(tx-d.x,ty-d.y)>320){d.x=tx;d.y=ty}
      const dx=tx-d.x,dy=ty-d.y,distMv=Math.hypot(dx,dy);
      d.mv=d.smv||distMv>2.4;
      if(d.mv){
        d.w+=dtf*13.5;
        const angX=Math.abs(d.rvx||0)+Math.abs(d.rvy||0)>10?d.rvx:dx;
        const angY=Math.abs(d.rvx||0)+Math.abs(d.rvy||0)>10?d.rvy:dy;
        const targetAng=Math.atan2(angX,angY);
        let diff=targetAng-d.ang;
        while(diff>Math.PI)diff-=Math.PI*2;while(diff<-Math.PI)diff+=Math.PI*2;
        d.ang+=diff*(1-Math.exp(-14*dtf));
      }
      d.x+=dx*lerpK;d.y+=dy*lerpK;
    }
    d.pop=Math.max(0,d.pop-dtf*3.2);
  });

  const meD=D[me.id];

  V.pl.forEach(p=>{
    const d=D[p.id];
    if(d.mv&&p.a&&!p.h&&V.ph==='play'){
      d.st-=dtf;
      if(d.st<=0){
        d.st=.28;spawn3DDust(d.x,d.y);
        const dd=Math.hypot(d.x-meD.x,d.y-meD.y);
        if(p.id===me.id)sfx.step(.1,0);
        else if(dd<1100)sfx.step(.3*(1-dd/1100),(d.x-meD.x)/1100);
      }
    }else d.st=0;
  });

  let nearUse=false,nearVent=false,nearRep=false,nearEm=false,killTarget=null,bestKill=185;
  if(V.ph==='play'){
    if(imp&&me.a){
      if(V.me.vent!=null){nearUse=true;nearVent=true}
      else{
        nearVent=VENTS.some(([x,y])=>dist(x,y,meD.x,meD.y)<135);
        V.pl.forEach(q=>{
          if(q.a&&q.id!==me.id&&q.r!=='imp'){
            const qd=D[q.id]||q;
            const dd=dist(qd.x,qd.y,meD.x,meD.y);
            if(dd<bestKill){bestKill=dd;killTarget=q}
          }
        });
      }
    }else if(!imp){
      if(V.sab&&me.a){
        if(V.sab.type==='lights'&&dist(LP[0],LP[1],meD.x,meD.y)<155)nearUse=true;
        else if(V.sab.type==='reactor'&&RP.some(([x,y],i)=>!V.sab.fix[i]&&dist(x,y,meD.x,meD.y)<155))nearUse=true;
      }
      if(!nearUse)nearUse=V.me.tasks.some(q=>!q.d&&dist(ST[q.s][0],ST[q.s][1],meD.x,meD.y)<155);
    }
    if(me.a&&V.me.vent==null){
      nearRep=V.bodies.some(b=>dist(b.x,b.y,meD.x,meD.y)<275);
      nearEm=!V.sab&&V.me.emLeft>0&&V.me.ecd<=0&&dist(SPAWN[0],SPAWN[1],meD.x,meD.y)<180;
    }

    const kMax=Math.max(1,V.me.kcdMax||20);
    setBtn('bk',V.me.kcd>0?'KILL\n'+V.me.kcd:'KILL',V.me.kcd/kMax,!!killTarget&&V.me.kcd<=0&&V.me.vent==null,V.me.kcd>0||!killTarget||V.me.vent!=null);
    setBtn('bv',V.me.vent!=null?'EXIT':'VENT',0,nearVent,!nearVent);
    setBtn('bs1',V.me.scd>0?'LIGHTS\n'+V.me.scd:'LIGHTS',V.me.scd/30,false,V.me.scd>0||!!V.sab);
    setBtn('bs2',V.me.scd>0?'REACTOR\n'+V.me.scd:'REACTOR',V.me.scd/30,false,V.me.scd>0||!!V.sab);
    setBtn('bu',V.me.vent!=null?'NEXT\nVENT':'USE',0,nearUse,!nearUse);
    setBtn('br','REPORT',0,nearRep,!nearRep);
    setBtn('bem',V.me.ecd>0?'MEET\n'+V.me.ecd:V.me.emLeft>0?'MEET':'USED',V.me.ecd/15,nearEm,!nearEm);
  }

  ventMeshes.forEach((vm,i)=>{
    const [vx,vy]=VENTS[i];
    const active=V.me.vent===i;
    const inR=imp&&me.a&&V.me.vent==null&&dist(vx,vy,meD.x,meD.y)<135;
    const targetOpen=active?1:inR?0.35:0;
    vm.open+=(targetOpen-vm.open)*Math.min(1,dtf*10);
    vm.lidPivot.rotation.x=-vm.open*1.35;
    vm.ring.material.opacity=active?.75:inR?(.35+.25*Math.sin(t/200)):0;
  });

  stationMeshes.forEach((sm,i)=>{
    const mt=V.me.tasks.find(q=>q.s===i);
    const on=!!(mt&&!mt.d);
    const pl=.5+.5*Math.sin(t/260);
    sm.beaconMat.opacity=on?0.92:0;
    sm.beacon.position.y=3.4+Math.sin(t/240+i)*0.35;
    sm.beacon.rotation.y=t*0.0025;
    sm.ringMat.opacity=on?(0.35+0.35*pl):0;
    sm.ring.scale.setScalar(1+0.12*pl);
  });

  emRing.material.opacity=nearEm?(.55+.35*Math.sin(t/180)):0.22;

  const dark=!!(V.sab&&V.sab.type==='lights'&&!imp&&!ghost);
  const reactorOn=!!(V.sab&&V.sab.type==='reactor'&&V.ph==='play');
  sabLightsMesh.g.visible=!!(V.sab&&V.sab.type==='lights');
  sabReactorMeshes.forEach((rm,i)=>{
    rm.g.visible=reactorOn;
    if(reactorOn){
      const fixed=V.sab.fix[i];
      rm.orbMat.color.setHex(fixed?0x4ade80:0xef4444);
      rm.ringMat.color.setHex(fixed?0x4ade80:0xef4444);
      rm.ring.scale.setScalar(1+.15*Math.sin(t/150));
    }
  });

  hemiLight.intensity=ghost?1.45:dark?0.14:reactorOn?(0.85+0.24*Math.sin(t/180)):1.15;
  dirLight.intensity=ghost?1.45:dark?0.06:1.75;
  rimLight.intensity=dark?0.05:0.52;
  playerLight.position.set(meD.x*S,dark?5.6:7.5,meD.y*S);
  playerLight.intensity=ghost?28:dark?24:22;
  playerLight.distance=ghost?80:dark?16:38;
  sabLight.intensity=reactorOn?(20+20*(.5+.5*Math.sin(t/170))):0;
  sabLight.position.set(meD.x*S,12,meD.y*S);

  const visRange=dark?230:(imp?560:440);

  bodyMeshes.forEach(bm=>{
    const vis=ghost||(dist(meD.x,meD.y,bm.x,bm.y)<visRange&&hasLOS(meD.x,meD.y,bm.x,bm.y));
    bm.g.visible=vis;
    const inR=me.a&&V.me.vent==null&&dist(bm.x,bm.y,meD.x,meD.y)<275;
    bm.ring.material.opacity=inR?(.45+.35*Math.sin(t/180)):0;
  });

  const activeIds=new Set();
  V.pl.forEach(p=>{
    activeIds.add(p.id);
    const isImpTag=p.r==='imp'&&V.ph!=='over';
    const pm=getOrCreatePlayerMesh(p,isImpTag);
    const d=D[p.id];
    const hiddenByVent=p.h&&p.id!==me.id&&!imp;
    const hiddenGhost=!p.a&&!ghost;
    const inVisRange=p.id===me.id||ghost||dist(meD.x,meD.y,d.x,d.y)<visRange;
    const losOk=!inVisRange||p.id===me.id||ghost||hasLOS(meD.x,meD.y,d.x,d.y);
    const targetVis=(hiddenByVent||hiddenGhost||!inVisRange||!losOk)?0:1;
    pm.visAlpha+=(targetVis-pm.visAlpha)*Math.min(1,dtf*14);
    pm.root.visible=pm.visAlpha>0.04;

    pm.root.position.set(d.x*S,0.04,d.y*S);
    pm.body.rotation.y=d.ang;

    const sw=d.mv?Math.sin(d.w):0;
    const bob=p.a?(d.mv?Math.abs(sw)*0.22:Math.sin(t/450+p.x)*0.04):(0.65+Math.sin(t/300+p.y)*0.25);
    const popScale=1+Math.sin((1-d.pop)*Math.PI)*0.22*d.pop;
    const ventScale=p.h?0.25:1;
    pm.body.position.y=bob;
    pm.body.rotation.x=d.mv&&p.a?0.13:0;
    pm.body.scale.setScalar(popScale*ventScale);

    pm.legL.visible=p.a;pm.legR.visible=p.a;pm.ghostTail.visible=!p.a;
    if(p.a){pm.legL.rotation.x=sw*0.8;pm.legR.rotation.x=-sw*0.8}

    const baseOp=(!p.a?0.48:p.h?0.35:1)*pm.visAlpha;
    const needTrans=baseOp<0.99;
    pm.suitMat.transparent=needTrans;pm.suitMat.opacity=baseOp;
    pm.packMat.transparent=needTrans;pm.packMat.opacity=baseOp;
    pm.visorMat.transparent=needTrans;pm.visorMat.opacity=baseOp;
    pm.label.material.opacity=Math.min(1,pm.visAlpha*0.95);

    const isTarget=killTarget&&killTarget.id===p.id&&V.me.kcd<=0;
    if(isTarget){
      pm.selfRing.material.color.setHex(0xf87171);
      pm.selfRing.material.opacity=0.65+0.35*Math.sin(t/120);
      pm.selfRing.scale.setScalar(1.25);
    }else if(p.id===me.id){
      pm.selfRing.material.color.setHex(0xffffff);
      pm.selfRing.material.opacity=0.42;
      pm.selfRing.scale.setScalar(1);
    }else{
      pm.selfRing.material.opacity=0;
    }

    pm.scanRing.visible=!!p.wk;
    if(p.wk){
      pm.scanRing.position.y=1.4+Math.sin(t/220)*1.0;
      pm.scanRing.rotation.z=t*0.004;
    }
  });
  playerMeshes.forEach((pm,id)=>{if(!activeIds.has(id)){scene.remove(pm.root);playerMeshes.delete(id)}});

  for(let i=0;i<p3d.length;i++){
    const pt=p3d[i];if(!pt.active)continue;
    pt.life-=dtf;
    if(pt.life<=0){pt.active=false;pt.m.visible=false;continue}
    pt.vy+=pt.g*dtf;
    pt.m.position.x+=pt.vx*dtf;pt.m.position.y=Math.max(0.1,pt.m.position.y+pt.vy*dtf);pt.m.position.z+=pt.vz*dtf;
    const al=pt.life/pt.max;
    pt.m.material.opacity=al*0.85;
    pt.m.scale.setScalar(0.4+0.6*al);
  }

  const cfg=CAM_CFG[camMode];
  const zMul=ghost?1.30:activeTask!==null?0.88:1.0;
  wantPos.set(meD.x*S,cfg.h*zMul,meD.y*S+cfg.z*zMul);
  wantLook.set(meD.x*S,1.0,meD.y*S);
  if(!camInit){camPos.copy(wantPos);camLook.copy(wantLook);camInit=true}
  const camK=1-Math.exp(-9*dtf);
  camPos.lerp(wantPos,camK);camLook.lerp(wantLook,camK);

  camShake=Math.max(0,camShake-dtf*4.5);
  const sx=(Math.random()-.5)*camShake*1.3,sz=(Math.random()-.5)*camShake*1.3;
  camera.position.set(camPos.x+sx,camPos.y,camPos.z+sz);
  camera.lookAt(camLook);

  const lx=meD.x*S,lz=meD.y*S;
  if(Math.hypot(lx-dirLight.target.position.x,lz-dirLight.target.position.z)>0.55||(++shTick)%4===0){
    dirLight.position.set(lx+20,42,lz+16);
    dirLight.target.position.set(lx,0,lz);
    dirLight.target.updateMatrixWorld();
    renderer.shadowMap.needsUpdate=true;
  }

  renderer.render(scene,camera);

  hc.clearRect(0,0,hudCv.width,hudCv.height);

  if(!ghost){
    const k=hudCv.width+'x'+hudCv.height+'|'+(dark?1:0)+'|'+(imp?1:0);
    if(vCacheKey!==k){
      vCacheKey=k;
      const minDim=Math.min(hudCv.width,hudCv.height);
      const r0=dark?minDim*.12:minDim*(imp?.34:.27);
      const r1=dark?minDim*.46:minDim*(imp?.74:.60);
      const vg=hc.createRadialGradient(hudCv.width/2,hudCv.height/2,r0,hudCv.width/2,hudCv.height/2,r1);
      vg.addColorStop(0,'rgba(3,6,13,0)');
      vg.addColorStop(0.65,dark?'rgba(3,6,13,0.72)':'rgba(3,6,13,0.28)');
      vg.addColorStop(1,dark?'rgba(2,5,12,0.96)':'rgba(3,6,13,0.90)');
      vCacheGrad=vg;
    }
    hc.fillStyle=vCacheGrad;hc.fillRect(0,0,hudCv.width,hudCv.height);
  }
  if(reactorOn){
    const ra=.10+.13*(.5+.5*Math.sin(t/200));
    const rg=hc.createRadialGradient(hudCv.width/2,hudCv.height/2,hudCv.height*.22,hudCv.width/2,hudCv.height/2,Math.max(hudCv.width,hudCv.height)*.7);
    rg.addColorStop(0,'rgba(220,38,38,0)');rg.addColorStop(1,`rgba(220,38,38,${ra})`);
    hc.fillStyle=rg;hc.fillRect(0,0,hudCv.width,hudCv.height);
    if(t-alarmT>1300){alarmT=t;sfx.alarm()}
  }

  if(V.ph==='play'&&activeTask===null){
    const tg=[];
    if(!imp)V.me.tasks.forEach(tk=>{if(!tk.d)tg.push([ST[tk.s][0],ST[tk.s][1],ST[tk.s][2],'#facc15'])});
    if(V.sab)(V.sab.type==='lights'?[[LP[0],LP[1],false]]:RP.map(([x,y],i)=>[x,y,V.sab.fix[i]])).forEach(([x,y,dn])=>{if(!dn)tg.push([x,y,'FIX',V.sab.type==='lights'?'#fbbf24':'#ff5b52'])});
    tg.forEach(([x,y,n,col])=>draw3DArrow(x,y,n,col,meD.x,meD.y,dpr,t));
  }

  if(joy){
    hc.save();
    hc.strokeStyle='rgba(255,255,255,.35)';hc.lineWidth=3*dpr;hc.fillStyle='rgba(15,23,34,.28)';
    hc.beginPath();hc.arc(joy.x*dpr,joy.y*dpr,56*dpr,0,7);hc.fill();hc.stroke();
    hc.fillStyle='rgba(255,255,255,.72)';
    hc.beginPath();hc.arc(joy.cx*dpr,joy.cy*dpr,24*dpr,0,7);hc.fill();
    hc.restore();
  }

  if(V.ph==='play')drawMinimap(meD.x,meD.y,dpr,t);
}
requestAnimationFrame(frame);
</script>
</body>
</html>
*/}).toString().replace(/^[\s\S]*?\/\*\r?\n?/, '').replace(/\r?\n?\*\/[\s\S]*$/, '');
const SPY_BUF = Buffer.from(SPY_HTML, 'utf8');

/* ================= HTTP server ================= */
const server = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0];
  if (urlPath === '/healthz') { res.end('ok'); return; }
  if (urlPath === '/spy') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': SPY_BUF.length });
    res.end(SPY_BUF);
    return;
  }
  if (serveModelFile(urlPath, req, res)) return;
  const au = FILES[urlPath];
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

/* ================= shared constants ================= */
const COL = [
  '#e0453b', '#3b82e0', '#2fa45b', '#f2c230', '#a855f7',
  '#f97316', '#ec4899', '#22d3ee', '#84cc16', '#92400e',
  '#e2e8f0', '#475569', '#9f1239', '#fb7185', '#d6b88d'
];
const W = 5145, H = 3051, SP = 300, PR = 17, MW = 1287, MH = 763, CELL = 4;
const ST = [[402, 1650], [778, 566], [662, 1978], [1330, 1302], [1802, 1150], [1794, 1942], [2482, 2494], [2302, 502], [3226, 1726], [3250, 2650], [3902, 2350], [3806, 606], [3450, 1250], [4750, 1350]];
const VENTS = [[378, 1118], [782, 978], [1702, 1402], [3950, 850], [4726, 1194], [3702, 2450], [1750, 1802], [722, 1950]];
const LP = [1894, 1942], RP = [[450, 1502], [930, 1002]], SPAWN = [2722, 1002];
const MAX_PLAYERS = 15, FAST_MS = 75, TICK_MS = 40;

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
  if (img.w !== MW || img.h !== MH) console.warn(`skeld_mask.png is ${img.w}x${img.h}, expected ${MW}x${MH}`);
  const w = new Uint8Array(MW * MH);
  for (let y = 0; y < MH && y < img.h; y++) for (let x = 0; x < MW && x < img.w; x++) w[y * MW + x] = img.red[y * img.w + x] > 127 ? 1 : 0;
  WALK = w;
}
try { loadMask(); console.log('Collision mask loaded'); } catch (e) { console.error('Could not load skeld_mask.png:', e.message); }
loadZipMap();

/* ================= helpers ================= */
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const newCode = () => Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
const newId = () => 'p' + crypto.randomBytes(4).toString('hex');
const dist = (a, b, x, y) => Math.hypot(a - x, b - y);
const cleanName = (name, def) => String(name || def).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 14) || def;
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
const hitPt = (x, y) => x < 0 || y < 0 || x >= MW * CELL || y >= MH * CELL || !WALK[(y / CELL | 0) * MW + (x / CELL | 0)];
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

function addPlayer(r, ws, name, def) {
  ws.room = r.code; ws.pid = newId(); ws.pname = cleanName(name, def);
  r.players.set(ws.pid, ws);
}
function sendLobby(r) {
  const names = [...r.players.values()].map(w => w.pname + (w.pid === r.hostId ? ' (host)' : ''));
  const txt = sumTxt(r.set);
  r.players.forEach(w => send(w, { t: 'lobby', names, set: txt, n: names.length, ok: !!WALK }));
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
  const hs = [...r.players.values()].slice(0, MAX_PLAYERS).map(w => ({ id: w.pid, n: w.pname }));
  if (hs.length < 3 || !WALK) return;
  const set = { ...r.set }, ni = Math.max(1, Math.min(set.imps, Math.floor((hs.length - 1) / 2)));
  const imps = pickTraitors(r, hs.map(h => h.id), ni);
  const G = r.G = {
    ph: 'play', gid: Date.now(), set,
    pl: hs.map((h, k) => ({ ...h, c: COL[k % COL.length], alive: true, role: imps.includes(h.id) ? 'imp' : 'crew', tasks: [], kcd: Math.min(set.kcd, 15), vote: null, vent: null, emLeft: 1, vx: 0, vy: 0 })),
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
      return { id: q.id, n: q.n, c: q.c, x: hid ? 0 : Math.round(q.x), y: hid ? 0 : Math.round(q.y), a: q.alive, h: q.vent != null ? 1 : 0, wk: q.doing ? 1 : 0, r: (over || (isImp && q.role === 'imp')) ? q.role : undefined };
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
  const mk = hide => G.pl.map(q => (hide && q.vent != null) ? [0, 0, 0, 0, q.alive ? 1 : 0] : [Math.round(q.x), Math.round(q.y), Math.round(q.vx || 0), Math.round(q.vy || 0), (q.alive ? 1 : 0) | (q.vent != null ? 2 : 0) | (q.doing ? 4 : 0)]);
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
        let c; do { c = newCode(); } while (rooms.has(c));
        const r = { code: c, hostId: null, players: new Map(), set: cleanSet(), G: null, loop: null, impHistory: new Map(), lastImps: new Set(), dirty: false, last: 0, lastFull: 0, lastFast: 0 };
        rooms.set(c, r);
        addPlayer(r, ws, m.name, 'Host'); r.hostId = ws.pid;
        send(ws, { t: 'created', code: c });
        return sendLobby(r);
      }
      if (m.t === 'join' && !ws.room) {
        const code = String(m.code || '').toUpperCase(), r = rooms.get(code);
        if (!r) return send(ws, { t: 'nojoin' });
        if (r.G && r.G.ph !== 'over') return send(ws, { t: 'nojoin', why: 'started' });
        if (r.players.size >= MAX_PLAYERS) return send(ws, { t: 'nojoin', why: 'full' });
        const wantName = cleanName(m.name, 'Friend').toLowerCase();
        if ([...r.players.values()].some(w => w.pname.toLowerCase() === wantName)) {
          return send(ws, { t: 'nojoin', why: 'name' });
        }
        addPlayer(r, ws, m.name, 'Friend');
        send(ws, { t: 'joined', code });
        return sendLobby(r);
      }

      const r = rooms.get(ws.room);
      if (!r) return;
      const idle = !r.G || r.G.ph === 'over';
      if (m.t === 'settings') { if (ws.pid === r.hostId && idle) { r.set = cleanSet(m.set); sendLobby(r); } return; }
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
