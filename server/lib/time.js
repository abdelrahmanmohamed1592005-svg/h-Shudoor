'use strict';
// Time-zone helpers that work without external libraries (uses Intl).

const fmtCache = new Map();
function partsIn(tz, date) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return o;
}

/** 'YYYY-MM-DD' of the instant in tz. */
function localDate(tz, date = new Date()) {
  const p = partsIn(tz, date);
  return `${p.year}-${p.month}-${p.day}`;
}
/** 'HH:MM' of the instant in tz. */
function localTime(tz, date = new Date()) {
  const p = partsIn(tz, date);
  return `${p.hour}:${p.minute}`;
}
/** Offset (ms) of tz from UTC at the given instant. */
function tzOffsetMs(tz, date) {
  const p = partsIn(tz, date);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}
/** Convert a wall-clock date+time in tz into a UTC Date. */
function zonedToUtc(tz, dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let off = tzOffsetMs(tz, new Date(guess));
  let ts = guess - off;
  const off2 = tzOffsetMs(tz, new Date(ts)); // correct across DST edges
  if (off2 !== off) ts = guess - off2;
  return new Date(ts);
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
function weekday(dateStr) { // 0 = Sunday
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function dateRange(from, to, max = 400) {
  const out = [];
  for (let d = from; d <= to && out.length < max; d = addDays(d, 1)) out.push(d);
  return out;
}
function monthBounds(month) { // 'YYYY-MM'
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}`, days: last };
}
const minutesBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 60000);
const nowIso = () => new Date().toISOString();

/** Start/end instants of a shift occurrence on a date (end rolls over midnight when needed). */
function shiftWindow(tz, date, shift) {
  const start = zonedToUtc(tz, date, shift.start_time);
  let end = zonedToUtc(tz, date, shift.end_time);
  if (end <= start) end = zonedToUtc(tz, addDays(date, 1), shift.end_time);
  return { start, end };
}

module.exports = { localDate, localTime, zonedToUtc, addDays, weekday, dateRange, monthBounds, minutesBetween, nowIso, shiftWindow, tzOffsetMs };
