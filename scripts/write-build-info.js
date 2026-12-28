#!/usr/bin/env node
'use strict';
// Records what is installed (version, commit, source repo) plus an upgrade history,
// for the System page. Usage: write-build-info.js <app_dir> <data_dir> <commit> <subject> <remote> <branch>
const fs = require('fs');
const path = require('path');
const [appDir, dataDir, commit = '', subject = '', remote = '', branch = ''] = process.argv.slice(2);
if (!appDir || !dataDir) { console.error('usage: write-build-info.js <app_dir> <data_dir> [commit subject remote branch]'); process.exit(1); }

const file = path.join(dataDir, 'build-info.json');
let prev = {};
try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
const version = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version;
const now = Math.floor(Date.now() / 1000);
// never persist credentials that may be embedded in a remote URL
const cleanRemote = String(remote).replace(/^(https?:\/\/)[^@\/]+@/, '$1');

const history = Array.isArray(prev.history) ? prev.history : [];
if (prev.version !== version || prev.commit !== commit) {
  history.unshift({ at: now, from_version: prev.version || null, to_version: version, commit: commit.slice(0, 7) });
}
const info = {
  version, commit, commit_short: commit.slice(0, 7), subject: subject.slice(0, 200),
  remote: cleanRemote, branch, updated_at: now, history: history.slice(0, 25),
};
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(file, JSON.stringify(info, null, 2) + '\n', { mode: 0o640 });
console.log(`[build-info] v${version} ${info.commit_short || '(no git info)'}`);
