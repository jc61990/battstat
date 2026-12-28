'use strict';
// Reminder timing for alert emails. Two modes:
//   interval : repeat every N hours (reminder_hours)
//   schedule : repeat only on the chosen weekdays at the chosen time (server local time, DST-safe)
// New problems are always emailed immediately; this only decides when REPEATS go out.
const GRACE_SEC = 2 * 3600;   // service down at the scheduled time? still send if it is back within 2 h
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseDays(v) {
  const list = Array.isArray(v) ? v : String(v ?? '').split(',').filter(s => s.trim() !== '');
  return [...new Set(list.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
}

function slotOn(base, offset, time) {
  const [, h, m] = TIME_RE.exec(time);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, +h, +m, 0, 0);
}

// Most recent scheduled moment at or before `now` (epoch seconds), or null
function lastSlot(cfg, now) {
  const days = parseDays(cfg.reminder_days);
  if (!days.length || !TIME_RE.test(cfg.reminder_time || '')) return null;
  const base = new Date(now * 1000);
  for (let i = 0; i >= -7; i--) {
    const d = slotOn(base, i, cfg.reminder_time);
    if (days.includes(d.getDay()) && d.getTime() / 1000 <= now) return Math.floor(d.getTime() / 1000);
  }
  return null;
}

function nextSlot(cfg, now) {
  const days = parseDays(cfg.reminder_days);
  if (cfg.reminder_mode !== 'schedule' || !days.length || !TIME_RE.test(cfg.reminder_time || '')) return null;
  const base = new Date(now * 1000);
  for (let i = 0; i <= 7; i++) {
    const d = slotOn(base, i, cfg.reminder_time);
    if (days.includes(d.getDay()) && d.getTime() / 1000 > now) return Math.floor(d.getTime() / 1000);
  }
  return null;
}

// Should an alert that was last emailed at `last` be repeated now?
function reminderDue(cfg, last, now, intervalSec) {
  if (!last) return false;
  if (cfg.reminder_mode !== 'schedule') return now - last >= (intervalSec || (cfg.reminder_hours || 24) * 3600);
  const slot = lastSlot(cfg, now);
  return slot !== null && now - slot <= GRACE_SEC
    && slot > (cfg.reminder_sched_at || 0)     // saving "today 11:00" at 15:00 must not trigger a burst
    && last < slot;
}

module.exports = { parseDays, TIME_RE, lastSlot, nextSlot, reminderDue };
