'use strict';
// Developer console API (role: developer only).
const express = require('express');
const fs = require('fs');
const path = require('path');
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
const started = Date.now();

r.get('/health', (_req, res) => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    .map(t => ({ name: t.name, rows: db.prepare(`SELECT COUNT(*) n FROM "${t.name.replace(/"/g, '')}"`).get().n }));
  const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
  let uploads = 0;
  const walk = (d) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else uploads += size(p); } } catch { /* empty */ } };
  walk(config.uploadDir);
  const mem = process.memoryUsage();
  res.json({
    status: 'ok', version: require('../../package.json').version, node: process.version, env: config.isProd ? 'production' : 'development',
    uptime_s: Math.round((Date.now() - started) / 1000), pid: process.pid,
    memory: { rss: mem.rss, heap_used: mem.heapUsed, heap_total: mem.heapTotal },
    system: { load: os.loadavg(), cpus: os.cpus().length, free_mem: os.freemem(), total_mem: os.totalmem(), platform: `${os.platform()} ${os.release()}` },
    db: { file_size: size(config.dbFile), wal_size: size(config.dbFile + '-wal'), sqlite: db.prepare('select sqlite_version() v').get().v,
      integrity: db.pragma('quick_check', { simple: true }), journal: db.pragma('journal_mode', { simple: true }) },
    uploads_bytes: uploads, timezone: settings.get().timezone, server_time: new Date().toISOString(), local_time: `${T.localDate(settings.get().timezone)} ${T.localTime(settings.get().timezone)}`,
    tables,
    errors_24h: db.prepare("SELECT COUNT(*) n FROM error_logs WHERE created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')").get().n,
    active_sessions: db.prepare("SELECT COUNT(*) n FROM sessions WHERE revoked = 0 AND expires_at > ?").get(T.nowIso()).n,
  });
});

r.get('/errors', (_req, res) => res.json({ items: db.prepare('SELECT e.*, u.name AS user FROM error_logs e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.id DESC LIMIT 200').all() }));
r.delete('/errors', (req, res) => { const n = db.prepare('DELETE FROM error_logs').run().changes; audit(req, 'dev.errors_cleared', 'error_logs', null, { n }); res.json({ ok: true, n }); });

r.get('/audit', validate(z.object({ q: z.string().max(80).optional(), before: z.coerce.number().int().positive().optional() }), 'query'), (req, res) => {
  const p = []; const where = ['1=1'];
  if (req.q.q) { const q = `%${req.q.q.replace(/[%_]/g, '')}%`; where.push('(l.action LIKE ? OR l.entity LIKE ? OR u.name LIKE ? OR l.ip LIKE ?)'); p.push(q, q, q, q); }
  if (req.q.before) { where.push('l.id < ?'); p.push(req.q.before); }
  res.json({ items: db.prepare(`SELECT l.*, u.name AS actor FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT 300`).all(...p) });
});

r.get('/sessions', (_req, res) => res.json({ items: db.prepare(`SELECT s.id, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, u.name, u.role, u.email
  FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.revoked = 0 AND s.expires_at > ? ORDER BY s.last_seen_at DESC LIMIT 500`).all(T.nowIso()) }));
r.post('/sessions/:id/revoke', (req, res) => {
  const ch = db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(Number(req.params.id) || 0).changes;
  if (!ch) throw notFound();
  audit(req, 'dev.session_revoked', 'session', req.params.id);
  res.json({ ok: true });
});
r.post('/sessions/revoke-all', (req, res) => {
  const n = db.prepare('UPDATE sessions SET revoked = 1 WHERE id != ?').run(req.sessionId).changes;
  audit(req, 'dev.sessions_revoked_all', 'session', null, { n });
  res.json({ ok: true, n });
});

r.get('/jobs', (_req, res) => res.json({ jobs: jobs.JOBS, runs: db.prepare('SELECT * FROM job_runs ORDER BY id DESC LIMIT 100').all() }));
r.post('/jobs/:name/run', (req, res) => {
  if (!jobs.JOBS.includes(req.params.name)) throw notFound('Unknown job');
  const result = jobs.run(req.params.name);
  audit(req, 'dev.job_run', 'job', req.params.name, { result });
  res.json({ ok: true, result });
});

r.get('/settings', (_req, res) => res.json({ value: settings.get(), defaults: settings.DEFAULTS }));
r.post('/settings/reset/:key', (req, res) => {
  if (!(req.params.key in settings.DEFAULTS)) throw notFound();
  db.prepare('DELETE FROM settings WHERE key = ?').run(req.params.key);
  settings.reload();
  audit(req, 'dev.settings_reset', 'settings', req.params.key);
  res.json({ ok: true });
});

/** Consistent online backup using SQLite's backup API, streamed as a download. */
r.post('/backup', async (req, res) => {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const name = `hudoor-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  const file = path.join(config.backupDir, name);
  await db.backup(file);
  audit(req, 'dev.backup', 'database', name);
  // keep the 10 newest backups
  const all = fs.readdirSync(config.backupDir).filter(f => f.endsWith('.db')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - 10))) fs.unlinkSync(path.join(config.backupDir, old));
  res.json({ ok: true, name });
});
r.get('/backups', (_req, res) => {
  fs.mkdirSync(config.backupDir, { recursive: true });
  res.json({ items: fs.readdirSync(config.backupDir).filter(f => /^hudoor-[\w-]+\.db$/.test(f)).sort().reverse()
    .map(f => ({ name: f, size: fs.statSync(path.join(config.backupDir, f)).size })) });
});
r.get('/backups/:name', (req, res) => {
  if (!/^hudoor-[\w-]+\.db$/.test(req.params.name)) throw notFound();
  const f = path.join(config.backupDir, req.params.name);
  if (!fs.existsSync(f)) throw notFound();
  audit(req, 'dev.backup_download', 'database', req.params.name);
  res.download(f);
});

r.post('/maintenance/vacuum', (req, res) => {
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.exec('VACUUM; ANALYZE;');
  audit(req, 'dev.vacuum', 'database');
  res.json({ ok: true });
});

/** Read-only SQL console: a single SELECT, run through a statement flagged readonly by SQLite itself. */
r.post('/sql', validate(z.object({ sql: z.string().trim().min(6).max(5000) })), (req, res) => {
  const stmt = db.prepare(req.body.sql);
  if (!stmt.reader || !stmt.readonly) throw require('../lib/errors').bad('read_only', 'Only read-only SELECT statements are allowed');
  if (/password_hash|token_hash|nonce_hash|device_hash/i.test(req.body.sql)) throw require('../lib/errors').bad('sensitive', 'Secret columns cannot be queried');
  const t0 = process.hrtime.bigint();
  const rows = [];
  for (const row of stmt.iterate()) {
    for (const k of Object.keys(row)) if (/_hash$/i.test(k)) row[k] = '[redacted]';
    rows.push(row); if (rows.length >= 500) break;
  }
  audit(req, 'dev.sql', 'database', null, { sql: req.body.sql.slice(0, 500) });
  res.json({ rows, columns: stmt.columns().map(c => c.name), truncated: rows.length >= 500, ms: Number(process.hrtime.bigint() - t0) / 1e6 });
});

r.get('/routes', (_req, res) => res.json({ items: API_DOC }));

const API_DOC = [
  ['POST', '/api/auth/login', 'public', 'Sign in (email or employee code)'], ['POST', '/api/auth/logout', 'any', 'Sign out'],
  ['GET', '/api/auth/me', 'any', 'Current user + company settings'], ['POST', '/api/auth/change-password', 'auth', 'Change password'],
  ['GET', '/api/me/schedule?date=', 'employee', 'Week strip and shifts of a day'], ['GET', '/api/me/dashboard?month=', 'employee', 'Balances & monthly stats'],
  ['GET', '/api/me/history|penalties|breaks?month=', 'employee', 'Personal records'], ['GET', '/api/me/assignments|directory|payslips|notifications|devices|sessions', 'employee', 'Personal data'],
  ['GET', '/api/attendance/today', 'employee', 'Actionable shifts'], ['POST', '/api/attendance/challenge', 'employee', 'One-time nonce (3 min)'],
  ['POST', '/api/attendance/check-in|check-out', 'employee', 'GPS + selfie + nonce + device id'], ['POST', '/api/attendance/break/start|end', 'employee', 'Breaks'],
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
