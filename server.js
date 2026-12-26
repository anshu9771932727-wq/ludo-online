// Traitor Station online: serves static files, auto-extracts the 3D GLTF map zip,
// and runs the authoritative multiplayer game loop on the server.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), zlib = require('zlib'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const roles = require('./roles');

/* ================= static asset cache ================= */
const FILE_DEFS = {
  '/': ['index.html', 'text/html; charset=utf-8', 'no-cache', 'spy.html'],
  '/spy': ['spy.html', 'text/html; charset=utf-8', 'no-cache'],
  '/roles-ui.js': ['roles-ui.js', 'text/javascript; charset=utf-8', 'no-cache'],
  '/capture.mp3': ['capture.mp3', 'audio/mpeg', 'public, max-age=86400'],
  '/kill.mp3': ['kill.mp3', 'audio/mpeg', 'public, max-age=86400'],
  '/warning.mp4': ['warning.mp4', 'video/mp4', 'public, max-age=86400'],
  '/warning.mp3': ['warning.mp3', 'audio/mpeg', 'public, max-age=86400'],
  '/warning.wav': ['warning.wav', 'audio/wav', 'public, max-age=86400'],
  '/warning.ogg': ['warning.ogg', 'audio/ogg', 'public, max-age=86400'],
  '/assets/warning.mp4': ['warning.mp4', 'video/mp4', 'public, max-age=86400'],
  '/assets/warning.mp3': ['warning.mp3', 'audio/mpeg', 'public, max-age=86400'],
  '/assets/skeld.jpg': ['skeld.jpg', 'image/jpeg', 'public, max-age=86400'],
  '/skeld.jpg': ['skeld.jpg', 'image/jpeg', 'public, max-age=86400'],
  '/assets/skeld_mask.png': ['skeld_mask.png', 'image/png', 'public, max-age=86400'],
  '/skeld_mask.png': ['skeld_mask.png', 'image/png', 'public, max-age=86400']
};

const STATIC_CACHE = new Map();
function loadStaticCache() {
  for (const [route, [file, mime, cache, fallback]] of Object.entries(FILE_DEFS)) {
    let buf = null;
    try { buf = fs.readFileSync(path.join(__dirname, file)); }
    catch {
      if (fallback) { try { buf = fs.readFileSync(path.join(__dirname, fallback)); } catch {} }
    }
    if (buf) {
      const etag = `W/"${buf.length.toString(16)}"`;
      STATIC_CACHE.set(route, { buf, mime, cache, etag });
    }
  }
}
loadStaticCache();

/* ================= 3D GLTF/GLB map preparation (RAM cache for small textures, stream for .bin) ================= */
const MAP_MIMES = {
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8'
};
const GZIP_EXTS = new Set(['.gltf', '.glb', '.bin']);
const MAP_MEM_CACHE = new Map(); // rel -> { buf, gz, mime, etag }

function cacheMapDirSmallFiles(dir, baseDir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) { cacheMapDirSmallFiles(full, baseDir); continue; }
    if (ent.name.endsWith('.gz')) continue;
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');
    const st = fs.statSync(full);
    if (st.size <= 512 * 1024) {
      const buf = fs.readFileSync(full);
      const ext = path.extname(full).toLowerCase();
      const gz = GZIP_EXTS.has(ext) ? (fs.existsSync(full + '.gz') ? fs.readFileSync(full + '.gz') : zlib.gzipSync(buf, { level: 6 })) : null;
      MAP_MEM_CACHE.set(rel, {
        buf,
        gz,
        mime: MAP_MIMES[ext] || 'application/octet-stream',
        etag: `W/"${buf.length.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`
      });
    }
  }
}

function extractZipToDir(zipPath, outDir) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Invalid ZIP: EOCD not found');

  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const entries = [];

  for (let i = 0; i < count; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen).replace(/\\/g, '/');
    pos += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith('/') || name.includes('..') || name.startsWith('/')) continue;
    entries.push({ name, method, compSize, localOff });
  }

  const mainEntry = entries.find(e => /(^|\/)scene\.(gltf|glb)$/i.test(e.name));
  const prefix = mainEntry && mainEntry.name.includes('/') ? mainEntry.name.slice(0, mainEntry.name.lastIndexOf('/') + 1) : '';

  fs.mkdirSync(outDir, { recursive: true });
  let written = 0;

  for (const e of entries) {
    const rel = prefix && e.name.startsWith(prefix) ? e.name.slice(prefix.length) : e.name;
    if (!rel || rel.includes('..')) continue;
    if (e.localOff + 30 > buf.length || buf.readUInt32LE(e.localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(e.localOff + 26);
    const lExtraLen = buf.readUInt16LE(e.localOff + 28);
    const start = e.localOff + 30 + lNameLen + lExtraLen;
    if (start + e.compSize > buf.length) continue;
    const compData = buf.subarray(start, start + e.compSize);
    let raw;
    if (e.method === 0) raw = compData;
    else if (e.method === 8) raw = zlib.inflateRawSync(compData);
    else continue;

    const dest = path.resolve(outDir, rel);
    if (!dest.startsWith(path.resolve(outDir) + path.sep)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, raw);
    if (GZIP_EXTS.has(path.extname(dest).toLowerCase())) {
      fs.writeFileSync(dest + '.gz', zlib.gzipSync(raw, { level: 6 }));
    }
    written++;
  }
  return written;
}

let MAP_DIR = null;
function initMapAssets() {
  const localMap = path.join(__dirname, 'map');
  if (fs.existsSync(path.join(localMap, 'scene.gltf')) || fs.existsSync(path.join(localMap, 'scene.glb'))) {
    MAP_DIR = path.resolve(localMap);
    cacheMapDirSmallFiles(MAP_DIR, MAP_DIR);
    console.log(`3D Map ready from ./map/ (${MAP_MEM_CACHE.size} textures/json cached in RAM)`);
    return;
  }
  const zipCandidates = ['among_us_-_map_the_skeld.zip', 'skeld_map.zip', 'map.zip'];
  for (const z of zipCandidates) {
    const zp = path.join(__dirname, z);
    if (!fs.existsSync(zp)) continue;
    try {
      const tmpDir = path.join(os.tmpdir(), 'traitor_station_map');
      const n = extractZipToDir(zp, tmpDir);
      MAP_DIR = path.resolve(tmpDir);
      cacheMapDirSmallFiles(MAP_DIR, MAP_DIR);
      console.log(`3D Map extracted from ${z} (${n} files, ${MAP_MEM_CACHE.size} cached in RAM)`);
      return;
    } catch (e) {
      console.error(`Failed to extract ${z}:`, e.message);
    }
  }
  console.warn('No 3D map zip or ./map/ folder found — clients will use backup map');
}
initMapAssets();

function serveMapAsset(req, res, url) {
  if (!MAP_DIR) { res.writeHead(404); res.end(); return; }
  let rel;
  try { rel = decodeURIComponent(url.slice('/map/'.length)); } catch { res.writeHead(400); res.end(); return; }
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('\0')) { res.writeHead(400); res.end(); return; }

  const wantsGz = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
  const mem = MAP_MEM_CACHE.get(rel);
  if (mem) {
    if (req.headers['if-none-match'] === mem.etag) { res.writeHead(304); res.end(); return; }
    const useGz = !!(wantsGz && mem.gz);
    const body = useGz ? mem.gz : mem.buf;
    const headers = {
      'Content-Type': mem.mime,
      'Content-Length': body.length,
      'ETag': mem.etag,
      'Cache-Control': 'public, max-age=604800, immutable'
    };
    if (useGz) { headers['Content-Encoding'] = 'gzip'; headers['Vary'] = 'Accept-Encoding'; }
    res.writeHead(200, headers);
    res.end(body);
    return;
  }

  const full = path.resolve(MAP_DIR, rel);
  if (!full.startsWith(MAP_DIR + path.sep)) { res.writeHead(403); res.end(); return; }

  const ext = path.extname(full).toLowerCase();
  const mime = MAP_MIMES[ext] || 'application/octet-stream';
  const useGzFile = wantsGz && GZIP_EXTS.has(ext);
  const gzPath = full + '.gz';

  const streamFile = (filePath, isGz) => {
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        if (isGz) return streamFile(full, false);
        res.writeHead(404); res.end();
        return;
      }
      const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
      if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
      const headers = {
        'Content-Type': mime,
        'Content-Length': st.size,
        'ETag': etag,
        'Cache-Control': 'public, max-age=604800, immutable'
      };
      if (isGz) { headers['Content-Encoding'] = 'gzip'; headers['Vary'] = 'Accept-Encoding'; }
      res.writeHead(200, headers);
      fs.createReadStream(filePath, { highWaterMark: 65536 }).on('error', () => res.destroy()).pipe(res);
    });
  };
  streamFile(useGzFile ? gzPath : full, useGzFile);
}

const ASSET_EXT_RE = /\.(mp3|mp4|wav|ogg|png|jpe?g|webp|gif|ico|js|css|json|gltf|glb|bin)$/i;
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.end('ok'); return; }
  if (url.startsWith('/map/')) { serveMapAsset(req, res, url); return; }

  const hit = STATIC_CACHE.get(url) || (!ASSET_EXT_RE.test(url) ? STATIC_CACHE.get('/') : null);
  if (hit) {
    if (hit.cache !== 'no-cache' && req.headers['if-none-match'] === hit.etag) {
      res.writeHead(304); res.end(); return;
    }
    res.writeHead(200, {
      'Content-Type': hit.mime,
      'Content-Length': hit.buf.length,
      'ETag': hit.etag,
      'Cache-Control': hit.cache
    });
    res.end(hit.buf);
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

/* ================= shared constants (must match spy.html) ================= */
const COL = [
  '#e0453b', '#3b82e0', '#2fa45b', '#f2c230', '#a855f7',
  '#f97316', '#ec4899', '#22d3ee', '#84cc16', '#92400e',
  '#e2e8f0', '#475569', '#14b8a6', '#fb7185', '#818cf8'
];
const W = 5145, H = 3051, SP = 300, PR = 11, MW = 1287, MH = 763, CELL = 4;
const ST = [[402, 1650], [778, 566], [662, 1978], [1330, 1302], [1802, 1150], [1794, 1942], [2482, 2494], [2302, 502], [3226, 1726], [3250, 2650], [3902, 2350], [3806, 606], [3450, 1250], [4750, 1350]];
const VENTS = [[378, 1118], [782, 978], [1702, 1402], [3950, 850], [4726, 1194], [3702, 2450], [1750, 1802], [722, 1950]];
const LP = [1894, 1942], RP = [[450, 1502], [930, 1002]], SPAWN = [2722, 1002];
const MAX_PLAYERS = 15, FAST_MS = 80, TICK_MS = 50;
const CLONE_DUR_MS = 30000, CLONE_CD_SEC = 30;

/* ================= protected username anti-impersonation ================= */
const PROTECTED_NAME = 'anshu';
const IMPERSONATION_MSG = 'BAAP KA GAME MA BAAP SA MASTI NHII BETA';

const CONFUSABLE_MAP = {
  '@': 'a', '4': 'a', '^': 'a', 'ª': 'a',
  '$': 's', '5': 's', '§': 's',
  '#': 'h',
  '0': 'o', '°': 'o',
  '1': 'i', '!': 'i', '|': 'i',
  '3': 'e', '€': 'e',
  '7': 't', '8': 'b', '9': 'g',
  'а': 'a', 'ӓ': 'a', 'ә': 'a',
  'е': 'e', 'ё': 'e', 'є': 'e',
  'о': 'o', 'ө': 'o',
  'с': 'c', 'ѕ': 's',
  'н': 'h', 'һ': 'h', 'ң': 'h',
  'и': 'n', 'й': 'n', 'п': 'n', 'л': 'n',
  'у': 'y', 'ү': 'u', 'ц': 'u',
  'р': 'p', 'х': 'x', 'і': 'i', 'ї': 'i', 'ј': 'j', 'к': 'k', 'м': 'm', 'т': 't', 'в': 'b',
  'α': 'a', 'ά': 'a', 'η': 'n', 'ν': 'n', 'σ': 's', 'ς': 's', 'υ': 'u', 'ύ': 'u', 'μ': 'u', 'ε': 'e', 'ο': 'o', 'ι': 'i', 'χ': 'x',
  'ı': 'i', 'ł': 'l', 'ß': 's', 'ſ': 's', 'đ': 'd', 'ø': 'o', 'ð': 'd', 'þ': 'p', 'ħ': 'h', 'ŋ': 'n'
};

const ANSHU_VARIANTS = [
  'anshu', 'ansho', 'anshew', 'anshue', 'anshv', 'ansyu',
  'ansuh', 'anhsu', 'ashnu', 'enshu', 'unshu', 'onshu',
  'anchu', 'ahnsu', 'anshiu', 'anshuw', 'anxhu', 'anzhu',
  'nsu', 'nusu', 'ashu', 'susu', 'nsi', 'nsa'
];

function stripInvisible(str) {
  return String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u034F\u180E]/g, '');
}

function mapConfusables(str, mapDigits) {
  let out = '';
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x1F130 && cp <= 0x1F149) { out += String.fromCharCode(97 + (cp - 0x1F130)); continue; }
    if (cp >= 0x1F150 && cp <= 0x1F169) { out += String.fromCharCode(97 + (cp - 0x1F150)); continue; }
    if (cp >= 0x1F170 && cp <= 0x1F189) { out += String.fromCharCode(97 + (cp - 0x1F170)); continue; }
    const low = ch.toLowerCase();
    if (!mapDigits && low >= '0' && low <= '9') continue;
    out += CONFUSABLE_MAP[low] !== undefined ? CONFUSABLE_MAP[low] : low;
  }
  return out;
}

function damerauLev(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp = Array.from({ length: m + 1 }, () => new Uint8Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function isImpersonatingAnshu(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return false;
  if (/^[a-zA-Z]+$/.test(trimmed) && trimmed.toLowerCase() === PROTECTED_NAME) return false;

  const base = stripInvisible(trimmed);
  const forms = [mapConfusables(base, true), mapConfusables(base, false)];

  for (const form of forms) {
    const lettersOnly = form.replace(/[^a-z]/g, '');
    const collapsed = lettersOnly.replace(/(.)\1+/g, '$1');

    for (const v of ANSHU_VARIANTS) {
      if (lettersOnly.includes(v) || collapsed.includes(v)) return true;
    }

    const tokens = form.split(/[^a-z]+/).filter(Boolean);
    for (const tok of tokens) {
      const cTok = tok.replace(/(.)\1+/g, '$1');
      if (cTok.length >= 4 && cTok.length <= 6 && damerauLev(cTok, PROTECTED_NAME) <= 1) return true;
      if (tok.length >= 4 && tok.length <= 6 && damerauLev(tok, PROTECTED_NAME) <= 1) return true;
    }

    if (collapsed.length >= 4 && collapsed.length <= 6 && damerauLev(collapsed, PROTECTED_NAME) <= 1) return true;
  }
  return false;
}

const cleanName = (name, def) => String(name || def).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 14) || def;
function rejectImpersonator(ws) { send(ws, { t: 'impersonation', msg: IMPERSONATION_MSG }); }
function hasDuplicateName(r, pname, excludePid) {
  const low = pname.toLowerCase();
  for (const w of r.players.values()) {
    if (w.pid !== excludePid && w.pname.toLowerCase() === low) return true;
  }
  return false;
}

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

function pickUnused(usedSet, total) {
  const avail = [];
  for (let i = 0; i < total; i++) if (!usedSet.has(i)) avail.push(i);
  if (!avail.length) return crypto.randomInt(total);
  return avail[crypto.randomInt(avail.length)];
}
function assignUniqueLook(r) {
  const usedC = new Set(), usedH = new Set(), usedM = new Set();
  for (const w of r.players.values()) {
    if (w.look) { usedC.add(w.look.ci); usedH.add(w.look.hat); usedM.add(w.look.mask); }
  }
  const ci = pickUnused(usedC, COL.length);
  const hat = pickUnused(usedH, MAX_PLAYERS);
  const mask = pickUnused(usedM, MAX_PLAYERS);
  return { ci, c: COL[ci], hat, mask };
}

/* ================= game physics (12-point circle + angled slide + unstuck, matches spy.html) ================= */
const RING = Array.from({ length: 12 }, (_, i) => { const a = (i / 12) * Math.PI * 2; return [Math.cos(a) * PR, Math.sin(a) * PR]; });
const SLIDE_ANGLES = [0.45, -0.45, 0.9, -0.9, 1.35, -1.35];
const hitPt = (x, y) => !WALK || x < 0 || y < 0 || x >= MW * CELL || y >= MH * CELL || !WALK[(y / CELL | 0) * MW + (x / CELL | 0)];
function hit(x, y) {
  if (hitPt(x, y)) return true;
  for (let i = 0; i < 12; i++) if (hitPt(x + RING[i][0], y + RING[i][1])) return true;
  return false;
}
function unstuck(p) {
  if (!hit(p.x, p.y)) return;
  for (const rad of [4, 8, 12, 18, 26, 36]) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const tx = p.x + Math.cos(a) * rad, ty = p.y + Math.sin(a) * rad;
      if (!hit(tx, ty)) { p.x = tx; p.y = ty; return; }
    }
  }
}
function step(G, p, dx, dy, dt) {
  const spd = SP * G.set.speed;
  const mx = dx * spd * dt, my = dy * spd * dt;
  if (!p.alive) {
    p.x = Math.max(40, Math.min(W - 40, p.x + mx));
    p.y = Math.max(40, Math.min(H - 40, p.y + my));
    return;
  }
  unstuck(p);
  const distM = Math.hypot(mx, my);
  const sub = Math.max(1, Math.min(4, Math.ceil(distM / 6)));
  const sx = mx / sub, sy = my / sub;
  for (let s = 0; s < sub; s++) {
    const nx = p.x + sx, ny = p.y + sy;
    if (!hit(nx, ny)) { p.x = nx; p.y = ny; continue; }
    if (!hit(nx, p.y)) { p.x = nx; continue; }
    if (!hit(p.x, ny)) { p.y = ny; continue; }
    let slid = false;
    for (let k = 0; k < SLIDE_ANGLES.length; k++) {
      const c = Math.cos(SLIDE_ANGLES[k]), sn = Math.sin(SLIDE_ANGLES[k]);
      const rx = (sx * c - sy * sn) * 0.85, ry = (sx * sn + sy * c) * 0.85;
      if (!hit(p.x + rx, p.y + ry)) { p.x += rx; p.y += ry; slid = true; break; }
    }
    if (!slid && !hitPt(nx, ny)) { p.x = nx; p.y = ny; }
  }
}

/* ================= rooms ================= */
const rooms = new Map();

function addPlayer(r, ws, pname) {
  ws.room = r.code;
  ws.pid = newId();
  ws.pname = pname;
  ws.look = assignUniqueLook(r);
  ws.lastFastStr = '';
  ws.lastFastSent = 0;
  ws.lastAbStr = '';
  r.players.set(ws.pid, ws);
}

function auditRoomUsernames(r) {
  const bad = [];
  for (const w of r.players.values()) {
    if (isImpersonatingAnshu(w.pname)) bad.push(w);
  }
  for (const w of bad) {
    rejectImpersonator(w);
    if (w.pid === r.hostId) {
      r.players.forEach(g => { if (g !== w) { send(g, { t: 'hostleft' }); g.close(); } });
      closeRoom(r);
      try { w.close(); } catch (e) {}
      return false;
    } else {
      r.players.delete(w.pid);
      onLeave(r, w.pid);
      try { w.close(); } catch (e) {}
    }
  }
  return true;
}

function sendLobby(r) {
  if (!auditRoomUsernames(r)) return;
  const list = [...r.players.values()];
  const names = list.map(w => w.pname + (w.pid === r.hostId ? ' (host)' : ''));
  const players = list.map(w => ({
    n: w.pname,
    c: w.look ? w.look.c : COL[0],
    hat: w.look ? w.look.hat : 0,
    mk: w.look ? w.look.mask : 0,
    host: w.pid === r.hostId ? 1 : 0
  }));
  const txt = sumTxt(r.set);
  const payload = JSON.stringify({ t: 'lobby', names, players, set: txt, n: names.length, ok: !!WALK, roles: r.roles, roleDefs: roles.DEFS });
  list.forEach(w => { if (w.readyState === 1) w.send(payload); });
}
function closeRoom(r) { clearInterval(r.loop); r.G = null; rooms.delete(r.code); }

/* ================= game logic ================= */
function spawn(G) {
  G.pl.forEach((p, k) => {
    const a = k / G.pl.length * 6.283;
    let sx = SPAWN[0] + Math.cos(a) * 145, sy = SPAWN[1] + Math.sin(a) * 145;
    if (hit(sx, sy)) { sx = SPAWN[0]; sy = SPAWN[1]; }
    p.x = sx; p.y = sy; p.vx = 0; p.vy = 0;
    p.inp = { x: 0, y: 0 }; p.doing = null;
  });
}
function startGame(r) {
  if (!auditRoomUsernames(r)) return;
  const hs = [...r.players.values()].slice(0, MAX_PLAYERS).map(w => ({ id: w.pid, n: w.pname, look: w.look }));
  if (hs.length < 3 || !WALK) return;
  const set = { ...r.set }, ni = Math.max(1, Math.min(set.imps, Math.floor((hs.length - 1) / 2)));
  const imps = pickTraitors(r, hs.map(h => h.id), ni);
  const pl = hs.map((h, k) => {
    const lk = h.look || { c: COL[k % COL.length], hat: k % MAX_PLAYERS, mask: k % MAX_PLAYERS };
    return {
      id: h.id, n: h.n, c: lk.c, hat: lk.hat, mask: lk.mask,
      alive: true, role: imps.includes(h.id) ? 'imp' : 'crew',
      tasks: [], kcd: Math.min(set.kcd, 15), dcd: 0, disguise: null,
      vote: null, vent: null, emLeft: 1, vx: 0, vy: 0
    };
  });
  const G = r.G = {
    ph: 'play', gid: Date.now(), set, pl,
    plById: new Map(pl.map(p => [p.id, p])),
    bodies: [], meet: null, res: null, over: null, done: 0, total: 0, sab: null, scd: 20, ecd: 15, ev: [], seq: 0
  };
  G.pl.forEach(p => {
    p.tasks = fisherYates(ST.map((_, i) => i)).slice(0, set.tasks).map(s => ({ s, d: false }));
    if (p.role === 'crew') G.total += set.tasks;
  });
  roles.assign(G, roles.clean(r.roles));
  spawn(G);
  r.players.forEach(w => { w.lastFastStr = ''; w.lastAbStr = ''; });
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
    if (roles.tick(G, dt)) r.dirty = true;
    G.pl.forEach(p => {
      p.kcd = Math.max(0, p.kcd - dt);
      if (p.disguise) {
        if (now >= p.disguise.end || !p.alive) {
          p.disguise = null;
          p.dcd = CLONE_CD_SEC;
          r.dirty = true;
        }
      } else {
        p.dcd = Math.max(0, p.dcd - dt);
      }
      const ox = p.x, oy = p.y;
      if (p.vent == null && !p.vitals && (p.inp.x || p.inp.y)) {
        step(G, p, p.inp.x, p.inp.y, dt);
        if (p.doing) { p.doing = null; r.dirty = true; }
      }
      p.vx = dt > 0.001 ? (p.x - ox) / dt : 0;
      p.vy = dt > 0.001 ? (p.y - oy) / dt : 0;
    });
    if (r.dirty || now - r.lastFull > 6000) broadcast(r, true);
    else if (now - r.lastFast >= FAST_MS) broadcast(r, false);
  } else if (G.ph === 'meeting') {
    if (now >= G.meet.end) { tally(r); broadcast(r, true); }
    else if (r.dirty || now - r.lastFull > 950) broadcast(r, true);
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
  roles.onMeeting(G);
  G.pl.forEach(p => {
    if (p.disguise) { p.disguise = null; p.dcd = CLONE_CD_SEC; }
    p.vote = null; p.vent = null; p.doing = null;
  });
  G.sab = null; spawn(G); r.dirty = true;
}
function tally(r) {
  const G = r.G;
  const n = {}; G.pl.forEach(p => { if (p.alive && p.vote) n[p.vote] = (n[p.vote] || 0) + 1; });
  const top = Object.entries(n).sort((a, b) => b[1] - a[1]);
  let txt = 'No one was ejected. (Skipped / Tie)', ej = null;
  if (top.length && top[0][0] !== 'skip' && (top.length < 2 || top[0][1] > top[1][1])) {
    const e = G.plById.get(top[0][0]);
    if (e) { e.alive = false; roles.onDeath(G, e); G.publicDead.add(e.id); ej = { n: e.n, c: e.c, r: e.role }; txt = `${e.n} was ejected. They were ${e.role === 'imp' ? 'a Traitor' : 'a Crewmate'}.`; }
  }
  G.ph = 'result'; G.res = { end: Date.now() + 5600, txt, ej, win: winner(G) }; r.dirty = true;
}
function canDoTarget(G, p, s) {
  if (typeof s === 'number' && ST[s]) {
    if (p.role === 'crew') return p.vent == null && p.tasks.some(q => q.s === s && !q.d) && dist(ST[s][0], ST[s][1], p.x, p.y) < 215;
    if (p.role === 'imp') return p.alive && p.vent == null && dist(ST[s][0], ST[s][1], p.x, p.y) < 215;
  }
  if (s === 'L') return p.alive && p.vent == null && G.sab && G.sab.type === 'lights' && dist(LP[0], LP[1], p.x, p.y) < 265;
  if (typeof s === 'string' && s[0] === 'R') {
    const idx = +s[1];
    return p.alive && p.vent == null && G.sab && G.sab.type === 'reactor' && RP[idx] && !G.sab.fix[idx] && dist(RP[idx][0], RP[idx][1], p.x, p.y) < 215;
  }
  return false;
}
function handle(r, id, d) {
  const G = r.G;
  const p = G && G.plById.get(id); if (!p || !d || typeof d !== 'object') return;
  const me = Date.now();
  if (d.t === 'vitals' || d.t === 'track' || d.t === 'clue' || d.t === 'clueRefresh') {
    if (roles.handle(G, p, d)) { r.dirty = true; broadcast(r, true); }
  } else if (d.t === 'in' && G.ph === 'play') {
    let x = +d.x || 0, y = +d.y || 0; const l = Math.hypot(x, y);
    if (!isFinite(l)) { x = y = 0; } else if (l > 1) { x /= l; y /= l; }
    if ((p.inp.x !== x || p.inp.y !== y) && me - r.lastFast >= 50) r.lastFast = me - FAST_MS;
    p.inp = { x, y };
  } else if (d.t === 'taskStart' && G.ph === 'play') {
    if (canDoTarget(G, p, d.s)) { p.doing = { s: d.s }; r.dirty = true; broadcast(r, true); }
  } else if (d.t === 'taskCancel' && G.ph === 'play') {
    if (p.doing) { p.doing = null; r.dirty = true; }
  } else if (d.t === 'taskDone' && G.ph === 'play') {
    if (canDoTarget(G, p, d.s)) {
      p.doing = null;
      if (typeof d.s === 'number') {
        const t = p.tasks.find(q => q.s === d.s);
        if (p.role === 'crew') {
          if (t && !t.d) { t.d = true; G.done++; roles.onTask(G, p); }
        } else if (p.role === 'imp') {
          if (t && !t.d) t.d = true;
        }
      } else if (d.s === 'L' && G.sab && G.sab.type === 'lights') {
        G.sab = null;
      } else if (typeof d.s === 'string' && d.s[0] === 'R' && G.sab && G.sab.type === 'reactor') {
        G.sab.fix[+d.s[1]] = true;
        if (G.sab.fix[0] && G.sab.fix[1]) G.sab = null;
      }
      const w = winner(G); if (w && G.ph === 'play') { G.ph = 'over'; G.over = { win: w }; }
      r.dirty = true; broadcast(r, true);
    }
  } else if (d.t === 'clone' && G.ph === 'play' && p.role === 'imp' && p.alive && p.vent == null && !p.disguise && p.dcd <= 0) {
    const target = G.plById.get(d.to);
    if (target && target.role === 'crew') {
      p.disguise = {
        id: target.id, n: target.n, c: target.c,
        hat: target.hat, mask: target.mask,
        end: me + CLONE_DUR_MS
      };
      r.dirty = true; broadcast(r, true);
    }
  } else if (d.t === 'use' && G.ph === 'play') {
    if (roles.canVent(p) && p.vent != null) {
      p.vent = (p.vent + 1) % VENTS.length; p.x = VENTS[p.vent][0]; p.y = VENTS[p.vent][1]; r.dirty = true; broadcast(r, true);
    }
  } else if (d.t === 'vent' && G.ph === 'play' && roles.canVent(p)) {
    if (p.vent == null) {
      const i = VENTS.findIndex(([x, y]) => dist(x, y, p.x, p.y) < 165);
      if (i >= 0 && roles.mayEnterVent(p)) {
        p.vent = i; p.x = VENTS[i][0]; p.y = VENTS[i][1]; p.inp = { x: 0, y: 0 }; p.vx = p.vy = 0;
        roles.enterVent(G, p); r.dirty = true; broadcast(r, true);
      }
    } else { roles.exitVent(G, p); r.dirty = true; broadcast(r, true); }
  } else if (d.t === 'sab' && G.ph === 'play' && p.role === 'imp' && p.alive && G.scd <= 0 && !G.sab && (d.k === 'lights' || d.k === 'reactor')) {
    G.sab = d.k === 'lights' ? { type: 'lights', end: me + 28000 } : { type: 'reactor', end: me + 45000, fix: [false, false] }; G.scd = 30; r.dirty = true; broadcast(r, true);
  } else if (d.t === 'kill' && G.ph === 'play' && p.role === 'imp' && p.alive && p.vent == null && p.kcd <= 0) {
    let v = null, b = 195;
    G.pl.forEach(q => { if (q.alive && q.vent == null && q.role === 'crew' && dist(q.x, q.y, p.x, p.y) < b) { b = dist(q.x, q.y, p.x, p.y); v = q; } });
    if (v) {
      v.alive = false; roles.onKill(G, v); v.doing = null; v.vx = v.vy = 0; G.bodies.push({ x: v.x, y: v.y, c: v.c, id: v.id }); p.x = v.x; p.y = v.y; p.kcd = G.set.kcd;
      const kc = p.disguise ? p.disguise.c : p.c, kn = p.disguise ? p.disguise.n : p.n;
      G.ev.push({ q: ++G.seq, v: v.id, vc: v.c, vn: v.n, kc, kn });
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

/* ================= snapshots (pre-serialized fast path for low CPU & low ping) ================= */
function snapFor(G, p) {
  const over = G.ph === 'over', now = Date.now(), isImp = p.role === 'imp';
  const myEv = G.ev.filter(e => isImp || e.v === p.id);
  const lastEv = myEv.length ? myEv[myEv.length - 1] : null;
  const dleft = p.disguise ? Math.max(0, Math.ceil((p.disguise.end - now) / 1000)) : 0;
  return {
    ph: G.ph, gid: G.gid, spd: G.set.speed,
    pl: G.pl.map(q => {
      const hid = q.vent != null && q.id !== p.id && !(isImp && q.role === 'imp');
      const dis = G.ph === 'play' ? q.disguise : null;
      return {
        id: q.id,
        n: dis ? dis.n : q.n,
        c: dis ? dis.c : q.c,
        hat: dis ? dis.hat : q.hat,
        mk: dis ? dis.mask : q.mask,
        dis: (isImp && dis) ? 1 : 0,
        rn: (isImp && dis) ? q.n : undefined,
        x: hid ? 0 : Math.round(q.x),
        y: hid ? 0 : Math.round(q.y),
        a: q.alive,
        h: q.vent != null ? 1 : 0,
        wk: q.doing ? 1 : 0,
        r: (over || (isImp && q.role === 'imp')) ? q.role : undefined,
        sr: over ? (q.ghost || q.spec) : undefined
      };
    }),
    bodies: G.bodies,
    me: {
      id: p.id, role: p.role, tasks: p.tasks,
      doing: p.doing ? { s: p.doing.s } : null,
      kcd: Math.ceil(p.kcd), kcdMax: G.set.kcd,
      dcd: Math.ceil(p.dcd), dcdMax: CLONE_CD_SEC, dleft, ddur: Math.round(CLONE_DUR_MS / 1000),
      dname: p.disguise ? p.disguise.n : null,
      scd: Math.ceil(G.scd), ecd: Math.ceil(G.ecd),
      emLeft: p.emLeft, vent: p.vent, ks: lastEv ? lastEv.q : 0, kev: lastEv
    },
    ab: roles.privateState(G, p),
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
    r.players.forEach(w => {
      const p = G.plById.get(w.pid); if (!p) return;
      const snap = snapFor(G, p);
      w.lastAbStr = JSON.stringify(snap.ab);
      w.lastFastStr = '';
      send(w, { t: 's', s: snap });
    });
    return;
  }
  r.lastFast = now;
  const len = G.pl.length;
  const rows = new Array(len);
  const hidRows = new Array(len);
  let anyVent = false;
  for (let i = 0; i < len; i++) {
    const q = G.pl[i];
    rows[i] = [Math.round(q.x), Math.round(q.y), Math.round(q.vx || 0), Math.round(q.vy || 0), (q.alive ? 1 : 0) | (q.vent != null ? 2 : 0) | (q.doing ? 4 : 0)];
    if (q.vent != null) { anyVent = true; hidRows[i] = [0, 0, 0, 0, (q.alive ? 1 : 0) | 2]; }
  }
  const sharedPosStr = anyVent ? null : JSON.stringify(rows);
  const sl = G.sab ? (Math.max(0, G.sab.end - now) / 1000 | 0) : -1;
  const sc = Math.ceil(G.scd), ec = Math.ceil(G.ecd);

  r.players.forEach(w => {
    if (w.readyState !== 1 || w.bufferedAmount > 1024) return;
    const p = G.plById.get(w.pid); if (!p) return;
    const dl = p.disguise ? Math.max(0, Math.ceil((p.disguise.end - now) / 1000)) : 0;
    let posStr = sharedPosStr;
    if (anyVent) {
      const pos = new Array(len);
      for (let i = 0; i < len; i++) {
        const q = G.pl[i];
        pos[i] = (q.vent != null && q !== p && !(p.role === 'imp' && q.role === 'imp')) ? hidRows[i] : rows[i];
      }
      posStr = JSON.stringify(pos);
    }
    let abPart = '';
    let abChanged = false;
    if (G.noise || p.spec !== 'crew' || p.ghost || p.clue) {
      const abStr = JSON.stringify(roles.privateState(G, p));
      if (abStr !== w.lastAbStr) { abChanged = true; w.lastAbStr = abStr; abPart = `,"ab":${abStr}`; }
    }
    const raw = `{"t":"s","s":{"f":1,"g":${G.gid},"p":${posStr},"k":${Math.ceil(p.kcd)},"dc":${Math.ceil(p.dcd)},"dl":${dl},"sc":${sc},"ec":${ec},"sl":${sl}${abPart}}}`;
    if (!abChanged && raw === w.lastFastStr && now - w.lastFastSent < 500) return;
    w.lastFastStr = raw;
    w.lastFastSent = now;
    w.send(raw);
  });
}
function onLeave(r, pid) {
  const G = r.G;
  if (!G) { sendLobby(r); return; }
  const p = G.plById.get(pid);
  if (p && p.role === 'crew' && !p.left && G.ph !== 'over') {
    p.left = true;
    G.total -= p.tasks.filter(t => !t.d).length;
    p.tasks = p.tasks.filter(t => t.d);
    const w = winner(G); if (w && G.ph === 'play') { G.ph = 'over'; G.over = { win: w }; }
    r.dirty = true; broadcast(r, true);
  }
  if (p) { p.ghost = null; p.trk = null; p.vitals = false; }
  if (p && p.alive) {
    p.alive = false;
    p.disguise = null; p.vent = null;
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

      for (const field of ['name', 'pname', 'username', 'newName']) {
        if (m[field] != null && isImpersonatingAnshu(m[field])) {
          return rejectImpersonator(ws);
        }
      }
      if (ws.pname && isImpersonatingAnshu(ws.pname)) {
        rejectImpersonator(ws);
        try { ws.close(); } catch (e) {}
        return;
      }

      if (m.t === 'create' && !ws.room) {
        const pname = cleanName(m.name, 'Host');
        if (isImpersonatingAnshu(pname)) return rejectImpersonator(ws);
        let c; do { c = newCode(); } while (rooms.has(c));
        const r = { code: c, hostId: null, players: new Map(), set: cleanSet(), roles: roles.clean(), G: null, loop: null, impHistory: new Map(), lastImps: new Set(), dirty: false, last: 0, lastFull: 0, lastFast: 0 };
        rooms.set(c, r);
        addPlayer(r, ws, pname); r.hostId = ws.pid;
        send(ws, { t: 'created', code: c });
        return sendLobby(r);
      }
      if ((m.t === 'join' || m.t === 'reconnect' || m.t === 'rejoin') && !ws.room) {
        const pname = cleanName(m.name, 'Friend');
        if (isImpersonatingAnshu(pname)) return rejectImpersonator(ws);
        const code = String(m.code || '').toUpperCase(), r = rooms.get(code);
        if (!r) return send(ws, { t: 'nojoin' });
        if (!auditRoomUsernames(r)) return send(ws, { t: 'nojoin' });
        if (r.G && r.G.ph !== 'over') return send(ws, { t: 'nojoin', why: 'started' });
        if (r.players.size >= MAX_PLAYERS) return send(ws, { t: 'nojoin', why: 'full' });
        if (hasDuplicateName(r, pname, null)) return send(ws, { t: 'nojoin', why: 'dupname' });
        addPlayer(r, ws, pname);
        send(ws, { t: 'joined', code });
        return sendLobby(r);
      }

      const r = rooms.get(ws.room);
      if (!r) return;
      const idle = !r.G || r.G.ph === 'over';

      if (m.t === 'rename' || m.t === 'changeName') {
        const rawNew = m.newName != null ? m.newName : m.name;
        const pname = cleanName(rawNew, ws.pname);
        if (isImpersonatingAnshu(rawNew) || isImpersonatingAnshu(pname)) return rejectImpersonator(ws);
        if (!idle) return;
        if (hasDuplicateName(r, pname, ws.pid)) return send(ws, { t: 'nojoin', why: 'dupname' });
        ws.pname = pname;
        return sendLobby(r);
      }
      if (m.t === 'settings') { if (ws.pid === r.hostId && idle) { r.set = cleanSet(m.set); if (m.roles) r.roles = roles.clean(m.roles); sendLobby(r); } return; }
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

setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.alive) return ws.terminate();
    ws.alive = false; ws.ping();
  });
  rooms.forEach(r => auditRoomUsernames(r));
}, 25000);
require('./carrom-server')(server);
server.listen(process.env.PORT || 3000, () => console.log('Traitor Station server is running'));
