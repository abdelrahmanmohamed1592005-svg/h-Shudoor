'use strict';
// Core attendance engine: schedule state, geofenced (one or more allowed locations) + selfie check-in/out, breaks.
const db = require('../db');
const settings = require('./settings');
const T = require('./time');
const { distanceM } = require('./geo');
const { sha256, randomToken } = require('./security');
const { bad, forbidden, conflict, notFound, HttpError } = require('./errors');
const { saveDataUrl } = require('./files');
const penalties = require('./penalties');
const { notify } = require('./notify');
const config = require('../config');

const tz = () => settings.get().timezone;

const SCHEDULE_SQL = `
  SELECT sc.id, sc.user_id, sc.date, sc.shift_id, s.name AS shift_name, s.start_time, s.end_time, s.grace_minutes,
         s.open_before_minutes, s.break_minutes, s.color,
         COALESCE(sc.location_id, s.location_id) AS location_id, sc.location_id AS override_location_id,
         l.name AS location_name, l.lat AS location_lat, l.lng AS location_lng, l.radius_m AS location_radius
  FROM schedules sc JOIN shifts s ON s.id = sc.shift_id
  LEFT JOIN locations l ON l.id = COALESCE(sc.location_id, s.location_id)`;

const coveringRequest = async (userId, date, type) => await db.get(`
  SELECT * FROM requests WHERE user_id = ? AND type = ? AND status = 'approved'
   AND start_date <= ? AND COALESCE(end_date, start_date) >= ? LIMIT 1`, userId, type, date, date);
const isHoliday = async (date) => await db.get('SELECT name FROM holidays WHERE date = ?', date);

async function openBreak(attId) {
  return await db.get('SELECT * FROM breaks WHERE attendance_id = ? AND end_at IS NULL', attId);
}

/**
 * Places this person may sign in from for this shift: a location fixed on the roster for that day wins;
 * otherwise every location of the shift plus the employee's own extra locations.
 */
async function allowedLocations(sc) {
  const rows = await db.all(`SELECT DISTINCT l.id, l.name, l.lat, l.lng, l.radius_m, l.active FROM locations l WHERE (
      (?::int IS NOT NULL AND l.id = ?)
      OR (?::int IS NULL AND (l.id IN (SELECT location_id FROM shift_locations WHERE shift_id = ?)
                         OR l.id IN (SELECT location_id FROM user_locations WHERE user_id = ?)))
    ) ORDER BY l.name`, sc.override_location_id, sc.override_location_id, sc.override_location_id, sc.shift_id, sc.user_id);
  const active = rows.filter(l => l.active).map(({ active: _a, ...l }) => l);
  // Places were set but all were switched off: never fall back to "anywhere".
  active.configured = rows.length > 0;
  return active;
}

/** Work out what the employee can do with a scheduled shift right now. */
async function describe(sc, now = new Date()) {
  const locations = await allowedLocations(sc);
  const { start, end } = T.shiftWindow(tz(), sc.date, sc);
  const opensAt = new Date(start.getTime() - sc.open_before_minutes * 60e3);
  const att = await db.get('SELECT * FROM attendance WHERE schedule_id = ?', sc.id);
  let state;
  if (att?.status === 'leave') state = 'leave';
  else if (att?.status === 'holiday') state = 'holiday';
  else if (att?.status === 'absent') state = 'absent';
  else if (att?.check_out_at) state = 'completed';
  else if (att?.check_in_at) state = await openBreak(att.id) ? 'on_break' : 'signed_in';
  else if (now < opensAt) state = 'upcoming';
  else if (now <= end) state = 'open';
  else state = 'missed';
  const breaks = att ? await db.all('SELECT id, start_at, end_at, minutes FROM breaks WHERE attendance_id = ? ORDER BY id', att.id) : [];
  return {
    schedule_id: sc.id, date: sc.date, shift: { id: sc.shift_id, name: sc.shift_name, start_time: sc.start_time, end_time: sc.end_time,
      grace_minutes: sc.grace_minutes, break_minutes: sc.break_minutes, color: sc.color },
    locations, location: locations[0] || null,
    starts_at: start.toISOString(), ends_at: end.toISOString(), opens_at: opensAt.toISOString(),
    state,
    remote: !!await coveringRequest(sc.user_id, sc.date, 'remote'),
    leave: !!await coveringRequest(sc.user_id, sc.date, 'leave'),
    holiday: (await isHoliday(sc.date))?.name || null,
    attendance: att ? publicAttendance(att) : null,
    breaks,
  };
}

function publicAttendance(a) {
  return {
    id: a.id, date: a.date, status: a.status, source: a.source,
    check_in_at: a.check_in_at, check_out_at: a.check_out_at,
    in_distance_m: a.in_distance_m, out_distance_m: a.out_distance_m,
    in_selfie_id: a.in_selfie_id, out_selfie_id: a.out_selfie_id,
    in_location_id: a.in_location_id, out_location_id: a.out_location_id,
    late_minutes: a.late_minutes, early_leave_minutes: a.early_leave_minutes,
    break_minutes: a.break_minutes, worked_minutes: a.worked_minutes,
    flags: JSON.parse(a.flags || '[]'),
  };
}

async function schedulesForDate(userId, date) {
  const rows = (await db.all(`${SCHEDULE_SQL} WHERE sc.user_id = ? AND sc.date = ? ORDER BY s.start_time`, userId, date));
  const out = [];
  for (const s of rows) out.push(await describe(s));
  return out;
}

/** Shifts the user can act on now: today's plus yesterday's overnight shift if still running. */
async function actionable(userId) {
  const today = T.localDate(tz());
  const list = await schedulesForDate(userId, today);
  const yesterday = (await schedulesForDate(userId, T.addDays(today, -1)))
    .filter(s => ['signed_in', 'on_break'].includes(s.state) || (s.state === 'open' && new Date(s.ends_at) > new Date()));
  return [...yesterday, ...list];
}

async function issueChallenge(userId, purpose) {
  const nonce = randomToken(24);
  await db.run('DELETE FROM checkin_challenges WHERE user_id = ? AND (used = 1 OR expires_at < ?)', userId, T.nowIso());
  await db.run('INSERT INTO checkin_challenges(nonce_hash, user_id, purpose, expires_at) VALUES (?,?,?,?)', sha256(nonce), userId, purpose, new Date(Date.now() + 3 * 60e3).toISOString());
  return { nonce, expires_in: 180 };
}

async function consumeChallenge(userId, nonce, purpose) {
  const r = await db.run(`UPDATE checkin_challenges SET used = 1
     WHERE nonce_hash = ? AND user_id = ? AND purpose = ? AND used = 0 AND expires_at > ?`, sha256(String(nonce || '')), userId, purpose, T.nowIso());
  if (r.changes !== 1) throw bad('challenge_invalid', 'This check-in session expired. Please try again.');
}

/** Find or register the phone/browser; enforces device binding. */
async function resolveDevice(user, deviceId, req) {
  const cfg = settings.get().attendance;
  const hash = sha256(`${user.id}:${deviceId}`);
  const ua = String(req.get('user-agent') || '').slice(0, 300);
  let dev = await db.get('SELECT * FROM devices WHERE user_id = ? AND device_hash = ?', user.id, hash);
  let isNew = false;
  if (!dev) {
    isNew = true;
    const approved = (await db.get("SELECT COUNT(*) n FROM devices WHERE user_id = ? AND status = 'approved'", user.id)).n;
    const status = !cfg.device_binding || approved === 0 ? 'approved' : 'pending';
    const id = await db.insert('INSERT INTO devices(user_id, device_hash, label, user_agent, status) VALUES (?,?,?,?,?)', user.id, hash, labelFromUa(ua), ua, status);
    dev = await db.get('SELECT * FROM devices WHERE id = ?', id);
    if (status === 'pending') {
      for (const hid of await require('./perms').holders('all.view', 'employees.security')) {
        await notify(hid, `New device for ${user.name}`, `${dev.label} is waiting for approval`, '/admin/#/employees/' + user.id);
      }
    }
  } else {
    await db.run('UPDATE devices SET last_seen_at = ?, user_agent = ? WHERE id = ?', T.nowIso(), ua, dev.id);
  }
  if (cfg.device_binding && dev.status === 'blocked') throw forbidden('This device is blocked. Contact HR.');
  if (cfg.device_binding && dev.status === 'pending') {
    throw new HttpError(403, 'device_pending', 'This phone is not approved yet. HR has been asked to approve it.');
  }
  return { dev, isNew };
}

function labelFromUa(ua) {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return (/;\s*([^;)]+)\s+Build/.exec(ua)?.[1] || 'Android phone').slice(0, 60);
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Mac OS X/.test(ua)) return 'Mac';
  return 'Browser';
}

/** Validate a GPS fix against the shift location and detect anomalies. */
async function checkPosition(user, sc, pos, remote) {
  const cfg = settings.get().attendance;
  const flags = [];
  if (!(pos.accuracy > 0) || pos.accuracy > cfg.max_gps_accuracy_m) {
    throw bad('low_accuracy', `GPS accuracy is too low (${Math.round(pos.accuracy)} m). Move to an open area and retry.`);
  }
  // Inside ANY of the allowed locations is fine; we record the one used (or the nearest).
  let distance = null; let locationId = null;
  const locs = sc.locations || [];
  if (!remote && !locs.length && sc.locations?.configured) {
    throw bad('no_active_location', 'The work location of this shift is switched off. Ask your administrator.');
  }
  if (locs.length) {
    const ranked = locs.map(l => ({ ...l, d: Math.round(distanceM(pos.lat, pos.lng, l.lat, l.lng)) }))
      .sort((a, b) => (a.d - a.radius_m) - (b.d - b.radius_m));
    const best = ranked.find(l => l.d <= l.radius_m) || ranked.sort((a, b) => a.d - b.d)[0];
    distance = best.d; locationId = best.id;
    if (!remote && best.d > best.radius_m) {
      if (!cfg.allow_outside_geofence) {
        throw bad('outside_geofence', `You are ${best.d} m away from ${best.name}. You must be within ${best.radius_m} m.`, { distance: best.d, radius: best.radius_m, place: best.name });
      }
      flags.push('outside_geofence');
    }
  }
  if (remote) flags.push('remote');
  // Impossible travel: compare against the user's previous recorded fix.
  const last = await db.get(`
    SELECT lat, lng, at FROM (
      SELECT in_lat lat, in_lng lng, check_in_at at FROM attendance WHERE user_id = ? AND in_lat IS NOT NULL
      UNION ALL SELECT out_lat, out_lng, check_out_at FROM attendance WHERE user_id = ? AND out_lat IS NOT NULL
    ) ORDER BY at DESC LIMIT 1`, user.id, user.id);
  if (last) {
    const hours = (Date.now() - new Date(last.at)) / 3600e3;
    const km = distanceM(pos.lat, pos.lng, last.lat, last.lng) / 1000;
    if (km > 1 && hours > 0 && km / hours > cfg.max_travel_speed_kmh) flags.push('impossible_travel');
  }
  return { distance, flags, locationId };
}

async function saveSelfie(userId, dataUrl, required) {
  if (!dataUrl) {
    if (required) throw bad('selfie_required', 'A selfie is required');
    return null;
  }
  return (await saveDataUrl(userId, 'selfie', dataUrl, {
    allowed: ['image/jpeg', 'image/webp', 'image/png'], maxBytes: config.maxSelfieBytes, minBytes: config.minSelfieBytes,
  })).id;
}

async function loadOwnSchedule(userId, scheduleId) {
  const row = await db.get(`${SCHEDULE_SQL} WHERE sc.id = ? AND sc.user_id = ?`, scheduleId, userId);
  if (!row) throw notFound('Shift not found');
  return await describe(row);
}

async function checkIn(user, input, req) {
  await consumeChallenge(user.id, input.nonce, 'in');
  const sc = await loadOwnSchedule(user.id, input.schedule_id);
  if (sc.state === 'upcoming') throw bad('too_early', `Sign-in opens at ${T.localTime(tz(), new Date(sc.opens_at))}`);
  if (sc.state === 'missed') throw bad('shift_ended', 'This shift has already ended. Submit an adjustment request.');
  if (sc.state !== 'open') throw conflict('already_done', 'You have already signed in for this shift');
  if (sc.leave) throw bad('on_leave', 'You are on approved leave for this day');

  const { dev, isNew } = await resolveDevice(user, input.device_id, req);
  const { distance, flags, locationId } = await checkPosition(user, sc, input, sc.remote);
  if (isNew) flags.push('new_device');
  const selfieId = await saveSelfie(user.id, input.selfie, settings.get().attendance.require_selfie_in);

  const now = new Date();
  const lateRaw = T.minutesBetween(sc.starts_at, now);
  const late = lateRaw > sc.shift.grace_minutes ? lateRaw : 0;
  const status = sc.remote ? 'remote' : late > 0 ? 'late' : 'present';

  return await db.tx(async () => {
    const id = await db.insert(`INSERT INTO attendance(user_id, schedule_id, date, status, source, check_in_at, in_lat, in_lng, in_accuracy,
        in_distance_m, in_location_id, in_selfie_id, in_device_id, in_ip, late_minutes, flags)
      VALUES (?,?,?,?, 'app', ?,?,?,?,?,?,?,?,?,?,?)`, user.id, sc.schedule_id, sc.date, status, now.toISOString(), input.lat, input.lng, input.accuracy, distance, locationId, selfieId, dev.id, req.ip, late, JSON.stringify(flags));
    if (late > 0) await penalties.applyLate(user.id, id, sc.date, late);
    return publicAttendance(await db.get('SELECT * FROM attendance WHERE id = ?', id));
  });
}

async function computeWorked(att, outAt) {
  const breaks = (await db.get('SELECT COALESCE(SUM(minutes),0) m FROM breaks WHERE attendance_id = ?', att.id)).m;
  return { breakMinutes: breaks, worked: Math.max(0, T.minutesBetween(att.check_in_at, outAt) - breaks) };
}

async function checkOut(user, input, req) {
  await consumeChallenge(user.id, input.nonce, 'out');
  const sc = await loadOwnSchedule(user.id, input.schedule_id);
  if (!['signed_in', 'on_break'].includes(sc.state)) throw conflict('not_signed_in', 'You are not signed in to this shift');
  const att = await db.get('SELECT * FROM attendance WHERE schedule_id = ?', sc.schedule_id);
  const cfg = settings.get().attendance;
  if (T.minutesBetween(att.check_in_at, new Date()) < cfg.min_minutes_between_in_out) throw bad('too_soon', 'You just signed in');

  const { dev, isNew } = await resolveDevice(user, input.device_id, req);
  const { distance, flags, locationId } = await checkPosition(user, sc, input, sc.remote || att.status === 'remote');
  if (isNew) flags.push('new_device');
  const selfieId = await saveSelfie(user.id, input.selfie, cfg.require_selfie_out);
  const now = new Date();

  return await db.tx(async () => {
    // Lock the row: two sign-outs sent at once must not both succeed (double penalties).
    const cur = await db.get('SELECT check_out_at FROM attendance WHERE id = ? FOR UPDATE', att.id);
    if (cur.check_out_at) throw conflict('already_signed_out', 'You already signed out of this shift');
    const ob = await openBreak(att.id);
    if (ob) await db.run('UPDATE breaks SET end_at = ?, minutes = ? WHERE id = ?', now.toISOString(), T.minutesBetween(ob.start_at, now), ob.id);
    const { breakMinutes, worked } = await computeWorked(att, now);
    const early = Math.max(0, T.minutesBetween(now, sc.ends_at));
    const allFlags = [...new Set([...JSON.parse(att.flags), ...flags.map(f => f === 'outside_geofence' ? 'out_outside_geofence' : f)])];
    if (breakMinutes > sc.shift.break_minutes) allFlags.push('break_overrun');
    await db.run(`UPDATE attendance SET check_out_at=?, out_lat=?, out_lng=?, out_accuracy=?, out_distance_m=?, out_location_id=?, out_selfie_id=?,
        out_device_id=?, out_ip=?, early_leave_minutes=?, break_minutes=?, worked_minutes=?, flags=? WHERE id=?`, now.toISOString(), input.lat, input.lng, input.accuracy, distance, locationId, selfieId, dev.id, req.ip, early, breakMinutes, worked, JSON.stringify([...new Set(allFlags)]), att.id);
    if (early > 0) await penalties.applyEarlyLeave(user.id, att.id, sc.date, early);
    if (breakMinutes > sc.shift.break_minutes) {
      await penalties.add({ userId: user.id, attendanceId: att.id, date: sc.date, rule: 'break_overrun',
        reason: `Breaks took ${breakMinutes} min (allowed ${sc.shift.break_minutes})`, days: settings.get().penalties.enabled ? settings.get().penalties.break_overrun_days : 0 });
    }
    return publicAttendance(await db.get('SELECT * FROM attendance WHERE id = ?', att.id));
  });
}

async function startBreak(user, scheduleId) {
  const sc = await loadOwnSchedule(user.id, scheduleId);
  if (sc.state !== 'signed_in') throw conflict('not_signed_in', sc.state === 'on_break' ? 'You are already on a break' : 'Sign in first');
  const att = await db.get('SELECT id FROM attendance WHERE schedule_id = ?', scheduleId);
  await db.run('INSERT INTO breaks(attendance_id, user_id, start_at) VALUES (?,?,?)', att.id, user.id, T.nowIso());
  return await loadOwnSchedule(user.id, scheduleId);
}

async function endBreak(user, scheduleId) {
  const sc = await loadOwnSchedule(user.id, scheduleId);
  if (sc.state !== 'on_break') throw conflict('not_on_break', 'You are not on a break');
  const att = await db.get('SELECT id FROM attendance WHERE schedule_id = ?', scheduleId);
  const ob = await openBreak(att.id);
  const now = new Date();
  await db.run('UPDATE breaks SET end_at = ?, minutes = ? WHERE id = ?', now.toISOString(), T.minutesBetween(ob.start_at, now), ob.id);
  return await loadOwnSchedule(user.id, scheduleId);
}

/** Field check-in during an active (signed-in, not on break) shift: live GPS + live selfie + place. */
async function visit(user, input, req) {
  await consumeChallenge(user.id, input.nonce, 'visit');
  const sc = await loadOwnSchedule(user.id, input.schedule_id);
  if (sc.state === 'on_break') throw conflict('on_break', 'End your break before checking in');
  if (sc.state !== 'signed_in') throw conflict('not_signed_in', 'You need to sign in before check in');
  const att = await db.get('SELECT id FROM attendance WHERE schedule_id = ?', sc.schedule_id);
  const last = await db.get('SELECT at FROM visits WHERE user_id = ? ORDER BY at DESC LIMIT 1', user.id);
  if (last && T.minutesBetween(last.at, new Date()) < 2) throw bad('too_soon', 'Wait a couple of minutes between check-ins');
  const { dev, isNew } = await resolveDevice(user, input.device_id, req);
  const { flags } = await checkPosition(user, { location: null }, input, false);
  if (isNew) flags.push('new_device');
  const selfieId = await saveSelfie(user.id, input.selfie, true);
  const id = await db.insert(`INSERT INTO visits(user_id, attendance_id, at, lat, lng, accuracy, place, note, selfie_id, device_id, ip, flags)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, user.id, att.id, T.nowIso(), input.lat, input.lng, input.accuracy, input.place, input.note || null, selfieId, dev.id, req.ip, JSON.stringify(flags));
  return publicVisit(await db.get('SELECT * FROM visits WHERE id = ?', id));
}
const publicVisit = (v) => ({ id: v.id, attendance_id: v.attendance_id, at: v.at, lat: v.lat, lng: v.lng, accuracy: v.accuracy,
  place: v.place, note: v.note, selfie_id: v.selfie_id, flags: JSON.parse(v.flags || '[]') });

module.exports = {
  visit, publicVisit,
  describe, schedulesForDate, actionable, issueChallenge, checkIn, checkOut, startBreak, endBreak,
  publicAttendance, coveringRequest, isHoliday, computeWorked, SCHEDULE_SQL, tz,
};
