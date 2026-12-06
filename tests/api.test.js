'use strict';
// End-to-end API tests against a fresh database. Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Needs a throw-away Postgres database: TEST_DATABASE_URL=postgres://user@host:port/hudoor_test npm test
// WARNING: the test run wipes that database.
if (!process.env.TEST_DATABASE_URL) { console.error('Set TEST_DATABASE_URL to an empty, disposable Postgres database.'); process.exit(1); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hudoor-test-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = dir;
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.SEED_PASSWORD = 'Hudoor2026';
delete process.env.SUPABASE_URL; delete process.env.VERCEL;

const { execFileSync } = require('child_process');
execFileSync(process.execPath, [path.join(__dirname, '..', 'server', 'db', 'seed.js'), '--reset'], { env: process.env, stdio: 'inherit' });
const { createApp } = require('../server/index');
const db = require('../server/db');
const T = require('../server/lib/time');
const settings = require('../server/lib/settings');

let server, base;
before(async () => { await settings.reload(); server = createApp().listen(0); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(async () => { server.close(); await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body, extraHeaders = {}) => {
    const res = await fetch(base + '/api' + url, {
      method, headers: { 'X-Requested-With': 'hudoor', 'Content-Type': 'application/json', cookie, ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : await res.text() };
  };
  return { get: async (u, h) => await call('GET', u, undefined, h), post: async (u, b, h) => await call('POST', u, b ?? {}, h), patch: async (u, b) => await call('PATCH', u, b), put: async (u, b) => await call('PUT', u, b), del: async (u) => await call('DELETE', u) };
}
async function login(email) { const c = client(); const r = await c.post('/auth/login', { email, password: 'Hudoor2026' }); assert.equal(r.status, 200, JSON.stringify(r.body)); return c; }
const uid = async (email) => (await db.get('SELECT id FROM users WHERE email = ?', email)).id;
// Minimal valid JPEG bytes (unique per call so the duplicate check doesn't trigger)
let n = 0;
const jpeg = () => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`selfie-${n++}-`.repeat(600)), Buffer.from([0xff, 0xd9])]).toString('base64');
const BADR = { lat: 30.1366, lng: 31.7127 };

/** Create a shift for "now" so check-in is open regardless of when the tests run. */
async function openShiftFor(email) {
  const tz = settings.get().timezone;
  const now = new Date();
  const start = T.localTime(tz, new Date(now.getTime() - 30 * 60e3));
  const end = T.localTime(tz, new Date(now.getTime() + 4 * 3600e3));
  const loc = (await db.get("SELECT id FROM locations WHERE name = 'Badr'")).id;
  const sid = await db.insert('INSERT INTO shifts(name, start_time, end_time, grace_minutes, open_before_minutes, location_id) VALUES (?,?,?,?,?,?)', 'Test ' + n++, start, end, 5, 60, loc);
  await db.run('INSERT INTO shift_locations(shift_id, location_id) VALUES (?,?)', sid, loc);
  const date = T.localDate(tz, new Date(now.getTime() - 30 * 60e3));
  await db.run('DELETE FROM schedules WHERE user_id = ? AND date = ?', await uid(email), date);
  return await db.insert('INSERT INTO schedules(user_id, shift_id, date) VALUES (?,?,?)', await uid(email), sid, date);
}

test('rejects unauthenticated and CSRF-less requests', async () => {
  const anon = client();
  assert.equal((await anon.get('/me/dashboard')).status, 401);
  const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'x', password: 'y' }) });
  assert.equal(r.status, 403);
  const r2 = await anon.post('/auth/login', { email: 'mona@hudoor.local', password: 'Hudoor2026' }, { origin: 'https://evil.example' });
  assert.equal(r2.status, 403);
});

test('wrong password locks the account after repeated failures', async () => {
  const c = client();
  for (let i = 0; i < 5; i++) assert.equal((await c.post('/auth/login', { email: 'youssef@hudoor.local', password: 'nope' })).status, 401);
  assert.equal((await c.post('/auth/login', { email: 'youssef@hudoor.local', password: 'Hudoor2026' })).status, 423);
  await db.run("UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE email = 'youssef@hudoor.local'");
});

test('full sign-in / sign-out with geofence, selfie, nonce and device binding', async () => {
  const c = await login('mona@hudoor.local');
  const sid = await openShiftFor('mona@hudoor.local');
  const device_id = 'dev_mona_phone_0000000001';
  const punch = async (kind, extra = {}) => {
    const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: kind });
    return c.post('/attendance/check-' + kind, { schedule_id: sid, nonce, device_id, ...BADR, accuracy: 15, selfie: jpeg(), ...extra });
  };
  // outside the geofence (Cairo downtown)
  let r = await punch('in', { lat: 30.0444, lng: 31.2357 });
  assert.equal(r.status, 400); assert.equal(r.body.error, 'outside_geofence');
  // bad GPS accuracy
  r = await punch('in', { accuracy: 900 }); assert.equal(r.body.error, 'low_accuracy');
  // no selfie
  r = await punch('in', { selfie: undefined }); assert.equal(r.body.error, 'selfie_required');
  // a non-image pretending to be a JPEG
  r = await punch('in', { selfie: 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>'.repeat(300)).toString('base64') });
  assert.equal(r.body.error, 'invalid_file_type');
  // replayed nonce
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  const ok = await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id, ...BADR, accuracy: 15, selfie: jpeg() });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.attendance.in_selfie_id);
  assert.ok(ok.body.attendance.in_location_id);
  const replay = await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id, ...BADR, accuracy: 15, selfie: jpeg() });
  assert.equal(replay.body.error, 'challenge_invalid');
  // second sign-in for the same shift
  r = await punch('in'); assert.equal(r.status, 409);
  // late by ~30 min with 5 min grace → late + penalty
  assert.ok(ok.body.attendance.late_minutes >= 25);
  assert.ok(await db.get("SELECT 1 FROM penalties WHERE attendance_id = ? AND rule = 'late'", ok.body.attendance.id));
  // a second phone is held for approval
  await db.run("UPDATE attendance SET check_in_at = ? WHERE id = ?", new Date(Date.now() - 3 * 3600e3).toISOString(), ok.body.attendance.id);
  const { body: { nonce: n2 } } = await c.post('/attendance/challenge', { purpose: 'out' });
  r = await c.post('/attendance/check-out', { schedule_id: sid, nonce: n2, device_id: 'another_phone_00000000001', ...BADR, accuracy: 15, selfie: jpeg() });
  assert.equal(r.body.error, 'device_pending');
  const same = jpeg();
  let { body: { nonce: n3 } } = await c.post('/attendance/challenge', { purpose: 'out' });
  r = await c.post('/attendance/check-out', { schedule_id: sid, nonce: n3, device_id, ...BADR, accuracy: 15, selfie: same });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.attendance.out_selfie_id);
  assert.ok(r.body.attendance.out_location_id);
  assert.ok(r.body.attendance.worked_minutes > 0);
  // selfies are private: another employee cannot fetch them
  const other = await login('omar@hudoor.local');
  assert.equal((await other.get('/files/' + ok.body.attendance.in_selfie_id)).status, 404);
  assert.equal((await c.get('/files/' + ok.body.attendance.in_selfie_id)).status, 200);
  const mgr = await login('manager@hudoor.local');
  assert.equal((await mgr.get('/files/' + ok.body.attendance.in_selfie_id)).status, 200);
});

test('a shift can have several work places, and an employee can have extra ones', async () => {
  const email = 'nour@hudoor.local';
  const c = await login(email);
  const sid = await openShiftFor(email);
  const shiftId = (await db.get('SELECT shift_id FROM schedules WHERE id = ?', sid)).shift_id;
  const device_id = 'nour_phone_00000000000001';
  const DOWNTOWN = { lat: 30.0444, lng: 31.2357 };
  const ALEX = { lat: 31.2001, lng: 29.9187 };
  const admin = await login('admin@hudoor.local');
  const mk = async (name, p) => (await admin.post('/admin/locations', { name, ...p, radius_m: 200 })).body.id;
  const downtown = await mk('Downtown office', DOWNTOWN);
  const alex = await mk('Alexandria office', ALEX);
  const punch = async (kind, p) => {
    const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: kind });
    return c.post('/attendance/check-' + kind, { schedule_id: sid, nonce, device_id, ...p, accuracy: 15, selfie: jpeg() });
  };
  // Only Badr so far: downtown is refused, and the error names the nearest place
  let r = await punch('in', DOWNTOWN);
  assert.equal(r.body.error, 'outside_geofence'); assert.equal(r.body.details.place, 'Badr');
  // Only the admin can change a shift's places; HR cannot
  const hr = await login('hr@hudoor.local');
  assert.equal((await hr.patch('/admin/shifts/' + shiftId, { location_ids: [downtown] })).status, 403);
  // The admin adds the downtown office to the shift
  const badr = (await db.get("SELECT id FROM locations WHERE name = 'Badr'")).id;
  assert.equal((await admin.patch('/admin/shifts/' + shiftId, { location_ids: [badr, downtown] })).status, 200);
  const shiftRow = (await admin.get('/admin/shifts')).body.items.find(x => x.id === shiftId);
  assert.deepEqual([...shiftRow.location_ids].sort(), [badr, downtown].sort());
  const today = (await c.get('/attendance/today')).body.shifts.find(x => x.schedule_id === sid);
  assert.equal(today.locations.length, 2);
  // A place in use cannot be deleted (it must be switched off instead)
  const delUsed = await admin.del('/admin/locations/' + downtown);
  assert.equal(delUsed.body.error, 'location_in_use');
  r = await punch('in', DOWNTOWN);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.attendance.in_location_id, downtown);
  // Alexandria is not on the shift, but the admin gives it to this employee personally
  await db.run("UPDATE attendance SET check_in_at = ? WHERE schedule_id = ?", new Date(Date.now() - 2 * 3600e3).toISOString(), sid);
  r = await punch('out', ALEX); assert.equal(r.body.error, 'outside_geofence');
  const nourId = await uid(email);
  assert.equal((await admin.patch('/admin/employees/' + nourId, { location_ids: [alex] })).status, 200);
  assert.deepEqual((await admin.get('/admin/employees/' + nourId)).body.user.location_ids, [alex]);
  r = await punch('out', ALEX);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.attendance.out_location_id, alex);
  const det = await admin.get('/admin/attendance/' + r.body.attendance.id);
  assert.equal(det.body.attendance.in_location, 'Downtown office');
  assert.equal(det.body.attendance.out_location, 'Alexandria office');
  // Switching off every place of a shift never means "sign in from anywhere"
  const sid2 = await openShiftFor('mona@hudoor.local');
  await db.run('UPDATE locations SET active = 0 WHERE id = ?', badr);
  try {
    const mona = await login('mona@hudoor.local');
    const { body: { nonce } } = await mona.post('/attendance/challenge', { purpose: 'in' });
    r = await mona.post('/attendance/check-in', { schedule_id: sid2, nonce, device_id: 'dev_mona_phone_0000000001', ...DOWNTOWN, accuracy: 15, selfie: jpeg() });
    assert.equal(r.body.error, 'no_active_location');
  } finally {
    await db.run('UPDATE locations SET active = 1 WHERE id = ?', badr);
  }
  await admin.patch('/admin/employees/' + nourId, { location_ids: [] });
});

test('duplicate selfie bytes are refused', async () => {
  const c = await login('youssef@hudoor.local');
  const sid = await openShiftFor('youssef@hudoor.local');
  const pic = jpeg();
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  assert.equal((await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id: 'yous_phone_00000000000001', ...BADR, accuracy: 10, selfie: pic })).status, 200);
  await db.run("UPDATE attendance SET check_in_at = ? WHERE schedule_id = ?", new Date(Date.now() - 2 * 3600e3).toISOString(), sid);
  const { body: { nonce: n2 } } = await c.post('/attendance/challenge', { purpose: 'out' });
  const r = await c.post('/attendance/check-out', { schedule_id: sid, nonce: n2, device_id: 'yous_phone_00000000000001', ...BADR, accuracy: 10, selfie: pic });
  assert.equal(r.body.error, 'duplicate_selfie');
});

test('employees cannot reach admin APIs or other people\'s data', async () => {
  const c = await login('mona@hudoor.local');
  assert.equal((await c.get('/admin/overview')).status, 403);
  assert.equal((await c.get('/dev/health')).status, 403);
  const omarSched = (await db.get('SELECT id FROM schedules WHERE user_id = ? LIMIT 1', await uid('omar@hudoor.local'))).id;
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  const r = await c.post('/attendance/check-in', { schedule_id: omarSched, nonce, device_id: 'dev_mona_phone_0000000001', ...BADR, accuracy: 10, selfie: jpeg() });
  assert.equal(r.status, 404);
  const req = (await db.get('SELECT id FROM requests WHERE user_id != ? LIMIT 1', await uid('mona@hudoor.local'))).id;
  assert.equal((await c.post(`/requests/${req}/cancel`)).status, 409);
});

test('managers see only their team and cannot escalate privileges', async () => {
  const m = await login('manager@hudoor.local');
  const list = (await m.get('/admin/employees')).body.items.map(u => u.email);
  assert.ok(list.includes('mona@hudoor.local'));
  assert.ok(!list.includes('youssef@hudoor.local'), 'finance employee is not in the manager team');
  assert.equal((await m.get('/admin/employees/' + await uid('youssef@hudoor.local'))).status, 403);
  assert.equal((await m.patch('/admin/employees/' + await uid('mona@hudoor.local'), { base_salary: 99999 })).status, 403);
  assert.equal((await m.get('/admin/payroll')).status, 403);
  assert.equal(((await m.get('/admin/employees/' + await uid('mona@hudoor.local'))).body.user.base_salary), undefined, 'salary hidden from managers');
  const hr = await login('hr@hudoor.local');
  assert.equal((await hr.post('/admin/employees', { emp_code: 'X1', name: 'Bad Admin', email: 'x1@x.com', role: 'admin' })).status, 400);
  assert.equal((await hr.post('/admin/employees', { emp_code: 'X1', name: 'Bad HR', email: 'x1@x.com', role: 'hr' })).status, 403);
  assert.equal((await hr.patch('/admin/employees/' + await uid('hr@hudoor.local'), { base_salary: 1e6 })).status, 403);
});

test('manager approves team leave; balance is deducted; self-approval blocked', async () => {
  const emp = await login('omar@hudoor.local');
  const tz = settings.get().timezone;
  let d = T.addDays(T.localDate(tz), 20); while ([5, 6].includes(T.weekday(d))) d = T.addDays(d, 1);
  const lt = (await db.get("SELECT id FROM leave_types WHERE code='annual'")).id;
  const before = (await emp.get('/me/dashboard')).body.balances.find(b => b.code === 'annual').remaining;
  const c = await emp.post('/requests', { type: 'leave', leave_type_id: lt, start_date: d, end_date: d, reason: 'Personal errand' });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const m = await login('manager@hudoor.local');
  assert.equal((await m.post(`/admin/requests/${c.body.id}/review`, { decision: 'approved' })).status, 200);
  const after = (await emp.get('/me/dashboard')).body.balances.find(b => b.code === 'annual').remaining;
  assert.equal(before - after, 1);
  // reviewing twice is refused
  assert.equal((await m.post(`/admin/requests/${c.body.id}/review`, { decision: 'rejected', note: 'Changed my mind' })).status, 409);
  // a manager cannot approve their own request
  const own = await m.post('/requests', { type: 'remote', start_date: d, end_date: d, reason: 'Working from home' });
  assert.equal((await m.post(`/admin/requests/${own.body.id}/review`, { decision: 'approved' })).status, 403);
});

test('claims need receipts above the threshold and are paid in the approval month', async () => {
  const emp = await login('mona@hudoor.local');
  const today = T.localDate(settings.get().timezone);
  let r = await emp.post('/requests', { type: 'claim', start_date: today, amount: 2000, reason: 'Printing brochures' });
  assert.equal(r.body.error, 'receipt_required');
  r = await emp.post('/requests', { type: 'claim', start_date: today, amount: 2000, reason: 'Printing brochures', attachment: jpeg(), category: 'supplies' });
  assert.equal(r.status, 201);
  // Receipts are private: the owner and HR can open them, another employee cannot
  const fileId = (await db.get('SELECT attachment_id FROM requests WHERE id = ?', r.body.id)).attachment_id;
  assert.ok(fileId);
  assert.equal((await emp.get('/files/' + fileId)).status, 200);
  assert.equal((await (await login('omar@hudoor.local')).get('/files/' + fileId)).status, 404);
  // a non-image pretending to be a JPEG is refused
  const fake = await emp.post('/requests', { type: 'claim', start_date: today, amount: 2000, reason: 'Fake receipt', category: 'supplies', attachment: 'data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>'.repeat(300)).toString('base64') });
  assert.equal(fake.body.error, 'invalid_file_type');
  const hr = await login('hr@hudoor.local');
  assert.equal((await hr.post(`/admin/requests/${r.body.id}/review`, { decision: 'approved' })).status, 200);
  const month = today.slice(0, 7);
  const gen = await hr.post('/admin/payroll/generate', { month });
  const run = (await hr.get('/admin/payroll/' + gen.body.id)).body;
  const monaId = await uid('mona@hudoor.local');
  const slip = run.slips.find(s => s.user_id === monaId);
  assert.ok(slip.claims >= 2000);
  assert.equal(+(slip.gross - slip.penalty_deduction - slip.absence_deduction - slip.unpaid_leave_deduction - slip.other_deductions - slip.social_insurance - slip.income_tax - slip.loan_deduction).toFixed(2), slip.net);
});

test('bonus proposals need HR approval; advances are repaid; finalized months are locked', async () => {
  const today = T.localDate(settings.get().timezone);
  const month = today.slice(0, 7);
  const m = await login('manager@hudoor.local');
  const prop = await m.post('/admin/payroll-adjustments', { user_id: await uid('omar@hudoor.local'), month, kind: 'bonus', amount: 777, reason: 'Great site report' });
  assert.equal(prop.body.status, 'pending');
  assert.equal((await m.post(`/admin/payroll-adjustments/${prop.body.id}/review`, { decision: 'approved' })).status, 403);
  const hr = await login('hr@hudoor.local');
  assert.equal((await hr.post(`/admin/payroll-adjustments/${prop.body.id}/review`, { decision: 'approved' })).status, 200);

  // salary advance via the app
  const emp = await login('omar@hudoor.local');
  assert.equal((await emp.post('/requests', { type: 'advance', start_date: today, amount: 900000, installments: 2, reason: 'Too much' })).body.error, 'over_limit');
  const adv = await emp.post('/requests', { type: 'advance', start_date: today, amount: 3000, installments: 3, reason: 'Car repair' });
  assert.equal(adv.status, 201, JSON.stringify(adv.body));
  assert.equal((await m.post(`/admin/requests/${adv.body.id}/review`, { decision: 'approved' })).status, 403, 'managers cannot approve money advances');
  assert.equal((await hr.post(`/admin/requests/${adv.body.id}/review`, { decision: 'approved' })).status, 200);
  const loan = await db.get('SELECT * FROM loans WHERE request_id = ?', adv.body.id);
  assert.equal(loan.installment_amount, 1000);
  assert.ok(loan.start_month > month);

  // generate the month: bonus included
  const gen = await hr.post('/admin/payroll/generate', { month });
  const omarId = await uid('omar@hudoor.local');
  let slip = (await hr.get('/admin/payroll/' + gen.body.id)).body.slips.find(s => s.user_id === omarId);
  assert.ok(slip.bonuses >= 777);
  // HR cannot finalize; admin can
  assert.equal((await hr.post(`/admin/payroll/${gen.body.id}/finalize`)).status, 403);
  const admin = await login('admin@hudoor.local');
  assert.equal((await admin.post(`/admin/payroll/${gen.body.id}/finalize`)).status, 200);
  // locked: no recalculation, no new pay items, no waiving penalties, no attendance edits in that month
  assert.equal((await hr.post('/admin/payroll/generate', { month })).status, 409);
  assert.equal((await hr.post('/admin/payroll-adjustments', { user_id: await uid('omar@hudoor.local'), month, kind: 'bonus', amount: 1, reason: 'sneaky' })).status, 409);
  const pen = await db.get("SELECT id FROM penalties WHERE status='active' AND date LIKE ? LIMIT 1", month + '%');
  if (pen) assert.equal((await hr.post(`/admin/penalties/${pen.id}/waive`, { reason: 'please' })).status, 409);
  const att = await db.get('SELECT id FROM attendance WHERE date LIKE ? LIMIT 1', month + '%');
  assert.equal((await hr.patch('/admin/attendance/' + att.id, { status: 'present', notes: 'fix' })).status, 409);
  // the employee now sees the payslip
  const slips = (await emp.get('/me/payslips')).body.items;
  assert.ok(slips.some(s => s.month === month));
  // seeded loan (6000 over 3, starting this month) got its first installment booked
  const seeded = await db.get("SELECT * FROM loans WHERE note LIKE 'Salary advance — family%'");
  assert.equal(seeded.paid_amount, 2000);
});

test('income tax brackets compute correctly', () => {
  const { monthlyIncomeTax } = require('../server/lib/payroll');
  const cfg = settings.DEFAULTS.payroll;
  assert.equal(monthlyIncomeTax(3000, cfg), 0);
  assert.equal(monthlyIncomeTax(10000, cfg), 812.5);
});

test('absence job marks missed shifts and is idempotent', async () => {
  const { markAbsences } = require('../server/lib/jobs');
  const a = await markAbsences(); const b = await markAbsences();
  assert.equal(b.absent + b.leave + b.holiday, 0);
  assert.ok(a);
});

test('read-only SQL console refuses writes and hides secrets', async () => {
  const d = await login('dev@hudoor.local');
  assert.equal((await d.post('/dev/sql', { sql: "UPDATE users SET role='admin'" })).status, 400);
  // secret columns are not readable at all, not even through SELECT * or row_to_json
  assert.equal((await d.post('/dev/sql', { sql: 'SELECT * FROM users LIMIT 1' })).status, 400);
  assert.equal((await d.post('/dev/sql', { sql: 'SELECT row_to_json(u) FROM users u' })).status, 400);
  assert.equal((await d.post('/dev/sql', { sql: 'SELECT 1; DELETE FROM users' })).status, 400);
  assert.equal((await d.post('/dev/sql', { sql: "SELECT lo_export(0, '/tmp/x')" })).status, 400);
  // the console cannot switch back to the owner role and read secrets through dynamic SQL
  const esc = await d.post('/dev/sql', { sql: "SELECT set_config('role','none',true), query_to_xml('select pass'||'word_h'||'ash from users',true,false,'')" });
  assert.equal(esc.status, 400); assert.doesNotMatch(JSON.stringify(esc.body), /scrypt/);
  await assert.rejects(db.readOnly((c) => c.query("SELECT set_config('role','none',true)")), /changed its role/);
  const r = await d.post('/dev/sql', { sql: 'SELECT id, email, role FROM users ORDER BY id LIMIT 3' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rows.length, 3);
});

test('salary payout is recorded once and confirmed by the employee; settlement closes the account', async () => {
  const month = T.localDate(settings.get().timezone).slice(0, 7);
  const run = await db.get("SELECT id FROM payroll_runs WHERE month = ? AND status = 'finalized'", month);
  const hr = await login('hr@hudoor.local');
  const slip = await db.get('SELECT id, user_id FROM payslips WHERE run_id = ? AND user_id = ?', run.id, await uid('omar@hudoor.local'));
  const own = await db.get('SELECT id FROM payslips WHERE run_id = ? AND user_id = ?', run.id, await uid('hr@hudoor.local'));
  const r = await hr.post(`/admin/payroll/${run.id}/pay`, { slip_ids: [slip.id, own.id], method: 'cash', reference: 'V-001' });
  assert.equal(r.body.paid, 1, 'HR cannot mark their own salary as paid');
  assert.equal((await hr.post(`/admin/payroll/${run.id}/pay`, { slip_ids: [slip.id], method: 'cash' })).body.paid, 0, 'no double payment');
  const emp = await login('omar@hudoor.local');
  assert.equal((await emp.post(`/me/payslips/${slip.id}/confirm`)).status, 200);
  assert.equal((await emp.post(`/me/payslips/${own.id}/confirm`)).status, 404);
  // directory exposes presence but not locations
  const dir = (await emp.get('/me/directory')).body;
  assert.ok(dir.items.every(u => u.presence && u.in_lat === undefined));

  const today = T.localDate(settings.get().timezone);
  const prev = (await hr.get(`/admin/employees/${await uid('mariam@hudoor.local')}/settlement?last_day=${today}`)).body;
  assert.ok(prev.leave_days >= 0 && typeof prev.net === 'number');
  // settling into a finalized month is refused
  assert.equal((await hr.post(`/admin/employees/${await uid('mariam@hudoor.local')}/settlement`, { last_day: today, reason: 'Resigned' })).status, 409);
});

test('field check-ins need an active sign-in, a live selfie and are visible to the manager', async () => {
  const email = 'omar@hudoor.local';
  const c = await login(email);
  const sid = await openShiftFor(email);
  const device_id = 'dev_omar_phone_00000000001';
  const visit = async (extra = {}) => {
    const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'visit' });
    return c.post('/attendance/visit', { schedule_id: sid, nonce, device_id, lat: 30.2, lng: 31.5, accuracy: 20, selfie: jpeg(), place: 'Client site', ...extra });
  };
  assert.equal((await visit()).status, 409); // not signed in yet
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  assert.equal((await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id, ...BADR, accuracy: 15, selfie: jpeg() })).status, 200);
  assert.equal((await visit({ selfie: undefined })).status, 400); // selfie mandatory
  const ok = await visit();
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.visit.place, 'Client site');
  assert.equal((await visit()).status, 400); // too soon after the previous one
  // A nonce issued for sign-in cannot be reused for a visit
  const { body: { nonce: n2 } } = await c.post('/attendance/challenge', { purpose: 'in' });
  assert.equal((await c.post('/attendance/visit', { schedule_id: sid, nonce: n2, device_id, lat: 30.2, lng: 31.5, accuracy: 20, selfie: jpeg(), place: 'X1' })).status, 400);
  const mine = await c.get('/me/visits');
  assert.equal(mine.body.items.length, 1);
  const att = (await db.get('SELECT id FROM attendance WHERE schedule_id = ?', sid)).id;
  const hr = await login('hr@hudoor.local');
  const det = await hr.get('/admin/attendance/' + att);
  assert.equal(det.body.visits.length, 1);
  // Employees only see approved pay adjustments
  const adj = await c.get('/me/pay-adjustments');
  assert.ok(adj.body.items.every(a => ['bonus', 'deduction'].includes(a.kind)));
});

test('two reviewers approving the same request at the same moment apply it only once', async () => {
  const emp = await login('nour@hudoor.local');
  // next month: the current month was finalized by an earlier test
  let d = T.addDays(T.monthBounds(T.localDate(settings.get().timezone).slice(0, 7)).to, 3); while ([5, 6].includes(T.weekday(d))) d = T.addDays(d, 1);
  const lt = (await db.get("SELECT id FROM leave_types WHERE code='annual'")).id;
  const bal = async () => (await db.get('SELECT used FROM leave_balances WHERE user_id = ? AND leave_type_id = ? AND period_key = ?', await uid('nour@hudoor.local'), lt, d.slice(0, 4)))?.used || 0;
  const before = await bal();
  const c = await emp.post('/requests', { type: 'leave', leave_type_id: lt, start_date: d, end_date: d, reason: 'Race test' });
  assert.equal(c.status, 201);
  const [m, hr, ad] = await Promise.all([login('manager@hudoor.local'), login('hr@hudoor.local'), login('admin@hudoor.local')]);
  const results = await Promise.all([m, hr, ad].map(x => x.post(`/admin/requests/${c.body.id}/review`, { decision: 'approved' })));
  assert.equal(results.filter(r => r.status === 200).length, 1, JSON.stringify(results.map(r => [r.status, r.body])));
  assert.equal(await bal() - before, 1);
});

test('scheduled jobs endpoint needs the cron secret', async () => {
  const anon = client();
  assert.equal((await anon.get('/cron/jobs')).status, 401);
  assert.equal((await anon.get('/cron/jobs', { authorization: 'Bearer wrong' })).status, 401);
});

test('two sign-outs sent at the same moment are applied once (no double penalty)', async () => {
  const c = await login('mona@hudoor.local');
  const sid = await openShiftFor('mona@hudoor.local');
  const device_id = 'dev_mona_phone_0000000001';
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  const r = await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id, ...BADR, accuracy: 15, selfie: jpeg() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await db.run('UPDATE attendance SET check_in_at = ? WHERE id = ?', new Date(Date.now() - 3600e3).toISOString(), r.body.attendance.id);
  const n1 = (await c.post('/attendance/challenge', { purpose: 'out' })).body.nonce;
  const n2 = (await c.post('/attendance/challenge', { purpose: 'out' })).body.nonce;
  const out = (nonce) => c.post('/attendance/check-out', { schedule_id: sid, nonce, device_id, ...BADR, accuracy: 15, selfie: jpeg() });
  const res = await Promise.all([out(n1), out(n2)]);
  assert.deepEqual(res.map(x => x.status).sort(), [200, 409], JSON.stringify(res.map(x => x.body)));
  const p = await db.get("SELECT COUNT(*) n FROM penalties WHERE attendance_id = ? AND rule = 'early_leave'", r.body.attendance.id);
  assert.ok(p.n <= 1, 'early-leave penalty recorded at most once');
});

test('every money change needs a reason and is traceable to who did it and to whom', async () => {
  const hr = await login('hr@hudoor.local');
  const omar = await uid('omar@hudoor.local');
  // only the system administrator changes salaries; without a reason it is refused; with one it is kept and the employee is told
  const admin = await login('admin@hudoor.local');
  assert.equal((await hr.patch(`/admin/employees/${omar}`, { base_salary: 20000, pay_reason: 'Raise' })).status, 403);
  assert.equal((await admin.patch(`/admin/employees/${omar}`, { base_salary: 20000 })).body.error, 'reason_required');
  assert.equal((await admin.patch(`/admin/employees/${omar}`, { base_salary: 20000, pay_reason: 'Annual raise 2027' })).status, 200);
  const act = (await hr.get(`/admin/employees/${omar}/activity`)).body;
  assert.equal(act.salary[0].new_value, 20000); assert.equal(act.salary[0].reason, 'Annual raise 2027'); assert.ok(act.salary[0].changed_by_name);
  assert.ok(act.actions.some(a => a.action === 'employee.update' && a.actor));
  assert.ok(await db.get("SELECT 1 FROM notifications WHERE user_id = ? AND title = 'Your salary was updated'", omar));
  // other fields can still be edited without a reason
  assert.equal((await hr.patch(`/admin/employees/${omar}`, { title: 'Engineer' })).status, 200);
  // rejecting a request needs a reason
  const emp = await login('omar@hudoor.local');
  const rq = await emp.post('/requests', { type: 'remote', start_date: T.addDays(T.localDate(settings.get().timezone), 40), reason: 'Home' });
  assert.equal(rq.status, 201, JSON.stringify(rq.body));
  assert.equal((await hr.post(`/admin/requests/${rq.body.id}/review`, { decision: 'rejected' })).body.error, 'reason_required');
  assert.equal((await hr.post(`/admin/requests/${rq.body.id}/review`, { decision: 'rejected', note: 'Team is short' })).status, 200);
  // deleting a bonus needs a reason and the employee sees who added it
  const month = T.addDays(T.localDate(settings.get().timezone), 40).slice(0, 7);
  const b = await hr.post('/admin/payroll-adjustments', { user_id: omar, month, kind: 'bonus', amount: 500, reason: 'Great quarter' });
  const mine = (await emp.get('/me/pay-adjustments')).body.items.find(x => x.id === b.body.id);
  assert.ok(mine.created_by_name);
  assert.equal((await hr.post(`/admin/payroll-adjustments/${b.body.id}/delete`, {})).status, 400);
  assert.equal((await hr.post(`/admin/payroll-adjustments/${b.body.id}/delete`, { reason: 'Entered twice' })).status, 200);
  const del = await db.get("SELECT actor_id, target_user_id, meta FROM audit_logs WHERE action = 'payroll_adjustment.delete' ORDER BY id DESC LIMIT 1");
  assert.equal(del.target_user_id, omar); assert.match(del.meta, /Entered twice/);
});

test('nobody can act on their own money or attendance records', async () => {
  const hr = await login('hr@hudoor.local');
  const me = await uid('hr@hudoor.local');
  const month = T.addDays(T.localDate(settings.get().timezone), 40).slice(0, 7);
  const lt = (await db.get("SELECT id FROM leave_types WHERE code='annual'")).id;
  assert.equal((await hr.put(`/admin/employees/${me}/balances`, { leave_type_id: lt, period_key: month.slice(0, 4), entitled: 99, used: 0, reason: 'mine' })).status, 403);
  assert.equal((await hr.post('/admin/loans', { user_id: me, principal: 1000, installments: 2, start_month: month, note: 'for me' })).status, 403);
  assert.equal((await hr.post('/admin/penalties', { user_id: me, date: month + '-10', days: 1, reason: 'test' })).status, 403);
  const pid = await db.insert("INSERT INTO penalties(user_id, date, rule, reason, days) VALUES (?, ?, 'manual', 'x', 1)", me, month + '-11');
  assert.equal((await hr.post(`/admin/penalties/${pid}/waive`, { reason: 'my own' })).status, 403);
  // reading one's own profile in the admin panel is still fine
  assert.equal((await hr.get(`/admin/employees/${me}`)).status, 200);
});

test('the system administrator is a system account, not an employee, and cannot act on itself', async () => {
  const admin = await login('admin@hudoor.local');
  const me = await uid('admin@hudoor.local');
  const month = T.addDays(T.localDate(settings.get().timezone), 40).slice(0, 7);
  const refused = (r) => assert.ok([403, 404].includes(r.status), `expected refusal, got ${r.status} ${JSON.stringify(r.body)}`);
  // Not an employee: not in the employee list, payroll, directory; no employee app
  assert.ok(!(await admin.get('/admin/employees')).body.items.some(u => u.id === me));
  refused(await admin.get(`/admin/employees/${me}`));
  refused(await admin.patch(`/admin/employees/${me}`, { base_salary: 999999, pay_reason: 'raise for me' }));
  refused(await admin.put(`/admin/employees/${me}/permissions`, { permissions: ['audit.view'], reason: 'mine' }));
  refused(await admin.post('/admin/loans', { user_id: me, principal: 1000, installments: 2, start_month: month, note: 'for me' }));
  refused(await admin.post('/admin/penalties', { user_id: me, date: month + '-12', days: 1, reason: 'test' }));
  assert.equal((await admin.get('/attendance/today')).status, 403);
  assert.equal((await admin.get('/me/dashboard')).status, 403);
  assert.equal((await admin.post('/requests', { type: 'leave', start_date: month + '-12', reason: 'x' })).status, 403);
  const gen = await admin.post('/admin/payroll/generate', { month });
  const run = (await admin.get('/admin/payroll/' + gen.body.id)).body;
  assert.ok(!run.slips.some(x => x.user_id === me), 'no payslip for the system administrator');
  const emp = await login('mona@hudoor.local');
  assert.ok(!(await emp.get('/me/directory')).body.items.some(u => u.id === me));
  // Nobody can make another system administrator from the employee screens
  assert.equal((await admin.post('/admin/employees', { emp_code: 'X2', name: 'Second Admin', email: 'x2@x.com', role: 'admin' })).status, 400);
  assert.equal((await admin.patch('/admin/employees/' + await uid('hr@hudoor.local'), { role: 'admin' })).status, 400);
  // The administrator changes their own password like anyone else
  assert.equal((await admin.post('/auth/change-password', { current_password: 'Hudoor2026', new_password: 'Adm1n-New-Pass-2026' })).status, 200);
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', require('../server/lib/security').hashPassword('Hudoor2026'), me);
});

test('the developer manages the one system administrator account', async () => {
  const dev = await login('dev@hudoor.local');
  const admin = await login('admin@hudoor.local');
  const me = await uid('admin@hudoor.local');
  // Only the developer reaches this page
  assert.equal((await admin.get('/dev/admin-account')).status, 403);
  const cur = (await dev.get('/dev/admin-account')).body;
  assert.equal(cur.admin.id, me); assert.equal(cur.count, 1);
  // There can only be one
  const second = await dev.post('/dev/admin-account', { name: 'Another Admin', email: 'other-admin@x.com' });
  assert.equal(second.status, 409); assert.equal(second.body.error, 'admin_exists');
  await assert.rejects(db.run("INSERT INTO users(emp_code, name, email, password_hash, role) VALUES ('A2', 'A2', 'a2@x.com', 'x', 'admin')"));
  // Forgotten password: the developer sets a new one, the administrator must change it at next sign-in
  const r = await dev.post('/dev/admin-account/reset-password', { password: 'Temp-Admin-Pass-77' });
  assert.equal(r.status, 200);
  assert.equal((await admin.get('/admin/employees')).status, 401, 'old sessions are signed out');
  const again = client();
  const li = await again.post('/auth/login', { email: 'admin@hudoor.local', password: 'Temp-Admin-Pass-77' });
  assert.equal(li.status, 200); assert.equal(li.body.must_change_password, true);
  assert.equal((await again.post('/auth/change-password', { current_password: 'Temp-Admin-Pass-77', new_password: 'Hudoor2026-Admin' })).status, 200);
  assert.equal((await dev.patch('/dev/admin-account', { name: 'Ahmed Fathy (Admin)' })).status, 200);
  assert.ok(await db.get("SELECT 1 FROM audit_logs WHERE action = 'dev.admin_password_reset' AND entity_id = ?", String(me)));
  await db.run('UPDATE users SET password_hash = ?, name = ? WHERE id = ?', require('../server/lib/security').hashPassword('Hudoor2026'), 'Ahmed Fathy', me);
});

test('a forgotten employee password is reset by a manager; the employee must change it at next sign-in', async () => {
  const hr = await login('hr@hudoor.local');
  const target = await uid('mariam@hudoor.local');
  const r = await hr.post(`/admin/employees/${target}/reset-password`, { password: 'Mariam-Temp-2026' });
  assert.equal(r.status, 200); assert.equal(r.body.temporary_password, 'Mariam-Temp-2026');
  const c = client();
  const li = await c.post('/auth/login', { email: 'mariam@hudoor.local', password: 'Mariam-Temp-2026' });
  assert.equal(li.status, 200); assert.equal(li.body.must_change_password, true);
  assert.equal((await c.post('/auth/change-password', { current_password: 'Mariam-Temp-2026', new_password: 'Mariam-Own-2026' })).status, 200);
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', require('../server/lib/security').hashPassword('Hudoor2026'), target);
});

test('the developer can delete any record, only with a reason, and a full copy is kept', async () => {
  const dev = await login('dev@hudoor.local');
  const admin = await login('admin@hudoor.local');
  // A throwaway employee with linked records
  const tmp = await db.insert("INSERT INTO users(emp_code, name, email, password_hash, role) VALUES ('TMP-1', 'Temp Person', 'tmp1@x.com', 'secret-hash-value', 'employee')");
  const pen = await db.insert("INSERT INTO penalties(user_id, date, rule, reason, days) VALUES (?, '2026-01-05', 'manual', 'x', 1)", tmp);
  // Only the developer
  assert.equal((await admin.post('/dev/records/delete', { table: 'penalties', id: pen, reason: 'cleanup test' })).status, 403);
  // A reason is required
  assert.equal((await dev.post('/dev/records/delete', { table: 'penalties', id: pen })).status, 400);
  assert.equal((await dev.post('/dev/records/delete', { table: 'penalties', id: pen, reason: 'x' })).status, 400);
  // Unknown / protected tables are refused
  assert.equal((await dev.post('/dev/records/preview', { table: 'deleted_records', id: 1 })).body.error, 'invalid_table');
  assert.equal((await dev.post('/dev/records/preview', { table: 'users; drop table users', id: 1 })).body.error, 'invalid_table');
  // Preview shows what goes with it
  const pv = await dev.post('/dev/records/preview', { table: 'users', id: tmp });
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.equal(pv.body.row.password_hash, undefined, 'password hashes are never shown or kept');
  const del = await dev.post('/dev/records/delete', { table: 'users', id: tmp, reason: 'Test account created by mistake' });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  assert.equal(await db.get('SELECT 1 FROM users WHERE id = ?', tmp), undefined);
  const copies = await db.all('SELECT * FROM deleted_records WHERE batch = ? ORDER BY is_main DESC', del.body.batch);
  assert.equal(copies[0].table_name, 'users'); assert.equal(copies[0].reason, 'Test account created by mistake');
  assert.equal(copies[0].deleted_by, await uid('dev@hudoor.local'));
  assert.equal(copies[0].data.password_hash, undefined);
  assert.equal(copies[0].data.email, 'tmp1@x.com');
  if (await db.get("SELECT 1 FROM pg_constraint WHERE conname LIKE 'penalties_user_id%' AND confdeltype = 'c'")) {
    assert.ok(copies.some(x => x.table_name === 'penalties' && x.record_id === String(pen)), 'linked penalty copied too');
  }
  assert.ok(await db.get("SELECT 1 FROM audit_logs WHERE action = 'dev.record_deleted' AND entity_id = ?", String(tmp)));
  // The archive is listed and readable
  const arch = await dev.get('/dev/records/deleted');
  assert.ok(arch.body.items.some(x => x.batch === del.body.batch));
  assert.equal((await dev.get('/dev/records/deleted/' + del.body.batch)).body.items.length, copies.length);
  // The developer cannot delete their own account
  assert.equal((await dev.post('/dev/records/delete', { table: 'users', id: await uid('dev@hudoor.local'), reason: 'remove myself' })).status, 403);
});

test('the system administrator sets each person\'s permissions; only the admin sets up the basics', async () => {
  const admin = await login('admin@hudoor.local');
  const hr = await login('hr@hudoor.local');
  const hrId = await uid('hr@hudoor.local');
  const mona = await uid('mona@hudoor.local');
  // ready-made by role
  const me = (await hr.get('/auth/me')).body.user;
  assert.ok(me.permissions.includes('payroll.prepare')); assert.equal(me.is_admin, false);
  // HR cannot touch the basics or permissions
  assert.equal((await hr.post('/admin/shifts', { name: 'Night', start_time: '22:00', end_time: '06:00' })).status, 403);
  assert.equal((await hr.post('/admin/holidays', { date: '2027-01-07', name: 'Christmas' })).status, 403);
  assert.equal((await hr.put(`/admin/employees/${mona}/permissions`, { permissions: ['penalties.add'], reason: 'try' })).status, 403);
  assert.equal((await hr.patch(`/admin/employees/${mona}`, { role: 'manager' })).status, 403);
  // the admin removes payroll from HR: blocked at once, with a reason on record
  const hrPerms = me.permissions.filter(p => p !== 'payroll.prepare');
  assert.equal((await admin.put(`/admin/employees/${hrId}/permissions`, { permissions: hrPerms })).status, 400, 'reason required');
  assert.equal((await admin.put(`/admin/employees/${hrId}/permissions`, { permissions: hrPerms, reason: 'Payroll moves to finance' })).status, 200);
  assert.equal((await hr.get('/admin/payroll')).status, 403);
  // a plain employee given one permission can use just that
  const emp = await login('mona@hudoor.local');
  assert.equal((await emp.get('/admin/employees')).status, 403);
  assert.equal((await admin.put(`/admin/employees/${mona}/permissions`, { permissions: ['broadcast.send'], reason: 'Office announcements' })).status, 200);
  assert.equal((await emp.post('/admin/broadcast', { title: 'Hello', body: 'Meeting at 10' })).status, 200);
  assert.equal((await emp.get('/admin/payroll')).status, 403);
  // back to role defaults
  assert.equal((await admin.put(`/admin/employees/${hrId}/permissions`, { permissions: null, reason: 'Restore' })).status, 200);
  assert.equal((await hr.get('/admin/payroll')).status, 200);
  assert.ok(await db.get("SELECT 1 FROM audit_logs WHERE action = 'employee.permissions' AND target_user_id = ?", hrId));
});

// ------------------------------------------------------------------ final review fixes
test('deleting a person archives every record removed with them, including check-ins that point at their selfies', async () => {
  const dev = await login('dev@hudoor.local');
  const tmp = await db.insert("INSERT INTO users(emp_code, name, email, password_hash, role) VALUES ('TMP-2', 'Temp Two', 'tmp2@x.com', 'h', 'employee')");
  const fid = '11111111-2222-4333-8444-555555555555';
  await db.run("INSERT INTO files(id, owner_id, kind, rel_path, mime, size, sha256) VALUES (?, ?, 'selfie', 'selfie/2027/01/11111111-2222-4333-8444-555555555555.jpg', 'image/jpeg', 10, 'sha-tmp2')", fid, tmp);
  const att = await db.insert("INSERT INTO attendance(user_id, date, status, source, check_in_at, in_selfie_id) VALUES (?, '2027-01-04', 'present', 'app', '2027-01-04T07:00:00.000Z', ?)", tmp, fid);
  const brk = await db.insert("INSERT INTO breaks(attendance_id, user_id, start_at, end_at, minutes) VALUES (?, ?, '2027-01-04T10:00:00.000Z', '2027-01-04T10:15:00.000Z', 15)", att, tmp);
  const del = await dev.post('/dev/records/delete', { table: 'users', id: tmp, reason: 'Archive completeness test' });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const copies = await db.all('SELECT table_name, record_id FROM deleted_records WHERE batch = ?', del.body.batch);
  const has = (t, rid) => copies.some(x => x.table_name === t && x.record_id === String(rid));
  assert.ok(has('files', fid), 'selfie record archived');
  assert.ok(has('attendance', att), 'check-in archived even though it also pointed at the selfie');
  assert.ok(has('breaks', brk), 'break archived');
  assert.equal(await db.get('SELECT 1 FROM attendance WHERE id = ?', att), undefined);
});

test('a permission excuses only the minutes it covers', async () => {
  const R = require('../server/lib/requests');
  const penalties = require('../server/lib/penalties');
  const yid = await uid('youssef@hudoor.local');
  const hr = { id: await uid('hr@hudoor.local') };
  const shift = await db.insert("INSERT INTO shifts(name, start_time, end_time, grace_minutes, open_before_minutes) VALUES ('Perm test', '09:00', '17:00', 10, 60)");
  const day = async (date, lateMin) => {
    const sc = await db.insert('INSERT INTO schedules(user_id, shift_id, date) VALUES (?,?,?)', yid, shift, date);
    const a = await db.insert("INSERT INTO attendance(user_id, schedule_id, date, status, source, check_in_at, late_minutes) VALUES (?,?,?, 'late', 'app', ?, ?)",
      yid, sc, date, T.zonedToUtc(settings.get().timezone, date, '09:00').toISOString(), lateMin);
    await penalties.applyLate(yid, a, date, lateMin);
    const rq = await db.insert(`INSERT INTO requests(user_id, type, start_date, end_date, start_time, end_time, hours, reason, payload)
      VALUES (?, 'permission', ?, ?, '09:00', '10:00', 1, 'Doctor visit', '{"kind":"late_arrival"}')`, yid, date, date);
    await R.review(rq, hr, 'approved');
    return await db.all("SELECT days, status FROM penalties WHERE attendance_id = ? AND rule = 'late' ORDER BY id", a);
  };
  // 3 hours late with a 1-hour permission: 2 hours are still late → a penalty remains
  let p = await day('2027-05-14', 180);
  assert.equal(p[0].status, 'waived');
  assert.ok(p.some(x => x.status === 'active' && x.days === 1), JSON.stringify(p));
  // 50 minutes late with a 1-hour permission: fully covered
  p = await day('2027-05-17', 50);
  assert.ok(p.length && p.every(x => x.status === 'waived'), JSON.stringify(p));
});

test('editing attendance re-assesses late, early-leave and absence penalties', async () => {
  const hrc = await login('hr@hudoor.local');
  const yid = await uid('youssef@hudoor.local');
  const shift = await db.insert("INSERT INTO shifts(name, start_time, end_time, grace_minutes, open_before_minutes) VALUES ('Edit test', '09:00', '17:00', 10, 60)");
  const sc = await db.insert("INSERT INTO schedules(user_id, shift_id, date) VALUES (?, ?, '2027-05-13')", yid, shift);
  const a = await db.insert("INSERT INTO attendance(user_id, schedule_id, date, status, source) VALUES (?, ?, '2027-05-13', 'absent', 'system')", yid, sc);
  await require('../server/lib/penalties').add({ userId: yid, attendanceId: a, date: '2027-05-13', rule: 'absence', reason: 'Absent without leave', days: 1 });
  let r = await hrc.patch('/admin/attendance/' + a, { status: 'present', check_in_time: '09:40', check_out_time: '16:30', notes: 'Phone was broken, seen on camera' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pens = async () => await db.all('SELECT rule, status, days FROM penalties WHERE attendance_id = ? ORDER BY id', a);
  let p = await pens();
  assert.equal(p.find(x => x.rule === 'absence').status, 'waived');
  assert.ok(p.some(x => x.rule === 'late' && x.status === 'active' && x.days === 0.5), JSON.stringify(p));
  assert.ok(p.some(x => x.rule === 'early_leave' && x.status === 'active'), JSON.stringify(p));
  const row = await db.get('SELECT late_minutes, early_leave_minutes FROM attendance WHERE id = ?', a);
  assert.equal(row.late_minutes, 40); assert.equal(row.early_leave_minutes, 30);
  // Saving again with the same times (only the note changes) adds nothing
  const before = (await pens()).length;
  r = await hrc.patch('/admin/attendance/' + a, { check_in_time: '09:40', check_out_time: '16:30', notes: 'Note corrected only' });
  assert.equal(r.status, 200); assert.equal((await pens()).length, before);
  // A penalty excused by hand stays excused when the times change again
  await db.run("UPDATE penalties SET status = 'waived', waive_reason = 'Excused by HR' WHERE attendance_id = ? AND rule = 'late' AND status = 'active'", a);
  r = await hrc.patch('/admin/attendance/' + a, { check_in_time: '09:45', check_out_time: '16:30', notes: 'Exact time from the camera' });
  assert.equal(r.status, 200);
  assert.ok(!(await pens()).some(x => x.rule === 'late' && x.status === 'active'));
});

test('review fixes: own advance, half-created accounts, pay-item notice, manager choice, admin inbox, final pay', async () => {
  const admin = await login('admin@hudoor.local');
  const hrc = await login('hr@hudoor.local');
  const hid = await uid('hr@hudoor.local');
  const nour = await uid('nour@hudoor.local');
  // An HR person allowed to cancel advances still cannot cancel their own
  const P = require('../server/lib/perms');
  await db.run('UPDATE users SET permissions = ? WHERE id = ?', JSON.stringify([...P.ROLE_DEFAULTS.hr, 'loans.cancel']), hid);
  const own = await db.insert("INSERT INTO loans(user_id, principal, installments, installment_amount, start_month, note) VALUES (?, 3000, 3, 1000, '2027-08', 'own')", hid);
  const other = await db.insert("INSERT INTO loans(user_id, principal, installments, installment_amount, start_month, note) VALUES (?, 3000, 3, 1000, '2027-08', 'other')", nour);
  assert.equal((await hrc.post(`/admin/loans/${own}/cancel`, { reason: 'trying my own' })).status, 403);
  assert.equal((await db.get('SELECT status FROM loans WHERE id = ?', own)).status, 'active');
  assert.equal((await hrc.post(`/admin/loans/${other}/cancel`, { reason: 'paid in cash' })).status, 200);
  assert.equal((await hrc.post(`/admin/loans/${other}/cancel`, { reason: 'twice' })).status, 400);
  await db.run('UPDATE users SET permissions = NULL WHERE id = ?', hid);
  // A bad second work place leaves no half-created account behind
  const loc = (await db.get("SELECT id FROM locations WHERE name = 'Badr'")).id;
  const r = await admin.post('/admin/employees', { emp_code: 'TX-1', name: 'Tx Person', email: 'tx1@x.com', role: 'employee', location_ids: [loc, 999999] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await db.get("SELECT 1 FROM users WHERE email = 'tx1@x.com'"), undefined);
  // HR records a bonus: the employee is told
  const b = await hrc.post('/admin/payroll-adjustments', { user_id: nour, month: '2027-09', kind: 'bonus', amount: 250, reason: 'Great quarter' });
  assert.equal(b.status, 201, JSON.stringify(b.body)); assert.equal(b.body.status, 'approved');
  assert.ok(await db.get("SELECT 1 FROM notifications WHERE user_id = ? AND title = 'You received a bonus'", nour));
  // The system administrator / developer cannot be anyone's manager
  const aid = await uid('admin@hudoor.local');
  assert.equal((await admin.patch('/admin/employees/' + nour, { manager_id: aid })).body.error, 'invalid_manager');
  // The administrator has no inbox, so nothing is addressed to them
  assert.ok(!(await P.holders('all.view')).includes(aid));
  // Someone who left with no attendance that month still gets their final dues on a payslip
  const gone = await db.insert("INSERT INTO users(emp_code, name, email, password_hash, role, status, base_salary) VALUES ('GONE-1', 'Gone', 'gone@x.com', 'h', 'employee', 'inactive', 6000)");
  await db.run("INSERT INTO payroll_adjustments(user_id, month, kind, amount, reason, status) VALUES (?, '2027-10', 'bonus', 900, 'End of service: 3 unused leave day(s)', 'approved')", gone);
  const run = await require('../server/lib/payroll').generate('2027-10', aid);
  assert.ok(await db.get('SELECT 1 FROM payslips WHERE run_id = ? AND user_id = ? AND bonuses = 900', run.id, gone));
});

test('a shift must have a work place, and nobody signs in from anywhere', async () => {
  const admin = await login('admin@hudoor.local');
  let r = await admin.post('/admin/shifts', { name: 'No place', start_time: '09:00', end_time: '17:00' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  r = await admin.post('/admin/shifts', { name: 'No place 2', start_time: '09:00', end_time: '17:00', location_ids: [] });
  assert.equal(r.status, 400);
  // A shift left without any place (e.g. from old data) refuses the sign-in
  const c = await login('omar@hudoor.local');
  const sid = await openShiftFor('omar@hudoor.local');
  const shift = (await db.get('SELECT shift_id FROM schedules WHERE id = ?', sid)).shift_id;
  await db.run('DELETE FROM shift_locations WHERE shift_id = ?', shift);
  await db.run('DELETE FROM user_locations WHERE user_id = ?', await uid('omar@hudoor.local'));
  await db.run("INSERT INTO devices(user_id, device_hash, label, status) VALUES (?, ?, 'Phone', 'approved') ON CONFLICT DO NOTHING",
    await uid('omar@hudoor.local'), require('../server/lib/security').sha256(`${await uid('omar@hudoor.local')}:dev_omar_phone_0000000009`));
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  r = await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id: 'dev_omar_phone_0000000009', ...BADR, accuracy: 15, selfie: jpeg() });
  assert.equal(r.body.error, 'no_location', JSON.stringify(r.body));
});

test('joining or leaving mid-month: paid working days, and the weekly day off only for complete weeks; no leave payout', async () => {
  const { employedDays } = require('../server/lib/payroll');
  const wk = [5, 6]; // Friday + Saturday off → the week runs Sunday to Saturday
  // November 2027: Mon 1 … Tue 30. Leaves on Wed 17 (status inactive).
  let e = employedDays({ status: 'inactive', contract_end_date: '2027-11-17' }, '2027-11', wk);
  // Working days 1–17 (Sun–Thu): 13. Weekends inside complete weeks: Fri 5/Sat 6 (week Oct 31–Nov 6), 12/13 → 4. Week 14–20 is incomplete → 0.
  assert.equal(e.paid, 17);
  // Leaves on Sat 13, end of a complete week → its weekend counts
  e = employedDays({ status: 'inactive', contract_end_date: '2027-11-13' }, '2027-11', wk);
  assert.equal(e.paid, 13);
  // Joins on Wed 3: week Oct 31–Nov 6 is incomplete, so Fri 5/Sat 6 are not paid
  e = employedDays({ status: 'active', hire_date: '2027-11-03' }, '2027-11', wk);
  assert.equal(e.paid, 28 - 2);
  assert.equal(employedDays({ status: 'active', hire_date: '2020-01-01' }, '2027-11', wk).full, true);
  // The settlement itself pays no leave balance
  const hr = await login('hr@hudoor.local');
  const p = (await hr.get(`/admin/employees/${await uid('nour@hudoor.local')}/settlement?last_day=2027-11-30`)).body;
  assert.equal(p.leave_days, 0); assert.equal(p.leave_amount, 0);
});

test('leaving on the last day of the month is a complete month: full pay with all the month\'s days off', async () => {
  const { employedDays } = require('../server/lib/payroll');
  assert.equal(employedDays({ status: 'inactive', contract_end_date: '2027-11-30' }, '2027-11', [5, 6]).full, true);
});
