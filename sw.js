/* Lightbox service worker: offline cache + Android share target. */
const VERSION = 'lightbox-v5';
const SHELL = ['./', './index.html', './style.css', './app.js', './manifest.webmanifest',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache so a new version never caches old files
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== 'lightbox-share') await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // Share target: stash the shared image (or link), then open the app.
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const fd = await e.request.formData();
      const file = fd.get('image');
      const c = await caches.open('lightbox-share');
      if (file && file.size) {
        await c.put('shared-image', new Response(file, { headers: { 'content-type': file.type || 'image/*' } }));
      } else {
        const m = `${fd.get('url') || ''} ${fd.get('text') || ''}`.match(/https?:\/\/\S+/);
        if (m) await c.put('shared-url', new Response(m[0]));
      }
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }

  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Network first, so updates show up straight away; the cache is the offline fallback
  // (also used when the network is too slow to answer within 3 s).
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const net = fetch(new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }))
      .then((r) => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    net.catch(() => {});
    const cached = () => cache.match(e.request, { ignoreSearch: true });
    const slow = new Promise((res) => setTimeout(res, 3000)).then(cached);
    try {
      const r = await Promise.race([net, slow.then((c) => c || net)]);
      if (r) return r;
    } catch { /* offline */ }
    return (await cached()) || new Response('Offline', { status: 503 });
  })());
});
