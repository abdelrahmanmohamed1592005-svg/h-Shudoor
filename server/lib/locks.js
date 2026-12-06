'use strict';
// Once a payroll month is finalized, nothing that changes pay for that month may be edited.
const db = require('../db');
const { conflict } = require('./errors');
const isLocked = async (month) => {
  const r = await db.get('SELECT status FROM payroll_runs WHERE month = ? FOR SHARE', month);
  return r?.status === 'finalized';
};
async function assertOpen(dateOrMonth, what = 'This record') {
  const month = String(dateOrMonth).slice(0, 7);
  if (await isLocked(month)) throw conflict('month_locked', `${what} belongs to ${month}, whose payroll is already finalized. Record a correction in an open month instead.`);
}
module.exports = { isLocked, assertOpen };
