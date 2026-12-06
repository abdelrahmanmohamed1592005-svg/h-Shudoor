'use strict';
// First-run setup: default leave types and a developer account so the system is reachable.
const crypto = require('crypto');
const db = require('./index');
const config = require('../config');
const { hashPassword } = require('../lib/security');

let done = false;
module.exports = async function bootstrap() {
  if (done) return; done = true;
  const lt = (await db.get('SELECT COUNT(*) n FROM leave_types')).n;
  if (!lt) {
        await db.run('INSERT INTO leave_types(code, name, name_ar, unit, period, quota, paid) VALUES (?,?,?,?,?,?,?)', 'annual', 'Annual Leave', 'إجازة سنوية', 'day', 'year', 21, 1);
    await db.run('INSERT INTO leave_types(code, name, name_ar, unit, period, quota, paid) VALUES (?,?,?,?,?,?,?)', 'emergency', 'Emergency Annual Leave', 'إجازة عارضة', 'day', 'year', 6, 1);
    await db.run('INSERT INTO leave_types(code, name, name_ar, unit, period, quota, paid) VALUES (?,?,?,?,?,?,?)', 'sick', 'Sick Leave', 'إجازة مرضية', 'day', 'year', 15, 1);
    await db.run('INSERT INTO leave_types(code, name, name_ar, unit, period, quota, paid) VALUES (?,?,?,?,?,?,?)', 'unpaid', 'Unpaid Leave', 'إجازة بدون أجر', 'day', 'year', 30, 0);
    await db.run('INSERT INTO leave_types(code, name, name_ar, unit, period, quota, paid) VALUES (?,?,?,?,?,?,?)', 'permission', 'Permissions', 'أذونات', 'count', 'month', 4, 1);
  }
  const users = (await db.get('SELECT COUNT(*) n FROM users')).n;
  if (!users) {
    let pw = config.bootstrapDevPassword;
    const generated = !pw;
    if (generated) pw = crypto.randomBytes(9).toString('base64url') + '7a';
    await db.run(`INSERT INTO users(emp_code, name, email, password_hash, role, title, must_change_password)
      VALUES ('DEV-001', 'System Developer', ?, ?, 'developer', 'Developer', ?)`, config.bootstrapDevEmail, hashPassword(pw), 1);
    if (!config.isTest) {
      console.log('\n=== H&S(HR) first run ===');
      console.log(`Developer account: ${config.bootstrapDevEmail}`);
      if (generated) console.log(`Temporary password: ${pw}`);
      console.log('You will be asked to choose your own password at first sign-in.');
      console.log('========================\n');
    }
  }
};
