'use strict';
const express = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const db = require('../db');
const config = require('../config');
const settings = require('../lib/settings');
const { verifyPassword, hashPassword, passwordProblem } = require('../lib/security');
const { createSession, clearSession, requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { HttpError, bad } = require('../lib/errors');
const { audit } = require('../lib/audit');

const r = express.Router();

const { PgStore } = require('../lib/ratestore');
const loginLimiter = rateLimit({
  store: new PgStore('login'),
  windowMs: 15 * 60e3, limit: config.isTest ? 1000 : 20, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Too many sign-in attempts. Try again later.' },
});

r.post('/login', loginLimiter, validate(z.object({
  email: z.string().trim().min(3).max(200),
  password: z.string().min(1).max(200),
})), async (req, res) => {
  const { email, password } = req.body;
  const sec = settings.get().security;
  const u = await db.get('SELECT * FROM users WHERE email = lower(?) OR emp_code = ?', email, email);
  const ok = verifyPassword(password, u?.password_hash); // always runs, even for unknown users
  const fail = () => { throw new HttpError(401, 'invalid_credentials', 'Wrong email or password'); };
  if (!u) fail();
  if (u.locked_until && new Date(u.locked_until) > new Date()) {
    throw new HttpError(423, 'locked', 'Account temporarily locked after failed attempts. Try again later.');
  }
  if (!ok) {
    const n = u.failed_logins + 1;
    const lock = n >= sec.max_failed_logins ? new Date(Date.now() + sec.lockout_minutes * 60e3).toISOString() : null;
    await db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', lock ? 0 : n, lock, u.id);
    await audit({ ip: req.ip, user: { id: u.id } }, lock ? 'auth.locked' : 'auth.failed', 'user', u.id);
    fail();
  }
  if (u.status !== 'active') throw new HttpError(403, 'inactive', 'This account is disabled');
  await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?', new Date().toISOString(), u.id);
  await createSession(res, req, u.id);
  await audit({ ip: req.ip, user: { id: u.id } }, 'auth.login', 'user', u.id);
  res.json({ ok: true, must_change_password: !!u.must_change_password, role: u.role });
});

r.post('/logout', async (req, res) => {
  await clearSession(req, res);
  res.json({ ok: true });
});

r.get('/me', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  const u = await db.get(`SELECT u.id, u.emp_code, u.name, u.email, u.phone, u.role, u.title, u.avatar_color, u.must_change_password,
      u.hire_date, d.name AS department, d.name_ar AS department_ar, m.name AS manager
    FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users m ON m.id = u.manager_id WHERE u.id = ?`, req.user.id);
  const s = settings.get();
  const P = require('../lib/perms');
  u.permissions = [...P.permsOf(req.user)];
  u.is_admin = P.isAdmin(req.user);
  res.json({ user: u, company: s.company, timezone: s.timezone,
    features: { require_selfie_in: s.attendance.require_selfie_in, require_selfie_out: s.attendance.require_selfie_out } });
});

r.post('/change-password', requireAuth, validate(z.object({
  current_password: z.string().min(1).max(200),
  new_password: z.string().min(1).max(200),
})), async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(req.body.current_password, u.password_hash)) throw bad('wrong_password', 'Current password is incorrect');
  const p = passwordProblem(req.body.new_password);
  if (p) throw bad('weak_password', p);
  if (req.body.new_password === req.body.current_password) throw bad('same_password', 'Choose a different password');
  await db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(req.body.new_password), u.id);
  // Sign out every other session.
  await db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ? AND id != ?', u.id, req.sessionId);
  await audit(req, 'auth.password_changed', 'user', u.id);
  res.json({ ok: true });
});

module.exports = r;
