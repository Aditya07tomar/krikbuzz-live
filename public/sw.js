const name = 'krikbuzz-v1';
const shell = ['/', '/app.js', '/style.css', '/icon.svg', '/manifest.json'];
self.addEventListener('install', event => event.waitUntil(caches.open(name).then(cache => cache.addAll(shell)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('krikbuzz-') && key !== name).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  if (!shell.includes(url.pathname) && url.pathname !== '/api/matches/demo/snapshot' && event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).then(async response => {
    if (response.ok) await (await caches.open(name)).put(event.request, response.clone());
    return response;
  }).catch(async () => {
    const cached = await caches.match(event.request) ?? (event.request.mode === 'navigate' ? await caches.match('/') : null);
    if (!cached) return Response.error();
    if (url.pathname !== '/api/matches/demo/snapshot') return cached;
    const headers = new Headers(cached.headers);
    headers.set('x-krikbuzz-offline', '1');
    return new Response(cached.body, { headers });
  }));
});
self.addEventListener('push', event => {
  const data = event.data?.json();
  if (data?.title) event.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: '/icon.svg', tag: data.tag }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/'));
});
