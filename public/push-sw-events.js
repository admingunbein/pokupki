/* Imported by the PWA's existing service worker via: importScripts('./push-sw-events.js'); */
self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (_) { /* no payload */ }
  const title = String(payload.title || 'Список покупок').slice(0, 100);
  const body = String(payload.body || 'Список обновился').slice(0, 240);
  const tag = typeof payload.id === 'string' ? 'shopping-' + payload.id : undefined;
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag,
    renotify: false,
    icon: new URL('icon-192.png', self.registration.scope).href,
    badge: new URL('icon-192.png', self.registration.scope).href,
    data: { target: self.registration.scope },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = self.registration.scope; // Always same-origin, no untrusted URL from payload.
  event.waitUntil((async () => {
    const clientsList = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clientsList) {
      if (client.url.startsWith(target)) {
        if ('focus' in client) await client.focus();
        if ('navigate' in client) await client.navigate(target);
        return;
      }
    }
    if (clients.openWindow) return clients.openWindow(target);
  })());
});
