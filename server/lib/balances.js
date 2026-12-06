'use strict';
const db = require('../db');
const { bad } = require('./errors');

const periodKey = (lt, date) => (lt.period === 'month' ? date.slice(0, 7) : date.slice(0, 4));

async function ensure(userId, lt, key) {
  await db.run('INSERT INTO leave_balances(user_id, leave_type_id, period_key, entitled) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', userId, lt.id, key, lt.quota);
  return await db.get('SELECT * FROM leave_balances WHERE user_id=? AND leave_type_id=? AND period_key=?', userId, lt.id, key);
}

async function list(userId, date) {
  const types = await db.all('SELECT * FROM leave_types WHERE active = 1 ORDER BY id');
  const out = [];
  for (const lt of types) {
    const key = periodKey(lt, date);
    const b = await ensure(userId, lt, key);
    out.push({ leave_type_id: lt.id, code: lt.code, name: lt.name, name_ar: lt.name_ar, unit: lt.unit, period: lt.period,
      period_key: key, entitled: b.entitled, used: b.used, remaining: Math.max(0, +(b.entitled - b.used).toFixed(2)) });
  }
  return out;
}

async function consume(userId, leaveTypeId, date, amount) {
  const lt = await db.get('SELECT * FROM leave_types WHERE id = ?', leaveTypeId);
  if (!lt) throw bad('invalid_leave_type', 'Unknown leave type');
  const key = periodKey(lt, date);
  const b = await ensure(userId, lt, key);
  if (b.entitled - b.used < amount - 1e-9) throw bad('insufficient_balance', `Not enough ${lt.name} balance (remaining ${+(b.entitled - b.used).toFixed(2)})`);
  const ch = (await db.run('UPDATE leave_balances SET used = used + ? WHERE user_id=? AND leave_type_id=? AND period_key=? AND entitled - used >= ? - 1e-9',
    amount, userId, lt.id, key, amount)).changes;
  if (!ch) throw bad('insufficient_balance', `Not enough ${lt.name} balance`);
}

async function remaining(userId, leaveTypeId, date) {
  const lt = await db.get('SELECT * FROM leave_types WHERE id = ?', leaveTypeId);
  if (!lt) return 0;
  const b = await ensure(userId, lt, periodKey(lt, date));
  return b.entitled - b.used;
}

module.exports = { list, consume, remaining, periodKey, ensure };
