#!/usr/bin/env node
'use strict';
// Interactive LDAP check and repair for when nobody can sign in to the web UI.
//   sudo node /opt/battstat/scripts/ldap-test.js
// Passwords are typed hidden, never passed as arguments and never printed.
const path = require('path');
const fs = require('fs');
const readline = require('readline');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'battstat.db');
if (!fs.existsSync(process.env.DB_PATH)) { console.error('Database not found: ' + process.env.DB_PATH); process.exit(1); }
if (!process.stdin.isTTY) { console.error('Run this in a terminal.'); process.exit(1); }

const db = require('../db');
const { diagnoseLdap } = require('../auth/ldap');

function ask(q, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 0 });
    rl.on('SIGINT', () => { console.log(''); process.exit(130); });
    rl.question(q, (a) => { rl.close(); if (hidden) console.log(''); resolve(a); });
    if (hidden) rl._writeToOutput = () => {};
  });
}
const yes = async (q) => /^y(es)?$/i.test((await ask(q + ' [y/N]: ')).trim());
function show(r) { console.log(''); for (const s of r.steps) console.log(`  ${s.ok ? 'PASS' : 'FAIL'}  ${s.name}: ${s.detail}`); console.log(''); }

(async () => {
  let cfg;
  try { cfg = db.getLdapConfig(); } catch (e) { console.error('Could not read LDAP settings: ' + e.message + '\nRun this with sudo.'); process.exit(1); }
  console.log('\nBattStat LDAP test\n');
  console.log('  Server:      ' + (cfg.url || '(not set)'));
  console.log('  Bind DN:     ' + (cfg.bind_dn || '(not set)'));
  console.log('  Search base: ' + (cfg.search_base || '(not set)'));
  console.log('  Enabled:     ' + (cfg.enabled ? 'yes' : 'no'));

  let r = await diagnoseLdap(cfg);
  show(r);
  while (r.steps.some(s => s.name === 'Service account' && !s.ok) && cfg.url && cfg.bind_dn
         && await yes('Enter a new password for the Bind DN account?')) {
    const pw = await ask('New password (hidden): ', true);
    if (!pw) continue;
    const next = { ...cfg, bind_password: pw };
    r = await diagnoseLdap(next);
    show(r);
    if (r.steps[0].ok) {
      db.saveLdapConfig(next);
      db.auditLog('cli', 'local', 'UPDATE_LDAP_CONFIG', 'ldap', 'bind password updated from ldap-test.js', true);
      cfg = next;
      console.log('Saved. No restart needed.\n');
    } else console.log('Not saved. Several wrong attempts can lock the account.\n');
  }
  if (r.success) {
    const user = (await ask('Username to test (Enter to skip): ')).trim();
    if (user) show(await diagnoseLdap(cfg, user, await ask('Password (hidden, Enter to only look up the account): ', true)));
  }
  process.exit(r.success ? 0 : 1);
})().catch(e => { console.error('Error: ' + e.message); process.exit(1); });
