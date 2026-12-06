-- Hudoor database schema (SQLite). Times are stored as UTC ISO-8601 strings,
-- calendar dates as 'YYYY-MM-DD' in the company time zone.

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,                       -- JSON
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS locations (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  address    TEXT,
  lat        REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng        REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
  radius_m   INTEGER NOT NULL DEFAULT 150 CHECK (radius_m BETWEEN 20 AND 5000),
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS departments (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  name_ar    TEXT,
  manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS users (
  id                  INTEGER PRIMARY KEY,
  emp_code            TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  email               TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone               TEXT,
  password_hash       TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'employee'
                      CHECK (role IN ('employee','manager','hr','admin','developer')),
  title               TEXT,
  department_id       INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  manager_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  default_location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  base_salary         REAL NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  allowances          REAL NOT NULL DEFAULT 0 CHECK (allowances >= 0),
  hire_date           TEXT,
  national_id         TEXT,
  bank_name           TEXT,
  bank_account        TEXT,
  contract_type       TEXT NOT NULL DEFAULT 'permanent' CHECK (contract_type IN ('permanent','fixed_term','probation','part_time','intern')),
  contract_end_date   TEXT,
  emergency_contact   TEXT,
  avatar_color        TEXT NOT NULL DEFAULT '#8e44ad',
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_logins       INTEGER NOT NULL DEFAULT 0,
  locked_until        TEXT,
  last_login_at       TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_users_manager ON users(manager_id);
CREATE INDEX IF NOT EXISTS idx_users_dept ON users(department_id);

CREATE TABLE IF NOT EXISTS sessions (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  ip          TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at  TEXT NOT NULL,
  revoked     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS devices (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  label       TEXT,
  user_agent  TEXT,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','blocked')),
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, device_hash)
);

CREATE TABLE IF NOT EXISTS shifts (
  id                  INTEGER PRIMARY KEY,
  name                TEXT NOT NULL,
  start_time          TEXT NOT NULL CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  end_time            TEXT NOT NULL CHECK (end_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  grace_minutes       INTEGER NOT NULL DEFAULT 15,
  open_before_minutes INTEGER NOT NULL DEFAULT 60,   -- sign-in opens this long before start
  break_minutes       INTEGER NOT NULL DEFAULT 60,   -- allowed break time
  location_id         INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  color               TEXT NOT NULL DEFAULT '#0a95ff',
  active              INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS schedules (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shift_id   INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  date       TEXT NOT NULL,
  location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL, -- overrides shift location
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, date, shift_id)
);
CREATE INDEX IF NOT EXISTS idx_schedules_date ON schedules(date);

CREATE TABLE IF NOT EXISTS files (
  id          TEXT PRIMARY KEY,                   -- random uuid
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('selfie','attachment')),
  rel_path    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS attendance (
  id                  INTEGER PRIMARY KEY,
  user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  schedule_id         INTEGER REFERENCES schedules(id) ON DELETE SET NULL,
  date                TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('present','late','absent','leave','remote','holiday')),
  source              TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app','manual','adjustment','system')),
  check_in_at         TEXT,
  in_lat REAL, in_lng REAL, in_accuracy REAL, in_distance_m REAL,
  in_selfie_id        TEXT REFERENCES files(id) ON DELETE SET NULL,
  in_device_id        INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  in_ip               TEXT,
  check_out_at        TEXT,
  out_lat REAL, out_lng REAL, out_accuracy REAL, out_distance_m REAL,
  out_selfie_id       TEXT REFERENCES files(id) ON DELETE SET NULL,
  out_device_id       INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  out_ip              TEXT,
  late_minutes        INTEGER NOT NULL DEFAULT 0,
  early_leave_minutes INTEGER NOT NULL DEFAULT 0,
  break_minutes       INTEGER NOT NULL DEFAULT 0,
  worked_minutes      INTEGER NOT NULL DEFAULT 0,
  flags               TEXT NOT NULL DEFAULT '[]', -- JSON array of anomaly codes
  notes               TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_att_user_date ON attendance(user_id, date);
CREATE INDEX IF NOT EXISTS idx_att_date ON attendance(date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_att_schedule ON attendance(schedule_id) WHERE schedule_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS breaks (
  id            INTEGER PRIMARY KEY,
  attendance_id INTEGER NOT NULL REFERENCES attendance(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_at      TEXT NOT NULL,
  end_at        TEXT,
  minutes       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_breaks_att ON breaks(attendance_id);

CREATE TABLE IF NOT EXISTS checkin_challenges (
  nonce_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS leave_types (
  id         INTEGER PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  name_ar    TEXT,
  unit       TEXT NOT NULL DEFAULT 'day' CHECK (unit IN ('day','count')),
  period     TEXT NOT NULL DEFAULT 'year' CHECK (period IN ('year','month')),
  quota      REAL NOT NULL DEFAULT 0,
  paid       INTEGER NOT NULL DEFAULT 1,
  active     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS leave_balances (
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  period_key    TEXT NOT NULL,                 -- '2026' or '2026-12'
  entitled      REAL NOT NULL,
  used          REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, leave_type_id, period_key)
);

CREATE TABLE IF NOT EXISTS requests (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          TEXT NOT NULL CHECK (type IN ('leave','permission','remote','adjustment','claim','overtime','advance')),
  leave_type_id INTEGER REFERENCES leave_types(id),
  start_date    TEXT,
  end_date      TEXT,
  start_time    TEXT,
  end_time      TEXT,
  days          REAL,
  hours         REAL,
  amount        REAL,
  reason        TEXT NOT NULL,
  attachment_id TEXT REFERENCES files(id) ON DELETE SET NULL,
  payload       TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  reviewer_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  review_note   TEXT,
  reviewed_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_requests_user ON requests(user_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);

CREATE TABLE IF NOT EXISTS penalties (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attendance_id INTEGER REFERENCES attendance(id) ON DELETE SET NULL,
  date          TEXT NOT NULL,
  rule          TEXT NOT NULL,                 -- late_15, late_30, absence, early_leave, manual ...
  reason        TEXT NOT NULL,
  days          REAL NOT NULL CHECK (days >= 0),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','waived')),
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  waived_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  waive_reason  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_penalties_user ON penalties(user_id, date);

CREATE TABLE IF NOT EXISTS assignments (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT,
  assigned_to INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_date    TEXT,
  priority    TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status      TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id           INTEGER PRIMARY KEY,
  month        TEXT NOT NULL UNIQUE,            -- 'YYYY-MM'
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','finalized')),
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  finalized_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  finalized_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS payslips (
  id                INTEGER PRIMARY KEY,
  run_id            INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  base              REAL NOT NULL,
  allowances        REAL NOT NULL,
  claims            REAL NOT NULL,
  overtime          REAL NOT NULL,
  penalty_deduction REAL NOT NULL,
  absence_deduction REAL NOT NULL,
  unpaid_leave_deduction REAL NOT NULL,
  bonuses           REAL NOT NULL DEFAULT 0,
  other_deductions  REAL NOT NULL DEFAULT 0,
  loan_deduction    REAL NOT NULL DEFAULT 0,
  social_insurance  REAL NOT NULL DEFAULT 0,
  income_tax        REAL NOT NULL DEFAULT 0,
  gross             REAL NOT NULL DEFAULT 0,
  net               REAL NOT NULL,
  details           TEXT NOT NULL DEFAULT '{}',
  paid_at           TEXT,                          -- salary actually handed over / transferred
  paid_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  pay_method        TEXT CHECK (pay_method IN ('bank','cash','wallet','cheque')),
  pay_reference     TEXT,
  received_at       TEXT,                          -- employee confirmed receipt in the app
  UNIQUE (run_id, user_id)
);

CREATE TABLE IF NOT EXISTS holidays (
  id   INTEGER PRIMARY KEY,
  date TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT,
  link       TEXT,
  read_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY,
  actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  meta       TEXT NOT NULL DEFAULT '{}',
  ip         TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS error_logs (
  id         INTEGER PRIMARY KEY,
  message    TEXT NOT NULL,
  stack      TEXT,
  method     TEXT,
  path       TEXT,
  user_id    INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS job_runs (
  id          INTEGER PRIMARY KEY,
  job         TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  ok          INTEGER,
  result      TEXT
);

-- Salary advances / loans, repaid by monthly payroll installments.
CREATE TABLE IF NOT EXISTS loans (
  id                 INTEGER PRIMARY KEY,
  user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id         INTEGER REFERENCES requests(id) ON DELETE SET NULL,
  principal          REAL NOT NULL CHECK (principal > 0),
  installments       INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 60),
  installment_amount REAL NOT NULL CHECK (installment_amount > 0),
  start_month        TEXT NOT NULL,              -- first payroll month deducted
  paid_amount        REAL NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','cancelled')),
  note               TEXT,
  created_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS loan_payments (
  id        INTEGER PRIMARY KEY,
  loan_id   INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  run_id    INTEGER REFERENCES payroll_runs(id) ON DELETE SET NULL,
  month     TEXT NOT NULL,
  amount    REAL NOT NULL CHECK (amount > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (loan_id, month)
);

-- One-off bonuses and deductions for a payroll month.
CREATE TABLE IF NOT EXISTS payroll_adjustments (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('bonus','deduction')),
  amount     REAL NOT NULL CHECK (amount > 0),
  reason     TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending','approved','rejected')),
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_padj_month ON payroll_adjustments(month);

-- End-of-service settlements (final pay calculation when an employee leaves).
CREATE TABLE IF NOT EXISTS settlements (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_day      TEXT NOT NULL,
  reason        TEXT NOT NULL,
  leave_days    REAL NOT NULL,
  leave_amount  REAL NOT NULL,
  loan_balance  REAL NOT NULL,
  other_amount  REAL NOT NULL DEFAULT 0,
  net           REAL NOT NULL,
  details       TEXT NOT NULL DEFAULT '{}',
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Field check-ins ("visits"): GPS + live selfie logged during a signed-in shift (client sites, site inspections...).
CREATE TABLE IF NOT EXISTS visits (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attendance_id INTEGER NOT NULL REFERENCES attendance(id) ON DELETE CASCADE,
  at            TEXT NOT NULL,
  lat REAL NOT NULL, lng REAL NOT NULL, accuracy REAL NOT NULL,
  place         TEXT NOT NULL,
  note          TEXT,
  selfie_id     INTEGER REFERENCES files(id) ON DELETE SET NULL,
  device_id     INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  ip            TEXT,
  flags         TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_visits_user ON visits(user_id, at);
CREATE INDEX IF NOT EXISTS idx_visits_att ON visits(attendance_id);
