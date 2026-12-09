const CACHE = "remanencia-shell-v11";
const ICON_ASSETS = [
  "calendar", "map", "clock", "check", "clipboard", "cloud", "wifi", "offline", "search", "export", "plus",
  "camera", "alert", "back", "home", "list", "review", "user", "send", "spark", "building", "shield",
  "file", "sync", "checkCircle", "x", "chevron", "pin", "download", "close", "arrowUp", "tool", "route"
].map(name => `/assets/icons/${name}.png`);
const SHELL = [
  "/",
  "/index.html",
  "/styles.css?v=9",
  "/app.js?v=11",
  "/config.js",
  "/manifest.webmanifest",
  "/assets/remanencia-logo.png",
  "/assets/remanencia-logo-light.png",
  "/assets/hero-field-inspection.webp",
  "/assets/inspection-contact-sheet.webp",
  "/assets/evidence-contact-sheet.webp",
  "/assets/app-icon-192.png",
  "/assets/app-icon-512.png",
  ...ICON_ASSETS
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith("remanencia-") && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put("/index.html", copy));
        return response;
      }).catch(() => caches.match("/index.html"))
    );
    return;
  }
  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(request, copy));
      }
      return response;
    }))
  );
});
