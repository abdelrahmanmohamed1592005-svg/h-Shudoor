'use strict';
const express = require('express');
const { z } = require('zod');
const db = require('../db');
const settings = require('../lib/settings');
const T = require('../lib/time');
const A = require('../lib/attendance');
const balances = require('../lib/balances');
const { validate } = require('../middleware/validate');
const { notFound } = require('../lib/errors');

const r = express.Router();
const tz = () => settings.get().timezone;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const monthQ = z.object({ month: month.optional() });
const curMonth = () => T.localDate(tz()).slice(0, 7);

/** Week strip + shifts for a selected day. */
r.get('/schedule', validate(z.object({ date: date.optional() }), 'query'), async (req, res) => {
  const today = T.localDate(tz());
  const sel = req.q.date || today;
  const from = T.addDays(sel, -3), to = T.addDays(sel, 3);
  const counts = await db.all('SELECT date, COUNT(*) n FROM schedules WHERE user_id = ? AND date BETWEEN ? AND ? GROUP BY date', req.user.id, from, to);
  const map = Object.fromEntries(counts.map(c => [c.date, c.n]));
  const hol = Object.fromEntries((await db.all('SELECT date, name FROM holidays WHERE date BETWEEN ? AND ?', from, to)).map(h => [h.date, h.name]));
  const days = T.dateRange(from, to).map(d => ({ date: d, weekday: T.weekday(d), shifts: map[d] || 0, holiday: hol[d] || null }));
  res.json({ today, selected: sel, server_time: new Date().toISOString(), days, shifts: await A.schedulesForDate(req.user.id, sel) });
});

r.get('/dashboard', validate(monthQ, 'query'), async (req, res) => {
  const m = req.q.month || curMonth();
  const { from, to } = T.monthBounds(m);
  const uid = req.user.id;
  const agg = await db.get(`SELECT
      COALESCE(SUM(worked_minutes),0) worked,
      COUNT(*) FILTER (WHERE status = 'absent') absent,
      COUNT(*) FILTER (WHERE status = 'remote') remote,
      COUNT(*) FILTER (WHERE status IN ('present','late','remote') AND check_in_at IS NOT NULL) attended,
      COUNT(*) FILTER (WHERE status = 'late') late_days,
      COALESCE(SUM(late_minutes),0) late_minutes
    FROM attendance WHERE user_id = ? AND date BETWEEN ? AND ?`, uid, from, to);
  const pen = (await db.get(`SELECT COALESCE(SUM(days),0) d FROM penalties WHERE user_id=? AND status='active' AND date BETWEEN ? AND ?`, uid, from, to)).d;
  const pending = (await db.get(`SELECT COUNT(*) n FROM requests WHERE user_id=? AND status='pending'`, uid)).n;
  const scheduled = (await db.get('SELECT COUNT(*) n FROM schedules WHERE user_id=? AND date BETWEEN ? AND ?', uid, from, to)).n;
  res.json({
    month: m,
    balances: await balances.list(uid, m === curMonth() ? T.localDate(tz()) : from),
    stats: { hours_worked: +(agg.worked / 60).toFixed(1), absent_days: agg.absent || 0, remote_days: agg.remote || 0,
      attended_days: agg.attended || 0, late_days: agg.late_days || 0, late_minutes: agg.late_minutes, penalties: +pen.toFixed(2),
      scheduled_days: scheduled, pending_requests: pending },
  });
});

r.get('/history', validate(monthQ, 'query'), async (req, res) => {
  const { from, to } = T.monthBounds(req.q.month || curMonth());
  const rows = await db.all(`SELECT a.*, s.name AS shift_name, s.start_time, s.end_time FROM attendance a
    LEFT JOIN schedules sc ON sc.id = a.schedule_id LEFT JOIN shifts s ON s.id = sc.shift_id
    WHERE a.user_id = ? AND a.date BETWEEN ? AND ? ORDER BY a.date DESC, a.id DESC`, req.user.id, from, to);
  res.json({ items: rows.map(a => ({ ...A.publicAttendance(a), schedule_id: a.schedule_id, shift_name: a.shift_name, start_time: a.start_time, end_time: a.end_time })) });
});

r.get('/penalties', validate(monthQ, 'query'), async (req, res) => {
  const { from, to } = T.monthBounds(req.q.month || curMonth());
  // The employee sees who recorded or waived each penalty (system = automatic rule).
  res.json({ items: await db.all(`SELECT p.id, p.date, p.rule, p.reason, p.days, p.status, p.waive_reason, p.created_at, c.name AS created_by_name, w.name AS waived_by_name
    FROM penalties p LEFT JOIN users c ON c.id = p.created_by LEFT JOIN users w ON w.id = p.waived_by
    WHERE p.user_id = ? AND p.date BETWEEN ? AND ? ORDER BY p.date DESC, p.id DESC`, req.user.id, from, to) });
});

r.get('/visits', validate(monthQ, 'query'), async (req, res) => {
  const { from, to } = T.monthBounds(req.q.month || curMonth());
  res.json({ items: (await db.all(`SELECT v.*, a.date FROM visits v JOIN attendance a ON a.id = v.attendance_id
    WHERE v.user_id = ? AND a.date BETWEEN ? AND ? ORDER BY v.at DESC`, req.user.id, from, to)).map(v => ({ ...A.publicVisit(v), date: v.date })) });
});

/** Approved bonuses & deductions (payroll adjustments) visible to the employee; pending/rejected proposals stay internal. */
r.get('/pay-adjustments', async (req, res) => {
  res.json({ items: await db.all(`SELECT a.id, a.month, a.kind, a.amount, a.reason, a.created_at, c.name AS created_by_name, ap.name AS approved_by_name
    FROM payroll_adjustments a LEFT JOIN users c ON c.id = a.created_by LEFT JOIN users ap ON ap.id = a.approved_by
    WHERE a.user_id = ? AND a.status = 'approved' ORDER BY a.month DESC, a.id DESC LIMIT 200`, req.user.id) });
});

r.get('/breaks', validate(monthQ, 'query'), async (req, res) => {
  const { from, to } = T.monthBounds(req.q.month || curMonth());
  res.json({ items: await db.all(`SELECT b.id, b.start_at, b.end_at, b.minutes, a.date FROM breaks b JOIN attendance a ON a.id = b.attendance_id
    WHERE b.user_id = ? AND a.date BETWEEN ? AND ? ORDER BY b.start_at DESC`, req.user.id, from, to) });
});

r.get('/assignments', async (req, res) => {
  res.json({ items: await db.all(`SELECT a.id, a.title, a.description, a.due_date, a.priority, a.status, a.created_at, u.name AS assigned_by
    FROM assignments a LEFT JOIN users u ON u.id = a.assigned_by WHERE a.assigned_to = ?
    ORDER BY CASE a.status WHEN 'done' THEN 1 ELSE 0 END, a.due_date IS NULL, a.due_date`, req.user.id) });
});
r.patch('/assignments/:id', validate(z.object({ status: z.enum(['todo', 'in_progress', 'done']) })), async (req, res) => {
  const ch = (await db.run("UPDATE assignments SET status = ?, updated_at = hudoor_now() WHERE id = ? AND assigned_to = ?", req.body.status, Number(req.params.id) || 0, req.user.id)).changes;
  if (!ch) throw notFound();
  res.json({ ok: true });
});

r.get('/directory', validate(z.object({ q: z.string().max(80).optional() }), 'query'), async (req, res) => {
  const q = `%${(req.q.q || '').replace(/[%_]/g, '')}%`;
  const today = T.localDate(tz());
  // Live presence for today. Only the state is shared with colleagues, never location.
  const items = await db.all(`SELECT u.id, u.name, u.title, u.email, u.phone, u.avatar_color, d.name AS department, d.name_ar AS department_ar,
      (SELECT a.status FROM attendance a WHERE a.user_id = u.id AND a.date = ? ORDER BY a.id DESC LIMIT 1) AS att_status,
      (SELECT a.check_in_at FROM attendance a WHERE a.user_id = u.id AND a.date = ? ORDER BY a.id DESC LIMIT 1) AS since,
      (SELECT a.check_out_at FROM attendance a WHERE a.user_id = u.id AND a.date = ? ORDER BY a.id DESC LIMIT 1) AS out_at,
      EXISTS (SELECT 1 FROM breaks b WHERE b.user_id = u.id AND b.end_at IS NULL) AS on_break,
      EXISTS (SELECT 1 FROM schedules s WHERE s.user_id = u.id AND s.date = ?) AS scheduled,
      EXISTS (SELECT 1 FROM requests r WHERE r.user_id = u.id AND r.type = 'leave' AND r.status = 'approved' AND r.start_date <= ? AND r.end_date >= ?) AS on_leave
    FROM users u LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.status = 'active' AND u.role NOT IN ('admin','developer') AND (u.name ILIKE ? OR u.title ILIKE ? OR d.name ILIKE ? OR d.name_ar ILIKE ?)
    ORDER BY u.name LIMIT 500`, today, today, today, today, today, today, q, q, q, q);
  for (const u of items) {
    u.presence = u.on_leave ? 'on_leave'
      : u.on_break ? 'on_break'
      : u.since && !u.out_at ? (u.att_status === 'remote' ? 'remote' : 'in')
      : u.out_at ? 'left'
      : u.att_status === 'absent' ? 'absent'
      : u.scheduled ? 'not_yet' : 'off';
    if (!u.since || u.out_at) u.since = u.out_at || null;
    delete u.att_status; delete u.on_break; delete u.scheduled; delete u.on_leave; delete u.out_at;
  }
  const counts = {};
  for (const u of items) counts[u.presence] = (counts[u.presence] || 0) + 1;
  res.json({ items, counts, total: items.length });
});

r.post('/payslips/:id/confirm', async (req, res) => {
  const ch = (await db.run(`UPDATE payslips SET received_at = ? WHERE id = ? AND user_id = ? AND paid_at IS NOT NULL AND received_at IS NULL`, T.nowIso(), Number(req.params.id) || 0, req.user.id)).changes;
  if (!ch) throw notFound();
  await require('../lib/audit').audit(req, 'payslip.received', 'payslip', req.params.id);
  res.json({ ok: true });
});
r.get('/payslips', async (req, res) => {
  res.json({ items: await db.all(`SELECT p.id, r.month, p.net, p.gross, p.base, p.paid_at, p.pay_method, p.received_at FROM payslips p JOIN payroll_runs r ON r.id = p.run_id
    WHERE p.user_id = ? AND r.status = 'finalized' ORDER BY r.month DESC`, req.user.id) });
});
r.get('/payslips/:id', async (req, res) => {
  const p = await db.get(`SELECT p.*, r.month FROM payslips p JOIN payroll_runs r ON r.id = p.run_id
    WHERE p.id = ? AND p.user_id = ? AND r.status = 'finalized'`, Number(req.params.id) || 0, req.user.id);
  if (!p) throw notFound();
  res.json({ ...p, details: JSON.parse(p.details), currency: settings.get().company.currency });
});

r.get('/loans', async (req, res) => {
  const items = await db.all(`SELECT id, principal, installments, installment_amount, start_month, paid_amount, status, created_at,
    ROUND((principal - paid_amount)::numeric, 2) AS remaining FROM loans WHERE user_id = ? ORDER BY id DESC`, req.user.id);
  res.json({ items, limits: { max: +((await db.get('SELECT base_salary FROM users WHERE id = ?', req.user.id)).base_salary * settings.get().payroll.advance_max_salary_multiple).toFixed(2),
    max_installments: settings.get().payroll.advance_max_installments, receipt_above: settings.get().payroll.claim_receipt_required_above } });
});

r.get('/notifications', async (req, res) => {
  const items = await db.all('SELECT id, title, body, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', req.user.id);
  const unread = (await db.get('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL', req.user.id)).n;
  res.json({ items, unread });
});
r.post('/notifications/read', async (req, res) => {
  await db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', T.nowIso(), req.user.id);
  res.json({ ok: true });
});

r.get('/devices', async (req, res) => {
  res.json({ items: await db.all('SELECT id, label, status, first_seen_at, last_seen_at FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC', req.user.id) });
});
r.get('/sessions', async (req, res) => {
  res.json({ items: await db.all(`SELECT id, ip, user_agent, created_at, last_seen_at, id = ? AS current FROM sessions
    WHERE user_id = ? AND revoked = 0 AND expires_at > ? ORDER BY last_seen_at DESC`, req.sessionId, req.user.id, T.nowIso()) });
});
r.post('/sessions/:id/revoke', async (req, res) => {
  await db.run('UPDATE sessions SET revoked = 1 WHERE id = ? AND user_id = ?', Number(req.params.id) || 0, req.user.id);
  res.json({ ok: true });
});

r.get('/leave-types', async (_req, res) => {
  res.json({ items: await db.all("SELECT id, code, name, name_ar, unit, period, quota FROM leave_types WHERE active = 1 ORDER BY id") });
});

module.exports = r;
