// Admin UI building blocks: tables, form modals, charts, maps.
import { html, raw, t, modal, formData, toast, $, esc } from '/shared/core.js';
import { icon } from '/shared/icons.js';

export const avatar = (u, cls = 'sm') => html`<div class="avatar ${cls}" style="background:${u.avatar_color || '#8e44ad'}">${String(u.name || u.assignee || '?').trim().replace(/^م\.\s*/, '').charAt(0).toUpperCase()}</div>`;
export const person = (u, sub) => html`<div class="row gap-s person">${avatar(u)}<div class="grow"><div class="bold ellipsis">${u.name || u.assignee}</div>${sub ? html`<div class="tiny muted ellipsis">${sub}</div>` : ''}</div></div>`;
export const badge = (s, label) => html`<span class="badge ${s}">${label ?? t(s)}</span>`;

/** columns: [{ label, render(row), cls }] */
export function table(columns, rows, { empty = t('No data'), rowAttrs } = {}) {
  if (!rows.length) return html`<div class="empty">${icon('search', 40)}<div>${empty}</div></div>`;
  return html`<div class="table-wrap"><table class="table"><thead><tr>${columns.map(c => html`<th class="${c.cls || ''}">${c.label}</th>`)}</tr></thead>
    <tbody>${rows.map(r => html`<tr ${rowAttrs ? rowAttrs(r) : ''}>${columns.map(c => html`<td class="${c.cls || ''}">${c.render(r)}</td>`)}</tr>`)}</tbody></table></div>`;
}

/**
 * Generic form modal. fields: [{ name, label, type, options:[[value,label]], required, half, step, min, max, help }]
 * onSubmit(data) may return a message or throw.
 */
export function formModal(title, fields, values = {}, onSubmit, { wide = false, submitLabel = t('Save'), extra = '' } = {}) {
  const field = (f) => {
    const v = values[f.name] ?? f.value ?? '';
    const req = f.required ? 'required' : '';
    const dt = f.type === 'number' ? 'number' : f.type === 'int' ? 'int' : f.type === 'nullint' ? 'nullint' : '';
    let input;
    if (f.type === 'select' || f.type === 'nullint') {
      input = html`<select class="input" name="${f.name}" ${req} data-type="${dt}" ${f.optional ? 'data-optional' : ''}>
        ${f.type === 'nullint' ? html`<option value="">—</option>` : ''}
        ${f.options.map(([ov, ol]) => html`<option value="${ov}" ${String(ov) === String(v) ? 'selected' : ''}>${ol}</option>`)}</select>`;
    } else if (f.type === 'multiselect') {
      const sel = new Set((values[f.name] || []).map(String));
      input = html`<div class="multi">${f.options.map(([ov, ol]) => html`<label class="check"><input type="checkbox" name="${f.name}" value="${ov}" data-multi="1" ${sel.has(String(ov)) ? 'checked' : ''}> ${ol}</label>`)}</div>`;
    } else if (f.type === 'textarea') {
      input = html`<textarea class="input" name="${f.name}" ${req} rows="${f.rows || 3}">${v}</textarea>`;
    } else if (f.type === 'checkbox') {
      return html`<label class="check field ${f.half ? '' : 'full'}"><input type="checkbox" name="${f.name}" ${v ? 'checked' : ''}> ${f.label}</label>`;
    } else {
      const type = ['number', 'int'].includes(f.type) ? 'number' : f.type || 'text';
      input = html`<input class="input" name="${f.name}" type="${type}" value="${v}" ${req} data-type="${dt}" ${f.optional ? 'data-optional' : ''}
        ${f.step ? html`step="${f.step}"` : ''} ${f.min != null ? html`min="${f.min}"` : ''} ${f.max != null ? html`max="${f.max}"` : ''} ${f.dir ? html`dir="${f.dir}"` : ''} ${f.placeholder ? html`placeholder="${f.placeholder}"` : ''}>`;
    }
    return html`<label class="field ${f.half ? '' : 'full'}"><span>${f.label}</span>${input}${f.help ? html`<small class="muted tiny">${f.help}</small>` : ''}</label>`;
  };
  const m = modal(html`<div class="modal-head"><h3>${title}</h3><button class="icon-btn" data-close>${icon('x')}</button></div>
    <form class="form-grid" id="fm">${fields.map(field)}${extra}
      <div class="row end gap full mt"><button type="button" class="btn ghost" data-close>${t('Cancel')}</button><button class="btn primary" type="submit">${submitLabel}</button></div></form>`, { wide });
  $('#fm', m.el).onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]'); btn.classList.add('is-busy');
    try {
      const data = formData(e.target);
      for (const f of fields) {
        if (f.type === 'multiselect') data[f.name] = (data[f.name] || []).map(x => isNaN(x) ? x : Number(x));
        if (f.type === 'checkbox' && f.asInt) data[f.name] = data[f.name] ? 1 : 0;
      }
      const msg = await onSubmit(data, m);
      if (msg !== false) { m.close(); if (typeof msg === 'string') toast(msg, 'ok'); }
    } catch (err) { toast(err.message, 'error', 6000); } finally { btn.classList.remove('is-busy'); }
  };
  return m;
}

/** Stacked bar chart (SVG) for trend data. series: [{ key, color, label }] */
export function stackedBars(data, series, { height = 180 } = {}) {
  const max = Math.max(1, ...data.map(d => series.reduce((s, x) => s + (d[x.key] || 0), 0)));
  const w = 100 / data.length;
  const bars = data.map((d, i) => {
    let y = 100;
    const segs = series.map(s => { const h = ((d[s.key] || 0) / max) * 92; y -= h; return `<rect x="${i * w + w * 0.18}" y="${y}" width="${w * 0.64}" height="${h}" rx="0.6" fill="${s.color}"><title>${esc(d.date)} · ${esc(s.label)}: ${d[s.key] || 0}</title></rect>`; }).join('');
    return segs;
  }).join('');
  const labels = data.map((d, i) => i % 2 === data.length % 2 ? '' : `<span style="left:${i * w + w / 2}%">${esc(d.date.slice(8))}</span>`).join('');
  return html`<div class="chart"><svg viewBox="0 0 100 100" preserveAspectRatio="none" style="height:${height}px">${raw(bars)}</svg>
    <div class="chart-x">${raw(labels)}</div>
    <div class="row gap legend">${series.map(s => html`<span><i style="background:${s.color}"></i>${s.label}</span>`)}</div></div>`;
}

let Lf;
export async function leaflet() {
  if (!Lf) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/vendor/leaflet/leaflet.css'; document.head.append(l);
    Lf = await import('/vendor/leaflet/leaflet-src.esm.js');
  }
  return Lf;
}
export async function makeMap(el, center = [30.05, 31.35], zoom = 11) {
  const L = await leaflet();
  const map = L.map(el, { scrollWheelZoom: false }).setView(center, zoom);
  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', { maxZoom: 20, subdomains: 'abcd', attribution: '© OpenStreetMap contributors © CARTO', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(map);
  setTimeout(() => map.invalidateSize(), 200);
  return { L, map };
}

export function csvDownloadUrl(path, query) {
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '' && v !== null));
  return `/api${path}?${q}`;
}
