const name = 'krikbuzz-v7';
const shell = ['/', '/inter.woff2', '/matches.js', '/broadcast.js', '/icons.js', '/live-sound.js', '/match-links.js', '/share.js', '/network.js', '/deployment.js', '/fan.js', '/matches.css', '/style.css', '/icon.svg', '/manifest.json'];
self.addEventListener('install', event => event.waitUntil(caches.open(name).then(cache => cache.addAll(shell)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('krikbuzz-') && key !== name).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  const score = url.pathname === '/api/matches/demo/snapshot' || url.pathname === '/api/cricket' || /^\/api\/cricket\/espn-[\d-]+(?:\/scorecard)?$/.test(url.pathname);
  if (!shell.includes(url.pathname) && !score && event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).then(async response => {
    if (response.ok) await (await caches.open(name)).put(event.request, response.clone());
    return response;
  }).catch(async () => {
    const cached = await caches.match(event.request) ?? (event.request.mode === 'navigate' ? await caches.match('/') : null);
    if (!cached) return Response.error();
    if (!score) return cached;
    const headers = new Headers(cached.headers);
    headers.set('x-krikbuzz-offline', '1');
    return new Response(cached.body, { headers });
  }));
});
self.addEventListener('push', event => {
  const data = event.data?.json();
  if (data?.title) event.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: '/icon.svg', tag: data.tag, data: { match: data.match } }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const match = event.notification.data?.match;
  event.waitUntil(self.clients.openWindow(match ? '/?match=' + encodeURIComponent(match) : '/'));
});
