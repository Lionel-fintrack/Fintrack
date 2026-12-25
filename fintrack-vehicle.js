/* FinTrack Pro — Module autonome Vidange et entretien (window.FinTrackVehicle v1.0.0)
   - 100 % indépendant des recettes, dépenses, bénéfices, statistiques et du kilométrage officiel (S.km).
   - 100 % facultatif : aucune donnée mécanique n'est requise pour utiliser FinTrack Pro.
   - Zéro migration SQL : stocké additivement dans S.vehicleCare (synchronisé via fintrack_data sous RLS strict).
   - Préserve intégralement les anciennes données S.vehicle (lecture/reprise douce non destructive).
   - Surveillance, alertes et rappels 100 % internes à FinTrack (l'IA ne déclenche jamais de rappel et ne modifie rien). */
(function () {
  "use strict";

  if (window.FinTrackVehicle) return;

  const STATUS_LIST = [
    { k: "unknown", fr: "Informations non renseignées", shortFr: "Non renseigné", en: "Not provided", shortEn: "Not set", rank: 0, ico: "⚪" },
    { k: "good", fr: "Bon état", shortFr: "Bon état", en: "Good condition", shortEn: "Good", rank: 1, ico: "🟢" },
    { k: "watch", fr: "À surveiller", shortFr: "À surveiller", en: "Watch", shortEn: "Watch", rank: 2, ico: "🟡" },
    { k: "check", fr: "Vérification nécessaire", shortFr: "À vérifier", en: "Check needed", shortEn: "Check", rank: 3, ico: "🟠" },
    { k: "replace", fr: "Remplacement recommandé", shortFr: "À remplacer", en: "Replacement recommended", shortEn: "Replace", rank: 4, ico: "🔴" }
  ];

  const STATUS_MAP = Object.create(null);
  STATUS_LIST.forEach(s => { STATUS_MAP[s.k] = s; });

  const CATEGORIES = [
    {
      id: "tires", ico: "🛞", fr: "Pneus", en: "Tires",
      items: [
        { id: "tires.fl", fr: "Pneu avant gauche", en: "Front left tire" },
        { id: "tires.fr", fr: "Pneu avant droit", en: "Front right tire" },
        { id: "tires.rl", fr: "Pneu arrière gauche", en: "Rear left tire" },
        { id: "tires.rr", fr: "Pneu arrière droit", en: "Rear right tire" },
        { id: "tires.spare", fr: "Roue de secours", en: "Spare tire" }
      ]
    },
    {
      id: "brakes", ico: "🛑", fr: "Système de freinage", en: "Braking system",
      items: [
        { id: "brakes.pads_front", fr: "Plaquettes de frein avant", en: "Front brake pads" },
        { id: "brakes.pads_rear", fr: "Plaquettes de frein arrière", en: "Rear brake pads" },
        { id: "brakes.discs", fr: "Disques de frein", en: "Brake discs" },
        { id: "brakes.drums", fr: "Tambours", en: "Brake drums" },
        { id: "brakes.fluid", fr: "Liquide de frein", en: "Brake fluid" },
        { id: "brakes.hoses", fr: "Flexibles et autres composants", en: "Hoses and other components" }
      ]
    },
    {
      id: "engine", ico: "⚙️", fr: "Moteur", en: "Engine",
      items: [
        { id: "engine.timing_belt", fr: "Courroie de distribution", en: "Timing belt" },
        { id: "engine.accessory_belt", fr: "Courroie d’accessoires", en: "Accessory belt" },
        { id: "engine.spark_plugs", fr: "Bougies", en: "Spark plugs" },
        { id: "engine.gaskets", fr: "Joints", en: "Gaskets" },
        { id: "engine.other", fr: "Autres composants moteur", en: "Other engine components" }
      ]
    },
    {
      id: "oil", ico: "🛢️", fr: "Vidange et filtres", en: "Oil change & filters",
      items: [
        { id: "oil.engine_oil", fr: "Huile moteur", en: "Engine oil", metaLabelFr: "Type d’huile / viscosité (facultatif)", metaLabelEn: "Oil type / viscosity (optional)", metaPlaceholder: "Ex. 5W30 / 20W50" },
        { id: "oil.oil_filter", fr: "Filtre à huile", en: "Oil filter" },
        { id: "oil.air_filter", fr: "Filtre à air", en: "Air filter" },
        { id: "oil.fuel_filter", fr: "Filtre à carburant", en: "Fuel filter" },
        { id: "oil.cabin_filter", fr: "Filtre d’habitacle", en: "Cabin filter" }
      ]
    },
    {
      id: "electrical", ico: "🔋", fr: "Batterie et système électrique", en: "Battery & electrical",
      items: [
        { id: "electrical.battery", fr: "Batterie", en: "Battery" },
        { id: "electrical.alternator", fr: "Alternateur", en: "Alternator" },
        { id: "electrical.starter", fr: "Démarreur", en: "Starter motor" },
        { id: "electrical.connections", fr: "Connexions électriques", en: "Electrical connections" }
      ]
    },
    {
      id: "suspension", ico: "🔩", fr: "Suspension et direction", en: "Suspension & steering",
      items: [
        { id: "suspension.shocks", fr: "Amortisseurs", en: "Shock absorbers" },
        { id: "suspension.ball_joints", fr: "Rotules", en: "Ball joints" },
        { id: "suspension.tie_rods", fr: "Biellettes", en: "Tie rods / stabilizer links" },
        { id: "suspension.bushings", fr: "Silentblocs", en: "Bushings" },
        { id: "suspension.other", fr: "Autres composants de direction et suspension", en: "Other steering & suspension parts" }
      ]
    },
    {
      id: "cooling", ico: "🌡️", fr: "Refroidissement", en: "Cooling system",
      items: [
        { id: "cooling.radiator", fr: "Radiateur", en: "Radiator" },
        { id: "cooling.coolant", fr: "Liquide de refroidissement", en: "Coolant" },
        { id: "cooling.thermostat", fr: "Thermostat", en: "Thermostat" },
        { id: "cooling.hoses", fr: "Durites", en: "Cooling hoses" },
        { id: "cooling.water_pump", fr: "Pompe à eau", en: "Water pump" }
      ]
    },
    {
      id: "transmission", ico: "⚡", fr: "Transmission", en: "Transmission",
      items: [
        { id: "transmission.clutch", fr: "Embrayage", en: "Clutch" },
        { id: "transmission.gearbox", fr: "Boîte de vitesses", en: "Gearbox" },
        { id: "transmission.axles", fr: "Cardans", en: "CV joints / drive shafts" },
        { id: "transmission.fluid", fr: "Huile de transmission", en: "Transmission fluid" }
      ]
    },
    {
      id: "lights", ico: "💡", fr: "Éclairage et visibilité", en: "Lighting & visibility",
      items: [
        { id: "lights.headlights", fr: "Phares", en: "Headlights" },
        { id: "lights.taillights", fr: "Feux arrière", en: "Tail lights" },
        { id: "lights.signals", fr: "Clignotants", en: "Turn signals" },
        { id: "lights.wipers", fr: "Essuie-glaces", en: "Wipers" },
        { id: "lights.mirrors", fr: "Rétroviseurs", en: "Mirrors" }
      ]
    },
    {
      id: "exhaust", ico: "💨", fr: "Échappement", en: "Exhaust",
      items: [
        { id: "exhaust.muffler", fr: "Silencieux", en: "Muffler" },
        { id: "exhaust.pipes", fr: "Tuyaux d’échappement", en: "Exhaust pipes" },
        { id: "exhaust.mounts", fr: "Fixations", en: "Mounts / hangers" },
        { id: "exhaust.other", fr: "Autres composants", en: "Other exhaust components" }
      ]
    },
    {
      id: "other", ico: "🧰", fr: "Autres", en: "Other",
      custom: true,
      items: []
    }
  ];

  const TIRE_MAIN_IDS = ["tires.fl", "tires.fr", "tires.rl", "tires.rr"];
  const DUE_DATE_SOON_DAYS = 14;
  const DUE_KM_SOON = 500;
  const DUE_KM_URGENT = 200;

  // État UI local (jamais persisté dans S)
  let uiView = "home"; // "home" | "category" | "item" | "tireAction" | "history" | "legacy" | "addCustom"
  let activeCatId = null;
  let activeItemId = null;
  let activeTireMode = null; // "check4" | "replace" | "rotate" | "repair"
  let histFilterCat = "";
  let histFilterType = "";
  let itemDraft = null;
  let tireDraft = null;

  function isEn() {
    try { return typeof LANG === "string" && LANG === "en"; } catch (_) { return false; }
  }
  function escH(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getState() {
    try { return typeof S !== "undefined" && S ? S : null; } catch (_) { return null; }
  }
  function canPersist() {
    try { return typeof canWrite === "function" ? canWrite() : true; } catch (_) { return true; }
  }
  function persist() {
    try { if (typeof save === "function") save(); } catch (_) {}
  }
  function rerender() {
    try { if (typeof render === "function") render(); } catch (_) {}
  }
  function notifyToast(msg) {
    try { if (typeof toast === "function") toast(msg); } catch (_) {}
  }
  function todayIso() {
    try { if (typeof ymd === "function") return ymd(new Date()); } catch (_) {}
    const d = new Date();
    const p = n => (n < 10 ? "0" + n : String(n));
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function parseIso(s) {
    const p = String(s || "").split("-").map(Number);
    if (!p[0] || !p[1] || !p[2]) return null;
    return new Date(p[0], p[1] - 1, p[2]);
  }
  function daysDiffFromToday(dateStr) {
    const target = parseIso(dateStr);
    const now = parseIso(todayIso());
    if (!target || !now) return null;
    return Math.round((target - now) / 86400000);
  }
  function fmtDateShort(d) {
    if (!d) return "—";
    try { if (typeof dlab === "function") return dlab(d); } catch (_) {}
    const p = String(d).split("-");
    return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0] : String(d);
  }
  function fmtKm(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return "—";
    return Math.round(n).toLocaleString("fr-FR") + " km";
  }
  function parseOptNum(v) {
    const raw = String(v == null ? "" : v).replace(/[^\d.,]/g, "").replace(",", ".").trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }
  function uid(prefix) {
    return (prefix || "vc") + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  // Lecture SEULE du kilométrage officiel (ne modifie JAMAIS S.km)
  function getOfficialKm() {
    try {
      if (window.FinTrackActivity && typeof window.FinTrackActivity.getLatestOdometer === "function") {
        const res = window.FinTrackActivity.getLatestOdometer();
        if (res && Number(res.value) > 0) return { value: Math.round(Number(res.value)), date: res.date || "" };
      }
    } catch (_) {}
    const st = getState();
    if (!st || !st.km || typeof st.km !== "object") return { value: 0, date: "" };
    const dates = Object.keys(st.km).sort();
    for (let i = dates.length - 1; i >= 0; i--) {
      const k = st.km[dates[i]] || {};
      const e = Number(k.e) || 0;
      const s = Number(k.s) || 0;
      if (e > 0) return { value: Math.round(e), date: dates[i] };
      if (s > 0) return { value: Math.round(s), date: dates[i] };
    }
    return { value: 0, date: "" };
  }

  function cleanStatus(s) {
    return STATUS_MAP[s] ? s : "unknown";
  }

  function normalizeItem(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    return {
      status: cleanStatus(r.status),
      lastCheckDate: typeof r.lastCheckDate === "string" ? r.lastCheckDate : "",
      lastCheckKm: Number(r.lastCheckKm) > 0 ? Math.round(Number(r.lastCheckKm)) : null,
      lastReplaceDate: typeof r.lastReplaceDate === "string" ? r.lastReplaceDate : "",
      lastReplaceKm: Number(r.lastReplaceKm) > 0 ? Math.round(Number(r.lastReplaceKm)) : null,
      nextCheckDate: typeof r.nextCheckDate === "string" ? r.nextCheckDate : "",
      nextCheckKm: Number(r.nextCheckKm) > 0 ? Math.round(Number(r.nextCheckKm)) : null,
      notes: typeof r.notes === "string" ? r.notes.slice(0, 600) : "",
      meta: typeof r.meta === "string" ? r.meta.slice(0, 120) : "",
      updatedAt: Number(r.updatedAt) || 0
    };
  }

  function ensureState() {
    const st = getState();
    if (!st) return null;
    if (!st.vehicleCare || typeof st.vehicleCare !== "object" || Array.isArray(st.vehicleCare)) {
      st.vehicleCare = {
        schemaVersion: 1,
        items: {},
        customItems: [],
        history: [],
        legacyMigrated: false
      };
    }
    const vc = st.vehicleCare;
    vc.schemaVersion = 1;
    if (!vc.items || typeof vc.items !== "object" || Array.isArray(vc.items)) vc.items = {};
    if (!Array.isArray(vc.customItems)) vc.customItems = [];
    if (!Array.isArray(vc.history)) vc.history = [];
    if (typeof vc.legacyMigrated !== "boolean") vc.legacyMigrated = false;

    // Reprise douce & non destructive de la dernière vidange S.vehicle (sans jamais modifier ni supprimer S.vehicle)
    if (!vc.legacyMigrated) {
      const legacy = Array.isArray(st.vehicle) ? st.vehicle : [];
      if (legacy.length > 0 && !vc.items["oil.engine_oil"]) {
        const services = legacy
          .filter(x => x && x.kind === "service")
          .slice()
          .sort((a, b) => (String(b.date || "").localeCompare(String(a.date || ""))) || ((Number(b.km) || 0) - (Number(a.km) || 0)));
        if (services.length > 0) {
          const last = services[0];
          vc.items["oil.engine_oil"] = normalizeItem({
            status: "good",
            lastReplaceDate: typeof last.date === "string" ? last.date : "",
            lastReplaceKm: Number(last.km) > 0 ? Math.round(Number(last.km)) : null,
            nextCheckKm: Number(last.nextKm) > 0 ? Math.round(Number(last.nextKm)) : null,
            meta: last.oil ? String(last.oil).slice(0, 80) : "",
            notes: isEn() ? "Imported from previous oil change log." : "Repris depuis l’ancien carnet de vidange.",
            updatedAt: Date.now()
          });
          vc.history.push({
            id: "legacy_oil_" + String(last.id || "0"),
            type: "replace",
            itemIds: ["oil.engine_oil"],
            date: typeof last.date === "string" ? last.date : "",
            km: Number(last.km) > 0 ? Math.round(Number(last.km)) : null,
            statusAfter: "good",
            note: (last.oil ? "Huile " + last.oil + " — " : "") + (isEn() ? "Previous oil change record" : "Ancienne vidange reprise (lecture seule dans l’ancien carnet)"),
            legacy: true,
            createdAt: Date.now()
          });
        }
      }
      vc.legacyMigrated = true;
    }

    return vc;
  }

  function getCategory(catId) {
    return CATEGORIES.find(c => c.id === catId) || null;
  }

  function getCategoryItems(catId) {
    const vc = ensureState();
    const cat = getCategory(catId);
    if (!cat) return [];
    if (cat.custom) {
      return (vc ? vc.customItems : []).map(c => ({
        id: c.id,
        fr: c.label,
        en: c.label,
        custom: true,
        catId: "other"
      }));
    }
    return cat.items.map(it => Object.assign({ catId: cat.id, custom: false }, it));
  }

  function getAllItems() {
    const out = [];
    CATEGORIES.forEach(c => {
      getCategoryItems(c.id).forEach(it => out.push(it));
    });
    return out;
  }

  function findItemMeta(itemId) {
    for (let i = 0; i < CATEGORIES.length; i++) {
      const items = getCategoryItems(CATEGORIES[i].id);
      const hit = items.find(x => x.id === itemId);
      if (hit) return { item: hit, category: CATEGORIES[i] };
    }
    return null;
  }

  function getItemLabel(it) {
    return isEn() ? (it.en || it.fr) : it.fr;
  }

  function getCatLabel(cat) {
    return isEn() ? (cat.en || cat.fr) : cat.fr;
  }

  function getStatusInfo(k) {
    return STATUS_MAP[cleanStatus(k)] || STATUS_MAP.unknown;
  }

  function getItemState(itemId) {
    const vc = ensureState();
    if (!vc || !vc.items[itemId]) return normalizeItem({});
    return normalizeItem(vc.items[itemId]);
  }

  function getItemHistory(itemId) {
    const vc = ensureState();
    if (!vc) return [];
    return vc.history
      .filter(h => h && Array.isArray(h.itemIds) && h.itemIds.includes(itemId))
      .slice()
      .sort((a, b) => (String(b.date || "").localeCompare(String(a.date || ""))) || ((Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)));
  }

  function evaluateItemDue(itemId, officialKmVal) {
    const st = getItemState(itemId);
    const flags = {
      overdueDate: false,
      soonDate: false,
      overdueKm: false,
      urgentKm: false,
      soonKm: false,
      daysRemaining: null,
      kmRemaining: null
    };
    if (st.nextCheckDate) {
      const diff = daysDiffFromToday(st.nextCheckDate);
      flags.daysRemaining = diff;
      if (diff !== null) {
        if (diff < 0) flags.overdueDate = true;
        else if (diff <= DUE_DATE_SOON_DAYS) flags.soonDate = true;
      }
    }
    if (st.nextCheckKm && officialKmVal > 0) {
      const rem = st.nextCheckKm - officialKmVal;
      flags.kmRemaining = rem;
      if (rem <= 0) flags.overdueKm = true;
      else if (rem <= DUE_KM_URGENT) flags.urgentKm = true;
      else if (rem <= DUE_KM_SOON) flags.soonKm = true;
    }
    flags.isOverdue = flags.overdueDate || flags.overdueKm;
    flags.isSoon = !flags.isOverdue && (flags.soonDate || flags.urgentKm || flags.soonKm);
    return flags;
  }

  function getCategorySummary(catId, officialKmVal) {
    const items = getCategoryItems(catId);
    let worst = "unknown";
    let worstRank = 0;
    let filled = 0;
    let attention = 0;
    let overdue = 0;
    let soon = 0;
    items.forEach(it => {
      const data = getItemState(it.id);
      const due = evaluateItemDue(it.id, officialKmVal);
      const info = getStatusInfo(data.status);
      if (data.status !== "unknown" || data.lastCheckDate || data.lastReplaceDate || data.nextCheckDate || data.nextCheckKm) {
        filled++;
      }
      if (info.rank > worstRank) {
        worstRank = info.rank;
        worst = info.k;
      }
      if (due.isOverdue) {
        overdue++;
        if (STATUS_MAP.replace.rank > worstRank) { worstRank = STATUS_MAP.replace.rank; worst = "replace"; }
      } else if (due.isSoon) {
        soon++;
        if (STATUS_MAP.check.rank > worstRank) { worstRank = STATUS_MAP.check.rank; worst = "check"; }
      }
      if (data.status === "watch" || data.status === "check" || data.status === "replace" || due.isOverdue || due.isSoon) {
        attention++;
      }
    });
    return { total: items.length, filled, attention, overdue, soon, status: worst };
  }

  function getGlobalSummary() {
    const off = getOfficialKm();
    const all = getAllItems();
    const counts = { good: 0, watch: 0, check: 0, replace: 0, unknown: 0 };
    let overdue = 0;
    let soon = 0;
    const alerts = getAlerts();
    all.forEach(it => {
      const data = getItemState(it.id);
      counts[cleanStatus(data.status)]++;
      const due = evaluateItemDue(it.id, off.value);
      if (due.isOverdue) overdue++;
      else if (due.isSoon) soon++;
    });
    return {
      officialKm: off.value,
      officialKmDate: off.date,
      totalItems: all.length,
      counts,
      overdue,
      soon,
      alerts
    };
  }

  // Surveillance & alertes 100 % internes à FinTrack (branché sur getFinTrackAlerts())
  function getAlerts() {
    const vc = ensureState();
    if (!vc) return [];
    const en = isEn();
    const off = getOfficialKm();
    const out = [];
    getAllItems().forEach(it => {
      const data = getItemState(it.id);
      const label = getItemLabel(it);
      const due = evaluateItemDue(it.id, off.value);

      if (due.overdueKm) {
        out.push({
          id: "veh-km-over-" + it.id + "-" + data.nextCheckKm,
          type: "vehicle",
          severity: "urgent",
          priority: 0,
          itemId: it.id,
          title: en ? "Overdue maintenance (mileage)" : "Entretien en retard (kilométrage)",
          body: en
            ? label + ": target " + fmtKm(data.nextCheckKm) + " reached (current odometer " + fmtKm(off.value) + ")."
            : label + " : échéance " + fmtKm(data.nextCheckKm) + " atteinte (compteur actuel " + fmtKm(off.value) + ").",
          action: "vehicle"
        });
      } else if (due.urgentKm) {
        out.push({
          id: "veh-km-200-" + it.id + "-" + data.nextCheckKm,
          type: "vehicle",
          severity: "warn",
          priority: 1,
          itemId: it.id,
          title: en ? "Upcoming maintenance (< 200 km)" : "Échéance proche (< 200 km)",
          body: en
            ? label + ": " + fmtKm(due.kmRemaining) + " remaining before " + fmtKm(data.nextCheckKm) + "."
            : label + " : plus que " + fmtKm(due.kmRemaining) + " avant " + fmtKm(data.nextCheckKm) + ".",
          action: "vehicle"
        });
      } else if (due.soonKm) {
        out.push({
          id: "veh-km-500-" + it.id + "-" + data.nextCheckKm,
          type: "vehicle",
          severity: "info",
          priority: 1,
          itemId: it.id,
          title: en ? "Upcoming maintenance (< 500 km)" : "Entretien à prévoir (< 500 km)",
          body: en
            ? label + ": " + fmtKm(due.kmRemaining) + " remaining before " + fmtKm(data.nextCheckKm) + "."
            : label + " : " + fmtKm(due.kmRemaining) + " restants avant " + fmtKm(data.nextCheckKm) + ".",
          action: "vehicle"
        });
      }

      if (due.overdueDate) {
        const dLate = Math.abs(due.daysRemaining || 0);
        out.push({
          id: "veh-date-over-" + it.id + "-" + data.nextCheckDate,
          type: "vehicle",
          severity: "urgent",
          priority: 0,
          itemId: it.id,
          title: en ? "Overdue vehicle check" : "Vérification en retard",
          body: en
            ? label + ": check date " + fmtDateShort(data.nextCheckDate) + " passed (" + dLate + " day(s) ago)."
            : label + " : date prévue dépassée de " + dLate + " jour(s) (" + fmtDateShort(data.nextCheckDate) + ").",
          action: "vehicle"
        });
      } else if (due.soonDate) {
        const dLeft = due.daysRemaining || 0;
        out.push({
          id: "veh-date-soon-" + it.id + "-" + data.nextCheckDate,
          type: "vehicle",
          severity: "info",
          priority: 1,
          itemId: it.id,
          title: en ? "Upcoming vehicle check" : "Vérification à prévoir",
          body: en
            ? label + ": scheduled in " + dLeft + " day(s) (" + fmtDateShort(data.nextCheckDate) + ")."
            : label + " : prévue " + (dLeft === 0 ? "aujourd’hui" : "dans " + dLeft + " jour(s)") + " (" + fmtDateShort(data.nextCheckDate) + ").",
          action: "vehicle"
        });
      }

      if (data.status === "replace") {
        out.push({
          id: "veh-st-replace-" + it.id + "-" + (data.updatedAt || "0"),
          type: "vehicle",
          severity: "urgent",
          priority: 0,
          itemId: it.id,
          title: en ? "Replacement recommended" : "Remplacement recommandé",
          body: en
            ? label + " is marked for replacement. Confirm once replaced."
            : label + " est marqué à remplacer. Confirme l’intervention une fois effectuée.",
          action: "vehicle"
        });
      } else if (data.status === "check") {
        out.push({
          id: "veh-st-check-" + it.id + "-" + (data.updatedAt || "0"),
          type: "vehicle",
          severity: "warn",
          priority: 1,
          itemId: it.id,
          title: en ? "Vehicle check needed" : "Vérification nécessaire",
          body: en
            ? label + " requires an inspection."
            : label + " nécessite une vérification.",
          action: "vehicle"
        });
      }
    });
    return out.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  }

  // Mutations strictement internes à S.vehicleCare (jamais S.entries ni S.km)
  function saveItemUpdate(itemId, patch, logEntry) {
    if (!canPersist()) return false;
    const vc = ensureState();
    if (!vc || !itemId) return false;
    const cur = getItemState(itemId);
    const next = normalizeItem(Object.assign({}, cur, patch || {}, { updatedAt: Date.now() }));
    vc.items[itemId] = next;
    if (logEntry) {
      vc.history.push(Object.assign({
        id: uid("vh"),
        itemIds: [itemId],
        date: todayIso(),
        km: null,
        statusAfter: next.status,
        note: "",
        createdAt: Date.now()
      }, logEntry));
    }
    persist();
    return true;
  }

  function addCustomItem(label) {
    if (!canPersist()) return null;
    const vc = ensureState();
    const clean = String(label || "").trim().slice(0, 80);
    if (!vc || !clean) return null;
    const item = { id: "custom." + uid("it"), label: clean, createdAt: Date.now() };
    vc.customItems.push(item);
    vc.items[item.id] = normalizeItem({ status: "unknown", updatedAt: Date.now() });
    persist();
    return item;
  }

  function deleteCustomItem(itemId) {
    if (!canPersist()) return false;
    const vc = ensureState();
    if (!vc) return false;
    const ix = vc.customItems.findIndex(x => x.id === itemId);
    if (ix < 0) return false;
    vc.customItems.splice(ix, 1);
    delete vc.items[itemId];
    persist();
    return true;
  }

  function applyTireAction(mode, selectedIds, payload) {
    if (!canPersist()) return { ok: false, error: "readonly" };
    const vc = ensureState();
    if (!vc) return { ok: false, error: "nostate" };
    const date = payload.date || todayIso();
    const km = parseOptNum(payload.km);
    const status = cleanStatus(payload.status || (mode === "replace" ? "good" : "unknown"));
    const note = String(payload.note || "").trim().slice(0, 400);
    const nextCheckDate = payload.nextCheckDate || "";
    const nextCheckKm = parseOptNum(payload.nextCheckKm);

    if (mode === "rotate") {
      const a = payload.posA;
      const b = payload.posB;
      if (!a || !b || a === b || !TIRE_MAIN_IDS.includes(a) || !TIRE_MAIN_IDS.includes(b)) {
        return { ok: false, error: "invalid_positions" };
      }
      const dataA = getItemState(a);
      const dataB = getItemState(b);
      // Permutation explicite : chaque pneu garde son historique de remplacement/vérification et échange de position
      vc.items[a] = normalizeItem(Object.assign({}, dataB, {
        lastCheckDate: date,
        lastCheckKm: km !== null ? km : dataB.lastCheckKm,
        updatedAt: Date.now()
      }));
      vc.items[b] = normalizeItem(Object.assign({}, dataA, {
        lastCheckDate: date,
        lastCheckKm: km !== null ? km : dataA.lastCheckKm,
        updatedAt: Date.now()
      }));
      vc.history.push({
        id: uid("vh"),
        type: "rotation",
        itemIds: [a, b],
        fromPosition: a,
        toPosition: b,
        date,
        km,
        statusAfter: "",
        note: note || (isEn() ? "Tire rotation" : "Permutation des pneus"),
        createdAt: Date.now()
      });
      persist();
      return { ok: true };
    }

    const targets = Array.isArray(selectedIds)
      ? selectedIds.filter(id => id.startsWith("tires."))
      : [];
    if (!targets.length) return { ok: false, error: "no_tires" };

    // Chaque pneu est mis à jour INDÉPENDAMMENT : remplacer 1 pneu ne touche JAMAIS les 3 autres.
    targets.forEach(id => {
      const cur = getItemState(id);
      const patch = { updatedAt: Date.now() };
      if (mode === "check4") {
        patch.lastCheckDate = date;
        if (km !== null) patch.lastCheckKm = km;
        if (payload.status) patch.status = status;
        if (nextCheckDate) patch.nextCheckDate = nextCheckDate;
        if (nextCheckKm !== null) patch.nextCheckKm = nextCheckKm;
      } else if (mode === "replace") {
        patch.lastReplaceDate = date;
        if (km !== null) patch.lastReplaceKm = km;
        patch.lastCheckDate = date;
        if (km !== null) patch.lastCheckKm = km;
        patch.status = payload.status ? status : "good";
        if (nextCheckDate) patch.nextCheckDate = nextCheckDate;
        if (nextCheckKm !== null) patch.nextCheckKm = nextCheckKm;
      } else if (mode === "repair") {
        patch.lastCheckDate = date;
        if (km !== null) patch.lastCheckKm = km;
        if (payload.status) patch.status = status;
      }
      if (note) patch.notes = note;
      vc.items[id] = normalizeItem(Object.assign({}, cur, patch));
    });

    vc.history.push({
      id: uid("vh"),
      type: mode === "check4" ? "check" : mode === "replace" ? "replace" : "repair",
      itemIds: targets.slice(),
      date,
      km,
      statusAfter: mode === "replace" ? (payload.status ? status : "good") : (payload.status ? status : ""),
      note,
      createdAt: Date.now()
    });
    persist();
    return { ok: true, count: targets.length };
  }

  function deleteHistoryEntry(histId) {
    if (!canPersist()) return false;
    const vc = ensureState();
    if (!vc) return false;
    const ix = vc.history.findIndex(x => x && x.id === histId);
    if (ix < 0) return false;
    vc.history.splice(ix, 1);
    persist();
    return true;
  }

  // Résumé compact EN LECTURE SEULE pour FinTrack Pro AI (aucune PII, aucune écriture)
  function getAiSummary() {
    const vc = ensureState();
    if (!vc) return null;
    const off = getOfficialKm();
    const categories = CATEGORIES.map(c => {
      const sum = getCategorySummary(c.id, off.value);
      return { id: c.id, name: c.fr, total: sum.total, filled: sum.filled, status: sum.status, overdue: sum.overdue, soon: sum.soon };
    });
    const tires = getCategoryItems("tires").map(t => {
      const d = getItemState(t.id);
      return {
        id: t.id,
        position: t.fr,
        status: d.status,
        lastCheckDate: d.lastCheckDate || null,
        lastCheckKm: d.lastCheckKm,
        lastReplaceDate: d.lastReplaceDate || null,
        lastReplaceKm: d.lastReplaceKm,
        nextCheckDate: d.nextCheckDate || null,
        nextCheckKm: d.nextCheckKm
      };
    });
    const attention = [];
    const unknown = [];
    getAllItems().forEach(it => {
      const d = getItemState(it.id);
      const due = evaluateItemDue(it.id, off.value);
      if (d.status === "unknown" && !d.lastCheckDate && !d.lastReplaceDate && !d.nextCheckDate && !d.nextCheckKm) {
        unknown.push(it.fr);
      } else if (d.status === "watch" || d.status === "check" || d.status === "replace" || due.isOverdue || due.isSoon) {
        attention.push({
          name: it.fr,
          status: d.status,
          overdue: due.isOverdue,
          soon: due.isSoon,
          nextCheckDate: d.nextCheckDate || null,
          nextCheckKm: d.nextCheckKm,
          notes: d.notes ? d.notes.slice(0, 120) : undefined
        });
      }
    });
    const recentHistory = vc.history
      .slice()
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
      .slice(0, 10)
      .map(h => ({
        date: h.date,
        type: h.type,
        km: h.km,
        items: (h.itemIds || []).map(id => {
          const m = findItemMeta(id);
          return m ? m.item.fr : id;
        }),
        note: h.note ? String(h.note).slice(0, 100) : undefined
      }));
    return {
      officialOdometerKm: off.value || null,
      officialOdometerDate: off.date || null,
      categories,
      tires,
      itemsNeedingAttention: attention.slice(0, 25),
      unrecordedItemsCount: unknown.length,
      unrecordedItemsSample: unknown.slice(0, 25),
      recentHistory
    };
  }

  // --- Rendu UI ---
  function badgeHtml(statusKey, compact) {
    const info = getStatusInfo(statusKey);
    const label = isEn()
      ? (compact ? info.shortEn : info.en)
      : (compact ? info.shortFr : info.fr);
    return '<span class="ft-veh-badge st-' + info.k + '">' + info.ico + ' ' + escH(label) + '</span>';
  }

  function typeLabel(t) {
    const en = isEn();
    if (t === "replace") return en ? "Replacement" : "Remplacement";
    if (t === "repair") return en ? "Repair" : "Réparation";
    if (t === "rotation") return en ? "Rotation" : "Permutation";
    return en ? "Check" : "Vérification";
  }

  function renderHome() {
    const en = isEn();
    const st = getState();
    const sum = getGlobalSummary();
    const legacyCount = st && Array.isArray(st.vehicle) ? st.vehicle.length : 0;

    const topAlerts = sum.alerts.slice(0, 4);
    const alertsHtml = topAlerts.length
      ? '<div class="sec"><h2>' + escH(en ? "Attention & upcoming deadlines" : "Points d’attention et échéances") + '</h2>' +
          '<div class="ft-veh-alert-list">' +
          topAlerts.map(a =>
            '<div class="ft-veh-alert sev-' + a.severity + '"><b>' + escH(a.title) + '</b><br>' + escH(a.body) +
            '<div style="margin-top:4px"><button type="button" class="del" data-a="vcopenitem" data-v="' + escH(a.itemId) + '">' + escH(en ? "Open item" : "Voir la fiche") + '</button></div></div>'
          ).join("") +
          '</div></div>'
      : "";

    const catCards = CATEGORIES.map(cat => {
      const cs = getCategorySummary(cat.id, sum.officialKm);
      const countTxt = cat.custom && cs.total === 0
        ? (en ? "Add custom items" : "Ajouter des éléments libres")
        : (cs.filled + "/" + cs.total + (en ? " tracked" : " renseigné(s)") +
          (cs.overdue ? " · " + cs.overdue + (en ? " overdue" : " en retard") : (cs.attention ? " · " + cs.attention + (en ? " to watch" : " à suivre") : "")));
      return '<button type="button" class="ft-veh-cat-card st-' + cs.status + '" data-a="vcopencat" data-v="' + cat.id + '">' +
        '<div class="ft-veh-cat-head"><span class="ft-veh-cat-ico" aria-hidden="true">' + cat.ico + '</span>' + badgeHtml(cs.status, true) + '</div>' +
        '<div class="ft-veh-cat-name">' + escH(getCatLabel(cat)) + '</div>' +
        '<div class="ft-veh-cat-meta">' + escH(countTxt) + '</div>' +
      '</button>';
    }).join("");

    return '<div class="ft-veh-wrap">' +
      '<h1>' + escH(en ? "Oil change & maintenance" : "Vidange et entretien") + '</h1>' +
      '<div class="sec">' +
        '<div class="row" style="margin:0"><h2 style="margin:0">' + escH(en ? "Vehicle overview" : "Vue générale du véhicule") + '</h2>' +
        '<span class="note" style="margin:0">' + (sum.officialKm ? fmtKm(sum.officialKm) : (en ? "No odometer yet" : "Compteur non relevé")) + '</span></div>' +
        '<div class="ft-veh-kpi-grid">' +
          '<div class="ft-veh-kpi ' + (sum.overdue > 0 ? "danger" : "") + '"><span class="ft-veh-kpi-lbl">' + escH(en ? "Overdue" : "En retard") + '</span><span class="ft-veh-kpi-val">' + sum.overdue + '</span><span class="ft-veh-kpi-sub">' + escH(en ? "deadlines passed" : "échéance(s) dépassée(s)") + '</span></div>' +
          '<div class="ft-veh-kpi ' + (sum.soon > 0 ? "warn" : "") + '"><span class="ft-veh-kpi-lbl">' + escH(en ? "Coming soon" : "Prochaines échéances") + '</span><span class="ft-veh-kpi-val">' + sum.soon + '</span><span class="ft-veh-kpi-sub">' + escH(en ? "≤ 14 d or ≤ 500 km" : "≤ 14 j ou ≤ 500 km") + '</span></div>' +
          '<div class="ft-veh-kpi ' + ((sum.counts.check + sum.counts.replace + sum.counts.watch) > 0 ? "warn" : "") + '"><span class="ft-veh-kpi-lbl">' + escH(en ? "To watch / check" : "À surveiller / vérifier") + '</span><span class="ft-veh-kpi-val">' + (sum.counts.watch + sum.counts.check + sum.counts.replace) + '</span><span class="ft-veh-kpi-sub">' + escH(en ? "items flagged" : "élément(s) signalé(s)") + '</span></div>' +
          '<div class="ft-veh-kpi ok"><span class="ft-veh-kpi-lbl">' + escH(en ? "Good condition" : "Bon état") + '</span><span class="ft-veh-kpi-val">' + sum.counts.good + '</span><span class="ft-veh-kpi-sub">' + escH(sum.counts.unknown + (en ? " not set" : " non renseigné(s)")) + '</span></div>' +
        '</div>' +
        '<div class="note">' + escH(en
          ? "Optional standalone module: never changes your revenues, expenses, profits, or official odometer."
          : "Module facultatif et indépendant : il ne modifie jamais vos recettes, dépenses, bénéfices ni le kilométrage officiel.") + '</div>' +
        '<div class="ft-veh-quick-grid">' +
          '<button type="button" class="btn alt" data-a="vcview" data-v="history">' + escH(en ? "Maintenance log" : "Historique mécanique") + '</button>' +
          (legacyCount > 0
            ? '<button type="button" class="btn alt" data-a="vcview" data-v="legacy">' + escH(en ? "Legacy log (" + legacyCount + ")" : "Ancien historique (" + legacyCount + ")") + '</button>'
            : '<button type="button" class="btn alt" data-a="vcopencat" data-v="other">' + escH(en ? "+ Add custom item" : "+ Élément libre") + '</button>') +
        '</div>' +
      '</div>' +
      alertsHtml +
      '<div class="sec"><h2>' + escH(en ? "Vehicle categories" : "Catégories du véhicule") + '</h2><div class="ft-veh-cat-grid">' + catCards + '</div></div>' +
    '</div>';
  }

  function renderCategory() {
    const en = isEn();
    const cat = getCategory(activeCatId);
    if (!cat) { uiView = "home"; return renderHome(); }
    const off = getOfficialKm();
    const items = getCategoryItems(cat.id);

    const tirePanel = cat.id === "tires"
      ? '<div class="sec"><h2>' + escH(en ? "Individual tire tracking" : "Suivi individuel des pneus") + '</h2>' +
          '<div class="ft-veh-tire-diagram">' +
          items.map(it => {
            const d = getItemState(it.id);
            const spareCls = it.id === "tires.spare" ? " ft-veh-tire-spare" : "";
            const sub = d.lastReplaceDate
              ? (en ? "Replaced: " : "Remplacé : ") + fmtDateShort(d.lastReplaceDate) + (d.lastReplaceKm ? " · " + fmtKm(d.lastReplaceKm) : "")
              : (d.lastCheckDate
                ? (en ? "Checked: " : "Vérifié : ") + fmtDateShort(d.lastCheckDate)
                : (en ? "Not recorded yet" : "Non renseigné"));
            return '<button type="button" class="ft-veh-tire-slot st-' + d.status + spareCls + '" data-a="vcopenitem" data-v="' + it.id + '">' +
              '<div class="ft-veh-item-top"><span class="ft-veh-item-title">' + escH(getItemLabel(it)) + '</span>' + badgeHtml(d.status, true) + '</div>' +
              '<span class="ft-veh-item-sub">' + escH(sub) + '</span>' +
            '</button>';
          }).join("") +
          '</div>' +
          '<div class="ft-veh-quick-grid">' +
            '<button type="button" class="btn alt" data-a="vctiremode" data-v="check4">' + escH(en ? "Check all 4 tires" : "Vérifier les 4 pneus") + '</button>' +
            '<button type="button" class="btn alt" data-a="vctiremode" data-v="replace">' + escH(en ? "Replace 1–4 tires" : "Remplacer 1 à 4 pneus") + '</button>' +
            '<button type="button" class="btn alt" data-a="vctiremode" data-v="rotate">' + escH(en ? "Tire rotation" : "Permutation") + '</button>' +
            '<button type="button" class="btn alt" data-a="vctiremode" data-v="repair">' + escH(en ? "Tire repair" : "Réparation") + '</button>' +
          '</div>' +
          '<div class="note">' + escH(en ? "Replacing one tire never updates the other three automatically." : "Le remplacement d’un seul pneu ne modifie jamais automatiquement les trois autres.") + '</div>' +
        '</div>'
      : "";

    const rowsHtml = items.length
      ? '<div class="ft-veh-item-list">' + items.map(it => {
          const d = getItemState(it.id);
          const due = evaluateItemDue(it.id, off.value);
          const lines = [];
          if (d.lastCheckDate) lines.push((en ? "Checked: " : "Vérifié : ") + fmtDateShort(d.lastCheckDate) + (d.lastCheckKm ? " · " + fmtKm(d.lastCheckKm) : ""));
          if (d.lastReplaceDate) lines.push((en ? "Replaced: " : "Remplacé : ") + fmtDateShort(d.lastReplaceDate) + (d.lastReplaceKm ? " · " + fmtKm(d.lastReplaceKm) : ""));
          if (d.nextCheckDate) lines.push((en ? "Next date: " : "Prochaine date : ") + fmtDateShort(d.nextCheckDate));
          if (d.nextCheckKm) lines.push((en ? "Next km: " : "Prochain km : ") + fmtKm(d.nextCheckKm));
          const dueBadge = due.isOverdue
            ? ' <span class="ft-veh-badge st-replace">' + escH(en ? "Overdue" : "En retard") + '</span>'
            : due.isSoon
              ? ' <span class="ft-veh-badge st-check">' + escH(en ? "Due soon" : "Bientôt") + '</span>'
              : "";
          return '<button type="button" class="ft-veh-item-row" data-a="vcopenitem" data-v="' + escH(it.id) + '">' +
            '<div class="ft-veh-item-top"><span class="ft-veh-item-title">' + escH(getItemLabel(it)) + '</span><span>' + badgeHtml(d.status, true) + dueBadge + '</span></div>' +
            '<div class="ft-veh-item-sub">' + escH(lines.length ? lines.join(" · ") : (en ? "No info recorded yet — tap to update." : "Aucune information enregistrée — touche pour compléter.")) + '</div>' +
          '</button>';
        }).join("") + '</div>'
      : '<div class="ft-veh-empty">' + escH(en ? "No custom item yet." : "Aucun élément personnalisé pour le moment.") + '</div>';

    const addCustomBlock = cat.custom
      ? '<div class="sec"><h2>' + escH(en ? "Add a custom element" : "Ajouter un élément libre") + '</h2>' +
          '<label for="vc_custom_name">' + escH(en ? "Element name" : "Nom de l’élément") + '</label>' +
          '<input id="vc_custom_name" maxlength="80" placeholder="' + escH(en ? "E.g.: Air conditioning, seat belts…" : "Ex. : Climatisation, ceintures, klaxon…") + '">' +
          '<button type="button" class="btn" data-a="vccustomadd">' + escH(en ? "Add element" : "Ajouter cet élément") + '</button></div>'
      : "";

    return '<div class="ft-veh-wrap">' +
      '<button type="button" class="ft-veh-back" data-a="vcview" data-v="home">‹ ' + escH(en ? "All categories" : "Toutes les catégories") + '</button>' +
      '<h1>' + cat.ico + ' ' + escH(getCatLabel(cat)) + '</h1>' +
      tirePanel +
      addCustomBlock +
      (cat.id !== "tires" || cat.custom ? '<div class="sec"><h2>' + escH(en ? "Items" : "Éléments") + '</h2>' + rowsHtml + '</div>' : "") +
    '</div>';
  }

  function renderItem() {
    const en = isEn();
    const found = findItemMeta(activeItemId);
    if (!found) { uiView = "home"; return renderHome(); }
    const { item, category } = found;
    const saved = getItemState(item.id);
    const d = itemDraft && itemDraft.itemId === item.id ? itemDraft : Object.assign({ itemId: item.id, logType: "check" }, saved);
    itemDraft = d;
    const off = getOfficialKm();
    const due = evaluateItemDue(item.id, off.value);
    const hist = getItemHistory(item.id);

    const statusButtons = STATUS_LIST.map(s =>
      '<button type="button" class="ft-veh-status-btn st-' + s.k + (d.status === s.k ? " on" : "") + '" data-a="vcstatus" data-v="' + s.k + '">' + s.ico + ' ' + escH(en ? s.shortEn : s.shortFr) + '</button>'
    ).join("");

    const histHtml = hist.length
      ? hist.map(h =>
          '<div class="ft-veh-hist-item">' +
            '<div class="ft-veh-hist-head"><b>' + escH(typeLabel(h.type)) + '</b><span class="note" style="margin:0">' + escH(fmtDateShort(h.date)) + (h.km ? " · " + fmtKm(h.km) : "") + '</span></div>' +
            (h.statusAfter ? '<div>' + badgeHtml(h.statusAfter, true) + '</div>' : "") +
            (h.note ? '<div class="note" style="margin:0">' + escH(h.note) + '</div>' : "") +
            (!h.legacy ? '<div><button type="button" class="del" data-a="vchistdel" data-v="' + escH(h.id) + '">' + escH(en ? "Delete entry" : "Supprimer") + '</button></div>' : "") +
          '</div>'
        ).join("")
      : '<div class="ft-veh-empty">' + escH(en ? "No history recorded for this item yet." : "Aucun historique enregistré pour cet élément.") + '</div>';

    const metaField = item.metaLabelFr
      ? '<label for="vc_meta">' + escH(en ? item.metaLabelEn : item.metaLabelFr) + '</label>' +
        '<input id="vc_meta" maxlength="120" placeholder="' + escH(item.metaPlaceholder || "") + '" value="' + escH(d.meta || "") + '">'
      : "";

    const dueBanner = (due.isOverdue || due.isSoon)
      ? '<div class="ft-veh-alert ' + (due.isOverdue ? "sev-urgent" : "sev-warn") + '" style="margin-bottom:10px">' +
          escH(due.isOverdue
            ? (en ? "Deadline passed — inspection or replacement recommended." : "Échéance dépassée — vérification ou remplacement recommandé.")
            : (en ? "Upcoming deadline — plan a check soon." : "Échéance proche — pense à planifier un contrôle.")) +
        '</div>'
      : "";

    return '<div class="ft-veh-wrap">' +
      '<button type="button" class="ft-veh-back" data-a="vcopencat" data-v="' + category.id + '">‹ ' + escH(getCatLabel(category)) + '</button>' +
      '<h1>' + escH(getItemLabel(item)) + '</h1>' +
      dueBanner +
      '<div class="sec">' +
        '<div class="row" style="margin:0 0 8px"><b style="font-size:14px">' + escH(en ? "Current condition" : "État actuel") + '</b>' + badgeHtml(d.status, false) + '</div>' +
        '<div class="ft-veh-status-grid">' + statusButtons + '</div>' +
        metaField +
        '<div class="ft-veh-form-grid">' +
          '<div><label for="vc_chk_d">' + escH(en ? "Last check date" : "Dernière vérification") + '</label><input id="vc_chk_d" type="date" value="' + escH(d.lastCheckDate || "") + '"></div>' +
          '<div><label for="vc_chk_k">' + escH(en ? "Check odometer (km)" : "Km vérification") + '</label><input id="vc_chk_k" inputmode="numeric" placeholder="' + (off.value || "") + '" value="' + escH(d.lastCheckKm || "") + '"></div>' +
          '<div><label for="vc_rep_d">' + escH(en ? "Last replacement date" : "Dernier remplacement") + '</label><input id="vc_rep_d" type="date" value="' + escH(d.lastReplaceDate || "") + '"></div>' +
          '<div><label for="vc_rep_k">' + escH(en ? "Replacement odometer" : "Km remplacement") + '</label><input id="vc_rep_k" inputmode="numeric" placeholder="' + (off.value || "") + '" value="' + escH(d.lastReplaceKm || "") + '"></div>' +
          '<div><label for="vc_nxt_d">' + escH(en ? "Next check date" : "Prochaine date") + '</label><input id="vc_nxt_d" type="date" value="' + escH(d.nextCheckDate || "") + '"></div>' +
          '<div><label for="vc_nxt_k">' + escH(en ? "Next km target" : "Prochain km") + '</label><input id="vc_nxt_k" inputmode="numeric" placeholder="" value="' + escH(d.nextCheckKm || "") + '"></div>' +
        '</div>' +
        '<label for="vc_notes">' + escH(en ? "Observations (optional)" : "Observations (facultatif)") + '</label>' +
        '<textarea id="vc_notes" rows="3" maxlength="600" placeholder="' + escH(en ? "Wear notes, workshop remarks…" : "Remarques, état constaté, référence pièce…") + '">' + escH(d.notes || "") + '</textarea>' +
        '<div class="note">' + escH(en ? "All fields are optional. Current official odometer (read-only): " : "Tous les champs sont facultatifs. Kilométrage officiel (lecture seule) : ") + (off.value ? fmtKm(off.value) : "—") + '</div>' +
        '<label>' + escH(en ? "Add to this item’s history as:" : "Enregistrer dans l’historique en tant que :") + '</label>' +
        '<div class="chips" style="margin-top:6px">' +
          [["check", en ? "Check" : "Vérification"], ["replace", en ? "Replacement" : "Remplacement"], ["repair", en ? "Repair" : "Réparation"], ["none", en ? "Update only" : "Mise à jour seule"]].map(x =>
            '<button type="button" class="' + (d.logType === x[0] ? "on" : "") + '" data-a="vclogtype" data-v="' + x[0] + '">' + escH(x[1]) + '</button>'
          ).join("") +
        '</div>' +
        '<button type="button" class="btn" data-a="vcitemsave">' + escH(en ? "Save item" : "Enregistrer la fiche") + '</button>' +
        (item.custom ? '<button type="button" class="btn alt ft-veh-danger" data-a="vccustomdel" data-v="' + escH(item.id) + '">' + escH(en ? "Delete this custom item" : "Supprimer cet élément libre") + '</button>' : "") +
      '</div>' +
      '<div class="sec"><h2>' + escH(en ? "Item history" : "Historique des interventions") + '</h2>' + histHtml + '</div>' +
    '</div>';
  }

  function renderTireAction() {
    const en = isEn();
    const off = getOfficialKm();
    const mode = activeTireMode || "replace";
    if (!tireDraft || tireDraft.mode !== mode) {
      tireDraft = {
        mode,
        date: todayIso(),
        km: off.value ? String(off.value) : "",
        selected: mode === "check4" ? TIRE_MAIN_IDS.slice() : ["tires.fl"],
        posA: "tires.fl",
        posB: "tires.rl",
        status: mode === "replace" ? "good" : "good",
        nextCheckDate: "",
        nextCheckKm: "",
        note: ""
      };
    }
    const td = tireDraft;
    const allTires = getCategoryItems("tires");
    const titles = {
      check4: en ? "Check all 4 tires" : "Vérifier les 4 pneus",
      replace: en ? "Replace tires (1 to 4)" : "Remplacer 1 à 4 pneus",
      rotate: en ? "Tire rotation" : "Permutation des pneus",
      repair: en ? "Tire repair" : "Réparation d’un pneu"
    };

    const selectorHtml = mode === "rotate"
      ? '<div class="ft-veh-form-grid">' +
          '<div><label for="vc_rot_a">' + escH(en ? "First position" : "Position A") + '</label><select id="vc_rot_a">' +
            TIRE_MAIN_IDS.map(id => { const m = findItemMeta(id); return '<option value="' + id + '"' + (td.posA === id ? " selected" : "") + '>' + escH(m ? getItemLabel(m.item) : id) + '</option>'; }).join("") +
          '</select></div>' +
          '<div><label for="vc_rot_b">' + escH(en ? "Second position" : "Position B") + '</label><select id="vc_rot_b">' +
            TIRE_MAIN_IDS.map(id => { const m = findItemMeta(id); return '<option value="' + id + '"' + (td.posB === id ? " selected" : "") + '>' + escH(m ? getItemLabel(m.item) : id) + '</option>'; }).join("") +
          '</select></div>' +
        '</div>' +
        '<div class="note">' + escH(en ? "Both tires swap positions while keeping their own history." : "Les deux pneus échangent leur position tout en conservant leur historique.") + '</div>'
      : '<label>' + escH(en ? "Select the concerned tire(s):" : "Sélectionne précisément le(s) pneu(s) concerné(s) :") + '</label>' +
        allTires.map(t =>
          '<label class="ft-veh-check-row"><input type="checkbox" data-ft-vc-tire="' + t.id + '"' + (td.selected.includes(t.id) ? " checked" : "") + '><span>' + escH(getItemLabel(t)) + '</span></label>'
        ).join("") +
        '<div class="note">' + escH(en ? "Only checked tires will be updated. Unchecked tires remain completely untouched." : "Seuls les pneus cochés seront mis à jour. Les autres ne seront jamais modifiés.") + '</div>';

    const statusBlock = mode !== "rotate"
      ? '<label>' + escH(en ? "Condition after action" : "État après intervention") + '</label>' +
        '<div class="ft-veh-status-grid">' +
        STATUS_LIST.filter(s => s.k !== "unknown").map(s =>
          '<button type="button" class="ft-veh-status-btn st-' + s.k + (td.status === s.k ? " on" : "") + '" data-a="vctirestatus" data-v="' + s.k + '">' + s.ico + ' ' + escH(en ? s.shortEn : s.shortFr) + '</button>'
        ).join("") +
        '</div>'
      : "";

    return '<div class="ft-veh-wrap">' +
      '<button type="button" class="ft-veh-back" data-a="vcopencat" data-v="tires">‹ ' + escH(en ? "Tires" : "Pneus") + '</button>' +
      '<h1>🛞 ' + escH(titles[mode] || titles.replace) + '</h1>' +
      '<div class="sec">' +
        selectorHtml +
        '<div class="ft-veh-form-grid">' +
          '<div><label for="vc_td_date">' + escH(en ? "Date" : "Date") + '</label><input id="vc_td_date" type="date" value="' + escH(td.date || todayIso()) + '"></div>' +
          '<div><label for="vc_td_km">' + escH(en ? "Odometer (km, optional)" : "Kilométrage (facultatif)") + '</label><input id="vc_td_km" inputmode="numeric" value="' + escH(td.km || "") + '"></div>' +
        '</div>' +
        statusBlock +
        (mode === "check4" || mode === "replace"
          ? '<div class="ft-veh-form-grid">' +
              '<div><label for="vc_td_nd">' + escH(en ? "Next check date" : "Prochaine date (facultatif)") + '</label><input id="vc_td_nd" type="date" value="' + escH(td.nextCheckDate || "") + '"></div>' +
              '<div><label for="vc_td_nk">' + escH(en ? "Next km target" : "Prochain km (facultatif)") + '</label><input id="vc_td_nk" inputmode="numeric" value="' + escH(td.nextCheckKm || "") + '"></div>' +
            '</div>'
          : "") +
        '<label for="vc_td_note">' + escH(en ? "Observations (optional)" : "Observations (facultatif)") + '</label>' +
        '<textarea id="vc_td_note" rows="3" maxlength="400" placeholder="' + escH(en ? "Brand, pressure, puncture location…" : "Marque, pression, réparation effectuée…") + '">' + escH(td.note || "") + '</textarea>' +
        '<button type="button" class="btn" data-a="vctiresave">' + escH(en ? "Confirm and save" : "Confirmer et enregistrer") + '</button>' +
      '</div>' +
    '</div>';
  }

  function renderHistory() {
    const en = isEn();
    const vc = ensureState();
    const list = (vc ? vc.history : []).slice()
      .sort((a, b) => (String(b.date || "").localeCompare(String(a.date || ""))) || ((Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)))
      .filter(h => {
        if (histFilterType && h.type !== histFilterType) return false;
        if (histFilterCat) {
          const hit = (h.itemIds || []).some(id => {
            const m = findItemMeta(id);
            return m && m.category.id === histFilterCat;
          });
          if (!hit) return false;
        }
        return true;
      });

    const rows = list.length
      ? list.map(h => {
          const names = (h.itemIds || []).map(id => {
            const m = findItemMeta(id);
            return m ? getItemLabel(m.item) : id;
          }).join(", ");
          return '<div class="ft-veh-hist-item">' +
            '<div class="ft-veh-hist-head"><b>' + escH(typeLabel(h.type)) + '</b><span class="note" style="margin:0">' + escH(fmtDateShort(h.date)) + (h.km ? " · " + fmtKm(h.km) : "") + '</span></div>' +
            '<div class="ft-veh-item-sub">' + escH(names) + '</div>' +
            (h.statusAfter ? '<div>' + badgeHtml(h.statusAfter, true) + '</div>' : "") +
            (h.note ? '<div class="note" style="margin:0">' + escH(h.note) + '</div>' : "") +
            (!h.legacy ? '<div><button type="button" class="del" data-a="vchistdel" data-v="' + escH(h.id) + '">' + escH(en ? "Delete" : "Supprimer") + '</button></div>' : "") +
          '</div>';
        }).join("")
      : '<div class="ft-veh-empty">' + escH(en ? "No maintenance history recorded yet." : "Aucune intervention mécanique enregistrée.") + '</div>';

    return '<div class="ft-veh-wrap">' +
      '<button type="button" class="ft-veh-back" data-a="vcview" data-v="home">‹ ' + escH(en ? "Oil change & maintenance" : "Vidange et entretien") + '</button>' +
      '<h1>' + escH(en ? "Maintenance log" : "Historique mécanique") + '</h1>' +
      '<div class="sec">' +
        '<div class="ft-veh-tabs" style="margin-bottom:8px">' +
          [["", en ? "All" : "Tout"], ["check", en ? "Checks" : "Vérifications"], ["replace", en ? "Replacements" : "Remplacements"], ["repair", en ? "Repairs" : "Réparations"], ["rotation", en ? "Rotations" : "Permutations"]].map(x =>
            '<button type="button" class="ft-veh-tab' + (histFilterType === x[0] ? " on" : "") + '" data-a="vchisttype" data-v="' + x[0] + '">' + escH(x[1]) + '</button>'
          ).join("") +
        '</div>' +
        '<label for="vc_hist_cat">' + escH(en ? "Filter by category" : "Filtrer par catégorie") + '</label>' +
        '<select id="vc_hist_cat"><option value="">' + escH(en ? "All categories" : "Toutes les catégories") + '</option>' +
          CATEGORIES.map(c => '<option value="' + c.id + '"' + (histFilterCat === c.id ? " selected" : "") + '>' + escH(getCatLabel(c)) + '</option>').join("") +
        '</select>' +
      '</div>' +
      '<div class="sec">' + rows + '</div>' +
    '</div>';
  }

  function renderLegacy() {
    const en = isEn();
    const st = getState();
    const records = (st && Array.isArray(st.vehicle) ? st.vehicle : [])
      .slice()
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const rows = records.length
      ? records.map(x =>
          '<div class="ft-veh-hist-item">' +
            '<div class="ft-veh-hist-head"><b>' + escH(x.kind === "service" ? (en ? "Oil change / service" : "Vidange / entretien") : (en ? "Breakdown / repair" : "Panne / réparation")) + '</b><span class="note" style="margin:0">' + escH(fmtDateShort(x.date)) + (x.km ? " · " + fmtKm(x.km) : "") + '</span></div>' +
            '<div class="ft-veh-item-sub">' + escH(x.kind === "service" ? (x.oil || "") : (x.problem || "")) + '</div>' +
            (x.nextKm ? '<div class="note" style="margin:0">' + escH((en ? "Next target: " : "Prochaine échéance : ") + fmtKm(x.nextKm)) + '</div>' : "") +
          '</div>'
        ).join("")
      : '<div class="ft-veh-empty">' + escH(en ? "No legacy records." : "Aucun ancien enregistrement.") + '</div>';

    return '<div class="ft-veh-wrap">' +
      '<button type="button" class="ft-veh-back" data-a="vcview" data-v="home">‹ ' + escH(en ? "Oil change & maintenance" : "Vidange et entretien") + '</button>' +
      '<h1>' + escH(en ? "Legacy maintenance log" : "Ancien historique (lecture seule)") + '</h1>' +
      '<div class="sec"><div class="note" style="margin-top:0">' + escH(en
        ? "Your previous records are safely preserved here and never deleted. Use the new category cards for ongoing tracking."
        : "Vos anciens enregistrements sont conservés ici en sécurité et ne sont jamais supprimés. Utilisez les nouvelles catégories pour la suite du suivi.") + '</div>' + rows + '</div>' +
    '</div>';
  }

  function renderView() {
    ensureState();
    if (uiView === "category") return renderCategory();
    if (uiView === "item") return renderItem();
    if (uiView === "tireAction") return renderTireAction();
    if (uiView === "history") return renderHistory();
    if (uiView === "legacy") return renderLegacy();
    return renderHome();
  }

  function syncDraftFromDom() {
    if (uiView === "item" && itemDraft) {
      const q = id => document.getElementById(id);
      if (q("vc_chk_d")) itemDraft.lastCheckDate = q("vc_chk_d").value || "";
      if (q("vc_chk_k")) itemDraft.lastCheckKm = q("vc_chk_k").value || "";
      if (q("vc_rep_d")) itemDraft.lastReplaceDate = q("vc_rep_d").value || "";
      if (q("vc_rep_k")) itemDraft.lastReplaceKm = q("vc_rep_k").value || "";
      if (q("vc_nxt_d")) itemDraft.nextCheckDate = q("vc_nxt_d").value || "";
      if (q("vc_nxt_k")) itemDraft.nextCheckKm = q("vc_nxt_k").value || "";
      if (q("vc_notes")) itemDraft.notes = q("vc_notes").value || "";
      if (q("vc_meta")) itemDraft.meta = q("vc_meta").value || "";
    } else if (uiView === "tireAction" && tireDraft) {
      const q = id => document.getElementById(id);
      if (q("vc_td_date")) tireDraft.date = q("vc_td_date").value || todayIso();
      if (q("vc_td_km")) tireDraft.km = q("vc_td_km").value || "";
      if (q("vc_td_nd")) tireDraft.nextCheckDate = q("vc_td_nd").value || "";
      if (q("vc_td_nk")) tireDraft.nextCheckKm = q("vc_td_nk").value || "";
      if (q("vc_td_note")) tireDraft.note = q("vc_td_note").value || "";
      if (q("vc_rot_a")) tireDraft.posA = q("vc_rot_a").value;
      if (q("vc_rot_b")) tireDraft.posB = q("vc_rot_b").value;
    }
  }

  function handleAction(a, v) {
    const en = isEn();
    if (a === "vcview") {
      uiView = v || "home";
      itemDraft = null;
      tireDraft = null;
      rerender();
      try { window.scrollTo(0, 0); } catch (_) {}
      return true;
    }
    if (a === "vcopencat") {
      activeCatId = v || null;
      activeItemId = null;
      itemDraft = null;
      tireDraft = null;
      uiView = "category";
      rerender();
      try { window.scrollTo(0, 0); } catch (_) {}
      return true;
    }
    if (a === "vcopenitem") {
      const found = findItemMeta(v);
      if (!found) return true;
      activeCatId = found.category.id;
      activeItemId = found.item.id;
      itemDraft = Object.assign({ itemId: activeItemId, logType: "check" }, getItemState(activeItemId));
      uiView = "item";
      rerender();
      try { window.scrollTo(0, 0); } catch (_) {}
      return true;
    }
    if (a === "vcstatus") {
      syncDraftFromDom();
      if (itemDraft) itemDraft.status = cleanStatus(v);
      rerender();
      return true;
    }
    if (a === "vclogtype") {
      syncDraftFromDom();
      if (itemDraft) itemDraft.logType = v || "none";
      rerender();
      return true;
    }
    if (a === "vcitemsave") {
      syncDraftFromDom();
      if (!itemDraft || !activeItemId) return true;
      const d = itemDraft;
      const chkK = parseOptNum(d.lastCheckKm);
      const repK = parseOptNum(d.lastReplaceKm);
      const nxtK = parseOptNum(d.nextCheckKm);
      const patch = {
        status: cleanStatus(d.status),
        lastCheckDate: d.lastCheckDate || "",
        lastCheckKm: chkK,
        lastReplaceDate: d.lastReplaceDate || "",
        lastReplaceKm: repK,
        nextCheckDate: d.nextCheckDate || "",
        nextCheckKm: nxtK,
        notes: String(d.notes || "").trim().slice(0, 600),
        meta: String(d.meta || "").trim().slice(0, 120)
      };
      let logEntry = null;
      if (d.logType && d.logType !== "none") {
        logEntry = {
          type: d.logType,
          date: d.logType === "replace" ? (patch.lastReplaceDate || patch.lastCheckDate || todayIso()) : (patch.lastCheckDate || todayIso()),
          km: d.logType === "replace" ? (repK || chkK) : (chkK || repK),
          statusAfter: patch.status,
          note: patch.notes
        };
      }
      saveItemUpdate(activeItemId, patch, logEntry);
      itemDraft = Object.assign({ itemId: activeItemId, logType: "check" }, getItemState(activeItemId));
      notifyToast(en ? "Item saved" : "Fiche enregistrée");
      rerender();
      return true;
    }
    if (a === "vccustomadd") {
      const inp = document.getElementById("vc_custom_name");
      const name = inp ? inp.value.trim() : "";
      if (!name) { notifyToast(en ? "Enter an element name" : "Indique le nom de l’élément"); return true; }
      addCustomItem(name);
      notifyToast(en ? "Element added" : "Élément ajouté");
      rerender();
      return true;
    }
    if (a === "vccustomdel") {
      const confirmFn = typeof ftModalConfirm === "function"
        ? () => ftModalConfirm({
            title: en ? "Delete custom item?" : "Supprimer cet élément libre ?",
            message: en ? "This removes the item from your Other category." : "Cet élément sera retiré de la catégorie Autres.",
            okLabel: en ? "Delete" : "Supprimer",
            cancelLabel: en ? "Cancel" : "Annuler",
            danger: true
          })
        : () => Promise.resolve(true);
      confirmFn().then(ok => {
        if (!ok) return;
        deleteCustomItem(v);
        uiView = "category";
        activeCatId = "other";
        activeItemId = null;
        itemDraft = null;
        notifyToast(en ? "Element deleted" : "Élément supprimé");
        rerender();
      });
      return true;
    }
    if (a === "vctiremode") {
      activeTireMode = v || "replace";
      tireDraft = null;
      uiView = "tireAction";
      rerender();
      try { window.scrollTo(0, 0); } catch (_) {}
      return true;
    }
    if (a === "vctirestatus") {
      syncDraftFromDom();
      if (tireDraft) tireDraft.status = cleanStatus(v);
      rerender();
      return true;
    }
    if (a === "vctiresave") {
      syncDraftFromDom();
      if (!tireDraft) return true;
      const res = applyTireAction(tireDraft.mode, tireDraft.selected, tireDraft);
      if (!res.ok) {
        if (res.error === "no_tires") notifyToast(en ? "Select at least one tire" : "Sélectionne au moins un pneu");
        else if (res.error === "invalid_positions") notifyToast(en ? "Choose two different tires" : "Choisis deux pneus différents");
        return true;
      }
      tireDraft = null;
      uiView = "category";
      activeCatId = "tires";
      notifyToast(en ? "Tire record saved" : "Intervention pneus enregistrée");
      rerender();
      return true;
    }
    if (a === "vchisttype") {
      histFilterType = v || "";
      rerender();
      return true;
    }
    if (a === "vchistdel") {
      const confirmFn = typeof ftModalConfirm === "function"
        ? () => ftModalConfirm({
            title: en ? "Delete history entry?" : "Supprimer cette intervention ?",
            message: en ? "Only this history line will be removed." : "Seule cette ligne d’historique sera retirée.",
            okLabel: en ? "Delete" : "Supprimer",
            cancelLabel: en ? "Cancel" : "Annuler",
            danger: true
          })
        : () => Promise.resolve(true);
      confirmFn().then(ok => {
        if (!ok) return;
        deleteHistoryEntry(v);
        notifyToast(en ? "Entry deleted" : "Entrée supprimée");
        rerender();
      });
      return true;
    }
    return false;
  }

  function init() {
    document.addEventListener("change", ev => {
      const t = ev.target;
      if (!t) return;
      if (t.matches && t.matches("[data-ft-vc-tire]")) {
        const id = t.getAttribute("data-ft-vc-tire");
        if (!tireDraft) return;
        const set = new Set(tireDraft.selected || []);
        if (t.checked) set.add(id);
        else set.delete(id);
        tireDraft.selected = Array.from(set);
      } else if (t.id === "vc_hist_cat") {
        histFilterCat = t.value || "";
        rerender();
      } else if (t.id === "vc_rot_a" && tireDraft) {
        tireDraft.posA = t.value;
      } else if (t.id === "vc_rot_b" && tireDraft) {
        tireDraft.posB = t.value;
      }
    });
  }

  function resetNav() {
    uiView = "home";
    activeCatId = null;
    activeItemId = null;
    itemDraft = null;
    tireDraft = null;
  }

  function stepBack() {
    if (uiView === "item") {
      itemDraft = null;
      const found = activeItemId ? findItemMeta(activeItemId) : null;
      activeItemId = null;
      if (found && found.category) {
        activeCatId = found.category.id;
        uiView = "category";
      } else if (activeCatId) {
        uiView = "category";
      } else {
        uiView = "home";
      }
      rerender();
      return true;
    }
    if (uiView === "tireAction") {
      tireDraft = null;
      activeCatId = "tires";
      uiView = "category";
      rerender();
      return true;
    }
    if (uiView === "category" || uiView === "history" || uiView === "legacy") {
      resetNav();
      rerender();
      return true;
    }
    return false;
  }

  window.FinTrackVehicle = {
    version: "1.0.1",
    CATEGORIES,
    STATUS_LIST,
    ensureState,
    getOfficialKm,
    getCategoryItems,
    getAllItems,
    getItemState,
    getItemHistory,
    evaluateItemDue,
    getCategorySummary,
    getGlobalSummary,
    getAlerts,
    saveItemUpdate,
    addCustomItem,
    deleteCustomItem,
    applyTireAction,
    deleteHistoryEntry,
    getAiSummary,
    renderView,
    handleAction,
    resetNav,
    stepBack
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
