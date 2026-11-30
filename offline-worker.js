const page = new URL('index.html', self.registration.scope).href;
const cacheName = 'deca-practice-shell-v1';
self.addEventListener('install', event => event.waitUntil(caches.open(cacheName).then(cache => cache.add(page)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
 if (event.request.mode !== 'navigate' || ![page,self.registration.scope].includes(event.request.url.split('?')[0])) return;
 event.respondWith((async () => {
  const cache = await caches.open(cacheName);
  try {
   const response = await fetch(event.request);
   if (response.ok) await cache.put(page, response.clone());
   return response;
  } catch { return await cache.match(page) || Response.error(); }
 })());
});