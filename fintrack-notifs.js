/* FinTrack — Gestionnaire centralisé des notifications, sons, vibrations et déduplication.
   - Aucun fichier audio fictif n'est généré ni embarqué : les emplacements audio/notification.mp3,
     audio/reminder.mp3 et audio/important-alert.mp3 attendent les fichiers officiels fournis par
     le propriétaire de FinTrack (avec prise en charge de sons alternatifs).
   - Respecte strictement la déconnexion automatique de 15 minutes (ne prolonge jamais la session).
   - Unifie les anciennes préférences notifSilent / notifVibrate sans casser les sauvegardes existantes. */
(function () {
  "use strict";

  if (window.FinTrackNotifs) return;

  const PREFS_KEY_SUFFIX = "_notif_prefs_v1";
  const DEDUP_KEY_SUFFIX = "_notif_dedup_v1";
  const PENDING_DEST_KEY = "ft_pending_notif_dest_v1";
  const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
  const DEDUP_MAX = 400;

  // Quatre modes unifiés
  const MODES = ["sound_vibrate", "vibrate", "sound", "silent"];

  // Trois catégories distinctes de notifications sonores
  // Les fichiers audio officiels seront placés dans /audio/ par le propriétaire.
  const CATEGORIES = {
    ordinary: {
      id: "ordinary",
      defaultSound: "official_ordinary",
      vibratePattern: [120]
    },
    reminder: {
      id: "reminder",
      defaultSound: "official_reminder",
      vibratePattern: [180, 90, 180]
    },
    important: {
      id: "important",
      defaultSound: "official_important",
      vibratePattern: [240, 100, 240, 100, 240]
    }
  };

  // Catalogue des sons — prêt à recevoir les fichiers officiels FinTrack + alternatives ultérieures.
  // Ne jamais déclarer ces fichiers comme présents tant qu'ils ne sont pas déposés dans /audio/.
  const SOUND_CATALOG = {
    ordinary: [
      { id: "official_ordinary", file: "audio/notification.mp3", isOfficial: true, labelFr: "Son officiel FinTrack (notification.mp3)", labelEn: "Official FinTrack sound (notification.mp3)" }
    ],
    reminder: [
      { id: "official_reminder", file: "audio/reminder.mp3", isOfficial: true, labelFr: "Son officiel FinTrack (reminder.mp3)", labelEn: "Official FinTrack sound (reminder.mp3)" }
    ],
    important: [
      { id: "official_important", file: "audio/important-alert.mp3", isOfficial: true, labelFr: "Son officiel FinTrack (important-alert.mp3)", labelEn: "Official FinTrack sound (important-alert.mp3)" }
    ]
  };

  // État mémoire des vérifications de disponibilité audio (évite les requêtes répétées)
  const audioStatus = {}; // file -> "unknown" | "available" | "missing"
  let activeAudio = null;
  let audioCheckedStarted = false;

  const DEFAULT_PREFS = {
    enabled: true,
    mode: "sound_vibrate",
    sounds: {
      ordinary: "official_ordinary",
      reminder: "official_reminder",
      important: "official_important"
    },
    bubbleEnabled: false,
    updatedAt: 0
  };

  const COPY = {
    fr: {
      sectionTitle: "Notifications, sons et vibrations",
      masterTitle: "Notifications FinTrack",
      masterOn: "Activées",
      masterOff: "Désactivées",
      permLabel: "Autorisation du téléphone",
      permGranted: "Activée",
      permDenied: "Refusée",
      permDefault: "À autoriser",
      permUnsupported: "Non prise en charge",
      permBtnOk: "Vérifier l’autorisation",
      permBtnAsk: "Autoriser les notifications",
      permNote: "En PWA, les alertes locales fonctionnent surtout lorsque FinTrack est ouverte ou récemment utilisée. Arrière-plan et application fermée dépendent des mécanismes Android/Web Push et de l’économie de batterie.",
      modesTitle: "Préférences sonores et vibratoires",
      modes: {
        sound_vibrate: ["Son et vibration", "Alerte complète"],
        vibrate: ["Vibration uniquement", "Sans son"],
        sound: ["Son uniquement", "Sans vibration"],
        silent: ["Silence", "Ni son ni vibration"]
      },
      vibNote: "La vibration dépend du navigateur et du mode téléphone (Android uniquement dans la plupart des navigateurs ; iOS Safari ne prend pas en charge la vibration web).",
      vibUnsupported: "Vibration web non prise en charge sur cet appareil/navigateur.",
      catsTitle: "Sons par catégorie (audio officiel en attente)",
      cats: {
        ordinary: ["Notifications ordinaires", "Alertes générales de FinTrack"],
        reminder: ["Rappels", "Rendez-vous, échéances et tâches programmées"],
        important: ["Alertes importantes", "Dettes en retard et anomalies financières"]
      },
      badgeAvailable: "Fichier prêt",
      badgeMissing: "Fichier en attente",
      badgeChecking: "Vérification…",
      previewBtn: "▶ Écouter",
      testVibBtn: "Tester la vibration",
      audioPendingMsg: "Fichiers audio officiels en attente : déposez notification.mp3, reminder.mp3 et important-alert.mp3 dans le dossier audio/ (ou fournissez-les pour intégration). Aucun son provisoire n’a été généré.",
      audioMissingToast: (f) => "Fichier audio manquant : " + f + ". En attente du fichier officiel.",
      audioBlockedToast: "Lecture audio bloquée par le navigateur ou mode silencieux actif.",
      audioPlayingToast: "Aperçu du son en cours…",
      vibTestedToast: "Test de vibration lancé (si autorisé par le téléphone).",
      altHint: "Des sons alternatifs pourront être ajoutés dans ce menu dès que vous aurez fourni les fichiers.",
      bubbleTitle: "Bulle flottante FinTrack (Android)",
      bubbleOff: "Désactivée",
      bubbleOn: "Activée (si app Android installée)",
      bubbleStatusPwa: "Non disponible en PWA seule",
      bubbleStatusNativeNeedPerm: "Autorisation Android requise",
      bubbleStatusNativeOk: "Autorisation Android accordée",
      bubblePermBtn: "Demander l’autorisation de superposition",
      bubbleNote: "Une PWA seule ne peut pas afficher de bulle libre au-dessus des autres applications Android. Cette option est préparée pour la couche Android native complémentaire (permission SYSTEM_ALERT_WINDOW). Elle n’affiche jamais de montants confidentiels et ne contourne jamais la déconnexion automatique de 15 minutes.",
      bubbleNeedNativeToast: "La bulle flottante nécessite l’application Android native complémentaire (non disponible dans le navigateur/PWA seul).",
      savedToast: "Préférences de notifications enregistrées."
    },
    en: {
      sectionTitle: "Notifications, sounds and vibration",
      masterTitle: "FinTrack notifications",
      masterOn: "Enabled",
      masterOff: "Disabled",
      permLabel: "Device permission",
      permGranted: "Enabled",
      permDenied: "Denied",
      permDefault: "Not yet allowed",
      permUnsupported: "Not supported",
      permBtnOk: "Check permission",
      permBtnAsk: "Allow notifications",
      permNote: "In a PWA, local alerts work mainly while FinTrack is open or recently used. Background and closed-app delivery depend on Android/Web Push and battery optimization.",
      modesTitle: "Sound and vibration preferences",
      modes: {
        sound_vibrate: ["Sound and vibration", "Full alert"],
        vibrate: ["Vibrate only", "No sound"],
        sound: ["Sound only", "No vibration"],
        silent: ["Silent", "No sound or vibration"]
      },
      vibNote: "Vibration depends on browser and phone settings (Android mainly; iOS Safari does not support web vibration).",
      vibUnsupported: "Web vibration is not supported on this device/browser.",
      catsTitle: "Sounds by category (official audio pending)",
      cats: {
        ordinary: ["Ordinary notifications", "General FinTrack alerts"],
        reminder: ["Reminders", "Appointments, due dates and scheduled tasks"],
        important: ["Important alerts", "Overdue debts and financial anomalies"]
      },
      badgeAvailable: "File ready",
      badgeMissing: "File pending",
      badgeChecking: "Checking…",
      previewBtn: "▶ Listen",
      testVibBtn: "Test vibration",
      audioPendingMsg: "Official audio files pending: place notification.mp3, reminder.mp3 and important-alert.mp3 inside the audio/ folder (or send them to integrate). No placeholder sound was generated.",
      audioMissingToast: (f) => "Audio file missing: " + f + ". Waiting for the official file.",
      audioBlockedToast: "Audio playback blocked by browser or silent mode is active.",
      audioPlayingToast: "Playing sound preview…",
      vibTestedToast: "Vibration test triggered (if permitted by the device).",
      altHint: "Alternative sounds can be added to this selector once you provide the files.",
      bubbleTitle: "FinTrack floating bubble (Android)",
      bubbleOff: "Disabled",
      bubbleOn: "Enabled (if Android app installed)",
      bubbleStatusPwa: "Not available in standalone PWA",
      bubbleStatusNativeNeedPerm: "Android permission required",
      bubbleStatusNativeOk: "Android permission granted",
      bubblePermBtn: "Request overlay permission",
      bubbleNote: "A standalone PWA cannot draw a floating bubble over other Android apps. This option is prepared for the companion native Android layer (SYSTEM_ALERT_WINDOW). It never displays sensitive financial figures and never bypasses the 15-minute auto-logout.",
      bubbleNeedNativeToast: "The floating bubble requires the companion native Android app (unavailable in browser/PWA alone).",
      savedToast: "Notification preferences saved."
    }
  };

  function keyBase() {
    try { return typeof KEY === "string" && KEY ? KEY : "vtc_proto_v1"; } catch (_) { return "vtc_proto_v1"; }
  }
  function getLang() {
    try {
      if (typeof LANG === "string") return LANG === "en" ? "en" : "fr";
      return localStorage.getItem(keyBase() + "_lang") === "en" ? "en" : "fr";
    } catch (_) { return "fr"; }
  }
  function tr() { return COPY[getLang()]; }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) {} }
  function notifyToast(msg) { try { if (typeof toast === "function") toast(msg); } catch (_) {} }

  function deriveLegacyMode() {
    try {
      if (typeof S === "undefined" || !S || !S.settings) return DEFAULT_PREFS.mode;
      const silent = !!S.settings.notifSilent;
      const vib = S.settings.notifVibrate !== false;
      if (silent) return "silent";
      return vib ? "sound_vibrate" : "sound";
    } catch (_) { return DEFAULT_PREFS.mode; }
  }

  function normalizePrefs(raw) {
    const out = {
      enabled: raw && typeof raw.enabled === "boolean" ? raw.enabled : true,
      mode: raw && MODES.includes(raw.mode) ? raw.mode : deriveLegacyMode(),
      sounds: {
        ordinary: DEFAULT_PREFS.sounds.ordinary,
        reminder: DEFAULT_PREFS.sounds.reminder,
        important: DEFAULT_PREFS.sounds.important
      },
      bubbleEnabled: !!(raw && raw.bubbleEnabled),
      updatedAt: Number(raw && raw.updatedAt) || 0
    };
    if (raw && raw.sounds && typeof raw.sounds === "object") {
      Object.keys(CATEGORIES).forEach((cat) => {
        const list = SOUND_CATALOG[cat] || [];
        const chosen = raw.sounds[cat];
        if (list.some((x) => x.id === chosen)) out.sounds[cat] = chosen;
      });
    }
    return out;
  }

  function getPrefs() {
    let raw = null;
    try { raw = JSON.parse(lsGet(keyBase() + PREFS_KEY_SUFFIX) || "null"); } catch (_) {}
    if (!raw && typeof S !== "undefined" && S && S.settings && S.settings.notifPrefs) {
      raw = S.settings.notifPrefs;
    }
    return normalizePrefs(raw);
  }

  function syncLegacySettings(prefs) {
    try {
      if (typeof S === "undefined" || !S || !S.settings) return;
      const allowSound = prefs.enabled && (prefs.mode === "sound_vibrate" || prefs.mode === "sound");
      const allowVib = prefs.enabled && (prefs.mode === "sound_vibrate" || prefs.mode === "vibrate");
      S.settings.notifSilent = !allowSound;
      S.settings.notifVibrate = allowVib;
      S.settings.notifMode = prefs.mode;
      S.settings.notifEnabled = prefs.enabled;
      S.settings.notifPrefs = {
        enabled: prefs.enabled,
        mode: prefs.mode,
        sounds: Object.assign({}, prefs.sounds),
        bubbleEnabled: prefs.bubbleEnabled,
        updatedAt: prefs.updatedAt
      };
      // Persiste dans S uniquement si l'utilisateur a le droit d'écriture (sans casser le mode lecture seule).
      if (typeof canWrite === "function" && canWrite() && typeof save === "function") save(true);
    } catch (_) {}
  }

  function savePrefs(patch) {
    const cur = getPrefs();
    const next = normalizePrefs({
      enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
      mode: patch.mode !== undefined ? patch.mode : cur.mode,
      sounds: Object.assign({}, cur.sounds, patch.sounds || {}),
      bubbleEnabled: patch.bubbleEnabled !== undefined ? patch.bubbleEnabled : cur.bubbleEnabled,
      updatedAt: Date.now()
    });
    lsSet(keyBase() + PREFS_KEY_SUFFIX, JSON.stringify(next));
    syncLegacySettings(next);
    pushPrefsToServiceWorker(next);
    pushPrefsToAndroidBridge(next);
    return next;
  }

  function allowsSound(prefs) {
    const p = prefs || getPrefs();
    return !!(p.enabled && (p.mode === "sound_vibrate" || p.mode === "sound"));
  }
  function allowsVibration(prefs) {
    const p = prefs || getPrefs();
    return !!(p.enabled && (p.mode === "sound_vibrate" || p.mode === "vibrate"));
  }

  function pushPrefsToServiceWorker(prefs) {
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
          type: "FT_NOTIF_PREFS",
          prefs: {
            enabled: prefs.enabled,
            mode: prefs.mode,
            silent: !allowsSound(prefs),
            vibrate: allowsVibration(prefs)
          }
        });
      }
    } catch (_) {}
  }

  // --- Pont Android natif (Bulle flottante FinTrack : préparé, inactif en PWA pure) ---
  function getNativeBubblePlugin() {
    try {
      const cap = window.Capacitor;
      if (cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins && cap.Plugins.FinTrackBubble) {
        return cap.Plugins.FinTrackBubble;
      }
    } catch (_) {}
    return null;
  }

  async function pushPrefsToAndroidBridge(prefs) {
    const plugin = getNativeBubblePlugin();
    if (!plugin || typeof plugin.configure !== "function") return;
    try {
      await plugin.configure({
        enabled: !!prefs.bubbleEnabled,
        notificationsEnabled: !!prefs.enabled,
        mode: prefs.mode
      });
    } catch (_) {}
  }

  async function requestBubblePermission() {
    const plugin = getNativeBubblePlugin();
    if (!plugin || typeof plugin.requestOverlayPermission !== "function") {
      notifyToast(tr().bubbleNeedNativeToast);
      return { granted: false, native: false };
    }
    try {
      const res = await plugin.requestOverlayPermission();
      return { granted: !!(res && res.granted), native: true };
    } catch (_) {
      return { granted: false, native: true };
    }
  }

  function getBubbleStatus() {
    const plugin = getNativeBubblePlugin();
    if (!plugin) return { available: false, granted: false };
    return { available: true, granted: false, plugin };
  }

  // --- Gestion des fichiers audio (AUCUN son fictif généré) ---
  function getSoundEntry(category, soundId) {
    const list = SOUND_CATALOG[category] || SOUND_CATALOG.ordinary;
    return list.find((s) => s.id === soundId) || list[0];
  }

  function checkAudioFile(file) {
    if (!file) return Promise.resolve("missing");
    if (audioStatus[file] === "available" || audioStatus[file] === "missing") {
      return Promise.resolve(audioStatus[file]);
    }
    audioStatus[file] = "checking";
    return fetch(file, { method: "HEAD", cache: "no-store" })
      .then((res) => {
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        // Protège contre un fallback SPA renvoyant index.html (HTTP 200 text/html)
        const ok = res.ok && !ct.includes("text/html");
        audioStatus[file] = ok ? "available" : "missing";
        return audioStatus[file];
      })
      .catch(() => {
        audioStatus[file] = "missing";
        return "missing";
      });
  }

  function checkAllAudioFiles(onDone) {
    const files = [];
    Object.keys(SOUND_CATALOG).forEach((cat) => {
      SOUND_CATALOG[cat].forEach((s) => { if (!files.includes(s.file)) files.push(s.file); });
    });
    return Promise.all(files.map(checkAudioFile)).then(() => {
      if (typeof onDone === "function") onDone();
      updateAudioBadgesInDom();
    });
  }

  function updateAudioBadgesInDom() {
    const c = tr();
    document.querySelectorAll("[data-ft-audio-file]").forEach((el) => {
      const file = el.getAttribute("data-ft-audio-file");
      const st = audioStatus[file] || "unknown";
      el.classList.remove("ok", "pending");
      if (st === "available") {
        el.classList.add("ok");
        el.textContent = c.badgeAvailable;
      } else if (st === "missing") {
        el.classList.add("pending");
        el.textContent = c.badgeMissing;
      } else {
        el.textContent = c.badgeChecking;
      }
    });
  }

  async function playCategorySound(category, opts) {
    const forcePreview = !!(opts && opts.preview);
    const prefs = getPrefs();
    if (!forcePreview && !allowsSound(prefs)) return { played: false, reason: "muted" };
    const cat = CATEGORIES[category] ? category : "ordinary";
    const soundId = (opts && opts.soundId) || prefs.sounds[cat];
    const entry = getSoundEntry(cat, soundId);
    const st = await checkAudioFile(entry.file);
    updateAudioBadgesInDom();
    if (st !== "available") {
      if (forcePreview) notifyToast(tr().audioMissingToast(entry.file));
      return { played: false, reason: "missing_file", file: entry.file };
    }
    try {
      if (activeAudio) { activeAudio.pause(); activeAudio.currentTime = 0; }
      activeAudio = new Audio(entry.file);
      activeAudio.preload = "auto";
      await activeAudio.play();
      if (forcePreview) notifyToast(tr().audioPlayingToast);
      return { played: true, file: entry.file };
    } catch (_) {
      if (forcePreview) notifyToast(tr().audioBlockedToast);
      return { played: false, reason: "blocked", file: entry.file };
    }
  }

  function triggerVibration(category, opts) {
    const forcePreview = !!(opts && opts.preview);
    const prefs = getPrefs();
    if (!forcePreview && !allowsVibration(prefs)) return false;
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
      if (forcePreview) notifyToast(tr().vibUnsupported);
      return false;
    }
    const cat = CATEGORIES[category] ? CATEGORIES[category] : CATEGORIES.ordinary;
    try {
      const ok = navigator.vibrate(cat.vibratePattern);
      if (forcePreview) notifyToast(ok ? tr().vibTestedToast : tr().vibUnsupported);
      return !!ok;
    } catch (_) {
      if (forcePreview) notifyToast(tr().vibUnsupported);
      return false;
    }
  }

  // --- Déduplication centralisée par eventId (locale + rappels + Web Push) ---
  function loadDedupMap() {
    try {
      const obj = JSON.parse(lsGet(keyBase() + DEDUP_KEY_SUFFIX) || "{}");
      return obj && typeof obj === "object" ? obj : {};
    } catch (_) { return {}; }
  }
  function saveDedupMap(map) {
    const now = Date.now();
    const kept = {};
    Object.keys(map)
      .filter((k) => now - Number(map[k] || 0) < DEDUP_TTL_MS)
      .sort((a, b) => Number(map[b]) - Number(map[a]))
      .slice(0, DEDUP_MAX)
      .forEach((k) => { kept[k] = map[k]; });
    lsSet(keyBase() + DEDUP_KEY_SUFFIX, JSON.stringify(kept));
  }
  function hasEventBeenHandled(eventId) {
    if (!eventId) return false;
    const map = loadDedupMap();
    const ts = Number(map[String(eventId)] || 0);
    return ts > 0 && Date.now() - ts < DEDUP_TTL_MS;
  }
  function markEventHandled(eventId) {
    if (!eventId) return;
    const map = loadDedupMap();
    map[String(eventId)] = Date.now();
    saveDedupMap(map);
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: "FT_MARK_NOTIF_SEEN", eventId: String(eventId) });
      }
    } catch (_) {}
  }

  function mapTypeToCategory(type) {
    if (type === "reminder") return "reminder";
    if (type === "debt" || type === "anomaly" || type === "important") return "important";
    return "ordinary";
  }

  function buildTargetUrl(action, id) {
    const base = /^https?:$/.test(location.protocol) ? (location.origin + location.pathname) : "./";
    const u = new URL(base, location.href);
    if (action) u.searchParams.set("notif_target", String(action));
    if (id) u.searchParams.set("notif_id", String(id));
    return u.toString();
  }

  // --- Dispatch unifié (empêche les doublons locale / rappel / push / in-app) ---
  async function dispatch(ev) {
    if (!ev || !ev.id) return { shown: false, reason: "invalid_event" };
    const eventId = String(ev.id);
    const prefs = getPrefs();
    if (!prefs.enabled) return { shown: false, reason: "disabled" };
    if (hasEventBeenHandled(eventId)) return { shown: false, reason: "duplicate" };

    // Marquer immédiatement avant tout await (évite la concurrence entre focus/interval/push)
    markEventHandled(eventId);

    const category = CATEGORIES[ev.category] ? ev.category : mapTypeToCategory(ev.type);
    const allowSound = allowsSound(prefs);
    const allowVib = allowsVibration(prefs);
    const visible = document.visibilityState === "visible";

    // App ouverte : jouer le son officiel de la catégorie (si présent) + vibration
    if (visible) {
      if (allowSound) playCategorySound(category);
      if (allowVib) triggerVibration(category);
    }

    // Notifier la bulle Android native si installée & activée (sans jamais exposer de montant)
    const plugin = getNativeBubblePlugin();
    if (plugin && prefs.bubbleEnabled && typeof plugin.showBubble === "function") {
      try {
        plugin.showBubble({
          eventId,
          category,
          action: String(ev.action || "home"),
          unreadCount: Number(ev.unreadCount || 1)
        });
      } catch (_) {}
    }

    // Notification système (avec tag unique = zéro doublon visuel)
    if (!("Notification" in window) || Notification.permission !== "granted") {
      return { shown: false, reason: "no_permission" };
    }
    const opts = {
      body: String(ev.body || ""),
      tag: "fintrack-" + eventId,
      icon: "icon-192.png",
      silent: !allowSound,
      vibrate: allowVib ? CATEGORIES[category].vibratePattern : [],
      renotify: false,
      data: {
        eventId,
        category,
        action: String(ev.action || "home"),
        url: buildTargetUrl(ev.action || "home", eventId)
      }
    };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(String(ev.title || "FinTrack"), opts);
      } else {
        new Notification(String(ev.title || "FinTrack"), opts);
      }
      return { shown: true, eventId, category };
    } catch (_) {
      try {
        new Notification(String(ev.title || "FinTrack"), opts);
        return { shown: true, eventId, category };
      } catch (err) {
        return { shown: false, reason: "show_failed" };
      }
    }
  }

  // --- Routage sécurisé des notifications (respect strict des 15 min d'inactivité) ---
  function savePendingDestination(action, id) {
    if (!action && !id) return;
    try {
      sessionStorage.setItem(PENDING_DEST_KEY, JSON.stringify({
        action: String(action || "home"),
        id: String(id || ""),
        ts: Date.now()
      }));
    } catch (_) {}
  }

  function capturePendingFromUrl() {
    try {
      const sp = new URLSearchParams(location.search || "");
      const target = sp.get("notif_target");
      const id = sp.get("notif_id");
      if (!target && !id) return false;
      savePendingDestination(target || "home", id || "");
      sp.delete("notif_target");
      sp.delete("notif_id");
      const clean = location.pathname + (sp.toString() ? "?" + sp.toString() : "") + (location.hash || "");
      history.replaceState(history.state, "", clean);
      return true;
    } catch (_) { return false; }
  }

  function consumePendingDestination(routeFn) {
    let raw = null;
    try { raw = JSON.parse(sessionStorage.getItem(PENDING_DEST_KEY) || "null"); } catch (_) {}
    if (!raw || !raw.action) return false;
    try { sessionStorage.removeItem(PENDING_DEST_KEY); } catch (_) {}
    // Ignore les destinations périmées (> 6 h)
    if (raw.ts && Date.now() - Number(raw.ts) > 6 * 60 * 60 * 1000) return false;
    if (typeof routeFn === "function") routeFn(raw.action, raw.id);
    return true;
  }

  // --- Interface unifiée : Paramètres → Notifications → Préférences sonores et vibratoires ---
  function renderSettings() {
    const c = tr();
    const prefs = getPrefs();
    const perm = ("Notification" in window) ? Notification.permission : "unsupported";
    const permLab = perm === "granted" ? c.permGranted : perm === "denied" ? c.permDenied : perm === "unsupported" ? c.permUnsupported : c.permDefault;
    const vibSupported = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
    const nativeBubble = !!getNativeBubblePlugin();

    if (!audioCheckedStarted) {
      audioCheckedStarted = true;
      setTimeout(() => checkAllAudioFiles(), 50);
    }

    const modeButtons = MODES.map((m) => {
      const [label, desc] = c.modes[m];
      const on = prefs.mode === m ? " on" : "";
      return '<button type="button" class="ft-ns-mode-btn' + on + '" data-a="notifmode" data-v="' + m + '" aria-pressed="' + (prefs.mode === m ? "true" : "false") + '"><strong>' + escHtml(label) + '</strong><small>' + escHtml(desc) + '</small></button>';
    }).join("");

    const catBlocks = ["ordinary", "reminder", "important"].map((catId) => {
      const [catLabel, catDesc] = c.cats[catId];
      const list = SOUND_CATALOG[catId];
      const selectedId = prefs.sounds[catId];
      const entry = getSoundEntry(catId, selectedId);
      const st = audioStatus[entry.file] || "unknown";
      const badgeCls = st === "available" ? "ok" : (st === "missing" ? "pending" : "");
      const badgeTxt = st === "available" ? c.badgeAvailable : (st === "missing" ? c.badgeMissing : c.badgeChecking);
      const options = list.map((s) => {
        const lab = getLang() === "en" ? s.labelEn : s.labelFr;
        return '<option value="' + escHtml(s.id) + '"' + (s.id === selectedId ? " selected" : "") + '>' + escHtml(lab) + '</option>';
      }).join("");
      return '<div class="ft-ns-cat">' +
        '<div class="ft-ns-cat-head"><b>' + escHtml(catLabel) + '</b><span class="ft-ns-badge ' + badgeCls + '" data-ft-audio-file="' + escHtml(entry.file) + '">' + escHtml(badgeTxt) + '</span></div>' +
        '<div class="note" style="margin:0">' + escHtml(catDesc) + '</div>' +
        '<div class="ft-ns-sound-row">' +
          '<select id="ftNotifSound_' + catId + '" data-ft-notif-sound="' + catId + '" data-ro-ok="1" aria-label="' + escHtml(catLabel) + '">' + options + '</select>' +
          '<button type="button" class="ft-ns-preview-btn" data-a="notifpreview" data-v="' + catId + '">' + escHtml(c.previewBtn) + '</button>' +
        '</div>' +
      '</div>';
    }).join("");

    const bubbleStatus = nativeBubble
      ? c.bubbleStatusNativeNeedPerm
      : c.bubbleStatusPwa;

    return '<div class="sec notif-settings">' +
      '<h2>' + escHtml(c.sectionTitle) + '</h2>' +
      '<div class="blk">' +
        '<div class="row" style="margin-top:0"><span>' + escHtml(c.masterTitle) + '</span><b>' + escHtml(prefs.enabled ? c.masterOn : c.masterOff) + '</b></div>' +
        '<div class="chips" style="margin-top:10px">' +
          '<button type="button" data-a="notifenabled" data-v="1" class="' + (prefs.enabled ? "on" : "") + '">' + escHtml(c.masterOn) + '</button>' +
          '<button type="button" data-a="notifenabled" data-v="0" class="' + (!prefs.enabled ? "on" : "") + '">' + escHtml(c.masterOff) + '</button>' +
        '</div>' +
        '<div class="row" style="margin-top:14px"><span>' + escHtml(c.permLabel) + '</span><b>' + escHtml(permLab) + '</b></div>' +
        '<div class="note">' + escHtml(c.permNote) + '</div>' +
        '<button type="button" class="btn alt" data-a="notifperm">' + escHtml(perm === "granted" ? c.permBtnOk : c.permBtnAsk) + '</button>' +
      '</div>' +
      '<div class="blk">' +
        '<b>' + escHtml(c.modesTitle) + '</b>' +
        '<div class="ft-ns-mode-grid">' + modeButtons + '</div>' +
        '<div class="note">' + escHtml(vibSupported ? c.vibNote : c.vibUnsupported) + '</div>' +
        '<div class="ft-ns-test-row">' +
          '<button type="button" class="btn alt" data-a="notifvibtest">' + escHtml(c.testVibBtn) + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="blk">' +
        '<b>' + escHtml(c.catsTitle) + '</b>' +
        '<div class="ft-ns-group" style="margin-top:10px">' + catBlocks + '</div>' +
        '<div class="ft-ns-note-warn">' + escHtml(c.audioPendingMsg) + '</div>' +
        '<div class="note">' + escHtml(c.altHint) + '</div>' +
      '</div>' +
      '<div class="blk ft-ns-bubble-card">' +
        '<div class="row" style="margin-top:0"><b>' + escHtml(c.bubbleTitle) + '</b><span class="ft-ns-badge ' + (nativeBubble ? "ok" : "pending") + '">' + escHtml(bubbleStatus) + '</span></div>' +
        '<div class="chips" style="margin-top:10px">' +
          '<button type="button" data-a="notifbubble" data-v="1" class="' + (prefs.bubbleEnabled ? "on" : "") + '">' + escHtml(c.bubbleOn) + '</button>' +
          '<button type="button" data-a="notifbubble" data-v="0" class="' + (!prefs.bubbleEnabled ? "on" : "") + '">' + escHtml(c.bubbleOff) + '</button>' +
        '</div>' +
        '<button type="button" class="btn alt" style="margin-top:10px" data-a="notifbubbleperm">' + escHtml(c.bubblePermBtn) + '</button>' +
        '<div class="note">' + escHtml(c.bubbleNote) + '</div>' +
      '</div>' +
    '</div>';
  }

  // Écoute des messages du Service Worker (Web Push + clic notification)
  function initListeners() {
    capturePendingFromUrl();

    if (navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === "function") {
      navigator.serviceWorker.addEventListener("message", (ev) => {
        const msg = ev && ev.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "FT_PUSH_EVENT" && msg.payload) {
          dispatch(msg.payload);
        } else if (msg.type === "FT_OPEN_NOTIF") {
          const action = msg.action || "home";
          const id = msg.eventId || "";
          // Ne jamais contourner l'écran de connexion : si déconnecté, mémoriser seulement la destination.
          const signedIn = (typeof cloudUser !== "undefined" && !!cloudUser);
          if (signedIn && typeof window.FinTrackRouteNotification === "function") {
            window.FinTrackRouteNotification(action, id);
          } else {
            savePendingDestination(action, id);
          }
        }
      });
      navigator.serviceWorker.ready.then(() => {
        pushPrefsToServiceWorker(getPrefs());
      }).catch(() => {});
    }

    // Changement de sélection sonore (select)
    document.addEventListener("change", (ev) => {
      const sel = ev.target && ev.target.closest ? ev.target.closest("[data-ft-notif-sound]") : null;
      if (!sel) return;
      const cat = sel.getAttribute("data-ft-notif-sound");
      const soundPatch = {};
      soundPatch[cat] = sel.value;
      savePrefs({ sounds: soundPatch });
      notifyToast(tr().savedToast);
      if (typeof render === "function") render();
    });
  }

  window.FinTrackNotifs = {
    version: "1.0.0",
    MODES,
    CATEGORIES,
    SOUND_CATALOG,
    getPrefs,
    savePrefs,
    allowsSound,
    allowsVibration,
    hasEventBeenHandled,
    markEventHandled,
    playCategorySound,
    triggerVibration,
    checkAllAudioFiles,
    dispatch,
    renderSettings,
    savePendingDestination,
    capturePendingFromUrl,
    consumePendingDestination,
    requestBubblePermission,
    getBubbleStatus,
    pushPrefsToServiceWorker
  };

  window.FinTrackAndroidBridge = {
    isNativeAvailable: () => !!getNativeBubblePlugin(),
    requestOverlayPermission: requestBubblePermission,
    openNotification: (action, eventId) => {
      const signedIn = (typeof cloudUser !== "undefined" && !!cloudUser);
      if (signedIn && typeof window.FinTrackRouteNotification === "function") {
        window.FinTrackRouteNotification(action, eventId);
      } else {
        savePendingDestination(action, eventId);
      }
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initListeners, { once: true });
  } else {
    initListeners();
  }
})();
