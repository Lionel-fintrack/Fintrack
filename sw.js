/* FinTrack - service worker v6
   - Installation tolérante : seuls index.html et le manifeste sont obligatoires.
   - Les icônes et le SDK local sont préchargés "au mieux" (une ressource manquante ne casse plus l'installation).
   - Navigation : réseau d'abord (4 s max), puis cache. Jamais de réponse d'erreur mise en cache.
   - Ressources locales : cache + mise à jour en arrière-plan.
   - Les appels Supabase ne sont jamais interceptés (droits d'écriture vérifiés par le serveur). */
const V = "fintrack-v10";
const REQUIRED = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "assets/app.css",
  "assets/app.js",
  "assets/cloud.js",
  "assets/i18n.js",
  "assets/lifecycle.js"
];
const OPTIONAL = [
  "icon-192.png", "icon-512.png", "icon-maskable-512.png",
  "apple-touch-icon.png", "favicon.png",
  "supabase-2.45.4.min.js"
];

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    await c.addAll(REQUIRED);
    await Promise.all(OPTIONAL.map(u => c.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const ks = await caches.keys();
    await Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", e => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});

const put = (key, res) => {
  if (res && res.ok) {
    const copy = res.clone();
    caches.open(V).then(c => c.put(key, copy)).catch(() => {});
  }
  return res;
};

const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms));

self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.origin !== self.location.origin) return; // Supabase, CDN : réseau direct

  if (r.mode === "navigate") {
    e.respondWith(
      Promise.race([fetch(r), timeout(4000)])
        .then(res => put("index.html", res).ok ? res : caches.match("index.html").then(h => h || res))
        .catch(() => caches.match("index.html").then(h => h || caches.match("./")))
    );
    return;
  }

  e.respondWith(
    caches.match(r).then(hit => {
      const net = fetch(r).then(res => put(r, res)).catch(() => hit);
      return hit || net;
    })
  );
});

/* Notifications : clic -> ouvre/focalise FinTrack */
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "./";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow(target);
    })
  );
});

/* Web Push (utilisé seulement si un serveur d'envoi est ajouté plus tard) */
self.addEventListener("push", event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { title: "FinTrack", body: event.data ? event.data.text() : "" }; }
  const silent = d.silent === true;
  const vibrate = silent || d.vibrate === false
    ? []
    : (Array.isArray(d.vibrate) ? d.vibrate : [180, 90, 180]);
  event.waitUntil(self.registration.showNotification(d.title || "FinTrack", {
    body: d.body || "",
    icon: d.icon || "icon-192.png",
    tag: d.tag || undefined,
    silent,
    vibrate,
    renotify: d.renotify === true,
    data: { url: d.url || "./" }
  }));
});
