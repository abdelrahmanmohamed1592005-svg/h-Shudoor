'use strict';
// Background jobs: auto-close forgotten sign-ins, mark absences, housekeeping.
const db = require('../db');
const settings = require('./settings');
const T = require('./time');
const penalties = require('./penalties');
const { coveringRequest, isHoliday } = require('./attendance');
const { notify } = require('./notify');

async function closeForgotten(now = new Date()) {
  const s = settings.get();
  const rows = await db.all(`SELECT a.*, sh.start_time, sh.end_time FROM attendance a
    JOIN schedules sc ON sc.id = a.schedule_id JOIN shifts sh ON sh.id = sc.shift_id
    WHERE a.check_in_at IS NOT NULL AND a.check_out_at IS NULL`);
  let closed = 0; let errors = 0;
  for (const a of rows) {
    const { end } = T.shiftWindow(s.timezone, a.date, a);
    if (now - end < s.attendance.auto_checkout_after_hours * 3600e3) continue;
    let done = false;
    try { done = await db.tx(async () => {
      // The employee may have signed out meanwhile: re-check under a row lock.
      const cur = await db.get('SELECT check_out_at FROM attendance WHERE id = ? FOR UPDATE', a.id);
      if (cur.check_out_at) return false;
      const endIso = end.toISOString();
      await db.run('UPDATE breaks SET end_at = ?, minutes = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (?::timestamptz - start_at::timestamptz)) / 60)::int) WHERE attendance_id = ? AND end_at IS NULL', endIso, endIso, a.id);
      const br = (await db.get('SELECT COALESCE(SUM(minutes),0) m FROM breaks WHERE attendance_id = ?', a.id)).m;
      const flags = [...new Set([...JSON.parse(a.flags), 'auto_checkout'])];
      await db.run('UPDATE attendance SET check_out_at = ?, break_minutes = ?, worked_minutes = ?, flags = ? WHERE id = ?', endIso, br, Math.max(0, T.minutesBetween(a.check_in_at, endIso) - br), JSON.stringify(flags), a.id);
      await notify(a.user_id, 'You forgot to sign out', `Your shift on ${a.date} was closed automatically. Submit an adjustment if needed.`, '/app/#/requests/new?type=adjustment');
      return true;
    }); } catch (e) { console.error('close_forgotten row', a.id, e.message); errors++; }
    if (done) closed++;
  }
  return errors ? { closed, errors } : closed;
}

async function markAbsences(now = new Date(), lookbackDays = 7) {
  const s = settings.get();
  const today = T.localDate(s.timezone, now);
  const from = T.addDays(today, -lookbackDays);
  const rows = await db.all(`SELECT sc.id, sc.user_id, sc.date, sh.start_time, sh.end_time FROM schedules sc
    JOIN shifts sh ON sh.id = sc.shift_id JOIN users u ON u.id = sc.user_id
    LEFT JOIN attendance a ON a.schedule_id = sc.id
    WHERE a.id IS NULL AND u.status = 'active' AND sc.date BETWEEN ? AND ?`, from, today);
  const out = { absent: 0, leave: 0, holiday: 0 };
  for (const r of rows) {
    const { end } = T.shiftWindow(s.timezone, r.date, r);
    if (end > now || await require('./locks').isLocked(r.date.slice(0, 7))) continue;
    try { await db.tx(async () => {
      let status = 'absent';
      if (await isHoliday(r.date)) status = 'holiday';
      else if (await coveringRequest(r.user_id, r.date, 'leave')) status = 'leave';
      const id = await db.insert(`INSERT INTO attendance(user_id, schedule_id, date, status, source) VALUES (?,?,?,?, 'system') ON CONFLICT DO NOTHING`, r.user_id, r.id, r.date, status);
      if (status === 'absent' && id) {
        if (s.penalties.enabled) await penalties.add({ userId: r.user_id, attendanceId: id, date: r.date, rule: 'absence', reason: 'Absent without leave', days: s.penalties.absence_days });
        await notify(r.user_id, 'Marked absent', `No sign-in was recorded for your shift on ${r.date}.`, '/app/#/history');
      }
      out[status]++;
    }); } catch (e) { console.error('mark_absences row', r.id, e.message); out.errors = (out.errors || 0) + 1; }
  }
  return out;
}

async function housekeeping() {
  const now = T.nowIso();
  const c = (await db.run('DELETE FROM checkin_challenges WHERE expires_at < ? OR used = 1', now)).changes;
  const s = (await db.run('DELETE FROM sessions WHERE expires_at < ? OR (revoked = 1 AND last_seen_at < ?)', now, new Date(Date.now() - 30 * 864e5).toISOString())).changes;
  const rl = (await db.run('DELETE FROM rate_limits WHERE reset_at < now()')).changes;
  return { challenges: c, sessions: s, rate_limits: rl };
}

const JOBS = { close_forgotten: closeForgotten, mark_absences: markAbsences, housekeeping };

async function run(name) {
  await settings.reload();
  const started = T.nowIso();
  const id = await db.insert('INSERT INTO job_runs(job, started_at) VALUES (?,?)', name, started);
  try {
    // One runner at a time across all server instances (serverless-safe). The lock lives on its
    // own connection; the job itself commits row by row, so one bad row never undoes the rest.
    // (Transaction-scoped lock: Supabase's pooler on port 6543 does not keep session locks.)
    const lockClient = await db.pool.connect();
    let result;
    try {
      await lockClient.query('BEGIN');
      const { rows: [{ ok }] } = await lockClient.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok', ['hudoor_job_' + name]);
      result = ok ? await JOBS[name]() : { skipped: 'already running' };
    } finally {
      await lockClient.query('COMMIT').catch(() => {});
      lockClient.release();
    }
    await db.run('UPDATE job_runs SET finished_at = ?, ok = 1, result = ? WHERE id = ?', T.nowIso(), JSON.stringify(result), id);
    return result;
  } catch (e) {
    await db.run('UPDATE job_runs SET finished_at = ?, ok = 0, result = ? WHERE id = ?', T.nowIso(), JSON.stringify({ error: e.message }), id);
    throw e;
  }
}

async function runAll() {
  const out = {};
  for (const j of Object.keys(JOBS)) { try { out[j] = await run(j); } catch (e) { out[j] = { error: e.message }; console.error('job', j, e); } }
  return out;
}

/** Serverless: run the jobs when the last run is older than `minutes` (claimed atomically, so only one request does it). */
async function runIfDue(minutes = 10) {
  const claim = await db.run(`INSERT INTO rate_limits(key, hits, reset_at) VALUES ('jobs:due', 1, now() + make_interval(mins => ?))
    ON CONFLICT (key) DO UPDATE SET hits = rate_limits.hits + 1, reset_at = excluded.reset_at WHERE rate_limits.reset_at < now()`, minutes);
  if (claim.changes) return await runAll();
  return null;
}

function start() {
  const tick = async () => await runAll();
  setTimeout(tick, 5000).unref();
  setInterval(tick, 10 * 60e3).unref();
}

module.exports = { run, runAll, runIfDue, start, JOBS: Object.keys(JOBS), closeForgotten, markAbsences };
