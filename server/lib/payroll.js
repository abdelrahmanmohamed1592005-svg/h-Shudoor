'use strict';
// Payroll engine. Every figure is derived from source records so a draft can be recalculated at any time;
// finalizing freezes the month (see locks.js) and books loan repayments.
const db = require('../db');
const settings = require('./settings');
const T = require('./time');
const { conflict } = require('./errors');
const { notify } = require('./notify');

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Annual progressive tax → monthly amount. Brackets: [{ up_to: number|null, rate: percent }]. */
function monthlyIncomeTax(monthlyTaxable, cfg) {
  const annual = Math.max(0, monthlyTaxable * 12 - (cfg.tax_annual_exemption || 0));
  let tax = 0, lower = 0;
  for (const b of cfg.tax_brackets || []) {
    const upper = b.up_to == null ? Infinity : b.up_to;
    if (annual > lower) tax += (Math.min(annual, upper) - lower) * (b.rate / 100);
    lower = upper;
    if (annual <= upper) break;
  }
  return r2(tax / 12);
}

/** UTC bounds of a local month, for timestamp columns (e.g. approval time). */
function monthInstantBounds(month, tz) {
  const { from, to } = T.monthBounds(month);
  return { start: T.zonedToUtc(tz, from, '00:00').toISOString(), end: T.zonedToUtc(tz, T.addDays(to, 1), '00:00').toISOString() };
}

/**
 * Someone who joins or leaves during the month is paid for the days they were employed:
 * every working day, plus the weekly day(s) off only for weeks they were employed in full.
 * A week they did not complete has no paid day off. A full month is paid in full as usual.
 */
function employedDays(user, month, weekend) {
  const { from, to } = T.monthBounds(month);
  const start = user.hire_date && user.hire_date > from ? user.hire_date : from;
  const leftOn = user.status === 'inactive' && user.contract_end_date ? user.contract_end_date : null;
  const end = leftOn && leftOn < to ? leftOn : to;
  if (start === from && end === to) return { full: true, paid: null, from: start, to: end };
  if (start > end) return { full: false, paid: 0, from: start, to: end };
  // The week ends on the last day of the weekend (e.g. Fri+Sat off → the week runs Sunday to Saturday).
  const weekEnd = weekend.find(w => !weekend.includes((w + 1) % 7));
  let paid = 0;
  for (const d of T.dateRange(start, end)) {
    if (!weekend.includes(T.weekday(d))) { paid++; continue; }
    if (weekEnd === undefined) { paid++; continue; }
    const blockEnd = T.addDays(d, (weekEnd - T.weekday(d) + 7) % 7);
    const blockStart = T.addDays(blockEnd, -6);
    const employedFrom = user.hire_date || '0000-01-01';
    if (blockStart >= employedFrom && (!leftOn || blockEnd <= leftOn)) paid++;
  }
  return { full: false, paid, from: start, to: end };
}

async function computeFor(user, month) {
  const s = settings.get();
  const cfg = s.payroll;
  const { from, to } = T.monthBounds(month);
  const { start, end } = monthInstantBounds(month, s.timezone);
  const dayRate = user.base_salary / cfg.days_per_month;
  const hourRate = dayRate / cfg.hours_per_day;
  const one = async (sql, ...p) => Object.values(await db.get(sql, ...p))[0] || 0;

  const penaltyDays = await one(`SELECT SUM(days) FROM penalties WHERE user_id=? AND status='active' AND date BETWEEN ? AND ?`, user.id, from, to);
  const absentDays = await one(`SELECT COUNT(*) FROM attendance WHERE user_id=? AND status='absent' AND date BETWEEN ? AND ?`, user.id, from, to);
  // Unpaid leave: count only the days of each approved request that fall inside this month.
  let unpaidDays = 0;
  const weekend = s.attendance.weekend_days || [];
  const hol = new Set((await db.all('SELECT date FROM holidays WHERE date BETWEEN ? AND ?', from, to)).map(h => h.date));
  for (const r of await db.all(`SELECT r.start_date, r.end_date FROM requests r JOIN leave_types lt ON lt.id = r.leave_type_id
      WHERE r.user_id=? AND r.type='leave' AND r.status='approved' AND lt.paid = 0 AND r.start_date <= ? AND r.end_date >= ?`, user.id, to, from)) {
    unpaidDays += T.dateRange(r.start_date < from ? from : r.start_date, r.end_date > to ? to : r.end_date)
      .filter(d => !weekend.includes(T.weekday(d)) && !hol.has(d)).length;
  }
  // Claims and overtime are paid in the month they are APPROVED, so a late approval is never lost.
  const claims = await one(`SELECT SUM(amount) FROM requests WHERE user_id=? AND type='claim' AND status='approved' AND reviewed_at >= ? AND reviewed_at < ?`, user.id, start, end);
  const otHours = await one(`SELECT SUM(hours) FROM requests WHERE user_id=? AND type='overtime' AND status='approved' AND reviewed_at >= ? AND reviewed_at < ?`, user.id, start, end);
  const worked = await one(`SELECT SUM(worked_minutes) FROM attendance WHERE user_id=? AND date BETWEEN ? AND ?`, user.id, from, to);
  const adj = await db.all(`SELECT kind, amount, reason FROM payroll_adjustments WHERE user_id=? AND month=? AND status='approved'`, user.id, month);
  const bonuses = adj.filter(a => a.kind === 'bonus').reduce((x, a) => x + a.amount, 0);
  const otherDed = adj.filter(a => a.kind === 'deduction').reduce((x, a) => x + a.amount, 0);

  const emp = employedDays(user, month, s.attendance.weekend_days || []);
  const share = emp.full ? 1 : Math.min(1, emp.paid / cfg.days_per_month);
  const slip = {
    base: r2(user.base_salary * share), allowances: r2(user.allowances * share), bonuses: r2(bonuses), claims: r2(claims),
    overtime: r2(otHours * hourRate * cfg.overtime_multiplier),
    penalty_deduction: r2(penaltyDays * dayRate),
    absence_deduction: cfg.deduct_absent_day ? r2(absentDays * dayRate) : 0,
    unpaid_leave_deduction: r2(unpaidDays * dayRate),
    other_deductions: r2(otherDed),
  };
  slip.gross = r2(slip.base + slip.allowances + slip.bonuses + slip.claims + slip.overtime);

  let insurable = user.base_salary;
  if (cfg.insurable_min > 0) insurable = Math.max(insurable, cfg.insurable_min);
  if (cfg.insurable_max > 0) insurable = Math.min(insurable, cfg.insurable_max);
  slip.social_insurance = cfg.social_insurance_enabled ? r2(insurable * cfg.social_insurance_rate) : 0;
  // Claims are reimbursements, not income: excluded from the taxable base.
  const taxable = slip.gross - slip.claims - slip.social_insurance - slip.penalty_deduction - slip.absence_deduction - slip.unpaid_leave_deduction - slip.other_deductions;
  slip.income_tax = cfg.income_tax_enabled ? monthlyIncomeTax(Math.max(0, taxable), cfg) : 0;

  const before = slip.gross - slip.penalty_deduction - slip.absence_deduction - slip.unpaid_leave_deduction - slip.other_deductions - slip.social_insurance - slip.income_tax;
  // Loan installments come last and are capped so the net never goes negative; the rest rolls to later months.
  const loans = [];
  let room = Math.max(0, before);
  for (const l of await db.all(`SELECT * FROM loans WHERE user_id=? AND status='active' AND start_month <= ? ORDER BY id`, user.id, month)) {
    const already = await one('SELECT SUM(amount) FROM loan_payments WHERE loan_id = ? AND month = ?', l.id, month); // re-generation after finalize is blocked; defensive
    const due = r2(Math.min(l.installment_amount, l.principal - l.paid_amount) - already);
    const take = r2(Math.min(due, room));
    if (take > 0) { loans.push({ loan_id: l.id, amount: take, due }); room = r2(room - take); }
    else if (due > 0) loans.push({ loan_id: l.id, amount: 0, due });
  }
  slip.loan_deduction = r2(loans.reduce((x, l) => x + l.amount, 0));
  slip.net = r2(Math.max(0, before - slip.loan_deduction));
  slip.details = {
    penalty_days: r2(penaltyDays), absent_days: absentDays, unpaid_leave_days: unpaidDays, overtime_hours: otHours,
    worked_hours: r2(worked / 60), part_month: emp.full ? null : { from: emp.from, to: emp.to, paid_days: emp.paid }, day_rate: r2(dayRate), hour_rate: r2(hourRate), insurable: r2(insurable), taxable: r2(Math.max(0, taxable)),
    adjustments: adj, loans, shortfall: before < 0 ? r2(-before) : 0,
  };
  return slip;
}

const COLS = ['base', 'allowances', 'bonuses', 'claims', 'overtime', 'gross', 'penalty_deduction', 'absence_deduction', 'unpaid_leave_deduction',
  'other_deductions', 'social_insurance', 'income_tax', 'loan_deduction', 'net'];

/** Create or recalculate a draft run. Finalized runs are immutable. */
async function generate(month, actorId) {
  return await db.tx(async () => {
    // Lock the run so a recalculation can never overlap with finalizing the same month.
    await db.run('INSERT INTO payroll_runs(month, created_by) VALUES (?,?) ON CONFLICT (month) DO NOTHING', month, actorId);
    const run = await db.get('SELECT * FROM payroll_runs WHERE month = ? FOR UPDATE', month);
    if (run?.status === 'finalized') throw conflict('finalized', 'This payroll month is finalized and cannot be changed');
    await db.run('DELETE FROM payslips WHERE run_id = ?', run.id);
    const { from, to } = T.monthBounds(month);
    // Everyone active, plus anyone deactivated during the month (final settlement): they may have
    // worked days, or end-of-service dues (approved bonuses/deductions) even with no attendance.
    const users = await db.all(`SELECT * FROM users WHERE role NOT IN ('admin','developer') AND (hire_date IS NULL OR hire_date <= ?)
      AND (status = 'active'
        OR EXISTS (SELECT 1 FROM attendance a WHERE a.user_id = users.id AND a.date BETWEEN ? AND ?)
        OR EXISTS (SELECT 1 FROM payroll_adjustments pa WHERE pa.user_id = users.id AND pa.month = ? AND pa.status = 'approved'))`, to, from, to, month);
    for (const u of users) {
      const s = await computeFor(u, month);
      await db.run(`INSERT INTO payslips(run_id, user_id, ${COLS.join(',')}, details) VALUES (?,?,${COLS.map(() => '?').join(',')},?)`, run.id, u.id, ...COLS.map(c => s[c]), JSON.stringify(s.details));
    }
    return run;
  });
}

/** Lock the month and book loan repayments exactly once. */
async function finalize(runId, actorId) {
  return await db.tx(async () => {
    const run = await db.get('SELECT * FROM payroll_runs WHERE id = ? FOR UPDATE', runId);
    if (!run) throw conflict('not_found', 'Payroll run not found');
    if (run.status === 'finalized') throw conflict('finalized', 'Already finalized');
    // Recalculate inside the same transaction so the frozen numbers match the source data exactly.
    await generate(run.month, actorId);
    const slips = await db.all('SELECT * FROM payslips WHERE run_id = ?', run.id);
    for (const s of slips) {
      for (const l of JSON.parse(s.details).loans || []) {
        if (!(l.amount > 0)) continue;
        await db.run('INSERT INTO loan_payments(loan_id, run_id, month, amount) VALUES (?,?,?,?)', l.loan_id, run.id, run.month, l.amount);
        await db.run("UPDATE loans SET paid_amount = ROUND((paid_amount + ?)::numeric, 2), status = CASE WHEN ROUND((paid_amount + ?)::numeric, 2) >= principal THEN 'closed' ELSE status END WHERE id = ?", l.amount, l.amount, l.loan_id);
      }
    }
    await db.run("UPDATE payroll_runs SET status = 'finalized', finalized_by = ?, finalized_at = ? WHERE id = ?", actorId, T.nowIso(), run.id);
    for (const s of slips) await notify(s.user_id, `Payslip for ${run.month} is ready`, null, '/app/#/payroll');
    return run;
  });
}

module.exports = { employedDays, computeFor, generate, finalize, monthlyIncomeTax, COLS };
