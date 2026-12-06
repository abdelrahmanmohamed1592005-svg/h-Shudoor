import {
  html, api, t, mount, onAction, toast, modal, confirmBox, fmtTime, fmtDate, fmtDateTime, fmtNum, fmtMoney, hm, todayIn, addDays,
  relTime, $, $$, download, debounce, loc, fmtHM,
} from '/shared/core.js';
import { icon } from '/shared/icons.js';
import { table, person, badge, formModal, stackedBars, makeMap, csvDownloadUrl, avatar } from './ui.js';
import { S, can, has, isAdmin } from './state.js';

const go = (h) => S.router.navigate(h);
const reload = () => S.router.go();
const qs = (o) => { const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null)); const s = p.toString(); return s ? '?' + s : ''; };
const cur = () => S.company?.currency || 'EGP';
const flagBadges = (flags) => (flags || []).map(f => html`<span class="badge warn">${t(f)}</span>`);
const WD = () => (getLangAr() ? ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
const getLangAr = () => document.documentElement.lang === 'ar';
async function lookups(...keys) {
  const map = { departments: '/admin/departments', locations: '/admin/locations', shifts: '/admin/shifts', employees: '/admin/employees', leaveTypes: '/admin/leave-types' };
  const res = await Promise.all(keys.map(k => api(map[k])));
  return Object.fromEntries(keys.map((k, i) => [k, res[i].items]));
}
const weekday = (d) => new Date(d + 'T12:00:00Z').getUTCDay();

// ============================================================ Overview
export async function overview({ outlet }) {
  const o = await api('/admin/overview');
  const kpi = (n, label, ic, color, href) => html`<a class="kpi card" href="${href || '#/attendance'}"><span class="kpi-ic" style="background:${color}1a;color:${color}">${icon(ic, 24)}</span>
    <div><b>${n}</b><span>${label}</span></div></a>`;
  const rate = o.scheduled ? Math.round((o.arrived / o.scheduled) * 100) : 0;
  mount(outlet, html`
    <div class="kpis">
      ${kpi(`${o.arrived}/${o.scheduled}`, t('Arrived today'), 'usercheck', '#0a95ff')}
      ${kpi(o.signed_in, t('Signed in now'), 'activity', '#1fb36b')}
      ${kpi(o.late, t('Late'), 'clock', '#f39c12', '#/attendance?status=late')}
      ${kpi(o.absent, t('Absent'), 'shieldoff', '#e5484d', '#/attendance?status=absent')}
      ${kpi(o.not_yet, t('Not signed in yet'), 'hourglass', '#7b8190')}
      ${kpi(o.on_break, t('On break'), 'coffee', '#8d5a4a')}
      ${kpi(o.flagged, t('Flagged check-ins'), 'flag', '#c0392b', '#/attendance?flagged=1')}
      ${kpi(o.pending_requests, t('Pending requests'), 'doc', '#8e44ad', '#/requests')}
    </div>
    <div class="ov-grid">
      <section class="card"><div class="row between mb"><h3>${t('Live map')}</h3><span class="badge info">${icon('activity', 14)} ${t('auto-refresh')}</span></div><div id="livemap" class="map-lg"></div></section>
      <section class="card"><div class="row between mb"><h3>${t('Attendance rate')}</h3><b class="big-rate">${rate}%</b></div>
        <div class="progress"><i style="width:${rate}%"></i></div>
        <div class="mini-stats"><div><b>${o.headcount}</b><span>${t('Headcount')}</span></div><div><b>${o.remote}</b><span>${t('Remote')}</span></div>
          <div><b>${o.on_leave}</b><span>${t('On leave')}</span></div><div><b>${o.pending_devices}</b><span>${t('Devices to approve')}</span></div></div>
        <h3 class="mt mb">${t('Last 14 days')}</h3>
        ${stackedBars(o.trend, [{ key: 'on_time', color: '#1fb36b', label: t('On time') }, { key: 'late', color: '#f39c12', label: t('Late') }, { key: 'absent', color: '#e5484d', label: t('Absent') }])}
      </section>
    </div>
    ${o.alerts.contracts_ending.length || o.alerts.unscheduled.length || o.alerts.pending_pay_items ? html`<section class="card mt alerts"><h3 class="mb">${icon('flag', 18)} ${t('Needs attention')}</h3>
      ${o.alerts.pending_pay_items ? html`<a class="alert-line" href="#/pay-items">${badge('warn', o.alerts.pending_pay_items)} ${t('bonus/deduction proposals waiting for HR approval')}</a>` : ''}
      ${o.alerts.contracts_ending.map(u => html`<a class="alert-line" href="#/employees/${u.id}">${badge(u.contract_end_date < todayIn() ? 'bad' : 'warn', fmtDate(u.contract_end_date))} ${u.name} — ${t('contract ends')} (${t(u.contract_type)})</a>`)}
      ${o.alerts.unscheduled.length ? html`<a class="alert-line" href="#/schedules">${badge('info', o.alerts.unscheduled.length)} ${t('employees have no shifts in the next 7 days')}: ${o.alerts.unscheduled.slice(0, 6).map(u => u.name).join('، ')}${o.alerts.unscheduled.length > 6 ? '…' : ''}</a>` : ''}
    </section>` : ''}
    <section class="card mt"><div class="row between mb"><h3>${t('Live feed')}</h3><a class="btn ghost sm" href="#/attendance">${t('View all')} ${icon('arrowR', 16, 'flip-rtl')}</a></div>
      <div class="feed">${o.live.length ? o.live.map(a => html`<a class="feed-item" href="#/attendance?open=${a.id}">
        ${a.in_selfie_id ? html`<img src="/api/files/${a.in_selfie_id}" alt="" loading="lazy">` : avatar(a, '')}
        <div class="grow"><b>${a.name}</b><div class="tiny muted">${a.location || ''} · ${fmtTime(a.check_in_at)}${a.in_distance_m != null ? ` · ${a.in_distance_m} m` : ''}</div>
          <div class="row wrap gap-s mt-s">${badge(a.status)}${a.on_break ? badge('warn', t('On break')) : ''}${a.check_out_at ? badge('done', t('Signed out')) : ''}${flagBadges(a.flags)}</div></div></a>`)
      : html`<div class="empty">${t('No check-ins yet today')}</div>`}</div></section>`);
  try {
    const center = o.locations[0] ? [o.locations[0].lat, o.locations[0].lng] : [30.05, 31.35];
    const { L, map } = await makeMap($('#livemap'), center, 11);
    const pts = [];
    for (const l of o.locations) { L.circle([l.lat, l.lng], { radius: l.radius_m, color: '#0a95ff', weight: 2, fillOpacity: .1 }).addTo(map).bindTooltip(l.name); pts.push([l.lat, l.lng]); }
    for (const a of o.live) if (a.in_lat) {
      const color = a.flags.length ? '#e5484d' : a.check_out_at ? '#7b8190' : '#1fb36b';
      L.circleMarker([a.in_lat, a.in_lng], { radius: 7, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).addTo(map)
        .bindTooltip(`${a.name} · ${fmtTime(a.check_in_at)}`);
      pts.push([a.in_lat, a.in_lng]);
    }
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 15 });
    S.cleanup = () => map.remove();
  } catch { /* map optional */ }
  S.timer = setInterval(() => { if (location.hash === '#/' || location.hash === '') reload(); }, 45000);
}

// ============================================================ Attendance
export async function attendance({ outlet, query }) {
  const today = todayIn();
  const q = { from: query.from || today, to: query.to || today, status: query.status, department_id: query.department_id, user_id: query.user_id, flagged: query.flagged };
  const [d, lk] = await Promise.all([api('/admin/attendance', { query: q }), lookups('departments', 'employees')]);
  mount(outlet, html`
    <form class="filters card" id="flt">
      <label><span>${t('From')}</span><input class="input" type="date" name="from" value="${q.from}"></label>
      <label><span>${t('To')}</span><input class="input" type="date" name="to" value="${q.to}"></label>
      <label><span>${t('Status')}</span><select class="input" name="status"><option value="">${t('All')}</option>
        ${['present', 'late', 'absent', 'remote', 'leave', 'holiday'].map(s => html`<option value="${s}" ${q.status === s ? 'selected' : ''}>${t(s)}</option>`)}</select></label>
      <label><span>${t('Department')}</span><select class="input" name="department_id"><option value="">${t('All')}</option>
        ${lk.departments.map(x => html`<option value="${x.id}" ${String(q.department_id) === String(x.id) ? 'selected' : ''}>${loc(x, 'name')}</option>`)}</select></label>
      <label><span>${t('Employee')}</span><select class="input" name="user_id"><option value="">${t('All')}</option>
        ${lk.employees.map(x => html`<option value="${x.id}" ${String(q.user_id) === String(x.id) ? 'selected' : ''}>${x.name}</option>`)}</select></label>
      <label class="check"><input type="checkbox" name="flagged" value="1" ${q.flagged ? 'checked' : ''}> ${t('Flagged only')}</label>
      <div class="row gap"><button class="btn primary">${icon('search', 18)} ${t('Filter')}</button>
        <button type="button" class="btn ghost" data-action="csv">${icon('download', 18)} CSV</button></div>
    </form>
    <div class="row between mb"><span class="muted small">${d.items.length} ${t('records')}</span></div>
    <div class="card p0">${table([
      { label: t('Employee'), render: (a) => person(a, a.department) },
      { label: t('Date'), render: (a) => fmtDate(a.date) },
      { label: t('Shift'), render: (a) => html`<span class="small ellipsis maxw">${a.shift_name || '—'}</span>` },
      { label: t('Status'), render: (a) => badge(a.status) },
      { label: t('In'), render: (a) => html`${fmtTime(a.check_in_at)}${a.late_minutes ? html` <span class="tiny bad">+${a.late_minutes}m</span>` : ''}` },
      { label: t('Out'), render: (a) => fmtTime(a.check_out_at) },
      { label: t('Worked'), render: (a) => a.worked_minutes ? hm(a.worked_minutes) : '—' },
      { label: t('Selfie'), render: (a) => a.in_selfie_id ? html`<img class="thumb" src="/api/files/${a.in_selfie_id}" alt="" loading="lazy">` : '—' },
      { label: t('Distance'), render: (a) => a.in_distance_m != null ? `${a.in_distance_m} m` : '—' },
      { label: t('Flags'), render: (a) => html`<div class="row wrap gap-s">${flagBadges(a.flags)}</div>` },
    ], d.items, { rowAttrs: (a) => html`class="clickable" data-action="open" data-id="${a.id}"` })}</div>`);
  $('#flt').onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); go('/attendance' + qs(f)); };
  onAction(outlet, {
    open: (el) => attendanceDetail(el.dataset.id),
    csv: () => download(csvDownloadUrl('/admin/reports/attendance.csv', q)),
  });
  if (query.open) attendanceDetail(query.open);
}

async function attendanceDetail(id) {
  const d = await api('/admin/attendance/' + Number(id));
  const a = d.attendance;
  const punchBox = (fid, place, label, at, dist, acc, dev) => html`<div class="sf"><div class="sf-label">${label} · <b>${fmtTime(at)}</b></div>
    ${fid ? html`<a href="/api/files/${fid}" target="_blank" rel="noopener"><img class="selfie" src="/api/files/${fid}" alt=""></a>` : html`<div class="selfie ph">${icon('camera', 34)}</div>`}
    <div class="small mt-s">${icon('pin', 14)} ${place || (at ? t('Outside the work area') : '—')}</div>
    <div class="tiny muted mt-s">${dist != null ? `${t('Distance')}: ${dist} m · ` : ''}${acc ? `±${Math.round(acc)} m` : ''}</div>
    ${dev ? html`<div class="tiny muted">${icon('device', 12)} ${dev.label} ${badge(dev.status)}</div>` : ''}</div>`;
  const m = modal(html`<div class="modal-head"><div class="row gap">${avatar(d.user, '')}<div><h3>${d.user.name}</h3>
      <div class="small muted">${fmtDate(a.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · ${d.shift?.name || ''}</div></div></div>
      <button class="icon-btn" data-close>${icon('x')}</button></div>
    <div class="row wrap gap-s mb">${badge(a.status)} ${a.late_minutes ? badge('late', `${t('Late')} ${a.late_minutes}m`) : ''} ${a.early_leave_minutes ? badge('warn', `${t('Early leave')} ${a.early_leave_minutes}m`) : ''}
      ${badge('info', `${t('Worked')} ${hm(a.worked_minutes)}`)} ${badge('', `${t('Break')} ${a.break_minutes}m`)} ${badge('', t(a.source))} ${flagBadges(a.flags)}</div>
    <div class="detail-grid">
      ${punchBox(a.in_selfie_id, a.in_location, t('Sign in'), a.check_in_at, a.in_distance_m, a.in_accuracy, d.in_device)}
      ${punchBox(a.out_selfie_id, a.out_location, t('Sign out'), a.check_out_at, a.out_distance_m, a.out_accuracy, d.out_device)}
      <div class="sf"><div class="sf-label">${t('Location')}</div><div id="dmap" class="map-md"></div>
        <div class="tiny muted mt-s">${a.in_location || d.shift?.location || ''}${a.in_ip ? ` · IP ${a.in_ip}` : ''}</div></div>
    </div>
    ${d.breaks.length ? html`<h4 class="mt">${t('Breaks')}</h4><div class="small">${d.breaks.map(b => html`<div>${fmtTime(b.start_at)} → ${fmtTime(b.end_at)} (${b.minutes}m)</div>`)}</div>` : ''}
    ${d.visits?.length ? html`<h4 class="mt">${t('Field check-ins')}</h4>${d.visits.map(v => html`<div class="row gap small mt-s">
      ${v.selfie_id ? html`<a href="/api/files/${v.selfie_id}" target="_blank" rel="noopener"><img src="/api/files/${v.selfie_id}" alt="" style="width:44px;height:44px;border-radius:10px;object-fit:cover"></a>` : ''}
      <div class="grow"><b>${v.place}</b>${v.note ? html` — ${v.note}` : ''}<div class="tiny muted">${fmtTime(v.at)} · ±${Math.round(v.accuracy)} m ${v.flags.map(f => badge('warn', t(f)))}</div></div>
      <a class="btn ghost sm" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=${v.lat}&mlon=${v.lng}#map=17/${v.lat}/${v.lng}">${t('Map')}</a></div>`)}` : ''}
    ${d.penalties.length ? html`<h4 class="mt">${t('Penalties')}</h4>${d.penalties.map(p => html`<div class="row between small"><span>${p.reason}</span><span>${fmtNum(p.days)} ${t('day(s)')} ${badge(p.status === 'waived' ? 'waived' : 'bad', t(p.status))}</span></div>`)}` : ''}
    ${a.notes ? html`<p class="small muted mt">${a.notes}</p>` : ''}
    ${has('attendance.edit') ? html`<div class="row end gap mt"><button class="btn ghost" id="edit">${icon('edit', 18)} ${t('Edit')}</button></div>` : ''}`, { wide: true, onClose: () => mp?.remove() });
  let mp = null;
  try {
    const center = d.shift?.lat ? [d.shift.lat, d.shift.lng] : a.in_lat ? [a.in_lat, a.in_lng] : [30.05, 31.35];
    const { L, map } = await makeMap($('#dmap', m.el), center, 16); mp = map;
    const pts = [center];
    if (d.shift?.lat) L.circle([d.shift.lat, d.shift.lng], { radius: d.shift.radius_m, color: '#0a95ff', weight: 2, fillOpacity: .1 }).addTo(map);
    if (a.in_lat) { L.circleMarker([a.in_lat, a.in_lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#1fb36b', fillOpacity: 1 }).addTo(map).bindTooltip(t('Sign in')); pts.push([a.in_lat, a.in_lng]); }
    if (a.out_lat) { L.circleMarker([a.out_lat, a.out_lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#e5484d', fillOpacity: 1 }).addTo(map).bindTooltip(t('Sign out')); pts.push([a.out_lat, a.out_lng]); }
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(0.5), { maxZoom: 17 });
  } catch { /* ignore */ }
  const edit = $('#edit', m.el);
  if (edit) edit.onclick = () => {
    const tz = (iso) => fmtHM(iso);
    formModal(t('Edit attendance'), [
      { name: 'status', label: t('Status'), type: 'select', options: ['present', 'late', 'absent', 'remote', 'leave', 'holiday'].map(s => [s, t(s)]), half: true },
      { name: 'check_in_time', label: t('Sign in'), type: 'time', half: true, optional: true },
      { name: 'check_out_time', label: t('Sign out'), type: 'time', half: true, optional: true },
      { name: 'clear_flags', label: t('Clear flags'), type: 'checkbox', half: true },
      { name: 'notes', label: t('Notes (required for audit)'), type: 'textarea', required: true },
    ], { status: a.status, check_in_time: tz(a.check_in_at), check_out_time: tz(a.check_out_at), notes: a.notes || '' }, async (v) => {
      if (!v.check_in_time) v.check_in_time = null; if (!v.check_out_time) v.check_out_time = null;
      await api('/admin/attendance/' + a.id, { method: 'PATCH', body: v }); m.close(); reload(); return t('Saved');
    });
  };
}

// ============================================================ Requests
export async function requests({ outlet, query }) {
  const status = query.status ?? 'pending';
  const d = await api('/admin/requests', { query: { status: status || undefined, type: query.type } });
  const types = ['leave', 'permission', 'remote', 'adjustment', 'claim', 'overtime', 'advance'];
  const details = (r) => {
    const range = r.end_date && r.end_date !== r.start_date ? `${fmtDate(r.start_date)} → ${fmtDate(r.end_date)}` : fmtDate(r.start_date);
    const bits = [range];
    if (r.leave_type) bits.push(r.leave_type);
    if (r.days) bits.push(`${r.days} ${t('days')}`);
    if (r.start_time || r.end_time) bits.push([r.start_time, r.end_time].filter(Boolean).join(' – '));
    if (r.hours) bits.push(`${r.hours} h`);
    if (r.amount) bits.push(fmtMoney(r.amount, cur()));
    if (r.payload?.kind) bits.push(t(r.payload.kind));
    if (r.payload?.category) bits.push(t(r.payload.category));
    if (r.payload?.installments) bits.push(`${r.payload.installments} ${t('Installments')}`);
    return bits.join(' · ');
  };
  mount(outlet, html`<div class="row between wrap gap mb">
      <div class="seg">${[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['', 'All']].map(([s, l]) => html`<button class="${s === status ? 'active' : ''}" data-action="st" data-s="${s}">${t(l)}</button>`)}</div>
      <select class="input w-auto" id="type"><option value="">${t('All types')}</option>${types.map(x => html`<option value="${x}" ${query.type === x ? 'selected' : ''}>${t(x)}</option>`)}</select></div>
    <div class="req-list">${d.items.length ? d.items.map(r => html`<article class="card req-item">
      <div class="row between gap wrap">${person(r, r.department)}<div class="row gap-s">${badge('info', t(r.type))}${badge(r.status)}</div></div>
      <div class="req-meta">${details(r)}</div><p class="req-reason">${r.reason}</p>
      ${r.attachment_id ? html`<a class="btn ghost sm" href="/api/files/${r.attachment_id}" target="_blank" rel="noopener">${icon('doc', 16)} ${t('Attachment')}</a>` : ''}
      ${r.status === 'pending' && has(r.type === 'advance' ? 'requests.review_advance' : 'requests.review') ? html`<div class="row end gap mt-s">
          <button class="btn ghost sm" data-action="reject" data-id="${r.id}">${icon('x', 16)} ${t('Reject')}</button>
          <button class="btn ok sm" data-action="approve" data-id="${r.id}">${icon('check', 16)} ${t('Approve')}</button></div>`
        : r.status === 'pending' ? '' : html`<div class="tiny muted mt-s">${r.reviewer ? `${t('Reviewed by')} ${r.reviewer}` : ''} ${r.reviewed_at ? `· ${fmtDateTime(r.reviewed_at)}` : ''} ${r.review_note ? `· ${r.review_note}` : ''}</div>`}
      <div class="tiny muted">${t('Submitted')} ${relTime(r.created_at)}</div></article>`)
    : html`<div class="empty card">${icon('doc', 44)}<div>${t('No requests')}</div></div>`}</div>`);
  $('#type').onchange = (e) => go('/requests' + qs({ status, type: e.target.value }));
  const review = async (id, decision) => {
    const note = decision === 'rejected' ? await confirmBox(t('Reject this request?'), { danger: true, ok: t('Reject'), input: t('Reason for rejection') })
      : await confirmBox(t('Approve this request?'), { ok: t('Approve') });
    if (!note) return;
    await api(`/admin/requests/${id}/review`, { method: 'POST', body: { decision, note: typeof note === 'string' ? note : undefined } });
    toast(decision === 'approved' ? t('Approved') : t('Rejected'), 'ok'); reload();
  };
  onAction(outlet, {
    st: (el) => go('/requests' + qs({ status: el.dataset.s || '', type: query.type })),
    approve: (el) => review(el.dataset.id, 'approved'), reject: (el) => review(el.dataset.id, 'rejected'),
  });
}

// ============================================================ Schedules (roster grid)
export async function schedules({ outlet, query }) {
  const start = query.from || startOfWeek(todayIn());
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const [d, lk] = await Promise.all([api('/admin/schedules', { query: { from: days[0], to: days[6], department_id: query.department_id } }), lookups('employees', 'shifts', 'departments', 'locations')]);
  const emps = lk.employees.filter(e => e.status === 'active' && (!query.department_id || String(e.department_id) === String(query.department_id)));
  const byKey = {};
  for (const s of d.items) (byKey[`${s.user_id}|${s.date}`] ||= []).push(s);
  const today = todayIn();
  mount(outlet, html`<div class="row between wrap gap mb">
      <div class="row gap">
        <button class="icon-btn" data-action="wk" data-d="-7">${icon('chevL', 20, 'flip-rtl')}</button>
        <b>${fmtDate(days[0], { day: 'numeric', month: 'short' })} – ${fmtDate(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}</b>
        <button class="icon-btn" data-action="wk" data-d="7">${icon('chevR', 20, 'flip-rtl')}</button>
        <button class="btn ghost sm" data-action="today">${t('Today')}</button>
      </div>
      <div class="row gap">
        <select class="input w-auto" id="dept"><option value="">${t('All departments')}</option>${lk.departments.map(x => html`<option value="${x.id}" ${String(query.department_id) === String(x.id) ? 'selected' : ''}>${loc(x, 'name')}</option>`)}</select>
        <button class="btn danger sm hidden" data-action="del" id="delbtn">${icon('trash', 16)} ${t('Delete selected')}</button>
        ${has('schedules.manage') ? html`<button class="btn primary" data-action="assign">${icon('plus', 18)} ${t('Assign shifts')}</button>` : ''}</div></div>
    <div class="card p0 roster-wrap"><table class="roster"><thead><tr><th>${t('Employee')}</th>${days.map(dd => html`<th class="${dd === today ? 'today' : ''}">${WD()[weekday(dd)]}<br><small>${fmtDate(dd, { day: 'numeric', month: 'short' })}</small></th>`)}</tr></thead>
      <tbody>${emps.map(e => html`<tr><td>${person(e, e.title)}</td>${days.map(dd => html`<td class="${dd === today ? 'today' : ''}">
        ${(byKey[`${e.id}|${dd}`] || []).map(s => html`<label class="chip" style="--c:${s.color}" title="${s.shift}">
          <input type="checkbox" class="sel" value="${s.id}" ${s.att_status ? 'disabled' : ''}><span>${s.start_time}–${s.end_time}</span>${s.att_status ? html`<i class="dot ${s.att_status}"></i>` : ''}</label>`)}
        </td>`)}</tr>`)}</tbody></table></div>
    <p class="tiny muted mt">${t('Tick shifts to delete them. Shifts that already have attendance cannot be deleted.')}</p>`);
  $('#dept').onchange = (e) => go('/schedules' + qs({ from: start, department_id: e.target.value }));
  outlet.addEventListener('change', (e) => { if (e.target.classList.contains('sel')) $('#delbtn').classList.toggle('hidden', !$$('.sel:checked').length); });
  onAction(outlet, {
    wk: (el) => go('/schedules' + qs({ from: addDays(start, +el.dataset.d), department_id: query.department_id })),
    today: () => go('/schedules' + qs({ department_id: query.department_id })),
    del: async () => {
      const ids = $$('.sel:checked').map(x => Number(x.value));
      if (!(await confirmBox(t('Delete {n} shifts?').replace('{n}', ids.length), { danger: true }))) return;
      const r = await api('/admin/schedules/delete', { method: 'POST', body: { ids } }); toast(`${r.deleted} ${t('deleted')}`, 'ok'); reload();
    },
    assign: () => formModal(t('Assign shifts'), [
      { name: 'shift_id', label: t('Shift'), type: 'select', required: true, options: lk.shifts.filter(s => s.active).map(s => [s.id, `${s.name} (${s.start_time}–${s.end_time})`]) },
      { name: 'from', label: t('From'), type: 'date', value: days[0], required: true, half: true },
      { name: 'to', label: t('To'), type: 'date', value: addDays(days[0], 27), required: true, half: true },
      { name: 'weekdays', label: t('Weekdays'), type: 'multiselect', options: WD().map((w, i) => [i, w]) },
      { name: 'location_id', label: t('Location override (optional)'), type: 'nullint', options: lk.locations.map(l => [l.id, l.name]) },
      { name: 'user_ids', label: t('Employees'), type: 'multiselect', options: emps.map(e => [e.id, e.name]) },
      { name: 'replace', label: t('Replace other shifts on those days'), type: 'checkbox' },
    ], { weekdays: [0, 1, 2, 3, 4] }, async (v) => {
      v.shift_id = Number(v.shift_id);
      if (!v.user_ids.length) throw new Error(t('Choose at least one employee'));
      if (!v.weekdays.length) throw new Error(t('Choose weekdays'));
      const r = await api('/admin/schedules/bulk', { method: 'POST', body: v });
      reload(); return `${r.created} ${t('shifts created')}`;
    }, { wide: true }),
  });
}
function startOfWeek(d) { return addDays(d, -weekday(d)); }

// ============================================================ Employees
export async function employees({ outlet, query }) {
  const [d, lk] = await Promise.all([api('/admin/employees', { query: { q: query.q, status: query.status, department_id: query.department_id } }), lookups('departments', 'locations')]);
  mount(outlet, html`<div class="row between wrap gap mb">
      <div class="row gap wrap"><label class="search-box">${icon('search', 18)}<input class="input" id="q" placeholder="${t('Search name, email, code')}" value="${query.q || ''}"></label>
        <select class="input w-auto" id="st"><option value="">${t('All')}</option><option value="active" ${query.status === 'active' ? 'selected' : ''}>${t('Active')}</option><option value="inactive" ${query.status === 'inactive' ? 'selected' : ''}>${t('Inactive')}</option></select></div>
      ${has('employees.add') ? html`<button class="btn primary" data-action="add">${icon('plus', 18)} ${t('Add employee')}</button>` : ''}</div>
    <div class="card p0">${table([
      { label: t('Employee'), render: (u) => person(u, u.email) },
      { label: t('Code'), render: (u) => u.emp_code },
      { label: t('Title'), render: (u) => u.title || '—' },
      { label: t('Department'), render: (u) => u.department || '—' },
      { label: t('Manager'), render: (u) => u.manager || '—' },
      { label: t('Role'), render: (u) => badge('info', t(u.role)) },
      { label: t('Status'), render: (u) => html`${badge(u.status === 'active' ? 'ok' : 'cancelled', t(u.status === 'active' ? 'Active' : 'Inactive'))}${u.pending_devices ? html` ${badge('warn', `${u.pending_devices} ${t('device')}`)}` : ''}` },
      { label: t('Last login'), render: (u) => u.last_login_at ? relTime(u.last_login_at) : '—' },
    ], d.items, { rowAttrs: (u) => html`class="clickable" data-action="open" data-id="${u.id}"` })}</div>`);
  const nav = debounce(() => go('/employees' + qs({ q: $('#q').value, status: $('#st').value })), 400);
  $('#q').oninput = nav; $('#st').onchange = nav;
  onAction(outlet, { open: (el) => go('/employees/' + el.dataset.id), add: () => employeeForm(null, lk) });
}

async function employeeForm(u, lk) {
  const emps = (await api('/admin/employees')).items;
  const roles = ['employee', 'manager', 'hr', 'admin', 'developer'].filter(r => r === 'developer' ? can('developer') : isAdmin());
  formModal(u ? t('Edit employee') : t('Add employee'), [
    { name: 'name', label: t('Full name'), required: true, half: true }, { name: 'emp_code', label: t('Employee code'), required: true, half: true },
    { name: 'email', label: t('Email'), type: 'email', required: true, half: true, dir: 'ltr' }, { name: 'phone', label: t('Phone'), half: true, dir: 'ltr' },
    { name: 'title', label: t('Job title'), half: true },
    // Roles and pay are system basics: only the system administrator sets them.
    ...(isAdmin() ? [{ name: 'role', label: t('Role'), type: 'select', options: roles.map(r => [r, t(r)]), half: true }] : []),
    { name: 'department_id', label: t('Department'), type: 'nullint', options: lk.departments.map(x => [x.id, loc(x, 'name')]), half: true },
    { name: 'manager_id', label: t('Direct manager'), type: 'nullint', options: emps.filter(e => e.id !== u?.id && ['manager', 'hr', 'admin'].includes(e.role)).map(e => [e.id, e.name]), half: true },
    { name: 'location_ids', label: t('Work locations (any of them)'), type: 'multiselect', options: lk.locations.map(l => [l.id, l.name]), help: t('Added to the locations of the shift.') },
    { name: 'hire_date', label: t('Hire date'), type: 'date', half: true, optional: true },
    ...(isAdmin() ? [{ name: 'base_salary', label: `${t('Basic salary')} (${cur()})`, type: 'number', step: '0.01', min: 0, half: true },
      { name: 'allowances', label: `${t('Allowances')} (${cur()})`, type: 'number', step: '0.01', min: 0, half: true }] : []),
    { name: 'contract_type', label: t('Contract type'), type: 'select', options: ['permanent', 'fixed_term', 'probation', 'part_time', 'intern'].map(c => [c, t(c)]), half: true },
    { name: 'contract_end_date', label: t('Contract end date'), type: 'date', half: true, optional: true },
    { name: 'national_id', label: t('National ID'), half: true, dir: 'ltr', optional: true }, { name: 'emergency_contact', label: t('Emergency contact'), half: true, optional: true },
    { name: 'bank_name', label: t('Bank'), half: true, optional: true }, { name: 'bank_account', label: t('Account / IBAN'), half: true, dir: 'ltr', optional: true },
    ...(u ? [{ name: 'status', label: t('Status'), type: 'select', options: [['active', t('Active')], ['inactive', t('Inactive')]], half: true },
        ...(isAdmin() ? [{ name: 'pay_reason', label: t('Reason for salary change (required if you change the salary or allowances)'), type: 'textarea', optional: true }] : [])]
      : [{ name: 'password', label: t('Initial password (leave empty to generate)'), type: 'text', half: true, optional: true, dir: 'ltr' }]),
  ], u || { role: 'employee', base_salary: 0, allowances: 0 }, async (v) => {
    if (!isAdmin()) { delete v.base_salary; delete v.allowances; if (u) delete v.role; else v.role = 'employee'; }
    for (const k of ['phone', 'title', 'hire_date', 'contract_end_date', 'national_id', 'bank_name', 'bank_account', 'emergency_contact']) if (v[k] === '' || v[k] === undefined) v[k] = null;
    if (u) {
      if (!v.pay_reason) delete v.pay_reason;
      const payChanged = ['base_salary', 'allowances'].some(k => v[k] !== undefined && Number(v[k]) !== Number(u[k]));
      if (payChanged && !(v.pay_reason?.trim().length >= 3)) { toast(t('Write the reason for the salary change'), 'error'); return false; }
      await api('/admin/employees/' + u.id, { method: 'PATCH', body: v }); reload(); return t('Saved');
    }
    if (!v.password) delete v.password;
    const r = await api('/admin/employees', { method: 'POST', body: v });
    showPassword(v.email, r.temporary_password); go('/employees/' + r.id); return false;
  }, { wide: true });
}
function showPassword(who, pw) {
  modal(html`<div class="modal-head"><h3>${t('Temporary password')}</h3><button class="icon-btn" data-close>${icon('x')}</button></div>
    <p>${t('Share this password with')} <b>${who}</b>. ${t('They will be asked to change it on first sign-in.')}</p>
    <div class="pw-box" dir="ltr">${pw}</div><div class="row end mt"><button class="btn primary" data-close>${t('Done')}</button></div>`);
}

/** What this person may do (system administrator only): ready-made by role, adjustable one by one. */
function permissionsCard(u, list) {
  const ar = getLangAr();
  const groups = [['scope', 'Who they can see'], ['attendance', 'Attendance & shifts'], ['requests', 'Requests'], ['penalties', 'Penalties'],
    ['money', 'Money'], ['employees', 'Employees'], ['other', 'Other']];
  if (u.is_admin) return html`<section class="card mt"><h3 class="mb">${t('Permissions')}</h3><div class="small">${t('The system administrator always has every permission and is the only one who sets up the system basics.')}</div></section>`;
  return html`<section class="card mt"><div class="row between wrap gap mb"><div><h3>${t('Permissions')}</h3>
      <div class="tiny muted">${u.custom_permissions ? t('Customised by the system administrator') : t('Ready-made permissions of the role "{r}"', { r: t(u.role) })}</div></div>
      <div class="row gap-s wrap"><button class="btn ghost sm" data-action="permrole">${t('Tick the role defaults')}</button>
        ${u.custom_permissions ? html`<button class="btn ghost sm" data-action="permreset">${t('Back to role defaults')}</button>` : ''}
        <button class="btn primary sm" data-action="permsave">${icon('check', 16)} ${t('Save permissions')}</button></div></div>
    <div class="perm-grid">${groups.map(([g, gl]) => html`<div class="perm-group"><h4>${t(gl)}</h4>${list.items.filter(p => p.group === g).map(p => html`
      <label class="perm-item"><input type="checkbox" data-perm="${p.key}" ${u.permissions.includes(p.key) ? 'checked' : ''}><span>${ar ? p.ar : p.en}</span></label>`)}</div>`)}</div>
    <div class="tiny muted mt">${t('Setting up branches, shifts, holidays, leave types, departments, settings, salaries and permissions is reserved for the system administrator.')}</div></section>`;
}

export async function employee({ outlet, params }) {
  const [d, lk, act, permList] = await Promise.all([api('/admin/employees/' + Number(params.id)), lookups('departments', 'locations', 'leaveTypes'),
    has('employees.salary_view', 'audit.view') ? api(`/admin/employees/${Number(params.id)}/activity`) : null,
    isAdmin() ? api('/admin/permissions') : null]);
  const u = d.user;
  mount(outlet, html`<a href="#/employees" class="back-link">${icon('arrowL', 16, 'flip-rtl')} ${t('Employees')}</a>
    <div class="emp-head card"><div class="row gap">${avatar(u, 'lg')}<div><h2>${u.name}</h2><div class="muted">${u.title || ''} · ${u.emp_code}</div>
      <div class="row gap-s mt-s wrap">${badge('info', t(u.role))}${badge(u.status === 'active' ? 'ok' : 'cancelled', t(u.status === 'active' ? 'Active' : 'Inactive'))}
      ${u.locked_until && new Date(u.locked_until) > new Date() ? badge('bad', t('Locked')) : ''}</div></div></div>
      <div class="row gap wrap"><a class="btn ghost sm" href="#/pay-items?user=${u.id}">${icon('star', 16)} ${t('Bonus / deduction')}</a>
        <a class="btn ghost sm" href="#/penalties">${icon('hourglass', 16)} ${t('Penalties')}</a>
        <a class="btn ghost sm" href="#/requests?status=">${icon('doc', 16)} ${t('Requests')}</a></div>
      <div class="row gap wrap">${has('employees.edit') ? html`<button class="btn ghost sm" data-action="edit">${icon('edit', 16)} ${t('Edit')}</button>` : ''}
        ${has('employees.security') ? html`<button class="btn ghost sm" data-action="reset">${icon('key', 16)} ${t('Reset password')}</button>
        <button class="btn ghost sm" data-action="unlock">${icon('lock', 16)} ${t('Unlock')}</button>
        <button class="btn ghost sm" data-action="revokeall">${icon('logout', 16)} ${t('Sign out everywhere')}</button>` : ''}
        ${u.status === 'active' && has('settlement') ? html`<button class="btn danger sm" data-action="settle">${icon('logout', 16)} ${t('End of service')}</button>` : ''}
        <a class="btn ghost sm" href="#/attendance${qs({ user_id: u.id, from: addDays(todayIn(), -30), to: todayIn() })}">${icon('usercheck', 16)} ${t('Attendance')}</a></div></div>
    <div class="grid-2">
      <section class="card"><h3 class="mb">${t('Devices')}</h3>${d.devices.length ? d.devices.map(dv => html`<div class="row between line">
          <div><b>${dv.label}</b> ${badge(dv.status === 'approved' ? 'ok' : dv.status)}<div class="tiny muted ellipsis maxw-l">${dv.user_agent || ''}</div><div class="tiny muted">${t('Last seen')} ${relTime(dv.last_seen_at)}</div></div>
          ${has('employees.security') ? html`<div class="row gap-s">${dv.status !== 'approved' ? html`<button class="btn ok sm" data-action="dev" data-id="${dv.id}" data-s="approved">${t('Approve')}</button>` : ''}
            ${dv.status !== 'blocked' ? html`<button class="btn ghost sm" data-action="dev" data-id="${dv.id}" data-s="blocked">${t('Block')}</button>` : ''}
            <button class="icon-btn sm" data-action="dev" data-id="${dv.id}" data-s="deleted" title="${t('Delete')}">${icon('trash', 16)}</button></div>` : ''}</div>`)
        : html`<div class="muted small">${t('No devices yet. The first phone used for sign-in is approved automatically.')}</div>`}</section>
      <section class="card"><h3 class="mb">${t('Leave balances')}</h3>${d.balances.map(b => html`<div class="row between line"><span>${loc(b, 'name')} <span class="tiny muted">(${b.period_key})</span></span>
          <span class="row gap"><b>${fmtNum(b.remaining)}</b><span class="tiny muted">/ ${fmtNum(b.entitled)}</span>
          ${isAdmin() ? html`<button class="icon-btn sm" data-action="bal" data-lt="${b.leave_type_id}" data-pk="${b.period_key}" data-e="${b.entitled}" data-u="${b.used}">${icon('edit', 14)}</button>` : ''}</span></div>`)}</section>
      <section class="card"><h3 class="mb">${t('Details')}</h3>
        ${[['Email', u.email], ['Phone', u.phone], ['Hire date', u.hire_date && fmtDate(u.hire_date)], ['Contract type', t(u.contract_type)], ['Contract end date', u.contract_end_date && fmtDate(u.contract_end_date)],
          ['Basic salary', has('employees.salary_view') ? fmtMoney(u.base_salary, cur()) : null], ['Allowances', has('employees.salary_view') ? fmtMoney(u.allowances, cur()) : null],
          ['National ID', u.national_id], ['Bank', u.bank_name], ['Account / IBAN', u.bank_account], ['Emergency contact', u.emergency_contact], ['Last login', u.last_login_at && fmtDateTime(u.last_login_at)]]
          .filter(x => x[1]).map(([l, v]) => html`<div class="row between line"><span class="muted">${t(l)}</span><b>${v}</b></div>`)}</section>
      <section class="card"><h3 class="mb">${t('Active sessions')}</h3>${d.sessions.length ? d.sessions.map(s => html`<div class="line"><div class="small ellipsis">${s.user_agent}</div><div class="tiny muted">${s.ip} · ${relTime(s.last_seen_at)}</div></div>`) : html`<div class="muted small">—</div>`}</section>
    </div>
    ${permList ? permissionsCard(d.user, permList) : ''}
    ${act ? html`<div class="grid-2 mt">
      <section class="card"><h3 class="mb">${t('Salary history')}</h3>${act.salary.length ? act.salary.map(c => html`<div class="line">
          <div class="row between"><b>${t(c.field === 'base_salary' ? 'Basic salary' : 'Allowances')}: ${c.old_value == null ? '' : html`<span class="muted">${fmtMoney(c.old_value, cur())} → </span>`}${fmtMoney(c.new_value, cur())}</b>
            <span class="tiny muted nowrap">${fmtDateTime(c.created_at)}</span></div>
          <div class="small">${c.reason}</div><div class="tiny muted">${t('By')} ${c.changed_by_name || '—'}</div></div>`)
        : html`<div class="muted small">—</div>`}</section>
      <section class="card"><h3 class="mb">${t('Who did what on this employee')}</h3><div class="scroll-y maxh-l">${act.actions.length ? act.actions.map(l => {
          const m = JSON.parse(l.meta || '{}'); const why = m.reason || m.note || m.pay_reason || m.delete_reason || '';
          const amt = m.amount ?? m.principal;
          return html`<div class="line"><div class="row between"><b>${t('act.' + l.action) === 'act.' + l.action ? l.action : t('act.' + l.action)}</b><span class="tiny muted nowrap">${fmtDateTime(l.created_at)}</span></div>
            <div class="tiny muted">${t('By')} ${l.actor || t('System')}${amt != null ? html` · <b>${fmtMoney(amt, cur())}</b>` : ''}${m.days != null ? ` · ${fmtNum(m.days)} ${t('day(s)')}` : ''}</div>
            ${why ? html`<div class="small">${why}</div>` : ''}</div>`;
        }) : html`<div class="muted small">—</div>`}</div></section></div>` : ''}
    <section class="card mt"><h3 class="mb">${t('Recent attendance')}</h3>${table([
      { label: t('Date'), render: (a) => fmtDate(a.date) }, { label: t('Status'), render: (a) => badge(a.status) },
      { label: t('In'), render: (a) => fmtTime(a.check_in_at) }, { label: t('Out'), render: (a) => fmtTime(a.check_out_at) },
      { label: t('Late'), render: (a) => a.late_minutes ? `${a.late_minutes}m` : '—' }, { label: t('Worked'), render: (a) => hm(a.worked_minutes) },
      { label: t('Flags'), render: (a) => html`<div class="row wrap gap-s">${flagBadges(JSON.parse(a.flags))}</div>` },
    ], d.recent, { rowAttrs: (a) => html`class="clickable" data-action="att" data-id="${a.id}"` })}</section>`);
  onAction(outlet, {
    edit: () => employeeForm(u, lk),
    reset: () => formModal(t('Reset password'), [
      { name: 'password', label: t('New password (leave empty to generate)'), type: 'text', optional: true, dir: 'ltr', help: t('The employee will be signed out and must choose their own password at next sign-in.') },
    ], {}, async (v, m) => {
      const r = await api(`/admin/employees/${u.id}/reset-password`, { method: 'POST', body: v.password ? { password: v.password } : {} });
      m.close(); showPassword(u.email, r.temporary_password); return false;
    }),
    unlock: async () => { await api(`/admin/employees/${u.id}/unlock`, { method: 'POST' }); toast(t('Unlocked'), 'ok'); reload(); },
    revokeall: async () => { const r = await api(`/admin/employees/${u.id}/revoke-sessions`, { method: 'POST' }); toast(`${r.revoked} ${t('sessions ended')}`, 'ok'); reload(); },
    dev: async (el) => { if (el.dataset.s === 'deleted' && !(await confirmBox(t('Delete this device?'), { danger: true }))) return; await api(`/admin/employees/${u.id}/devices/${el.dataset.id}`, { method: 'POST', body: { status: el.dataset.s } }); reload(); },
    bal: (el) => formModal(t('Edit balance'), [
      { name: 'entitled', label: t('Entitled'), type: 'number', step: '0.25', min: 0, half: true, required: true },
      { name: 'used', label: t('Used'), type: 'number', step: '0.25', min: 0, half: true, required: true },
      { name: 'reason', label: t('Reason'), type: 'textarea', required: true }],
      { entitled: el.dataset.e, used: el.dataset.u }, async (v) => {
        await api(`/admin/employees/${u.id}/balances`, { method: 'PUT', body: { leave_type_id: +el.dataset.lt, period_key: el.dataset.pk, ...v } }); reload(); return t('Saved');
      }),
    att: (el) => attendanceDetail(el.dataset.id),
    permsave: async () => {
      const chosen = [...outlet.querySelectorAll('[data-perm]')].filter(c => c.checked).map(c => c.dataset.perm);
      const reason = await confirmBox(t('Save these permissions for {n}?', { n: u.name }), { input: t('Reason') });
      if (!reason) return;
      await api(`/admin/employees/${u.id}/permissions`, { method: 'PUT', body: { permissions: chosen, reason } }); toast(t('Saved'), 'ok'); reload();
    },
    permreset: async () => {
      const reason = await confirmBox(t('Go back to the ready-made permissions of the role "{r}"?', { r: t(u.role) }), { input: t('Reason') });
      if (!reason) return;
      await api(`/admin/employees/${u.id}/permissions`, { method: 'PUT', body: { permissions: null, reason } }); toast(t('Saved'), 'ok'); reload();
    },
    permrole: () => { const def = permList.role_defaults[u.role] || []; outlet.querySelectorAll('[data-perm]').forEach(c => { c.checked = def.includes(c.dataset.perm); }); },
    settle: () => {
      const m = formModal(t('End of service settlement'), [
        { name: 'last_day', label: t('Last working day'), type: 'date', value: todayIn(), required: true, half: true },
        { name: 'other_amount', label: `${t('Other dues')} (${cur()})`, type: 'number', step: '0.01', min: 0, value: 0, half: true },
        { name: 'reason', label: t('Reason'), type: 'textarea', required: true },
      ], {}, async (v) => {
        if (!(await confirmBox(t('This deactivates the account, cancels future shifts and adds the settlement to the final payroll. Continue?'), { danger: true }))) return false;
        await api(`/admin/employees/${u.id}/settlement`, { method: 'POST', body: v }); reload(); return t('Saved');
      }, { extra: html`<div class="full card" id="prev"></div>`, submitLabel: t('Confirm settlement') });
      const f = $('#fm', m.el);
      const upd = async () => {
        try {
          const p = await api(`/admin/employees/${u.id}/settlement`, { query: { last_day: f.last_day.value, other_amount: f.other_amount.value || 0 } });
          const line = (l, v, neg) => html`<div class="row between line"><span>${l}</span><b class="${neg ? 'bad' : ''}">${neg ? '- ' : ''}${fmtMoney(v, cur())}</b></div>`;
          mount($('#prev', m.el), html`${line(`${t('Unused leave')} (${p.leave_days} ${t('days')} x ${fmtMoney(p.day_rate, cur())})`, p.leave_amount)}
            ${p.full_month ? '' : html`<p class="tiny muted">${t('No leave balance is paid: the last month is not complete.')}</p>`}
            ${line(t('Other dues'), p.other_amount)}${line(t('Outstanding advances'), p.loan_balance, true)}
            <div class="row between line"><b>${t('Settlement net')}</b><b>${fmtMoney(p.net, cur())}</b></div><p class="tiny muted">${t('The final month salary is calculated by the normal payroll run.')}</p>`);
        } catch (e) { mount($('#prev', m.el), html`<span class="bad">${e.message}</span>`); }
      };
      f.last_day.onchange = upd; f.other_amount.oninput = debounce(upd, 400); upd();
    },
  });
}

// ============================================================ Penalties
export async function penaltiesPage({ outlet, query }) {
  const month = query.month || todayIn().slice(0, 7);
  const d = await api('/admin/penalties', { query: { month } });
  const total = d.items.filter(p => p.status === 'active').reduce((s, p) => s + p.days, 0);
  mount(outlet, html`<div class="row between wrap gap mb"><div class="row gap"><input class="input w-auto" type="month" id="m" value="${month}">
      <span class="badge bad">${fmtNum(total)} ${t('days active')}</span></div>
      ${has('penalties.add') ? html`<button class="btn primary" data-action="add">${icon('plus', 18)} ${t('Add penalty')}</button>` : ''}</div>
    <div class="card p0">${table([
      { label: t('Employee'), render: (p) => person(p, p.emp_code) }, { label: t('Date'), render: (p) => fmtDate(p.date) },
      { label: t('Rule'), render: (p) => badge('', t(p.rule)) }, { label: t('Reason'), render: (p) => html`<span class="small">${p.reason}</span>` },
      { label: t('Days'), render: (p) => html`<b>${fmtNum(p.days)}</b>` },
      { label: t('Status'), render: (p) => p.status === 'waived' ? html`${badge('waived', t('Waived'))}<div class="tiny muted">${p.waive_reason || ''}</div>` : badge('bad', t('Active')) },
      { label: '', render: (p) => p.status === 'active' && has('penalties.waive') ? html`<button class="btn ghost sm" data-action="waive" data-id="${p.id}">${t('Waive')}</button>` : '' },
    ], d.items)}</div>`);
  $('#m').onchange = (e) => e.target.value && go('/penalties?month=' + e.target.value);
  onAction(outlet, {
    waive: async (el) => { const r = await confirmBox(t('Waive this penalty?'), { input: t('Reason') }); if (!r) return; await api(`/admin/penalties/${el.dataset.id}/waive`, { method: 'POST', body: { reason: r } }); reload(); },
    add: async () => {
      const { employees: emps } = await lookups('employees');
      formModal(t('Add penalty'), [
        { name: 'user_id', label: t('Employee'), type: 'select', options: emps.map(e => [e.id, e.name]), required: true },
        { name: 'date', label: t('Date'), type: 'date', value: todayIn(), required: true, half: true },
        { name: 'days', label: t('Days'), type: 'number', step: '0.25', min: 0.25, value: 0.5, required: true, half: true },
        { name: 'reason', label: t('Reason'), type: 'textarea', required: true }], {}, async (v) => {
          v.user_id = Number(v.user_id); await api('/admin/penalties', { method: 'POST', body: v }); reload(); return t('Saved');
        });
    },
  });
}

// ============================================================ Assignments
export async function assignments({ outlet }) {
  const [d, { employees: emps }] = await Promise.all([api('/admin/assignments'), lookups('employees')]);
  const cols = [['todo', 'To do'], ['in_progress', 'In progress'], ['done', 'Done']];
  mount(outlet, html`<div class="row end mb">${has('assignments.manage') ? html`<button class="btn primary" data-action="add">${icon('plus', 18)} ${t('New assignment')}</button>` : ''}</div>
    <div class="kanban">${cols.map(([s, l]) => html`<section class="kcol"><h4>${t(l)} <span class="muted">${d.items.filter(a => a.status === s).length}</span></h4>
      ${d.items.filter(a => a.status === s).map(a => html`<article class="card kcard" data-action="edit" data-id="${a.id}">
        <div class="row between gap"><b>${a.title}</b>${badge(a.priority, t(a.priority))}</div>
        ${a.description ? html`<p class="small muted">${a.description}</p>` : ''}
        <div class="row between mt-s">${person(a, a.due_date ? `${t('Due')} ${fmtDate(a.due_date)}` : '')}</div></article>`)}</section>`)}</div>`);
  const form = (a) => formModal(a ? t('Edit assignment') : t('New assignment'), [
    { name: 'title', label: t('Title'), required: true },
    { name: 'description', label: t('Description'), type: 'textarea' },
    { name: 'assigned_to', label: t('Assign to'), type: 'select', options: emps.filter(e => e.status === 'active').map(e => [e.id, e.name]), half: true, required: true },
    { name: 'due_date', label: t('Due date'), type: 'date', half: true, optional: true },
    { name: 'priority', label: t('Priority'), type: 'select', options: ['low', 'normal', 'high', 'urgent'].map(p => [p, t(p)]), half: true },
    ...(a ? [{ name: 'status', label: t('Status'), type: 'select', options: cols.map(([v, l]) => [v, t(l)]), half: true }] : []),
  ], a || { priority: 'normal' }, async (v) => {
    v.assigned_to = Number(v.assigned_to); if (!v.due_date) v.due_date = null; if (!v.description) v.description = null;
    await api(a ? `/admin/assignments/${a.id}` : '/admin/assignments', { method: a ? 'PATCH' : 'POST', body: v }); reload(); return t('Saved');
  }, { extra: a ? html`<button type="button" class="btn danger sm full" id="delasg">${icon('trash', 16)} ${t('Delete')}</button>` : '' });
  onAction(outlet, {
    add: () => form(null),
    edit: (el) => {
      const a = d.items.find(x => x.id === +el.dataset.id); const m = form(a);
      $('#delasg', m.el).onclick = async () => { if (await confirmBox(t('Delete?'), { danger: true })) { await api(`/admin/assignments/${a.id}`, { method: 'DELETE' }); m.close(); reload(); } };
    },
  });
}

export * from './pages2.js';
