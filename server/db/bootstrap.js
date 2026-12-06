'use strict';
// First-run setup: default leave types and a developer account so the system is reachable.
const crypto = require('crypto');
const db = require('./index');
const config = require('../config');
const { hashPassword } = require('../lib/security');

let done = false;
module.exports = function bootstrap() {
  if (done) return; done = true;
  const lt = db.prepare('SELECT COUNT(*) n FROM leave_types').get().n;
  if (!lt) {
    const ins = db.prepare('INSERT INTO leave_types(code, name, name_ar, unit, period, quota, paid) VALUES (?,?,?,?,?,?,?)');
    ins.run('annual', 'Annual Leave', 'إجازة سنوية', 'day', 'year', 21, 1);
    ins.run('emergency', 'Emergency Annual Leave', 'إجازة عارضة', 'day', 'year', 6, 1);
    ins.run('sick', 'Sick Leave', 'إجازة مرضية', 'day', 'year', 15, 1);
    ins.run('unpaid', 'Unpaid Leave', 'إجازة بدون أجر', 'day', 'year', 30, 0);
    ins.run('permission', 'Permissions', 'أذونات', 'count', 'month', 4, 1);
  }
  const users = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (!users) {
    let pw = config.bootstrapDevPassword;
    const generated = !pw;
    if (generated) pw = crypto.randomBytes(9).toString('base64url') + '7a';
    db.prepare(`INSERT INTO users(emp_code, name, email, password_hash, role, title, must_change_password)
      VALUES ('DEV-001', 'System Developer', ?, ?, 'developer', 'Developer', ?)`).run(config.bootstrapDevEmail, hashPassword(pw), generated ? 1 : 0);
    if (!config.isTest) {
      console.log('\n=== Hudoor first run ===');
      console.log(`Developer account: ${config.bootstrapDevEmail}`);
      if (generated) console.log(`Temporary password: ${pw}   (you will be asked to change it)`);
      console.log('========================\n');
    }
  }
};
