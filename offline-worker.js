const page = new URL('index.html', self.registration.scope).href;
const scripts=['cloud-config.js','cloud-sync.js'].map(path=>new URL(path,self.registration.scope).href);
const cacheName = 'deca-practice-shell-v2';
self.addEventListener('install', event => event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([page,...scripts])).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
 const url=event.request.url.split('?')[0];
 const key=scripts.includes(url)?url:(event.request.mode==='navigate'&&[page,self.registration.scope].includes(url)?page:null);
 if(!key)return;
 event.respondWith((async () => {
  const cache = await caches.open(cacheName);
  try {
   const response = await fetch(event.request);
   if (response.ok) await cache.put(key, response.clone());
   return response;
  } catch { return await cache.match(key) || Response.error(); }
 })());
});