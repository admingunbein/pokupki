importScripts('./push-sw-events.js');
// One precached version of the page and its exact fingerprinted JS/CSS files.
// Do not cache Auth, REST, Realtime or other Supabase traffic here.
const PREFIX = `pokupki:${self.registration.scope}:`;
const CACHE = PREFIX + 'v2'; // BUILD replaces with a fingerprinted version
const SHELL = ['./', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png' /* BUILD_ASSETS */];
const HOME = new URL('./', self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // JS/CSS and HTML are required together. An optional icon/manifest failure
    // must not prevent the entire offline app from installing.
    const essential = SHELL.filter(path => path === './' || path.startsWith('./assets/'));
    await cache.addAll(essential);
    const extras = SHELL.filter(path => !essential.includes(path));
    await Promise.allSettled(extras.map(path => cache.add(path)));
    // An updated PWA must not stay waiting indefinitely behind the old worker.
    // The full new shell is already cached before this worker can activate.
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // Keep the preceding shell as a fallback for old open tabs and offline
    // recovery. Trim any older versions after the new one is fully installed.
    const previous = (await caches.keys()).filter(key => key.startsWith(PREFIX) && key !== CACHE);
    for (const key of previous.slice(0, -1)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      // Cache FIRST. Launching the installed app must not wait on a network
      // request, a DNS timeout, or Safari's online/offline detection.
      const cache = await caches.open(CACHE);
      const cached = await cache.match(HOME) || await caches.match(HOME);
      if (cached) return cached;
      try { return await fetch(request); }
      catch { return new Response('Приложение ещё не сохранено для офлайн-работы. Откройте его один раз с интернетом.',
        { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
    })());
    return;
  }

  // Vite bundle files are immutable by URL. The active cache is checked first
  // so an older version's asset cannot hide this release's asset.
  const isAsset = url.pathname.startsWith(scope.pathname + 'assets/');
  const isShellResource = SHELL.some(path => new URL(path, scope).pathname === url.pathname);
  if (!isAsset && !isShellResource) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request) || await caches.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch { return Response.error(); }
  })());
});
