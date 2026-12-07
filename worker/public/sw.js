/* Quanty service worker: network-first app shell. Never caches API (incl. /api/admin), media, /admin or the preview sandbox. */
'use strict';
const CACHE = 'quanty-__BUILD__';
const SHELL = ['/', '/boot.js', '/app.css', '/app.js', '/md.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // Also drops pre-rebrand quanti-* caches.
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('quanty-') || k.startsWith('quanti-')) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (p.startsWith('/api/') || p.startsWith('/media/') || p.startsWith('/s/') || p === '/sandbox' || p === '/health' || p === '/sw.js') return;
  // Admin page and its assets: always straight to the network, never cached or answered with the app shell.
  if (p === '/admin' || p.startsWith('/admin/') || p.startsWith('/admin.')) return;

  const isNav = req.mode === 'navigate';
  const key = isNav ? '/' : SHELL.includes(p) ? p : null;
  if (!key) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (!isNav || p === '/' || p.startsWith('/c/'))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(key).then((r) => r || Response.error())),
  );
});
