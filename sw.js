const CACHE = "quickdrop-shell-v10";
const LIBS = [
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0",
  "https://cdn.jsdelivr.net/npm/tus-js-client@4.3.1/lib.es5/browser/index.min.js",
  "https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js"
];
const CORE = ["./", "./index.html", "./share.html", "./email-confirm.html", "./manifest.webmanifest", "./icon.svg"];
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(CORE);
    await Promise.allSettled(LIBS.map(url => cache.add(url)));
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    if (LIBS.some(lib => url.href.startsWith(lib))) {
      event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
    }
    return;
  }
  if (url.pathname.includes("/functions/") || url.pathname.includes("/rest/") || url.pathname.includes("/storage/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) caches.open(CACHE).then(cache => cache.put("./index.html", response.clone()));
      return response;
    }).catch(() => caches.match("./index.html")));
    return;
  }
  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => {
    if (response.ok) caches.open(CACHE).then(cache => cache.put(request, response.clone()));
    return response;
  })));
});