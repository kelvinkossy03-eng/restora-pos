const VERSION = "v3";
const SHELL_CACHE = "restora-shell-" + VERSION;
const ASSET_CACHE = "restora-assets-" + VERSION;
const SHELL = ["/", "/manifest.json", "/icon.svg", "/offline.html"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => Promise.all(SHELL.map(url => cache.add(url).catch(() => {}))))
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== SHELL_CACHE && k !== ASSET_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const isAsset = url =>
  url.pathname.startsWith("/_next/static/") || /\.(?:js|css|woff2?|svg|png|jpg|jpeg|webp|ico)$/.test(url.pathname);

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // Page loads: network first, fall back to the cached app shell, then the offline page.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then(cache => cache.put("/", copy));
          }
          return response;
        })
        .catch(async () => (await caches.match("/")) || (await caches.match("/offline.html")) || Response.error())
    );
    return;
  }

  // Static assets (hashed JS/CSS/fonts/images): cache first, refresh in the background.
  if (isAsset(url) || SHELL.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then(hit => {
        const network = fetch(request)
          .then(response => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(ASSET_CACHE).then(cache => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => hit || Response.error());
        return hit || network;
      })
    );
  }
});

// The page tells us which files it already loaded (they arrived before this worker took control),
// so the installed app has everything it needs to start with no connection.
self.addEventListener("message", event => {
  if (!event.data || event.data.type !== "CACHE_URLS") return;
  const urls = (event.data.urls || []).filter(u => { try { return new URL(u, self.location.origin).origin === self.location.origin; } catch { return false; } });
  event.waitUntil(
    caches.open(ASSET_CACHE).then(cache => Promise.all(urls.map(u => cache.match(u).then(hit => hit || cache.add(u).catch(() => {})))))
  );
});
