import {
  html, api, t, setDict, setLang, getLang, mount, onAction, toast, modal, confirmBox, createRouter, onApi, setTz,
  fmtTime, fmtDate, fmtDateTime, fmtNum, fmtMoney, hm, todayIn, addDays, relTime, $, $$, ApiError, download,
} from '/shared/core.js';
import { icon } from '/shared/icons.js';
import { table, person, badge, formModal, stackedBars, makeMap, csvDownloadUrl, avatar } from './ui.js';
import dict from './i18n.js';
import * as P from './pages.js';
import { S, can, has, isAdmin } from './state.js';

setDict(dict);
const root = document.getElementById('root');

async function boot() {
  try {
    const r = await api('/auth/me');
    S.me = r.user; S.company = r.company; setTz(r.timezone);
    if (r.user.must_change_password) { location.href = '/app/'; return; }
    if (!can('panel')) { mount(root, html`<div class="empty error">${t('This area is for managers and HR.')}<br><br><a class="btn primary" href="/app/">${t('Open employee app')}</a></div>`); return; }
    shell();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) { location.href = '/app/'; return; }
    mount(root, html`<div class="empty error">${e.message}</div>`);
  }
}
onApi('unauth', () => { location.href = '/app/'; });

// Each page: who may see it — 'panel' (anyone with a permission), 'admin' (system basics), or a list of permissions.
const NAV = [
  ['', 'Overview', 'activity', 'panel'], ['attendance', 'Attendance', 'usercheck', 'panel'], ['requests', 'Requests', 'doc', ['requests.review', 'requests.review_advance']],
  ['schedules', 'Schedules', 'calendar', 'panel'], ['employees', 'Employees', 'users', 'panel'], ['penalties', 'Penalties', 'hourglass', 'panel'],
  ['assignments', 'Assignments', 'clipboard', 'panel'], ['payroll', 'Payroll', 'money', ['payroll.prepare', 'payroll.pay', 'payroll.finalize']],
  ['loans', 'Loans & Advances', 'wallet', ['loans.manage', 'loans.cancel', 'payroll.prepare']], ['pay-items', 'Bonuses & Deductions', 'star', ['pay_items.propose', 'pay_items.approve']],
  ['shifts', 'Shifts', 'shift', 'admin'], ['locations', 'Locations', 'map', 'admin'], ['departments', 'Departments', 'building', 'admin'], ['setup', 'Holidays & Leave', 'calplus', 'admin'],
  ['broadcast', 'Broadcast', 'send', ['broadcast.send']], ['settings', 'Settings', 'settings', 'admin'], ['audit', 'Audit Log', 'shield', ['audit.view']],
];
const allowed = (spec) => spec === 'panel' ? can('panel') : spec === 'admin' ? isAdmin() : has(...spec);

function shell() {
  mount(root, html`<div class="layout">
    <aside class="side" id="side">
      <div class="brand"><div class="brand-logo">${S.company.logo_text || 'H&S'}</div><div><b>${getLang() === 'ar' ? S.company.name_ar || S.company.name : S.company.name}</b><small>${t('Admin panel')}</small></div></div>
      <nav>${NAV.filter(n => allowed(n[3])).map(([p, l, ic]) => html`<a href="#/${p}" data-nav="${p}">${icon(ic, 20)}<span>${t(l)}</span><em class="nav-count" data-count="${p}"></em></a>`)}</nav>
      <div class="side-foot">
        ${!['admin', 'developer'].includes(S.me.role) ? html`<a href="/app/" class="side-link">${icon('phone', 18)} ${t('Employee app')}</a>` : ''}
        ${S.me.role === 'developer' ? html`<a href="/dev/" class="side-link">${icon('terminal', 18)} ${t('Developer console')}</a>` : ''}
      </div>
    </aside>
    <div class="main">
      <header class="top">
        <button class="icon-btn only-mobile" id="burger">${icon('menu')}</button>
        <h1 id="title"></h1>
        <div class="row gap">
          <button class="btn ghost sm" id="lang">${icon('globe', 16)} ${getLang() === 'ar' ? 'EN' : 'ع'}</button>
          <div class="row gap-s me-chip">${avatar(S.me)}<div class="hide-sm"><b class="small">${S.me.name}</b><div class="tiny muted">${t(S.me.role)}</div></div></div>
          <button class="icon-btn" id="mypw" title="${t('Change my password')}">${icon('key', 20)}</button>
          <button class="icon-btn" id="logout" title="${t('Log out')}">${icon('logout', 20, 'flip-rtl')}</button>
        </div>
      </header>
      <main id="view" class="content"></main>
    </div></div>`);
  $('#lang').onclick = () => { setLang(getLang() === 'ar' ? 'en' : 'ar'); shell(); };
  $('#mypw').onclick = () => formModal(t('Change my password'), [
    { name: 'current_password', label: t('Current password'), type: 'password', required: true, dir: 'ltr' },
    { name: 'new_password', label: t('New password'), type: 'password', required: true, dir: 'ltr' },
    { name: 'confirm', label: t('Confirm new password'), type: 'password', required: true, dir: 'ltr' },
  ], {}, async (v) => {
    if (v.new_password !== v.confirm) throw new Error(t('The two passwords do not match'));
    await api('/auth/change-password', { method: 'POST', body: { current_password: v.current_password, new_password: v.new_password } });
    return t('Password changed');
  });
  $('#logout').onclick = async () => { await api('/auth/logout', { method: 'POST' }); location.href = '/app/'; };
  $('#burger').onclick = () => $('#side').classList.toggle('open');
  const view = $('#view');
  S.router = createRouter([
    ['/', P.overview], ['/attendance', P.attendance], ['/requests', P.requests], ['/schedules', P.schedules],
    ['/employees', P.employees], ['/employees/:id', P.employee], ['/penalties', P.penaltiesPage], ['/assignments', P.assignments],
    ['/payroll', P.payroll], ['/payroll/:id', P.payrollRun], ['/loans', P.loans], ['/pay-items', P.payItems], ['/shifts', P.shifts], ['/locations', P.locations],
    ['/departments', P.departments], ['/setup', P.setup], ['/broadcast', P.broadcast], ['/settings', P.settingsPage], ['/audit', P.audit],
  ], {
    outlet: view,
    before: (path) => {
      clearInterval(S.timer); S.cleanup?.(); S.cleanup = null;
      const key = path.split('/')[1] || '';
      const nav = NAV.find(n => n[0] === key);
      $('#title').textContent = nav ? t(nav[1]) : '';
      $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === key));
      $('#side').classList.remove('open');
      mount(view, html`<div class="spinner"></div>`);
    },
    notFound: () => S.router.navigate('/'),
  });
  S.router.go();
  refreshCounts();
  setInterval(refreshCounts, 60000);
}

export async function refreshCounts() {
  try {
    const o = await api('/admin/overview');
    const set = (k, n) => { const el = $(`[data-count="${k}"]`); if (el) { el.textContent = n || ''; el.classList.toggle('hidden', !n); } };
    set('requests', o.pending_requests); set('employees', o.pending_devices); set('pay-items', o.alerts?.pending_pay_items);
  } catch { /* ignore */ }
}

boot();
