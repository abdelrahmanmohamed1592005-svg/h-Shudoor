'use strict';
const express = require('express');
const { z } = require('zod');
const db = require('../db');
const R = require('../lib/requests');
const { saveDataUrl } = require('../lib/files');
const { validate } = require('../middleware/validate');
const { notify } = require('../lib/notify');
const { audit } = require('../lib/audit');
const { notFound, conflict } = require('../lib/errors');

const r = express.Router();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

r.get('/', validate(z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
  type: z.enum(['leave', 'permission', 'remote', 'adjustment', 'claim', 'overtime', 'advance']).optional(),
}), 'query'), async (req, res) => {
  const where = ['r.user_id = ?']; const p = [req.user.id];
  if (req.q.status) { where.push('r.status = ?'); p.push(req.q.status); }
  if (req.q.type) { where.push('r.type = ?'); p.push(req.q.type); }
  const items = await db.all(`SELECT r.*, lt.name AS leave_type, lt.name_ar AS leave_type_ar, u.name AS reviewer
    FROM requests r LEFT JOIN leave_types lt ON lt.id = r.leave_type_id LEFT JOIN users u ON u.id = r.reviewer_id
    WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT 300`, ...p);
  res.json({ items: items.map(i => ({ ...i, payload: JSON.parse(i.payload) })) });
});

r.post('/', validate(z.object({
  type: z.enum(['leave', 'permission', 'remote', 'adjustment', 'claim', 'overtime', 'advance']),
  leave_type_id: z.number().int().positive().optional(),
  start_date: date,
  end_date: date.optional(),
  start_time: time.optional(),
  end_time: time.optional(),
  permission_kind: z.enum(['late_arrival', 'early_leave', 'mid_day']).optional(),
  schedule_id: z.number().int().positive().optional(),
  amount: z.number().positive().max(1_000_000).optional(),
  hours: z.number().positive().max(24).optional(),
  installments: z.number().int().min(1).max(60).optional(),
  category: z.enum(['transport', 'meals', 'supplies', 'travel', 'phone', 'other']).optional(),
  reason: z.string().trim().min(3).max(1000),
  attachment: z.string().max(4_000_000).optional(),
})), async (req, res) => {
  const row = await R.prepare(req.user, req.body);
  if (row.payload.schedule_id && !await db.get('SELECT 1 FROM schedules WHERE id = ? AND user_id = ?', row.payload.schedule_id, req.user.id)) throw notFound('Shift not found');
  const pendingCount = (await db.get("SELECT COUNT(*) n FROM requests WHERE user_id = ? AND status = 'pending'", req.user.id)).n;
  if (pendingCount >= 30) throw conflict('too_many_pending', 'You have too many pending requests');
  const attachmentId = req.body.attachment
    ? (await saveDataUrl(req.user.id, 'attachment', req.body.attachment, { allowed: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], maxBytes: 2.5 * 1024 * 1024 })).id
    : null;
  const id = await db.insert(`INSERT INTO requests(user_id, type, leave_type_id, start_date, end_date, start_time, end_time, days, hours, amount, reason, attachment_id, payload)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, req.user.id, row.type, row.leave_type_id, row.start_date, row.end_date, row.start_time, row.end_time, row.days, row.hours, row.amount, row.reason, attachmentId, JSON.stringify(row.payload));
  const me = await db.get('SELECT manager_id, name FROM users WHERE id = ?', req.user.id);
  // Tell the direct manager and everyone allowed to review this kind of request for the whole company.
  const H = require('../lib/perms').holders;
  const reviewers = new Set([me.manager_id, ...await H('all.view', row.type === 'advance' ? 'requests.review_advance' : 'requests.review')]);
  for (const rid of reviewers) if (rid && rid !== req.user.id) await notify(rid, `New ${row.type} request`, `${me.name}: ${row.reason.slice(0, 120)}`, '/admin/#/requests');
  await audit(req, 'request.create', 'request', id, { type: row.type });
  res.status(201).json({ ok: true, id });
});

r.post('/:id/cancel', async (req, res) => {
  const ch = (await db.run("UPDATE requests SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'", Number(req.params.id) || 0, req.user.id)).changes;
  if (!ch) throw conflict('not_cancellable', 'Only your pending requests can be cancelled');
  await audit(req, 'request.cancel', 'request', req.params.id);
  res.json({ ok: true });
});

module.exports = r;
