'use strict';

const ldap = require('ldapjs');
const db   = require('../db');

// ldapjs 3 builds its errors from `errorMessage`, but the parsed response only has
// `diagnosticMessage`, so the server's text (including AD's reason codes) is lost. Bridge the two.
const resultProto = ldap.LDAPResult && ldap.LDAPResult.prototype;
if (resultProto && !('errorMessage' in resultProto)) {
  Object.defineProperty(resultProto, 'errorMessage', {
    configurable: true,
    get() { return this.diagnosticMessage; },
    set(v) { this.diagnosticMessage = v; },
  });
}

function escLdap(str) {
  return String(str)
    .replace(/\\/g, '\\5c')
    .replace(/\*/g,  '\\2a')
    .replace(/\(/g,  '\\28')
    .replace(/\)/g,  '\\29')
    .replace(/\0/g,  '\\00');
}

// Active Directory puts the real reason in a sub-code: "... AcceptSecurityContext error, data 52e ..."
const AD_CODES = {
  '525': 'Account not found in Active Directory',
  '52e': 'Wrong username or password',
  '530': 'Not allowed to sign in at this time (logon hours)',
  '531': 'Not allowed to sign in from this computer (Log On To restriction)',
  '532': 'Password has expired',
  '533': 'Account is disabled',
  '701': 'Account has expired',
  '773': 'Password must be changed before signing in',
  '775': 'Account is locked in Active Directory',
};
function explainLdapError(e) {
  const msg = String((e && e.message) || e || 'Unknown error');
  const sub = /data ([0-9a-f]{3,4})\b/i.exec(msg);
  if (sub && AD_CODES[sub[1].toLowerCase()]) return AD_CODES[sub[1].toLowerCase()];
  const code = (e && e.code) || '';
  if (code === 'ECONNREFUSED') return 'Connection refused. Check the server address and port (389 for ldap, 636 for ldaps)';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Server name could not be found in DNS';
  if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || /timeout/i.test(msg)) return 'No answer from the server. Check the address, port and firewall';
  if (code === 'ECONNRESET') return 'The server closed the connection. Check that ldap:// or ldaps:// matches the port';
  if (/certificate|self.signed|altname/i.test(msg) || /CERT|TLS|SSL/.test(String(code))) return 'TLS certificate problem: ' + msg;
  if ((e && e.name) === 'InvalidCredentialsError' || code === 49 || /invalid ?credentials/i.test(msg)) return 'Wrong username or password';
  if (code === 8 || /strong(er)? ?auth/i.test(msg)) return 'The server requires a secure connection. Use ldaps:// on port 636';
  if (code === 32 || /no ?such ?object/i.test(msg)) return 'That location does not exist in the directory';
  return msg;
}

function createClient(cfg) {
  const client = ldap.createClient({
    url:            cfg.url,
    timeout:        cfg.connect_timeout_ms || 5000,
    connectTimeout: cfg.connect_timeout_ms || 5000,
    tlsOptions:     cfg.tls_verify ? {} : { rejectUnauthorized: false },
    reconnect:      false,
  });
  // Attach a no-op error handler immediately to prevent unhandled 'error'
  // events from crashing Node when TLS/connection fails before bind() fires.
  // bindClient() and searchUser() have their own error handling via callbacks.
  client.on('error', (e) => { client._bsErr = e; if (client._bsFail) client._bsFail(e); });
  for (const ev of ['connectError', 'connectTimeout'])
    client.on(ev, (e) => { const x = e || new Error('connection timeout'); client._bsErr = x; if (client._bsFail) client._bsFail(x); });
  return client;
}

function bindClient(client, dn, password) {
  return new Promise((resolve, reject) => {
    // ldapjs may never call back if the connection itself fails, so listen for that too and cap the wait
    const t = setTimeout(() => reject(new Error('connection timeout')), 15000);
    const done = (e) => { clearTimeout(t); client._bsFail = null; if (e) reject(e); else resolve(); };
    if (client._bsErr) return done(client._bsErr);
    client._bsFail = done;
    // report the underlying network error rather than ldapjs' generic one
    client.bind(dn, password, (err) => done(err && client._bsErr ? client._bsErr : err));
  });
}

function searchUser(client, base, filter, extra = []) {
  return new Promise((resolve, reject) => {
    const results = [];
    client.search(base, {
      scope:      'sub',
      filter,
      attributes: ['dn', 'sAMAccountName', 'userPrincipalName', 'displayName',
                   'mail', 'memberOf', 'cn', ...extra],
      sizeLimit:  5,
      timeLimit:  10,
    }, (err, res) => {
      if (err) { reject(err); return; }
      res.on('searchEntry', (entry) => results.push(entry));
      res.on('error',  reject);
      res.on('end',    () => resolve(results));
    });
  });
}

function unbindClient(client) {
  return new Promise((resolve) => {
    if (!client) return resolve();
    const end = () => { clearTimeout(t); try { client.destroy(); } catch (_) {} resolve(); };
    const t = setTimeout(end, 2000);
    if (client._bsErr) return end();
    try { client.unbind(end); }
    catch (_) { end(); }
  });
}

function resolveRoleFromGroups(memberOf, groupMaps, defaultRoleId) {
  if (!memberOf || !memberOf.length) return defaultRoleId || null;
  const groups = Array.isArray(memberOf) ? memberOf : [memberOf];
  const groupsUpper = groups.map(g => g.toUpperCase());

  for (const mapping of groupMaps) {
    if (groupsUpper.includes(mapping.group_dn.toUpperCase())) {
      return mapping.role_id;
    }
  }
  return defaultRoleId || null;
}

function normalizeUsername(u) {
  u = String(u).trim();
  if (u.includes('\\')) return u.split('\\').pop();
  if (u.includes('@')) return u.split('@')[0];
  return u;
}

async function authenticateLdap(username, password, cfgOverride) {
  const cfg = cfgOverride || db.getLdapConfig();
  if (!cfg || !cfg.enabled || !cfg.url) {
    return { success: false, error: 'LDAP not configured' };
  }
  if (!username || !password) {
    return { success: false, error: 'Username and password required' };
  }

  // Normalize username — support three formats:
  // 1. username         → used as-is
  // 2. domain\username  → strip the domain\ prefix
  // 3. username@domain  → strip the @domain suffix
  const normalizedUsername = normalizeUsername(username);

  const safeUsername = escLdap(normalizedUsername);
  const filter = (cfg.search_filter || '(sAMAccountName={{username}})').replace('{{username}}', safeUsername);

  let serviceClient;
  try {
    serviceClient = createClient(cfg);
    await bindClient(serviceClient, cfg.bind_dn, cfg.bind_password || '');
  } catch (err) {
    try { await unbindClient(serviceClient); } catch (_) {}
    return { success: false, service: true, error: 'BattStat service account (Bind DN) could not sign in: ' + explainLdapError(err) };
  }

  let entries;
  try {
    entries = await searchUser(serviceClient, cfg.search_base, filter);
  } catch (err) {
    await unbindClient(serviceClient);
    return { success: false, service: true, error: 'LDAP search failed: ' + explainLdapError(err) };
  }
  await unbindClient(serviceClient);

  if (!entries.length) {
    return { success: false, error: 'User not found in directory' };
  }
  if (entries.length > 1) {
    return { success: false, error: 'Ambiguous user -- multiple directory entries matched' };
  }

  const entry = entries[0];
  // ldapjs returns the DN differently depending on version -- handle all cases
  let userDn = null;
  if (typeof entry.objectName === 'string' && entry.objectName) {
    userDn = entry.objectName;
  } else if (entry.objectName && typeof entry.objectName.toString === 'function') {
    userDn = entry.objectName.toString();
  } else if (entry.dn && typeof entry.dn === 'string') {
    userDn = entry.dn;
  } else if (entry.dn && typeof entry.dn.toString === 'function') {
    userDn = entry.dn.toString();
  }

  if (!userDn || typeof userDn !== 'string') {
    console.error('[ldap] Could not resolve DN. entry keys:', Object.keys(entry), 'objectName:', entry.objectName, 'dn:', entry.dn);
    return { success: false, error: 'Could not resolve user DN from directory entry' };
  }

  let userClient;
  try {
    userClient = createClient(cfg);
    await bindClient(userClient, userDn, password);
    await unbindClient(userClient);
  } catch (err) {
    try { await unbindClient(userClient); } catch (_) {}
    return { success: false, error: explainLdapError(err) };
  }

  const attrs    = entry.attributes || [];
  const getAttr  = (name) => {
    const a = attrs.find(x => x.type?.toLowerCase() === name.toLowerCase());
    if (!a) return null;
    const v = a.values || a._vals;
    if (!v) return null;
    return Array.isArray(v) ? v.map(x => Buffer.isBuffer(x) ? x.toString('utf8') : x) : [v];
  };
  const getFirst = (name) => { const v = getAttr(name); return v && v.length ? v[0] : null; };

  const memberOf   = getAttr('memberOf') || [];
  const groupMaps  = db.getLdapGroupMaps();
  const roleId     = resolveRoleFromGroups(memberOf, groupMaps, cfg.default_role_id);

  if (!roleId) {
    return {
      success: false,
      error:   'No role assigned -- your AD groups are not mapped to any role. Contact your administrator.',
    };
  }

  const role = db.getRole(roleId);
  if (!role) {
    return { success: false, error: 'Mapped role no longer exists -- contact administrator' };
  }

  return {
    success:      true,
    user_id:      userDn,
    user_type:    'ldap',
    username:     getFirst('sAMAccountName') || username,
    display_name: getFirst('displayName') || getFirst('cn') || username,
    email:        getFirst('mail') || '',
    role_id:      roleId,
    role,
    memberOf,
  };
}

// Refresh email / display name / role for known LDAP users straight from the
// directory (service-account bind, no user password needed).
// usernames: optional array; default = every LDAP user BattStat knows about.
async function syncLdapUsers(usernames) {
  const cfg = db.getLdapConfig();
  if (!cfg || !cfg.enabled || !cfg.url) return { ok: false, error: 'LDAP not configured', updated: 0, missing: 0 };
  const names = usernames && usernames.length ? usernames : db.getLdapUsernames();
  if (!names.length) return { ok: true, updated: 0, missing: 0 };

  const client = createClient(cfg);
  let updated = 0, missing = 0;
  try {
    await bindClient(client, cfg.bind_dn, cfg.bind_password || '');
    const groupMaps = db.getLdapGroupMaps();
    for (const name of names) {
      const filter = (cfg.search_filter || '(sAMAccountName={{username}})').replace('{{username}}', escLdap(name));
      let entries;
      try { entries = await searchUser(client, cfg.search_base, filter, ['userAccountControl']); }
      catch (_) { missing++; continue; }
      if (entries.length !== 1) { missing++; continue; }
      const attrs = entries[0].attributes || [];
      const get = (n) => {
        const a = attrs.find(x => x.type?.toLowerCase() === n.toLowerCase());
        const v = a && (a.values || a._vals);
        if (!v) return [];
        return (Array.isArray(v) ? v : [v]).map(x => Buffer.isBuffer(x) ? x.toString('utf8') : String(x));
      };
      const roleId = resolveRoleFromGroups(get('memberOf'), groupMaps, cfg.default_role_id);
      db.updateLdapUserDirectory(name, {
        display_name: get('displayName')[0] || get('cn')[0] || '',
        email:        get('mail')[0] || '',
        role_id:      roleId,
      });
      const disabled = !!(parseInt(get('userAccountControl')[0]) & 0x2);
      const ended = db.applyLdapAccess(name, { role_id: roleId, disabled });
      if (ended) console.log(`[ldap] ${name}: ${disabled ? 'disabled in AD' : 'no longer in a mapped group'}, ${ended} session(s) ended`);
      updated++;
    }
  } catch (e) {
    return { ok: false, error: 'LDAP sync failed: ' + explainLdapError(e), updated, missing };
  } finally {
    await unbindClient(client);
  }
  return { ok: true, updated, missing };
}

// Step-by-step check. Works without a user (service account only), with a username (looks up the
// account's state), or with username + password (full sign-in test). Never throws, never returns secrets.
async function diagnoseLdap(cfg, username, password) {
  const steps = [];
  const add = (name, ok, detail) => { steps.push({ name, ok, detail }); return ok; };
  const out = () => ({ success: steps.every(s => s.ok), steps });
  if (!cfg || !cfg.url) { add('Settings', false, 'No LDAP server address is set'); return out(); }

  let client;
  try {
    client = createClient(cfg);
    // An empty password is an "anonymous bind": AD says yes without checking anything
    if (!cfg.bind_dn || !cfg.bind_password) { add('Service account', false, 'Bind DN and bind password are both required'); return out(); }
    try { await bindClient(client, cfg.bind_dn, cfg.bind_password); }
    catch (e) {
      const rejected = e && typeof e.code === 'number' && e.name !== 'ConnectionError';   // an LDAP answer, not a network failure
      if (rejected) add('Service account', false, `${cfg.bind_dn}: ${explainLdapError(e)}`);
      else add('Connection', false, `${cfg.url}: ${explainLdapError(e)}`);
      return out();
    }
    add('Service account', true, `Connected to ${cfg.url} and signed in as ${cfg.bind_dn}`);

    const name = username ? normalizeUsername(username) : '';
    const filter = name ? (cfg.search_filter || '(sAMAccountName={{username}})').replace('{{username}}', escLdap(name)) : '(objectClass=user)';
    let found;
    try { found = await searchUser(client, cfg.search_base, filter, ['pwdLastSet', 'msDS-User-Account-Control-Computed', 'userAccountControl']); }
    catch (e) {
      if (!name && (e.code === 4 || e.name === 'SizeLimitExceededError')) found = [1];   // more users than we asked for: search works
      else { add('Directory search', false, `${cfg.search_base}: ${explainLdapError(e)}`); return out(); }
    }
    if (!name) {
      add('Directory search', found.length > 0, found.length ? `Users can be read under ${cfg.search_base}` : `No users found under ${cfg.search_base}`);
      return out();
    }
    if (found.length !== 1) { add('Find user', false, found.length ? `"${name}" matches more than one account` : `"${name}" was not found under ${cfg.search_base}`); return out(); }

    const get = (n) => {
      const a = (found[0].attributes || []).find(x => String(x.type).toLowerCase() === n.toLowerCase());
      const v = a && a.values; return v && v.length ? String(v[0]) : '';
    };
    const computed = parseInt(get('msDS-User-Account-Control-Computed')) || 0, uac = parseInt(get('userAccountControl')) || 0;
    const pls = get('pwdLastSet');
    const bad = [];
    if (uac & 0x2) bad.push('account is disabled');
    if (computed & 0x10) bad.push('account is locked');
    if (computed & 0x800000) bad.push('password has expired');
    if (pls === '0') bad.push('password must be changed before signing in');
    const setAt = /^\d{10,}$/.test(pls) ? new Date(Number(BigInt(pls) / 10000n) - 11644473600000) : null;
    add('Find user', !bad.length, `${get('displayName') || get('cn') || name}` + (bad.length ? `: ${bad.join(', ')}` : '')
      + (setAt ? `. Password last changed ${setAt.toLocaleString()}` : ''));
  } catch (e) { add('Connection', false, explainLdapError(e)); return out(); }
  finally { await unbindClient(client); }

  if (password) {
    const r = await authenticateLdap(username, password, { ...cfg, enabled: 1 });
    const roleProblem = !r.success && /role/i.test(r.error);
    add('User password', r.success || roleProblem, r.success || roleProblem ? 'Password accepted' : r.error);
    if (r.success) add('Role', true, r.role.name);
    else if (roleProblem) add('Role', false, r.error);
  }
  return out();
}

module.exports = { authenticateLdap, syncLdapUsers, diagnoseLdap };
