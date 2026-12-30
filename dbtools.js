'use strict';
// Database tools: consistent backups, restore, compact, integrity check, scheduled backup.
const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const db = require('./db');
const { isSqlite, NAME_RE } = require('./restore-boot');

const DB_PATH    = process.env.DB_PATH || path.join(__dirname, 'data', 'battstat.db');
const DATA_DIR   = path.dirname(DB_PATH);
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MAX_UPLOAD = 1024 * 1024 * 1024;   // 1 GiB
let busy = null;

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14).replace(/^(\d{8})(\d{6})$/, '$1-$2');
const size = (p) => { try { return fs.statSync(p).size; } catch (_) { return 0; } };
const kindOf = (n) => (/-(auto|prerestore|upload)\.db$/.exec(n) || [null, 'manual'])[1];

function freeBytes(dir) { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch (_) { return Infinity; } }
function exclusive(label, fn) {
  if (busy) return Promise.reject(new Error(`Another database operation is running (${busy})`));
  busy = label;
  return Promise.resolve().then(fn).finally(() => { busy = null; });
}

function backupPath(name) {
  if (!NAME_RE.test(String(name || ''))) throw new Error('Invalid backup name');
  const p = path.join(BACKUP_DIR, name);
  if (path.dirname(p) !== BACKUP_DIR) throw new Error('Invalid backup name');
  return p;
}

function listBackups() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  return fs.readdirSync(BACKUP_DIR).filter(n => NAME_RE.test(n)).map(n => {
    const st = fs.statSync(path.join(BACKUP_DIR, n));
    return { name: n, kind: kindOf(n), size: st.size, created: Math.floor(st.mtimeMs / 1000) };
  }).sort((a, b) => b.created - a.created);
}

// Open a finished backup copy, drop live session tokens (a backup must not contain usable logins), tighten perms.
function scrub(file) {
  const c = new Database(file);
  try { c.exec('DELETE FROM sessions'); } finally { c.close(); }
  fs.chmodSync(file, 0o600);
}

function createBackup(kind = 'manual') {
  return exclusive('backup', async () => {
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const need = (size(DB_PATH) + size(DB_PATH + '-wal')) * 1.1;
    if (freeBytes(DATA_DIR) < need) throw new Error('Not enough free disk space for a backup');
    const name = `battstat-${stamp()}${kind === 'manual' ? '' : '-' + kind}.db`;
    const dest = backupPath(name);
    await db.getRaw().backup(dest);          // SQLite online backup: consistent while the app is running
    scrub(dest);
    return { name, size: size(dest), kind };
  });
}

function pruneBackups() {
  const keep = Math.max(1, parseInt(process.env.BATTSTAT_BACKUP_KEEP || '14', 10) || 14);
  const all = listBackups();
  const drop = [
    ...all.filter(b => b.kind === 'auto').slice(keep),
    ...all.filter(b => b.kind === 'prerestore').slice(3),
  ];
  for (const b of drop) { try { fs.unlinkSync(backupPath(b.name)); } catch (_) {} }
  return drop.length;
}

function deleteBackup(name) { fs.unlinkSync(backupPath(name)); }

// Is this file a restorable BattStat database? Throws a readable error if not.
function validateDbFile(file) {
  if (!isSqlite(file)) throw new Error('Not a SQLite database file');
  const t = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const q = t.pragma('quick_check', { simple: true });
    if (q !== 'ok') throw new Error('Database is damaged: ' + q);
    const have = new Set(t.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
    for (const need of ['sites', 'devices', 'roles', 'local_users', 'schema_migrations'])
      if (!have.has(need)) throw new Error('Not a BattStat database (missing table ' + need + ')');
    const v = t.prepare('SELECT MAX(version) v FROM schema_migrations').get().v || 0;
    const cur = db.getSystemStats().schema_version || 0;
    if (v > cur) throw new Error(`This backup is from a newer BattStat (schema ${v} > ${cur}). Upgrade first.`);
    return { schema_version: v, devices: t.prepare('SELECT COUNT(*) c FROM devices').get().c, sites: t.prepare('SELECT COUNT(*) c FROM sites').get().c };
  } finally { t.close(); }
}

// Receive an uploaded backup (streamed to disk, size-capped), validate, keep as "-upload".
function receiveUpload(req) {
  return exclusive('upload', () => new Promise((resolve, reject) => {
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const tmp = path.join(BACKUP_DIR, '.upload-' + crypto.randomBytes(6).toString('hex'));
    const out = fs.createWriteStream(tmp, { mode: 0o600 });
    let n = 0, dead = false;
    const fail = (e) => { if (dead) return; dead = true; out.destroy(); fs.rm(tmp, { force: true }, () => reject(e)); };
    req.on('data', (c) => { n += c.length; if (n > MAX_UPLOAD) { fail(new Error('File too large (max 1 GB)')); req.destroy(); } });
    req.on('error', fail);
    out.on('error', fail);
    req.pipe(out);
    out.on('finish', () => {
      if (dead) return;
      try {
        const info = validateDbFile(tmp);
        scrub(tmp);
        const name = `battstat-${stamp()}-upload.db`;
        fs.renameSync(tmp, backupPath(name));
        resolve({ name, size: n, ...info });
      } catch (e) { fail(e); }
    });
  }));
}

// Stage a restore: safety backup first, then marker + restart (the swap happens in restore-boot.js).
function stageRestore(name, user) {
  return exclusive('restore', async () => {
    const src = backupPath(name);
    if (!fs.existsSync(src)) throw new Error('Backup not found');
    const info = validateDbFile(src);
    // safety copy of the current database (createBackup is exclusive, so inline the same steps)
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const safety = `battstat-${stamp()}-prerestore.db`;
    await db.getRaw().backup(backupPath(safety));
    scrub(backupPath(safety));
    fs.writeFileSync(path.join(DATA_DIR, 'restore-pending.json'), JSON.stringify({ file: name, by: user, at: Date.now() }), { mode: 0o600 });
    return { ...info, safety_backup: safety };
  });
}

function compact(pruneDays) {
  return exclusive('compact', async () => {
    const raw = db.getRaw();
    const before = size(DB_PATH) + size(DB_PATH + '-wal');
    if (freeBytes(DATA_DIR) < size(DB_PATH) * 1.2) throw new Error('Not enough free disk space to compact (needs ~1.2x the database size)');
    let pruned = 0;
    if (pruneDays) {
      const days = Math.max(1, Math.min(3650, parseInt(pruneDays, 10) || 0));
      if (days) pruned = db.pruneOldPolls(days).changes || 0;
    }
    await new Promise(r => setImmediate(r));
    raw.pragma('wal_checkpoint(TRUNCATE)');
    raw.exec('VACUUM');
    raw.pragma('wal_checkpoint(TRUNCATE)');
    raw.exec('PRAGMA optimize');
    return { before, after: size(DB_PATH) + size(DB_PATH + '-wal'), pruned_rows: pruned };
  });
}

function integrityCheck() {
  return exclusive('integrity check', async () => {
    const raw = db.getRaw();
    const rows = raw.pragma('integrity_check').map(r => r.integrity_check);
    const fk = raw.pragma('foreign_key_check');
    return { ok: rows.length === 1 && rows[0] === 'ok' && fk.length === 0, messages: rows.slice(0, 10), foreign_key_problems: fk.length };
  });
}

// Daily automatic backup (skipped if BATTSTAT_AUTO_BACKUP=0)
function startAutoBackup() {
  if (String(process.env.BATTSTAT_AUTO_BACKUP ?? '1') === '0') { console.log('[dbtools] automatic backups disabled'); return; }
  const check = async () => {
    try {
      const last = listBackups().find(b => b.kind === 'auto');
      if (!last || Date.now() / 1000 - last.created > 23 * 3600) {
        const r = await createBackup('auto');
        const removed = pruneBackups();
        db.auditSystem('DB_BACKUP', `Daily backup ${r.name}` + (removed ? `, ${removed} old backup(s) removed` : ''));
        console.log(`[dbtools] automatic backup created: ${r.name}`);
      }
    } catch (e) { console.error('[dbtools] automatic backup failed:', e.message); db.auditSystem('DB_BACKUP', 'Daily backup failed: ' + e.message, false); }
  };
  setTimeout(check, 5 * 60 * 1000);
  setInterval(check, 3 * 3600 * 1000);
}

function getStatus() {
  const raw = db.getRaw();
  return {
    path: DB_PATH, size: size(DB_PATH), wal_size: size(DB_PATH + '-wal'),
    free_bytes: (() => { try { return raw.pragma('freelist_count', { simple: true }) * raw.pragma('page_size', { simple: true }); } catch (_) { return null; } })(),
    disk_free: freeBytes(DATA_DIR) === Infinity ? null : freeBytes(DATA_DIR),
    busy, backups: listBackups(),
    auto_backup: String(process.env.BATTSTAT_AUTO_BACKUP ?? '1') !== '0',
    keep: Math.max(1, parseInt(process.env.BATTSTAT_BACKUP_KEEP || '14', 10) || 14),
  };
}

module.exports = { createBackup, listBackups, deleteBackup, backupPath, validateDbFile, receiveUpload, stageRestore, compact, integrityCheck, startAutoBackup, getStatus, pruneBackups };
