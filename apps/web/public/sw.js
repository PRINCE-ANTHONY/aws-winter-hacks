// Vite injects a content version and a closed set of public shell URLs at build time.
const { version, paths } = self.__SHELL_MANIFEST__;
const prefix = 'winterwise-shell-';
const cacheName = prefix + version;

self.addEventListener('install', (event) => {
  // addAll is atomic. A failed download leaves the current worker and its shell intact.
  const requests = paths.map(
    (path) =>
      new Request(new URL(path, self.location.origin), {
        credentials: 'omit',
        cache: 'reload',
        redirect: 'error',
      }),
  );
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(requests)));
});

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data;
      try {
        data = event.data?.json();
      } catch {
        return;
      }
      if (!data || typeof data.alertId !== 'string' || !data.alertId) return;
      const windows = await self.clients.matchAll({ type: 'window' });
      const visible = windows.filter((w) => w.visibilityState === 'visible');
      if (visible.length) {
        for (const tab of visible) tab.postMessage({ type: 'winterwise-alert', alertId: data.alertId });
      } else {
        await self.registration.showNotification('WinterWise', {
          tag: data.alertId,
          body: 'A journey update is available.',
        });
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/#/fogmode'));
});

// Wait for old tabs to close naturally so they keep their matching JS and CSS.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const stale = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== cacheName);
      await Promise.all(stale.map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search) return;
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!paths.includes(path)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      return (await cache.match(path)) ?? fetch(request);
    })(),
  );
});
