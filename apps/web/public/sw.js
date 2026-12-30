// Veriga service worker: makes the app installable and keeps the shell
// usable on weak market connections. Static assets are cached; pages try the
// network first and fall back to the last good copy. API calls are never
// cached, so balances and sales are always live.
const VERSION = "veriga-v2";
const SHELL = ["/sell", "/dashboard", "/me/receipts", "/brand/veriga-mark.webp", "/brand/icon-192.png"];

// Only good answers are kept. A saved error page would come back every time.
const keep = (req, res) => {
  if (!res.ok) return;
  const copy = res.clone();
  caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => undefined);
};

// A file lost on a weak network breaks the page, so ask again before giving up.
const fetchFile = (req, tries = 2) =>
  fetch(req).catch((e) => {
    if (!tries) throw e;
    return new Promise((r) => setTimeout(r, 600)).then(() => fetchFile(req, tries - 1));
  });

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/brand/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetchFile(req).then((res) => {
            keep(req, res);
            return res;
          })
      )
    );
    return;
  }

  if (req.mode === "navigate") {
    const fresh = fetch(req).then((res) => {
      keep(req, res);
      return res;
    });
    // On a weak connection, the last good copy opens after 2.5 seconds instead
    // of a blank screen. The fresh one is still saved for next time.
    const slow = new Promise((resolve) => setTimeout(resolve, 2500)).then(() => caches.match(req)).then((hit) => hit || fresh);
    event.waitUntil(fresh.catch(() => undefined));
    event.respondWith(Promise.race([fresh, slow]).catch(() => caches.match(req).then((hit) => hit || caches.match("/sell"))));
  }
});

// Sale alerts: the shop owner hears about each confirmed sale, even away from
// the shop. The message comes from Veriga's API (see apps/indexer/src/growth/push.ts).
self.addEventListener("push", (event) => {
  let msg = { title: "Veriga", body: "Something new in your shop.", url: "/dashboard/today" };
  try {
    msg = { ...msg, ...event.data.json() };
  } catch (_) {
    // keep the default text
  }
  event.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      icon: "/brand/icon-192.png",
      badge: "/brand/icon-192.png",
      tag: msg.tag,
      data: { url: msg.url || "/dashboard/today" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/dashboard/today";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if ("focus" in w) {
          w.navigate(target);
          return w.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
