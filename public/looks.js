// Animated logos and the battery loader, shared by the login page and the app
'use strict';
const Looks = (() => {
  const O = '<rect class="o" pathLength="1" x="2.5" y="6.5" width="15" height="9.5" rx="2" stroke-width="1.5"/>';
  const N = '<rect x="18.4" y="9.8" width="1.6" height="3" rx=".8" fill="currentColor" stroke="none"/>';
  const Z = '<path class="z" pathLength="1" d="M10.8 8.3 8.6 11.6h2.8l-2.2 3" stroke-width="1.3"/>';
  const beat = c => `<path class="${c}" pathLength="1" stroke-width="1.3" d="M4 11.3h3l1.3-2.6 2 5 1.6-3.4.8 1h3.3"/>`;
  const MOUTH = { good: 'M8.4 13q1.6 1.4 3.2 0', warn: 'M8.6 13.4h2.8', crit: 'M8.4 13.9q1.6-1.5 3.2 0' };
  let n = 0, health = null;
  const ART = {
    classic: () => '<rect x="3" y="7" width="14" height="9" rx="2" stroke-width="1.5"/><rect x="17" y="10" width="2" height="3" rx="1" fill="currentColor" stroke="none"/><path d="M10 10L9 12H11L10 14" stroke-width="1.3"/>',
    charge: () => '<rect class="f" x="4" y="8" width="12" height="6.5" rx=".9"/>' + O + N + Z,
    spark: () => O + N + Z + '<path class="sp" stroke-width="1" d="M10 3.6V1.8M4.4 4.6 3.2 3.2M15.6 4.6l1.2-1.4M10 18.8v1.8M4.4 18l-1.2 1.4M15.6 18l1.2 1.4"/>',
    heartbeat: () => O + N + beat('h0') + beat('h'),
    level: () => { const id = 'lkc' + (++n); return `<clipPath id="${id}"><rect x="3.4" y="7.4" width="13.2" height="7.7" rx="1.2"/></clipPath><g clip-path="url(#${id})"><g class="lv"><path class="w" d="M2 8.6q2-1.3 4 0t4 0 4 0 4 0 4 0 4 0V24H2z"/></g></g>` + O + N; },
    buddy: () => '<g class="bod">' + O + N + `<ellipse class="e" cx="7.4" cy="10.4" rx=".85" ry="1.15"/><ellipse class="e" cx="12.6" cy="10.4" rx=".85" ry="1.15"/><path class="m" stroke-width="1.1" d="${MOUTH.good}"/></g>`,
  };
  const svg = (name, size) => `<svg class="lk lk-${name}" width="${size}" height="${size}" viewBox="0 0 22 22" aria-hidden="true">${(ART[name] || ART.classic)()}</svg>`;

  // Level and Buddy follow the share of healthy devices: 90% or more is good, below 70% is critical
  function paintHealth(root) {
    if (health === null) return;
    const k = health >= .9 ? 'good' : health >= .7 ? 'warn' : 'crit';
    root.querySelectorAll('.lk-level,.lk-buddy').forEach(s => {
      s.classList.toggle('warn', k === 'warn'); s.classList.toggle('crit', k === 'crit');
      const lv = s.querySelector('.lv'), m = s.querySelector('.m');
      if (lv) lv.style.transform = `translateY(${((1 - health) * 5.6).toFixed(2)}px)`;
      if (m) m.setAttribute('d', MOUTH[k]);
    });
  }
  const setHealth = h => { health = h; paintHealth(document); };
  function put(el, name, size) {
    const draw = () => { el.innerHTML = svg(name, size); paintHealth(el); };
    draw();
    el.onmouseenter = name === 'charge' || name === 'spark' ? draw : null;   // these play once: hover to see them again
  }
  const loading = () => !(document.body.dataset.fx || '').split(' ').includes('loader') ? 'Loading…'
    : `<span class="lk-load"><svg width="48" height="30" viewBox="0 0 64 40" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><rect x="2" y="4" width="54" height="32" rx="7"/><rect x="59" y="14" width="4" height="12" rx="2" fill="currentColor" stroke="none"/><g fill="#5f9e2a" stroke="none">${[8, 19, 30, 41].map((x, i) => `<rect class="q" x="${x}" y="10" width="9" height="20" rx="2" style="animation-delay:${i * .18}s"/>`).join('')}</g></svg>Loading…</span>`;
  return { svg, put, setHealth, loading };
})();
