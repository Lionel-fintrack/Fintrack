/* FinTrack Pro - service worker v31
   - Installation tolérante : seuls index.html et le manifeste sont obligatoires.
   - Les icônes, le SDK local et les modules optionnels sont préchargés "au mieux".
   - Souche audio persistante (AUDIO_CACHE = fintrack-audio-v1) conservée lors des mises à jour
     et servie cache-first pour que les sons fonctionnent toujours avec ou sans connexion.
   - Navigation : réseau d'abord (4 s max), puis cache. Jamais de réponse d'erreur mise en cache.
   - Notifications Web Push : déduplication par eventId (Cache API, TTL 24 h) et coordination
     avec les onglets ouverts pour éviter tout doublon.
   - Les appels Supabase ne sont jamais interceptés (droits d'écriture vérifiés par le serveur). */
const V = "fintrack-v45-3";
const AUDIO_CACHE = "fintrack-audio-v1";
const DEDUP_CACHE = "ft-notif-dedup-v1";
const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const REQUIRED = ["./", "index.html", "manifest.webmanifest"];
const AUDIO_FILES = [
  "audio/reminder.mp3",
  "audio/notification.mp3",
  "audio/important-alert.mp3",
  "audio/alt-glass-ping.mp3"
];
const OPTIONAL = [
  "icon-192.png", "icon-512.png", "icon-maskable-512.png",
  "apple-touch-icon.png", "favicon.png",
  "supabase-2.45.4.min.js",
  "fintrack-ai.css", "fintrack-ai.js",
  "fintrack-notifs.css?v=44", "fintrack-notifs.js?v=44",
  "fintrack-security.css", "fintrack-security.js",
  "fintrack-activity.css?v=45", "fintrack-activity.js?v=45",
  "fintrack-vehicle.css", "fintrack-vehicle.js",
  "fintrack-portal.css", "fintrack-portal.js?v=44",
  "fintrack-phone.js",
  "fintrack-coach.js",
  "fintrack-payments.js"
];

let notifPrefs = { enabled: true, mode: "sound_vibrate", silent: false, vibrate: true };

function isAudioPath(pathname) {
  return /\/audio\/[^/]+\.(mp3|wav|ogg|m4a)$/i.test(String(pathname || ""));
}

async function isValidAudioResponse(res) {
  if (!res || !res.ok) return false;
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  return !ct.includes("text/html");
}

async function warmAudioCache(list) {
  const files = Array.isArray(list) && list.length ? list : AUDIO_FILES;
  try {
    const ac = await caches.open(AUDIO_CACHE);
    await Promise.all(files.map(async u => {
      try {
        const hit = await ac.match(u);
        if (hit && await isValidAudioResponse(hit)) return;
        const res = await fetch(u);
        if (await isValidAudioResponse(res)) {
          await ac.put(u, res.clone());
        }
      } catch (e) {}
    }));
  } catch (e) {}
}

async function swMarkSeen(eventId) {
  if (!eventId) return;
  try {
    const c = await caches.open(DEDUP_CACHE);
    const key = new Request("/__ft_dedup/" + encodeURIComponent(String(eventId)));
    await c.put(key, new Response(String(Date.now()), { headers: { "Content-Type": "text/plain" } }));
  } catch (e) {}
}

async function swWasSeen(eventId) {
  if (!eventId) return false;
  try {
    const c = await caches.open(DEDUP_CACHE);
    const key = new Request("/__ft_dedup/" + encodeURIComponent(String(eventId)));
    const hit = await c.match(key);
    if (!hit) return false;
    const ts = Number(await hit.text()) || 0;
    if (Date.now() - ts < DEDUP_TTL_MS) return true;
    await c.delete(key);
    return false;
  } catch (e) {
    return false;
  }
}

async function swSavePrefs(prefs) {
  if (!prefs || typeof prefs !== "object") return;
  notifPrefs = {
    enabled: prefs.enabled !== false,
    mode: String(prefs.mode || "sound_vibrate"),
    silent: prefs.silent === true,
    vibrate: prefs.vibrate !== false
  };
  try {
    const c = await caches.open(DEDUP_CACHE);
    await c.put(new Request("/__ft_notif_prefs"), new Response(JSON.stringify(notifPrefs), { headers: { "Content-Type": "application/json" } }));
  } catch (e) {}
}

async function swLoadPrefs() {
  try {
    const c = await caches.open(DEDUP_CACHE);
    const hit = await c.match(new Request("/__ft_notif_prefs"));
    if (hit) {
      const p = await hit.json();
      if (p && typeof p === "object") notifPrefs = p;
    }
  } catch (e) {}
  return notifPrefs;
}

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    await c.addAll(REQUIRED);
    await Promise.all(OPTIONAL.map(u => c.add(u).catch(() => {})));
    await warmAudioCache(AUDIO_FILES);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const ks = await caches.keys();
    await Promise.all(
      ks.filter(k => k !== V && k !== DEDUP_CACHE && k !== AUDIO_CACHE).map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener("message", e => {
  const d = e && e.data;
  if (!d || typeof d !== "object") return;
  if (d.type === "SKIP_WAITING") self.skipWaiting();
  else if (d.type === "FT_MARK_NOTIF_SEEN" && d.eventId) e.waitUntil(swMarkSeen(d.eventId));
  else if (d.type === "FT_NOTIF_PREFS" && d.prefs) e.waitUntil(swSavePrefs(d.prefs));
  else if (d.type === "FT_WARM_AUDIO") e.waitUntil(warmAudioCache(d.files));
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
  if (u.pathname.startsWith("/__ft_")) return;
  // Pages et ressources d'administration & partenaire : JAMAIS mises en cache hors ligne
  if (/\/(admin(\.html|\.js|\.css)?|partner(\.html|\.js|\.css)?|fintrack-admin\.(js|css))$/i.test(u.pathname) || u.pathname.startsWith("/admin/") || u.pathname.startsWith("/partner/")) return;

  // Fichiers sons : cache local persistant en priorité absolue (avec ou sans connexion)
  if (isAudioPath(u.pathname)) {
    e.respondWith((async () => {
      try {
        const ac = await caches.open(AUDIO_CACHE);
        const hit = await ac.match(r) || await ac.match(u.pathname.replace(/^\//, "")) || await caches.match(r);
        if (hit && await isValidAudioResponse(hit)) return hit;
        const net = await fetch(r);
        if (await isValidAudioResponse(net)) {
          await ac.put(r, net.clone());
          return net;
        }
        return hit || net;
      } catch (err) {
        const hit = await caches.match(r);
        if (hit) return hit;
        return new Response("", { status: 503, statusText: "Offline audio unavailable" });
      }
    })());
    return;
  }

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

/* Notifications : clic -> ouvre/focalise FinTrack sur la notification concernée (sans contourner la session) */
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const nd = (event.notification && event.notification.data) || {};
  const action = nd.action || "home";
  const eventId = nd.eventId || "";
  const fallbackUrl = new URL("./", self.location.href);
  if (action) fallbackUrl.searchParams.set("notif_target", String(action));
  if (eventId) fallbackUrl.searchParams.set("notif_id", String(eventId));
  const target = nd.url || fallbackUrl.toString();

  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of list) {
      if ("focus" in client) {
        try {
          client.postMessage({ type: "FT_OPEN_NOTIF", action, eventId });
        } catch (e) {}
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});

/* Web Push : déduplication par eventId + coordination avec onglet ouvert (zéro doublon) */
self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let d = {};
    try {
      d = event.data ? event.data.json() : {};
    } catch (e) {
      d = { title: "FinTrack Pro", body: event.data ? event.data.text() : "" };
    }

    const prefs = await swLoadPrefs();
    if (prefs.enabled === false) return;

    const eventId = String(d.eventId || d.id || d.tag || "");
    if (eventId && await swWasSeen(eventId)) return;

    const action = String(d.action || "home");
    const category = d.category || (d.type === "reminder" ? "reminder" : (d.type === "debt" || d.type === "anomaly" ? "important" : "ordinary"));

    // Si une fenêtre FinTrack est visible, lui confier l'affichage unique + lecture audio MP3 officielle.
    const clientsList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const visibleClient = clientsList.find(c => c.visibilityState === "visible");
    if (visibleClient) {
      visibleClient.postMessage({
        type: "FT_PUSH_EVENT",
        payload: {
          id: eventId || ("push-" + Date.now()),
          type: d.type || "ordinary",
          category,
          title: d.title || "FinTrack",
          body: d.body || "",
          action,
          _fromPush: true
        }
      });
      return;
    }

    if (eventId) await swMarkSeen(eventId);

    const silent = d.silent === true || prefs.silent === true;
    const vibrateOn = d.vibrate !== false && prefs.vibrate !== false;
    const pattern = Array.isArray(d.vibrate)
      ? d.vibrate
      : (category === "important" ? [240, 100, 240, 100, 240] : (category === "reminder" ? [180, 90, 180] : [120]));

    const openUrl = new URL("./", self.location.href);
    openUrl.searchParams.set("notif_target", action);
    if (eventId) openUrl.searchParams.set("notif_id", eventId);

    await self.registration.showNotification(d.title || "FinTrack", {
      body: d.body || "",
      icon: d.icon || "icon-192.png",
      tag: eventId ? ("fintrack-" + eventId) : (d.tag || undefined),
      silent,
      vibrate: vibrateOn ? pattern : [],
      renotify: false,
      data: {
        url: openUrl.toString(),
        action,
        eventId,
        category
      }
    });
  })());
});
