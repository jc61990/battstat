'use strict';

const express = require('express');
const router  = express.Router();
const db      = require('./db');
const { requireAuth, requirePerm } = require('./auth/middleware');
const { restartPoller, pollSingleDevice } = require('./poller');

function ok(res, data)           { res.json({ ok: true, data }); }
function err(res, msg, code=400) { res.status(code).json({ ok: false, error: msg }); }

const APP_VERSION = require('./package.json').version;
router.get('/status', requireAuth, (req, res) => ok(res, { status: 'running', version: APP_VERSION, time: new Date().toISOString() }));

// Returns the list of site IDs this session is allowed to see, or null for unrestricted
function getAllowedSites(session) {
  return db.getAllowedSiteIds(session.user_id, session.user_type, session.role_id);
}

const canSeeSite = (req, siteId) => { const a = getAllowedSites(req.session); return !a || a.includes(Number(siteId)); };
// Look up a device only if this user may see its site. "Not found" either way, so ids can't be probed.
function visibleDevice(req, id) {
  const d = db.getDevice(id);
  return d && canSeeSite(req, d.site_id) ? d : null;
}

const validHost = (v) => !!require('net').isIP(v) || /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(v);

router.get('/sites', requireAuth, (req, res) => {
  const allowed = getAllowedSites(req.session);
  const sites = db.getSites();
  ok(res, allowed ? sites.filter(s => allowed.includes(s.id)) : sites);
});
router.post('/sites',     requirePerm('can_manage_sites'), (req, res) => {
  const { name, location } = req.body;
  if (!name?.trim()) return err(res, 'name is required');
  try {
    const s = db.createSite(name.trim(), location);
    db.auditLog(req.session.username, req.ip, 'CREATE_SITE', name, '', true);
    ok(res, s);
  } catch (e) { err(res, e.message); }
});
router.put('/sites/:id',  requirePerm('can_manage_sites'), (req, res) => {
  const { name, location } = req.body;
  if (!name?.trim()) return err(res, 'name is required');
  if (!db.getSite(req.params.id)) return err(res, 'Site not found', 404);
  try {
    const s = db.updateSite(req.params.id, name.trim(), location);
    db.auditLog(req.session.username, req.ip, 'UPDATE_SITE', name, '', true);
    ok(res, s);
  } catch (e) { err(res, e.message); }
});
router.delete('/sites/:id', requirePerm('can_manage_sites'), (req, res) => {
  if (!db.getSite(req.params.id)) return err(res, 'Site not found', 404);
  const only = db.rolesOnlyOnSite(req.params.id);
  if (only.length) return err(res, `Role ${only.join(', ')} is limited to only this site and would gain access to every site. Change the role first.`);
  try {
    db.deleteSite(req.params.id);
    db.auditLog(req.session.username, req.ip, 'DELETE_SITE', req.params.id, '', true);
    ok(res, null);
  } catch (e) { err(res, e.message); }
});

router.get('/devices', requireAuth, (req, res) => {
  const allowed = getAllowedSites(req.session);
  const siteFilter = req.query.site_id || null;
  // If restricted, only return devices from allowed sites
  if (allowed) {
    const effectiveSites = siteFilter
      ? (allowed.includes(parseInt(siteFilter)) ? [parseInt(siteFilter)] : [])
      : allowed;
    const devices = effectiveSites.flatMap(sid => db.getDevices(sid));
    return ok(res, devices);
  }
  ok(res, db.getDevices(siteFilter));
});
router.get('/devices/:id', requireAuth, (req, res) => {
  const d = db.getDevice(req.params.id);
  if (!d) return err(res, 'Not found', 404);
  // Check site access
  const allowed = getAllowedSites(req.session);
  if (allowed && !allowed.includes(d.site_id)) return err(res, 'Not found', 404);
  ok(res, d);
});
router.post('/devices',     requirePerm('can_edit_devices'), (req, res) => {
  const { site_id, name, ip } = req.body;
  if (!site_id || !name?.trim() || !ip?.trim()) return err(res, 'site_id, name and ip are required');
  if (!validHost(ip.trim())) return err(res, 'IP address or hostname is not valid');
  req.body.ip = ip.trim();
  if (!db.getSite(site_id) || !canSeeSite(req, site_id)) return err(res, 'Site not found', 404);
  try {
    const d = db.createDevice(req.body);
    db.auditLog(req.session.username, req.ip, 'CREATE_DEVICE', name, ip, true);
    ok(res, d);
  } catch (e) {
    if (e.message.includes('UNIQUE')) return err(res, 'A device with that IP already exists');
    err(res, e.message);
  }
});
router.put('/devices/:id',  requirePerm('can_edit_devices'), (req, res) => {
  const { site_id, name, ip } = req.body;
  if (!site_id || !name?.trim() || !ip?.trim()) return err(res, 'site_id, name and ip are required');
  if (!validHost(ip.trim())) return err(res, 'IP address or hostname is not valid');
  req.body.ip = ip.trim();
  if (!visibleDevice(req, req.params.id)) return err(res, 'Device not found', 404);
  if (!db.getSite(site_id) || !canSeeSite(req, site_id)) return err(res, 'Site not found', 404);
  try {
    const d = db.updateDevice(req.params.id, req.body);
    db.auditLog(req.session.username, req.ip, 'UPDATE_DEVICE', name, ip, true);
    ok(res, d);
  } catch (e) {
    if (e.message.includes('UNIQUE')) return err(res, 'A device with that IP already exists');
    err(res, e.message);
  }
});
router.delete('/devices/:id', requirePerm('can_edit_devices'), (req, res) => {
  if (!visibleDevice(req, req.params.id)) return err(res, 'Device not found', 404);
  try {
    db.deleteDevice(req.params.id);
    db.auditLog(req.session.username, req.ip, 'DELETE_DEVICE', req.params.id, '', true);
    ok(res, null);
  } catch (e) { err(res, e.message); }
});

// Acknowledge problems / maintenance mode
router.get('/silences', requireAuth, (req, res) => {
  const all = require('./silence').active(), allowed = getAllowedSites(req.session), out = {};
  for (const [id, s] of Object.entries(all)) { const d = db.getDevice(id); if (d && (!allowed || allowed.includes(d.site_id))) out[id] = s; }
  ok(res, out);
});
const silenceNote = (v) => String(v ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 200);
router.post('/devices/:id/ack', requirePerm('can_edit_devices'), (req, res) => {
  const d = visibleDevice(req, req.params.id), days = Number(req.body?.days), S = require('./silence');
  if (!d) return err(res, 'Device not found', 404);
  if (!Number.isInteger(days) || days < 1 || days > 365) return err(res, 'Enter a whole number of days from 1 to 365');
  const note = silenceNote(req.body.note);
  try { S.acknowledge(d, { days, note, user: req.session.username }); } catch (e) { return err(res, e.message); }
  db.auditLog(req.session.username, req.ip, 'ACKNOWLEDGE_ALERT', d.name, `${d.name}, ${days} day(s)${note ? ': ' + note : ''}`, true);
  S.publish([d.id]);
  ok(res, S.item(d.id));
});
router.post('/devices/:id/maintenance', requirePerm('can_edit_devices'), (req, res) => {
  const d = visibleDevice(req, req.params.id), hours = Number(req.body?.hours), S = require('./silence');
  if (!d) return err(res, 'Device not found', 404);
  if (!Number.isFinite(hours) || hours < 0.25 || hours > S.MAX_HOURS) return err(res, 'Maintenance must last between 15 minutes and 365 days');
  const note = silenceNote(req.body.note), list = req.body.whole_site === true ? db.getDevices(d.site_id) : [d];
  for (const x of list) S.startMaintenance(x, { hours, note, user: req.session.username });
  const until = new Date(Date.now() + hours * 3600000).toLocaleString();
  db.auditLog(req.session.username, req.ip, 'MAINTENANCE_START', d.name, `${list.length > 1 ? `${list[0].site_name}, all ${list.length} devices` : d.name}, until ${until}${note ? ': ' + note : ''}`, true);
  S.publish(list.map(x => x.id));
  ok(res, { devices: list.length });
});
for (const [route, kind, action] of [['ack', 'ack', 'ACKNOWLEDGE_REMOVED'], ['maintenance', 'maint', 'MAINTENANCE_END']]) {
  router.delete('/devices/:id/' + route, requirePerm('can_edit_devices'), (req, res) => {
    const d = visibleDevice(req, req.params.id), S = require('./silence');
    if (!d) return err(res, 'Device not found', 404);
    const list = (kind === 'maint' && req.query.whole_site === '1' ? db.getDevices(d.site_id) : [d]).filter(x => S.end(x, kind, req.session.username));
    if (list.length) db.auditLog(req.session.username, req.ip, action, d.name, list.length > 1 ? `${list[0].site_name}, ${list.length} devices` : d.name, true);
    S.publish(list.map(x => x.id));
    ok(res, { devices: list.length });
  });
}

// System / admin diagnostics (administrators only)
router.get('/system/info', requirePerm('can_manage_users'), async (req, res) => {
  try {
    const sys = require('./system');
    const cfg = db.getSnmpConfig();
    ok(res, await sys.getSystemInfo({ wsClients: require('./poller').getWsClientCount(), pollInterval: cfg && cfg.poll_interval_s }));
  } catch (e) { err(res, e.message, 500); }
});
router.get('/system/version', requirePerm('can_manage_users'), async (req, res) => {
  try { ok(res, await require('./system').checkVersion(req.query.refresh === '1')); }
  catch (e) { err(res, e.message, 500); }
});
// ── Database tools (administrators only) ─────────────────────────────────────
const adm = requirePerm('can_manage_users');
const xr  = (req, res, next) => req.get('X-Requested-With') === 'BattStat' ? next() : err(res, 'Missing request header', 403);
const dbt = () => require('./dbtools');
const aud = (req, action, detail, okFlag = true) => db.auditLog(req.session.username, req.ip, action, detail || '', '', okFlag);
router.get('/system/db', adm, (req, res) => { try { ok(res, dbt().getStatus()); } catch (e) { err(res, e.message, 500); } });
router.post('/system/db/backup', adm, xr, async (req, res) => {
  try { const r = await dbt().createBackup('manual'); dbt().pruneBackups(); aud(req, 'DB_BACKUP', r.name); ok(res, r); }
  catch (e) { aud(req, 'DB_BACKUP', e.message, false); err(res, e.message); }
});
router.get('/system/db/backup/:name', adm, (req, res) => {
  try {
    const p = dbt().backupPath(req.params.name);
    if (!require('fs').existsSync(p)) return err(res, 'Not found', 404);
    aud(req, 'DB_DOWNLOAD', req.params.name);
    res.setHeader('Cache-Control', 'no-store');
    res.download(p, req.params.name);
  } catch (e) { err(res, e.message); }
});
router.delete('/system/db/backup/:name', adm, xr, (req, res) => {
  try { dbt().deleteBackup(req.params.name); aud(req, 'DB_BACKUP_DELETE', req.params.name); ok(res, true); }
  catch (e) { err(res, 'Could not delete backup'); }
});
router.post('/system/db/upload', adm, xr, async (req, res) => {
  try { const r = await dbt().receiveUpload(req); aud(req, 'DB_UPLOAD', r.name); ok(res, r); }
  catch (e) { aud(req, 'DB_UPLOAD', e.message, false); if (!res.headersSent) err(res, e.message); }
});
router.post('/system/db/restore', adm, xr, async (req, res) => {
  const { name, confirm } = req.body || {};
  if (confirm !== 'RESTORE') return err(res, 'Type RESTORE to confirm');
  try {
    const r = await dbt().stageRestore(name, req.session.username);
    aud(req, 'DB_RESTORE', name);
    ok(res, { ...r, restarting: true });
    // let the response flush, then exit; systemd restarts the service and restore-boot.js swaps the file
    setTimeout(() => process.exit(75), 1500);
  } catch (e) { aud(req, 'DB_RESTORE', e.message, false); err(res, e.message); }
});
router.post('/system/db/compact', adm, xr, async (req, res) => {
  try { const r = await dbt().compact(req.body && req.body.prune_days); aud(req, 'DB_COMPACT', `${r.before}->${r.after} bytes, pruned ${r.pruned_rows}`); ok(res, r); }
  catch (e) { aud(req, 'DB_COMPACT', e.message, false); err(res, e.message); }
});
router.post('/system/db/check', adm, xr, async (req, res) => {
  try { ok(res, await dbt().integrityCheck()); } catch (e) { err(res, e.message); }
});

// ── SSL certificates (administrators only) ───────────────────────────────────
const ssl = () => require('./sslmgr');
router.get('/system/ssl', adm, async (req, res) => { try { ok(res, await ssl().status()); } catch (e) { err(res, e.message, 500); } });
router.post('/system/ssl/import', adm, xr, async (req, res) => {
  try {
    const b = req.body || {};
    const r = b.pfx_base64 ? await ssl().importPfx(b) : ssl().importPem(b);
    aud(req, 'SSL_IMPORT', `${r.name} (${r.fingerprint})`); ok(res, r);
  } catch (e) { aud(req, 'SSL_IMPORT', e.message, false); err(res, e.message); }
});
router.post('/system/ssl/select', adm, xr, (req, res) => {
  try { const m = ssl().select(String((req.body || {}).id)); aud(req, 'SSL_SELECT', m.name); ok(res, m); } catch (e) { err(res, e.message); }
});
router.post('/system/ssl/reload', adm, xr, (req, res) => {
  try { const r = ssl().requestReload(); aud(req, 'SSL_RELOAD', r.id); ssl().auditOutcome(r.nonce); ok(res, r); } catch (e) { aud(req, 'SSL_RELOAD', e.message, false); err(res, e.message); }
});
router.delete('/system/ssl/:id', adm, xr, (req, res) => {
  try { ssl().remove(req.params.id); aud(req, 'SSL_DELETE', req.params.id); ok(res, true); } catch (e) { err(res, e.message); }
});

router.get('/system/changelog', requirePerm('can_manage_users'), (req, res) => {
  const sys = require('./system');
  ok(res, { entries: sys.getChangelog(), build: sys.getBuildInfo() });
});

// ICMP ping status (never alerts). Filtered to the sites this user may see.
router.get('/ping/latest', requireAuth, (req, res) => {
  const allowed = getAllowedSites(req.session);
  const rows = db.getPingStatusAll().filter(r => !allowed || allowed.includes(r.site_id));
  ok(res, rows);
});
router.post('/devices/:id/ping', requirePerm('can_poll'), async (req, res) => {
  const id = parseInt(req.params.id);
  const d = db.getDevice(id);
  const allowed = getAllowedSites(req.session);
  if (!d || (allowed && !allowed.includes(d.site_id))) return err(res, 'Not found', 404);
  try {
    const r = await require('./pinger').pingNow(id);
    db.auditLog(req.session.username, req.ip, 'PING_DEVICE', d.name, d.ip, true);
    ok(res, r);
  } catch (e) { err(res, e.message, e.message.startsWith('Please wait') ? 429 : 400); }
});

router.get('/poll/latest',         requireAuth,          (req, res) => {
  const allowed = getAllowedSites(req.session);
  if (!allowed) return ok(res, db.getLatestPollAll());
  const mine = new Set(allowed.flatMap(s => db.getDevices(s)).map(d => d.id));
  ok(res, db.getLatestPollAll().filter(p => mine.has(p.device_id)));
});
router.get('/poll/history/:id',    requireAuth,          (req, res) => {
  if (!visibleDevice(req, req.params.id)) return err(res, 'Not found', 404);
  const limit = Math.max(1, Math.min(parseInt(req.query.limit)||288, 1440));
  ok(res, db.getPollHistory(req.params.id, limit));
});
router.post('/poll/device/:id',    requirePerm('can_poll'), async (req, res) => {
  if (!visibleDevice(req, req.params.id)) return err(res, 'Device not found', 404);
  try { ok(res, await pollSingleDevice(req.params.id)); }
  catch (e) { err(res, e.message); }
});

router.get('/snmp/config',  requirePerm('can_manage_snmp'), (req, res) => {
  const cfg = db.getSnmpConfig();
  ok(res, { ...cfg, auth_key: cfg.auth_key ? '********' : '', priv_key: cfg.priv_key ? '********' : '' });
});
router.post('/snmp/config', requirePerm('can_manage_snmp'), (req, res) => {
  try {
    const saved = db.saveSnmpConfig(req.body);
    restartPoller();
    db.auditLog(req.session.username, req.ip, 'UPDATE_SNMP_CONFIG', 'snmp', '', true);
    ok(res, { ...saved, auth_key: saved.auth_key ? '********' : '', priv_key: saved.priv_key ? '********' : '' });
  } catch (e) { err(res, e.message); }
});

router.get('/devices/:id/alert-history', requireAuth, (req, res) => {
  const d = db.getDevice(req.params.id);
  if (!d) return err(res, 'Not found', 404);
  const allowed = getAllowedSites(req.session);
  if (allowed && !allowed.includes(d.site_id)) return err(res, 'Not found', 404);
  ok(res, db.getAlertHistory(req.params.id, 10));
});

router.post('/snmp/bulk-version', requirePerm('can_manage_snmp'), (req, res) => {
  const { version } = req.body;
  const valid = ['auto', 'v3', 'v2c', 'v1'];
  if (!valid.includes(version)) return err(res, 'Invalid version');
  try {
    const count = db.setAllDevicesSnmpVersion(version);
    db.auditLog(req.session.username, req.ip, 'BULK_SNMP_VERSION', version, `${count} devices`, true);
    ok(res, { count });
  } catch (e) { err(res, e.message); }
});

// Battery lifecycle settings needed by the dashboard (any logged-in user)
router.get('/settings/battery', requireAuth, (req, res) => {
  const c = db.getAlertConfig() || {};
  ok(res, { life_years: c.battery_age_years || 4, warn_days: c.battery_warn_days || 60 });
});

// ── Alert config ──────────────────────────────────────────────────────────────
const alertCfgView = (cfg) => {
  const why = cfg.smtp_tls_verify ? '' : db.getSetting('smtp_verify_problem', '');
  const relay = require('./mailer').isPlainRelay(cfg, why);
  return {
  ...cfg, smtp_pass: cfg.smtp_pass ? '********' : '',
  next_reminder: require('./schedule').nextSlot(cfg, Math.floor(Date.now() / 1000)),
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  smtp_verify_problem: relay ? '' : why, smtp_plain_relay: relay,
  };
};
router.get('/alert/config', requirePerm('can_manage_snmp'), (req, res) => {
  const cfg = db.getAlertConfig();
  ok(res, alertCfgView(cfg));
});

router.post('/alert/config', requirePerm('can_manage_snmp'), async (req, res) => {
  try {
    const b = req.body || {}, cur = db.getAlertConfig();
    // never send the stored password to a mail server or account it was not saved for
    if (cur.smtp_pass && b.smtp_user && (!b.smtp_pass || b.smtp_pass === '********') && ((b.smtp_host || '') !== cur.smtp_host || b.smtp_user !== cur.smtp_user))
      return err(res, 'Enter the SMTP password again when changing the mail server or username');
    const saved = db.saveAlertConfig(b);
    if (saved.smtp_tls_verify !== cur.smtp_tls_verify || saved.smtp_host !== cur.smtp_host) {   // the admin has decided: don't change it for them
      db.setSetting('smtp_verify_checked', '1'); db.setSetting('smtp_verify_problem', '');
    }
    db.auditLog(req.session.username, req.ip, 'UPDATE_ALERT_CONFIG', 'alert', '', true);
    ok(res, alertCfgView(saved));
  } catch (e) { err(res, e.message); }
});

// Per-user, per-site alert subscriptions (local + LDAP users)
router.get('/alert/subscribers', requirePerm('can_manage_snmp'), (req, res) => {
  ok(res, db.getAlertSubscriberList());
});
router.post('/alert/subscribers', requirePerm('can_manage_snmp'), (req, res) => {
  try {
    db.saveAlertSubscribers(req.body.subscribers);
    db.auditLog(req.session.username, req.ip, 'UPDATE_ALERT_SUBSCRIBERS', 'alert', '', true);
    ok(res, db.getAlertSubscriberList());
  } catch (e) { err(res, e.message); }
});
router.post('/alert/subscribers/sync-ldap', requirePerm('can_manage_snmp'), async (req, res) => {
  const { syncLdapUsers, describeSync } = require('./auth/ldap');
  const r = await syncLdapUsers();
  db.auditLog(req.session.username, req.ip, 'SYNC_LDAP_USERS', 'alert', describeSync(r), r.ok);
  if (!r.ok) return err(res, r.error);
  ok(res, { ...r, users: db.getAlertSubscriberList() });
});
router.post('/alert/subscribers/add-ldap', requirePerm('can_manage_snmp'), async (req, res) => {
  const username = String(req.body.username || '').trim();
  if (!/^[A-Za-z0-9._\-@\\]{1,128}$/.test(username)) return err(res, 'Invalid username');
  db.addLdapUserManually(username, '');
  try { await require('./auth/ldap').syncLdapUsers([username]); } catch (_) {}
  ok(res, db.getAlertSubscriberList());
});

router.post('/alert/test', requirePerm('can_manage_snmp'), async (req, res) => {
  try {
    const { testSmtp } = require('./mailer');
    const cfg = db.getAlertConfig();
    if (!cfg.smtp_host) return err(res, 'SMTP not configured');
    cfg.recipients = db.getAlertRecipientsForSite(null, cfg.recipients).join(',');
    await testSmtp(cfg);
    ok(res, { message: 'Test email sent' });
  } catch (e) { err(res, require('./mailer').certProblem(e) || e.message); }
});

module.exports = router;
