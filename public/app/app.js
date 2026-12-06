import {
  html, api, t, setDict, setLang, getLang, loc, mount, onAction, toast, modal, confirmBox, createRouter, formData, onApi,
  fmtTime, fmtDate, fmtDateTime, fmtNum, fmtMoney, hm, todayIn, addDays, initials, relTime, setTz, $, $$, ApiError, deviceId,
} from '/shared/core.js';
import { icon } from '/shared/icons.js';
import dict from './i18n.js';
import { startPunch } from './punch.js';

setDict(dict);
const root = document.getElementById('root');
let ME = null; let COMPANY = null; let FEATURES = {};
let router;

// ---------------------------------------------------------------- boot
async function boot() {
  try {
    const r = await api('/auth/me');
    ME = r.user; COMPANY = r.company; FEATURES = r.features; setTz(r.timezone);
    document.title = `${COMPANY.name} — ${ME.name}`;
    if (ME.must_change_password) return renderChangePassword(true);
    // System accounts are not employees: they have no employee app.
    if (ME.role === 'admin') return location.replace('/admin/');
    if (ME.role === 'developer') return location.replace('/dev/');
    renderShell();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return renderLogin();
    // A real server answer (e.g. a setup problem) is shown as it is; only a failed request means offline.
    mount(root, html`<div class="empty error">${e instanceof ApiError ? e.message : t('Offline — check your connection')}<br><br><button class="btn primary" id="rt">${t('Retry')}</button></div>`);
    $('#rt').onclick = boot;
  }
}
onApi('unauth', () => renderLogin());
onApi('pwchange', () => renderChangePassword(true));

// ---------------------------------------------------------------- auth screens
function renderLogin() {
  mount(root, html`<main class="auth">
    <div class="auth-hero"><div class="logo-badge">${COMPANY?.logo_text || 'H&S'}</div><h1>${COMPANY?.name || 'H&S(HR)'}</h1><p>${t('Sign in to continue')}</p></div>
    <form class="card auth-card" id="login" autocomplete="on">
      <label class="field"><span>${t('Email or employee code')}</span><input class="input" name="email" autocomplete="username" required dir="ltr"></label>
      <label class="field"><span>${t('Password')}</span><input class="input" name="password" type="password" autocomplete="current-password" required dir="ltr"></label>
      <button class="btn primary block lg" type="submit">${t('Log in')}</button>
      <button type="button" class="btn ghost block mt" id="lang">${icon('globe', 18)} ${getLang() === 'ar' ? 'English' : 'العربية'}</button>
    </form></main>`);
  $('#lang').onclick = () => { setLang(getLang() === 'ar' ? 'en' : 'ar'); renderLogin(); };
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]'); btn.classList.add('is-busy');
    try {
      const r = await api('/auth/login', { method: 'POST', body: formData(e.target) });
      if (r.must_change_password) { await boot(); return; }
      location.hash = '#/'; await boot();
    } catch (err) { toast(err.code === 'invalid_credentials' ? t('Wrong email or password') : err.message, 'error'); }
    finally { btn.classList.remove('is-busy'); }
  };
}

function renderChangePassword(forced) {
  const body = html`<form id="cp" class="${forced ? 'card auth-card' : ''}">
      ${forced ? html`<p class="muted">${t('You must set a new password before continuing.')}</p>` : ''}
      <label class="field"><span>${t('Current password')}</span><input class="input" type="password" name="current_password" required autocomplete="current-password" dir="ltr"></label>
      <label class="field"><span>${t('New password')}</span><input class="input" type="password" name="new_password" required minlength="10" autocomplete="new-password" dir="ltr"></label>
      <label class="field"><span>${t('Repeat new password')}</span><input class="input" type="password" name="repeat" required autocomplete="new-password" dir="ltr"></label>
      <button class="btn primary block lg">${t('Save')}</button></form>`;
  let m;
  if (forced) mount(root, html`<main class="auth"><div class="auth-hero"><div class="logo-badge">${icon('lock', 34)}</div><h1>${t('Change password')}</h1></div>${body}</main>`);
  else m = modal(html`<div class="modal-head"><h3>${t('Change password')}</h3><button class="icon-btn" data-close>${icon('x')}</button></div>${body}`, { sheet: true });
  $('#cp').onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (d.new_password !== d.repeat) return toast(t('Passwords do not match'), 'error');
    try {
      await api('/auth/change-password', { method: 'POST', body: { current_password: d.current_password, new_password: d.new_password } });
      toast(t('Password changed'), 'ok'); m?.close(); if (forced) boot();
    } catch (err) { toast(err.message, 'error'); }
  };
}

// ---------------------------------------------------------------- shell
function renderShell() {
  mount(root, html`<div class="shell">
    <div id="view" class="view"></div>
    <nav class="tabbar" aria-label="Main">
      <a href="#/" data-tab="/">${icon('usercheck', 26)}<span>${t('Schedule')}</span></a>
      <a href="#/dashboard" data-tab="/dashboard">${icon('grid', 26)}<span>${t('Dashboard')}</span></a>
      <div class="fab-slot"><button class="fab" id="fab" aria-label="${t('New Request')}">${icon('plus', 30)}</button></div>
      <a href="#/requests" data-tab="/requests">${icon('doc', 26)}<span>${t('My Requests')}</span></a>
      <a href="#/menu" data-tab="/menu">${icon('menu', 26)}<span>${t('Menu')}</span></a>
    </nav></div>`);
  $('#fab').onclick = openNewRequestSheet;
  const view = $('#view');
  router = createRouter([
    ['/', pageSchedule], ['/dashboard', pageDashboard], ['/requests', pageRequests], ['/requests/new', pageNewRequest],
    ['/menu', pageMenu], ['/history', pageHistory], ['/penalties', pagePenalties], ['/breaks', pageBreaks],
    ['/checkins', pageCheckins], ['/claims', (c) => pageRequestType(c, 'claim', 'My Claims')],
    ['/adjustments', pageAdjustments], ['/assignments', pageAssignments],
    ['/directory', pageDirectory], ['/payroll', pagePayroll], ['/payroll/:id', pagePayslip], ['/profile', pageProfile],
    ['/notifications', pageNotifications],
  ], {
    outlet: view,
    before: () => { mount(view, html`<div class="spinner"></div>`); window.scrollTo(0, 0); },
    after: (path) => {
      const top = '/' + (path.split('/')[1] || '');
      $$('.tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === top || (top === '/' && a.dataset.tab === '/')));
    },
    notFound: () => router.navigate('/'),
  });
  router.go();
  refreshBell();
}

async function refreshBell() {
  try { const n = await api('/me/notifications'); $$('.bell-dot').forEach(d => d.classList.toggle('hidden', !n.unread)); } catch { /* ignore */ }
}

const avatar = (u = ME, cls = '') => html`<div class="avatar ${cls}" style="background:${u.avatar_color || '#8e44ad'}">${initials(u.name)}</div>`;
const bell = () => html`<a class="icon-btn" href="#/notifications" aria-label="${t('Notifications')}">${icon('bell', 24)}<span class="dot bell-dot hidden"></span></a>`;
const pageHead = (title, { back = false, right = '' } = {}) => html`<header class="page-head">
  ${back ? html`<a class="icon-btn" href="${back === true ? '#/menu' : back}">${icon('chevL', 22, 'flip-rtl')}</a>` : html`<a class="avatar-link" href="#/profile">${avatar(ME, 'sm2')}</a>`}
  <h1>${title}</h1>${right || bell()}</header>`;
const statusBadge = (s) => html`<span class="badge ${s}">${t(s)}</span>`;
const monthPicker = (m) => html`<input class="input month-input" type="month" id="month" value="${m}" max="${todayIn().slice(0, 7)}">`;

// ---------------------------------------------------------------- Schedule (home)
async function pageSchedule({ outlet, query }) {
  const data = await api('/me/schedule', { query: { date: query.date } });
  const sel = data.selected;
  const [y, m] = sel.split('-');
  const monthName = new Date(Date.UTC(+y, +m - 1, 15)).toLocaleDateString(getLang() === 'ar' ? 'ar-EG' : 'en-US', { month: 'long', timeZone: 'UTC' });
  const weekday = new Date(sel + 'T12:00:00Z').toLocaleDateString(getLang() === 'ar' ? 'ar-EG' : 'en-US', { weekday: 'long', timeZone: 'UTC' });
  mount(outlet, html`
    <header class="profile-head">
      <a href="#/profile" class="row gap grow">
        ${avatar(ME, 'xl')}
        <div class="grow"><div class="ph-name">${ME.name}</div><div class="ph-title">${ME.title || ''}</div><div class="ph-dept">${loc(ME, 'department')}</div></div>
      </a>${bell()}
    </header>
    <section class="card week-card">
      <div class="row between week-top">
        <label class="row gap month-label">${icon('calsearch', 30)}<b>${monthName}</b><span>${y}</span>
          <input type="date" id="jump" value="${sel}" aria-label="date"></label>
        <span class="weekday">(${weekday})</span>
      </div>
      <div class="week">
        <button class="wk-nav" data-action="shift" data-d="-7" aria-label="prev">${icon('chevL', 18, 'flip-rtl')}</button>
        ${data.days.map(d => html`<a class="day ${d.date === sel ? 'sel' : ''} ${d.date === data.today ? 'today' : ''}" href="#/?date=${d.date}">
          <span class="num">${Number(d.date.slice(8))}</span><i class="pip ${d.shifts ? 'has' : ''} ${d.holiday ? 'hol' : ''}"></i></a>`)}
        <button class="wk-nav" data-action="shift" data-d="7" aria-label="next">${icon('chevR', 18, 'flip-rtl')}</button>
      </div>
    </section>
    <section id="shifts">${data.shifts.length ? data.shifts.map(shiftCard) : html`<div class="card empty">${icon('coffee', 42)}<div>${data.days.find(d => d.date === sel)?.holiday || t('No shifts on this day')}</div></div>`}</section>`);
  $('#jump').onchange = (e) => e.target.value && router.navigate('/?date=' + e.target.value);
  onAction(outlet, {
    shift: (el) => router.navigate('/?date=' + addDays(sel, Number(el.dataset.d))),
    signin: (el) => punch(data.shifts.find(s => s.schedule_id === +el.dataset.id), 'in'),
    signout: (el) => punch(data.shifts.find(s => s.schedule_id === +el.dataset.id), 'out'),
    breakstart: async (el) => { await api('/attendance/break/start', { method: 'POST', body: { schedule_id: +el.dataset.id } }); router.go(); },
    breakend: async (el) => { await api('/attendance/break/end', { method: 'POST', body: { schedule_id: +el.dataset.id } }); router.go(); },
  });
  refreshBell();
  // re-render when the sign-in window opens
  const nextOpen = data.shifts.filter(s => s.state === 'upcoming').map(s => new Date(s.opens_at) - Date.now()).filter(ms => ms > 0 && ms < 6 * 3600e3);
  if (nextOpen.length) { const tm = setTimeout(() => { if (location.hash.startsWith('#/') && $('#shifts')) router.go(); }, Math.min(...nextOpen) + 500); window.addEventListener('hashchange', () => clearTimeout(tm), { once: true }); }
}

function shiftCard(s) {
  const a = s.attendance;
  const title = s.shift.name;
  const openB = fmtTime(s.opens_at);
  let body;
  switch (s.state) {
    case 'open':
      body = html`<button class="btn primary block lg" data-action="signin" data-id="${s.schedule_id}">${icon('signin', 24, 'flip-rtl')} ${t('Sign In')}</button>`; break;
    case 'upcoming':
      body = html`<button class="btn primary block lg" disabled>${icon('clock', 22)} ${t('Opens at {t}', { t: openB })}</button>`; break;
    case 'signed_in':
      body = html`<div class="punch-info">${icon('check', 18)} ${t('Signed in at {t}', { t: fmtTime(a.check_in_at) })}
          ${a.late_minutes ? html`<span class="badge late">${t('Late {m} min', { m: a.late_minutes })}</span>` : ''}</div>
        <div class="row gap"><button class="btn soft grow" data-action="breakstart" data-id="${s.schedule_id}">${icon('coffee', 20)} ${t('Start Break')}</button>
        <button class="btn danger grow" data-action="signout" data-id="${s.schedule_id}">${icon('signout', 20, 'flip-rtl')} ${t('Sign Out')}</button></div>`; break;
    case 'on_break': {
      const ob = s.breaks.find(b => !b.end_at);
      body = html`<div class="punch-info warn">${icon('coffee', 18)} ${t('On break since {t}', { t: fmtTime(ob?.start_at) })}</div>
        <button class="btn warn block lg" data-action="breakend" data-id="${s.schedule_id}">${t('End Break')}</button>`; break;
    }
    case 'completed':
      body = html`<div class="done-grid">
        <div><small>${t('Sign In')}</small><b>${fmtTime(a.check_in_at)}</b></div>
        <div><small>${t('Sign Out')}</small><b>${fmtTime(a.check_out_at)}</b></div>
        <div><small>${t('Worked')}</small><b>${hm(a.worked_minutes)}</b></div></div>`; break;
    case 'missed':
      body = html`<a class="btn ghost block" href="#/requests/new?type=adjustment&date=${s.date}&schedule_id=${s.schedule_id}">${t('Missed — submit an adjustment')}</a>`; break;
    default:
      body = html`<div class="punch-info">${statusBadge(s.state)}</div>`;
  }
  return html`<article class="card shift-card" style="--shift:${s.shift.color}">
    <h3 class="shift-title ellipsis" title="${title}">${title}</h3>
    <p class="shift-sub">${t('Sign-In Starting')} - ${openB} - ${fmtTime(s.starts_at)}</p>
    ${s.remote ? html`<div class="center mb"><span class="badge remote">${icon('wifi', 14)} ${t('Remote day')}</span></div>` : ''}
    ${s.leave && s.state !== 'leave' ? html`<div class="center mb"><span class="badge leave">${t('On leave')}</span></div>` : ''}
    ${body}</article>`;
}

async function punch(shift, kind) {
  const ok = await startPunch({ shift, kind, requireSelfie: kind === 'in' ? FEATURES.require_selfie_in : FEATURES.require_selfie_out });
  if (ok) { toast(kind === 'in' ? t('Signed in successfully') : t('Signed out successfully'), 'ok'); router.go(); }
}

// ---------------------------------------------------------------- Dashboard
async function pageDashboard({ outlet, query }) {
  const month = query.month || todayIn().slice(0, 7);
  const d = await api('/me/dashboard', { query: { month } });
  const s = d.stats;
  const tile = (n, unit, label, ic, color) => html`<div class="stat card"><div class="row between"><div><b class="stat-n">${n}</b> <span class="muted">${unit}</span></div>
     <span class="stat-ic" style="color:${color}">${icon(ic, 30)}</span></div><div class="stat-label">${label}</div></div>`;
  mount(outlet, html`${pageHead(t('Dashboard'))}
    <h2 class="section-title">${t('Balance')}</h2>
    <div class="balances">${d.balances.map(b => html`<div class="card bal"><b>${fmtNum(b.remaining)}</b><span>${loc(b, 'name')}</span>
        <small class="muted">${fmtNum(b.used)} / ${fmtNum(b.entitled)}</small></div>`)}</div>
    <h2 class="section-title">${t('Statistics')}</h2>
    <div class="row between mb"><b class="sub-title">${t('Used This Month')}</b>${monthPicker(month)}</div>
    <div class="hero-stat"><b>${fmtNum(s.hours_worked, 1)}</b><span>${t('Hours Worked This Month')}</span></div>
    <div class="stats-grid">
      ${tile(s.absent_days, t('Days'), t('Absent'), 'shieldoff', '#e5484d')}
      ${tile(s.remote_days, t('Days'), t('Used Remote Days'), 'wifi', '#0a95ff')}
      ${tile(fmtNum(s.penalties), '', t('Penalties'), 'hourglass', '#e5484d')}
      ${tile(fmtNum(s.attended_days), '', t('Attended Days'), 'calplus', '#1fb36b')}
      ${tile(s.late_days, t('Days'), t('Late Days'), 'clock', '#f39c12')}
      ${tile(s.pending_requests, '', t('Pending'), 'doc', '#8e44ad')}
    </div>`);
  $('#month').onchange = (e) => e.target.value && router.navigate('/dashboard?month=' + e.target.value);
}

// ---------------------------------------------------------------- Requests
const REQ_TYPES = [
  ['leave', 'Leave', 'calendar', '#0a95ff'], ['permission', 'Permission', 'clock', '#f39c12'], ['remote', 'Remote Work', 'wifi', '#16a085'],
  ['adjustment', 'Adjustment', 'pencil', '#e67e22'], ['claim', 'Claim', 'wallet', '#1fb36b'], ['overtime', 'Overtime', 'hourglass', '#8e44ad'],
  ['advance', 'Salary advance', 'money', '#2c3e50'],
];
function openNewRequestSheet() {
  const m = modal(html`<div class="modal-head"><h3>${t('New Request')}</h3><button class="icon-btn" data-close>${icon('x')}</button></div>
    <div class="quick-grid">${REQ_TYPES.map(([k, label, ic, c]) => html`<a class="quick" href="#/requests/new?type=${k}" data-close>
      <span class="q-ic" style="background:${c}1a;color:${c}">${icon(ic, 26)}</span><span>${t(label)}</span></a>`)}</div>`, { sheet: true });
  void m;
}

function requestLine(r) {
  const typeLabel = r.type === 'leave' ? (loc(r, 'leave_type') || t('Leave')) : t(REQ_TYPES.find(x => x[0] === r.type)?.[1] || r.type);
  const when = r.start_date === r.end_date || !r.end_date ? fmtDate(r.start_date) : `${fmtDate(r.start_date)} → ${fmtDate(r.end_date)}`;
  const extra = ['claim', 'advance'].includes(r.type) ? fmtMoney(r.amount, COMPANY.currency) : r.type === 'permission' || r.type === 'adjustment' ? [r.start_time, r.end_time].filter(Boolean).join(' – ')
    : r.type === 'overtime' ? `${r.hours} h` : r.days ? `${r.days} ${t('days')}` : '';
  const ic = REQ_TYPES.find(x => x[0] === r.type) || REQ_TYPES[0];
  return html`<article class="card req">
    <div class="row gap"><span class="q-ic" style="background:${ic[3]}1a;color:${ic[3]}">${icon(ic[2], 22)}</span>
      <div class="grow"><div class="row between"><b>${typeLabel}</b>${statusBadge(r.status)}</div>
      <div class="muted small">${when}${extra ? html` · ${extra}` : ''}</div></div></div>
    <p class="req-reason">${r.reason}</p>
    ${r.review_note ? html`<p class="small muted">${t('Review note')}: ${r.review_note}${r.reviewer ? ` — ${r.reviewer}` : ''}</p>` : ''}
    ${r.status === 'pending' ? html`<button class="btn ghost sm" data-action="cancel" data-id="${r.id}">${t('Cancel')}</button>` : ''}
  </article>`;
}

async function pageRequests({ outlet, query }) {
  const status = ['pending', 'approved', 'rejected'].includes(query.status) ? query.status : 'pending';
  const d = await api('/requests', { query: { status } });
  mount(outlet, html`<header class="page-head"><button class="icon-btn" id="newreq" aria-label="${t('New Request')}">${icon('plus', 24)}</button><h1>${t('My Requests')}</h1><span style="width:44px"></span></header>
    <div class="seg mb">${['pending', 'approved', 'rejected'].map(s => html`<button class="${s === status ? 'active' : ''}" data-action="tab" data-s="${s}">${t(s[0].toUpperCase() + s.slice(1))}</button>`)}</div>
    <div class="list">${d.items.length ? d.items.map(requestLine) : html`<div class="empty">${icon('doc', 48)}<div>${t('No requests here')}</div></div>`}</div>`);
  $('#newreq').onclick = openNewRequestSheet;
  onAction(outlet, {
    tab: (el) => router.navigate('/requests?status=' + el.dataset.s),
    cancel: async (el) => { if (await confirmBox(t('Cancel request?'), { danger: true })) { await api(`/requests/${el.dataset.id}/cancel`, { method: 'POST' }); router.go(); } },
  });
}

const segTabs = (cur, list) => html`<div class="seg mb">${list.map(([k, l]) => html`<button class="${k === cur ? 'active' : ''}" data-action="tab" data-s="${k}">${t(l)}</button>`)}</div>`;
const STATUS_TABS = [['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']];
const cancelAction = async (el) => { if (await confirmBox(t('Cancel request?'), { danger: true })) { await api(`/requests/${el.dataset.id}/cancel`, { method: 'POST' }); router.go(); } };

async function pageRequestType({ outlet, query }, type, title) {
  const status = ['pending', 'approved', 'rejected'].includes(query.status) ? query.status : 'pending';
  const d = await api('/requests', { query: { type, status } });
  const base = location.hash.slice(1).split('?')[0];
  mount(outlet, html`${pageHead(t(title), { back: true })}${segTabs(status, STATUS_TABS)}
    <div class="list pb-cta">${d.items.length ? d.items.map(requestLine) : html`<div class="empty">${icon(type === 'claim' ? 'wallet' : 'pencil', 48)}<div>${t('No requests here')}</div></div>`}</div>
    <a class="btn primary block lg sticky-cta" href="#/requests/new?type=${type}">${icon('plus', 20)} ${t(type === 'claim' ? 'Add New Claim' : 'New Request')}</a>`);
  onAction(outlet, { tab: (el) => router.navigate(`${base}?status=${el.dataset.s}`), cancel: cancelAction });
}

// My Adjustments: approved bonuses / deductions, plus attendance-correction requests.
async function pageAdjustments({ outlet, query }) {
  const tab = ['bonus', 'deduction', 'corrections'].includes(query.tab) ? query.tab : 'bonus';
  let body;
  if (tab === 'corrections') {
    const d = await api('/requests', { query: { type: 'adjustment' } });
    body = html`<div class="list pb-cta">${d.items.length ? d.items.map(requestLine) : html`<div class="empty">${icon('pencil', 48)}<div>${t('No Data Available')}</div></div>`}</div>
      <a class="btn primary block lg sticky-cta" href="#/requests/new?type=adjustment">${icon('plus', 20)} ${t('Request a correction')}</a>`;
  } else {
    const d = await api('/me/pay-adjustments');
    const items = d.items.filter(x => x.kind === tab);
    const plus = tab === 'bonus'; const c = plus ? '#1fb36b' : '#e5484d';
    body = html`<div class="list">${items.length ? items.map(a => html`<article class="card row gap">
        <div class="grow"><b>${a.reason}</b><div class="tiny muted">${fmtDate(a.month + '-15', { month: 'long', year: 'numeric' })}${a.created_by_name ? ` · ${t('Added by {n}', { n: a.created_by_name })}` : ''}${a.approved_by_name && a.approved_by_name !== a.created_by_name ? ` · ${t('Approved by {n}', { n: a.approved_by_name })}` : ''}</div></div>
        <b style="color:${c}" class="nowrap">${plus ? '+' : '−'}${fmtMoney(a.amount, COMPANY.currency)}</b></article>`)
      : html`<div class="empty">${icon(plus ? 'star' : 'money', 48)}<div>${t('No Data Available')}</div></div>`}</div>`;
  }
  mount(outlet, html`${pageHead(t('Adjustments'), { back: true })}${segTabs(tab, [['bonus', 'Bonus'], ['deduction', 'Deductions'], ['corrections', 'Corrections']])}${body}`);
  onAction(outlet, { tab: (el) => router.navigate('/adjustments?tab=' + el.dataset.s), cancel: cancelAction });
}

async function pageNewRequest({ outlet, query }) {
  const type = REQ_TYPES.some(x => x[0] === query.type) ? query.type : 'leave';
  const today = todayIn();
  const [lts, dash, loans] = await Promise.all([api('/me/leave-types'), type === 'leave' ? api('/me/dashboard') : null, ['claim', 'advance'].includes(type) ? api('/me/loans') : null]);
  const bal = Object.fromEntries((dash?.balances || []).map(b => [b.leave_type_id, b]));
  const leaveTypes = lts.items.filter(l => l.code !== 'permission');
  const date = (name, label, val = query.date || today, extra = {}) => html`<label class="field"><span>${t(label)}</span><input class="input" type="date" name="${name}" value="${val}" ${extra.max ? html`max="${extra.max}"` : ''} required></label>`;
  const timeF = (name, label, req = true) => html`<label class="field"><span>${t(label)}</span><input class="input" type="time" name="${name}" ${req ? 'required' : 'data-optional'}></label>`;
  let fields;
  switch (type) {
    case 'leave': fields = html`<label class="field"><span>${t('Leave type')}</span><select class="input" name="leave_type_id" data-type="int" required>
        ${leaveTypes.map(l => html`<option value="${l.id}">${loc(l, 'name')}${bal[l.id] ? ` — ${fmtNum(bal[l.id].remaining)} ${t('remaining')}` : ''}</option>`)}</select></label>
      <div class="grid2">${date('start_date', 'From')}${date('end_date', 'To')}</div>`; break;
    case 'remote': fields = html`<div class="grid2">${date('start_date', 'From')}${date('end_date', 'To')}</div>`; break;
    case 'permission': fields = html`${date('start_date', 'Date')}
      <label class="field"><span>${t('Kind')}</span><select class="input" name="permission_kind"><option value="late_arrival">${t('Late arrival')}</option>
        <option value="early_leave">${t('Early leave')}</option><option value="mid_day">${t('Mid-day')}</option></select></label>
      <div class="grid2">${timeF('start_time', 'Start time')}${timeF('end_time', 'End time')}</div>`; break;
    case 'adjustment': fields = html`${date('start_date', 'Date', query.date || today, { max: today })}
      ${query.schedule_id ? html`<input type="hidden" name="schedule_id" value="${query.schedule_id}" data-type="int">` : ''}
      <div class="grid2">${timeF('start_time', 'Sign-in time', false)}${timeF('end_time', 'Sign-out time', false)}</div>`; break;
    case 'claim': fields = html`${date('start_date', 'Date', today, { max: today })}
      <div class="grid2"><label class="field"><span>${t('Amount')} (${COMPANY.currency})</span><input class="input" type="number" step="0.01" min="1" name="amount" data-type="number" required></label>
      <label class="field"><span>${t('Category')}</span><select class="input" name="category">${['transport', 'meals', 'supplies', 'travel', 'phone', 'other'].map(c => html`<option value="${c}">${t(c)}</option>`)}</select></label></div>
      <label class="field"><span>${t('Receipt')}</span><input class="input" type="file" id="att" accept="image/jpeg,image/png,image/webp,application/pdf"></label>
      <p class="tiny muted">${t('A receipt is required above {n}', { n: fmtMoney(loans.limits.receipt_above, COMPANY.currency) })}</p>`; break;
    case 'advance': fields = html`<div class="grid2"><label class="field"><span>${t('Amount')} (${COMPANY.currency})</span><input class="input" type="number" step="0.01" min="1" max="${loans.limits.max}" name="amount" data-type="number" required></label>
      <label class="field"><span>${t('Installments')}</span><select class="input" name="installments" data-type="int">${Array.from({ length: loans.limits.max_installments }, (_, i) => html`<option value="${i + 1}">${i + 1}</option>`)}</select></label></div>
      <p class="tiny muted">${t('Maximum advance: {n}', { n: fmtMoney(loans.limits.max, COMPANY.currency) })}</p>
      <input type="hidden" name="start_date" value="${today}">`; break;
    case 'overtime': fields = html`${date('start_date', 'Date', today, { max: today })}
      <label class="field"><span>${t('Hours')}</span><input class="input" type="number" step="0.5" min="0.5" max="12" name="hours" data-type="number" required></label>`; break;
  }
  const meta = REQ_TYPES.find(x => x[0] === type);
  mount(outlet, html`${pageHead(t(meta[1]), { back: '#/requests', right: html`<span style="width:44px"></span>` })}
    <div class="type-tabs">${REQ_TYPES.map(([k, l, ic, c]) => html`<a class="${k === type ? 'active' : ''}" href="#/requests/new?type=${k}" style="--c:${c}">${icon(ic, 18)} ${t(l)}</a>`)}</div>
    <form class="card" id="rf">${fields}
      <label class="field"><span>${t('Reason')}</span><textarea class="input" name="reason" required minlength="3" maxlength="1000"></textarea></label>
      <button class="btn primary block lg">${icon('send', 20, 'flip-rtl')} ${t('Submit')}</button></form>`);
  $('#rf').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button.primary'); btn.classList.add('is-busy');
    try {
      const body = { type, ...formData(e.target) };
      if (!body.end_date && ['leave', 'remote'].includes(type)) body.end_date = body.start_date;
      const f = $('#att')?.files?.[0];
      if (f) { if (f.size > 2.5 * 1024 * 1024) throw new Error('File too large (max 2.5 MB)'); body.attachment = await readAsDataUrl(f); }
      await api('/requests', { method: 'POST', body });
      toast(t('Request sent'), 'ok'); router.navigate('/requests?status=pending');
    } catch (err) { toast(err.message, 'error'); } finally { btn.classList.remove('is-busy'); }
  };
}
const readAsDataUrl = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });

// ---------------------------------------------------------------- Menu
function pageMenu({ outlet }) {
  const items = [
    ['/history', 'History', 'history', '#1d2128'], ['/penalties', 'My Penalties', 'penalty', '#b5b82c'],
    ['/breaks', 'Breaks', 'coffee', '#8d5a4a'], ['/checkins', 'Check-Ins', 'usercheck', '#0a95ff'],
    ['/claims', 'My Claims', 'wallet', '#1fb36b'], ['/assignments', 'My Assignments', 'clipboard', '#2bb5c9'],
    ['/directory', 'Employee Directory', 'list', '#0a95ff'], ['/payroll', 'Payroll', 'money', '#1fb36b'],
    ['/adjustments', 'My Adjustments', 'pencil', '#f39c12'],
  ];
  const staff = ME.is_admin || (ME.permissions || []).length > 0; // anyone the admin gave a permission to
  mount(outlet, html`<header class="page-head menu-head">
      <button class="btn ghost lang-btn" data-action="lang">${t('Language')} ${icon('globe', 20)}</button><h1>${t('Menu')}</h1>${bell()}</header>
    <div class="tiny muted version">V 1.0.0</div>
    <a class="card profile-card row gap" href="#/profile">${avatar(ME, 'lg2')}
      <div class="grow"><div class="ph-name">${ME.name}</div><div class="ph-title">${ME.title || ''}</div><div class="ph-dept">${loc(ME, 'department')}</div></div>
      ${icon('chevR', 22, 'flip-rtl muted')}</a>
    <div class="menu-grid">${items.map(([href, label, ic, c]) => html`<a class="card menu-tile" href="#${href}"><span>${t(label)}</span><span class="mt-ic" style="color:${c}">${icon(ic, 30)}</span></a>`)}</div>
    ${staff ? html`<div class="menu-grid"><a class="card menu-tile" href="/admin/"><span>${t('Admin panel')}</span><span class="mt-ic" style="color:#6c5ce7">${icon('shield', 30)}</span></a>
      ${ME.role === 'developer' ? html`<a class="card menu-tile" href="/dev/"><span>${t('Developer console')}</span><span class="mt-ic" style="color:#2c3e50">${icon('terminal', 30)}</span></a>` : ''}</div>` : ''}
    <button class="card logout row between" data-action="logout"><span class="row gap"><span class="lo-ic">${icon('logout', 22, 'flip-rtl')}</span><b>${t('Log Out')}</b></span>${avatar(ME, 'sm')}</button>`);
  onAction(outlet, {
    lang: () => { setLang(getLang() === 'ar' ? 'en' : 'ar'); renderShell(); location.hash = '#/menu'; },
    logout: async () => { await api('/auth/logout', { method: 'POST' }); ME = null; renderLogin(); },
  });
}

// ---------------------------------------------------------------- History / check-ins / penalties / breaks
async function monthPage(outlet, query, path, title, renderRows, { pre = '', top = '', filter = (x) => x } = {}) {
  const month = query.month || todayIn().slice(0, 7);
  const d = await api(path, { query: { month } });
  const items = filter(d.items);
  mount(outlet, html`${pageHead(t(title), { back: true })}${pre}${top}<div class="row end mb">${monthPicker(month)}</div>
    <div class="list">${items.length ? renderRows(items) : html`<div class="empty">${icon('calendar', 48)}<div>${t('No records this month')}</div></div>`}</div>`);
  $('#month').onchange = (e) => {
    if (!e.target.value) return;
    const q = new URLSearchParams(location.hash.split('?')[1] || ''); q.set('month', e.target.value);
    router.navigate(`${location.hash.slice(1).split('?')[0]}?${q}`);
  };
  return d;
}
const flagsView = (flags) => flags?.length ? html`<div class="row wrap gap-s mt-s">${flags.map(f => html`<span class="badge warn">${t(f)}</span>`)}</div>` : '';

function pageHistory({ outlet, query }) {
  return monthPage(outlet, query, '/me/history', 'History', (items) => items.map(a => html`<article class="card hist">
    <div class="row between gap"><b class="grow">${fmtDate(a.date, { weekday: 'short', day: 'numeric', month: 'short' })}</b>${statusBadge(a.status)}
      ${['absent', 'present', 'late', 'remote'].includes(a.status) ? html`<a class="icon-btn sm soft" title="${t('Request a correction')}" aria-label="${t('Request a correction')}"
        href="#/requests/new?type=adjustment&date=${a.date}${a.schedule_id ? `&schedule_id=${a.schedule_id}` : ''}">${icon('pencil', 16)}</a>` : ''}</div>
    ${a.shift_name ? html`<div class="small muted ellipsis">${a.shift_name}</div>` : ''}
    ${a.check_in_at ? html`<div class="done-grid mt-s"><div><small>${t('Sign In')}</small><b>${fmtTime(a.check_in_at)}</b></div>
      <div><small>${t('Sign Out')}</small><b>${fmtTime(a.check_out_at)}</b></div><div><small>${t('Worked')}</small><b>${hm(a.worked_minutes)}</b></div></div>` : ''}
    ${a.late_minutes ? html`<span class="badge late mt-s">${t('Late {m} min', { m: a.late_minutes })}</span>` : ''}${flagsView(a.flags)}</article>`));
}

async function pageCheckins({ outlet, query }) {
  if (query.tab === 'photos') return pagePunchPhotos({ outlet, query });
  const month = query.month || todayIn().slice(0, 7);
  const [today, d] = await Promise.all([api('/attendance/today'), api('/me/visits', { query: { month } })]);
  const active = today.shifts.find(s => s.state === 'signed_in');
  const onBreak = today.shifts.some(s => s.state === 'on_break');
  mount(outlet, html`${pageHead(t('Check-Ins'), { back: true })}${segTabs('visits', CHECKIN_TABS)}
    ${active ? html`<button class="btn primary block lg mb" data-action="visit">${icon('pin', 22)} ${t('New Check-In')}</button>`
    : !d.items.length ? html`<div class="empty-hero">${icon('map', 56)}<h3>${onBreak ? t('End your break before checking in') : t('You need to sign in before check in')}</h3>
        <p class="muted small">${t('Start with the first check in after sign in')}</p></div>`
    : html`<p class="small muted center mb">${onBreak ? t('End your break before checking in') : t('You need to sign in before check in')}</p>`}
    ${d.items.length ? html`<div class="row between mb"><b>${t('This month')}</b>${monthPicker(month)}</div>` : ''}
    <div class="list">${d.items.map(v => html`<article class="card row gap visit">
      ${v.selfie_id ? html`<img class="vs-img" loading="lazy" src="/api/files/${v.selfie_id}" alt="">` : ''}
      <div class="grow"><b>${v.place}</b>${v.note ? html`<div class="small muted">${v.note}</div>` : ''}
        <div class="tiny muted">${fmtDate(v.date, { day: 'numeric', month: 'short' })} · ${fmtTime(v.at)}</div></div>
      <a class="icon-btn sm soft" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=${v.lat}&mlon=${v.lng}#map=17/${v.lat}/${v.lng}" aria-label="${t('Map')}">${icon('pin', 18)}</a></article>`)}</div>`);
  $('#month')?.addEventListener('change', (e) => e.target.value && router.navigate('/checkins?month=' + e.target.value));
  onAction(outlet, {
    tab: (el) => router.navigate('/checkins?tab=' + el.dataset.s),
    visit: () => {
      const m = modal(html`<div class="modal-head"><h3>${t('New Check-In')}</h3><button class="icon-btn" data-close>${icon('x')}</button></div>
        <form id="vf"><label class="field"><span>${t('Place / client')}</span><input class="input" name="place" required minlength="2" maxlength="120" autocomplete="off"></label>
        <label class="field"><span>${t('Note')}</span><textarea class="input" name="note" maxlength="500" data-optional></textarea></label>
        <button class="btn primary block lg">${t('Continue')}</button></form>`, { sheet: true });
      $('#vf', m.el).onsubmit = async (e) => {
        e.preventDefault();
        const extra = formData(e.target); if (!extra.note) delete extra.note;
        m.close();
        if (await startPunch({ shift: active, kind: 'visit', extra })) { toast(t('Check-in recorded'), 'ok'); router.go(); }
      };
    },
  });
}
const CHECKIN_TABS = [['visits', 'Field check-ins'], ['photos', 'Sign-in photos']];

async function pagePunchPhotos({ outlet, query }) {
  onAction(outlet, { tab: (el) => router.navigate('/checkins?tab=' + el.dataset.s) });
  await monthPage(outlet, query, '/me/history', 'Check-Ins', (items) => items.map(a => html`<article class="card checkin">
    <div class="row between mb"><b>${fmtDate(a.date, { weekday: 'long', day: 'numeric', month: 'short' })}</b>${statusBadge(a.status)}</div>
    <div class="ci-grid">
      <div>${a.in_selfie_id ? html`<img class="selfie" loading="lazy" src="/api/files/${a.in_selfie_id}" alt="">` : html`<div class="selfie ph">${icon('camera', 30)}</div>`}
        <div class="small mt-s"><b>${t('Sign In')}</b> ${fmtTime(a.check_in_at)}</div><div class="tiny muted">${a.in_distance_m != null ? `${a.in_distance_m} m` : ''}</div></div>
      <div>${a.out_selfie_id ? html`<img class="selfie" loading="lazy" src="/api/files/${a.out_selfie_id}" alt="">` : html`<div class="selfie ph">${icon('camera', 30)}</div>`}
        <div class="small mt-s"><b>${t('Sign Out')}</b> ${fmtTime(a.check_out_at)}</div><div class="tiny muted">${a.out_distance_m != null ? `${a.out_distance_m} m` : ''}</div></div>
    </div>${flagsView(a.flags)}</article>`), { pre: segTabs('photos', CHECKIN_TABS), filter: (x) => x.filter(a => a.check_in_at) });
}

function pagePenalties({ outlet, query }) {
  const tab = query.tab === 'applied' ? 'applied' : 'all';
  onAction(outlet, { tab: (el) => router.navigate(`/penalties?tab=${el.dataset.s}${query.month ? `&month=${query.month}` : ''}`) });
  return monthPage(outlet, query, '/me/penalties', 'My Penalties', (items) => items.map(p => html`<article class="card pen ${p.status === 'waived' ? 'faded' : ''}">
    <div class="row between"><b class="pen-days">${fmtNum(p.days)} <small>${t('day(s)')}</small></b>
      ${p.status === 'waived' ? html`<span class="badge waived">${t('Waived')}</span>` : html`<span class="badge salary">${t('From Salary')}</span>`}</div>
    <div class="row between mt-s"><span class="small">${p.reason}</span><span class="tiny muted nowrap">${fmtDate(p.date)}</span></div>
    <div class="tiny muted">${p.created_by_name ? t('Added by {n}', { n: p.created_by_name }) : t('Automatic (attendance rules)')}</div>
    ${p.waive_reason ? html`<div class="tiny muted">${p.waived_by_name ? t('Waived by {n}', { n: p.waived_by_name }) + ': ' : ''}${p.waive_reason}</div>` : ''}</article>`),
  { pre: segTabs(tab, [['all', 'All'], ['applied', 'Applied']]), filter: (x) => tab === 'applied' ? x.filter(p => p.status === 'active') : x });
}

async function pageBreaks({ outlet, query }) {
  const today = await api('/attendance/today');
  const s = today.shifts.find(x => ['signed_in', 'on_break'].includes(x.state));
  const ob = s?.state === 'on_break' ? s.breaks.find(b => !b.end_at) : null;
  const used = s ? s.breaks.reduce((x, b) => x + (b.minutes || 0), 0) : 0;
  const top = s ? html`<div class="break-hero">
      <button class="break-btn ${ob ? 'on' : ''}" data-action="${ob ? 'end' : 'start'}" data-id="${s.schedule_id}">${ob ? t('End Break') : t('Start Break')}</button>
      <div class="small muted mt">${ob ? html`${t('On break since {t}', { t: fmtTime(ob.start_at) })} · <b id="btimer"></b>`
        : s.shift.break_minutes ? t('{u} of {m} min used today', { u: used, m: s.shift.break_minutes }) : ''}</div></div>`
    : html`<p class="small muted center mb">${t('Sign in to your shift to take a break')}</p>`;
  onAction(outlet, {
    start: async (el) => { await api('/attendance/break/start', { method: 'POST', body: { schedule_id: +el.dataset.id } }); router.go(); },
    end: async (el) => { await api('/attendance/break/end', { method: 'POST', body: { schedule_id: +el.dataset.id } }); router.go(); },
  });
  const r = await monthPage(outlet, query, '/me/breaks', 'Breaks', (items) => items.map(b => html`<article class="card row gap">
    <span class="q-ic" style="background:#8d5a4a1a;color:#8d5a4a">${icon('coffee', 22)}</span>
    <div class="grow"><b>${fmtDate(b.date)}</b><div class="small muted">${fmtTime(b.start_at)} → ${b.end_at ? fmtTime(b.end_at) : '…'}</div></div>
    <b class="nowrap">${b.minutes} ${t('min')}</b></article>`), { top });
  if (ob) {
    const el = $('#btimer'); const t0 = new Date(ob.start_at).getTime();
    const tick = () => { if (!el.isConnected) return clearInterval(iv); const sec = Math.max(0, Math.floor((Date.now() - t0) / 1000)); el.textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`; };
    const iv = setInterval(tick, 1000); tick();
  }
  return r;
}

// ---------------------------------------------------------------- Assignments / Directory
async function pageAssignments({ outlet }) {
  const d = await api('/me/assignments');
  const next = { todo: 'in_progress', in_progress: 'done', done: 'todo' };
  const label = { todo: 'To do', in_progress: 'In progress', done: 'Done' };
  mount(outlet, html`${pageHead(t('My Assignments'), { back: true })}<div class="list">
    ${d.items.length ? d.items.map(a => html`<article class="card asg ${a.status}">
      <div class="row between gap"><b class="grow">${a.title}</b><span class="badge ${a.priority}">${a.priority}</span></div>
      ${a.description ? html`<p class="small muted">${a.description}</p>` : ''}
      <div class="row between mt-s"><span class="tiny muted">${a.due_date ? t('Due {d}', { d: fmtDate(a.due_date) }) : ''}${a.assigned_by ? ` · ${a.assigned_by}` : ''}</span>
        <button class="badge ${a.status} as-btn" data-action="cycle" data-id="${a.id}" data-next="${next[a.status]}">${t(label[a.status])} ↻</button></div></article>`)
    : html`<div class="empty">${icon('clipboard', 48)}<div>${t('No assignments')}</div></div>`}</div>`);
  onAction(outlet, { cycle: async (el) => { await api(`/me/assignments/${el.dataset.id}`, { method: 'PATCH', body: { status: el.dataset.next } }); router.go(); } });
}

const PRESENCE = { in: ['In office', '#1fb36b'], remote: ['Working remotely', '#0a95ff'], on_break: ['On break', '#f39c12'], left: ['Signed out', '#7b8190'],
  not_yet: ['Not in yet', '#b0b6c1'], absent: ['Absent', '#e5484d'], on_leave: ['On leave', '#8e44ad'], off: ['Day off', '#cfd3da'] };
async function pageDirectory({ outlet, query }) {
  const d = await api('/me/directory', { query: { q: query.q } });
  const f = query.f || 'all';
  const groups = { all: null, here: ['in', 'remote', 'on_break'], away: ['left', 'not_yet', 'absent', 'on_leave', 'off'] };
  const shown = groups[f] ? d.items.filter(u => groups[f].includes(u.presence)) : d.items;
  const n = (keys) => keys.reduce((s, k) => s + (d.counts[k] || 0), 0);
  mount(outlet, html`${pageHead(t('Employee Directory'), { back: true })}
    <div class="presence-sum card">
      <div><b class="okc">${n(['in'])}</b><span>${t('In office')}</span></div><div><b style="color:#0a95ff">${n(['remote'])}</b><span>${t('Remote')}</span></div>
      <div><b class="warnc">${n(['on_break'])}</b><span>${t('On break')}</span></div><div><b>${d.total}</b><span>${t('Everyone')}</span></div></div>
    <label class="search">${icon('search', 20)}<input class="input" id="q" placeholder="${t('Search')}" value="${query.q || ''}"></label>
    <div class="chips">${[['all', 'Everyone', d.total], ['here', 'Here now', n(groups.here)], ['away', 'Away', n(groups.away)]].map(([k, l, c]) => html`<a class="chip-f ${k === f ? 'on' : ''}" href="#/directory?f=${k}${query.q ? '&q=' + encodeURIComponent(query.q) : ''}">${t(l)} <em>${c}</em></a>`)}</div>
    <div class="list">${shown.map(u => html`<article class="card row gap">
      <div class="av-wrap">${avatar(u)}<i class="pres-dot" style="background:${PRESENCE[u.presence][1]}"></i></div>
      <div class="grow"><b>${u.name}</b><div class="small muted">${u.title || ''}</div><div class="tiny muted">${loc(u, 'department')}</div>
        <div class="pres" style="color:${PRESENCE[u.presence][1]}">${t(PRESENCE[u.presence][0])}${u.since ? ` · ${fmtTime(u.since)}` : ''}</div></div>
      ${u.phone ? html`<a class="icon-btn" href="tel:${u.phone}" aria-label="call">${icon('phone', 20)}</a>` : ''}
      <a class="icon-btn" href="mailto:${u.email}" aria-label="email">${icon('mail', 20)}</a></article>`)}</div>`);
  let tm; $('#q').oninput = (e) => { clearTimeout(tm); tm = setTimeout(() => router.navigate(`/directory?f=${f}&q=` + encodeURIComponent(e.target.value)), 350); };
  const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
}

// ---------------------------------------------------------------- Payroll
async function pagePayroll({ outlet }) {
  const [d, ln] = await Promise.all([api('/me/payslips'), api('/me/loans')]);
  const active = ln.items.filter(l => l.status === 'active');
  mount(outlet, html`${pageHead(t('Payroll'), { back: true })}
    ${active.map(l => html`<div class="card loan"><div class="row between"><b>${t('Salary advance')}</b><span class="badge warn">${t('Remaining')}: ${fmtMoney(l.remaining, COMPANY.currency)}</span></div>
      <div class="progress mt-s"><i style="width:${Math.round((l.paid_amount / l.principal) * 100)}%"></i></div>
      <div class="tiny muted mt-s">${fmtMoney(l.installment_amount, COMPANY.currency)} × ${l.installments} · ${t('from')} ${l.start_month}</div></div>`)}
    <div class="list">
    ${d.items.length ? d.items.map(p => html`<a class="card row gap" href="#/payroll/${p.id}"><span class="q-ic" style="background:#1fb36b1a;color:#1fb36b">${icon('money', 24)}</span>
      <div class="grow"><b>${fmtDate(p.month + '-15', { month: 'long', year: 'numeric' })}</b><div class="small muted">${t('Net salary')}</div></div>
      <div class="col end-items"><b>${fmtMoney(p.net, COMPANY.currency)}</b>${p.paid_at ? html`<span class="badge ok tiny">${p.received_at ? t('Received') : t('Paid')}</span>` : html`<span class="badge warn tiny">${t('Not paid yet')}</span>`}</div>${icon('chevR', 20, 'flip-rtl muted')}</a>`)
    : html`<div class="empty">${icon('money', 48)}<div>${t('No payslips yet')}</div></div>`}</div>`);
}
async function pagePayslip({ outlet, params }) {
  const p = await api('/me/payslips/' + Number(params.id));
  onAction(outlet, { received: async () => { await api(`/me/payslips/${p.id}/confirm`, { method: 'POST' }); router.go(); } });
  const line = (l, v, neg) => html`<div class="row between slip-line"><span>${t(l)}</span><b class="${neg && v ? 'neg' : ''}">${neg && v ? '− ' : ''}${fmtMoney(v, p.currency)}</b></div>`;
  mount(outlet, html`${pageHead(fmtDate(p.month + '-15', { month: 'long', year: 'numeric' }), { back: '#/payroll' })}
    <div class="hero-stat"><b>${fmtMoney(p.net, p.currency)}</b><span>${t('Net salary')}</span></div>
    ${p.paid_at ? html`<div class="card row between gap"><span>${icon('check', 18)} ${t('Paid')} · ${t(p.pay_method)} · ${fmtDate(p.paid_at)}</span>
      ${p.received_at ? html`<span class="badge ok">${t('Received')}</span>` : html`<button class="btn ok sm" data-action="received">${t('Confirm receipt')}</button>`}</div>`
      : html`<div class="card"><span class="badge warn">${t('Not paid yet')}</span></div>`}
    <div class="card"><h3 class="mb">${t('Earnings')}</h3>${line('Basic salary', p.base)}${line('Allowances', p.allowances)}${line('Bonuses', p.bonuses)}${line('Claims', p.claims)}${line('Overtime', p.overtime)}
      <div class="row between slip-line total"><span>${t('Gross')}</span><b>${fmtMoney(p.gross, p.currency)}</b></div></div>
    <div class="card"><h3 class="mb">${t('Deductions')}</h3>${line('Penalty deductions', p.penalty_deduction, true)}${line('Absence deductions', p.absence_deduction, true)}${line('Unpaid leave', p.unpaid_leave_deduction, true)}
      ${line('Other deductions', p.other_deductions, true)}${line('Loan installment', p.loan_deduction, true)}${line('Social insurance', p.social_insurance, true)}${line('Income tax', p.income_tax, true)}</div>
    ${p.details.adjustments?.length ? html`<div class="card small">${p.details.adjustments.map(a => html`<div class="row between slip-line"><span>${t(a.kind)}: ${a.reason}</span><b>${fmtMoney(a.amount, p.currency)}</b></div>`)}</div>` : ''}
    <div class="card small muted">${t('Hours worked')}: ${p.details.worked_hours} · ${t('Penalty days')}: ${p.details.penalty_days} · ${t('Absent days')}: ${p.details.absent_days} · ${t('Overtime hours')}: ${p.details.overtime_hours}</div>`);
}

// ---------------------------------------------------------------- Profile / notifications
async function pageProfile({ outlet }) {
  const [dev, ses] = await Promise.all([api('/me/devices'), api('/me/sessions')]);
  const row = (l, v) => v ? html`<div class="row between slip-line"><span class="muted">${t(l)}</span><b>${v}</b></div>` : '';
  mount(outlet, html`${pageHead(t('Profile'), { back: '#/menu' })}
    <div class="card center profile-big">${avatar(ME, 'lg')}<h2>${ME.name}</h2><div class="muted">${ME.title || ''}</div></div>
    <div class="card">${row('Employee code', ME.emp_code)}${row('Department', loc(ME, 'department'))}${row('Manager', ME.manager)}
      ${row('Email', ME.email)}${row('Phone', ME.phone)}${row('Hire date', ME.hire_date && fmtDate(ME.hire_date))}</div>
    <div class="card"><h3 class="mb">${t('My devices')}</h3>${dev.items.map(d => html`<div class="row between slip-line"><span class="row gap">${icon('device', 18)} ${d.label}</span>${statusBadge(d.status)}</div>`)}</div>
    <div class="card"><h3 class="mb">${t('Active sessions')}</h3>${ses.items.map(s => html`<div class="row between slip-line"><span class="small">${(s.user_agent || '').slice(0, 42)}<br><span class="tiny muted">${s.ip} · ${relTime(s.last_seen_at)}</span></span>
      ${s.current ? html`<span class="badge ok">${t('This device')}</span>` : html`<button class="btn ghost sm" data-action="revoke" data-id="${s.id}">${icon('x', 16)}</button>`}</div>`)}</div>
    <button class="btn ghost block lg" data-action="pw">${icon('lock', 20)} ${t('Change password')}</button>`);
  onAction(outlet, {
    pw: () => renderChangePassword(false),
    revoke: async (el) => { await api(`/me/sessions/${el.dataset.id}/revoke`, { method: 'POST' }); router.go(); },
  });
}

async function pageNotifications({ outlet }) {
  const d = await api('/me/notifications');
  mount(outlet, html`${pageHead(t('Notifications'), { back: '#/', right: html`<button class="icon-btn" data-action="read" aria-label="${t('Mark all as read')}">${icon('check', 22)}</button>` })}
    <div class="list">${d.items.length ? d.items.map(n => html`<a class="card notif ${n.read_at ? '' : 'unread'}" href="${n.link && n.link.startsWith('/app/') ? n.link.slice(5) : '#/notifications'}">
      <div class="row between"><b>${n.title}</b><span class="tiny muted">${relTime(n.created_at)}</span></div>${n.body ? html`<div class="small muted">${n.body}</div>` : ''}</a>`)
    : html`<div class="empty">${icon('bell', 48)}<div>${t('No notifications')}</div></div>`}</div>`);
  onAction(outlet, { read: async () => { await api('/me/notifications/read', { method: 'POST' }); router.go(); } });
  if (d.unread) setTimeout(() => api('/me/notifications/read', { method: 'POST' }).catch(() => {}), 1500);
}

// ---------------------------------------------------------------- PWA
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
deviceId();
boot();
