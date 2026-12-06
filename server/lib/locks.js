'use strict';
// Once a payroll month is finalized, nothing that changes pay for that month may be edited.
const db = require('../db');
const { conflict } = require('./errors');
const isLocked = (month) => !!db.prepare("SELECT 1 FROM payroll_runs WHERE month = ? AND status = 'finalized'").get(month);
function assertOpen(dateOrMonth, what = 'This record') {
  const month = String(dateOrMonth).slice(0, 7);
  if (isLocked(month)) throw conflict('month_locked', `${what} belongs to ${month}, whose payroll is already finalized. Record a correction in an open month instead.`);
}
module.exports = { isLocked, assertOpen };
