'use strict';
const nodemailer = require('nodemailer');
const db = require('./db');
const { trustedCAs } = require('./trust');

function createTransport(cfg) {
  return nodemailer.createTransport({
    host:   cfg.smtp_host,
    port:   cfg.smtp_port || 587,
    secure: !!cfg.smtp_secure,
    auth:   cfg.smtp_user ? { user: cfg.smtp_user, pass: cfg.smtp_pass } : undefined,
    tls:    cfg.smtp_tls_verify ? { rejectUnauthorized: true, minVersion: 'TLSv1.2', ca: trustedCAs() } : { rejectUnauthorized: false },
    connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000,
    requireTLS: !!cfg.smtp_tls_verify && !cfg.smtp_secure,   // never fall back to plain text
  });
}

async function sendAlert(cfg, subject, html) {
  const transport = createTransport(cfg);
  const recipients = cfg.recipients.split(/[,;\s]+/).map(r => r.trim()).filter(Boolean);
  if (!recipients.length) throw new Error('No recipients configured');
  await transport.sendMail({
    from:    cfg.smtp_from || cfg.smtp_user,
    to:      recipients.join(', '),
    subject,
    html,
  });
}

async function testSmtp(cfg) {
  const transport = createTransport(cfg);
  await transport.verify();
  await sendAlert(cfg, 'BattStat — SMTP Test', `
    <div style="font-family:sans-serif;padding:20px">
      <h2 style="color:#185fa5">✓ BattStat SMTP Test</h2>
      <p>Your SMTP configuration is working correctly. You will receive alerts at this address.</p>
    </div>
  `);
}

// Plain-language reason when the secure connection itself is the problem, otherwise null
function certProblem(e) {
  const code = String((e && e.code) || ''), msg = String((e && e.message) || '');
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altnames/i.test(msg)) return 'The mail server\'s certificate is for a different name. Use the name on the certificate as the SMTP host.';
  if (/CERT_HAS_EXPIRED/.test(code) || /certificate has expired/i.test(msg)) return 'The mail server\'s certificate has expired.';
  if (/SELF_SIGNED|UNABLE_TO|CERT_|DEPTH_ZERO/.test(code) || /self.signed|unable to (verify|get)/i.test(msg)) return 'The mail server\'s certificate is not from an authority this server trusts. Add your company\'s CA certificate to the server.';
  if (/STARTTLS|ETLS|upgrade/i.test(code + ' ' + msg) || code === 'ETLS') return 'The mail server does not offer an encrypted connection on this port.';
  return null;
}

// Existing setups: try a checked connection first, and only switch checking on if it works, so an upgrade
// can never stop alert emails. The outcome is shown in Alert Settings.
async function autoEnableVerify() {
  const cfg = db.getAlertConfig();
  if (!cfg || !cfg.smtp_host || cfg.smtp_tls_verify || db.getSetting('smtp_verify_checked')) return;
  try {
    await createTransport({ ...cfg, smtp_tls_verify: 1 }).verify();
    db.setSmtpVerify(true);
    db.setSetting('smtp_verify_checked', '1');
    db.auditSystem('SMTP_VERIFY_ENABLED', `${cfg.smtp_host}: certificate is valid, checking switched on`);
    console.log('[mailer] mail server certificate is valid, certificate checking switched on');
  } catch (e) {
    const why = certProblem(e);
    if (!why) return console.log('[mailer] could not test the mail server certificate, will retry at next start:', e.message);
    db.setSetting('smtp_verify_checked', '1');
    db.setSetting('smtp_verify_problem', why);
    db.auditSystem('SMTP_VERIFY_SKIPPED', `${cfg.smtp_host}: ${why}`, false);
    console.log('[mailer] certificate checking left off:', why);
  }
}

module.exports = { sendAlert, testSmtp, certProblem, autoEnableVerify };
