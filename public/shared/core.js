import { MESSAGES, CODES } from './errors-ar.js';
// H&S(HR) shared front-end core: safe templating, API client, router, i18n, UI helpers.
// Every interpolated value in html`` is HTML-escaped unless it is itself an html`` result.

export class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export const esc = (s) => String(s).replace(/[&<>"'`]/g, (c) => ESC[c]);
const render = (v) => v == null || v === false ? '' : v instanceof Safe ? v.s : Array.isArray(v) ? v.map(render).join('') : esc(v);
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += render(vals[i]) + strings[i + 1];
  return new Safe(out);
}
export const raw = (s) => new Safe(s); // only for trusted, static markup (icons)

// ---------------- API ----------------
export class ApiError extends Error {
  constructor(status, body) { super(localizeError(status, body)); this.status = status; this.code = body?.error; this.details = body?.details; }
}
/** Server messages are English; show them in Arabic when the interface is Arabic. */
function localizeError(status, body) {
  const msg = body?.message || `Request failed (${status})`;
  if (lang !== 'ar') return msg;
  if (MESSAGES[msg]) return MESSAGES[msg];
  if (body?.error === 'setup_error') return msg; // already in Arabic
  const c = CODES[body?.error] || (status === 403 ? CODES.forbidden : status >= 500 ? CODES.server_error : null);
  if (!c) return msg;
  let out = c;
  for (const [k, v] of Object.entries(body?.details && typeof body.details === 'object' && !Array.isArray(body.details) ? body.details : {})) out = out.replaceAll(`{${k}}`, v);
  return out;
}
const listeners = { unauth: [], pwchange: [] };
export const onApi = (ev, fn) => listeners[ev].push(fn);

export async function api(path, { method = 'GET', body, query } = {}) {
  let url = '/api' + path;
  if (query) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') q.set(k, v);
    const s = q.toString(); if (s) url += (url.includes('?') ? '&' : '?') + s;
  }
  const res = await fetch(url, {
    method, credentials: 'same-origin',
    headers: { 'X-Requested-With': 'hudoor', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) data = await res.json(); else data = await res.text();
  if (!res.ok) {
    const err = new ApiError(res.status, typeof data === 'object' ? data : null);
    if (res.status === 401 && !path.startsWith('/auth/login')) listeners.unauth.forEach(f => f(err));
    if (err.code === 'password_change_required') listeners.pwchange.forEach(f => f(err));
    throw err;
  }
  return data;
}

// ---------------- i18n ----------------
let dict = {};
let lang = localStorage.getItem('hudoor.lang') || ((navigator.language || 'en').startsWith('ar') ? 'ar' : 'en');
export const getLang = () => lang;
export function setDict(d) { dict = d; applyDir(); }
export function setLang(l) { lang = l; localStorage.setItem('hudoor.lang', l); applyDir(); }
function applyDir() { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'; }
export function t(key, vars) {
  let s = dict[lang]?.[key] ?? dict.en?.[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, v);
  return s;
}
/** pick Arabic/English variant of a DB field */
export const loc = (obj, field) => (lang === 'ar' && obj?.[field + '_ar']) || obj?.[field] || '';

// ---------------- formatting ----------------
let TZ = 'Africa/Cairo';
export const setTz = (z) => { TZ = z; };
const L = () => (lang === 'ar' ? 'ar-EG' : 'en-US');
export const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString(L(), { hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '—';
export const fmtDate = (d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => d ? new Date(d.length === 10 ? d + 'T12:00:00Z' : d).toLocaleDateString(L(), { ...opts, timeZone: d.length === 10 ? 'UTC' : TZ }) : '—';
export const fmtHM = (iso) => iso ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(new Date(iso)) : '';
export const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString(L(), { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ }) : '—';
export const fmtNum = (n, d = 2) => Number(n || 0).toLocaleString(L(), { maximumFractionDigits: d });
export const fmtMoney = (n, cur = 'EGP') => `${Number(n || 0).toLocaleString(L(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
export const hm = (min) => { const m = Math.max(0, Math.round(min || 0)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
export const todayIn = (tz = TZ) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const initials = (name) => (String(name || '?').trim().split(/\s+/).filter(w => !/^(م\.|eng\.|dr\.)$/i.test(w))[0] || '?').charAt(0).toUpperCase();
export const relTime = (iso) => {
  const s = (Date.now() - new Date(iso)) / 1000; const rtf = new Intl.RelativeTimeFormat(L(), { numeric: 'auto' });
  if (s < 60) return rtf.format(-Math.round(s), 'second'); if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour'); return rtf.format(-Math.round(s / 86400), 'day');
};

// ---------------- DOM helpers ----------------
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function mount(el, content) { el.innerHTML = render(content); return el; }

/** Delegated click handling: <button data-action="name" data-id="1"> */
// Listeners attached to a router outlet are dropped when the next page renders (see createRouter).
const scopes = new WeakMap();
export function resetActions(root) { scopes.get(root)?.abort(); scopes.set(root, new AbortController()); }
export function onAction(root, handlers) {
  const signal = scopes.get(root)?.signal;
  root.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || !root.contains(el)) return;
    const fn = handlers[el.dataset.action];
    if (!fn) return;
    e.preventDefault();
    if (el.dataset.busy) return;
    el.dataset.busy = '1'; el.classList.add('is-busy');
    try { await fn(el, e); } catch (err) { toast(err.message || String(err), 'error'); console.error(err); }
    finally { delete el.dataset.busy; el.classList.remove('is-busy'); }
  }, signal ? { signal } : undefined);
}

export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { if (el.dataset.multi) { (o[el.name] ||= []); if (el.checked) o[el.name].push(el.value); } else o[el.name] = el.checked; continue; }
    if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; continue; }
    if (el.tagName === 'SELECT' && el.multiple) { o[el.name] = [...el.selectedOptions].map(x => x.value); continue; }
    let v = el.value;
    if (el.dataset.type === 'number') v = v === '' ? undefined : Number(v);
    if (el.dataset.type === 'int') v = v === '' ? undefined : parseInt(v, 10);
    if (el.dataset.type === 'nullint') v = v === '' ? null : parseInt(v, 10);
    if (v === '' && el.dataset.optional !== undefined) v = undefined;
    o[el.name] = v;
  }
  return o;
}

// ---------------- toast / modal / confirm ----------------
let toastHost;
export function toast(msg, kind = 'ok', ms = 3500) {
  if (!toastHost) { toastHost = document.createElement('div'); toastHost.className = 'toast-host'; document.body.append(toastHost); }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`; el.textContent = msg; el.setAttribute('role', 'status');
  toastHost.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, ms);
}

const openModals = new Set();
/** Close every open dialog (used when the user navigates to another page). */
export function closeAllModals() { for (const c of [...openModals]) c(); }
export function modal(content, { wide = false, sheet = false, onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = `modal-wrap${sheet ? ' sheet' : ''}`;
  wrap.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true"></div>`;
  const box = wrap.firstChild;
  mount(box, content);
  document.body.append(wrap);
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => wrap.classList.add('open'));
  let closed = false;
  const close = () => {
    if (closed) return; closed = true; openModals.delete(close);
    wrap.classList.remove('open');
    document.removeEventListener('keydown', esck);
    setTimeout(() => { wrap.remove(); if (!$('.modal-wrap')) document.body.classList.remove('no-scroll'); onClose?.(); }, 200);
  };
  const esck = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esck);
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  openModals.add(close);
  return { el: box, close };
}

export function confirmBox(message, { ok = t('Confirm'), danger = false, input = null } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal(html`<div class="confirm">
      <p>${message}</p>
      ${input ? html`<textarea class="input" rows="3" placeholder="${input}" id="confirm-input"></textarea>` : ''}
      <div class="row end gap">
        <button class="btn ghost" data-close>${t('Cancel')}</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" id="confirm-ok">${ok}</button>
      </div></div>`, { onClose: () => { if (!done) resolve(null); } });
    $('#confirm-ok', m.el).onclick = () => {
      const v = input ? $('#confirm-input', m.el).value.trim() : true;
      if (input && v.length < 3) { toast(t('Please write a short reason'), 'error'); return; }
      done = true; resolve(v); m.close();
    };
  });
}

// ---------------- router ----------------
export function createRouter(routes, { outlet, before, after, notFound }) {
  const compiled = routes.map(([pattern, handler]) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    return { re, keys, handler, pattern };
  });
  async function go() {
    const hash = location.hash.slice(1) || '/';
    const [path, qs] = hash.split('?');
    const query = Object.fromEntries(new URLSearchParams(qs || ''));
    for (const r of compiled) {
      const m = r.re.exec(path);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      if (before && (await before(path, r.pattern)) === false) return;
      resetActions(outlet);
      try { await r.handler({ params, query, path, outlet }); }
      catch (e) { if (!(e instanceof ApiError && e.status === 401)) { mount(outlet, html`<div class="empty error">${e.message}</div>`); console.error(e); } }
      after?.(path, r.pattern);
      return;
    }
    notFound?.(path);
  }
  window.addEventListener('hashchange', () => { closeAllModals(); go(); });
  return { go, navigate: (h) => { if (location.hash === '#' + h) go(); else location.hash = h; } };
}

// ---------------- misc ----------------
export function debounce(fn, ms = 300) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export function deviceId() {
  let id = localStorage.getItem('hudoor.device');
  if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
    const b = crypto.getRandomValues(new Uint8Array(24));
    id = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    localStorage.setItem('hudoor.device', id);
  }
  return id;
}
export function download(url) { const a = document.createElement('a'); a.href = url; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove(); }
