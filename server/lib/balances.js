'use strict';
const db = require('../db');
const { bad } = require('./errors');

const periodKey = (lt, date) => (lt.period === 'month' ? date.slice(0, 7) : date.slice(0, 4));

function ensure(userId, lt, key) {
  db.prepare('INSERT OR IGNORE INTO leave_balances(user_id, leave_type_id, period_key, entitled) VALUES (?,?,?,?)')
    .run(userId, lt.id, key, lt.quota);
  return db.prepare('SELECT * FROM leave_balances WHERE user_id=? AND leave_type_id=? AND period_key=?').get(userId, lt.id, key);
}

function list(userId, date) {
  const types = db.prepare('SELECT * FROM leave_types WHERE active = 1 ORDER BY id').all();
  return types.map(lt => {
    const key = periodKey(lt, date);
    const b = ensure(userId, lt, key);
    return { leave_type_id: lt.id, code: lt.code, name: lt.name, name_ar: lt.name_ar, unit: lt.unit, period: lt.period,
      period_key: key, entitled: b.entitled, used: b.used, remaining: Math.max(0, +(b.entitled - b.used).toFixed(2)) };
  });
}

function consume(userId, leaveTypeId, date, amount) {
  const lt = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(leaveTypeId);
  if (!lt) throw bad('invalid_leave_type', 'Unknown leave type');
  const key = periodKey(lt, date);
  const b = ensure(userId, lt, key);
  if (b.entitled - b.used < amount - 1e-9) throw bad('insufficient_balance', `Not enough ${lt.name} balance (remaining ${+(b.entitled - b.used).toFixed(2)})`);
  db.prepare('UPDATE leave_balances SET used = used + ? WHERE user_id=? AND leave_type_id=? AND period_key=?').run(amount, userId, lt.id, key);
}

function remaining(userId, leaveTypeId, date) {
  const lt = db.prepare('SELECT * FROM leave_types WHERE id = ?').get(leaveTypeId);
  if (!lt) return 0;
  const b = ensure(userId, lt, periodKey(lt, date));
  return b.entitled - b.used;
}

module.exports = { list, consume, remaining, periodKey, ensure };
