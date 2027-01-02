// Keeps a copy of the app on the phone so it opens on a weak signal.
// Tries the network first, so updates arrive straight away. Scores are never cached.
const CACHE = "pushups-76";
const FILES = ["./", "index.html", "style.css", "app.js", "lang.js", "scene.js", "config.js", "manifest.webmanifest", "fonts/kanit-latin-400-normal.woff2", "fonts/kanit-latin-ext-400-normal.woff2", "fonts/kanit-latin-600-normal.woff2", "fonts/kanit-latin-ext-600-normal.woff2", "fonts/kanit-latin-700-normal.woff2", "fonts/kanit-latin-ext-700-normal.woff2", "fonts/kanit-latin-800-italic.woff2", "fonts/kanit-latin-ext-800-italic.woff2", "icons/icon-192.png", "athlete/still.webp"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("pushups-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Reminders and news from the Wall. The text arrives ready to show; see database/send-reminders.
self.addEventListener("push", e => {
  let m = {}; try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || "100 Pushups", { body: m.body || "", tag: m.tag || "today", data: m.item ? { item: m.item, comment: m.comment } : null, icon: "icons/icon-192.png", badge: "icons/badge.png" }));
});
self.addEventListener("notificationclick", e => {
  const at = e.notification.data;      // the comment it was about
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async list => {
    if (!list.length) return self.clients.openWindow(at ? `./#wall=${at.item}&${at.comment}` : "./");
    if (at) list[0].postMessage(at);
    return list[0].focus();
  }));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  const saved = () => caches.match(e.request, { ignoreSearch: true });
  const fresh = fetch(e.request.url, { cache: "no-cache" }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  });
  // A connection that hangs gets 4 seconds, then the saved copy opens instead.
  const slow = new Promise(done => setTimeout(done, 4000)).then(saved).then(r => r || fresh);
  e.respondWith(Promise.race([fresh, slow]).catch(() => saved().then(r => r || Response.error())));
});
