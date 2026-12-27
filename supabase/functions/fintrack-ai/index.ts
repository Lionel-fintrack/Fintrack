// Edge Function Supabase : FinTrack Pro AI -> Google Gemini (gemini-3.5-flash-lite)
// Modes pris en charge :
//   - quota_status      : lecture seule du quota restant (sans consommer de requête)
//   - chat              : assistant conversationnel (Modules 1, 2, 3, 5, 6, 7)
//   - monthly_report    : analyse financière approfondie du bilan mensuel (3 blocs : VTC / Autres activités / Global)
//   - parse_transaction : extraction structurée JSON depuis un texte (Module 4, validation humaine requise)
//   - scan_receipt      : lecture multimodale d'un reçu / facture / justificatif (Module 9)
//
// Variables d'environnement requises (Supabase Secrets) :
//   SUPABASE_URL
//   SUPABASE_ANON_KEY
//   GEMINI_API_KEY      (clé Google Gemini — JAMAIS exposée dans le navigateur)
//
// Prend en compte : planning 7 jours + historique daté, déclarations d'inactivité,
// objectifs dynamiques (hebdo/mensuel), séparation stricte VTC / Autres activités,
// consommation carburant fiable (intervalles multi-jours), et contexte profil non sensible.
//
// Quotas (contrôlés côté serveur via fintrack_ai_consume_quota) :
//   - Essai gratuit           : 10 requêtes au total
//   - Abonnement actif        : 10 requêtes / jour
//   - Expiré / sans droits    : 0 requête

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

function getScheduleDayType(
  settings: Record<string, unknown>,
  inactivity: Record<string, InactRecord>,
  dateStr: string
): string {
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

function analyzePeriodGoal(
  settings: Record<string, unknown>,
  inactivity: Record<string, InactRecord>,
  allEntries: Entry[],
  kmMap: Record<string, KmRecord>,
  start: string,
  end: string,
  today: string,
  period: "week" | "month"
) {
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

function analyzeFuelIntervals(
  settings: Record<string, unknown>,
  allEntries: Entry[],
  kmMap: Record<string, KmRecord>,
  start: string,
  end: string
) {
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

function buildCompactContext(
  payload: Record<string, unknown>,
  targetYm?: string,
  userMeta?: Record<string, unknown>
) {
  const settings = (payload.settings && typeof payload.settings === "object")
    ? payload.settings as Record<string, unknown>
    : {};
  const inactivity = (payload.inactivity && typeof payload.inactivity === "object" && !Array.isArray(payload.inactivity))
    ? payload.inactivity as Record<string, InactRecord>
    : {};
  const kmMap = (payload.km && typeof payload.km === "object" && !Array.isArray(payload.km))
    ? payload.km as Record<string, KmRecord>
    : {};
  const currency = String(settings.currency || "FCFA").slice(0, 12);
  const allEntries = Array.isArray(payload.entries) ? payload.entries as Entry[] : [];

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const curYm = targetYm && /^\d{4}-\d{2}$/.test(targetYm) ? targetYm : today.slice(0, 7);

  const [yNum, mNum] = curYm.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yNum, mNum, 0)).getUTCDate();
  const monthStart = `${curYm}-01`;
  const monthEnd = `${curYm}-${String(daysInMonth).padStart(2, "0")}`;
  const elapsedDays = curYm === today.slice(0, 7) ? Math.max(1, now.getUTCDate()) : daysInMonth;

  const prevDate = new Date(Date.UTC(yNum, mNum - 2, 1));
  const prevYm = prevDate.toISOString().slice(0, 7);

  const weekStart = mondayOfUtc(today);
  const weekEnd = addDaysUtc(weekStart, 6);

  const todayEntries = allEntries.filter((e) => e.date === today);
  const weekEntries = allEntries.filter((e) => typeof e.date === "string" && e.date >= weekStart && e.date <= weekEnd);
  const monthEntries = allEntries.filter((e) => typeof e.date === "string" && e.date.slice(0, 7) === curYm);
  const prevMonthEntries = allEntries.filter((e) => typeof e.date === "string" && e.date.slice(0, 7) === prevYm);

  const thisMonth = summarizeEntries(monthEntries);
  const prevMonth = summarizeEntries(prevMonthEntries);

  const curWorkDays = sanitizeWorkDays(settings.workDays, num(settings.wd) || 6);
  const weekDynamicGoal = analyzePeriodGoal(settings, inactivity, allEntries, kmMap, weekStart, weekEnd, today, "week");
  const monthDynamicGoal = analyzePeriodGoal(settings, inactivity, allEntries, kmMap, monthStart, monthEnd, today, "month");
  const fuelReliabilityThisMonth = analyzeFuelIntervals(settings, allEntries, kmMap, monthStart, monthEnd);

  // Projections linéaires simples (avec hypothèse explicite)
  const projectedMonthExpenses = Math.round((thisMonth.expenses / elapsedDays) * daysInMonth);
  const projectedMonthNet = Math.round((thisMonth.netProfit / elapsedDays) * daysInMonth);

  // Soldes exacts FinTrack Pro (dt, ep, sf, fi, rb, fx, vehicle)
  const dt = Array.isArray(payload.dt) ? payload.dt as Record<string, unknown>[] : [];
  const totalDebtRemaining = dt.reduce((acc, d) => acc + (d && !d.paid ? Math.max(0, num(d.amt)) : 0), 0);

  const ep = (payload.ep && typeof payload.ep === "object") ? payload.ep as Record<string, unknown> : {};
  const savings = Math.max(0, sumArr(ep.dep) - sumArr(ep.rt) + sumArr(ep.ext));

  const sf = (payload.sf && typeof payload.sf === "object") ? payload.sf as Record<string, unknown> : {};
  const buffer = Math.max(0, sumArr(sf.dep));

  const personalFundsOwed = Math.max(
    0,
    allEntries.reduce((a, e) => a + (e && e.t === "d" && e.av ? num(e.amt) : 0), 0) +
      sumArr(payload.fi) -
      sumArr(payload.rb)
  );

  const fx = Array.isArray(payload.fx) ? payload.fx as Record<string, unknown>[] : [];
  const fixedCostsMonthlyCount = fx.length;
  const fixedCostsRawSum = fx.reduce((a, f) => a + num(f?.amt), 0);

  const vehicleLog = Array.isArray(payload.vehicle) ? payload.vehicle as Record<string, unknown>[] : [];
  const monthVehicle = vehicleLog.filter((v) => typeof v?.date === "string" && (v.date as string).slice(0, 7) === curYm);
  const monthVehicleCost = monthVehicle.reduce((a, v) => a + num(v.total), 0);

  const vehicleCare = buildVehicleCareSummary(payload, kmMap, today);

  // Contexte profil STRICTEMENT non sensible (jamais d'e-mail, téléphone, PIN ou photo avatar)
  const um = userMeta || {};
  const profileContext = {
    city: um.city ? String(um.city).slice(0, 60) : undefined,
    country: um.country ? String(um.country).slice(0, 60) : undefined,
    activityType: um.activity_type ? String(um.activity_type).slice(0, 40) : undefined,
    platforms: Array.isArray(um.platforms) ? um.platforms.slice(0, 8).map((p) => String(p).slice(0, 30)) : undefined
  };

  return {
    appName: "FinTrack Pro",
    currency,
    referenceDate: today,
    month: curYm,
    previousMonth: prevYm,
    daysInMonth,
    elapsedDays,
    profileContext,
    workSchedule: {
      workingDaysPerWeek: curWorkDays.length,
      workingDayNames: curWorkDays.map((d) => WEEKDAY_NAMES_FR[d]),
      restDayNames: [1, 2, 3, 4, 5, 6, 0].filter((d) => !curWorkDays.includes(d)).map((d) => WEEKDAY_NAMES_FR[d])
    },
    dailyGoal: num(settings.goal),
    today: summarizeEntries(todayEntries),
    thisWeek: summarizeEntries(weekEntries),
    thisMonth,
    previousMonthSummary: prevMonth,
    dynamicGoals: {
      week: weekDynamicGoal,
      month: monthDynamicGoal
    },
    fuelReliabilityThisMonth,
    linearForecast: {
      projectedMonthExpenses,
      projectedMonthNet,
      assumption: "Linear pace based on elapsed days in the month; actual results may vary."
    },
    anomaliesThisMonth: detectAnomalies(monthEntries),
    debtRemaining: totalDebtRemaining,
    recordedSavingsBalance: savings,
    safetyBufferBalance: buffer,
    personalFundsToRecover: personalFundsOwed,
    fixedCostsMonthlyCount,
    fixedCostsRawSum,
    vehicleLogMonthCount: monthVehicle.length,
    vehicleLogMonthDeclaredCost: monthVehicleCost,
    ...(vehicleCare ? { vehicleCare } : {}),
    totalEntriesCount: allEntries.length
  };
}

const VC_CATALOG: Array<{ id: string; cat: string; label: string }> = [
  { id: "tires.fl", cat: "tires", label: "Pneu avant gauche" },
  { id: "tires.fr", cat: "tires", label: "Pneu avant droit" },
  { id: "tires.rl", cat: "tires", label: "Pneu arrière gauche" },
  { id: "tires.rr", cat: "tires", label: "Pneu arrière droit" },
  { id: "tires.spare", cat: "tires", label: "Roue de secours" },
  { id: "brakes.pads_front", cat: "brakes", label: "Plaquettes de frein avant" },
  { id: "brakes.pads_rear", cat: "brakes", label: "Plaquettes de frein arrière" },
  { id: "brakes.discs", cat: "brakes", label: "Disques de frein" },
  { id: "brakes.drums", cat: "brakes", label: "Tambours" },
  { id: "brakes.fluid", cat: "brakes", label: "Liquide de frein" },
  { id: "brakes.hoses", cat: "brakes", label: "Flexibles et autres composants" },
  { id: "engine.timing_belt", cat: "engine", label: "Courroie de distribution" },
  { id: "engine.accessory_belt", cat: "engine", label: "Courroie d'accessoires" },
  { id: "engine.spark_plugs", cat: "engine", label: "Bougies" },
  { id: "engine.gaskets", cat: "engine", label: "Joints" },
  { id: "engine.other", cat: "engine", label: "Autres composants moteur" },
  { id: "oil.engine_oil", cat: "oil", label: "Huile moteur" },
  { id: "oil.oil_filter", cat: "oil", label: "Filtre à huile" },
  { id: "oil.air_filter", cat: "oil", label: "Filtre à air" },
  { id: "oil.fuel_filter", cat: "oil", label: "Filtre à carburant" },
  { id: "oil.cabin_filter", cat: "oil", label: "Filtre d'habitacle" },
  { id: "electrical.battery", cat: "electrical", label: "Batterie" },
  { id: "electrical.alternator", cat: "electrical", label: "Alternateur" },
  { id: "electrical.starter", cat: "electrical", label: "Démarreur" },
  { id: "electrical.connections", cat: "electrical", label: "Connexions électriques" },
  { id: "suspension.shocks", cat: "suspension", label: "Amortisseurs" },
  { id: "suspension.ball_joints", cat: "suspension", label: "Rotules" },
  { id: "suspension.tie_rods", cat: "suspension", label: "Biellettes" },
  { id: "suspension.bushings", cat: "suspension", label: "Silentblocs" },
  { id: "suspension.other", cat: "suspension", label: "Autres composants direction/suspension" },
  { id: "cooling.radiator", cat: "cooling", label: "Radiateur" },
  { id: "cooling.coolant", cat: "cooling", label: "Liquide de refroidissement" },
  { id: "cooling.thermostat", cat: "cooling", label: "Thermostat" },
  { id: "cooling.hoses", cat: "cooling", label: "Durites" },
  { id: "cooling.water_pump", cat: "cooling", label: "Pompe à eau" },
  { id: "transmission.clutch", cat: "transmission", label: "Embrayage" },
  { id: "transmission.gearbox", cat: "transmission", label: "Boîte de vitesses" },
  { id: "transmission.axles", cat: "transmission", label: "Cardans" },
  { id: "transmission.fluid", cat: "transmission", label: "Huile de transmission" },
  { id: "lights.headlights", cat: "lights", label: "Phares" },
  { id: "lights.taillights", cat: "lights", label: "Feux arrière" },
  { id: "lights.signals", cat: "lights", label: "Clignotants" },
  { id: "lights.wipers", cat: "lights", label: "Essuie-glaces" },
  { id: "lights.mirrors", cat: "lights", label: "Rétroviseurs" },
  { id: "exhaust.muffler", cat: "exhaust", label: "Silencieux" },
  { id: "exhaust.pipes", cat: "exhaust", label: "Tuyaux d'échappement" },
  { id: "exhaust.mounts", cat: "exhaust", label: "Fixations" },
  { id: "exhaust.other", cat: "exhaust", label: "Autres composants échappement" }
];

function latestOdometerFromKm(kmMap: Record<string, KmRecord>): number | null {
  let latest = 0;
  let latestDate = "";
  for (const [d, rec] of Object.entries(kmMap || {})) {
    if (!rec || typeof rec !== "object") continue;
    const candidate = Math.max(num(rec.e), num(rec.s));
    if (candidate > 0 && d >= latestDate) {
      latestDate = d;
      latest = candidate;
    }
  }
  return latest > 0 ? latest : null;
}

function buildVehicleCareSummary(
  payload: Record<string, unknown>,
  kmMap: Record<string, KmRecord>,
  today: string
): Record<string, unknown> | null {
  const vc = payload.vehicleCare && typeof payload.vehicleCare === "object"
    ? payload.vehicleCare as Record<string, unknown>
    : null;
  const legacyLog = Array.isArray(payload.vehicle) ? payload.vehicle as Record<string, unknown>[] : [];
  const itemsObj = vc && vc.items && typeof vc.items === "object"
    ? vc.items as Record<string, Record<string, unknown>>
    : {};
  const customArr = vc && Array.isArray(vc.customItems)
    ? vc.customItems as Record<string, unknown>[]
    : [];
  const histArr = vc && Array.isArray(vc.history)
    ? vc.history as Record<string, unknown>[]
    : [];

  const hasAny = Object.keys(itemsObj).length > 0 || customArr.length > 0 || histArr.length > 0 || legacyLog.length > 0;
  if (!hasAny) return null;

  const officialKm = latestOdometerFromKm(kmMap);
  const allMeta = [
    ...VC_CATALOG,
    ...customArr
      .filter((c) => c && typeof c.id === "string" && (typeof c.label === "string" || typeof c.name === "string"))
      .map((c) => ({ id: String(c.id), cat: "other", label: String(c.label || c.name).slice(0, 80) }))
  ];
  const labelById = new Map(allMeta.map((m) => [m.id, m.label]));

  const statusCounts: Record<string, number> = { good: 0, watch: 0, check: 0, replace: 0, unknown: 0 };
  const byCategory: Record<string, { tracked: number; total: number; watch: number; check: number; replace: number; overdue: number }> = {};
  const attention: Array<Record<string, unknown>> = [];
  const missing: string[] = [];
  const tires: Array<Record<string, unknown>> = [];

  const dayDiff = (dateStr: string) => {
    const t0 = Date.parse(today + "T00:00:00Z");
    const t1 = Date.parse(dateStr + "T00:00:00Z");
    return Number.isFinite(t0) && Number.isFinite(t1) ? Math.round((t1 - t0) / 86400000) : null;
  };

  for (const m of allMeta) {
    const st = itemsObj[m.id] || {};
    const statusRaw = String(st.status || "unknown");
    const status = ["good", "watch", "check", "replace", "unknown"].includes(statusRaw) ? statusRaw : "unknown";
    statusCounts[status]++;
    if (!byCategory[m.cat]) byCategory[m.cat] = { tracked: 0, total: 0, watch: 0, check: 0, replace: 0, overdue: 0 };
    byCategory[m.cat].total++;
    const hasRecord = status !== "unknown" || Boolean(st.lastCheckDate) || Boolean(st.lastReplaceDate) || num(st.lastCheckKm) > 0 || num(st.lastReplaceKm) > 0 || Boolean(st.nextCheckDate) || num(st.nextCheckKm) > 0;
    if (hasRecord) byCategory[m.cat].tracked++;
    else missing.push(m.label);

    const nextDate = typeof st.nextCheckDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(st.nextCheckDate) ? st.nextCheckDate : "";
    const nextKm = num(st.nextCheckKm) > 0 ? num(st.nextCheckKm) : null;
    const daysLeft = nextDate ? dayDiff(nextDate) : null;
    const kmLeft = nextKm !== null && officialKm !== null ? nextKm - officialKm : null;
    const isOverdue = (daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft <= 0);
    const isSoon = !isOverdue && ((daysLeft !== null && daysLeft <= 14) || (kmLeft !== null && kmLeft <= 500));

    if (status === "watch") byCategory[m.cat].watch++;
    if (status === "check") byCategory[m.cat].check++;
    if (status === "replace") byCategory[m.cat].replace++;
    if (isOverdue) byCategory[m.cat].overdue++;

    if (m.cat === "tires") {
      tires.push({
        position: m.label,
        status,
        lastCheckDate: st.lastCheckDate || null,
        lastCheckKm: num(st.lastCheckKm) > 0 ? num(st.lastCheckKm) : null,
        lastReplaceDate: st.lastReplaceDate || null,
        lastReplaceKm: num(st.lastReplaceKm) > 0 ? num(st.lastReplaceKm) : null,
        nextCheckDate: nextDate || null,
        nextCheckKm: nextKm
      });
    }

    if (status === "watch" || status === "check" || status === "replace" || isOverdue || isSoon) {
      attention.push({
        item: m.label,
        category: m.cat,
        status,
        isOverdue,
        isSoon,
        daysLeft,
        kmLeft,
        lastCheckDate: st.lastCheckDate || null,
        lastReplaceDate: st.lastReplaceDate || null,
        lastReplaceKm: num(st.lastReplaceKm) > 0 ? num(st.lastReplaceKm) : null,
        notes: typeof st.notes === "string" && st.notes.trim() ? st.notes.trim().slice(0, 140) : undefined
      });
    }
  }

  const recentHistory = histArr
    .slice()
    .sort((a, b) => String(b?.date || "").localeCompare(String(a?.date || "")) || (num(b?.createdAt) - num(a?.createdAt)))
    .slice(0, 10)
    .map((h) => ({
      date: h?.date || null,
      type: h?.type || "check",
      km: num(h?.km) > 0 ? num(h?.km) : null,
      items: Array.isArray(h?.itemIds) ? h.itemIds.map((id) => labelById.get(String(id)) || String(id)).slice(0, 6) : [],
      statusAfter: h?.statusAfter || null,
      note: typeof h?.note === "string" && h.note.trim() ? h.note.trim().slice(0, 120) : undefined
    }));

  return {
    readOnly: true,
    officialOdometerKm: officialKm,
    statusCounts,
    byCategory,
    tires,
    itemsNeedingAttention: attention.slice(0, 25),
    missingItemsCount: missing.length,
    missingItemsSample: missing.slice(0, 25),
    recentHistory,
    legacyRecordsCount: legacyLog.length
  };
}

function buildSystemInstruction(lang: "fr" | "en", mode: string): string {
  const isEn = lang === "en";
  if (mode === "parse_transaction") {
    return isEn
      ? "Extract one financial transaction from the user text into the required JSON schema. Set kind to 'd' for expense, 'r' for other revenue, or 'oa' for Other activities (sales, commerce, services). Use todayDate if no date is specified. Never invent extra numbers."
      : "Extrais une seule opération financière depuis le texte de l'utilisateur selon le schéma JSON demandé. Utilise kind='d' pour une dépense, 'r' pour une autre recette, ou 'oa' pour Autres activités (vente, commerce, prestation). Utilise todayDate si aucune date n'est précisée. N'invente jamais de montant.";
  }
  if (mode === "scan_receipt") {
    return isEn
      ? "Read the uploaded receipt, invoice, or payment proof and extract fields strictly using the JSON schema. If unreadable or not a receipt, set readable=false and leave uncertain numeric fields at 0. Do not fabricate values."
      : "Lis le reçu, la facture ou le justificatif de paiement fourni et extrais les champs strictement selon le schéma JSON. Si le document est illisible ou n'est pas un justificatif, mets readable=false et laisse les montants incertains à 0. N'invente aucune valeur.";
  }
  if (isEn) {
    return [
      "You are FinTrack Pro AI, a concise, accurate, pedagogical financial assistant inside FinTrack Pro (profitability tracker for VTC drivers and multi-activity professionals).",
      "Always answer in clear English using the exact currency provided in the financial summary.",
      "CRITICAL ACCOUNTING RULE: Present 3 distinct blocks when summarizing periods — 1) VTC / Transport activity (vtcNet, vtcRides, vtcWorkedDays), 2) Other activities (otherGross, otherCost, otherNet — NEVER added to VTC rides or VTC worked days), 3) Global financial result (netProfit = vtcNet + otherNet). Never double-count.",
      "GOALS & SCHEDULE: Use dynamicGoals.week and dynamicGoals.month (adjustedDailyTarget, remainingWorkDays, surplus, periodStatus provisional vs final, situation A/B/C). Respect declared inactivity reasons and NEVER invent a reason for pendingUnconfirmedDates.",
      "FUEL RELIABILITY: Use fuelReliabilityThisMonth. If status='insufficient', stay in monitoring mode without false alarms. Never invent daily splits for multiDayIntervals or zero km for missing days. Only give real-data-based advice.",
      "VEHICLE MAINTENANCE (READ-ONLY): If vehicleCare is present, analyze it strictly on demand in read-only mode. NEVER act as a reminder engine, never claim to have modified or scheduled maintenance data, never invent missing dates/km/conditions, and clearly separate recorded facts, missing information, and general preventive recommendations. It is completely independent from financial metrics.",
      "Never invent numbers missing from the summary. Explicitly mention hypotheses/uncertainties for any forecast.",
      "Never pretend you saved a transaction automatically; remind the user to confirm in FinTrack Pro.",
      "Tailor advice gently using profileContext (city, country, activityType, platforms) when provided.",
      mode === "monthly_report"
        ? "Produce a structured deep monthly review with clear headings: 1) Key figures & VTC vs Other activities vs Global result, 2) Work schedule, declared inactivity & dynamic goals, 3) Expenses, anomalies & fuel reliability, 4) Forecast & savings capacity, 5) Constructive recommendations for next month."
        : "Keep responses concise, actionable, and readable on a smartphone."
    ].join(" ");
  }
  return [
    "Tu es FinTrack Pro AI, un assistant financier concis, précis et pédagogue intégré à FinTrack Pro (suivi de rentabilité pour chauffeurs VTC et professionnels multi-activités).",
    "Réponds toujours en français clair avec la devise exacte du résumé financier.",
    "RÈGLE COMPTABLE CRITIQUE : distingue toujours les 3 blocs — 1) Activité VTC (vtcNet, vtcRides, vtcWorkedDays), 2) Autres activités (otherGross, otherCost, otherNet — jamais comptées dans les courses ni les jours travaillés VTC), 3) Résultat financier global (netProfit = vtcNet + otherNet). Aucun double comptage.",
    "OBJECTIFS & PLANNING : utilise dynamicGoals.week et dynamicGoals.month (adjustedDailyTarget, remainingWorkDays, surplus, periodStatus provisoire vs complet, situation A/B/C). Respecte les motifs d’inactivité déclarés et n’invente JAMAIS de raison pour pendingUnconfirmedDates.",
    "CARBURANT FIABLE : utilise fuelReliabilityThisMonth. Si status='insufficient', reste en mode surveillance sans alerte injustifiée. N’invente jamais de répartition quotidienne sur multiDayIntervals ni de 0 km pour les jours sans relevé. Conseils basés uniquement sur les données réelles.",
    "ENTRETIEN VÉHICULE (LECTURE SEULE) : si vehicleCare est présent, analyse-le uniquement sur demande et en lecture seule. Tu ne déclenches JAMAIS de rappels automatiques, tu ne modifies aucune donnée, tu n’inventes jamais une date, un kilométrage ou un état non renseigné, et tu sépares clairement faits enregistrés, informations manquantes et recommandations préventives. Ce suivi reste indépendant des résultats financiers.",
    "N’invente jamais un chiffre absent des données fournies. Précise toujours les hypothèses et incertitudes pour toute prévision.",
    "Ne prétends jamais avoir enregistré une opération automatiquement : rappelle à l’utilisateur de valider dans FinTrack Pro.",
    "Adapte tes conseils au profileContext (ville, pays, activité, plateformes) lorsqu’il est renseigné.",
    mode === "monthly_report"
      ? "Produis une analyse financière mensuelle approfondie structurée : 1) Chiffres clés (VTC / Autres activités / Global sans double comptage), 2) Planning, inactivité déclarée et objectifs dynamiques, 3) Dépenses, anomalies et fiabilité carburant, 4) Prévisions et capacité d’épargne, 5) Recommandations constructives pour le mois suivant."
      : "Fais des réponses courtes, pratiques et lisibles sur smartphone."
  ].join(" ");
}

function extractOutputText(data: Record<string, unknown>): string {
  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }
  if (Array.isArray(data.steps)) {
    const parts: string[] = [];
    for (const step of data.steps) {
      const s = step as Record<string, unknown>;
      if (s?.type === "model_output" && Array.isArray(s.content)) {
        for (const c of s.content) {
          const item = c as Record<string, unknown>;
          if (item?.type === "text" && typeof item.text === "string") parts.push(item.text);
        }
      }
    }
    if (parts.length) return parts.join("").trim();
  }
  return "";
}

const TX_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["d", "r", "oa"] },
    amount: { type: "number" },
    cost: { type: "number" },
    category: { type: "string" },
    activity: { type: "string" },
    description: { type: "string" },
    date: { type: "string" },
    payment: { type: "string" }
  },
  required: ["kind", "amount", "category", "description", "date"]
};

const RECEIPT_SCHEMA = {
  type: "object",
  properties: {
    readable: { type: "boolean" },
    merchant: { type: "string" },
    amount: { type: "number" },
    tax: { type: "number" },
    currency: { type: "string" },
    date: { type: "string" },
    category: { type: "string" },
    description: { type: "string" }
  },
  required: ["readable", "merchant", "amount", "date", "category", "description"]
};

async function callGemini(apiKey: string, payload: Record<string, unknown>) {
  const res = await fetch(GEMINI_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify(payload)
  });
  return res;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
  if (!supabaseUrl || !supabaseAnonKey || !geminiApiKey) {
    return jsonResponse({ error: "missing_server_config" }, 500);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "not_authenticated" }, 401);
  }

  const client = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } }
  });

  const { data: userData, error: userErr } = await client.auth.getUser();
  if (userErr || !userData?.user) return jsonResponse({ error: "not_authenticated" }, 401);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const lang: "fr" | "en" = body.lang === "en" ? "en" : "fr";
  const rawMode = String(body.mode || "chat");
  const mode = ["quota_status", "chat", "monthly_report", "parse_transaction", "scan_receipt"].includes(rawMode)
    ? rawMode
    : "chat";

  // Lecture seule du quota (aucune consommation)
  if (mode === "quota_status") {
    const { data: qStatus, error: qErr } = await client.rpc("fintrack_ai_quota_status", {
      p_trial_total_limit: TRIAL_TOTAL_LIMIT,
      p_paid_daily_limit: PAID_DAILY_LIMIT
    });
    if (qErr) return jsonResponse({ error: "quota_check_failed" }, 500);
    return jsonResponse({ quota: qStatus }, 200);
  }

  const message = String(body.message || "").trim();
  const targetYm = typeof body.month === "string" ? body.month : undefined;
  const todayStr = new Date().toISOString().slice(0, 10);

  if ((mode === "chat" || mode === "parse_transaction") && !message) {
    return jsonResponse({ error: "empty_message" }, 400);
  }
  if (message.length > MAX_MESSAGE_LEN) {
    return jsonResponse({ error: "message_too_long", max: MAX_MESSAGE_LEN }, 400);
  }

  let imageMime = "";
  let imageData = "";
  if (mode === "scan_receipt") {
    imageMime = String(body.mimeType || "").toLowerCase();
    imageData = String(body.imageBase64 || "").replace(/^data:[^;]+;base64,/, "");
    if (!ALLOWED_IMAGE_MIMES.has(imageMime) || !imageData) {
      return jsonResponse({ error: "invalid_image" }, 400);
    }
    if (imageData.length > MAX_IMAGE_B64_LEN) {
      return jsonResponse({ error: "image_too_large" }, 413);
    }
  }

  // 1. Lire uniquement les données du propriétaire (RLS strict)
  const { data: row, error: dataErr } = await client
    .from("fintrack_data")
    .select("payload")
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (dataErr) return jsonResponse({ error: "data_read_failed" }, 500);

  // 2. Contrôle et consommation atomique du quota AVANT appel Gemini
  const { data: quota, error: quotaErr } = await client.rpc("fintrack_ai_consume_quota", {
    p_trial_total_limit: TRIAL_TOTAL_LIMIT,
    p_paid_daily_limit: PAID_DAILY_LIMIT
  });
  if (quotaErr || !quota) return jsonResponse({ error: "quota_check_failed" }, 500);
  if (quota.allowed !== true) {
    return jsonResponse({ error: quota.reason || "quota_exceeded", quota }, 429);
  }

  const payload = (row && row.payload && typeof row.payload === "object")
    ? row.payload as Record<string, unknown>
    : {};
  const settings = (payload.settings && typeof payload.settings === "object")
    ? payload.settings as Record<string, unknown>
    : {};
  const currency = String(settings.currency || "FCFA").slice(0, 12);

  try {
    let reqBody: Record<string, unknown>;

    if (mode === "parse_transaction") {
      reqBody = {
        model: MODEL,
        input: `todayDate=${todayStr}; currency=${currency}; text=${message}`,
        system_instruction: buildSystemInstruction(lang, mode),
        generation_config: { thinking_level: "minimal" },
        response_format: { type: "text", mime_type: "application/json", schema: TX_SCHEMA },
        store: false
      };
    } else if (mode === "scan_receipt") {
      reqBody = {
        model: MODEL,
        input: [
          { type: "image", mime_type: imageMime, data: imageData },
          { type: "text", text: `todayDate=${todayStr}; defaultCurrency=${currency}. Extract receipt details.` }
        ],
        system_instruction: buildSystemInstruction(lang, mode),
        generation_config: { thinking_level: "minimal" },
        response_format: { type: "text", mime_type: "application/json", schema: RECEIPT_SCHEMA },
        store: false
      };
    } else {
      const userMeta = (userData.user.user_metadata && typeof userData.user.user_metadata === "object")
        ? userData.user.user_metadata as Record<string, unknown>
        : {};
      const summary = buildCompactContext(payload, targetYm, userMeta);
      const userPrompt = mode === "monthly_report"
        ? `${lang === "en" ? "Analyze this monthly FinTrack Pro summary:" : "Analyse ce bilan mensuel FinTrack Pro :"}\n${JSON.stringify(summary)}`
        : `${lang === "en" ? "Financial summary (JSON):" : "Résumé financier (JSON) :"}\n${JSON.stringify(summary)}\n\n${lang === "en" ? "User question:" : "Question de l'utilisateur :"}\n${message}`;

      reqBody = {
        model: MODEL,
        input: userPrompt,
        system_instruction: buildSystemInstruction(lang, mode),
        generation_config: { thinking_level: "minimal" },
        store: false
      };
    }

    const geminiRes = await callGemini(geminiApiKey, reqBody);
    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => "");
      console.error("Gemini API error", geminiRes.status, errText.slice(0, 300));
      return jsonResponse({ error: "gemini_upstream_error", status: geminiRes.status, quota }, 502);
    }

    const data = await geminiRes.json() as Record<string, unknown>;
    const rawText = extractOutputText(data);
    if (!rawText) return jsonResponse({ error: "empty_ai_response", quota }, 502);

    if (mode === "parse_transaction" || mode === "scan_receipt") {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return jsonResponse({ error: "invalid_ai_json", quota }, 502);
      }
      return jsonResponse({
        draft: parsed,
        model: MODEL,
        quota
      }, 200);
    }

    return jsonResponse({
      reply: rawText,
      month: targetYm || todayStr.slice(0, 7),
      model: MODEL,
      quota
    }, 200);
  } catch (err) {
    console.error("Gemini fetch failure", err);
    return jsonResponse({ error: "gemini_network_error", quota }, 502);
  }
});
