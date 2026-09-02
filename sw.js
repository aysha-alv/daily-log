// Minimal offline app-shell cache. Everything the app needs (including the
// Dexie library) is served from this same origin, so once it's cached the
// core app works with no network at all. The one exception is the optional
// wearable sync, which talks directly to Google's servers when you use it.
const CACHE_NAME = "daily-log-v11";
const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

// Cache-first for the app shell; network falls back to cache for everything
// else same-origin. Requests to Google (OAuth + the Health API sync) are
// cross-origin GETs/POSTs that simply won't be in this cache, so they pass
// straight through to the network untouched.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).catch(() => cached);
    })
  );
});
