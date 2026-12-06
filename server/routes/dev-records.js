'use strict';
// Developer console: the single system-administrator account, and deleting any record.
// Every deletion needs a reason; the record (and every record removed with it) is copied to
// deleted_records first, with who deleted it. Nothing ever deletes from deleted_records.
const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const db = require('../db');
const { validate } = require('../middleware/validate');
const { audit } = require('../lib/audit');
const { bad, conflict, notFound, forbidden } = require('../lib/errors');
const { hashPassword, passwordProblem } = require('../lib/security');

const r = express.Router();
const SEP = '\u001f';
const tempPassword = () => crypto.randomBytes(8).toString('base64url') + '9x';
const reason = z.string().trim().min(5, 'Write the reason (at least 5 characters)').max(500);

// ------------------------------------------------------------------ the system administrator
const ADMIN_COLS = 'id, name, email, phone, status, must_change_password, last_login_at, failed_logins, locked_until, created_at';
const getAdmin = () => db.get(`SELECT ${ADMIN_COLS} FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`);

r.get('/admin-account', async (_req, res) => {
  const n = (await db.get("SELECT COUNT(*)::int n FROM users WHERE role = 'admin'")).n;
  res.json({ admin: await getAdmin(), count: n });
});

r.post('/admin-account', validate(z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  phone: z.string().trim().max(30).optional().nullable(),
  password: z.string().max(200).optional(),
})), async (req, res) => {
  if (await getAdmin()) throw conflict('admin_exists', 'There is already a system administrator. There can only be one.');
  const pw = req.body.password || tempPassword();
  const prob = passwordProblem(pw);
  if (prob) throw bad('weak_password', prob);
  const id = await db.insert(`INSERT INTO users(emp_code, name, email, phone, password_hash, role, title, must_change_password, base_salary, allowances)
    VALUES ('SYS-ADMIN', ?, ?, ?, ?, 'admin', 'System administrator', 1, 0, 0)`, req.body.name, req.body.email, req.body.phone ?? null, hashPassword(pw));
  await audit(req, 'dev.admin_created', 'user', id, { email: req.body.email });
  res.status(201).json({ ok: true, id, temporary_password: pw });
});

r.patch('/admin-account', validate(z.object({
  name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().toLowerCase().email().max(200).optional(),
  phone: z.string().trim().max(30).optional().nullable(),
  status: z.enum(['active', 'inactive']).optional(),
})), async (req, res) => {
  const a = await getAdmin();
  if (!a) throw notFound('There is no system administrator yet');
  const cols = Object.keys(req.body);
  if (cols.length) await db.run(`UPDATE users SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map(c => req.body[c] ?? null), a.id);
  if (req.body.status === 'inactive') await db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ?', a.id);
  await audit(req, 'dev.admin_updated', 'user', a.id, { before: Object.fromEntries(cols.map(c => [c, a[c]])), after: req.body });
  res.json({ ok: true });
});

// Forgotten password: the developer sets a new one (typed, or generated); the administrator must change it at next sign-in.
r.post('/admin-account/reset-password', validate(z.object({ password: z.string().max(200).optional() })), async (req, res) => {
  const a = await getAdmin();
  if (!a) throw notFound('There is no system administrator yet');
  const pw = req.body.password || tempPassword();
  const prob = passwordProblem(pw);
  if (prob) throw bad('weak_password', prob);
  await db.run('UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?', hashPassword(pw), a.id);
  await db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ?', a.id);
  await audit(req, 'dev.admin_password_reset', 'user', a.id);
  res.json({ ok: true, temporary_password: pw });
});

r.post('/admin-account/unlock', async (req, res) => {
  const a = await getAdmin();
  if (!a) throw notFound('There is no system administrator yet');
  await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', a.id);
  await audit(req, 'dev.admin_unlocked', 'user', a.id);
  res.json({ ok: true });
});

// ------------------------------------------------------------------ deleting any record
const PROTECTED = new Set(['deleted_records', 'schema_meta']);
const q = (ident) => '"' + String(ident).replace(/"/g, '""') + '"';
const clean = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !/_hash$/i.test(k)));

/** Tables with a one-column primary key (names come from the catalog, never from the request). */
async function tables() {
  const rows = await db.all(`SELECT c.relname AS name, a.attname AS pk FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
    WHERE i.indisprimary AND i.indnatts = 1 AND n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`);
  return rows.filter(t => !PROTECTED.has(t.name));
}
async function tableOf(name) {
  const t = (await tables()).find(x => x.name === name);
  if (!t) throw bad('invalid_table', 'This table cannot be deleted from');
  return t;
}
/** Foreign keys pointing at a table: what happens to their rows when one of its rows is deleted. */
const refsTo = (table) => db.all(`SELECT con.confdeltype AS action, ch.relname AS child, ca.attname AS child_col, pa.attname AS parent_col
    FROM pg_constraint con JOIN pg_class ch ON ch.oid = con.conrelid JOIN pg_class pt ON pt.oid = con.confrelid
    JOIN pg_namespace n ON n.oid = pt.relnamespace
    JOIN pg_attribute ca ON ca.attrelid = con.conrelid AND ca.attnum = con.conkey[1]
    JOIN pg_attribute pa ON pa.attrelid = con.confrelid AND pa.attnum = con.confkey[1]
    WHERE con.contype = 'f' AND n.nspname = 'public' AND pt.relname = ?`, table);
const rowsWhere = (table, col, values) => values.length
  ? db.all(`SELECT * FROM ${q(table)} WHERE ${q(col)}::text = ANY(string_to_array(?, ?))`, values.map(String).join(SEP), SEP) : [];

/**
 * Everything one deletion would touch: rows removed with it (cascade), rows that only lose the link
 * (set null), and rows that block it (restrict / no action).
 */
async function plan(table, row) {
  const pks = new Map((await tables()).map(t => [t.name, t.pk]));
  const keyOf = (tbl, r0) => tbl + ':' + JSON.stringify(pks.has(tbl) ? r0[pks.get(tbl)] : r0);
  const fkCache = new Map();
  const fksOf = async (tbl) => { if (!fkCache.has(tbl)) fkCache.set(tbl, await refsTo(tbl)); return fkCache.get(tbl); };

  // 1) Everything the database will delete with it (ON DELETE CASCADE, followed all the way down).
  //    This must be complete BEFORE classifying anything else: a row reached first through a
  //    SET NULL link may still be deleted through a cascade link, and then it must be archived.
  const gone = new Set([keyOf(table, row)]);
  const removed = [];
  const groups = [{ table, rows: [row] }]; // every deleted row, grouped by table
  let level = [{ table, rows: [row] }];
  for (let depth = 0; level.length; depth++) {
    if (depth > 8) throw bad('too_deep', 'Too many linked levels to delete safely');
    const next = [];
    for (const g of level) {
      for (const fk of await fksOf(g.table)) {
        if (fk.action !== 'c') continue;
        const vals = [...new Set(g.rows.map(r0 => r0[fk.parent_col]).filter(v => v != null))];
        const kids = (await rowsWhere(fk.child, fk.child_col, vals)).filter(k => !gone.has(keyOf(fk.child, k)));
        if (!kids.length) continue;
        for (const k of kids) {
          gone.add(keyOf(fk.child, k));
          removed.push({ table: fk.child, id: pks.has(fk.child) ? String(k[pks.get(fk.child)]) : '', data: clean(k) });
        }
        if (removed.length > 20000) throw bad('too_many', 'This would delete too many linked records at once');
        next.push({ table: fk.child, rows: kids });
        groups.push({ table: fk.child, rows: kids });
      }
    }
    level = next;
  }

  // 2) Rows that stay but point at something being deleted: they lose the link (SET NULL / DEFAULT),
  //    or they block the deletion (RESTRICT / NO ACTION).
  const unlinked = new Map(); const blockers = new Map();
  for (const g of groups) {
    for (const fk of await fksOf(g.table)) {
      if (fk.action === 'c') continue;
      const vals = [...new Set(g.rows.map(r0 => r0[fk.parent_col]).filter(v => v != null))];
      const kids = (await rowsWhere(fk.child, fk.child_col, vals)).filter(k => !gone.has(keyOf(fk.child, k)));
      if (!kids.length) continue;
      const bucket = (fk.action === 'n' || fk.action === 'd') ? unlinked : blockers;
      const k = fk.child + '.' + fk.child_col;
      const cur = bucket.get(k) || { table: fk.child, column: fk.child_col, count: 0, ids: [] };
      cur.count += kids.length;
      if (pks.has(fk.child)) cur.ids.push(...kids.map(x => x[pks.get(fk.child)]).slice(0, Math.max(0, 500 - cur.ids.length)));
      bucket.set(k, cur);
    }
  }
  return { removed, unlinked: [...unlinked.values()], blockers: [...blockers.values()].map(({ ids: _i, ...b }) => b) };
}
const summary = (list) => Object.entries(list.reduce((m, x) => ((m[x.table] = (m[x.table] || 0) + (x.count || 1)), m), {})).map(([table, count]) => ({ table, count }));

async function loadRow(req, lock = false) {
  const t = await tableOf(req.body.table);
  const row = await db.get(`SELECT * FROM ${q(t.name)} WHERE ${q(t.pk)}::text = ?${lock ? ' FOR UPDATE' : ''}`, String(req.body.id));
  if (!row) throw notFound('No record with this id');
  if (t.name === 'users' && row.id === req.user.id) throw forbidden('You cannot delete your own account');
  if (t.name === 'users' && row.role === 'developer' && (await db.get("SELECT COUNT(*)::int n FROM users WHERE role = 'developer' AND status = 'active'")).n <= 1) {
    throw forbidden('This is the last developer account');
  }
  return { t, row };
}

r.get('/records/tables', async (_req, res) => res.json({ items: await tables() }));

const target = { table: z.string().min(1).max(63), id: z.union([z.string().min(1).max(100), z.number()]) };
r.post('/records/preview', validate(z.object(target)), async (req, res) => {
  const { row } = await loadRow(req);
  const p = await plan(req.body.table, row);
  res.json({ row: clean(row), removed: summary(p.removed), unlinked: p.unlinked.map(({ ids: _i, ...x }) => x), blockers: p.blockers });
});

r.post('/records/delete', validate(z.object({ ...target, reason })), async (req, res) => {
  const out = await db.tx(async () => {
    const { t, row } = await loadRow(req, true);
    const p = await plan(t.name, row);
    if (p.blockers.length) throw conflict('linked_records', 'Other records still point to this one. Delete or change them first.', { blockers: p.blockers });
    const batch = crypto.randomUUID();
    const by = req.user.name;
    await db.run(`INSERT INTO deleted_records(batch, table_name, record_id, data, is_main, reason, deleted_by, deleted_by_name) VALUES (?,?,?,?,1,?,?,?)`,
      batch, t.name, String(row[t.pk]), JSON.stringify({ ...clean(row), _unlinked: p.unlinked }), req.body.reason, req.user.id, by);
    for (const x of p.removed) {
      await db.run(`INSERT INTO deleted_records(batch, table_name, record_id, data, is_main, reason, deleted_by, deleted_by_name) VALUES (?,?,?,?,0,?,?,?)`,
        batch, x.table, x.id, JSON.stringify(x.data), req.body.reason, req.user.id, by);
    }
    await db.run(`DELETE FROM ${q(t.name)} WHERE ${q(t.pk)}::text = ?`, String(row[t.pk]));
    return { batch, removed: p.removed.length, table: t.name, id: String(row[t.pk]) };
  });
  await audit(req, 'dev.record_deleted', out.table, out.id, { reason: req.body.reason, batch: out.batch, linked_removed: out.removed });
  res.json({ ok: true, ...out });
});

// The archive of deletions (read-only).
r.get('/records/deleted', validate(z.object({ before: z.coerce.number().int().positive().optional() }), 'query'), async (req, res) => {
  const items = await db.all(`SELECT d.id, d.batch, d.table_name, d.record_id, d.reason, d.deleted_by_name, d.created_at,
      (SELECT COUNT(*)::int FROM deleted_records x WHERE x.batch = d.batch AND x.is_main = 0) AS linked
    FROM deleted_records d WHERE d.is_main = 1 ${req.q.before ? 'AND d.id < ?' : ''} ORDER BY d.id DESC LIMIT 100`, ...(req.q.before ? [req.q.before] : []));
  res.json({ items });
});
r.get('/records/deleted/:batch', async (req, res) => {
  const items = await db.all('SELECT id, table_name, record_id, data, is_main, reason, deleted_by_name, created_at FROM deleted_records WHERE batch = ? ORDER BY is_main DESC, id', req.params.batch);
  if (!items.length) throw notFound();
  res.json({ items });
});

module.exports = r;
