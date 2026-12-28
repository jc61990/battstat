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
  if (!db.getSite(site_id)) return err(res, 'Site not found', 404);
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
  if (!db.getDevice(req.params.id)) return err(res, 'Device not found', 404);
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
  if (!db.getDevice(req.params.id)) return err(res, 'Device not found', 404);
  try {
    db.deleteDevice(req.params.id);
    db.auditLog(req.session.username, req.ip, 'DELETE_DEVICE', req.params.id, '', true);
    ok(res, null);
  } catch (e) { err(res, e.message); }
});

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

router.get('/poll/latest',         requireAuth,          (req, res) => ok(res, db.getLatestPollAll()));
router.get('/poll/history/:id',    requireAuth,          (req, res) => {
  const limit = Math.min(parseInt(req.query.limit)||288, 1440);
  ok(res, db.getPollHistory(req.params.id, limit));
});
router.post('/poll/device/:id',    requirePerm('can_poll'), async (req, res) => {
  if (!db.getDevice(req.params.id)) return err(res, 'Device not found', 404);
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
router.get('/alert/config', requirePerm('can_manage_snmp'), (req, res) => {
  const cfg = db.getAlertConfig();
  ok(res, { ...cfg, smtp_pass: cfg.smtp_pass ? '********' : '' });
});

router.post('/alert/config', requirePerm('can_manage_snmp'), async (req, res) => {
  try {
    const saved = db.saveAlertConfig(req.body);
    db.auditLog(req.session.username, req.ip, 'UPDATE_ALERT_CONFIG', 'alert', '', true);
    ok(res, { ...saved, smtp_pass: saved.smtp_pass ? '********' : '' });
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
  const { syncLdapUsers } = require('./auth/ldap');
  const r = await syncLdapUsers();
  if (!r.ok) return err(res, r.error);
  db.auditLog(req.session.username, req.ip, 'SYNC_LDAP_USERS', 'alert', `${r.updated} updated, ${r.missing} not found`, true);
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
  } catch (e) { err(res, e.message); }
});

module.exports = router;
