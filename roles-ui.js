// Client side of the crewmate roles: lobby settings, icons, ability button and panels.
// Display only. The server (roles.js) decides what each player may do and see.

const svg = (body, vb = '0 0 64 64') => `<svg viewBox="${vb}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ROLES = {
  crew: { name: 'Crewmate', col: '#6ee7a3', desc: 'Solve interactive tasks around the station and find the traitors.',
    icon: svg('<path d="M18 52V26a14 14 0 0 1 28 0v26h-9v-8H27v8z"/><rect x="28" y="22" width="20" height="11" rx="5"/>') },
  engineer: { name: 'Engineer', col: '#fbbf24', desc: 'You can use vents to move around the map!',
    icon: svg('<path d="M42 10a12 12 0 0 0-11 17L10 48l6 6 21-21a12 12 0 0 0 17-11l-8 7-8-2-2-8z"/>') },
  scientist: { name: 'Scientist', col: '#67e8f9', desc: 'Check vitals from anywhere. Tasks recharge the battery.',
    icon: svg('<path d="M25 8h14M28 8v18L13 52a4 4 0 0 0 4 6h30a4 4 0 0 0 4-6L36 26V8M19 42h26"/>') },
  tracker: { name: 'Tracker', col: '#a5b4fc', desc: 'Tag one player and follow them on your map for a short time.',
    icon: svg('<circle cx="32" cy="32" r="18"/><circle cx="32" cy="32" r="5"/><path d="M32 4v12M32 48v12M4 32h12M48 32h12"/>') },
  noisemaker: { name: 'Noisemaker', col: '#fca5a5', desc: 'If you are killed, an alarm shows everyone where.',
    icon: svg('<path d="M10 25h11l17-13v40L21 39H10zM47 23q7 9 0 18M53 15q13 17 0 34"/>') },
  influencer: { name: 'Influencer', col: '#f0abfc', desc: 'You are a ghost. Send picture clues to the living.',
    icon: svg('<rect x="8" y="14" width="48" height="36" rx="6"/><circle cx="23" cy="27" r="5"/><path d="M10 46l16-12 10 8 8-7 12 11"/>') }
};

/* the 12 clue pictures; index = picture id used by the server */
const PICS = [
  ['Eye', '<path d="M6 32q26-32 52 0-26 32-52 0z"/><circle cx="32" cy="32" r="9"/>'],
  ['Vent', '<rect x="8" y="16" width="48" height="32" rx="4"/><path d="M16 26h32M16 33h32M16 40h32"/>'],
  ['Footprints', '<ellipse cx="22" cy="24" rx="8" ry="12"/><circle cx="23" cy="44" r="4"/><ellipse cx="43" cy="34" rx="8" ry="12"/><circle cx="42" cy="54" r="4"/>'],
  ['Skull', '<path d="M14 30a18 18 0 1 1 36 0q0 9-8 12v10H22V42q-8-3-8-12z"/><circle cx="24" cy="30" r="4"/><circle cx="40" cy="30" r="4"/>'],
  ['Lightning', '<path d="M36 6L16 36h14l-4 22 22-32H34z"/>'],
  ['Key', '<circle cx="20" cy="32" r="12"/><path d="M32 32h26M48 32v10M56 32v8"/>'],
  ['Clock', '<circle cx="32" cy="32" r="24"/><path d="M32 18v15l10 7"/>'],
  ['Flame', '<path d="M32 6q4 14 14 23a18 18 0 1 1-30 3q4 4 8 4-4-16 8-30z"/>'],
  ['Moon', '<path d="M42 8a25 25 0 1 0 14 40A22 22 0 0 1 42 8z"/>'],
  ['Question', '<path d="M21 22a11 11 0 1 1 17 10q-6 4-6 11"/><path d="M32 54v1"/>'],
  ['Two figures', '<circle cx="21" cy="20" r="8"/><path d="M8 52q0-18 13-18t13 18"/><circle cx="44" cy="20" r="8"/><path d="M34 40q4-6 10-6 12 0 12 18"/>'],
  ['Door', '<path d="M16 58V8h32v50M8 58h48"/><circle cx="40" cy="34" r="2"/>']
].map(([name, body]) => ({ name, art: svg(body) }));

export const roleName = id => (ROLES[id] || ROLES.crew).name;

const CSS = `
#rolebox{width:min(94vw,540px);text-align:left;display:flex;flex-direction:column;gap:6px}
#rolebox h3{margin:4px 0;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#7dd3fc;text-align:center}
.rcard{background:#111b29;border:1px solid #2b3c52;border-radius:12px;padding:8px 10px}
.rhead{display:flex;align-items:center;gap:9px}.rhead b{flex:1;font-size:14px}.rhead small{font-size:11px}
.ric{width:26px;height:26px;flex:none;display:inline-block}.ric svg,.pic svg{width:100%;height:100%}
.rcard input[type=checkbox]{width:22px;height:22px;padding:0;flex:none}
.ropts{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:6px;margin-top:8px}
#rolebox .ropts label{width:auto;font-size:12px}
.ropts input{width:74px;padding:5px 7px;font-size:13px;flex:none}
#rolechip{display:flex;gap:7px;align-items:center;margin-top:5px;font-size:11px;line-height:1.3;color:#cbd5e1}
@media (max-width:600px),(max-height:500px){#rolechip .rdesc{display:none}}
#btns button.rl{background:#0e7490!important;color:#fff!important}
#btns button .ric{position:relative;z-index:1;width:22px;height:22px}
#rolemodal{position:fixed;inset:0;z-index:9;background:rgba(4,8,15,.78);display:flex;align-items:center;justify-content:center;padding:14px}
#rolemodal .tablet{max-height:92vh;overflow-y:auto;touch-action:pan-y}
.vit{display:flex;align-items:center;gap:8px;background:#16202e;border:1px solid #2b3c52;border-radius:9px;padding:7px 9px;font-size:13px}
.vit em{margin-left:auto;font-style:normal;font-weight:900;font-size:11px;color:#4ade80}.vit.dead em{color:#f87171}
.pics{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px}
.pics button{width:100%!important;padding:10px!important;background:#1b2638!important;color:#f0abfc!important;border:2px solid #475569!important}
.pics button.sel{border-color:#f0abfc!important}.pics .pic{display:block;height:54px}
#clue{position:fixed;left:50%;top:22%;transform:translateX(-50%);z-index:5;width:min(60vw,190px);background:#1e1230;border:2px solid #f0abfc;border-radius:16px;padding:12px;text-align:center;color:#f0abfc;cursor:pointer;animation:fadeIn .3s ease}
#clue .pic{display:block;height:96px;margin:6px 0}
#noise{position:fixed;top:58px;left:50%;transform:translateX(-50%);z-index:4;pointer-events:none;background:#7f1d1d;border:2px solid #fca5a5;border-radius:12px;padding:8px 16px;font-weight:900;font-size:13px;white-space:nowrap}
#noise::after{content:"";position:fixed;left:50%;top:-58px;transform:translateX(-50%);width:100vw;height:100vh;box-shadow:inset 0 0 70px #ef4444;animation:noiseFlash .7s infinite alternate}
@keyframes noiseFlash{from{opacity:.15}to{opacity:.8}}
`;

export function createRolesUI(api) {
  const { $, esc, send, sfx } = api;
  const el = (tag, id, parent, html = '') => {
    const e = document.createElement(tag); if (id) e.id = id; e.innerHTML = html; parent.appendChild(e); return e;
  };
  el('style', '', document.head, CSS);
  const box = document.createElement('div'); box.id = 'rolebox'; $('set').after(box);
  const chip = el('div', 'rolechip', $('hud')); $('role').after(chip);
  const btn = el('button', 'brl', $('btns'), '<span class="cd"></span><span class="ric"></span><span class="lbl"></span><span class="kb">Z</span>');
  btn.className = 'rl'; btn.hidden = true;
  const modal = el('div', 'rolemodal', document.body); modal.hidden = true;
  const clue = el('div', 'clue', document.body); clue.hidden = true;
  const noise = el('div', 'noise', document.body); noise.hidden = true;

  let V = null, gid = null, open = null, sig = '', openedAt = 0, sawOpen = false;
  let lastClue = 0, lastNoise = 0, wasGhost = false, clueTimer = 0, pick = null, btnSig = '', chipSig = '';
  let cfg = null, builtHost = false;

  /* ---------- lobby ---------- */
  function lobby(m) {
    if (!m.roleDefs) return;
    cfg = m.roles;
    const defs = m.roleDefs;
    if (api.isHost()) {
      if (builtHost) return;
      builtHost = true;
      box.innerHTML = '<h3>Role settings</h3>' + Object.entries(defs).map(([id, d]) => `
        <div class="rcard" data-role="${id}">
          <div class="rhead"><span class="ric" style="color:${ROLES[id].col}">${ROLES[id].icon}</span><b>${esc(d.name)}</b><input type="checkbox" data-key="on" ${cfg[id].on ? 'checked' : ''} aria-label="Enable ${esc(d.name)}"></div>
          <div class="ropts" ${cfg[id].on ? '' : 'hidden'}>${d.opts.map(o => `<label>${esc(o.label)}<input type="number" inputmode="numeric" data-key="${o.key}" min="${o.min}" max="${o.max}" step="${o.step}" value="${cfg[id][o.key]}"></label>`).join('')}</div>
        </div>`).join('');
      box.onchange = e => {
        const card = e.target.closest('.rcard'); if (!card) return;
        const id = card.dataset.role, key = e.target.dataset.key;
        if (key === 'on') { cfg[id].on = e.target.checked; card.querySelector('.ropts').hidden = !e.target.checked; }
        else {
          const o = defs[id].opts.find(x => x.key === key);
          const v = e.target.value === '' ? o.def : Math.round(Math.max(o.min, Math.min(o.max, +e.target.value)));
          e.target.value = cfg[id][key] = v;
        }
        send({ t: 'settings', set: api.getSettings(), roles: cfg });
      };
    } else {
      const on = Object.entries(defs).filter(([id]) => cfg[id].on);
      box.innerHTML = '<h3>Roles this match</h3>' + (on.length ? on.map(([id, d]) => `
        <div class="rcard"><div class="rhead"><span class="ric" style="color:${ROLES[id].col}">${ROLES[id].icon}</span><b>${esc(d.name)}</b></div>
        <small>${d.opts.map(o => `${esc(o.label)}: ${cfg[id][o.key]}`).join(' · ')}</small></div>`).join('') : '<div class="rcard"><small>Normal Crewmates only.</small></div>');
    }
  }

  /* ---------- panels ---------- */
  const ab = () => (V && V.me.ab) || null;
  const meAlive = () => { const p = V && V.pl.find(q => q.id === V.me.id); return !!(p && p.a); };
  const dot = c => `<span class="dot" style="background:${esc(c)}"></span>`;

  function close(notify = true) {
    if (open === 'vitals' && notify) send({ t: 'vitals', on: false });
    open = null; sig = ''; pick = null; modal.hidden = true; modal.innerHTML = '';
  }
  function show(kind, title) {
    open = kind; sig = ''; openedAt = performance.now(); sawOpen = false;
    api.closeOthers();
    modal.hidden = false;
    modal.innerHTML = `<div class="tablet"><div class="tabhead"><h3>${esc(title)}</h3><button class="tabclose" id="rclose">\u2715</button></div><div id="rbody"></div><div class="tabmsg" id="rmsg"></div></div>`;
    $('rclose').onclick = () => close();
    draw();
  }
  function draw() {
    const a = ab(); if (!a || !open) return;
    const body = $('rbody'), msg = $('rmsg');
    const next = JSON.stringify(open === 'vitals' ? [a.vitals, a.bat] : open === 'track' ? a.targets : [a.targets, a.hand, a.msgs, a.icd, a.refresh, pick]);
    if (next === sig) return;
    sig = next;
    if (open === 'vitals') {
      body.innerHTML = `<div class="hold-gauge"><div class="hold-fill" style="width:${a.bat / a.batMax * 100}%"></div></div><div class="cl-list">${(a.vitals || []).map(p => `<div class="vit ${p.a ? '' : 'dead'}">${dot(p.c)}${esc(p.n)}<em>${p.a ? '\u2665 ALIVE' : '\u2715 DEAD'}</em></div>`).join('')}</div>`;
      msg.textContent = `Battery ${a.bat}s of ${a.batMax}s`;
    } else if (open === 'track') {
      body.innerHTML = '<div class="cl-list">' + (a.targets || []).map(p => `<button class="cl-btn" data-to="${esc(p.id)}">${dot(p.c)}${esc(p.n)}</button>`).join('') + '</div>';
      msg.textContent = `Their position shows on your map for ${a.tdur}s.`;
      body.onclick = e => { const b = e.target.closest('[data-to]'); if (!b) return; sfx.click(); send({ t: 'track', to: b.dataset.to }); close(); };
    } else {
      body.innerHTML = `<div class="pics">${(a.hand || []).map(i => `<button data-pic="${i}" class="${pick === i ? 'sel' : ''}"><span class="pic">${PICS[i].art}</span></button>`).join('')}</div>
        <button class="cl-btn" data-roll="1" ${a.refresh && a.msgs ? '' : 'disabled'}>New pictures (${a.refresh} left)</button>
        <div class="cl-list">${(a.targets || []).map(p => `<button class="cl-btn" data-to="${esc(p.id)}" ${pick === null || a.icd > 0 || !a.msgs ? 'disabled' : ''}>${dot(p.c)}${esc(p.n)}</button>`).join('')}</div>`;
      msg.textContent = !a.msgs ? 'No messages left.' : a.icd > 0 ? `Next message in ${a.icd}s. ${a.msgs} left.` : `Pick a picture, then a player. ${a.msgs} left.`;
      body.onclick = e => {
        const b = e.target.closest('button'); if (!b || b.disabled) return;
        if (b.dataset.pic !== undefined) { pick = +b.dataset.pic; sfx.click(); draw(); }
        else if (b.dataset.roll) { pick = null; send({ t: 'clueRefresh' }); }
        else if (pick !== null) { sfx.morph(); send({ t: 'clue', to: b.dataset.to, pic: pick }); close(); }
      };
    }
  }

  /* what the ability button (and the Z key) does */
  function ability() {
    const a = ab(); if (!a || !V || V.ph !== 'play' || api.busy()) return;
    if (open) return close();
    if (a.ghost === 'influencer' && !meAlive()) { if (a.msgs) show('clue', 'Send a picture clue'); }
    else if (a.spec === 'scientist' && meAlive()) {
      if (a.bat >= 1 && V.me.vent == null) { send({ t: 'vitals', on: true }); show('vitals', 'Vitals'); }
    } else if (a.spec === 'tracker' && meAlive()) { if (!a.tcd && !a.tleft) show('track', 'Choose who to track'); }
  }
  btn.onclick = ability;
  clue.onclick = () => { clue.hidden = true; };

  function setButton(a, alive) {
    let s = null;
    if (a.ghost === 'influencer' && !alive) s = ['influencer', !a.msgs ? 'USED' : a.icd ? 'CLUE\n' + a.icd : 'CLUE ' + a.msgs, a.icd / a.icdMax, !a.msgs];
    else if (alive && a.spec === 'scientist') s = ['scientist', 'VITALS\n' + a.bat + 's', 1 - a.bat / a.batMax, a.bat < 1];
    else if (alive && a.spec === 'tracker') s = ['tracker', a.tleft ? 'LIVE\n' + a.tleft + 's' : a.tcd ? 'TRACK\n' + a.tcd : 'TRACK', a.tcd / a.tcdMax, a.tcd > 0];
    const next = JSON.stringify(s);
    if (next === btnSig) return;
    btnSig = next;
    btn.hidden = !s;
    if (!s) return;
    const [role, label, cd, off] = s;
    btn.querySelector('.ric').innerHTML = ROLES[role].icon;
    btn.querySelector('.lbl').textContent = label;
    btn.querySelector('.cd').style.transform = `scaleY(${Math.max(0, Math.min(1, cd || 0))})`;
    btn.classList.toggle('off', off);
  }

  /* ---------- every snapshot ---------- */
  function update(v) {
    V = v;
    if (V.gid !== gid) { gid = V.gid; lastClue = 0; lastNoise = 0; wasGhost = false; close(false); clue.hidden = noise.hidden = true; }
    const a = ab(); if (!a) return;
    const alive = meAlive(), playing = V.ph === 'play';

    const id = a.ghost || (V.me.role === 'crew' ? a.spec : null);
    if (id !== chipSig) {
      chipSig = id;
      chip.hidden = !id || id === 'crew';
      if (id) chip.innerHTML = `<span class="ric" style="color:${ROLES[id].col}">${ROLES[id].icon}</span><span><b>${ROLES[id].name}</b><span class="rdesc"><br>${ROLES[id].desc}</span></span>`;
    }
    setButton(a, alive);

    if (a.ghost && !wasGhost && playing) { wasGhost = true; api.announce('YOUR ROLE: INFLUENCER', ROLES.influencer.desc); }
    if (a.noise && playing) {
      if (a.noise.q > lastNoise) { lastNoise = a.noise.q; sfx.alarm(); }
      noise.hidden = false;
      noise.textContent = `\u26A0 ${a.noise.n} raised the alarm (${a.noise.left}s)`;
    } else noise.hidden = true;
    if (a.clue && playing && a.clue.q > lastClue) {
      lastClue = a.clue.q; sfx.morph();
      clue.innerHTML = `<b>A mysterious clue\u2026</b><span class="pic">${PICS[a.clue.pic].art}</span><small>Tap to dismiss</small>`;
      clue.hidden = false;
      clearTimeout(clueTimer); clueTimer = setTimeout(() => { clue.hidden = true; }, 9000);
    }
    if (!playing) { clue.hidden = true; clearTimeout(clueTimer); }

    if (!open) return;
    if (!playing || (open === 'clue' ? alive : !alive)) return close(false);
    if (open === 'vitals') {
      if (a.open) sawOpen = true;
      else if (sawOpen || performance.now() - openedAt > 1500) return close(false); // battery ran out
    }
    draw();
  }

  function reset() {
    close(false); V = null; gid = null; builtHost = false; cfg = null; btnSig = ''; chipSig = '';
    box.innerHTML = ''; btn.hidden = true; clue.hidden = noise.hidden = true;
  }

  /* dots for the minimap (tracked player, noisemaker body) */
  function marks() {
    const a = ab(); if (!a || !V || V.ph !== 'play') return [];
    const out = [];
    if (a.track && a.track.x != null) out.push({ x: a.track.x, y: a.track.y, col: a.track.c, label: a.track.n });
    if (a.noise) out.push({ x: a.noise.x, y: a.noise.y, col: '#ef4444', label: 'ALARM', arrow: true });
    return out;
  }

  return { lobby, update, ability, close, reset, marks, isOpen: () => !!open };
}
