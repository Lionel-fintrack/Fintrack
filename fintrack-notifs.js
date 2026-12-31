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
  const AUDIO_DB_NAME = "fintrack_audio_vault_v1";
  const AUDIO_DB_STORE = "files";
  const AUDIO_CACHE_NAME = "fintrack-audio-v1";
  const AUDIO_PACK_VERSION = "2026-12-20-v1";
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

  const SOUND_CATALOG = {
    ordinary: [
      { id: "system_default", file: "", system: true, isOfficial: true, labelFr: "Son du téléphone — Défaut système (volume du téléphone)", labelEn: "Phone default sound (system volume)" },
      { id: "official_ordinary", file: "audio/notification.mp3", isOfficial: true, labelFr: "Son FinTrack — Goutte d’eau", labelEn: "FinTrack sound — Water droplet" },
      { id: "alt_glass_ping", file: "audio/alt-glass-ping.mp3", isOfficial: false, labelFr: "Alternatif — Ping cristal", labelEn: "Alternative — Glass ping" },
      { id: "alt_simple_beep", file: "audio/important-alert.mp3", isOfficial: false, labelFr: "Alternatif — Double bip clair", labelEn: "Alternative — Clear chime" }
    ],
    reminder: [
      { id: "system_default", file: "", system: true, isOfficial: true, labelFr: "Son du téléphone — Défaut système (volume du téléphone)", labelEn: "Phone default sound (system volume)" },
      { id: "official_reminder", file: "audio/reminder.mp3", isOfficial: true, labelFr: "Son FinTrack (rappels & RDV)", labelEn: "FinTrack sound (reminders)" },
      { id: "alt_rem_beep", file: "audio/important-alert.mp3", isOfficial: false, labelFr: "Alternatif court — Double bip clair", labelEn: "Short alternative — Clear chime" },
      { id: "alt_rem_drop", file: "audio/notification.mp3", isOfficial: false, labelFr: "Alternatif court — Goutte d’eau", labelEn: "Short alternative — Water droplet" },
      { id: "alt_rem_glass", file: "audio/alt-glass-ping.mp3", isOfficial: false, labelFr: "Alternatif court — Ping cristal", labelEn: "Short alternative — Glass ping" }
    ],
    important: [
      { id: "system_default", file: "", system: true, isOfficial: true, labelFr: "Son du téléphone — Défaut système (volume du téléphone)", labelEn: "Phone default sound (system volume)" },
      { id: "official_important", file: "audio/important-alert.mp3", isOfficial: true, labelFr: "Son FinTrack — Double bip clair", labelEn: "FinTrack sound — Clear chime" },
      { id: "alt_imp_glass", file: "audio/alt-glass-ping.mp3", isOfficial: false, labelFr: "Alternatif — Ping cristal", labelEn: "Alternative — Glass ping" },
      { id: "alt_imp_drop", file: "audio/notification.mp3", isOfficial: false, labelFr: "Alternatif — Goutte d’eau", labelEn: "Alternative — Water droplet" }
    ]
  };

  // État mémoire des vérifications et de la souche locale hors ligne
  const audioStatus = {}; // file -> "unknown" | "checking" | "local" | "available" | "missing"
  const audioObjectUrls = {}; // file -> blob:...
  let activeAudio = null;
  let audioCheckedStarted = false;
  let audioDbPromise = null;
  let audioSyncPromise = null;
  let audioSyncing = false;
  let audioLastSyncAt = 0;

  // État mémoire Web Push (arrière-plan / application fermée)
  const pushState = {
    supported: false,
    configured: false,
    checking: false,
    busy: false,
    subscribed: false,
    publicKey: null,
    checkedAt: 0
  };

  const DEFAULT_PREFS = {
    enabled: true,
    mode: "sound_vibrate",
    sounds: {
      ordinary: "system_default",
      reminder: "system_default",
      important: "system_default"
    },
    soundChoiceVersion: 2,
    bubbleEnabled: false,
    updatedAt: 0
  };

  const COPY = {
    fr: {
      sectionTitle: "Notifications, sons et vibrations",
      masterTitle: "Notifications FinTrack Pro",
      masterOn: "Activées",
      masterOff: "Désactivées",
      permLabel: "Autorisation du téléphone",
      permGranted: "Activée",
      permDenied: "Refusée",
      permDefault: "À autoriser",
      permUnsupported: "Non prise en charge",
      permBtnOk: "Vérifier l’autorisation",
      permBtnAsk: "Autoriser les notifications",
      permNote: "En PWA, les alertes locales fonctionnent surtout lorsque FinTrack est ouverte ou récemment utilisée. Sur Android natif, FinTrack utilise le plugin FinTrackAlarm ou LocalNotifications pour les vraies notifications système.",
      nativeNoPluginWarn: "Application Android native détectée sans plugin de notifications (FinTrackAlarm ni @capacitor/local-notifications). Les notifications système Android ne pourront pas s’afficher tant que le plugin n’est pas intégré et recompilé dans l’APK.",
      modesTitle: "Préférences sonores et vibratoires",
      modes: {
        sound_vibrate: ["Son et vibration", "Alerte complète"],
        vibrate: ["Vibration uniquement", "Sans son"],
        sound: ["Son uniquement", "Sans vibration"],
        silent: ["Silence", "Ni son ni vibration"]
      },
      vibNote: "La vibration dépend du navigateur et du mode téléphone (Android uniquement dans la plupart des navigateurs ; iOS Safari ne prend pas en charge la vibration web).",
      vibUnsupported: "Vibration web non prise en charge sur cet appareil/navigateur.",
      catsTitle: "Sons par catégorie (audio officiel FinTrack)",
      cats: {
        ordinary: ["Notifications ordinaires", "Alertes générales de FinTrack"],
        reminder: ["Rappels", "Rendez-vous, échéances et tâches programmées"],
        important: ["Alertes importantes", "Dettes en retard et anomalies financières"]
      },
      badgeAvailable: "Fichier prêt",
      badgeLocal: "Hors ligne prêt",
      badgeMissing: "Non téléchargé",
      badgeChecking: "Vérification…",
      badgeSystem: "Téléphone",
      systemPreviewToast: "Ce mode utilise la sonnerie et le volume de notification de votre téléphone.",
      promptTitle: "Activer les notifications et la sonnerie",
      promptDesc: "Autorisez les notifications pour entendre la sonnerie et sentir le vibreur de votre téléphone à chaque nouveau message ou rappel.",
      promptAllow: "Autoriser maintenant",
      promptLater: "Plus tard",
      promptEnabledToast: "Notifications, sonnerie et vibreur activés !",
      promptDeniedToast: "Autorisation refusée. Vous pourrez l’activer dans les réglages du téléphone.",
      offlineTitle: "Souche locale hors ligne",
      offlineDesc: "À la connexion, FinTrack enregistre automatiquement une copie locale de vos fichiers sons sur cet appareil afin que vos notifications, rappels et alertes restent audibles avec ou sans connexion.",
      offlineBtn: "Enregistrer / actualiser les sons hors ligne",
      offlineBtnBusy: "Enregistrement hors ligne…",
      offlineReadyToast: (ok, total) => ok === total ? ok + "/" + total + " sons enregistrés localement (prêts hors ligne)." : ok + "/" + total + " sons enregistrés localement.",
      offlineNoNetToast: (ok, total) => "Hors connexion — " + ok + "/" + total + " sons disponibles localement.",
      previewBtn: "▶ Écouter",
      testVibBtn: "Tester la vibration",
      audioPendingMsg: "Tous les sons officiels sont intégrés (notification.mp3, reminder.mp3, important-alert.mp3) ainsi que le son alternatif alt-glass-ping.mp3. Choisissez et écoutez votre son pour chaque catégorie.",
      audioMissingToast: (f) => "Fichier audio introuvable localement : " + f + ". Reconnectez-vous une fois pour l’enregistrer.",
      audioBlockedToast: "Lecture audio bloquée par le navigateur ou mode silencieux actif.",
      audioPlayingToast: "Aperçu du son en cours…",
      vibTestedToast: "Test de vibration lancé (si autorisé par le téléphone).",
      altHint: "Touchez « ▶ Écouter » une deuxième fois pour arrêter un aperçu en cours.",
      bubbleTitle: "Bulle flottante FinTrack (Android)",
      bubbleOff: "Désactivée",
      bubbleOn: "Activée (si app Android installée)",
      bubbleStatusPwa: "Non disponible en PWA seule",
      bubbleStatusNativeNeedPerm: "Autorisation Android requise",
      bubbleStatusNativeOk: "Autorisation Android accordée",
      bubbleStatusNativeChecking: "Vérification Android…",
      bubblePermBtn: "Demander l’autorisation de superposition",
      bubbleNote: "Une PWA seule ne peut pas afficher de bulle libre au-dessus des autres applications Android. Cette option est préparée pour la couche Android native complémentaire (permission SYSTEM_ALERT_WINDOW). Quand l’app est en arrière-plan, la bulle ronde ouvre directement vos notifications sans afficher aucun montant confidentiel et sans contourner le verrouillage PIN.",
      bubbleNeedNativeToast: "La bulle flottante nécessite l’application Android native complémentaire (non disponible dans le navigateur/PWA seul).",
      vibNativeMissingToast: "Plugin natif de vibration non encore ajouté dans l’APK Android. Test lancé via le navigateur.",
      vibPermDeniedToast: "Vibration bloquée ou désactivée dans les réglages du téléphone.",
      pushTitle: "Notifications push (application fermée)",
      pushStatusOn: "Activées",
      pushStatusOff: "Désactivées",
      pushStatusChecking: "Vérification…",
      pushStatusUnconfigured: "Configuration serveur requise",
      pushStatusUnsupported: "Non pris en charge",
      pushEnableBtn: "Activer le Push arrière-plan",
      pushDisableBtn: "Désactiver le Push",
      pushTestBtn: "Tester une notification push",
      pushBusyBtn: "Traitement…",
      pushNote: "Web Push permet de recevoir vos notifications et vibrations (son par défaut du téléphone) même lorsque FinTrack est fermée (Android Chrome/Edge et iOS 16.4+ PWA installée sur l’écran d’accueil). Pour les sonneries MP3 personnalisées application fermée, une couche Android native reste nécessaire.",
      pushNeedConfigToast: "Web Push n’est pas encore activé sur le serveur Supabase (clés VAPID et fonctions Edge à déployer).",
      pushNeedLoginToast: "Connectez-vous d’abord pour activer les notifications Push.",
      pushEnabledToast: "Notifications Push activées sur cet appareil.",
      pushDisabledToast: "Notifications Push désactivées sur cet appareil.",
      pushTestSentToast: "Notification push de test envoyée.",
      pushTestFailedToast: "Impossible d’envoyer le test push pour le moment.",
      pushPermDeniedToast: "Autorisation de notifications refusée dans les réglages du téléphone.",
      savedToast: "Préférences de notifications enregistrées."
    },
    en: {
      sectionTitle: "Notifications, sounds and vibration",
      masterTitle: "FinTrack Pro notifications",
      masterOn: "Enabled",
      masterOff: "Disabled",
      permLabel: "Device permission",
      permGranted: "Enabled",
      permDenied: "Denied",
      permDefault: "Not yet allowed",
      permUnsupported: "Not supported",
      permBtnOk: "Check permission",
      permBtnAsk: "Allow notifications",
      permNote: "In a PWA, local alerts work mainly while FinTrack is open or recently used. In the native Android app, FinTrack uses FinTrackAlarm or LocalNotifications for real system notifications.",
      nativeNoPluginWarn: "Native Android app detected without a notification plugin (FinTrackAlarm or @capacitor/local-notifications). Android system notifications will not fire until the plugin is bundled and the APK is rebuilt.",
      modesTitle: "Sound and vibration preferences",
      modes: {
        sound_vibrate: ["Sound and vibration", "Full alert"],
        vibrate: ["Vibrate only", "No sound"],
        sound: ["Sound only", "No vibration"],
        silent: ["Silent", "No sound or vibration"]
      },
      vibNote: "Vibration depends on browser and phone settings (Android mainly; iOS Safari does not support web vibration).",
      vibUnsupported: "Web vibration is not supported on this device/browser.",
      catsTitle: "Sounds by category (official FinTrack audio)",
      cats: {
        ordinary: ["Ordinary notifications", "General FinTrack alerts"],
        reminder: ["Reminders", "Appointments, due dates and scheduled tasks"],
        important: ["Important alerts", "Overdue debts and financial anomalies"]
      },
      badgeAvailable: "File ready",
      badgeLocal: "Offline ready",
      badgeMissing: "Not cached",
      badgeChecking: "Checking…",
      badgeSystem: "Phone default",
      systemPreviewToast: "This mode uses your phone’s notification sound and volume.",
      promptTitle: "Enable notifications and sound",
      promptDesc: "Allow notifications to hear your phone’s ringtone and feel vibration for every new message or reminder.",
      promptAllow: "Allow now",
      promptLater: "Later",
      promptEnabledToast: "Notifications, sound and vibration enabled!",
      promptDeniedToast: "Permission denied. You can enable it later in your phone settings.",
      offlineTitle: "Local offline sound vault",
      offlineDesc: "When you sign in, FinTrack automatically saves a local copy of your sound files on this device so notifications, reminders and alerts stay audible online or offline.",
      offlineBtn: "Save / refresh sounds offline",
      offlineBtnBusy: "Saving offline…",
      offlineReadyToast: (ok, total) => ok === total ? ok + "/" + total + " sounds saved locally (offline ready)." : ok + "/" + total + " sounds saved locally.",
      offlineNoNetToast: (ok, total) => "Offline — " + ok + "/" + total + " sounds available locally.",
      previewBtn: "▶ Listen",
      testVibBtn: "Test vibration",
      audioPendingMsg: "All official sounds are integrated (notification.mp3, reminder.mp3, important-alert.mp3) plus the alternative alt-glass-ping.mp3. Pick and preview a sound for each category.",
      audioMissingToast: (f) => "Audio file not stored locally yet: " + f + ". Reconnect once to save it.",
      audioBlockedToast: "Audio playback blocked by browser or silent mode is active.",
      audioPlayingToast: "Playing sound preview…",
      vibTestedToast: "Vibration test triggered (if permitted by the device).",
      altHint: "Tap “▶ Listen” again to stop an active preview.",
      bubbleTitle: "FinTrack floating bubble (Android)",
      bubbleOff: "Disabled",
      bubbleOn: "Enabled (if Android app installed)",
      bubbleStatusPwa: "Not available in standalone PWA",
      bubbleStatusNativeNeedPerm: "Android permission required",
      bubbleStatusNativeOk: "Android permission granted",
      bubbleStatusNativeChecking: "Checking Android…",
      bubblePermBtn: "Request overlay permission",
      bubbleNote: "A standalone PWA cannot draw a floating bubble over other Android apps. This option is prepared for the companion native Android layer (SYSTEM_ALERT_WINDOW). While in the background, the round bubble opens your notifications directly without displaying sensitive financial figures or bypassing the PIN lock.",
      bubbleNeedNativeToast: "The floating bubble requires the companion native Android app (unavailable in browser/PWA alone).",
      vibNativeMissingToast: "Native vibration plugin is not installed in the Android APK yet. Tested via WebView.",
      vibPermDeniedToast: "Vibration is blocked or disabled in phone settings.",
      pushTitle: "Push notifications (app closed)",
      pushStatusOn: "Enabled",
      pushStatusOff: "Disabled",
      pushStatusChecking: "Checking…",
      pushStatusUnconfigured: "Server setup required",
      pushStatusUnsupported: "Not supported",
      pushEnableBtn: "Enable background Push",
      pushDisableBtn: "Disable Push",
      pushTestBtn: "Send test push notification",
      pushBusyBtn: "Working…",
      pushNote: "Web Push delivers alerts and vibration (with the phone's default notification sound) even when FinTrack is closed (Android Chrome/Edge and iOS 16.4+ Home Screen PWA). Custom MP3 ringtones while closed still require the companion native Android app.",
      pushNeedConfigToast: "Web Push is not configured on the Supabase server yet (deploy VAPID keys and Edge Functions).",
      pushNeedLoginToast: "Please sign in first to enable Push notifications.",
      pushEnabledToast: "Push notifications enabled on this device.",
      pushDisabledToast: "Push notifications disabled on this device.",
      pushTestSentToast: "Test push notification sent.",
      pushTestFailedToast: "Could not send test push right now.",
      pushPermDeniedToast: "Notification permission is blocked in your device settings.",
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
    const scv = Number(raw && raw.soundChoiceVersion) || 1;
    const out = {
      enabled: raw && typeof raw.enabled === "boolean" ? raw.enabled : true,
      mode: raw && MODES.includes(raw.mode) ? raw.mode : deriveLegacyMode(),
      sounds: {
        ordinary: DEFAULT_PREFS.sounds.ordinary,
        reminder: DEFAULT_PREFS.sounds.reminder,
        important: DEFAULT_PREFS.sounds.important
      },
      soundChoiceVersion: 2,
      bubbleEnabled: !!(raw && raw.bubbleEnabled),
      updatedAt: Number(raw && raw.updatedAt) || 0
    };
    if (raw && raw.sounds && typeof raw.sounds === "object") {
      Object.keys(CATEGORIES).forEach((cat) => {
        const list = SOUND_CATALOG[cat] || [];
        const chosen = raw.sounds[cat];
        // Migration v2 : bascule les anciens défauts MP3 vers la sonnerie par défaut du téléphone (volume système)
        if (scv < 2 && /^official_/.test(String(chosen || ""))) {
          out.sounds[cat] = "system_default";
          return;
        }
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
        soundChoiceVersion: 2,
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
      soundChoiceVersion: 2,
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

  // --- Pont Android natif unifié (Bulle flottante, Alarmes, Vibration, Contacts, Permissions) ---
  let bubblePermState = { checked: false, granted: false, checking: false, lastCheck: 0 };
  let nativePermState = { checked: false, notifications: "default", exactAlarm: false, checking: false, lastCheck: 0 };

  function isCapacitorNative() {
    try {
      const cap = window.Capacitor;
      return !!(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
    } catch (_) {
      return false;
    }
  }

  function getNativePlugin(name) {
    try {
      if (!isCapacitorNative()) return null;
      const cap = window.Capacitor;
      return (cap && cap.Plugins && cap.Plugins[name]) ? cap.Plugins[name] : null;
    } catch (_) {
      return null;
    }
  }

  function getNativeBubblePlugin() {
    return getNativePlugin("FinTrackBubble");
  }

  function getNativeAlarmPlugin() {
    return getNativePlugin("FinTrackAlarm");
  }

  function getNativeLocalNotifPlugin() {
    return getNativePlugin("LocalNotifications");
  }

  function getNativeContactsPlugin() {
    return getNativePlugin("FinTrackContacts");
  }

  function normalizeNativePerm(val) {
    if (val === true || val === "granted") return "granted";
    if (val === false || val === "denied") return "denied";
    if (val === "prompt" || val === "prompt-with-rationale" || val === "default") return "default";
    return "default";
  }

  function getEffectiveNotifPermission() {
    if (isCapacitorNative()) {
      const hasPlugin = !!(getNativeAlarmPlugin() || getNativeLocalNotifPlugin());
      if (hasPlugin && nativePermState.checked) return nativePermState.notifications;
      if (hasPlugin) return nativePermState.notifications || "default";
    }
    return ("Notification" in window) ? Notification.permission : "unsupported";
  }

  async function checkNativeNotifPermission() {
    const alarm = getNativeAlarmPlugin();
    const local = getNativeLocalNotifPlugin();
    if (!alarm && !local) {
      nativePermState = {
        checked: true,
        notifications: ("Notification" in window) ? Notification.permission : "unsupported",
        exactAlarm: false,
        checking: false,
        lastCheck: Date.now()
      };
      return nativePermState;
    }
    if (nativePermState.checking) return nativePermState;
    nativePermState.checking = true;
    try {
      let notifications = nativePermState.notifications || "default";
      let exactAlarm = false;
      if (alarm && typeof alarm.checkPermissions === "function") {
        const res = await alarm.checkPermissions();
        if (res && typeof res === "object") {
          notifications = normalizeNativePerm(res.notifications !== undefined ? res.notifications : res.display);
          if (typeof res.exactAlarm === "boolean") exactAlarm = res.exactAlarm;
        }
      } else if (alarm && typeof alarm.check === "function") {
        const res = await alarm.check();
        if (res && typeof res === "object") {
          notifications = normalizeNativePerm(res.notifications);
          if (typeof res.exactAlarm === "boolean") exactAlarm = res.exactAlarm;
        }
      } else if (local && typeof local.checkPermissions === "function") {
        const res = await local.checkPermissions();
        if (res && typeof res === "object") {
          notifications = normalizeNativePerm(res.display !== undefined ? res.display : res.notifications);
        }
      }
      nativePermState = { checked: true, notifications, exactAlarm, checking: false, lastCheck: Date.now() };
      try { if (typeof render === "function") render(); } catch (_) {}
      return nativePermState;
    } catch (_) {
      nativePermState = { checked: true, notifications: "default", exactAlarm: false, checking: false, lastCheck: Date.now() };
      return nativePermState;
    }
  }

  function eventIdToInt(eventId) {
    const s = String(eventId || Date.now());
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h % 2000000000) || 1;
  }

  async function pushPrefsToAndroidBridge(prefs) {
    const plugin = getNativeBubblePlugin();
    if (plugin && typeof plugin.configure === "function") {
      try {
        await plugin.configure({
          enabled: !!prefs.bubbleEnabled,
          notificationsEnabled: !!prefs.enabled,
          mode: prefs.mode
        });
      } catch (_) {}
    }
    const alarm = getNativeAlarmPlugin();
    if (alarm && typeof alarm.configure === "function") {
      try {
        await alarm.configure({
          notificationsEnabled: !!prefs.enabled,
          mode: prefs.mode,
          sounds: prefs.sounds
        });
      } catch (_) {}
    }
  }

  async function checkBubblePermission() {
    const plugin = getNativeBubblePlugin();
    if (!plugin) {
      bubblePermState = { checked: true, granted: false, checking: false, lastCheck: Date.now() };
      return { available: false, granted: false };
    }
    if (bubblePermState.checking) return { available: true, granted: bubblePermState.granted };
    bubblePermState.checking = true;
    try {
      let granted = false;
      if (typeof plugin.checkOverlayPermission === "function") {
        const res = await plugin.checkOverlayPermission();
        granted = !!(res && res.granted);
      } else if (typeof plugin.getStatus === "function") {
        const res = await plugin.getStatus();
        granted = !!(res && (res.overlayGranted || res.granted));
      }
      bubblePermState = { checked: true, granted, checking: false, lastCheck: Date.now() };
      try { if (typeof render === "function") render(); } catch (_) {}
      return { available: true, granted };
    } catch (_) {
      bubblePermState = { checked: true, granted: false, checking: false, lastCheck: Date.now() };
      return { available: true, granted: false };
    }
  }

  async function requestBubblePermission() {
    const plugin = getNativeBubblePlugin();
    if (!plugin || typeof plugin.requestOverlayPermission !== "function") {
      notifyToast(tr().bubbleNeedNativeToast);
      return { granted: false, native: false };
    }
    try {
      const res = await plugin.requestOverlayPermission();
      const granted = !!(res && res.granted);
      bubblePermState = { checked: true, granted, checking: false, lastCheck: Date.now() };
      try { if (typeof render === "function") render(); } catch (_) {}
      return { granted, native: true };
    } catch (_) {
      return { granted: false, native: true };
    }
  }

  function getBubbleStatus() {
    const plugin = getNativeBubblePlugin();
    if (!plugin) return { available: false, granted: false, checked: true };
    return {
      available: true,
      granted: !!bubblePermState.granted,
      checked: !!bubblePermState.checked,
      plugin
    };
  }

  async function checkNativePermissions() {
    const alarm = getNativeAlarmPlugin();
    const bubble = getNativeBubblePlugin();
    const contacts = getNativeContactsPlugin();
    const out = {
      native: isCapacitorNative(),
      notifications: ("Notification" in window) ? Notification.permission : "unsupported",
      overlay: false,
      exactAlarm: false,
      contacts: false,
      plugins: {
        bubble: !!bubble,
        alarm: !!alarm,
        contacts: !!contacts
      }
    };
    if (bubble) {
      const b = await checkBubblePermission();
      out.overlay = !!b.granted;
    }
    if (alarm && typeof alarm.checkPermissions === "function") {
      try {
        const res = await alarm.checkPermissions();
        if (res && typeof res === "object") {
          if (res.notifications) out.notifications = res.notifications;
          if (typeof res.exactAlarm === "boolean") out.exactAlarm = res.exactAlarm;
        }
      } catch (_) {}
    }
    if (contacts && typeof contacts.checkPermission === "function") {
      try {
        const res = await contacts.checkPermission();
        out.contacts = !!(res && res.granted);
      } catch (_) {}
    }
    return out;
  }

  async function requestAllNativePermissions() {
    const alarm = getNativeAlarmPlugin();
    const local = getNativeLocalNotifPlugin();
    const bubble = getNativeBubblePlugin();
    const contacts = getNativeContactsPlugin();
    const res = { notifications: "unsupported", overlay: false, exactAlarm: false, contacts: false };
    try {
      if (alarm && typeof alarm.requestPermissions === "function") {
        const a = await alarm.requestPermissions();
        if (a && typeof a === "object") {
          res.notifications = normalizeNativePerm(a.notifications !== undefined ? a.notifications : a.display);
          if (typeof a.exactAlarm === "boolean") res.exactAlarm = a.exactAlarm;
        }
      } else if (local && typeof local.requestPermissions === "function") {
        const l = await local.requestPermissions();
        if (l && typeof l === "object") {
          res.notifications = normalizeNativePerm(l.display !== undefined ? l.display : l.notifications);
        }
      } else if ("Notification" in window && Notification.permission === "default") {
        res.notifications = await Notification.requestPermission();
      } else if ("Notification" in window) {
        res.notifications = Notification.permission;
      }
      nativePermState = {
        checked: true,
        notifications: res.notifications,
        exactAlarm: !!res.exactAlarm,
        checking: false,
        lastCheck: Date.now()
      };
    } catch (_) {}
    if (bubble && typeof bubble.requestOverlayPermission === "function") {
      const b = await requestBubblePermission();
      res.overlay = !!b.granted;
    }
    if (contacts && typeof contacts.requestPermission === "function") {
      try {
        const c = await contacts.requestPermission();
        res.contacts = !!(c && c.granted);
      } catch (_) {}
    }
    try { if (typeof render === "function") render(); } catch (_) {}
    return res;
  }

  async function pickNativeContacts() {
    const plugin = getNativeContactsPlugin();
    if (!plugin || typeof plugin.pickContacts !== "function") {
      return { available: false, contacts: [] };
    }
    try {
      const res = await plugin.pickContacts({ multiple: true });
      const list = Array.isArray(res && res.contacts) ? res.contacts : (Array.isArray(res) ? res : []);
      return { available: true, contacts: list };
    } catch (e) {
      return { available: true, cancelled: true, error: e, contacts: [] };
    }
  }

  // --- Gestion des fichiers audio + souche locale persistante (IndexedDB + Cache API) ---
  function getSoundEntry(category, soundId) {
    const list = SOUND_CATALOG[category] || SOUND_CATALOG.ordinary;
    return list.find((s) => s.id === soundId) || list[0];
  }

  function getAllAudioFiles() {
    const files = [];
    Object.keys(SOUND_CATALOG).forEach((cat) => {
      SOUND_CATALOG[cat].forEach((s) => { if (s.file && !s.system && !files.includes(s.file)) files.push(s.file); });
    });
    return files;
  }

  function setObjectUrl(file, blob) {
    try {
      if (!blob || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
      if (audioObjectUrls[file]) {
        try { URL.revokeObjectURL(audioObjectUrls[file]); } catch (_) {}
      }
      audioObjectUrls[file] = URL.createObjectURL(blob);
      return audioObjectUrls[file];
    } catch (_) {
      return null;
    }
  }

  function openAudioDb() {
    if (audioDbPromise) return audioDbPromise;
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    audioDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(AUDIO_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(AUDIO_DB_STORE)) {
            db.createObjectStore(AUDIO_DB_STORE, { keyPath: "file" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return audioDbPromise;
  }

  function idbGetAudio(file) {
    return openAudioDb().then((db) => {
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(AUDIO_DB_STORE, "readonly");
          const req = tx.objectStore(AUDIO_DB_STORE).get(file);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
    });
  }

  function idbPutAudio(record) {
    return openAudioDb().then((db) => {
      if (!db || !record || !record.file) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(AUDIO_DB_STORE, "readwrite");
          tx.objectStore(AUDIO_DB_STORE).put(record);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
    });
  }

  async function cacheReadAudio(file) {
    try {
      if (typeof caches === "undefined" || typeof caches.open !== "function") return null;
      const ac = await caches.open(AUDIO_CACHE_NAME);
      const hit = (await ac.match(file)) || (await caches.match(file));
      if (!hit || !hit.ok) return null;
      const ct = (hit.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html")) return null;
      const blob = await hit.blob();
      if (!blob || !blob.size) return null;
      return { blob, contentType: ct || "audio/mpeg", size: blob.size };
    } catch (_) {
      return null;
    }
  }

  async function cacheWriteAudio(file, blob, contentType) {
    try {
      if (typeof caches === "undefined" || typeof caches.open !== "function" || !blob || typeof Response === "undefined") return false;
      const ac = await caches.open(AUDIO_CACHE_NAME);
      await ac.put(
        file,
        new Response(blob, {
          status: 200,
          headers: {
            "Content-Type": contentType || "audio/mpeg",
            "X-FinTrack-Audio-Version": AUDIO_PACK_VERSION
          }
        })
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  async function storeAudioLocally(file, blob, contentType) {
    if (!blob || !blob.size) return null;
    const ct = contentType || blob.type || "audio/mpeg";
    await Promise.all([
      idbPutAudio({
        file,
        blob,
        contentType: ct,
        size: blob.size,
        version: AUDIO_PACK_VERSION,
        savedAt: Date.now()
      }),
      cacheWriteAudio(file, blob, ct)
    ]);
    const url = setObjectUrl(file, blob);
    audioStatus[file] = "local";
    return url;
  }

  async function fetchAndStoreAudio(file, opts) {
    if (!file || (typeof navigator !== "undefined" && navigator.onLine === false)) return null;
    try {
      const res = await fetch(file, { cache: opts && opts.forceRefresh ? "reload" : "default" });
      if (!res || !res.ok) return null;
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html")) return null;
      const blob = await res.blob();
      if (!blob || !blob.size) return null;
      const url = await storeAudioLocally(file, blob, ct || "audio/mpeg");
      return { url: url || file, source: "network", size: blob.size };
    } catch (_) {
      return null;
    }
  }

  // Résolution toujours locale en priorité : mémoire -> IndexedDB -> Cache API -> réseau (et sauvegarde immédiate)
  async function resolveLocalAudioUrl(file, opts) {
    if (!file) return { url: null, source: "none" };
    const localOnly = !!(opts && opts.localOnly);
    const forceRefresh = !!(opts && opts.forceRefresh);

    if (!forceRefresh && audioObjectUrls[file]) {
      audioStatus[file] = "local";
      return { url: audioObjectUrls[file], source: "memory" };
    }

    if (!forceRefresh) {
      const rec = await idbGetAudio(file);
      if (rec && rec.blob && rec.blob.size > 0) {
        const url = setObjectUrl(file, rec.blob);
        audioStatus[file] = "local";
        return { url: url || file, source: "idb", outdated: rec.version !== AUDIO_PACK_VERSION };
      }

      const cached = await cacheReadAudio(file);
      if (cached && cached.blob && cached.blob.size > 0) {
        const url = await storeAudioLocally(file, cached.blob, cached.contentType);
        return { url: url || file, source: "cache" };
      }
    }

    if (localOnly) {
      if (audioStatus[file] !== "local") audioStatus[file] = "missing";
      return { url: null, source: "none" };
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      if (audioStatus[file] !== "local") audioStatus[file] = "missing";
      return { url: null, source: "offline" };
    }

    const net = await fetchAndStoreAudio(file, { forceRefresh });
    if (net && net.url) return net;

    // Si un rafraîchissement forcé échoue hors ligne, conserver la souche locale existante
    if (forceRefresh) {
      if (audioObjectUrls[file]) {
        audioStatus[file] = "local";
        return { url: audioObjectUrls[file], source: "memory" };
      }
      const rec = await idbGetAudio(file);
      if (rec && rec.blob && rec.blob.size > 0) {
        const url = setObjectUrl(file, rec.blob);
        audioStatus[file] = "local";
        return { url: url || file, source: "idb" };
      }
      const cached = await cacheReadAudio(file);
      if (cached && cached.blob && cached.blob.size > 0) {
        const url = await storeAudioLocally(file, cached.blob, cached.contentType);
        return { url: url || file, source: "cache" };
      }
    }

    audioStatus[file] = "missing";
    return { url: null, source: "missing" };
  }

  function getLocalAudioSummary() {
    const files = getAllAudioFiles();
    const localCount = files.filter((f) => audioStatus[f] === "local").length;
    return {
      total: files.length,
      local: localCount,
      syncing: audioSyncing,
      lastSyncAt: audioLastSyncAt
    };
  }

  function ensureLocalAudioPack(opts) {
    const options = opts || {};
    if (audioSyncPromise) return audioSyncPromise;
    const files = getAllAudioFiles();
    const forceRefresh = !!options.forceRefresh;
    const notify = !!options.notify;

    audioSyncing = true;
    updateAudioBadgesInDom();

    try {
      if (navigator.storage && typeof navigator.storage.persist === "function") {
        navigator.storage.persist().catch(() => {});
      }
    } catch (_) {}

    audioSyncPromise = (async () => {
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      let downloaded = 0;
      let failed = 0;

      for (const file of files) {
        const localHit = await resolveLocalAudioUrl(file, { localOnly: true });
        const hasLocal = !!(localHit && localHit.url);
        const needsFetch = !offline && (forceRefresh || !hasLocal || localHit.outdated);
        if (needsFetch) {
          const saved = await fetchAndStoreAudio(file, { forceRefresh });
          if (saved) downloaded++;
          else if (!hasLocal) { audioStatus[file] = "missing"; failed++; }
        } else if (!hasLocal) {
          audioStatus[file] = "missing";
          failed++;
        }
        updateAudioBadgesInDom();
      }

      try {
        if (!offline && navigator.serviceWorker && navigator.serviceWorker.controller) {
          navigator.serviceWorker.controller.postMessage({ type: "FT_WARM_AUDIO", files });
        }
      } catch (_) {}

      const localCount = files.filter((f) => audioStatus[f] === "local").length;
      audioLastSyncAt = Date.now();
      audioSyncing = false;
      audioSyncPromise = null;
      updateAudioBadgesInDom();

      const summary = {
        total: files.length,
        local: localCount,
        downloaded,
        failed,
        offline,
        reason: options.reason || "auto"
      };

      if (notify) {
        notifyToast(offline ? tr().offlineNoNetToast(localCount, files.length) : tr().offlineReadyToast(localCount, files.length));
      }
      return summary;
    })().catch(() => {
      audioSyncing = false;
      audioSyncPromise = null;
      updateAudioBadgesInDom();
      return { total: files.length, local: 0, downloaded: 0, failed: files.length, offline: true };
    });

    return audioSyncPromise;
  }

  async function checkAudioFile(file) {
    if (!file) return "missing";
    if (audioStatus[file] === "local") return "local";
    audioStatus[file] = "checking";
    const res = await resolveLocalAudioUrl(file, { localOnly: false });
    if (res && res.url) return audioStatus[file] || "local";
    return "missing";
  }

  function checkAllAudioFiles(onDone) {
    return ensureLocalAudioPack({ reason: "check" }).then((res) => {
      if (typeof onDone === "function") onDone(res);
      return res;
    });
  }

  function updateAudioBadgesInDom() {
    const c = tr();
    document.querySelectorAll("[data-ft-audio-file]").forEach((el) => {
      const file = el.getAttribute("data-ft-audio-file");
      const st = audioStatus[file] || "unknown";
      el.classList.remove("ok", "pending");
      if (st === "local") {
        el.classList.add("ok");
        el.textContent = c.badgeLocal;
      } else if (st === "available") {
        el.classList.add("ok");
        el.textContent = c.badgeAvailable;
      } else if (st === "missing") {
        el.classList.add("pending");
        el.textContent = c.badgeMissing;
      } else {
        el.textContent = c.badgeChecking;
      }
    });
    const sum = getLocalAudioSummary();
    document.querySelectorAll("[data-ft-offline-badge]").forEach((el) => {
      el.classList.remove("ok", "pending");
      el.classList.add(sum.local === sum.total && sum.total > 0 ? "ok" : "pending");
      el.textContent = sum.local + "/" + sum.total;
    });
    document.querySelectorAll("[data-ft-offline-btn]").forEach((btn) => {
      btn.disabled = !!sum.syncing;
      btn.textContent = sum.syncing ? c.offlineBtnBusy : c.offlineBtn;
    });
  }

  function hideSoundStopBar() {
    try {
      const el = document.getElementById("ftSoundStopBar");
      if (el) el.remove();
    } catch (_) {}
  }

  function stopActiveSound() {
    try {
      if (activeAudio) {
        activeAudio.pause();
        activeAudio.currentTime = 0;
        activeAudio = null;
      }
    } catch (_) {}
    hideSoundStopBar();
    try {
      const ap = getNativeAlarmPlugin();
      if (ap && typeof ap.stopAlarm === "function") ap.stopAlarm();
    } catch (_) {}
    return true;
  }

  function showSoundStopBar(category) {
    try {
      hideSoundStopBar();
      const bar = document.createElement("div");
      bar.id = "ftSoundStopBar";
      bar.setAttribute("role", "alert");
      bar.style.cssText = "position:fixed;left:12px;right:12px;top:max(12px,env(safe-area-inset-top,0px));z-index:1300;background:#10222e;color:#fff;border-radius:16px;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;box-shadow:0 10px 28px rgba(0,0,0,.38);font-weight:700;font-size:14px";
      const label = document.createElement("span");
      const en = getLang() === "en";
      label.textContent = category === "reminder"
        ? (en ? "Reminder alarm ringing" : "Alarme de rappel en cours")
        : (en ? "FinTrack alert sound" : "Alerte FinTrack en cours");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = en ? "Stop" : "Arrêter";
      btn.style.cssText = "background:#c0392b;color:#fff;border:0;border-radius:12px;padding:9px 14px;font-weight:800;font-size:14px;cursor:pointer;flex:0 0 auto";
      btn.addEventListener("click", () => stopActiveSound());
      bar.appendChild(label);
      bar.appendChild(btn);
      document.body.appendChild(bar);
    } catch (_) {}
  }

  async function playCategorySound(category, opts) {
    const forcePreview = !!(opts && opts.preview);
    const prefs = getPrefs();
    if (!forcePreview && !allowsSound(prefs)) return { played: false, reason: "muted" };
    const cat = CATEGORIES[category] ? category : "ordinary";
    const soundId = (opts && opts.soundId) || prefs.sounds[cat];
    const entry = getSoundEntry(cat, soundId);

    if (entry && entry.system) {
      if (forcePreview) notifyToast(tr().systemPreviewToast);
      return { played: false, reason: "system_default" };
    }

    if (forcePreview && activeAudio && !activeAudio.paused && activeAudio._ftFile === entry.file) {
      stopActiveSound();
      return { played: false, reason: "stopped", file: entry.file };
    }

    const resolved = await resolveLocalAudioUrl(entry.file);
    updateAudioBadgesInDom();
    if (!resolved || !resolved.url) {
      if (forcePreview) notifyToast(tr().audioMissingToast(entry.file));
      return { played: false, reason: "missing_file", file: entry.file };
    }

    try {
      stopActiveSound();
      activeAudio = new Audio(resolved.url);
      activeAudio._ftFile = entry.file;
      activeAudio.preload = "auto";
      activeAudio.addEventListener("ended", () => hideSoundStopBar());
      await activeAudio.play();
      if (!forcePreview) showSoundStopBar(cat);
      if (forcePreview) notifyToast(tr().audioPlayingToast);
      return { played: true, file: entry.file, source: resolved.source };
    } catch (err) {
      // Secours direct si une URL blob est refusée par un WebView particulier
      if (resolved.url !== entry.file) {
        try {
          activeAudio = new Audio(entry.file);
          activeAudio._ftFile = entry.file;
          activeAudio.preload = "auto";
          activeAudio.addEventListener("ended", () => hideSoundStopBar());
          await activeAudio.play();
          if (!forcePreview) showSoundStopBar(cat);
          if (forcePreview) notifyToast(tr().audioPlayingToast);
          return { played: true, file: entry.file, source: "direct_fallback" };
        } catch (_) {}
      }
      hideSoundStopBar();
      if (forcePreview) notifyToast(tr().audioBlockedToast);
      return { played: false, reason: "blocked", file: entry.file };
    }
  }

  function triggerVibration(category, opts) {
    const forcePreview = !!(opts && opts.preview);
    const prefs = getPrefs();
    if (!forcePreview && !allowsVibration(prefs)) return false;
    const cat = CATEGORIES[category] ? CATEGORIES[category] : CATEGORIES.ordinary;
    const alarm = getNativeAlarmPlugin();
    if (alarm && typeof alarm.vibrate === "function") {
      try {
        alarm.vibrate({ pattern: cat.vibratePattern, category: cat.id || category });
        if (forcePreview) notifyToast(tr().vibTestedToast);
        return true;
      } catch (_) {}
    }
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
      if (forcePreview) notifyToast(tr().vibUnsupported);
      return false;
    }
    try {
      const ok = navigator.vibrate(cat.vibratePattern);
      if (forcePreview) {
        if (!ok) notifyToast(tr().vibPermDeniedToast);
        else if (isCapacitorNative() && !alarm) notifyToast(tr().vibNativeMissingToast);
        else notifyToast(tr().vibTestedToast);
      }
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
    const soundEntry = getSoundEntry(category, prefs.sounds[category]);
    const useSystemSound = !!(soundEntry && soundEntry.system);
    const soundId = (soundEntry && soundEntry.id) ? String(soundEntry.id) : (useSystemSound ? "system_default" : (CATEGORIES[category].defaultSound || "official_ordinary"));

    const alarmPlugin = getNativeAlarmPlugin();
    const localNotifPlugin = getNativeLocalNotifPlugin();
    const willUseNative = isCapacitorNative() && !!(
      (alarmPlugin && typeof alarmPlugin.show === "function") ||
      (alarmPlugin && typeof alarmPlugin.schedule === "function") ||
      (localNotifPlugin && typeof localNotifPlugin.schedule === "function")
    );

    // Sur Android natif (APK Capacitor), le son et la vibration sont gérés exclusivement
    // par la notification système native (évite le double son et les sonneries sans notification).
    if (visible && !willUseNative) {
      if (allowSound && !useSystemSound) playCategorySound(category);
      if (allowVib) triggerVibration(category);
    }

    // App en arrière-plan : relayer aussi via Web Push vers ses propres appareils (sauf si déjà issu d'un Push)
    if (!visible && !ev._fromPush && !ev.isTest && pushState.subscribed && (allowSound || allowVib)) {
      sendSelfWebPush({
        eventId,
        category,
        action: String(ev.action || "home"),
        title: String(ev.title || "FinTrack Pro"),
        body: String(ev.body || ""),
        silent: !allowSound,
        vibrate: allowVib
      });
    }

    // Notifier la bulle ronde Android native quand l'app est en arrière-plan (sans jamais exposer de montant)
    const plugin = getNativeBubblePlugin();
    if (plugin && prefs.bubbleEnabled && !visible && typeof plugin.showBubble === "function") {
      try {
        plugin.showBubble({
          eventId,
          category,
          action: String(ev.action || "notif_center"),
          unreadCount: Number(ev.unreadCount || 1)
        });
      } catch (_) {}
    }

    // Notification native Android (prioritaire dans l'APK Capacitor, indépendante de window.Notification)
    const hideDetails = !!(window.FinTrackSecurity && typeof window.FinTrackSecurity.shouldHideNotifDetails === "function" && window.FinTrackSecurity.shouldHideNotifDetails());
    const lang = getLang();
    const displayTitle = hideDetails ? "FinTrack Pro" : String(ev.title || "FinTrack Pro");
    const displayBody = hideDetails
      ? (category === "reminder"
          ? (lang === "en" ? "New scheduled reminder." : "Nouveau rappel programmé.")
          : (category === "important"
              ? (lang === "en" ? "Important alert — unlock FinTrack to view." : "Alerte importante — déverrouillez FinTrack pour consulter.")
              : (lang === "en" ? "New notification." : "Nouvelle notification.")))
      : String(ev.body || "");

    if (willUseNative) {
      const nowAt = Date.now() + 250;
      const actionStr = String(ev.action || "notif_center");
      try {
        if (alarmPlugin && typeof alarmPlugin.show === "function") {
          await alarmPlugin.show({
            id: eventId,
            eventId,
            title: displayTitle,
            body: displayBody,
            category,
            action: actionStr,
            silent: !allowSound,
            vibrate: allowVib,
            systemSound: useSystemSound,
            sound: soundId
          });
          return { shown: true, eventId, category, native: true, via: "FinTrackAlarm.show" };
        }
        if (alarmPlugin && typeof alarmPlugin.schedule === "function") {
          await alarmPlugin.schedule({
            id: eventId,
            epochMs: nowAt,
            at: nowAt,
            immediate: true,
            title: displayTitle,
            body: displayBody,
            category,
            action: actionStr,
            silent: !allowSound,
            vibrate: allowVib,
            systemSound: useSystemSound,
            sound: soundId
          });
          return { shown: true, eventId, category, native: true, via: "FinTrackAlarm.schedule" };
        }
        if (localNotifPlugin && typeof localNotifPlugin.schedule === "function") {
          await localNotifPlugin.schedule({
            notifications: [{
              id: eventIdToInt(eventId),
              title: displayTitle,
              body: displayBody,
              schedule: { at: new Date(nowAt) },
              extra: { eventId, category, action: actionStr, silent: !allowSound, vibrate: allowVib, systemSound: useSystemSound, sound: soundId }
            }]
          });
          return { shown: true, eventId, category, native: true, via: "LocalNotifications" };
        }
      } catch (nativeErr) {
        try { console.warn("FinTrack native notification error", nativeErr); } catch (_) {}
        return { shown: false, reason: "native_error", error: String(nativeErr && nativeErr.message || nativeErr || "") };
      }
    }

    // Notification système Web/PWA (avec tag unique = zéro doublon visuel + mode discret optionnel)
    if (!("Notification" in window) || Notification.permission !== "granted") {
      return { shown: false, reason: "no_permission" };
    }
    const opts = {
      body: displayBody,
      tag: "fintrack-" + eventId,
      icon: "icon-192.png",
      silent: !allowSound,
      vibrate: allowVib ? CATEGORIES[category].vibratePattern : [],
      renotify: useSystemSound && allowSound,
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
        await reg.showNotification(displayTitle, opts);
      } else {
        new Notification(displayTitle, opts);
      }
      return { shown: true, eventId, category };
    } catch (_) {
      try {
        new Notification(displayTitle, opts);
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
    const isNative = isCapacitorNative();
    const hasNativeNotifPlugin = !!(getNativeAlarmPlugin() || getNativeLocalNotifPlugin());
    if (isNative && hasNativeNotifPlugin && (!nativePermState.checked || Date.now() - nativePermState.lastCheck > 30000) && !nativePermState.checking) {
      setTimeout(() => checkNativeNotifPermission(), 40);
    }
    const perm = getEffectiveNotifPermission();
    const permLab = perm === "granted" ? c.permGranted : perm === "denied" ? c.permDenied : perm === "unsupported" ? c.permUnsupported : c.permDefault;
    const vibSupported = (isNative && !!(getNativeAlarmPlugin() && typeof getNativeAlarmPlugin().vibrate === "function")) || (typeof navigator !== "undefined" && typeof navigator.vibrate === "function");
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
      const st = entry.system ? "system" : (audioStatus[entry.file] || "unknown");
      const badgeCls = (st === "system" || st === "local" || st === "available") ? "ok" : (st === "missing" ? "pending" : "");
      const badgeTxt = st === "system" ? c.badgeSystem : (st === "local" ? c.badgeLocal : (st === "available" ? c.badgeAvailable : (st === "missing" ? c.badgeMissing : c.badgeChecking)));
      const options = list.map((s) => {
        const lab = getLang() === "en" ? s.labelEn : s.labelFr;
        return '<option value="' + escHtml(s.id) + '"' + (s.id === selectedId ? " selected" : "") + '>' + escHtml(lab) + '</option>';
      }).join("");
      return '<div class="ft-ns-cat">' +
        '<div class="ft-ns-cat-head"><b>' + escHtml(catLabel) + '</b><span class="ft-ns-badge ' + badgeCls + '"' + (entry.file ? (' data-ft-audio-file="' + escHtml(entry.file) + '"') : '') + '>' + escHtml(badgeTxt) + '</span></div>' +
        '<div class="note" style="margin:0">' + escHtml(catDesc) + '</div>' +
        '<div class="ft-ns-sound-row">' +
          '<select id="ftNotifSound_' + catId + '" data-ft-notif-sound="' + catId + '" data-ro-ok="1" aria-label="' + escHtml(catLabel) + '">' + options + '</select>' +
          '<button type="button" class="ft-ns-preview-btn" data-a="notifpreview" data-v="' + catId + '">' + escHtml(c.previewBtn) + '</button>' +
        '</div>' +
      '</div>';
    }).join("");

    const sum = getLocalAudioSummary();
    const offlineBadgeCls = sum.local === sum.total && sum.total > 0 ? "ok" : "pending";

    if (nativeBubble && (!bubblePermState.checked || Date.now() - bubblePermState.lastCheck > 30000) && !bubblePermState.checking) {
      setTimeout(() => checkBubblePermission(), 60);
    }
    const bubbleBadgeCls = nativeBubble
      ? (bubblePermState.granted ? "ok" : "pending")
      : "pending";
    const bubbleStatus = nativeBubble
      ? (!bubblePermState.checked ? c.bubbleStatusNativeChecking : (bubblePermState.granted ? c.bubbleStatusNativeOk : c.bubbleStatusNativeNeedPerm))
      : c.bubbleStatusPwa;

    const pushSupported = isPushSupported();
    let pushBadgeCls = "pending";
    let pushBadgeTxt = c.pushStatusChecking;
    if (!pushSupported) {
      pushBadgeTxt = c.pushStatusUnsupported;
    } else if (pushState.subscribed) {
      pushBadgeCls = "ok";
      pushBadgeTxt = c.pushStatusOn;
    } else if (pushState.checkedAt > 0 && !pushState.configured) {
      pushBadgeTxt = c.pushStatusUnconfigured;
    } else if (pushState.checkedAt > 0) {
      pushBadgeTxt = c.pushStatusOff;
    }
    if (pushSupported && !pushState.checking && Date.now() - pushState.checkedAt > 60000) {
      setTimeout(() => checkPushStatus(), 60);
    }

    return '<div class="sec notif-settings">' +
      '<h2>' + escHtml(c.sectionTitle) + '</h2>' +
      '<div class="blk">' +
        '<div class="row" style="margin-top:0"><span>' + escHtml(c.masterTitle) + '</span><b>' + escHtml(prefs.enabled ? c.masterOn : c.masterOff) + '</b></div>' +
        '<div class="chips" style="margin-top:10px">' +
          '<button type="button" data-a="notifenabled" data-v="1" class="' + (prefs.enabled ? "on" : "") + '">' + escHtml(c.masterOn) + '</button>' +
          '<button type="button" data-a="notifenabled" data-v="0" class="' + (!prefs.enabled ? "on" : "") + '">' + escHtml(c.masterOff) + '</button>' +
        '</div>' +
        '<div class="ft-ns-status-row"><span>' + escHtml(c.permLabel) + '</span><span class="ft-ns-badge ' + (perm === "granted" ? "ok" : perm === "denied" ? "denied" : "pending") + '">' + escHtml(permLab) + '</span></div>' +
        '<div class="note">' + escHtml(c.permNote) + '</div>' +
        (isNative && !hasNativeNotifPlugin ? '<div class="ft-ns-note-warn">' + escHtml(c.nativeNoPluginWarn) + '</div>' : '') +
        '<button type="button" class="btn alt" data-a="notifperm">' + escHtml(perm === "granted" ? c.permBtnOk : c.permBtnAsk) + '</button>' +
      '</div>' +
      '<div class="blk">' +
        '<div class="ft-ns-card-head"><b>' + escHtml(c.pushTitle) + '</b><span class="ft-ns-badge ' + pushBadgeCls + '">' + escHtml(pushBadgeTxt) + '</span></div>' +
        '<div class="note">' + escHtml(c.pushNote) + '</div>' +
        (pushSupported
          ? '<div class="ft-ns-test-row">' +
              '<button type="button" class="btn ' + (pushState.subscribed ? "alt" : "") + '" data-a="notifpush"' + (pushState.busy ? " disabled" : "") + '>' + escHtml(pushState.busy ? c.pushBusyBtn : (pushState.subscribed ? c.pushDisableBtn : c.pushEnableBtn)) + '</button>' +
              (pushState.subscribed ? '<button type="button" class="btn alt" data-a="notifpushtest"' + (pushState.busy ? " disabled" : "") + '>' + escHtml(c.pushTestBtn) + '</button>' : '') +
            '</div>'
          : '') +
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
        '<div class="ft-ns-offline-box">' +
          '<div class="ft-ns-offline-head"><b>' + escHtml(c.offlineTitle) + '</b><span class="ft-ns-badge ' + offlineBadgeCls + '" data-ft-offline-badge="1">' + sum.local + '/' + sum.total + '</span></div>' +
          '<div class="note" style="margin-top:6px">' + escHtml(c.offlineDesc) + '</div>' +
          '<button type="button" class="btn alt" style="margin-top:8px" data-a="notifsyncaudio" data-ft-offline-btn="1"' + (sum.syncing ? " disabled" : "") + '>' + escHtml(sum.syncing ? c.offlineBtnBusy : c.offlineBtn) + '</button>' +
        '</div>' +
        '<div class="ft-ns-note-warn">' + escHtml(c.audioPendingMsg) + '</div>' +
        '<div class="note">' + escHtml(c.altHint) + '</div>' +
      '</div>' +
      '<div class="blk ft-ns-bubble-card">' +
        '<div class="ft-ns-card-head"><b>' + escHtml(c.bubbleTitle) + '</b><span class="ft-ns-badge ' + bubbleBadgeCls + '">' + escHtml(bubbleStatus) + '</span></div>' +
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
    if (isCapacitorNative()) {
      document.documentElement.classList.add("ft-native-android");
      checkNativeNotifPermission();
    }

    if (navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === "function") {
      navigator.serviceWorker.addEventListener("message", (ev) => {
        const msg = ev && ev.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "FT_PUSH_EVENT" && msg.payload) {
          dispatch(Object.assign({}, msg.payload, { _fromPush: true }));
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
      const chosen = getSoundEntry(cat, sel.value);
      if (chosen && chosen.file) resolveLocalAudioUrl(chosen.file).then(() => updateAudioBadgesInDom());
      notifyToast(tr().savedToast);
      if (typeof render === "function") render();
    });

    // Préchargement immédiat de la souche audio locale (et dès le retour du réseau)
    audioCheckedStarted = true;
    ensureLocalAudioPack({ reason: "init" });
    try {
      window.addEventListener("online", () => {
        ensureLocalAudioPack({ reason: "online" });
      });
    } catch (_) {}
  }

  // --- Web Push (notifications arrière-plan / application fermée via Supabase Edge Functions) ---
  function isPushSupported() {
    try {
      return !!(
        typeof window !== "undefined" &&
        "PushManager" in window &&
        "Notification" in window &&
        navigator.serviceWorker &&
        typeof navigator.serviceWorker.ready !== "undefined"
      );
    } catch (_) { return false; }
  }

  function urlB64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const b64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function getSupabaseUrlBase() {
    try { return typeof SUPABASE_URL === "string" && SUPABASE_URL ? SUPABASE_URL.replace(/\/+$/, "") : ""; } catch (_) { return ""; }
  }

  async function fetchVapidPublicKey() {
    try {
      if (typeof window.FINTRACK_VAPID_PUBLIC_KEY === "string" && window.FINTRACK_VAPID_PUBLIC_KEY.trim().length > 20) {
        return window.FINTRACK_VAPID_PUBLIC_KEY.trim();
      }
      const base = getSupabaseUrlBase();
      if (!base || (typeof navigator !== "undefined" && navigator.onLine === false)) return null;
      const res = await fetch(base + "/functions/v1/web-push-config", { method: "GET", cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json();
      if (data && data.configured && typeof data.publicKey === "string" && data.publicKey.length > 20) {
        return data.publicKey.trim();
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  async function checkPushStatus() {
    pushState.supported = isPushSupported();
    if (!pushState.supported || pushState.checking) return pushState;
    pushState.checking = true;
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      pushState.subscribed = !!sub;
      const key = await fetchVapidPublicKey();
      pushState.publicKey = key;
      pushState.configured = !!key;
      pushState.checkedAt = Date.now();
    } catch (_) {
      pushState.checkedAt = Date.now();
    } finally {
      pushState.checking = false;
      try { if (typeof render === "function") render(); } catch (_) {}
    }
    return pushState;
  }

  async function togglePushSubscription() {
    const c = tr();
    if (!isPushSupported() || pushState.busy) return;
    if (typeof cloudUser === "undefined" || !cloudUser || typeof sbClient === "undefined" || !sbClient) {
      notifyToast(c.pushNeedLoginToast);
      return;
    }
    pushState.busy = true;
    try { if (typeof render === "function") render(); } catch (_) {}

    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        const endpoint = existing.endpoint;
        try { await existing.unsubscribe(); } catch (_) {}
        try {
          await sbClient.from("fintrack_push_subscriptions").delete().eq("user_id", cloudUser.id).eq("endpoint", endpoint);
        } catch (_) {}
        pushState.subscribed = false;
        notifyToast(c.pushDisabledToast);
        return;
      }

      if (Notification.permission === "default") {
        const p = await Notification.requestPermission();
        if (p !== "granted") { notifyToast(c.pushPermDeniedToast); return; }
      } else if (Notification.permission === "denied") {
        notifyToast(c.pushPermDeniedToast);
        return;
      }

      const key = pushState.publicKey || await fetchVapidPublicKey();
      if (!key) {
        pushState.configured = false;
        notifyToast(c.pushNeedConfigToast);
        return;
      }
      pushState.publicKey = key;
      pushState.configured = true;

      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(key)
      });
      const json = sub.toJSON();
      const hideDetails = !!(window.FinTrackSecurity && typeof window.FinTrackSecurity.shouldHideNotifDetails === "function" && window.FinTrackSecurity.shouldHideNotifDetails());
      const { error } = await sbClient.from("fintrack_push_subscriptions").upsert({
        user_id: cloudUser.id,
        endpoint: json.endpoint,
        p256dh: json.keys && json.keys.p256dh ? json.keys.p256dh : "",
        auth: json.keys && json.keys.auth ? json.keys.auth : "",
        user_agent: (navigator.userAgent || "").slice(0, 240),
        enabled: true,
        hide_details: hideDetails
      }, { onConflict: "user_id,endpoint" });
      if (error) throw error;
      pushState.subscribed = true;
      pushState.checkedAt = Date.now();
      notifyToast(c.pushEnabledToast);
    } catch (_) {
      notifyToast(c.pushNeedConfigToast);
    } finally {
      pushState.busy = false;
      try { if (typeof render === "function") render(); } catch (_) {}
    }
  }

  async function syncPushPrivacy(hideDetails) {
    try {
      if (typeof cloudUser === "undefined" || !cloudUser || typeof sbClient === "undefined" || !sbClient) return false;
      if (!pushState.subscribed) return false;
      const reg = await navigator.serviceWorker.ready;
      const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      if (!sub) return false;
      await sbClient.from("fintrack_push_subscriptions")
        .update({ hide_details: !!hideDetails })
        .eq("user_id", cloudUser.id)
        .eq("endpoint", sub.endpoint);
      return true;
    } catch (_) { return false; }
  }

  async function sendTestPush() {
    const c = tr();
    if (pushState.busy) return false;
    if (typeof cloudUser === "undefined" || !cloudUser || typeof sbClient === "undefined" || !sbClient) {
      notifyToast(c.pushNeedLoginToast);
      return false;
    }
    pushState.busy = true;
    try { if (typeof render === "function") render(); } catch (_) {}
    try {
      const { data: sessData } = await sbClient.auth.getSession();
      const token = sessData && sessData.session ? sessData.session.access_token : "";
      const base = getSupabaseUrlBase();
      if (!token || !base) { notifyToast(c.pushTestFailedToast); return false; }
      const lang = getLang();
      const res = await fetch(base + "/functions/v1/web-push-send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + token
        },
        body: JSON.stringify({
          isTest: true,
          eventId: "test-" + Date.now(),
          category: "reminder",
          action: "reminder",
          lang,
          title: lang === "en" ? "FinTrack Pro — Test Push" : "FinTrack Pro — Test Push",
          body: lang === "en" ? "Background push notifications are active on this device." : "Les notifications Push en arrière-plan sont actives sur cet appareil."
        })
      });
      if (!res.ok) { notifyToast(c.pushTestFailedToast); return false; }
      notifyToast(c.pushTestSentToast);
      return true;
    } catch (_) {
      notifyToast(c.pushTestFailedToast);
      return false;
    } finally {
      pushState.busy = false;
      try { if (typeof render === "function") render(); } catch (_) {}
    }
  }

  // --- Demande d'autorisation claire dès la connexion (PWA, Web et Android natif) ---
  let permPromptDismissed = false;
  let nativeAutoAsked = false;

  function removePermPromptBanner() {
    const el = document.getElementById("ftNotifPermBanner");
    if (el) el.remove();
  }

  function showPermPromptBanner() {
    if (permPromptDismissed || document.getElementById("ftNotifPermBanner")) return;
    if (typeof cloudUser === "undefined" || !cloudUser) return;
    const perm = getEffectiveNotifPermission();
    if (perm !== "default") return;
    const c = tr();
    const box = document.createElement("div");
    box.id = "ftNotifPermBanner";
    box.className = "ft-ns-perm-prompt";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", c.promptTitle);
    box.innerHTML =
      '<div class="ft-ns-perm-copy"><strong>' + escHtml(c.promptTitle) + '</strong><p>' + escHtml(c.promptDesc) + '</p></div>' +
      '<div class="ft-ns-perm-actions">' +
        '<button type="button" class="ft-ns-perm-allow" id="ftNotifPermAllow">' + escHtml(c.promptAllow) + '</button>' +
        '<button type="button" class="ft-ns-perm-later" id="ftNotifPermLater">' + escHtml(c.promptLater) + '</button>' +
      '</div>';
    document.body.appendChild(box);
    document.getElementById("ftNotifPermLater")?.addEventListener("click", () => {
      permPromptDismissed = true;
      removePermPromptBanner();
    });
    document.getElementById("ftNotifPermAllow")?.addEventListener("click", async () => {
      removePermPromptBanner();
      const res = await requestAllNativePermissions();
      if (res && res.notifications === "granted") {
        notifyToast(c.promptEnabledToast);
        ensurePushSubscribed().catch(() => {});
      } else if (res && res.notifications === "denied") {
        notifyToast(c.promptDeniedToast);
      }
    });
  }

  async function ensurePushSubscribed() {
    if (!isPushSupported() || pushState.busy) return false;
    if (typeof cloudUser === "undefined" || !cloudUser || typeof sbClient === "undefined" || !sbClient) return false;
    if (Notification.permission !== "granted") return false;
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      const key = pushState.publicKey || await fetchVapidPublicKey();
      if (!key) {
        pushState.configured = false;
        pushState.checkedAt = Date.now();
        return false;
      }
      pushState.publicKey = key;
      pushState.configured = true;
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlB64ToUint8Array(key)
        });
      }
      const json = sub.toJSON();
      const hideDetails = !!(window.FinTrackSecurity && typeof window.FinTrackSecurity.shouldHideNotifDetails === "function" && window.FinTrackSecurity.shouldHideNotifDetails());
      await sbClient.from("fintrack_push_subscriptions").upsert({
        user_id: cloudUser.id,
        endpoint: json.endpoint,
        p256dh: json.keys && json.keys.p256dh ? json.keys.p256dh : "",
        auth: json.keys && json.keys.auth ? json.keys.auth : "",
        user_agent: (navigator.userAgent || "").slice(0, 240),
        enabled: true,
        hide_details: hideDetails
      }, { onConflict: "user_id,endpoint" });
      pushState.subscribed = true;
      pushState.checkedAt = Date.now();
      return true;
    } catch (_) {
      return false;
    }
  }

  async function sendSelfWebPush(payload) {
    try {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
      if (typeof cloudUser === "undefined" || !cloudUser || typeof sbClient === "undefined" || !sbClient) return false;
      const { data: sessData } = await sbClient.auth.getSession();
      const token = sessData && sessData.session ? sessData.session.access_token : "";
      const base = getSupabaseUrlBase();
      if (!token || !base) return false;
      const res = await fetch(base + "/functions/v1/web-push-send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + token
        },
        body: JSON.stringify(Object.assign({ lang: getLang() }, payload))
      });
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  async function maybePromptNotificationPermission() {
    if (typeof cloudUser === "undefined" || !cloudUser) return;
    const prefs = getPrefs();
    if (!prefs.enabled) return;
    if (isCapacitorNative() && (getNativeAlarmPlugin() || getNativeLocalNotifPlugin())) {
      await checkNativeNotifPermission();
      const perm = getEffectiveNotifPermission();
      if (perm === "default" && !nativeAutoAsked) {
        nativeAutoAsked = true;
        try {
          const res = await requestAllNativePermissions();
          if (res && res.notifications === "granted") {
            ensurePushSubscribed().catch(() => {});
            return;
          }
        } catch (_) {}
      }
      if (getEffectiveNotifPermission() === "granted") {
        ensurePushSubscribed().catch(() => {});
      } else if (getEffectiveNotifPermission() === "default") {
        showPermPromptBanner();
      }
      return;
    }
    const perm = getEffectiveNotifPermission();
    if (perm === "granted") {
      ensurePushSubscribed().catch(() => {});
    } else if (perm === "default") {
      showPermPromptBanner();
    }
  }

  window.FinTrackNotifs = {
    version: "1.3.0",
    AUDIO_PACK_VERSION,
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
    stopActiveSound,
    triggerVibration,
    resolveLocalAudioUrl,
    ensureLocalAudioPack,
    getLocalAudioSummary,
    checkAllAudioFiles,
    dispatch,
    renderSettings,
    savePendingDestination,
    capturePendingFromUrl,
    consumePendingDestination,
    requestBubblePermission,
    checkBubblePermission,
    getBubbleStatus,
    checkNativePermissions,
    checkNativeNotifPermission,
    getEffectiveNotifPermission,
    requestAllNativePermissions,
    maybePromptNotificationPermission,
    ensurePushSubscribed,
    pickNativeContacts,
    pushPrefsToServiceWorker,
    checkPushStatus,
    togglePushSubscription,
    syncPushPrivacy,
    sendTestPush
  };

  window.FinTrackAndroidBridge = {
    isNativeAvailable: () => isCapacitorNative(),
    hasPlugin: (name) => !!getNativePlugin(name),
    getPlatformStatus: () => ({
      native: isCapacitorNative(),
      plugins: {
        bubble: !!getNativeBubblePlugin(),
        alarm: !!getNativeAlarmPlugin(),
        contacts: !!getNativeContactsPlugin()
      },
      overlayGranted: !!bubblePermState.granted
    }),
    checkOverlayPermission: checkBubblePermission,
    requestOverlayPermission: requestBubblePermission,
    checkPermissions: checkNativePermissions,
    requestAllPermissions: requestAllNativePermissions,
    vibrate: (category, opts) => triggerVibration(category || "ordinary", opts),
    playSound: (category, opts) => playCategorySound(category || "ordinary", opts),
    pickContacts: pickNativeContacts,
    openNotification: (action, eventId) => {
      const target = action || "notif_center";
      const signedIn = (typeof cloudUser !== "undefined" && !!cloudUser);
      if (signedIn && typeof window.FinTrackRouteNotification === "function") {
        window.FinTrackRouteNotification(target, eventId);
      } else {
        savePendingDestination(target, eventId);
      }
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initListeners, { once: true });
  } else {
    initListeners();
  }
})();
