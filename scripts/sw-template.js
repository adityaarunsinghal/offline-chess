const assets = /* ASSETS */ [];
const cachePrefix = 'pocket-chess-static:';
const cacheName = cachePrefix + '__REVISION__';
const paths = new Set(assets.map(asset => asset.url));

self.addEventListener('install', event => {
  // addAll commits only if the complete, matching release can be read.
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(asset =>
    new Request(asset.url, { integrity: asset.integrity, cache: 'reload', credentials: 'same-origin' })
  ))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const asset = request.mode === 'navigate' && url.pathname === '/' ? '/index.html' : url.pathname;
  if (!paths.has(asset)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(asset) || fetch(request);
  })());
});
