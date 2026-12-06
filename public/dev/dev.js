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
  const nav = [['', 'Health', 'activity'], ['errors', 'Errors', 'bug'], ['audit', 'Audit', 'shield'], ['sessions', 'Sessions', 'key'], ['jobs', 'Jobs', 'play'],
    ['backups', 'Backups', 'database'], ['settings', 'Settings JSON', 'settings'], ['sql', 'SQL (read-only)', 'terminal'], ['api', 'API map', 'code']];
  mount(root, html`<div class="wrap"><aside class="side"><h2>${icon('terminal', 20)} Dev Console</h2>
    ${nav.map(([p, l, i]) => html`<a href="#/${p}" data-nav="${p}">${icon(i, 18)} ${l}</a>`)}
    <a href="/admin/">${icon('shield', 18)} Admin panel</a><a href="/app/">${icon('phone', 18)} Employee app</a></aside><main class="main" id="view"></main></div>`);
  const view = $('#view');
  const router = createRouter([
    ['/', health], ['/errors', errors], ['/audit', audit], ['/sessions', sessions], ['/jobs', jobs], ['/backups', backups], ['/settings', settingsJson], ['/sql', sql], ['/api', apiMap],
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
    Below you can download an extra JSON export of every table (password and token hashes are never included). Receipts and attachments stay in Supabase Storage.</p>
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
