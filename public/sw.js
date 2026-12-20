const CACHE = "restora-shell-v9";
const SHELL = ["/", "/manifest.json", "/icon.svg"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(["/manifest.json", "/icon.svg"]);
    const home = await fetch("/", { cache: "reload" });
    if (!home.ok) throw new Error("Restora app shell could not be cached.");
    await cache.put("/", home.clone());
    const html = await home.text();
    const found = new Set();
    const assetPattern = new RegExp(`(?:src|href)=["']([^"']*/_next/static/[^"']+)["']`, "g");
    for (const match of html.matchAll(assetPattern)) found.add(new URL(match[1], self.location.origin).href);
    await Promise.allSettled([...found].map(async url => {
      const response = await fetch(url);
      if (response.ok) await cache.put(url, response);
    }));
  })());
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(key => key.startsWith("restora-shell-") && key !== CACHE).map(key => caches.delete(key)))
  ));
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE);
          await cache.put("/", response.clone());
        }
        return response;
      } catch {
        return (await caches.match(request)) || (await caches.match("/"));
      }
    })());
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || SHELL.includes(url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    })());
  }
});


function openRestoraOfflineDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("restora-pos-device", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("workspace")) db.createObjectStore("workspace", { keyPath: "id" });
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Offline database unavailable"));
  });
}

async function readRestoraOfflineQueue(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("queue", "readonly");
    const request = tx.objectStore("queue").getAll();
    request.onsuccess = () => resolve((request.result || []).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)));
    request.onerror = () => reject(request.error || new Error("Could not read offline queue"));
  });
}

async function removeRestoraOfflineQueueItem(db, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("queue", "readwrite");
    tx.objectStore("queue").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Could not update offline queue"));
    tx.onabort = () => reject(tx.error || new Error("Offline queue update aborted"));
  });
}

async function syncRestoraOfflineQueue() {
  const db = await openRestoraOfflineDb();
  try {
    const pending = await readRestoraOfflineQueue(db);
    for (const operation of pending) {
      const response = await fetch("/api/offline-sync", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation })
      });
      if (!response.ok) throw new Error("Offline transaction sync needs attention");
      await removeRestoraOfflineQueueItem(db, operation.id);
    }
  } finally {
    db.close();
  }
}

self.addEventListener("sync", event => {
  if (event.tag === "restora-offline-sync") event.waitUntil(syncRestoraOfflineQueue());
});
