'use strict';

const ldap = require('ldapjs');
const db   = require('../db');

function escLdap(str) {
  return String(str)
    .replace(/\\/g, '\\5c')
    .replace(/\*/g,  '\\2a')
    .replace(/\(/g,  '\\28')
    .replace(/\)/g,  '\\29')
    .replace(/\0/g,  '\\00');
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
  client.on('error', () => {});
  return client;
}

function bindClient(client, dn, password) {
  return new Promise((resolve, reject) => {
    client.bind(dn, password, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function searchUser(client, base, filter) {
  return new Promise((resolve, reject) => {
    const results = [];
    client.search(base, {
      scope:      'sub',
      filter,
      attributes: ['dn', 'sAMAccountName', 'userPrincipalName', 'displayName',
                   'mail', 'memberOf', 'cn'],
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
    try { client.unbind(() => resolve()); }
    catch (_) { resolve(); }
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

async function authenticateLdap(username, password) {
  const cfg = db.getLdapConfig();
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
  let normalizedUsername = username.trim();
  if (normalizedUsername.includes('\\')) {
    normalizedUsername = normalizedUsername.split('\\').pop();
  } else if (normalizedUsername.includes('@')) {
    normalizedUsername = normalizedUsername.split('@')[0];
  }

  const safeUsername = escLdap(normalizedUsername);
  const filter = (cfg.search_filter || '(sAMAccountName={{username}})').replace('{{username}}', safeUsername);

  let serviceClient;
  try {
    serviceClient = createClient(cfg);
    await bindClient(serviceClient, cfg.bind_dn, cfg.bind_password || '');
  } catch (err) {
    try { await unbindClient(serviceClient); } catch (_) {}
    return { success: false, error: 'LDAP service bind failed: ' + err.message };
  }

  let entries;
  try {
    entries = await searchUser(serviceClient, cfg.search_base, filter);
  } catch (err) {
    await unbindClient(serviceClient);
    return { success: false, error: 'LDAP search failed: ' + err.message };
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
    const msg = err.message || '';
    if (msg.includes('AcceptSecurityContext') || msg.includes('Invalid credentials') || msg.includes('invalidCredentials')) {
      return { success: false, error: 'Invalid credentials' };
    }
    if (msg.includes('Account locked') || msg.includes('775')) {
      return { success: false, error: 'Account is locked in Active Directory' };
    }
    if (msg.includes('password expired') || msg.includes('532')) {
      return { success: false, error: 'Password has expired -- change it in Active Directory' };
    }
    return { success: false, error: 'Authentication failed: ' + msg };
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
      try { entries = await searchUser(client, cfg.search_base, filter); }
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
      updated++;
    }
  } catch (e) {
    return { ok: false, error: 'LDAP sync failed: ' + e.message, updated, missing };
  } finally {
    await unbindClient(client);
  }
  return { ok: true, updated, missing };
}

module.exports = { authenticateLdap, syncLdapUsers };
