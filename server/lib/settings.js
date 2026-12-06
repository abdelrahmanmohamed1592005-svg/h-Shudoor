'use strict';
const db = require('../db');

const DEFAULTS = {
  company: { name: 'H&S(HR)', name_ar: 'H&S(HR)', logo_text: 'H&S', currency: 'EGP' },
  timezone: 'Africa/Cairo',
  attendance: {
    require_selfie_in: true,
    require_selfie_out: true,
    max_gps_accuracy_m: 100,          // reject fixes less accurate than this
    allow_outside_geofence: false,    // if true, record with a flag instead of rejecting
    device_binding: true,             // new phones need admin approval (first one auto-approved)
    max_devices_per_user: 2,
    max_travel_speed_kmh: 200,        // impossible-travel detector between consecutive fixes
    auto_checkout_after_hours: 4,     // close forgotten sessions this long after shift end
    min_minutes_between_in_out: 1,
    weekend_days: [5, 6],             // 0=Sun … 6=Sat; excluded when counting leave days
  },
  penalties: {
    enabled: true,
    // first matching tier (sorted by minutes desc) applies
    late_tiers: [ { after_minutes: 15, days: 0.25 }, { after_minutes: 30, days: 0.5 }, { after_minutes: 60, days: 1 } ],
    early_leave_tiers: [ { after_minutes: 15, days: 0.25 }, { after_minutes: 60, days: 0.5 } ],
    absence_days: 1,                  // penalty on top of the unpaid absent day
    break_overrun_days: 0.25,
  },
  payroll: {
    days_per_month: 30, hours_per_day: 8, overtime_multiplier: 1.5, deduct_absent_day: true,
    claim_receipt_required_above: 500,   // claims above this amount must carry a receipt
    max_claim_amount: 50000,
    advance_max_salary_multiple: 1,      // salary advance cannot exceed N x basic salary
    advance_max_installments: 12,
    social_insurance_enabled: false,     // employee share, on basic salary clamped to [min, max]
    social_insurance_rate: 0.11,
    insurable_min: 0, insurable_max: 0,  // 0 = no limit
    income_tax_enabled: false,           // progressive brackets on annualised taxable income
    tax_annual_exemption: 20000,
    // Brackets are an example only. Verify against current law with your accountant before enabling.
    tax_brackets: [
      { up_to: 40000, rate: 0 }, { up_to: 55000, rate: 10 }, { up_to: 70000, rate: 15 }, { up_to: 200000, rate: 20 },
      { up_to: 400000, rate: 22.5 }, { up_to: 1200000, rate: 25 }, { up_to: null, rate: 27.5 },
    ],
  },
  security: { max_failed_logins: 5, lockout_minutes: 15 },
};

// Settings are loaded once per request (see server/index.js) so get() stays synchronous everywhere.
let cache = null;
async function load() {
  const rows = await db.all('SELECT key, value FROM settings');
  const out = structuredClone(DEFAULTS);
  for (const r of rows) {
    try {
      const v = JSON.parse(r.value);
      out[r.key] = (v && typeof v === 'object' && !Array.isArray(v) && typeof out[r.key] === 'object')
        ? { ...out[r.key], ...v } : v;
    } catch { /* ignore corrupt row */ }
  }
  cache = out;
  return out;
}
const get = () => {
  if (!cache) throw new Error('settings not loaded: await settings.reload() first');
  return cache;
};
async function set(key, value) {
  if (!(key in DEFAULTS)) throw new Error('Unknown setting ' + key);
  await db.run(`INSERT INTO settings(key, value, updated_at) VALUES (?, ?, hudoor_now())
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, key, JSON.stringify(value));
  await load();
}
module.exports = { get, set, DEFAULTS, reload: load };
