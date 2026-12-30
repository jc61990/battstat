// Fleet battery (Overview dashboard + System page) and the System page Overview tab: version strip, vitals, server details, change log.
'use strict';
const sxTip = document.createElement('div');
sxTip.className = 'sx-tip';
document.body.appendChild(sxTip);
function sxShowTip(html, x, y) {
  sxTip.innerHTML = html; sxTip.style.display = 'block';
  const w = sxTip.offsetWidth, h = sxTip.offsetHeight;
  sxTip.style.left = Math.max(4, Math.min(innerWidth - w - 8, x + 14)) + 'px';
  sxTip.style.top = (y - h - 12 < 4 ? y + 18 : y - h - 12) + 'px';
}
const sxHideTip = () => { sxTip.style.display = 'none'; document.querySelectorAll('.sx-plot .cur').forEach(c => { c.style.display = 'none'; }); };
const sxTone = (p) => p >= 90 ? 'var(--crit)' : p >= 70 ? 'var(--warn)' : 'var(--ok)';
const SX_KINDS = [['green', 'Good', 'var(--ok)'], ['yellow', 'Warning', 'var(--warn)'], ['red', 'Critical', 'var(--crit)'], ['nosnmp', 'SNMP not responding'], ['off', 'Offline'], ['acked', 'Acknowledged', 'var(--ack)'], ['maint', 'Maintenance']];

function sxKind(d) {
  const p = state.polls[d.id], s = battStatus(p, d);
  return s === 'unreachable' ? (snmpOff(p) ? 'nosnmp' : 'off') : s;
}
const sxCell = (k) => `class="sx-cell ${k}" style="--c:${(SX_KINDS.find(x => x[0] === k) || [])[2] || 'none'}"`;

function sxHero() {
  if (!state.devices.length) return '<div class="sx-hero"><h2>No devices yet</h2><p>Add a device and it appears here as a battery cell.</p></div>';
  const order = SX_KINDS.map(k => k[0]);
  const list = state.devices.map(d => ({ d, k: sxKind(d) })).sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k));
  const n = (k) => list.filter(x => x.k === k).length;
  const silent = state.devices.filter(d => !state.polls[d.id]?.reachable).length, total = list.length;
  return `<div class="sx-hero">
    <h2>${silent ? `${total - silent} of ${total} UPS devices are reporting in` : `All ${total} UPS devices are reporting in`}</h2>
    <p>Each cell is one device. Click a cell to open it and its site.</p>
    <div class="sx-batt sx-live"><div class="sx-case" style="--rows:${total <= 12 ? 1 : total <= 24 ? 2 : total <= 45 ? 3 : 5};--mrows:${Math.min(8, Math.ceil(total / 12))}" role="group" aria-label="Devices by battery status">${list.map(x =>
      `<button tabindex="-1" ${sxCell(x.k)} data-dev="${+x.d.id}" aria-label="${esc(x.d.name)}"></button>`).join('')}</div><div class="sx-nub"></div></div>
    <div class="sx-key">${SX_KINDS.filter(k => n(k[0])).map(k => `<span><i ${sxCell(k[0])}></i><b>${n(k[0])}</b> ${k[1]}</span>`).join('')}</div></div>`;
}

function sxVersion(v) {
  if (!v) return '<div class="sx-ver"><span>Checking the repository for updates…</span></div>';
  const upd = v.status === 'update' || v.status === 'newer-commits';
  const cls = upd ? 'update' : v.status === 'current' ? 'current' : v.status === 'error' ? 'error' : '';
  const title = v.status === 'update' ? `Version ${esc(v.latest_version)} is available` : v.status === 'current' ? `Version ${esc(v.current_version)} is up to date` : `Version ${esc(v.current_version)}`;
  return `<div class="sx-ver ${cls}"><strong>${title}</strong><span>${v.status === 'current' ? '' : esc(v.message) + ' '}Checked ${fmtTs(v.checked_at)}</span>
    <button class="sm" onclick="recheckVersion()">Check now</button>${upd ? '<code>cd ~/battstat &amp;&amp; git pull &amp;&amp; sudo bash upgrade.sh</code>' : ''}</div>`;
}

const sxNice = (m, min) => [1, 2, 5, 10, 20, 25, 50, 75, 100, 200, 500].find(x => x >= Math.max(m, min)) || Math.ceil(m);
function sxPlot(hist, key, unit, min) {
  const pts = hist.filter(p => p[key] !== null && p[key] !== undefined);
  if (pts.length < 2) return '<div class="sx-plot"><div class="sx-wait">The graph starts within a minute.</div></div><div class="sx-span"><span>&nbsp;</span></div>';
  const max = sxNice(Math.max(...pts.map(p => p[key])), min), t0 = pts[0].t, dt = (pts[pts.length - 1].t - t0) || 1;
  const xy = pts.map(p => `${((p.t - t0) / dt * 100).toFixed(2)},${(100 - p[key] / max * 100).toFixed(2)}`);
  return `<div class="sx-plot sx-live" data-key="${key}" data-unit="${unit}"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polygon points="0,100 ${xy.join(' ')} 100,100" fill="var(--line)" opacity=".14"/>
      <polyline points="${xy.join(' ')}" fill="none" stroke="var(--line)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
      <span class="max">${max}${unit}</span><div class="cur"></div></div>
    <div class="sx-span"><span>${dt >= 3600 ? `${(dt / 3600).toFixed(1)} h ago` : `${Math.max(1, Math.round(dt / 60))} min ago`}</span><span>now</span></div>`;
}
const sxVital = (name, big, unit, sub, plot) => `<div class="sx-vital"><h3>${name}</h3><div class="big">${big}<small>${unit}</small></div><div class="sub">${sub}</div>${plot}</div>`;

function renderSystem() {
  const el = document.getElementById('sys-body'), i = _sys.info;
  if (!el || !i) return;
  const h = i.host, m = i.memory, a = i.app, d = i.database, c = d.counts || {}, log = _sys.log, hist = i.history || [];
  const memPct = m.total ? m.used / m.total * 100 : 0;
  const swap = m.swap_total ? m.swap_total - m.swap_free : 0;

  const vitals = [
    sxVital('CPU', i.cpu.percent ?? '—', '%', `${i.cpu.cores} cores`, sxPlot(hist, 'cpu', '%', 10)),
    sxVital('Load', i.cpu.load[0], '', `${i.cpu.load[1]} over 5 min, ${i.cpu.load[2]} over 15 min`, sxPlot(hist, 'load', '', 1)),
    sxVital('Memory', memPct.toFixed(0), '%', `${fmtBytes(m.used)} of ${fmtBytes(m.total)}${swap ? `, ${fmtBytes(swap)} swapped` : ''}`, sxPlot(hist, 'mem', '%', 10)),
    ...i.disks.map(k => {
      const p = k.total ? k.used / k.total * 100 : 0;
      return sxVital(i.disks.length > 1 ? `Disk, ${esc(k.path)}` : 'Disk', p.toFixed(0), '%', `${fmtBytes(k.free)} free of ${fmtBytes(k.total)}`,
        `<div class="sx-tank" role="img" aria-label="${p.toFixed(0)}% full"><i style="width:${p.toFixed(1)}%;--c:${sxTone(p)}"></i></div><div class="sx-span"><span>0</span><span>${fmtBytes(k.total)}</span></div>`);
    }),
  ].join('');

  const freeB = d.free_bytes || 0, usedB = Math.max(0, d.size - freeB);
  const dbHtml = `<div class="sx-dbbar"><i style="flex:${usedB || 1};background:var(--line)"></i>${freeB ? `<i style="flex:${freeB};background:var(--border2)"></i>` : ''}</div>
    <div class="sx-dbnote"><span>${fmtBytes(usedB)} in use, ${fmtBytes(freeB)} reclaimable</span>${d.size && freeB / d.size > .1 ? '<button class="sm" onclick="sysTab(\'database\')">Compact</button>' : ''}</div>`
    + sysRow('Poll results', (c.poll_results ?? 0).toLocaleString())
    + sysRow('Oldest poll', d.oldest_poll ? new Date(d.oldest_poll * 1000).toLocaleDateString() : '—')
    + sysRow('Devices', `${c.devices ?? '—'} at ${c.sites ?? '—'} sites`)
    + sysRow('Audit entries', (c.audit_log ?? 0).toLocaleString()) + sysRow('Alerts sent', (c.alert_history ?? 0).toLocaleString())
    + sysRow('Users', `${c.local_users ?? '—'} local, ${c.ldap_users ?? '—'} LDAP`) + sysRow('Active sessions', c.active_sessions ?? '—')
    + sysRow('Engine', `SQLite ${esc(d.sqlite_version || '—')}, schema ${esc(d.schema_version ?? '—')}`)
    + sysRow('File', `<span class="mono">${esc(d.path)}</span>`);
  const appHtml = sysRow('Running for', fmtDur(a.process_uptime_s))
    + sysRow('Last poll', d.last_poll ? new Date(d.last_poll * 1000).toLocaleTimeString() : '—')
    + sysRow('SNMP poll', a.poll_interval_s ? `every ${a.poll_interval_s} s` : '—')
    + sysRow('Ping', Number(a.ping_interval_min) > 0 ? `every ${esc(a.ping_interval_min)} min` : 'disabled')
    + sysRow('Open browsers', a.ws_clients ?? '—') + sysRow('App memory', fmtBytes(a.rss)) + sysRow('Node.js', esc(a.node))
    + sysRow('Process', `${esc(a.user)}, pid ${a.pid}`) + sysRow('Listening on', esc(a.listen)) + sysRow('Commit', `<span class="mono">${esc(a.commit || '—')}</span>`)
    + sysRow('Missing tools', ['ping', 'git', 'sqlite3_cli'].filter(k => !i.deps[k]).map(k => k === 'sqlite3_cli' ? 'sqlite3' : k).join(', ') || 'none');
  const hostHtml = sysRow('Hostname', esc(h.hostname)) + sysRow('Up for', fmtDur(h.uptime_s)) + sysRow('System', esc(h.os)) + sysRow('Kernel', esc(h.kernel))
    + sysRow('Processor', esc(h.cpu_model)) + sysRow('Time zone', esc(h.timezone)) + sysRow('Server time', new Date(i.time * 1000).toLocaleTimeString());

  const errs = i.errors.length ? `<div class="sx-err"><strong>${i.errors.length} error${i.errors.length > 1 ? 's' : ''} since the service started</strong>${i.errors.slice(0, 8).map(e =>
    `<div>${new Date(e.t * 1000).toLocaleTimeString()} ${esc(e.msg)}</div>`).join('')}</div>` : '';

  const bi = log && log.build;
  const hi = bi && bi.history && bi.history.length ? bi.history.slice(0, 10).map(x =>
    sysRow(new Date(x.at * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), `${x.from_version ? esc(x.from_version) + ' to ' : ''}${esc(x.to_version)}`)).join('') : '<div class="sub">No upgrades recorded yet.</div>';
  const cl = log && log.entries ? log.entries.slice(0, 15).map((e, n) =>
    `<details class="${n ? '' : 'now'}" ${n ? '' : 'open'}><summary>${esc(e.version)}${n ? '' : ' (running now)'}</summary><div>${mdLite(e.notes)}</div></details>`).join('') : '';

  const before = [...el.querySelectorAll('details')].map(x => x.open);
  el.innerHTML = sxHero() + sxVersion(_sys.ver) + errs + `<div class="sx-vitals">${vitals}</div>
    <div class="sx-facts"><section><h3>Server</h3>${hostHtml}</section><section><h3>BattStat service</h3>${appHtml}</section><section><h3>Database</h3>${dbHtml}</section></div>
    <div class="sx-log"><section><h3>What changed</h3>${cl}</section><section><h3>Upgrades on this server</h3>${hi}</section></div>`;
  el.querySelectorAll('details').forEach((x, n) => { if (n in before) x.open = before[n]; });
  sxHideTip();
}

// Overview dashboard, visible to every user (state.devices is already limited to the sites they may see)
function renderFleetBattery() {
  const el = document.getElementById('ov-battery');
  if (!el || el.querySelector('.sx-live:hover')) return;   // don't redraw under the pointer
  el.innerHTML = state.devices.length ? sxHero() : '';
}
if (state.devices.length) renderFleetBattery();

for (const id of ['sys-body', 'ov-battery']) {
  const el = document.getElementById(id);
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-dev]'); if (!b) return;
    const d = state.devices.find(x => x.id === +b.dataset.dev);
    sxHideTip();
    if (id === 'ov-battery' && d && d.site_id) navToSite(d.site_id);   // the site's device list opens behind the details
    openDrawer(+b.dataset.dev); });
  el.addEventListener('mousemove', (e) => {
    const cell = e.target.closest('[data-dev]'), plot = e.target.closest('.sx-plot[data-key]');
    if (cell) {
      const d = state.devices.find(x => x.id === +cell.dataset.dev);
      if (!d) return;
      const site = state.sites.find(s => s.id === d.site_id), msg = getAlerts(state.polls[d.id], d).map(x => esc(x.msg)).join('<br>');
      sxShowTip(`<b>${esc(d.name)}</b>${site ? esc(site.name) + '<br>' : ''}${{ maint: 'In maintenance<br>', acked: 'Acknowledged<br>' }[battStatus(state.polls[d.id], d)] || ''}${msg || 'Battery good'}`, e.clientX, e.clientY);
    } else if (plot) {
      const k = plot.dataset.key, pts = (_sys.info.history || []).filter(p => p[k] !== null && p[k] !== undefined), r = plot.getBoundingClientRect();
      if (pts.length < 2) return;
      const t0 = pts[0].t, dt = (pts[pts.length - 1].t - t0) || 1, t = t0 + (e.clientX - r.left) / r.width * dt;
      const p = pts.reduce((x, y) => Math.abs(y.t - t) < Math.abs(x.t - t) ? y : x);
      const cur = plot.querySelector('.cur'); cur.style.display = 'block'; cur.style.left = (p.t - t0) / dt * 100 + '%';
      sxShowTip(`<b>${p[k]}${plot.dataset.unit}</b>${new Date(p.t * 1000).toLocaleTimeString()}`, e.clientX, r.top);
    } else sxHideTip();
  });
  el.addEventListener('mouseleave', sxHideTip);
}
