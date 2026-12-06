'use strict';
// Employees, devices, sessions, balances, departments.
const express = require('express');
const { z } = require('zod');
const crypto = require('crypto');
const db = require('../../db');
const T = require('../../lib/time');
const settings = require('../../lib/settings');
const balances = require('../../lib/balances');
const { hashPassword, passwordProblem } = require('../../lib/security');
const { requireRole, requirePerm } = require('../../middleware/auth');
const P = require('../../lib/perms');
const { validate } = require('../../middleware/validate');
const { teamFilter, assertCanManage, isHrUp } = require('../../lib/scope');
const { audit } = require('../../lib/audit');
const { notify } = require('../../lib/notify');
const { bad, forbidden, notFound } = require('../../lib/errors');

const r = express.Router();
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw notFound(); return n; };

const userFields = {
  emp_code: z.string().trim().min(1).max(30),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  phone: z.string().trim().max(30).optional().nullable(),
  // The system administrator / developer accounts are created only from the developer console.
  role: z.enum(['employee', 'manager', 'hr']),
  title: z.string().trim().max(120).optional().nullable(),
  department_id: z.number().int().positive().optional().nullable(),
  manager_id: z.number().int().positive().optional().nullable(),
  // Extra places this person may sign in from (besides their shift's locations).
  location_ids: z.array(z.number().int().positive()).max(50).optional(),
  base_salary: z.number().min(0).max(10_000_000).optional(),
  allowances: z.number().min(0).max(10_000_000).optional(),
  hire_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  avatar_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  national_id: z.string().trim().regex(/^[0-9A-Za-z-]{5,30}$/).optional().nullable(),
  bank_name: z.string().trim().max(80).optional().nullable(),
  bank_account: z.string().trim().regex(/^[0-9A-Za-z -]{5,40}$/).optional().nullable(),
  contract_type: z.enum(['permanent', 'fixed_term', 'probation', 'part_time', 'intern']).optional(),
  contract_end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  emergency_contact: z.string().trim().max(120).optional().nullable(),
  status: z.enum(['active', 'inactive']).optional(),
};

/**
 * Roles are part of the system basics: only the system administrator gives or changes a role
 * (HR may only add plain employees). The system administrator and developer accounts are not created here.
 */
function assertRoleGrant(actor, role, change = false) {
  if (!['employee', 'manager', 'hr'].includes(role)) throw forbidden('You cannot assign this role');
  if (!P.isAdmin(actor) && (change || role !== 'employee')) throw forbidden('Only the system administrator assigns roles');
}

/** A manager must be a real employee: never the system administrator or developer account. */
async function assertManager(mid) {
  if (mid == null) return;
  const m = await db.get('SELECT role FROM users WHERE id = ?', mid);
  if (!m || !P.isStaff(m)) throw bad('invalid_manager', 'Choose an employee as the manager');
}

async function setUserLocations(userId, ids) {
  const list = [...new Set(ids)];
  await db.run('DELETE FROM user_locations WHERE user_id = ?', userId);
  for (const lid of list) await db.run('INSERT INTO user_locations(user_id, location_id) VALUES (?,?)', userId, lid);
  await db.run('UPDATE users SET default_location_id = ? WHERE id = ?', list[0] ?? null, userId);
}

r.get('/employees', validate(z.object({
  q: z.string().max(80).optional(), status: z.enum(['active', 'inactive']).optional(),
  department_id: z.coerce.number().int().positive().optional(),
}), 'query'), async (req, res) => {
  const f = teamFilter(req.user, 'u');
  const where = [f.sql]; const p = [...f.params];
  if (req.q.q) { where.push('(u.name ILIKE ? OR u.email ILIKE ? OR u.emp_code ILIKE ?)'); const q = `%${req.q.q.replace(/[%_]/g, '')}%`; p.push(q, q, q); }
  if (req.q.status) { where.push('u.status = ?'); p.push(req.q.status); }
  if (req.q.department_id) { where.push('u.department_id = ?'); p.push(req.q.department_id); }
  where.push(P.staffSql('u'));
  const items = await db.all(`SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.role, u.title, u.status, u.avatar_color, u.base_salary,
      u.department_id, u.manager_id, u.default_location_id, u.hire_date, u.last_login_at, u.contract_type, u.contract_end_date, d.name AS department, m.name AS manager,
      (SELECT COUNT(*) FROM devices dv WHERE dv.user_id = u.id AND dv.status = 'pending') AS pending_devices
    FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users m ON m.id = u.manager_id
    WHERE ${where.join(' AND ')} ORDER BY u.status, u.name LIMIT 1000`, ...p);
  if (!P.can(req.user, 'employees.salary_view')) for (const it of items) delete it.base_salary;
  res.json({ items });
});

r.get('/employees/:id', async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id), { allowSelf: true });
  delete u.password_hash;
  if (!P.can(req.user, 'employees.salary_view')) for (const k of ['base_salary', 'allowances', 'national_id', 'bank_name', 'bank_account']) delete u[k]; // need-to-know
  const today = T.localDate(settings.get().timezone);
  const custom = (() => { try { return Array.isArray(JSON.parse(u.permissions)); } catch { return false; } })();
  res.json({
    user: { ...u, location_ids: (await db.all('SELECT location_id FROM user_locations WHERE user_id = ? ORDER BY location_id', u.id)).map(x => x.location_id), permissions: [...P.permsOf(u)], custom_permissions: custom, is_admin: P.isAdmin(u) },
    devices: await db.all('SELECT id, label, user_agent, status, first_seen_at, last_seen_at FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC', u.id),
    sessions: await db.all('SELECT id, ip, user_agent, created_at, last_seen_at FROM sessions WHERE user_id = ? AND revoked = 0 AND expires_at > ? ORDER BY last_seen_at DESC', u.id, T.nowIso()),
    balances: await balances.list(u.id, today),
    recent: await db.all('SELECT id, date, status, check_in_at, check_out_at, late_minutes, worked_minutes, flags FROM attendance WHERE user_id = ? ORDER BY date DESC LIMIT 14', u.id),
  });
});

r.post('/employees', requirePerm('employees.add'), validate(z.object({ ...userFields, password: z.string().max(200).optional() })), async (req, res) => {
  const b = req.body;
  assertRoleGrant(req.user, b.role);
  let pw = b.password;
  const generated = !pw;
  if (generated) pw = crypto.randomBytes(8).toString('base64url') + '9x';
  // Pay is one of the basics: only the system administrator sets it (HR adds the person, the admin sets the salary).
  if (!P.isAdmin(req.user) && (b.base_salary > 0 || b.allowances > 0)) throw forbidden('Only the system administrator sets salaries');
  const prob = passwordProblem(pw);
  if (prob) throw bad('weak_password', prob);
  await assertManager(b.manager_id);
  // One transaction: a bad location id must not leave a half-created account behind.
  const newId = await db.tx(async () => {
    const nid = await db.insert(`INSERT INTO users(emp_code, name, email, phone, role, title, department_id, manager_id, default_location_id,
      base_salary, allowances, hire_date, avatar_color, status, password_hash, must_change_password,
      national_id, bank_name, bank_account, contract_type, contract_end_date, emergency_contact)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)`, b.emp_code, b.name, b.email, b.phone ?? null, b.role, b.title ?? null, b.department_id ?? null, b.manager_id ?? null, b.location_ids?.[0] ?? null, b.base_salary ?? 0, b.allowances ?? 0, b.hire_date ?? null, b.avatar_color ?? randomColor(), b.status ?? 'active', hashPassword(pw), b.national_id ?? null, b.bank_name ?? null, b.bank_account ?? null, b.contract_type ?? 'permanent', b.contract_end_date ?? null, b.emergency_contact ?? null);
    await setUserLocations(nid, b.location_ids || []);
    for (const f of ['base_salary', 'allowances']) if (b[f]) await db.run('INSERT INTO salary_changes(user_id, field, old_value, new_value, reason, changed_by) VALUES (?,?,?,?,?,?)', nid, f, null, b[f], 'Starting pay', req.user.id);
    return nid;
  });
  await audit(req, 'employee.create', 'user', newId, { role: b.role, base_salary: b.base_salary ?? 0, allowances: b.allowances ?? 0 });
  res.status(201).json({ ok: true, id: newId, temporary_password: pw });
});

r.patch('/employees/:id', requirePerm('employees.edit'), validate(z.object({ ...userFields, pay_reason: z.string().trim().max(300).optional() }).partial()), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id), { allowSelf: true });
  const { pay_reason: payReason, location_ids: locationIds, ...b } = req.body;
  if (b.role && b.role !== u.role) assertRoleGrant(req.user, b.role, true);
  if (b.manager_id === u.id) throw bad('invalid_manager', 'An employee cannot manage themselves');
  await assertManager(b.manager_id);
  // Only real changes count (the edit form sends every field, changed or not).
  const payChanges = ['base_salary', 'allowances'].filter(f => b[f] !== undefined && Number(b[f]) !== Number(u[f]));
  if (u.id === req.user.id && ((b.role && b.role !== u.role) || (b.status && b.status !== u.status) || payChanges.length)) {
    throw forbidden('You cannot change your own role, status or pay');
  }
  if (payChanges.length && !P.isAdmin(req.user)) throw forbidden('Only the system administrator changes salaries');
  // Money trail: a pay change must say why; it is kept in the salary history and the employee is told.
  if (payChanges.length && !(payReason?.length >= 3)) throw bad('reason_required', 'Write the reason for the salary change');
  for (const f of ['base_salary', 'allowances']) if (!payChanges.includes(f)) delete b[f];
  const cols = Object.keys(b);
  if (!cols.length && !locationIds) return res.json({ ok: true });
  await db.tx(async () => {
    if (cols.length) await db.run(`UPDATE users SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map(c => b[c] ?? null), u.id);
    if (locationIds) await setUserLocations(u.id, locationIds);
    // A new role starts from that role's ready-made permissions; the admin can then adjust them.
    if (b.role && b.role !== u.role) await db.run('UPDATE users SET permissions = NULL WHERE id = ?', u.id);
    for (const f of payChanges) {
      await db.run('INSERT INTO salary_changes(user_id, field, old_value, new_value, reason, changed_by) VALUES (?,?,?,?,?,?)', u.id, f, u[f], b[f], payReason, req.user.id);
    }
  });
  if (payChanges.length) await notify(u.id, 'Your salary was updated', payReason, '/app/#/payroll');
  if (b.status === 'inactive') await db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ?', u.id);
  const before = Object.fromEntries(cols.map(c => [c, u[c]]));
  await audit(req, 'employee.update', 'user', u.id, { fields: locationIds ? [...cols, 'location_ids'] : cols, before, after: { ...b, ...(locationIds ? { location_ids: locationIds } : {}) }, ...(payChanges.length ? { pay_reason: payReason } : {}) });
  res.json({ ok: true });
});

// Forgotten password: the manager types a new one (or lets the system generate it); the person must change it at next sign-in.
r.post('/employees/:id/reset-password', requirePerm('employees.security'), validate(z.object({ password: z.string().max(200).optional() })), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id), { allowSelf: true });
  const pw = req.body.password || crypto.randomBytes(8).toString('base64url') + '9x';
  const prob = passwordProblem(pw);
  if (prob) throw bad('weak_password', prob);
  await db.run('UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?', hashPassword(pw), u.id);
  await db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ?', u.id);
  await audit(req, 'employee.reset_password', 'user', u.id);
  res.json({ ok: true, temporary_password: pw });
});

r.post('/employees/:id/unlock', requirePerm('employees.security'), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id), { allowSelf: true });
  await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', u.id);
  await audit(req, 'employee.unlock', 'user', u.id);
  res.json({ ok: true });
});

r.post('/employees/:id/revoke-sessions', requirePerm('employees.security'), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id), { allowSelf: true });
  const n = (await db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ?', u.id)).changes;
  await audit(req, 'employee.revoke_sessions', 'user', u.id, { n });
  res.json({ ok: true, revoked: n });
});

r.post('/employees/:id/devices/:did', requirePerm('employees.security'), validate(z.object({ status: z.enum(['approved', 'blocked', 'pending', 'deleted']) })), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id));
  const did = id(req.params.did);
  const ch = req.body.status === 'deleted'
    ? (await db.run('DELETE FROM devices WHERE id = ? AND user_id = ?', did, u.id)).changes
    : (await db.run('UPDATE devices SET status = ? WHERE id = ? AND user_id = ?', req.body.status, did, u.id)).changes;
  if (!ch) throw notFound('Device not found');
  if (req.body.status === 'approved') await notify(u.id, 'Your device was approved', 'You can now sign in from this phone.');
  await audit(req, 'device.' + req.body.status, 'device', did, { user_id: u.id });
  res.json({ ok: true });
});

r.put('/employees/:id/balances', requireRole('admin'), validate(z.object({
  leave_type_id: z.number().int().positive(), period_key: z.string().regex(/^\d{4}(-\d{2})?$/),
  entitled: z.number().min(0).max(366), used: z.number().min(0).max(366), reason: z.string().trim().min(3, 'Write the reason').max(300),
})), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id));
  const b = req.body;
  const before = await db.get('SELECT entitled, used FROM leave_balances WHERE user_id = ? AND leave_type_id = ? AND period_key = ?', u.id, b.leave_type_id, b.period_key);
  await db.run(`INSERT INTO leave_balances(user_id, leave_type_id, period_key, entitled, used) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id, leave_type_id, period_key) DO UPDATE SET entitled = excluded.entitled, used = excluded.used`, u.id, b.leave_type_id, b.period_key, b.entitled, b.used);
  await audit(req, 'balance.set', 'user', u.id, { ...b, before });
  await notify(u.id, 'Your leave balance was updated', b.reason, '/app/#/dashboard');
  res.json({ ok: true });
});

/** Money trail of one employee (HR+): salary history, and every action anyone took on them (who, what, why, when). */
r.get('/employees/:id/activity', requirePerm('employees.salary_view', 'audit.view'), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id), { allowSelf: true });
  res.json({
    salary: await db.all(`SELECT s.*, c.name AS changed_by_name FROM salary_changes s LEFT JOIN users c ON c.id = s.changed_by
      WHERE s.user_id = ? ORDER BY s.id DESC LIMIT 200`, u.id),
    actions: await db.all(`SELECT l.id, l.action, l.entity, l.entity_id, l.meta, l.created_at, a.name AS actor FROM audit_logs l
      LEFT JOIN users a ON a.id = l.actor_id WHERE l.target_user_id = ? ORDER BY l.id DESC LIMIT 300`, u.id),
  });
});

// ----- Permissions (system administrator only) -----
/** The full list of permissions and each role's ready-made defaults, for the permissions screen. */
r.get('/permissions', (_req, res) => res.json({
  items: P.PERMISSIONS.map(([key, group, en, ar]) => ({ key, group, en, ar })), role_defaults: P.ROLE_DEFAULTS,
}));
/** Set exactly what this employee may do. `null` = go back to the role's defaults. */
r.put('/employees/:id/permissions', requireRole('admin'), validate(z.object({
  permissions: z.array(z.enum(P.KEYS)).max(P.KEYS.length).nullable(),
  reason: z.string().trim().min(3, 'Write the reason').max(300),
})), async (req, res) => {
  const u = await assertCanManage(req.user, id(req.params.id));
  if (P.isAdmin(u)) throw bad('always_all', 'The system administrator always has every permission');
  const before = [...P.permsOf(u)];
  const list = req.body.permissions ? [...new Set(req.body.permissions)] : null;
  await db.run('UPDATE users SET permissions = ? WHERE id = ?', list ? JSON.stringify(list) : null, u.id);
  const after = [...P.permsOf({ ...u, permissions: list ? JSON.stringify(list) : null })];
  await audit(req, 'employee.permissions', 'user', u.id, { before, after, custom: !!list, reason: req.body.reason });
  await notify(u.id, 'Your permissions were updated', req.body.reason);
  res.json({ ok: true, permissions: after });
});

// ----- Departments -----
r.get('/departments', async (_req, res) => {
  res.json({ items: await db.all(`SELECT d.*, m.name AS manager, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.status='active' AND u.role NOT IN ('admin','developer')) AS headcount
    FROM departments d LEFT JOIN users m ON m.id = d.manager_id ORDER BY d.name`) });
});
const deptSchema = z.object({ name: z.string().trim().min(2).max(120), name_ar: z.string().trim().max(120).optional().nullable(), manager_id: z.number().int().positive().optional().nullable() });
r.post('/departments', requireRole('admin'), validate(deptSchema), async (req, res) => {
  await assertManager(req.body.manager_id);
  const nid = await db.insert('INSERT INTO departments(name, name_ar, manager_id) VALUES (?,?,?)', req.body.name, req.body.name_ar ?? null, req.body.manager_id ?? null);
  await audit(req, 'department.create', 'department', nid);
  res.status(201).json({ ok: true, id: nid });
});
r.patch('/departments/:id', requireRole('admin'), validate(deptSchema.partial()), async (req, res) => {
  await assertManager(req.body.manager_id);
  const cols = Object.keys(req.body);
  if (cols.length) await db.run(`UPDATE departments SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map(c => req.body[c] ?? null), id(req.params.id));
  await audit(req, 'department.update', 'department', req.params.id);
  res.json({ ok: true });
});
r.delete('/departments/:id', requireRole('admin'), async (req, res) => {
  await db.run('DELETE FROM departments WHERE id = ?', id(req.params.id));
  await audit(req, 'department.delete', 'department', req.params.id);
  res.json({ ok: true });
});

function randomColor() {
  const c = ['#8e44ad', '#0a95ff', '#16a085', '#e67e22', '#c0392b', '#2c3e50', '#d35400', '#27ae60', '#e84393', '#6c5ce7'];
  return c[crypto.randomInt(c.length)];
}

module.exports = r;
