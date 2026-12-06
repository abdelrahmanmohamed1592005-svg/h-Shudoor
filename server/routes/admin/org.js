'use strict';
// Locations (geofences), shifts, schedules (rosters), holidays, leave types.
const express = require('express');
const { z } = require('zod');
const db = require('../../db');
const T = require('../../lib/time');
const { requireRole, requirePerm } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { teamFilter, isHrUp } = require('../../lib/scope');
const { audit } = require('../../lib/audit');
const { bad, notFound, forbidden } = require('../../lib/errors');

const r = express.Router();
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw notFound(); return n; };
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

// The system basics (branches, shifts, holidays, leave types, departments, settings) are set by the system administrator only.
function crud(path, table, schema, minRole, cols) {
  r.post(`/${path}`, requireRole(minRole), validate(schema), async (req, res) => {
    const c = cols.filter(k => req.body[k] !== undefined);
    const nid = await db.insert(`INSERT INTO ${table}(${c.join(',')}) VALUES (${c.map(() => '?').join(',')})`, ...c.map(k => req.body[k]));
    await audit(req, `${table}.create`, table, nid);
    res.status(201).json({ ok: true, id: nid });
  });
  r.patch(`/${path}/:id`, requireRole(minRole), validate(schema.partial()), async (req, res) => {
    const c = cols.filter(k => req.body[k] !== undefined);
    if (c.length) {
      const ch = (await db.run(`UPDATE ${table} SET ${c.map(k => `${k} = ?`).join(',')} WHERE id = ?`, ...c.map(k => req.body[k]), id(req.params.id))).changes;
      if (!ch) throw notFound();
    }
    await audit(req, `${table}.update`, table, req.params.id, { fields: c });
    res.json({ ok: true });
  });
  r.delete(`/${path}/:id`, requireRole(minRole), async (req, res) => {
    const ch = (await db.run(`DELETE FROM ${table} WHERE id = ?`, id(req.params.id))).changes;
    if (!ch) throw notFound();
    await audit(req, `${table}.delete`, table, req.params.id);
    res.json({ ok: true });
  });
}

// ----- Locations -----
r.get('/locations', async (_req, res) => res.json({ items: await db.all('SELECT * FROM locations ORDER BY active DESC, name') }));
// A place still used by a shift, a roster day or an employee cannot be deleted (that would silently allow
// signing in from anywhere); switch it off instead, or take it off those shifts / employees first.
r.delete('/locations/:id', requireRole('admin'), async (req, res, next) => {
  const lid = id(req.params.id);
  const used = await db.get(`SELECT
      (SELECT count(*) FROM shift_locations WHERE location_id = ?)::int AS shifts,
      (SELECT count(*) FROM user_locations WHERE location_id = ?)::int AS employees,
      (SELECT count(*) FROM schedules WHERE location_id = ? AND date >= to_char(CURRENT_DATE, 'YYYY-MM-DD'))::int AS days`, lid, lid, lid);
  if (used.shifts || used.employees || used.days) {
    throw bad('location_in_use', 'This location is still used by shifts or employees. Switch it off instead, or remove it from them first.', used);
  }
  next();
});
crud('locations', 'locations', z.object({
  name: z.string().trim().min(2).max(120), address: z.string().trim().max(300).nullable().optional(),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  radius_m: z.number().int().min(20).max(5000), active: z.union([z.literal(0), z.literal(1)]).optional(),
}), 'admin', ['name', 'address', 'lat', 'lng', 'radius_m', 'active']);

// ----- Shifts -----
// A shift can be valid at several locations: signing in inside ANY of them counts.
r.get('/shifts', async (_req, res) => res.json({ items: (await db.all(`SELECT s.*,
      COALESCE((SELECT json_agg(sl.location_id ORDER BY l.name) FROM shift_locations sl JOIN locations l ON l.id = sl.location_id WHERE sl.shift_id = s.id), '[]') AS location_ids,
      (SELECT string_agg(l.name, '، ' ORDER BY l.name) FROM shift_locations sl JOIN locations l ON l.id = sl.location_id WHERE sl.shift_id = s.id) AS location
    FROM shifts s ORDER BY s.active DESC, s.start_time`)) }));
const shiftSchema = z.object({
  name: z.string().trim().min(2).max(120), start_time: time, end_time: time,
  grace_minutes: z.number().int().min(0).max(240).optional(), open_before_minutes: z.number().int().min(0).max(240).optional(),
  break_minutes: z.number().int().min(0).max(480).optional(), location_ids: z.array(z.number().int().positive()).min(1, 'Choose at least one work place').max(50).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), active: z.union([z.literal(0), z.literal(1)]).optional(),
});
const SHIFT_COLS = ['name', 'start_time', 'end_time', 'grace_minutes', 'open_before_minutes', 'break_minutes', 'color', 'active'];
async function setShiftLocations(shiftId, ids) {
  const list = [...new Set(ids)];
  await db.run('DELETE FROM shift_locations WHERE shift_id = ?', shiftId);
  for (const lid of list) await db.run('INSERT INTO shift_locations(shift_id, location_id) VALUES (?,?)', shiftId, lid);
  await db.run('UPDATE shifts SET location_id = ? WHERE id = ?', list[0] ?? null, shiftId);
}
r.post('/shifts', requireRole('admin'), validate(shiftSchema.extend({ location_ids: z.array(z.number().int().positive()).min(1, 'Choose at least one work place').max(50) })), async (req, res) => {
  const c = SHIFT_COLS.filter(k => req.body[k] !== undefined);
  const nid = await db.tx(async () => {
    const sid = await db.insert(`INSERT INTO shifts(${c.join(',')}) VALUES (${c.map(() => '?').join(',')})`, ...c.map(k => req.body[k]));
    await setShiftLocations(sid, req.body.location_ids || []);
    return sid;
  });
  await audit(req, 'shifts.create', 'shifts', nid, { location_ids: req.body.location_ids || [] });
  res.status(201).json({ ok: true, id: nid });
});
r.patch('/shifts/:id', requireRole('admin'), validate(shiftSchema.partial()), async (req, res) => {
  const sid = id(req.params.id);
  if (!await db.get('SELECT 1 FROM shifts WHERE id = ?', sid)) throw notFound();
  const c = SHIFT_COLS.filter(k => req.body[k] !== undefined);
  await db.tx(async () => {
    if (c.length) await db.run(`UPDATE shifts SET ${c.map(k => `${k} = ?`).join(',')} WHERE id = ?`, ...c.map(k => req.body[k]), sid);
    if (req.body.location_ids) await setShiftLocations(sid, req.body.location_ids);
  });
  await audit(req, 'shifts.update', 'shifts', sid, { fields: c, location_ids: req.body.location_ids });
  res.json({ ok: true });
});
r.delete('/shifts/:id', requireRole('admin'), async (req, res) => {
  const ch = (await db.run('DELETE FROM shifts WHERE id = ?', id(req.params.id))).changes;
  if (!ch) throw notFound();
  await audit(req, 'shifts.delete', 'shifts', req.params.id);
  res.json({ ok: true });
});

// ----- Schedules (roster) -----
r.get('/schedules', validate(z.object({ from: date, to: date, department_id: z.coerce.number().int().positive().optional() }), 'query'), async (req, res) => {
  if (T.dateRange(req.q.from, req.q.to).length > 62) throw bad('range', 'Range too long (max 62 days)');
  const f = teamFilter(req.user, 'u');
  const p = [req.q.from, req.q.to, ...f.params];
  let extra = '';
  if (req.q.department_id) { extra = ' AND u.department_id = ?'; p.push(req.q.department_id); }
  const items = await db.all(`SELECT sc.id, sc.user_id, sc.date, sc.shift_id, sc.location_id, s.name AS shift, s.start_time, s.end_time, s.color,
      a.status AS att_status
    FROM schedules sc JOIN users u ON u.id = sc.user_id JOIN shifts s ON s.id = sc.shift_id
    LEFT JOIN attendance a ON a.schedule_id = sc.id
    WHERE sc.date BETWEEN ? AND ? AND ${f.sql}${extra} ORDER BY sc.date, s.start_time`, ...p);
  res.json({ items });
});

r.post('/schedules/bulk', requirePerm('schedules.manage'), validate(z.object({
  user_ids: z.array(z.number().int().positive()).min(1).max(1000),
  shift_id: z.number().int().positive(),
  from: date, to: date,
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  location_id: z.number().int().positive().nullable().optional(),
  replace: z.boolean().optional(),
})), async (req, res) => {
  const b = req.body;
  if (b.to < b.from) throw bad('range', 'End date is before start date');
  const days = T.dateRange(b.from, b.to).filter(d => b.weekdays.includes(T.weekday(d)));
  if (days.length > 120) throw bad('range', 'Range too long (max 120 days)');
  if (!await db.get('SELECT 1 FROM shifts WHERE id = ? AND active = 1', b.shift_id)) throw bad('invalid_shift', 'Shift not found');
  if (!isHrUp(req.user)) {
    const f = teamFilter(req.user, 'u');
    for (const uid of b.user_ids) if (!await db.get(`SELECT 1 FROM users u WHERE u.id = ? AND ${f.sql}`, uid, ...f.params)) throw forbidden();
  }
  let created = 0, replaced = 0;
  await db.tx(async () => {
        // "replace" removes other shifts that day that have no attendance yet.
        for (const uid of b.user_ids) for (const d of days) {
      if (b.replace) replaced += (await db.run(`DELETE FROM schedules WHERE user_id = ? AND date = ? AND shift_id != ?
      AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.schedule_id = schedules.id)`, uid, d, b.shift_id)).changes;
      created += (await db.run('INSERT INTO schedules(user_id, shift_id, date, location_id) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', uid, b.shift_id, d, b.location_id ?? null)).changes;
    }
  });
  await audit(req, 'schedule.bulk', 'schedule', null, { users: b.user_ids.length, days: days.length, created, replaced });
  res.json({ ok: true, created, replaced });
});

r.post('/schedules/delete', requirePerm('schedules.manage'), validate(z.object({ ids: z.array(z.number().int().positive()).min(1).max(2000) })), async (req, res) => {
  const f = teamFilter(req.user, 'u');
  let n = 0;
  await db.tx(async () => {
    for (const sid of req.body.ids) {
      n += (await db.run(`DELETE FROM schedules WHERE id = ? AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.schedule_id = schedules.id)
        AND user_id IN (SELECT u.id FROM users u WHERE ${f.sql})`, sid, ...f.params)).changes;
    }
  });
  await audit(req, 'schedule.delete', 'schedule', null, { n });
  res.json({ ok: true, deleted: n });
});

// ----- Holidays -----
r.get('/holidays', async (_req, res) => res.json({ items: await db.all('SELECT * FROM holidays ORDER BY date DESC') }));
crud('holidays', 'holidays', z.object({ date, name: z.string().trim().min(2).max(120) }), 'admin', ['date', 'name']);

// ----- Leave types -----
r.get('/leave-types', async (_req, res) => res.json({ items: await db.all('SELECT * FROM leave_types ORDER BY id') }));
crud('leave-types', 'leave_types', z.object({
  code: z.string().regex(/^[a-z_]{2,30}$/), name: z.string().trim().min(2).max(80), name_ar: z.string().trim().max(80).nullable().optional(),
  unit: z.enum(['day', 'count']), period: z.enum(['year', 'month']), quota: z.number().min(0).max(366),
  paid: z.union([z.literal(0), z.literal(1)]), active: z.union([z.literal(0), z.literal(1)]).optional(),
}), 'admin', ['code', 'name', 'name_ar', 'unit', 'period', 'quota', 'paid', 'active']);

module.exports = r;
