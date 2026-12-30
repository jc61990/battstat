'use strict';

const express  = require('express');
const rateLimit = require('express-rate-limit');
const router   = express.Router();
const db       = require('../db');
const { authenticateLdap, diagnoseLdap } = require('./ldap');
const { requireAuth, requirePerm, getTokenFromRequest } = require('./middleware');

function ok(res, data)         { res.json({ ok: true, data }); }
function err(res, msg, code=400) { res.status(code).json({ ok: false, error: msg }); }

function setSessionCookie(res, token, expiresAt, persistent) {
  const maxAge = persistent ? (expiresAt - Math.floor(Date.now()/1000)) : undefined;
  // secure=true is only set when HTTPS=true is explicitly configured --
  // NOT based on NODE_ENV, because production deployments often use plain
  // HTTP on an internal network. Setting secure=true over HTTP causes the
  // browser to silently drop the cookie, breaking login with no error shown.
  const secure = process.env.HTTPS === 'true';
  const opts = {
    httpOnly: true,
    // Lax (not Strict) -- Strict causes browsers to withhold the cookie on
    // WebSocket upgrade requests, breaking the live update connection after login.
    // Lax still protects against CSRF for state-changing requests.
    sameSite: 'Lax',
    path:     '/',
    secure,
    ...(maxAge ? { maxAge: maxAge * 1000 } : {}),
  };
  res.cookie('battstat_session', token, opts);
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'Too many login attempts -- try again in 15 minutes' },
});

router.post('/login', loginLimiter, async (req, res) => {
  const { persistent } = req.body || {};
  const username = String(req.body?.username ?? '').slice(0, 256), password = String(req.body?.password ?? '').slice(0, 1024);
  const ip = req.ip || '';
  const ua = req.headers['user-agent'] || '';

  if (!username || !password) return err(res, 'Username and password required');

  let user = null;
  let userType = 'local';

  const localUser = db.verifyLocalUser(username, password);
  if (localUser) {
    user     = localUser;
    userType = 'local';
  } else {
    const ldapResult = await authenticateLdap(username, password);
    if (ldapResult.success) {
      user     = ldapResult;
      userType = 'ldap';
      try { db.upsertLdapUser(ldapResult); } catch (e) { console.error('[auth] ldap user record failed:', e.message); }
    } else {
      const isNotConfigured = ldapResult.error.includes('not configured');
      db.auditLog(username, ip, 'LOGIN_FAILED', 'auth', isNotConfigured ? 'invalid_credentials' : ldapResult.error, false);
      // The service account failed, so nobody can sign in with AD. Say so: it is not the user's password.
      if (ldapResult.service) {
        console.error('[ldap]', ldapResult.error);
        return err(res, 'Active Directory sign-in is not working right now. Ask an administrator to check the LDAP settings.', 503);
      }
      return err(res, 'Invalid username or password', 401);
    }
  }

  const roleId     = userType === 'local' ? user.role_id : user.role_id;
  const isPersist  = userType === 'local'
    ? (user.session_type === 'persistent' || persistent)
    : !!persistent;
  const keepH      = db.getKeepSignedInHours();
  const ttlH       = userType === 'local' ? (user.session_ttl_h || 8) : isPersist ? keepH : Math.min(8, keepH);

  const { token, expiresAt } = db.createSession({
    user_id:      userType === 'local' ? user.id : user.user_id,
    user_type:    userType,
    username:     userType === 'local' ? user.username : user.username,
    display_name: userType === 'local' ? user.display_name : user.display_name,
    role_id:      roleId,
    persistent:   isPersist,
    session_ttl_h: ttlH,
    ip,
    ua,
  });

  setSessionCookie(res, token, expiresAt, isPersist);
  db.auditLog(userType === 'local' ? user.username : user.username, ip, 'LOGIN_SUCCESS', 'auth', userType, true);

  const session = db.getSession(token);
  ok(res, {
    username:     session.username,
    display_name: session.display_name,
    role_name:    session.role_name,
    permissions: {
      can_view:          !!session.can_view,
      can_edit_devices:  !!session.can_edit_devices,
      can_manage_sites:  !!session.can_manage_sites,
      can_manage_users:  !!session.can_manage_users,
      can_manage_snmp:   !!session.can_manage_snmp,
      can_poll:          !!session.can_poll,
    },
  });
});

router.post('/logout', (req, res) => {
  const token = getTokenFromRequest(req);
  if (token) {
    const session = db.getSession(token);
    if (session) db.auditLog(session.username, req.ip||'', 'LOGOUT', 'auth', '', true);
    db.deleteSession(token);
  }
  res.clearCookie('battstat_session', { path: '/' });
  ok(res, null);
});

router.get('/me', requireAuth, (req, res) => {
  const s = req.session;
  // Get site restrictions based on role -- applies to both local and LDAP users
  const allowedSiteIds = db.getAllowedSiteIds(s.user_id, s.user_type, s.role_id);
  ok(res, {
    username:        s.username,
    display_name:    s.display_name,
    user_type:       s.user_type,
    role_name:       s.role_name,
    allowed_site_ids: allowedSiteIds,
    permissions: {
      can_view:         !!s.can_view,
      can_edit_devices: !!s.can_edit_devices,
      can_manage_sites: !!s.can_manage_sites,
      can_manage_users: !!s.can_manage_users,
      can_manage_snmp:  !!s.can_manage_snmp,
      can_poll:         !!s.can_poll,
    },
  });
});

router.get('/roles', requirePerm('can_manage_users'), (req, res) => ok(res, db.getRoles()));

router.post('/roles', requirePerm('can_manage_users'), (req, res) => {
  const { name, description, can_view, can_edit_devices, can_manage_sites, can_manage_users, can_manage_snmp, can_poll, site_ids } = req.body;
  if (!name?.trim()) return err(res, 'Role name required');
  try {
    const role = db.createRole({ name: name.trim(), description, can_view, can_edit_devices, can_manage_sites, can_manage_users, can_manage_snmp, can_poll });
    if (Array.isArray(site_ids)) db.setRoleSites(role.id, site_ids);
    db.auditLog(req.session.username, req.ip, 'CREATE_ROLE', 'roles', name, true);
    ok(res, role);
  } catch (e) {
    if (e.message.includes('UNIQUE')) return err(res, 'A role with that name already exists');
    err(res, e.message);
  }
});

router.put('/roles/:id', requirePerm('can_manage_users'), (req, res) => {
  const role = db.getRole(req.params.id);
  if (!role) return err(res, 'Role not found', 404);
  if (role.is_system) return err(res, 'Cannot edit system roles');
  try {
    const updated = db.updateRole(req.params.id, req.body);
    if (Array.isArray(req.body.site_ids)) db.setRoleSites(req.params.id, req.body.site_ids);
    db.auditLog(req.session.username, req.ip, 'UPDATE_ROLE', role.name, '', true);
    ok(res, updated);
  } catch (e) { err(res, e.message); }
});

router.delete('/roles/:id', requirePerm('can_manage_users'), (req, res) => {
  try {
    const role = db.getRole(req.params.id);
    if (!role) return err(res, 'Role not found', 404);
    db.deleteRole(req.params.id);
    db.auditLog(req.session.username, req.ip, 'DELETE_ROLE', role.name, '', true);
    ok(res, null);
  } catch (e) { err(res, e.message); }
});

router.get('/users', requirePerm('can_manage_users'), (req, res) => ok(res, db.getUsers()));

router.get('/roles/:id/sites', requirePerm('can_manage_users'), (req, res) => {
  ok(res, db.getRoleSiteIds(req.params.id));
});

router.post('/users', requirePerm('can_manage_users'), (req, res) => {
  const { username, password, display_name, email, role_id, session_type, session_ttl_h } = req.body;
  if (!username?.trim()) return err(res, 'Username required');
  if (username.trim().toLowerCase() === 'system') return err(res, 'That name is reserved for BattStat itself');
  if (!password || password.length < 8) return err(res, 'Password must be at least 8 characters');
  if (!role_id) return err(res, 'Role required');
  if (!db.getRole(role_id)) return err(res, 'Role not found', 404);
  try {
    const user = db.createUser({ username, password, display_name, email, role_id, session_type, session_ttl_h });
    db.auditLog(req.session.username, req.ip, 'CREATE_USER', username, '', true);
    ok(res, user);
  } catch (e) {
    if (e.message.includes('UNIQUE')) return err(res, 'Username already exists');
    err(res, e.message);
  }
});

router.put('/users/:id', requirePerm('can_manage_users'), (req, res) => {
  const user = db.getUser(req.params.id);
  if (!user) return err(res, 'User not found', 404);
  const { display_name, email, role_id, is_active, session_type, session_ttl_h, password } = req.body;
  if (role_id && !db.getRole(role_id)) return err(res, 'Role not found', 404);
  if (password && password.length < 8) return err(res, 'Password must be at least 8 characters');
  const newRole = db.getRole(role_id || user.role_id);
  if ((!is_active || !newRole.can_manage_users) && db.isLastLocalAdmin(user.id))
    return err(res, 'This is the last active local administrator. Keep one so you can sign in if AD is unavailable.');
  try {
    const updated = db.updateUser(req.params.id, { display_name, email, role_id: role_id||user.role_id, is_active, session_type, session_ttl_h, password });
    if (password || !is_active) db.deleteUserSessions(user.id, 'local');   // signed out everywhere, immediately
    else db.setSessionsRole(user.id, 'local', newRole.id);
    db.auditLog(req.session.username, req.ip, 'UPDATE_USER', user.username, '', true);
    ok(res, updated);
  } catch (e) { err(res, e.message); }
});

router.delete('/users/:id', requirePerm('can_manage_users'), (req, res) => {
  const user = db.getUser(req.params.id);
  if (!user) return err(res, 'User not found', 404);
  if (user.id === req.session.user_id && req.session.user_type === 'local') {
    return err(res, 'Cannot delete your own account');
  }
  if (db.isLastLocalAdmin(user.id)) return err(res, 'This is the last active local administrator. Keep one so you can sign in if AD is unavailable.');
  db.deleteUser(req.params.id);
  db.deleteUserSessions(req.params.id, 'local');
  db.auditLog(req.session.username, req.ip, 'DELETE_USER', user.username, '', true);
  ok(res, null);
});

router.get('/ldap/config', requirePerm('can_manage_users'), (req, res) => {
  const cfg = db.getLdapConfig();
  ok(res, { ...cfg, bind_password: cfg.bind_password ? '********' : '' });
});

router.post('/ldap/config', requirePerm('can_manage_users'), (req, res) => {
  try {
    // Don't overwrite the stored password if the field was left blank or
    // still contains the masked placeholder sent by the GET endpoint
    const body = { ...req.body };
    if (!body.bind_password || body.bind_password === '********') {
      const existing = db.getLdapConfig();
      // never send the stored password to a server or account it was not saved for
      if (existing.bind_password && ((body.url || '') !== existing.url || (body.bind_dn || '') !== existing.bind_dn))
        return err(res, 'Enter the bind password again when changing the server or Bind DN');
      body.bind_password = existing.bind_password || '';
    }
    const saved = db.saveLdapConfig(body);
    db.auditLog(req.session.username, req.ip, 'UPDATE_LDAP_CONFIG', 'ldap', '', true);
    ok(res, { ...saved, bind_password: saved.bind_password ? '********' : '' });
  } catch (e) { err(res, e.message); }
});

const ldapTestLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
  message: { ok: false, error: 'Too many tests. Wait a few minutes (repeated wrong passwords can lock the account)' },
});
// Tests the settings currently in the form, saved or not
router.post('/ldap/test', requirePerm('can_manage_users'), ldapTestLimiter, async (req, res) => {
  const b = req.body || {}, f = b.config || {}, saved = db.getLdapConfig() || {};
  const cfg = { ...saved };
  for (const k of ['url', 'bind_dn', 'search_base', 'search_filter']) if (typeof f[k] === 'string') cfg[k] = f[k].trim().slice(0, 1000);
  if (f.tls_verify !== undefined) cfg.tls_verify = f.tls_verify ? 1 : 0;
  if (f.connect_timeout_ms) cfg.connect_timeout_ms = Math.min(15000, Math.max(1000, parseInt(f.connect_timeout_ms) || 5000));
  if (cfg.url && !/^ldaps?:\/\/[^\s/]+\/?$/i.test(cfg.url)) return err(res, 'Server URL must look like ldap://server:389 or ldaps://server:636');
  if (f.bind_password && f.bind_password !== '********') cfg.bind_password = String(f.bind_password);
  // never send the stored password to a server or account it was not saved for
  else if (cfg.url !== saved.url || cfg.bind_dn !== saved.bind_dn || (saved.tls_verify && !cfg.tls_verify))
    return err(res, 'Enter the bind password to test a changed server, Bind DN or TLS setting');
  const username = String(b.username || '').trim().slice(0, 256), password = String(b.password || '');
  if (password && !username) return err(res, 'Enter a username too');
  try {
    const r = await diagnoseLdap(cfg, username, password);
    db.auditLog(req.session.username, req.ip, 'LDAP_TEST', username || 'service account', r.success ? 'ok' : (r.steps.find(s => !s.ok) || {}).detail || '', r.success);
    ok(res, r);
  } catch (e) { err(res, 'Test failed'); }
});

router.get('/ldap/groups', requirePerm('can_manage_users'), (req, res) => ok(res, db.getLdapGroupMaps()));

router.post('/ldap/groups', requirePerm('can_manage_users'), (req, res) => {
  const { group_dn, role_id, label } = req.body;
  if (!group_dn?.trim()) return err(res, 'Group DN required');
  if (!role_id) return err(res, 'Role required');
  try {
    ok(res, db.addLdapGroupMap(group_dn.trim(), role_id, label));
  } catch (e) {
    if (e.message.includes('UNIQUE')) return err(res, 'This group DN is already mapped');
    err(res, e.message);
  }
});

router.put('/ldap/groups/:id', requirePerm('can_manage_users'), (req, res) => {
  const { group_dn, role_id, label } = req.body;
  if (!group_dn?.trim()) return err(res, 'Group DN required');
  if (!role_id) return err(res, 'Role required');
  try { ok(res, db.updateLdapGroupMap(req.params.id, group_dn.trim(), role_id, label)); }
  catch (e) { err(res, e.message); }
});

router.delete('/ldap/groups/:id', requirePerm('can_manage_users'), (req, res) => {
  db.deleteLdapGroupMap(req.params.id);
  ok(res, null);
});

router.get('/session-policy', requirePerm('can_manage_users'), (req, res) => ok(res, { keep_signed_in_h: db.getKeepSignedInHours() }));
router.post('/session-policy', requirePerm('can_manage_users'), (req, res) => {
  const h = Number(req.body?.keep_signed_in_h);
  if (!Number.isInteger(h) || h < 1 || h > 720) return err(res, 'Enter a whole number of hours from 1 to 720 (30 days)');
  const before = db.getKeepSignedInHours();
  db.setKeepSignedInHours(h);
  db.auditLog(req.session.username, req.ip, 'UPDATE_SESSION_POLICY', 'keep signed in', `${before} h -> ${h} h`, true);
  ok(res, { keep_signed_in_h: h });
});

// Look of the login page, logo and dashboard, the same for everyone
router.get('/appearance', requirePerm('can_manage_users'), (req, res) => ok(res, require('../appearance').get()));
router.post('/appearance', requirePerm('can_manage_users'), (req, res) => {
  try {
    const a = require('../appearance').save(req.body);
    db.auditLog(req.session.username, req.ip, 'UPDATE_APPEARANCE', 'appearance', `Login ${a.login}, logo ${a.logo}, animations: ${a.effects.join(', ') || 'none'}`, true);
    ok(res, a);
  } catch (e) { err(res, e.message); }
});

router.get('/sessions', requirePerm('can_manage_users'), (req, res) => ok(res, db.getActiveSessions()));

router.delete('/sessions/:id', requirePerm('can_manage_users'), (req, res) => {
  db.deleteSessionById(req.params.id);
  db.auditLog(req.session.username, req.ip, 'REVOKE_SESSION', req.params.id, '', true);
  ok(res, null);
});

router.get('/audit', requirePerm('can_manage_users'), (req, res) => {
  const limit = Math.min(parseInt(req.query.limit)||200, 1000);
  ok(res, db.getAuditLog(limit, req.query.who));
});

module.exports = router;
