'use strict';
// Permissions: what each person may do in the admin panel.
// Every role comes with ready-made defaults; the system administrator can tick/untick any of them per employee.
// The system basics (branches, shifts, holidays, leave types, departments, settings, salaries, roles & permissions)
// are NOT in this list: only the system administrator (and the developer) can ever touch them.

const PERMISSIONS = [
  // [key, group, English label, Arabic label]
  ['all.view', 'scope', 'See all employees (not only their own team)', 'يشوف كل الموظفين (مش فريقه بس)'],
  ['attendance.edit', 'attendance', 'Edit attendance records', 'يعدّل سجلات الحضور'],
  ['schedules.manage', 'attendance', 'Assign and delete shifts (roster)', 'يوزّع الورديات ويحذفها'],
  ['requests.review', 'requests', 'Approve / reject requests (leave, permission, claims, overtime…)', 'يوافق ويرفض الطلبات (إجازات، أذونات، مطالبات، إضافي…)'],
  ['requests.review_advance', 'requests', 'Approve / reject salary advances', 'يوافق ويرفض طلبات السلف'],
  ['penalties.add', 'penalties', 'Add penalties', 'يضيف جزاءات'],
  ['penalties.waive', 'penalties', 'Waive penalties', 'يلغي جزاءات'],
  ['pay_items.propose', 'money', 'Propose bonuses / deductions (need approval)', 'يقترح مكافآت وخصومات (محتاجة اعتماد)'],
  ['pay_items.approve', 'money', 'Approve, reject and delete bonuses / deductions', 'يعتمد ويرفض ويحذف المكافآت والخصومات'],
  ['loans.manage', 'money', 'Record salary advances and loans', 'يسجّل السلف والقروض'],
  ['loans.cancel', 'money', 'Cancel the remaining balance of a loan', 'يلغي باقي سلفة'],
  ['payroll.prepare', 'money', 'View, calculate and export payroll', 'يشوف ويحسب ويصدّر المرتبات'],
  ['payroll.pay', 'money', 'Record salaries as paid', 'يسجّل صرف المرتبات'],
  ['payroll.finalize', 'money', 'Finalize (lock) a payroll month', 'يعتمد ويقفل شهر المرتبات'],
  ['settlement', 'money', 'End-of-service settlements', 'تسوية نهاية الخدمة'],
  ['employees.add', 'employees', 'Add new employees', 'يضيف موظفين جداد'],
  ['employees.edit', 'employees', 'Edit employee details (not salary or role)', 'يعدّل بيانات الموظفين (غير المرتب والصلاحيات)'],
  ['employees.salary_view', 'employees', 'See salaries, bank details and the money trail', 'يشوف المرتبات وبيانات البنك وسجل الفلوس'],
  ['employees.security', 'employees', 'Approve phones, reset passwords, unlock accounts', 'يعتمد الموبايلات ويغيّر كلمات السر ويفك القفل'],
  ['assignments.manage', 'other', 'Give and manage tasks', 'يدّي مهام ويتابعها'],
  ['broadcast.send', 'other', 'Send notifications to employees', 'يبعت إشعارات للموظفين'],
  ['audit.view', 'other', 'See the full activity log', 'يشوف سجل العمليات كامل'],
];
const KEYS = PERMISSIONS.map(p => p[0]);

const ROLE_DEFAULTS = {
  employee: [],
  manager: ['requests.review', 'penalties.add', 'penalties.waive', 'pay_items.propose', 'schedules.manage', 'assignments.manage'],
  hr: ['all.view', 'attendance.edit', 'schedules.manage', 'requests.review', 'requests.review_advance', 'penalties.add', 'penalties.waive',
    'pay_items.propose', 'pay_items.approve', 'loans.manage', 'payroll.prepare', 'payroll.pay', 'settlement',
    'employees.add', 'employees.edit', 'employees.salary_view', 'employees.security', 'assignments.manage', 'broadcast.send'],
  admin: KEYS,
  developer: KEYS,
};

/** The system administrator (or developer): all permissions plus the system basics. */
const isAdmin = (user) => user?.role === 'admin' || user?.role === 'developer';
/** The system administrator and the developer are system accounts, not employees (no pay, attendance or leave). */
const SYSTEM_ROLES = ['admin', 'developer'];
const isStaff = (user) => !!user && !SYSTEM_ROLES.includes(user.role);
/** SQL condition for "is an employee"; pass the table alias if any. */
const staffSql = (alias = '') => `${alias ? alias + '.' : ''}role NOT IN ('admin','developer')`;

/** Effective permissions: the admin's custom choice for this person, or the role's defaults. */
function permsOf(user) {
  if (!user) return new Set();
  if (isAdmin(user)) return new Set(KEYS);
  let custom = null;
  if (user.permissions) { try { custom = JSON.parse(user.permissions); } catch { custom = null; } }
  return new Set((Array.isArray(custom) ? custom : ROLE_DEFAULTS[user.role] || []).filter(k => KEYS.includes(k)));
}
const can = (user, perm) => permsOf(user).has(perm);

/**
 * Active employees holding all the given permissions (e.g. who should be told about a new request).
 * The system administrator and developer have no notification inbox (they only use their panels,
 * where the dashboard shows what is waiting), so they are never included.
 */
async function holders(...perms) {
  const db = require('../db');
  const users = await db.all(`SELECT id, role, permissions FROM users WHERE status = 'active' AND ${staffSql()}`);
  return users.filter(u => { const p = permsOf(u); return perms.every(x => p.has(x)); }).map(u => u.id);
}

module.exports = { PERMISSIONS, KEYS, ROLE_DEFAULTS, isAdmin, isStaff, staffSql, SYSTEM_ROLES, permsOf, can, holders };
