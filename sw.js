'use strict';
// Lets the installed app open without a connection and always prefers the newest version online.
// App files: network first, saved copy when offline. Live data (Linear, weather, the TFR copy) is never cached here.
const CACHE = 'foh-3.8.0';
const SHELL = ["./","index.html","app.js","bridge.js","air.js","native-web.js","manifest.webmanifest","icons/icon-192.png","icons/apple-touch-icon.png","fonts/fonts.css","fonts/geist-latin-ext-wght-normal.woff2","fonts/geist-latin-wght-normal.woff2"];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/\/data\//.test(url.pathname) || /version\.json$/.test(url.pathname)) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? 'index.html' : req, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req.mode === 'navigate' ? 'index.html' : req, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
