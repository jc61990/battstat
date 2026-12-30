'use strict';
// TLS certificate manager. The web app only stores/validates certificates and *requests* that the root helper
// (battstat-ssl-apply, run by systemd) installs the selected one for nginx and reloads it. The app itself never
// gets root and never touches nginx.
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const tls    = require('tls');
const crypto = require('crypto');
const { execFile } = require('child_process');

const DB_PATH   = process.env.DB_PATH || path.join(__dirname, 'data', 'battstat.db');
const DATA_DIR  = path.dirname(DB_PATH);
const CERT_ROOT = path.join(DATA_DIR, 'certs');
const SSL_DIR   = process.env.BATTSTAT_SSL_DIR   || '/etc/battstat/ssl';
const STATE_DIR = process.env.BATTSTAT_SSL_STATE || '/var/lib/battstat-ssl';
const HELPER    = '/usr/local/sbin/battstat-ssl-apply';
const ID_RE     = /^[a-f0-9]{16}$/;
const MAX_FIELD = 60000;

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } };
const certDir = (id) => { if (!ID_RE.test(String(id))) throw new Error('Invalid certificate id'); return path.join(CERT_ROOT, id); };

// ── parsing ─────────────────────────────────────────────────────────────────
function certBlocks(text) { return String(text).match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []; }

function toX509(blocks) {
  return blocks.slice(0, 10).map(b => {
    try { return new crypto.X509Certificate(b); } catch (_) { throw new Error('A certificate in the file could not be read (is it PEM text?)'); }
  });
}

function parseKey(text, passphrase) {
  const m = /-----BEGIN (?:ENCRYPTED |RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:ENCRYPTED |RSA |EC )?PRIVATE KEY-----/.exec(String(text));
  if (!m) throw new Error('No private key found (expected a PEM "BEGIN PRIVATE KEY" block)');
  try {
    const key = crypto.createPrivateKey({ key: m[0], passphrase: passphrase || undefined });
    return { key, pem: key.export({ type: 'pkcs8', format: 'pem' }) };   // always stored unencrypted PKCS#8 (nginx cannot prompt)
  } catch (e) {
    if (/passphrase|decrypt|bad password|PEM_read|interrupted or cancelled|bad decrypt/i.test(e.message)) throw new Error('The private key is password protected. Enter the key password (or it is wrong).');
    throw new Error('The private key could not be read: ' + e.message.split('\n')[0]);
  }
}

// leaf = the certificate matching the key; then follow issuers; unrelated certs are dropped
function buildChain(certs, key) {
  const leaf = certs.find(c => { try { return c.checkPrivateKey(key); } catch (_) { return false; } });
  if (!leaf) throw new Error('The certificate does not match the private key.');
  const chain = [leaf];
  for (let guard = 0; guard < 8; guard++) {
    const last = chain[chain.length - 1];
    if (last.subject === last.issuer) break;                          // root reached
    const next = certs.find(c => !chain.includes(c) && last.checkIssued(c));
    if (!next) break;
    chain.push(next);
  }
  return { leaf, chain, dropped: certs.length - chain.length };
}

function describe(leaf) {
  const san = String(leaf.subjectAltName || '').split(/,\s*/).filter(s => s.startsWith('DNS:') || s.startsWith('IP Address:')).map(s => s.replace(/^DNS:|^IP Address:/, ''));
  const cn = (/CN=([^\n]+)/.exec(leaf.subject) || [])[1] || '';
  return {
    subject: leaf.subject.replace(/\n/g, ', '), issuer: leaf.issuer.replace(/\n/g, ', '), cn, names: san.length ? san : (cn ? [cn] : []),
    not_before: Math.floor(new Date(leaf.validFrom).getTime() / 1000), not_after: Math.floor(new Date(leaf.validTo).getTime() / 1000),
    fingerprint: leaf.fingerprint256, key_type: leaf.publicKey.asymmetricKeyType + (leaf.publicKey.asymmetricKeyDetails && leaf.publicKey.asymmetricKeyDetails.modulusLength ? ' ' + leaf.publicKey.asymmetricKeyDetails.modulusLength : ''),
    self_signed: leaf.subject === leaf.issuer,
  };
}

// ── PFX / PKCS#12 → PEM via openssl (password only through the environment, never argv) ──
function pfxToPem(buf, password) {
  const tmpDir = path.join(CERT_ROOT, '.tmp-' + crypto.randomBytes(6).toString('hex'));
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  const file = path.join(tmpDir, 'in.pfx');
  fs.writeFileSync(file, buf, { mode: 0o600 });
  const run = (extra) => new Promise((resolve, reject) => {
    execFile('openssl', ['pkcs12', '-in', file, '-nodes', '-passin', 'env:BATTSTAT_PFX_PASS', ...extra],
      { env: { PATH: process.env.PATH, BATTSTAT_PFX_PASS: password || '' }, timeout: 15000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => err ? reject(Object.assign(err, { stderr: String(stderr || '') })) : resolve(String(stdout)));
  });
  return run([]).catch(e => {
    if (e.code === 'ENOENT') throw new Error('openssl is not installed on the server');
    if (/mac verify|invalid password|wrong password/i.test(e.stderr)) throw new Error('Wrong PFX password');
    return run(['-legacy']).catch(e2 => {
      if (/mac verify|invalid password|wrong password/i.test(e2.stderr)) throw new Error('Wrong PFX password');
      throw new Error('The PFX file could not be read');
    });
  }).finally(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
}

// ── store ───────────────────────────────────────────────────────────────────
function save(leafInfo, chain, keyPem, name) {
  fs.mkdirSync(CERT_ROOT, { recursive: true, mode: 0o700 });
  for (const id of fs.readdirSync(CERT_ROOT).filter(n => ID_RE.test(n))) {
    try { if (JSON.parse(read(path.join(CERT_ROOT, id, 'meta.json'))).fingerprint === leafInfo.fingerprint) throw new Error('This certificate is already installed'); }
    catch (e) { if (e.message.startsWith('This certificate')) throw e; }
  }
  const id = crypto.randomBytes(8).toString('hex');
  const dir = certDir(id);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'cert.pem'), chain.map(c => c.toString().trim()).join('\n') + '\n', { mode: 0o644 });
  fs.writeFileSync(path.join(dir, 'key.pem'), keyPem, { mode: 0o600 });
  const meta = { id, name: String(name || leafInfo.cn || leafInfo.names[0] || 'Certificate').slice(0, 80), added_at: Math.floor(Date.now() / 1000), chain_length: chain.length, ...leafInfo };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), { mode: 0o644 });
  return meta;
}

function finish(certs, key, name) {
  const { leaf, chain, dropped } = buildChain(certs, key.key);
  const info = describe(leaf);
  const now = Date.now() / 1000;
  if (info.not_after < now) throw new Error('This certificate has expired.');
  const meta = save(info, chain, key.pem, name);
  return { ...meta, dropped, warnings: info.not_before > now ? ['This certificate is not valid yet.'] : [] };
}

function importPem({ cert, chain, key, key_password, name }) {
  for (const f of [cert, chain, key]) if (f && String(f).length > MAX_FIELD) throw new Error('File too large');
  const certs = toX509([...certBlocks(cert || ''), ...certBlocks(chain || '')]);
  if (!certs.length) throw new Error('No certificate found (expected a PEM "BEGIN CERTIFICATE" block)');
  return finish(certs, parseKey(key, key_password), name);
}

async function importPfx({ pfx_base64, password, name }) {
  const buf = Buffer.from(String(pfx_base64 || ''), 'base64');
  if (!buf.length || buf.length > 100000) throw new Error('PFX file missing or too large');
  fs.mkdirSync(CERT_ROOT, { recursive: true, mode: 0o700 });
  const pem = await pfxToPem(buf, password);
  const certs = toX509(certBlocks(pem));
  if (!certs.length) throw new Error('The PFX file contains no certificate');
  return finish(certs, parseKey(pem, undefined), name);
}

function list() {
  if (!fs.existsSync(CERT_ROOT)) return [];
  const now = Date.now() / 1000;
  return fs.readdirSync(CERT_ROOT).filter(n => ID_RE.test(n)).map(id => {
    try { const m = JSON.parse(read(path.join(CERT_ROOT, id, 'meta.json'))); return { ...m, days_left: Math.floor((m.not_after - now) / 86400) }; }
    catch (_) { return null; }
  }).filter(Boolean).sort((a, b) => b.added_at - a.added_at);
}

function selectedId() { const s = (read(path.join(CERT_ROOT, 'selected')) || '').trim(); return ID_RE.test(s) ? s : null; }

function select(id) {
  const dir = certDir(id);
  const m = JSON.parse(read(path.join(dir, 'meta.json')) || 'null');
  if (!m) throw new Error('Certificate not found');
  if (m.not_after < Date.now() / 1000) throw new Error('This certificate has expired and cannot be used.');
  fs.writeFileSync(path.join(CERT_ROOT, 'selected'), id + '\n', { mode: 0o644 });
  return m;
}

function activeInfo() {
  const pem = read(path.join(SSL_DIR, 'active', 'fullchain.pem'));
  if (!pem) return null;
  try { const c = new crypto.X509Certificate(certBlocks(pem)[0]); return describe(c); } catch (_) { return null; }
}

function remove(id) {
  const dir = certDir(id);
  const m = JSON.parse(read(path.join(dir, 'meta.json')) || 'null');
  if (!m) throw new Error('Certificate not found');
  const act = activeInfo();
  if (act && act.fingerprint === m.fingerprint) throw new Error('This certificate is currently in use by the web server. Select another one and reload first.');
  if (selectedId() === id) fs.rmSync(path.join(CERT_ROOT, 'selected'), { force: true });
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── applying ────────────────────────────────────────────────────────────────
const helperInstalled = () => fs.existsSync(HELPER) && fs.existsSync(SSL_DIR);

function requestReload() {
  if (!helperInstalled()) throw new Error('The SSL helper is not installed. Run "sudo bash upgrade.sh" on the server once.');
  const id = selectedId();
  if (!id) throw new Error('Select a certificate first');
  select(id);                                                       // re-validates (exists, not expired)
  const nonce = crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(path.join(CERT_ROOT, 'reload-request'), `id=${id}\nnonce=${nonce}\n`, { mode: 0o644 });
  return { nonce, id };
}

function lastResult() { try { return JSON.parse(read(path.join(STATE_DIR, 'result.json'))); } catch (_) { return null; } }

// The root helper does the work a moment later: record what it reports
function auditOutcome(nonce) {
  const db = require('./db');
  let tries = 0;
  const t = setInterval(() => {
    const r = lastResult();
    if (r && r.nonce === nonce) { clearInterval(t); db.auditSystem('SSL_APPLY', r.message, !!r.ok); }
    else if (++tries >= 30) { clearInterval(t); db.auditSystem('SSL_APPLY', 'No answer from the SSL helper after 60 seconds', false); }
  }, 2000);
  t.unref();
}

function liveCheck() {
  const origin = process.env.ALLOWED_ORIGIN || '';
  let host = ''; try { host = new URL(origin).hostname; } catch (_) {}
  if (!host) return Promise.resolve({ checked: false });
  return new Promise((resolve) => {
    const s = tls.connect({ host: '127.0.0.1', port: 443, servername: host, rejectUnauthorized: false, timeout: 3000 }, () => {
      const c = s.getPeerCertificate();
      s.end();
      resolve({ checked: true, host, fingerprint: c && c.fingerprint256 });
    });
    s.on('timeout', () => { s.destroy(); resolve({ checked: false, error: 'timeout' }); });
    s.on('error', (e) => resolve({ checked: false, error: e.code || e.message }));
  });
}

async function status() {
  const certs = list();
  const active = activeInfo();
  const live = await liveCheck();
  let host = ''; try { host = new URL(process.env.ALLOWED_ORIGIN || '').hostname; } catch (_) {}
  const covers = (c) => !host || (c.names || []).some(n => n === host || (n.startsWith('*.') && host.split('.').slice(1).join('.') === n.slice(2)));
  return {
    managed: helperInstalled(), host, selected: selectedId(),
    certs: certs.map(c => ({ ...c, active: !!(active && active.fingerprint === c.fingerprint), covers_host: covers(c) })),
    active, live: { ...live, matches_active: !!(live.fingerprint && active && live.fingerprint === active.fingerprint) },
    last_result: lastResult(),
  };
}

module.exports = { importPem, importPfx, list, select, remove, requestReload, auditOutcome, status, helperInstalled, selectedId };
