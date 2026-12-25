/* Sunshine — service worker for offline installability.
   Cache-first for app shell; network falls back to cache for everything else. */
const CACHE_NAME = 'sunshine-v1';
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './config.js',
  './css/style.css',
  './js/db.js',
  './js/catalog.js',
  './js/dropbox.js',
  './js/sync.js',
  './js/app.js',
  './data/catalog.json',
  './data/companions.json',
  './data/harvests-seed.json',
  './assets/icon.jpg',
  './assets/icon-192.png',
  './assets/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never cache Dropbox API calls or OAuth redirects.
  if (url.hostname.includes('dropbox')) return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request).then(cached => {
      const fetchPromise = fetch(event.request).then(res => {
        if (res && res.status === 200 && url.origin === location.origin) {
          const resClone = res.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, resClone));
        }
        return res;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
