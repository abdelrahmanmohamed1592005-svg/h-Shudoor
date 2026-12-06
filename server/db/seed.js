'use strict';
// Demo data: `npm run seed` (add --reset to wipe the database first).
const fs = require('fs');
const config = require('../config');
if (process.argv.includes('--reset')) {
  for (const f of [config.dbFile, config.dbFile + '-wal', config.dbFile + '-shm']) { try { fs.unlinkSync(f); } catch { /* none */ } }
}
const db = require('./index');
const bootstrap = require('./bootstrap');
const settings = require('../lib/settings');
const T = require('../lib/time');
const { hashPassword } = require('../lib/security');
const penalties = require('../lib/penalties');

bootstrap();
if (db.prepare("SELECT COUNT(*) n FROM users WHERE role != 'developer'").get().n > 0) {
  console.log('Database already has employees; run with --reset to start over.');
  process.exit(0);
}

const PASSWORD = process.env.SEED_PASSWORD || 'Hudoor2026';
const pw = hashPassword(PASSWORD);
const tz = settings.get().timezone;
const today = T.localDate(tz);

db.tx(() => {
  // Make the developer account usable with the demo password too.
  db.prepare("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE role = 'developer'").run(pw);

  const loc = db.prepare('INSERT INTO locations(name, address, lat, lng, radius_m) VALUES (?,?,?,?,?)');
  const badr = loc.run('Badr', 'Badr City HQ, Cairo', 30.1365, 31.7126, 200).lastInsertRowid;
  const cairo = loc.run('New Cairo Office', '90th Street, New Cairo', 30.0219, 31.4416, 150).lastInsertRowid;

  const dep = db.prepare('INSERT INTO departments(name, name_ar) VALUES (?,?)');
  const dev = dep.run('Real Estate Development & Engineering', 'إدارة التطوير العقاري والخدمات الهندسية').lastInsertRowid;
  const hr = dep.run('Human Resources', 'الموارد البشرية').lastInsertRowid;
  const fin = dep.run('Finance', 'المالية').lastInsertRowid;

  const sh = db.prepare('INSERT INTO shifts(name, start_time, end_time, grace_minutes, open_before_minutes, break_minutes, location_id, color) VALUES (?,?,?,?,?,?,?,?)');
  const winter = sh.run('10:00AM to 06:00PM (Badr) - Winter- Development', '10:00', '18:00', 15, 60, 60, badr, '#0a95ff').lastInsertRowid;
  const office = sh.run('09:00AM to 05:00PM (New Cairo)', '09:00', '17:00', 15, 60, 60, cairo, '#16a085').lastInsertRowid;

  const u = db.prepare(`INSERT INTO users(emp_code, name, email, phone, password_hash, role, title, department_id, manager_id, default_location_id,
    base_salary, allowances, hire_date, avatar_color) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const admin = u.run('EMP-001', 'Ahmed Fathy', 'admin@hudoor.local', '01000000001', pw, 'admin', 'General Manager', null, null, cairo, 60000, 5000, '2019-01-01', '#2c3e50').lastInsertRowid;
  const hrId = u.run('EMP-002', 'سارة محمود', 'hr@hudoor.local', '01000000002', pw, 'hr', 'HR Manager', hr, admin, cairo, 30000, 2000, '2020-03-01', '#e84393').lastInsertRowid;
  const mgr = u.run('EMP-003', 'م. خالد عبد الرحمن', 'manager@hudoor.local', '01000000003', pw, 'manager', 'مدير التطوير', dev, admin, badr, 40000, 3000, '2020-06-01', '#16a085').lastInsertRowid;
  const mona = u.run('EMP-104', 'منه صلاح', 'mona@hudoor.local', '01000000104', pw, 'employee', 'مسئول التسويق', dev, mgr, badr, 15000, 1000, '2023-02-15', '#8e44ad').lastInsertRowid;
  const others = [
    ['EMP-105', 'Omar Hassan', 'omar@hudoor.local', 'Site Engineer', dev, mgr, badr, 18000, '#e67e22'],
    ['EMP-106', 'نور الهدى علي', 'nour@hudoor.local', 'Architect', dev, mgr, badr, 20000, '#0a95ff'],
    ['EMP-107', 'Youssef Adel', 'youssef@hudoor.local', 'Accountant', fin, admin, cairo, 16000, '#c0392b'],
    ['EMP-108', 'Mariam Tarek', 'mariam@hudoor.local', 'HR Specialist', hr, hrId, cairo, 12000, '#6c5ce7'],
  ].map(([code, name, email, title, d, m, l, sal, col], i) => u.run(code, name, email, `0100000010${i}`, pw, 'employee', title, d, m, l, sal, 500, '2024-01-10', col).lastInsertRowid);
  db.prepare('UPDATE departments SET manager_id = ? WHERE id = ?').run(mgr, dev);
  db.prepare('UPDATE departments SET manager_id = ? WHERE id = ?').run(hrId, hr);
  db.prepare('UPDATE departments SET manager_id = ? WHERE id = ?').run(admin, fin);

  // Rosters: 3 weeks back, 2 weeks ahead, skipping Fri/Sat.
  const sched = db.prepare('INSERT OR IGNORE INTO schedules(user_id, shift_id, date) VALUES (?,?,?)');
  const people = [[mona, winter], [mgr, winter], [others[0], winter], [others[1], winter], [others[2], office], [others[3], office], [hrId, office]];
  const days = T.dateRange(T.addDays(today, -21), T.addDays(today, 14)).filter(d => ![5, 6].includes(T.weekday(d)));
  for (const [uid, sid] of people) for (const d of days) sched.run(uid, sid, d);

  // Historical attendance (deterministic pseudo-random).
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shifts = Object.fromEntries(db.prepare('SELECT * FROM shifts').all().map(s => [s.id, s]));
  const locs = Object.fromEntries(db.prepare('SELECT * FROM locations').all().map(l => [l.id, l]));
  const past = db.prepare('SELECT * FROM schedules WHERE date < ?').all(today);
  for (const sc of past) {
    const s = shifts[sc.shift_id]; const l = locs[s.location_id];
    const { start, end } = T.shiftWindow(tz, sc.date, s);
    const roll = rnd();
    if (roll < 0.06) {
      const id = db.prepare("INSERT INTO attendance(user_id, schedule_id, date, status, source) VALUES (?,?,?, 'absent', 'system')").run(sc.user_id, sc.id, sc.date).lastInsertRowid;
      penalties.add({ userId: sc.user_id, attendanceId: id, date: sc.date, rule: 'absence', reason: 'Absent without leave', days: 1 });
      continue;
    }
    const lateMin = roll < 0.2 ? Math.round(16 + rnd() * 50) : Math.round(rnd() * 14) - 10;
    const inAt = new Date(start.getTime() + lateMin * 60e3);
    const outAt = new Date(end.getTime() + Math.round(rnd() * 30 - 5) * 60e3);
    const jitter = () => (rnd() - 0.5) * 0.0015;
    const late = lateMin > s.grace_minutes ? lateMin : 0;
    const flags = rnd() < 0.04 ? ['new_device'] : [];
    const worked = T.minutesBetween(inAt, outAt) - 45;
    const id = db.prepare(`INSERT INTO attendance(user_id, schedule_id, date, status, source, check_in_at, in_lat, in_lng, in_accuracy, in_distance_m,
        check_out_at, out_lat, out_lng, out_accuracy, out_distance_m, late_minutes, break_minutes, worked_minutes, flags)
      VALUES (?,?,?,?, 'app', ?,?,?,?,?,?,?,?,?,?,?,45,?,?)`).run(sc.user_id, sc.id, sc.date, late ? 'late' : 'present',
      inAt.toISOString(), l.lat + jitter(), l.lng + jitter(), 12 + rnd() * 20, Math.round(rnd() * 80),
      outAt.toISOString(), l.lat + jitter(), l.lng + jitter(), 10 + rnd() * 20, Math.round(rnd() * 80), late, worked, JSON.stringify(flags)).lastInsertRowid;
    db.prepare('INSERT INTO breaks(attendance_id, user_id, start_at, end_at, minutes) VALUES (?,?,?,?,45)')
      .run(id, sc.user_id, new Date(start.getTime() + 4 * 3600e3).toISOString(), new Date(start.getTime() + 4 * 3600e3 + 45 * 60e3).toISOString());
    if (late) penalties.applyLate(sc.user_id, id, sc.date, late);
  }

  // Requests
  const rq = db.prepare(`INSERT INTO requests(user_id, type, leave_type_id, start_date, end_date, start_time, end_time, days, hours, amount, reason, payload, status, reviewer_id, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const lt = Object.fromEntries(db.prepare('SELECT code, id FROM leave_types').all().map(x => [x.code, x.id]));
  rq.run(others[0], 'leave', lt.annual, T.addDays(today, 7), T.addDays(today, 8), null, null, 2, null, null, 'Family trip', '{}', 'pending', null, null);
  rq.run(others[1], 'remote', null, T.addDays(today, 2), T.addDays(today, 2), null, null, 1, null, null, 'Working on drawings from home', '{}', 'pending', null, null);
  rq.run(others[2], 'claim', null, T.addDays(today, -3), T.addDays(today, -3), null, null, null, null, 350, 'Taxi to the client site', '{"category":"transport"}', 'pending', null, null);
  rq.run(mona, 'permission', lt.permission, T.addDays(today, -10), T.addDays(today, -10), '10:00', '11:00', null, 1, null, 'Doctor appointment', '{"kind":"late_arrival"}', 'approved', mgr, new Date().toISOString());

  // Assignments
  const as = db.prepare('INSERT INTO assignments(title, description, assigned_to, assigned_by, due_date, priority, status) VALUES (?,?,?,?,?,?,?)');
  as.run('Prepare winter campaign brief', 'Social media plan for the Badr compound launch', mona, mgr, T.addDays(today, 3), 'high', 'in_progress');
  as.run('Update brochure prices', null, mona, mgr, T.addDays(today, 6), 'normal', 'todo');
  as.run('Site visit report', 'Phase 2 foundations', others[0], mgr, T.addDays(today, 1), 'urgent', 'todo');

  db.prepare('INSERT INTO holidays(date, name) VALUES (?,?)').run(`${today.slice(0, 4)}-12-25`, 'Christmas (Coptic office closure)');

  // HR data: contracts, bank details, a salary advance and a manager's bonus proposal awaiting HR.
  db.prepare("UPDATE users SET national_id = '29801010100' || id, bank_name = 'CIB', bank_account = 'EG3800190005000000000' || id WHERE role != 'developer'").run();
  db.prepare("UPDATE users SET contract_type = 'fixed_term', contract_end_date = ? WHERE id = ?").run(T.addDays(today, 20), others[0]);
  db.prepare("UPDATE users SET contract_type = 'probation', contract_end_date = ? WHERE id = ?").run(T.addDays(today, 40), others[3]);
  db.prepare(`INSERT INTO loans(user_id, principal, installments, installment_amount, start_month, note, created_by) VALUES (?,?,?,?,?,?,?)`)
    .run(others[1], 6000, 3, 2000, today.slice(0, 7), 'Salary advance — family occasion', hrId);
  db.prepare(`INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status, created_by) VALUES (?,?,?,?,?,'pending',?)`)
    .run(mona, today.slice(0, 7), 'bonus', 1500, 'Winter campaign delivered ahead of schedule', mgr);
  db.prepare(`INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status, created_by, approved_by) VALUES (?,?,?,?,?,'approved',?,?)`)
    .run(others[0], today.slice(0, 7), 'bonus', 1000, 'Site safety record', hrId, hrId);

  for (const id of [mona, mgr, hrId, admin, ...others]) {
    db.prepare("INSERT INTO notifications(user_id, title, body) VALUES (?, 'Welcome to Hudoor', 'Sign in from your phone at your work location with a selfie.')").run(id);
  }
});

console.log(`Seeded demo data. All demo accounts use the password: ${PASSWORD}`);
console.log('  developer : ' + config.bootstrapDevEmail);
console.log('  admin     : admin@hudoor.local');
console.log('  hr        : hr@hudoor.local');
console.log('  manager   : manager@hudoor.local');
console.log('  employee  : mona@hudoor.local');
