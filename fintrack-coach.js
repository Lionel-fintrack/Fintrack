/* FinTrack Pro — Accompagnement intelligent du chauffeur & audits de paramètres
   - Détecte automatiquement les paramètres manquants ou incomplets (profil, objectif,
     prix du carburant, charges fixes, véhicule, sécurité PIN, notifications).
   - Détecte les oublis et anomalies de saisie (journée vide, km soir manquant,
     dépense anormalement élevée, dépenses > 80% de la recette, courses manquantes,
     répartition « Où est l'argent » oubliée le soir).
   - Envoie chaque jour un check/conseil d'accompagnement rotatif
     (ex. « Avez-vous détecté un bruit inhabituel aujourd'hui ? »).
   - Identifiants quotidiens/hebdomadaires/mensuels pour ne jamais harceler le chauffeur.
   - Zéro migration SQL, 100 % hors ligne, bilingue FR/EN. */
(function () {
  "use strict";

  if (window.FinTrackCoach) return;

  function isEn() {
    try { return typeof LANG === "string" && LANG === "en"; } catch (_) { return false; }
  }
  function t(fr, en) { return isEn() ? en : fr; }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }
  function ymdStr(dt) { return dt.getFullYear() + "-" + pad2(dt.getMonth() + 1) + "-" + pad2(dt.getDate()); }
  function isoWeekKey(dt) {
    const tmp = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
    tmp.setDate(tmp.getDate() + 4 - (tmp.getDay() || 7));
    const yearStart = new Date(tmp.getFullYear(), 0, 1);
    const weekNo = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
    return tmp.getFullYear() + "-W" + pad2(weekNo);
  }
  function dayOfYear(dt) {
    const start = new Date(dt.getFullYear(), 0, 0);
    return Math.floor((dt - start) / 86400000);
  }
  function fmtMoney(v) {
    try { if (typeof fmt === "function") return fmt(v); } catch (_) {}
    return Math.round(Number(v) || 0).toLocaleString(isEn() ? "en-GB" : "fr-FR") + " FCFA";
  }
  function entryGross(e) {
    if (!e) return 0;
    try {
      if (e.t === "y" && typeof ygain === "function") return Number(ygain(e)) || 0;
    } catch (_) {}
    if (e.t === "y") return (Number(e.esp) || 0) + (Number(e.bon) || 0);
    if (e.t === "h") return Number(e.pc) || 0;
    if (e.t === "hp" || e.t === "r" || e.t === "oa") return Number(e.amt) || 0;
    return 0;
  }
  function entryRides(e) {
    if (!e || e.t === "d" || e.t === "hp" || e.t === "oa") return 0;
    return Number(e.nc || e.nb || e.n || e.courses || e.count || 0) || 0;
  }
  function hasPinEnabled() {
    try {
      if (window.FinTrackSecurity && typeof window.FinTrackSecurity.hasPin === "function") {
        return Boolean(window.FinTrackSecurity.hasPin());
      }
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || "";
        if (k.includes("_sec_pin_v1_") || (k.includes("pin") && /hash|enabled|set/i.test(k))) {
          const v = localStorage.getItem(k);
          if (v && v !== "0" && v !== "false" && v !== "null") return true;
        }
      }
    } catch (_) {}
    return false;
  }
  function hasVehicleCareData(st) {
    const vc = st && st.vehicleCare;
    if (!vc || typeof vc !== "object") return Array.isArray(st && st.vehicle) && st.vehicle.length > 0;
    try {
      if (Array.isArray(vc.history) && vc.history.length > 0) return true;
      if (Array.isArray(vc.customItems) && vc.customItems.length > 0) return true;
      if (vc.items && Object.values(vc.items).some((x) => x && (x.lastCheckDate || x.lastReplaceDate || x.lastDate || x.lastCheckKm || x.lastKm || x.notes || x.note))) return true;
    } catch (_) {}
    return Array.isArray(st.vehicle) && st.vehicle.length > 0;
  }
  function hasDispatchForDay(st, day) {
    const dp = (st && st.dp) || {};
    const row = dp[day];
    if (!row || typeof row !== "object") return false;
    return Object.values(row).some((v) => Number(v) > 0);
  }
  function hasSavedForDay(st, day) {
    const ep = (st && st.ep) || {};
    const lists = [ep.dep, ep.hist, ep.ext];
    return lists.some((arr) =>
      Array.isArray(arr) && arr.some((x) => x && (x.date === day || x.d === day) && Number(x.amt || x.a || 0) > 0)
    );
  }

  // Conseils & vérifications d'accompagnement quotidien (rotatifs, jamais répétitifs)
  const DAILY_CHECKS = [
    {
      frTitle: "Check véhicule du jour",
      enTitle: "Daily vehicle check",
      frBody: "Avez-vous détecté un bruit inhabituel aujourd’hui (moteur, freins, suspension) ? Note-le vite dans Véhicule avant d’oublier !",
      enBody: "Did you hear any unusual noise today (engine, brakes, suspension)? Log it in Vehicle before you forget!",
      action: "vehicle",
      type: "coach",
    },
    {
      frTitle: "Vérification des pneus",
      enTitle: "Tire check",
      frBody: "As-tu vérifié la pression et l’état de tes pneus récemment ? Des pneus bien gonflés réduisent ta consommation de carburant.",
      enBody: "Have you checked your tire pressure and tread recently? Properly inflated tires save fuel.",
      action: "vehicle",
      type: "coach",
    },
    {
      frTitle: "Contrôle du tableau de bord",
      enTitle: "Dashboard warning check",
      frBody: "Un voyant s’est-il allumé sur ton tableau de bord aujourd’hui ? Enregistre l’alerte dans Véhicule pour suivre l’entretien.",
      enBody: "Did any warning light turn on today? Log it in Vehicle so you can track maintenance.",
      action: "vehicle",
      type: "coach",
    },
    {
      frTitle: "Petites dépenses à ne pas oublier",
      enTitle: "Small expenses check",
      frBody: "As-tu pensé à noter tes petites dépenses du jour (repas, lavage, parking, eau) ? À la fin du mois, elles pèsent lourd !",
      enBody: "Did you log today's small expenses (meals, car wash, parking, water)? They add up fast by month end!",
      action: "home",
      type: "coach",
    },
    {
      frTitle: "Sécurité & freinage",
      enTitle: "Safety & brakes check",
      frBody: "Prends 30 secondes pour vérifier tes freins, tes feux et tes essuie-glaces : ta sécurité passe avant chaque course.",
      enBody: "Take 30 seconds to check your brakes, lights and wipers: safety comes before every ride.",
      action: "vehicle",
      type: "coach",
    },
    {
      frTitle: "Pause & hydratation",
      enTitle: "Break & hydration",
      frBody: "Pense à boire de l’eau et à faire une vraie pause aujourd’hui. Un chauffeur reposé conduit mieux et gagne plus.",
      enBody: "Remember to drink water and take a real break today. A rested driver drives better and earns more.",
      action: "home",
      type: "coach",
    },
    {
      frTitle: "Analyse de tes meilleurs jours",
      enTitle: "Review your best days",
      frBody: "Jette un œil à ton Bilan cette semaine : tu repéreras vite tes jours et tes plateformes les plus rentables.",
      enBody: "Check your Summary this week to spot your most profitable days and platforms.",
      action: "bilan",
      type: "coach",
    },
    {
      frTitle: "Niveaux d’huile & refroidissement",
      enTitle: "Oil & coolant levels",
      frBody: "Quand as-tu vérifié ton niveau d’huile moteur et de liquide de refroidissement ? Un contrôle rapide évite une grosse panne.",
      enBody: "When did you last check engine oil and coolant levels? A quick check prevents costly breakdowns.",
      action: "vehicle",
      type: "coach",
    },
    {
      frTitle: "Fidélise tes clients réguliers",
      enTitle: "Follow up with regular clients",
      frBody: "Un client habituel à relancer ou un rendez-vous demain ? Programme-le dans Reminder pour ne rien rater.",
      enBody: "Have a regular client or ride tomorrow? Add a reminder so you never miss it.",
      action: "reminder",
      type: "coach",
    },
    {
      frTitle: "Fonds personnels investis",
      enTitle: "Personal funds check",
      frBody: "Si tu as avancé de l’argent de ta poche pour la voiture aujourd’hui, choisis « Fonds personnels » pour ne pas oublier de te rembourser.",
      enBody: "If you paid vehicle costs out of pocket today, mark it as Personal Funds so you remember to pay yourself back.",
      action: "home",
      type: "coach",
    },
    {
      frTitle: "Suivi carburant précis",
      enTitle: "Accurate fuel tracking",
      frBody: "Quand tu fais le plein, pense à saisir le nombre de litres mis : je calculerai ta consommation exacte aux 100 km.",
      enBody: "When you fill up, enter the liters added so I can calculate your exact L/100 km consumption.",
      action: "km",
      type: "coach",
    },
    {
      frTitle: "Prépare tes échéances à venir",
      enTitle: "Prepare upcoming bills",
      frBody: "Vérifie tes dettes et charges fixes des prochains jours pour rester serein et éviter toute mauvaise surprise.",
      enBody: "Review your upcoming debts and fixed costs for the next few days to avoid surprises.",
      action: "debt",
      type: "coach",
    },
  ];

  function getAlerts() {
    let st = null;
    try { st = typeof S !== "undefined" ? S : null; } catch (_) {}
    if (!st) return [];

    const now = new Date();
    const h = now.getHours();
    const today = ymdStr(now);
    const weekKey = isoWeekKey(now);
    const monthKey = today.slice(0, 7);
    const out = [];
    const add = (id, type, title, body, action, priority) => {
      out.push({ id: String(id), type, title, body, action, priority });
    };

    const userMeta = (() => {
      try { return (typeof cloudUser !== "undefined" && cloudUser && cloudUser.user_metadata) || {}; } catch (_) { return {}; }
    })();
    const acc = st.acc || {};
    const sets = st.settings || {};
    const entries = Array.isArray(st.entries) ? st.entries : [];
    const kmMap = (st.km && typeof st.km === "object") ? st.km : {};

    // ===============================================================
    // A. PARAMÈTRES MANQUANTS OU INCOMPLETS (rappel doux hebdo/mensuel)
    // ===============================================================
    const missingProfileFields = [];
    if (!String(userMeta.full_name || acc.name || "").trim()) missingProfileFields.push(t("nom", "name"));
    if (!String(userMeta.phone || acc.tel || "").trim()) missingProfileFields.push(t("téléphone", "phone"));
    if (!String(userMeta.city || acc.city || "").trim()) missingProfileFields.push(t("ville", "city"));
    if (!String(userMeta.country || acc.country || "").trim()) missingProfileFields.push(t("pays", "country"));
    if (missingProfileFields.length > 0) {
      add(
        "coach-profile-" + weekKey,
        "settings",
        t("Profil à compléter", "Complete your profile"),
        t("Il manque : ", "Missing: ") + missingProfileFields.join(", ") + t(". Complète ton profil pour un suivi personnalisé.", ". Complete your profile for tailored tracking."),
        "profile",
        2
      );
    }

    if (!(Number(sets.goal) > 0)) {
      add(
        "coach-goal-" + weekKey,
        "settings",
        t("Fixe ton objectif de bénéfice", "Set your profit goal"),
        t("Aucun objectif n’est encore défini. Choisis un objectif pour suivre ta progression chaque jour.", "No goal is set yet. Pick a profit goal to track your daily progress."),
        "goals",
        1
      );
    }

    if (!(Number(sets.pe) > 0) && !(Number(sets.pd) > 0)) {
      add(
        "coach-fuel-price-" + weekKey,
        "settings",
        t("Prix du carburant manquant", "Missing fuel price"),
        t("Renseigne le prix du litre (essence ou diesel) dans Réglages pour calculer automatiquement ta consommation.", "Set the price per liter in Settings so I can automatically compute your fuel usage."),
        "settings_activity",
        1
      );
    }

    if ((!Array.isArray(st.fx) || st.fx.length === 0) && entries.length >= 2) {
      add(
        "coach-fixed-costs-" + weekKey,
        "settings",
        t("Ajoute tes charges fixes", "Add your fixed costs"),
        t("Aucune charge fixe (loyer, assurance, connexion…) n’est renseignée. Ajoute-les pour connaître ton vrai bénéfice net.", "No fixed costs (rent, insurance, internet…) recorded yet. Add them to see your true net profit."),
        "projects",
        2
      );
    }

    if (!hasVehicleCareData(st)) {
      add(
        "coach-vehicle-init-" + weekKey,
        "settings",
        t("Active le suivi de ton véhicule", "Set up vehicle care"),
        t("Renseigne ta dernière vidange et l’état de tes pneus dans Véhicule : je te préviendrai avant chaque échéance.", "Log your last oil change and tire status in Vehicle so I can alert you before maintenance is due."),
        "vehicle",
        2
      );
    }

    if (!hasPinEnabled()) {
      add(
        "coach-pin-" + monthKey,
        "settings",
        t("Protège ton compte avec un PIN", "Protect your app with a PIN"),
        t("Active un code PIN à 4 chiffres dans Sécurité & confidentialité pour garder tes chiffres privés.", "Enable a 4-digit PIN in Security & privacy to keep your earnings private."),
        "settings_sec",
        2
      );
    }

    try {
      if (typeof Notification !== "undefined" && Notification.permission === "default") {
        add(
          "coach-notif-perm-" + weekKey,
          "settings",
          t("Active les notifications", "Enable notifications"),
          t("Autorise les notifications sur ce téléphone pour ne rater aucun rappel, alerte véhicule ni bilan du soir.", "Allow notifications on this phone so you never miss reminders, vehicle alerts or daily check-ins."),
          "settings_notif",
          2
        );
      }
    } catch (_) {}

    // ===============================================================
    // B. OUBLIS & ANOMALIES DE SAISIE (accompagnement en temps réel)
    // ===============================================================
    const todayEntries = entries.filter((e) => e && e.date === today);
    const todayRev = todayEntries.reduce((s, e) => s + entryGross(e), 0);
    const todayExp = todayEntries.filter((e) => e.t === "d").reduce((s, e) => s + (Number(e.amt) || 0), 0);
    const kmToday = kmMap[today] || {};

    // Journée sans aucune saisie (entre 13h et 22h)
    if (h >= 13 && h <= 22 && todayEntries.length === 0) {
      add(
        "coach-empty-day-" + today,
        "coach",
        t("Aucune opération aujourd’hui", "Nothing logged today"),
        t("Tu n’as encore rien enregistré aujourd’hui. Même une petite course ou dépense, note-la maintenant pour garder des chiffres justes !", "You haven't logged anything today yet. Even a small ride or expense helps keep your numbers accurate!"),
        "home",
        1
      );
    }

    // Kilométrage de fin manquant le soir (si départ saisi)
    if (h >= 18 && h <= 23 && kmToday.s && !kmToday.e) {
      add(
        "coach-km-end-" + today,
        "mileage",
        t("Kilométrage de fin manquant", "Missing end-of-day mileage"),
        t("Tu as saisi le départ ce matin, pense à relever le compteur de fin de journée pour calculer ta distance et ta consommation.", "You logged your starting mileage this morning. Add your ending reading to compute distance and fuel usage."),
        "km",
        1
      );
    }

    // Kilométrage identique départ / fin
    if (kmToday.s && kmToday.e && Number(kmToday.s) === Number(kmToday.e)) {
      add(
        "coach-km-zero-" + today,
        "anomaly",
        t("Vérifie ton kilométrage", "Check your mileage"),
        t("Le compteur de départ et de fin sont identiques aujourd’hui (" + kmToday.s + " km). Est-ce une erreur de saisie ?", "Start and end odometer readings are identical today (" + kmToday.s + " km). Was that a typo?"),
        "km",
        0
      );
    }

    // Pas de kilométrage depuis 3 jours (si déjà utilisé au moins une fois)
    const kmKeys = Object.keys(kmMap).sort();
    if (kmKeys.length > 0) {
      const y1 = ymdStr(new Date(now.getTime() - 86400000));
      const y2 = ymdStr(new Date(now.getTime() - 2 * 86400000));
      if (!kmMap[today]?.s && !kmMap[y1]?.s && !kmMap[y2]?.s) {
        add(
          "coach-km-gap-" + weekKey,
          "mileage",
          t("Compteur oublié depuis quelques jours", "Mileage not logged recently"),
          t("Aucun relevé kilométrique sur les 3 derniers jours. Reprends cette habitude rapide pour mieux suivre l’usure de ton véhicule.", "No odometer reading in the past 3 days. Keep this quick habit to track vehicle wear accurately."),
          "km",
          2
        );
      }
    }

    // Recette saisie sans nombre de courses
    const revWithoutRides = todayEntries.filter((e) => (e.t === "y" || e.t === "h") && entryGross(e) > 0 && entryRides(e) <= 0);
    if (revWithoutRides.length > 0) {
      add(
        "coach-missing-rides-" + today,
        "settings",
        t("Nombre de courses manquant", "Missing ride count"),
        t("Une recette du jour n’indique pas le nombre de courses. Complète-le dans l’Historique pour connaître ton gain moyen par course.", "A revenue entry today has no ride count. Update it in History to track your average per ride."),
        "history",
        2
      );
    }

    // Dépenses > 80% de la recette du jour
    if (todayRev >= 2000 && todayExp > 0 && todayExp >= todayRev * 0.8) {
      const pct = Math.round((todayExp / todayRev) * 100);
      add(
        "coach-high-exp-ratio-" + today,
        "anomaly",
        t("Dépenses élevées aujourd’hui", "High expenses today"),
        t("Tes dépenses atteignent " + pct + " % de ta recette du jour. Vérifie qu’il n’y a pas une erreur de montant ou un doublon.", "Your expenses reached " + pct + "% of today's revenue. Check for a typo or duplicate entry."),
        "history",
        1
      );
    }

    // Détection d'une dépense anormalement élevée (ex. zéro de trop)
    const expHist = entries.filter((e) => e && e.t === "d" && Number(e.amt) > 0 && e.date !== today).slice(-20);
    if (expHist.length >= 5) {
      const avgExp = expHist.reduce((s, e) => s + Number(e.amt), 0) / expHist.length;
      const huge = todayEntries.find((e) => e.t === "d" && Number(e.amt) >= 20000 && Number(e.amt) >= avgExp * 3.5);
      if (huge) {
        add(
          "coach-huge-exp-" + today + "-" + (huge.id || huge.amt),
          "anomaly",
          t("Montant inhabituel à vérifier", "Unusual amount to check"),
          t("Une dépense de " + fmtMoney(huge.amt) + " a été enregistrée aujourd’hui. Vérifie qu’il n’y a pas un zéro de trop !", "An expense of " + fmtMoney(huge.amt) + " was logged today. Double-check for an extra zero!"),
          "history",
          0
        );
      }
    }

    // Où est l'argent non renseigné le soir (19h–23h)
    if (h >= 19 && h <= 23 && todayRev > 0 && !hasDispatchForDay(st, today)) {
      add(
        "coach-dispatch-" + today,
        "coach",
        t("Où est ton argent ce soir ?", "Where is your money tonight?"),
        t("Avant de finir ta journée, indique où se trouvent tes recettes (espèces, Orange Money, MTN MoMo ou banque).", "Before wrapping up, log where your earnings are kept (cash, Orange Money, MTN MoMo or bank)."),
        "dispatch",
        1
      );
    }

    // Rappel épargne le soir si bénéfice net positif
    if (h >= 18 && h <= 23 && todayRev > todayExp && !hasSavedForDay(st, today)) {
      add(
        "coach-save-prompt-" + today,
        "coach",
        t("Pense à mettre un peu de côté", "Save a small amount today"),
        t("Ta journée est positive ! Même un petit montant transféré dans ta caisse d’épargne renforce ta sécurité.", "You're in the green today! Moving even a small amount into savings strengthens your safety net."),
        "savings",
        2
      );
    }

    // ===============================================================
    // C. CHECK D'ACCOMPAGNEMENT QUOTIDIEN ROTATIF (1 par jour dès 10h)
    // ===============================================================
    if (h >= 10 && h <= 22) {
      const tip = DAILY_CHECKS[dayOfYear(now) % DAILY_CHECKS.length];
      add(
        "coach-daily-tip-" + today,
        tip.type || "coach",
        t(tip.frTitle, tip.enTitle),
        t(tip.frBody, tip.enBody),
        tip.action || "home",
        2
      );
    }

    return out;
  }

  window.FinTrackCoach = {
    getAlerts,
  };
})();
