'use strict';
// ICMP reachability checks (separate from SNMP polling).
//  - scheduled monitor: 1 echo per device every PING_INTERVAL_MIN minutes (confirmed with 3 echoes
//    before a device is marked failed), spaced out so the network sees a trickle, not a burst
//  - on-demand ping from the UI (3 echoes, 1s apart)
// Pings never raise alerts or emails; the result is only displayed.
const net = require('net');
const { execFile } = require('child_process');
const db = require('./db');

// Fixed argument list, IP validated first: no shell, no injection.
// Returns { state: 'alive'|'dead'|'unavailable', sent, received, avg_ms }
function ping(ip, count = 3) {
  if (!net.isIP(ip)) return Promise.resolve({ state: 'unavailable', sent: 0, received: 0, avg_ms: null });
  const args = ['-n', '-c', String(count), '-W', '2'];
  if (count > 1) args.push('-i', '1');
  args.push(ip);
  return new Promise((resolve) => {
    execFile('ping', args, { timeout: (count + 6) * 1000 }, (err, stdout) => {
      const out = String(stdout || '');
      const m = /(\d+) packets transmitted, (\d+) (?:packets )?received/.exec(out);
      const r = /(?:rtt|round-trip)[^=]*= *[\d.]+\/([\d.]+)\//.exec(out);
      const sent = m ? +m[1] : count, received = m ? +m[2] : 0;
      const avg = r ? Math.round(parseFloat(r[1]) * 10) / 10 : null;
      if (!err) return resolve({ state: 'alive', sent, received, avg_ms: avg });
      if (err.code === 1) return resolve({ state: 'dead', sent, received: 0, avg_ms: null });
      resolve({ state: 'unavailable', sent: 0, received: 0, avg_ms: null });   // no ping binary / not permitted / timeout
    });
  });
}

function record(deviceId, r) {
  db.savePingStatus(deviceId, r.state === 'alive' ? 1 : r.state === 'dead' ? 0 : null, r.avg_ms);
}

// On-demand (UI button). Rate-limited per device.
const lastManual = new Map();
async function pingNow(deviceId) {
  const d = db.getDevice(deviceId);
  if (!d) throw new Error('Device not found');
  const last = lastManual.get(deviceId) || 0;
  if (Date.now() - last < 5000) throw new Error('Please wait a few seconds between pings');
  lastManual.set(deviceId, Date.now());
  const r = await ping(d.ip, 3);
  record(deviceId, r);
  return r;
}

let running = false, timer = null;
async function runCycle(broadcast) {
  if (running) return;
  running = true;
  try {
    for (const d of db.getDevices()) {
      let r = await ping(d.ip, 1);
      if (r.state === 'dead') r = await ping(d.ip, 3);      // confirm before marking failed
      if (r.state === 'unavailable') break;                 // ping not permitted here: stop quietly
      record(d.id, r);
      await new Promise(res => setTimeout(res, 300));       // gentle pacing
    }
    if (broadcast) broadcast('ping_update', db.getPingStatusAll());
  } catch (e) { console.error('[pinger]', e.message); }
  finally { running = false; }
}

function startPingMonitor(broadcast) {
  const min = parseFloat(process.env.BATTSTAT_PING_INTERVAL_MIN ?? '5');
  if (!(min > 0)) { console.log('[pinger] scheduled ping disabled'); return; }
  if (timer) clearInterval(timer);
  setTimeout(() => runCycle(broadcast), 20000);
  timer = setInterval(() => runCycle(broadcast), min * 60 * 1000);
  console.log(`[pinger] scheduled ping every ${min} min (1 echo per device)`);
}

module.exports = { ping, pingNow, startPingMonitor };
