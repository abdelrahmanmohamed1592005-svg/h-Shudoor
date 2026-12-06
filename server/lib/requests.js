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
async function workingDays(from, to) {
  const weekend = settings.get().attendance.weekend_days || [];
  const hol = new Set((await db.all('SELECT date FROM holidays WHERE date BETWEEN ? AND ?', from, to)).map(r => r.date));
  return T.dateRange(from, to).filter(d => !weekend.includes(T.weekday(d)) && !hol.has(d)).length;
}

const overlapping = async (userId, type, from, to) => await db.get(`
  SELECT id FROM requests WHERE user_id = ? AND type = ? AND status IN ('pending','approved')
   AND start_date <= ? AND COALESCE(end_date, start_date) >= ?`, userId, type, to, from);

/** Normalises and checks a new request. Returns the row values to insert. */
async function prepare(user, b) {
  const today = T.localDate(settings.get().timezone);
  const row = { type: b.type, reason: b.reason, start_date: b.start_date, end_date: b.end_date || b.start_date,
    start_time: b.start_time || null, end_time: b.end_time || null, leave_type_id: null, days: null, hours: null, amount: null, payload: {} };

  if (row.end_date < row.start_date) throw bad('invalid_range', 'End date is before start date');
  if (T.dateRange(row.start_date, row.end_date).length > 60) throw bad('invalid_range', 'Range is too long (max 60 days)');

  switch (b.type) {
    case 'leave': {
      const lt = await db.get("SELECT * FROM leave_types WHERE id = ? AND active = 1 AND code != 'permission'", b.leave_type_id);
      if (!lt) throw bad('invalid_leave_type', 'Choose a leave type');
      row.leave_type_id = lt.id;
      row.days = await workingDays(row.start_date, row.end_date);
      if (row.days === 0) throw bad('no_working_days', 'The selected range has no working days');
      if (await balances.remaining(user.id, lt.id, row.start_date) < row.days) throw bad('insufficient_balance', `Not enough ${lt.name} balance`);
      if (await overlapping(user.id, 'leave', row.start_date, row.end_date)) throw conflict('overlap', 'You already have a leave request in this period');
      break;
    }
    case 'remote':
      row.days = await workingDays(row.start_date, row.end_date);
      if (await overlapping(user.id, 'remote', row.start_date, row.end_date)) throw conflict('overlap', 'You already have a remote request in this period');
      break;
    case 'permission': {
      if (!b.start_time || !b.end_time || b.end_time <= b.start_time) throw bad('invalid_time', 'Enter a valid time range');
      row.end_date = row.start_date;
      row.hours = +((toMin(b.end_time) - toMin(b.start_time)) / 60).toFixed(2);
      if (row.hours > 4) throw bad('too_long', 'A permission cannot exceed 4 hours');
      row.payload = { kind: b.permission_kind || 'late_arrival' };
      const lt = await db.get("SELECT * FROM leave_types WHERE code = 'permission' AND active = 1");
      if (lt) {
        row.leave_type_id = lt.id;
        if (await balances.remaining(user.id, lt.id, row.start_date) < 1) throw bad('insufficient_balance', 'No permissions left for this period');
      }
      break;
    }
    case 'adjustment': {
      row.end_date = row.start_date;
      await locks.assertOpen(row.start_date, 'This day');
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
      const me = await db.get('SELECT base_salary FROM users WHERE id = ?', user.id);
      const max = Math.round(me.base_salary * cfg.advance_max_salary_multiple * 100) / 100;
      if (!(b.amount > 0)) throw bad('invalid_amount', 'Enter the advance amount');
      if (b.amount > max) throw bad('over_limit', `The maximum advance is ${max}`);
      const inst = Number(b.installments || 1);
      if (!Number.isInteger(inst) || inst < 1 || inst > cfg.advance_max_installments) throw bad('invalid_installments', `Installments must be between 1 and ${cfg.advance_max_installments}`);
      if (await db.get("SELECT 1 FROM loans WHERE user_id = ? AND status = 'active'", user.id)) throw conflict('active_loan', 'You already have an advance being repaid');
      if (await db.get("SELECT 1 FROM requests WHERE user_id = ? AND type = 'advance' AND status = 'pending'", user.id)) throw conflict('pending_advance', 'You already have a pending advance request');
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
async function applyApproval(reqRow, reviewer) {
  const payload = JSON.parse(reqRow.payload || '{}');
  // Anything that changes pay for a past month must not touch a finalized payroll.
  if (['adjustment', 'permission'].includes(reqRow.type)) await locks.assertOpen(reqRow.start_date, 'This request');
  if (reqRow.type === 'leave') for (const d of [reqRow.start_date, reqRow.end_date]) await locks.assertOpen(d, 'This leave');
  switch (reqRow.type) {
    case 'leave': {
      await balances.consume(reqRow.user_id, reqRow.leave_type_id, reqRow.start_date, reqRow.days);
      // Turn any absence already recorded in the range into leave and drop its penalties.
      const abs = await db.all(`SELECT id, date FROM attendance WHERE user_id = ? AND status = 'absent' AND date BETWEEN ? AND ?`, reqRow.user_id, reqRow.start_date, reqRow.end_date);
      for (const a of abs) {
        await db.run("UPDATE attendance SET status = 'leave', source = 'system' WHERE id = ?", a.id);
        await penalties.waive(reqRow.user_id, a.date, ['absence'], reviewer.id, 'Covered by approved leave');
      }
      break;
    }
    case 'permission': {
      if (reqRow.leave_type_id) await balances.consume(reqRow.user_id, reqRow.leave_type_id, reqRow.start_date, 1);
      // A permission excuses only the minutes it covers: re-assess that day's penalty with it counted.
      const kind = payload.kind || 'late_arrival';
      const rule = { late_arrival: 'late', early_leave: 'early_leave', mid_day: 'break_overrun' }[kind];
      if (!rule) break;
      const cover = Math.round((reqRow.hours || 0) * 60);
      // Only penalties still active are re-assessed (one already waived by HR stays waived).
      const ids = (await db.all(`SELECT DISTINCT attendance_id FROM penalties WHERE user_id = ? AND date = ? AND rule = ? AND status = 'active' AND attendance_id IS NOT NULL`,
        reqRow.user_id, reqRow.start_date, rule)).map(p => p.attendance_id);
      await penalties.waive(reqRow.user_id, reqRow.start_date, [rule], reviewer.id, 'Covered by approved permission');
      const rows = ids.length ? await db.all(`SELECT a.id, a.late_minutes, a.early_leave_minutes, a.break_minutes, COALESCE(s.break_minutes, 0) AS allowed
        FROM attendance a LEFT JOIN schedules sc ON sc.id = a.schedule_id LEFT JOIN shifts s ON s.id = sc.shift_id
        WHERE a.id = ANY(string_to_array(?, ',')::int[])`, ids.join(',')) : [];
      for (const a of rows) {
        if (kind === 'late_arrival') await penalties.applyLate(reqRow.user_id, a.id, reqRow.start_date, a.late_minutes, cover);
        else if (kind === 'early_leave') await penalties.applyEarlyLeave(reqRow.user_id, a.id, reqRow.start_date, a.early_leave_minutes, cover);
        else if (a.break_minutes > a.allowed) await penalties.applyBreakOverrun(reqRow.user_id, a.id, reqRow.start_date, a.break_minutes, a.allowed, cover);
      }
      break;
    }
    case 'remote': break; // remote days still need a sign-in from the phone (location recorded, no geofence)
    case 'adjustment': await applyAdjustment(reqRow, payload, reviewer); break;
    case 'advance': {
      if (await db.get("SELECT 1 FROM loans WHERE user_id = ? AND status = 'active'", reqRow.user_id)) throw conflict('active_loan', 'Employee already has an active advance');
      const tz = settings.get().timezone;
      // First installment: the next payroll month that is still open.
      let m = T.localDate(tz).slice(0, 7);
      m = T.addDays(`${m}-28`, 7).slice(0, 7);
      while (await locks.isLocked(m)) m = T.addDays(`${m}-28`, 7).slice(0, 7);
      const inst = payload.installments || 1;
      await db.run(`INSERT INTO loans(user_id, request_id, principal, installments, installment_amount, start_month, note, created_by) VALUES (?,?,?,?,?,?,?,?)`, reqRow.user_id, reqRow.id, reqRow.amount, inst, Math.ceil((reqRow.amount / inst) * 100) / 100, m, reqRow.reason, reviewer.id);
      break;
    }
    default: break; // claims and overtime are paid in the payroll of the month they are approved
  }
}

async function applyAdjustment(r, payload, reviewer) {
  const tz = settings.get().timezone;
  let sc = null;
  if (payload.schedule_id) {
    sc = await db.get(`SELECT sc.*, s.start_time AS s_start, s.end_time AS s_end, s.grace_minutes
      FROM schedules sc JOIN shifts s ON s.id = sc.shift_id WHERE sc.id = ? AND sc.user_id = ?`, payload.schedule_id, r.user_id);
  }
  if (!sc) {
    sc = await db.get(`SELECT sc.*, s.start_time AS s_start, s.end_time AS s_end, s.grace_minutes
      FROM schedules sc JOIN shifts s ON s.id = sc.shift_id WHERE sc.user_id = ? AND sc.date = ? ORDER BY s.start_time LIMIT 1`, r.user_id, r.start_date);
  }
  let att = sc ? await db.get('SELECT * FROM attendance WHERE schedule_id = ?', sc.id)
    : await db.get('SELECT * FROM attendance WHERE user_id = ? AND date = ? AND schedule_id IS NULL', r.user_id, r.start_date);
  const inAt = r.start_time ? T.zonedToUtc(tz, r.start_date, r.start_time).toISOString() : att?.check_in_at;
  let outAt = r.end_time ? T.zonedToUtc(tz, r.start_date, r.end_time).toISOString() : att?.check_out_at;
  if (inAt && outAt && outAt <= inAt) outAt = T.zonedToUtc(tz, T.addDays(r.start_date, 1), r.end_time).toISOString();
  if (!inAt) throw bad('missing_sign_in', 'No sign-in time is known for this day; the request must include one');

  let late = 0; let early = 0;
  if (sc) {
    const { start, end } = T.shiftWindow(tz, sc.date, { start_time: sc.s_start, end_time: sc.s_end });
    const raw = T.minutesBetween(start, inAt);
    late = raw > sc.grace_minutes ? raw : 0;
    if (outAt) early = Math.max(0, T.minutesBetween(outAt, end));
  }
  const status = late > 0 ? 'late' : 'present';
  if (!att) {
    const id = await db.insert(`INSERT INTO attendance(user_id, schedule_id, date, status, source, check_in_at, check_out_at, late_minutes, early_leave_minutes, flags, notes)
      VALUES (?,?,?,?, 'adjustment', ?,?,?,?, '["adjusted"]', ?)`, r.user_id, sc?.id ?? null, r.start_date, status, inAt, outAt || null, late, early, `Request #${r.id}`);
    att = await db.get('SELECT * FROM attendance WHERE id = ?', id);
  } else {
    const flags = [...new Set([...JSON.parse(att.flags || '[]').filter(f => f !== 'auto_checkout'), 'adjusted'])];
    await db.run(`UPDATE attendance SET status = ?, source = 'adjustment', check_in_at = ?, check_out_at = ?, late_minutes = ?, early_leave_minutes = ?, flags = ?, notes = ? WHERE id = ?`, status, inAt, outAt || null, late, early, JSON.stringify(flags), `Adjusted by request #${r.id}`, att.id);
  }
  if (outAt) {
    const breaks = (await db.get('SELECT COALESCE(SUM(minutes),0) m FROM breaks WHERE attendance_id = ?', att.id)).m;
    await db.run('UPDATE attendance SET worked_minutes = ?, break_minutes = ? WHERE id = ?', Math.max(0, T.minutesBetween(inAt, outAt) - breaks), breaks, att.id);
  }
  await penalties.waive(r.user_id, r.start_date, ['absence', 'late', 'early_leave'], reviewer.id, `Adjustment request #${r.id}`);
  if (late > 0) await penalties.applyLate(r.user_id, att.id, r.start_date, late);
  // The corrected sign-out may still be before the shift end: that is still an early leave.
  if (early > 0) await penalties.applyEarlyLeave(r.user_id, att.id, r.start_date, early);
}

async function review(reqId, reviewer, decision, note) {
  return await db.tx(async () => {
    const r = await db.get('SELECT * FROM requests WHERE id = ? FOR UPDATE', reqId);
    if (!r) throw bad('not_found', 'Request not found');
    if (r.status !== 'pending') throw conflict('already_reviewed', `This request is already ${r.status}`);
    if (decision === 'approved') await applyApproval(r, reviewer);
    await db.run(`UPDATE requests SET status = ?, reviewer_id = ?, review_note = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'`, decision, reviewer.id, note || null, T.nowIso(), r.id);
    await notify(r.user_id, `Your ${r.type} request was ${decision}`, note || null, '/app/#/requests');
    return await db.get('SELECT * FROM requests WHERE id = ?', r.id);
  });
}

module.exports = { prepare, review, workingDays };
