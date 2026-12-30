'use strict';
// Certificate authorities to trust for outgoing TLS (LDAP, mail): Node's built-in list plus the server's own
// store, so a company CA added with update-ca-certificates / update-ca-trust just works.
const tls = require('tls');
let _ca = null;
function trustedCAs() {
  if (_ca) return _ca;
  let system = [];
  try { system = tls.getCACertificates('system'); } catch (_) {}   // Node 22.15+
  return (_ca = [...new Set([...tls.rootCertificates, ...system])]);
}
module.exports = { trustedCAs };
