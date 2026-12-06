'use strict';
// End-of-service settlement: pays unused annual leave, recovers outstanding advances, closes the account.
const db = require('../db');
const settings = require('./settings');
const T = require('./time');
const locks = require('./locks');
const { bad, conflict } = require('./errors');

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** End of service: no leave balance is paid (days off are weekly and only count inside each month).
 *  It recovers outstanding advances; the last month's salary comes from the normal payroll run. */
async function preview(user, lastDay, extra = 0) {
  const cfg = settings.get().payroll;
  const dayRate = user.base_salary / cfg.days_per_month;
  const loans = await db.all("SELECT id, principal, paid_amount FROM loans WHERE user_id = ? AND status = 'active'", user.id);
  const loanBalance = r2(loans.reduce((s, l) => s + (l.principal - l.paid_amount), 0));
  return {
    last_day: lastDay, day_rate: r2(dayRate), leave_days: 0, leave_amount: 0,
    loan_balance: loanBalance, loans, other_amount: r2(extra), net: r2(extra - loanBalance),
    note: 'The last month salary is calculated by the normal payroll run: working days up to the last day, and the weekly day off only for complete weeks.',
  };
}

async function settle(user, { last_day, reason, other_amount = 0 }, actor) {
  return await db.tx(async () => {
    const cur = await db.get('SELECT status FROM users WHERE id = ? FOR UPDATE', user.id);
    if (cur?.status !== 'active') throw conflict('inactive', 'This employee is already inactive');
    await locks.assertOpen(last_day, 'The last working day');
    const today = T.localDate(settings.get().timezone);
    if (last_day > T.addDays(today, 60)) throw bad('invalid_date', 'Last day is too far in the future');
    const p = await preview(user, last_day, other_amount);
    const month = last_day.slice(0, 7);
    if (other_amount > 0) await db.run("INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status, approved_by, created_by) VALUES (?,?,?,?,?,'approved',?,?)", user.id, month, 'bonus', other_amount, 'End of service: other dues', actor.id, actor.id);
    if (p.loan_balance > 0) {
      await db.run("INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status, approved_by, created_by) VALUES (?,?,?,?,?,'approved',?,?)", user.id, month, 'deduction', p.loan_balance, 'End of service: outstanding advance recovered', actor.id, actor.id);
      await db.run("UPDATE loans SET status = 'cancelled', note = COALESCE(note,'') || ' | recovered in final settlement' WHERE user_id = ? AND status = 'active'", user.id);
    }
    await db.run('DELETE FROM schedules WHERE user_id = ? AND date > ? AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.schedule_id = schedules.id)', user.id, last_day);
    await db.run("UPDATE requests SET status = 'cancelled', review_note = 'Employee left' WHERE user_id = ? AND status = 'pending'", user.id);
    await db.run("UPDATE users SET status = 'inactive', contract_end_date = ? WHERE id = ?", last_day, user.id);
    await db.run('UPDATE sessions SET revoked = 1 WHERE user_id = ?', user.id);
    const id = await db.insert(`INSERT INTO settlements(user_id, last_day, reason, leave_days, leave_amount, loan_balance, other_amount, net, details, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, user.id, last_day, reason, p.leave_days, p.leave_amount, p.loan_balance, p.other_amount, p.net, JSON.stringify(p), actor.id);
    return { id, ...p };
  });
}
module.exports = { preview, settle };
