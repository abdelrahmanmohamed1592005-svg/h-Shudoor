import { html, api, mount, onAction, toast, confirmBox, createRouter, fmtDateTime, relTime, $, $$, ApiError, download, modal, setTz } from '/shared/core.js';
import { icon } from '/shared/icons.js';

const root = document.getElementById('root');
const bytes = (n) => n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e3).toFixed(0) + ' KB';
const table = (cols, rows) => rows.length ? html`<div class="table-wrap"><table class="table"><thead><tr>${cols.map(c => html`<th>${c[0]}</th>`)}</tr></thead>
  <tbody>${rows.map(r => html`<tr>${cols.map(c => html`<td>${c[1](r)}</td>`)}</tr>`)}</tbody></table></div>` : html`<div class="empty">Nothing here</div>`;

async function boot() {
  try {
    const r = await api('/auth/me'); setTz(r.timezone);
    if (r.user.role !== 'developer') { mount(root, html`<div class="empty error">Developer role required. <a href="/app/">Back</a></div>`); return; }
    if (r.user.must_change_password) { location.href = '/app/'; return; }
  } catch (e) { if (e instanceof ApiError && e.status === 401) location.href = '/app/'; else mount(root, html`<div class="empty error">${e.message}</div>`); return; }
  const nav = [['admin-account', 'مدير النظام', 'shield'], ['delete', 'مسح سجل', 'trash'], ['deleted', 'أرشيف المحذوفات', 'database'], ['', 'Health', 'activity'], ['errors', 'Errors', 'bug'], ['audit', 'Audit', 'shield'], ['sessions', 'Sessions', 'key'], ['jobs', 'Jobs', 'play'],
    ['backups', 'Backups', 'database'], ['settings', 'Settings JSON', 'settings'], ['sql', 'SQL (read-only)', 'terminal'], ['api', 'API map', 'code']];
  mount(root, html`<div class="wrap"><aside class="side"><h2>${icon('terminal', 20)} Dev Console</h2>
    ${nav.map(([p, l, i]) => html`<a href="#/${p}" data-nav="${p}">${icon(i, 18)} ${l}</a>`)}
    <a href="/admin/">${icon('shield', 18)} Admin panel</a>
    <a href="#" id="mypw">${icon('key', 18)} تغيير كلمة السر بتاعتي</a>
    <a href="#" id="logout">${icon('logout', 18)} خروج</a></aside><main class="main" id="view"></main></div>`);
  $('#logout').onclick = async (e) => { e.preventDefault(); await api('/auth/logout', { method: 'POST' }).catch(() => {}); location.href = '/app/'; };
  $('#mypw').onclick = (e) => {
    e.preventDefault();
    const m = modal(html`<form id="pwf" dir="rtl"><h3>تغيير كلمة السر بتاعتي</h3>
      ${field('current_password', 'كلمة السر الحالية', { type: 'password', req: true, dir: 'ltr' })}
      ${field('new_password', 'كلمة السر الجديدة', { type: 'password', req: true, dir: 'ltr' })}
      ${field('confirm', 'اكتب كلمة السر الجديدة تاني', { type: 'password', req: true, dir: 'ltr' })}
      <div class="row gap"><button class="btn primary">تغيير</button><button type="button" class="btn ghost" data-close>إلغاء</button></div></form>`);
    $('#pwf', m.el).onsubmit = async (ev) => {
      ev.preventDefault(); const v = formVals(ev.target);
      if (v.new_password !== v.confirm) { toast('كلمتين السر مش زي بعض', 'error'); return; }
      try { await api('/auth/change-password', { method: 'POST', body: { current_password: v.current_password, new_password: v.new_password } }); m.close(); toast('اتغيرت كلمة السر', 'ok'); }
      catch (err) { toast(err.message, 'error', 6000); }
    };
  };
  const view = $('#view');
  const router = createRouter([
    ['/', health], ['/admin-account', adminAccount], ['/delete', deleteRecord], ['/deleted', deletedArchive], ['/errors', errors], ['/audit', audit], ['/sessions', sessions], ['/jobs', jobs], ['/backups', backups], ['/settings', settingsJson], ['/sql', sql], ['/api', apiMap],
  ], { outlet: view, before: (p) => { const k = p.split('/')[1] || ''; $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === k)); mount(view, html`<div class="spinner"></div>`); }, notFound: () => router.navigate('/') });
  window.reload = () => router.go();
  router.go();
}

async function health({ outlet }) {
  const h = await api('/dev/health');
  const m = (v, l) => html`<div class="card metric"><b>${v}</b><span>${l}</span></div>`;
  mount(outlet, html`<h1>System health <span class="badge ${h.db.all_rls ? 'ok' : 'bad'}">${h.db.all_rls ? 'RLS on all tables' : 'RLS missing!'}</span></h1>
    <div class="grid">${m(h.version, 'Version')}${m(h.env, 'Environment')}${m(h.node, 'Node.js')}${m(`${Math.floor(h.uptime_s / 3600)}h ${Math.floor(h.uptime_s % 3600 / 60)}m`, 'Uptime')}
      ${m(bytes(h.memory.rss), 'Memory (RSS)')}${m(h.system.load.map(x => x.toFixed(2)).join(' / '), `Load (${h.system.cpus} CPUs)`)}
      ${m(bytes(h.db.size), `PostgreSQL ${h.db.version}`)}${m(h.platform, 'Platform')}${m(`${h.files.count} · ${bytes(h.files.bytes)}`, `Files (${h.db.storage})`)}
      ${m(h.active_sessions, 'Active sessions')}${m(h.errors_24h, 'Errors (24h)')}${m(h.local_time, h.timezone)}</div>
    <div class="card mt"><h3>Tables</h3>${table([['Table', r => html`<code>${r.name}</code>`], ['Rows', r => r.rows.toLocaleString()]], h.tables)}</div>
    <div class="row gap mt"><button class="btn ghost" data-action="vac">${icon('refresh', 16)} ANALYZE</button></div>`);
  onAction(outlet, { vac: async () => { await api('/dev/maintenance/vacuum', { method: 'POST' }); toast('Done', 'ok'); window.reload(); } });
}
async function errors({ outlet }) {
  const d = await api('/dev/errors');
  mount(outlet, html`<h1>Server errors</h1><div class="row end mb"><button class="btn danger sm" data-action="clear">Clear all</button></div>
    ${table([['When', e => fmtDateTime(e.created_at)], ['Request', e => html`<code>${e.method} ${e.path}</code>`], ['User', e => e.user || '—'], ['Message', e => e.message], ['', e => html`<button class="btn ghost sm" data-action="st" data-id="${e.id}">Stack</button>`]], d.items)}`);
  onAction(outlet, {
    clear: async () => { if (await confirmBox('Delete all error logs?', { danger: true })) { await api('/dev/errors', { method: 'DELETE' }); window.reload(); } },
    st: (el) => { const e = d.items.find(x => x.id === +el.dataset.id); modal(html`<pre>${e.stack}</pre>`, { wide: true }); },
  });
}
async function audit({ outlet, query }) {
  const d = await api('/dev/audit', { query: { q: query.q } });
  mount(outlet, html`<h1>Audit trail</h1><input class="input mb" id="q" placeholder="Filter action / user / IP" value="${query.q || ''}">
    ${table([['When', l => fmtDateTime(l.created_at)], ['Actor', l => l.actor || '—'], ['Action', l => html`<code>${l.action}</code>`], ['Entity', l => `${l.entity || ''} ${l.entity_id || ''}`], ['IP', l => l.ip || ''], ['Meta', l => html`<code class="tiny">${l.meta.slice(0, 120)}</code>`]], d.items)}`);
  $('#q').onchange = (e) => { location.hash = '#/audit?q=' + encodeURIComponent(e.target.value); };
}
async function sessions({ outlet }) {
  const d = await api('/dev/sessions');
  mount(outlet, html`<h1>Active sessions</h1><div class="row end mb"><button class="btn danger sm" data-action="all">Sign out everyone else</button></div>
    ${table([['User', s => html`<b>${s.name}</b><div class="tiny muted">${s.email} · ${s.role}</div>`], ['IP', s => s.ip], ['Agent', s => html`<span class="tiny">${(s.user_agent || '').slice(0, 70)}</span>`], ['Last seen', s => relTime(s.last_seen_at)], ['', s => html`<button class="btn ghost sm" data-action="rv" data-id="${s.id}">Revoke</button>`]], d.items)}`);
  onAction(outlet, {
    rv: async (el) => { await api(`/dev/sessions/${el.dataset.id}/revoke`, { method: 'POST' }); window.reload(); },
    all: async () => { if (await confirmBox('Revoke every other session?', { danger: true })) { const r = await api('/dev/sessions/revoke-all', { method: 'POST' }); toast(`${r.n} revoked`, 'ok'); window.reload(); } },
  });
}
async function jobs({ outlet }) {
  const d = await api('/dev/jobs');
  mount(outlet, html`<h1>Background jobs</h1><div class="row gap mb">${d.jobs.map(j => html`<button class="btn ghost" data-action="run" data-j="${j}">${icon('play', 16)} ${j}</button>`)}</div>
    ${table([['Job', r => html`<code>${r.job}</code>`], ['Started', r => fmtDateTime(r.started_at)], ['Result', r => html`<span class="${r.ok ? 'ok' : 'err'}">${r.ok ? '✓' : '✗'}</span> <code class="tiny">${r.result || ''}</code>`]], d.runs)}`);
  onAction(outlet, { run: async (el) => { const r = await api(`/dev/jobs/${el.dataset.j}/run`, { method: 'POST' }); toast(JSON.stringify(r.result), 'ok'); window.reload(); } });
}
async function backups({ outlet }) {
  mount(outlet, html`<h1>Backups</h1><p class="muted small">Supabase takes automatic daily database backups (Dashboard → Database → Backups).
    Below you can download an extra JSON export of every table (password and token hashes are never included). Selfies and receipts stay in Supabase Storage.</p>
    <button class="btn primary mb" data-action="dl">${icon('download', 16)} Download JSON export</button>`);
  onAction(outlet, { dl: async (el) => {
    el.disabled = true;
    try {
      const meta = await api('/dev/export');
      const out = { exported_at: meta.exported_at, version: meta.version, tables: {} };
      for (const t of meta.tables) {
        out.tables[t] = [];
        for (let offset = 0; offset !== null;) {
          el.textContent = `Exporting ${t}…`;
          const page = await api(`/dev/export/${encodeURIComponent(t)}?offset=${offset}`);
          out.tables[t].push(...page.rows); offset = page.next;
        }
      }
      const url = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = `hudoor-export-${meta.exported_at.slice(0, 10)}.json`; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast('Export downloaded', 'ok');
    } finally { window.reload(); }
  } });
}
async function settingsJson({ outlet }) {
  const d = await api('/dev/settings');
  mount(outlet, html`<h1>Effective settings</h1><p class="muted small">Edit settings from the admin panel (validated). Here you can inspect the effective values and reset a section to defaults.</p>
    <div class="row gap wrap mb">${Object.keys(d.defaults).map(k => html`<button class="btn ghost sm" data-action="reset" data-k="${k}">Reset ${k}</button>`)}</div><pre>${JSON.stringify(d.value, null, 2)}</pre>`);
  onAction(outlet, { reset: async (el) => { if (await confirmBox(`Reset "${el.dataset.k}" to defaults?`, { danger: true })) { await api('/dev/settings/reset/' + el.dataset.k, { method: 'POST' }); window.reload(); } } });
}
async function sql({ outlet }) {
  mount(outlet, html`<h1>SQL console <span class="badge">read-only</span></h1>
    <textarea class="input sql" id="q" spellcheck="false">SELECT u.name, COUNT(a.id) AS days, SUM(a.status='late') AS late\nFROM users u LEFT JOIN attendance a ON a.user_id = u.id\nGROUP BY u.id ORDER BY late DESC LIMIT 20;</textarea>
    <div class="row gap mt mb"><button class="btn primary" data-action="run">${icon('play', 16)} Run (Ctrl+Enter)</button><span class="muted small" id="meta"></span></div><div id="out"></div>`);
  const run = async () => {
    try {
      const r = await api('/dev/sql', { method: 'POST', body: { sql: $('#q').value } });
      $('#meta').textContent = `${r.rows.length} rows${r.truncated ? ' (truncated)' : ''} · ${r.ms.toFixed(1)} ms`;
      mount($('#out'), table(r.columns.map(c => [c, row => row[c] == null ? html`<span class="muted">NULL</span>` : String(row[c])]), r.rows));
    } catch (e) { mount($('#out'), html`<pre class="err">${e.message}</pre>`); }
  };
  onAction(outlet, { run });
  $('#q').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } };
}
async function apiMap({ outlet }) {
  const d = await api('/dev/routes');
  mount(outlet, html`<h1>API map</h1><p class="muted small">All state-changing calls require the <code>X-Requested-With: hudoor</code> header, a same-origin Origin, and a session cookie (HttpOnly, SameSite=Strict).</p>
    ${table([['Method', r => html`<code>${r.method}</code>`], ['Path', r => html`<code>${r.path}</code>`], ['Role', r => r.role], ['Description', r => r.desc]], d.items)}`);
}
boot();

// ---------------------------------------------------------------- System administrator (only one)
const field = (name, label, { type = 'text', value = '', req = false, dir = '', ph = '' } = {}) => html`<label class="field"><span>${label}</span>
  <input class="input" name="${name}" type="${type}" value="${value ?? ''}" ${req ? 'required' : ''} ${dir ? html`dir="${dir}"` : ''} placeholder="${ph}"></label>`;
const formVals = (f) => Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v !== ''));
function showTemp(who, pw) {
  modal(html`<div dir="rtl"><h3>كلمة السر المؤقتة</h3><p>ابعت كلمة السر دي لـ <b>${who}</b>. أول ما يدخل، السيستم هيطلب منه يختار كلمة سر خاصة بيه.</p>
    <pre class="mono" dir="ltr">${pw}</pre><button class="btn primary" data-close>تمام</button></div>`);
}
async function adminAccount({ outlet }) {
  const d = await api('/dev/admin-account');
  const a = d.admin;
  if (!a) {
    mount(outlet, html`<div dir="rtl"><h1>مدير النظام</h1>
      <p class="muted mb">لسه مفيش مدير نظام. مدير النظام حساب واحد بس، ومش موظف (مالوش مرتب ولا حضور). هو اللي بيجهّز أساسيات السيستم، ويضيف المستخدمين، ويحدد صلاحياتهم.</p>
      <form class="card" id="cf" style="max-width:520px">
        ${field('name', 'الاسم', { req: true })}${field('email', 'الإيميل', { type: 'email', req: true, dir: 'ltr' })}${field('phone', 'الموبايل', { dir: 'ltr' })}
        ${field('password', 'كلمة سر أول مرة', { dir: 'ltr', ph: 'سيبها فاضية والسيستم يعمل واحدة' })}
        <button class="btn primary">إنشاء حساب مدير النظام</button></form></div>`);
    $('#cf', outlet).onsubmit = async (e) => {
      e.preventDefault(); const v = formVals(e.target);
      const r = await api('/dev/admin-account', { method: 'POST', body: v }).catch(err => { toast(err.message, 'error', 6000); });
      if (r) { showTemp(v.email, r.temporary_password); window.reload(); }
    };
    return;
  }
  const locked = a.locked_until && new Date(a.locked_until) > new Date();
  mount(outlet, html`<div dir="rtl"><h1>مدير النظام</h1>
    <p class="muted mb">مدير النظام حساب واحد بس، ومش موظف. هو اللي بيضيف المستخدمين ويحدد صلاحياتهم. أي تعديل عليه بيتعمل من هنا بس، وبيتسجّل في سجل العمليات.</p>
    ${d.count > 1 ? html`<div class="card err mb">تنبيه: فيه ${d.count} حسابات مدير نظام في قاعدة البيانات. لازم يفضل واحد بس: امسح الزيادة من صفحة "مسح سجل".</div>` : ''}
    <div class="card mb" style="max-width:620px">
      <div class="grid" style="grid-template-columns:1fr 1fr">
        <div><small class="muted">الاسم</small><div><b>${a.name}</b></div></div>
        <div><small class="muted">الإيميل</small><div dir="ltr" style="text-align:right">${a.email}</div></div>
        <div><small class="muted">الحالة</small><div>${a.status === 'active' ? html`<span class="ok">شغّال</span>` : html`<span class="err">موقوف</span>`}${locked ? html` · <span class="err">مقفول من كتر المحاولات الغلط</span>` : ''}</div></div>
        <div><small class="muted">آخر دخول</small><div>${a.last_login_at ? fmtDateTime(a.last_login_at) : 'لسه مادخلش'}</div></div>
        ${a.must_change_password ? html`<div style="grid-column:1/-1" class="muted">لازم يغيّر كلمة السر أول ما يدخل.</div>` : ''}
      </div></div>
    <div class="row gap" style="flex-wrap:wrap">
      <button class="btn ghost" data-action="edit">${icon('pencil', 16)} تعديل البيانات</button>
      <button class="btn ghost" data-action="reset">${icon('key', 16)} تغيير كلمة السر (لو نسيها)</button>
      ${locked ? html`<button class="btn ghost" data-action="unlock">فك القفل</button>` : ''}
      <button class="btn ghost" data-action="status">${a.status === 'active' ? 'إيقاف الحساب' : 'تشغيل الحساب'}</button>
    </div></div>`);
  onAction(outlet, {
    edit: () => {
      const m = modal(html`<form id="ef" dir="rtl"><h3>تعديل بيانات مدير النظام</h3>
        ${field('name', 'الاسم', { value: a.name, req: true })}${field('email', 'الإيميل', { type: 'email', value: a.email, req: true, dir: 'ltr' })}${field('phone', 'الموبايل', { value: a.phone, dir: 'ltr' })}
        <div class="row gap"><button class="btn primary">حفظ</button><button type="button" class="btn ghost" data-close>إلغاء</button></div></form>`);
      $('#ef', m.el).onsubmit = async (e) => {
        e.preventDefault(); const v = formVals(e.target);
        try { await api('/dev/admin-account', { method: 'PATCH', body: { name: v.name, email: v.email, phone: v.phone ?? null } }); m.close(); toast('اتحفظ', 'ok'); window.reload(); } catch (err) { toast(err.message, 'error', 6000); }
      };
    },
    reset: () => {
      const m = modal(html`<form id="rf" dir="rtl"><h3>تغيير كلمة سر مدير النظام</h3>
        <p class="muted small">هيخرج من كل الأجهزة، وأول ما يدخل لازم يختار كلمة سر خاصة بيه.</p>
        ${field('password', 'كلمة السر الجديدة', { dir: 'ltr', ph: 'سيبها فاضية والسيستم يعمل واحدة' })}
        <div class="row gap"><button class="btn primary">تغيير</button><button type="button" class="btn ghost" data-close>إلغاء</button></div></form>`);
      $('#rf', m.el).onsubmit = async (e) => {
        e.preventDefault(); const v = formVals(e.target);
        try { const r = await api('/dev/admin-account/reset-password', { method: 'POST', body: v }); m.close(); showTemp(a.email, r.temporary_password); window.reload(); } catch (err) { toast(err.message, 'error', 6000); }
      };
    },
    unlock: async () => { await api('/dev/admin-account/unlock', { method: 'POST' }); toast('اتفك القفل', 'ok'); window.reload(); },
    status: async () => {
      const off = a.status === 'active';
      if (!(await confirmBox(off ? 'إيقاف حساب مدير النظام؟ هيخرج من كل الأجهزة ومش هيقدر يدخل.' : 'تشغيل حساب مدير النظام تاني؟', { danger: off }))) return;
      await api('/dev/admin-account', { method: 'PATCH', body: { status: off ? 'inactive' : 'active' } }); window.reload();
    },
  });
}

// ---------------------------------------------------------------- Delete any record (reason + archived copy)
async function deleteRecord({ outlet }) {
  const tb = await api('/dev/records/tables');
  mount(outlet, html`<div dir="rtl"><h1>مسح سجل</h1>
    <p class="muted mb">تقدر تمسح أي سجل في السيستم. لازم تكتب السبب، والسيستم بيحتفظ بنسخة كاملة من اللي اتمسح (ومن أي حاجة مرتبطة بيه اتمسحت معاه)، وباسمك. تلاقيهم في "أرشيف المحذوفات".</p>
    <form class="card mb" id="pf" style="max-width:620px">
      <label class="field"><span>الجدول</span><select class="input" name="table" required dir="ltr">${tb.items.map(x => html`<option value="${x.name}">${x.name}</option>`)}</select></label>
      ${field('id', 'رقم السجل (id)', { req: true, dir: 'ltr' })}
      <button class="btn ghost">اعرض اللي هيتمسح</button></form>
    <div id="pv"></div></div>`);
  $('#pf', outlet).onsubmit = async (e) => {
    e.preventDefault(); const v = formVals(e.target);
    let p; try { p = await api('/dev/records/preview', { method: 'POST', body: v }); } catch (err) { mount($('#pv', outlet), html`<div class="card err">${err.message}</div>`); return; }
    const list = (items, fmt) => items.length ? html`<ul>${items.map(x => html`<li>${fmt(x)}</li>`)}</ul>` : html`<p class="muted">مفيش</p>`;
    mount($('#pv', outlet), html`<div class="card" style="max-width:900px">
      <h3>السجل</h3><pre dir="ltr">${JSON.stringify(p.row, null, 2)}</pre>
      <h3 class="mt">هيتمسح معاه (مرتبط بيه)</h3>${list(p.removed, x => html`<span dir="ltr">${x.table}</span>: ${x.count}`)}
      <h3 class="mt">هيفضل بس هيتشال منه الربط بالسجل ده</h3>${list(p.unlinked, x => html`<span dir="ltr">${x.table}.${x.column}</span>: ${x.count}`)}
      ${p.blockers.length ? html`<div class="err mt"><b>مينفعش يتمسح دلوقتي:</b> فيه سجلات تانية معتمدة عليه، لازم تمسحها أو تغيّرها الأول:
        ${list(p.blockers, x => html`<span dir="ltr">${x.table}.${x.column}</span>: ${x.count}`)}</div>`
      : html`<form id="df" class="mt"><label class="field"><span>سبب المسح (إجباري)</span><textarea class="input" name="reason" required minlength="5" maxlength="500"></textarea></label>
        <button class="btn danger">${icon('trash', 16)} امسح</button></form>`}</div>`);
    const df = $('#df', outlet);
    if (df) df.onsubmit = async (ev) => {
      ev.preventDefault();
      const total = 1 + p.removed.reduce((n, x) => n + x.count, 0);
      if (!(await confirmBox(`هيتمسح ${total} سجل. متأكد؟`, { danger: true }))) return;
      try {
        const r = await api('/dev/records/delete', { method: 'POST', body: { ...v, reason: formVals(df).reason } });
        toast(`اتمسح، ونسخة منه في الأرشيف (${r.removed + 1} سجل)`, 'ok'); mount($('#pv', outlet), '');
      } catch (err) { toast(err.message, 'error', 8000); }
    };
  };
}

async function deletedArchive({ outlet }) {
  const items = [];
  let more = false;
  const load = async () => {
    const last = items[items.length - 1];
    const d = await api('/dev/records/deleted' + (last ? '?before=' + last.id : ''));
    items.push(...d.items); more = d.items.length === 100;
    mount(outlet, html`<div dir="rtl"><h1>أرشيف المحذوفات</h1>
      <p class="muted mb">كل حاجة اتمسحت: اتمسحت إمتى، ومين مسحها، وليه. الأرشيف ده محدش يقدر يمسح منه.</p>
      ${table([['التاريخ', x => fmtDateTime(x.created_at)], ['الجدول', x => html`<span dir="ltr">${x.table_name}</span>`], ['رقم السجل', x => x.record_id],
        ['مرتبط اتمسح معاه', x => x.linked], ['مسحه', x => x.deleted_by_name], ['السبب', x => x.reason], ['', x => html`<button class="btn ghost sm" data-action="view" data-b="${x.batch}">عرض</button>`]], items)}
      ${more ? html`<div class="mt"><button class="btn ghost" data-action="more">اعرض الأقدم</button></div>` : ''}</div>`);
  };
  await load();
  onAction(outlet, {
    more: async () => { await load(); },
    view: async (el) => {
      const r = await api('/dev/records/deleted/' + el.dataset.b);
      modal(html`<div dir="rtl"><h3>نسخة من اللي اتمسح</h3>${r.items.map(x => html`<div class="mt"><b dir="ltr">${x.table_name} #${x.record_id}</b>${x.is_main ? ' (السجل الأساسي)' : ''}
        <pre dir="ltr">${JSON.stringify(x.data, null, 2)}</pre></div>`)}<button class="btn primary" data-close>قفل</button></div>`, { wide: true });
    },
  });
}
