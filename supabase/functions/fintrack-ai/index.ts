// Edge Function Supabase : FinTrack Pro AI -> Google Gemini (gemini-3.5-flash-lite)
// Modes pris en charge :
// - quota_status : lecture seule du quota restant (sans consommer de requête)
// - chat : assistant conversationnel (Modules 1, 2, 3, 5, 6, 7)
// - monthly_report : analyse financière approfondie du bilan mensuel (3 blocs : VTC / Autres activités / Global)
// - parse_transaction : extraction structurée JSON depuis un texte (Module 4, validation humaine requise)
// - scan_receipt : lecture multimodale d'un reçu / facture / justificatif (Module 9)
//
// Variables d'environnement requises (Supabase Secrets) :
// SUPABASE_URL
// SUPABASE_ANON_KEY
// GEMINI_API_KEY (clé Google Gemini — JAMAIS exposée dans le navigateur)
//
// Prend en compte : planning 7 jours + historique daté, déclarations d'inactivité,
// objectifs dynamiques (hebdo/mensuel), séparation stricte VTC / Autres activités,
// consommation carburant fiable (intervalles multi-jours), et contexte profil non sensible.
//
// Quotas (contrôlés côté serveur via fintrack_ai_consume_quota) :
// - Essai gratuit : 10 requêtes au total
// - Abonnement actif : 10 requêtes / jour
// - Expiré / sans droits : 0 requête

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const MODEL = "gemini-3.5-flash-lite";
const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const TRIAL_TOTAL_LIMIT = 10;
const PAID_DAILY_LIMIT = 10;
const MAX_MESSAGE_LEN = 1200;
const MAX_IMAGE_B64_LEN = 4_200_000; // ~3 MB image max
const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
  });
}

type Entry = {
  t?: string;
  date?: string;
  amt?: number;
  cost?: number;
  esp?: number;
  bon?: number;
  cs?: number;
  cp?: number;
  imp?: number;
  pc?: number;
  nc?: number;
  cat?: string;
  pf?: string;
  activity?: string;
  note?: string;
  av?: boolean;
};

type PeriodTotals = {
  vtcPlatformGross: number;
  vtcPrivateGross: number;
  vtcOtherRev: number;
  vtcGross: number;
  vtcFees: number;
  vtcExpenses: number;
  vtcNet: number;
  vtcRides: number;
  vtcWorkedDays: number;
  otherGross: number;
  otherCost: number;
  otherNet: number;
  otherByActivity: Record<string, { revenue: number; cost: number; profit: number; count: number }>;
  grossRevenue: number;
  platformFees: number;
  expenses: number;
  netProfit: number;
  rides: number;
  activeDays: number;
  expenseByCategory: Record<string, number>;
};

type ScheduleSnap = { effectiveFrom: string; workDays: number[]; wd: number };
type InactRecord = {
  reason?: string;
  detail?: string;
  restType?: string;
  replacedDate?: string;
  status?: string;
};
type KmRecord = { s?: number; e?: number; li?: number; pl?: boolean; fu?: string };

const WEEKDAY_NAMES_FR = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
const INACT_LABELS_FR: Record<string, string> = {
  exceptional_rest: "Repos exceptionnel",
  breakdown: "Véhicule en panne",
  maintenance: "Entretien ou réparation",
  personal: "Indisponibilité personnelle",
  no_clients: "Aucune course / client",
  other_activity: "Autre activité professionnelle",
  unrecorded: "Journée travaillée non saisie",
  other: "Autre raison"
};

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function sumArr(arr: unknown): number {
  if (!Array.isArray(arr)) return 0;
  return arr.reduce((a: number, x: unknown) => a + num((x as Record<string, unknown>)?.amt), 0);
}

function addDaysUtc(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y || 1970, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

function dayOfWeekUtc(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y || 1970, (m || 1) - 1, d || 1)).getUTCDay();
}

function daysBetweenUtc(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

function mondayOfUtc(dateStr: string): string {
  const dow = dayOfWeekUtc(dateStr);
  return addDaysUtc(dateStr, -((dow + 6) % 7));
}

function defaultDaysForCount(count: number): number[] {
  const n = Math.max(1, Math.min(7, Math.round(count) || 6));
  return [1, 2, 3, 4, 5, 6, 0].slice(0, n);
}

function sanitizeWorkDays(arr: unknown, fallbackCount: number): number[] {
  const valid = [1, 2, 3, 4, 5, 6, 0];
  if (!Array.isArray(arr)) return defaultDaysForCount(fallbackCount);
  const clean = valid.filter((d) => arr.includes(d));
  return clean.length ? clean : defaultDaysForCount(fallbackCount);
}

function getWorkDaysForDate(settings: Record<string, unknown>, dateStr: string): number[] {
  const fallbackWd = Math.max(1, Math.min(7, num(settings.wd) || 6));
  const curDays = sanitizeWorkDays(settings.workDays, fallbackWd);
  const rawHist = Array.isArray(settings.workScheduleHistory) ? settings.workScheduleHistory as ScheduleSnap[] : [];
  if (!rawHist.length) return curDays;
  const sorted = rawHist
    .filter((h) => h && typeof h.effectiveFrom === "string")
    .slice()
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  let chosen = sorted[0];
  for (const h of sorted) {
    if (h.effectiveFrom <= dateStr) chosen = h;
    else break;
  }
  return sanitizeWorkDays(chosen?.workDays, fallbackWd);
}

function summarizeEntries(entries: Entry[]): PeriodTotals {
  let vtcPlatformGross = 0;
  let vtcPrivateGross = 0;
  let vtcOtherRev = 0;
  let vtcFees = 0;
  let vtcExpenses = 0;
  let vtcRides = 0;
  let otherGross = 0;
  let otherCost = 0;
  const vtcDays = new Set<string>();
  const allDays = new Set<string>();
  const expenseByCategory: Record<string, number> = {};
  const otherByActivity: Record<string, { revenue: number; cost: number; profit: number; count: number }> = {};

  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    if (typeof e.date === "string" && e.date) allDays.add(e.date);

    if (e.t === "y") {
      vtcPlatformGross += num(e.esp) + num(e.bon);
      vtcFees += num(e.cs) + num(e.cp) + num(e.imp);
      vtcRides += num(e.nc);
      if (e.date) vtcDays.add(e.date);
    } else if (e.t === "h") {
      vtcPrivateGross += num(e.pc);
      vtcRides += num(e.nc);
      if (e.date) vtcDays.add(e.date);
    } else if (e.t === "hp") {
      vtcPrivateGross += num(e.amt);
      if (e.date) vtcDays.add(e.date);
    } else if (e.t === "r") {
      vtcOtherRev += num(e.amt);
      vtcRides += num(e.nc);
      if (e.date) vtcDays.add(e.date);
    } else if (e.t === "oa") {
      // Strict : jamais compté dans les courses ni les jours travaillés VTC, mais inclus dans le global sans double comptage.
      const rev = num(e.amt);
      const cst = num(e.cost);
      otherGross += rev;
      otherCost += cst;
      const act = String(e.activity || "Autre").slice(0, 40);
      if (!otherByActivity[act]) otherByActivity[act] = { revenue: 0, cost: 0, profit: 0, count: 0 };
      otherByActivity[act].revenue += rev;
      otherByActivity[act].cost += cst;
      otherByActivity[act].profit += rev - cst;
      otherByActivity[act].count += 1;
    } else if (e.t === "d") {
      const amt = num(e.amt);
      vtcExpenses += amt;
      const cat = String(e.cat || "Autre").slice(0, 40);
      expenseByCategory[cat] = (expenseByCategory[cat] || 0) + amt;
    }
  }

  const vtcGross = vtcPlatformGross + vtcPrivateGross + vtcOtherRev;
  const vtcNet = vtcGross - vtcFees - vtcExpenses;
  const otherNet = otherGross - otherCost;
  const grossRevenue = vtcGross + otherGross;
  const expenses = vtcExpenses + otherCost;

  return {
    vtcPlatformGross,
    vtcPrivateGross,
    vtcOtherRev,
    vtcGross,
    vtcFees,
    vtcExpenses,
    vtcNet,
    vtcRides,
    vtcWorkedDays: vtcDays.size,
    otherGross,
    otherCost,
    otherNet,
    otherByActivity,
    grossRevenue,
    platformFees: vtcFees,
    expenses,
    netProfit: vtcNet + otherNet,
    rides: vtcRides,
    activeDays: allDays.size,
    expenseByCategory
  };
}

function getScheduleDayType( settings: Record<string, unknown>, inactivity: Record<string, InactRecord>, dateStr: string ): string {
  const baseWork = getWorkDaysForDate(settings, dateStr);
  const isBaseWork = baseWork.includes(dayOfWeekUtc(dateStr));
  const decl = inactivity[dateStr];
  if (decl && decl.status === "declared" && decl.reason === "exceptional_rest") {
    return decl.restType === "replace" ? "exceptional_replace" : "exceptional_extra";
  }
  if (!isBaseWork) {
    const ws = mondayOfUtc(dateStr);
    for (let i = 0; i < 7; i++) {
      const d = addDaysUtc(ws, i);
      const od = inactivity[d];
      if (od && od.status === "declared" && od.reason === "exceptional_rest" && od.restType === "replace" && od.replacedDate === dateStr) {
        return "work_swapped";
      }
    }
    return "regular_rest";
  }
  return "scheduled_work";
}

function analyzePeriodGoal( settings: Record<string, unknown>, inactivity: Record<string, InactRecord>, allEntries: Entry[], kmMap: Record<string, KmRecord>, start: string, end: string, today: string, period: "week" | "month" ) {
  const wd = Math.max(1, Math.min(7, sanitizeWorkDays(settings.workDays, num(settings.wd) || 6).length));
  const ga = Math.max(0, num(settings.ga) || num(settings.goal));
  const gm = String(settings.gm || "day");
  const weeklyRef = gm === "day" ? ga * wd : gm === "week" ? ga : ga * 12 / 52;
  const monthlyRef = gm === "month" ? ga : weeklyRef * 52 / 12;
  const referenceTarget = Math.round(period === "month" ? monthlyRef : weeklyRef);

  const pEntries = allEntries.filter((e) => typeof e.date === "string" && e.date >= start && e.date <= end);
  const totals = summarizeEntries(pEntries);

  const hasVtc = (d: string) => {
    if (allEntries.some((e) => e && e.date === d && (e.t === "y" || e.t === "h" || e.t === "hp" || e.t === "r"))) return true;
    const kr = kmMap[d];
    return !!(kr && num(kr.e) > 0 && num(kr.s) > 0 && num(kr.e) > num(kr.s));
  };

  let firstDate: string | null = null;
  for (const e of allEntries) {
    if (e && typeof e.date === "string" && e.date && (!firstDate || e.date < firstDate)) firstDate = e.date;
  }

  let scheduledWorkDays = 0;
  let elapsedWorkDays = 0;
  let remainingWorkDays = 0;
  let regularRestDays = 0;
  let extraInactiveDays = 0;
  const pendingDates: string[] = [];
  const declaredList: Array<{ date: string; reason: string; restType?: string; detail?: string }> = [];

  let cur = start;
  let guard = 0;
  while (cur <= end && guard < 40) {
    guard++;
    const dtype = getScheduleDayType(settings, inactivity, cur);
    const worked = hasVtc(cur);
    const decl = inactivity[cur] && inactivity[cur].status === "declared" ? inactivity[cur] : null;
    const beforeFirst = firstDate ? cur < firstDate : cur < today;

    if (dtype === "scheduled_work" || dtype === "work_swapped") {
      scheduledWorkDays++;
      if (cur < today) elapsedWorkDays++;
      else if (cur === today && decl) elapsedWorkDays++;
      else remainingWorkDays++;

      if (cur <= today && !worked && !beforeFirst) {
        if (decl) {
          extraInactiveDays++;
          declaredList.push({
            date: cur,
            reason: INACT_LABELS_FR[String(decl.reason || "other")] || String(decl.reason || "Autre"),
            detail: decl.detail ? String(decl.detail).slice(0, 120) : undefined
          });
        } else {
          pendingDates.push(cur);
        }
      }
    } else if (dtype === "exceptional_replace") {
      if (decl) {
        declaredList.push({
          date: cur,
          reason: INACT_LABELS_FR.exceptional_rest,
          restType: "replace",
          detail: decl.detail ? String(decl.detail).slice(0, 120) : undefined
        });
      }
    } else if (dtype === "exceptional_extra") {
      scheduledWorkDays++;
      elapsedWorkDays++;
      extraInactiveDays++;
      if (decl) {
        declaredList.push({
          date: cur,
          reason: INACT_LABELS_FR.exceptional_rest,
          restType: "extra",
          detail: decl.detail ? String(decl.detail).slice(0, 120) : undefined
        });
      }
    } else if (dtype === "regular_rest" && !worked) {
      regularRestDays++;
    }
    cur = addDaysUtc(cur, 1);
  }

  const realized = totals.netProfit;
  const remainingAmount = Math.max(0, referenceTarget - realized);
  const achieved = referenceTarget > 0 && realized >= referenceTarget;
  const surplus = referenceTarget > 0 && realized > referenceTarget ? realized - referenceTarget : 0;
  const progressPct = referenceTarget > 0 ? Math.round((Math.max(0, realized) / referenceTarget) * 100) : 0;
  const baseDailyTarget = scheduledWorkDays > 0 ? Math.round(referenceTarget / scheduledWorkDays) : 0;
  const adjustedDailyTarget = achieved ? 0 : remainingWorkDays > 0 ? Math.round(remainingAmount / remainingWorkDays) : null;
  const periodStatus = end < today ? "complete" : "ongoing";
  const situation = progressPct >= 100 ? "A" : progressPct >= 60 ? "B" : "C";

  return {
    period,
    start,
    end,
    periodStatus,
    referenceTarget,
    realizedGlobalNet: realized,
    vtcNet: totals.vtcNet,
    otherActivitiesNet: totals.otherNet,
    remainingAmount,
    achieved,
    surplus,
    progressPct,
    situation,
    scheduledWorkDays,
    elapsedWorkDays,
    remainingWorkDays,
    vtcWorkedDays: totals.vtcWorkedDays,
    regularRestDays,
    extraInactiveDays,
    baseDailyTarget,
    adjustedDailyTarget,
    pendingUnconfirmedDates: pendingDates.slice(0, 14),
    declaredInactivity: declaredList.slice(0, 14)
  };
}

function analyzeFuelIntervals( settings: Record<string, unknown>, allEntries: Entry[], kmMap: Record<string, KmRecord>, start: string, end: string ) {
  const fcRaw = (settings.fuelConfig && typeof settings.fuelConfig === "object")
    ? settings.fuelConfig as Record<string, unknown>
    : {};
  const targetL100 = num(fcRaw.targetL100) > 0 && num(fcRaw.targetL100) <= 40 ? num(fcRaw.targetL100) : 0;
  const minReliableKm = num(fcRaw.minReliableKm) >= 10 ? Math.round(num(fcRaw.minReliableKm)) : 100;
  const tolerancePct = num(fcRaw.tolerancePct) >= 0 && num(fcRaw.tolerancePct) <= 50 ? num(fcRaw.tolerancePct) : 5;

  const dates = Object.keys(kmMap).filter((d) => d >= start && d <= end).sort();
  let lastReading: { date: string; value: number } | null = null;
  let totalKm = 0;
  let fuelKm = 0;
  let totalLiters = 0;
  let totalCost = 0;
  let anomalyCount = 0;
  const multiDayIntervals: Array<{ startDate: string; endDate: string; distKm: number; missingDaysCount: number }> = [];
  const reliable: Array<{ dist: number; liters: number; l100: number }> = [];

  const sumFuel = (a: string, b: string, price: number) => {
    let cost = 0;
    let liters = 0;
    for (const e of allEntries) {
      if (e && e.t === "d" && e.cat === "Carburant" && typeof e.date === "string" && e.date >= a && e.date <= b) {
        cost += num(e.amt);
      }
    }
    for (const kd of Object.keys(kmMap)) {
      if (kd >= a && kd <= b && num(kmMap[kd]?.li) > 0) liters += num(kmMap[kd]?.li);
    }
    if (liters === 0 && cost > 0 && price > 0) liters = cost / price;
    else if (cost === 0 && liters > 0 && price > 0) cost = liters * price;
    return { cost, liters };
  };

  for (const d of dates) {
    const rec = kmMap[d] || {};
    const sVal = num(rec.s) > 0 ? num(rec.s) : 0;
    const eVal = num(rec.e) > 0 ? num(rec.e) : 0;
    const fu = rec.fu || String(settings.fu || "d");
    const price = num(fu === "e" ? settings.pe : settings.pd);

    if (sVal > 0 && eVal > 0) {
      if (eVal <= sVal) {
        anomalyCount++;
      } else {
        const dist = eVal - sVal;
        const fi = sumFuel(d, d, price);
        totalKm += dist;
        totalCost += fi.cost;
        if (fi.liters > 0) {
          fuelKm += dist;
          totalLiters += fi.liters;
          const l100 = (fi.liters / dist) * 100;
          if (dist >= minReliableKm && l100 > 1 && l100 < 40) reliable.push({ dist, liters: fi.liters, l100 });
        }
        lastReading = { date: d, value: eVal };
      }
      continue;
    }

    const pt = eVal > 0 ? eVal : sVal;
    if (pt > 0) {
      if (lastReading) {
        if (pt <= lastReading.value) {
          anomalyCount++;
        } else {
          const dist = pt - lastReading.value;
          const span = daysBetweenUtc(lastReading.date, d);
          const fi = sumFuel(addDaysUtc(lastReading.date, 1), d, price);
          totalKm += dist;
          totalCost += fi.cost;
          if (span > 1) {
            multiDayIntervals.push({ startDate: lastReading.date, endDate: d, distKm: dist, missingDaysCount: Math.max(0, span - 1) });
          }
          if (fi.liters > 0) {
            fuelKm += dist;
            totalLiters += fi.liters;
            const l100 = (fi.liters / dist) * 100;
            if (dist >= minReliableKm && l100 > 1 && l100 < 40) reliable.push({ dist, liters: fi.liters, l100 });
          }
        }
      }
      lastReading = { date: d, value: pt };
    }
  }

  const avgL100 = fuelKm > 0 && totalLiters > 0 ? Math.round((totalLiters / fuelKm) * 1000) / 10 : null;
  let thresholdL100: number | null = null;
  if (targetL100 > 0) thresholdL100 = targetL100;
  else if (reliable.length >= 2) {
    const rL = reliable.reduce((a, x) => a + x.liters, 0);
    const rD = reliable.reduce((a, x) => a + x.dist, 0);
    if (rD > 0) thresholdL100 = Math.round((rL / rD) * 1000) / 10;
  }
  const upperBound = thresholdL100 !== null ? thresholdL100 * (1 + tolerancePct / 100) : null;
  let streak = 0;
  if (upperBound !== null) {
    for (let i = reliable.length - 1; i >= 0; i--) {
      if (reliable[i].l100 > upperBound) streak++;
      else break;
    }
  }
  const status = reliable.length === 0 || upperBound === null
    ? "insufficient"
    : streak >= 3 ? "strong_alert" : streak >= 2 ? "alert" : streak >= 1 ? "vigilance" : "ok";

  return {
    totalKm,
    totalLiters: Math.round(totalLiters * 10) / 10,
    totalCost,
    avgL100,
    thresholdL100,
    tolerancePct,
    minReliableKm,
    reliableIntervalsCount: reliable.length,
    consecutiveExceedances: streak,
    status,
    excludedAnomaliesCount: anomalyCount,
    multiDayIntervals: multiDayIntervals.slice(-10)
  };
}

function detectAnomalies(entries: Entry[]) {
  const seen = new Map<string, number>();
  let possibleDuplicates = 0;
  const expensesOnly = entries.filter((e) => e && e.t === "d" && num(e.amt) > 0);
  const avgExp = expensesOnly.length
    ? expensesOnly.reduce((a, e) => a + num(e.amt), 0) / expensesOnly.length
    : 0;
  let highExpensesCount = 0;

  for (const e of entries) {
    if (!e || !e.date) continue;
    const key = `${e.t}|${e.date}|${num(e.amt)}|${String(e.cat || e.activity || "")}`;
    const c = (seen.get(key) || 0) + 1;
    seen.set(key, c);
    if (c === 2) possibleDuplicates++;
    if (e.t === "d" && avgExp > 0 && num(e.amt) > avgExp * 2.5) highExpensesCount++;
  }

  return {
    possibleDuplicates,
    highExpensesCount,
    averageSingleExpense: Math.round(avgExp)
  };
}

function buildCompactContext( payload: Record<string, unknown>, targetYm?: string, userMeta?: Record<string, unknown> ) {
  const settings = (payload.settings && typeof payload.settings === "object")
    ? payload.settings as Record<string, unknown>
    : {};
  const inactivity = (payload.inactivity && typeof payload.inactivity === "object" && !Array.
