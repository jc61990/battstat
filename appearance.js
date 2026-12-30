'use strict';
// Admin-selected look: login screen, logo and dashboard animations. Stored in app_settings, written into the pages as they are served.
const fs = require('fs');
const path = require('path');
const db = require('./db');

const LOGINS = ['classic', 'charge', 'skyline', 'panel'];
const LOGOS = ['classic', 'charge', 'spark', 'heartbeat', 'level', 'buddy'];
const EFFECTS = ['load', 'poll', 'power', 'healthy', 'loader'];

// Only names from the lists above ever leave this function, so they are safe to put into HTML
function clean(v) {
  v = v && typeof v === 'object' ? v : {};
  return {
    login: LOGINS.includes(v.login) ? v.login : 'classic',
    logo: LOGOS.includes(v.logo) ? v.logo : 'classic',
    effects: EFFECTS.filter(e => Array.isArray(v.effects) && v.effects.includes(e)),
  };
}

function get() {
  try { return clean(JSON.parse(db.getSetting('appearance', '{}'))); } catch { return clean({}); }
}

function save(v) {
  if (!v || !LOGINS.includes(v.login)) throw new Error('Unknown login screen');
  if (!LOGOS.includes(v.logo)) throw new Error('Unknown logo');
  if (!Array.isArray(v.effects) || v.effects.some(e => !EFFECTS.includes(e))) throw new Error('Unknown animation');
  const c = clean(v);
  db.setSetting('appearance', JSON.stringify(c));
  return c;
}

const html = {};
function sendPage(res, file, attrs) {
  html[file] ??= fs.readFileSync(path.join(__dirname, 'public', file), 'utf8');
  res.set('Cache-Control', 'no-cache').type('html').send(html[file].replace('<body>', () => `<body ${attrs}>`));
}
const sendLogin = (res, preview) => {
  const a = get(), p = LOGINS.includes(preview);
  sendPage(res, 'login.html', `data-look="${p ? preview : a.login}" data-logo="${a.logo}"${p ? ' data-preview="1"' : ''}`);
};
const sendApp = (res) => { const a = get(); sendPage(res, 'index.html', `data-logo="${a.logo}" data-fx="${a.effects.join(' ')}"`); };

module.exports = { get, save, sendLogin, sendApp };
