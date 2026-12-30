// Login screen looks. They only decorate the ordinary form: if anything here fails, the plain form still works.
'use strict';
const LoginFx = (() => {
  const body = document.body, look = body.dataset.look || 'classic', form = document.getElementById('login-form');
  const user = document.getElementById('username'), pass = document.getElementById('password');
  const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const make = (cls, html = '', tag = 'div') => { const e = document.createElement(tag); e.className = cls; e.innerHTML = html; return e; };
  const LOOK = {};

  LOOK.charge = () => {
    const batt = make('fx-batt'), cells = make('fx-cells', Array.from({ length: 56 }, (_, i) => `<i style="--c:${i % 8};--r:${i / 8 | 0}"></i>`).join(''));
    form.replaceWith(batt); batt.append(form, cells); cells.setAttribute('aria-hidden', 'true');
    const level = (n, color) => { cells.style.setProperty('--k', color); cells.classList.toggle('low', n === 1); [...cells.children].forEach((c, i) => c.classList.toggle('on', i % 8 < n)); };
    return { shake: batt, ms: 1500, typed: n => level([1, 4, 8][n], n === 2 ? '#5f9e2a' : '#ef9f27'), fail: () => level(1, '#e24b4a'), ok: () => level(8, '#5f9e2a') };
  };

  LOOK.panel = () => {
    const dim = () => make('fx-unit dim', '<i class="fx-led g"></i><i class="fx-led"></i><div class="fx-vent"></div>');
    const main = make('fx-unit main'), lcd = make('fx-lcd'), top = make('fx-top', '<span>BattStat</span><span>On line</span>'), bars = make('fx-bars', '<i></i>'.repeat(12));
    const side = make('fx-side', `<ul aria-hidden="true">${['On line', 'On battery', 'Checking', 'Fault'].map(t => `<li><i class="fx-led"></i>${t}</li>`).join('')}</ul><div class="fx-vent"></div>
      <div class="fx-pw"><button type="submit" form="login-form" aria-label="Sign in"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3v9M6.5 6.5a8 8 0 1 0 11 0"/></svg></button><span>Press to sign in</span>
      <svg class="fx-fan" width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 12C9 9 9 3 13 2c3 2 2 7-1 10zM12 12c3-3 9-3 10 1-2 3-7 2-10-1zM12 12c3 3 3 9-1 10-3-2-2-7 1-10zM12 12c-3 3-9 3-10-1 2-3 7-2 10 1z"/></svg></div>`);
    form.replaceWith(main); main.before(dim()); main.after(dim()); lcd.append(top, form, bars); main.append(lcd, side);
    const status = top.lastChild, led = [...side.querySelectorAll('.fx-led')]; let t;
    const leds = (...k) => led.forEach((l, i) => { l.className = 'fx-led ' + (k[i] || ''); });
    const fill = n => [...bars.children].forEach((b, i) => b.classList.toggle('on', i < n));
    const stop = () => clearInterval(t);
    return { shake: main, ms: 900,
      typed: n => { stop(); status.textContent = 'On line'; leds('g'); fill(n * 6); },
      busy: () => { let i = 0; stop(); status.textContent = 'Checking'; leds('g', '', 'a'); if (!still) t = setInterval(() => fill(i++ % 13), 70); },
      fail: () => { stop(); status.textContent = 'On battery'; leds('', 'a', '', 'r'); fill(1); },
      ok: () => { let i = 0; stop(); status.textContent = 'Welcome'; fill(12); leds('g'); if (!still) t = setInterval(() => { if (i > 7) { stop(); leds('g'); } else leds(...[0, 1, 2, 3].map(k => k === i % 4 ? 'g' : '')); i++; }, 90); } };
  };

  LOOK.skyline = () => {
    const cv = make('', '', 'canvas'); cv.id = 'fx-sky'; cv.setAttribute('aria-hidden', 'true'); body.prepend(cv);
    const cx = cv.getContext('2d'), mq = matchMedia('(prefers-color-scheme:light)');
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let W = 0, H = 0, blds = [], stars = [], lit = .22, litTo = .22, dawn = 0, dawnTo = 0, flash = 0, bolt = null, cut = 0, mx = 0, mxTo = 0, last = 0;
    const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return `rgb(${x.map((v, i) => v + (y[i] - v) * t | 0)})`; };
    const build = () => {
      const d = Math.min(devicePixelRatio || 1, 1.5); W = innerWidth; H = innerHeight; cv.width = W * d; cv.height = H * d; cx.setTransform(d, 0, 0, d, 0, 0); seed = 7; blds = [];
      stars = Array.from({ length: 90 }, () => [rnd() * W, rnd() * H * .55, rnd()]);
      for (const [l, min, max, w0, w1] of [[0, .3, .62, 60, 110], [1, .22, .55, 70, 130], [2, .1, .3, 90, 170]]) {
        const s = l === 1 ? 11 : 15;
        for (let x = -40; x < W + 40;) {
          const w = w0 + rnd() * (w1 - w0), h = H * (min + rnd() * (max - min)) * (l < 2 && x < W * .4 ? .7 : 1), b = { l, x, w, h, top: rnd() < .35 ? 1 : rnd() < .5 ? 2 : 0, win: [] };
          if (l) for (let a = 9; a < w - 12; a += s) for (let c = 12; c < h - 6; c += s + 3) b.win.push({ x: a, y: c, r: rnd(), v: 0 });
          blds.push(b); x += w + rnd() * (l === 2 ? 26 : 8);
        }
      }
    };
    const strike = () => { flash = 1; cut = performance.now(); let x = W * (.6 + Math.random() * .25), y = 0; bolt = [[x, y]]; while (y < H * .55) { x += (Math.random() - .5) * 56; y += 18 + Math.random() * 26; bolt.push([x, y]); } };
    const paint = (t) => {
      const th = document.documentElement.dataset.theme, L = th ? th === 'light' : mq.matches, snap = still ? 1 : 0;
      lit += (litTo - lit) * (snap || .06); dawn += (dawnTo - dawn) * (snap || .06); flash *= .88; mx += (mxTo - mx) * .06;
      const g = cx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, L ? mix('#7d9ccb', '#7fc0ef', dawn) : mix('#090d22', '#40639c', dawn)); g.addColorStop(1, L ? mix('#f4c9a4', '#fff2cf', dawn) : mix('#34386b', '#ffb27a', dawn));
      cx.fillStyle = g; cx.fillRect(0, 0, W, H);
      if (!L) for (const s of stars) { cx.fillStyle = `rgba(255,255,255,${(1 - dawn) * (.35 + .35 * Math.sin(t / 900 + s[2] * 40))})`; cx.fillRect(s[0], s[1], 1.6, 1.6); }
      const sy = H * (.95 - dawn * .55), sg = cx.createRadialGradient(W * .72, sy, 10, W * .72, sy, 280);
      sg.addColorStop(0, `rgba(255,240,190,${dawn})`); sg.addColorStop(.16, `rgba(255,225,150,${dawn * .8})`); sg.addColorStop(1, 'rgba(255,200,120,0)'); cx.fillStyle = sg; cx.fillRect(0, 0, W, H);
      if (flash > .02) { cx.fillStyle = `rgba(215,225,255,${flash * .4})`; cx.fillRect(0, 0, W, H); cx.strokeStyle = `rgba(255,255,255,${Math.min(1, flash * 1.6)})`; cx.lineWidth = 3; cx.lineJoin = 'round'; cx.beginPath(); bolt.forEach((p, i) => i ? cx.lineTo(...p) : cx.moveTo(...p)); cx.stroke(); }
      const dt = cut ? t - cut : 1e9;
      for (const b of blds) {
        const x = b.x + mx * (b.l + 1) * 7, y = H - b.h, spread = b.x / W * 1200;
        cx.fillStyle = b.l === 0 ? (L ? mix('#8d9bbb', '#a9bdd6', dawn) : mix('#232850', '#6d6f9c', dawn)) : b.l === 1 ? (L ? mix('#5b6b90', '#7388ad', dawn) : mix('#171b3a', '#494d7c', dawn)) : (L ? mix('#37435f', '#4d5f86', dawn) : mix('#0c0f24', '#2a2d55', dawn));
        cx.fillRect(x, y, b.w, b.h + 2);
        if (b.top === 1) cx.fillRect(x + b.w * .25, y - 12, b.w * .5, 13);
        if (b.top === 2 && b.l) { cx.fillRect(x + b.w / 2 - 1, y - 26, 2.5, 27); if (Math.sin(t / 500 + b.x) > 0) { cx.fillStyle = '#ff5a52'; cx.beginPath(); cx.arc(x + b.w / 2, y - 27, 2.6, 0, 7); cx.fill(); } }
        const off = dt > 60 + spread * .3 && dt < 1300 + spread, backup = !off && dt > 1000 && dt < 2900 + spread;   // blackout sweeps across, then battery power comes back building by building
        for (const w of b.win) {
          if (!still && Math.random() < .0004) w.r = Math.random();
          w.v += ((!off && w.r < lit ? 1 : 0) - w.v) * (snap || (off ? .6 : .16));
          cx.fillStyle = w.v > .04 ? (backup ? `rgba(150,225,95,${w.v})` : `rgba(255,${b.l === 1 ? 205 : 216},${b.l === 1 ? 120 : 138},${w.v * (b.l === 1 ? .75 : .95)})`) : 'rgba(0,0,0,.16)';
          cx.fillRect(x + w.x, y + w.y, b.l === 1 ? 5 : 7, b.l === 1 ? 7 : 8);
        }
      }
    };
    const loop = t => { requestAnimationFrame(loop); if (t - last < 30) return; last = t; paint(t); };
    const now = () => { if (still) paint(0); };
    addEventListener('resize', () => { build(); now(); });
    addEventListener('pointermove', e => { mxTo = -(e.clientX / W - .5) * 2; });
    build(); if (still) paint(0); else requestAnimationFrame(loop);
    return { shake: form, ms: 1500, typed: n => { litTo = [.22, .5, .8][n]; dawnTo = 0; now(); }, fail: () => { litTo = .5; if (!still) strike(); now(); }, ok: () => { litTo = 1; dawnTo = 1; now(); } };
  };

  let fx = null;
  // Any fault while drawing must never get in the way of signing in
  const run = (name, ...a) => { try { fx?.[name]?.(...a); } catch (e) { console.error('[login look]', e); } };
  // Only "empty or not" is shown, never how long a password is
  const typed = () => { const n = (user.value ? 1 : 0) + (pass.value ? 1 : 0); body.classList.toggle('fx-ready', n === 2); run('typed', n); };
  function state(s) {
    if (!fx) return 0;
    body.classList.remove('fx-busy', 'fx-fail', 'fx-ok');
    if (s === 'idle') { typed(); return 0; }
    body.classList.add('fx-' + s);
    if (s === 'fail') { body.classList.remove('fx-ready'); fx.shake.classList.remove('fx-shake'); void fx.shake.offsetWidth; fx.shake.classList.add('fx-shake'); }
    run(s);
    return s === 'ok' && !still ? fx.ms : 0;
  }
  if (LOOK[look]) {
    try { fx = LOOK[look](); typed(); } catch (e) { console.error('[login look]', e); }
    for (const ev of ['input', 'change']) form.addEventListener(ev, e => { if (e.target.type !== 'checkbox') state('idle'); });
    setTimeout(() => { if (!/fx-(busy|fail|ok)/.test(body.className)) typed(); }, 600);   // saved passwords are filled in late
  }
  return { state };
})();
