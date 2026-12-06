import { html, api, t, mount, onAction, toast, confirmBox, fmtDate, fmtDateTime, fmtNum, fmtMoney, todayIn, relTime, $, $$, download, loc, modal } from '/shared/core.js';
import { icon } from '/shared/icons.js';
import { table, person, badge, formModal, makeMap } from './ui.js';
import { S, can, has, isAdmin } from './state.js';

const go = (h) => S.router.navigate(h);
const reload = () => S.router.go();
const cur = () => S.company?.currency || 'EGP';

// ============================================================ Payroll
export async function payroll({ outlet }) {
  const d = await api('/admin/payroll');
  mount(outlet, html`<form class="card row gap wrap mb" id="gen"><b>${t('Generate payroll for')}</b>
      <input class="input w-auto" type="month" name="month" value="${todayIn().slice(0, 7)}" required>
      <button class="btn primary">${icon('refresh', 18)} ${t('Generate / recalculate')}</button>
      <span class="tiny muted">${t('Drafts can be recalculated any time; finalized months are locked and visible to employees.')}</span></form>
    <div class="card p0">${table([
      { label: t('Month'), render: (r) => html`<b>${fmtDate(r.month + '-15', { month: 'long', year: 'numeric' })}</b>` },
      { label: t('Status'), render: (r) => badge(r.status, t(r.status)) },
      { label: t('Payslips'), render: (r) => r.slips },
      { label: t('Total net'), render: (r) => html`<b>${fmtMoney(r.total_net, cur())}</b>` },
      { label: t('Created'), render: (r) => fmtDateTime(r.created_at) },
    ], d.items, { rowAttrs: (r) => html`class="clickable" data-action="open" data-id="${r.id}"` })}</div>`);
  $('#gen').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.classList.add('is-busy');
    try { const r = await api('/admin/payroll/generate', { method: 'POST', body: { month: e.target.month.value } }); go('/payroll/' + r.id); }
    catch (err) { toast(err.message, 'error'); } finally { btn.classList.remove('is-busy'); }
  };
  onAction(outlet, { open: (el) => go('/payroll/' + el.dataset.id) });
}

export async function payrollRun({ outlet, params }) {
  const d = await api('/admin/payroll/' + Number(params.id));
  const sum = (k) => d.slips.reduce((s, x) => s + x[k], 0);
  const money = (v) => fmtMoney(v, d.currency);
  mount(outlet, html`<a href="#/payroll" class="back-link">← ${t('Payroll')}</a>
    <div class="row between wrap gap mb"><h2>${fmtDate(d.run.month + '-15', { month: 'long', year: 'numeric' })} ${badge(d.run.status, t(d.run.status))}</h2>
      <div class="row gap">
        ${d.run.status === 'draft' ? html`<button class="btn ghost" data-action="recalc">${icon('refresh', 18)} ${t('Recalculate')}</button>` : ''}
        <button class="btn ghost" data-action="csv">${icon('download', 18)} CSV</button>
        ${d.run.status === 'finalized' ? html`<button class="btn ok" data-action="pay">${icon('money', 18)} ${t('Record payment')}</button>` : ''}
        ${d.run.status === 'finalized' ? html`<button class="btn ghost" data-action="bank">${icon('download', 18)} ${t('Bank file')}</button>` : ''}
        ${d.run.status === 'draft' && has('payroll.finalize') ? html`<button class="btn primary" data-action="final">${icon('lock', 18)} ${t('Finalize')}</button>` : ''}</div></div>
    <div class="kpis mb">
      <div class="kpi card"><div><b>${money(sum('net'))}</b><span>${t('Total net')}</span></div></div>
      <div class="kpi card"><div><b>${money(sum('gross'))}</b><span>${t('Gross')}</span></div></div>
      <div class="kpi card"><div><b class="bad">${money(sum('penalty_deduction') + sum('absence_deduction') + sum('unpaid_leave_deduction') + sum('other_deductions') + sum('loan_deduction'))}</b><span>${t('Deductions')}</span></div></div>
      <div class="kpi card"><div><b>${money(sum('social_insurance') + sum('income_tax'))}</b><span>${t('Taxes & insurance')}</span></div></div>
      <div class="kpi card"><div><b>${money(sum('claims') + sum('overtime') + sum('bonuses'))}</b><span>${t('Claims, overtime & bonuses')}</span></div></div>
    </div>
    <div class="card p0">${table([
      { label: t('Employee'), render: (s) => html`<b>${s.name}</b><div class="tiny muted">${s.emp_code} · ${s.department || ''}</div>` },
      { label: t('Basic'), render: (s) => money(s.base) }, { label: t('Allowances'), render: (s) => money(s.allowances) },
      { label: t('Bonuses'), render: (s) => money(s.bonuses) }, { label: t('Claims'), render: (s) => money(s.claims) }, { label: t('Overtime'), render: (s) => money(s.overtime) },
      { label: t('Gross'), render: (s) => html`<b>${money(s.gross)}</b>` },
      { label: t('Penalties'), render: (s) => html`<span class="bad">${money(s.penalty_deduction)}</span><div class="tiny muted">${fmtNum(s.details.penalty_days)} ${t('days')}</div>` },
      { label: t('Absence'), render: (s) => html`<span class="bad">${money(s.absence_deduction + s.unpaid_leave_deduction)}</span><div class="tiny muted">${s.details.absent_days} + ${s.details.unpaid_leave_days} ${t('days')}</div>` },
      { label: t('Other deductions'), render: (s) => html`<span class="bad">${money(s.other_deductions)}</span>` },
      { label: t('Loan installment'), render: (s) => html`<span class="bad">${money(s.loan_deduction)}</span>` },
      { label: t('Taxes & insurance'), render: (s) => html`<span class="bad">${money(s.social_insurance + s.income_tax)}</span>` },
      { label: t('Payment'), render: (s) => s.paid_at ? html`${badge(s.received_at ? 'ok' : 'info', s.received_at ? t('Received') : t('Paid'))}<div class="tiny muted">${t(s.pay_method)}${s.pay_reference ? ' · ' + s.pay_reference : ''}</div>`
        : d.run.status === 'finalized' ? html`<label class="check"><input type="checkbox" class="paysel" value="${s.id}"> ${t('Unpaid')}</label>` : '—' },
      { label: t('Net'), render: (s) => html`<b>${money(s.net)}</b>${s.details.shortfall ? html`<div class="tiny bad">⚠ ${t('shortfall')} ${money(s.details.shortfall)}</div>` : ''}` },
    ], d.slips)}</div>`);
  onAction(outlet, {
    csv: () => download(`/api/admin/payroll/${d.run.id}/export.csv`),
    bank: () => download(`/api/admin/payroll/${d.run.id}/bank.csv`),
    pay: () => {
      let ids = $$('.paysel:checked').map(x => Number(x.value));
      if (!ids.length) ids = d.slips.filter(x => !x.paid_at && x.net > 0).map(x => x.id);
      if (!ids.length) return toast(t('Everything is already paid'), 'info');
      formModal(`${t('Record payment')} (${ids.length})`, [
        { name: 'method', label: t('Method'), type: 'select', options: ['bank', 'cash', 'wallet', 'cheque'].map(m => [m, t(m)]), half: true },
        { name: 'reference', label: t('Reference (transfer no. / voucher)'), half: true, optional: true },
      ], {}, async (v) => { const r = await api(`/admin/payroll/${d.run.id}/pay`, { method: 'POST', body: { slip_ids: ids, ...v } }); reload(); return `${r.paid} ${t('paid')}`; });
    },
    recalc: async () => { await api('/admin/payroll/generate', { method: 'POST', body: { month: d.run.month } }); toast(t('Recalculated'), 'ok'); reload(); },
    final: async () => {
      if (!(await confirmBox(t('Finalize this payroll? It becomes read-only and employees will see their payslips.'), { ok: t('Finalize') }))) return;
      await api(`/admin/payroll/${d.run.id}/finalize`, { method: 'POST' }); toast(t('Finalized'), 'ok'); reload();
    },
  });
}

// ============================================================ Shifts
export async function shifts({ outlet }) {
  const [d, l] = await Promise.all([api('/admin/shifts'), api('/admin/locations')]);
  mount(outlet, html`<div class="row end mb"><button class="btn primary" data-action="add">${icon('plus', 18)} ${t('Add shift')}</button></div>
    <div class="card p0">${table([
      { label: t('Shift'), render: (s) => html`<span class="row gap-s"><i class="swatch" style="background:${s.color}"></i><b>${s.name}</b></span>` },
      { label: t('Time'), render: (s) => `${s.start_time} – ${s.end_time}${s.end_time <= s.start_time ? ' (+1)' : ''}` },
      { label: t('Locations'), render: (s) => s.location || '—' },
      { label: t('Grace'), render: (s) => `${s.grace_minutes} min` }, { label: t('Opens before'), render: (s) => `${s.open_before_minutes} min` },
      { label: t('Break'), render: (s) => `${s.break_minutes} min` },
      { label: t('Status'), render: (s) => badge(s.active ? 'ok' : 'cancelled', t(s.active ? 'Active' : 'Inactive')) },
    ], d.items, { rowAttrs: (s) => html`class="clickable" data-action="edit" data-id="${s.id}"` })}</div>`);
  const form = (s) => formModal(s ? t('Edit shift') : t('Add shift'), [
    { name: 'name', label: t('Name'), required: true },
    { name: 'start_time', label: t('Start time'), type: 'time', required: true, half: true }, { name: 'end_time', label: t('End time'), type: 'time', required: true, half: true },
    { name: 'grace_minutes', label: t('Grace period (min)'), type: 'int', min: 0, max: 240, half: true }, { name: 'open_before_minutes', label: t('Sign-in opens before (min)'), type: 'int', min: 0, max: 240, half: true },
    { name: 'break_minutes', label: t('Allowed break (min)'), type: 'int', min: 0, max: 480, half: true },
    { name: 'location_ids', label: t('Locations (sign-in allowed at any of them)'), type: 'multiselect', options: l.items.map(x => [x.id, x.name]), help: t('Leave empty to allow sign-in from anywhere (location still recorded).') },
    { name: 'color', label: t('Color'), type: 'color', half: true }, { name: 'active', label: t('Active'), type: 'checkbox', asInt: true, half: true },
  ], s || { grace_minutes: 15, open_before_minutes: 60, break_minutes: 60, color: '#0a95ff', active: 1 }, async (v) => {
    await api(s ? `/admin/shifts/${s.id}` : '/admin/shifts', { method: s ? 'PATCH' : 'POST', body: v }); reload(); return t('Saved');
  }, { wide: true });
  onAction(outlet, { add: () => form(null), edit: (el) => form(d.items.find(x => x.id === +el.dataset.id)) });
}

// ============================================================ Locations (geofence picker)
export async function locations({ outlet }) {
  const d = await api('/admin/locations');
  mount(outlet, html`<div class="row end mb"><button class="btn primary" data-action="add">${icon('plus', 18)} ${t('Add location')}</button></div>
    <div class="grid-2"><div class="card p0">${table([
      { label: t('Location'), render: (l) => html`<b>${l.name}</b><div class="tiny muted">${l.address || ''}</div>` },
      { label: t('Coordinates'), render: (l) => html`<span class="tiny" dir="ltr">${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}</span>` },
      { label: t('Radius'), render: (l) => `${l.radius_m} m` },
      { label: t('Status'), render: (l) => badge(l.active ? 'ok' : 'cancelled', t(l.active ? 'Active' : 'Inactive')) },
    ], d.items, { rowAttrs: (l) => html`class="clickable" data-action="edit" data-id="${l.id}"` })}</div>
    <div class="card"><div id="lmap" class="map-lg"></div></div></div>`);
  try {
    const first = d.items[0];
    const { L, map } = await makeMap($('#lmap'), first ? [first.lat, first.lng] : [30.05, 31.35], 11);
    const pts = d.items.map(l => { L.circle([l.lat, l.lng], { radius: l.radius_m, color: l.active ? '#0a95ff' : '#999', weight: 2, fillOpacity: .12 }).addTo(map).bindTooltip(l.name, { permanent: true, direction: 'top' }); return [l.lat, l.lng]; });
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(0.3));
    S.cleanup = () => map.remove();
  } catch { /* ignore */ }
  onAction(outlet, { add: () => locationForm(null), edit: (el) => locationForm(d.items.find(x => x.id === +el.dataset.id)) });
}

function locationForm(l) {
  const v = l || { lat: 30.0444, lng: 31.2357, radius_m: 150, active: 1 };
  let mp;
  const m = formModal(l ? t('Edit location') : t('Add location'), [
    { name: 'name', label: t('Name'), required: true, half: true }, { name: 'address', label: t('Address'), half: true },
    { name: 'lat', label: t('Latitude'), type: 'number', step: 'any', required: true, half: true, dir: 'ltr' },
    { name: 'lng', label: t('Longitude'), type: 'number', step: 'any', required: true, half: true, dir: 'ltr' },
    { name: 'radius_m', label: t('Radius (m)'), type: 'int', min: 20, max: 5000, required: true, half: true },
    { name: 'active', label: t('Active'), type: 'checkbox', asInt: true, half: true },
  ], v, async (data) => {
    await api(l ? `/admin/locations/${l.id}` : '/admin/locations', { method: l ? 'PATCH' : 'POST', body: data }); mp?.remove(); reload(); return t('Saved');
  }, { wide: true, extra: html`<div class="full"><div class="row between mb"><span class="small muted">${t('Click the map to set the point. Drag to move.')}</span>
      <button type="button" class="btn ghost sm" id="here">${icon('pin', 16)} ${t('Use my location')}</button></div><div id="pick" class="map-md"></div></div>
      ${l ? html`<button type="button" class="btn danger sm full" id="dell">${icon('trash', 16)} ${t('Delete location')}</button>` : ''}` });
  const f = $('#fm', m.el);
  (async () => {
    try {
      const { L, map } = await makeMap($('#pick', m.el), [+v.lat, +v.lng], 16); mp = map;
      const mk = L.marker([+v.lat, +v.lng], { draggable: true, icon: L.divIcon({ className: 'pin-ic', html: '<i></i>', iconSize: [22, 22] }) }).addTo(map);
      const circ = L.circle([+v.lat, +v.lng], { radius: +v.radius_m, color: '#0a95ff', weight: 2, fillOpacity: .12 }).addTo(map);
      const set = (ll) => { mk.setLatLng(ll); circ.setLatLng(ll); f.lat.value = ll.lat.toFixed(6); f.lng.value = ll.lng.toFixed(6); };
      map.on('click', (e) => set(e.latlng)); mk.on('dragend', () => set(mk.getLatLng()));
      f.radius_m.oninput = () => circ.setRadius(+f.radius_m.value || 20);
      const sync = () => { const ll = { lat: +f.lat.value, lng: +f.lng.value }; if (isFinite(ll.lat) && isFinite(ll.lng)) { mk.setLatLng(ll); circ.setLatLng(ll); map.panTo(ll); } };
      f.lat.onchange = sync; f.lng.onchange = sync;
      $('#here', m.el).onclick = () => navigator.geolocation?.getCurrentPosition((p) => { set({ lat: p.coords.latitude, lng: p.coords.longitude }); map.setView([p.coords.latitude, p.coords.longitude], 17); }, (e) => toast(e.message, 'error'), { enableHighAccuracy: true });
    } catch { /* ignore */ }
  })();
  const del = $('#dell', m.el);
  if (del) del.onclick = async () => { if (await confirmBox(t('Delete this location?'), { danger: true })) { await api(`/admin/locations/${l.id}`, { method: 'DELETE' }); m.close(); reload(); } };
}

// ============================================================ Departments
export async function departments({ outlet }) {
  const [d, e] = await Promise.all([api('/admin/departments'), api('/admin/employees')]);
  mount(outlet, html`<div class="row end mb">${can('admin') ? html`<button class="btn primary" data-action="add">${icon('plus', 18)} ${t('Add department')}</button>` : ''}</div>
    <div class="card p0">${table([
      { label: t('Department'), render: (x) => html`<b>${x.name}</b><div class="small muted">${x.name_ar || ''}</div>` },
      { label: t('Manager'), render: (x) => x.manager || '—' }, { label: t('Headcount'), render: (x) => x.headcount },
    ], d.items, { rowAttrs: (x) => html`class="clickable" data-action="edit" data-id="${x.id}"` })}</div>`);
  const form = (x) => formModal(x ? t('Edit department') : t('Add department'), [
    { name: 'name', label: t('Name (English)'), required: true, half: true }, { name: 'name_ar', label: t('Name (Arabic)'), half: true, dir: 'rtl' },
    { name: 'manager_id', label: t('Manager'), type: 'nullint', options: e.items.filter(u => u.role !== 'employee').map(u => [u.id, u.name]) },
  ], x || {}, async (v) => { if (!v.name_ar) v.name_ar = null; await api(x ? `/admin/departments/${x.id}` : '/admin/departments', { method: x ? 'PATCH' : 'POST', body: v }); reload(); return t('Saved'); },
  { extra: x && can('admin') ? html`<button type="button" class="btn danger sm full" id="deld">${icon('trash', 16)} ${t('Delete')}</button>` : '' });
  onAction(outlet, {
    add: () => form(null),
    edit: (el) => { if (!can('admin')) return; const x = d.items.find(i => i.id === +el.dataset.id); const m = form(x); const b = $('#deld', m.el); if (b) b.onclick = async () => { if (await confirmBox(t('Delete?'), { danger: true })) { await api(`/admin/departments/${x.id}`, { method: 'DELETE' }); m.close(); reload(); } }; },
  });
}

// ============================================================ Holidays & leave types
export async function setup({ outlet }) {
  const [h, lt] = await Promise.all([api('/admin/holidays'), api('/admin/leave-types')]);
  mount(outlet, html`<div class="grid-2">
    <section class="card"><div class="row between mb"><h3>${t('Public holidays')}</h3><button class="btn primary sm" data-action="addh">${icon('plus', 16)} ${t('Add')}</button></div>
      ${table([{ label: t('Date'), render: (x) => fmtDate(x.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) }, { label: t('Name'), render: (x) => x.name },
        { label: '', render: (x) => html`<button class="icon-btn sm" data-action="delh" data-id="${x.id}">${icon('trash', 14)}</button>` }], h.items)}</section>
    <section class="card"><div class="row between mb"><h3>${t('Leave types')}</h3>${can('admin') ? html`<button class="btn primary sm" data-action="addl">${icon('plus', 16)} ${t('Add')}</button>` : ''}</div>
      ${table([{ label: t('Type'), render: (x) => html`<b>${loc(x, 'name')}</b><div class="tiny muted">${x.code}</div>` },
        { label: t('Quota'), render: (x) => `${x.quota} ${x.unit === 'day' ? t('days') : ''} / ${t(x.period)}` },
        { label: t('Paid'), render: (x) => x.paid ? '✓' : '—' }, { label: t('Status'), render: (x) => badge(x.active ? 'ok' : 'cancelled', t(x.active ? 'Active' : 'Inactive')) }],
        lt.items, { rowAttrs: (x) => html`class="clickable" data-action="editl" data-id="${x.id}"` })}</section></div>`);
  const ltForm = (x) => formModal(x ? t('Edit leave type') : t('Add leave type'), [
    { name: 'code', label: t('Code'), required: true, half: true, dir: 'ltr' }, { name: 'name', label: t('Name (English)'), required: true, half: true },
    { name: 'name_ar', label: t('Name (Arabic)'), half: true }, { name: 'quota', label: t('Quota'), type: 'number', step: '0.5', min: 0, required: true, half: true },
    { name: 'unit', label: t('Unit'), type: 'select', options: [['day', t('days')], ['count', t('count')]], half: true },
    { name: 'period', label: t('Period'), type: 'select', options: [['year', t('year')], ['month', t('month')]], half: true },
    { name: 'paid', label: t('Paid'), type: 'checkbox', asInt: true, half: true }, { name: 'active', label: t('Active'), type: 'checkbox', asInt: true, half: true },
  ], x || { unit: 'day', period: 'year', paid: 1, active: 1, quota: 0 }, async (v) => {
    if (!v.name_ar) v.name_ar = null;
    await api(x ? `/admin/leave-types/${x.id}` : '/admin/leave-types', { method: x ? 'PATCH' : 'POST', body: v }); reload(); return t('Saved');
  }, { wide: true });
  onAction(outlet, {
    addh: () => formModal(t('Add holiday'), [{ name: 'date', label: t('Date'), type: 'date', required: true, half: true }, { name: 'name', label: t('Name'), required: true, half: true }], {},
      async (v) => { await api('/admin/holidays', { method: 'POST', body: v }); reload(); return t('Saved'); }),
    delh: async (el) => { if (await confirmBox(t('Delete?'), { danger: true })) { await api('/admin/holidays/' + el.dataset.id, { method: 'DELETE' }); reload(); } },
    addl: () => ltForm(null),
    editl: (el) => can('admin') && ltForm(lt.items.find(x => x.id === +el.dataset.id)),
  });
}

// ============================================================ Broadcast
export async function broadcast({ outlet }) {
  const d = await api('/admin/departments');
  mount(outlet, html`<form class="card narrow" id="bc"><h3 class="mb">${t('Send a notification')}</h3>
    <label class="field"><span>${t('Audience')}</span><select class="input" name="department_id"><option value="">${t('Everyone')}</option>${d.items.map(x => html`<option value="${x.id}">${loc(x, 'name')}</option>`)}</select></label>
    <label class="field"><span>${t('Title')}</span><input class="input" name="title" required maxlength="200"></label>
    <label class="field"><span>${t('Message')}</span><textarea class="input" name="body" rows="4" maxlength="1000"></textarea></label>
    <button class="btn primary">${icon('send', 18, 'flip-rtl')} ${t('Send')}</button></form>`);
  $('#bc').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    const body = { title: f.title.value, body: f.body.value || undefined, department_id: f.department_id.value ? Number(f.department_id.value) : undefined };
    const r = await api('/admin/broadcast', { method: 'POST', body }); toast(`${t('Sent to')} ${r.sent}`, 'ok'); f.reset();
  };
}

// ============================================================ Settings
export async function settingsPage({ outlet }) {
  const s = await api('/admin/settings');
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const tierRows = (name, tiers) => html`<div class="tiers" data-tiers="${name}">${tiers.map(x => html`<div class="row gap tier">
      <span class="small">${t('After')}</span><input class="input" type="number" min="0" value="${x.after_minutes}" data-k="after_minutes"><span class="small">${t('min →')}</span>
      <input class="input" type="number" step="0.25" min="0" value="${x.days}" data-k="days"><span class="small">${t('day(s)')}</span>
      <button type="button" class="icon-btn sm" data-action="deltier">${icon('x', 14)}</button></div>`)}
    <button type="button" class="btn ghost sm" data-action="addtier">${icon('plus', 14)} ${t('Add tier')}</button></div>`;
  const sw = (name, val, label) => html`<label class="check"><input type="checkbox" name="${name}" ${val ? 'checked' : ''}> ${label}</label>`;
  const num = (name, val, label, extra = {}) => html`<label class="field"><span>${label}</span><input class="input" type="number" name="${name}" value="${val}" step="${extra.step || 1}" min="${extra.min ?? 0}"></label>`;
  const A = s.attendance, Pn = s.penalties, Py = s.payroll;
  mount(outlet, html`<div class="settings">
    <form class="card" data-key="company"><h3>${t('Company')}</h3><div class="grid-form">
      <label class="field"><span>${t('Name (English)')}</span><input class="input" name="name" value="${s.company.name}"></label>
      <label class="field"><span>${t('Name (Arabic)')}</span><input class="input" name="name_ar" value="${s.company.name_ar}"></label>
      <label class="field"><span>${t('Logo letter')}</span><input class="input" name="logo_text" value="${s.company.logo_text}" maxlength="3"></label>
      <label class="field"><span>${t('Currency')}</span><input class="input" name="currency" value="${s.company.currency}"></label></div>
      <button class="btn primary">${t('Save')}</button></form>
    <form class="card" data-key="timezone"><h3>${t('Time zone')}</h3><label class="field"><span>${t('IANA time zone')}</span><input class="input" name="value" value="${s.timezone}" dir="ltr"></label><button class="btn primary">${t('Save')}</button></form>
    <form class="card" data-key="attendance"><h3>${t('Attendance & anti-fraud')}</h3>
      <div class="col gap-s mb">${sw('require_selfie_in', A.require_selfie_in, t('Require selfie at sign-in'))}${sw('require_selfie_out', A.require_selfie_out, t('Require selfie at sign-out'))}
        ${sw('device_binding', A.device_binding, t('Bind employees to approved phones'))}${sw('allow_outside_geofence', A.allow_outside_geofence, t('Allow sign-in outside the geofence (flagged)'))}</div>
      <div class="grid-form">${num('max_gps_accuracy_m', A.max_gps_accuracy_m, t('Max GPS inaccuracy (m)'), { min: 10 })}${num('max_devices_per_user', A.max_devices_per_user, t('Max devices per employee'), { min: 1 })}
        ${num('max_travel_speed_kmh', A.max_travel_speed_kmh, t('Impossible-travel speed (km/h)'), { min: 20 })}${num('auto_checkout_after_hours', A.auto_checkout_after_hours, t('Auto sign-out after shift end (h)'), { min: 1 })}
        ${num('min_minutes_between_in_out', A.min_minutes_between_in_out, t('Min minutes between in/out'))}</div>
      <div class="field"><span>${t('Weekend days')}</span><div class="row gap wrap">${WD.map((w, i) => html`<label class="check"><input type="checkbox" name="weekend_days" value="${i}" data-multi="1" ${A.weekend_days.includes(i) ? 'checked' : ''}> ${t(w)}</label>`)}</div></div>
      <button class="btn primary">${t('Save')}</button></form>
    <form class="card" data-key="penalties"><h3>${t('Penalty rules')}</h3>${sw('enabled', Pn.enabled, t('Automatic penalties enabled'))}
      <h4 class="mt">${t('Late arrival tiers')}</h4>${tierRows('late_tiers', Pn.late_tiers)}
      <h4 class="mt">${t('Early leave tiers')}</h4>${tierRows('early_leave_tiers', Pn.early_leave_tiers)}
      <div class="grid-form mt">${num('absence_days', Pn.absence_days, t('Absence penalty (days)'), { step: 0.25 })}${num('break_overrun_days', Pn.break_overrun_days, t('Break overrun penalty (days)'), { step: 0.25 })}</div>
      <button class="btn primary">${t('Save')}</button></form>
    <form class="card" data-key="payroll"><h3>${t('Payroll')}</h3><div class="grid-form">
      ${num('days_per_month', Py.days_per_month, t('Days per month (day rate)'), { min: 20 })}${num('hours_per_day', Py.hours_per_day, t('Hours per day'), { min: 1 })}
      ${num('overtime_multiplier', Py.overtime_multiplier, t('Overtime multiplier'), { step: 0.25, min: 1 })}</div>
      ${sw('deduct_absent_day', Py.deduct_absent_day, t('Deduct a day of pay for each absence'))}
      <h4 class="mt">${t('Claims & approvals')}</h4><div class="grid-form">
      ${num('claim_receipt_required_above', Py.claim_receipt_required_above, t('Receipt required above'))}${num('max_claim_amount', Py.max_claim_amount, t('Max claim amount'), { min: 1 })}
      ${num('advance_max_salary_multiple', Py.advance_max_salary_multiple, t('Max advance (× basic salary)'), { step: 0.25 })}${num('advance_max_installments', Py.advance_max_installments, t('Max installments'), { min: 1 })}</div>
      <h4 class="mt">${t('Taxes & insurance')}</h4>
      ${sw('social_insurance_enabled', Py.social_insurance_enabled, t('Deduct social insurance (employee share)'))}
      <div class="grid-form">${num('social_insurance_rate', Py.social_insurance_rate, t('Rate (0.11 = 11%)'), { step: 0.0025 })}
        ${num('insurable_min', Py.insurable_min, t('Insurable wage min (0 = none)'))}${num('insurable_max', Py.insurable_max, t('Insurable wage max (0 = none)'))}</div>
      ${sw('income_tax_enabled', Py.income_tax_enabled, t('Deduct income tax'))}
      <div class="grid-form">${num('tax_annual_exemption', Py.tax_annual_exemption, t('Annual personal exemption'))}</div>
      <div class="field"><span>${t('Annual tax brackets (verify with your accountant)')}</span><div data-brackets>${Py.tax_brackets.map(b => html`<div class="row gap tier bracket">
        <span class="small">${t('Up to')}</span><input class="input" type="number" data-k="up_to" value="${b.up_to ?? ''}" placeholder="∞"><input class="input" type="number" step="0.5" data-k="rate" value="${b.rate}"><span class="small">%</span>
        <button type="button" class="icon-btn sm" data-action="deltier">${icon('x', 14)}</button></div>`)}
        <button type="button" class="btn ghost sm" data-action="addtier">${icon('plus', 14)} ${t('Add bracket')}</button></div></div>
      <button class="btn primary">${t('Save')}</button></form>
    <form class="card" data-key="security"><h3>${t('Security')}</h3><div class="grid-form">
      ${num('max_failed_logins', s.security.max_failed_logins, t('Lock account after failed logins'), { min: 3 })}${num('lockout_minutes', s.security.lockout_minutes, t('Lockout duration (min)'), { min: 1 })}</div>
      <button class="btn primary">${t('Save')}</button></form></div>`);
  onAction(outlet, {
    addtier: (el) => { const src = el.parentElement.querySelector('.tier'); if (!src) return; const row = src.cloneNode(true); el.before(row); },
    deltier: (el) => el.closest('.tier').remove(),
  });
  for (const f of $$('form[data-key]', outlet)) f.onsubmit = async (e) => {
    e.preventDefault();
    const key = f.dataset.key;
    let value;
    if (key === 'timezone') value = f.value.value.trim();
    else {
      value = {};
      for (const el of f.elements) {
        if (!el.name) continue;
        if (el.type === 'checkbox' && el.dataset.multi) { (value[el.name] ||= []); if (el.checked) value[el.name].push(Number(el.value)); }
        else if (el.type === 'checkbox') value[el.name] = el.checked;
        else if (el.type === 'number') value[el.name] = Number(el.value);
        else value[el.name] = el.value;
      }
      for (const tw of $$('[data-tiers]', f)) value[tw.dataset.tiers] = $$('.tier', tw).map(r => ({ after_minutes: Number($('[data-k=after_minutes]', r).value), days: Number($('[data-k=days]', r).value) }));
      if (key === 'attendance' && !value.weekend_days) value.weekend_days = [];
      const br = $('[data-brackets]', f);
      if (br) value.tax_brackets = $$('.bracket', br).map(r => ({ up_to: $('[data-k=up_to]', r).value === '' ? null : Number($('[data-k=up_to]', r).value), rate: Number($('[data-k=rate]', r).value) }));
      delete value.undefined;
    }
    try { await api('/admin/settings/' + key, { method: 'PUT', body: { value } }); toast(t('Saved'), 'ok'); }
    catch (err) { toast(err.message, 'error', 7000); }
  };
}

// ============================================================ Audit
export async function audit({ outlet, query }) {
  const d = await api('/admin/audit', { query: { q: query.q } });
  mount(outlet, html`<label class="search-box mb">${icon('search', 18)}<input class="input" id="q" placeholder="${t('Search action, entity, person')}" value="${query.q || ''}"></label>
    <div class="card p0">${table([
      { label: t('When'), render: (l) => html`<span class="nowrap">${fmtDateTime(l.created_at)}</span>` },
      { label: t('Who'), render: (l) => l.actor || '—' }, { label: t('Action'), render: (l) => html`<code>${l.action}</code>` },
      { label: t('Entity'), render: (l) => l.entity ? `${l.entity} #${l.entity_id ?? ''}` : '—' }, { label: 'IP', render: (l) => html`<span class="tiny">${l.ip || ''}</span>` },
      { label: t('Details'), render: (l) => l.meta !== '{}' ? html`<button class="btn ghost sm" data-action="meta" data-id="${l.id}">${t('View')}</button>` : '' },
    ], d.items)}</div>`);
  $('#q').onchange = (e) => go('/audit?q=' + encodeURIComponent(e.target.value));
  onAction(outlet, { meta: (el) => { const l = d.items.find(x => x.id === +el.dataset.id); modal(html`<div class="modal-head"><h3>${l.action}</h3><button class="icon-btn" data-close>${icon('x')}</button></div><pre class="code">${JSON.stringify(JSON.parse(l.meta), null, 2)}</pre>`, { wide: true }); } });
}

// ============================================================ Loans & advances
export async function loans({ outlet }) {
  const [d, e] = await Promise.all([api('/admin/loans'), api('/admin/employees')]);
  const money = (v) => fmtMoney(v, cur());
  const outstanding = d.items.filter(l => l.status === 'active').reduce((s, l) => s + l.remaining, 0);
  mount(outlet, html`<div class="row between wrap gap mb"><span class="badge warn">${t('Outstanding')}: ${money(outstanding)}</span>
      ${has('loans.manage') ? html`<button class="btn primary" data-action="add">${icon('plus', 18)} ${t('Add loan')}</button>` : ''}</div>
    <p class="tiny muted mb">${t('Employees request advances from the app; approved requests appear here automatically. Installments are deducted by payroll and booked when the month is finalized.')}</p>
    <div class="card p0">${table([
      { label: t('Employee'), render: (l) => person(l, l.emp_code) },
      { label: t('Amount'), render: (l) => html`<b>${money(l.principal)}</b>` },
      { label: t('Monthly installment'), render: (l) => `${money(l.installment_amount)} × ${l.installments}` },
      { label: t('Start month'), render: (l) => l.start_month },
      { label: t('Paid'), render: (l) => html`${money(l.paid_amount)}<div class="progress mt-s"><i style="width:${Math.round(l.paid_amount / l.principal * 100)}%"></i></div>` },
      { label: t('Remaining balance'), render: (l) => html`<b>${money(l.remaining)}</b>` },
      { label: t('Status'), render: (l) => badge(l.status === 'active' ? 'warn' : l.status === 'closed' ? 'ok' : 'cancelled', t(l.status)) },
      { label: '', render: (l) => html`<button class="btn ghost sm" data-action="view" data-id="${l.id}">${t('View')}</button>${l.status === 'active' && has('loans.cancel') ? html` <button class="btn ghost sm" data-action="cancel" data-id="${l.id}">${t('Cancel')}</button>` : ''}` },
    ], d.items)}</div>`);
  onAction(outlet, {
    add: () => formModal(t('Add loan'), [
      { name: 'user_id', label: t('Employee'), type: 'select', options: e.items.filter(u => u.status === 'active').map(u => [u.id, u.name]), required: true },
      { name: 'principal', label: `${t('Amount')} (${cur()})`, type: 'number', step: '0.01', min: 1, required: true, half: true },
      { name: 'installments', label: t('Installments'), type: 'int', min: 1, max: 60, value: 3, required: true, half: true },
      { name: 'start_month', label: t('Start month'), type: 'month', required: true, value: todayIn().slice(0, 7), half: true },
      { name: 'note', label: t('Reason'), type: 'textarea', required: true },
    ], {}, async (v) => { v.user_id = Number(v.user_id); await api('/admin/loans', { method: 'POST', body: v }); reload(); return t('Saved'); }),
    view: async (el) => {
      const r = await api('/admin/loans/' + el.dataset.id);
      modal(html`<div class="modal-head"><h3>${r.loan.name}</h3><button class="icon-btn" data-close>${icon('x')}</button></div>
        <p class="small muted">${r.loan.note || ''}</p>
        ${table([{ label: t('Month'), render: (p) => p.month }, { label: t('Amount'), render: (p) => fmtMoney(p.amount, cur()) }, { label: t('Created'), render: (p) => fmtDateTime(p.created_at) }], r.payments, { empty: t('No installments paid yet') })}`);
    },
    cancel: async (el) => { const reason = await confirmBox(t('Cancel the remaining balance of this loan?'), { danger: true, input: t('Reason') }); if (!reason) return; await api(`/admin/loans/${el.dataset.id}/cancel`, { method: 'POST', body: { reason } }); reload(); },
  });
}

// ============================================================ Bonuses & deductions
export async function payItems({ outlet, query }) {
  const month = query.month || todayIn().slice(0, 7);
  const [d, e] = await Promise.all([api('/admin/payroll-adjustments', { query: { month } }), api('/admin/employees')]);
  const money = (v) => fmtMoney(v, cur());
  const tot = (k) => d.items.filter(i => i.kind === k && i.status === 'approved').reduce((s, i) => s + i.amount, 0);
  mount(outlet, html`<div class="row between wrap gap mb"><div class="row gap"><input class="input w-auto" type="month" id="m" value="${month}">
      <span class="badge ok">${t('Bonuses')}: ${money(tot('bonus'))}</span><span class="badge bad">${t('Other deductions')}: ${money(tot('deduction'))}</span></div>
      <button class="btn primary" data-action="add">${icon('plus', 18)} ${t('Add item')}</button></div>
    <div class="card p0">${table([
      { label: t('Employee'), render: (a) => person(a, a.emp_code) }, { label: t('Kind'), render: (a) => badge(a.kind === 'bonus' ? 'ok' : 'bad', t(a.kind)) },
      { label: t('Amount'), render: (a) => html`<b>${money(a.amount)}</b>` }, { label: t('Reason'), render: (a) => a.reason },
      { label: t('Created'), render: (a) => html`${a.created_by_name || ''}<div class="tiny muted">${fmtDateTime(a.created_at)}</div>` },
      { label: t('Status'), render: (a) => html`${badge(a.status)}${a.approved_by_name ? html`<div class="tiny muted">${a.approved_by_name}</div>` : ''}` },
      { label: '', render: (a) => html`<div class="row gap-s">${a.status === 'pending' && has('pay_items.approve') && a.created_by !== S.me.id ? html`<button class="btn ok sm" data-action="rev" data-d="approved" data-id="${a.id}">${t('Approve')}</button>
        <button class="btn ghost sm" data-action="rev" data-d="rejected" data-id="${a.id}">${t('Reject')}</button>` : ''}
        ${has('pay_items.approve') ? html`<button class="icon-btn sm" data-action="del" data-id="${a.id}">${icon('trash', 14)}</button>` : ''}</div>` },
    ], d.items)}</div>`);
  $('#m').onchange = (ev) => ev.target.value && go('/pay-items?month=' + ev.target.value);
  if (query.user) setTimeout(() => $('[data-action=add]', outlet)?.click(), 50);
  onAction(outlet, {
    add: () => formModal(t('Add item'), [
      { name: 'user_id', label: t('Employee'), type: 'select', options: e.items.filter(u => u.status === 'active' && u.id !== S.me.id).map(u => [u.id, u.name]), required: true },
      { name: 'kind', label: t('Kind'), type: 'select', options: [['bonus', t('bonus')], ['deduction', t('deduction')]], half: true },
      { name: 'amount', label: `${t('Amount')} (${cur()})`, type: 'number', step: '0.01', min: 0.01, required: true, half: true },
      { name: 'reason', label: t('Reason'), type: 'textarea', required: true },
    ], { user_id: query.user }, async (v) => { v.user_id = Number(v.user_id); const r = await api('/admin/payroll-adjustments', { method: 'POST', body: { ...v, month } }); reload(); return r.status === 'pending' ? t('Sent to HR for approval') : t('Saved'); }),
    rev: async (el) => {
      const rej = el.dataset.d === 'rejected';
      const note = rej ? await confirmBox(t('Reject this item?'), { danger: true, ok: t('Reject'), input: t('Reason for rejection') }) : await confirmBox(t('Approve this item?'), { ok: t('Approve') });
      if (!note) return;
      await api(`/admin/payroll-adjustments/${el.dataset.id}/review`, { method: 'POST', body: { decision: el.dataset.d, note: rej ? note : undefined } }); reload();
    },
    del: async (el) => {
      const reason = await confirmBox(t('Delete this item? The employee will be notified.'), { danger: true, input: t('Reason') });
      if (!reason) return;
      await api(`/admin/payroll-adjustments/${el.dataset.id}/delete`, { method: 'POST', body: { reason } }); reload();
    },
  });
}
