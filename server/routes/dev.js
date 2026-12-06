'use strict';
// Developer console API (role: developer only).
const express = require('express');
const os = require('os');
const { z } = require('zod');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const T = require('../lib/time');
const { validate } = require('../middleware/validate');
const { audit } = require('../lib/audit');
const { notFound } = require('../lib/errors');

const r = express.Router();
r.use(require('./dev-records'));
const started = Date.now();

r.get('/health', async (_req, res) => {
  const tables = await db.all(`SELECT c.relname AS name, c.reltuples::bigint AS approx_rows, pg_total_relation_size(c.oid) AS bytes, c.relrowsecurity AS rls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`);
  for (const t of tables) t.rows = (await db.get(`SELECT COUNT(*) n FROM "${t.name.replace(/"/g, '')}"`)).n;
  const info = await db.get("SELECT version() AS v, pg_database_size(current_database()) AS size, current_setting('server_version') AS sv");
  const files = await db.get('SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM files');
  const mem = process.memoryUsage();
  res.json({
    status: 'ok', version: require('../../package.json').version, node: process.version, env: config.isProd ? 'production' : 'development',
    platform: config.isVercel ? 'Vercel' : 'Node server', uptime_s: Math.round((Date.now() - started) / 1000), pid: process.pid,
    memory: { rss: mem.rss, heap_used: mem.heapUsed, heap_total: mem.heapTotal },
    system: { load: os.loadavg(), cpus: os.cpus().length, free_mem: os.freemem(), total_mem: os.totalmem(), platform: `${os.platform()} ${os.release()}` },
    db: { size: info.size, version: info.sv, all_rls: tables.every(t => t.rls), storage: config.supabaseUrl ? 'Supabase Storage' : 'Local disk' },
    files: { count: files.n, bytes: files.bytes },
    timezone: settings.get().timezone, server_time: new Date().toISOString(), local_time: `${T.localDate(settings.get().timezone)} ${T.localTime(settings.get().timezone)}`,
    tables,
    errors_24h: (await db.get('SELECT COUNT(*) n FROM error_logs WHERE created_at > ?', new Date(Date.now() - 864e5).toISOString())).n,
    active_sessions: (await db.get("SELECT COUNT(*) n FROM sessions WHERE revoked = 0 AND expires_at > ?", T.nowIso())).n,
  });
});

r.get('/errors', async (_req, res) => res.json({ items: await db.all('SELECT e.*, u.name AS user FROM error_logs e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.id DESC LIMIT 200') }));
r.delete('/errors', async (req, res) => { const n = (await db.run('DELETE FROM error_logs')).changes; await audit(req, 'dev.errors_cleared', 'error_logs', null, { n }); res.json({ ok: true, n }); });

r.get('/audit', validate(z.object({ q: z.string().max(80).optional(), before: z.coerce.number().int().positive().optional() }), 'query'), async (req, res) => {
  const p = []; const where = ['1=1'];
  if (req.q.q) { const q = `%${req.q.q.replace(/[%_]/g, '')}%`; where.push('(l.action ILIKE ? OR l.entity ILIKE ? OR u.name ILIKE ? OR l.ip ILIKE ?)'); p.push(q, q, q, q); }
  if (req.q.before) { where.push('l.id < ?'); p.push(req.q.before); }
  res.json({ items: await db.all(`SELECT l.*, u.name AS actor FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT 300`, ...p) });
});

r.get('/sessions', async (_req, res) => res.json({ items: await db.all(`SELECT s.id, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, u.name, u.role, u.email
  FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.revoked = 0 AND s.expires_at > ? ORDER BY s.last_seen_at DESC LIMIT 500`, T.nowIso()) }));
r.post('/sessions/:id/revoke', async (req, res) => {
  const ch = (await db.run('UPDATE sessions SET revoked = 1 WHERE id = ?', Number(req.params.id) || 0)).changes;
  if (!ch) throw notFound();
  await audit(req, 'dev.session_revoked', 'session', req.params.id);
  res.json({ ok: true });
});
r.post('/sessions/revoke-all', async (req, res) => {
  const n = (await db.run('UPDATE sessions SET revoked = 1 WHERE id != ?', req.sessionId)).changes;
  await audit(req, 'dev.sessions_revoked_all', 'session', null, { n });
  res.json({ ok: true, n });
});

r.get('/jobs', async (_req, res) => res.json({ jobs: jobs.JOBS, runs: await db.all('SELECT * FROM job_runs ORDER BY id DESC LIMIT 100') }));
r.post('/jobs/:name/run', async (req, res) => {
  if (!jobs.JOBS.includes(req.params.name)) throw notFound('Unknown job');
  const result = await jobs.run(req.params.name);
  await audit(req, 'dev.job_run', 'job', req.params.name, { result });
  res.json({ ok: true, result });
});

r.get('/settings', (_req, res) => res.json({ value: settings.get(), defaults: settings.DEFAULTS }));
r.post('/settings/reset/:key', async (req, res) => {
  if (!(req.params.key in settings.DEFAULTS)) throw notFound();
  await db.run('DELETE FROM settings WHERE key = ?', req.params.key);
  await settings.reload();
  await audit(req, 'dev.settings_reset', 'settings', req.params.key);
  res.json({ ok: true });
});

/**
 * Data export (JSON, every table). Supabase already takes automatic daily backups;
 * this is an extra copy you control. Secret columns (*_hash) are never exported.
 * Served in pages (Vercel caps a response at 4.5 MB); the browser joins them into one file.
 */
const EXPORT_SKIP = ['rate_limits', 'checkin_challenges', 'sessions'];
const exportTables = async () => (await db.all('SELECT tablename FROM pg_tables WHERE schemaname = \'public\' ORDER BY tablename'))
  .map(t => t.tablename).filter(t => !EXPORT_SKIP.includes(t));
r.get('/export', async (req, res) => {
  const tables = await exportTables();
  await audit(req, 'dev.export', 'database', null, { tables: tables.length });
  res.json({ exported_at: new Date().toISOString(), version: require('../../package.json').version, tables });
});
r.get('/export/:table', validate(z.object({ offset: z.coerce.number().int().min(0).default(0) }), 'query'), async (req, res) => {
  if (!(await exportTables()).includes(req.params.table)) throw notFound();
  const PAGE = 2000;
  const rows = await db.all(`SELECT * FROM "${req.params.table}" ORDER BY 1 LIMIT ${PAGE + 1} OFFSET ?`, req.q.offset);
  for (const row of rows) for (const k of Object.keys(row)) if (/_hash$/i.test(k)) delete row[k];
  res.json({ rows: rows.slice(0, PAGE), next: rows.length > PAGE ? req.q.offset + PAGE : null });
});

r.post('/maintenance/vacuum', async (req, res) => {
  await db.exec('ANALYZE');
  await audit(req, 'dev.analyze', 'database');
  res.json({ ok: true });
});

/** Read-only SQL console: runs inside a READ ONLY transaction with a 5 s timeout, then rolled back. */
r.post('/sql', validate(z.object({ sql: z.string().trim().min(6).max(5000) })), async (req, res) => {
  const { bad } = require('../lib/errors');
  if (/password_hash|token_hash|nonce_hash|device_hash/i.test(req.body.sql)) throw bad('sensitive', 'Secret columns cannot be queried');
  if (!/^\s*(select|with|explain)\b/i.test(req.body.sql) || /;\s*\S/.test(req.body.sql)) throw bad('read_only', 'Only read-only SELECT statements are allowed');
  // Functions that change the session role or run SQL from a string would escape the restricted role.
  if (/set_config|_to_xml|ts_stat|dblink|pg_read|lo_|u&/i.test(req.body.sql)) throw bad('forbidden_function', 'This function is not allowed in the console');
  const t0 = process.hrtime.bigint();
  let result;
  try {
    result = await db.readOnly((c) => c.query(req.body.sql.replace(/;\s*$/, '')));
  } catch (e) { throw bad('sql_error', e.message); }
  const rows = result.rows.slice(0, 500);
  for (const row of rows) for (const k of Object.keys(row)) if (/_hash$/i.test(k)) row[k] = '[redacted]';
  await audit(req, 'dev.sql', 'database', null, { sql: req.body.sql.slice(0, 500) });
  res.json({ rows, columns: result.fields.map(f => f.name), truncated: result.rows.length > 500, ms: Number(process.hrtime.bigint() - t0) / 1e6 });
});

r.get('/routes', (_req, res) => res.json({ items: API_DOC }));

const API_DOC = [
  ['POST', '/api/auth/login', 'public', 'Sign in (email or employee code)'], ['POST', '/api/auth/logout', 'any', 'Sign out'],
  ['GET', '/api/auth/me', 'any', 'Current user + company settings'], ['POST', '/api/auth/change-password', 'auth', 'Change password'],
  ['GET', '/api/me/schedule?date=', 'employee', 'Week strip and shifts of a day'], ['GET', '/api/me/dashboard?month=', 'employee', 'Balances & monthly stats'],
  ['GET', '/api/me/history|penalties|breaks?month=', 'employee', 'Personal records'], ['GET', '/api/me/assignments|directory|payslips|notifications|devices|sessions', 'employee', 'Personal data'],
  ['GET', '/api/attendance/today', 'employee', 'Actionable shifts'], ['POST', '/api/attendance/challenge', 'employee', 'One-time nonce (3 min)'],
  ['POST', '/api/attendance/check-in|check-out', 'employee', 'GPS (any allowed location) + selfie + nonce + device id'], ['POST', '/api/attendance/break/start|end', 'employee', 'Breaks'],
  ['GET/POST', '/api/requests', 'employee', 'List / create requests'], ['POST', '/api/requests/:id/cancel', 'employee', 'Cancel pending request'],
  ['GET', '/api/files/:id', 'owner/manager/hr', 'Selfies & attachments (authorised)'],
  ['GET', '/api/admin/overview', 'manager', 'Live dashboard'], ['GET', '/api/admin/attendance', 'manager', 'Attendance log'],
  ['PATCH', '/api/admin/attendance/:id', 'hr', 'Edit attendance'], ['*', '/api/admin/employees', 'manager/hr', 'Employees, devices, sessions, balances'],
  ['*', '/api/admin/departments|locations|shifts|holidays|leave-types', 'hr/admin', 'Organisation setup'],
  ['GET/POST', '/api/admin/schedules', 'manager', 'Rosters (bulk assign/delete)'], ['*', '/api/admin/requests', 'manager', 'Approvals'],
  ['*', '/api/admin/penalties', 'manager/hr', 'Penalties'], ['*', '/api/admin/payroll', 'hr/admin', 'Payroll runs'],
  ['*', '/api/admin/assignments', 'manager', 'Tasks'], ['POST', '/api/admin/broadcast', 'hr', 'Notify everyone'],
  ['GET/PUT', '/api/admin/settings', 'admin', 'System settings'], ['GET', '/api/admin/reports/attendance.csv', 'manager', 'CSV export'],
  ['*', '/api/dev/*', 'developer', 'Health, logs, sessions, jobs, backups, SQL console'],
].map(([method, path, role, desc]) => ({ method, path, role, desc }));

module.exports = r;
