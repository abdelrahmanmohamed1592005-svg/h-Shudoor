'use strict';
// Background jobs: auto-close forgotten sign-ins, mark absences, housekeeping.
const db = require('../db');
const settings = require('./settings');
const T = require('./time');
const penalties = require('./penalties');
const { coveringRequest, isHoliday } = require('./attendance');
const { notify } = require('./notify');

function closeForgotten(now = new Date()) {
  const s = settings.get();
  const rows = db.prepare(`SELECT a.*, sh.start_time, sh.end_time FROM attendance a
    JOIN schedules sc ON sc.id = a.schedule_id JOIN shifts sh ON sh.id = sc.shift_id
    WHERE a.check_in_at IS NOT NULL AND a.check_out_at IS NULL`).all();
  let closed = 0;
  for (const a of rows) {
    const { end } = T.shiftWindow(s.timezone, a.date, a);
    if (now - end < s.attendance.auto_checkout_after_hours * 3600e3) continue;
    db.tx(() => {
      const endIso = end.toISOString();
      db.prepare('UPDATE breaks SET end_at = ?, minutes = MAX(0, CAST((julianday(?) - julianday(start_at)) * 1440 AS INTEGER)) WHERE attendance_id = ? AND end_at IS NULL')
        .run(endIso, endIso, a.id);
      const br = db.prepare('SELECT COALESCE(SUM(minutes),0) m FROM breaks WHERE attendance_id = ?').get(a.id).m;
      const flags = [...new Set([...JSON.parse(a.flags), 'auto_checkout'])];
      db.prepare('UPDATE attendance SET check_out_at = ?, break_minutes = ?, worked_minutes = ?, flags = ? WHERE id = ?')
        .run(endIso, br, Math.max(0, T.minutesBetween(a.check_in_at, endIso) - br), JSON.stringify(flags), a.id);
      notify(a.user_id, 'You forgot to sign out', `Your shift on ${a.date} was closed automatically. Submit an adjustment if needed.`, '/app/#/requests/new?type=adjustment');
    });
    closed++;
  }
  return closed;
}

function markAbsences(now = new Date(), lookbackDays = 7) {
  const s = settings.get();
  const today = T.localDate(s.timezone, now);
  const from = T.addDays(today, -lookbackDays);
  const rows = db.prepare(`SELECT sc.id, sc.user_id, sc.date, sh.start_time, sh.end_time FROM schedules sc
    JOIN shifts sh ON sh.id = sc.shift_id JOIN users u ON u.id = sc.user_id
    LEFT JOIN attendance a ON a.schedule_id = sc.id
    WHERE a.id IS NULL AND u.status = 'active' AND sc.date BETWEEN ? AND ?`).all(from, today);
  const out = { absent: 0, leave: 0, holiday: 0 };
  for (const r of rows) {
    const { end } = T.shiftWindow(s.timezone, r.date, r);
    if (end > now || require('./locks').isLocked(r.date.slice(0, 7))) continue;
    db.tx(() => {
      let status = 'absent';
      if (isHoliday(r.date)) status = 'holiday';
      else if (coveringRequest(r.user_id, r.date, 'leave')) status = 'leave';
      const id = db.prepare(`INSERT OR IGNORE INTO attendance(user_id, schedule_id, date, status, source) VALUES (?,?,?,?, 'system')`)
        .run(r.user_id, r.id, r.date, status).lastInsertRowid;
      if (status === 'absent' && id) {
        if (s.penalties.enabled) penalties.add({ userId: r.user_id, attendanceId: id, date: r.date, rule: 'absence', reason: 'Absent without leave', days: s.penalties.absence_days });
        notify(r.user_id, 'Marked absent', `No sign-in was recorded for your shift on ${r.date}.`, '/app/#/history');
      }
      out[status]++;
    });
  }
  return out;
}

function housekeeping() {
  const now = T.nowIso();
  const c = db.prepare('DELETE FROM checkin_challenges WHERE expires_at < ? OR used = 1').run(now).changes;
  const s = db.prepare("DELETE FROM sessions WHERE expires_at < ? OR (revoked = 1 AND last_seen_at < datetime('now','-30 days'))").run(now).changes;
  return { challenges: c, sessions: s };
}

const JOBS = { close_forgotten: closeForgotten, mark_absences: markAbsences, housekeeping };

function run(name) {
  const started = T.nowIso();
  const id = db.prepare('INSERT INTO job_runs(job, started_at) VALUES (?,?)').run(name, started).lastInsertRowid;
  try {
    const result = JOBS[name]();
    db.prepare('UPDATE job_runs SET finished_at = ?, ok = 1, result = ? WHERE id = ?').run(T.nowIso(), JSON.stringify(result), id);
    return result;
  } catch (e) {
    db.prepare('UPDATE job_runs SET finished_at = ?, ok = 0, result = ? WHERE id = ?').run(T.nowIso(), JSON.stringify({ error: e.message }), id);
    throw e;
  }
}

function start() {
  const tick = () => { for (const j of Object.keys(JOBS)) { try { run(j); } catch (e) { console.error('job', j, e); } } };
  setTimeout(tick, 5000).unref();
  setInterval(tick, 10 * 60e3).unref();
}

module.exports = { run, start, JOBS: Object.keys(JOBS), closeForgotten, markAbsences };
