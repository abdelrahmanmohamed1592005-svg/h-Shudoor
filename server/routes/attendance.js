'use strict';
const express = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const config = require('../config');
const A = require('../lib/attendance');
const { validate } = require('../middleware/validate');
const { audit } = require('../lib/audit');

const r = express.Router();
const { PgStore } = require('../lib/ratestore');
const limiter = rateLimit({
  store: new PgStore('punch'),
  windowMs: 10 * 60e3, limit: config.isTest ? 1000 : 30, keyGenerator: (req) => 'u' + req.user.id,
  standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Too many attempts. Wait a few minutes.' },
});

const punch = z.object({
  schedule_id: z.number().int().positive(),
  nonce: z.string().min(10).max(100),
  device_id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'invalid device id'),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().positive().max(100000),
  selfie: z.string().max(2_200_000).optional().nullable(),
});

r.get('/today', async (req, res) => res.json({ server_time: new Date().toISOString(), shifts: await A.actionable(req.user.id) }));

r.post('/challenge', limiter, validate(z.object({ purpose: z.enum(['in', 'out', 'visit']) })), async (req, res) => {
  res.json(await A.issueChallenge(req.user.id, req.body.purpose));
});

r.post('/check-in', limiter, validate(punch), async (req, res) => {
  const att = await A.checkIn(req.user, req.body, req);
  await audit(req, 'attendance.check_in', 'attendance', att.id, { flags: att.flags, distance: att.in_distance_m });
  res.json({ ok: true, attendance: att });
});

r.post('/check-out', limiter, validate(punch), async (req, res) => {
  const att = await A.checkOut(req.user, req.body, req);
  await audit(req, 'attendance.check_out', 'attendance', att.id, { flags: att.flags, distance: att.out_distance_m });
  res.json({ ok: true, attendance: att });
});

r.post('/visit', limiter, validate(punch.extend({
  place: z.string().trim().min(2).max(120), note: z.string().trim().max(500).optional().nullable(),
})), async (req, res) => {
  const v = await A.visit(req.user, req.body, req);
  await audit(req, 'attendance.visit', 'visit', v.id, { place: v.place, flags: v.flags });
  res.json({ ok: true, visit: v });
});

const sid = z.object({ schedule_id: z.number().int().positive() });
r.post('/break/start', validate(sid), async (req, res) => res.json({ ok: true, shift: await A.startBreak(req.user, req.body.schedule_id) }));
r.post('/break/end', validate(sid), async (req, res) => res.json({ ok: true, shift: await A.endBreak(req.user, req.body.schedule_id) }));

module.exports = r;
