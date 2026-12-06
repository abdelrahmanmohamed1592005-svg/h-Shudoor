'use strict';
// Live overview, attendance review, request approvals, penalties, payroll, assignments, reports, settings.
const express = require('express');
const { z } = require('zod');
const db = require('../../db');
const T = require('../../lib/time');
const settings = require('../../lib/settings');
const payroll = require('../../lib/payroll');
const R = require('../../lib/requests');
const penalties = require('../../lib/penalties');
const { publicAttendance, publicVisit } = require('../../lib/attendance');
const { requireRole, requirePerm } = require('../../middleware/auth');
const { can, holders } = require('../../lib/perms');
const { validate } = require('../../middleware/validate');
const { teamFilter, assertCanManage, isHrUp } = require('../../lib/scope');
const { audit } = require('../../lib/audit');
const { notify } = require('../../lib/notify');
const { bad, notFound, forbidden } = require('../../lib/errors');
const locks = require('../../lib/locks');

const r = express.Router();
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw notFound(); return n; };
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const tz = () => settings.get().timezone;

// ---------- Overview ----------
r.get('/overview', async (req, res) => {
  const today = T.localDate(tz());
  const f = teamFilter(req.user, 'u');
  const scheduled = (await db.get(`SELECT COUNT(DISTINCT sc.user_id) n FROM schedules sc JOIN users u ON u.id = sc.user_id WHERE sc.date = ? AND u.status='active' AND ${f.sql}`, today, ...f.params)).n;
  const att = await db.all(`SELECT a.status, COUNT(*) n FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.date = ? AND ${f.sql} GROUP BY a.status`, today, ...f.params);
  const by = Object.fromEntries(att.map(a => [a.status, a.n]));
  const onBreak = (await db.get(`SELECT COUNT(*) n FROM breaks b JOIN users u ON u.id = b.user_id WHERE b.end_at IS NULL AND ${f.sql}`, ...f.params)).n;
  const signedIn = (await db.get(`SELECT COUNT(*) n FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.date = ? AND a.check_in_at IS NOT NULL AND a.check_out_at IS NULL AND ${f.sql}`, today, ...f.params)).n;
  const flagged = (await db.get(`SELECT COUNT(*) n FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.date = ? AND a.flags != '[]' AND ${f.sql}`, today, ...f.params)).n;
  const pendingReq = (await db.get(`SELECT COUNT(*) n FROM requests r JOIN users u ON u.id = r.user_id WHERE r.status='pending' AND u.id != ? AND ${f.sql}`, req.user.id, ...f.params)).n;
  const pendingDev = (await db.get(`SELECT COUNT(*) n FROM devices d JOIN users u ON u.id = d.user_id WHERE d.status='pending' AND ${f.sql}`, ...f.params)).n;
  const headcount = (await db.get(`SELECT COUNT(*) n FROM users u WHERE u.status='active' AND u.role NOT IN ('admin','developer') AND ${f.sql}`, ...f.params)).n;
  const arrived = (by.present || 0) + (by.late || 0) + (by.remote || 0);
  // 14-day trend
  const from = T.addDays(today, -13);
  const trend = await db.all(`SELECT a.date, COUNT(*) FILTER (WHERE a.status IN ('present','remote')) on_time, COUNT(*) FILTER (WHERE a.status='late') late, COUNT(*) FILTER (WHERE a.status='absent') absent
    FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.date BETWEEN ? AND ? AND ${f.sql} GROUP BY a.date`, from, today, ...f.params);
  const tmap = Object.fromEntries(trend.map(t => [t.date, t]));
  res.json({
    today, headcount, scheduled, arrived, signed_in: signedIn, on_break: onBreak, late: by.late || 0, absent: by.absent || 0,
    remote: by.remote || 0, on_leave: by.leave || 0, not_yet: Math.max(0, scheduled - arrived - (by.absent || 0) - (by.leave || 0)),
    flagged, pending_requests: pendingReq, pending_devices: pendingDev,
    trend: T.dateRange(from, today).map(d => ({ date: d, on_time: tmap[d]?.on_time || 0, late: tmap[d]?.late || 0, absent: tmap[d]?.absent || 0 })),
    live: (await db.all(`SELECT a.id, a.user_id, u.name, u.avatar_color, u.title, a.status, a.check_in_at, a.check_out_at, a.in_lat, a.in_lng,
        a.in_distance_m, a.in_selfie_id, a.late_minutes, a.flags, COALESCE(il.name, l.name) AS location,
        EXISTS(SELECT 1 FROM breaks b WHERE b.attendance_id = a.id AND b.end_at IS NULL) AS on_break
      FROM attendance a JOIN users u ON u.id = a.user_id LEFT JOIN schedules sc ON sc.id = a.schedule_id
      LEFT JOIN shifts s ON s.id = sc.shift_id LEFT JOIN locations l ON l.id = COALESCE(sc.location_id, s.location_id)
      LEFT JOIN locations il ON il.id = a.in_location_id
      WHERE a.date = ? AND a.check_in_at IS NOT NULL AND ${f.sql} ORDER BY a.check_in_at DESC LIMIT 200`, today, ...f.params))
      .map(x => ({ ...x, flags: JSON.parse(x.flags) })),
    locations: await db.all('SELECT id, name, lat, lng, radius_m FROM locations WHERE active = 1'),
    alerts: {
      contracts_ending: await db.all(`SELECT u.id, u.name, u.contract_type, u.contract_end_date FROM users u WHERE u.status='active' AND u.role NOT IN ('admin','developer') AND u.contract_end_date IS NOT NULL
        AND u.contract_end_date <= ? AND ${f.sql} ORDER BY u.contract_end_date`, T.addDays(today, 45), ...f.params),
      pending_pay_items: can(req.user, 'pay_items.approve') ? (await db.get(`SELECT COUNT(*) n FROM payroll_adjustments a JOIN users u ON u.id = a.user_id
        WHERE a.status = 'pending' AND a.user_id != ? AND ${f.sql}`, req.user.id, ...f.params)).n : 0,
      unscheduled: await db.all(`SELECT u.id, u.name FROM users u WHERE u.status='active' AND u.role NOT IN ('admin','developer') AND ${f.sql}
        AND NOT EXISTS (SELECT 1 FROM schedules s WHERE s.user_id = u.id AND s.date BETWEEN ? AND ?)`, ...f.params, today, T.addDays(today, 7)),
    },
  });
});

// ---------- Attendance ----------
const attQuery = z.object({
  from: date, to: date, user_id: z.coerce.number().int().positive().optional(),
  department_id: z.coerce.number().int().positive().optional(),
  status: z.enum(['present', 'late', 'absent', 'leave', 'remote', 'holiday']).optional(),
  flagged: z.enum(['1']).optional(),
});
async function attendanceRows(req) {
  const q = req.q;
  if (T.dateRange(q.from, q.to).length > 93) throw bad('range', 'Range too long (max 93 days)');
  const f = teamFilter(req.user, 'u');
  const where = ['a.date BETWEEN ? AND ?', f.sql]; const p = [q.from, q.to, ...f.params];
  if (q.user_id) { where.push('a.user_id = ?'); p.push(q.user_id); }
  if (q.department_id) { where.push('u.department_id = ?'); p.push(q.department_id); }
  if (q.status) { where.push('a.status = ?'); p.push(q.status); }
  if (q.flagged) where.push("a.flags != '[]'");
  return await db.all(`SELECT a.*, u.name, u.emp_code, u.avatar_color, d.name AS department, s.name AS shift_name, s.start_time, s.end_time
    FROM attendance a JOIN users u ON u.id = a.user_id LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN schedules sc ON sc.id = a.schedule_id LEFT JOIN shifts s ON s.id = sc.shift_id
    WHERE ${where.join(' AND ')} ORDER BY a.date DESC, a.check_in_at DESC LIMIT 5000`, ...p);
}
r.get('/attendance', validate(attQuery, 'query'), async (req, res) => {
  res.json({ items: (await attendanceRows(req)).map(a => ({ ...publicAttendance(a), user_id: a.user_id, name: a.name, emp_code: a.emp_code,
    avatar_color: a.avatar_color, department: a.department, shift_name: a.shift_name, start_time: a.start_time, end_time: a.end_time })) });
});

r.get('/attendance/:id', async (req, res) => {
  const a = await db.get('SELECT * FROM attendance WHERE id = ?', id(req.params.id));
  if (!a) throw notFound();
  const u = await assertCanManage(req.user, a.user_id, { allowSelf: true });
  const sc = a.schedule_id ? await db.get(`SELECT sc.date, s.name, s.start_time, s.end_time, l.name AS location, l.lat, l.lng, l.radius_m
    FROM schedules sc JOIN shifts s ON s.id = sc.shift_id LEFT JOIN locations l ON l.id = COALESCE(?, sc.location_id, s.location_id) WHERE sc.id = ?`, a.in_location_id, a.schedule_id) : null;
  const locName = async (lid) => lid ? (await db.get('SELECT name FROM locations WHERE id = ?', lid))?.name : null;
  const dev = async (did) => did ? await db.get('SELECT id, label, status, user_agent FROM devices WHERE id = ?', did) : null;
  res.json({
    attendance: { ...a, flags: JSON.parse(a.flags), in_location: await locName(a.in_location_id), out_location: await locName(a.out_location_id) }, user: { id: u.id, name: u.name, emp_code: u.emp_code, avatar_color: u.avatar_color, title: u.title },
    shift: sc, in_device: await dev(a.in_device_id), out_device: await dev(a.out_device_id),
    breaks: await db.all('SELECT * FROM breaks WHERE attendance_id = ? ORDER BY start_at', a.id),
    penalties: await db.all('SELECT * FROM penalties WHERE attendance_id = ?', a.id),
    visits: (await db.all('SELECT * FROM visits WHERE attendance_id = ? ORDER BY at', a.id)).map(publicVisit),
  });
});

r.patch('/attendance/:id', requirePerm('attendance.edit'), validate(z.object({
  status: z.enum(['present', 'late', 'absent', 'leave', 'remote', 'holiday']).optional(),
  check_in_time: time.nullable().optional(), check_out_time: time.nullable().optional(),
  notes: z.string().trim().min(3, 'Write the reason for this change').max(500), clear_flags: z.boolean().optional(),
})), async (req, res) => {
  const a = await db.get('SELECT * FROM attendance WHERE id = ?', id(req.params.id));
  if (!a) throw notFound();
  await assertCanManage(req.user, a.user_id);
  await locks.assertOpen(a.date, 'This attendance record');
  const b = req.body;
  const inAt = b.check_in_time === undefined ? a.check_in_at : b.check_in_time ? T.zonedToUtc(tz(), a.date, b.check_in_time).toISOString() : null;
  let outAt = b.check_out_time === undefined ? a.check_out_at : b.check_out_time ? T.zonedToUtc(tz(), a.date, b.check_out_time).toISOString() : null;
  if (inAt && outAt && outAt <= inAt) outAt = T.zonedToUtc(tz(), T.addDays(a.date, 1), b.check_out_time || T.localTime(tz(), new Date(outAt))).toISOString();
  const worked = inAt && outAt ? Math.max(0, T.minutesBetween(inAt, outAt) - a.break_minutes) : 0;
  const flags = b.clear_flags ? ['edited'] : [...new Set([...JSON.parse(a.flags), 'edited'])];
  // New times mean new late / early-leave minutes, and the penalties follow them.
  const sc = a.schedule_id ? await db.get(`SELECT sc.date, s.start_time, s.end_time, s.grace_minutes FROM schedules sc
    JOIN shifts s ON s.id = sc.shift_id WHERE sc.id = ?`, a.schedule_id) : null;
  // The edit form always sends both times: compare to the minute, so re-saving a note changes nothing.
  const minute = (x) => (x ? new Date(x).toISOString().slice(0, 16) : null);
  const timesChanged = minute(inAt) !== minute(a.check_in_at) || minute(outAt) !== minute(a.check_out_at);
  let late = a.late_minutes; let early = a.early_leave_minutes;
  let status = b.status || a.status;
  if (sc && timesChanged) {
    const { start, end } = T.shiftWindow(tz(), sc.date, sc);
    const raw = inAt ? T.minutesBetween(start, inAt) : 0;
    late = raw > sc.grace_minutes ? raw : 0;
    early = outAt ? Math.max(0, T.minutesBetween(outAt, end)) : 0;
    if (!b.status && ['present', 'late'].includes(a.status)) status = late > 0 ? 'late' : 'present';
  }
  const why = `Attendance edited: ${b.notes}`;
  const waiveFor = (rules) => db.run(`UPDATE penalties SET status = 'waived', waived_by = ?, waive_reason = ?
    WHERE attendance_id = ? AND status = 'active' AND rule = ANY(string_to_array(?, ','))`, req.user.id, why, a.id, rules.join(','));
  await db.tx(async () => {
    await db.run("UPDATE attendance SET status = ?, check_in_at = ?, check_out_at = ?, worked_minutes = ?, late_minutes = ?, early_leave_minutes = ?, notes = ?, flags = ?, source = 'manual' WHERE id = ?",
      status, inAt, outAt, worked, late, early, b.notes ?? a.notes, JSON.stringify(flags), a.id);
    if (sc && timesChanged) {
      // A penalty someone already excused (waived by hand) stays excused; automatic ones are re-assessed.
      const excused = new Set((await db.all(`SELECT DISTINCT rule FROM penalties WHERE attendance_id = ? AND status = 'waived'
        AND COALESCE(waive_reason, '') NOT LIKE 'Attendance edited:%' AND COALESCE(waive_reason, '') != 'Covered by approved permission'`, a.id)).map(x => x.rule));
      await waiveFor(['late', 'early_leave']);
      if (late > 0 && !excused.has('late')) await penalties.applyLate(a.user_id, a.id, a.date, late);
      if (early > 0 && !excused.has('early_leave')) await penalties.applyEarlyLeave(a.user_id, a.id, a.date, early);
    }
    if (a.status === 'absent' && status !== 'absent') await waiveFor(['absence']);
    if (status === 'absent' && a.status !== 'absent' && settings.get().penalties.enabled) {
      await penalties.add({ userId: a.user_id, attendanceId: a.id, date: a.date, rule: 'absence', reason: 'Absent without leave', days: settings.get().penalties.absence_days, createdBy: req.user.id });
    }
  });
  await audit(req, 'attendance.edit', 'attendance', a.id, { user_id: a.user_id, date: a.date, reason: b.notes,
    before: { status: a.status, in: a.check_in_at, out: a.check_out_at, late: a.late_minutes, early: a.early_leave_minutes },
    after: { status, in: inAt, out: outAt, late, early } });
  await notify(a.user_id, 'Your attendance was edited', `${a.date}: ${b.notes}`, '/app/#/history');
  res.json({ ok: true });
});

r.get('/reports/attendance.csv', validate(attQuery, 'query'), async (req, res) => {
  const rows = await attendanceRows(req);
  const fmt = (iso) => iso ? T.localTime(tz(), new Date(iso)) : '';
  const head = ['Date', 'Employee code', 'Name', 'Department', 'Shift', 'Status', 'Sign in', 'Sign out', 'Late (min)', 'Early leave (min)', 'Break (min)', 'Worked (h)', 'In distance (m)', 'Flags'];
  const lines = rows.map(a => [a.date, a.emp_code, a.name, a.department, a.shift_name, a.status, fmt(a.check_in_at), fmt(a.check_out_at), a.late_minutes,
    a.early_leave_minutes, a.break_minutes, (a.worked_minutes / 60).toFixed(2), a.in_distance_m ?? '', JSON.parse(a.flags).join(' ')]);
  sendCsv(res, `attendance_${req.q.from}_${req.q.to}.csv`, [head, ...lines]);
  await audit(req, 'report.attendance', 'report', null, { from: req.q.from, to: req.q.to });
});

// ---------- Requests ----------
r.get('/requests', validate(z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
  type: z.enum(['leave', 'permission', 'remote', 'adjustment', 'claim', 'overtime', 'advance']).optional(),
}), 'query'), async (req, res) => {
  const f = teamFilter(req.user, 'u');
  const where = [f.sql]; const p = [...f.params];
  if (req.q.status) { where.push('r.status = ?'); p.push(req.q.status); }
  if (req.q.type) { where.push('r.type = ?'); p.push(req.q.type); }
  const items = await db.all(`SELECT r.*, u.name, u.emp_code, u.avatar_color, d.name AS department, lt.name AS leave_type, rv.name AS reviewer
    FROM requests r JOIN users u ON u.id = r.user_id LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN leave_types lt ON lt.id = r.leave_type_id LEFT JOIN users rv ON rv.id = r.reviewer_id
    WHERE ${where.join(' AND ')} ORDER BY r.status = 'pending' DESC, r.id DESC LIMIT 1000`, ...p);
  res.json({ items: items.map(i => ({ ...i, payload: JSON.parse(i.payload) })) });
});
r.post('/requests/:id/review', requirePerm('requests.review', 'requests.review_advance'), validate(z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(500).optional() })), async (req, res) => {
  if (req.body.decision === 'rejected' && !(req.body.note?.length >= 3)) throw bad('reason_required', 'Write the reason for rejecting');
  const rq = await db.get('SELECT user_id, type FROM requests WHERE id = ?', id(req.params.id));
  if (!rq) throw notFound();
  if (rq.user_id === req.user.id) throw forbidden('You cannot review your own request');
  await assertCanManage(req.user, rq.user_id);
  if (rq.type === 'advance' && !can(req.user, 'requests.review_advance')) throw forbidden('You do not have permission to review salary advances');
  if (rq.type !== 'advance' && !can(req.user, 'requests.review')) throw forbidden('You do not have permission to review requests');
  const out = await R.review(id(req.params.id), req.user, req.body.decision, req.body.note);
  await audit(req, 'request.' + req.body.decision, 'request', out.id, { type: out.type, user_id: out.user_id, amount: out.amount, days: out.days, note: req.body.note });
  res.json({ ok: true, request: out });
});

// ---------- Penalties ----------
r.get('/penalties', validate(z.object({ month: month, user_id: z.coerce.number().int().positive().optional() }), 'query'), async (req, res) => {
  const { from, to } = T.monthBounds(req.q.month);
  const f = teamFilter(req.user, 'u');
  const p = [from, to, ...f.params]; let extra = '';
  if (req.q.user_id) { extra = ' AND p.user_id = ?'; p.push(req.q.user_id); }
  res.json({ items: await db.all(`SELECT p.*, u.name, u.emp_code, u.avatar_color, c.name AS created_by_name, w.name AS waived_by_name
    FROM penalties p JOIN users u ON u.id = p.user_id LEFT JOIN users c ON c.id = p.created_by LEFT JOIN users w ON w.id = p.waived_by
    WHERE p.date BETWEEN ? AND ? AND ${f.sql}${extra} ORDER BY p.date DESC, p.id DESC`, ...p) });
});
r.post('/penalties', requirePerm('penalties.add'), validate(z.object({
  user_id: z.number().int().positive(), date, days: z.number().positive().max(30), reason: z.string().trim().min(3).max(300),
})), async (req, res) => {
  await assertCanManage(req.user, req.body.user_id); // managers: own team only; never themselves
  await locks.assertOpen(req.body.date, 'This penalty');
  const pid = await penalties.add({ userId: req.body.user_id, date: req.body.date, rule: 'manual', reason: req.body.reason, days: req.body.days, createdBy: req.user.id });
  await notify(req.body.user_id, 'A penalty was added', `${req.body.days} day(s): ${req.body.reason}`, '/app/#/penalties');
  await audit(req, 'penalty.create', 'penalty', pid, req.body);
  res.status(201).json({ ok: true, id: pid });
});
r.post('/penalties/:id/waive', requirePerm('penalties.waive'), validate(z.object({ reason: z.string().trim().min(3).max(300) })), async (req, res) => {
  const p = await db.get('SELECT * FROM penalties WHERE id = ?', id(req.params.id));
  if (!p) throw notFound();
  await assertCanManage(req.user, p.user_id);
  if (p.status !== 'active') throw bad('already_waived', 'Already waived');
  await locks.assertOpen(p.date, 'This penalty');
  await db.run("UPDATE penalties SET status = 'waived', waived_by = ?, waive_reason = ? WHERE id = ?", req.user.id, req.body.reason, p.id);
  await notify(p.user_id, 'A penalty was waived', req.body.reason, '/app/#/penalties');
  await audit(req, 'penalty.waive', 'penalty', p.id, { user_id: p.user_id, date: p.date, days: p.days, reason: req.body.reason });
  res.json({ ok: true });
});

// ---------- Payroll (HR+) ----------
r.get('/payroll', requirePerm('payroll.prepare'), async (_req, res) => {
  res.json({ items: await db.all(`SELECT r.*, (SELECT COUNT(*) FROM payslips p WHERE p.run_id = r.id) AS slips,
    (SELECT COALESCE(SUM(net),0) FROM payslips p WHERE p.run_id = r.id) AS total_net FROM payroll_runs r ORDER BY month DESC`) });
});
r.post('/payroll/generate', requirePerm('payroll.prepare'), validate(z.object({ month })), async (req, res) => {
  const run = await payroll.generate(req.body.month, req.user.id);
  await audit(req, 'payroll.generate', 'payroll_run', run.id, { month: req.body.month });
  res.json({ ok: true, id: run.id });
});
r.get('/payroll/:id', requirePerm('payroll.prepare', 'payroll.pay', 'payroll.finalize'), async (req, res) => {
  const run = await db.get('SELECT * FROM payroll_runs WHERE id = ?', id(req.params.id));
  if (!run) throw notFound();
  const slips = await db.all(`SELECT p.*, u.name, u.emp_code, d.name AS department, pb.name AS paid_by_name FROM payslips p JOIN users u ON u.id = p.user_id
    LEFT JOIN users pb ON pb.id = p.paid_by
    LEFT JOIN departments d ON d.id = u.department_id WHERE p.run_id = ? ORDER BY u.name`, run.id);
  res.json({ run, slips: slips.map(s => ({ ...s, details: JSON.parse(s.details) })), currency: settings.get().company.currency });
});
r.post('/payroll/:id/finalize', requirePerm('payroll.finalize'), async (req, res) => {
  const run = await payroll.finalize(id(req.params.id), req.user.id);
  await audit(req, 'payroll.finalize', 'payroll_run', run.id, { month: run.month });
  res.json({ ok: true });
});
r.get('/payroll/:id/export.csv', requirePerm('payroll.prepare'), async (req, res) => {
  const run = await db.get('SELECT * FROM payroll_runs WHERE id = ?', id(req.params.id));
  if (!run) throw notFound();
  const slips = await db.all('SELECT p.*, u.name, u.emp_code FROM payslips p JOIN users u ON u.id = p.user_id WHERE p.run_id = ? ORDER BY u.name', run.id);
  sendCsv(res, `payroll_${run.month}.csv`, [
    ['Employee code', 'Name', ...payroll.COLS],
    ...slips.map(s => [s.emp_code, s.name, ...payroll.COLS.map(c => s[c])]),
  ]);
  await audit(req, 'payroll.export', 'payroll_run', run.id);
});

r.get('/payroll/:id/bank.csv', requirePerm('payroll.pay'), async (req, res) => {
  const run = await db.get('SELECT * FROM payroll_runs WHERE id = ?', id(req.params.id));
  if (!run) throw notFound();
  if (run.status !== 'finalized') throw bad('not_finalized', 'Finalize the payroll before exporting the bank file');
  const slips = await db.all('SELECT p.net, u.name, u.emp_code, u.national_id, u.bank_name, u.bank_account FROM payslips p JOIN users u ON u.id = p.user_id WHERE p.run_id = ? AND p.net > 0 ORDER BY u.name', run.id);
  sendCsv(res, `bank_${run.month}.csv`, [['Employee code', 'Name', 'National ID', 'Bank', 'Account / IBAN', 'Amount', 'Reference'],
    ...slips.map(s => [s.emp_code, s.name, s.national_id, s.bank_name, s.bank_account, s.net.toFixed(2), `SALARY ${run.month}`])]);
  await audit(req, 'payroll.bank_export', 'payroll_run', run.id);
});

// Record that salaries were actually handed over (cashier) or transferred (bank).
r.post('/payroll/:id/pay', requirePerm('payroll.pay'), validate(z.object({
  slip_ids: z.array(z.number().int().positive()).min(1).max(5000),
  method: z.enum(['bank', 'cash', 'wallet', 'cheque']), reference: z.string().trim().max(120).optional(),
})), async (req, res) => {
  const run = await db.get('SELECT * FROM payroll_runs WHERE id = ?', id(req.params.id));
  if (!run) throw notFound();
  if (run.status !== 'finalized') throw bad('not_finalized', 'Only finalized payroll can be paid');
  let n = 0;
  await db.tx(async () => {
    for (const sid of req.body.slip_ids) {
      const ch = (await db.run(`UPDATE payslips SET paid_at = ?, paid_by = ?, pay_method = ?, pay_reference = ? WHERE id = ? AND run_id = ? AND paid_at IS NULL AND user_id != ?`, T.nowIso(), req.user.id, req.body.method, req.body.reference || null, sid, run.id, req.user.id)).changes;
      if (ch) { n++; const s = await db.get('SELECT user_id, net FROM payslips WHERE id = ?', sid); await notify(s.user_id, `Salary for ${run.month} paid`, `${s.net} via ${req.body.method}. Please confirm receipt in the app.`, '/app/#/payroll'); }
    }
  });
  await audit(req, 'payroll.paid', 'payroll_run', run.id, { n, method: req.body.method, reference: req.body.reference });
  res.json({ ok: true, paid: n });
});

// ---------- End-of-service settlement (HR+) ----------
r.get('/employees/:id/settlement', requirePerm('settlement'), validate(z.object({ last_day: date, other_amount: z.coerce.number().min(0).max(10_000_000).optional() }), 'query'), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id), { allowSelf: true });
  res.json(await require('../../lib/settlement').preview(u, req.q.last_day, req.q.other_amount || 0));
});
r.post('/employees/:id/settlement', requirePerm('settlement'), validate(z.object({ last_day: date, reason: z.string().trim().min(3).max(300), other_amount: z.number().min(0).max(10_000_000).optional() })), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id));
  if (u.id === req.user.id) throw forbidden('You cannot settle your own account');
  const out = await require('../../lib/settlement').settle(u, req.body, req.user);
  await audit(req, 'employee.settlement', 'user', u.id, out);
  res.json({ ok: true, settlement: out });
});
r.get('/settlements', requirePerm('settlement'), async (_req, res) => {
  res.json({ items: await db.all('SELECT s.*, u.name, u.emp_code, c.name AS created_by_name FROM settlements s JOIN users u ON u.id = s.user_id LEFT JOIN users c ON c.id = s.created_by ORDER BY s.id DESC') });
});

// ---------- Loans / salary advances (HR+) ----------
r.get('/loans', requirePerm('loans.manage', 'loans.cancel', 'payroll.prepare'), async (req, res) => {
  const f = teamFilter(req.user, 'u');
  res.json({ items: await db.all(`SELECT l.*, u.name, u.emp_code, u.avatar_color, c.name AS created_by_name,
      ROUND((l.principal - l.paid_amount)::numeric, 2) AS remaining FROM loans l JOIN users u ON u.id = l.user_id LEFT JOIN users c ON c.id = l.created_by
    WHERE ${f.sql} ORDER BY l.status = 'active' DESC, l.id DESC`, ...f.params) });
});
r.get('/loans/:id', requirePerm('loans.manage', 'loans.cancel', 'payroll.prepare'), async (req, res) => {
  const f = teamFilter(req.user, 'u');
  const l = await db.get(`SELECT l.*, u.name FROM loans l JOIN users u ON u.id = l.user_id WHERE l.id = ? AND ${f.sql}`, id(req.params.id), ...f.params);
  if (!l) throw notFound();
  res.json({ loan: l, payments: await db.all('SELECT * FROM loan_payments WHERE loan_id = ? ORDER BY month', l.id) });
});
r.post('/loans', requirePerm('loans.manage'), validate(z.object({
  user_id: z.number().int().positive(), principal: z.number().positive().max(10_000_000), installments: z.number().int().min(1).max(60),
  start_month: month, note: z.string().trim().min(3).max(300),
})), async (req, res) => {
  const b = req.body;
  await assertCanManage(req.user, b.user_id);
  await locks.assertOpen(b.start_month, 'The first installment month');
  const lid = await db.insert(`INSERT INTO loans(user_id, principal, installments, installment_amount, start_month, note, created_by) VALUES (?,?,?,?,?,?,?)`, b.user_id, b.principal, b.installments, Math.ceil((b.principal / b.installments) * 100) / 100, b.start_month, b.note, req.user.id);
  await notify(b.user_id, 'A salary advance was recorded', `${b.principal} over ${b.installments} installment(s) from ${b.start_month}`, '/app/#/payroll');
  await audit(req, 'loan.create', 'loan', lid, b);
  res.status(201).json({ ok: true, id: lid });
});
r.post('/loans/:id/cancel', requirePerm('loans.cancel'), validate(z.object({ reason: z.string().trim().min(3).max(300) })), async (req, res) => {
  const l = await db.get('SELECT * FROM loans WHERE id = ?', id(req.params.id));
  if (!l) throw notFound();
  // Nobody cancels their own advance, and a manager only acts on their own team.
  await assertCanManage(req.user, l.user_id);
  if (l.status !== 'active') throw bad('not_active', 'Only active loans can be cancelled');
  const ch = (await db.run("UPDATE loans SET status = 'cancelled', note = COALESCE(note,'') || ' | cancelled: ' || ? WHERE id = ? AND status = 'active'", req.body.reason, l.id)).changes;
  if (!ch) throw bad('not_active', 'Only active loans can be cancelled');
  await audit(req, 'loan.cancel', 'loan', l.id, { user_id: l.user_id, reason: req.body.reason, remaining: l.principal - l.paid_amount });
  await notify(l.user_id, 'Your advance was cancelled', `${req.body.reason}`, '/app/#/payroll');
  res.json({ ok: true });
});

// ---------- One-off bonuses / deductions ----------
// Managers may PROPOSE items for their team (pending); only HR+ approve. HR-created items are approved at once.
r.get('/payroll-adjustments', requirePerm('pay_items.propose', 'pay_items.approve'), validate(z.object({ month: month.optional(), status: z.enum(['pending', 'approved', 'rejected']).optional() }), 'query'), async (req, res) => {
  const f = teamFilter(req.user, 'u');
  const where = [f.sql]; const p = [...f.params];
  if (req.q.month) { where.push('a.month = ?'); p.push(req.q.month); }
  if (req.q.status) { where.push('a.status = ?'); p.push(req.q.status); }
  res.json({ items: await db.all(`SELECT a.*, u.name, u.emp_code, u.avatar_color, c.name AS created_by_name, ap.name AS approved_by_name FROM payroll_adjustments a
    JOIN users u ON u.id = a.user_id LEFT JOIN users c ON c.id = a.created_by LEFT JOIN users ap ON ap.id = a.approved_by
    WHERE ${where.join(' AND ')} ORDER BY a.status = 'pending' DESC, a.id DESC LIMIT 1000`, ...p) });
});
r.post('/payroll-adjustments', requirePerm('pay_items.propose', 'pay_items.approve'), validate(z.object({
  user_id: z.number().int().positive(), month, kind: z.enum(['bonus', 'deduction']), amount: z.number().positive().max(10_000_000),
  reason: z.string().trim().min(3).max(300),
})), async (req, res) => {
  const b = req.body;
  const target = await assertCanManage(req.user, b.user_id);
  if (target.id === req.user.id) throw forbidden('You cannot add pay items for yourself');
  await locks.assertOpen(b.month, 'This payroll month');
  const hr = can(req.user, 'pay_items.approve'); // approvers' own entries count as approved
  const aid = await db.insert('INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status, approved_by, created_by) VALUES (?,?,?,?,?,?,?,?)', b.user_id, b.month, b.kind, b.amount, b.reason, hr ? 'approved' : 'pending', hr ? req.user.id : null, req.user.id);
  if (!hr) {
    for (const hid of await holders('pay_items.approve')) {
      if (hid !== req.user.id) await notify(hid, `New ${b.kind} proposal`, `${target.name}: ${b.amount} — ${b.reason}`, '/admin/#/pay-items');
    }
  } else {
    await notify(b.user_id, b.kind === 'bonus' ? 'You received a bonus' : 'A deduction was recorded', `${b.amount} — ${b.reason} (${b.month})`, '/app/#/payroll');
  }
  await audit(req, 'payroll_adjustment.create', 'payroll_adjustment', aid, { ...b, status: hr ? 'approved' : 'pending' });
  res.status(201).json({ ok: true, id: aid, status: hr ? 'approved' : 'pending' });
});
r.post('/payroll-adjustments/:id/review', requirePerm('pay_items.approve'), validate(z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).optional() })), async (req, res) => {
  if (req.body.decision === 'rejected' && !(req.body.note?.length >= 3)) throw bad('reason_required', 'Write the reason for rejecting');
  const a = await db.get('SELECT * FROM payroll_adjustments WHERE id = ?', id(req.params.id));
  if (!a) throw notFound();
  if (a.status !== 'pending') throw bad('already_reviewed', 'Already reviewed');
  if (a.created_by === req.user.id || a.user_id === req.user.id) throw forbidden('A different person must approve this');
  await assertCanManage(req.user, a.user_id);
  await locks.assertOpen(a.month, 'This payroll month');
  const ch = (await db.run("UPDATE payroll_adjustments SET status = ?, approved_by = ?, review_note = ? WHERE id = ? AND status = 'pending'", req.body.decision, req.user.id, req.body.note || null, a.id)).changes;
  if (!ch) throw bad('already_reviewed', 'Already reviewed');
  if (req.body.decision === 'approved') await notify(a.user_id, a.kind === 'bonus' ? 'You received a bonus' : 'A deduction was recorded', `${a.amount} — ${a.reason} (${a.month})`, '/app/#/payroll');
  await audit(req, 'payroll_adjustment.' + req.body.decision, 'payroll_adjustment', a.id, { user_id: a.user_id, kind: a.kind, amount: a.amount, month: a.month, reason: a.reason, note: req.body.note });
  if (req.body.decision === 'rejected' && a.created_by) await notify(a.created_by, `Your ${a.kind} proposal was rejected`, req.body.note, '/admin/#/pay-items');
  res.json({ ok: true });
});
r.post('/payroll-adjustments/:id/delete', requirePerm('pay_items.approve'), validate(z.object({ reason: z.string().trim().min(3, 'Write the reason').max(300) })), async (req, res) => {
  const a = await db.get('SELECT * FROM payroll_adjustments WHERE id = ?', id(req.params.id));
  if (!a) throw notFound();
  await assertCanManage(req.user, a.user_id);
  await locks.assertOpen(a.month, 'This payroll month');
  await db.run('DELETE FROM payroll_adjustments WHERE id = ?', a.id);
  await audit(req, 'payroll_adjustment.delete', 'payroll_adjustment', a.id, { ...a, delete_reason: req.body.reason });
  if (a.status === 'approved') await notify(a.user_id, a.kind === 'bonus' ? 'A bonus was removed' : 'A deduction was removed', `${a.amount} (${a.month}): ${req.body.reason}`, '/app/#/payroll');
  res.json({ ok: true });
});

// ---------- Assignments ----------
r.get('/assignments', async (req, res) => {
  const f = teamFilter(req.user, 'u');
  res.json({ items: await db.all(`SELECT a.*, u.name AS assignee, u.avatar_color, b.name AS assigned_by_name FROM assignments a
    JOIN users u ON u.id = a.assigned_to LEFT JOIN users b ON b.id = a.assigned_by WHERE ${f.sql}
    ORDER BY a.status = 'done', a.due_date IS NULL, a.due_date LIMIT 1000`, ...f.params) });
});
const asg = z.object({
  title: z.string().trim().min(2).max(200), description: z.string().max(2000).nullable().optional(),
  assigned_to: z.number().int().positive(), due_date: date.nullable().optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), status: z.enum(['todo', 'in_progress', 'done']).optional(),
});
r.post('/assignments', requirePerm('assignments.manage'), validate(asg), async (req, res) => {
  if (req.body.assigned_to !== req.user.id) await assertCanManage(req.user, req.body.assigned_to);
  const b = req.body;
  const nid = await db.insert('INSERT INTO assignments(title, description, assigned_to, assigned_by, due_date, priority) VALUES (?,?,?,?,?,?)', b.title, b.description ?? null, b.assigned_to, req.user.id, b.due_date ?? null, b.priority || 'normal');
  await notify(b.assigned_to, 'New assignment', b.title, '/app/#/assignments');
  await audit(req, 'assignment.create', 'assignment', nid);
  res.status(201).json({ ok: true, id: nid });
});
r.patch('/assignments/:id', requirePerm('assignments.manage'), validate(asg.partial()), async (req, res) => {
  const a = await db.get('SELECT * FROM assignments WHERE id = ?', id(req.params.id));
  if (!a) throw notFound();
  if (a.assigned_to !== req.user.id) await assertCanManage(req.user, a.assigned_to);
  if (req.body.assigned_to && req.body.assigned_to !== req.user.id) await assertCanManage(req.user, req.body.assigned_to);
  const cols = Object.keys(req.body);
  if (cols.length) await db.run(`UPDATE assignments SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = hudoor_now() WHERE id = ?`, ...cols.map(c => req.body[c] ?? null), a.id);
  await audit(req, 'assignment.update', 'assignment', a.id, { fields: cols });
  res.json({ ok: true });
});
r.delete('/assignments/:id', requirePerm('assignments.manage'), async (req, res) => {
  const a = await db.get('SELECT * FROM assignments WHERE id = ?', id(req.params.id));
  if (!a) throw notFound();
  if (a.assigned_to !== req.user.id) await assertCanManage(req.user, a.assigned_to);
  await db.run('DELETE FROM assignments WHERE id = ?', a.id);
  await audit(req, 'assignment.delete', 'assignment', a.id);
  res.json({ ok: true });
});

// ---------- Broadcast ----------
r.post('/broadcast', requirePerm('broadcast.send'), validate(z.object({
  title: z.string().trim().min(2).max(200), body: z.string().max(1000).optional(), department_id: z.number().int().positive().optional(),
})), async (req, res) => {
  const users = req.body.department_id
    ? await db.all("SELECT id FROM users WHERE status='active' AND role NOT IN ('admin','developer') AND department_id = ?", req.body.department_id)
    : await db.all("SELECT id FROM users WHERE status='active' AND role NOT IN ('admin','developer')");
  await db.tx(async () => { for (const u of users) await notify(u.id, req.body.title, req.body.body); });
  await audit(req, 'broadcast', 'notification', null, { n: users.length, title: req.body.title });
  res.json({ ok: true, sent: users.length });
});

// ---------- Settings (admin) ----------
r.get('/settings', requireRole('admin'), (_req, res) => res.json(settings.get()));
const tiers = z.array(z.object({ after_minutes: z.number().int().min(0).max(1440), days: z.number().min(0).max(5) })).max(10);
const SETTING_SCHEMAS = {
  company: z.object({ name: z.string().trim().min(1).max(80), name_ar: z.string().trim().max(80), logo_text: z.string().trim().min(1).max(3), currency: z.string().trim().min(2).max(6) }),
  timezone: z.string().refine(v => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return true; } catch { return false; } }, 'Unknown time zone'),
  attendance: z.object({
    require_selfie_in: z.boolean(), require_selfie_out: z.boolean(), max_gps_accuracy_m: z.number().int().min(10).max(1000),
    allow_outside_geofence: z.boolean(), device_binding: z.boolean(), max_devices_per_user: z.number().int().min(1).max(10),
    max_travel_speed_kmh: z.number().min(20).max(2000), auto_checkout_after_hours: z.number().min(1).max(24),
    min_minutes_between_in_out: z.number().int().min(0).max(240), weekend_days: z.array(z.number().int().min(0).max(6)).max(6),
  }),
  penalties: z.object({ enabled: z.boolean(), late_tiers: tiers, early_leave_tiers: tiers, absence_days: z.number().min(0).max(5), break_overrun_days: z.number().min(0).max(5) }),
  payroll: z.object({
    days_per_month: z.number().min(20).max(31), hours_per_day: z.number().min(1).max(24), overtime_multiplier: z.number().min(1).max(5), deduct_absent_day: z.boolean(),
    claim_receipt_required_above: z.number().min(0), max_claim_amount: z.number().min(1), advance_max_salary_multiple: z.number().min(0).max(12),
    advance_max_installments: z.number().int().min(1).max(60), social_insurance_enabled: z.boolean(), social_insurance_rate: z.number().min(0).max(0.5),
    insurable_min: z.number().min(0), insurable_max: z.number().min(0), income_tax_enabled: z.boolean(), tax_annual_exemption: z.number().min(0),
    tax_brackets: z.array(z.object({ up_to: z.number().positive().nullable(), rate: z.number().min(0).max(100) })).min(1).max(15),
  }),
  security: z.object({ max_failed_logins: z.number().int().min(3).max(20), lockout_minutes: z.number().int().min(1).max(1440) }),
};
r.put('/settings/:key', requireRole('admin'), async (req, res) => {
  const schema = SETTING_SCHEMAS[req.params.key];
  if (!schema) throw notFound('Unknown setting');
  if (req.params.key === 'security' && req.user.role !== 'developer' && req.user.role !== 'admin') throw forbidden();
  const parsed = schema.safeParse(req.body?.value);
  if (!parsed.success) throw bad('validation', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  const before = settings.get()[req.params.key];
  await settings.set(req.params.key, parsed.data);
  await audit(req, 'settings.update', 'settings', req.params.key, { before, after: parsed.data });
  res.json({ ok: true, value: settings.get()[req.params.key] });
});

// ---------- Audit (admin) ----------
r.get('/audit', requirePerm('audit.view'), validate(z.object({ q: z.string().max(80).optional(), before: z.coerce.number().int().positive().optional() }), 'query'), async (req, res) => {
  const p = []; const where = ['1=1'];
  if (req.q.q) { where.push('(l.action ILIKE ? OR l.entity ILIKE ? OR u.name ILIKE ?)'); const q = `%${req.q.q.replace(/[%_]/g, '')}%`; p.push(q, q, q); }
  if (req.q.before) { where.push('l.id < ?'); p.push(req.q.before); }
  res.json({ items: await db.all(`SELECT l.*, u.name AS actor FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
    WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT 200`, ...p) });
});

// CSV with formula-injection protection (cells starting with = + - @ are prefixed).
function sendCsv(res, filename, rows) {
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"` });
  res.send('﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n'));
}

module.exports = r;
