# Hudoor — HR, attendance & payroll

Mobile web app for employees, an admin panel for managers / HR / finance, and a developer console. It runs on one Node.js server with a SQLite database.

## Running it

```bash
npm install
npm run seed          # demo data (add -- --reset to wipe first)
npm start             # http://localhost:3000
npm test              # API integration tests
```

| URL | Who |
| --- | --- |
| `/app/` | Employees (phone): schedule, sign in/out, requests, payslips |
| `/admin/` | Manager, HR, Admin |
| `/dev/` | Developer only |

Demo accounts (password `Hudoor2026`): `dev@`, `admin@`, `hr@`, `manager@`, `mona@`, `omar@`, `nour@`, `youssef@`, `mariam@` + `hudoor.local`.

On a fresh database without a seed, a developer account is created and its temporary password is printed once in the server log. You can also set `BOOTSTRAP_DEV_EMAIL` / `BOOTSTRAP_DEV_PASSWORD`.

## Production

* Put the app behind HTTPS (camera and GPS only work on HTTPS). Set `NODE_ENV=production`, `APP_ORIGIN=https://your.domain`, and `TRUST_PROXY=1` when it runs behind a reverse proxy.
* Every piece of data lives in `DATA_DIR`: the database, selfies and receipts, and backups. Back up this folder.
* `docker build -t hudoor . && docker run -p 3000:3000 -v hudoor-data:/data -e APP_ORIGIN=https://your.domain hudoor`

## Roles

employee < manager (their own team only) < hr < admin < developer. Nobody can approve their own request. HR cannot modify an admin. A manager can only propose a bonus or deduction, and HR has to approve it.

## Attendance anti-cheating

* Each sign-in, sign-out and field visit needs a one-time server challenge that expires after 3 minutes. Times come from the server clock, never the phone.
* GPS has to be inside the location's geofence, with a minimum accuracy. Impossible-travel jumps are flagged.
* The selfie comes from the live camera only (no uploads). The server checks the image bytes and rejects reused photos. Files are only served to people allowed to see them.
* Phones are bound to the employee: the first phone is approved automatically, and any later phone needs HR approval.
* Field check-ins (visits) are only allowed while signed in and not on a break.

## Money rules

* Monthly payroll: base + allowances + approved claims, overtime and bonuses, minus penalties, absence, unpaid leave, approved deductions, loan installments, insurance and tax (both configurable).
* A finalized month is locked: attendance, penalties, approvals and pay items for it can no longer be changed.
* Each payout is recorded once (method + reference), and the employee confirms receipt. A bank CSV export is available.
* End-of-service settlement: unused leave is encashed, outstanding advances are recovered, the account is closed, and sessions are revoked.

## Known limits

* A browser cannot detect fake GPS apps. Device binding, the geofence, travel checks and selfie review are the safeguards here.
* The server does not do face matching. Selfies are reviewed by people.
* The default tax brackets are examples only. Have your accountant check them before you enable tax.
