// Keeps a copy of the app on the phone so it opens on a weak signal.
// Always tries the network first, so updates arrive straight away. Scores are never cached.
const CACHE = "pushups-12";
const FILES = ["./", "index.html", "style.css", "app.js", "lang.js", "scene.js", "config.js", "manifest.webmanifest", "fonts/kanit-latin-400-normal.woff2", "fonts/kanit-latin-ext-400-normal.woff2", "fonts/kanit-latin-600-normal.woff2", "fonts/kanit-latin-ext-600-normal.woff2", "fonts/kanit-latin-700-normal.woff2", "fonts/kanit-latin-ext-700-normal.woff2", "fonts/kanit-latin-800-italic.woff2", "fonts/kanit-latin-ext-800-italic.woff2", "icons/icon-192.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("pushups-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request.url, { cache: "no-cache" }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || Response.error())));
});
