'use strict';
// Acknowledged problems and maintenance mode.
// Acknowledge covers only the problems a device has at that moment: a new or worse one still alerts.
// Maintenance silences everything on a device until it ends.
const db = require('./db');

const now = () => Math.floor(Date.now() / 1000);
const CLEARED_AFTER = 3600;   // a problem must stay away this long before it counts as fixed (stops flapping values from alerting again)
const MAX_HOURS = 365 * 24;

// Every problem a device has: name -> 1 (warning) or 2 (critical). Limits match the dashboard and alerter.js.
function problems(poll, device, cfg = {}, st = {}) {
  const out = {}, add = (k, level) => { out[k] = Math.max(out[k] || 0, level); };
  if (!poll || !poll.reachable) return { offline: 2 };
  const { batt_capacity: cap, batt_temperature: temp, batt_run_time: rt, batt_status: bs, output_load: load } = poll, has = (v) => v !== null && v !== undefined;
  if (poll.output_status === 'On battery' && poll.last_xfer_reason !== 'Self test') add('power', 2);
  if (has(cap)) { if (cap <= 20) add('charge', 2); else if (cap <= 40) add('charge', 1); }
  if (has(rt)) { if (rt <= 10) add('runtime', 2); else if (rt <= 20) add('runtime', 1); }
  if (has(temp)) { if (temp >= 45) add('temp', 2); else if (temp >= Math.min(40, cfg.alert_high_temp ? parseInt(cfg.high_temp_threshold) || 35 : 40)) add('temp', 1); }
  if (/low|fault|deplet/i.test(bs || '')) add('fault', 2);
  if (has(load) && cfg.alert_high_load && load >= (parseInt(cfg.high_load_threshold) || 80)) add('load', 1);
  if (poll.self_test_result === 'Fail') add('selftest', 2);
  if (st && st.not_charging_at) add('charging', 1);
  const warn = (cfg.battery_warn_days || 60) * 86400000, due = (t) => { if (!isNaN(t)) { if (t < Date.now()) add('replace', 2); else if (t - Date.now() < warn + 86400000) add('replace', 1); } };
  if (poll.batt_replace_date) due(new Date(poll.batt_replace_date).getTime());
  if (device && device.battery_installed) { const d = new Date(device.battery_installed); d.setMonth(d.getMonth() + Math.round((parseFloat(cfg.battery_age_years) || 4) * 12)); due(d.getTime()); }
  return out;
}

function view(r) {
  const keys = {};
  if (r.kind === 'ack') { try { for (const [k, v] of Object.entries(JSON.parse(r.keys))) keys[k] = v.l; } catch { /* treat as covering nothing */ } }
  return { until: r.until_ts, note: r.note, by: r.by_user, since: r.created_at, ...(r.kind === 'ack' ? { keys } : {}) };
}

// device id -> { ack, maint }, only what is in force now
function active() {
  const out = {};
  for (const r of db.getSilences()) if (r.until_ts > now()) (out[r.device_id] ??= {})[r.kind] = view(r);
  return out;
}
const item = (id, all = active()) => ({ device_id: Number(id), ack: null, maint: null, ...all[id] });

function publish(ids) {
  if (!ids.length) return;
  const all = active();
  require('./poller').broadcast('silence_update', ids.map(id => item(id, all)));
}

function acknowledge(device, { days, note, user }) {
  const st = db.getAlertState(device.id), found = problems(db.getLatestPoll(device.id), device, db.getAlertConfig() || {}, st);
  if (!Object.keys(found).length) throw new Error('This device has no problems to acknowledge');
  const keys = {}; for (const [k, l] of Object.entries(found)) keys[k] = { l, t: now() };
  db.saveSilence(device.id, 'ack', now() + days * 86400, JSON.stringify(keys), note, user);
  if (st && st.alerted_status) db.updateAlertStateField(device.id, 'alerted_status', 'acked');
  db.logAlertHistory(device.id, 'acknowledged', `By ${user} for ${days} day${days === 1 ? '' : 's'}${note ? ': ' + note : ''}`);
}

function startMaintenance(device, { hours, note, user }) {
  db.saveSilence(device.id, 'maint', now() + Math.round(hours * 3600), '{}', note, user);
  db.logAlertHistory(device.id, 'maintenance started', `By ${user} until ${new Date(now() * 1000 + hours * 3600000).toLocaleString()}${note ? ': ' + note : ''}`);
}

function end(device, kind, user) {
  if (!db.deleteSilence(device.id, kind)) return false;
  db.logAlertHistory(device.id, kind === 'ack' ? 'acknowledgement removed' : 'maintenance ended', `By ${user}`);
  return true;
}

// Forget acknowledged problems that have been fixed, so the same problem alerts again if it returns
function afterPoll(results) {
  const rows = db.getSilences().filter(r => r.kind === 'ack' && r.until_ts > now()), changed = [];
  if (!rows.length) return;
  const cfg = db.getAlertConfig() || {}, byId = new Map(results.map(r => [r.device_id, r]));
  for (const r of rows) {
    const poll = byId.get(r.device_id); if (!poll) continue;
    let keys; try { keys = JSON.parse(r.keys); } catch { keys = {}; }
    const found = problems(poll, db.getDevice(r.device_id), cfg, db.getAlertState(r.device_id));
    let dirty = false;
    for (const [k, v] of Object.entries(keys)) {
      if (!poll.reachable && k !== 'offline') { if (now() - v.t > 600) { v.t = now(); dirty = true; } continue; }   // can't tell while it is silent
      if (found[k]) { if (now() - v.t > 600) { v.t = now(); dirty = true; } }
      else if (k === 'power' || now() - v.t > CLEARED_AFTER) { delete keys[k]; dirty = true; }   // every power failure alerts
    }
    if (!dirty) continue;
    changed.push(r.device_id);
    if (Object.keys(keys).length) db.setSilenceKeys(r.device_id, JSON.stringify(keys));
    else {
      db.deleteSilence(r.device_id, 'ack');
      db.logAlertHistory(r.device_id, 'acknowledgement cleared', 'The problem is gone');
      db.auditSystem('ACK_CLEARED', `${db.getDevice(r.device_id).name}: the acknowledged problem is gone`);
    }
  }
  publish(changed);
}

function expire() {
  const gone = db.getSilences().filter(r => r.until_ts <= now());
  for (const r of gone) {
    db.deleteSilence(r.device_id, r.kind);
    const d = db.getDevice(r.device_id), what = r.kind === 'ack' ? 'Acknowledgement' : 'Maintenance';
    db.logAlertHistory(r.device_id, `${what.toLowerCase()} ended`, 'Time is up');
    db.auditSystem(r.kind === 'ack' ? 'ACK_EXPIRED' : 'MAINTENANCE_ENDED', `${d ? d.name : r.device_id}: ${what.toLowerCase()} set by ${r.by_user} has ended`);
  }
  publish([...new Set(gone.map(r => r.device_id))]);
}

function start() { setInterval(() => { try { expire(); } catch (e) { console.error('[silence]', e.message); } }, 30000).unref(); }

module.exports = { problems, active, item, publish, acknowledge, startMaintenance, end, afterPoll, expire, start, MAX_HOURS };
