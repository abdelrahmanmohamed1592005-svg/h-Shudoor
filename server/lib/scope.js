'use strict';
const db = require('../db');
const { forbidden, notFound } = require('./errors');

const { can, isStaff } = require('./perms');
/** Sees everyone (not only their own team): the 'all.view' permission. */
const isHrUp = (user) => can(user, 'all.view');

/** SQL condition limiting rows to the people the current user may manage. */
function teamFilter(user, alias = 'u') {
  if (isHrUp(user)) return { sql: '1=1', params: [] };
  return {
    sql: `(${alias}.manager_id = ? OR ${alias}.department_id IN (SELECT id FROM departments WHERE manager_id = ?))`,
    params: [user.id, user.id],
  };
}

/**
 * Throws unless the current user may manage the given employee. Returns the employee row.
 * Nobody acts on their own records (penalties, attendance, balances, advances, devices…):
 * another person must do it, so every change has a second pair of eyes. `allowSelf` is only for reading.
 */
async function assertCanManage(user, userId, { allowSelf = false } = {}) {
  const target = await db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!target) throw notFound('Employee not found');
  if (isHrUp(user)) {
    if (target.id === user.id && !allowSelf) throw forbidden('You cannot change your own records; ask a colleague');
    // The system administrator and developer accounts are not employees: they are managed
    // only from the developer console, never through the employee screens.
    if (!isStaff(target)) throw notFound('Employee not found');
    return target;
  }
  if (target.id === user.id) throw forbidden('You cannot review your own records');
  if (!isStaff(target)) throw notFound('Employee not found');
  const f = teamFilter(user, 'u');
  const ok = await db.get(`SELECT 1 FROM users u WHERE u.id = ? AND ${f.sql}`, userId, ...f.params);
  if (!ok) throw forbidden();
  return target;
}
module.exports = { teamFilter, assertCanManage, isHrUp };
