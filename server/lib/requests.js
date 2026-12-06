'use strict';
// Request workflow: validation of business rules on submit, and side effects on approval.
const db = require('../db');
const settings = require('./settings');
const T = require('./time');
const balances = require('./balances');
const penalties = require('./penalties');
const { bad, conflict } = require('./errors');
const { notify } = require('./notify');
const locks = require('./locks');


/** Working days in a range (skips configured weekend days and public holidays). */
function workingDays(from, to) {
  const weekend = settings.get().attendance.weekend_days || [];
  const hol = new Set(db.prepare('SELECT date FROM holidays WHERE date BETWEEN ? AND ?').all(from, to).map(r => r.date));
  return T.dateRange(from, to).filter(d => !weekend.includes(T.weekday(d)) && !hol.has(d)).length;
}

const overlapping = (userId, type, from, to) => db.prepare(`
  SELECT id FROM requests WHERE user_id = ? AND type = ? AND status IN ('pending','approved')
   AND start_date <= ? AND COALESCE(end_date, start_date) >= ?`).get(userId, type, to, from);

/** Normalises and checks a new request. Returns the row values to insert. */
function prepare(user, b) {
  const today = T.localDate(settings.get().timezone);
  const row = { type: b.type, reason: b.reason, start_date: b.start_date, end_date: b.end_date || b.start_date,
    start_time: b.start_time || null, end_time: b.end_time || null, leave_type_id: null, days: null, hours: null, amount: null, payload: {} };

  if (row.end_date < row.start_date) throw bad('invalid_range', 'End date is before start date');
  if (T.dateRange(row.start_date, row.end_date).length > 60) throw bad('invalid_range', 'Range is too long (max 60 days)');

  switch (b.type) {
    case 'leave': {
      const lt = db.prepare("SELECT * FROM leave_types WHERE id = ? AND active = 1 AND code != 'permission'").get(b.leave_type_id);
      if (!lt) throw bad('invalid_leave_type', 'Choose a leave type');
      row.leave_type_id = lt.id;
      row.days = workingDays(row.start_date, row.end_date);
      if (row.days === 0) throw bad('no_working_days', 'The selected range has no working days');
      if (balances.remaining(user.id, lt.id, row.start_date) < row.days) throw bad('insufficient_balance', `Not enough ${lt.name} balance`);
      if (overlapping(user.id, 'leave', row.start_date, row.end_date)) throw conflict('overlap', 'You already have a leave request in this period');
      break;
    }
    case 'remote':
      row.days = workingDays(row.start_date, row.end_date);
      if (overlapping(user.id, 'remote', row.start_date, row.end_date)) throw conflict('overlap', 'You already have a remote request in this period');
      break;
    case 'permission': {
      if (!b.start_time || !b.end_time || b.end_time <= b.start_time) throw bad('invalid_time', 'Enter a valid time range');
      row.end_date = row.start_date;
      row.hours = +((toMin(b.end_time) - toMin(b.start_time)) / 60).toFixed(2);
      if (row.hours > 4) throw bad('too_long', 'A permission cannot exceed 4 hours');
      row.payload = { kind: b.permission_kind || 'late_arrival' };
      const lt = db.prepare("SELECT * FROM leave_types WHERE code = 'permission' AND active = 1").get();
      if (lt) {
        row.leave_type_id = lt.id;
        if (balances.remaining(user.id, lt.id, row.start_date) < 1) throw bad('insufficient_balance', 'No permissions left for this period');
      }
      break;
    }
    case 'adjustment': {
      row.end_date = row.start_date;
      locks.assertOpen(row.start_date, 'This day');
      if (row.start_date > today) throw bad('future_date', 'You cannot adjust a future day');
      if (!b.start_time && !b.end_time) throw bad('invalid_time', 'Enter the sign-in and/or sign-out time');
      if (b.start_time && b.end_time && b.end_time <= b.start_time && !b.overnight) throw bad('invalid_time', 'Sign-out must be after sign-in');
      row.payload = { schedule_id: b.schedule_id || null };
      break;
    }
    case 'claim': {
      const cfg = settings.get().payroll;
      if (!(b.amount > 0)) throw bad('invalid_amount', 'Enter the claim amount');
      if (b.amount > cfg.max_claim_amount) throw bad('invalid_amount', `Claims above ${cfg.max_claim_amount} need to be handled by finance directly`);
      if (b.amount > cfg.claim_receipt_required_above && !b.attachment) throw bad('receipt_required', `A receipt is required for claims above ${cfg.claim_receipt_required_above}`);
      if (row.start_date > today) throw bad('future_date', 'Expense date cannot be in the future');
      if (row.start_date < T.addDays(today, -90)) throw bad('too_old', 'Claims must be submitted within 90 days of the expense');
      row.amount = Math.round(b.amount * 100) / 100;
      row.end_date = row.start_date;
      row.payload = { category: b.category || 'other' };
      break;
    }
    case 'advance': {
      const cfg = settings.get().payroll;
      const me = db.prepare('SELECT base_salary FROM users WHERE id = ?').get(user.id);
      const max = Math.round(me.base_salary * cfg.advance_max_salary_multiple * 100) / 100;
      if (!(b.amount > 0)) throw bad('invalid_amount', 'Enter the advance amount');
      if (b.amount > max) throw bad('over_limit', `The maximum advance is ${max}`);
      const inst = Number(b.installments || 1);
      if (!Number.isInteger(inst) || inst < 1 || inst > cfg.advance_max_installments) throw bad('invalid_installments', `Installments must be between 1 and ${cfg.advance_max_installments}`);
      if (db.prepare("SELECT 1 FROM loans WHERE user_id = ? AND status = 'active'").get(user.id)) throw conflict('active_loan', 'You already have an advance being repaid');
      if (db.prepare("SELECT 1 FROM requests WHERE user_id = ? AND type = 'advance' AND status = 'pending'").get(user.id)) throw conflict('pending_advance', 'You already have a pending advance request');
      row.amount = Math.round(b.amount * 100) / 100;
      row.start_date = today; row.end_date = today;
      row.payload = { installments: inst };
      break;
    }
    case 'overtime':
      if (!(b.hours > 0 && b.hours <= 12)) throw bad('invalid_hours', 'Overtime hours must be between 0 and 12');
      row.hours = b.hours;
      row.end_date = row.start_date;
      if (row.start_date > today) throw bad('future_date', 'Overtime can only be claimed after it is worked');
      break;
    default: throw bad('invalid_type', 'Unknown request type');
  }
  return row;
}
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/** Apply the consequences of approving a request. Runs inside the approval transaction. */
function applyApproval(reqRow, reviewer) {
  const payload = JSON.parse(reqRow.payload || '{}');
  // Anything that changes pay for a past month must not touch a finalized payroll.
  if (['adjustment', 'permission'].includes(reqRow.type)) locks.assertOpen(reqRow.start_date, 'This request');
  if (reqRow.type === 'leave') for (const d of [reqRow.start_date, reqRow.end_date]) locks.assertOpen(d, 'This leave');
  switch (reqRow.type) {
    case 'leave': {
      balances.consume(reqRow.user_id, reqRow.leave_type_id, reqRow.start_date, reqRow.days);
      // Turn any absence already recorded in the range into leave and drop its penalties.
      const abs = db.prepare(`SELECT id, date FROM attendance WHERE user_id = ? AND status = 'absent' AND date BETWEEN ? AND ?`)
        .all(reqRow.user_id, reqRow.start_date, reqRow.end_date);
      for (const a of abs) {
        db.prepare("UPDATE attendance SET status = 'leave', source = 'system' WHERE id = ?").run(a.id);
        penalties.waive(reqRow.user_id, a.date, ['absence'], reviewer.id, 'Covered by approved leave');
      }
      break;
    }
    case 'permission':
      if (reqRow.leave_type_id) balances.consume(reqRow.user_id, reqRow.leave_type_id, reqRow.start_date, 1);
      penalties.waive(reqRow.user_id, reqRow.start_date, [payload.kind === 'early_leave' ? 'early_leave' : 'late'], reviewer.id, 'Covered by approved permission');
      break;
    case 'remote': break; // remote days still require a (geofence-free) selfie sign-in
    case 'adjustment': applyAdjustment(reqRow, payload, reviewer); break;
    case 'advance': {
      if (db.prepare("SELECT 1 FROM loans WHERE user_id = ? AND status = 'active'").get(reqRow.user_id)) throw conflict('active_loan', 'Employee already has an active advance');
      const tz = settings.get().timezone;
      // First installment: the next payroll month that is still open.
      let m = T.localDate(tz).slice(0, 7);
      m = T.addDays(`${m}-28`, 7).slice(0, 7);
      while (locks.isLocked(m)) m = T.addDays(`${m}-28`, 7).slice(0, 7);
      const inst = payload.installments || 1;
      db.prepare(`INSERT INTO loans(user_id, request_id, principal, installments, installment_amount, start_month, note, created_by) VALUES (?,?,?,?,?,?,?,?)`)
        .run(reqRow.user_id, reqRow.id, reqRow.amount, inst, Math.ceil((reqRow.amount / inst) * 100) / 100, m, reqRow.reason, reviewer.id);
      break;
    }
    default: break; // claims and overtime are paid in the payroll of the month they are approved
  }
}

function applyAdjustment(r, payload, reviewer) {
  const tz = settings.get().timezone;
  let sc = null;
  if (payload.schedule_id) {
    sc = db.prepare(`SELECT sc.*, s.start_time AS s_start, s.end_time AS s_end, s.grace_minutes
      FROM schedules sc JOIN shifts s ON s.id = sc.shift_id WHERE sc.id = ? AND sc.user_id = ?`).get(payload.schedule_id, r.user_id);
  }
  if (!sc) {
    sc = db.prepare(`SELECT sc.*, s.start_time AS s_start, s.end_time AS s_end, s.grace_minutes
      FROM schedules sc JOIN shifts s ON s.id = sc.shift_id WHERE sc.user_id = ? AND sc.date = ? ORDER BY s.start_time LIMIT 1`).get(r.user_id, r.start_date);
  }
  let att = sc ? db.prepare('SELECT * FROM attendance WHERE schedule_id = ?').get(sc.id)
    : db.prepare('SELECT * FROM attendance WHERE user_id = ? AND date = ? AND schedule_id IS NULL').get(r.user_id, r.start_date);
  const inAt = r.start_time ? T.zonedToUtc(tz, r.start_date, r.start_time).toISOString() : att?.check_in_at;
  let outAt = r.end_time ? T.zonedToUtc(tz, r.start_date, r.end_time).toISOString() : att?.check_out_at;
  if (inAt && outAt && outAt <= inAt) outAt = T.zonedToUtc(tz, T.addDays(r.start_date, 1), r.end_time).toISOString();
  if (!inAt) throw bad('missing_sign_in', 'No sign-in time is known for this day; the request must include one');

  let late = 0;
  if (sc) {
    const { start } = T.shiftWindow(tz, sc.date, { start_time: sc.s_start, end_time: sc.s_end });
    const raw = T.minutesBetween(start, inAt);
    late = raw > sc.grace_minutes ? raw : 0;
  }
  const status = late > 0 ? 'late' : 'present';
  if (!att) {
    const id = db.prepare(`INSERT INTO attendance(user_id, schedule_id, date, status, source, check_in_at, check_out_at, late_minutes, flags, notes)
      VALUES (?,?,?,?, 'adjustment', ?,?,?, '["adjusted"]', ?)`).run(r.user_id, sc?.id ?? null, r.start_date, status, inAt, outAt || null, late, `Request #${r.id}`).lastInsertRowid;
    att = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
  } else {
    const flags = [...new Set([...JSON.parse(att.flags || '[]').filter(f => f !== 'auto_checkout'), 'adjusted'])];
    db.prepare(`UPDATE attendance SET status = ?, source = 'adjustment', check_in_at = ?, check_out_at = ?, late_minutes = ?, flags = ?, notes = ? WHERE id = ?`)
      .run(status, inAt, outAt || null, late, JSON.stringify(flags), `Adjusted by request #${r.id}`, att.id);
  }
  if (outAt) {
    const breaks = db.prepare('SELECT COALESCE(SUM(minutes),0) m FROM breaks WHERE attendance_id = ?').get(att.id).m;
    db.prepare('UPDATE attendance SET worked_minutes = ?, break_minutes = ? WHERE id = ?').run(Math.max(0, T.minutesBetween(inAt, outAt) - breaks), breaks, att.id);
  }
  penalties.waive(r.user_id, r.start_date, ['absence', 'late', 'early_leave'], reviewer.id, `Adjustment request #${r.id}`);
  if (late > 0) penalties.applyLate(r.user_id, att.id, r.start_date, late);
}

function review(reqId, reviewer, decision, note) {
  return db.tx(() => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(reqId);
    if (!r) throw bad('not_found', 'Request not found');
    if (r.status !== 'pending') throw conflict('already_reviewed', `This request is already ${r.status}`);
    if (decision === 'approved') applyApproval(r, reviewer);
    db.prepare(`UPDATE requests SET status = ?, reviewer_id = ?, review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'`)
      .run(decision, reviewer.id, note || null, T.nowIso(), r.id);
    notify(r.user_id, `Your ${r.type} request was ${decision}`, note || null, '/app/#/requests');
    return db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
  });
}

module.exports = { prepare, review, workingDays };
