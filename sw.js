// Ouvre la page tout de suite, même hors ligne, et la met à jour en arrière-plan.
const CACHE = 'accueil';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = new URL('./', self.registration.scope).href;
    const fresh = fetch(event.request).then(async (response) => {
      if (response.ok) await cache.put(key, response.clone());
      return response;
    });
    const saved = await cache.match(key);
    if (!saved) return fresh;
    event.waitUntil(fresh.catch(() => {}));
    return saved;
  })());
});
