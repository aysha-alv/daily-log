// Minimal offline app-shell cache. Everything the app needs (including the
// Dexie library) is served from this same origin, so once it's cached the
// core app works with no network at all. The one exception is the optional
// wearable sync, which talks directly to Google's servers when you use it.
const CACHE_NAME = "daily-log-v15";
const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // cache.addAll() fetches with default HTTP-cache semantics, which can
      // silently pull a stale copy of a file out of the browser's disk cache
      // instead of the network — so a version bump here doesn't guarantee
      // the new cache actually holds the new files. { cache: "reload" }
      // forces every install fetch to bypass HTTP cache and go to the
      // network, so each new CACHE_NAME really does start from fresh files.
      Promise.all(
        APP_SHELL.map((url) =>
          fetch(url, { cache: "reload" }).then((res) => cache.put(url, res))
        )
      )
    )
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
