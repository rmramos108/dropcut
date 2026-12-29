// Lets an installed copy open without a connection. Fetches fresh files first and falls back to the saved ones.
const CACHE = 'dropcut-1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'icon.svg', 'icon-512.png', 'manifest.json', 'vendor/mediabunny.js', 'vendor/aac-encoder.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('dropcut-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
