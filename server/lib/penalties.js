'use strict';
const db = require('../db');
const settings = require('./settings');

function tierDays(tiers, minutes) {
  const sorted = [...(tiers || [])].sort((a, b) => b.after_minutes - a.after_minutes);
  const t = sorted.find(t => minutes > t.after_minutes);
  return t ? { days: t.days, after: t.after_minutes } : null;
}

function add({ userId, attendanceId = null, date, rule, reason, days, createdBy = null }) {
  if (!(days > 0)) return null;
  if (require('./locks').isLocked(date.slice(0, 7))) return null; // never alter a finalized month
  return db.prepare('INSERT INTO penalties(user_id, attendance_id, date, rule, reason, days, created_by) VALUES (?,?,?,?,?,?,?)')
    .run(userId, attendanceId, date, rule, reason, days, createdBy).lastInsertRowid;
}

const hasApprovedPermission = (userId, date, kind) => !!db.prepare(`
  SELECT 1 FROM requests WHERE user_id = ? AND type = 'permission' AND status = 'approved'
   AND start_date = ? AND json_extract(payload, '$.kind') = ?`).get(userId, date, kind);

function applyLate(userId, attendanceId, date, lateMinutes) {
  const cfg = settings.get().penalties;
  if (!cfg.enabled || lateMinutes <= 0) return;
  if (hasApprovedPermission(userId, date, 'late_arrival')) return;
  const t = tierDays(cfg.late_tiers, lateMinutes);
  if (t) add({ userId, attendanceId, date, rule: 'late', reason: `Late arrival by ${lateMinutes} min (> ${t.after} min)`, days: t.days });
}

function applyEarlyLeave(userId, attendanceId, date, minutes) {
  const cfg = settings.get().penalties;
  if (!cfg.enabled || minutes <= 0) return;
  if (hasApprovedPermission(userId, date, 'early_leave')) return;
  const t = tierDays(cfg.early_leave_tiers, minutes);
  if (t) add({ userId, attendanceId, date, rule: 'early_leave', reason: `Left ${minutes} min early (> ${t.after} min)`, days: t.days });
}

function waive(userId, date, rules, byId, reason) {
  const ph = rules.map(() => '?').join(',');
  return db.prepare(`UPDATE penalties SET status='waived', waived_by=?, waive_reason=?
     WHERE user_id=? AND date=? AND status='active' AND rule IN (${ph})`).run(byId, reason, userId, date, ...rules).changes;
}

module.exports = { add, applyLate, applyEarlyLeave, waive, tierDays, hasApprovedPermission };
