const cache = 'shell-3';
const icons = ['/mark.svg', '/icon-192.png', '/icon-512.png', '/maskable.png', '/apple-touch-icon.png'];
self.addEventListener('activate', (event) => event.waitUntil(
  Promise.all([caches.delete('shell-1'), caches.delete('shell-2'), self.clients.claim()])
));
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const c = await caches.open(cache);
      const page = await fetch('/');
      const paths = [...(await page.clone().text()).matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map(
        (m) => m[1],
      );
      await c.addAll([...paths, ...icons, '/manifest.webmanifest']);
      await c.put('/', page);
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener('fetch', (event) => {
  const r = event.request,
    u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (r.mode === 'navigate') event.respondWith(fetch(r).catch(() => caches.match('/')));
  else if (u.pathname.startsWith('/assets/') || icons.includes(u.pathname))
    event.respondWith(caches.match(r).then((x) => x || fetch(r)));
});
