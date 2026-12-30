// Dashboard animations (chosen by an administrator) and the Appearance page.
// The dashboard redraws often, so each animation remembers when it started and carries on after a redraw.
'use strict';
const Fx = (() => {
  const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const on = k => (document.body.dataset.fx || '').split(' ').includes(k);
  const at = { up: 0, scan: 0, party: 0 }, age = k => Date.now() - at[k];
  let loaded = false, wasAll = null, backUntil = 0, back = new Map(), onBatt = new Set(), known = false;
  const nums = {};

  const isOnBattery = d => { const p = state.polls[d.id]; return !!p && !!p.reachable && p.output_status === 'On battery' && p.last_xfer_reason !== 'Self test' && battStatus(p, d) === 'red'; };

  // Apply (or carry on) a timed effect on a battery drawing
  function timed(hero, cls, key, ms, order) {
    const run = at[key] && age(key) < ms;
    hero.classList.toggle(cls, !!run);
    if (!run) return;
    hero.style.setProperty('--e', age(key) + 'ms');
    if (order) hero.querySelectorAll('.sx-case .sx-cell').forEach((c, i) => c.style.setProperty('--i', order(i)));
  }

  function count(id, anim) {
    const el = document.getElementById(id), to = Number(el.textContent), n = nums[id];
    if (!Number.isFinite(to)) return;
    if (n && n.to === to && n.t0) { if (performance.now() - n.t0 < 800) el.textContent = n.now; return; }   // already counting to this
    const from = n ? n.to : 0;
    nums[id] = { to, now: from, t0: 0 };
    if (!anim || still || document.hidden || from === to) return;
    const me = nums[id]; me.t0 = performance.now(); el.textContent = from;
    if (n) { const card = el.closest('.stat-card'); card.classList.remove('fx-hit'); void card.offsetWidth; card.classList.add('fx-hit'); }
    const tick = t => {
      if (nums[id] !== me) return;
      const p = Math.min(1, Math.max(0, (t - me.t0) / 800));
      me.now = Math.round(from + (to - from) * (1 - (1 - p) ** 3)); el.textContent = me.now;
      if (p < 1) requestAnimationFrame(tick); else me.t0 = 0;
    };
    requestAnimationFrame(tick);
  }

  // Called after every redraw of the Overview page
  function overview() {
    if (!state.devices.length) return;
    const hero = document.querySelector('#ov-battery .sx-hero'), live = state.devices.filter(d => battStatus(state.polls[d.id], d) !== 'maint'), healthy = live.filter(d => battStatus(state.polls[d.id], d) === 'green').length, all = live.length > 0 && healthy === live.length;
    Looks.setHealth(live.length ? healthy / live.length : 1);   // devices in maintenance are left out
    if (!Object.keys(state.polls).length) return;
    const first = !loaded; loaded = true;
    if (first && on('load')) at.up = Date.now();
    if (!first && all && wasAll === false && on('healthy')) at.party = Date.now();
    wasAll = all;
    for (const id of ['cnt-green', 'cnt-yellow', 'cnt-red']) count(id, first ? on('load') : on('poll'));

    if (at.up && age('up') < 1600) document.querySelectorAll('#sites-grid .site-bar-row').forEach((r, i) => { r.classList.add('fx-grow'); r.style.setProperty('--e', age('up') + 'ms'); r.style.setProperty('--i', 300 + Math.min(i, 12) * 60); });
    if (!hero) return;
    const n = state.devices.length, rows = Number(getComputedStyle(hero.querySelector('.sx-case')).getPropertyValue('--rows')) || 5, cols = Math.ceil(n / rows);
    timed(hero, 'fx-up', 'up', 1600, i => Math.floor(i / rows) / cols * 660 + i % rows * 18);
    timed(hero, 'fx-scan', 'scan', 1300);
    if (at.party && age('party') < 2200) timed(hero, 'fx-party', 'party', 2200, i => (Math.abs(Math.floor(i / rows) - cols / 2) / cols * 14 + Math.abs(i % rows - rows / 2)) * 60);

    const title = hero.querySelector('h2');
    if (all && on('healthy')) title.textContent = `All ${live.length} UPS devices are healthy`;
    if (!on('power')) return;
    const now = new Set(state.devices.filter(isOnBattery).map(d => d.id));
    if (known) for (const id of onBatt) {
      const p = state.polls[id];
      if (!now.has(id) && p && p.reachable) { back.set(id, Date.now()); backUntil = Date.now() + 60000; }
    }
    // A UPS that stopped answering while on battery stays in the list: silence is not power coming back
    onBatt = new Set([...now, ...[...onBatt].filter(id => !now.has(id) && state.polls[id] && !state.polls[id].reachable)]); known = true;
    const phase = -(Date.now() % 36000) + 'ms', name = id => (state.devices.find(d => d.id === id) || {}).name || 'A UPS';
    for (const id of now) {
      const c = hero.querySelector(`.sx-case [data-dev="${+id}"]`); if (c) { c.classList.add('fx-drain'); c.style.setProperty('--t', phase); }
      const row = document.querySelector(`#alert-list [data-alert="${+id}"]`); if (row) { row.classList.add('fx-onbatt'); row.style.setProperty('--t', phase); }
    }
    for (const [id, t] of back) {
      if (Date.now() - t > 60000 || now.has(id)) { back.delete(id); continue; }
      const c = hero.querySelector(`.sx-case [data-dev="${+id}"]`); if (c && Date.now() - t < 1200) { c.classList.add('fx-back'); c.style.setProperty('--b', Date.now() - t + 'ms'); }
    }
    if (now.size) title.textContent = now.size === 1 ? `${name([...now][0])} is running on battery` : `${now.size} UPS devices are running on battery`;
    else if (back.size && Date.now() < backUntil) title.textContent = back.size === 1 ? `Power is back at ${name([...back.keys()][0])}` : `Power is back at ${back.size} UPS devices`;
  }
  const polled = () => { if (on('poll') && age('scan') > 15000) at.scan = Date.now(); };

  const logo = name => { const el = document.getElementById('app-logo'); el.classList.toggle('on', name !== 'classic'); Looks.put(el, name, name === 'classic' ? 22 : 26); };
  if ((document.body.dataset.logo || 'classic') !== 'classic') logo(document.body.dataset.logo);
  if (on('loader')) document.querySelectorAll('[data-loading]').forEach(e => { e.innerHTML = Looks.loading(); });
  const doneLoading = () => { document.getElementById('ov-loading')?.remove(); };
  return { overview, polled, logo, doneLoading };
})();

// -- Appearance page ----------------------------------------------------------
const AP = {
  login: [['classic', 'Classic', 'The plain sign-in box.'], ['charge', 'Charge up', 'The box is a battery that fills as you type.'], ['skyline', 'Skyline', 'City windows light up. A wrong password causes a blackout.'], ['panel', 'Front panel', 'Sign in on the front of a UPS.']],
  logo: [['classic', 'Classic', 'The original.'], ['charge', 'Charge', 'Fills, then the bolt pops in.'], ['spark', 'Spark', 'The bolt strikes.'], ['heartbeat', 'Heartbeat', 'A pulse runs through it.'], ['level', 'Live level', 'Fills to your share of healthy devices.'], ['buddy', 'Buddy', 'Smiles or worries with your fleet.']],
  effects: [['load', 'Page loads', 'Cells pop in, numbers count up, site bars grow.'], ['poll', 'New poll arrives', 'A light sweeps the battery and changed numbers count.'], ['power', 'A UPS loses power', 'Its cell drains until power returns, and the headline names it.'], ['healthy', 'Everything healthy', 'A ripple when the last problem clears.'], ['loader', 'Battery loader', 'A charging battery next to "Loading…".']],
};

async function loadAppearance() {
  const el = document.getElementById('ap-body');
  let a;
  try { a = await apiFetch('/auth/appearance'); } catch (e) { toast(e.message, 'error'); return; }
  const opt = (kind, [k, name, text], pic) => `<div><label class="ap-opt"><span class="ap-pic" ${kind === 'logo' ? `data-lk="${k}"` : ''}>${pic}</span><input type="radio" name="ap-${kind}" value="${k}" ${a[kind] === k ? 'checked' : ''}><b>${name}</b><small>${text}</small></label>${kind === 'login' ? `<a href="/login?preview=${k}" target="_blank" rel="noopener" style="font-size:13px">Try it<span style="position:absolute;clip-path:inset(50%)"> (${name})</span></a>` : ''}</div>`;
  el.innerHTML = `<section><h2>Login screen</h2><p>"Try it" opens a preview in a new tab. Nothing you type there is sent.</p><div class="ap-grid">${AP.login.map(o => opt('login', o, `<img src="looks/${o[0]}.png" width="640" height="400" alt="">`)).join('')}</div></section>
    <section><h2>Logo</h2><p>Hover to replay. Live level and Buddy are green or smiling when at least 90% of devices are healthy, amber from 70%, and red below that.</p><div class="ap-grid logos">${AP.logo.map(o => opt('logo', o, '')).join('')}</div></section>
    <section><h2>Dashboard animations</h2><p>Press Play to see one on the sample battery.</p><div class="ap-fx"><div>${AP.effects.map(([k, name, text]) => `<div class="ap-row"><label><input type="checkbox" name="ap-fx" value="${k}" ${a.effects.includes(k) ? 'checked' : ''}><span>${name}<small>${text}</small></span></label><button class="sm" onclick="playSample('${k}')" aria-label="Play: ${name}">Play</button></div>`).join('')}</div>
      <div><div id="ap-sample" class="sx-hero"></div><div id="ap-note" role="status"></div></div></div></section>
    <p style="font-size:13px;color:var(--text2);max-width:75ch">Computers set to reduce motion show still versions of all of these.</p>`;
  el.querySelectorAll('[data-lk]').forEach(p => Looks.put(p, p.dataset.lk, 72));
  playSample('');
}

let _apTimer;
function playSample(k) {
  const box = document.getElementById('ap-sample'), note = document.getElementById('ap-note');
  clearTimeout(_apTimer);
  const color = i => k === 'healthy' ? '#5f9e2a' : i > 41 ? '#e24b4a' : i > 37 ? '#ef9f27' : '#5f9e2a';
  box.className = 'sx-hero'; box.removeAttribute('style');
  box.innerHTML = `<div class="sx-batt"><div class="sx-case" style="--rows:4;--mrows:4">${Array.from({ length: 44 }, (_, i) => `<i class="sx-cell" style="--c:${color(i)}"></i>`).join('')}</div><div class="sx-nub"></div></div>`;
  const cells = [...box.querySelectorAll('.sx-cell')], order = f => cells.forEach((c, i) => c.style.setProperty('--i', f(i)));
  note.textContent = { load: 'Cells pop in from left to right.', poll: 'New readings arrived.', healthy: 'All sample devices are healthy.', power: 'Demo-ups-18 is running on battery.' }[k] || 'Sample battery';
  if (k === 'load') { order(i => (i >> 2) * 60 + i % 4 * 18); box.classList.add('fx-up'); }
  if (k === 'poll') box.classList.add('fx-scan');
  if (k === 'healthy') { order(i => (Math.abs((i >> 2) - 5) + Math.abs(i % 4 - 1.5)) * 60); box.classList.add('fx-party'); }
  if (k === 'power') { cells[17].classList.add('fx-drain'); _apTimer = setTimeout(() => { cells[17].className = 'sx-cell fx-back'; note.textContent = 'Power is back at Demo-ups-18.'; }, 5000); }
  if (k === 'loader') { const was = document.body.dataset.fx; document.body.dataset.fx = 'loader'; note.innerHTML = Looks.loading(); document.body.dataset.fx = was; }
}

async function saveAppearance() {
  const pick = n => document.querySelector(`input[name="ap-${n}"]:checked`)?.value, btn = document.getElementById('ap-save');
  if (!pick('login')) return;
  btn.disabled = true;
  try {
    const a = await apiFetch('/auth/appearance', { method: 'POST', body: { login: pick('login'), logo: pick('logo'), effects: [...document.querySelectorAll('input[name="ap-fx"]:checked')].map(x => x.value) } });
    document.body.dataset.fx = a.effects.join(' '); document.body.dataset.logo = a.logo;
    Fx.logo(a.logo); renderOverview();
    toast('Appearance saved for everyone', 'success');
  } catch (e) { toast(e.message, 'error'); }
  btn.disabled = false;
}
