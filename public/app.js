'use strict';

const API = '/api';
let state = {
  pings: {},
  sites: [],
  devices: [],
  polls: {},
  currentPage: 'overview',
  deviceFilter: 'all',
  deviceFilters: new Set(),
  deviceSort: { col: 'status', dir: 1 },
  editDeviceId: null,
  editSiteId: null,
  ws: null,
  wsOk: false,
  allowedSiteIds: null,  // null = unrestricted, array = limited to these site IDs
};

async function apiFetch(path, opts = {}) {
  const res = await fetch(API + path, {
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BattStat' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'Request failed');
  return json.data;
}

function toast(msg, type = 'info', duration = 3500) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  el.style.cursor = 'pointer';
  el.onclick = () => el.remove();
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), duration);
}

function nav(page, filter) {
  state.currentPage = page;
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-' + page).classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n => {
    n.classList.toggle('active', n.dataset.page === page);
  });
  if (page === 'devices' && filter) {
    state.deviceFilters = new Set([filter]);
    updateFilterButtons();
  }
  if (page === 'devices') renderDeviceTable();
  if (page === 'sites') renderSitesTable();
  if (page === 'settings') loadSnmpConfig();
  if (page === 'alerting') { loadAlertConfig(); loadSubscribers(); }
  if (page === 'alerts')   loadAlertsPage();
  if (page === 'users') { if(typeof loadAdminData==='function'){loadAdminData();loadLdapConfig();} }
  if (page === 'audit') { if(typeof loadAuditLog==='function') loadAuditLog(); }
  if (_sysTimer) { clearInterval(_sysTimer); _sysTimer = null; }
  if (page === 'system') { sysTab(_sys.tab || 'overview'); }
}

// -- System page ---------------------------------------------------------------
let _sysTimer = null;
const _sys = { info: null, ver: null, log: null, tab: 'overview' };

function fmtBytes(n) {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; n = +n;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + u[i];
}
function fmtDur(s) {
  if (s === null || s === undefined) return '—';
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m ${Math.floor(s % 60)}s`;
}
function sysBar(pct, label) {
  const p = Math.max(0, Math.min(100, pct || 0));
  const c = p >= 90 ? '#e24b4a' : p >= 70 ? '#ef9f27' : '#639922';
  return `<div style="height:8px;background:var(--bg3);border-radius:4px;overflow:hidden;margin:6px 0 4px"><div style="height:100%;width:${p}%;background:${c}"></div></div>
          <div style="font-size:11px;color:var(--text3)">${label}</div>`;
}
function sysRow(k, v) {
  return `<div style="display:flex;justify-content:space-between;gap:12px;padding:3px 0;font-size:12px"><span style="color:var(--text3)">${k}</span><span style="text-align:right;word-break:break-all">${v}</span></div>`;
}
function sysCard(title, inner, wide) {
  return `<div class="settings-card" style="${wide ? 'grid-column:1/-1' : ''}"><div class="settings-card-title">${title}</div>${inner}</div>`;
}
// Tiny markdown subset for changelog notes: "- item", `code`, **bold**
function mdLite(src) {
  const inline = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  let html = '', inList = false;
  for (const line of String(src).split('\n')) {
    const m = /^\s*[-*] (.*)$/.exec(line);
    if (m) { if (!inList) { html += '<ul style="margin:4px 0 4px 18px;padding:0">'; inList = true; } html += `<li style="margin:2px 0">${inline(m[1])}</li>`; }
    else { if (inList) { html += '</ul>'; inList = false; } if (line.trim()) html += `<p style="margin:4px 0">${inline(line)}</p>`; }
  }
  return html + (inList ? '</ul>' : '');
}

async function loadSystem(quiet) {
  try {
    _sys.info = await apiFetch('/system/info');
    if (!_sys.ver) apiFetch('/system/version').then(v => { _sys.ver = v; renderSystem(); }).catch(() => {});
    if (!_sys.log) apiFetch('/system/changelog').then(c => { _sys.log = c; renderSystem(); }).catch(() => {});
    renderSystem();
  } catch (e) { if (!quiet) toast(e.message, 'error'); }
}
async function recheckVersion() {
  try { _sys.ver = null; renderSystem(); _sys.ver = await apiFetch('/system/version?refresh=1'); renderSystem(); }
  catch (e) { toast(e.message, 'error'); }
}

function renderSystem() {
  const el = document.getElementById('sys-body'), i = _sys.info;
  if (!el || !i) return;
  const h = i.host, m = i.memory, a = i.app, d = i.database, v = _sys.ver, log = _sys.log;
  const cards = [];

  // Version / updates
  let verHtml;
  if (!v) verHtml = '<div style="font-size:12px;color:var(--text3)">Checking repository…</div>';
  else {
    const cls = { current: 'green', update: 'yellow', 'newer-commits': 'yellow', ahead: 'gray', error: 'red', unknown: 'gray', unsupported: 'gray' }[v.status] || 'gray';
    const lbl = { current: 'Up to date', update: 'Update available', 'newer-commits': 'Newer commits', ahead: 'Ahead of repo', error: 'Check failed', unknown: 'Unknown', unsupported: 'Unsupported' }[v.status] || v.status;
    verHtml = `<div style="margin-bottom:8px">${pillHtml(cls, lbl)} <span style="font-size:12px;color:var(--text2)">${esc(v.message)}</span></div>`
      + sysRow('Installed', 'v' + esc(v.current_version) + (v.current_commit ? ` <span class="mono">(${esc(v.current_commit)})</span>` : ''))
      + (v.latest_version ? sysRow('Latest in repo', 'v' + esc(v.latest_version) + ` <span class="mono">(${esc(v.latest_commit)})</span>`) : '')
      + (v.latest_subject ? sysRow('Latest commit', esc(v.latest_subject)) : '')
      + (v.repo ? sysRow('Repository', esc(v.repo)) : '')
      + sysRow('Last checked', new Date(v.checked_at * 1000).toLocaleString())
      + ((v.status === 'update' || v.status === 'newer-commits') ? `<div style="margin-top:8px;font-size:12px;color:var(--text2)">To update, on the server run:<div class="mono" style="margin-top:4px;padding:6px 8px;background:var(--bg3);border-radius:6px">cd ~/battstat &amp;&amp; git pull &amp;&amp; sudo bash upgrade.sh</div></div>` : '');
  }
  verHtml += `<div style="margin-top:10px"><button class="sm" onclick="recheckVersion()">Check now</button></div>`;
  cards.push(sysCard('Software version', verHtml));

  // Host
  cards.push(sysCard('Host', sysRow('Hostname', esc(h.hostname)) + sysRow('OS', esc(h.os)) + sysRow('Kernel', esc(h.kernel) + ' · ' + esc(h.arch))
    + sysRow('Uptime', fmtDur(h.uptime_s)) + sysRow('CPU', `${h.cores}× ${esc(h.cpu_model)}`) + sysRow('Timezone', esc(h.timezone))
    + sysRow('Server time', new Date(i.time * 1000).toLocaleString())));

  // CPU / load
  const l = i.cpu.load, perCore = i.cpu.cores ? l[0] / i.cpu.cores * 100 : 0;
  cards.push(sysCard('CPU & load',
    (i.cpu.percent !== null ? sysBar(i.cpu.percent, `CPU usage ${i.cpu.percent}%`) : '<div style="font-size:12px;color:var(--text3)">CPU usage unavailable</div>')
    + sysRow('Load average (1 / 5 / 15 min)', l.join(' / ')) + sysBar(perCore, `1-min load per core: ${(l[0] / (i.cpu.cores || 1)).toFixed(2)} (${i.cpu.cores} cores)`)));

  // Memory
  const memPct = m.total ? m.used / m.total * 100 : 0;
  cards.push(sysCard('Memory', sysBar(memPct, `${fmtBytes(m.used)} used of ${fmtBytes(m.total)} (${memPct.toFixed(0)}%)`)
    + sysRow('Available', fmtBytes(m.available))
    + (m.swap_total ? sysRow('Swap used', `${fmtBytes(m.swap_total - m.swap_free)} of ${fmtBytes(m.swap_total)}`) : sysRow('Swap', 'none'))
    + sysRow('BattStat process', `${fmtBytes(a.rss)} RSS · ${fmtBytes(a.heap_used)} heap`)));

  // Disks
  cards.push(sysCard('Disk usage', i.disks.length ? i.disks.map(k => {
    const pct = k.total ? k.used / k.total * 100 : 0;
    return `<div style="margin-bottom:8px"><div style="font-size:12px">${esc(k.label)} <span class="mono" style="color:var(--text3)">${esc(k.path)}</span></div>${sysBar(pct, `${fmtBytes(k.used)} used of ${fmtBytes(k.total)} · ${fmtBytes(k.free)} free (${pct.toFixed(0)}%)`)}</div>`;
  }).join('') : '<div style="font-size:12px;color:var(--text3)">Disk information unavailable</div>'));

  // Database
  const c = d.counts || {};
  cards.push(sysCard('Database', sysRow('File', `<span class="mono">${esc(d.path)}</span>`) + sysRow('Size', fmtBytes(d.size) + (d.wal_size ? ` (+ ${fmtBytes(d.wal_size)} WAL)` : ''))
    + sysRow('Reclaimable', fmtBytes(d.free_bytes)) + sysRow('SQLite', esc(d.sqlite_version || '—') + ' · ' + esc(d.journal_mode || '')) + sysRow('Schema (migration)', esc(d.schema_version ?? '—'))
    + sysRow('Devices / sites', `${c.devices ?? '—'} / ${c.sites ?? '—'}`) + sysRow('Poll results', (c.poll_results ?? 0).toLocaleString())
    + sysRow('Oldest poll record', d.oldest_poll ? new Date(d.oldest_poll * 1000).toLocaleString() : '—')
    + sysRow('Audit log / alert history', `${(c.audit_log ?? 0).toLocaleString()} / ${(c.alert_history ?? 0).toLocaleString()}`)
    + sysRow('Local / LDAP users', `${c.local_users ?? '—'} / ${c.ldap_users ?? '—'}`) + sysRow('Active sessions', c.active_sessions ?? '—')));

  // Application
  cards.push(sysCard('Application', sysRow('Version', 'v' + esc(a.version) + (a.commit ? ` <span class="mono">(${esc(a.commit)})</span>` : ''))
    + sysRow('Last updated', a.updated_at ? new Date(a.updated_at * 1000).toLocaleString() : '—')
    + sysRow('Node.js', esc(a.node)) + sysRow('Process', `pid ${a.pid} · ${esc(a.user)} · up ${fmtDur(a.process_uptime_s)}`)
    + sysRow('Listening', esc(a.listen) + (a.https ? ' · HTTPS cookies' : ''))
    + sysRow('SNMP poll interval', a.poll_interval_s ? a.poll_interval_s + ' s' : '—')
    + sysRow('Last poll', d.last_poll ? new Date(d.last_poll * 1000).toLocaleString() : '—')
    + sysRow('Devices answering SNMP', `${d.devices_reachable ?? '—'} of ${c.devices ?? '—'}`)
    + sysRow('Ping interval', Number(a.ping_interval_min) > 0 ? a.ping_interval_min + ' min' : 'disabled')
    + sysRow('Live browser connections', a.ws_clients ?? '—')
    + sysRow('Tools on server', ['ping', 'git', 'sqlite3_cli'].map(k => `${k === 'sqlite3_cli' ? 'sqlite3' : k} ${i.deps[k] ? '✓' : '✗'}`).join(' · '))));

  // Backups
  let bk;
  if (i.backups === null) bk = '<div style="font-size:12px;color:var(--text3)">Backup folder is not readable by the BattStat service (this is normal). On the server: <span class="mono">sudo ls -l /var/backups/battstat</span></div>';
  else if (!i.backups.length) bk = '<div style="font-size:12px;color:var(--text3)">No backups found</div>';
  else bk = i.backups.map(b => sysRow(`<span class="mono">${esc(b.name)}</span>`, `${fmtBytes(b.size)}${b.version ? ' · ' + esc(b.version) : ''}`)).join('');
  cards.push(sysCard('Database backups (pre-upgrade)', bk));

  // Recent errors
  cards.push(sysCard('Recent errors since service start', i.errors.length
    ? i.errors.map(e => `<div style="font-size:11px;padding:3px 0;border-bottom:0.5px solid var(--border)"><span class="mono" style="color:var(--text3)">${new Date(e.t * 1000).toLocaleTimeString()}</span> ${esc(e.msg)}</div>`).join('')
    : '<div style="font-size:12px;color:var(--text3)">None 🎉</div>', false));

  // Upgrade history + changelog
  const bi = log && log.build;
  if (bi && bi.history && bi.history.length) {
    cards.push(sysCard('Update history', bi.history.slice(0, 10).map(x =>
      sysRow(new Date(x.at * 1000).toLocaleString(), `${x.from_version ? 'v' + esc(x.from_version) + ' → ' : ''}v${esc(x.to_version)} <span class="mono">${esc(x.commit || '')}</span>`)).join('')));
  }
  if (log && log.entries && log.entries.length) {
    cards.push(sysCard('Change log', log.entries.slice(0, 15).map((e, n) =>
      `<details ${n === 0 ? 'open' : ''} style="margin-bottom:6px"><summary style="cursor:pointer;font-weight:600;font-size:13px">v${esc(e.version)}${n === 0 ? ' <span style="font-weight:400;color:var(--text3)">(running)</span>' : ''}</summary><div style="font-size:12px;color:var(--text2)">${mdLite(e.notes)}</div></details>`).join(''), true));
  }

  // keep open <details> in the change log across the 10 s refresh
  const open = new Set([...el.querySelectorAll('details')].map((x, n) => x.open ? n : -1).filter(n => n >= 0));
  el.innerHTML = cards.join('');
  if (el.querySelectorAll('details').length && open.size) el.querySelectorAll('details').forEach((x, n) => { x.open = open.has(n); });
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d)) return null;
  return Math.round((d - Date.now()) / 86400000);
}

function fmtDate(str) {
  if (!str) return '—';
  const d = new Date(str);
  if (isNaN(d)) return str;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function fmtTs(unix) {
  if (!unix) return '—';
  const d = new Date(unix * 1000);
  const now = Date.now();
  const diff = Math.round((now - d) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return d.toLocaleDateString();
}

function battStatus(poll, device) {
  if (!poll || !poll.reachable) return 'unreachable';
  const alerts = getAlerts(poll, device);
  const crit = alerts.filter(a => a.level === 'red');
  if (crit.length) return 'red';
  const warn = alerts.filter(a => a.level === 'yellow');
  if (warn.length) return 'yellow';
  return 'green';
}

function getAlerts(poll, device) {
  const alerts = [];
  if (!poll || !poll.reachable) {
    alerts.push({ level: 'red', msg: snmpOff(poll) ? 'SNMP not responding (device is up)' : 'Device unreachable' });
    return alerts;
  }
  if (poll.batt_capacity !== null && poll.batt_capacity <= 20)
    alerts.push({ level: 'red', msg: `Battery critical — ${poll.batt_capacity}% charge` });
  else if (poll.batt_capacity !== null && poll.batt_capacity <= 40)
    alerts.push({ level: 'yellow', msg: `Battery low — ${poll.batt_capacity}% charge` });

  if (poll.batt_status && poll.batt_status.toLowerCase().includes('low'))
    alerts.push({ level: 'red', msg: `UPS reports battery low` });
  if (poll.batt_status && poll.batt_status.toLowerCase().includes('fault'))
    alerts.push({ level: 'red', msg: `Battery fault condition` });
  if (poll.batt_status && poll.batt_status.toLowerCase().includes('deplet'))
    alerts.push({ level: 'red', msg: `Battery depleted` });

  if (poll.batt_temperature !== null) {
    if (poll.batt_temperature >= 45)
      alerts.push({ level: 'red', msg: `Critical temperature — ${poll.batt_temperature}°C` });
    else if (poll.batt_temperature >= 40)
      alerts.push({ level: 'yellow', msg: `High temperature — ${poll.batt_temperature}°C` });
  }

  if (poll.batt_run_time !== null && poll.batt_run_time <= 10)
    alerts.push({ level: 'red', msg: `Runtime critical — ${poll.batt_run_time} min` });
  else if (poll.batt_run_time !== null && poll.batt_run_time <= 20)
    alerts.push({ level: 'yellow', msg: `Runtime low — ${poll.batt_run_time} min` });

  const rdt = battReplaceDate(device.battery_installed);
  const days = daysUntil(rdt ? ymd(rdt) : null);
  if (days !== null && days < 0)
    alerts.push({ level: 'red', msg: `Battery replacement overdue (${Math.abs(days)}d)` });
  else if (days !== null && days < battWarnDays())
    alerts.push({ level: 'yellow', msg: `Battery replacement due in ${days}d` });

  if (poll.batt_replace_date) {
    const rd = daysUntil(poll.batt_replace_date);
    if (rd !== null && rd < 0)
      alerts.push({ level: 'red', msg: `UPS reports battery past replace date` });
    else if (rd !== null && rd < battWarnDays())
      alerts.push({ level: 'yellow', msg: `UPS recommends battery replacement in ${rd}d` });
  }

  return alerts;
}

// Battery lifecycle settings (Alerting page): expected life in years, warning window in days
function battLifeYears() { return state.battLife || 4; }
function battWarnDays()  { return state.battWarn || 60; }
function battReplaceDate(installedStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(installedStr || '');
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  d.setMonth(d.getMonth() + Math.round(battLifeYears() * 12));
  return d;
}
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

function battLifePercent(device) {
  if (!device.battery_installed) return null;
  const installed = new Date(device.battery_installed);
  const lifeMs = battLifeYears() * 365.25 * 86400000;
  const elapsed = Date.now() - installed.getTime();
  const pct = Math.max(0, Math.min(100, 100 - (elapsed / lifeMs) * 100));
  return Math.round(pct);
}

function battLifeBarHtml(device, poll) {
  const pct = battLifePercent(device);
  if (pct === null) return '<span class="mono">—</span>';

  let color, level;
  if (pct > 50) { color = '#639922'; level = 'green'; }
  else if (pct > 20) { color = '#ef9f27'; level = 'yellow'; }
  else { color = '#e24b4a'; level = 'red'; }

  const segs = 5;
  const filled = Math.round((pct / 100) * segs);
  let segHtml = '';
  for (let i = 0; i < segs; i++) {
    const active = i < filled;
    const c = active ? color : 'var(--bg3)';
    segHtml += `<div class="batt-life-seg" style="flex:1;background:${c}"></div>`;
    if (i < segs - 1) segHtml += `<div class="batt-notch"></div>`;
  }
  return `
    <div style="display:flex;flex-direction:column;gap:2px;min-width:90px">
      <div class="batt-life-bar">${segHtml}</div>
      <div style="font-size:10px;color:var(--text3);text-align:center">${pct}% life remaining</div>
    </div>`;
}

function chargeBarHtml(pct) {
  if (pct === null || pct === undefined) return '<span class="mono">—</span>';
  let color;
  if (pct > 50) color = '#639922';
  else if (pct > 25) color = '#ef9f27';
  else color = '#e24b4a';
  return `<div class="batt-bar-wrap">
    <div class="batt-bar-outer">
      <div class="batt-bar-inner" style="width:${pct}%;background:${color}"></div>
    </div>
    <span class="batt-pct" style="color:${color}">${pct}%</span>
  </div>`;
}

function pillHtml(cls, text) {
  return `<span class="pill pill-${cls}">${text}</span>`;
}

// ICMP ping status (state.pings[device_id] = {ok, rtt_ms, checked_at})
function pingPill(deviceId) {
  const r = state.pings && state.pings[deviceId];
  if (!r || r.ok === null || r.ok === undefined) return pillHtml('gray', '—');
  const age = Math.floor(Date.now() / 1000) - r.checked_at;
  const mins = Math.max(0, Math.round(age / 60));
  const when = mins < 1 ? 'just now' : mins < 90 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  if (age > 3600) return `<span class="pill pill-gray" title="Last ping ${when}">?</span>`;
  const title = `Last ping ${when}` + (r.ok && r.rtt_ms != null ? `, ${r.rtt_ms} ms` : '');
  return r.ok ? `<span class="pill pill-green" title="${title}">OK</span>` : `<span class="pill pill-red" title="${title}">Fail</span>`;
}

async function pingDevice(id) {
  const btn = document.getElementById('dr-ping-btn'), out = document.getElementById('dr-ping-res');
  if (btn) { btn.disabled = true; btn.textContent = 'Pinging…'; }
  if (out) out.textContent = '';
  try {
    const r = await apiFetch(`/devices/${id}/ping`, { method: 'POST', body: {} });
    if (r.state === 'unavailable') throw new Error('Ping is not available on the server');
    state.pings[id] = { device_id: id, ok: r.state === 'alive' ? 1 : 0, rtt_ms: r.avg_ms, checked_at: Math.floor(Date.now() / 1000) };
    if (out) {
      out.style.color = r.state === 'alive' ? 'var(--green-text)' : 'var(--red-text)';
      out.textContent = r.state === 'alive' ? `${r.received}/${r.sent} replies` + (r.avg_ms != null ? `, avg ${r.avg_ms} ms` : '') : 'No reply';
    }
    renderAll();
  } catch (e) {
    if (out) { out.style.color = 'var(--red-text)'; out.textContent = e.message; }
  } finally {
    const b = document.getElementById('dr-ping-btn');
    if (b) { b.disabled = false; b.textContent = 'Ping'; }
  }
}

function snmpOff(p) { return !!(p && p.raw_error && p.raw_error.startsWith('SNMP not responding (device is up')); }

function statusPill(status, poll) {
  if (status === 'unreachable' && snmpOff(poll)) return pillHtml('yellow', 'No SNMP');
  const map = { green: ['green', 'Good'], yellow: ['yellow', 'Warn'], red: ['red', 'Crit'], unreachable: ['gray', 'Offline'] };
  const [cls, lbl] = map[status] || ['gray', status];
  return pillHtml(cls, lbl);
}

function tempPill(t) {
  if (t === null || t === undefined) return '<span class="mono">—</span>';
  const cls = t >= 45 ? 'red' : t >= 40 ? 'yellow' : 'green';
  return pillHtml(cls, `${t}°C`);
}

// Date-only strings (YYYY-MM-DD) shown as-is in local time (new Date(str) would shift a day in US zones)
function fmtInstalled(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str || '');
  if (!m) return '<span class="mono">—</span>';
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return `<span class="mono">${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>`;
}

function replacePill(device) {
  const installed = device.battery_installed;
  if (!installed) return '<span class="mono">—</span>';
  const replaceDate = battReplaceDate(installed);
  if (!replaceDate) return '<span class="mono">—</span>';
  const days = daysUntil(ymd(replaceDate));
  if (days === null) return '<span class="mono">—</span>';
  const cls = days < 0 ? 'red' : days < battWarnDays() ? 'yellow' : 'green';
  const lbl = days < 0 ? `Overdue ${Math.abs(days)}d` : days < 365 ? `${days}d` : fmtDate(replaceDate);
  return pillHtml(cls, lbl);
}

async function loadAll() {
  try {
    apiFetch('/ping/latest').then(rows => { state.pings = {}; for (const r of rows) state.pings[r.device_id] = r; renderAll(); }).catch(() => {});
    apiFetch('/settings/battery').then(b => { state.battLife = b.life_years; state.battWarn = b.warn_days; renderAll(); }).catch(() => {});
    const [sites, devices, polls, me] = await Promise.all([
      apiFetch('/sites'),
      apiFetch('/devices'),
      apiFetch('/poll/latest'),
      apiFetch('/auth/me'),
    ]);
    state.sites   = sites;
    state.devices = devices;
    state.polls   = {};
    for (const p of polls) state.polls[p.device_id] = p;
    state.allowedSiteIds = me.allowed_site_ids || null;
    renderAll();
  } catch (e) {
    toast('Failed to load data: ' + e.message, 'error');
  }
}

function renderAll() {
  renderOverview();
  renderNavSiteList();
  if (state.currentPage === 'devices') renderDeviceTable();
  if (state.currentPage === 'sites')   renderSitesTable();
  if (state.currentPage === 'alerts')  loadAlertsPage();
  updateNavBadges();
}

function renderNavSiteList() {
  const container = document.getElementById('nav-site-list');
  if (!container) return;
  if (!state.sites.length) { container.innerHTML = ''; return; }
  container.innerHTML = state.sites.map(site => {
    const devs = state.devices.filter(d => d.site_id === site.id);
    let dotColor = '#639922';
    let redCount = 0, yellowCount = 0;
    for (const d of devs) {
      const s = battStatus(state.polls[d.id], d);
      if (s === 'red')    { dotColor = '#e24b4a'; redCount++; }
      else if (s === 'yellow') { if (dotColor !== '#e24b4a') dotColor = '#ef9f27'; yellowCount++; }
      else if (s === 'unreachable') { if (dotColor !== '#e24b4a') dotColor = '#ef9f27'; yellowCount++; }
    }
    const badgeCount = redCount + yellowCount;
    const badgeBg = redCount > 0 ? 'var(--red-bg)' : 'var(--yellow-bg)';
    const badgeColor = redCount > 0 ? 'var(--red-text)' : 'var(--yellow-text)';
    const isActive = state.currentPage === 'devices' &&
      document.getElementById('site-filter')?.value === String(site.id);
    return `<div class="nav-site-item${isActive ? ' active' : ''}" onclick="navToSite(${site.id})">
      <span class="nav-site-dot" style="background:${dotColor}"></span>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis">${esc(site.name)}</span>
      ${badgeCount > 0 ? `<span style="font-size:10px;font-weight:600;padding:1px 5px;border-radius:8px;background:${badgeBg};color:${badgeColor};flex-shrink:0">${badgeCount}</span>` : ''}
    </div>`;
  }).join('');
}

function navToSite(siteId) {
  nav('devices');
  const siteFilter = document.getElementById('site-filter');
  if (siteFilter) {
    siteFilter.value = siteId;
    state.deviceFilters = new Set();
    updateFilterButtons();
    renderDeviceTable();
  }
  // Update site sub-nav active state
  document.querySelectorAll('.nav-site-item').forEach(el => {
    el.classList.toggle('active', el.onclick?.toString().includes(siteId));
  });
}

function loadAlertsPage() {
  const body = document.getElementById('alerts-body');
  const sub  = document.getElementById('alerts-sub');
  if (!body) return;

  const alerting = [];
  for (const d of state.devices) {
    const p = state.polls[d.id];
    const s = battStatus(p, d);
    if (s === 'red' || s === 'yellow' || s === 'unreachable') {
      const site = state.sites.find(x => x.id === d.site_id);
      alerting.push({ device: d, poll: p, status: s, site });
    }
  }

  const order = { red: 0, yellow: 1, unreachable: 2 };
  alerting.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));

  if (sub) sub.textContent = alerting.length
    ? `${alerting.length} device${alerting.length !== 1 ? 's' : ''} need attention`
    : 'No active alerts';

  if (!alerting.length) {
    body.innerHTML = `<div style="padding:40px 0;text-align:center;color:var(--text3)">
      <div style="font-size:32px;margin-bottom:8px">✓</div>
      <div style="font-size:14px">All devices healthy</div>
    </div>`;
    return;
  }

  const statusDot = { red: '🔴', yellow: '🟡', unreachable: '⚫' };
  const statusLabel = { red: 'Critical', yellow: 'Warning', unreachable: 'Offline' };
  const statusColor = { red: 'var(--red-text)', yellow: 'var(--yellow-text)', unreachable: 'var(--text2)' };

  body.innerHTML = alerting.map(({ device: d, poll: p, status: s, site }) => {
    const reasons = getAlertReasons(p, d, s);

    // Metric pills: only show values that are relevant
    const pills = [];
    if (p?.batt_capacity   !== null && p?.batt_capacity   !== undefined) pills.push(`🔋 ${p.batt_capacity}%`);
    if (p?.batt_run_time   !== null && p?.batt_run_time   !== undefined) pills.push(`⏱ ${p.batt_run_time}m`);
    if (p?.batt_temperature!== null && p?.batt_temperature!== undefined) pills.push(`🌡 ${p.batt_temperature}°C`);
    if (p?.output_load     !== null && p?.output_load     !== undefined) pills.push(`📊 ${p.output_load}%`);

    const pillHtmlStr = pills.map(t =>
      `<span style="font-size:11px;background:var(--bg);border:0.5px solid var(--border);border-radius:4px;padding:1px 5px;color:var(--text2)">${t}</span>`
    ).join('');

    const partBadge = d.part_number
      ? `<span style="font-size:11px;font-family:monospace;color:var(--text3);background:var(--bg3);border-radius:3px;padding:1px 5px">${esc(d.part_number)}</span>`
      : '';

    return `<div class="alert-item ${s}" onclick="openDrawer(${d.id})" style="cursor:pointer;padding:8px 12px;gap:0;flex-direction:column">
      <!-- Row 1: name + status + site + right meta -->
      <div style="display:flex;align-items:center;gap:6px;width:100%">
        <span style="font-size:12px;line-height:1">${statusDot[s]}</span>
        <span style="font-weight:600;font-size:13px;flex-shrink:0">${esc(d.name)}</span>
        <span style="font-size:10px;font-weight:600;color:${statusColor[s]};text-transform:uppercase;letter-spacing:.04em">${statusLabel[s]}</span>
        ${site ? `<span style="font-size:11px;color:var(--text3);background:var(--bg3);border-radius:3px;padding:1px 5px">${esc(site.name)}</span>` : ''}
        <span style="flex:1"></span>
        ${d.floor ? `<span style="font-size:11px;color:var(--text3)">${esc(d.floor)}</span>` : ''}
        <span style="font-size:11px;font-family:monospace;color:var(--text3)">${esc(d.ip)}</span>
        <span style="font-size:10px;color:var(--text3)">${fmtTs(p?.polled_at)}</span>
      </div>
      <!-- Row 2: model + part + metrics -->
      <div style="display:flex;align-items:center;gap:6px;margin-top:4px;flex-wrap:wrap">
        <span style="font-size:11px;color:var(--text2)">${esc(p?.model_snmp || d.model || '—')}</span>
        ${partBadge}
        ${pillHtmlStr}
      </div>
      <!-- Row 3: reasons -->
      ${reasons.length ? `<div style="margin-top:3px;font-size:11px;color:var(--text2)">${reasons.join(' · ')}</div>` : ''}
    </div>`;
  }).join('');
}

function getAlertReasons(p, d, s) {
  if (s === 'unreachable') return [snmpOff(p) ? 'Device is up but SNMP is not responding (disabled or blocked?)' : 'Device not responding'];
  const reasons = [];
  if (!p) return reasons;
  if (p.batt_capacity !== null && p.batt_capacity < 40)
    reasons.push(`Battery ${p.batt_capacity}% charge`);
  if (p.batt_run_time !== null && p.batt_run_time < 20)
    reasons.push(`${p.batt_run_time} min runtime`);
  if (p.batt_temperature !== null && p.batt_temperature >= 40)
    reasons.push(`${p.batt_temperature}°C temperature`);
  if (p.batt_replace_date) {
    const dd = new Date(p.batt_replace_date);
    if (!isNaN(dd)) {
      const days = Math.round((dd - new Date()) / 86400000);
      if (days < 0) reasons.push(`Replace date overdue by ${Math.abs(days)}d`);
      else if (days < 90) reasons.push(`Replace in ${days}d`);
    }
  }
  if (['batteryLow','batteryInFaultCondition','batteryDepleted'].includes(p.batt_status))
    reasons.push(p.batt_status);
  if (p.self_test_result === 'Fail') reasons.push('Self-test failed');
  return reasons;
}

function updateNavBadges() {
  let red = 0, yellow = 0, offline = 0;
  for (const d of state.devices) {
    const p = state.polls[d.id];
    const s = battStatus(p, d);
    if (s === 'red')         red++;
    else if (s === 'yellow') yellow++;
    else if (s === 'unreachable') offline++;
  }
  const rb = document.getElementById('nav-red');
  const yb = document.getElementById('nav-yellow');
  const ab = document.getElementById('nav-alerts');
  if (rb) { rb.style.display = red ? '' : 'none'; rb.textContent = red; }
  if (yb) { yb.style.display = yellow ? '' : 'none'; yb.textContent = yellow; }
  if (ab) {
    const total = red + yellow + offline;
    ab.style.display = total ? '' : 'none';
    ab.textContent = total;
  }
}

function renderOverview() {
  // Show restricted access banner if user is limited to specific sites
  const banner = document.getElementById('site-restriction-banner');
  if (banner) {
    if (state.allowedSiteIds) {
      const names = state.sites.map(s => s.name).join(', ');
      banner.style.display = '';
      banner.textContent = `Restricted view: you have access to ${state.sites.length} site${state.sites.length !== 1 ? 's' : ''} (${names})`;
    } else {
      banner.style.display = 'none';
    }
  }

  let green = 0, yellow = 0, red = 0;
  const attention = [];
  for (const d of state.devices) {
    const p = state.polls[d.id];
    const s = battStatus(p, d);
    if (s === 'green') green++;
    else if (s === 'yellow') yellow++;
    else if (s === 'red') red++;
    if (s === 'red' || s === 'yellow' || s === 'unreachable') attention.push({ d, p, s });
  }
  attention.sort((a, b) => {
    const order = { red: 0, unreachable: 1, yellow: 2 };
    return (order[a.s] ?? 3) - (order[b.s] ?? 3);
  });

  document.getElementById('cnt-green').textContent = green;
  document.getElementById('cnt-yellow').textContent = yellow;
  document.getElementById('cnt-red').textContent = red;
  document.getElementById('overview-sub').textContent =
    `${state.devices.length} devices across ${state.sites.length} sites`;

  const attnEl = document.getElementById('alert-list');
  document.getElementById('attn-count').textContent = attention.length ? `(${attention.length})` : '';
  if (!attention.length) {
    attnEl.innerHTML = `<div style="padding:16px;color:var(--text3);font-size:13px;text-align:center;background:var(--bg2);border-radius:var(--radius);border:0.5px solid var(--border)">All devices healthy</div>`;
  } else {
    attnEl.innerHTML = attention.map(({ d, p, s }) => {
      const alerts = getAlerts(p, d);
      const msgs = alerts.map(a => a.msg).join(' · ');
      const site = state.sites.find(si => si.id === d.site_id);
      return `<div class="alert-row ${s}" onclick="openDrawer(${d.id})">
        <div class="alert-dot"></div>
        <div class="alert-body">
          <div class="alert-name">${esc(d.name)} — ${esc(d.model || p?.model_snmp || '')}</div>
          <div class="alert-msg">${esc(msgs)}</div>
        </div>
        <span class="alert-site-tag">${esc(site?.name || '')}</span>
        <div class="alert-meta">${esc(d.floor)}<br><span class="mono">${esc(d.ip)}</span></div>
      </div>`;
    }).join('');
  }

  const sgEl = document.getElementById('sites-grid');
  sgEl.innerHTML = state.sites.map(site => {
    const devs = state.devices.filter(d => d.site_id === site.id);
    let sg = 0, sy = 0, sr = 0;
    for (const d of devs) {
      const s = battStatus(state.polls[d.id], d);
      if (s === 'green') sg++;
      else if (s === 'yellow') sy++;
      else sr++;
    }
    const total = devs.length || 1;
    const gw = Math.round((sg / total) * 100);
    const yw = Math.round((sy / total) * 100);
    const rw = 100 - gw - yw;
    return `<div class="site-card" onclick="nav('devices');document.getElementById('site-filter').value='${site.id}';renderDeviceTable()">
      <div class="site-card-name">${esc(site.name)}</div>
      <div class="site-card-loc">${esc(site.location)}</div>
      <div class="site-bar-row">
        <div class="site-bar" style="flex:${gw||0.5};background:#639922"></div>
        <div class="site-bar" style="flex:${yw||0.5};background:#ef9f27"></div>
        <div class="site-bar" style="flex:${rw||0.5};background:#e24b4a"></div>
      </div>
      <div class="site-counts">
        <span class="site-count" style="color:#3b6d11"><span class="dot-xs" style="background:#639922"></span>${sg}</span>
        <span class="site-count" style="color:#854f0b"><span class="dot-xs" style="background:#ef9f27"></span>${sy}</span>
        <span class="site-count" style="color:#a32d2d"><span class="dot-xs" style="background:#e24b4a"></span>${sr}</span>
        <span class="site-count" style="color:var(--text3)">${devs.length} units</span>
      </div>
    </div>`;
  }).join('');
}

let _sortCol = 'status', _sortDir = 1;
function sortBy(col) {
  if (_sortCol === col) _sortDir *= -1;
  else { _sortCol = col; _sortDir = 1; }
  document.querySelectorAll('th span[id^="sort-"]').forEach(s => s.textContent = '');
  const el = document.getElementById('sort-' + col);
  if (el) el.textContent = _sortDir > 0 ? ' ↓' : ' ↑';
  renderDeviceTable();
}

function setFilter(f, el) {
  if (f === 'all') {
    state.deviceFilters = new Set();
  } else {
    if (state.deviceFilters.has(f)) {
      state.deviceFilters.delete(f);
    } else {
      state.deviceFilters.add(f);
    }
  }
  updateFilterButtons();
  renderDeviceTable();
}

function updateFilterButtons() {
  const active = state.deviceFilters;
  document.querySelectorAll('.filter-btn').forEach(b => {
    const f = b.dataset.f;
    if (f === 'all') {
      b.classList.toggle('active', active.size === 0);
    } else {
      b.classList.toggle('active', active.has(f));
    }
  });
  // Show/hide clear button
  const clearBtn = document.getElementById('filter-clear-btn');
  if (clearBtn) clearBtn.style.display = active.size > 1 ? '' : 'none';
}

function exportDevicesXlsx() {
  if (typeof XlsxLite === 'undefined') {
    toast('Export module failed to load - hard refresh the page and try again', 'error');
    return;
  }

  const search = (document.getElementById('dev-search')?.value || '').toLowerCase();
  const siteF  = document.getElementById('site-filter')?.value || '';

  // Build same filtered/sorted list as the current view
  let devs = state.devices.filter(d => {
    const p = state.polls[d.id];
    const s = battStatus(p, d);
    if (state.deviceFilters.size > 0 && !state.deviceFilters.has(s)) return false;
    if (siteF && String(d.site_id) !== String(siteF)) return false;
    if (search) {
      const hay = [d.name, d.ip, d.serial, d.model, d.floor,
        p?.model_snmp, p?.serial_snmp, d.part_number].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const statusOrder = { red: 0, unreachable: 1, yellow: 2, green: 3 };
  devs.sort((a, b) => {
    const pa = state.polls[a.id], pb = state.polls[b.id];
    let av, bv;
    switch (_sortCol) {
      case 'status': av = statusOrder[battStatus(pa,a)]??9; bv = statusOrder[battStatus(pb,b)]??9; break;
      case 'name':   av = a.name.toLowerCase(); bv = b.name.toLowerCase(); break;
      case 'site':   av = (state.sites.find(s=>s.id===a.site_id)?.name||'').toLowerCase(); bv = (state.sites.find(s=>s.id===b.site_id)?.name||'').toLowerCase(); break;
      case 'floor':  av = a.floor.toLowerCase(); bv = b.floor.toLowerCase(); break;
      case 'batt':   av = pa?.batt_capacity??-1; bv = pb?.batt_capacity??-1; break;
      case 'temp':   av = pa?.batt_temperature??-1; bv = pb?.batt_temperature??-1; break;
      case 'runtime':av = pa?.batt_run_time??-1; bv = pb?.batt_run_time??-1; break;
      case 'ip':     av = a.ip.split('.').map(n=>n.padStart(3,'0')).join('.'); bv = b.ip.split('.').map(n=>n.padStart(3,'0')).join('.'); break;
      case 'replace':av = a.battery_installed||'z'; bv = b.battery_installed||'z'; break;
      case 'model':  av = (pa?.model_snmp||a.model||'').toLowerCase(); bv = (pb?.model_snmp||b.model||'').toLowerCase(); break;
      default: return 0;
    }
    if (av < bv) return -_sortDir;
    if (av > bv) return _sortDir;
    return 0;
  });

  const statusLabel = { red: 'Critical', yellow: 'Warning', green: 'Healthy', unreachable: 'Offline' };

  const rows = devs.map(d => {
    const p    = state.polls[d.id];
    const site = state.sites.find(s => s.id === d.site_id);
    const s    = battStatus(p, d);
    return {
      'Status':           statusLabel[s] || s,
      'Device Name':      d.name,
      'Site':             site?.name || '',
      'Floor':            d.floor || '',
      'IP Address':       d.ip,
      'Charge (%)':       p?.batt_capacity ?? '',
      'Runtime (min)':    p?.batt_run_time ?? '',
      'Temperature (°C)': p?.batt_temperature ?? '',
      'Input Voltage (V)':p?.input_voltage ?? '',
      'Output Load (%)':  p?.output_load ?? '',
      'Model':            p?.model_snmp || d.model || '',
      'Part Number':      d.part_number || '',
      'Serial':           p?.serial_snmp || d.serial || '',
      'Battery Installed':d.battery_installed || '',
      'Replace By':       p?.batt_replace_date || '',
      'Last Self Test':   p?.self_test_result || '',
      'Last Self Test Date': p?.self_test_date || '',
      'Last Transfer':    p?.last_xfer_reason || '',
      'Last Polled':      p?.polled_at ? new Date(p.polled_at * 1000).toLocaleString() : '',
      'SNMP Version':     d.snmp_version || '',
      'Firmware':         p?.firmware || '',
      'Notes':            d.notes || '',
    };
  });

  const filename = `battstat-${new Date().toISOString().slice(0,10)}.xlsx`;
  XlsxLite.downloadBlob(XlsxLite.buildXlsx(rows, 'Devices'), filename);
  toast(`Exported ${devs.length} device${devs.length !== 1 ? 's' : ''} to ${filename}`, 'success');
}

function renderDeviceTable() {
  const search = (document.getElementById('dev-search')?.value || '').toLowerCase();
  const siteF = document.getElementById('site-filter')?.value || '';

  let devs = state.devices.filter(d => {
    const p = state.polls[d.id];
    const s = battStatus(p, d);
    if (state.deviceFilters.size > 0 && !state.deviceFilters.has(s)) return false;
    if (siteF && String(d.site_id) !== String(siteF)) return false;
    if (search) {
      const hay = [d.name, d.ip, d.serial, d.model, d.floor,
        p?.model_snmp, p?.serial_snmp, d.part_number].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const statusOrder = { red: 0, unreachable: 1, yellow: 2, green: 3 };
  devs.sort((a, b) => {
    const pa = state.polls[a.id], pb = state.polls[b.id];
    let av, bv;
    switch (_sortCol) {
      case 'status': av = statusOrder[battStatus(pa, a)] ?? 9; bv = statusOrder[battStatus(pb, b)] ?? 9; break;
      case 'name': av = a.name.toLowerCase(); bv = b.name.toLowerCase(); break;
      case 'site': av = (state.sites.find(s => s.id === a.site_id)?.name || '').toLowerCase(); bv = (state.sites.find(s => s.id === b.site_id)?.name || '').toLowerCase(); break;
      case 'floor': av = a.floor.toLowerCase(); bv = b.floor.toLowerCase(); break;
      case 'batt': av = pa?.batt_capacity ?? -1; bv = pb?.batt_capacity ?? -1; break;
      case 'temp': av = pa?.batt_temperature ?? -1; bv = pb?.batt_temperature ?? -1; break;
      case 'runtime': av = pa?.batt_run_time ?? -1; bv = pb?.batt_run_time ?? -1; break;
      case 'ip': av = a.ip.split('.').map(n=>n.padStart(3,'0')).join('.'); bv = b.ip.split('.').map(n=>n.padStart(3,'0')).join('.'); break;
      case 'replace':
      case 'installed': av = a.battery_installed || 'z'; bv = b.battery_installed || 'z'; break;
      case 'model': av = (pa?.model_snmp || a.model || '').toLowerCase(); bv = (pb?.model_snmp || b.model || '').toLowerCase(); break;
      default: return 0;
    }
    if (av < bv) return -_sortDir;
    if (av > bv) return _sortDir;
    return 0;
  });

  document.getElementById('devices-sub').textContent = `${devs.length} device${devs.length !== 1 ? 's' : ''}`;

  const sel = document.getElementById('site-filter');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">All sites</option>' +
      state.sites.map(s => `<option value="${s.id}" ${String(s.id) === cur ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  }

  const tbody = document.getElementById('device-tbody');
  if (!devs.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="17">No devices match current filters</td></tr>`;
    return;
  }

  tbody.innerHTML = devs.map(d => {
    const p = state.polls[d.id];
    const s = battStatus(p, d);
    const site = state.sites.find(si => si.id === d.site_id);
    const runtime = p?.batt_run_time !== null && p?.batt_run_time !== undefined ? `${p.batt_run_time}m` : '—';
    const load = p?.output_load !== null && p?.output_load !== undefined ? `${p.output_load}%` : '—';
    return `<tr class="clickable" onclick="openDrawer(${d.id})">
      <td>${statusPill(s, p)}</td>
      <td>${pingPill(d.id)}</td>
      <td style="font-weight:500;max-width:120px">${esc(d.name)}</td>
      <td style="max-width:110px">${esc(site?.name || '')}</td>
      <td>${esc(d.floor)}</td>
      <td class="mono">${esc(d.ip)}</td>
      <td class="batt-bar-cell">${battLifeBarHtml(d, p)}</td>
      <td style="min-width:110px">${chargeBarHtml(p?.batt_capacity)}</td>
      <td>${tempPill(p?.batt_temperature)}</td>
      <td>${runtime}</td>
      <td>${load}</td>
      <td>${fmtInstalled(d.battery_installed)}</td>
      <td>${replacePill(d)}</td>
      <td style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(p?.model_snmp || d.model || '')}">${esc(p?.model_snmp || d.model || '—')}</td>
      <td class="mono" style="font-size:11px">${esc(d.part_number || '—')}</td>
      <td class="last-seen">${fmtTs(p?.polled_at)}</td>
      <td onclick="event.stopPropagation()">
        <div style="display:flex;gap:4px">
          ${currentUser?.permissions?.can_edit_devices ? `<button class="sm" onclick="openEditDevice(${d.id})">Edit</button>` : ''}
          ${currentUser?.permissions?.can_poll ? `<button class="sm" title="Poll now" onclick="pollNow(${d.id},this)">↻</button>` : ''}
        </div>
      </td>
    </tr>`;
  }).join('');
}

function renderSitesTable() {
  const tbody = document.getElementById('sites-tbody');
  if (!state.sites.length) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No sites yet. Add your first site to get started.</td></tr>`;
    return;
  }
  const canManage = currentUser?.permissions?.can_manage_sites;
  tbody.innerHTML = state.sites.map(site => {
    const devs = state.devices.filter(d => d.site_id === site.id);
    let g = 0, y = 0, r = 0;
    for (const d of devs) {
      const s = battStatus(state.polls[d.id], d);
      if (s === 'green') g++;
      else if (s === 'yellow') y++;
      else r++;
    }
    const statusHtml = r ? pillHtml('red', `${r} critical`) : y ? pillHtml('yellow', `${y} warning`) : pillHtml('green', 'All healthy');
    return `<tr>
      <td style="font-weight:500">${esc(site.name)}</td>
      <td>${esc(site.location)}</td>
      <td>${devs.length}</td>
      <td>${statusHtml}</td>
      <td onclick="event.stopPropagation()">
        ${canManage ? `<div style="display:flex;gap:4px">
          <button class="sm" onclick="openEditSite(${site.id})">Edit</button>
          <button class="sm danger" onclick="deleteSite(${site.id})">Delete</button>
        </div>` : ''}
      </td>
    </tr>`;
  }).join('');
}

function openDrawer(deviceId) {
  const d = state.devices.find(x => x.id === deviceId);
  if (!d) return;
  const p = state.polls[d.id];
  const s = battStatus(p, d);
  const site = state.sites.find(si => si.id === d.site_id);
  const alerts = getAlerts(p, d);
  const lifePct = battLifePercent(d);
  const installed4yr = battReplaceDate(d.battery_installed);

  document.getElementById('dr-title').textContent = d.name;
  document.getElementById('dr-sub').innerHTML = `${esc(p?.model_snmp || d.model || 'Unknown model')} · ${esc(site?.name || '')} · <a href="https://${esc(d.ip)}" target="_blank" rel="noopener" style="color:var(--blue);font-family:monospace;font-size:11px">${esc(d.ip)} ↗</a>`
    + (currentUser?.permissions?.can_poll ? ` <button class="sm" id="dr-ping-btn" onclick="pingDevice(${d.id})" style="padding:1px 8px;font-size:11px;margin-left:4px">Ping</button><span id="dr-ping-res" style="font-size:11px;margin-left:6px"></span>` : '');

  const progColor = lifePct !== null ? (lifePct > 50 ? '#639922' : lifePct > 20 ? '#ef9f27' : '#e24b4a') : '#888';
  const chargeColor = p?.batt_capacity > 50 ? '#639922' : p?.batt_capacity > 25 ? '#ef9f27' : '#e24b4a';

  document.getElementById('dr-body').innerHTML = `
    <div class="dp-sec">
      <div class="dp-sec-title">Active alerts</div>
      <div class="alert-chips">
        ${alerts.length
          ? alerts.map(a => `<div class="alert-chip ${a.level}">${esc(a.msg)}</div>`).join('')
          : '<div class="alert-chip green">No active alerts — operating normally</div>'}
      </div>
    </div>

    <div class="dp-sec">
      <div class="dp-sec-title">Alert history</div>
      <div id="dr-alert-history" style="font-size:12px;color:var(--text3)">Loading…</div>
    </div>

    <div class="dp-sec">
      <div class="dp-sec-title">Battery life (time since install)</div>
      ${lifePct !== null ? `
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
          <span style="color:var(--text2)">Installed ${fmtDate(d.battery_installed)}</span>
          <span style="font-weight:500">${lifePct}% remaining</span>
        </div>
        <div class="batt-life-bar" style="height:20px;border-radius:6px;border:0.5px solid var(--border)">
          ${[...Array(5)].map((_, i) => {
            const thresh = (i + 1) * 20;
            const active = lifePct >= thresh - 10;
            const c = lifePct > 50 ? '#639922' : lifePct > 20 ? '#ef9f27' : '#e24b4a';
            return `<div class="batt-life-seg" style="flex:1;background:${active ? c : 'var(--bg3)'}"></div>${i < 4 ? '<div class="batt-notch"></div>' : ''}`;
          }).join('')}
        </div>
        ${installed4yr ? `<div style="font-size:11px;color:var(--text3);margin-top:4px">Expected replacement ${fmtDate(installed4yr)}</div>` : ''}
      ` : '<div style="font-size:12px;color:var(--text3)">Set battery installed date to track life</div>'}
    </div>

    ${p?.batt_capacity !== null && p?.batt_capacity !== undefined ? `
    <div class="dp-sec">
      <div class="dp-sec-title">Charge level &amp; runtime</div>
      <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px">
        <span style="color:var(--text2)">Current charge</span>
        <span style="font-weight:500;color:${chargeColor}">${p.batt_capacity}%</span>
      </div>
      <div class="prog-outer"><div class="prog-inner" style="width:${p.batt_capacity}%;background:${chargeColor}"></div></div>
      ${p.batt_run_time !== null ? `<div style="font-size:11px;color:var(--text3);margin-top:4px">Estimated runtime: ${p.batt_run_time} minutes</div>` : ''}
    </div>` : ''}

    <div class="dp-sec">
      <div class="dp-sec-title">Device identity</div>
      <div class="dp-row"><span class="dp-key">Name</span><span class="dp-val">${esc(d.name)}</span></div>
      <div class="dp-row"><span class="dp-key">Model</span><span class="dp-val">${esc(p?.model_snmp || d.model || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Serial (manual)</span><span class="dp-val mono">${esc(d.serial || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Serial (SNMP)</span><span class="dp-val mono">${esc(p?.serial_snmp || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Firmware</span><span class="dp-val mono">${esc(p?.firmware || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Replacement part #</span><span class="dp-val mono">${esc(d.part_number || '—')}</span></div>
    </div>

    <div class="dp-sec">
      <div class="dp-sec-title">Network &amp; location</div>
      <div class="dp-row"><span class="dp-key">IP address</span><span class="dp-val mono">${esc(d.ip)}</span></div>
      <div class="dp-row"><span class="dp-key">Site</span><span class="dp-val">${esc(site?.name || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Location</span><span class="dp-val">${esc(site?.location || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Floor</span><span class="dp-val">${esc(d.floor || '—')}</span></div>
    </div>

    <div class="dp-sec">
      <div class="dp-sec-title">Power readings</div>
      <div class="dp-row"><span class="dp-key">Input voltage</span><span class="dp-val">${p?.input_voltage != null ? p.input_voltage + ' V' : '—'}</span></div>
      <div class="dp-row"><span class="dp-key">Input frequency</span><span class="dp-val">${p?.input_frequency != null ? p.input_frequency + ' Hz' : '—'}</span></div>
      <div class="dp-row"><span class="dp-key">Output voltage</span><span class="dp-val">${p?.output_voltage != null ? p.output_voltage + ' V' : '—'}</span></div>
      <div class="dp-row"><span class="dp-key">Output load</span><span class="dp-val">${p?.output_load != null ? p.output_load + '%' : '—'}</span></div>
      <div class="dp-row"><span class="dp-key">Output current</span><span class="dp-val">${p?.output_current != null ? p.output_current + ' A' : '—'}</span></div>
      <div class="dp-row"><span class="dp-key">Temperature</span><span class="dp-val">${p?.batt_temperature != null ? p.batt_temperature + '°C' : '—'}</span></div>
    </div>

    <div class="dp-sec">
      <div class="dp-sec-title">Diagnostics</div>
      <div class="dp-row"><span class="dp-key">Last self test</span><span class="dp-val">${esc(p?.self_test_result || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Self test date</span><span class="dp-val">${fmtDate(p?.self_test_date) || '—'}</span></div>
      <div class="dp-row"><span class="dp-key">Last transfer reason</span><span class="dp-val">${esc(p?.last_xfer_reason || '—')}</span></div>
      <div class="dp-row"><span class="dp-key">Transfer count</span><span class="dp-val">${p?.transfer_count != null ? p.transfer_count : '—'}</span></div>
    </div>

    <div class="dp-sec">
      <div class="dp-sec-title">Lifecycle</div>
      <div class="dp-row"><span class="dp-key">Battery installed</span><span class="dp-val">${fmtDate(d.battery_installed)}</span></div>
      <div class="dp-row"><span class="dp-key">Expected replace</span><span class="dp-val">${fmtDate(installed4yr)}</span></div>
      <div class="dp-row"><span class="dp-key">UPS replace date</span><span class="dp-val">${fmtDate(p?.batt_replace_date)}</span></div>
      <div class="dp-row"><span class="dp-key">Last polled</span><span class="dp-val">${fmtTs(p?.polled_at)}</span></div>
    </div>

    ${d.notes ? `<div class="dp-sec"><div class="dp-sec-title">Notes</div><div style="font-size:12px;color:var(--text2)">${esc(d.notes)}</div></div>` : ''}

    <div style="display:flex;gap:8px;margin-top:4px">
      ${currentUser?.permissions?.can_edit_devices ? `<button onclick="openEditDevice(${d.id});closeDrawer()">Edit device</button>` : ''}
      ${currentUser?.permissions?.can_poll ? `<button onclick="pollNow(${d.id},this)">↻ Poll now</button>` : ''}
      ${currentUser?.permissions?.can_edit_devices ? `<button class="danger sm" onclick="deleteDevice(${d.id})">Delete</button>` : ''}
    </div>
  `;

  document.getElementById('drawer').classList.add('open');
  document.getElementById('drawer-bd').classList.add('open');

  // Load alert history asynchronously
  apiFetch(`/devices/${d.id}/alert-history`).then(history => {
    const el = document.getElementById('dr-alert-history');
    if (!el) return;
    if (!history || !history.length) {
      el.textContent = 'No alert history recorded yet.';
      return;
    }
    const eventIcon = {
      'status Critical': '🔴', 'status Warning': '🟡', 'status Offline': '⚫',
      'power event': '⚡', 'recovery': '✅', 'resolved': '✅',
      'self-test fail': '🧪', 'not charging': '📉', 'battery age': '🗓️',
      'high load': '📊', 'high temp': '🌡️', 'stale': '🕐',
    };
    el.innerHTML = history.map(h => {
      const icon = Object.entries(eventIcon).find(([k]) => h.event_type.includes(k))?.[1] || '📋';
      const detail = h.detail.replace(/^BattStat [^:]+: [^ ]+ — /, ''); // strip redundant prefix
      return `<div style="display:flex;gap:8px;padding:5px 0;border-bottom:0.5px solid var(--border)">
        <span style="flex-shrink:0;font-size:13px">${icon}</span>
        <div style="flex:1;min-width:0">
          <div style="font-size:12px;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(h.detail)}">${esc(detail)}</div>
          <div style="font-size:10px;color:var(--text3);margin-top:1px">${fmtTs(h.ts)}</div>
        </div>
      </div>`;
    }).join('') + (history.length >= 10 ? `<div style="font-size:11px;color:var(--text3);padding-top:5px;text-align:center">Showing last ${history.length} events</div>` : '');
  }).catch(() => {
    const el = document.getElementById('dr-alert-history');
    if (el) el.textContent = 'Could not load history.';
  });
}

function closeDrawer() {
  document.getElementById('drawer').classList.remove('open');
  document.getElementById('drawer-bd').classList.remove('open');
}

function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function openAddDevice() {
  state.editDeviceId = null;
  document.getElementById('modal-device-title').textContent = 'Add Device';
  document.getElementById('md-save-btn').textContent = 'Add Device';
  ['md-name','md-ip','md-floor','md-serial','md-model','md-part','md-batt-date','md-notes'].forEach(id => {
    document.getElementById(id).value = '';
  });
  document.getElementById('md-snmp-version').value = 'auto';
  const sel = document.getElementById('md-site');
  sel.innerHTML = state.sites.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  openModal('modal-device');
}

function openEditDevice(id) {
  const d = state.devices.find(x => x.id === id);
  if (!d) return;
  state.editDeviceId = id;
  document.getElementById('modal-device-title').textContent = 'Edit Device';
  document.getElementById('md-save-btn').textContent = 'Save Changes';
  const sel = document.getElementById('md-site');
  sel.innerHTML = state.sites.map(s => `<option value="${s.id}" ${s.id === d.site_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  document.getElementById('md-name').value = d.name;
  document.getElementById('md-ip').value = d.ip;
  document.getElementById('md-floor').value = d.floor;
  document.getElementById('md-serial').value = d.serial;
  document.getElementById('md-model').value = d.model;
  document.getElementById('md-part').value = d.part_number;
  document.getElementById('md-batt-date').value = d.battery_installed || '';
  document.getElementById('md-notes').value = d.notes;
  document.getElementById('md-snmp-version').value = d.snmp_version || 'auto';
  openModal('modal-device');
}

async function saveDevice() {
  const body = {
    site_id: parseInt(document.getElementById('md-site').value),
    name: document.getElementById('md-name').value.trim(),
    ip: document.getElementById('md-ip').value.trim(),
    floor: document.getElementById('md-floor').value.trim(),
    serial: document.getElementById('md-serial').value.trim(),
    model: document.getElementById('md-model').value.trim(),
    part_number: document.getElementById('md-part').value.trim(),
    battery_installed: document.getElementById('md-batt-date').value,
    notes: document.getElementById('md-notes').value.trim(),
    snmp_version: document.getElementById('md-snmp-version').value || 'auto',
  };
  if (!body.name || !body.ip || !body.site_id) { toast('Name, IP, and site are required', 'error'); return; }
  try {
    if (state.editDeviceId) {
      await apiFetch(`/devices/${state.editDeviceId}`, { method: 'PUT', body });
      toast('Device updated', 'success');
    } else {
      await apiFetch('/devices', { method: 'POST', body });
      toast('Device added — polling will start shortly', 'success');
    }
    closeModal('modal-device');
    await loadAll();
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteDevice(id) {
  if (!confirm('Delete this device and all its poll history?')) return;
  try {
    await apiFetch(`/devices/${id}`, { method: 'DELETE' });
    closeDrawer();
    toast('Device deleted', 'success');
    await loadAll();
  } catch (e) { toast(e.message, 'error'); }
}

function openAddSite() {
  state.editSiteId = null;
  document.getElementById('modal-site-title').textContent = 'Add Site';
  document.getElementById('ms-save-btn').textContent = 'Add Site';
  document.getElementById('ms-name').value = '';
  document.getElementById('ms-location').value = '';
  openModal('modal-site');
}

function openEditSite(id) {
  const s = state.sites.find(x => x.id === id);
  if (!s) return;
  state.editSiteId = id;
  document.getElementById('modal-site-title').textContent = 'Edit Site';
  document.getElementById('ms-save-btn').textContent = 'Save Changes';
  document.getElementById('ms-name').value = s.name;
  document.getElementById('ms-location').value = s.location;
  openModal('modal-site');
}

async function saveSite() {
  const name = document.getElementById('ms-name').value.trim();
  const location = document.getElementById('ms-location').value.trim();
  if (!name) { toast('Site name is required', 'error'); return; }
  try {
    if (state.editSiteId) {
      await apiFetch(`/sites/${state.editSiteId}`, { method: 'PUT', body: { name, location } });
      toast('Site updated', 'success');
    } else {
      await apiFetch('/sites', { method: 'POST', body: { name, location } });
      toast('Site added', 'success');
    }
    closeModal('modal-site');
    await loadAll();
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteSite(id) {
  const s = state.sites.find(x => x.id === id);
  const devCount = state.devices.filter(d => d.site_id === id).length;
  const msg = devCount
    ? `Delete "${s?.name}"? This will also delete ${devCount} device(s) and all their history.`
    : `Delete site "${s?.name}"?`;
  if (!confirm(msg)) return;
  try {
    await apiFetch(`/sites/${id}`, { method: 'DELETE' });
    toast('Site deleted', 'success');
    await loadAll();
  } catch (e) { toast(e.message, 'error'); }
}

async function pollNow(id, btn) {
  if (btn) { btn.textContent = '↻'; btn.disabled = true; btn.style.opacity = '.5'; }
  try {
    const data = await apiFetch(`/poll/device/${id}`, { method: 'POST' });
    state.polls[id] = { ...data, device_id: id, polled_at: Math.floor(Date.now() / 1000) };
    renderAll();
    toast('Poll complete', 'success');
  } catch (e) { toast('Poll failed: ' + e.message, 'error'); }
  finally { if (btn) { btn.textContent = '↻'; btn.disabled = false; btn.style.opacity = ''; } }
}

async function refreshAll() {
  try { await loadAll(); toast('Refreshed', 'info'); }
  catch (e) { toast('Refresh failed', 'error'); }
}

async function loadSnmpConfig() {
  try {
    const cfg = await apiFetch('/snmp/config');
    document.getElementById('cfg-user').value = cfg.security_name || '';
    document.getElementById('cfg-level').value = cfg.security_level || 'authPriv';
    document.getElementById('cfg-auth-proto').value = cfg.auth_protocol || 'SHA';
    document.getElementById('cfg-auth-key').value = '';
    document.getElementById('cfg-priv-proto').value = cfg.priv_protocol || 'AES';
    document.getElementById('cfg-priv-key').value = '';
    document.getElementById('cfg-port').value = cfg.port || 161;
    document.getElementById('cfg-timeout').value = cfg.timeout_ms || 5000;
    document.getElementById('cfg-retries').value = cfg.retries ?? 1;
    document.getElementById('cfg-interval').value = cfg.poll_interval_s || 60;
    document.getElementById('cfg-community').value = cfg.community || 'public';
  } catch (e) { toast('Failed to load config', 'error'); }
}

async function bulkSetSnmpVersion() {
  const version = document.getElementById('bulk-snmp-version').value;
  const labels = { auto: 'Auto-detect', v3: 'SNMPv3 only', v2c: 'SNMPv2c only', v1: 'SNMPv1 only' };
  if (!confirm(`Set all devices to "${labels[version]}"? This will override individual device settings.`)) return;
  try {
    const result = await apiFetch('/snmp/bulk-version', { method: 'POST', body: { version } });
    toast(`Updated ${result.count} device${result.count !== 1 ? 's' : ''} to ${labels[version]}`, 'success');
    await loadAll();
  } catch (e) { toast(e.message, 'error'); }
}

async function loadAlertConfig() {
  try {
    const cfg = await apiFetch('/alert/config');
    document.getElementById('alert-enabled').checked          = !!cfg.enabled;
    document.getElementById('alert-smtp-host').value          = cfg.smtp_host || '';
    document.getElementById('alert-smtp-port').value          = cfg.smtp_port || 587;
    document.getElementById('alert-smtp-secure').checked      = !!cfg.smtp_secure;
    document.getElementById('alert-smtp-user').value          = cfg.smtp_user || '';
    document.getElementById('alert-smtp-pass').value          = '';
    document.getElementById('alert-smtp-from').value          = cfg.smtp_from || '';
    document.getElementById('alert-recipients').value         = cfg.recipients || '';
    document.getElementById('alert-critical').checked         = !!cfg.alert_critical;
    document.getElementById('alert-warning').checked          = !!cfg.alert_warning;
    document.getElementById('alert-offline').checked          = !!cfg.alert_offline;
    document.getElementById('alert-recovery').checked         = cfg.alert_recovery !== 0;
    document.getElementById('alert-self-test-fail').checked   = cfg.alert_self_test_fail !== 0;
    document.getElementById('alert-not-charging').checked     = cfg.alert_not_charging !== 0;
    document.getElementById('alert-battery-age').checked      = cfg.alert_battery_age !== 0;
    document.getElementById('alert-battery-age-years').value  = cfg.battery_age_years || 4;
    document.getElementById('alert-battery-warn-days').value  = cfg.battery_warn_days || 60;
    document.getElementById('alert-high-load').checked        = cfg.alert_high_load !== 0;
    document.getElementById('alert-high-load-threshold').value= cfg.high_load_threshold || 80;
    document.getElementById('alert-high-temp').checked        = cfg.alert_high_temp !== 0;
    document.getElementById('alert-high-temp-threshold').value= cfg.high_temp_threshold || 35;
    document.getElementById('alert-stale').checked            = cfg.alert_stale !== 0;
    document.getElementById('alert-stale-hours').value        = cfg.stale_hours || 2;
    document.getElementById('alert-reminder-hours').value     = cfg.reminder_hours || 24;
  } catch (e) { toast('Failed to load alert config', 'error'); }
}

async function saveAlertConfig() {
  const body = {
    enabled:              document.getElementById('alert-enabled').checked,
    smtp_host:            document.getElementById('alert-smtp-host').value.trim(),
    smtp_port:            parseInt(document.getElementById('alert-smtp-port').value) || 587,
    smtp_secure:          document.getElementById('alert-smtp-secure').checked,
    smtp_user:            document.getElementById('alert-smtp-user').value.trim(),
    smtp_pass:            document.getElementById('alert-smtp-pass').value,
    smtp_from:            document.getElementById('alert-smtp-from').value.trim(),
    recipients:           document.getElementById('alert-recipients').value.trim(),
    alert_critical:       document.getElementById('alert-critical').checked,
    alert_warning:        document.getElementById('alert-warning').checked,
    alert_offline:        document.getElementById('alert-offline').checked,
    alert_recovery:       document.getElementById('alert-recovery').checked,
    alert_self_test_fail: document.getElementById('alert-self-test-fail').checked,
    alert_not_charging:   document.getElementById('alert-not-charging').checked,
    alert_battery_age:    document.getElementById('alert-battery-age').checked,
    battery_age_years:    parseFloat(document.getElementById('alert-battery-age-years').value) || 4,
    battery_warn_days:    parseInt(document.getElementById('alert-battery-warn-days').value) || 60,
    alert_high_load:      document.getElementById('alert-high-load').checked,
    high_load_threshold:  parseInt(document.getElementById('alert-high-load-threshold').value) || 80,
    alert_high_temp:      document.getElementById('alert-high-temp').checked,
    high_temp_threshold:  parseInt(document.getElementById('alert-high-temp-threshold').value) || 35,
    alert_stale:          document.getElementById('alert-stale').checked,
    stale_hours:          parseInt(document.getElementById('alert-stale-hours').value) || 2,
    reminder_hours:       parseInt(document.getElementById('alert-reminder-hours').value) || 24,
  };
  try {
    await apiFetch('/alert/config', { method: 'POST', body });
    toast('Alert settings saved', 'success');
    state.battLife = body.battery_age_years; state.battWarn = body.battery_warn_days; renderAll();
    document.getElementById('alert-smtp-pass').value = '';
  } catch (e) { toast(e.message, 'error'); }
}

// -- Alert recipients (per user / per site) ----------------------------------
let _subs = [];
const _subsOpen = new Set();   // keys of site dropdowns the user has expanded
function subToggle(el) { if (el.open) _subsOpen.add(el.dataset.k); else _subsOpen.delete(el.dataset.k); }

async function loadSubscribers() {
  try {
    _subs = await apiFetch('/alert/subscribers');
    renderSubscribers();
    // Any LDAP user without a directory email? Pull it from AD once per page visit.
    if (!_subsSynced && _subs.some(s => s.user_type === 'ldap' && !s.directory_email)) await syncLdapSubscribers(true);
  } catch (e) { toast(e.message, 'error'); }
}

let _subsSynced = false;
async function syncLdapSubscribers(quiet) {
  _subsSynced = true;
  try {
    const r = await apiFetch('/alert/subscribers/sync-ldap', { method: 'POST', body: {} });
    // refresh directory fields, keep unsaved checkbox/email edits
    for (const f of r.users) {
      const cur = _subs.find(x => subKey(x) === subKey(f));
      if (cur) { cur.directory_email = f.directory_email; cur.display_name = f.display_name; cur.role_name = f.role_name; cur.is_admin = f.is_admin; }
      else _subs.push(f);
    }
    renderSubscribers();
    if (!quiet) toast(`Synced from LDAP: ${r.updated} updated` + (r.missing ? `, ${r.missing} not found` : ''), 'success');
  } catch (e) { if (!quiet) toast(e.message, 'error'); }
}

function subKey(s) { return s.user_type + ':' + s.username; }

function renderSubscribers() {
  const tb = document.getElementById('subs-tbody');
  if (!tb) return;
  const q = (document.getElementById('subs-filter').value || '').toLowerCase();
  const rows = _subs.filter(s => !q || (s.username + ' ' + s.display_name + ' ' + s.email + ' ' + s.directory_email).toLowerCase().includes(q));
  if (!rows.length) { tb.innerHTML = '<tr class="empty-row"><td colspan="5">No users found</td></tr>'; return; }
  tb.innerHTML = rows.map(s => {
    const k = esc(subKey(s));
    const mail = s.email || s.directory_email;
    const emailCell = `<input type="text" data-k="${k}" data-f="email" value="${esc(s.email)}" placeholder="${esc(s.directory_email || 'email address')}" style="min-width:200px" onchange="subSet(this)">`;
    if (s.is_admin) {
      return `<tr><td>${esc(s.display_name)}<div class="mono" style="font-size:11px;color:var(--text3)">${esc(s.username)} (${esc(s.user_type)})</div></td>
        <td>${esc(s.role_name)}</td><td>${emailCell}</td>
        <td><input type="checkbox" data-k="${k}" data-f="admin" ${s.muted ? '' : 'checked'} onchange="subSet(this)"></td>
        <td style="color:var(--text2)">${s.muted ? 'Opted out' : (mail ? 'All sites (administrator)' : '<span style="color:var(--red,#c0392b)">No email on file</span>')}</td></tr>`;
    }
    const sites = state.sites.map(st => `<label style="display:flex;align-items:center;gap:6px;font-weight:400;padding:2px 0"><input type="checkbox" data-k="${k}" data-f="site" data-id="${st.id}" ${s.site_ids.includes(st.id) ? 'checked' : ''} ${s.all_sites ? 'disabled' : ''} onchange="subSet(this)"> ${esc(st.name)}</label>`).join('');
    const n = s.all_sites ? 'All sites' : (s.site_ids.length ? s.site_ids.length + ' site(s)' : 'None');
    return `<tr><td>${esc(s.display_name)}<div class="mono" style="font-size:11px;color:var(--text3)">${esc(s.username)} (${esc(s.user_type)})</div></td>
      <td>${esc(s.role_name || '—')}</td><td>${emailCell}</td>
      <td><input type="checkbox" data-k="${k}" data-f="enabled" ${s.enabled ? 'checked' : ''} onchange="subSet(this)"></td>
      <td><details data-k="${k}" ${_subsOpen.has(subKey(s)) ? 'open' : ''} ontoggle="subToggle(this)"><summary style="cursor:pointer">${n}</summary>
        <label style="display:flex;align-items:center;gap:6px;font-weight:600;padding:2px 0"><input type="checkbox" data-k="${k}" data-f="all" ${s.all_sites ? 'checked' : ''} onchange="subSet(this)"> All sites</label>${sites}</details></td></tr>`;
  }).join('');
}

function subSet(el) {
  const s = _subs.find(x => subKey(x) === el.dataset.k);
  if (!s) return;
  const f = el.dataset.f;
  if (f === 'email') s.email = el.value.trim();
  else if (f === 'enabled') s.enabled = el.checked;
  else if (f === 'admin') { s.muted = !el.checked; renderSubscribers(); }
  else if (f === 'all') { s.all_sites = el.checked; if (el.checked) s.enabled = true; renderSubscribers(); }
  else if (f === 'site') {
    const id = +el.dataset.id;
    s.site_ids = el.checked ? [...new Set([...s.site_ids, id])] : s.site_ids.filter(x => x !== id);
    if (el.checked) s.enabled = true;
    renderSubscribers();
  }
}

async function saveSubscribers() {
  try {
    const subscribers = _subs.map(s => ({ user_type: s.user_type, username: s.username, email: s.email,
      enabled: s.enabled, all_sites: s.all_sites, site_ids: s.site_ids, muted: !!s.muted }));
    _subs = await apiFetch('/alert/subscribers', { method: 'POST', body: { subscribers } });
    renderSubscribers();
    toast('Alert recipients saved', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

async function addLdapSubscriber() {
  const el = document.getElementById('subs-add-ldap');
  const username = el.value.trim();
  if (!username) return;
  try {
    // keep unsaved edits: merge server list into the local one
    const fresh = await apiFetch('/alert/subscribers/add-ldap', { method: 'POST', body: { username } });
    for (const f of fresh) if (!_subs.some(x => subKey(x) === subKey(f))) _subs.push(f);
    el.value = '';
    renderSubscribers();
  } catch (e) { toast(e.message, 'error'); }
}

async function testAlertSmtp() {
  try {
    await apiFetch('/alert/test', { method: 'POST', body: {} });
    toast('Test email sent — check your inbox', 'success');
  } catch (e) { toast('Test failed: ' + e.message, 'error'); }
}

async function saveSnmpConfig() {
  const body = {
    security_name: document.getElementById('cfg-user').value.trim(),
    security_level: document.getElementById('cfg-level').value,
    auth_protocol: document.getElementById('cfg-auth-proto').value,
    auth_key: document.getElementById('cfg-auth-key').value,
    priv_protocol: document.getElementById('cfg-priv-proto').value,
    priv_key: document.getElementById('cfg-priv-key').value,
    port: parseInt(document.getElementById('cfg-port').value) || 161,
    timeout_ms: parseInt(document.getElementById('cfg-timeout').value) || 5000,
    retries: parseInt(document.getElementById('cfg-retries').value) ?? 1,
    poll_interval_s: parseInt(document.getElementById('cfg-interval').value) || 60,
    community: document.getElementById('cfg-community').value.trim() || 'public',
  };
  if (!body.security_name) { toast('Security name is required', 'error'); return; }
  try {
    await apiFetch('/snmp/config', { method: 'POST', body });
    toast('SNMP config saved — poller restarted', 'success');
    document.getElementById('cfg-auth-key').value = '';
    document.getElementById('cfg-priv-key').value = '';
  } catch (e) { toast(e.message, 'error'); }
}

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  state.ws = ws;

  ws.onopen = () => {
    state.wsOk = true;
    document.getElementById('ws-dot').className = 'ws-dot connected';
    document.getElementById('ws-status').textContent = 'Live';
  };

  ws.onclose = () => {
    state.wsOk = false;
    document.getElementById('ws-dot').className = 'ws-dot disconnected';
    document.getElementById('ws-status').textContent = 'Reconnecting…';
    setTimeout(connectWs, 3000);
  };

  ws.onerror = () => ws.close();

  ws.onmessage = (e) => {
    try {
      const { event, data } = JSON.parse(e.data);
      if (event === 'ping_update') {
        state.pings = {};
        for (const r of data) if (!state.allowedSiteIds || state.allowedSiteIds.includes(r.site_id)) state.pings[r.device_id] = r;
        renderAll();
      }
      if (event === 'poll_complete') {
        for (const item of data) {
          const prevPoll = state.polls[item.device_id];
          const prevStatus = prevPoll ? battStatus(prevPoll, state.devices.find(d => d.id === item.device_id)) : null;
          state.polls[item.device_id] = { ...item, polled_at: Math.floor(Date.now() / 1000) };
          const newStatus = battStatus(state.polls[item.device_id], state.devices.find(d => d.id === item.device_id));
          // Fire notification if status changed to something worse
          if (prevStatus !== null && prevStatus !== newStatus) {
            checkStatusChangeNotif(item.device_id, prevStatus, newStatus);
          }
        }
        renderAll();
      }
    } catch (_) {}
  };
}

// ─── NOTIFICATION SYSTEM ─────────────────────────────────────────────────────

const notifStore = []; // { id, deviceId, deviceName, site, prevStatus, newStatus, ts, reason }
let notifUnread = 0;
let notifDropdownOpen = false;

const STATUS_WORSE = { green: 0, yellow: 1, unreachable: 2, red: 3 };

function checkStatusChangeNotif(deviceId, prevStatus, newStatus) {
  const device = state.devices.find(d => d.id === deviceId);
  if (!device) return;
  const site = state.sites.find(s => s.id === device.site_id);
  const poll = state.polls[deviceId];

  const prevLevel = STATUS_WORSE[prevStatus] ?? 0;
  const newLevel  = STATUS_WORSE[newStatus]  ?? 0;

  const label = { red: 'Critical', yellow: 'Warning', unreachable: 'Offline', green: 'Recovered' };
  const icon  = { red: '🔴', yellow: '🟡', unreachable: '⚫', green: '🟢' };

  // Notify on any status change (worse or recovery)
  if (prevStatus === newStatus) return;

  const reasons = getAlertReasons(poll, device, newStatus);
  const notif = {
    id: Date.now(),
    deviceId,
    deviceName: device.name,
    site: site?.name || '',
    prevStatus,
    newStatus,
    ts: Date.now(),
    label: label[newStatus] || newStatus,
    icon: icon[newStatus] || '●',
    reason: reasons.join(' · ') || '',
  };

  notifStore.unshift(notif);
  if (notifStore.length > 50) notifStore.pop(); // cap at 50

  if (!notifDropdownOpen) {
    notifUnread++;
    updateNotifBadge();
  }

  renderNotifDropdown();

  // Toast notification
  const toastColor = { red: 'error', yellow: 'warning', unreachable: 'error', green: 'success' }[newStatus] || 'info';
  const toastMsg = `${notif.icon} ${device.name} — ${notif.label}${notif.reason ? ': ' + notif.reason : ''}`;
  toast(toastMsg, toastColor, 6000);
}

function updateNotifBadge() {
  const count = document.getElementById('notif-count');
  if (!count) return;
  if (notifUnread > 0) {
    count.style.display = 'flex';
    count.textContent = notifUnread > 99 ? '99+' : notifUnread;
  } else {
    count.style.display = 'none';
  }
}

function toggleNotifDropdown(force) {
  notifDropdownOpen = force !== undefined ? force : !notifDropdownOpen;
  const dropdown = document.getElementById('notif-dropdown');
  if (!dropdown) return;
  dropdown.style.display = notifDropdownOpen ? '' : 'none';
  if (notifDropdownOpen) {
    notifUnread = 0;
    updateNotifBadge();
    renderNotifDropdown();
    // Close on outside click
    setTimeout(() => document.addEventListener('click', closeNotifOnOutside), 0);
  } else {
    document.removeEventListener('click', closeNotifOnOutside);
  }
}

function closeNotifOnOutside(e) {
  const wrap = document.getElementById('notif-bell-wrap');
  if (wrap && !wrap.contains(e.target)) {
    toggleNotifDropdown(false);
    document.removeEventListener('click', closeNotifOnOutside);
  }
}

function clearNotifs() {
  notifStore.length = 0;
  notifUnread = 0;
  updateNotifBadge();
  renderNotifDropdown();
}

function renderNotifDropdown() {
  const list = document.getElementById('notif-list');
  if (!list) return;
  if (!notifStore.length) {
    list.innerHTML = `<div style="padding:20px 14px;text-align:center;color:var(--text3);font-size:13px">No recent alerts</div>`;
    return;
  }
  const recent = notifStore.slice(0, 10);
  list.innerHTML = recent.map(n => {
    const age = fmtTs(Math.floor(n.ts / 1000));
    const bg = { red: 'var(--red-bg)', yellow: 'var(--yellow-bg)', unreachable: 'var(--bg3)', green: 'var(--bg3)' }[n.newStatus] || 'var(--bg3)';
    return `<div onclick="nav('alerts');toggleNotifDropdown(false)" style="padding:10px 14px;border-bottom:0.5px solid var(--border);cursor:pointer;background:${bg};transition:opacity .15s" onmouseover="this.style.opacity='.8'" onmouseout="this.style.opacity='1'">
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px">
        <span style="font-size:13px">${n.icon}</span>
        <span style="font-size:12px;font-weight:500;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(n.deviceName)}</span>
        <span style="font-size:10px;color:var(--text3);flex-shrink:0">${age}</span>
      </div>
      <div style="font-size:11px;color:var(--text2);padding-left:19px">${esc(n.site)}${n.reason ? ' · ' + esc(n.reason) : ''}</div>
    </div>`;
  }).join('');
}

function esc(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });


// ─── AUTH / SESSION ──────────────────────────────────────────────────────────

let currentUser = null;

async function loadCurrentUser() {
  try {
    const data = await apiFetch('/auth/me');
    currentUser = data;
    // Store allowed site IDs for client-side filtering (null = unrestricted)
    state.allowedSiteIds = data.allowed_site_ids || null;
    renderUserBadge();
    applyPermissions();
  } catch (_) {
    window.location.href = '/login';
  }
}

let _appVersion = '';
function loadVersion() {
  apiFetch('/status').then(s => { _appVersion = s.version || ''; renderUserBadge(); }).catch(() => {});
}

function renderUserBadge() {
  const el = document.getElementById('user-badge');
  if (!el || !currentUser) return;
  el.innerHTML = `
    <span style="font-size:12px;color:var(--text2)">${esc(currentUser.display_name || currentUser.username)}</span>
    <span style="font-size:11px;padding:2px 6px;border-radius:10px;background:var(--blue-bg);color:var(--blue-text)">${esc(currentUser.role_name)}</span>
    <button class="sm" onclick="doLogout()" style="margin-left:4px">Sign out</button>
    <span id="app-version" style="flex-basis:100%;font-size:10px;letter-spacing:.04em;color:var(--text3);opacity:.55;user-select:none">${_appVersion ? 'BattStat v' + esc(_appVersion) : ''}</span>
  `;
}

function applyPermissions() {
  if (!currentUser) return;
  const p = currentUser.permissions;
  document.querySelectorAll('[data-perm]').forEach(el => {
    const perm = el.dataset.perm;
    el.style.display = p[perm] ? '' : 'none';
  });
}

async function doLogout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login';
}

// ─── USERS ADMIN ─────────────────────────────────────────────────────────────

let adminState = { roles: [], users: [], ldapCfg: null, groupMaps: [], auditLog: [], sessions: [], editUserId: null, editRoleId: null, editGroupId: null };

async function loadAdminData() {
  const [roles, users, groupMaps, sessions] = await Promise.all([
    apiFetch('/auth/roles'),
    apiFetch('/auth/users').catch(() => []),
    apiFetch('/auth/ldap/groups').catch(() => []),
    apiFetch('/auth/sessions').catch(() => []),
  ]);
  adminState.roles     = roles;
  adminState.users     = users;
  adminState.groupMaps = groupMaps;
  adminState.sessions  = sessions;
  // Load site assignments for all non-system roles
  adminState.roleSites = {};
  await Promise.all(roles.map(async r => {
    try {
      adminState.roleSites[r.id] = await apiFetch(`/auth/roles/${r.id}/sites`);
    } catch (_) { adminState.roleSites[r.id] = []; }
  }));
  renderAdminPage();
}

function renderAdminPage() {
  renderUsersTable();
  renderRolesTable();
  renderGroupMapsTable();
  renderSessionsTable();
  populateRoleSelects();
}

function renderUsersTable() {
  const tbody = document.getElementById('users-tbody');
  if (!tbody) return;
  if (!adminState.users.length) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="7">No local users yet</td></tr>';
    return;
  }
  tbody.innerHTML = adminState.users.map(u => `
    <tr>
      <td style="font-weight:500">${esc(u.username)}</td>
      <td>${esc(u.display_name)}</td>
      <td>${esc(u.email||'—')}</td>
      <td>${pillHtml('blue', esc(u.role_name))}</td>
      <td>${u.is_active ? pillHtml('green','Active') : pillHtml('gray','Disabled')}</td>
      <td style="font-size:11px;color:var(--text3)">${u.last_login ? fmtTs(u.last_login) : 'Never'}</td>
      <td>
        <div style="display:flex;gap:4px">
          <button class="sm" onclick="openEditUser(${u.id})">Edit</button>
          <button class="sm danger" onclick="deleteUser(${u.id})">Delete</button>
        </div>
      </td>
    </tr>`).join('');
}

function renderRolesTable() {
  const tbody = document.getElementById('roles-tbody');
  if (!tbody) return;
  const permIcons = (r) => {
    const perms = ['can_view','can_edit_devices','can_manage_sites','can_manage_users','can_manage_snmp','can_poll'];
    const labels = ['View','Devices','Sites','Users','SNMP','Poll'];
    return perms.map((p,i) => r[p] ? `<span class="pill pill-green" style="font-size:10px;padding:1px 5px">${labels[i]}</span>` : '').join(' ');
  };
  tbody.innerHTML = adminState.roles.map(r => {
    const siteIds = adminState.roleSites?.[r.id] || [];
    let siteCell;
    if (r.can_manage_sites) {
      siteCell = '<span style="font-size:11px;color:var(--text3)">All sites</span>';
    } else if (!siteIds.length) {
      siteCell = '<span style="font-size:11px;color:var(--text3)">All sites</span>';
    } else {
      const names = siteIds.map(id => state.sites.find(s => s.id === id)?.name || id).join(', ');
      siteCell = `<span style="font-size:11px;color:var(--blue-text)" title="${esc(names)}">${siteIds.length} site${siteIds.length !== 1 ? 's' : ''}</span>`;
    }
    return `
    <tr>
      <td style="font-weight:500">${esc(r.name)} ${r.is_system ? '<span class="pill pill-gray" style="font-size:10px">system</span>' : ''}</td>
      <td style="font-size:12px;color:var(--text2)">${esc(r.description)}</td>
      <td>${permIcons(r)}</td>
      <td>${siteCell}</td>
      <td>
        ${!r.is_system ? `<div style="display:flex;gap:4px">
          <button class="sm" onclick="openEditRole(${r.id})">Edit</button>
          <button class="sm danger" onclick="deleteRole(${r.id})">Delete</button>
        </div>` : '<span style="font-size:11px;color:var(--text3)">Protected</span>'}
      </td>
    </tr>`;
  }).join('');
}

function renderGroupMapsTable() {
  const tbody = document.getElementById('groupmaps-tbody');
  if (!tbody) return;
  if (!adminState.groupMaps.length) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="4">No group mappings yet</td></tr>';
    return;
  }
  tbody.innerHTML = adminState.groupMaps.map(m => `
    <tr>
      <td style="font-size:12px;color:var(--text2)">${esc(m.label||m.group_dn)}</td>
      <td class="mono" style="font-size:11px;max-width:300px;overflow:hidden;text-overflow:ellipsis">${esc(m.group_dn)}</td>
      <td>${pillHtml('blue',esc(m.role_name))}</td>
      <td>
        <div style="display:flex;gap:4px">
          <button class="sm" onclick="openEditGroupMap(${m.id})">Edit</button>
          <button class="sm danger" onclick="deleteGroupMap(${m.id})">Delete</button>
        </div>
      </td>
    </tr>`).join('');
}

function renderSessionsTable() {
  const tbody = document.getElementById('sessions-tbody');
  if (!tbody) return;
  if (!adminState.sessions.length) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="6">No active sessions</td></tr>';
    return;
  }
  tbody.innerHTML = adminState.sessions.map(s => `
    <tr>
      <td style="font-weight:500">${esc(s.username)}</td>
      <td>${pillHtml(s.user_type==='ldap'?'blue':'gray',s.user_type.toUpperCase())}</td>
      <td>${esc(s.role_name)}</td>
      <td class="mono" style="font-size:11px">${esc(s.ip_address||'—')}</td>
      <td class="last-seen">${fmtTs(s.last_seen)}</td>
      <td><button class="sm danger" onclick="revokeSession('${esc(s.token)}')">Revoke</button></td>
    </tr>`).join('');
}

function populateRoleSelects() {
  ['mu-role','role-select-group'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const cur = el.value;
    el.innerHTML = adminState.roles.map(r => `<option value="${r.id}" ${String(r.id)===String(cur)?'selected':''}>${esc(r.name)}</option>`).join('');
  });
}

function openAddUser() {
  adminState.editUserId = null;
  document.getElementById('modal-user-title').textContent = 'Add Local User';
  document.getElementById('mu-save-btn').textContent = 'Add User';
  ['mu-username','mu-display','mu-email','mu-password'].forEach(id => { const el=document.getElementById(id); if(el) el.value=''; });
  document.getElementById('mu-active').checked = true;
  document.getElementById('mu-sess-type').value = 'session';
  document.getElementById('mu-sess-ttl').value  = '8';
  document.getElementById('mu-password-row').style.display = '';
  populateRoleSelects();
  openModal('modal-user');
}

function openEditUser(id) {
  const u = adminState.users.find(x => x.id === id);
  if (!u) return;
  adminState.editUserId = id;
  document.getElementById('modal-user-title').textContent = 'Edit User';
  document.getElementById('mu-save-btn').textContent = 'Save Changes';
  document.getElementById('mu-username').value   = u.username;
  document.getElementById('mu-display').value    = u.display_name;
  document.getElementById('mu-email').value      = u.email||'';
  document.getElementById('mu-password').value   = '';
  document.getElementById('mu-active').checked   = !!u.is_active;
  document.getElementById('mu-sess-type').value  = u.session_type||'session';
  document.getElementById('mu-sess-ttl').value   = u.session_ttl_h||8;
  document.getElementById('mu-password-row').style.display = '';
  populateRoleSelects();
  document.getElementById('mu-role').value = u.role_id;
  openModal('modal-user');
}

async function saveUser() {
  const body = {
    username:      document.getElementById('mu-username').value.trim(),
    display_name:  document.getElementById('mu-display').value.trim(),
    email:         document.getElementById('mu-email').value.trim(),
    password:      document.getElementById('mu-password').value,
    role_id:       parseInt(document.getElementById('mu-role').value),
    is_active:     document.getElementById('mu-active').checked,
    session_type:  document.getElementById('mu-sess-type').value,
    session_ttl_h: parseInt(document.getElementById('mu-sess-ttl').value)||8,
  };
  if (!body.username && !adminState.editUserId) { toast('Username is required','error'); return; }
  if (!body.password && !adminState.editUserId) { toast('Password is required for new users','error'); return; }
  try {
    if (adminState.editUserId) {
      if (!body.password) delete body.password;
      await apiFetch(`/auth/users/${adminState.editUserId}`, { method: 'PUT', body });
      toast('User updated','success');
    } else {
      await apiFetch('/auth/users', { method: 'POST', body });
      toast('User created','success');
    }
    closeModal('modal-user');
    await loadAdminData();
  } catch (e) { toast(e.message,'error'); }
}

async function deleteUser(id) {
  const u = adminState.users.find(x=>x.id===id);
  if (!confirm(`Delete user "${u?.username}"?`)) return;
  try { await apiFetch(`/auth/users/${id}`,{method:'DELETE'}); toast('User deleted','success'); await loadAdminData(); }
  catch (e) { toast(e.message,'error'); }
}

function openAddRole() {
  adminState.editRoleId = null;
  document.getElementById('modal-role-title').textContent = 'Add Role';
  document.getElementById('mr-save-btn').textContent = 'Add Role';
  ['mr-name','mr-desc'].forEach(id=>document.getElementById(id).value='');
  ['mr-view','mr-edit-dev','mr-manage-sites','mr-manage-users','mr-manage-snmp','mr-poll'].forEach(id=>{ document.getElementById(id).checked=false; });
  document.getElementById('mr-view').checked = true;
  renderRoleSiteCheckboxes([]);
  openModal('modal-role');
}

function openEditRole(id) {
  const r = adminState.roles.find(x=>x.id===id);
  if (!r || r.is_system) return;
  adminState.editRoleId = id;
  document.getElementById('modal-role-title').textContent = 'Edit Role';
  document.getElementById('mr-save-btn').textContent = 'Save Changes';
  document.getElementById('mr-name').value = r.name;
  document.getElementById('mr-desc').value = r.description||'';
  document.getElementById('mr-view').checked          = !!r.can_view;
  document.getElementById('mr-edit-dev').checked      = !!r.can_edit_devices;
  document.getElementById('mr-manage-sites').checked  = !!r.can_manage_sites;
  document.getElementById('mr-manage-users').checked  = !!r.can_manage_users;
  document.getElementById('mr-manage-snmp').checked   = !!r.can_manage_snmp;
  document.getElementById('mr-poll').checked          = !!r.can_poll;
  const siteIds = adminState.roleSites?.[id] || [];
  renderRoleSiteCheckboxes(siteIds);
  openModal('modal-role');
}

function renderRoleSiteCheckboxes(checkedIds) {
  const container = document.getElementById('mr-site-checkboxes');
  const section   = document.getElementById('mr-site-access-section');
  const hint      = document.getElementById('mr-site-access-hint');
  if (!container || !section) return;
  // If can_manage_sites is checked, show note that they see everything
  const isAdmin = document.getElementById('mr-manage-sites')?.checked;
  section.style.display = '';
  if (isAdmin) {
    container.innerHTML = '<span style="font-size:12px;color:var(--text3)">Roles with site management permission always see all sites.</span>';
    if (hint) hint.textContent = '';
    return;
  }
  if (!state.sites.length) {
    container.innerHTML = '<span style="font-size:12px;color:var(--text3)">No sites configured yet</span>';
    return;
  }
  container.innerHTML = state.sites.map(s => `
    <label style="display:flex;align-items:center;gap:7px;font-size:13px;font-weight:400;cursor:pointer;padding:4px 0">
      <input type="checkbox" value="${s.id}" ${checkedIds.includes(s.id) ? 'checked' : ''}
        style="width:auto;cursor:pointer">
      <span>${esc(s.name)}</span>${s.location ? `<span style="font-size:11px;color:var(--text3);margin-left:4px">${esc(s.location)}</span>` : ''}
    </label>`).join('');
  if (hint) hint.textContent = 'Restrict this role to specific sites. Leave all unchecked to grant access to all sites.';
}

function getRoleSiteIds() {
  const container = document.getElementById('mr-site-checkboxes');
  if (!container) return [];
  return Array.from(container.querySelectorAll('input[type=checkbox]:checked'))
    .map(cb => parseInt(cb.value)).filter(Boolean);
}

async function saveRole() {
  const body = {
    name:             document.getElementById('mr-name').value.trim(),
    description:      document.getElementById('mr-desc').value.trim(),
    can_view:         document.getElementById('mr-view').checked,
    can_edit_devices: document.getElementById('mr-edit-dev').checked,
    can_manage_sites: document.getElementById('mr-manage-sites').checked,
    can_manage_users: document.getElementById('mr-manage-users').checked,
    can_manage_snmp:  document.getElementById('mr-manage-snmp').checked,
    can_poll:         document.getElementById('mr-poll').checked,
    site_ids:         getRoleSiteIds(),
  };
  if (!body.name) { toast('Role name required','error'); return; }
  try {
    if (adminState.editRoleId) {
      await apiFetch(`/auth/roles/${adminState.editRoleId}`,{method:'PUT',body});
      toast('Role updated','success');
    } else {
      await apiFetch('/auth/roles',{method:'POST',body});
      toast('Role created','success');
    }
    closeModal('modal-role');
    await loadAdminData();
  } catch (e) { toast(e.message,'error'); }
}

async function deleteRole(id) {
  const r = adminState.roles.find(x=>x.id===id);
  if (!confirm(`Delete role "${r?.name}"?`)) return;
  try { await apiFetch(`/auth/roles/${id}`,{method:'DELETE'}); toast('Role deleted','success'); await loadAdminData(); }
  catch (e) { toast(e.message,'error'); }
}

function openAddGroupMap() {
  adminState.editGroupId = null;
  document.getElementById('modal-group-title').textContent = 'Add AD Group Mapping';
  document.getElementById('mg-save-btn').textContent = 'Add Mapping';
  document.getElementById('mg-dn').value    = '';
  document.getElementById('mg-label').value = '';
  populateRoleSelects();
  openModal('modal-group');
}

function openEditGroupMap(id) {
  const m = adminState.groupMaps.find(x=>x.id===id);
  if (!m) return;
  adminState.editGroupId = id;
  document.getElementById('modal-group-title').textContent = 'Edit Group Mapping';
  document.getElementById('mg-save-btn').textContent = 'Save Changes';
  document.getElementById('mg-dn').value    = m.group_dn;
  document.getElementById('mg-label').value = m.label||'';
  populateRoleSelects();
  document.getElementById('role-select-group').value = m.role_id;
  openModal('modal-group');
}

async function saveGroupMap() {
  const body = {
    group_dn: document.getElementById('mg-dn').value.trim(),
    role_id:  parseInt(document.getElementById('role-select-group').value),
    label:    document.getElementById('mg-label').value.trim(),
  };
  if (!body.group_dn) { toast('Group DN required','error'); return; }
  if (!body.role_id)  { toast('Role required','error'); return; }
  try {
    if (adminState.editGroupId) {
      await apiFetch(`/auth/ldap/groups/${adminState.editGroupId}`,{method:'PUT',body});
      toast('Group mapping updated','success');
    } else {
      await apiFetch('/auth/ldap/groups',{method:'POST',body});
      toast('Group mapping added','success');
    }
    closeModal('modal-group');
    await loadAdminData();
  } catch (e) { toast(e.message,'error'); }
}

async function deleteGroupMap(id) {
  if (!confirm('Remove this group mapping?')) return;
  try { await apiFetch(`/auth/ldap/groups/${id}`,{method:'DELETE'}); toast('Removed','success'); await loadAdminData(); }
  catch (e) { toast(e.message,'error'); }
}

async function revokeSession(token) {
  if (!confirm('Revoke this session? That user will be signed out.')) return;
  try { await apiFetch(`/auth/sessions/${token}`,{method:'DELETE'}); toast('Session revoked','success'); await loadAdminData(); }
  catch (e) { toast(e.message,'error'); }
}

async function loadLdapConfig() {
  try {
    const cfg = await apiFetch('/auth/ldap/config');
    adminState.ldapCfg = cfg;
    document.getElementById('ldap-enabled').checked = !!cfg.enabled;
    document.getElementById('ldap-url').value        = cfg.url||'';
    document.getElementById('ldap-bind-dn').value    = cfg.bind_dn||'';
    document.getElementById('ldap-bind-pw').value    = '';
    document.getElementById('ldap-base').value       = cfg.search_base||'';
    document.getElementById('ldap-filter').value     = cfg.search_filter||'(sAMAccountName={{username}})';
    document.getElementById('ldap-tls').checked      = !!cfg.tls_verify;
    document.getElementById('ldap-timeout').value    = cfg.connect_timeout_ms||5000;
  } catch(_) {}
}

async function saveLdapConfig() {
  const body = {
    enabled:           document.getElementById('ldap-enabled').checked,
    url:               document.getElementById('ldap-url').value.trim(),
    bind_dn:           document.getElementById('ldap-bind-dn').value.trim(),
    bind_password:     document.getElementById('ldap-bind-pw').value,
    search_base:       document.getElementById('ldap-base').value.trim(),
    search_filter:     document.getElementById('ldap-filter').value.trim(),
    tls_verify:        document.getElementById('ldap-tls').checked,
    connect_timeout_ms:parseInt(document.getElementById('ldap-timeout').value)||5000,
  };
  try {
    await apiFetch('/auth/ldap/config',{method:'POST',body});
    toast('LDAP config saved','success');
    document.getElementById('ldap-bind-pw').value = '';
  } catch(e) { toast(e.message,'error'); }
}

async function testLdap() {
  const username = document.getElementById('ldap-test-user').value.trim();
  const password = document.getElementById('ldap-test-pw').value;
  const resultEl = document.getElementById('ldap-test-result');
  if (!username || !password) { toast('Enter test credentials','error'); return; }
  resultEl.textContent = 'Testing…';
  resultEl.style.color = 'var(--text2)';
  try {
    const data = await apiFetch('/auth/ldap/test',{method:'POST',body:{username,password}});
    if (data.success) {
      resultEl.innerHTML = `<span style="color:var(--green-text)">✓ Success — ${esc(data.display_name)} (${esc(data.username)}) → role: ${esc(data.role_name||'none')}</span>`;
    } else {
      resultEl.innerHTML = `<span style="color:var(--red-text)">✗ ${esc(data.error)}</span>`;
    }
    document.getElementById('ldap-test-pw').value = '';
  } catch(e) { resultEl.innerHTML = `<span style="color:var(--red-text)">Error: ${esc(e.message)}</span>`; }
}

async function loadAuditLog() {
  try {
    const logs = await apiFetch('/auth/audit?limit=200');
    const tbody = document.getElementById('audit-tbody');
    if (!tbody) return;
    if (!logs.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="6">No audit events yet</td></tr>'; return; }
    tbody.innerHTML = logs.map(l => `
      <tr>
        <td class="mono" style="font-size:11px;white-space:nowrap">${new Date(l.ts*1000).toLocaleString()}</td>
        <td style="font-weight:500">${esc(l.username||'—')}</td>
        <td class="mono" style="font-size:11px">${esc(l.ip||'—')}</td>
        <td>${esc(l.action)}</td>
        <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${esc(l.detail||l.target||'')}</td>
        <td>${l.success ? pillHtml('green','OK') : pillHtml('red','Fail')}</td>
      </tr>`).join('');
  } catch(_) {}
}


function switchTab(page, tabId, btn) {
  const pageEl = document.getElementById('page-' + page);
  if (pageEl) {
    pageEl.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    const target = document.getElementById(tabId);
    if (target) target.classList.add('active');
  }
  const bar = btn ? btn.closest('.tab-bar') : null;
  if (bar) bar.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === btn));
}


loadCurrentUser().then(() => { loadAll(); connectWs(); loadVersion(); });
