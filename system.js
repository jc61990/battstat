'use strict';
// Read-only host / application diagnostics for the System page (administrators only).
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const db   = require('./db');

const APP_DIR  = __dirname;
const DB_PATH  = process.env.DB_PATH || path.join(APP_DIR, 'data', 'battstat.db');
const DATA_DIR = path.dirname(DB_PATH);
const PKG      = require('./package.json');

// ── Recent errors (in-memory ring buffer) ───────────────────────────────────
const errors = [];
function installErrorCapture() {
  const orig = console.error.bind(console);
  console.error = (...a) => {
    try {
      errors.push({ t: Math.floor(Date.now() / 1000), msg: a.map(x => x instanceof Error ? x.message : (typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 400) });
      if (errors.length > 30) errors.shift();
    } catch (_) {}
    orig(...a);
  };
}

// ── helpers ─────────────────────────────────────────────────────────────────
const readFile = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function cpuTimes() {
  const s = readFile('/proc/stat');
  if (!s) return null;
  const f = s.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const idle = f[3] + (f[4] || 0);
  return { idle, total: f.reduce((a, b) => a + b, 0) };
}
async function cpuPercent() {
  const a = cpuTimes();
  if (!a) return null;
  await sleep(250);
  const b = cpuTimes();
  const dt = b.total - a.total;
  return dt > 0 ? Math.round((1 - (b.idle - a.idle) / dt) * 1000) / 10 : 0;
}

// Two hours of CPU / memory / load history, in memory only (one sample per 30 s, ~240 points)
const HISTORY_MAX = 240;
const history = [];
let _lastCpu = null;
function sample() {
  try {
    const now = cpuTimes(), m = memInfo();
    if (now && _lastCpu && now.total > _lastCpu.total) {
      history.push({
        t: Math.floor(Date.now() / 1000),
        cpu: Math.round((1 - (now.idle - _lastCpu.idle) / (now.total - _lastCpu.total)) * 1000) / 10,
        mem: m.total ? Math.round(m.used / m.total * 1000) / 10 : null,
        load: Math.round(os.loadavg()[0] * 100) / 100,
      });
      if (history.length > HISTORY_MAX) history.shift();
    }
    _lastCpu = now;
  } catch (_) {}
}
function startSampler() { sample(); setTimeout(sample, 5000).unref(); setInterval(sample, 30000).unref(); }

function memInfo() {
  const s = readFile('/proc/meminfo');
  const kb = (k) => { const m = s && new RegExp('^' + k + ':\\s+(\\d+)', 'm').exec(s); return m ? +m[1] * 1024 : null; };
  const total = kb('MemTotal') ?? os.totalmem();
  const avail = kb('MemAvailable') ?? os.freemem();
  return { total, available: avail, used: total - avail,
           swap_total: kb('SwapTotal') ?? 0, swap_free: kb('SwapFree') ?? 0 };
}

function disk(label, p) {
  try {
    const st = fs.statfsSync(p);
    const total = st.blocks * st.bsize, free = st.bavail * st.bsize;
    return { label, path: p, total, free, used: total - free };
  } catch (_) { return null; }
}

function onPath(cmd) {
  return (process.env.PATH || '').split(':').some(d => { try { fs.accessSync(path.join(d, cmd), fs.constants.X_OK); return true; } catch (_) { return false; } });
}

function osName() {
  const s = readFile('/etc/os-release');
  const m = s && /^PRETTY_NAME="?([^"\n]+)"?/m.exec(s);
  return m ? m[1] : `${os.type()} ${os.release()}`;
}

function buildInfo() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'build-info.json'), 'utf8')); } catch (_) { return null; }
}

function listBackups() {
  const dir = '/var/backups/battstat';
  try {
    return fs.readdirSync(dir).sort().reverse().slice(0, 8).map(n => {
      let size = null, version = '';
      try { size = fs.statSync(path.join(dir, n, 'battstat.db')).size; } catch (_) {}
      const bi = readFile(path.join(dir, n, 'backup.info'));
      const m = bi && /^version=(.*)$/m.exec(bi);
      if (m) version = m[1].slice(0, 80);
      return { name: n, size, version };
    });
  } catch (_) { return null; }     // not readable by the service user
}

// ── main snapshot ───────────────────────────────────────────────────────────
async function getSystemInfo(extra = {}) {
  const cpu = await cpuPercent();
  const bi  = buildInfo();
  const mem = memInfo();
  const disks = [disk('Data volume', DATA_DIR), disk('Root (/)', '/')]
    .filter(Boolean)
    .filter((d, i, a) => a.findIndex(x => x.total === d.total && x.free === d.free) === i);
  const dbStats = db.getSystemStats();
  let dbFile = 0, dbWal = 0;
  try { dbFile = fs.statSync(DB_PATH).size; } catch (_) {}
  try { dbWal = fs.statSync(DB_PATH + '-wal').size; } catch (_) {}
  const mu = process.memoryUsage();

  return {
    time: Math.floor(Date.now() / 1000),
    host: {
      hostname: os.hostname(), os: osName(), kernel: os.release(), arch: os.arch(),
      uptime_s: Math.floor(os.uptime()),
      cpu_model: (os.cpus()[0] || {}).model || '', cores: os.cpus().length,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    cpu: { percent: cpu, load: os.loadavg().map(x => Math.round(x * 100) / 100), cores: os.cpus().length },
    memory: mem,
    history: history.slice(),
    disks,
    database: { path: DB_PATH, size: dbFile, wal_size: dbWal, ...dbStats },
    app: {
      version: PKG.version, node: process.version, pid: process.pid,
      process_uptime_s: Math.floor(process.uptime()), rss: mu.rss, heap_used: mu.heapUsed,
      user: (() => { try { return os.userInfo().username; } catch (_) { return ''; } })(),
      install_dir: APP_DIR, listen: `${process.env.HOST || '0.0.0.0'}:${process.env.PORT || 3000}`,
      https: String(process.env.HTTPS || '').toLowerCase() === 'true',
      ws_clients: extra.wsClients ?? null,
      poll_interval_s: extra.pollInterval ?? null,
      ping_interval_min: process.env.BATTSTAT_PING_INTERVAL_MIN ?? '5',
      commit: bi ? bi.commit_short : null, updated_at: bi ? bi.updated_at : null,
    },
    deps: { ping: onPath('ping'), sqlite3_cli: onPath('sqlite3'), git: onPath('git') },
    backups: listBackups(),
    errors: errors.slice().reverse(),
  };
}

// ── changelog (from README.md "## Changelog") ───────────────────────────────
function getChangelog() {
  const md = readFile(path.join(APP_DIR, 'README.md'));
  if (!md) return [];
  const i = md.search(/^## Changelog\s*$/m);
  if (i < 0) return [];
  const body = md.slice(i).split('\n').slice(1);
  const out = []; let cur = null;
  for (const line of body) {
    if (/^## /.test(line)) break;
    const h = /^### (.+?)\s*$/.exec(line);
    if (h) { cur = { version: h[1], notes: [] }; out.push(cur); continue; }
    if (cur) cur.notes.push(line);
  }
  return out.slice(0, 40).map(e => ({ version: e.version, notes: e.notes.join('\n').trim() }));
}

// ── version check against the git remote (GitHub) ───────────────────────────
let vcCache = null, vcAt = 0, vcForced = 0;
function parseRemote(url) {
  const m = /^(?:https:\/\/|git@|ssh:\/\/git@)github\.com[\/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(url || '').trim());
  return m ? { owner: m[1], repo: m[2] } : null;
}
function cmpVer(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0), pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1; }
  return 0;
}
async function getJson(url, ms = 8000) {
  const r = await fetch(url, { headers: { 'User-Agent': 'BattStat-version-check', 'Accept': 'application/vnd.github+json' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function checkVersion(force) {
  const now = Date.now();
  if (vcCache && now - vcAt < 3600e3 && !(force && now - vcForced > 60e3)) return vcCache;
  if (force) vcForced = now;
  const bi = buildInfo();
  const base = { current_version: PKG.version, current_commit: bi ? bi.commit_short : null, checked_at: Math.floor(now / 1000) };
  const rm = bi && parseRemote(bi.remote);
  let res;
  if (!bi) res = { ...base, status: 'unknown', message: 'Source repository not recorded yet. Run an install or upgrade with this version once (sudo bash upgrade.sh) and it will be detected.' };
  else if (!rm) res = { ...base, status: 'unsupported', message: 'Update checks currently support GitHub remotes only.', remote: bi.remote };
  else {
    try {
      const head = await getJson(`https://api.github.com/repos/${rm.owner}/${rm.repo}/commits/HEAD`);
      const sha = head.sha;
      const pkg = await (await fetch(`https://raw.githubusercontent.com/${rm.owner}/${rm.repo}/${sha}/package.json`,
        { headers: { 'User-Agent': 'BattStat-version-check' }, signal: AbortSignal.timeout(8000) })).json();
      const latest = pkg.version;
      const cmp = cmpVer(PKG.version, latest);
      const same = bi.commit && bi.commit === sha;
      let status = 'current', message = 'You are on the latest version.';
      if (cmp < 0) { status = 'update'; message = `Update available: v${PKG.version} → v${latest}`; }
      else if (cmp > 0) { status = 'ahead'; message = `This install (v${PKG.version}) is newer than the repository (v${latest}).`; }
      else if (!same && bi.commit) { status = 'newer-commits'; message = 'Same version, but the repository has newer commits.'; }
      res = { ...base, status, message, latest_version: latest, latest_commit: sha.slice(0, 7),
              latest_subject: String((head.commit && head.commit.message) || '').split('\n')[0].slice(0, 160),
              latest_date: head.commit && head.commit.committer && head.commit.committer.date,
              repo: `${rm.owner}/${rm.repo}` };
    } catch (e) {
      res = { ...base, status: 'error', message: 'Could not reach the repository: ' + e.message, repo: `${rm.owner}/${rm.repo}` };
    }
  }
  vcCache = res; vcAt = now;
  return res;
}

function getBuildInfo() { return buildInfo(); }

module.exports = { installErrorCapture, startSampler, getSystemInfo, getChangelog, checkVersion, getBuildInfo };
