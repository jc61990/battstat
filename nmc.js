'use strict';
// APC management cards describe themselves in the standard sysDescr field, for example:
//   APC Web/SNMP Management Card (MB:v4.1.0 PF:v6.8.2 PN:apc_hw05_aos_682.bin AF1:v6.8.0
//   AN1:apc_hw05_sumx_680.bin MN:AP9630 HR:05 SN: ZA1234567890 MD:09/01/2012)
// MN = model, SN = serial, AF1 = application firmware, PF = operating system (AOS), MB = boot monitor
function parseNmc(descr) {
  const text = String(descr ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 500);
  if (!text) return null;
  const get = (key) => {
    const m = new RegExp(`(?:^|[\\s(])${key}:\\s*([^\\s():]+)(?=[\\s)]|$)`).exec(text);
    return m ? m[1].slice(0, 64) : '';
  };
  const ver = (key) => get(key).replace(/^v(?=\d)/i, '');
  const aos = ver('PF'), app = ver('AF1');
  return { sys_descr: text, nmc_model: get('MN'), nmc_serial: get('SN'), nmc_firmware: app || aos, nmc_aos: aos, nmc_boot: ver('MB') };
}
module.exports = { parseNmc };
