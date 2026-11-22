// Lasteast Cut — offline cache for the installed web app
const CACHE = 'lasteast-cut-v1';
const CORE = ['app.html', 'index.html', 'css/style.css', 'js/main.js', 'js/core.js', 'js/gl.js', 'js/engine.js', 'js/media.js', 'js/text.js', 'js/color.js', 'js/audio.js', 'js/ops.js', 'js/timeline.js', 'js/inspector.js', 'js/library.js', 'js/viewer.js', 'js/export.js', 'js/ai.js', 'js/icons.js', 'lib/mediabunny.min.mjs', 'img/logo.png', 'img/logo64.png', 'img/logo512.png', 'manifest.webmanifest'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return;
  const sameOrigin = u.origin === location.origin, fonts = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (!sameOrigin && !fonts) return;
  const isPage = e.request.mode === 'navigate' || /\.(html|js|css|mjs)$/.test(u.pathname);
  // pages & code: network first (fresh updates), fall back to cache offline; everything else: cache first
  e.respondWith((isPage
    ? fetch(e.request).then((r) => { if (r.ok) caches.open(CACHE).then((c) => c.put(e.request, r.clone())); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }))
    : caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { if (r.ok) { const cl = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cl)); } return r; }))));
});
