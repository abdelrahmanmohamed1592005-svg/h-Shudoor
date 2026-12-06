'use strict';
// Demo data: `npm run seed` (add --reset to wipe the database first).
const config = require('../config');
const db = require('./index');
const bootstrap = require('./bootstrap');
const settings = require('../lib/settings');
const T = require('../lib/time');
const { hashPassword } = require('../lib/security');
const penalties = require('../lib/penalties');

async function main() {
if (process.argv.includes('--reset')) {
  if (config.isProd && !process.argv.includes('--yes-really')) throw new Error('Refusing to wipe a production database without --yes-really');
  // Drop only this app's tables (Supabase keeps its own objects elsewhere).
  await db.exec(`DO $$ DECLARE t record; BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', t.tablename); END LOOP;
  END $$;`);
}
await db.migrate();
await bootstrap();
await settings.reload();
if ((await db.get("SELECT COUNT(*) n FROM users WHERE role != 'developer'")).n > 0) {
  console.log('Database already has employees; run with --reset to start over.');
  return;
}

const PASSWORD = process.env.SEED_PASSWORD || 'Hudoor2026';
const pw = hashPassword(PASSWORD);
const tz = settings.get().timezone;
const today = T.localDate(tz);

await db.tx(async () => {
  // Make the developer account usable with the demo password too.
  await db.run("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE role = 'developer'", pw);

    const badr = await db.insert('INSERT INTO locations(name, address, lat, lng, radius_m) VALUES (?,?,?,?,?)', 'Badr', 'Badr City HQ, Cairo', 30.1365, 31.7126, 200);
  const cairo = await db.insert('INSERT INTO locations(name, address, lat, lng, radius_m) VALUES (?,?,?,?,?)', 'New Cairo Office', '90th Street, New Cairo', 30.0219, 31.4416, 150);

    const dev = await db.insert('INSERT INTO departments(name, name_ar) VALUES (?,?)', 'Real Estate Development & Engineering', 'إدارة التطوير العقاري والخدمات الهندسية');
  const hr = await db.insert('INSERT INTO departments(name, name_ar) VALUES (?,?)', 'Human Resources', 'الموارد البشرية');
  const fin = await db.insert('INSERT INTO departments(name, name_ar) VALUES (?,?)', 'Finance', 'المالية');

    const winter = await db.insert('INSERT INTO shifts(name, start_time, end_time, grace_minutes, open_before_minutes, break_minutes, location_id, color) VALUES (?,?,?,?,?,?,?,?)', '10:00AM to 06:00PM (Badr) - Winter- Development', '10:00', '18:00', 15, 60, 60, badr, '#0a95ff');
  const office = await db.insert('INSERT INTO shifts(name, start_time, end_time, grace_minutes, open_before_minutes, break_minutes, location_id, color) VALUES (?,?,?,?,?,?,?,?)', '09:00AM to 05:00PM (New Cairo)', '09:00', '17:00', 15, 60, 60, cairo, '#16a085');

  await db.insert(`INSERT INTO users(emp_code, name, email, phone, password_hash, role, title, department_id, manager_id, default_location_id,
    base_salary, allowances, hire_date, avatar_color) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, 'SYS-ADMIN', 'Ahmed Fathy', 'admin@hudoor.local', '01000000001', pw, 'admin', 'System administrator', null, null, null, 0, 0, null, '#2c3e50');
  // The system administrator is a system account, not an employee: no department, pay, shifts or manager role.
  const hrId = await db.insert(`INSERT INTO users(emp_code, name, email, phone, password_hash, role, title, department_id, manager_id, default_location_id,
    base_salary, allowances, hire_date, avatar_color) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, 'EMP-002', 'سارة محمود', 'hr@hudoor.local', '01000000002', pw, 'hr', 'HR Manager', hr, null, cairo, 30000, 2000, '2020-03-01', '#e84393');
  const mgr = await db.insert(`INSERT INTO users(emp_code, name, email, phone, password_hash, role, title, department_id, manager_id, default_location_id,
    base_salary, allowances, hire_date, avatar_color) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, 'EMP-003', 'م. خالد عبد الرحمن', 'manager@hudoor.local', '01000000003', pw, 'manager', 'مدير التطوير', dev, null, badr, 40000, 3000, '2020-06-01', '#16a085');
  const mona = await db.insert(`INSERT INTO users(emp_code, name, email, phone, password_hash, role, title, department_id, manager_id, default_location_id,
    base_salary, allowances, hire_date, avatar_color) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, 'EMP-104', 'منه صلاح', 'mona@hudoor.local', '01000000104', pw, 'employee', 'مسئول التسويق', dev, mgr, badr, 15000, 1000, '2023-02-15', '#8e44ad');
  const otherRows = [
    ['EMP-105', 'Omar Hassan', 'omar@hudoor.local', 'Site Engineer', dev, mgr, badr, 18000, '#e67e22'],
    ['EMP-106', 'نور الهدى علي', 'nour@hudoor.local', 'Architect', dev, mgr, badr, 20000, '#0a95ff'],
    ['EMP-107', 'Youssef Adel', 'youssef@hudoor.local', 'Accountant', fin, hrId, cairo, 16000, '#c0392b'],
    ['EMP-108', 'Mariam Tarek', 'mariam@hudoor.local', 'HR Specialist', hr, hrId, cairo, 12000, '#6c5ce7'],
  ];
  const others = [];
  for (const [i, [code, name, email, title, d, m, l, sal, col]] of otherRows.entries()) others.push(await db.insert(`INSERT INTO users(emp_code, name, email, phone, password_hash, role, title, department_id, manager_id, default_location_id,
    base_salary, allowances, hire_date, avatar_color) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, code, name, email, `0100000010${i}`, pw, 'employee', title, d, m, l, sal, 500, '2024-01-10', col));

  await db.run('UPDATE departments SET manager_id = ? WHERE id = ?', mgr, dev);
  await db.run('UPDATE departments SET manager_id = ? WHERE id = ?', hrId, hr);

  // Rosters: 3 weeks back, 2 weeks ahead, skipping Fri/Sat.
    const people = [[mona, winter], [mgr, winter], [others[0], winter], [others[1], winter], [others[2], office], [others[3], office], [hrId, office]];
  const days = T.dateRange(T.addDays(today, -21), T.addDays(today, 14)).filter(d => ![5, 6].includes(T.weekday(d)));
  for (const [uid, sid] of people) for (const d of days) await db.run('INSERT INTO schedules(user_id, shift_id, date) VALUES (?,?,?) ON CONFLICT DO NOTHING', uid, sid, d);

  // Historical attendance (deterministic pseudo-random).
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shifts = Object.fromEntries((await db.all('SELECT * FROM shifts')).map(s => [s.id, s]));
  const locs = Object.fromEntries((await db.all('SELECT * FROM locations')).map(l => [l.id, l]));
  const past = await db.all('SELECT * FROM schedules WHERE date < ?', today);
  for (const sc of past) {
    const s = shifts[sc.shift_id]; const l = locs[s.location_id];
    const { start, end } = T.shiftWindow(tz, sc.date, s);
    const roll = rnd();
    if (roll < 0.06) {
      const id = await db.insert("INSERT INTO attendance(user_id, schedule_id, date, status, source) VALUES (?,?,?, 'absent', 'system')", sc.user_id, sc.id, sc.date);
      await penalties.add({ userId: sc.user_id, attendanceId: id, date: sc.date, rule: 'absence', reason: 'Absent without leave', days: 1 });
      continue;
    }
    const lateMin = roll < 0.2 ? Math.round(16 + rnd() * 50) : Math.round(rnd() * 14) - 10;
    const inAt = new Date(start.getTime() + lateMin * 60e3);
    const outAt = new Date(end.getTime() + Math.round(rnd() * 30 - 5) * 60e3);
    const jitter = () => (rnd() - 0.5) * 0.0015;
    const late = lateMin > s.grace_minutes ? lateMin : 0;
    const flags = rnd() < 0.04 ? ['new_device'] : [];
    const worked = T.minutesBetween(inAt, outAt) - 45;
    const id = await db.insert(`INSERT INTO attendance(user_id, schedule_id, date, status, source, check_in_at, in_lat, in_lng, in_accuracy, in_distance_m,
        check_out_at, out_lat, out_lng, out_accuracy, out_distance_m, late_minutes, break_minutes, worked_minutes, flags)
      VALUES (?,?,?,?, 'app', ?,?,?,?,?,?,?,?,?,?,?,45,?,?)`, sc.user_id, sc.id, sc.date, late ? 'late' : 'present', inAt.toISOString(), l.lat + jitter(), l.lng + jitter(), 12 + rnd() * 20, Math.round(rnd() * 80), outAt.toISOString(), l.lat + jitter(), l.lng + jitter(), 10 + rnd() * 20, Math.round(rnd() * 80), late, worked, JSON.stringify(flags));
    await db.run('INSERT INTO breaks(attendance_id, user_id, start_at, end_at, minutes) VALUES (?,?,?,?,45)', id, sc.user_id, new Date(start.getTime() + 4 * 3600e3).toISOString(), new Date(start.getTime() + 4 * 3600e3 + 45 * 60e3).toISOString());
    if (late) await penalties.applyLate(sc.user_id, id, sc.date, late);
  }

  // Requests
    const lt = Object.fromEntries((await db.all('SELECT code, id FROM leave_types')).map(x => [x.code, x.id]));
  await db.run(`INSERT INTO requests(user_id, type, leave_type_id, start_date, end_date, start_time, end_time, days, hours, amount, reason, payload, status, reviewer_id, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, others[0], 'leave', lt.annual, T.addDays(today, 7), T.addDays(today, 8), null, null, 2, null, null, 'Family trip', '{}', 'pending', null, null);
  await db.run(`INSERT INTO requests(user_id, type, leave_type_id, start_date, end_date, start_time, end_time, days, hours, amount, reason, payload, status, reviewer_id, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, others[1], 'remote', null, T.addDays(today, 2), T.addDays(today, 2), null, null, 1, null, null, 'Working on drawings from home', '{}', 'pending', null, null);
  await db.run(`INSERT INTO requests(user_id, type, leave_type_id, start_date, end_date, start_time, end_time, days, hours, amount, reason, payload, status, reviewer_id, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, others[2], 'claim', null, T.addDays(today, -3), T.addDays(today, -3), null, null, null, null, 350, 'Taxi to the client site', '{"category":"transport"}', 'pending', null, null);
  await db.run(`INSERT INTO requests(user_id, type, leave_type_id, start_date, end_date, start_time, end_time, days, hours, amount, reason, payload, status, reviewer_id, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, mona, 'permission', lt.permission, T.addDays(today, -10), T.addDays(today, -10), '10:00', '11:00', null, 1, null, 'Doctor appointment', '{"kind":"late_arrival"}', 'approved', mgr, new Date().toISOString());

  // Assignments
    await db.run('INSERT INTO assignments(title, description, assigned_to, assigned_by, due_date, priority, status) VALUES (?,?,?,?,?,?,?)', 'Prepare winter campaign brief', 'Social media plan for the Badr compound launch', mona, mgr, T.addDays(today, 3), 'high', 'in_progress');
  await db.run('INSERT INTO assignments(title, description, assigned_to, assigned_by, due_date, priority, status) VALUES (?,?,?,?,?,?,?)', 'Update brochure prices', null, mona, mgr, T.addDays(today, 6), 'normal', 'todo');
  await db.run('INSERT INTO assignments(title, description, assigned_to, assigned_by, due_date, priority, status) VALUES (?,?,?,?,?,?,?)', 'Site visit report', 'Phase 2 foundations', others[0], mgr, T.addDays(today, 1), 'urgent', 'todo');

  await db.run('INSERT INTO holidays(date, name) VALUES (?,?)', `${today.slice(0, 4)}-12-25`, 'Christmas (Coptic office closure)');

  // HR data: contracts, bank details, a salary advance and a manager's bonus proposal awaiting HR.
  await db.run("UPDATE users SET national_id = '29801010100' || id, bank_name = 'CIB', bank_account = 'EG3800190005000000000' || id WHERE role NOT IN ('admin','developer')");
  await db.run("UPDATE users SET contract_type = 'fixed_term', contract_end_date = ? WHERE id = ?", T.addDays(today, 20), others[0]);
  await db.run("UPDATE users SET contract_type = 'probation', contract_end_date = ? WHERE id = ?", T.addDays(today, 40), others[3]);
  await db.run(`INSERT INTO loans(user_id, principal, installments, installment_amount, start_month, note, created_by) VALUES (?,?,?,?,?,?,?)`, others[1], 6000, 3, 2000, today.slice(0, 7), 'Salary advance — family occasion', hrId);
  await db.run(`INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status, created_by) VALUES (?,?,?,?,?,'pending',?)`, mona, today.slice(0, 7), 'bonus', 1500, 'Winter campaign delivered ahead of schedule', mgr);
  await db.run(`INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status, created_by, approved_by) VALUES (?,?,?,?,?,'approved',?,?)`, others[0], today.slice(0, 7), 'bonus', 1000, 'Site safety record', hrId, hrId);

  for (const id of [mona, mgr, hrId, ...others]) {
    await db.run("INSERT INTO notifications(user_id, title, body) VALUES (?, 'Welcome to H&S(HR)', 'Sign in from your phone at your work location.')", id);
  }
  // Shift and employee locations (a shift or a person can have several).
  await db.run('INSERT INTO shift_locations(shift_id, location_id) SELECT id, location_id FROM shifts WHERE location_id IS NOT NULL ON CONFLICT DO NOTHING');
  await db.run('INSERT INTO user_locations(user_id, location_id) SELECT id, default_location_id FROM users WHERE default_location_id IS NOT NULL ON CONFLICT DO NOTHING');
});

console.log(`Seeded demo data. All demo accounts use the password: ${PASSWORD}`);
console.log('  developer : ' + config.bootstrapDevEmail);
console.log('  admin     : admin@hudoor.local');
console.log('  hr        : hr@hudoor.local');
console.log('  manager   : manager@hudoor.local');
console.log('  employee  : mona@hudoor.local');
}

main().then(() => db.close()).catch(async (e) => { console.error(e); await db.close(); process.exit(1); });
