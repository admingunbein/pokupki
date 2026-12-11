importScripts('./push-sw-events.js');
// Only cache this PWA's public shell. Never cache Auth, REST or Realtime data.
const PREFIX = `pokupki:${self.registration.scope}:`;
const CACHE = PREFIX + 'v2'; // BUILD replaces with versioned cache key
const SHELL = ['./', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png' /* BUILD_ASSETS */];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
  // No skipWaiting: keep a running session on a consistent shell until closed.
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url), scope = new URL(self.registration.scope);
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  // Network-first HTML, cache-first immutable Vite assets. No unrelated same-origin resources.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) { const cache = await caches.open(CACHE); await cache.put('./', response.clone()); }
        return response;
      } catch { return (await caches.match(new URL('./', self.registration.scope))) || Response.error(); }
    })());
  } else if (url.pathname.startsWith(scope.pathname + 'assets/') || SHELL.some(path => new URL(path, scope).pathname === url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request); if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) { const cache = await caches.open(CACHE); await cache.put(request, response.clone()); }
      return response;
    })());
  }
});
