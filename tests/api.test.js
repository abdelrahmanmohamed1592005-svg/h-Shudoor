'use strict';
// End-to-end API tests against a fresh database. Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hudoor-test-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = dir;
process.env.SEED_PASSWORD = 'Hudoor2026';

const { execFileSync } = require('child_process');
execFileSync(process.execPath, [path.join(__dirname, '..', 'server', 'db', 'seed.js')], { env: process.env, stdio: 'ignore' });
const { createApp } = require('../server/index');
const db = require('../server/db');
const T = require('../server/lib/time');
const settings = require('../server/lib/settings');

let server, base;
before(async () => { server = createApp().listen(0); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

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
  return { get: (u) => call('GET', u), post: (u, b, h) => call('POST', u, b ?? {}, h), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), del: (u) => call('DELETE', u) };
}
async function login(email) { const c = client(); const r = await c.post('/auth/login', { email, password: 'Hudoor2026' }); assert.equal(r.status, 200, JSON.stringify(r.body)); return c; }
const uid = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
// Minimal valid JPEG bytes (unique per call so the duplicate check doesn't trigger)
let n = 0;
const jpeg = () => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`selfie-${n++}-`.repeat(600)), Buffer.from([0xff, 0xd9])]).toString('base64');
const BADR = { lat: 30.1366, lng: 31.7127 };

/** Create a shift for "now" so check-in is open regardless of when the tests run. */
function openShiftFor(email) {
  const tz = settings.get().timezone;
  const now = new Date();
  const start = T.localTime(tz, new Date(now.getTime() - 30 * 60e3));
  const end = T.localTime(tz, new Date(now.getTime() + 4 * 3600e3));
  const loc = db.prepare("SELECT id FROM locations WHERE name = 'Badr'").get().id;
  const sid = db.prepare('INSERT INTO shifts(name, start_time, end_time, grace_minutes, open_before_minutes, location_id) VALUES (?,?,?,?,?,?)').run('Test ' + n++, start, end, 5, 60, loc).lastInsertRowid;
  const date = T.localDate(tz, new Date(now.getTime() - 30 * 60e3));
  db.prepare('DELETE FROM schedules WHERE user_id = ? AND date = ?').run(uid(email), date);
  return db.prepare('INSERT INTO schedules(user_id, shift_id, date) VALUES (?,?,?)').run(uid(email), sid, date).lastInsertRowid;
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
  db.prepare("UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE email = 'youssef@hudoor.local'").run();
});

test('full sign-in / sign-out with geofence, selfie, nonce and device binding', async () => {
  const c = await login('mona@hudoor.local');
  const sid = openShiftFor('mona@hudoor.local');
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
  const replay = await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id, ...BADR, accuracy: 15, selfie: jpeg() });
  assert.equal(replay.body.error, 'challenge_invalid');
  // second sign-in for the same shift
  r = await punch('in'); assert.equal(r.status, 409);
  // late by ~30 min with 5 min grace → late + penalty
  assert.ok(ok.body.attendance.late_minutes >= 25);
  assert.ok(db.prepare("SELECT 1 FROM penalties WHERE attendance_id = ? AND rule = 'late'").get(ok.body.attendance.id));
  // a second phone is held for approval
  db.prepare("UPDATE attendance SET check_in_at = ? WHERE id = ?").run(new Date(Date.now() - 3 * 3600e3).toISOString(), ok.body.attendance.id);
  const { body: { nonce: n2 } } = await c.post('/attendance/challenge', { purpose: 'out' });
  r = await c.post('/attendance/check-out', { schedule_id: sid, nonce: n2, device_id: 'another_phone_00000000001', ...BADR, accuracy: 15, selfie: jpeg() });
  assert.equal(r.body.error, 'device_pending');
  const same = jpeg();
  let { body: { nonce: n3 } } = await c.post('/attendance/challenge', { purpose: 'out' });
  r = await c.post('/attendance/check-out', { schedule_id: sid, nonce: n3, device_id, ...BADR, accuracy: 15, selfie: same });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.attendance.out_selfie_id);
  assert.ok(r.body.attendance.worked_minutes > 0);
  // selfies are private: another employee cannot fetch them
  const other = await login('omar@hudoor.local');
  assert.equal((await other.get('/files/' + ok.body.attendance.in_selfie_id)).status, 404);
  assert.equal((await c.get('/files/' + ok.body.attendance.in_selfie_id)).status, 200);
  const mgr = await login('manager@hudoor.local');
  assert.equal((await mgr.get('/files/' + ok.body.attendance.in_selfie_id)).status, 200);
});

test('duplicate selfie bytes are refused', async () => {
  const c = await login('nour@hudoor.local');
  const sid = openShiftFor('nour@hudoor.local');
  const pic = jpeg();
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  assert.equal((await c.post('/attendance/check-in', { schedule_id: sid, nonce, device_id: 'nour_phone_00000000000001', ...BADR, accuracy: 10, selfie: pic })).status, 200);
  db.prepare("UPDATE attendance SET check_in_at = ? WHERE schedule_id = ?").run(new Date(Date.now() - 2 * 3600e3).toISOString(), sid);
  const { body: { nonce: n2 } } = await c.post('/attendance/challenge', { purpose: 'out' });
  const r = await c.post('/attendance/check-out', { schedule_id: sid, nonce: n2, device_id: 'nour_phone_00000000000001', ...BADR, accuracy: 10, selfie: pic });
  assert.equal(r.body.error, 'duplicate_selfie');
});

test('employees cannot reach admin APIs or other people\'s data', async () => {
  const c = await login('mona@hudoor.local');
  assert.equal((await c.get('/admin/overview')).status, 403);
  assert.equal((await c.get('/dev/health')).status, 403);
  const omarSched = db.prepare('SELECT id FROM schedules WHERE user_id = ? LIMIT 1').get(uid('omar@hudoor.local')).id;
  const { body: { nonce } } = await c.post('/attendance/challenge', { purpose: 'in' });
  const r = await c.post('/attendance/check-in', { schedule_id: omarSched, nonce, device_id: 'dev_mona_phone_0000000001', ...BADR, accuracy: 10, selfie: jpeg() });
  assert.equal(r.status, 404);
  const req = db.prepare('SELECT id FROM requests WHERE user_id != ? LIMIT 1').get(uid('mona@hudoor.local')).id;
  assert.equal((await c.post(`/requests/${req}/cancel`)).status, 409);
});

test('managers see only their team and cannot escalate privileges', async () => {
  const m = await login('manager@hudoor.local');
  const list = (await m.get('/admin/employees')).body.items.map(u => u.email);
  assert.ok(list.includes('mona@hudoor.local'));
  assert.ok(!list.includes('youssef@hudoor.local'), 'finance employee is not in the manager team');
  assert.equal((await m.get('/admin/employees/' + uid('youssef@hudoor.local'))).status, 403);
  assert.equal((await m.patch('/admin/employees/' + uid('mona@hudoor.local'), { base_salary: 99999 })).status, 403);
  assert.equal((await m.get('/admin/payroll')).status, 403);
  assert.equal(((await m.get('/admin/employees/' + uid('mona@hudoor.local'))).body.user.base_salary), undefined, 'salary hidden from managers');
  const hr = await login('hr@hudoor.local');
  assert.equal((await hr.post('/admin/employees', { emp_code: 'X1', name: 'Bad Admin', email: 'x1@x.com', role: 'admin' })).status, 403);
  assert.equal((await hr.patch('/admin/employees/' + uid('hr@hudoor.local'), { base_salary: 1e6 })).status, 403);
});

test('manager approves team leave; balance is deducted; self-approval blocked', async () => {
  const emp = await login('omar@hudoor.local');
  const tz = settings.get().timezone;
  let d = T.addDays(T.localDate(tz), 20); while ([5, 6].includes(T.weekday(d))) d = T.addDays(d, 1);
  const lt = db.prepare("SELECT id FROM leave_types WHERE code='annual'").get().id;
  const before = (await emp.get('/me/dashboard')).body.balances.find(b => b.code === 'annual').remaining;
  const c = await emp.post('/requests', { type: 'leave', leave_type_id: lt, start_date: d, end_date: d, reason: 'Personal errand' });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const m = await login('manager@hudoor.local');
  assert.equal((await m.post(`/admin/requests/${c.body.id}/review`, { decision: 'approved' })).status, 200);
  const after = (await emp.get('/me/dashboard')).body.balances.find(b => b.code === 'annual').remaining;
  assert.equal(before - after, 1);
  // reviewing twice is refused
  assert.equal((await m.post(`/admin/requests/${c.body.id}/review`, { decision: 'rejected' })).status, 409);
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
  const hr = await login('hr@hudoor.local');
  assert.equal((await hr.post(`/admin/requests/${r.body.id}/review`, { decision: 'approved' })).status, 200);
  const month = today.slice(0, 7);
  const gen = await hr.post('/admin/payroll/generate', { month });
  const run = (await hr.get('/admin/payroll/' + gen.body.id)).body;
  const slip = run.slips.find(s => s.user_id === uid('mona@hudoor.local'));
  assert.ok(slip.claims >= 2000);
  assert.equal(+(slip.gross - slip.penalty_deduction - slip.absence_deduction - slip.unpaid_leave_deduction - slip.other_deductions - slip.social_insurance - slip.income_tax - slip.loan_deduction).toFixed(2), slip.net);
});

test('bonus proposals need HR approval; advances are repaid; finalized months are locked', async () => {
  const today = T.localDate(settings.get().timezone);
  const month = today.slice(0, 7);
  const m = await login('manager@hudoor.local');
  const prop = await m.post('/admin/payroll-adjustments', { user_id: uid('omar@hudoor.local'), month, kind: 'bonus', amount: 777, reason: 'Great site report' });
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
  const loan = db.prepare('SELECT * FROM loans WHERE request_id = ?').get(adv.body.id);
  assert.equal(loan.installment_amount, 1000);
  assert.ok(loan.start_month > month);

  // generate the month: bonus included
  const gen = await hr.post('/admin/payroll/generate', { month });
  let slip = (await hr.get('/admin/payroll/' + gen.body.id)).body.slips.find(s => s.user_id === uid('omar@hudoor.local'));
  assert.ok(slip.bonuses >= 777);
  // HR cannot finalize; admin can
  assert.equal((await hr.post(`/admin/payroll/${gen.body.id}/finalize`)).status, 403);
  const admin = await login('admin@hudoor.local');
  assert.equal((await admin.post(`/admin/payroll/${gen.body.id}/finalize`)).status, 200);
  // locked: no recalculation, no new pay items, no waiving penalties, no attendance edits in that month
  assert.equal((await hr.post('/admin/payroll/generate', { month })).status, 409);
  assert.equal((await hr.post('/admin/payroll-adjustments', { user_id: uid('omar@hudoor.local'), month, kind: 'bonus', amount: 1, reason: 'sneaky' })).status, 409);
  const pen = db.prepare("SELECT id FROM penalties WHERE status='active' AND date LIKE ? LIMIT 1").get(month + '%');
  if (pen) assert.equal((await hr.post(`/admin/penalties/${pen.id}/waive`, { reason: 'please' })).status, 409);
  const att = db.prepare('SELECT id FROM attendance WHERE date LIKE ? LIMIT 1').get(month + '%');
  assert.equal((await hr.patch('/admin/attendance/' + att.id, { status: 'present', notes: 'fix' })).status, 409);
  // the employee now sees the payslip
  const slips = (await emp.get('/me/payslips')).body.items;
  assert.ok(slips.some(s => s.month === month));
  // seeded loan (6000 over 3, starting this month) got its first installment booked
  const seeded = db.prepare("SELECT * FROM loans WHERE note LIKE 'Salary advance — family%'").get();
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
  const a = markAbsences(); const b = markAbsences();
  assert.equal(b.absent + b.leave + b.holiday, 0);
  assert.ok(a);
});

test('read-only SQL console refuses writes and hides secrets', async () => {
  const d = await login('dev@hudoor.local');
  assert.equal((await d.post('/dev/sql', { sql: "UPDATE users SET role='admin'" })).status, 400);
  const r = await d.post('/dev/sql', { sql: 'SELECT * FROM users LIMIT 1' });
  assert.equal(r.body.rows[0].password_hash, '[redacted]');
});

test('salary payout is recorded once and confirmed by the employee; settlement closes the account', async () => {
  const month = T.localDate(settings.get().timezone).slice(0, 7);
  const run = db.prepare("SELECT id FROM payroll_runs WHERE month = ? AND status = 'finalized'").get(month);
  const hr = await login('hr@hudoor.local');
  const slip = db.prepare('SELECT id, user_id FROM payslips WHERE run_id = ? AND user_id = ?').get(run.id, uid('omar@hudoor.local'));
  const own = db.prepare('SELECT id FROM payslips WHERE run_id = ? AND user_id = ?').get(run.id, uid('hr@hudoor.local'));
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
  const prev = (await hr.get(`/admin/employees/${uid('mariam@hudoor.local')}/settlement?last_day=${today}`)).body;
  assert.ok(prev.leave_days >= 0 && typeof prev.net === 'number');
  // settling into a finalized month is refused
  assert.equal((await hr.post(`/admin/employees/${uid('mariam@hudoor.local')}/settlement`, { last_day: today, reason: 'Resigned' })).status, 409);
});

test('field check-ins need an active sign-in, a live selfie and are visible to the manager', async () => {
  const email = 'omar@hudoor.local';
  const c = await login(email);
  const sid = openShiftFor(email);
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
  const att = db.prepare('SELECT id FROM attendance WHERE schedule_id = ?').get(sid).id;
  const hr = await login('hr@hudoor.local');
  const det = await hr.get('/admin/attendance/' + att);
  assert.equal(det.body.visits.length, 1);
  // Employees only see approved pay adjustments
  const adj = await c.get('/me/pay-adjustments');
  assert.ok(adj.body.items.every(a => ['bonus', 'deduction'].includes(a.kind)));
});
