'use strict';
const db = require('../db');
const config = require('../config');
const { sha256, randomToken } = require('../lib/security');
const { HttpError, forbidden } = require('../lib/errors');


async function createSession(res, req, userId) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + config.sessionTtlHours * 3600e3);
  await db.run('INSERT INTO sessions(user_id, token_hash, ip, user_agent, expires_at) VALUES (?,?,?,?,?)', userId, sha256(token), req.ip, String(req.get('user-agent') || '').slice(0, 300), expires.toISOString());
  res.cookie(config.sessionCookie, token, {
    httpOnly: true, secure: config.isProd, sameSite: 'strict', path: '/', expires,
  });
}

async function clearSession(req, res) {
  const token = req.cookies?.[config.sessionCookie];
  if (token) await db.run('UPDATE sessions SET revoked = 1 WHERE token_hash = ?', sha256(token));
  res.clearCookie(config.sessionCookie, { path: '/', httpOnly: true, secure: config.isProd, sameSite: 'strict' });
}

/** Loads req.user when a valid session cookie is present. */
async function loadUser(req, _res, next) {
  const token = req.cookies?.[config.sessionCookie];
  if (token && token.length < 100) {
    const row = await db.get(`
  SELECT s.id AS sid, s.expires_at, s.last_seen_at, u.id, u.emp_code, u.name, u.email, u.role, u.status, u.title,
         u.department_id, u.manager_id, u.avatar_color, u.must_change_password, u.permissions
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = ? AND s.revoked = 0`, sha256(token));
    if (row && row.status === 'active' && new Date(row.expires_at) > new Date()) {
      req.user = row;
      req.sessionId = row.sid;
      if (Date.now() - new Date(row.last_seen_at) > 60e3) await db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', new Date().toISOString(), row.sid);
    }
  }
  next();
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'unauthenticated', 'Please sign in'));
  // Users flagged to change their password may only reach the auth endpoints.
  if (req.user.must_change_password && !req.originalUrl.startsWith('/api/auth/')) {
    return next(new HttpError(403, 'password_change_required', 'You must change your password first'));
  }
  next();
}

const RANK = { employee: 1, manager: 2, hr: 3, admin: 4, developer: 5 };
/** Allow roles at or above `min`. */
const requireRole = (min) => (req, _res, next) =>
  (req.user && RANK[req.user.role] >= RANK[min]) ? next() : next(forbidden());

/** Allow users holding at least one of the given permissions (the system administrator holds them all). */
const requirePerm = (...perms) => (req, _res, next) => {
  const { permsOf } = require('../lib/perms');
  const mine = permsOf(req.user);
  return perms.some(p => mine.has(p)) ? next() : next(forbidden());
};
/** The admin panel is open to anyone with at least one permission. */
/** The employee app (attendance, requests, my pay…) is for employees only, not for the system accounts. */
const requireStaff = (req, _res, next) => {
  const { isStaff } = require('../lib/perms');
  return isStaff(req.user) ? next() : next(forbidden('This account is a system account, not an employee'));
};
const requirePanel = (req, _res, next) => {
  const { permsOf, isAdmin } = require('../lib/perms');
  return (isAdmin(req.user) || permsOf(req.user).size) ? next() : next(forbidden());
};
module.exports = { loadUser, requireAuth, requireRole, requirePerm, requirePanel, requireStaff, createSession, clearSession, RANK };
