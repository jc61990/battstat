'use strict';
// usage: node scripts/import-cert.js <cert.pem> <key.pem> [name]   (used by upgrade.sh to adopt the existing nginx cert)
const fs = require('fs');
const sm = require('../sslmgr');
const [cert, key, name] = process.argv.slice(2);
try {
  const r = sm.importPem({ cert: fs.readFileSync(cert, 'utf8'), key: fs.readFileSync(key, 'utf8'), name: name || 'Existing certificate' });
  sm.select(r.id);
  console.log('imported ' + r.id);
} catch (e) { console.error(e.message); process.exit(1); }
