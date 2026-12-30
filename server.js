'use strict';

const express    = require('express');
const http       = require('http');
const path       = require('path');
const { WebSocketServer } = require('ws');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');
const routes     = require('./routes');
const authRoutes = require('./auth/routes');
const { getTokenFromRequest } = require('./auth/middleware');
const db         = require('./db');
const appearance = require('./appearance');
require('./system').installErrorCapture();
const { startPoller, registerWsClient, unregisterWsClient } = require('./poller');
const { execFileSync } = require('child_process');

// Run DB migrations on every startup -- idempotent, safe, fast
try {
  execFileSync(process.execPath, [path.join(__dirname, 'scripts', 'migrate.js')], {
    env: { ...process.env, DB_PATH: process.env.DB_PATH || path.join(__dirname, 'data', 'battstat.db') },
    stdio: 'inherit',
  });
} catch (e) {
  console.error('[startup] Migration failed:', e.message);
  process.exit(1);
}

const PORT           = parseInt(process.env.PORT  || '3000', 10);
const HOST           = process.env.HOST            || '127.0.0.1';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN  || '';

const app = express();
// Trust X-Forwarded-For only from the local nginx reverse proxy (loopback), so the real client IP is
// logged and rate-limited; direct connections cannot spoof it.
app.set('trust proxy', 'loopback');

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:      ["'self'"],
      scriptSrc:       ["'self'", "'unsafe-inline'"],
      scriptSrcAttr:   ["'unsafe-inline'"],
      styleSrc:        ["'self'", "'unsafe-inline'"],
      connectSrc:      ["'self'", 'ws:', 'wss:'],
      imgSrc:          ["'self'", 'data:'],
      frameSrc:        ["'none'"],
      objectSrc:       ["'none'"],
      // Do NOT include upgrade-insecure-requests -- this app runs over plain
      // HTTP on an internal network. That directive causes browsers to silently
      // upgrade fetch/XHR calls to HTTPS, breaking all API requests.
      upgradeInsecureRequests: null,
    },
  },
  // Disable HSTS -- sending this over HTTP causes browsers to block the site.
  strictTransportSecurity: false,
  crossOriginEmbedderPolicy: false,
}));

app.use('/api/system/ssl/import', express.json({ limit: '256kb' }));   // PFX/PEM uploads
app.use(express.json({ limit: '64kb' }));
// CSRF defence in depth on top of SameSite cookies: refuse writes a browser says came from another site
app.use('/api', (req, res, next) => {
  const from = req.get('Sec-Fetch-Site');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && (from === 'cross-site' || from === 'same-site'))
    return res.status(403).json({ ok: false, error: 'Cross-site request refused' });
  next();
});

app.use('/api', rateLimit({ windowMs: 60000, max: 120, standardHeaders: true, legacyHeaders: false }));
app.use('/api/poll/device', rateLimit({ windowMs: 60000, max: 20, standardHeaders: true, legacyHeaders: false }));

// Serve static assets (css, js, images) but NOT index.html or login.html --
// those are gated below so unauthenticated requests get redirected to /login.
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  maxAge: '1m',
  index: false,   // prevent express.static from serving index.html automatically
}));

app.use('/api/auth', authRoutes);
app.use('/api',      routes);
app.use('/api',      (req, res) => res.status(404).json({ ok: false, error: 'Not found' }));

// Login page -- always accessible
app.get('/login', (req, res) => {
  // ?preview=<look> is for the Appearance page: administrators only, and it never signs anyone in
  const token = req.query.preview ? getTokenFromRequest(req) : null, s = token ? db.getSession(token) : null;
  appearance.sendLogin(res, s && s.can_manage_users ? req.query.preview : null);
});

// All other routes -- require a valid session
function serveApp(req, res) {
  const token   = getTokenFromRequest(req);
  const session = token ? db.getSession(token) : null;
  if (!session) return res.redirect('/login');
  appearance.sendApp(res);
}
app.get('/', serveApp);
app.get('/{*splat}', serveApp);

app.use((err, req, res, _next) => {
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ ok: false, error: err.status === 413 ? 'Request too large' : 'Invalid request' });
  console.error('[error]', err.message);
  res.status(500).json({ ok: false, error: 'Internal server error' });
});

const server = http.createServer(app);

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 1024,   // browsers never send us anything
  verifyClient: ({ req }, done) => {
    // Origin check: if ALLOWED_ORIGIN is set, enforce it strictly.
    // Otherwise skip -- the session cookie below is the authentication gate.
    const origin = req.headers['origin'];
    if (ALLOWED_ORIGIN && origin !== ALLOWED_ORIGIN) {
      done(false, 403, 'Forbidden');
      return;
    }
    const cookie = req.headers['cookie'] || '';
    const match  = cookie.match(/battstat_session=([a-f0-9]{64})/);
    const token  = match ? match[1] : null;
    if (!token) { done(false, 401, 'Unauthorized'); return; }
    const session = db.getSession(token);
    if (!session) { done(false, 401, 'Session expired'); return; }
    done(true);
  },
});

wss.on('connection', (ws, req) => {
  registerWsClient(ws, getTokenFromRequest(req));
  ws.on('close',   () => unregisterWsClient(ws));
  ws.on('error',   () => unregisterWsClient(ws));
  ws.on('message', () => {});
});

setInterval(() => { db.pruneExpiredSessions(); db.pruneAuditLog(365); }, 15 * 60 * 1000);

server.listen(PORT, HOST, () => {
  console.log(`[server] BattStat running at http://${HOST}:${PORT}`);
  const { version } = require('./package.json'), lastVersion = db.getSetting('last_version');
  if (db.bootRestore) db.auditSystem('DB_RESTORE', db.bootRestore.detail, db.bootRestore.ok);
  db.auditSystem('SERVICE_START', `BattStat ${version} started` + (lastVersion && lastVersion !== version ? `, was ${lastVersion}` : ''));
  if (lastVersion !== version) db.setSetting('last_version', version);
  require('./silence').start();
  startPoller();
  require('./system').startSampler();
  require('./dbtools').startAutoBackup();
  require('./pinger').startPingMonitor(require('./poller').broadcast);
  // Keep LDAP users' email / name / role fresh for alert routing (startup, then hourly)
  const { syncLdapUsers, describeSync } = require('./auth/ldap');
  const syncLdap = () => syncLdapUsers()
    .then(r => { if (r.error !== 'LDAP not configured' && (!r.ok || r.updated || r.missing)) db.auditSystem('SYNC_LDAP_USERS', describeSync(r), r.ok); if (r.ok && r.updated) console.log(`[ldap] synced ${r.updated} user(s) from directory`); else if (!r.ok && r.error !== 'LDAP not configured') console.error('[ldap]', r.error); })
    .catch(e => console.error('[ldap] sync error:', e.message));
  setTimeout(() => require('./mailer').autoEnableVerify().catch(e => console.error('[mailer]', e.message)), 30000);
  setTimeout(syncLdap, 15000);
  setInterval(syncLdap, 3600 * 1000);   // hourly, so accounts disabled in AD lose access promptly
});

// Exit non-zero after a staged restore so systemd (Restart=on-failure) restarts us and restore-boot.js applies it
const onStop = () => db.auditSystem('SERVICE_STOP', 'BattStat stopped');
process.on('SIGTERM', () => { onStop(); server.close(() => process.exit(0)); });
process.on('SIGINT',  () => { onStop(); server.close(() => process.exit(0)); });
