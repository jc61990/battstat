'use strict';
// Encryption-at-rest for stored credentials (SNMP keys/community, LDAP bind
// password, SMTP password). AES-256-GCM, random IV per value.
// Key source: BATTSTAT_SECRET_KEY env (64 hex chars) or <data dir>/.secret.key
// (auto-generated, mode 0600). Back the key file up with the database.
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');

const PREFIX = 'enc:v1:';
let _key = null, _warned = false;

function keyPath() {
  const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'battstat.db');
  return path.join(path.dirname(dbPath), '.secret.key');
}

function loadKey() {
  if (_key) return _key;
  const env = process.env.BATTSTAT_SECRET_KEY;
  if (env) {
    if (!/^[0-9a-fA-F]{64}$/.test(env)) throw new Error('BATTSTAT_SECRET_KEY must be 64 hex characters');
    return (_key = Buffer.from(env, 'hex'));
  }
  const p = keyPath();
  try {
    const hex = fs.readFileSync(p, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`${p} is corrupt`);
    return (_key = Buffer.from(hex, 'hex'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const k = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, k.toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  return (_key = k);
}

function isEncrypted(v) { return typeof v === 'string' && v.startsWith(PREFIX); }

function encrypt(plain) {
  if (plain === null || plain === undefined || plain === '') return '';
  if (isEncrypted(plain)) return plain;
  const iv = crypto.randomBytes(12);
  const c  = crypto.createCipheriv('aes-256-gcm', loadKey(), iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return PREFIX + [iv, c.getAuthTag(), ct].map(b => b.toString('base64')).join('.');
}

// Legacy plaintext values pass through unchanged.
function decrypt(v) {
  if (!isEncrypted(v)) return v;
  try {
    const [iv, tag, ct] = v.slice(PREFIX.length).split('.').map(s => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', loadKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  } catch (e) {
    // Wrong key (database restored without its .secret.key): treat as "not set" so the app still runs and it can be re-entered
    if (!_warned) { _warned = true; console.error('[secrets] stored credentials cannot be decrypted with this .secret.key; re-enter the SNMP, LDAP and SMTP passwords'); }
    return '';
  }
}

module.exports = { encrypt, decrypt, isEncrypted };
