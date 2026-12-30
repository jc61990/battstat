'use strict';

const snmp = require('net-snmp');
const db = require('./db');
const { getDevices, getDevice, getSnmpConfig, savePollResult, pruneOldPolls, autoFillPartNumber, autoFillBatteryInstalled, saveNmcInfo, setDiscoveredSnmpVersion, setDiscoveredSnmpAuth } = require('./db');
const { runAlertCheck } = require('./alerter');
const { parseNmc } = require('./nmc');

let pollTimer  = null;
let wsClients  = new Set();
let isPolling  = false;

function registerWsClient(ws, token) { ws.bsToken = token; wsClients.add(ws); }
function unregisterWsClient(ws) { wsClients.delete(ws); }
function getWsClientCount() { return wsClients.size; }

// Every item is about one device. Each browser only gets devices from sites its user may see;
// access is re-checked on every send, so signing out or a role change takes effect immediately.
function broadcast(event, items) {
  if (!wsClients.size) return;
  const siteOf = new Map(getDevices().map(d => [d.id, d.site_id]));
  const full = JSON.stringify({ event, data: items });
  for (const ws of wsClients) {
    try {
      if (ws.readyState !== 1) continue;
      const session = ws.bsToken && db.peekSession(ws.bsToken);
      if (!session) { ws.close(4401, 'Session ended'); continue; }
      const allowed = db.getAllowedSiteIds(session.user_id, session.user_type, session.role_id);
      if (!allowed) { ws.send(full); continue; }
      const mine = items.filter(i => allowed.includes(siteOf.get(i.device_id)));
      if (mine.length) ws.send(JSON.stringify({ event, data: mine }));
    } catch (e) { console.error('[ws] send failed:', e.message); }
  }
}

// ── OID definitions ───────────────────────────────────────────────────────────

const OID = {
  sysDescr:  '1.3.6.1.2.1.1.1.0',
  sysName:   '1.3.6.1.2.1.1.5.0',

  // APC
  apcBattCapacity:    '1.3.6.1.4.1.318.1.1.1.2.2.1.0',
  apcBattStatus:      '1.3.6.1.4.1.318.1.1.1.2.1.1.0',
  apcBattTempC:       '1.3.6.1.4.1.318.1.1.1.2.2.2.0',
  apcBattRunTime:     '1.3.6.1.4.1.318.1.1.1.2.2.3.0',
  apcBattReplaceDate: '1.3.6.1.4.1.318.1.1.1.2.2.21.0',
  apcBattLastReplace: '1.3.6.1.4.1.318.1.1.1.2.1.3.0',   // upsBasicBatteryLastReplaceDate mm/dd/yy[yy]
  apcInputVoltage:    '1.3.6.1.4.1.318.1.1.1.3.2.1.0',
  apcOutputVoltage:   '1.3.6.1.4.1.318.1.1.1.4.2.1.0',
  apcOutputLoad:      '1.3.6.1.4.1.318.1.1.1.4.2.3.0',
  apcModel:           '1.3.6.1.4.1.318.1.1.1.1.1.1.0',
  apcSerial:          '1.3.6.1.4.1.318.1.1.1.1.2.3.0',
  apcFirmware:        '1.3.6.1.4.1.318.1.1.1.1.2.1.0',

  // Eaton / Powerware
  eatonBattCapacity:  '1.3.6.1.4.1.534.1.2.4.0',
  eatonBattTemp:      '1.3.6.1.4.1.534.1.2.2.0',
  eatonBattRunTime:   '1.3.6.1.4.1.534.1.2.1.0',
  eatonInputVoltage:  '1.3.6.1.4.1.534.1.3.4.1.2.1',
  eatonOutputVoltage: '1.3.6.1.4.1.534.1.4.4.1.2.1',
  eatonOutputLoad:    '1.3.6.1.4.1.534.1.4.1.0',

  // CyberPower
  cyberBattCapacity:  '1.3.6.1.4.1.3808.1.1.1.2.2.1.0',
  cyberBattTemp:      '1.3.6.1.4.1.3808.1.1.1.2.2.2.0',
  cyberBattRunTime:   '1.3.6.1.4.1.3808.1.1.1.2.2.4.0',
  cyberBattStatus:    '1.3.6.1.4.1.3808.1.1.1.2.1.1.0',
  cyberInputVoltage:  '1.3.6.1.4.1.3808.1.1.1.3.2.1.0',
  cyberOutputVoltage: '1.3.6.1.4.1.3808.1.1.1.4.2.1.0',
  cyberOutputLoad:    '1.3.6.1.4.1.3808.1.1.1.4.2.3.0',
  cyberModel:         '1.3.6.1.4.1.3808.1.1.1.1.1.1.0',
  cyberSerial:        '1.3.6.1.4.1.3808.1.1.1.1.2.3.0',

  // Tripp Lite -- NMC5 / PADM 20 (confirmed OIDs from snmpwalk, context "" required)
  tlBattCapacity:    '1.3.6.1.4.1.850.1.1.3.1.3.1.1.1.4.1',    // % INTEGER 100
  tlBattStatus:      '1.3.6.1.4.1.850.1.1.3.1.3.1.1.1.2.1',    // Gauge32 0=normal
  tlBattRunTime:     '1.3.6.1.4.1.850.1.1.3.1.3.1.1.1.3.1',    // seconds Gauge32 1092
  tlBattTemp:        '1.3.6.1.4.1.850.1.1.3.1.3.4.1.1.1.1',    // Gauge32 599 = 59.9F (tenths of Fahrenheit)
  tlInputVoltage:    '1.3.6.1.4.1.850.1.1.3.1.3.2.2.1.3.1.1',  // Gauge32 1130 (tenths V)
  tlOutputVoltage:   '1.3.6.1.4.1.850.1.1.3.1.3.3.2.1.2.1.1',  // Gauge32 1200 (tenths V)
  tlOutputLoad:      '1.3.6.1.4.1.850.1.1.3.1.3.3.2.1.10.1.1', // % Gauge32
  tlModel:           '1.3.6.1.4.1.850.1.1.1.2.1.5.1',           // STRING SU2200RTXLCD2U
  tlSerial:          '1.3.6.1.4.1.850.1.1.2.1.1.5.1',           // STRING serial
  tlFirmware:        '1.3.6.1.4.1.850.1.1.2.1.1.4.1',           // STRING firmware
  tlLastReplaceDate: '1.3.6.1.4.1.850.1.1.3.1.3.1.5.1.5.1.1',  // STRING 2025-05-07
  tlNextReplaceDate: '1.3.6.1.4.1.850.1.1.3.1.3.1.5.1.6.1.1',  // STRING 2028-05-07

  // Tripp Lite -- RFC 1628 standard UPS MIB (older SNMPWEBCARD, widely supported)
  rfc1628BattCapacity:  '1.3.6.1.2.1.33.1.2.4.0',
  rfc1628BattStatus:    '1.3.6.1.2.1.33.1.2.1.0',
  rfc1628BattRunTime:   '1.3.6.1.2.1.33.1.2.3.0',
  rfc1628BattTemp:      '1.3.6.1.2.1.33.1.2.7.0',
  rfc1628InputVoltage:  '1.3.6.1.2.1.33.1.3.3.1.3.1',
  rfc1628OutputVoltage: '1.3.6.1.2.1.33.1.4.4.1.2.1',
  rfc1628OutputLoad:    '1.3.6.1.2.1.33.1.4.4.1.5.1',

  // APC -- additional diagnostics
  apcInputFrequency:    '1.3.6.1.4.1.318.1.1.1.3.2.4.0',  // Hz (tenths? usually whole number)
  apcLastXferReason:    '1.3.6.1.4.1.318.1.1.1.3.2.5.0',  // INTEGER 1-10
  apcOutputCurrent:     '1.3.6.1.4.1.318.1.1.1.4.2.4.0',  // Amps
  apcOutputFrequency:   '1.3.6.1.4.1.318.1.1.1.4.2.2.0',  // Hz
  apcSelfTestResult:    '1.3.6.1.4.1.318.1.1.1.7.2.3.0',  // STRING "OK", "Failed", "Invalid"
  apcSelfTestDate:      '1.3.6.1.4.1.318.1.1.1.7.2.4.0',  // STRING date
  apcBadBattPacks:      '1.3.6.1.4.1.318.1.1.1.2.2.6.0',  // upsAdvBatteryNumOfBadBattPacks (stored in transfer_count)

  // What is feeding the load right now
  apcOutputStatus:      '1.3.6.1.4.1.318.1.1.1.4.1.1.0',   // upsBasicOutputStatus
  cyberOutputStatus:    '1.3.6.1.4.1.3808.1.1.1.4.1.1.0',  // upsBaseOutputStatus
  eatonOutputSource:    '1.3.6.1.4.1.534.1.4.5.0',         // xupsOutputSource
  rfc1628OutputSource:  '1.3.6.1.2.1.33.1.4.1.0',          // upsOutputSource

  // Tripp Lite NMC5 -- additional diagnostics
  tlInputFrequency:     '1.3.6.1.4.1.850.1.1.3.1.3.2.2.1.2.1.1', // Hz (tenths)
  tlOutputCurrent:      '1.3.6.1.4.1.850.1.1.3.1.3.3.2.1.3.1.1', // Amps (tenths)
  tlSelfTestResult:     '1.3.6.1.4.1.850.1.1.3.1.3.1.4.1.1.1.1', // INTEGER 1=pass 2=fail 3=inProgress
  tlSelfTestDate:       '1.3.6.1.4.1.850.1.1.3.1.3.1.4.1.3.1.1', // STRING date
  tlLastXferReason:     '1.3.6.1.4.1.850.1.1.3.1.3.2.1.1.2.1',   // INTEGER transfer reason
};

// Normalise device-reported dates (mm/dd/yy, mm/dd/yyyy or ISO) to YYYY-MM-DD.
// Returns null for blank/placeholder/implausible values (e.g. 00/00/00, future dates).
function parseDeviceDate(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  let y, m, d, x;
  if ((x = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s))) {
    m = +x[1]; d = +x[2]; y = +x[3]; if (x[3].length === 2) y += 2000;
  } else if ((x = /^(\d{4})-(\d{2})-(\d{2})/.exec(s))) {
    y = +x[1]; m = +x[2]; d = +x[3];
  } else return null;
  if (y < 2000 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt > new Date()) return null;
  return dt.toISOString().slice(0, 10);
}

// ── Replacement battery part number lookup ────────────────────────────────────
// Keyed on substrings of the SNMP model string (lowercase). First match wins.
// Only fills in the part_number field if it is currently blank -- never overwrites.
const BATTERY_PART_LOOKUP = [
  // APC Smart-UPS SRT (Online)
  { match: 'srt1000',  part: 'APCRBC155' },
  { match: 'srt1500',  part: 'APCRBC155' },
  { match: 'srt2200',  part: 'APCRBC141' },
  { match: 'srt3000',  part: 'APCRBC140' },
  { match: 'srt5000',  part: 'APCRBC140' },
  { match: 'srt6000',  part: 'APCRBC140' },
  { match: 'srt8000',  part: 'APCRBC140' },
  { match: 'srt10000', part: 'APCRBC140' },
  // APC Smart-UPS (line-interactive, "Smart-UPS NNNN" model string from older NMC)
  { match: 'smart-ups 750',  part: 'APCRBC123' },
  { match: 'smart-ups 1000', part: 'APCRBC123' },
  { match: 'smart-ups 1500', part: 'APCRBC115' },
  { match: 'smart-ups 2200', part: 'APCRBC117' },
  { match: 'smart-ups 3000', part: 'APCRBC117' },
  { match: 'smart-ups 5000', part: 'APCRBC140' },
  // APC Smart-UPS SMT
  { match: 'smt750',   part: 'APCRBC123' },
  { match: 'smt1000',  part: 'APCRBC123' },
  { match: 'smt1500',  part: 'APCRBC115' },
  { match: 'smt2200',  part: 'APCRBC117' },
  { match: 'smt3000',  part: 'APCRBC117' },
  // APC Smart-UPS SMX
  { match: 'smx750',   part: 'APCRBC116' },
  { match: 'smx1000',  part: 'APCRBC116' },
  { match: 'smx1500',  part: 'APCRBC116' },
  { match: 'smx2000',  part: 'APCRBC130' },
  // APC Smart-UPS SUA/SURT (Online)
  { match: 'surt3000', part: 'APCRBC140' },
  { match: 'surt5000', part: 'APCRBC140' },
  { match: 'surt6000', part: 'APCRBC140' },
  // Tripp Lite SmartOnline
  { match: 'su2200rtxlcd2u', part: 'RBC94-2U' },
  { match: 'su1500rtxlcd2u', part: 'RBC59-2U' },
  { match: 'su3000rtxlcd2u', part: 'RBC94-2U' },
  { match: 'su750rt2u',      part: 'RBC25-2U' },
  { match: 'su1000rt2u',     part: 'RBC93-2U' },
  // Tripp Lite SmartPro
  { match: 'smart2200rm2u',  part: 'RBC94-2U' },
  { match: 'smart1500rm2u',  part: 'RBC93-2U' },
  { match: 'smart3000rm2u',  part: 'RBC105-2U' },
];

function lookupPartNumber(modelSnmp) {
  if (!modelSnmp) return null;
  const lower = modelSnmp.toLowerCase().replace(/[\s-]/g, '');
  for (const entry of BATTERY_PART_LOOKUP) {
    if (lower.includes(entry.match.toLowerCase().replace(/[\s-]/g, ''))) {
      return entry.part;
    }
  }
  return null;
}

const APC_BATT_STATUS    = { 1:'unknown', 2:'batteryNormal', 3:'batteryLow', 4:'batteryInFaultCondition' };
const CYBER_BATT_STATUS  = { 1:'unknown', 2:'batteryNormal', 3:'batteryLow', 4:'batteryDepleted' };
const TL_BATT_STATUS     = { 1:'unknown', 2:'batteryNormal', 3:'batteryLow', 4:'batteryDepleted' };

const APC_XFER_REASON = {
  1:  'No events',
  2:  'High line voltage',
  3:  'Brownout',
  4:  'Loss of mains power',
  5:  'Small temporary power drop',
  6:  'Large temporary power drop',
  7:  'Small spike',
  8:  'Large spike',
  9:  'Self test',
  10: 'Excessive input voltage fluctuation',
};

const TL_XFER_REASON = {
  1: 'No transfer',
  2: 'High line voltage',
  3: 'Brownout',
  4: 'Loss of mains power',
  5: 'Self test',
  6: 'Overload',
};

// ── SNMP session builder ──────────────────────────────────────────────────────

// Auth/priv combos to try in order when v3 auth fails.
// SHA+AES (SHA-1/AES-128) is most common for APC NMC2/NMC3.
const V3_AUTH_COMBOS = [
  { auth: 'SHA',    priv: 'AES'    },  // SHA-1 + AES-128 (NMC2, most NMC3)
  { auth: 'SHA256', priv: 'AES'    },  // SHA-256 + AES-128 (newer NMC3)
  { auth: 'SHA256', priv: 'AES256' },  // SHA-256 + AES-256
  { auth: 'SHA512', priv: 'AES'    },  // SHA-512 + AES-128
  { auth: 'SHA512', priv: 'AES256' },  // SHA-512 + AES-256
];

function buildSnmpV3Options(cfg, authOverride, privOverride) {
  const authStr = authOverride || cfg.auth_protocol;
  const privStr = privOverride || cfg.priv_protocol;

  const authProto = authStr === 'SHA256'
    ? snmp.AuthProtocols.sha256
    : authStr === 'SHA512'
      ? snmp.AuthProtocols.sha512
      : snmp.AuthProtocols.sha;

  const privProto = privStr === 'AES256'
    ? snmp.PrivProtocols.aes256b
    : snmp.PrivProtocols.aes;

  const secLevel = {
    noAuthNoPriv: snmp.SecurityLevel.noAuthNoPriv,
    authNoPriv:   snmp.SecurityLevel.authNoPriv,
    authPriv:     snmp.SecurityLevel.authPriv,
  }[cfg.security_level] ?? snmp.SecurityLevel.authPriv;

  return {
    sessionOpts: {
      version:    snmp.Version3,
      idBitsSize: 32,
      port:       cfg.port       || 161,
      timeout:    cfg.timeout_ms || 5000,
      retries:    cfg.retries    ?? 1,
    },
    userOpts: {
      name:         cfg.security_name,
      level:        secLevel,
      authProtocol: authProto,
      authKey:      cfg.auth_key,
      privProtocol: privProto,
      privKey:      cfg.priv_key,
    },
  };
}

// ── Vendor detection ──────────────────────────────────────────────────────────

function detectVendor(device) {
  const desc = (device.model || '').toLowerCase();
  if (desc.includes('eaton') || desc.includes('powerware') || desc.includes('mg')) return 'eaton';
  if (desc.includes('cyber')) return 'cyber';
  if (desc.includes('tripp') || desc.includes('tripplite') || desc.includes('triplite')) return 'tripplite';
  return 'apc';
}

// ── OID list per vendor ───────────────────────────────────────────────────────

// Output state, in words shown on the dashboard. alerter.js relies on ON_BATTERY and BATTERY_TEST.
const ON_BATTERY = 'On battery', BATTERY_TEST = 'Battery test';
const APC_OUTPUT   = { 2:'On line', 3:ON_BATTERY, 4:'On line (boost)', 5:'Sleeping', 6:'Bypass', 7:'Off', 8:'Rebooting', 9:'Bypass', 10:'Bypass (hardware failure)', 11:'Sleeping until power returns', 12:'On line (trim)', 13:'On line (eco)', 14:'Hot standby', 15:BATTERY_TEST };
const CYBER_OUTPUT = { 2:'On line', 3:ON_BATTERY, 4:'On line (boost)', 5:'Sleeping', 7:'Off', 8:'Rebooting' };
const RFC_OUTPUT   = { 2:'Off', 3:'On line', 4:'Bypass', 5:ON_BATTERY, 6:'On line (boost)', 7:'On line (trim)' };
const EATON_OUTPUT = { ...RFC_OUTPUT, 8:'On line', 9:'On line', 10:'On line (eco)', 11:'Bypass', 12:'On line (eco)' };
const STATUS_OIDS  = [OID.apcOutputStatus, OID.cyberOutputStatus, OID.eatonOutputSource, OID.rfc1628OutputSource];

function oidListForVendor(vendor) {
  if (vendor === 'eaton') {
    return [OID.sysDescr, OID.sysName,
      OID.eatonBattCapacity, OID.eatonBattTemp, OID.eatonBattRunTime,
      OID.eatonInputVoltage, OID.eatonOutputVoltage, OID.eatonOutputLoad, OID.eatonOutputSource];
  }
  if (vendor === 'cyber') {
    return [OID.sysDescr, OID.sysName,
      OID.cyberBattCapacity, OID.cyberBattTemp, OID.cyberBattRunTime, OID.cyberBattStatus,
      OID.cyberInputVoltage, OID.cyberOutputVoltage, OID.cyberOutputLoad,
      OID.cyberModel, OID.cyberSerial, OID.cyberOutputStatus];
  }
  if (vendor === 'tripplite') {
    return [OID.sysDescr, OID.sysName,
      OID.tlBattCapacity, OID.tlBattStatus, OID.tlBattRunTime, OID.tlBattTemp,
      OID.tlInputVoltage, OID.tlOutputVoltage, OID.tlOutputLoad,
      OID.tlModel, OID.tlSerial, OID.tlFirmware,
      OID.tlLastReplaceDate, OID.tlNextReplaceDate,
      OID.tlInputFrequency, OID.tlOutputCurrent,
      OID.tlSelfTestResult, OID.tlSelfTestDate, OID.tlLastXferReason,
      OID.rfc1628BattCapacity, OID.rfc1628BattStatus, OID.rfc1628BattRunTime,
      OID.rfc1628BattTemp, OID.rfc1628InputVoltage, OID.rfc1628OutputVoltage,
      OID.rfc1628OutputLoad, OID.rfc1628OutputSource];
  }
  // APC (default)
  return [OID.sysDescr, OID.sysName,
    OID.apcBattCapacity, OID.apcBattStatus, OID.apcBattTempC,
    OID.apcBattRunTime, OID.apcBattReplaceDate, OID.apcBattLastReplace,
    OID.apcInputVoltage, OID.apcOutputVoltage, OID.apcOutputLoad,
    OID.apcModel, OID.apcSerial, OID.apcFirmware,
    OID.apcInputFrequency, OID.apcOutputCurrent, OID.apcOutputFrequency,
    OID.apcSelfTestResult, OID.apcSelfTestDate,
    OID.apcLastXferReason, OID.apcBadBattPacks, OID.apcOutputStatus];
}

// ── Parse varbinds into normalised result object ──────────────────────────────

function parseVarbinds(varbinds, vendor) {
  const vals = {};
  for (const vb of varbinds) {
    if (snmp.isVarbindError(vb)) continue;
    const raw = vb.value;
    vals[vb.oid] = Buffer.isBuffer(raw) ? raw.toString('utf8').replace(/\0/g, '').trim() : raw;
  }

  const get    = (oid) => vals[oid] ?? null;
  const getInt = (oid) => { const v = get(oid); return v !== null ? parseInt(v, 10) : null; };

  if (vendor === 'tripplite') {
    // NMC5/PADM20 confirmed OIDs. Voltages in tenths (1130=113.0V), runtime in seconds.
    // Fall back to RFC 1628 if LX Platform OIDs don't respond.
    const tlCap = getInt(OID.tlBattCapacity);
    const batt_capacity = tlCap ?? getInt(OID.rfc1628BattCapacity);

    // Status: NMC5 returns 0=normal (non-standard). RFC 1628 uses 1-4.
    const tlSi  = getInt(OID.tlBattStatus);
    const rfcSi = getInt(OID.rfc1628BattStatus);
    let batt_status = null;
    if (tlSi !== null) {
      // NMC5: 0=normal, non-zero=abnormal
      batt_status = tlSi === 0 ? 'batteryNormal' : 'batteryLow';
    } else if (rfcSi !== null) {
      batt_status = TL_BATT_STATUS[rfcSi] || String(rfcSi);
    }

    // Runtime: NMC5 LX Platform returns minutes directly. RFC 1628 returns TimeTicks (hundredths of a second).
    const tlRt  = getInt(OID.tlBattRunTime);
    const rfcRt = getInt(OID.rfc1628BattRunTime);
    const batt_run_time = tlRt !== null
      ? tlRt
      : rfcRt !== null ? Math.floor(rfcRt / 6000) : null;

    // Temperature: NMC5 returns tenths of Fahrenheit (599 = 59.9F = 15.5C)
    const tlTempRaw = getInt(OID.tlBattTemp);
    const batt_temperature = tlTempRaw !== null
      ? Math.round((tlTempRaw / 10 - 32) * 5 / 9)
      : getInt(OID.rfc1628BattTemp);

    // Voltages: NMC5 in tenths of volts (1130 = 113.0V)
    const tlInV  = getInt(OID.tlInputVoltage);
    const tlOutV = getInt(OID.tlOutputVoltage);

    // Replace date: NMC5 returns ISO date strings directly
    const batt_replace_date = get(OID.tlNextReplaceDate) || null;

    return {
      batt_capacity,
      batt_status,
      batt_temperature,
      batt_run_time,
      batt_replace_date,
      input_voltage:    tlInV  !== null ? Math.round(tlInV  / 10) : getInt(OID.rfc1628InputVoltage),
      output_voltage:   tlOutV !== null ? Math.round(tlOutV / 10) : getInt(OID.rfc1628OutputVoltage),
      output_load:      getInt(OID.tlOutputLoad) ?? getInt(OID.rfc1628OutputLoad),
      model_snmp:       get(OID.tlModel) || get(OID.sysDescr),
      serial_snmp:      get(OID.tlSerial),
      firmware:         get(OID.tlFirmware),
      // Diagnostics -- tenths conversion where needed
      input_frequency:  (() => { const v = getInt(OID.tlInputFrequency); return v !== null ? Math.round(v / 10) : null; })(),
      output_current:   (() => { const v = getInt(OID.tlOutputCurrent);  return v !== null ? Math.round(v / 10) : null; })(),
      self_test_result: (() => { const v = getInt(OID.tlSelfTestResult); return v === 1 ? 'Pass' : v === 2 ? 'Fail' : v === 3 ? 'In Progress' : null; })(),
      self_test_date:   get(OID.tlSelfTestDate) || null,
      last_xfer_reason: (() => {
        const v = getInt(OID.tlLastXferReason);
        if (v === null || v < 1 || v > 6) return null;
        return TL_XFER_REASON[v] || null;
      })(),
      transfer_count:   null, // not available on Tripp Lite NMC5
      output_status:    RFC_OUTPUT[getInt(OID.rfc1628OutputSource)] || null,
      // Not saved to poll_results -- used by poller to auto-fill device.battery_installed
      battery_installed_snmp: parseDeviceDate(get(OID.tlLastReplaceDate)),
    };
  }

  if (vendor === 'eaton') {
    const rt = getInt(OID.eatonBattRunTime);
    return {
      batt_capacity:    getInt(OID.eatonBattCapacity),
      batt_status:      null,
      batt_temperature: getInt(OID.eatonBattTemp),
      batt_run_time:    rt !== null ? Math.floor(rt / 60) : null,
      batt_replace_date: null,
      input_voltage:    getInt(OID.eatonInputVoltage),
      output_voltage:   getInt(OID.eatonOutputVoltage),
      output_load:      getInt(OID.eatonOutputLoad),
      output_status:    EATON_OUTPUT[getInt(OID.eatonOutputSource)] || null,
      model_snmp:       get(OID.sysDescr),
      serial_snmp:      null,
      firmware:         null,
    };
  }

  if (vendor === 'cyber') {
    const si = getInt(OID.cyberBattStatus);
    const rt = getInt(OID.cyberBattRunTime);
    return {
      batt_capacity:    getInt(OID.cyberBattCapacity),
      batt_status:      si !== null ? (CYBER_BATT_STATUS[si] || String(si)) : null,
      batt_temperature: getInt(OID.cyberBattTemp),
      batt_run_time:    rt !== null ? Math.floor(rt / 60) : null,
      batt_replace_date: null,
      input_voltage:    getInt(OID.cyberInputVoltage),
      output_voltage:   getInt(OID.cyberOutputVoltage),
      output_load:      getInt(OID.cyberOutputLoad),
      output_status:    CYBER_OUTPUT[getInt(OID.cyberOutputStatus)] || null,
      model_snmp:       get(OID.cyberModel) || get(OID.sysDescr),
      serial_snmp:      get(OID.cyberSerial),
      firmware:         null,
    };
  }

  // APC (default)
  const si = getInt(OID.apcBattStatus);
  const rt = getInt(OID.apcBattRunTime);
  return {
    batt_capacity:    getInt(OID.apcBattCapacity),
    batt_status:      si !== null ? (APC_BATT_STATUS[si] || String(si)) : null,
    batt_temperature: getInt(OID.apcBattTempC),
    batt_run_time:    rt !== null ? Math.floor(rt / 6000) : null,
    batt_replace_date: get(OID.apcBattReplaceDate) || null,
    battery_installed_snmp: parseDeviceDate(get(OID.apcBattLastReplace)),
    battery_installed_override: true,   // APC: UPS date is authoritative
    input_voltage:    getInt(OID.apcInputVoltage),
    output_voltage:   getInt(OID.apcOutputVoltage),
    output_load:      getInt(OID.apcOutputLoad),
    model_snmp:       get(OID.apcModel) || get(OID.sysDescr),
    serial_snmp:      get(OID.apcSerial),
    firmware:         get(OID.apcFirmware),
    input_frequency:  getInt(OID.apcInputFrequency),
    output_current:   getInt(OID.apcOutputCurrent),
    self_test_result: (() => {
      const raw = get(OID.apcSelfTestResult);
      if (raw === null) return null;
      // Some NMC firmware returns a string ("OK", "Failed", etc.)
      // Older NMC2 returns an integer: 1=OK, 2=Failed, 3=Invalid/N/A, 4=In progress
      const n = parseInt(raw, 10);
      if (!isNaN(n)) {
        return { 1: 'Pass', 2: 'Fail', 3: null, 4: 'In progress' }[n] ?? null;
      }
      return raw || null;
    })(),
    self_test_date:   (() => { const v = get(OID.apcSelfTestDate); return (v && v !== 'Unknown' && v !== 'unknown') ? v : null; })(),
    last_xfer_reason: (() => { const v = getInt(OID.apcLastXferReason); return (v !== null && v >= 1 && v <= 10) ? (APC_XFER_REASON[v] || null) : null; })(),
    transfer_count:   getInt(OID.apcBadBattPacks),
    output_status:    APC_OUTPUT[getInt(OID.apcOutputStatus)] || null,
  };
}

// ── SNMP session factory ──────────────────────────────────────────────────────

function createSnmpSession(device, cfg, version, authOverride, privOverride) {
  const vendor = detectVendor(device);
  if (version === 'v1' || version === 'v2c') {
    const snmpVer = version === 'v1' ? snmp.Version1 : snmp.Version2c;
    return snmp.createSession(device.ip, cfg.community || 'public', {
      version:  snmpVer,
      port:     cfg.port      || 161,
      timeout:  cfg.timeout_ms || 5000,
      retries:  cfg.retries   ?? 1,
    });
  }
  // v3 -- use per-device auth override if set
  const { sessionOpts, userOpts } = buildSnmpV3Options(cfg, authOverride, privOverride);
  if (vendor === 'tripplite') sessionOpts.context = '';
  return snmp.createV3Session(device.ip, userOpts, sessionOpts);
}

function trySnmpGet(device, cfg, oids, version, authOverride, privOverride) {
  return new Promise((resolve) => {
    let session;
    try {
      session = createSnmpSession(device, cfg, version, authOverride, privOverride);
    } catch (err) {
      resolve({ ok: false, error: err.message });
      return;
    }
    const cleanup = () => { try { session.close(); } catch (_) {} };
    session.get(oids, (err, varbinds) => {
      cleanup();
      if (err) { resolve({ ok: false, error: err.message }); return; }
      resolve({ ok: true, varbinds });
    });
  });
}

// ── Poll a single device ──────────────────────────────────────────────────────

async function pollDevice(device, cfg) {
  const vendor  = detectVendor(device);
  const oids    = oidListForVendor(vendor);
  const setting = device.snmp_version || 'auto';

  // Build list of versions to try in order
  let versions;
  if (setting === 'auto') {
    versions = ['v3', 'v2c', 'v1'];
  } else {
    versions = [setting];
  }

  for (const version of versions) {
    // For v3, use per-device auth override if saved, otherwise try all combos on auth error
    const authCombos = (version === 'v3' && device.auth_protocol && device.priv_protocol)
      ? [{ auth: device.auth_protocol, priv: device.priv_protocol }]
      : version === 'v3'
        ? V3_AUTH_COMBOS
        : [{ auth: null, priv: null }];

    for (const combo of authCombos) {
      let result = await trySnmpGet(device, cfg, oids, version, combo.auth, combo.priv);
      // SNMP v1 rejects the whole request if the card lacks one value: ask again without the output state
      if (!result.ok && version === 'v1' && /NoSuchName/i.test(result.error))
        result = await trySnmpGet(device, cfg, oids.filter(o => !STATUS_OIDS.includes(o)), version, combo.auth, combo.priv);

      if (result.ok) {
        NO_REPLY_CACHE.delete(device.ip);
        // Save discovered SNMP version if auto-detected fallback
        if (setting === 'auto' && version !== 'v3') {
          setDiscoveredSnmpVersion(device.id, version);
          console.log(`[poller] ${device.name}: discovered SNMP ${version}, saved for future polls`);
        }
        // Save discovered auth combo if we had to probe (only for v3, only if not already saved)
        if (version === 'v3' && !device.auth_protocol && combo.auth) {
          const isDefault = combo.auth === (cfg.auth_protocol || 'SHA') && combo.priv === (cfg.priv_protocol || 'AES');
          if (!isDefault) {
            setDiscoveredSnmpAuth(device.id, combo.auth, combo.priv);
            console.log(`[poller] ${device.name}: discovered auth ${combo.auth}/${combo.priv}, saved for future polls`);
          }
        }
        try {
          const descr = result.varbinds.find(v => v.oid === OID.sysDescr && !snmp.isVarbindError(v));
          return { reachable: true, ...parseVarbinds(result.varbinds, vendor), nmc: descr ? parseNmc(descr.value) : null };
        } catch (parseErr) {
          return { reachable: false, raw_error: 'Parse error: ' + parseErr.message };
        }
      }

      // Check error type
      const isAuthError = result.error && (
        result.error.includes('Wrong Digest') ||
        result.error.includes('Unknown User Name') ||
        result.error.includes('Unknown Security Name') ||
        result.error.includes('Authorization Error') ||
        result.error.includes('Authentication')
      );

      const isTimeout = !isAuthError;

      // Timeouts -- device unreachable, stop immediately
      if (isTimeout) {
        return { reachable: false, raw_error: await classifyNoReply(device, result.error) };
      }

      // Auth error -- try next combo if we have one
      if (combo !== authCombos[authCombos.length - 1]) {
        console.log(`[poller] ${device.name}: v3 auth ${combo.auth}/${combo.priv} failed, trying next combo...`);
        continue;
      }

      // All auth combos exhausted for this version -- try next version (v2c/v1)
      const isLastVersion = version === versions[versions.length - 1];
      if (isLastVersion) {
        return { reachable: false, raw_error: result.error };
      }
      console.log(`[poller] ${device.name}: SNMP ${version} auth failed, trying fallback...`);
    }
  }

  return { reachable: false, raw_error: 'All SNMP versions and auth combos failed' };
}

// When SNMP gets no reply, find out whether the whole device is down or only SNMP is
// not answering (disabled, wrong access list, firewalled). A TCP connect that succeeds,
// or is actively refused (RST), proves the host is alive.
const SNMP_OFF_PREFIX = 'SNMP not responding (device is up';
function probeHostAlive(ip, ports = [443, 80, 22, 23], timeoutMs = 2000) {
  const net = require('net');
  const tryPort = (port) => new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const fin = (v) => { if (!done) { done = true; s.destroy(); resolve(v); } };
    s.setTimeout(timeoutMs);
    s.once('connect', () => fin(port));
    s.once('timeout', () => fin(null));
    s.once('error', (e) => fin(e.code === 'ECONNREFUSED' ? port : null));
    s.connect(port, ip);
  });
  return Promise.all(ports.map(tryPort)).then(r => r.find(p => p !== null) ?? null);
}

// Low-noise ICMP check (3 echoes, 1s apart) via pinger.js. Returns 'alive' | 'dead' | 'unavailable'.
function pingHost(ip) { return require('./pinger').ping(ip, 3).then(r => r.state); }

// Don't re-probe a non-responding device on every poll cycle: reuse the verdict for 10 minutes.
const NO_REPLY_CACHE = new Map();   // device ip -> { at, kind, port }
const NO_REPLY_TTL_MS = 10 * 60 * 1000;

async function classifyNoReply(device, snmpError) {
  const hit = NO_REPLY_CACHE.get(device.ip);
  let v = hit && (Date.now() - hit.at) < NO_REPLY_TTL_MS ? hit : null;
  if (!v) {
    v = { at: Date.now(), kind: 'down', port: null };
    try {
      const icmp = await pingHost(device.ip);
      if (icmp === 'alive') v.kind = 'ping';
      else {
        const port = await probeHostAlive(device.ip);      // ICMP may be blocked: fall back to TCP
        if (port !== null) { v.kind = 'tcp'; v.port = port; }
      }
    } catch (_) {}
    NO_REPLY_CACHE.set(device.ip, v);
  }
  if (v.kind === 'ping')
    return `${SNMP_OFF_PREFIX}, replies to ping) -- SNMP may be disabled, blocked by the card's access list, or firewalled. [${snmpError}]`;
  if (v.kind === 'tcp')
    return `${SNMP_OFF_PREFIX}, answers on tcp/${v.port}) -- SNMP may be disabled, blocked by the card's access list, or firewalled. [${snmpError}]`;
  return `Device not responding (no SNMP, ping or TCP reply) -- device may be down or unreachable. [${snmpError}]`;
}

// ── Poll cycle ────────────────────────────────────────────────────────────────

const POLL_CONCURRENCY = 8;

function storePoll(device, data) {
  savePollResult(device.id, data);
  saveNmcInfo(device.id, data.nmc);
  if (!data.reachable) return;
  const part = data.model_snmp && lookupPartNumber(data.model_snmp);
  if (part) autoFillPartNumber(device.id, part);
  if (data.battery_installed_snmp) autoFillBatteryInstalled(device.id, data.battery_installed_snmp, !!data.battery_installed_override);
}

async function runPollCycle() {
  if (isPolling) return;
  isPolling = true;
  try {
    const cfg = getSnmpConfig();
    if (!cfg || !cfg.security_name || !cfg.auth_key) return;
    const devices = getDevices();
    if (!devices.length) return;
    const results = [];
    // Several devices at a time: one that doesn't answer (10 s or more of timeouts) no longer holds up the rest
    const queue = devices.slice();
    await Promise.all(Array.from({ length: Math.min(POLL_CONCURRENCY, queue.length) }, async () => {
      for (let device; (device = queue.shift());) {
        try {
          const data = await pollDevice(device, cfg);
          storePoll(device, data);
          results.push({ device_id: device.id, device_name: device.name, ...data });
        } catch (e) { console.error(`[poller] ${device.name}: ${e.message}`); }   // one bad device must not stop the cycle
      }
    }));
    broadcast('poll_complete', results);
    pruneOldPolls(30);
    try { require('./silence').afterPoll(results); } catch (e) { console.error('[silence]', e.message); }
    runAlertCheck(results).catch(e => console.error('[alerter]', e.message));
  } catch (err) {
    console.error('[poller] Cycle error:', err.message);
  } finally {
    isPolling = false;
  }
}

function startPoller() {
  if (pollTimer) clearInterval(pollTimer);
  const cfg      = getSnmpConfig();
  const interval = ((cfg && cfg.poll_interval_s) || 60) * 1000;
  runPollCycle().catch(console.error);
  pollTimer = setInterval(() => runPollCycle().catch(console.error), interval);
  console.log(`[poller] Started -- interval ${interval / 1000}s`);
}

function stopPoller() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

function restartPoller() { stopPoller(); startPoller(); }

function pollSingleDevice(deviceId) {
  const device = getDevice(deviceId);
  if (!device) return Promise.reject(new Error('Device not found'));
  const cfg = getSnmpConfig();
  if (!cfg || !cfg.security_name) return Promise.reject(new Error('SNMP not configured'));
  return pollDevice(device, cfg).then(data => {
    storePoll(device, data);
    broadcast('poll_complete', [{ device_id: device.id, device_name: device.name, ...data }]);
    return data;
  });
}

module.exports = { getWsClientCount, broadcast, startPoller, stopPoller, restartPoller, pollSingleDevice, registerWsClient, unregisterWsClient };
