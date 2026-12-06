// Sign-in / sign-out flow: 1) live GPS fix checked against every allowed work place on a map, 2) live camera selfie, 3) submit with a one-time nonce.
import { html, api, t, mount, modal, toast, $, deviceId, fmtTime } from '/shared/core.js';
import { icon } from '/shared/icons.js';

let L; // Leaflet, lazy-loaded
async function leaflet() {
  if (!L) {
    if (!document.querySelector('link[data-leaflet]')) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/vendor/leaflet/leaflet.css'; l.dataset.leaflet = '1'; document.head.append(l);
    }
    L = await import('/vendor/leaflet/leaflet-src.esm.js');
  }
  return L;
}

const haversine = (a, b, c, d) => {
  const r = (x) => x * Math.PI / 180; const R = 6371000;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

export function startPunch({ shift, kind, requireSelfie, extra = {} }) {
  const isVisit = kind === 'visit';
  if (isVisit) requireSelfie = true;
  // A shift can allow several work places; the server accepts any of them.
  const locs = isVisit ? [] : (shift.locations?.length ? shift.locations : shift.location ? [shift.location] : []);
  const title = isVisit ? t('Check-In') : kind === 'in' ? t('Sign In') : t('Sign Out');
  const doneMsg = isVisit ? t('Check-in recorded') : kind === 'in' ? t('Signed in successfully') : t('Signed out successfully');
  return new Promise((resolve) => {
    let result = false;
    const steps = requireSelfie ? 2 : 1;
    const m = modal(html`<div class="punch">
      <div class="modal-head"><div><h3>${title}</h3><div class="small muted ellipsis">${isVisit ? extra.place : shift.shift.name}</div></div>
        <button class="icon-btn" data-close>${icon('x')}</button></div>
      <div id="stage"></div></div>`, { sheet: true, onClose: () => { cleanup(); resolve(result); } });
    const stage = $('#stage', m.el);
    let watchId = null; let stream = null; let map = null; let best = null; let selfie = null;
    const cleanup = () => {
      if (watchId != null) navigator.geolocation.clearWatch(watchId);
      stream?.getTracks().forEach(tr => tr.stop());
      map?.remove(); map = null;
    };
    // The place that counts: one the person is inside, otherwise the nearest one.
    const nearest = (p) => {
      let pick = null;
      for (const l of locs) {
        const d = Math.round(haversine(p.lat, p.lng, l.lat, l.lng));
        const inside = d <= l.radius_m;
        if (!pick || (inside && !pick.inside) || (inside === pick.inside && d < pick.d)) pick = { loc: l, d, inside };
      }
      return pick;
    };

    async function stepLocation() {
      mount(stage, html`<div class="tiny muted mb">${t('Step {n} of {m}', { n: 1, m: steps })} · ${t('Location')}${locs.length > 1 ? html` · ${t('{n} allowed places', { n: locs.length })}` : ''}</div>
        <div id="pmap" class="pmap"></div>
        <div class="geo-status" id="geo"><div class="spinner sm"></div> ${t('Locating you…')}</div>
        <button class="btn primary block lg" id="next" disabled>${requireSelfie ? t('Continue') : html`${icon('check', 22)} ${t('Submit')}`}</button>`);
      if (!navigator.geolocation) { mount($('#geo', stage), html`<span class="bad">${t('Location permission is required')}</span>`); return; }
      let draw = null;
      try {
        const Lf = await leaflet();
        const first = locs[0];
        map = Lf.map($('#pmap', stage), { zoomControl: false, attributionControl: true }).setView(first ? [first.lat, first.lng] : [30.04, 31.23], first ? 16 : 11);
        Lf.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', { maxZoom: 20, subdomains: 'abcd', attribution: '© OpenStreetMap contributors © CARTO', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(map);
        for (const l of locs) Lf.circle([l.lat, l.lng], { radius: l.radius_m, color: '#0a95ff', fillOpacity: 0.12, weight: 2 }).addTo(map).bindTooltip(l.name);
        let me = null, acc = null;
        setTimeout(() => map?.invalidateSize(), 250);
        draw = (p, target) => {
          const ll = [p.lat, p.lng];
          if (!me) { me = Lf.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#8e44ad', fillOpacity: 1 }).addTo(map); acc = Lf.circle(ll, { radius: p.accuracy, color: '#8e44ad', weight: 1, fillOpacity: 0.08 }).addTo(map); }
          else { me.setLatLng(ll); acc.setLatLng(ll).setRadius(p.accuracy); }
          if (target) map.fitBounds(Lf.latLngBounds([ll, [target.lat, target.lng]]).pad(0.6), { maxZoom: 17 });
          else map.setView(ll, 16);
        };
      } catch { /* map is optional; the flow works without tiles */ }

      const maxAcc = 100;
      const onPos = (pos) => {
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
        if (!best || p.accuracy <= best.accuracy || Date.now() - best.t > 8000) best = { ...p, t: Date.now() };
        const near = nearest(best);
        try { draw?.(best, near?.loc); } catch { /* ignore */ }
        const inside = !near || near.inside;
        const good = best.accuracy <= maxAcc;
        mount($('#geo', stage), html`<div class="geo-grid">
            <div><small>${t('Accuracy')}</small><b class="${good ? 'okc' : 'warnc'}">±${Math.round(best.accuracy)} m</b></div>
            ${near ? html`<div><small>${t('Distance')}</small><b>${near.d} m</b></div>` : ''}
          </div>
          <div class="geo-verdict ${shift.remote || isVisit ? 'info' : inside ? 'ok' : 'bad'}">${icon(isVisit ? 'pin' : shift.remote ? 'wifi' : inside ? 'check' : 'pin', 18)}
            ${isVisit ? t('Your location will be recorded with the check-in') : shift.remote ? t('Remote — location recorded only') : inside ? t('Inside the work area') : t('Outside the work area')}${near && !shift.remote ? html` · ${near.loc.name}` : ''}</div>
          ${!good ? html`<div class="tiny muted">${t('Waiting for better GPS accuracy…')}</div>` : ''}`);
        $('#next', stage).disabled = !good;
      };
      const onErr = (err) => {
        mount($('#geo', stage), html`<div class="geo-verdict bad">${icon('pin', 18)} ${err.code === 1 ? t('Location permission is required') : err.message}</div>
          <button class="btn ghost block mt" id="retry">${t('Retry')}</button>`);
        $('#retry', stage).onclick = () => { navigator.geolocation.clearWatch(watchId); stepLocation(); };
      };
      watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
      $('#next', stage).onclick = () => {
        navigator.geolocation.clearWatch(watchId); watchId = null;
        map?.remove(); map = null;
        requireSelfie ? stepSelfie() : submit();
      };
    }

    // ---------- Step 2: selfie (live camera only) ----------
    async function stepSelfie() {
      mount(stage, html`<div class="tiny muted mb">${t('Step {n} of {m}', { n: 2, m: steps })} · ${t('Selfie')}</div>
        <div class="cam"><video id="vid" playsinline autoplay muted></video><div class="oval"></div><canvas id="cv" class="hidden"></canvas><img id="shot" class="hidden" alt=""></div>
        <p class="tiny muted center">${t('Position your face inside the frame')} · ${t('Use a real camera — uploads are not allowed for security.')}</p>
        <div class="row gap"><button class="btn ghost grow hidden" id="retake">${icon('refresh', 18)} ${t('Retake')}</button>
          <button class="btn primary grow lg" id="snap">${icon('camera', 22)} ${t('Capture')}</button>
          <button class="btn primary grow lg hidden" id="send">${icon('check', 22)} ${t('Submit')}</button></div>`);
      const vid = $('#vid', stage);
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 1280 } }, audio: false });
        vid.srcObject = stream; await vid.play().catch(() => {});
      } catch {
        mount(stage, html`<div class="geo-verdict bad">${icon('camera', 18)} ${t('Camera permission is required')}</div><button class="btn ghost block mt" id="retry">${t('Retry')}</button>`);
        $('#retry', stage).onclick = stepSelfie; return;
      }
      const snap = $('#snap', stage), retake = $('#retake', stage), send = $('#send', stage), shot = $('#shot', stage);
      snap.onclick = () => {
        if (!vid.videoWidth) return;
        const cv = $('#cv', stage);
        const scale = Math.min(1, 720 / Math.max(vid.videoWidth, vid.videoHeight));
        cv.width = Math.round(vid.videoWidth * scale); cv.height = Math.round(vid.videoHeight * scale);
        const ctx = cv.getContext('2d');
        ctx.translate(cv.width, 0); ctx.scale(-1, 1); // mirror like the preview
        ctx.drawImage(vid, 0, 0, cv.width, cv.height);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(0, cv.height - 26, cv.width, 26);
        ctx.fillStyle = '#fff'; ctx.font = '13px sans-serif';
        ctx.fillText(`${new Date().toLocaleString()} · ±${Math.round(best.accuracy)}m`, 8, cv.height - 9);
        selfie = cv.toDataURL('image/jpeg', 0.82);
        shot.src = selfie; shot.classList.remove('hidden'); vid.classList.add('hidden');
        snap.classList.add('hidden'); retake.classList.remove('hidden'); send.classList.remove('hidden');
      };
      retake.onclick = () => { selfie = null; shot.classList.add('hidden'); vid.classList.remove('hidden'); snap.classList.remove('hidden'); retake.classList.add('hidden'); send.classList.add('hidden'); };
      send.onclick = submit;
    }

    async function submit() {
      const btn = $('#send', stage) || $('#next', stage);
      btn?.classList.add('is-busy');
      try {
        const { nonce } = await api('/attendance/challenge', { method: 'POST', body: { purpose: kind } });
        const r = await api(isVisit ? '/attendance/visit' : kind === 'in' ? '/attendance/check-in' : '/attendance/check-out', {
          method: 'POST',
          body: { schedule_id: shift.schedule_id, nonce, device_id: deviceId(), lat: best.lat, lng: best.lng, accuracy: best.accuracy, selfie: selfie || undefined, ...extra },
        });
        stream?.getTracks().forEach(tr => tr.stop());
        result = true;
        const a = r.attendance || {};
        mount(stage, html`<div class="success"><div class="success-ic">${icon('check', 46)}</div>
          <h3>${doneMsg}</h3>
          <p class="muted">${fmtTime(isVisit ? r.visit.at : kind === 'in' ? a.check_in_at : a.check_out_at)}${a.late_minutes && kind === 'in' ? ` · ${t('Late {m} min', { m: a.late_minutes })}` : ''}</p>
          <button class="btn primary block lg" data-close>${t('Close')}</button></div>`);
      } catch (err) {
        btn?.classList.remove('is-busy');
        toast(err.message, 'error', 6000);
        if (['challenge_invalid', 'low_accuracy', 'outside_geofence'].includes(err.code)) { stream?.getTracks().forEach(tr => tr.stop()); stepLocation(); }
      }
    }

    stepLocation();
  });
}
