// Keeps the whole app on the device. Online it checks for a newer copy first; offline it uses the saved one.
const CACHE = 'study-tracker-v6';
const FILES = ['./', 'index.html', 'style.css', 'week.css', 'manifest.webmanifest', 'js/app.js', 'js/time.js', 'js/model.js', 'js/store.js', 'js/sheets.js', 'js/edit.js', 'js/html.js', 'js/picker.js', 'js/look.js', 'js/week.js', 'js/stopwatch.js', 'js/exams.js', 'js/reschedule.js', 'js/charts.js', 'js/estimates.js', 'js/search.js', 'js/reminder.js', 'js/config.js',
  'vendor/xlsx.full.min.js', 'vendor/firebase-app.js', 'vendor/firebase-auth.js', 'vendor/firebase-firestore.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('study-tracker-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE), saved = await c.match(e.request, { ignoreSearch: true });
    if (saved && u.pathname.includes('/vendor/')) return saved; // libraries never change without a new cache name
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!saved) return net;
    net.catch(() => {});
    return Promise.race([net.then(r => (r.ok ? r : saved)), new Promise(ok => setTimeout(ok, 2500, saved))]).catch(() => saved);
  })());
});
