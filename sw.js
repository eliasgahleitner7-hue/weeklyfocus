'use strict';

// Bei geänderter Dateiliste die Nummer erhöhen.
const CACHE = 'wochenfokus-v1';
const DATEIEN = ['./', 'style.css', 'app.js', 'plan.json', 'manifest.json', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(DATEIEN.map(d => new Request(d, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(namen => Promise.all(namen.filter(n => n.startsWith('wochenfokus-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

// Erst Netz (max. 3 s), sonst Cache. GitHub-Daten laufen nie hierüber.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const netz = fetch(e.request).then(antwort => {
    if (!antwort.ok) throw new Error(String(antwort.status));
    const kopie = antwort.clone();
    const ablegen = caches.open(CACHE).then(c => c.put(url.origin + url.pathname, kopie)).catch(() => {});
    e.waitUntil(ablegen);
    return antwort;
  });
  const gespeichert = () => caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true }));
  const zeit = new Promise(ok => setTimeout(ok, 3000)).then(gespeichert);
  // Bei langsamem Netz gewinnt der Cache, ohne Cache-Treffer wird weiter gewartet.
  e.respondWith(Promise.race([netz, zeit.then(a => a || netz)])
    .catch(async () => (await gespeichert()) || fetch(e.request)));
});
