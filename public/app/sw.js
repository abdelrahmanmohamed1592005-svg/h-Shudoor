// App-shell cache. API calls are never cached (always network) so attendance data is always live.
const CACHE = 'hudoor-shell-v10';
const SHELL = ['/app/', '/app/app.js', '/app/punch.js', '/app/i18n.js', '/app/app.css', '/shared/core.js', '/shared/errors-ar.js', '/shared/icons.js', '/shared/map.js', '/shared/base.css', '/app/icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // network-first so deployments show up immediately; cache is the offline fallback
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok && (SHELL.includes(url.pathname) || url.pathname.startsWith('/vendor/'))) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('/app/'))));
});
