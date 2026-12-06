'use strict';
const db = require('../db');
const settings = require('./settings');

function tierDays(tiers, minutes) {
  const sorted = [...(tiers || [])].sort((a, b) => b.after_minutes - a.after_minutes);
  const t = sorted.find(t => minutes > t.after_minutes);
  return t ? { days: t.days, after: t.after_minutes } : null;
}

async function add({ userId, attendanceId = null, date, rule, reason, days, createdBy = null }) {
  if (!(days > 0)) return null;
  if (await require('./locks').isLocked(date.slice(0, 7))) return null; // never alter a finalized month
  return await db.insert('INSERT INTO penalties(user_id, attendance_id, date, rule, reason, days, created_by) VALUES (?,?,?,?,?,?,?)', userId, attendanceId, date, rule, reason, days, createdBy);
}

const hasApprovedPermission = async (userId, date, kind) => !!await db.get(`
  SELECT 1 FROM requests WHERE user_id = ? AND type = 'permission' AND status = 'approved'
   AND start_date = ? AND payload::jsonb ->> 'kind' = ?`, userId, date, kind);

/** Minutes covered by approved permissions of this kind that day: a 1-hour permission covers 60 minutes, not the whole day. */
async function permissionMinutes(userId, date, kind) {
  const r = await db.get(`SELECT COALESCE(SUM(hours), 0) h FROM requests WHERE user_id = ? AND type = 'permission' AND status = 'approved'
    AND start_date = ? AND payload::jsonb ->> 'kind' = ?`, userId, date, kind);
  return Math.round(Number(r.h) * 60);
}

// `extraCover`: minutes of a permission being approved right now (not saved as approved yet).
async function applyLate(userId, attendanceId, date, lateMinutes, extraCover = 0) {
  const cfg = settings.get().penalties;
  if (!cfg.enabled || lateMinutes <= 0) return;
  const covered = (await permissionMinutes(userId, date, 'late_arrival')) + extraCover;
  const left = lateMinutes - covered;
  if (left <= 0) return;
  const t = tierDays(cfg.late_tiers, left);
  if (t) await add({ userId, attendanceId, date, rule: 'late', days: t.days,
    reason: covered > 0 ? `Late arrival by ${lateMinutes} min, ${covered} min covered by permission (> ${t.after} min)` : `Late arrival by ${lateMinutes} min (> ${t.after} min)` });
}

async function applyEarlyLeave(userId, attendanceId, date, minutes, extraCover = 0) {
  const cfg = settings.get().penalties;
  if (!cfg.enabled || minutes <= 0) return;
  const covered = (await permissionMinutes(userId, date, 'early_leave')) + extraCover;
  const left = minutes - covered;
  if (left <= 0) return;
  const t = tierDays(cfg.early_leave_tiers, left);
  if (t) await add({ userId, attendanceId, date, rule: 'early_leave', days: t.days,
    reason: covered > 0 ? `Left ${minutes} min early, ${covered} min covered by permission (> ${t.after} min)` : `Left ${minutes} min early (> ${t.after} min)` });
}

/** Breaks longer than the shift allows; an approved mid-day permission adds its minutes to the allowance. */
async function applyBreakOverrun(userId, attendanceId, date, breakMinutes, allowed, extraCover = 0) {
  const cfg = settings.get().penalties;
  const cover = (await permissionMinutes(userId, date, 'mid_day')) + extraCover;
  if (!cfg.enabled || !(breakMinutes > allowed + cover)) return;
  await add({ userId, attendanceId, date, rule: 'break_overrun', days: cfg.break_overrun_days,
    reason: cover > 0 ? `Breaks took ${breakMinutes} min (allowed ${allowed} + ${cover} min permission)` : `Breaks took ${breakMinutes} min (allowed ${allowed})` });
}

async function waive(userId, date, rules, byId, reason) {
  const ph = rules.map(() => '?').join(',');
  return (await db.run(`UPDATE penalties SET status='waived', waived_by=?, waive_reason=?
     WHERE user_id=? AND date=? AND status='active' AND rule IN (${ph})`, byId, reason, userId, date, ...rules)).changes;
}

module.exports = { add, applyLate, applyEarlyLeave, applyBreakOverrun, waive, tierDays, hasApprovedPermission, permissionMinutes };
