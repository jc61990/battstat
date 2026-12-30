'use strict';

const Database = require('better-sqlite3');
const crypto   = require('crypto');
const path     = require('path');
const fs       = require('fs');
const secrets  = require('./secrets');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'battstat.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const bootRestore = require('./restore-boot').applyPendingRestore(DB_PATH);   // staged restore (System -> Database)

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS sites (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    location   TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS devices (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id           INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    ip                TEXT NOT NULL UNIQUE,
    floor             TEXT NOT NULL DEFAULT '',
    serial            TEXT NOT NULL DEFAULT '',
    model             TEXT NOT NULL DEFAULT '',
    part_number       TEXT NOT NULL DEFAULT '',
    battery_installed TEXT NOT NULL DEFAULT '',
    notes             TEXT NOT NULL DEFAULT '',
    snmp_version      TEXT NOT NULL DEFAULT 'auto',
    auth_protocol     TEXT,
    priv_protocol     TEXT,
    created_at        INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at        INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS poll_results (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id         INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    polled_at         INTEGER NOT NULL DEFAULT (unixepoch()),
    reachable         INTEGER NOT NULL DEFAULT 0,
    batt_capacity     INTEGER,
    batt_status       TEXT,
    batt_replace_date TEXT,
    batt_run_time     INTEGER,
    batt_temperature  INTEGER,
    input_voltage     INTEGER,
    output_voltage    INTEGER,
    output_load       INTEGER,
    model_snmp        TEXT,
    serial_snmp       TEXT,
    firmware          TEXT,
    raw_error         TEXT,
    input_frequency   INTEGER,
    output_current    INTEGER,
    self_test_result  TEXT,
    self_test_date    TEXT,
    last_xfer_reason  TEXT,
    transfer_count    INTEGER
  );

  CREATE TABLE IF NOT EXISTS snmp_config (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    security_name   TEXT NOT NULL DEFAULT '',
    auth_protocol   TEXT NOT NULL DEFAULT 'SHA',
    auth_key        TEXT NOT NULL DEFAULT '',
    priv_protocol   TEXT NOT NULL DEFAULT 'AES',
    priv_key        TEXT NOT NULL DEFAULT '',
    security_level  TEXT NOT NULL DEFAULT 'authPriv',
    port            INTEGER NOT NULL DEFAULT 161,
    timeout_ms      INTEGER NOT NULL DEFAULT 5000,
    retries         INTEGER NOT NULL DEFAULT 1,
    poll_interval_s INTEGER NOT NULL DEFAULT 60,
    community       TEXT NOT NULL DEFAULT 'public'
  );

  INSERT OR IGNORE INTO snmp_config (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS roles (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT NOT NULL UNIQUE,
    description      TEXT NOT NULL DEFAULT '',
    can_view         INTEGER NOT NULL DEFAULT 1,
    can_edit_devices INTEGER NOT NULL DEFAULT 0,
    can_manage_sites INTEGER NOT NULL DEFAULT 0,
    can_manage_users INTEGER NOT NULL DEFAULT 0,
    can_manage_snmp  INTEGER NOT NULL DEFAULT 0,
    can_poll         INTEGER NOT NULL DEFAULT 0,
    is_system        INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS local_users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name  TEXT NOT NULL DEFAULT '',
    email         TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    role_id       INTEGER NOT NULL REFERENCES roles(id),
    is_active     INTEGER NOT NULL DEFAULT 1,
    session_type  TEXT NOT NULL DEFAULT 'session',
    session_ttl_h INTEGER NOT NULL DEFAULT 8,
    last_login    INTEGER,
    created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS ldap_config (
    id                 INTEGER PRIMARY KEY CHECK (id = 1),
    enabled            INTEGER NOT NULL DEFAULT 0,
    url                TEXT NOT NULL DEFAULT '',
    bind_dn            TEXT NOT NULL DEFAULT '',
    bind_password      TEXT NOT NULL DEFAULT '',
    search_base        TEXT NOT NULL DEFAULT '',
    search_filter      TEXT NOT NULL DEFAULT '(sAMAccountName={{username}})',
    tls_verify         INTEGER NOT NULL DEFAULT 1,
    connect_timeout_ms INTEGER NOT NULL DEFAULT 5000,
    default_role_id    INTEGER REFERENCES roles(id)
  );

  INSERT OR IGNORE INTO ldap_config (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS ldap_group_role_map (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    group_dn TEXT NOT NULL UNIQUE,
    role_id  INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    label    TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    token        TEXT NOT NULL UNIQUE,
    user_id      INTEGER NOT NULL,
    user_type    TEXT NOT NULL DEFAULT 'local',
    username     TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    role_id      INTEGER NOT NULL REFERENCES roles(id),
    persistent   INTEGER NOT NULL DEFAULT 0,
    expires_at   INTEGER NOT NULL,
    created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
    last_seen    INTEGER NOT NULL DEFAULT (unixepoch()),
    ip_address   TEXT NOT NULL DEFAULT '',
    user_agent   TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS site_role_access (
    role_id  INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    site_id  INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, site_id)
  );

  CREATE INDEX IF NOT EXISTS idx_site_role_access_role ON site_role_access(role_id);

  CREATE TABLE IF NOT EXISTS user_site_access (
    user_id  INTEGER NOT NULL REFERENCES local_users(id) ON DELETE CASCADE,
    site_id  INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, site_id)
  );

  CREATE INDEX IF NOT EXISTS idx_user_site_access_user ON user_site_access(user_id);

  CREATE TABLE IF NOT EXISTS alert_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    ts         INTEGER NOT NULL DEFAULT (unixepoch()),
    event_type TEXT NOT NULL,
    detail     TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_alert_history_device ON alert_history(device_id, ts DESC);

  CREATE TABLE IF NOT EXISTS alert_config (
    id                      INTEGER PRIMARY KEY,
    enabled                 INTEGER NOT NULL DEFAULT 0,
    smtp_host               TEXT NOT NULL DEFAULT '',
    smtp_port               INTEGER NOT NULL DEFAULT 587,
    smtp_secure             INTEGER NOT NULL DEFAULT 0,
    smtp_user               TEXT NOT NULL DEFAULT '',
    smtp_pass               TEXT NOT NULL DEFAULT '',
    smtp_from               TEXT NOT NULL DEFAULT '',
    recipients              TEXT NOT NULL DEFAULT '',
    alert_critical          INTEGER NOT NULL DEFAULT 1,
    alert_warning           INTEGER NOT NULL DEFAULT 1,
    alert_offline           INTEGER NOT NULL DEFAULT 1,
    reminder_hours          INTEGER NOT NULL DEFAULT 24,
    alert_self_test_fail    INTEGER NOT NULL DEFAULT 1,
    alert_not_charging      INTEGER NOT NULL DEFAULT 1,
    alert_battery_age       INTEGER NOT NULL DEFAULT 1,
    battery_age_years       REAL    NOT NULL DEFAULT 4.0,
    battery_warn_days       INTEGER NOT NULL DEFAULT 60,
    alert_recovery          INTEGER NOT NULL DEFAULT 1,
    alert_high_load         INTEGER NOT NULL DEFAULT 1,
    high_load_threshold     INTEGER NOT NULL DEFAULT 80,
    alert_high_temp         INTEGER NOT NULL DEFAULT 1,
    high_temp_threshold     INTEGER NOT NULL DEFAULT 35,
    alert_stale             INTEGER NOT NULL DEFAULT 1,
    stale_hours             INTEGER NOT NULL DEFAULT 2
  );

  INSERT OR IGNORE INTO alert_config (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS alert_state (
    device_id            INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    last_status          TEXT NOT NULL DEFAULT 'green',
    alerted_status       TEXT,
    last_alerted_at      INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_xfer_reason     TEXT,
    xfer_alerted_at      INTEGER,
    last_capacity        INTEGER,
    last_self_test       TEXT,
    recovery_alerted_at  INTEGER,
    load_alerted_at      INTEGER,
    temp_alerted_at      INTEGER,
    stale_alerted_at     INTEGER,
    not_charging_at      INTEGER,
    age_alerted_at       INTEGER
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    ts       INTEGER NOT NULL DEFAULT (unixepoch()),
    username TEXT NOT NULL DEFAULT '',
    ip       TEXT NOT NULL DEFAULT '',
    action   TEXT NOT NULL,
    target   TEXT NOT NULL DEFAULT '',
    detail   TEXT NOT NULL DEFAULT '',
    success  INTEGER NOT NULL DEFAULT 1
  );

  CREATE INDEX IF NOT EXISTS idx_poll_device    ON poll_results(device_id, polled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_session_token  ON sessions(token);
  CREATE INDEX IF NOT EXISTS idx_session_expiry ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_audit_ts       ON audit_log(ts DESC);
`);

(function bootstrapRoles() {
  if (db.prepare('SELECT COUNT(*) as c FROM roles').get().c > 0) return;
  const ins = db.prepare(`INSERT INTO roles (name,description,can_view,can_edit_devices,can_manage_sites,can_manage_users,can_manage_snmp,can_poll,is_system) VALUES (?,?,?,?,?,?,?,?,?)`);
  ins.run('Administrator','Full access to all features',1,1,1,1,1,1,1);
  ins.run('Viewer','Read-only dashboard access',1,0,0,0,0,0,1);
})();

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 310000, 32, 'sha256').toString('hex');
}
function verifyPassword(password, salt, hash) {
  const computed = hashPassword(password, salt);
  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
// Only a hash of each session token is stored, so a copied database or backup contains no usable logins
const tokenHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

module.exports = {
  db,

  getSites() { return db.prepare('SELECT * FROM sites ORDER BY name').all(); },
  getSite(id) { return db.prepare('SELECT * FROM sites WHERE id=?').get(id); },
  createSite(name, location) {
    const r = db.prepare('INSERT INTO sites (name,location) VALUES (?,?)').run(name, location||'');
    return this.getSite(r.lastInsertRowid);
  },
  updateSite(id, name, location) {
    db.prepare('UPDATE sites SET name=?,location=? WHERE id=?').run(name, location||'', id);
    return this.getSite(id);
  },
  // Roles limited to this site alone. A role with no sites listed sees everything, so deleting
  // a role's last site would silently open all sites to it.
  rolesOnlyOnSite(id) {
    return db.prepare(`SELECT r.name FROM roles r JOIN site_role_access a ON a.role_id=r.id
      WHERE r.can_manage_sites=0 GROUP BY r.id HAVING COUNT(*)=1 AND MAX(a.site_id)=?`).all(Number(id)).map(r => r.name);
  },
  deleteSite(id) { return db.prepare('DELETE FROM sites WHERE id=?').run(id); },

  getDevices(siteId) {
    const sql = siteId
      ? 'SELECT d.*,s.name as site_name,s.location as site_location FROM devices d JOIN sites s ON d.site_id=s.id WHERE d.site_id=? ORDER BY d.name'
      : 'SELECT d.*,s.name as site_name,s.location as site_location FROM devices d JOIN sites s ON d.site_id=s.id ORDER BY s.name,d.name';
    return siteId ? db.prepare(sql).all(siteId) : db.prepare(sql).all();
  },
  getDevice(id) {
    return db.prepare('SELECT d.*,s.name as site_name,s.location as site_location FROM devices d JOIN sites s ON d.site_id=s.id WHERE d.id=?').get(id);
  },
  createDevice(f) {
    const r = db.prepare('INSERT INTO devices (site_id,name,ip,floor,serial,model,part_number,battery_installed,notes,snmp_version) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(f.site_id,f.name,f.ip,f.floor||'',f.serial||'',f.model||'',f.part_number||'',f.battery_installed||'',f.notes||'',f.snmp_version||'auto');
    return this.getDevice(r.lastInsertRowid);
  },
  updateDevice(id, f) {
    // A hand-entered date is protected from SNMP overwrite; clearing it re-enables SNMP auto-fill
    const prev = db.prepare('SELECT battery_installed, battery_installed_source FROM devices WHERE id=?').get(id) || {};
    const bi = f.battery_installed || '';
    const src = !bi ? '' : (bi === (prev.battery_installed || '') ? (prev.battery_installed_source || 'manual') : 'manual');
    db.prepare('UPDATE devices SET site_id=?,name=?,ip=?,floor=?,serial=?,model=?,part_number=?,battery_installed=?,notes=?,snmp_version=?,battery_installed_source=?,updated_at=unixepoch() WHERE id=?')
      .run(f.site_id,f.name,f.ip,f.floor||'',f.serial||'',f.model||'',f.part_number||'',f.battery_installed||'',f.notes||'',f.snmp_version||'auto',src,id);
    return this.getDevice(id);
  },
  deleteDevice(id) { return db.prepare('DELETE FROM devices WHERE id=?').run(id); },

  savePollResult(deviceId, data) {
    if (data.reachable) db.prepare('UPDATE devices SET last_seen=unixepoch() WHERE id=?').run(deviceId);
    return db.prepare(`INSERT INTO poll_results
      (device_id,reachable,batt_capacity,batt_status,batt_replace_date,batt_run_time,
       batt_temperature,input_voltage,output_voltage,output_load,model_snmp,serial_snmp,
       firmware,raw_error,input_frequency,output_current,self_test_result,self_test_date,
       last_xfer_reason,transfer_count,output_status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(deviceId, data.reachable?1:0, data.batt_capacity??null, data.batt_status??null,
        data.batt_replace_date??null, data.batt_run_time??null, data.batt_temperature??null,
        data.input_voltage??null, data.output_voltage??null, data.output_load??null,
        data.model_snmp??null, data.serial_snmp??null, data.firmware??null, data.raw_error??null,
        data.input_frequency??null, data.output_current??null, data.self_test_result??null,
        data.self_test_date??null, data.last_xfer_reason??null, data.transfer_count??null, data.output_status??null);
  },
  getLatestPoll(deviceId) {
    return db.prepare('SELECT * FROM poll_results WHERE device_id=? ORDER BY polled_at DESC LIMIT 1').get(deviceId);
  },
  getLatestPollAll() {
    return db.prepare('SELECT p.* FROM devices d JOIN poll_results p ON p.id=(SELECT id FROM poll_results WHERE device_id=d.id ORDER BY polled_at DESC LIMIT 1)').all();
  },
  getPollHistory(deviceId, limit=288) {
    return db.prepare('SELECT * FROM poll_results WHERE device_id=? ORDER BY polled_at DESC LIMIT ?').all(deviceId, limit);
  },
  pruneOldPolls(days=30) {
    return db.prepare('DELETE FROM poll_results WHERE polled_at<?').run(Math.floor(Date.now()/1000)-days*86400);
  },

  getSnmpConfig() {
    const r = db.prepare('SELECT * FROM snmp_config WHERE id=1').get();
    if (r) { r.auth_key = secrets.decrypt(r.auth_key); r.priv_key = secrets.decrypt(r.priv_key); r.community = secrets.decrypt(r.community); }
    return r;
  },
  saveSnmpConfig(cfg) {
    const cur = db.prepare('SELECT auth_key,priv_key FROM snmp_config WHERE id=1').get() || {};
    // The browser never receives the passphrases, so blank (or the mask) means "keep the current one"
    const keep = (v, old) => (v && v !== '********') ? secrets.encrypt(v) : (old || '');
    const num = (v, def, lo, hi) => { const n = parseInt(v); return Math.min(hi, Math.max(lo, Number.isNaN(n) ? def : n)); };
    db.prepare('UPDATE snmp_config SET security_name=?,auth_protocol=?,auth_key=?,priv_protocol=?,priv_key=?,security_level=?,port=?,timeout_ms=?,retries=?,poll_interval_s=?,community=? WHERE id=1')
      .run(cfg.security_name||'', cfg.auth_protocol||'SHA', keep(cfg.auth_key, cur.auth_key), cfg.priv_protocol||'AES', keep(cfg.priv_key, cur.priv_key), cfg.security_level||'authPriv',
        num(cfg.port,161,1,65535), num(cfg.timeout_ms,5000,500,60000), num(cfg.retries,1,0,5), num(cfg.poll_interval_s,60,15,86400), secrets.encrypt(cfg.community||'public'));
    return this.getSnmpConfig();
  },

  getRoles() { return db.prepare('SELECT * FROM roles ORDER BY is_system DESC,name').all(); },
  getRole(id) { return db.prepare('SELECT * FROM roles WHERE id=?').get(id); },
  createRole(f) {
    const r = db.prepare('INSERT INTO roles (name,description,can_view,can_edit_devices,can_manage_sites,can_manage_users,can_manage_snmp,can_poll,is_system) VALUES (?,?,?,?,?,?,?,?,0)')
      .run(f.name,f.description||'',f.can_view?1:0,f.can_edit_devices?1:0,f.can_manage_sites?1:0,f.can_manage_users?1:0,f.can_manage_snmp?1:0,f.can_poll?1:0);
    return this.getRole(r.lastInsertRowid);
  },
  updateRole(id, f) {
    db.prepare('UPDATE roles SET name=?,description=?,can_view=?,can_edit_devices=?,can_manage_sites=?,can_manage_users=?,can_manage_snmp=?,can_poll=? WHERE id=? AND is_system=0')
      .run(f.name,f.description||'',f.can_view?1:0,f.can_edit_devices?1:0,f.can_manage_sites?1:0,f.can_manage_users?1:0,f.can_manage_snmp?1:0,f.can_poll?1:0,id);
    return this.getRole(id);
  },
  deleteRole(id) {
    const role = this.getRole(id);
    if (!role || role.is_system) throw new Error('Cannot delete a system role');
    return db.prepare('DELETE FROM roles WHERE id=?').run(id);
  },

  getUsers() {
    return db.prepare('SELECT u.id,u.username,u.display_name,u.email,u.role_id,u.is_active,u.session_type,u.session_ttl_h,u.last_login,u.created_at,u.updated_at,r.name as role_name FROM local_users u JOIN roles r ON u.role_id=r.id ORDER BY u.username').all();
  },
  getUser(id) {
    return db.prepare('SELECT u.*,r.name as role_name FROM local_users u JOIN roles r ON u.role_id=r.id WHERE u.id=?').get(id);
  },
  getUserByUsername(username) {
    return db.prepare('SELECT u.*,r.id as r_id,r.name as role_name,r.can_view,r.can_edit_devices,r.can_manage_sites,r.can_manage_users,r.can_manage_snmp,r.can_poll FROM local_users u JOIN roles r ON u.role_id=r.id WHERE u.username=? COLLATE NOCASE AND u.is_active=1').get(username);
  },
  createUser(f) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(f.password, salt);
    const r = db.prepare('INSERT INTO local_users (username,display_name,email,password_hash,password_salt,role_id,session_type,session_ttl_h) VALUES (?,?,?,?,?,?,?,?)')
      .run(f.username.trim(),f.display_name||f.username.trim(),f.email||'',hash,salt,f.role_id,f.session_type||'session',f.session_ttl_h||8);
    return this.getUser(r.lastInsertRowid);
  },
  updateUser(id, f) {
    const cols = ['display_name=?','email=?','role_id=?','is_active=?','session_type=?','session_ttl_h=?','updated_at=unixepoch()'];
    const vals = [f.display_name||'',f.email||'',f.role_id,f.is_active?1:0,f.session_type||'session',f.session_ttl_h||8];
    if (f.password) {
      const salt = crypto.randomBytes(16).toString('hex');
      cols.push('password_hash=?','password_salt=?');
      vals.push(hashPassword(f.password,salt),salt);
    }
    vals.push(id);
    db.prepare(`UPDATE local_users SET ${cols.join(',')} WHERE id=?`).run(...vals);
    return this.getUser(id);
  },
  // Would this change leave no active local administrator?
  isLastLocalAdmin(id) {
    const rows = db.prepare('SELECT u.id FROM local_users u JOIN roles r ON r.id=u.role_id WHERE u.is_active=1 AND r.can_manage_users=1').all();
    return rows.length === 1 && rows[0].id === Number(id);
  },
  deleteUser(id) { return db.prepare('DELETE FROM local_users WHERE id=?').run(id); },
  verifyLocalUser(username, password) {
    const user = this.getUserByUsername(username);
    // Same work for unknown usernames, so response time doesn't reveal which local accounts exist
    if (!user) { hashPassword(password, 'no-such-user'); return null; }
    if (!verifyPassword(password, user.password_salt, user.password_hash)) return null;
    db.prepare('UPDATE local_users SET last_login=unixepoch() WHERE id=?').run(user.id);
    return user;
  },

  getLdapConfig() {
    const r = db.prepare('SELECT * FROM ldap_config WHERE id=1').get();
    if (r) r.bind_password = secrets.decrypt(r.bind_password);
    return r;
  },
  saveLdapConfig(cfg) {
    db.prepare('UPDATE ldap_config SET enabled=?,url=?,bind_dn=?,bind_password=?,search_base=?,search_filter=?,tls_verify=?,connect_timeout_ms=?,default_role_id=? WHERE id=1')
      .run(cfg.enabled?1:0,cfg.url||'',cfg.bind_dn||'',secrets.encrypt(cfg.bind_password||''),cfg.search_base||'',cfg.search_filter||'(sAMAccountName={{username}})',cfg.tls_verify?1:0,cfg.connect_timeout_ms||5000,cfg.default_role_id||null);
    return this.getLdapConfig();
  },

  getLdapGroupMaps() {
    return db.prepare('SELECT m.*,r.name as role_name FROM ldap_group_role_map m JOIN roles r ON m.role_id=r.id ORDER BY m.label,m.group_dn').all();
  },
  addLdapGroupMap(group_dn, role_id, label) {
    const r = db.prepare('INSERT INTO ldap_group_role_map (group_dn,role_id,label) VALUES (?,?,?)').run(group_dn,role_id,label||group_dn);
    return db.prepare('SELECT m.*,r.name as role_name FROM ldap_group_role_map m JOIN roles r ON m.role_id=r.id WHERE m.id=?').get(r.lastInsertRowid);
  },
  updateLdapGroupMap(id, group_dn, role_id, label) {
    db.prepare('UPDATE ldap_group_role_map SET group_dn=?,role_id=?,label=? WHERE id=?').run(group_dn,role_id,label||group_dn,id);
    return db.prepare('SELECT m.*,r.name as role_name FROM ldap_group_role_map m JOIN roles r ON m.role_id=r.id WHERE m.id=?').get(id);
  },
  deleteLdapGroupMap(id) { return db.prepare('DELETE FROM ldap_group_role_map WHERE id=?').run(id); },

  createSession(data) {
    const token     = generateToken();
    const ttlSecs   = (data.session_ttl_h || 8) * 3600;
    const expiresAt = Math.floor(Date.now()/1000) + ttlSecs;
    db.prepare('INSERT INTO sessions (token,user_id,user_type,username,display_name,role_id,persistent,expires_at,ip_address,user_agent) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(tokenHash(token),data.user_id,data.user_type||'local',data.username,data.display_name||data.username,data.role_id,data.persistent?1:0,expiresAt,data.ip||'',data.ua||'');
    return { token, expiresAt };
  },
  getSession(token) {
    const s = db.prepare('SELECT s.*,r.name as role_name,r.can_view,r.can_edit_devices,r.can_manage_sites,r.can_manage_users,r.can_manage_snmp,r.can_poll FROM sessions s JOIN roles r ON s.role_id=r.id WHERE s.token=? AND s.expires_at>unixepoch()').get(tokenHash(token));
    if (s) db.prepare('UPDATE sessions SET last_seen=unixepoch() WHERE id=?').run(s.id);
    return s || null;
  },
  // Same as getSession but does not count as activity (used for background live updates)
  peekSession(token) {
    return db.prepare('SELECT s.user_id,s.user_type,s.role_id FROM sessions s JOIN roles r ON s.role_id=r.id WHERE s.token=? AND s.expires_at>unixepoch()').get(tokenHash(token)) || null;
  },
  deleteSession(token) { return db.prepare('DELETE FROM sessions WHERE token=?').run(tokenHash(token)); },
  deleteSessionById(id) { return db.prepare('DELETE FROM sessions WHERE id=?').run(id); },
  setSessionsRole(userId, userType, roleId) { db.prepare('UPDATE sessions SET role_id=? WHERE user_id=? AND user_type=?').run(roleId, String(userId), userType); },
  deleteUserSessions(userId, userType) {
    return db.prepare('DELETE FROM sessions WHERE user_id=? AND user_type=?').run(userId, userType||'local');
  },
  pruneExpiredSessions() { return db.prepare('DELETE FROM sessions WHERE expires_at<=unixepoch()').run(); },
  getActiveSessions() {
    return db.prepare('SELECT s.id,s.user_id,s.user_type,s.username,s.display_name,s.role_id,s.persistent,s.expires_at,s.created_at,s.last_seen,s.ip_address,s.user_agent,r.name as role_name FROM sessions s JOIN roles r ON s.role_id=r.id WHERE s.expires_at>unixepoch() ORDER BY s.last_seen DESC').all();
  },

  // Called by poller when auto-detection finds a working SNMP version.
  // Stores the discovered version so future polls skip the fallback sequence.
  // Only updates if device is currently set to 'auto' -- never overwrites a manual choice.
  setAllDevicesSnmpVersion(version) {
    const result = db.prepare("UPDATE devices SET snmp_version=?").run(version);
    return result.changes;
  },

  setDiscoveredSnmpVersion(deviceId, version) {
    db.prepare("UPDATE devices SET snmp_version=? WHERE id=? AND snmp_version='auto'")
      .run(version, deviceId);
  },

  // Save discovered auth/priv protocol combo. Only saves if device has no override yet.
  setDiscoveredSnmpAuth(deviceId, authProtocol, privProtocol) {
    db.prepare("UPDATE devices SET auth_protocol=?, priv_protocol=?, updated_at=unixepoch() WHERE id=? AND auth_protocol IS NULL")
      .run(authProtocol, privProtocol, deviceId);
  },

  // Auto-fill the part_number field if blank and we have a known model match.
  // Called from the poller after each successful poll -- never overwrites existing values.
  // Management card details from sysDescr. Kept on the device (not per poll) and written only when they change.
  saveNmcInfo(deviceId, n) {
    if (!n) return;
    const old = db.prepare('SELECT name,nmc_firmware FROM devices WHERE id=?').get(deviceId);
    if (old && old.nmc_firmware && n.nmc_firmware && old.nmc_firmware !== n.nmc_firmware)
      this.auditSystem('FIRMWARE_CHANGED', `${old.name}: ${old.nmc_firmware} -> ${n.nmc_firmware}`);
    db.prepare(`UPDATE devices SET sys_descr=?,nmc_model=?,nmc_serial=?,nmc_firmware=?,nmc_aos=?,nmc_boot=? WHERE id=? AND sys_descr<>?`)
      .run(n.sys_descr, n.nmc_model, n.nmc_serial, n.nmc_firmware, n.nmc_aos, n.nmc_boot, deviceId, n.sys_descr);
  },

  autoFillPartNumber(deviceId, partNumber) {
    if (!partNumber) return;
    const r = db.prepare(
      "UPDATE devices SET part_number=?, updated_at=unixepoch() WHERE id=? AND (part_number IS NULL OR part_number='')"
    ).run(partNumber, deviceId);
    if (r.changes) this.auditSystem('UPDATE_DEVICE', `${this.getDevice(deviceId).name}: replacement part set to ${partNumber}`);
  },

  // Auto-fill battery_installed date from SNMP if the field is currently blank.
  // APC (upsBasicBatteryLastReplaceDate) and Tripp Lite NMC5 report a last-replaced date.
  // Role-based site access control
  getRoleSiteIds(roleId) {
    const rows = db.prepare('SELECT site_id FROM site_role_access WHERE role_id=?').all(roleId);
    return rows.map(r => r.site_id);
  },
  setRoleSites(roleId, siteIds) {
    db.transaction(() => {
      db.prepare('DELETE FROM site_role_access WHERE role_id=?').run(roleId);
      const ins = db.prepare('INSERT OR IGNORE INTO site_role_access (role_id,site_id) VALUES (?,?)');
      for (const siteId of (siteIds || [])) ins.run(roleId, siteId);
    })();
  },
  // Returns null (unrestricted) or array of allowed site IDs based on the role
  getAllowedSiteIds(userId, userType, roleId) {
    const role = this.getRole(roleId);
    // Roles with can_manage_sites see all sites unconditionally
    if (role && role.can_manage_sites) return null;
    // Check role-based site restrictions -- applies to all user types
    const ids = this.getRoleSiteIds(roleId);
    return ids.length > 0 ? ids : null;
  },

  autoFillBatteryInstalled(deviceId, dateStr, override) {
    if (!dateStr) return;
    // Validate it looks like a date before writing (YYYY-MM-DD or similar)
    if (!/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return;
    // override=true (APC): the UPS date always wins, even over a manually entered date.
    // otherwise (Tripp Lite): fill when blank, or refresh a value that itself came from SNMP.
    const guard = override ? '' : " AND (battery_installed IS NULL OR battery_installed='' OR battery_installed_source='snmp')";
    const old = db.prepare('SELECT name,battery_installed FROM devices WHERE id=?').get(deviceId);
    const r = db.prepare(
      "UPDATE devices SET battery_installed=?, battery_installed_source='snmp', updated_at=unixepoch() WHERE id=? AND (battery_installed IS NULL OR battery_installed != ?)" + guard
    ).run(dateStr, deviceId, dateStr);
    if (r.changes) this.auditSystem('UPDATE_DEVICE', `${old.name}: battery installed date ${old.battery_installed ? old.battery_installed + ' -> ' : 'set to '}${dateStr} (read from the UPS)`);
  },

  // -- Alert subscriptions (per-user, per-site) -------------------------------
  upsertLdapUser(u) {
    db.prepare(`INSERT INTO ldap_users (username,display_name,email,role_id,last_login) VALUES (?,?,?,?,unixepoch())
      ON CONFLICT(username) DO UPDATE SET display_name=excluded.display_name,
        email=CASE WHEN excluded.email != '' THEN excluded.email ELSE ldap_users.email END,
        role_id=excluded.role_id, last_login=unixepoch()`)
      .run(u.username, u.display_name || u.username, u.email || '', u.role_id || null);
  },
  getAlertSubscriberList() {
    const subs = new Map(db.prepare('SELECT * FROM alert_subscribers').all().map(s => [s.user_type + ':' + s.username.toLowerCase(), s]));
    const siteRows = db.prepare('SELECT * FROM alert_subscriber_sites').all();
    const out = [];
    const add = (user_type, username, display_name, dirEmail, roleId, roleName, isAdmin, active) => {
      const s = subs.get(user_type + ':' + username.toLowerCase());
      out.push({
        user_type, username, display_name: display_name || username, role_name: roleName || '',
        is_admin: !!isAdmin, active: active !== 0, directory_email: dirEmail || '',
        email: s ? s.email : '', muted: s ? !!s.muted : false, enabled: s ? !!s.enabled : false, all_sites: s ? !!s.all_sites : false,
        site_ids: siteRows.filter(r => r.user_type === user_type && r.username.toLowerCase() === username.toLowerCase()).map(r => r.site_id),
      });
    };
    for (const u of db.prepare('SELECT u.*, r.name AS role_name, r.can_manage_users AS adm FROM local_users u JOIN roles r ON r.id=u.role_id ORDER BY u.username').all())
      add('local', u.username, u.display_name, u.email, u.role_id, u.role_name, u.adm, u.is_active);
    for (const u of db.prepare('SELECT u.*, r.name AS role_name, r.can_manage_users AS adm FROM ldap_users u LEFT JOIN roles r ON r.id=u.role_id ORDER BY u.username').all())
      add('ldap', u.username, u.display_name, u.email, u.role_id, u.role_name, u.adm, 1);
    return out;
  },
  saveAlertSubscribers(list) {
    const validSites = new Set(db.prepare('SELECT id FROM sites').all().map(s => s.id));
    const emailRe = /^[^\s@<>,;"'\r\n]{1,64}@[^\s@<>,;"'\r\n]{1,255}$/;
    db.transaction(() => {
      db.prepare('DELETE FROM alert_subscribers').run();
      db.prepare('DELETE FROM alert_subscriber_sites').run();
      const ins  = db.prepare('INSERT INTO alert_subscribers (user_type,username,email,enabled,all_sites,muted) VALUES (?,?,?,?,?,?)');
      const insS = db.prepare('INSERT OR IGNORE INTO alert_subscriber_sites (user_type,username,site_id) VALUES (?,?,?)');
      for (const s of (Array.isArray(list) ? list : [])) {
        if (!['local', 'ldap'].includes(s.user_type) || !s.username) continue;
        const email = String(s.email || '').trim();
        if (email && !emailRe.test(email)) throw new Error('Invalid email address: ' + email.slice(0, 80));
        const muted = s.muted ? 1 : 0;
        if (!s.enabled && !email && !muted) continue;
        ins.run(s.user_type, String(s.username), email, s.enabled ? 1 : 0, s.all_sites ? 1 : 0, muted);
        if (!s.all_sites) for (const id of (s.site_ids || [])) if (validSites.has(+id)) insS.run(s.user_type, String(s.username), +id);
      }
    })();
  },
  getLdapUsernames() { return db.prepare('SELECT username FROM ldap_users').all().map(r => r.username); },
  getLdapUserRoleId(username) { return (db.prepare('SELECT role_id FROM ldap_users WHERE username=?').get(username) || {}).role_id || null; },
  updateLdapUserDirectory(username, d) {
    db.prepare(`UPDATE ldap_users SET
        display_name=CASE WHEN ? != '' THEN ? ELSE display_name END,
        email=CASE WHEN ? != '' THEN ? ELSE email END,
        role_id=COALESCE(?, role_id)
      WHERE username=?`).run(d.display_name || '', d.display_name || '', d.email || '', d.email || '', d.role_id || null, username);
  },
  // Directory says this account is disabled or no longer in a mapped group: apply it now, not at next login
  applyLdapAccess(username, { role_id, disabled }) {
    if (disabled) db.prepare("UPDATE ldap_users SET role_id=NULL, email='' WHERE username=?").run(username);
    else db.prepare('UPDATE ldap_users SET role_id=? WHERE username=?').run(role_id || null, username);
    if (disabled || !role_id) return db.prepare("DELETE FROM sessions WHERE user_type='ldap' AND username=? COLLATE NOCASE").run(username).changes;
    db.prepare("UPDATE sessions SET role_id=? WHERE user_type='ldap' AND username=? COLLATE NOCASE").run(role_id, username);
    return 0;
  },
  addLdapUserManually(username, email) {
    db.prepare("INSERT OR IGNORE INTO ldap_users (username,display_name,email) VALUES (?,?,?)").run(username, username, email || '');
  },
  // Everyone who should be emailed about an alert on a device in this site
  getAlertRecipientsForSite(siteId, legacyList) {
    const out = new Map();   // lowercased email -> email
    const add = (e) => { e = String(e || '').trim(); if (e) out.set(e.toLowerCase(), e); };
    for (const e of String(legacyList || '').split(/[,;\s]+/)) add(e);
    const subs = new Map(db.prepare('SELECT * FROM alert_subscribers').all().map(s => [s.user_type + ':' + s.username.toLowerCase(), s]));
    const siteSet = new Set(db.prepare('SELECT user_type,username FROM alert_subscriber_sites WHERE site_id=?').all(siteId).map(r => r.user_type + ':' + r.username.toLowerCase()));
    const consider = (user_type, username, dirEmail, isAdmin, active) => {
      const key = user_type + ':' + username.toLowerCase();
      const s = subs.get(key);
      const email = (s && s.email) || dirEmail;
      if (!email || active === 0) return;
      if (isAdmin) { if (!(s && s.muted)) add(email); return; }        // admins: all alerts unless they opted out
      if (s && s.enabled && (s.all_sites || siteSet.has(key))) add(email);
    };
    for (const u of db.prepare('SELECT u.username,u.email,u.is_active,r.can_manage_users AS adm FROM local_users u JOIN roles r ON r.id=u.role_id').all())
      consider('local', u.username, u.email, u.adm, u.is_active);
    for (const u of db.prepare('SELECT u.username,u.email,r.can_manage_users AS adm FROM ldap_users u LEFT JOIN roles r ON r.id=u.role_id').all())
      consider('ldap', u.username, u.email, u.adm, 1);
    return [...out.values()];
  },

  getSetting(key, def = null) { return (db.prepare('SELECT value FROM app_settings WHERE key=?').get(key) || { value: def }).value; },
  setSetting(key, value) { db.prepare('INSERT INTO app_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)); },
  // How long "Keep me signed in" lasts for directory users (local accounts have their own length)
  getKeepSignedInHours() { return Math.min(720, Math.max(1, parseInt(this.getSetting('keep_signed_in_h', '8')) || 8)); },
  setKeepSignedInHours(h) {
    this.setSetting('keep_signed_in_h', h);
    // A shorter limit applies to people already signed in, too
    return db.prepare("UPDATE sessions SET expires_at=MIN(expires_at, created_at+?) WHERE user_type='ldap'").run(h * 3600).changes;
  },
  setSmtpVerify(on) { db.prepare('UPDATE alert_config SET smtp_tls_verify=? WHERE id=1').run(on ? 1 : 0); },

  getSystemStats() {
    const one = (sql) => { try { return db.prepare(sql).get(); } catch (_) { return null; } };
    const cnt = (t, where) => (one(`SELECT COUNT(*) c FROM ${t}${where ? ' WHERE ' + where : ''}`) || {}).c ?? null;
    const pr = (p) => { try { return db.pragma(p, { simple: true }); } catch (_) { return null; } };
    const pageSize = pr('page_size'), pages = pr('page_count'), free = pr('freelist_count');
    return {
      sqlite_version: (one('SELECT sqlite_version() v') || {}).v,
      journal_mode: pr('journal_mode'),
      free_bytes: pageSize && free != null ? pageSize * free : null,
      schema_version: (one('SELECT MAX(version) v FROM schema_migrations') || {}).v ?? null,
      counts: {
        sites: cnt('sites'), devices: cnt('devices'), poll_results: cnt('poll_results'),
        audit_log: cnt('audit_log'), alert_history: cnt('alert_history'),
        local_users: cnt('local_users'), ldap_users: cnt('ldap_users'),
        active_sessions: cnt('sessions', 'expires_at > unixepoch()'),
      },
      oldest_poll: (one('SELECT MIN(polled_at) t FROM poll_results') || {}).t ?? null,
      last_poll: (one('SELECT MAX(polled_at) t FROM poll_results') || {}).t ?? null,
      devices_reachable: (one('SELECT COUNT(*) c FROM devices WHERE last_seen > unixepoch()-900') || {}).c ?? null,
    };
  },
  savePingStatus(deviceId, ok, rtt) {
    db.prepare(`INSERT INTO ping_status (device_id,ok,rtt_ms,checked_at) VALUES (?,?,?,unixepoch())
      ON CONFLICT(device_id) DO UPDATE SET ok=excluded.ok, rtt_ms=excluded.rtt_ms, checked_at=unixepoch()`)
      .run(deviceId, ok, rtt ?? null);
  },
  getPingStatusAll() {
    return db.prepare('SELECT p.device_id, p.ok, p.rtt_ms, p.checked_at, d.site_id FROM ping_status p JOIN devices d ON d.id=p.device_id').all();
  },

  updateAlertStateField(deviceId, field, value) {
    db.prepare(`UPDATE alert_state SET ${field}=? WHERE device_id=?`).run(value, deviceId);
  },
  clearAlertStateField(deviceId, field) {
    db.prepare(`UPDATE alert_state SET ${field}=NULL WHERE device_id=?`).run(deviceId);
  },
  logAlertHistory(deviceId, eventType, detail) {
    db.prepare('INSERT INTO alert_history (device_id, event_type, detail) VALUES (?,?,?)').run(deviceId, eventType, detail || '');
    // Keep only last 50 per device
    db.prepare('DELETE FROM alert_history WHERE device_id=? AND id NOT IN (SELECT id FROM alert_history WHERE device_id=? ORDER BY ts DESC LIMIT 50)').run(deviceId, deviceId);
  },
  getAlertHistory(deviceId, limit) {
    return db.prepare('SELECT * FROM alert_history WHERE device_id=? ORDER BY ts DESC LIMIT ?').all(deviceId, limit || 10);
  },

  // ── Acknowledged problems and maintenance (see silence.js) ──────────────────
  getSilences() { return db.prepare('SELECT * FROM device_silence').all(); },
  saveSilence(deviceId, kind, until, keys, note, user) {
    db.prepare(`INSERT INTO device_silence (device_id,kind,until_ts,keys,note,by_user) VALUES (?,?,?,?,?,?)
      ON CONFLICT(device_id,kind) DO UPDATE SET until_ts=excluded.until_ts,keys=excluded.keys,note=excluded.note,by_user=excluded.by_user,created_at=unixepoch()`).run(deviceId, kind, until, keys, note || '', user);
  },
  setSilenceKeys(deviceId, keys) { db.prepare("UPDATE device_silence SET keys=? WHERE device_id=? AND kind='ack'").run(keys, deviceId); },
  deleteSilence(deviceId, kind) { return db.prepare('DELETE FROM device_silence WHERE device_id=? AND kind=?').run(deviceId, kind).changes > 0; },

  // ── Alerting ────────────────────────────────────────────────────────────────
  getAlertConfig() {
    const r = db.prepare('SELECT * FROM alert_config WHERE id=1').get();
    if (r) r.smtp_pass = secrets.decrypt(r.smtp_pass);
    return r;
  },
  saveAlertConfig(cfg) {
    const { parseDays, TIME_RE } = require('./schedule');
    const cur  = db.prepare('SELECT reminder_mode,reminder_days,reminder_time,reminder_sched_at,smtp_tls_verify FROM alert_config WHERE id=1').get();
    const mode = cfg.reminder_mode === undefined ? cur.reminder_mode : (cfg.reminder_mode === 'schedule' ? 'schedule' : 'interval');
    const days = cfg.reminder_days === undefined ? cur.reminder_days : parseDays(cfg.reminder_days).join(',');
    const time = cfg.reminder_time === undefined ? cur.reminder_time : String(cfg.reminder_time);
    if (!TIME_RE.test(time)) throw new Error('Reminder time must be HH:MM');
    if (mode === 'schedule' && !days) throw new Error('Pick at least one day for reminders');
    const changed = mode !== cur.reminder_mode || days !== cur.reminder_days || time !== cur.reminder_time;
    const schedAt = changed ? Math.floor(Date.now() / 1000) : cur.reminder_sched_at;
    db.prepare(`UPDATE alert_config SET
      enabled=?,smtp_host=?,smtp_port=?,smtp_secure=?,smtp_user=?,smtp_pass=?,
      smtp_from=?,recipients=?,alert_critical=?,alert_warning=?,alert_offline=?,reminder_hours=?,
      alert_self_test_fail=?,alert_not_charging=?,alert_battery_age=?,battery_age_years=?,battery_warn_days=?,
      alert_recovery=?,alert_high_load=?,high_load_threshold=?,
      alert_high_temp=?,high_temp_threshold=?,
      reminder_mode=?,reminder_days=?,reminder_time=?,reminder_sched_at=?,smtp_tls_verify=?
      WHERE id=1`).run(
      cfg.enabled?1:0, cfg.smtp_host||'', cfg.smtp_port||587, cfg.smtp_secure?1:0,
      cfg.smtp_user||'',
      (cfg.smtp_pass && cfg.smtp_pass !== '********') ? secrets.encrypt(cfg.smtp_pass) : db.prepare('SELECT smtp_pass FROM alert_config WHERE id=1').get()?.smtp_pass || '',
      cfg.smtp_from||'', cfg.recipients||'',
      cfg.alert_critical?1:0, cfg.alert_warning?1:0, cfg.alert_offline?1:0,
      cfg.reminder_hours||24,
      cfg.alert_self_test_fail?1:0, cfg.alert_not_charging?1:0,
      cfg.alert_battery_age?1:0, Math.min(10, Math.max(0.5, parseFloat(cfg.battery_age_years)||4.0)),
      Math.min(365, Math.max(1, parseInt(cfg.battery_warn_days)||60)),
      cfg.alert_recovery?1:0, cfg.alert_high_load?1:0, parseInt(cfg.high_load_threshold)||80,
      cfg.alert_high_temp?1:0, parseInt(cfg.high_temp_threshold)||35,
      mode, days, time, schedAt,
      cfg.smtp_tls_verify === undefined ? cur.smtp_tls_verify : (cfg.smtp_tls_verify ? 1 : 0)
    );
    return this.getAlertConfig();
  },
  getAlertState(deviceId) {
    return db.prepare('SELECT * FROM alert_state WHERE device_id=?').get(deviceId);
  },
  upsertAlertState(deviceId, status, reachable) {
    const failures = reachable ? 0 : null; // null = increment
    db.prepare(`INSERT INTO alert_state (device_id, last_status, consecutive_failures)
      VALUES (?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        last_status = excluded.last_status,
        consecutive_failures = CASE WHEN ? THEN 0 ELSE consecutive_failures + 1 END`)
      .run(deviceId, status, reachable ? 0 : 1, reachable ? 1 : 0);
  },
  markAlerted(deviceId, status) {
    db.prepare(`INSERT INTO alert_state (device_id, last_status, alerted_status, last_alerted_at)
      VALUES (?,?,?,unixepoch())
      ON CONFLICT(device_id) DO UPDATE SET
        alerted_status=excluded.alerted_status,
        last_alerted_at=unixepoch()`)
      .run(deviceId, status, status);
  },
  clearAlertState(deviceId) {
    db.prepare('UPDATE alert_state SET alerted_status=NULL, last_alerted_at=NULL WHERE device_id=?').run(deviceId);
  },
  auditLog(username, ip, action, target, detail, success=true) {
    return db.prepare('INSERT INTO audit_log (username,ip,action,target,detail,success) VALUES (?,?,?,?,?,?)').run(String(username||'').slice(0,128),ip||'',action,String(target||'').slice(0,300),String(detail||'').slice(0,500),success?1:0);
  },
  pruneAuditLog(days=365) { return db.prepare('DELETE FROM audit_log WHERE ts<unixepoch()-?').run(days*86400); },
  // Something BattStat did by itself. No IP address, which a signed-in user always has, so an account that
  // happens to be called "System" cannot pass for one of these. Never throws: logging must not break the task.
  auditSystem(action, detail, success=true) {
    try { this.auditLog('System', '', action, '', detail, success); } catch (e) { console.error('[audit]', e.message); }
  },
  getAuditLog(limit=200, who='') {
    const sys = "(username='System' COLLATE NOCASE AND ip='')";
    const where = who === 'system' ? 'WHERE ' + sys : who === 'users' ? 'WHERE NOT ' + sys : '';
    return db.prepare(`SELECT *, ${sys} AS is_system FROM audit_log ${where} ORDER BY ts DESC, id DESC LIMIT ?`).all(limit);
  },
  bootRestore,   // outcome of a restore applied at this start, or undefined
  getRaw() { return db; },   // used by dbtools (backup API, VACUUM)
};
