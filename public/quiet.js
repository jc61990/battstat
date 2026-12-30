// Acknowledge problems and maintenance mode: loading, the dialog, and how both show up in lists
'use strict';
const Quiet = (() => {
  const can = () => !!currentUser?.permissions?.can_edit_devices;
  const when = t => { const d = new Date(t * 1000), day = d.toDateString() === new Date().toDateString(); return d.toLocaleString([], day ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const of = id => { const s = state.silences[id] || {}, now = Date.now() / 1000; return { ack: s.ack && s.ack.until > now ? s.ack : null, maint: s.maint && s.maint.until > now ? s.maint : null }; };
  const covers = (id, a) => { const k = of(id).ack?.keys; return !!k && (k[a.k] || 0) >= (a.level === 'red' ? 2 : 1); };
  const text = (kind, s) => `${kind === 'ack' ? 'Acknowledged' : 'In maintenance'} by ${s.by} until ${when(s.until)}${s.note ? `: ${s.note}` : ''}`;

  async function load() {
    try { state.silences = await apiFetch('/silences'); renderAll(); } catch (e) { console.error(e); }
  }
  function update(items) { for (const i of items) state.silences[i.device_id] = { ack: i.ack, maint: i.maint }; renderAll(); if (_drawerId !== null && items.some(i => i.device_id === _drawerId)) paintDrawer(_drawerId); }

  // Top of the device panel
  let _drawerId = null;
  function paintDrawer(id) {
    _drawerId = id;
    const el = document.getElementById('dr-quiet'), d = state.devices.find(x => x.id === id);
    if (!el || !d) return;
    const { ack, maint } = of(id), problems = getAlerts(state.polls[id], d), open = problems.filter(a => !covers(id, a));
    const bar = (kind, s, label) => `<div class="qt-bar ${kind}"><span>${esc(text(kind, s))}</span>${can() ? `<button class="sm" onclick="Quiet.end(${id},'${kind}')">${label}</button>` : ''}</div>`;
    el.innerHTML = (maint ? bar('maint', maint, 'End now') : '') + (ack ? bar('ack', ack, 'Undo') : '')
      + (can() && !maint ? `<div class="qt-act">${open.length ? `<button class="sm" onclick="Quiet.ask(${id},'ack')">Acknowledge</button>` : ''}<button class="sm" onclick="Quiet.ask(${id},'maint')">Start maintenance</button></div>` : '');
  }

  // Dialog
  let _ask = null;
  const HOURS = [[1, '1 hour'], [2, '2 hours'], [4, '4 hours'], [8, '8 hours'], [24, '1 day'], [72, '3 days'], [168, '7 days'], [0, 'Until a date and time…']];
  const DAYS = [[1, '1 day'], [3, '3 days'], [7, '7 days'], [14, '14 days'], [30, '30 days'], [90, '90 days'], [0, 'Another number of days…']];
  function ask(id, kind) {
    const d = state.devices.find(x => x.id === id), $ = i => document.getElementById(i); if (!d) return;
    _ask = { id, kind };
    const ack = kind === 'ack', same = state.devices.filter(x => x.site_id === d.site_id).length, site = state.sites.find(s => s.id === d.site_id);
    $('qt-title').textContent = ack ? `Acknowledge ${d.name}` : `Maintenance for ${d.name}`;
    $('qt-help').textContent = ack ? 'No more emails or reminders about the problems it has now. You are still alerted if something new goes wrong or one of them gets worse.'
      : 'No alerts at all from this device until maintenance ends. It is still polled. If something is wrong when it ends, you get an alert.';
    $('qt-problems').innerHTML = ack ? getAlerts(state.polls[id], d).filter(a => !covers(id, a)).map(a => `<div class="alert-chip ${a.level}">${esc(a.msg)}</div>`).join('') : '';
    $('qt-len').innerHTML = (ack ? DAYS : HOURS).map(([v, t]) => `<option value="${v}">${t}</option>`).join(''); $('qt-len').value = ack ? '7' : '4';
    $('qt-days').value = 5; $('qt-note').value = '';
    const t = new Date(Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16); $('qt-until').value = t;
    $('qt-site-row').style.display = !ack && same > 1 ? '' : 'none'; $('qt-site').checked = false; $('qt-site-text').textContent = `Every device at ${site?.name || 'this site'} (${same})`;
    $('qt-save').textContent = ack ? 'Acknowledge' : 'Start maintenance';
    custom(); openModal('modal-quiet'); $('qt-len').focus();
  }
  function custom() {
    const c = document.getElementById('qt-len').value === '0', ack = _ask.kind === 'ack';
    document.getElementById('qt-days-row').style.display = c && ack ? '' : 'none'; document.getElementById('qt-until-row').style.display = c && !ack ? '' : 'none';
  }
  async function save() {
    const $ = i => document.getElementById(i), { id, kind } = _ask, len = Number($('qt-len').value), note = $('qt-note').value.trim(), btn = $('qt-save');
    const body = kind === 'ack' ? { days: len || Number($('qt-days').value), note } : { hours: len || (new Date($('qt-until').value) - Date.now()) / 3600000, note, whole_site: $('qt-site').checked };
    if (kind === 'maint' && !(body.hours > 0)) { toast('Choose a time in the future', 'error'); return; }
    btn.disabled = true;
    try {
      const r = await apiFetch(`/devices/${id}/${kind === 'ack' ? 'ack' : 'maintenance'}`, { method: 'POST', body });
      closeModal('modal-quiet'); await load(); paintDrawer(id);
      toast(kind === 'ack' ? 'Acknowledged' : `Maintenance started${r.devices > 1 ? ` for ${r.devices} devices` : ''}`, 'success');
    } catch (e) { toast(e.message, 'error'); }
    btn.disabled = false;
  }
  async function end(id, kind) {
    const d = state.devices.find(x => x.id === id), group = kind === 'maint' ? state.devices.filter(x => x.site_id === d?.site_id && of(x.id).maint).length : 0;
    const site = state.sites.find(s => s.id === d?.site_id)?.name || 'this site';
    const all = group > 1 && confirm(`${group} devices at ${site} are in maintenance.\n\nOK: end it for all ${group}.\nCancel: end it only for ${d.name}.`);
    try { await apiFetch(`/devices/${id}/${kind === 'ack' ? 'ack' : 'maintenance'}${all ? '?whole_site=1' : ''}`, { method: 'DELETE' }); await load(); paintDrawer(id); toast(kind === 'ack' ? 'Acknowledgement removed' : 'Maintenance ended', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  }

  // Acknowledged and maintenance lists at the bottom of the Alerts page
  function lists() {
    const rows = kind => state.devices.map(d => ({ d, s: of(d.id)[kind] })).filter(x => x.s && (kind === 'maint' || !of(x.d.id).maint)).sort((a, b) => a.s.until - b.s.until);
    const sec = (kind, title, label) => { const r = rows(kind); return !r.length ? '' : `<h2 class="qt-h">${title} (${r.length})</h2>` + r.map(({ d, s }) => {
      const msgs = getAlerts(state.polls[d.id], d).filter(a => kind === 'maint' || covers(d.id, a)).map(a => a.msg).join(' · '), site = state.sites.find(x => x.id === d.site_id);
      return `<div class="qt-row" onclick="openDrawer(${d.id})"><div><b>${esc(d.name)}</b> <span>${esc(site?.name || '')}</span><div>${esc(msgs)}</div><small>${esc(text(kind, s))}</small></div>${can() ? `<button class="sm" onclick="event.stopPropagation();Quiet.end(${d.id},'${kind}')">${label}</button>` : ''}</div>`;
    }).join(''); };
    return sec('ack', 'Acknowledged', 'Undo') + sec('maint', 'In maintenance', 'End now');
  }
  function summary() {
    let a = 0, m = 0; for (const d of state.devices) { const s = battStatus(state.polls[d.id], d); if (s === 'acked') a++; else if (s === 'maint') m++; }
    return a || m ? `<button class="qt-more" onclick="nav('alerts')">${[a && `${a} acknowledged`, m && `${m} in maintenance`].filter(Boolean).join(', ')}</button>` : '';
  }
  setInterval(() => { const now = Date.now() / 1000; if (Object.values(state.silences).some(s => ['ack', 'maint'].some(k => s[k] && s[k].until <= now))) load(); }, 30000);
  return { of, covers, load, update, paintDrawer, ask, custom, save, end, lists, summary, can };
})();
