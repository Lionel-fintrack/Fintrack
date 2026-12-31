/* FinTrack Pro — Module Activité, Planning 7 jours, Détection d'inactivité,
   Objectifs dynamiques, Séparation stricte VTC / Autres activités,
   Bilans hebdo/mensuel et Consommation carburant fiable.
   - 100 % additif dans l'objet S existant (sauvegarde locale + sync fintrack_data, zéro migration SQL).
   - Préserve G(), tot(), visTarget(), courseTarget(), oaRep(), kmCalc() et toutes les données anciennes. */
(function () {
  "use strict";

  if (window.FinTrackActivity) return;

  // Ordre d'affichage : Lundi (1) → Dimanche (0)
  const WEEKDAYS = [
    { d: 1, shortFr: "Lun", longFr: "Lundi", shortEn: "Mon", longEn: "Monday" },
    { d: 2, shortFr: "Mar", longFr: "Mardi", shortEn: "Tue", longEn: "Tuesday" },
    { d: 3, shortFr: "Mer", longFr: "Mercredi", shortEn: "Wed", longEn: "Wednesday" },
    { d: 4, shortFr: "Jeu", longFr: "Jeudi", shortEn: "Thu", longEn: "Thursday" },
    { d: 5, shortFr: "Ven", longFr: "Vendredi", shortEn: "Fri", longEn: "Friday" },
    { d: 6, shortFr: "Sam", longFr: "Samedi", shortEn: "Sat", longEn: "Saturday" },
    { d: 0, shortFr: "Dim", longFr: "Dimanche", shortEn: "Sun", longEn: "Sunday" }
  ];

  const INACT_REASONS = [
    { k: "sick", fr: "Maladie / santé.", en: "Illness / health issue." },
    { k: "fatigue", fr: "Fatigue / besoin de récupération.", en: "Fatigue / recovery needed." },
    { k: "personal", fr: "Empêchement ou raison personnelle.", en: "Personal unavailability / obstacle." },
    { k: "breakdown", fr: "Le véhicule est en panne.", en: "The vehicle broke down." },
    { k: "maintenance", fr: "Le véhicule est en entretien ou en réparation.", en: "The vehicle is in maintenance or repair." },
    { k: "exceptional_rest", fr: "Repos exceptionnel.", en: "Exceptional day off." },
    { k: "no_clients", fr: "J'ai cherché, mais sans courses ni clients.", en: "I looked, but found no rides or clients." },
    { k: "other_activity", fr: "J'ai travaillé dans une autre activité.", en: "I worked in another activity." },
    { k: "unrecorded", fr: "J'ai travaillé, mais je n'ai pas enregistré mes opérations.", en: "I worked, but did not record my transactions." },
    { k: "other", fr: "Autre raison.", en: "Other reason." }
  ];

  const DEFAULT_WORK_HOURS = {
    enabled: false,
    startTime: "07:00",
    endTime: "19:00",
    targetHours: 11,
    breakEnabled: false,
    breakStart: "13:00",
    breakEnd: "14:00",
    remindersEnabled: false
  };

  const DEFAULT_FUEL_CONFIG = {
    targetL100: 0,           // 0 = auto (moyenne des intervalles fiables) ; sinon seuil cible en L/100 km
    minReliableKm: 100,      // distance minimale indicative pour comparaison fiable
    tolerancePct: 5,         // marge de tolérance indicative au-dessus du seuil (%)
    vigilanceStreak: 1,      // 1er dépassement fiable -> conseil de vigilance
    alertStreak: 2,          // 2 dépassements consécutifs -> alerte surconsommation
    strongAlertStreak: 3     // 3+ dépassements consécutifs -> alerte renforcée
  };

  const FUEL_VARIANCE_REASONS = [
    { k: "missed_refill", fr: "Approvisionnement oublié", en: "Forgotten refill" },
    { k: "gauge_imprecision", fr: "Estimation jauge imprécise", en: "Imprecise gauge estimate" },
    { k: "odometer_correction", fr: "Erreur ou correction compteur", en: "Odometer typo / correction" },
    { k: "wrong_initial", fr: "Niveau initial mal évalué", en: "Wrong starting level" },
    { k: "wrong_final", fr: "Niveau final mal évalué", en: "Wrong ending level" },
    { k: "shared_fuel", fr: "Carburant prêté / transféré / donné", en: "Shared / transferred fuel" },
    { k: "other", fr: "Autre explication", en: "Other explanation" }
  ];

  let openInactDate = null;
  let draftMode = {};
  let draftReason = {};
  let draftRestType = {};
  let draftReplacedDate = {};
  let draftDetail = {};
  let openFuelVarDate = null;
  let draftFuelVarReason = {};
  let draftFuelVarNote = {};

  function getLang() {
    try { return typeof LANG === "string" && LANG === "en" ? "en" : "fr"; } catch (_) { return "fr"; }
  }
  function isEn() { return getLang() === "en"; }
  function escH(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getState() {
    try { return typeof S !== "undefined" && S ? S : null; } catch (_) { return null; }
  }
  function fmtMoney(v) {
    try { if (typeof fmt === "function") return fmt(v); } catch (_) {}
    return Math.round(Number(v) || 0).toLocaleString("fr-FR") + " FCFA";
  }
  function fmtLiters(v) {
    try { if (typeof fmtL === "function") return fmtL(v); } catch (_) {}
    return (Number(v) || 0).toFixed(1).replace(".", ",") + " L";
  }
  function pad2(n) { return n < 10 ? "0" + n : String(n); }
  function ymdStr(dt) { return dt.getFullYear() + "-" + pad2(dt.getMonth() + 1) + "-" + pad2(dt.getDate()); }
  function parseDate(s) {
    const p = String(s || "").split("-").map(Number);
    return new Date(p[0] || 1970, (p[1] || 1) - 1, p[2] || 1);
  }
  function addDays(s, n) {
    const dt = parseDate(s);
    dt.setDate(dt.getDate() + n);
    return ymdStr(dt);
  }
  function daysBetween(a, b) {
    return Math.round((parseDate(b) - parseDate(a)) / 86400000);
  }
  function mondayOf(s) {
    const dt = parseDate(s);
    const diff = (dt.getDay() + 6) % 7;
    dt.setDate(dt.getDate() - diff);
    return ymdStr(dt);
  }
  function monthBounds(s) {
    const dt = parseDate(s);
    const a = new Date(dt.getFullYear(), dt.getMonth(), 1);
    const b = new Date(dt.getFullYear(), dt.getMonth() + 1, 0);
    return [ymdStr(a), ymdStr(b)];
  }
  function todayStr() { return ymdStr(new Date()); }
  function dayLabel(s) {
    const dt = parseDate(s);
    const info = WEEKDAYS.find(w => w.d === dt.getDay());
    const name = info ? (isEn() ? info.longEn : info.longFr) : "";
    return name + " " + dt.getDate() + "/" + pad2(dt.getMonth() + 1) + "/" + dt.getFullYear();
  }
  function notifyToast(m) { try { if (typeof toast === "function") toast(m); } catch (_) {} }
  function persist(silent) {
    try {
      if (typeof save === "function") save(!!silent);
      if (typeof sync === "function" && !silent) sync();
    } catch (_) {}
  }
  function rerender() { try { if (typeof render === "function") render(); } catch (_) {} }

  function defaultDaysForCount(count) {
    const n = Math.max(1, Math.min(7, Number(count) || 6));
    const order = [1, 2, 3, 4, 5, 6, 0];
    return order.slice(0, n);
  }
  function sanitizeDays(arr, fallbackCount) {
    const valid = [1, 2, 3, 4, 5, 6, 0];
    if (!Array.isArray(arr)) return defaultDaysForCount(fallbackCount);
    const clean = valid.filter(d => arr.includes(d));
    return clean.length ? clean : defaultDaysForCount(fallbackCount);
  }

  function normalizeFuelConfig(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const tgt = Number(r.targetL100);
    const minKm = Number(r.minReliableKm);
    const tol = Number(r.tolerancePct);
    const s1 = Number(r.vigilanceStreak);
    const s2 = Number(r.alertStreak);
    const s3 = Number(r.strongAlertStreak);
    return {
      targetL100: Number.isFinite(tgt) && tgt > 0 && tgt <= 40 ? Math.round(tgt * 10) / 10 : 0,
      minReliableKm: Number.isFinite(minKm) && minKm >= 10 && minKm <= 5000 ? Math.round(minKm) : DEFAULT_FUEL_CONFIG.minReliableKm,
      tolerancePct: Number.isFinite(tol) && tol >= 0 && tol <= 50 ? Math.round(tol * 10) / 10 : DEFAULT_FUEL_CONFIG.tolerancePct,
      vigilanceStreak: Number.isFinite(s1) && s1 >= 1 ? Math.round(s1) : DEFAULT_FUEL_CONFIG.vigilanceStreak,
      alertStreak: Number.isFinite(s2) && s2 >= 2 ? Math.round(s2) : DEFAULT_FUEL_CONFIG.alertStreak,
      strongAlertStreak: Number.isFinite(s3) && s3 >= 3 ? Math.round(s3) : DEFAULT_FUEL_CONFIG.strongAlertStreak
    };
  }

  function isValidTime(t) {
    return /^\d{2}:\d{2}$/.test(String(t || ""));
  }

  function timeToMinutes(t) {
    if (!isValidTime(t)) return null;
    const p = String(t).split(":").map(Number);
    if (p[0] < 0 || p[0] > 23 || p[1] < 0 || p[1] > 59) return null;
    return p[0] * 60 + p[1];
  }

  function computeNetWorkHours(wh) {
    const s = timeToMinutes(wh.startTime);
    const e = timeToMinutes(wh.endTime);
    if (s === null || e === null) return wh.targetHours || 0;
    let total = e >= s ? (e - s) : (24 * 60 - s + e);
    if (wh.breakEnabled) {
      const bs = timeToMinutes(wh.breakStart);
      const be = timeToMinutes(wh.breakEnd);
      if (bs !== null && be !== null && be > bs && be - bs < total) {
        total -= (be - bs);
      }
    }
    return Math.max(0, Math.round((total / 60) * 10) / 10);
  }

  function normalizeWorkHours(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const out = {
      enabled: r.enabled === true,
      startTime: isValidTime(r.startTime) ? r.startTime : DEFAULT_WORK_HOURS.startTime,
      endTime: isValidTime(r.endTime) ? r.endTime : DEFAULT_WORK_HOURS.endTime,
      targetHours: DEFAULT_WORK_HOURS.targetHours,
      breakEnabled: r.breakEnabled === true,
      breakStart: isValidTime(r.breakStart) ? r.breakStart : DEFAULT_WORK_HOURS.breakStart,
      breakEnd: isValidTime(r.breakEnd) ? r.breakEnd : DEFAULT_WORK_HOURS.breakEnd,
      remindersEnabled: r.remindersEnabled === true
    };
    const th = Number(r.targetHours);
    out.targetHours = Number.isFinite(th) && th > 0 && th <= 24
      ? Math.round(th * 10) / 10
      : computeNetWorkHours(out);
    return out;
  }

  // Initialisation additive et rétrocompatible (sans réécrire l'historique existant)
  function ensureState() {
    const st = getState();
    if (!st) return null;
    if (!st.settings) st.settings = { goal: 25000, period: "day", wd: 6 };
    const legacyWd = Math.max(1, Math.min(7, Number(st.settings.wd) || 6));
    if (!Array.isArray(st.settings.workDays) || !st.settings.workDays.length) {
      st.settings.workDays = defaultDaysForCount(legacyWd);
    } else {
      st.settings.workDays = sanitizeDays(st.settings.workDays, legacyWd);
    }
    st.settings.wd = st.settings.workDays.length;

    if (!Array.isArray(st.settings.workScheduleHistory) || !st.settings.workScheduleHistory.length) {
      st.settings.workScheduleHistory = [{
        effectiveFrom: "1970-01-01",
        workDays: st.settings.workDays.slice(),
        wd: st.settings.workDays.length
      }];
    }
    if (!st.inactivity || typeof st.inactivity !== "object" || Array.isArray(st.inactivity)) {
      st.inactivity = {};
    }
    st.settings.fuelConfig = normalizeFuelConfig(st.settings.fuelConfig);
    st.settings.workHours = normalizeWorkHours(st.settings.workHours);
    // Capacité du réservoir et divisions de jauge : jamais inventées si absentes
    const rawCap = Number(st.settings.tankCapacityL);
    st.settings.tankCapacityL = (Number.isFinite(rawCap) && rawCap > 0 && rawCap <= 500)
      ? Math.round(rawCap * 100) / 100
      : null;
    const rawDiv = Number(st.settings.gaugeDivisions);
    st.settings.gaugeDivisions = (Number.isFinite(rawDiv) && rawDiv >= 2 && rawDiv <= 24)
      ? Math.round(rawDiv)
      : null;
    return st;
  }

  // --- PARTIE I : Planning des 7 jours & historique daté ---
  function getWorkDaysForDate(dateStr) {
    const st = ensureState();
    if (!st) return defaultDaysForCount(6);
    const hist = st.settings.workScheduleHistory.slice().sort((a, b) => String(a.effectiveFrom).localeCompare(String(b.effectiveFrom)));
    let chosen = hist[0];
    for (let i = 0; i < hist.length; i++) {
      if (hist[i].effectiveFrom <= dateStr) chosen = hist[i];
      else break;
    }
    return sanitizeDays(chosen ? chosen.workDays : st.settings.workDays, st.settings.wd);
  }

  function updateWorkSchedule(nextDays, effectiveDate) {
    const st = ensureState();
    if (!st) return null;
    const eff = effectiveDate || todayStr();
    const cleaned = sanitizeDays(nextDays, st.settings.wd);
    // Préserve le planning antérieur si c'est le tout premier changement daté
    const hist = st.settings.workScheduleHistory.slice().sort((a, b) => String(a.effectiveFrom).localeCompare(String(b.effectiveFrom)));
    const idx = hist.findIndex(h => h.effectiveFrom === eff);
    const snap = { effectiveFrom: eff, workDays: cleaned.slice(), wd: cleaned.length };
    if (idx > -1) hist[idx] = snap;
    else hist.push(snap);
    hist.sort((a, b) => String(a.effectiveFrom).localeCompare(String(b.effectiveFrom)));
    st.settings.workScheduleHistory = hist;
    st.settings.workDays = cleaned.slice();
    st.settings.wd = cleaned.length;
    if (typeof G === "function") st.settings.goal = G().d;
    try { if (typeof save === "function") save(); } catch (_) {}
    return { workDays: cleaned.slice(), wd: cleaned.length, effectiveFrom: eff };
  }

  function toggleWorkDay(dayNum) {
    const st = ensureState();
    if (!st) return;
    const cur = st.settings.workDays.slice();
    const exists = cur.includes(dayNum);
    if (exists && cur.length <= 1) {
      notifyToast(isEn() ? "Keep at least 1 working day per week." : "Garde au moins 1 jour de travail par semaine.");
      return;
    }
    const next = exists ? cur.filter(d => d !== dayNum) : cur.concat([dayNum]);
    const res = updateWorkSchedule(next, todayStr());
    if (res) {
      notifyToast(isEn()
        ? "Schedule updated (" + res.wd + " days/week) from today."
        : "Planning mis à jour (" + res.wd + " j/semaine) à compter d’aujourd’hui.");
    }
    rerender();
  }

  function setWorkDaysCountCompat(count) {
    const n = Math.max(1, Math.min(7, Number(count) || 6));
    updateWorkSchedule(defaultDaysForCount(n), todayStr());
  }

  // --- PARTIE III & IV : Séparation stricte VTC / Autres activités (zéro double comptage) ---
  function splitFinancials(entries) {
    const L = Array.isArray(entries) ? entries : [];
    let vtcPlatformGross = 0, vtcPrivateGross = 0, vtcOtherRev = 0;
    let vtcFees = 0, vtcExpenses = 0, vtcRides = 0;
    let oaGross = 0, oaCost = 0;
    const vtcWorkedDates = new Set();
    const oaByActivity = {};
    const oaRows = [];

    for (let i = 0; i < L.length; i++) {
      const e = L[i];
      if (!e) continue;
      if (e.t === "y") {
        vtcPlatformGross += (Number(e.esp) || 0) + (Number(e.bon) || 0);
        vtcFees += (Number(e.cs) || 0) + (Number(e.cp) || 0) + (Number(e.imp) || 0);
        vtcRides += Number(e.nc) || 0;
        if (e.date) vtcWorkedDates.add(e.date);
      } else if (e.t === "h") {
        vtcPrivateGross += Number(e.pc) || 0;
        vtcRides += Number(e.nc) || 0;
        if (e.date) vtcWorkedDates.add(e.date);
      } else if (e.t === "hp") {
        vtcPrivateGross += Number(e.amt) || 0;
        if (e.date) vtcWorkedDates.add(e.date);
      } else if (e.t === "r") {
        vtcOtherRev += Number(e.amt) || 0;
        vtcRides += Number(e.nc) || 0;
        if (e.date) vtcWorkedDates.add(e.date);
      } else if (e.t === "oa") {
        // STRICT : jamais compté dans les courses ni comme jour travaillé VTC
        const amt = Number(e.amt) || 0;
        const cost = Number(e.cost) || 0;
        const k = e.activity || (isEn() ? "Other" : "Autre");
        oaGross += amt;
        oaCost += cost;
        if (!oaByActivity[k]) oaByActivity[k] = { r: 0, c: 0, net: 0, count: 0 };
        oaByActivity[k].r += amt;
        oaByActivity[k].c += cost;
        oaByActivity[k].net += (amt - cost);
        oaByActivity[k].count += 1;
        oaRows.push(e);
      } else if (e.t === "d") {
        vtcExpenses += Number(e.amt) || 0;
      }
    }

    const vtcGross = vtcPlatformGross + vtcPrivateGross + vtcOtherRev;
    const vtcNet = vtcGross - vtcFees - vtcExpenses;
    const oaNet = oaGross - oaCost;
    const globalGross = vtcGross + oaGross;
    const globalExpenses = vtcExpenses + oaCost;
    const globalFees = vtcFees;
    const globalNet = vtcNet + oaNet;
    const oaSharePct = globalNet > 0 ? Math.round((oaNet / globalNet) * 100) : 0;

    oaRows.sort((x, y) => String(x.date || "").localeCompare(String(y.date || "")) || (x.id || 0) - (y.id || 0));

    return {
      vtcPlatformGross,
      vtcPrivateGross,
      vtcOtherRev,
      vtcGross,
      vtcFees,
      vtcExpenses,
      vtcNet,
      vtcRides,
      vtcWorkedDates,
      vtcWorkedDays: vtcWorkedDates.size,
      oaGross,
      oaCost,
      oaNet,
      oaByActivity,
      oaRows,
      oaSharePct,
      globalGross,
      globalExpenses,
      globalFees,
      globalNet
    };
  }

  // --- PARTIE I.4 : Détection intelligente & déclarations d'inactivité ---
  function hasVtcActivityOnDate(dateStr) {
    const st = ensureState();
    if (!st) return false;
    const entries = st.entries || [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e && e.date === dateStr && (e.t === "y" || e.t === "h" || e.t === "hp" || e.t === "r")) {
        return true;
      }
    }
    const km = st.km && st.km[dateStr];
    if (km && Number(km.e) > 0 && Number(km.s) > 0 && Number(km.e) > Number(km.s)) return true;
    return false;
  }

  // Vérifie si un jour est un repos habituel déplacé ponctuellement par un repos de remplacement dans la même semaine
  function getScheduleDayType(dateStr) {
    const st = ensureState();
    const baseWorkDays = getWorkDaysForDate(dateStr);
    const dow = parseDate(dateStr).getDay();
    const isBaseWork = baseWorkDays.includes(dow);
    const inact = (st && st.inactivity) || {};

    // Repos exceptionnel déclaré sur ce jour
    const decl = inact[dateStr];
    if (decl && decl.status === "declared" && decl.reason === "exceptional_rest") {
      return decl.restType === "replace" ? "exceptional_replace" : "exceptional_extra";
    }

    // Si ce jour était normalement un repos habituel mais a été remplacé par un autre jour de la même semaine
    if (!isBaseWork) {
      const wStart = mondayOf(dateStr);
      for (let i = 0; i < 7; i++) {
        const d = addDays(wStart, i);
        const od = inact[d];
        if (od && od.status === "declared" && od.reason === "exceptional_rest" && od.restType === "replace" && od.replacedDate === dateStr) {
          return "work_swapped";
        }
      }
      return "regular_rest";
    }

    return "scheduled_work";
  }

  function detectInactivity(fromStr, toStr, refToday) {
    const st = ensureState();
    if (!st) return { days: [], pending: [], declared: [], regularRest: [], swappedRest: [], extraInactive: [] };
    const limit = refToday && refToday < toStr ? refToday : toStr;
    const days = [];
    const pending = [];
    const declared = [];
    const regularRest = [];
    const swappedRest = [];
    const extraInactive = [];

    // Ne vérifie pas avant la toute première date d'activité saisie (évite de harceler un nouveau compte sur le passé vide)
    let firstActivityDate = null;
    for (let i = 0; i < (st.entries || []).length; i++) {
      const ed = st.entries[i] && st.entries[i].date;
      if (ed && (!firstActivityDate || ed < firstActivityDate)) firstActivityDate = ed;
    }

    let cur = fromStr;
    let guard = 0;
    while (cur <= limit && guard < 400) {
      guard++;
      const dtype = getScheduleDayType(cur);
      const worked = hasVtcActivityOnDate(cur);
      const decl = st.inactivity[cur] && st.inactivity[cur].status === "declared" ? st.inactivity[cur] : null;
      const beforeFirst = firstActivityDate ? cur < firstActivityDate : cur < limit;

      if (dtype === "regular_rest" && !worked) {
        regularRest.push(cur);
      } else if (dtype === "exceptional_replace") {
        swappedRest.push({ date: cur, declaration: decl });
        declared.push({ date: cur, declaration: decl });
      } else if (dtype === "exceptional_extra") {
        extraInactive.push({ date: cur, declaration: decl });
        declared.push({ date: cur, declaration: decl });
      } else if ((dtype === "scheduled_work" || dtype === "work_swapped") && !worked && !beforeFirst) {
        if (decl) {
          declared.push({ date: cur, declaration: decl });
          extraInactive.push({ date: cur, declaration: decl });
        } else {
          pending.push({ date: cur, status: "pending" });
        }
      }
      days.push({ date: cur, scheduleType: dtype, worked, declaration: decl });
      cur = addDays(cur, 1);
    }

    return { days, pending, declared, regularRest, swappedRest, extraInactive };
  }

  function saveInactivityDeclaration(dateStr, reason, opts) {
    const st = ensureState();
    if (!st || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
    const valid = INACT_REASONS.some(r => r.k === reason);
    if (!valid) return null;
    const o = opts || {};
    const rec = {
      reason,
      detail: String(o.detail || "").trim().slice(0, 240),
      status: "declared",
      updatedAt: Date.now()
    };
    if (reason === "exceptional_rest") {
      rec.restType = o.restType === "replace" ? "replace" : "extra";
    } else if (o.restType === "replace") {
      rec.restType = "replace";
    }
    if (rec.restType === "replace") {
      // Cherche le prochain repos habituel de la même semaine si non précisé (repos mobile)
      let rep = o.replacedDate || "";
      if (!rep) {
        const wStart = mondayOf(dateStr);
        const wDays = getWorkDaysForDate(dateStr);
        for (let i = 0; i < 7; i++) {
          const cand = addDays(wStart, i);
          if (!wDays.includes(parseDate(cand).getDay())) { rep = cand; break; }
        }
      }
      rec.replacedDate = rep;
    }
    st.inactivity[dateStr] = rec;
    persist(false);
    return rec;
  }

  function clearInactivityDeclaration(dateStr) {
    const st = ensureState();
    if (!st || !st.inactivity[dateStr]) return;
    delete st.inactivity[dateStr];
    persist(false);
  }

  function reasonLabel(k) {
    const r = INACT_REASONS.find(x => x.k === k);
    return r ? (isEn() ? r.en : r.fr) : String(k || "");
  }

  // --- PARTIE II, V & VI : Objectifs dynamiques & bilans hebdo / mensuel ---
  function computeDynamicGoal(period, refDateStr) {
    const st = ensureState();
    if (!st) return null;
    const ref = refDateStr || todayStr();
    const today = todayStr();
    const bounds = period === "month" ? monthBounds(ref) : [mondayOf(ref), addDays(mondayOf(ref), 6)];
    const start = bounds[0], end = bounds[1];

    const baseG = typeof G === "function" ? G() : { d: 0, w: 0, m: 0 };
    const referenceTarget = period === "month" ? Number(baseG.m || 0) : Number(baseG.w || 0);

    const periodEntries = (st.entries || []).filter(e => e && e.date >= start && e.date <= end);
    const split = splitFinancials(periodEntries);
    const inact = detectInactivity(start, end, today);

    let scheduledWorkDays = 0;
    let remainingWorkDays = 0;
    let elapsedWorkDays = 0;
    let mobileRestApplied = 0;
    // Protection repos mobile par semaine : une journée manquée sans donnée remplace d'abord
    // un repos habituel encore à venir dans la même semaine afin de ne pas gonfler l'objectif à tort.
    const weekBuckets = {};
    let cur = start;
    let guard = 0;
    while (cur <= end && guard < 40) {
      guard++;
      const dtype = getScheduleDayType(cur);
      const isPlannedWork = dtype === "scheduled_work" || dtype === "work_swapped";
      const decl = st.inactivity[cur] && st.inactivity[cur].status === "declared" ? st.inactivity[cur] : null;
      const worked = hasVtcActivityOnDate(cur);
      const wk = mondayOf(cur);
      if (!weekBuckets[wk]) weekBuckets[wk] = { missedNoData: 0, futureRest: 0 };

      if (isPlannedWork) {
        scheduledWorkDays++;
        if (cur < today) {
          elapsedWorkDays++;
          if (!worked && (!decl || decl.restType !== "replace")) {
            weekBuckets[wk].missedNoData++;
          }
        } else if (cur === today) {
          if (decl) elapsedWorkDays++;
          else remainingWorkDays++;
        } else {
          remainingWorkDays++;
        }
      } else if (dtype === "regular_rest" && cur >= today) {
        weekBuckets[wk].futureRest++;
      } else if (dtype === "exceptional_replace") {
        // Repos déplacé ponctuellement : ne compte pas comme un jour de travail en plus
      } else if (dtype === "exceptional_extra") {
        // Repos supplémentaire : ne réduit pas l'objectif de référence, mais le jour n'est plus disponible
        scheduledWorkDays++;
        elapsedWorkDays++;
      }
      cur = addDays(cur, 1);
    }

    Object.keys(weekBuckets).forEach(wk => {
      const b = weekBuckets[wk];
      const swap = Math.min(b.missedNoData, b.futureRest);
      if (swap > 0) {
        remainingWorkDays += swap;
        mobileRestApplied += swap;
      }
    });

    const realized = split.globalNet;
    const remainingAmount = Math.max(0, referenceTarget - realized);
    const achieved = referenceTarget > 0 && realized >= referenceTarget;
    const surplus = referenceTarget > 0 && realized > referenceTarget ? realized - referenceTarget : 0;
    const progressPct = referenceTarget > 0 ? Math.round((Math.max(0, realized) / referenceTarget) * 100) : 0;
    const baseDailyTarget = scheduledWorkDays > 0 ? Math.round(referenceTarget / scheduledWorkDays) : 0;

    // JAMAIS de division par zéro, JAMAIS d'objectif négatif
    let adjustedDailyTarget = 0;
    let noDaysLeftWarning = false;
    if (achieved) {
      adjustedDailyTarget = 0;
    } else if (remainingWorkDays > 0) {
      adjustedDailyTarget = Math.round(remainingAmount / remainingWorkDays);
    } else {
      adjustedDailyTarget = null;
      noDaysLeftWarning = referenceTarget > 0 && remainingAmount > 0;
    }

    const adjusted = !achieved && remainingWorkDays > 0 && adjustedDailyTarget !== baseDailyTarget;
    const periodStatus = end < today ? "complete" : "ongoing";
    const situation = progressPct >= 100 ? "A" : (progressPct >= 60 ? "B" : "C");

    // Estimation prudente pendant la période en cours (jamais présentée comme certitude)
    let forecastText = "";
    if (periodStatus === "ongoing" && referenceTarget > 0 && !achieved) {
      const avgPerWorked = split.vtcWorkedDays > 0 ? Math.round(realized / split.vtcWorkedDays) : 0;
      if (remainingWorkDays > 0 && adjustedDailyTarget !== null) {
        if (avgPerWorked > 0 && adjustedDailyTarget > avgPerWorked * 1.15) {
          forecastText = isEn()
            ? "Estimated pace: " + fmtMoney(remainingAmount) + " left across " + remainingWorkDays + " remaining day(s) (" + fmtMoney(adjustedDailyTarget) + "/day). Based on your current rhythm, an extra effort will likely be needed."
            : "Il vous reste " + fmtMoney(remainingAmount) + " à réaliser sur les " + remainingWorkDays + " journée(s) disponible(s). Votre objectif quotidien nécessaire est désormais de " + fmtMoney(adjustedDailyTarget) + ". Au regard de votre rythme actuel, un effort supplémentaire sera probablement nécessaire (estimation).";
        } else {
          forecastText = isEn()
            ? "Estimated pace: " + fmtMoney(remainingAmount) + " left across " + remainingWorkDays + " remaining day(s), i.e. " + fmtMoney(adjustedDailyTarget) + "/day."
            : "Il vous reste " + fmtMoney(remainingAmount) + " à réaliser sur les " + remainingWorkDays + " journée(s) disponible(s), soit " + fmtMoney(adjustedDailyTarget) + " par jour (estimation).";
        }
      } else if (noDaysLeftWarning) {
        forecastText = isEn()
          ? "No scheduled working days remain with " + fmtMoney(remainingAmount) + " left. You can add a working day or adjust next period's goal."
          : "Aucun jour de travail prévu ne reste alors qu’il manque encore " + fmtMoney(remainingAmount) + ". Tu peux ajouter une journée travaillée exceptionnelle si nécessaire.";
      }
    }

    let situationMsg = "";
    if (referenceTarget > 0) {
      if (situation === "A") {
        situationMsg = isEn()
          ? "Congratulations! You reached your " + (period === "month" ? "monthly" : "weekly") + " goal" + (split.oaNet > 0 ? " thanks to your combined activities." : ".") + " Keep up this momentum!"
          : "Félicitations ! Vous avez atteint votre objectif " + (period === "month" ? "mensuel" : "hebdomadaire") + (split.oaNet > 0 ? " grâce à vos différentes activités. Votre diversification des revenus contribue positivement à votre rentabilité." : ".") + " Continuez sur cette lancée !";
      } else if (situation === "B") {
        situationMsg = isEn()
          ? "You achieved " + progressPct + "% of your goal (" + fmtMoney(remainingAmount) + " remaining)." + (split.oaNet > 0 ? " Your other activities contributed positively." : "")
          : "Vous avez réalisé " + progressPct + " % de votre objectif " + (period === "month" ? "mensuel" : "hebdomadaire") + " (reste " + fmtMoney(remainingAmount) + ")." + (split.oaNet > 0 ? " Vos autres activités ont contribué positivement à votre résultat." : "") + " Une meilleure régularité vous aidera à atteindre votre prochaine cible.";
      } else {
        situationMsg = isEn()
          ? "You are at " + progressPct + "% of your goal (" + fmtMoney(remainingAmount) + " remaining). Review declared pauses and look for high-demand hours to bounce back smoothly."
          : "Vous êtes à " + progressPct + " % de votre objectif (" + fmtMoney(remainingAmount) + " restant). Vérifiez vos journées d’arrêt éventuelles et ciblez vos créneaux les plus rentables pour repartir sereinement.";
      }
    }

    return {
      period,
      start,
      end,
      periodStatus,
      referenceTarget,
      realized,
      remainingAmount,
      achieved,
      surplus,
      progressPct,
      scheduledWorkDays,
      elapsedWorkDays,
      remainingWorkDays,
      baseDailyTarget,
      adjustedDailyTarget,
      adjusted,
      mobileRestApplied,
      noDaysLeftWarning,
      situation,
      situationMsg,
      forecastText,
      split,
      inactivity: inact
    };
  }

  // --- PARTIE VII : Moteur Carburant unifié (Litres / Fractions de jauge, zéro pourcentage) ---
  function round2(v) {
    return Math.round((Number(v) || 0) * 100) / 100;
  }

  function fmtL2(v) {
    const n = round2(v);
    if (Number.isInteger(n)) return String(n) + " L";
    const s = (Math.abs(n * 10 - Math.round(n * 10)) < 0.001) ? n.toFixed(1) : n.toFixed(2);
    return s.replace(".", ",") + " L";
  }

  function getTankCapacity(st, rec) {
    if (rec && Number(rec.tankCapacitySnapshot) > 0) return Number(rec.tankCapacitySnapshot);
    const s = st || ensureState();
    const c = s && s.settings ? Number(s.settings.tankCapacityL) : 0;
    return Number.isFinite(c) && c > 0 && c <= 500 ? c : null;
  }

  function getGaugeDivisions(st, rec) {
    if (rec && Number(rec.gaugeDivisionsSnapshot) >= 2) return Math.round(Number(rec.gaugeDivisionsSnapshot));
    const s = st || ensureState();
    const d = s && s.settings ? Number(s.settings.gaugeDivisions) : 0;
    return Number.isFinite(d) && d >= 2 && d <= 24 ? Math.round(d) : null;
  }

  function fuelVarianceReasonLabel(k) {
    const hit = FUEL_VARIANCE_REASONS.find(r => r.k === k);
    return hit ? (isEn() ? hit.en : hit.fr) : String(k || "");
  }

  function getFuelPriceForType(st, fuelType) {
    const s = st || ensureState();
    if (!s || !s.settings) return 0;
    const fu = fuelType === "e" ? "e" : "d";
    const p = Number(fu === "e" ? s.settings.pe : s.settings.pd);
    return Number.isFinite(p) && p > 0 ? p : 0;
  }

  // Résout un niveau (initial ou final) à partir de L ou fraction de jauge uniquement (aucun pourcentage)
  function resolveFuelLevel(opts) {
    const o = opts || {};
    const mode = o.mode || "none";
    const cap = Number(o.tankCap) > 0 ? Number(o.tankCap) : null;
    const en = isEn();

    if (mode === "L") {
      const raw = o.liters;
      if (raw === null || raw === undefined || raw === "") {
        return { known: false, liters: null, unit: "L", full: false, label: "", reason: "missing_level" };
      }
      const v = Number(String(raw).replace(",", "."));
      if (!Number.isFinite(v) || v < 0) {
        return { known: false, liters: null, unit: "L", full: false, label: "", reason: "invalid_level" };
      }
      const lv = round2(v);
      const isFull = !!o.full || (cap !== null && Math.abs(lv - cap) <= 0.05);
      return {
        known: true,
        liters: lv,
        unit: "L",
        full: isFull,
        label: fmtL2(lv) + (isFull ? (en ? " (full)" : " (plein)") : (lv === 0 ? (en ? " (empty)" : " (vide)") : "")),
        estimated: !isFull
      };
    }

    if (mode === "frac") {
      const num = Number(o.fracNum);
      const den = Number(o.fracDen);
      if (!Number.isFinite(num) || !Number.isFinite(den) || den < 2 || num < 0 || num > den) {
        return { known: false, liters: null, unit: "frac", full: false, label: "", reason: "missing_fraction" };
      }
      const n = Math.round(num);
      const d = Math.round(den);
      const tag = n === 0 ? (en ? " (empty)" : " (vide)") : (n === d ? (en ? " (full)" : " (plein)") : "");
      if (n === 0) {
        return {
          known: true,
          liters: 0,
          unit: "frac",
          fracNum: 0,
          fracDen: d,
          full: false,
          label: "0/" + d + tag,
          estimated: false
        };
      }
      if (cap !== null) {
        const lv = round2((n / d) * cap);
        return {
          known: true,
          liters: lv,
          unit: "frac",
          fracNum: n,
          fracDen: d,
          full: n === d,
          label: n + "/" + d + tag + " (" + fmtL2(lv) + ")",
          estimated: n !== d
        };
      }
      // Sans capacité de réservoir : seul le plein (d/d) reste exploitable pour un cycle plein-à-plein
      if (n === d) {
        return {
          known: true,
          liters: null,
          unit: "frac",
          fracNum: d,
          fracDen: d,
          full: true,
          fullWithoutCap: true,
          label: d + "/" + d + tag,
          estimated: false
        };
      }
      return {
        known: false,
        liters: null,
        unit: "frac",
        fracNum: n,
        fracDen: d,
        full: false,
        label: n + "/" + d,
        reason: "missing_capacity"
      };
    }

    // Compatibilité douce avec les anciens relevés (plein coché)
    if (o.full) {
      return {
        known: true,
        liters: cap !== null ? round2(cap) : null,
        unit: "full",
        full: true,
        fullWithoutCap: cap === null,
        label: cap !== null ? (en ? "Full (" : "Plein (") + fmtL2(cap) + ")" : (en ? "Full" : "Plein"),
        estimated: false
      };
    }
    return { known: false, liters: null, unit: "none", full: false, label: "", reason: "missing_level" };
  }

  function hasNewFuelLevels(rec) {
    if (!rec) return false;
    return (rec.startLevelMode && rec.startLevelMode !== "none") ||
           (rec.endLevelMode && rec.endLevelMode !== "none") ||
           rec.startFull === true ||
           rec.endFull === true ||
           (rec.manualConsumedL !== undefined && rec.manualConsumedL !== null && rec.manualConsumedL !== "" && Number(rec.manualConsumedL) > 0);
  }

  // Retrouve le dernier niveau final connu strictement avant dateStr (pour continuité du stock carburant)
  function getPreviousFuelLevel(dateStr) {
    const st = ensureState();
    if (!st || !st.km || typeof st.km !== "object") return null;
    const dates = Object.keys(st.km).filter(d => d < dateStr).sort();
    for (let i = dates.length - 1; i >= 0; i--) {
      const d = dates[i];
      const rec = st.km[d] || {};
      const cap = getTankCapacity(st, rec);
      const endMode = rec.endLevelMode || (rec.pl ? "frac" : "none");
      let resolved = null;
      if (rec.endLevelMode === "L" && rec.endLiters !== undefined && rec.endLiters !== null && rec.endLiters !== "") {
        resolved = resolveFuelLevel({ mode: "L", liters: rec.endLiters, full: !!rec.endFull || !!rec.pl, tankCap: cap });
        if (resolved.known) {
          return {
            date: d,
            mode: "L",
            liters: resolved.liters,
            fracNum: null,
            fracDen: null,
            full: resolved.full,
            label: resolved.label,
            tankCapacitySnapshot: cap
          };
        }
      } else if (rec.endLevelMode === "frac" && rec.endFracDen >= 2 && rec.endFracNum !== undefined && rec.endFracNum !== null) {
        resolved = resolveFuelLevel({ mode: "frac", fracNum: rec.endFracNum, fracDen: rec.endFracDen, full: !!rec.endFull || !!rec.pl, tankCap: cap });
        return {
          date: d,
          mode: "frac",
          liters: resolved.liters,
          fracNum: Number(rec.endFracNum),
          fracDen: Number(rec.endFracDen),
          full: resolved.full,
          label: resolved.label,
          tankCapacitySnapshot: cap,
          gaugeDivisionsSnapshot: Number(rec.endFracDen)
        };
      } else if (rec.pl === true || rec.endFull === true) {
        const div = getGaugeDivisions(st, rec);
        if (div) {
          return {
            date: d,
            mode: "frac",
            liters: cap !== null ? round2(cap) : null,
            fracNum: div,
            fracDen: div,
            full: true,
            label: div + "/" + div + (isEn() ? " (full)" : " (plein)") + (cap !== null ? " (" + fmtL2(cap) + ")" : ""),
            tankCapacitySnapshot: cap,
            gaugeDivisionsSnapshot: div
          };
        }
        return {
          date: d,
          mode: "full",
          liters: cap !== null ? round2(cap) : null,
          fracNum: null,
          fracDen: null,
          full: true,
          label: (isEn() ? "Full" : "Plein") + (cap !== null ? " (" + fmtL2(cap) + ")" : ""),
          tankCapacitySnapshot: cap
        };
      }
      // Si la journée précédente existe mais n'a pas de niveau final connu, on ne saute pas pour inventer un stock
      if (rec && (Number(rec.s) > 0 || Number(rec.e) > 0 || endMode !== "none")) return null;
    }
    return null;
  }

  // Somme des approvisionnements carburant sur [startDate, endDate] avec prix historique par achat & zéro double comptage
  function getFuelPurchasesInSpan(st, startDate, endDate, fallbackPrice, lastKmRec) {
    const entries = (st && Array.isArray(st.entries)) ? st.entries : [];
    const items = [];
    let cost = 0;
    let litersFromEntries = 0;
    let hasExplicitEntryLiters = false;
    let missingPrice = false;
    let usedFallbackPrice = false;

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e || e.t !== "d" || e.cat !== "Carburant") continue;
      if (startDate && e.date < startDate) continue;
      if (endDate && e.date > endDate) continue;

      const amt = Number(e.amt) || 0;
      const snapPrice = Number(e.pricePerLiter) > 0 ? Number(e.pricePerLiter) : 0;
      const snapLiters = Number(e.liters) > 0 ? Number(e.liters) : 0;
      const effPrice = snapPrice || (Number(fallbackPrice) > 0 ? Number(fallbackPrice) : 0);

      let lit = 0;
      let litSource = "none";
      if (snapLiters > 0) {
        lit = round2(snapLiters);
        litSource = "snapshot";
        hasExplicitEntryLiters = true;
      } else if (amt > 0 && effPrice > 0) {
        lit = round2(amt / effPrice);
        litSource = snapPrice ? "snapshot_price" : "fallback_price";
        if (!snapPrice) usedFallbackPrice = true;
      } else if (amt > 0) {
        missingPrice = true;
      }

      cost += amt;
      litersFromEntries += lit;
      items.push({
        id: e.id,
        date: e.date,
        amt,
        liters: lit,
        pricePerLiter: snapPrice || effPrice || 0,
        litSource,
        fuelType: e.fuelType || ""
      });
    }

    // Litres saisis dans les anciens champs S.km[d].li (sans double comptage avec les dépenses !)
    const kmMap = (st && st.km) || {};
    let legacyPumpLiters = 0;
    let legacyEstLiters = 0;
    Object.keys(kmMap).forEach(d => {
      if ((startDate && d < startDate) || (endDate && d > endDate)) return;
      const rec = kmMap[d] || {};
      const li = Number(rec.li) || 0;
      if (li > 0) {
        if (rec.pl) legacyPumpLiters += li;
        else legacyEstLiters += li;
      }
    });

    let totalLiters = litersFromEntries;
    let litersSource = items.length > 0 ? "entries" : "none";
    let usedLegacyManual = false;

    if (items.length === 0 && legacyPumpLiters > 0) {
      totalLiters = round2(legacyPumpLiters);
      litersSource = "legacy_pump";
      usedLegacyManual = true;
      if (cost === 0 && fallbackPrice > 0) cost = Math.round(totalLiters * fallbackPrice);
    } else if (!hasExplicitEntryLiters && legacyPumpLiters > 0 && lastKmRec && lastKmRec.pl) {
      // Ancien relevé plein avec dépense ET litres pompe saisis manuellement : on garde les litres pompe (pas de double comptage)
      totalLiters = round2(legacyPumpLiters);
      litersSource = "legacy_pump_override";
      usedLegacyManual = true;
      missingPrice = false;
    } else if (items.length === 0 && legacyEstLiters > 0) {
      // Ancien relevé estimé sans achat financier
      usedLegacyManual = true;
      litersSource = "legacy_est";
    }

    return {
      items,
      count: items.length,
      cost: Math.round(cost),
      liters: round2(totalLiters),
      litersFromEntries: round2(litersFromEntries),
      legacyPumpLiters: round2(legacyPumpLiters),
      legacyEstLiters: round2(legacyEstLiters),
      litersKnown: !missingPrice,
      missingPrice,
      usedFallbackPrice,
      usedLegacyManual,
      litersSource,
      estimated: usedFallbackPrice || !(lastKmRec && (lastKmRec.pl || lastKmRec.endFull))
    };
  }

  // Résout l'équation fondamentale : Consommation = Stock initial + Approvisionnements - Stock final
  // Supporte aussi les deux sens (reconstitution du stock final ou initial) et les incohérences négatives.
  function solveFuelBalance(params) {
    const p = params || {};
    const en = isEn();
    const start = p.start || { known: false, liters: null, full: false, label: "", reason: "missing_level" };
    const end = p.end || { known: false, liters: null, full: false, label: "", reason: "missing_level" };
    const suppliedL = round2(Number(p.suppliedLiters) || 0);
    const suppliedKnown = p.suppliedKnown !== false;
    const suppliedCost = Number(p.suppliedCost) || 0;
    const manualConsumedL = (p.manualConsumedL !== undefined && p.manualConsumedL !== null && p.manualConsumedL !== "" && Number(p.manualConsumedL) > 0)
      ? round2(Number(p.manualConsumedL))
      : null;
    const dist = Number(p.dist) > 0 ? Number(p.dist) : 0;
    const minReliableKm = Number(p.minReliableKm) > 0 ? Number(p.minReliableKm) : DEFAULT_FUEL_CONFIG.minReliableKm;
    const legacyEstL = Number(p.legacyEstL) > 0 ? round2(Number(p.legacyEstL)) : 0;
    const variance = p.variance || null;

    const out = {
      status: "insufficient", // "verified" | "estimated" | "reconstituted" | "insufficient" | "inconsistency"
      reliableForAlerts: false,
      startLevel: start,
      endLevel: end,
      startLiters: start.liters,
      endLiters: end.liters,
      suppliedLiters: suppliedL,
      suppliedCost,
      suppliedKnown,
      availableLiters: null,
      consumedLiters: null,
      rawDeltaLiters: null,
      reconstitutedField: null, // "start" | "end" | null
      avgL100: null,
      msg: "",
      missingParts: [],
      variance
    };

    // Cas 1 : Cycle plein -> plein (fonctionne même sans connaître la capacité du réservoir)
    if (start.full && end.full) {
      if (!suppliedKnown) {
        out.status = "insufficient";
        out.missingParts.push(en ? "fuel price per liter" : "prix du litre");
        out.msg = en
          ? "Cannot compute exact consumption: set the fuel price per liter to convert purchases."
          : "Consommation non calculable : renseigne le prix du litre pour convertir tes approvisionnements.";
        return out;
      }
      out.consumedLiters = suppliedL;
      out.availableLiters = start.liters !== null ? round2(start.liters + suppliedL) : null;
      if (suppliedL < -0.01) {
        out.status = "inconsistency";
        out.rawDeltaLiters = suppliedL;
        out.consumedLiters = null;
        out.msg = en
          ? "Inconsistency: negative fuel total (" + fmtL2(suppliedL) + ")."
          : "Incohérence : total d’approvisionnement négatif (" + fmtL2(suppliedL) + ").";
        return out;
      }
      if (dist > 0 && suppliedL === 0) {
        out.status = "inconsistency";
        out.rawDeltaLiters = 0;
        out.msg = en
          ? "Inconsistency: " + dist + " km driven between two full tanks with 0 L added. Check for a forgotten refill."
          : "Incohérence : " + dist + " km parcourus entre deux pleins avec 0 L approvisionné (approvisionnement oublié ?).";
        return out;
      }
      if (dist > 0 && suppliedL > 0) {
        out.avgL100 = (suppliedL / dist) * 100;
        out.status = "verified";
        out.reliableForAlerts = dist >= minReliableKm && out.avgL100 > 1 && out.avgL100 < 40;
        return out;
      }
      out.status = "insufficient";
      out.missingParts.push(en ? "valid start/end odometer" : "kilométrage de départ et de fin");
      out.msg = en
        ? "Fuel consumed: " + fmtL2(suppliedL) + " (full-to-full). Add valid start/end mileage to compute L/100 km."
        : "Carburant consommé : " + fmtL2(suppliedL) + " (plein à plein). Renseigne le kilométrage départ/fin pour calculer les L/100 km.";
      return out;
    }

    // Cas 2 : Formule générale — Stock initial + Approvisionnements - Stock final
    if (start.liters !== null && end.liters !== null) {
      if (!suppliedKnown) {
        out.status = "insufficient";
        out.missingParts.push(en ? "price per liter for purchases" : "prix du litre des approvisionnements");
        out.msg = en
          ? "Consumption cannot be calculated: missing fuel price to convert one or more purchases."
          : "Consommation non calculable : prix du litre manquant pour convertir un approvisionnement.";
        return out;
      }
      const avail = round2(start.liters + suppliedL);
      const rawCons = round2(avail - end.liters);
      out.availableLiters = avail;
      out.rawDeltaLiters = rawCons;

      if (rawCons < -0.01) {
        // Ne JAMAIS transformer un résultat négatif en zéro !
        out.status = "inconsistency";
        out.consumedLiters = null;
        out.avgL100 = null;
        out.msg = en
          ? "Inconsistency to check: ending level (" + fmtL2(end.liters) + ") exceeds available fuel (" + fmtL2(avail) + "), delta " + fmtL2(rawCons) + ". Check for a forgotten refill or wrong gauge level."
          : "Incohérence à vérifier : niveau final (" + fmtL2(end.liters) + ") supérieur au stock disponible (" + fmtL2(avail) + "), écart de " + fmtL2(rawCons) + ". Vérifie un approvisionnement oublié ou les niveaux saisis.";
        return out;
      }
      if (dist > 0 && rawCons <= 0.01) {
        out.status = "inconsistency";
        out.consumedLiters = 0;
        out.avgL100 = null;
        out.msg = en
          ? "Inconsistency to check: " + dist + " km driven with 0 L consumed. Check levels or forgotten refill."
          : "Incohérence à vérifier : " + dist + " km parcourus avec 0 L consommé. Vérifie les niveaux ou un approvisionnement oublié.";
        return out;
      }
      out.consumedLiters = Math.max(0, rawCons);
      out.avgL100 = dist > 0 && out.consumedLiters > 0 ? (out.consumedLiters / dist) * 100 : null;
      const isEstimated = !(start.full && end.full) || !!p.usedFallbackPrice;
      out.status = isEstimated ? "estimated" : "verified";
      out.reliableForAlerts = !isEstimated && dist >= minReliableKm && out.avgL100 !== null && out.avgL100 > 1 && out.avgL100 < 40;
      if (out.avgL100 === null && dist === 0) {
        out.msg = en
          ? "Fuel consumed: " + fmtL2(out.consumedLiters) + ". Valid mileage needed to compute L/100 km."
          : "Carburant consommé : " + fmtL2(out.consumedLiters) + ". Kilométrage départ/fin requis pour calculer les L/100 km.";
      } else if (out.status === "estimated") {
        out.msg = en
          ? "Estimated from tank levels and recorded purchases."
          : "Estimation calculée à partir des niveaux de réservoir et approvisionnements.";
      }
      return out;
    }

    // Cas 3 : Reconstitution du stock final (Initial + Approv. - Consommation)
    if (start.liters !== null && end.liters === null && manualConsumedL !== null && suppliedKnown) {
      const avail = round2(start.liters + suppliedL);
      const reconEnd = round2(avail - manualConsumedL);
      out.availableLiters = avail;
      out.consumedLiters = manualConsumedL;
      out.rawDeltaLiters = reconEnd;
      if (reconEnd < -0.01) {
        out.status = "inconsistency";
        out.avgL100 = null;
        out.msg = en
          ? "Inconsistency: estimated final stock would be negative (" + fmtL2(reconEnd) + "). Check consumption or forgotten refill."
          : "Incohérence : le stock final reconstitué serait négatif (" + fmtL2(reconEnd) + "). Vérifie la consommation ou un approvisionnement oublié.";
        return out;
      }
      out.status = "reconstituted";
      out.reconstitutedField = "end";
      out.endLiters = Math.max(0, reconEnd);
      out.avgL100 = dist > 0 ? (manualConsumedL / dist) * 100 : null;
      out.msg = en
        ? "Ending stock reconstituted: " + fmtL2(out.endLiters) + " (initial + purchases − consumption)."
        : "Stock final reconstitué : " + fmtL2(out.endLiters) + " (initial + approvisionnements − consommation).";
      return out;
    }

    // Cas 4 : Reconstitution du stock initial (Final + Consommation - Approv.)
    if (end.liters !== null && start.liters === null && manualConsumedL !== null && suppliedKnown) {
      const reconStart = round2(end.liters + manualConsumedL - suppliedL);
      out.consumedLiters = manualConsumedL;
      out.rawDeltaLiters = reconStart;
      if (reconStart < -0.01) {
        out.status = "inconsistency";
        out.avgL100 = null;
        out.msg = en
          ? "Inconsistency: reconstituted starting stock would be negative (" + fmtL2(reconStart) + "). Check consumption or purchases."
          : "Incohérence : le stock initial reconstitué serait négatif (" + fmtL2(reconStart) + "). Vérifie la consommation ou les approvisionnements.";
        return out;
      }
      out.status = "reconstituted";
      out.reconstitutedField = "start";
      out.startLiters = Math.max(0, reconStart);
      out.availableLiters = round2(out.startLiters + suppliedL);
      out.avgL100 = dist > 0 ? (manualConsumedL / dist) * 100 : null;
      out.msg = en
        ? "Starting stock reconstituted: " + fmtL2(out.startLiters) + " (final + consumption − purchases)."
        : "Stock initial reconstitué : " + fmtL2(out.startLiters) + " (final + consommation − approvisionnements).";
      return out;
    }

    // Cas 5 : Fraction renseignée mais capacité réservoir manquante
    if (start.reason === "missing_capacity" || end.reason === "missing_capacity") {
      out.status = "insufficient";
      out.missingParts.push(en ? "tank capacity (L)" : "capacité du réservoir (L)");
      out.msg = en
        ? "Consumption non calculable: enter your tank capacity in Settings → Fuel to convert gauge divisions into liters."
        : "Consommation non calculable : renseigne la capacité du réservoir dans Réglages → Carburant pour convertir la jauge en litres.";
      return out;
    }

    // Cas 6 : Rétrocompatibilité anciens relevés v44 estimés (k.li > 0 sans niveaux début/fin)
    if (legacyEstL > 0 && start.liters === null && end.liters === null) {
      out.consumedLiters = legacyEstL;
      out.avgL100 = dist > 0 ? (legacyEstL / dist) * 100 : null;
      out.status = "estimated";
      out.reliableForAlerts = false;
      out.msg = en
        ? "Legacy estimated reading (without tank start/end levels)."
        : "Ancien relevé estimé (sans niveau de réservoir départ/fin).";
      return out;
    }

    // Cas 7 : Données insuffisantes (ex. achat 10 000 FCFA sans niveaux)
    if (!start.known) out.missingParts.push(en ? "starting fuel level" : "niveau initial");
    if (!end.known) out.missingParts.push(en ? "ending fuel level" : "niveau final");
    if (!suppliedKnown) out.missingParts.push(en ? "fuel price per liter" : "prix du litre");
    if (dist === 0) out.missingParts.push(en ? "valid start/end km" : "km départ/fin");
    out.status = "insufficient";
    out.msg = en
      ? "Consumption cannot be calculated: insufficient data" + (out.missingParts.length ? " (missing: " + out.missingParts.join(", ") + ")." : ".")
      : "Consommation non calculable : données insuffisantes" + (out.missingParts.length ? " (manque : " + out.missingParts.join(", ") + ")." : ".");
    return out;
  }

  // Calcule l'état complet carburant + km d'une journée donnée (remplace proprement l'ancien kmCalc)
  function computeDailyFuel(dateStr) {
    const st = ensureState();
    const k = (st && st.km && st.km[dateStr]) ? st.km[dateStr] : {};
    const s = Number(k.s) > 0 ? Number(k.s) : 0;
    const e = Number(k.e) > 0 ? Number(k.e) : 0;
    const kmInvalidOrder = s > 0 && e > 0 && e <= s;
    const dist = s > 0 && e > s ? (e - s) : 0;
    const fu = k.fu || (st && st.settings && st.settings.fu) || "d";
    const price = Number(k.price) > 0 ? Number(k.price) : getFuelPriceForType(st, fu);
    const cap = getTankCapacity(st, k);
    const cfg = normalizeFuelConfig(st && st.settings && st.settings.fuelConfig);

    const purch = getFuelPurchasesInSpan(st, dateStr, dateStr, price, k);

    // Détermine les niveaux départ & fin sans jamais inventer
    const startMode = k.startLevelMode || (k.startFull ? "full" : "none");
    const endMode = k.endLevelMode || (k.endFull || k.pl ? "full" : "none");

    const startRes = resolveFuelLevel({
      mode: startMode === "full" ? "none" : startMode,
      liters: k.startLiters,
      fracNum: k.startFracNum,
      fracDen: k.startFracDen,
      full: !!k.startFull,
      tankCap: cap
    });
    const endRes = resolveFuelLevel({
      mode: endMode === "full" ? "none" : endMode,
      liters: k.endLiters,
      fracNum: k.endFracNum,
      fracDen: k.endFracDen,
      full: !!k.endFull || !!k.pl,
      tankCap: cap
    });

    const balance = solveFuelBalance({
      start: startRes,
      end: endRes,
      suppliedLiters: purch.liters,
      suppliedKnown: purch.litersKnown,
      suppliedCost: purch.cost,
      usedFallbackPrice: purch.usedFallbackPrice,
      manualConsumedL: k.manualConsumedL,
      dist,
      minReliableKm: cfg.minReliableKm,
      legacyEstL: (!hasNewFuelLevels(k) && !k.pl && Number(k.li) > 0) ? Number(k.li) : 0,
      variance: k.fuelVariance || null
    });

    // Rétrocompatibilité avec les anciens relevés plein v44 (sans startFull ni startLevelMode)
    if (!hasNewFuelLevels(k) && k.pl && purch.liters > 0 && balance.status === "insufficient") {
      // Uniquement plein en fin de journée (sans niveau de départ connu) : reste estimé, jamais vérifié
      balance.consumedLiters = purch.liters;
      balance.avgL100 = dist > 0 ? (purch.liters / dist) * 100 : null;
      balance.status = "estimated";
      balance.reliableForAlerts = false;
      balance.msg = isEn()
        ? "Estimated from end-of-day fill-up (starting tank level not recorded)."
        : "Estimation à partir du plein de fin de journée (niveau de départ non renseigné).";
    } else if (!hasNewFuelLevels(k) && k.pl && purch.liters === 0 && purch.cost === 0) {
      balance.msg = isEn()
        ? "Record a Fuel expense or pump liters for this day."
        : "Saisis une dépense « Carburant » du jour ou les litres mis au plein.";
    }

    if (kmInvalidOrder) {
      balance.status = "inconsistency";
      balance.avgL100 = null;
      balance.reliableForAlerts = false;
      balance.msg = isEn()
        ? "Inconsistency: ending odometer must be greater than starting odometer."
        : "Incohérence : le kilométrage de fin doit être strictement supérieur à celui du départ.";
    }

    const litersForLegacy = balance.consumedLiters !== null ? balance.consumedLiters : 0;
    const costForLegacy = purch.cost;

    return {
      date: dateStr,
      s,
      e,
      eAutoFrom: k.eAutoFrom || "",
      eAutoSpanDays: Number(k.eAutoSpanDays) || 0,
      startAutoFrom: k.startAutoFrom || "",
      kmInvalidOrder,
      dist,
      pl: !!(k.pl || k.endFull),
      fu,
      price,
      tankCap: cap,
      fuel: purch.cost,
      suppliedLiters: purch.liters,
      suppliedKnown: purch.litersKnown,
      purchases: purch.items,
      purchaseCount: purch.count,
      liters: litersForLegacy,
      amount: costForLegacy,
      est: balance.status !== "verified",
      status: balance.status,
      balance,
      variance: k.fuelVariance || null,
      msg: balance.msg,
      has: !!(s || e || hasNewFuelLevels(k) || Number(k.li) > 0)
    };
  }

  function saveFuelVariance(dateStr, reason, note) {
    const st = ensureState();
    if (!st || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
    if (!st.km) st.km = {};
    if (!st.km[dateStr]) st.km[dateStr] = { s: 0, e: 0, pl: false, fu: st.settings.fu || "d", li: 0 };
    const valid = FUEL_VARIANCE_REASONS.some(r => r.k === reason);
    if (!valid) return false;
    st.km[dateStr].fuelVariance = {
      reason,
      note: String(note || "").trim().slice(0, 240),
      updatedAt: Date.now()
    };
    persist(false);
    return true;
  }

  function clearFuelVariance(dateStr) {
    const st = ensureState();
    if (!st || !st.km || !st.km[dateStr] || !st.km[dateStr].fuelVariance) return false;
    delete st.km[dateStr].fuelVariance;
    persist(false);
    return true;
  }

  function analyzeFuelIntervals(fromStr, toStr) {
    const st = ensureState();
    if (!st) {
      return {
        intervals: [], anomalies: [], reliableIntervals: [], estimatedIntervals: [],
        totalKm: 0, totalLiters: 0, totalSuppliedLiters: 0, totalCost: 0,
        avgL100: null, verifiedAvgL100: null, thresholdL100: null, upperBoundL100: null,
        status: "insufficient", streak: 0, advices: [], config: DEFAULT_FUEL_CONFIG
      };
    }

    const cfg = normalizeFuelConfig(st.settings.fuelConfig);
    const kmMap = st.km || {};
    const allDates = Object.keys(kmMap).sort();
    const dates = allDates.filter(d => (!fromStr || d >= fromStr) && (!toStr || d <= toStr));
    const intervals = [];
    const anomalies = [];

    // CORRECTION ANOMALIE #4 : initialise lastReading avec le dernier relevé STRICTEMENT ANTÉRIEUR à fromStr
    let lastReading = null; // { date, value, endLevel, fu }
    if (fromStr) {
      const priorDates = allDates.filter(d => d < fromStr);
      for (let p = priorDates.length - 1; p >= 0; p--) {
        const pd = priorDates[p];
        const prec = kmMap[pd] || {};
        const pv = Number(prec.e) > 0 ? Number(prec.e) : (Number(prec.s) > 0 ? Number(prec.s) : 0);
        if (pv > 0) {
          lastReading = { date: pd, value: pv, rec: prec };
          break;
        }
      }
    }

    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      const rec = kmMap[d] || {};
      const sVal = Number(rec.s) > 0 ? Number(rec.s) : 0;
      const eVal = Number(rec.e) > 0 ? Number(rec.e) : 0;
      const fu = rec.fu || st.settings.fu || "d";
      const price = Number(rec.price) > 0 ? Number(rec.price) : getFuelPriceForType(st, fu);
      const cap = getTankCapacity(st, rec);

      // Cas 1 : journée complète (départ + fin saisis)
      if (sVal > 0 && eVal > 0) {
        if (eVal <= sVal) {
          anomalies.push({ date: d, startDate: d, endDate: d, reason: "invalid_order", detail: "end<=start", s: sVal, e: eVal });
        } else {
          const dist = eVal - sVal;
          const isMultiAuto = !!(rec.eAutoFrom && Number(rec.eAutoSpanDays) > 1);
          const fuelEnd = isMultiAuto ? addDays(rec.eAutoFrom, -1) : d;
          const purch = getFuelPurchasesInSpan(st, d, fuelEnd >= d ? fuelEnd : d, price, rec);
          const startMode = rec.startLevelMode || (rec.startFull ? "full" : "none");
          const endMode = rec.endLevelMode || (rec.endFull || rec.pl ? "full" : "none");
          const startRes = resolveFuelLevel({
            mode: startMode === "full" ? "none" : startMode,
            liters: rec.startLiters, fracNum: rec.startFracNum, fracDen: rec.startFracDen,
            full: !!rec.startFull, tankCap: cap
          });
          const endRes = resolveFuelLevel({
            mode: endMode === "full" ? "none" : endMode,
            liters: rec.endLiters, fracNum: rec.endFracNum, fracDen: rec.endFracDen,
            full: !!rec.endFull || !!rec.pl, tankCap: cap
          });
          const bal = solveFuelBalance({
            start: startRes,
            end: endRes,
            suppliedLiters: purch.liters,
            suppliedKnown: purch.litersKnown,
            suppliedCost: purch.cost,
            usedFallbackPrice: purch.usedFallbackPrice,
            manualConsumedL: rec.manualConsumedL,
            dist,
            minReliableKm: cfg.minReliableKm,
            legacyEstL: (!hasNewFuelLevels(rec) && !rec.pl && Number(rec.li) > 0) ? Number(rec.li) : 0,
            variance: rec.fuelVariance || null
          });

          // Ancien relevé plein v44 sans niveau de départ connu -> estimé (correction anomalie #1)
          if (!hasNewFuelLevels(rec) && rec.pl && purch.liters > 0 && bal.status === "insufficient") {
            bal.consumedLiters = purch.liters;
            bal.avgL100 = (purch.liters / dist) * 100;
            bal.status = "estimated";
            bal.reliableForAlerts = false;
          }

          if (bal.status === "inconsistency") {
            anomalies.push({ date: d, startDate: d, endDate: fuelEnd >= d ? fuelEnd : d, reason: "fuel_inconsistency", detail: bal.msg, deltaL: bal.rawDeltaLiters });
          }

          intervals.push({
            startDate: d,
            endDate: isMultiAuto ? rec.eAutoFrom : d,
            missingDays: [],
            isMultiDay: isMultiAuto,
            startKm: sVal,
            endKm: eVal,
            dist,
            suppliedLiters: purch.liters,
            liters: bal.consumedLiters !== null ? bal.consumedLiters : 0,
            cost: purch.cost,
            l100: bal.avgL100,
            status: bal.status,
            estimated: bal.status !== "verified",
            reliable: !!bal.reliableForAlerts
          });
          lastReading = { date: d, value: eVal, rec };
        }
        continue;
      }

      // Cas 2 : un seul relevé ce jour — intervalle réel depuis le relevé précédent
      const pointVal = eVal > 0 ? eVal : sVal;
      if (pointVal > 0) {
        if (lastReading) {
          if (pointVal <= lastReading.value) {
            anomalies.push({ date: d, startDate: lastReading.date, endDate: d, reason: "invalid_order", detail: "cur<=prev", s: lastReading.value, e: pointVal });
          } else {
            const dist = pointVal - lastReading.value;
            const spanDays = daysBetween(lastReading.date, d);
            const missingDays = [];
            for (let g = 1; g < spanDays; g++) missingDays.push(addDays(lastReading.date, g));
            const fuelStart = addDays(lastReading.date, 1);
            const purch = getFuelPurchasesInSpan(st, fuelStart, d, price, rec);

            // Niveau initial = fin du relevé précédent ; niveau final = relevé actuel
            const prevRec = lastReading.rec || {};
            const prevCap = getTankCapacity(st, prevRec);
            const prevEndMode = prevRec.endLevelMode || (prevRec.endFull || prevRec.pl ? "full" : "none");
            const curMode = eVal > 0
              ? (rec.endLevelMode || (rec.endFull || rec.pl ? "full" : "none"))
              : (rec.startLevelMode || (rec.startFull ? "full" : "none"));
            const startRes = resolveFuelLevel({
              mode: prevEndMode === "full" ? "none" : prevEndMode,
              liters: prevRec.endLiters, fracNum: prevRec.endFracNum, fracDen: prevRec.endFracDen,
              full: !!prevRec.endFull || !!prevRec.pl, tankCap: prevCap
            });
            const endRes = resolveFuelLevel({
              mode: curMode === "full" ? "none" : curMode,
              liters: eVal > 0 ? rec.endLiters : rec.startLiters,
              fracNum: eVal > 0 ? rec.endFracNum : rec.startFracNum,
              fracDen: eVal > 0 ? rec.endFracDen : rec.startFracDen,
              full: eVal > 0 ? (!!rec.endFull || !!rec.pl) : !!rec.startFull,
              tankCap: cap
            });
            const bal = solveFuelBalance({
              start: startRes,
              end: endRes,
              suppliedLiters: purch.liters,
              suppliedKnown: purch.litersKnown,
              suppliedCost: purch.cost,
              usedFallbackPrice: purch.usedFallbackPrice,
              dist,
              minReliableKm: cfg.minReliableKm,
              legacyEstL: (!hasNewFuelLevels(rec) && !rec.pl && Number(rec.li) > 0) ? Number(rec.li) : 0
            });

            if (bal.status === "inconsistency") {
              anomalies.push({ date: d, startDate: lastReading.date, endDate: d, reason: "fuel_inconsistency", detail: bal.msg, deltaL: bal.rawDeltaLiters });
            }

            intervals.push({
              startDate: lastReading.date,
              endDate: d,
              missingDays,
              isMultiDay: missingDays.length > 0 || spanDays > 1,
              startKm: lastReading.value,
              endKm: pointVal,
              dist,
              suppliedLiters: purch.liters,
              liters: bal.consumedLiters !== null ? bal.consumedLiters : 0,
              cost: purch.cost,
              l100: bal.avgL100,
              status: bal.status,
              estimated: bal.status !== "verified",
              reliable: !!bal.reliableForAlerts
            });
          }
        }
        lastReading = { date: d, value: pointVal, rec };
      }
    }

    // CORRECTION ANOMALIE #2 : totalCost et totalSuppliedLiters incluent TOUS les achats Carburant de la période,
    // même sur les journées sans relevé compteur !
    const defaultPrice = getFuelPriceForType(st, st.settings.fu || "d");
    const periodPurch = getFuelPurchasesInSpan(st, fromStr, toStr, defaultPrice, null);
    const totalCost = Math.max(periodPurch.cost, intervals.reduce((a, x) => a + x.cost, 0));
    const totalSuppliedLiters = periodPurch.liters;

    const totalKm = intervals.reduce((a, x) => a + x.dist, 0);
    const validConsumed = intervals.filter(x =>
      (x.status === "verified" || x.status === "estimated" || x.status === "reconstituted") &&
      x.liters > 0 && x.dist > 0
    );
    const fuelKm = validConsumed.reduce((a, x) => a + x.dist, 0);
    const totalLiters = round2(validConsumed.reduce((a, x) => a + x.liters, 0));
    const avgL100 = fuelKm > 0 && totalLiters > 0 ? (totalLiters / fuelKm) * 100 : null;

    // Seules les MESURES VÉRIFIÉES (plein -> plein) alimentent le seuil de référence et les alertes !
    const reliableIntervals = intervals.filter(x => x.status === "verified" && x.reliable && x.l100 !== null && x.l100 > 1 && x.l100 < 40);
    const estimatedIntervals = intervals.filter(x => (x.status === "estimated" || x.status === "reconstituted") && x.l100 !== null);
    const verKm = reliableIntervals.reduce((a, x) => a + x.dist, 0);
    const verL = reliableIntervals.reduce((a, x) => a + x.liters, 0);
    const verifiedAvgL100 = verKm > 0 && verL > 0 ? (verL / verKm) * 100 : null;

    let thresholdL100 = null;
    if (cfg.targetL100 > 0) thresholdL100 = cfg.targetL100;
    else if (reliableIntervals.length >= 2 && verifiedAvgL100 !== null) {
      thresholdL100 = verifiedAvgL100;
    }

    const upperBoundL100 = thresholdL100 !== null ? thresholdL100 * (1 + cfg.tolerancePct / 100) : null;

    let streak = 0;
    if (upperBoundL100 !== null && reliableIntervals.length > 0) {
      for (let i = reliableIntervals.length - 1; i >= 0; i--) {
        if (reliableIntervals[i].l100 > upperBoundL100) streak++;
        else break;
      }
    }

    let status = "insufficient";
    if (reliableIntervals.length === 0 || upperBoundL100 === null) {
      status = "insufficient";
    } else if (streak >= cfg.strongAlertStreak) {
      status = "strong_alert";
    } else if (streak >= cfg.alertStreak) {
      status = "alert";
    } else if (streak >= cfg.vigilanceStreak) {
      status = "vigilance";
    } else {
      status = "ok";
    }

    const advices = [];
    const kmAnoms = anomalies.filter(a => a.reason === "invalid_order");
    const fuelAnoms = anomalies.filter(a => a.reason === "fuel_inconsistency");
    if (kmAnoms.length > 0) {
      advices.push(isEn()
        ? kmAnoms.length + " odometer reading(s) appear inconsistent and were excluded from consumption calculations (raw data kept)."
        : kmAnoms.length + " relevé(s) kilométrique(s) incohérent(s) ont été écartés des calculs de consommation (données originales conservées).");
    }
    if (fuelAnoms.length > 0) {
      advices.push(isEn()
        ? fuelAnoms.length + " fuel stock inconsistency/inconsistencies detected. Review and justify directly on the concerned day."
        : fuelAnoms.length + " incohérence(s) de stock carburant détectée(s). Vérifie ou justifie l’écart sur la journée concernée.");
    }
    if (status === "strong_alert") {
      advices.push(isEn()
        ? "Reinforced alert: " + streak + " consecutive verified readings exceeded your threshold (+" + cfg.tolerancePct + "% tolerance)."
        : "Alerte renforcée : " + streak + " mesures vérifiées consécutives au-dessus de votre seuil (marge " + cfg.tolerancePct + " %). Vérifie pression des pneus, entretien et ralenti.");
    } else if (status === "alert") {
      advices.push(isEn()
        ? "Overconsumption alert: 2 consecutive verified readings exceeded your threshold."
        : "Alerte de surconsommation : 2 mesures vérifiées consécutives au-dessus du seuil. Surveille accélérations, trafic et entretien.");
    } else if (status === "vigilance") {
      advices.push(isEn()
        ? "Vigilance note: your latest verified reading is above your usual threshold."
        : "Conseil de vigilance : votre dernière mesure vérifiée dépasse légèrement votre seuil. Vérifie le prochain plein avant de conclure.");
    } else if (status === "ok") {
      advices.push(isEn()
        ? "Your consumption remains stable across verified full-to-full cycles."
        : "Votre consommation reste stable sur les mesures vérifiées.");
    } else {
      advices.push(isEn()
        ? "Monitoring: overconsumption alerts only use verified full-to-full cycles of at least " + cfg.minReliableKm + " km."
        : "Surveillance : les alertes de surconsommation utilisent uniquement des mesures vérifiées (plein à plein) d’au moins " + cfg.minReliableKm + " km.");
    }

    const periodEntries = (st.entries || []).filter(e => e && (!fromStr || e.date >= fromStr) && (!toStr || e.date <= toStr));
    const sp = splitFinancials(periodEntries);
    if (totalCost > 0 && sp.vtcGross > 0 && totalCost / sp.vtcGross >= 0.35) {
      advices.push(isEn()
        ? "Fuel represents " + Math.round(totalCost / sp.vtcGross * 100) + "% of your transport revenue."
        : "Le carburant représente " + Math.round(totalCost / sp.vtcGross * 100) + " % de vos recettes VTC.");
    }

    return {
      intervals,
      anomalies,
      reliableIntervals,
      estimatedIntervals,
      totalKm,
      totalLiters,
      totalSuppliedLiters,
      totalCost,
      avgL100,
      verifiedAvgL100,
      thresholdL100,
      upperBoundL100,
      status,
      streak,
      advices,
      config: cfg
    };
  }

  // Alias rétrocompatible corrigé (évite le bug v44 qui ignorait les dépenses dès qu'un jour avait li > 0)
  function sumFuelInSpan(st, startDate, endDate, fallbackPrice, lastKmRec) {
    const p = getFuelPurchasesInSpan(st, startDate, endDate, fallbackPrice, lastKmRec);
    return {
      cost: p.cost,
      liters: p.liters,
      estimated: p.estimated,
      missingPrice: p.missingPrice,
      items: p.items
    };
  }

  // --- UI Helpers ---
  function renderScheduleSettings() {
    const st = ensureState();
    if (!st) return "";
    const en = isEn();
    const cur = st.settings.workDays;
    const wh = st.settings.workHours || normalizeWorkHours({});
    const btns = WEEKDAYS.map(w => {
      const on = cur.includes(w.d);
      return '<button type="button" class="ft-wd-btn' + (on ? " on" : "") + '" data-a="actwd" data-v="' + w.d + '" aria-pressed="' + (on ? "true" : "false") + '">' + escH(en ? w.shortEn : w.shortFr) + '</button>';
    }).join("");
    const restNames = WEEKDAYS.filter(w => !cur.includes(w.d)).map(w => en ? w.longEn : w.longFr);
    const summary = en
      ? cur.length + " working day(s)/week · Regular rest: " + (restNames.length ? restNames.join(", ") : "none")
      : cur.length + " jour(s) travaillé(s) / semaine · Repos habituel : " + (restNames.length ? restNames.join(", ") : "aucun");
    const note = en
      ? "Changes apply from today forward; past periods keep their previous schedule."
      : "Toute modification s’applique à partir d’aujourd’hui sans réécrire les périodes passées.";

    const whBody = wh.enabled
      ? '<div class="ft-wh-grid">' +
          '<div><label for="ftWhStart">' + escH(en ? "Start time" : "Heure de début") + '</label><input id="ftWhStart" type="time" data-ft-wh="startTime" value="' + escH(wh.startTime) + '"></div>' +
          '<div><label for="ftWhEnd">' + escH(en ? "End time" : "Heure de fin") + '</label><input id="ftWhEnd" type="time" data-ft-wh="endTime" value="' + escH(wh.endTime) + '"></div>' +
        '</div>' +
        '<label for="ftWhTarget" style="display:block;font-size:12.5px;margin-top:8px">' + escH(en ? "Target working hours per day (flexible)" : "Heures de travail visées par jour (flexible)") + '</label>' +
        '<input id="ftWhTarget" type="number" min="0.5" max="24" step="0.5" data-ft-wh="targetHours" value="' + escH(wh.targetHours) + '">' +
        '<label class="ft-wh-check"><input type="checkbox" data-ft-wh="breakEnabled"' + (wh.breakEnabled ? " checked" : "") + '> ' + escH(en ? "Plan a flexible break" : "Définir une pause flexible") + '</label>' +
        (wh.breakEnabled
          ? '<div class="ft-wh-grid">' +
              '<div><label for="ftWhBStart">' + escH(en ? "Break start" : "Heure de pause") + '</label><input id="ftWhBStart" type="time" data-ft-wh="breakStart" value="' + escH(wh.breakStart) + '"></div>' +
              '<div><label for="ftWhBEnd">' + escH(en ? "Resume work" : "Reprise du travail") + '</label><input id="ftWhBEnd" type="time" data-ft-wh="breakEnd" value="' + escH(wh.breakEnd) + '"></div>' +
            '</div>'
          : '') +
        '<label class="ft-wh-check"><input type="checkbox" data-ft-wh="remindersEnabled"' + (wh.remindersEnabled ? " checked" : "") + '> ' + escH(en ? "Send gentle break / end-of-day reminders" : "Rappels discrets (pause, reprise et fin de journée)") + '</label>' +
        '<div class="note">' + escH(en
          ? "Optional and fully independent: never blocks entries or affects your financial calculations."
          : "Totalement facultatif et indépendant : ne bloque aucune saisie et ne modifie pas tes calculs financiers.") + '</div>'
      : '<div class="note">' + escH(en
          ? "Optional: define your usual start/end hours and break time to get gentle reminders."
          : "Facultatif : indique tes horaires habituels et ta pause pour recevoir des rappels discrets.") + '</div>';

    return '<div class="sec"><h2>' + escH(en ? "Weekly work schedule" : "Planning hebdomadaire de travail") + '</h2>' +
      '<div class="ft-wd-grid">' + btns + '</div>' +
      '<div class="ft-wd-summary">' + escH(summary) + '</div>' +
      '<div class="note">' + escH(note) + '</div></div>' +
      '<div class="sec"><h2>' + escH(en ? "Daily hours & flexible break" : "Horaires journaliers et pause flexible") + '</h2>' +
      '<label class="ft-wh-check" style="margin-top:0"><input type="checkbox" data-ft-wh="enabled"' + (wh.enabled ? " checked" : "") + '> ' + escH(en ? "Enable daily schedule & break tracking" : "Activer mes horaires de travail et pauses") + '</label>' +
      whBody + '</div>';
  }

  function renderFuelThresholdSettings() {
    const st = ensureState();
    if (!st) return "";
    const cfg = st.settings.fuelConfig;
    return '<div class="sec"><h2>' + escH(isEn() ? "Consumption reliability thresholds" : "Seuils de fiabilité carburant") + '</h2>' +
      '<div class="ft-fuel-cfg-grid">' +
        '<div><label for="ftFuelTarget">' + escH(isEn() ? "Target (L/100 km)" : "Seuil cible (L/100 km)") + '</label>' +
          '<input id="ftFuelTarget" data-ft-fuelcfg="targetL100" inputmode="decimal" placeholder="' + escH(isEn() ? "Auto" : "Auto") + '" value="' + (cfg.targetL100 > 0 ? cfg.targetL100 : "") + '"></div>' +
        '<div><label for="ftFuelMinKm">' + escH(isEn() ? "Min reliable km" : "Distance min. fiable (km)") + '</label>' +
          '<input id="ftFuelMinKm" data-ft-fuelcfg="minReliableKm" inputmode="numeric" value="' + cfg.minReliableKm + '"></div>' +
      '</div>' +
      '<label for="ftFuelTol">' + escH(isEn() ? "Tolerance margin above threshold (%)" : "Marge de tolérance au-dessus du seuil (%)") + '</label>' +
      '<input id="ftFuelTol" data-ft-fuelcfg="tolerancePct" inputmode="decimal" value="' + cfg.tolerancePct + '">' +
      '<div class="note">' + escH(isEn()
        ? "1st reliable exceedance = vigilance note · 2 consecutive = alert · 3+ consecutive = reinforced alert."
        : "1er dépassement fiable = conseil de vigilance · 2 consécutifs = alerte surconsommation · 3+ consécutifs = alerte renforcée.") + '</div></div>';
  }

  function getEndOfDayHour() {
    const st = ensureState();
    const wh = st && st.settings && st.settings.workHours;
    if (wh && wh.enabled && isValidTime(wh.endTime)) {
      const m = timeToMinutes(wh.endTime);
      if (m !== null) return Math.floor(m / 60);
    }
    return 20;
  }

  function getAlerts() {
    const st = ensureState();
    if (!st) return [];
    const en = isEn();
    const out = [];
    const now = new Date();
    const today = todayStr();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const wh = st.settings.workHours || normalizeWorkHours({});

    // Ne rien envoyer tant que l'utilisateur n'a saisi aucune activité VTC ni relevé kilométrique
    const hasAnyVtc = (st.entries || []).some(e => e && (e.t === "y" || e.t === "h" || e.t === "hp" || e.t === "r"));
    const hasAnyKm = st.km && typeof st.km === "object" && Object.keys(st.km).some(d => {
      const k = st.km[d];
      return k && Number(k.e) > 0 && Number(k.s) > 0 && Number(k.e) > Number(k.s);
    });

    // Rappels souples de pause / reprise / fin de journée (si activés par l'utilisateur)
    if (wh.enabled && wh.remindersEnabled && getScheduleDayType(today) === "scheduled_work") {
      if (wh.breakEnabled) {
        const bs = timeToMinutes(wh.breakStart);
        const be = timeToMinutes(wh.breakEnd);
        if (bs !== null && nowMin >= bs && nowMin <= bs + 45) {
          out.push({
            id: "wh-break-" + today,
            type: "reminder",
            title: en ? "Time for your break" : "C’est l’heure de ta pause",
            body: (en ? "Planned break at " : "Pause prévue à ") + wh.breakStart + (wh.breakEnd ? (en ? " until " : " jusqu’à ") + wh.breakEnd : "") + ".",
            action: "home",
            priority: 2
          });
        }
        if (be !== null && nowMin >= be && nowMin <= be + 45) {
          out.push({
            id: "wh-resume-" + today,
            type: "reminder",
            title: en ? "Back to work" : "Reprise du travail",
            body: (en ? "Your break ended at " : "Ta pause s’est terminée à ") + wh.breakEnd + ". " + (en ? "Have a safe shift!" : "Bonne reprise et prudence sur la route !"),
            action: "home",
            priority: 2
          });
        }
      }
      const et = timeToMinutes(wh.endTime);
      if (et !== null && nowMin >= et && nowMin <= et + 120) {
        out.push({
          id: "wh-end-" + today,
          type: "reminder",
          title: en ? "End of your workday" : "Fin de ta journée prévue",
          body: (en ? "Scheduled end at " : "Fin prévue à ") + wh.endTime + ". " + (en ? "Remember to log your closing figures." : "Pense à vérifier tes opérations et ton kilométrage de fin."),
          action: "home",
          priority: 2
        });
      }
    }

    if (!hasAnyVtc && !hasAnyKm) return out;

    // Alerte douce en fin de journée si aucune donnée n'est encore saisie aujourd'hui
    if (getScheduleDayType(today) === "scheduled_work" && !hasVtcActivityOnDate(today) && !(st.inactivity[today] && st.inactivity[today].status === "declared")) {
      const eodHour = getEndOfDayHour();
      if (now.getHours() >= eodHour) {
        out.push({
          id: "inact-today-" + today,
          type: "reminder",
          title: en ? "No activity recorded today" : "Aucune donnée enregistrée aujourd’hui",
          body: en
            ? "If you worked today, log your revenues/mileage. Otherwise confirm it on the Home screen."
            : "Si tu as travaillé aujourd’hui, complète tes données. Sinon, tu pourras confirmer ton absence depuis l’Accueil.",
          action: "home",
          priority: 1
        });
      }
    }

    // Alerte de confirmation au retour pour les journées travaillées manquées cette semaine
    const wStart = mondayOf(today);
    const yesterday = addDays(today, -1);
    if (yesterday >= wStart) {
      const det = detectInactivity(wStart, yesterday, yesterday);
      if (det.pending.length > 0) {
        const labels = det.pending.slice(0, 3).map(p => dayLabel(p.date)).join(", ");
        out.push({
          id: "inact-pending-" + det.pending[0].date + "-" + det.pending.length,
          type: "reminder",
          title: en ? "Missed working day to confirm" : "Journée manquée à confirmer",
          body: en
            ? "No data recorded for: " + labels + ". Tap to confirm whether you worked or didn't work (and why)."
            : "Aucune donnée enregistrée pour : " + labels + ". Confirme si tu as travaillé ou non (avec le motif).",
          action: "home",
          priority: 1
        });
      }
    }
    return out;
  }

  function renderInactivityPromptCard() {
    const st = ensureState();
    if (!st) return "";
    // Ne rien afficher tant que l'utilisateur n'a saisi aucune activité VTC ni relevé kilométrique
    const hasAnyVtc = (st.entries || []).some(e => e && (e.t === "y" || e.t === "h" || e.t === "hp" || e.t === "r"));
    const hasAnyKm = st.km && typeof st.km === "object" && Object.keys(st.km).some(d => {
      const k = st.km[d];
      return k && Number(k.e) > 0 && Number(k.s) > 0 && Number(k.e) > Number(k.s);
    });
    if (!hasAnyVtc && !hasAnyKm) return "";

    const today = todayStr();
    const wStart = mondayOf(today);
    // Ne pas signaler la journée en cours dès le matin : uniquement les jours passés, ou aujourd'hui après l'heure de fin prévue (20 h par défaut)
    const eodHour = getEndOfDayHour();
    const cutoff = (new Date().getHours() >= eodHour) ? today : addDays(today, -1);
    if (cutoff < wStart) return "";
    const det = detectInactivity(wStart, cutoff, cutoff);
    if (!det.pending.length) return "";

    const rows = det.pending.map(item => {
      const d = item.date;
      const isOpen = openInactDate === d;
      const mode = draftMode[d] || "";
      const selR = draftReason[d] || "";
      const selRest = draftRestType[d] || "replace";
      const detVal = draftDetail[d] || "";
      const en = isEn();
      let body = "";
      if (isOpen) {
        const workedChoices = INACT_REASONS.filter(r => r.k === "no_clients" || r.k === "unrecorded");
        const absentChoices = INACT_REASONS.filter(r => r.k !== "no_clients" && r.k !== "unrecorded");
        const listToShow = mode === "worked" ? workedChoices : (mode === "absent" ? absentChoices : []);
        const wDays = getWorkDaysForDate(d);
        const ws = mondayOf(d);
        let hasRestInWeek = false;
        for (let i = 0; i < 7; i++) {
          if (!wDays.includes(parseDate(addDays(ws, i)).getDay())) { hasRestInWeek = true; break; }
        }
        body = '<div class="ft-inact-choice-row">' +
          '<button type="button" class="btn ' + (mode === "worked" ? "" : "alt") + '" data-a="inactmode" data-v="' + d + '|worked">' + escH(en ? "I worked" : "J’ai travaillé") + '</button>' +
          '<button type="button" class="btn ' + (mode === "absent" ? "" : "alt") + '" data-a="inactmode" data-v="' + d + '|absent">' + escH(en ? "I didn’t work" : "Je n’ai pas travaillé") + '</button>' +
        '</div>' +
        (mode === "worked"
          ? '<button type="button" class="btn alt" style="margin-top:8px;padding:10px" data-a="inactfill" data-v="' + d + '">' + escH(en ? "Enter data for this day" : "Compléter les données de cette journée") + '</button>'
          : '') +
        (listToShow.length
          ? '<div class="ft-inact-reasons">' +
              listToShow.map(r => '<button type="button" class="ft-inact-reason' + (selR === r.k ? " on" : "") + '" data-a="inactpick" data-v="' + d + '|' + r.k + '">' + escH(en ? r.en : r.fr) + '</button>').join("") +
            '</div>'
          : '') +
        (mode === "absent" && selR && hasRestInWeek
          ? '<div style="margin-top:8px"><div class="note" style="margin:0 0 6px">' + escH(en ? "Should this missed day replace your planned rest day for the week?" : "Souhaites-tu considérer cette absence comme ton jour de repos de la semaine ?") + '</div>' +
              '<div class="chips">' +
                '<button type="button" class="' + (selRest === "replace" ? "on" : "") + '" data-a="inactrest" data-v="' + d + '|replace">' + escH(en ? "Replace my usual rest" : "Remplacer mon repos habituel") + '</button>' +
                '<button type="button" class="' + (selRest === "extra" ? "on" : "") + '" data-a="inactrest" data-v="' + d + '|extra">' + escH(en ? "Keep planned rest day" : "Garder mon jour de repos") + '</button>' +
              '</div></div>'
          : '') +
        (selR
          ? '<label for="inactDet_' + d + '" style="margin-top:8px;display:block;font-size:12.5px">' + escH(en ? "Details (optional)" : "Précision / motif (facultatif)") + '</label>' +
            '<input id="inactDet_' + d + '" data-ft-inact-det="' + d + '" value="' + escH(detVal) + '" maxlength="200">' +
            '<div class="row" style="margin-top:8px;gap:8px">' +
              '<button type="button" class="btn" style="margin-top:0;flex:1" data-a="inactsave" data-v="' + d + '">' + escH(en ? "Save" : "Enregistrer") + '</button>' +
              '<button type="button" class="btn alt" style="margin-top:0" data-a="inactopen" data-v="">' + escH(en ? "Later" : "Plus tard") + '</button>' +
            '</div>'
          : '');
      }
      return '<div class="ft-inact-day">' +
        '<div class="row" style="margin:0"><b>' + escH(dayLabel(d)) + '</b><button type="button" class="del" data-a="inactopen" data-v="' + (isOpen ? "" : d) + '">' + escH(isOpen ? (en ? "Close" : "Fermer") : (en ? "Confirm" : "Confirmer")) + '</button></div>' +
        '<div class="note" style="margin:4px 0 0">' + escH(en
          ? "Missed working day (no data recorded). Please confirm whether you worked or didn’t work."
          : "Journée manquée (aucune donnée enregistrée). Confirme si tu as travaillé ou non.") + '</div>' +
        body +
      '</div>';
    }).join("");

    return '<div class="blk ft-inact-card" data-ft-block="inactivity">' +
      '<div class="row" style="margin:0"><h2 style="margin:0">' + escH(isEn() ? "Missed day(s) to confirm" : "Journée(s) à confirmer") + '</h2><span class="ft-act-badge warn">' + det.pending.length + '</span></div>' +
      '<div class="note" style="margin:4px 0 0">' + escH(isEn()
        ? "Each missed day is recorded with your reason so your summary reflects reality."
        : "Chaque absence et son motif sont pris en compte dans ton Bilan pour refléter fidèlement ton activité.") + '</div>' +
      rows +
    '</div>';
  }

  function renderSplitBlocks(entries, periodLabel, goalInfo) {
    const sp = splitFinancials(entries);
    const lbl = periodLabel || "";
    const row = (l, v) => '<div class="row"><span>' + escH(l) + '</span><b>' + v + '</b></div>';

    const vtcHtml = '<div class="ft-split-block vtc">' +
      '<h3><span>' + escH(isEn() ? "1. VTC / Transport activity" : "1. Activité VTC") + '</span><span class="ft-act-badge">' + escH(lbl) + '</span></h3>' +
      row(isEn() ? "Platforms (Yango/Ongo)" : "Plateformes (Yango/Ongo)", fmtMoney(sp.vtcPlatformGross)) +
      (sp.vtcPrivateGross > 0 ? row(isEn() ? "Private / Non-VTC rides" : "Courses privées / Hors VTC", fmtMoney(sp.vtcPrivateGross)) : "") +
      (sp.vtcOtherRev > 0 ? row(isEn() ? "Tips & other revenue" : "Pourboires et autres recettes", fmtMoney(sp.vtcOtherRev)) : "") +
      row(isEn() ? "VTC gross revenue" : "Recettes VTC", fmtMoney(sp.vtcGross)) +
      (sp.vtcFees > 0 ? row(isEn() ? "Platform fees" : "Prélèvements plateformes", fmtMoney(sp.vtcFees)) : "") +
      row(isEn() ? "VTC expenses" : "Dépenses VTC", fmtMoney(sp.vtcExpenses)) +
      row(isEn() ? "VTC net profit" : "Bénéfice net VTC", fmtMoney(sp.vtcNet)) +
      row(isEn() ? "Rides" : "Courses", String(sp.vtcRides)) +
      row(isEn() ? "VTC worked days" : "Jours travaillés VTC", String(sp.vtcWorkedDays)) +
    '</div>';

    const actLines = Object.keys(sp.oaByActivity).map(k => {
      const a = sp.oaByActivity[k];
      return row(k + " (" + a.count + ")", fmtMoney(a.net));
    }).join("");

    const oaHtml = '<div class="ft-split-block oa">' +
      '<h3><span>' + escH(isEn() ? "2. Other activities" : "2. Autres activités") + '</span><span class="ft-act-badge">' + sp.oaRows.length + '</span></h3>' +
      row(isEn() ? "Revenue collected" : "Recettes encaissées", fmtMoney(sp.oaGross)) +
      row(isEn() ? "Direct costs" : "Coûts directs", fmtMoney(sp.oaCost)) +
      row(isEn() ? "Other activities net profit" : "Bénéfice net autres activités", fmtMoney(sp.oaNet)) +
      (actLines ? '<div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--line)">' + actLines + '</div>' : '<div class="note" style="margin:4px 0 0">' + escH(isEn() ? "No other activity recorded on this period." : "Aucune autre activité enregistrée sur cette période.") + '</div>') +
    '</div>';

    const goalRows = goalInfo && goalInfo.referenceTarget > 0
      ? row(isEn() ? "Goal progress" : "Progression objectif", goalInfo.progressPct + " %") +
        row(isEn() ? "Remaining to reach" : "Restant à atteindre", fmtMoney(goalInfo.remainingAmount))
      : "";

    const globalHtml = '<div class="ft-split-block global">' +
      '<h3><span>' + escH(isEn() ? "3. Global financial result" : "3. Résultat financier global") + '</span><span class="ft-act-badge ok">' + escH(isEn() ? "No double counting" : "Sans double comptage") + '</span></h3>' +
      row(isEn() ? "VTC net profit" : "Bénéfice net VTC", fmtMoney(sp.vtcNet)) +
      row(isEn() ? "Other activities net profit" : "Bénéfice net autres activités", fmtMoney(sp.oaNet)) +
      row(isEn() ? "Global net result" : "Résultat financier global", fmtMoney(sp.globalNet)) +
      goalRows +
    '</div>';

    return vtcHtml + oaHtml + globalHtml;
  }

  function renderDynamicSummaryCard(period, refDateStr) {
    const info = computeDynamicGoal(period, refDateStr);
    if (!info) return "";
    const isMonth = period === "month";
    const title = isMonth
      ? (isEn() ? "Monthly summary" : "Bilan mensuel dynamique") + " · " + (info.periodStatus === "complete" ? (isEn() ? "Final" : "Complet") : (isEn() ? "Provisional" : "Provisoire"))
      : (isEn() ? "Weekly summary" : "Bilan hebdomadaire dynamique") + " · " + (info.periodStatus === "complete" ? (isEn() ? "Final" : "Complet") : (isEn() ? "In progress" : "En cours"));

    const row = (l, v) => '<div class="row"><span>' + escH(l) + '</span><b>' + v + '</b></div>';
    const declSummary = info.inactivity.declared.map(x => {
      const d = x.declaration;
      return '<div class="note" style="margin:3px 0">' + escH(dayLabel(x.date) + " : " + reasonLabel(d.reason) + (d.detail ? " (" + d.detail + ")" : "")) + '</div>';
    }).join("");

    const reasonCounts = {};
    info.inactivity.declared.forEach(x => {
      const k = (x.declaration && x.declaration.reason) || "other";
      reasonCounts[k] = (reasonCounts[k] || 0) + 1;
    });
    const breakdownHtml = Object.keys(reasonCounts).length
      ? '<div class="ft-inact-breakdown"><b>' + escH(isEn() ? "Absence reasons summary" : "Répartition des motifs d’absence") + '</b>' +
          Object.keys(reasonCounts).map(k => '<div class="row" style="margin-top:4px"><span>' + escH(reasonLabel(k)) + '</span><b>' + reasonCounts[k] + ' j.</b></div>').join("") +
        '</div>'
      : "";

    let adjHtml = "";
    if (info.referenceTarget > 0) {
      if (info.achieved) {
        adjHtml = '<div class="ft-goal-alert ok">' + escH(isEn()
          ? "Goal achieved" + (info.surplus > 0 ? " (+ " + fmtMoney(info.surplus) + " surplus)." : "!")
          : "Objectif atteint" + (info.surplus > 0 ? " (surplus : +" + fmtMoney(info.surplus) + ")." : " !")) + '</div>';
      } else if (info.noDaysLeftWarning) {
        adjHtml = '<div class="ft-goal-alert">' + escH(info.forecastText) + '</div>';
      } else if (info.adjusted) {
        adjHtml = '<div class="ft-goal-alert">' + escH(isEn()
          ? "Adjusted daily goal: " + fmtMoney(info.adjustedDailyTarget) + "/day (initial: " + fmtMoney(info.baseDailyTarget) + "/day)."
          : "Objectif quotidien réajusté : " + fmtMoney(info.adjustedDailyTarget) + "/jour (initial : " + fmtMoney(info.baseDailyTarget) + "/jour).") +
          (info.mobileRestApplied > 0
            ? ' <span class="note">' + escH(isEn() ? "(Your planned rest day counts as available to cover " + info.mobileRestApplied + " missed day(s).)" : "(Ton repos habituel est compté disponible pour couvrir " + info.mobileRestApplied + " journée(s) manquée(s).)") + '</span>'
            : '') +
          '</div>';
      } else if (info.mobileRestApplied > 0) {
        adjHtml = '<div class="ft-goal-alert ok">' + escH(isEn()
          ? "Mobile rest applied: " + info.mobileRestApplied + " missed day(s) offset by your planned rest day, keeping your daily goal steady."
          : "Repos mobile appliqué : " + info.mobileRestApplied + " journée(s) manquée(s) compensée(s) par ton repos habituel — ton objectif quotidien reste stable.") + '</div>';
      }
    }

    const sitClass = info.situation === "A" ? "sit-a" : (info.situation === "B" ? "sit-b" : "sit-c");

    return '<div class="sec">' +
      '<h2>' + escH(title) + '</h2>' +
      (info.referenceTarget > 0 ? row(isEn() ? "Reference goal" : "Objectif de référence", fmtMoney(info.referenceTarget)) : "") +
      row(isEn() ? "VTC net profit" : "Bénéfice net VTC", fmtMoney(info.split.vtcNet)) +
      row(isEn() ? "Other activities net profit" : "Bénéfice net autres activités", fmtMoney(info.split.oaNet)) +
      row(isEn() ? "Global financial result" : "Résultat financier global", fmtMoney(info.realized)) +
      (info.referenceTarget > 0 ? row(isEn() ? "Progress" : "Réalisation", info.progressPct + " %") : "") +
      row(isEn() ? "Scheduled VTC days" : "Jours VTC prévus", String(info.scheduledWorkDays)) +
      row(isEn() ? "VTC days worked" : "Jours VTC travaillés", String(info.split.vtcWorkedDays)) +
      row(isEn() ? "Regular rest days" : "Repos habituels", String(info.inactivity.regularRest.length)) +
      row(isEn() ? "Recorded absences / extra rest" : "Absences justifiées / repos suppl.", String(info.inactivity.declared.length)) +
      (info.inactivity.pending.length ? row(isEn() ? "Pending confirmation" : "Journées à confirmer", String(info.inactivity.pending.length)) : "") +
      adjHtml +
      (info.forecastText && !info.noDaysLeftWarning ? '<div class="note">' + escH(info.forecastText) + '</div>' : "") +
      (info.situationMsg ? '<div class="ft-bilan-msg ' + sitClass + '">' + escH(info.situationMsg) + '</div>' : "") +
      breakdownHtml +
      (declSummary ? '<div style="margin-top:8px"><b>' + escH(isEn() ? "Declared reasons detail" : "Détail des absences déclarées") + '</b>' + declSummary + '</div>' : "") +
    '</div>';
  }

  function getCurrencyLbl() {
    try { if (typeof currencyLabel === "function") return currencyLabel(); } catch (_) {}
    return "FCFA";
  }

  function fmtNum(v) {
    return Math.round(Number(v) || 0).toLocaleString("fr-FR");
  }

  function fmtLitersShort(v) {
    const n = Number(v) || 0;
    const rounded = Math.round(n * 10) / 10;
    return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",")) + " L";
  }

  function getLatestOdometer(upToDate) {
    const st = ensureState();
    if (!st || !st.km || typeof st.km !== "object") return null;
    const dates = Object.keys(st.km).filter(d => !upToDate || d <= upToDate).sort();
    // Garde-fou contre une faute de frappe isolée (ex: un zéro en trop) sans modifier la donnée brute
    const readings = [];
    for (let i = 0; i < dates.length; i++) {
      const rec = st.km[dates[i]] || {};
      const e = Number(rec.e) || 0;
      const s = Number(rec.s) || 0;
      if (e > 0) readings.push({ date: dates[i], value: e });
      else if (s > 0) readings.push({ date: dates[i], value: s });
    }
    if (!readings.length) return null;
    if (readings.length === 1) return readings[0];
    for (let i = readings.length - 1; i >= 1; i--) {
      const cur = readings[i];
      const prev = readings[i - 1];
      const span = Math.max(1, daysBetween(prev.date, cur.date));
      const jump = cur.value - prev.value;
      // Saut aberrant > 3 000 km/jour et > 5x la valeur précédente : on ignore pour le suivi entretien sans altérer S.km
      if (jump > 3000 * span && prev.value > 0 && cur.value > prev.value * 5) continue;
      return cur;
    }
    return readings[readings.length - 1];
  }

  function fmtCostPerKm(val, cur) {
    if (val === null || !Number.isFinite(val)) return isEn() ? "Insufficient data" : "Données insuffisantes";
    const isDec = cur === "€" || cur === "$" || cur === "£" || cur === "R" || cur === "GH₵";
    if (isDec) return val.toFixed(2).replace(".", isEn() ? "." : ",") + " " + cur;
    return fmtNum(val) + " " + cur;
  }

  function fuelStatusMeta(st) {
    const en = isEn();
    if (st === "verified") return { cls: "ok", label: en ? "Verified measure" : "Mesure vérifiée" };
    if (st === "estimated") return { cls: "warn", label: en ? "Estimated measure" : "Mesure estimée" };
    if (st === "reconstituted") return { cls: "info", label: en ? "Reconstituted stock" : "Stock reconstitué" };
    if (st === "inconsistency") return { cls: "danger", label: en ? "Inconsistency to check" : "Incohérence à vérifier" };
    return { cls: "", label: en ? "Insufficient data" : "Non calculable" };
  }

  function renderFuelReliabilityBlock(fromStr, toStr, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const isHome = !!o.isHome;
    const dayCalc = o.dayCalc || null;
    const en = isEn();
    const cur = getCurrencyLbl();
    const st = ensureState();

    const reliabilityFrom = o.reliabilityFrom || fromStr;
    const reliabilityTo = o.reliabilityTo || toStr;
    const res = analyzeFuelIntervals(fromStr, toStr);
    const relRes = (reliabilityFrom !== fromStr || reliabilityTo !== toStr)
      ? analyzeFuelIntervals(reliabilityFrom, reliabilityTo)
      : res;

    const singleDay = fromStr && toStr && fromStr === toStr;
    let totalKm = res.totalKm;
    let totalLiters = res.totalLiters;
    let totalSupplied = res.totalSuppliedLiters;
    let totalCost = res.totalCost;
    let avgL100 = res.avgL100;
    let blockStatus = "insufficient";
    let statusMsg = "";
    let dayBal = null;

    if (singleDay && dayCalc) {
      totalKm = dayCalc.dist > 0 ? dayCalc.dist : 0;
      totalSupplied = Number(dayCalc.suppliedLiters) || 0;
      totalCost = Number(dayCalc.amount) || Number(dayCalc.fuel) || 0;
      dayBal = dayCalc.balance || null;
      if (dayBal) {
        blockStatus = dayBal.status || "insufficient";
        totalLiters = dayBal.consumedLiters !== null ? dayBal.consumedLiters : 0;
        avgL100 = dayBal.avgL100 !== undefined ? dayBal.avgL100 : null;
        statusMsg = dayBal.msg || "";
      } else {
        totalLiters = dayCalc.liters > 0 ? dayCalc.liters : 0;
        avgL100 = totalKm > 0 && totalLiters > 0 ? (totalLiters / totalKm) * 100 : null;
        blockStatus = totalLiters > 0 ? (dayCalc.est ? "estimated" : "verified") : "insufficient";
        statusMsg = dayCalc.msg || "";
      }
    } else {
      // Vue semaine / mois : priorité au statut de fiabilité des intervalles mesurés
      if (res.anomalies.some(a => a.reason === "fuel_inconsistency")) blockStatus = "inconsistency";
      else if (res.reliableIntervals.length > 0) blockStatus = "verified";
      else if (res.estimatedIntervals.length > 0) blockStatus = "estimated";
      else if (res.intervals.some(x => x.status === "reconstituted")) blockStatus = "reconstituted";
      else blockStatus = "insufficient";
    }

    // Recettes VTC de la période pour calculer la part du carburant (correction anomalie #7 : vtcGross homogène)
    let periodVtcRev = 0;
    if (st && Array.isArray(st.entries)) {
      const pEntries = st.entries.filter(e => e && (!fromStr || e.date >= fromStr) && (!toStr || e.date <= toStr));
      periodVtcRev = splitFinancials(pEntries).vtcGross;
    }
    if (periodVtcRev <= 0 && o.dayVtcRevenue > 0 && singleDay) periodVtcRev = Number(o.dayVtcRevenue) || 0;

    const costPerKm = totalKm > 0 && totalCost > 0 ? totalCost / totalKm : null;
    const fuelSharePct = periodVtcRev > 0 && totalCost > 0 ? Math.round((totalCost / periodVtcRev) * 100) : null;
    const latestOdo = getLatestOdometer(toStr || undefined);

    const badgeMeta = fuelStatusMeta(blockStatus);
    const titleTxt = en ? "Mileage and fuel" : "Kilométrage et carburant";
    const icoHtml = (() => {
      try { if (typeof ftIco === "function") return ftIco("Kilométrage"); } catch (_) {}
      return "";
    })();

    const distVal = totalKm > 0 ? fmtNum(totalKm) + " km" : "—";
    const distSub = o.periodSub || (singleDay ? (en ? "Selected day" : "Sur la journée") : (en ? "Selected period" : "Sur la période"));
    const litVal = (blockStatus !== "inconsistency" && blockStatus !== "insufficient" && totalLiters > 0)
      ? fmtL2(totalLiters)
      : (blockStatus === "inconsistency" && dayBal && dayBal.rawDeltaLiters !== null ? fmtL2(dayBal.rawDeltaLiters) : "—");
    const litSub = blockStatus === "verified"
      ? (en ? "Verified consumed" : "Consommé vérifié")
      : blockStatus === "estimated"
        ? (en ? "Estimated consumed" : "Consommé estimé")
        : blockStatus === "reconstituted"
          ? (en ? "Reconstituted" : "Stock reconstitué")
          : blockStatus === "inconsistency"
            ? (en ? "Delta to verify" : "Écart à vérifier")
            : (en ? "Insufficient data" : "Données insuffisantes");
    const avgVal = (avgL100 !== null && Number.isFinite(avgL100)) ? avgL100.toFixed(1).replace(".", ",") + " L" : "—";
    const avgSub = en ? "Per 100 km" : "Pour 100 km";
    const costVal = totalCost > 0 ? fmtNum(totalCost) : "0";
    const costSub = cur + (totalSupplied > 0 ? " · " + fmtL2(totalSupplied) : "");

    // Bandeau flux de stock (Initial / Approvisionnements / Disponible / Final) sur la journée
    let flowHtml = "";
    if (singleDay && dayCalc) {
      const startTxt = dayBal && dayBal.startLevel && dayBal.startLevel.known
        ? dayBal.startLevel.label + (dayCalc.startAutoFrom ? (en ? " (auto)" : " (repris)") : "")
        : (dayBal && dayBal.reconstitutedField === "start" && dayBal.startLiters !== null
          ? fmtL2(dayBal.startLiters) + (en ? " (reconst.)" : " (reconst.)")
          : (en ? "Not set" : "Non renseigné"));
      const supTxt = totalSupplied > 0
        ? fmtL2(totalSupplied) + (dayCalc.purchaseCount > 1 ? " (" + dayCalc.purchaseCount + (en ? " buys" : " achats") + ")" : "")
        : (totalCost > 0 && !dayCalc.suppliedKnown ? fmtNum(totalCost) + " " + cur + (en ? " (price ?)" : " (prix ?)") : "0 L");
      const endTxt = dayBal && dayBal.endLevel && dayBal.endLevel.known
        ? dayBal.endLevel.label
        : (dayBal && dayBal.reconstitutedField === "end" && dayBal.endLiters !== null
          ? fmtL2(dayBal.endLiters) + (en ? " (reconst.)" : " (reconst.)")
          : (en ? "Not set" : "Non renseigné"));
      const availTxt = dayBal && dayBal.availableLiters !== null ? fmtL2(dayBal.availableLiters) : "—";
      flowHtml = '<div class="ft-fuel-flow">' +
        '<div class="ft-fuel-flow-item"><span>' + escH(en ? "Starting level" : "Niveau initial") + '</span><strong>' + escH(startTxt) + '</strong></div>' +
        '<div class="ft-fuel-flow-item"><span>' + escH(en ? "Refills added" : "Approvisionné") + '</span><strong>' + escH(supTxt) + '</strong></div>' +
        '<div class="ft-fuel-flow-item"><span>' + escH(en ? "Available stock" : "Stock disponible") + '</span><strong>' + escH(availTxt) + '</strong></div>' +
        '<div class="ft-fuel-flow-item"><span>' + escH(en ? "Ending level" : "Niveau final") + '</span><strong>' + escH(endTxt) + '</strong></div>' +
      '</div>';
    }

    const bullets = [];
    if (isHome && dayCalc && singleDay) {
      if (dayCalc.s || dayCalc.e) {
        const depTxt = dayCalc.s ? fmtNum(dayCalc.s) + " km" : (en ? "to record" : "à relever");
        const finTxt = dayCalc.e
          ? fmtNum(dayCalc.e) + " km" + (dayCalc.eAutoFrom ? (en ? " (auto from " + dayCalc.eAutoFrom + ")" : " (repris du " + dayCalc.eAutoFrom + ")") : "")
          : (en ? "to record" : "à relever");
        const fuTxt = dayCalc.fu === "e" ? (en ? "Petrol" : "Essence") : "Diesel";
        bullets.push(
          (en ? "Day odometer: " : "Compteur du jour : ") +
          "<strong>" + escH(depTxt) + " → " + escH(finTxt) + "</strong> (" + escH(fuTxt) + ")."
        );
      } else {
        bullets.push(en ? "No odometer reading recorded for this day." : "Aucun relevé de compteur enregistré pour cette journée.");
      }
    }
    if (!singleDay && totalSupplied > 0) {
      bullets.push(
        (en ? "Total fuel purchased: " : "Carburant approvisionné : ") +
        "<strong>" + escH(fmtL2(totalSupplied) + " (" + fmtNum(totalCost) + " " + cur + ")") + "</strong>."
      );
    }
    bullets.push(
      (en ? "Average cost per kilometer: " : "Coût moyen par kilomètre : ") +
      "<strong>" + escH(fmtCostPerKm(costPerKm, cur)) + "</strong>."
    );
    bullets.push(
      (en ? "Fuel share of VTC revenue: " : "Part du carburant dans les recettes VTC : ") +
      "<strong>" + escH(fuelSharePct !== null ? fuelSharePct + " %" : (en ? "Insufficient data" : "Données insuffisantes")) + "</strong>."
    );
    bullets.push(
      (en ? "Latest odometer reading: " : "Dernier kilométrage relevé : ") +
      "<strong>" + escH(latestOdo ? fmtNum(latestOdo.value) + " km" : "—") + "</strong>."
    );
    if (relRes.verifiedAvgL100 !== null) {
      bullets.push(
        (en ? "Verified average (full-to-full): " : "Moyenne vérifiée (plein à plein) : ") +
        "<strong>" + escH(relRes.verifiedAvgL100.toFixed(1).replace(".", ",") + " L/100 km") + "</strong>."
      );
    }
    if (relRes.thresholdL100 !== null) {
      bullets.push(
        (en ? "Alert threshold: " : "Seuil de surveillance : ") +
        "<strong>" + escH(relRes.thresholdL100.toFixed(1).replace(".", ",") + " L/100 km") + "</strong> (+" + escH(relRes.config.tolerancePct) + " %)."
      );
    }

    const multiIntervals = res.intervals.filter(x => x.isMultiDay);
    const multiHtml = multiIntervals.length
      ? '<div class="ft-km-intervals"><strong>' + escH(en ? "Recorded multi-day intervals" : "Intervalles multi-jours relevés") + '</strong>' +
          multiIntervals.map(x =>
            '<div>' + escH(x.startDate + " → " + x.endDate + " : " + fmtNum(x.dist) + " km" + (x.missingDays.length ? " (" + x.missingDays.length + (en ? " d. unrecorded)" : " j. sans relevé)") : "")) + '</div>'
          ).join("") +
        '</div>'
      : "";

    // Justification d'écart si incohérence détectée ou déjà justifiée
    let varHtml = "";
    if (isHome && singleDay && dayCalc) {
      const savedVar = dayCalc.variance || null;
      const isOpen = openFuelVarDate === dayCalc.date;
      if (savedVar && !isOpen) {
        varHtml = '<div class="ft-fuel-var-saved">' +
          '<b>' + escH(en ? "Variance justification: " : "Écart justifié : ") + '</b>' +
          escH(fuelVarianceReasonLabel(savedVar.reason)) +
          (savedVar.note ? ' — ' + escH(savedVar.note) : '') +
          ' <div style="margin-top:6px;display:flex;gap:6px"><button type="button" class="del" data-a="fuelvaropen" data-v="' + escH(dayCalc.date) + '">' + escH(en ? "Edit" : "Modifier") + '</button>' +
          '<button type="button" class="del" data-a="fuelvarclear" data-v="' + escH(dayCalc.date) + '">' + escH(en ? "Remove" : "Retirer") + '</button></div>' +
        '</div>';
      } else if (blockStatus === "inconsistency" || isOpen) {
        if (isOpen) {
          const curR = draftFuelVarReason[dayCalc.date] || (savedVar ? savedVar.reason : "");
          const curN = draftFuelVarNote[dayCalc.date] !== undefined ? draftFuelVarNote[dayCalc.date] : (savedVar ? savedVar.note : "");
          varHtml = '<div class="ft-fuel-var-box">' +
            '<b>' + escH(en ? "Explain this variance (optional)" : "Justifier cet écart (facultatif)") + '</b>' +
            '<div class="ft-inact-reasons">' +
              FUEL_VARIANCE_REASONS.map(r =>
                '<button type="button" class="ft-inact-reason' + (curR === r.k ? " on" : "") + '" data-a="fuelvarpick" data-v="' + escH(dayCalc.date + "|" + r.k) + '">' + escH(en ? r.en : r.fr) + '</button>'
              ).join("") +
            '</div>' +
            '<label for="ftVarNote_' + escH(dayCalc.date) + '" style="display:block;font-size:12px;margin-top:8px">' + escH(en ? "Details (optional)" : "Précision libre (facultatif)") + '</label>' +
            '<input id="ftVarNote_' + escH(dayCalc.date) + '" data-ft-fvar-note="' + escH(dayCalc.date) + '" maxlength="240" value="' + escH(curN) + '">' +
            '<div style="display:flex;gap:8px;margin-top:8px">' +
              '<button type="button" class="btn" style="margin-top:0;flex:1" data-a="fuelvarsave" data-v="' + escH(dayCalc.date) + '">' + escH(en ? "Save explanation" : "Enregistrer la justification") + '</button>' +
              '<button type="button" class="btn alt" style="margin-top:0" data-a="fuelvaropen" data-v="">' + escH(en ? "Cancel" : "Annuler") + '</button>' +
            '</div>' +
          '</div>';
        } else {
          varHtml = '<div style="margin-top:8px"><button type="button" class="del" data-a="fuelvaropen" data-v="' + escH(dayCalc.date) + '">' + escH(en ? "Justify this variance" : "Justifier cet écart") + '</button></div>';
        }
      }
    }

    const msgNote = statusMsg
      ? '<div class="ft-fuel-advice ' + blockStatus + '">' + escH(statusMsg) + '</div>'
      : "";

    const alertCls = relRes.status === "ok" ? "ok" : (relRes.status === "vigilance" ? "vigilance" : (relRes.status === "alert" || relRes.status === "strong_alert" ? "alert" : "insufficient"));
    const advicesHtml = relRes.advices.length
      ? relRes.advices.map(a => '<div class="ft-fuel-advice ' + alertCls + '">' + escH(a) + '</div>').join("")
      : "";

    const actionBtn = isHome
      ? '<button type="button" class="btn alt" style="margin-top:12px" data-a="kmopen">' +
          escH(dayCalc && dayCalc.has ? (en ? "Edit reading" : "Modifier le relevé") : (en ? "Record mileage" : "Relever le kilométrage")) +
        '</button>'
      : "";

    const wrapperCls = isHome ? 'blk' : 'sec';
    const wrapperAttr = isHome ? ' data-ft-block="km"' : '';

    return '<div class="' + wrapperCls + '"' + wrapperAttr + '>' +
      '<div class="ft-km-head"><h2>' + icoHtml + escH(titleTxt) + '</h2><span class="ft-act-badge ' + badgeMeta.cls + '">' + escH(badgeMeta.label) + '</span></div>' +
      '<div class="ft-km-grid">' +
        '<div class="ft-km-tile"><span class="ft-km-tile-lbl">' + escH(en ? "Distance driven" : "Distance parcourue") + '</span><span class="ft-km-tile-val">' + escH(distVal) + '</span><span class="ft-km-tile-sub">' + escH(distSub) + '</span></div>' +
        '<div class="ft-km-tile"><span class="ft-km-tile-lbl">' + escH(en ? "Fuel consumed" : "Carburant consommé") + '</span><span class="ft-km-tile-val">' + escH(litVal) + '</span><span class="ft-km-tile-sub">' + escH(litSub) + '</span></div>' +
        '<div class="ft-km-tile"><span class="ft-km-tile-lbl">' + escH(en ? "Average consumption" : "Consommation moyenne") + '</span><span class="ft-km-tile-val">' + escH(avgVal) + '</span><span class="ft-km-tile-sub">' + escH(avgSub) + '</span></div>' +
        '<div class="ft-km-tile"><span class="ft-km-tile-lbl">' + escH(en ? "Fuel cost" : "Coût du carburant") + '</span><span class="ft-km-tile-val">' + escH(costVal) + '</span><span class="ft-km-tile-sub">' + escH(costSub) + '</span></div>' +
      '</div>' +
      flowHtml +
      msgNote +
      varHtml +
      '<div class="ft-km-divider"></div>' +
      '<div class="ft-km-others-title">' + escH(en ? "Other indicators" : "Autres indicateurs") + '</div>' +
      '<ul class="ft-km-list">' + bullets.map(b => '<li>' + b + '</li>').join("") + '</ul>' +
      multiHtml +
      advicesHtml +
      actionBtn +
    '</div>';
  }

  function renderMonthlyReportHtml(a, b, L, isEnFlag) {
    const sp = splitFinancials(L);
    const dg = computeDynamicGoal("month", a);
    const row = (l, v) => '<tr><td>' + escH(l) + '</td><td class="r">' + fmtMoney(v) + '</td></tr>';
    const actRows = Object.keys(sp.oaByActivity).map(k => {
      const o = sp.oaByActivity[k];
      return '<tr><td>' + escH(k) + '</td><td class="r">' + fmtMoney(o.r) + '</td><td class="r">' + fmtMoney(o.c) + '</td><td class="r">' + fmtMoney(o.net) + '</td></tr>';
    }).join("");
    const detRows = sp.oaRows.map(e =>
      '<tr><td>' + escH(e.date || "") + '</td><td>' + escH(e.activity || "") + (e.label ? ' — ' + escH(e.label) : "") + (e.client ? ' (' + escH(e.client) + ')' : "") + '</td><td>' + escH(e.payment || "") + '</td><td class="r">' + fmtMoney(Number(e.amt || 0)) + '</td><td class="r">' + fmtMoney(Number(e.cost || 0)) + '</td><td class="r">' + fmtMoney(Number(e.amt || 0) - Number(e.cost || 0)) + '</td></tr>'
    ).join("");
    return '<h2>' + (isEnFlag ? "1. VTC / Transport activity" : "1. Activité VTC") + '</h2>' +
      '<table>' +
        row(isEnFlag ? "Platforms (Yango/Ongo)" : "Plateformes (Yango/Ongo)", sp.vtcPlatformGross) +
        (sp.vtcPrivateGross > 0 ? row(isEnFlag ? "Private / Non-VTC rides" : "Courses privées / Hors VTC", sp.vtcPrivateGross) : "") +
        (sp.vtcOtherRev > 0 ? row(isEnFlag ? "Tips & other revenue" : "Pourboires et autres recettes", sp.vtcOtherRev) : "") +
        row(isEnFlag ? "VTC gross revenue" : "Recettes VTC", sp.vtcGross) +
        row(isEnFlag ? "Platform deductions" : "Prélèvements des plateformes", sp.vtcFees) +
        row(isEnFlag ? "VTC expenses" : "Dépenses VTC", sp.vtcExpenses) +
        row(isEnFlag ? "VTC net profit" : "Bénéfice net VTC", sp.vtcNet) +
        '<tr><td>' + (isEnFlag ? "Rides" : "Courses") + '</td><td class="r">' + sp.vtcRides + '</td></tr>' +
        '<tr><td>' + (isEnFlag ? "VTC worked days" : "Jours travaillés VTC") + '</td><td class="r">' + sp.vtcWorkedDays + '</td></tr>' +
      '</table>' +
      (sp.oaRows.length
        ? '<h2>' + (isEnFlag ? "2. Other activities" : "2. Autres activités") + '</h2>' +
          '<table>' + row(isEnFlag ? "Revenue collected" : "Recettes encaissées", sp.oaGross) + row(isEnFlag ? "Direct costs" : "Coûts directs", sp.oaCost) + row(isEnFlag ? "Other activities net profit" : "Bénéfice net autres activités", sp.oaNet) + '</table>' +
          '<h3>' + (isEnFlag ? "Breakdown by activity" : "Répartition par type d’activité") + '</h3><table><tr><th>' + (isEnFlag ? "Activity" : "Activité") + '</th><th class="r">' + (isEnFlag ? "Revenue" : "Recettes") + '</th><th class="r">' + (isEnFlag ? "Costs" : "Coûts") + '</th><th class="r">' + (isEnFlag ? "Net" : "Net") + '</th></tr>' + actRows + '</table>' +
          '<h3>' + (isEnFlag ? "Transactions detail" : "Détail des opérations") + '</h3><table><tr><th>' + (isEnFlag ? "Date" : "Date") + '</th><th>' + (isEnFlag ? "Details" : "Désignation") + '</th><th>' + (isEnFlag ? "Payment" : "Paiement") + '</th><th class="r">' + (isEnFlag ? "Revenue" : "Recette") + '</th><th class="r">' + (isEnFlag ? "Cost" : "Coût") + '</th><th class="r">' + (isEnFlag ? "Net" : "Net") + '</th></tr>' + detRows + '</table>'
        : '') +
      '<h2>' + (isEnFlag ? "3. Global financial result" : "3. Résultat financier global") + '</h2>' +
      '<p class="sm">' + (isEnFlag ? "VTC net profit + Other activities net profit (no double counting)." : "Bénéfice net VTC + Bénéfice net autres activités (aucun double comptage).") + '</p>' +
      '<table>' +
        row(isEnFlag ? "VTC net profit" : "Bénéfice net VTC", sp.vtcNet) +
        row(isEnFlag ? "Other activities net profit" : "Bénéfice net autres activités", sp.oaNet) +
        row(isEnFlag ? "Global financial result" : "Résultat financier global", sp.globalNet) +
        (dg && dg.referenceTarget > 0 ? row(isEnFlag ? "Reference goal" : "Objectif de référence", dg.referenceTarget) + '<tr><td>' + (isEnFlag ? "Progress" : "Progression") + '</td><td class="r">' + dg.progressPct + ' %</td></tr>' : "") +
      '</table>';
  }

  function handleAction(a, v) {
    if (a === "actwd") {
      toggleWorkDay(Number(v));
      return true;
    }
    if (a === "inactopen") {
      openInactDate = v || null;
      rerender();
      return true;
    }
    if (a === "inactmode") {
      const parts = String(v || "").split("|");
      const d = parts[0], m = parts[1];
      draftMode[d] = m;
      delete draftReason[d];
      if (m === "absent" && !draftRestType[d]) draftRestType[d] = "replace";
      rerender();
      return true;
    }
    if (a === "inactfill") {
      const d = String(v || "");
      if (d && typeof vd !== "undefined") {
        try {
          vd = d;
          if (typeof tab !== "undefined") tab = "home";
          openInactDate = null;
          rerender();
          notifyToast(isEn() ? "Date selected — add your revenues or mileage." : "Journée sélectionnée — saisis tes recettes ou ton kilométrage.");
        } catch (_) {}
      }
      return true;
    }
    if (a === "inactpick") {
      const parts = String(v || "").split("|");
      draftReason[parts[0]] = parts[1];
      rerender();
      return true;
    }
    if (a === "inactrest") {
      const parts = String(v || "").split("|");
      draftRestType[parts[0]] = parts[1];
      rerender();
      return true;
    }
    if (a === "inactsave") {
      const d = String(v || "");
      const r = draftReason[d];
      if (!r) { notifyToast(isEn() ? "Choose a reason first." : "Choisis d’abord un motif."); return true; }
      const detEl = document.getElementById("inactDet_" + d);
      const det = detEl ? detEl.value : (draftDetail[d] || "");
      saveInactivityDeclaration(d, r, {
        detail: det,
        restType: draftRestType[d] || "replace",
        replacedDate: draftReplacedDate[d] || ""
      });
      delete draftMode[d];
      delete draftReason[d];
      delete draftRestType[d];
      delete draftReplacedDate[d];
      delete draftDetail[d];
      openInactDate = null;
      notifyToast(isEn() ? "Declaration saved." : "Déclaration enregistrée.");
      rerender();
      return true;
    }
    if (a === "fueldiv") {
      const st = ensureState();
      if (!st) return true;
      const n = v === "" ? null : Math.round(Number(v));
      st.settings.gaugeDivisions = (n !== null && Number.isFinite(n) && n >= 2 && n <= 24) ? n : null;
      persist(true);
      notifyToast(isEn() ? "Gauge divisions updated." : "Divisions de jauge mises à jour.");
      rerender();
      return true;
    }
    if (a === "fuelvaropen") {
      openFuelVarDate = v || null;
      rerender();
      return true;
    }
    if (a === "fuelvarpick") {
      const parts = String(v || "").split("|");
      draftFuelVarReason[parts[0]] = parts[1];
      rerender();
      return true;
    }
    if (a === "fuelvarsave") {
      const d = String(v || "");
      const r = draftFuelVarReason[d];
      if (!r) { notifyToast(isEn() ? "Choose a reason first." : "Choisis d’abord un motif."); return true; }
      const noteEl = document.getElementById("ftVarNote_" + d);
      const note = noteEl ? noteEl.value : (draftFuelVarNote[d] || "");
      saveFuelVariance(d, r, note);
      delete draftFuelVarReason[d];
      delete draftFuelVarNote[d];
      openFuelVarDate = null;
      notifyToast(isEn() ? "Variance explanation saved." : "Justification enregistrée.");
      rerender();
      return true;
    }
    if (a === "fuelvarclear") {
      const d = String(v || "");
      clearFuelVariance(d);
      openFuelVarDate = null;
      notifyToast(isEn() ? "Explanation removed." : "Justification retirée.");
      rerender();
      return true;
    }
    return false;
  }

  function init() {
    document.addEventListener("change", (ev) => {
      const target = ev.target;
      if (!target || !target.closest) return;
      const whInp = target.closest("[data-ft-wh]");
      if (whInp) {
        const st = ensureState();
        if (!st) return;
        const key = whInp.getAttribute("data-ft-wh");
        const next = Object.assign({}, st.settings.workHours || DEFAULT_WORK_HOURS);
        if (key === "enabled" || key === "breakEnabled" || key === "remindersEnabled") {
          next[key] = !!whInp.checked;
        } else if (key === "targetHours") {
          next.targetHours = Number(whInp.value) || computeNetWorkHours(next);
        } else {
          next[key] = String(whInp.value || "");
          if (key === "startTime" || key === "endTime" || key === "breakStart" || key === "breakEnd") {
            next.targetHours = computeNetWorkHours(next);
          }
        }
        st.settings.workHours = normalizeWorkHours(next);
        persist(true);
        notifyToast(isEn() ? "Work hours updated." : "Horaires mis à jour.");
        rerender();
        return;
      }
      const inp = target.closest("[data-ft-fuelcfg]");
      if (!inp) return;
      const st = ensureState();
      if (!st) return;
      const key = inp.getAttribute("data-ft-fuelcfg");
      const raw = String(inp.value || "").replace(",", ".").trim();
      const val = raw === "" ? 0 : Number(raw);
      st.settings.fuelConfig = normalizeFuelConfig(Object.assign({}, st.settings.fuelConfig, { [key]: val }));
      persist(true);
      notifyToast(isEn() ? "Fuel threshold updated." : "Seuil carburant mis à jour.");
      rerender();
    });
    document.addEventListener("input", (ev) => {
      const inp = ev.target && ev.target.closest ? ev.target.closest("[data-ft-inact-det]") : null;
      if (inp) {
        draftDetail[inp.getAttribute("data-ft-inact-det")] = inp.value;
        return;
      }
      const fv = ev.target && ev.target.closest ? ev.target.closest("[data-ft-fvar-note]") : null;
      if (fv) {
        draftFuelVarNote[fv.getAttribute("data-ft-fvar-note")] = fv.value;
      }
    });
  }

  window.FinTrackActivity = {
    version: "1.3.0",
    WEEKDAYS,
    INACT_REASONS,
    FUEL_VARIANCE_REASONS,
    DEFAULT_FUEL_CONFIG,
    DEFAULT_WORK_HOURS,
    ensureState,
    getWorkDaysForDate,
    updateWorkSchedule,
    toggleWorkDay,
    setWorkDaysCountCompat,
    splitFinancials,
    hasVtcActivityOnDate,
    getScheduleDayType,
    detectInactivity,
    saveInactivityDeclaration,
    clearInactivityDeclaration,
    computeDynamicGoal,
    getTankCapacity,
    getGaugeDivisions,
    getFuelPriceForType,
    resolveFuelLevel,
    getPreviousFuelLevel,
    getFuelPurchasesInSpan,
    solveFuelBalance,
    computeDailyFuel,
    saveFuelVariance,
    clearFuelVariance,
    analyzeFuelIntervals,
    sumFuelInSpan,
    getLatestOdometer,
    getAlerts,
    renderScheduleSettings,
    renderFuelThresholdSettings,
    renderInactivityPromptCard,
    renderSplitBlocks,
    renderDynamicSummaryCard,
    renderFuelReliabilityBlock,
    renderMonthlyReportHtml,
    handleAction
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
