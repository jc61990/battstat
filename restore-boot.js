'use strict';
// Applied at process start, BEFORE the database is opened (required first by db.js).
// A restore is staged by dbtools.stageRestore() (marker file + service restart); the actual file swap
// happens here so no live connection is holding the old database open.
const fs   = require('fs');
const path = require('path');

const NAME_RE = /^battstat-\d{8}-\d{6}(?:-(?:auto|prerestore|upload))?\.db$/;

function isSqlite(file) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(16); fs.readSync(fd, b, 0, 16, 0); return b.toString('latin1') === 'SQLite format 3\0'; }
  finally { fs.closeSync(fd); }
}

function applyPendingRestore(dbPath) {
  const dir = path.dirname(dbPath);
  const marker = path.join(dir, 'restore-pending.json');
  if (!fs.existsSync(marker)) return;
  let m = {};
  try {
    m = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (!NAME_RE.test(String(m.file || ''))) throw new Error('bad backup name in marker');
    const src = path.join(dir, 'backups', m.file);
    if (!fs.existsSync(src) || !isSqlite(src)) throw new Error('backup file missing or not a SQLite database');
    const Database = require('better-sqlite3');
    const t = new Database(src, { readonly: true, fileMustExist: true });
    const ok = t.pragma('quick_check', { simple: true });
    t.close();
    if (ok !== 'ok') throw new Error('backup failed integrity check: ' + ok);

    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(dbPath + ext)) fs.renameSync(dbPath + ext, `${dbPath}.pre-restore-${stamp}${ext}`);
    }
    fs.copyFileSync(src, dbPath);
    fs.chmodSync(dbPath, 0o660);
    // keep only the two most recent pre-restore copies
    const olds = fs.readdirSync(dir).filter(f => /\.pre-restore-\d{14}$/.test(f)).sort().reverse();
    for (const f of olds.slice(2)) for (const ext of ['', '-wal', '-shm']) { try { fs.unlinkSync(path.join(dir, f + ext)); } catch (_) {} }
    console.log(`[restore] database restored from ${m.file}`);
    return { ok: true, detail: `Database restored from ${m.file}, requested by ${m.by || 'unknown'}` };
  } catch (e) {
    console.error('[restore] restore failed, keeping current database:', e.message);
    return { ok: false, detail: `Restore failed, current database kept: ${e.message}` };
  } finally {
    try { fs.unlinkSync(marker); } catch (_) {}
  }
}

module.exports = { applyPendingRestore, isSqlite, NAME_RE };
