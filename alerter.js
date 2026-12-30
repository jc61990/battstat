'use strict';
const db = require('./db');
const { sendAlert } = require('./mailer');
const schedule = require('./schedule');

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const OFFLINE_THRESHOLD = 2;

const POWER_EVENT_REASONS = new Set([
  'Brownout', 'Loss of mains power', 'Small temporary power drop',
  'Large temporary power drop', 'Small spike', 'Large spike',
  'Excessive input voltage fluctuation', 'High line voltage',
]);

const STATUS_LABEL = { red:'Critical', yellow:'Warning', unreachable:'Offline', green:'Healthy', acked:'Acknowledged problem' };
const STATUS_COLOR = { red:'#dc2626', yellow:'#d97706', unreachable:'#6b7280', green:'#16a34a' };

let _warnDays = 60;   // set from alert config at the start of each check

// acked(problem, level) says whether that problem has been acknowledged and should be left out
function battStatusFromPoll(poll, acked = () => false) {
  if (!poll || !poll.reachable) return acked('offline', 2) ? 'green' : 'unreachable';
  const { batt_capacity: cap, batt_temperature: temp, batt_run_time: rt, batt_status: st, batt_replace_date: rd } = poll;
  if (['batteryLow','batteryInFaultCondition','batteryDepleted'].includes(st) && !acked('fault', 2)) return 'red';
  if (cap  !== null && cap  < 20  && !acked('charge', 2))  return 'red';
  if (temp !== null && temp >= 45 && !acked('temp', 2))    return 'red';
  if (rt   !== null && rt   < 10  && !acked('runtime', 2)) return 'red';
  if (rd && !acked('replace', 2)) { const d = new Date(rd); if (!isNaN(d) && d < new Date()) return 'red'; }
  if (cap  !== null && cap  < 40  && !acked('charge', 1))  return 'yellow';
  if (temp !== null && temp >= 40 && !acked('temp', 1))    return 'yellow';
  if (rt   !== null && rt   < 20  && !acked('runtime', 1)) return 'yellow';
  if (rd && !acked('replace', 1)) { const d = new Date(rd); if (!isNaN(d) && (d - new Date()) / 86400000 < _warnDays) return 'yellow'; }
  return 'green';
}

function header(color, emoji, title, subtitle) {
  return `<div style="background:${color};padding:14px 20px">
    <div style="display:flex;align-items:center;gap:8px">
      <span style="font-size:20px;line-height:1">${emoji}</span>
      <div>
        <div style="color:rgba(255,255,255,.75);font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.07em">BattStat UPS Monitor</div>
        <div style="color:#fff;font-size:16px;font-weight:700;margin-top:1px">${title}</div>
        ${subtitle ? `<div style="color:rgba(255,255,255,.85);font-size:12px;margin-top:1px">${subtitle}</div>` : ''}
      </div>
    </div>
  </div>`;
}

function deviceTable(device, site, poll, dashboardUrl) {
  const rows = [
    ['Device', `<strong style="font-size:14px">${esc(device.name)}</strong>`],
    ['Site', `${esc(site?.name || '—')}${device.floor ? ` · <span style="color:#6b7280">Floor ${esc(device.floor)}</span>` : ''}`],
    ['IP Address', `<span style="font-family:monospace;font-size:13px">${esc(device.ip)}</span>`],
    (poll?.model_snmp || device.model) ? ['Model', esc(poll?.model_snmp || device.model)] : null,
    device.part_number ? ['Replacement Part', `<span style="font-family:monospace;background:#f3f4f6;padding:1px 5px;border-radius:3px;font-size:12px">${esc(device.part_number)}</span>`] : null,
    device.battery_installed ? ['Battery Installed', esc(device.battery_installed)] : null,
  ].filter(Boolean);
  return `<div style="padding:10px 20px;border-bottom:1px solid #e5e7eb">
    <table style="width:100%;border-collapse:collapse">
      ${rows.map(([k,v]) => `<tr>
        <td style="padding:3px 0;color:#9ca3af;font-size:11px;text-transform:uppercase;letter-spacing:.04em;width:120px;vertical-align:top;padding-right:8px">${k}</td>
        <td style="padding:3px 0;font-size:13px;color:#111">${v}</td>
      </tr>`).join('')}
    </table>
  </div>`;
}

function reasonBox(items, accentColor) {
  const bg    = accentColor ? accentColor + '11' : '#f9fafb';
  const border= accentColor || '#e5e7eb';
  return `<div style="margin:10px 20px;background:${bg};border-left:3px solid ${border};border-radius:0 4px 4px 0;padding:10px 14px">
    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:${accentColor || '#6b7280'};margin-bottom:6px">Alert Detail</div>
    ${items.map(([icon, text]) => `<div style="display:flex;align-items:baseline;gap:6px;padding:3px 0">
      <span style="font-size:13px;flex-shrink:0">${icon}</span>
      <span style="font-size:14px;font-weight:600;color:#1f2937">${text}</span>
    </div>`).join('')}
  </div>`;
}

function metricsRow(poll) {
  if (!poll || !poll.reachable) return '';
  const metrics = [
    (poll.batt_capacity    != null) ? [`🔋`, `${poll.batt_capacity}%`,     'Charge']  : null,
    (poll.batt_run_time    != null) ? [`⏱️`, `${poll.batt_run_time}m`,     'Runtime'] : null,
    (poll.batt_temperature != null) ? [`🌡️`, `${poll.batt_temperature}°C`, 'Temp']    : null,
    (poll.output_load      != null) ? [`📊`, `${poll.output_load}%`,       'Load']    : null,
    (poll.input_voltage    != null) ? [`⚡`, `${poll.input_voltage}V`,     'Input']   : null,
  ].filter(Boolean);
  if (!metrics.length) return '';
  return `<div style="margin:0 20px 10px">
    <table cellpadding="0" cellspacing="6" border="0" style="border-collapse:separate">
      <tr>
        ${metrics.map(([icon,val,label]) => `<td style="background:#f3f4f6;border-radius:6px;padding:6px 10px;text-align:center;vertical-align:top;white-space:nowrap">
          <div style="font-size:14px;line-height:1">${icon}</div>
          <div style="font-size:14px;font-weight:700;color:#111;margin-top:2px">${val}</div>
          <div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:.04em">${label}</div>
        </td>`).join('')}
      </tr>
    </table>
  </div>`;
}

function noteBox(text) {
  return `<div style="margin:0 20px 10px;background:#fffbeb;border:1px solid #fde68a;border-radius:5px;padding:8px 12px;font-size:12px;color:#92400e">${text}</div>`;
}

function footer(ts) {
  return `<div style="padding:10px 20px;background:#f9fafb;border-top:1px solid #e5e7eb">
    <p style="margin:0;font-size:11px;color:#9ca3af">Sent by BattStat · ${ts || new Date().toLocaleString()}</p>
  </div>`;
}

function wrap(inner) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:16px auto;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;box-shadow:0 1px 3px rgba(0,0,0,.08)">
    ${inner}
  </div>
</body></html>`;
}

function buildSubject(prefix, device, site, reason) {
  const sitePart = site?.name ? ` [${site.name}]` : '';
  const floorPart = device.floor ? ` Floor ${device.floor}` : '';
  const reasonPart = reason ? ` — ${reason}` : '';
  return `${prefix}: ${device.name}${sitePart}${floorPart}${reasonPart}`;
}

function statusReasons(poll, status) {
  const reasons = [];

  if (status === 'unreachable') {
    if (poll && poll.raw_error && poll.raw_error.startsWith('SNMP not responding (device is up'))
      reasons.push(['📡', 'The device is up but SNMP is not responding. SNMP may be disabled, blocked by the card access list, or firewalled.']);
    else
      reasons.push(['📡', 'Not responding to SNMP polls or network checks. The device may be down or unreachable.']);
  } else if (poll) {
    const { batt_capacity: cap, batt_temperature: temp, batt_run_time: rt, batt_replace_date: rd, batt_status: st } = poll;
    if (cap  !== null && cap  < 40)  reasons.push(['🔋', `Battery charge low: ${cap}%`]);
    if (temp !== null && temp >= 40) reasons.push(['🌡️', `High temperature: ${temp}°C`]);
    if (rt   !== null && rt   < 20)  reasons.push(['⏱️', `Low runtime: ${rt} minutes remaining`]);
    if (rd) {
      const d = new Date(rd);
      if (!isNaN(d)) {
        const days = Math.round((d - new Date()) / 86400000);
        if (days < 0)  reasons.push(['📅', `Battery replace date overdue by ${Math.abs(days)} days (was ${rd})`]);
        else if (days < 90) reasons.push(['📅', `Battery replace date approaching: ${rd} (${days} days)`]);
      }
    }
    if (['batteryLow','batteryInFaultCondition','batteryDepleted'].includes(st))
      reasons.push(['⚠️', `UPS reports: ${st}`]);
  }
  return reasons;
}

function buildStatusEmail(device, site, poll, status, isReminder) {
  const color = STATUS_COLOR[status];
  const label = STATUS_LABEL[status];
  const reasons = statusReasons(poll, status);

  const firstReason = reasons[0]?.[1] || label;
  const subject = buildSubject(
    isReminder ? `[Reminder] BattStat ${label}` : `BattStat ${label}`,
    device, site, firstReason
  );

  const emoji = status === 'unreachable' ? '⚫' : status === 'red' ? '🔴' : '🟡';

  return {
    subject,
    html: wrap(
      header(color, emoji, `${isReminder ? 'Reminder: ' : ''}${label} Alert`, null) +
      deviceTable(device, site, poll) +
      metricsRow(poll) +
      (reasons.length ? reasonBox(reasons, color) : '') +
      (isReminder ? noteBox('⏰ This is a reminder — the alert condition has not been resolved since first notification.') : '') +
      footer()
    )
  };
}

function buildResolvedEmail(device, site, poll, resolvedType, detail) {
  const subject = buildSubject('✅ BattStat Resolved', device, site, resolvedType);
  return {
    subject,
    html: wrap(
      header('#16a34a', '✅', 'Resolved', resolvedType) +
      deviceTable(device, site, poll) +
      metricsRow(poll) +
      reasonBox([['✅', detail || 'Condition has been resolved']], '#16a34a') +
      footer()
    )
  };
}

function buildSimpleEmail(device, site, poll, emoji, color, title, items, note) {
  const firstItem = items[0]?.[1]?.replace(/<[^>]+>/g, '') || title;
  const subject = buildSubject(`BattStat ${title}`, device, site, firstItem.length > 60 ? firstItem.slice(0,60) + '…' : firstItem);
  return {
    subject,
    html: wrap(
      header(color, emoji, title, null) +
      deviceTable(device, site, poll) +
      metricsRow(poll) +
      reasonBox(items, color) +
      (note ? noteBox(note) : '') +
      footer()
    )
  };
}

// ── Reminder summary: one email per person, grouped by site ────────────────────
const SEVERITY = ['red', 'yellow', 'unreachable'];
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function buildDigest(items) {
  // a device can be due for several reasons: list it once, at its worst severity
  const devs = new Map();
  for (const it of items) {
    const d = devs.get(it.device.id) || { ...it, reasons: [] };
    if (SEVERITY.indexOf(it.status) < SEVERITY.indexOf(d.status)) { d.status = it.status; d.label = it.label; }
    for (const r of it.reasons) if (!d.reasons.includes(r)) d.reasons.push(r);
    devs.set(it.device.id, d);
  }
  // "High temperature: 41°C" is redundant next to "High temperature: 41°C (limit 35°C)"
  for (const d of devs.values()) d.reasons = d.reasons.filter(r => !d.reasons.some(x => x !== r && x.startsWith(r)));
  const list = [...devs.values()];
  const n = (s) => list.filter(d => d.status === s).length;
  const counts = [[n('red'), 'critical'], [n('yellow'), 'warning'], [n('unreachable'), 'not responding']].filter(c => c[0]).map(c => c.join(' ')).join(', ');
  const sites = new Map();
  for (const d of list) { const k = d.site?.name || 'No site'; if (!sites.has(k)) sites.set(k, []); sites.get(k).push(d); }
  const cell = 'padding:8px 0;border-top:1px solid #e5e7eb;vertical-align:top;font-size:13px';
  const body = [...sites].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([name, ds]) => `
    <div style="padding:14px 20px 4px">
      <div style="font-size:15px;font-weight:700;color:#111;margin-bottom:6px">${esc(name)} <span style="font-weight:400;font-size:13px;color:#6b7280">${plural(ds.length, 'device')}</span></div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${ds
        .sort((a, b) => SEVERITY.indexOf(a.status) - SEVERITY.indexOf(b.status) || a.device.name.localeCompare(b.device.name, undefined, { numeric: true }))
        .map(d => `<tr>
        <td style="${cell};width:92px;font-weight:700;color:${STATUS_COLOR[d.status]}">${esc(d.label)}</td>
        <td style="${cell};color:#374151"><strong style="color:#111">${esc(d.device.name)}</strong>
          <span style="color:#6b7280">${d.device.floor ? `Floor ${esc(d.device.floor)}, ` : ''}${esc(d.device.ip)}</span>
          ${d.reasons.map(r => `<div style="margin-top:2px">${esc(r)}</div>`).join('')}</td></tr>`).join('')}</table>
    </div>`).join('');
  const url = /^https?:\/\/[^\s"'<>]+$/.test(process.env.ALLOWED_ORIGIN || '') ? process.env.ALLOWED_ORIGIN : '';
  const total = plural(list.length, 'device') + (list.length === 1 ? ' still needs attention' : ' still need attention');
  return {
    subject: `[Reminder] BattStat: ${total} (${counts})`,
    html: wrap(header(n('red') ? STATUS_COLOR.red : n('yellow') ? STATUS_COLOR.yellow : STATUS_COLOR.unreachable, '⏰', total, counts) + body
      + (url ? `<div style="padding:12px 20px 18px"><a href="${url}" style="color:#185fa5;font-size:13px">Open BattStat</a></div>` : '<div style="height:12px"></div>') + footer()),
  };
}

let _digestDown = false;   // so a long mail outage is one audit entry, not one every 10 minutes
let _retryAt = 0;   // after a mail failure, wait before trying the summary again

async function sendDigests(cfg, items, now) {
  const people = new Map(), bySite = new Map();
  for (const it of items) {
    const sid = it.device.site_id;
    if (!bySite.has(sid)) bySite.set(sid, db.getAlertRecipientsForSite(sid, cfg.recipients));
    for (const to of bySite.get(sid)) {
      const k = to.toLowerCase();
      if (!people.has(k)) people.set(k, { to, items: [] });
      people.get(k).items.push(it);
    }
  }
  let sent = 0, lastError = '';
  for (const p of people.values()) {
    const mail = buildDigest(p.items);
    try { await sendAlert({ ...cfg, recipients: p.to }, mail.subject, mail.html); sent++; }
    catch (e) { lastError = e.message; console.error(`[alerter] reminder summary to ${p.to} failed:`, e.message); }
  }
  if (people.size && !sent) {          // mail server down: nothing is marked as reminded, so it is tried again
    _retryAt = now + 600;
    if (!_digestDown) db.auditSystem('ALERT_REMINDER', `Reminder summary could not be sent, retrying every 10 minutes: ${lastError}`, false);
    _digestDown = true;
    console.error('[alerter] no reminder summary could be sent, retrying in 10 minutes:', lastError);
    return;
  }
  for (const it of items) { it.mark(); db.logAlertHistory(it.device.id, 'reminder summary', it.reasons[0] || it.label); }
  _digestDown = false;
  db.auditSystem('ALERT_REMINDER', `${items.length} open item(s), summary sent to ${sent} of ${people.size} recipient(s)`, sent === people.size);
  console.log(`[alerter] reminder summary: ${items.length} item(s), ${sent} of ${people.size} recipient(s)`);
}

async function fire(cfg, email, label, deviceName, deviceId, siteIdArg) {
  try {
    const dev = deviceId ? db.getDevice(deviceId) : null;
    const siteId = siteIdArg ?? (dev && dev.site_id);
    const to = db.getAlertRecipientsForSite(siteId, cfg.recipients);
    if (!to.length) throw new Error('No recipients for this site');
    await sendAlert({ ...cfg, recipients: to.join(',') }, email.subject, email.html);
    if (deviceId) db.logAlertHistory(deviceId, label, email.subject);
    db.auditSystem('ALERT_EMAIL', `${email.subject} (sent to ${to.length})`);
    console.log(`[alerter] ${label}: ${deviceName} — ${email.subject}`);
  } catch (e) {
    db.auditSystem('ALERT_EMAIL', `${deviceName}, ${label}: ${e.message}`, false);
    console.error(`[alerter] Failed to send ${label} for ${deviceName}:`, e.message);
    if (deviceId) db.logAlertHistory(deviceId, `${label} (send failed)`, e.message);
  }
}

// Scheduled reminders can mean many emails at once. Never let the next poll start a second
// check while one is still sending, or devices still in the queue would be emailed twice.
let _running = false;
async function runAlertCheck(pollResults) {
  if (_running) return;
  _running = true;
  try { await checkAll(pollResults); } finally { _running = false; }
}

async function checkAll(pollResults) {
  const cfg = db.getAlertConfig();
  if (!cfg || !cfg.enabled) return;
  _warnDays = cfg.battery_warn_days || 60;

  const sites   = db.getSites();
  const devices = db.getDevices();
  const now     = Math.floor(Date.now() / 1000);
  // first alert goes out straight away; repeats follow the interval or the weekly schedule
  const due = (last, intervalSec) => !last || schedule.reminderDue(cfg, last, now, intervalSec);

  const reminders = [];   // repeats are collected here and sent as one summary per person
  const remind = (device, site, status, label, reasons, mark) => { if (now >= _retryAt) reminders.push({ device, site, status, label, reasons, mark }); };

  const silenced = require('./silence').active();

  for (const result of pollResults) {
    const device = devices.find(d => d.id === result.device_id);
    if (!device) continue;
    const site  = sites.find(s => s.id === device.site_id);
    const poll  = result;
    const reachable = !!poll.reachable;

    // Maintenance: no alerts at all. Keep the bookkeeping current, so that work on the UPS
    // (unplugging it, a self-test) is not reported afterwards, and start fresh when it ends.
    if (silenced[device.id]?.maint) {
      const st = db.getAlertState(device.id);
      if (st) {
        if (st.alerted_status) db.clearAlertState(device.id);
        if (st.on_battery_since) db.clearAlertStateField(device.id, 'on_battery_since');
        if (st.not_charging_at) db.clearAlertStateField(device.id, 'not_charging_at');
        if (st.consecutive_failures) db.updateAlertStateField(device.id, 'consecutive_failures', 0);
        if (reachable) {
          if (poll.last_xfer_reason) db.updateAlertStateField(device.id, 'last_xfer_reason', poll.last_xfer_reason);
          if (poll.self_test_result) db.updateAlertStateField(device.id, 'last_self_test', poll.self_test_result);
          if (poll.batt_capacity != null) db.updateAlertStateField(device.id, 'last_capacity', poll.batt_capacity);
        }
      }
      continue;
    }
    const ackKeys = silenced[device.id]?.ack?.keys || {};
    const acked   = (k, level) => (ackKeys[k] || 0) >= level;
    const actual  = battStatusFromPoll(poll);
    const status  = battStatusFromPoll(poll, acked);

    db.upsertAlertState(device.id, status, reachable);
    let state = db.getAlertState(device.id);

    // ── Power: on battery / back on line / brief event ─────────────────────
    if (reachable) {
      const reason  = poll.last_xfer_reason || null;
      const testing = poll.output_status === 'Battery test' || (poll.output_status === 'On battery' && reason === 'Self test');
      const onBatt  = poll.output_status === 'On battery' && !testing;
      const facts = [
        reason ? ['⚡', `Reason: <strong>${esc(reason)}</strong>`] : null,
        poll.batt_capacity != null ? ['🔋', `Battery charge: ${poll.batt_capacity}%`] : null,
        poll.batt_run_time != null ? ['⏱️', `Estimated runtime: ${poll.batt_run_time} minutes`] : null,
        poll.output_load   != null ? ['📊', `Output load: ${poll.output_load}%`] : null,
      ].filter(Boolean);

      if (onBatt) {
        // Every outage alerts, whatever the reason was last time
        if (!state?.on_battery_since) {
          const email = buildSimpleEmail(device, site, poll, '⚡', '#dc2626', 'UPS On Battery Power', facts,
            '⚠️ The UPS is running on battery. Check the power source immediately.');
          await fire(cfg, email, 'power event', device.name, device.id);
          db.updateAlertStateField(device.id, 'on_battery_since', now);
        }
      } else if (state?.on_battery_since && !testing && poll.output_status) {
        if (cfg.alert_recovery) {
          const min = Math.max(1, Math.round((now - state.on_battery_since) / 60));
          const email = buildResolvedEmail(device, site, poll, 'Back on Line Power', `UPS has transferred back to utility power after about ${min} minute${min === 1 ? '' : 's'} on battery`);
          await fire(cfg, email, 'recovery', device.name, device.id);
        }
        db.clearAlertStateField(device.id, 'on_battery_since');
      } else if (reason && state?.last_xfer_reason && reason !== state.last_xfer_reason && POWER_EVENT_REASONS.has(reason)) {
        // It switched to battery and back between two polls (or this card doesn't report its output state)
        const email = buildSimpleEmail(device, site, poll, '⚡', '#d97706', 'Power Event', facts,
          poll.output_status ? 'The UPS switched to battery briefly and is back on line power.' : 'The UPS reported a power event. This card does not report whether it is still on battery.');
        await fire(cfg, email, 'power event', device.name, device.id);
      }
      if (reason && reason !== state?.last_xfer_reason) db.updateAlertStateField(device.id, 'last_xfer_reason', reason);
      state = db.getAlertState(device.id);
    }

    if (!reachable) {
      const failures = state?.consecutive_failures || 0;
      if (failures < OFFLINE_THRESHOLD) continue;
    }

    // ── Self-test failure ──────────────────────────────────────────────────
    if (reachable && cfg.alert_self_test_fail && poll.self_test_result === 'Fail' && !acked('selftest', 2)) {
      const lastSelfTest = state?.last_self_test;
      if (lastSelfTest !== 'Fail') {
        const email = buildSimpleEmail(device, site, poll, '🧪', '#dc2626', 'Self-Test Failed',
          [['🧪', 'UPS self-test returned a failure result'],
           poll.self_test_date ? ['📅', `Test date: ${esc(poll.self_test_date)}`] : null,
           poll.batt_capacity !== null ? ['🔋', `Battery charge: ${poll.batt_capacity}%`] : null].filter(Boolean),
          '⚠️ A failed self-test may indicate the battery needs replacement.');
        await fire(cfg, email, 'self-test fail', device.name, device.id);
      }
      db.updateAlertStateField(device.id, 'last_self_test', 'Fail');
    } else if (reachable && poll.self_test_result && poll.self_test_result !== 'Fail') {
      db.updateAlertStateField(device.id, 'last_self_test', poll.self_test_result);
    }

    // ── Not charging (capacity declining) ──────────────────────────────────
    if (reachable && cfg.alert_not_charging && !acked('charging', 1) && poll.batt_capacity !== null) {
      const lastCap = state?.last_capacity;
      const notChargingAt = state?.not_charging_at;
      if (lastCap !== null && lastCap !== undefined && poll.batt_capacity < lastCap - 5) {
        // Capacity dropped 5+ points since last poll
        if (!notChargingAt) {
          db.updateAlertStateField(device.id, 'not_charging_at', now);
        } else if ((now - notChargingAt) > 3600 && due(state.last_alerted_at)) {
          const email = buildSimpleEmail(device, site, poll, '📉', '#d97706', 'Battery Not Charging',
            [['📉', `Capacity dropped from ${lastCap}% to ${poll.batt_capacity}%`],
             poll.batt_run_time !== null ? ['⏱️', `Current runtime: ${poll.batt_run_time} minutes`] : null].filter(Boolean),
            '⚠️ The battery capacity is declining. The battery may not be charging properly.');
          await fire(cfg, email, 'not charging', device.name, device.id);
        }
      } else {
        db.clearAlertStateField(device.id, 'not_charging_at');
      }
      db.updateAlertStateField(device.id, 'last_capacity', poll.batt_capacity);
      state = db.getAlertState(device.id);
    }

    // ── Battery age ────────────────────────────────────────────────────────
    if (reachable && cfg.alert_battery_age && !acked('replace', 1) && device.battery_installed) {
      const installedDate = new Date(device.battery_installed);
      if (!isNaN(installedDate)) {
        const ageYears = (Date.now() - installedDate) / (365.25 * 24 * 3600 * 1000);
        const maxYears = parseFloat(cfg.battery_age_years) || 4.0;
        if (ageYears >= maxYears) {
          const lastAlerted = state?.age_alerted_at || 0;
          if (due(lastAlerted, 7 * 86400)) { // weekly, or on the reminder schedule
            const mark = () => db.updateAlertStateField(device.id, 'age_alerted_at', now);
            if (lastAlerted) remind(device, site, 'yellow', 'Warning', [`Battery is ${ageYears.toFixed(1)} years old (limit ${maxYears}), installed ${device.battery_installed}`], mark);
            else {
            const email = buildSimpleEmail(device, site, poll, '🗓️', '#d97706', 'Battery Age Exceeded',
              [['🗓️', `Battery installed: ${esc(device.battery_installed)}`],
               ['📊', `Age: ${ageYears.toFixed(1)} years (threshold: ${maxYears} years)`],
               device.part_number ? ['🔩', `Replacement part: ${esc(device.part_number)}`] : null].filter(Boolean),
              `⚠️ This battery has exceeded the recommended replacement interval of ${maxYears} years.`);
            await fire(cfg, email, 'battery age', device.name, device.id);
            mark();
            }
            state = db.getAlertState(device.id);
          }
        }
      }
    }

    // ── High load ──────────────────────────────────────────────────────────
    if (reachable && cfg.alert_high_load && poll.output_load !== null) {
      const threshold = parseInt(cfg.high_load_threshold) || 80;
      const loadAlertedAt = state?.load_alerted_at || 0;
      if (poll.output_load >= threshold && due(loadAlertedAt) && !acked('load', 1)) {
        const mark = () => db.updateAlertStateField(device.id, 'load_alerted_at', now);
        if (loadAlertedAt) remind(device, site, 'yellow', 'Warning', [`High output load: ${poll.output_load}% (limit ${threshold}%)`], mark);
        else {
        const email = buildSimpleEmail(device, site, poll, '📊', '#d97706', 'High Output Load',
          [['📊', `Output load: <strong>${poll.output_load}%</strong> (threshold: ${threshold}%)`],
           poll.batt_capacity !== null ? ['🔋', `Battery charge: ${poll.batt_capacity}%`] : null,
           poll.batt_run_time  !== null ? ['⏱️', `Estimated runtime: ${poll.batt_run_time} minutes`] : null].filter(Boolean),
          '⚠️ High load increases battery drain rate and reduces runtime in the event of a power failure.');
        await fire(cfg, email, 'high load', device.name, device.id);
        mark();
        }
        state = db.getAlertState(device.id);
      } else if (poll.output_load < threshold) {
        db.clearAlertStateField(device.id, 'load_alerted_at');
      }
    }

    // ── High temperature ───────────────────────────────────────────────────
    if (reachable && cfg.alert_high_temp && poll.batt_temperature !== null) {
      const threshold = parseInt(cfg.high_temp_threshold) || 35;
      const tempAlertedAt = state?.temp_alerted_at || 0;
      if (poll.batt_temperature >= threshold && due(tempAlertedAt) && !acked('temp', 1)) {
        const mark = () => db.updateAlertStateField(device.id, 'temp_alerted_at', now);
        if (tempAlertedAt) remind(device, site, 'yellow', 'Warning', [`High temperature: ${poll.batt_temperature}°C (limit ${threshold}°C)`], mark);
        else {
        const email = buildSimpleEmail(device, site, poll, '🌡️', '#d97706', 'High Temperature',
          [['🌡️', `Battery temperature: <strong>${poll.batt_temperature}°C</strong> (threshold: ${threshold}°C)`],
           poll.batt_capacity !== null ? ['🔋', `Battery charge: ${poll.batt_capacity}%`] : null].filter(Boolean),
          '⚠️ Elevated temperature reduces battery life and increases the risk of failure.');
        await fire(cfg, email, 'high temp', device.name, device.id);
        mark();
        }
        state = db.getAlertState(device.id);
      } else if (poll.batt_temperature < threshold) {
        db.clearAlertStateField(device.id, 'temp_alerted_at');
      }
    }

    // ── Status alert (critical / warning / offline) ────────────────────────
    const needsAlert = (status === 'red' && cfg.alert_critical) ||
                       (status === 'yellow' && cfg.alert_warning) ||
                       (status === 'unreachable' && cfg.alert_offline);

    // Only acknowledged problems are left: say nothing, but not "resolved" either
    if (actual !== 'green' && status === 'green') {
      if (state?.alerted_status && state.alerted_status !== 'acked') db.updateAlertStateField(device.id, 'alerted_status', 'acked');
      continue;
    }

    if (!needsAlert) {
      // Send resolved email if previously alerted and now healthy
      if (state?.alerted_status && state.alerted_status !== 'age' && cfg.alert_recovery && status === 'green') {
        const prevLabel = STATUS_LABEL[state.alerted_status] || state.alerted_status;
        const email = buildResolvedEmail(device, site, poll, `Recovered from ${prevLabel}`,
          `Device is now healthy. All monitored metrics are within normal thresholds.`);
        await fire(cfg, email, 'resolved', device.name, device.id);
      }
      if (state?.alerted_status) db.clearAlertState(device.id);
      continue;
    }

    const alreadyAlerted = state?.alerted_status === status;
    const reminderDue    = alreadyAlerted && schedule.reminderDue(cfg, state.last_alerted_at, now);

    if (reminderDue) {
      const noSnmp = status === 'unreachable' && String(poll.raw_error || '').startsWith('SNMP not responding (device is up');
      remind(device, site, status, noSnmp ? 'No SNMP' : STATUS_LABEL[status], statusReasons(poll, status).map(x => x[1]), () => db.markAlerted(device.id, status));
    } else if (!alreadyAlerted) {
      const label = STATUS_LABEL[status];
      const email = buildStatusEmail(device, site, poll, status, false);
      await fire(cfg, email, `status ${label}`, device.name, undefined, device.site_id);
      db.markAlerted(device.id, status);
    }
  }

  if (reminders.length) await sendDigests(cfg, reminders, now);
}

module.exports = { runAlertCheck, buildDigest };
