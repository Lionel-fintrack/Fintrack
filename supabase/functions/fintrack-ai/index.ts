// Edge Function Supabase : FinTrack AI -> Google Gemini (gemini-3.5-flash-lite)
// Modes pris en charge :
//   - quota_status      : lecture seule du quota restant (sans consommer de requête)
//   - chat              : assistant conversationnel (Modules 1, 2, 3, 5, 6, 7)
//   - monthly_report    : analyse financière approfondie du bilan mensuel (VTC vs Autres activités)
//   - parse_transaction : extraction structurée JSON depuis un texte (Module 4, validation humaine requise)
//   - scan_receipt      : lecture multimodale d'un reçu / facture / justificatif (Module 9)
//
// Variables d'environnement requises (Supabase Secrets) :
//   SUPABASE_URL
//   SUPABASE_ANON_KEY
//   GEMINI_API_KEY      (clé Google Gemini — JAMAIS exposée dans le navigateur)
//
// Quotas stricts côté serveur (via supabase/ai-module.sql) :
//   - Essai gratuit (7 jours) : 10 requêtes AU TOTAL
//   - Abonnement payant       : 10 requêtes PAR JOUR (UTC)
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
  grossRevenue: number;
  platformFees: number;
  expenses: number;
  netProfit: number;
  rides: number;
  vtcGross: number;
  otherGross: number;
  otherCost: number;
  otherNet: number;
  activeDays: number;
  expenseByCategory: Record<string, number>;
  otherByActivity: Record<string, { revenue: number; cost: number; profit: number }>;
};

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function sumArr(arr: unknown): number {
  if (!Array.isArray(arr)) return 0;
  return arr.reduce((a: number, x: unknown) => a + num((x as Record<string, unknown>)?.amt), 0);
}

function summarizeEntries(entries: Entry[]): PeriodTotals {
  let grossRevenue = 0;
  let platformFees = 0;
  let expenses = 0;
  let rides = 0;
  let vtcGross = 0;
  let otherGross = 0;
  let otherCost = 0;
  const days = new Set<string>();
  const expenseByCategory: Record<string, number> = {};
  const otherByActivity: Record<string, { revenue: number; cost: number; profit: number }> = {};

  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    if (typeof e.date === "string" && e.date) days.add(e.date);

    if (e.t === "y") {
      const b = num(e.esp) + num(e.bon);
      grossRevenue += b;
      vtcGross += b;
      platformFees += num(e.cs) + num(e.cp) + num(e.imp);
      rides += num(e.nc);
    } else if (e.t === "h") {
      const b = num(e.pc);
      grossRevenue += b;
      vtcGross += b;
      rides += num(e.nc);
    } else if (e.t === "hp") {
      const b = num(e.amt);
      grossRevenue += b;
      vtcGross += b;
    } else if (e.t === "r") {
      const b = num(e.amt);
      grossRevenue += b;
      rides += num(e.nc);
    } else if (e.t === "oa") {
      // Déjà inclus dans grossRevenue/expenses/netProfit (aucun double comptage), ventilé séparément.
      const rev = num(e.amt);
      const cst = num(e.cost);
      grossRevenue += rev;
      expenses += cst;
      otherGross += rev;
      otherCost += cst;
      const act = String(e.activity || "Autre").slice(0, 40);
      if (!otherByActivity[act]) otherByActivity[act] = { revenue: 0, cost: 0, profit: 0 };
      otherByActivity[act].revenue += rev;
      otherByActivity[act].cost += cst;
      otherByActivity[act].profit += rev - cst;
    } else {
      const amt = num(e.amt);
      expenses += amt;
      const cat = String(e.cat || "Autre").slice(0, 40);
      expenseByCategory[cat] = (expenseByCategory[cat] || 0) + amt;
    }
  }

  return {
    grossRevenue,
    platformFees,
    expenses,
    netProfit: grossRevenue - expenses - platformFees,
    rides,
    vtcGross,
    otherGross,
    otherCost,
    otherNet: otherGross - otherCost,
    activeDays: days.size,
    expenseByCategory,
    otherByActivity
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

function buildCompactContext(payload: Record<string, unknown>, targetYm?: string) {
  const settings = (payload.settings && typeof payload.settings === "object")
    ? payload.settings as Record<string, unknown>
    : {};
  const currency = String(settings.currency || "FCFA").slice(0, 12);
  const allEntries = Array.isArray(payload.entries) ? payload.entries as Entry[] : [];

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const curYm = targetYm && /^\d{4}-\d{2}$/.test(targetYm) ? targetYm : today.slice(0, 7);

  const [yNum, mNum] = curYm.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yNum, mNum, 0)).getUTCDate();
  const elapsedDays = curYm === today.slice(0, 7) ? Math.max(1, now.getUTCDate()) : daysInMonth;

  const prevDate = new Date(Date.UTC(yNum, mNum - 2, 1));
  const prevYm = prevDate.toISOString().slice(0, 7);

  const weekStartDate = new Date(now);
  const dow = (weekStartDate.getUTCDay() + 6) % 7;
  weekStartDate.setUTCDate(weekStartDate.getUTCDate() - dow);
  const weekStart = weekStartDate.toISOString().slice(0, 10);

  const todayEntries = allEntries.filter((e) => e.date === today);
  const weekEntries = allEntries.filter((e) => typeof e.date === "string" && e.date >= weekStart && e.date <= today);
  const monthEntries = allEntries.filter((e) => typeof e.date === "string" && e.date.slice(0, 7) === curYm);
  const prevMonthEntries = allEntries.filter((e) => typeof e.date === "string" && e.date.slice(0, 7) === prevYm);

  const thisMonth = summarizeEntries(monthEntries);
  const prevMonth = summarizeEntries(prevMonthEntries);

  // Projections linéaires simples (avec hypothèse explicite)
  const projectedMonthExpenses = Math.round((thisMonth.expenses / elapsedDays) * daysInMonth);
  const projectedMonthNet = Math.round((thisMonth.netProfit / elapsedDays) * daysInMonth);

  // Soldes exacts FinTrack (miroir de index.html : dt, ep, sf, fi, rb, fx, vehicle)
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

  return {
    currency,
    referenceDate: today,
    month: curYm,
    previousMonth: prevYm,
    daysInMonth,
    elapsedDays,
    dailyGoal: num(settings.goal),
    today: summarizeEntries(todayEntries),
    thisWeek: summarizeEntries(weekEntries),
    thisMonth,
    previousMonthSummary: prevMonth,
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
    totalEntriesCount: allEntries.length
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
      "You are FinTrack AI, a concise, accurate, pedagogical financial assistant inside FinTrack (profitability tracker for VTC drivers and professionals).",
      "Always answer in clear English using the exact currency provided in the financial summary.",
      "CRITICAL ACCOUNTING RULE: 'Other activities' (otherGross, otherCost, otherNet) are ALREADY INCLUDED in grossRevenue, expenses, and netProfit. Never double-count them.",
      "Never invent numbers missing from the summary. Explicitly mention hypotheses/uncertainties for any forecast.",
      "Never pretend you saved a transaction automatically; remind the user to confirm in FinTrack.",
      mode === "monthly_report"
        ? "Produce a structured deep monthly review with clear headings: 1) Key figures & net profit trend vs previous month, 2) VTC vs Other activities breakdown, 3) Main expense categories & anomalies, 4) Forecast & savings capacity, 5) Concrete recommendations for next month."
        : "Keep responses concise, actionable, and readable on a smartphone."
    ].join(" ");
  }
  return [
    "Tu es FinTrack AI, un assistant financier concis, précis et pédagogue intégré à FinTrack (suivi de rentabilité pour chauffeurs VTC et professionnels).",
    "Réponds toujours en français clair avec la devise exacte du résumé financier.",
    "RÈGLE COMPTABLE CRITIQUE : les « Autres activités » (otherGross, otherCost, otherNet) sont DÉJÀ INCLUSES dans grossRevenue, expenses et netProfit. Ne les additionne jamais une deuxième fois.",
    "N’invente jamais un chiffre absent des données fournies. Précise toujours les hypothèses et incertitudes pour toute prévision.",
    "Ne prétends jamais avoir enregistré une opération automatiquement : rappelle à l’utilisateur de valider dans FinTrack.",
    mode === "monthly_report"
      ? "Produis une analyse financière mensuelle approfondie structurée : 1) Chiffres clés et évolution vs mois précédent, 2) Répartition VTC vs Autres activités, 3) Principaux postes de coûts et anomalies, 4) Prévisions et capacité d’épargne, 5) Recommandations concrètes pour le mois suivant."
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
      const summary = buildCompactContext(payload, targetYm);
      const userPrompt = mode === "monthly_report"
        ? `${lang === "en" ? "Analyze this monthly FinTrack summary:" : "Analyse ce bilan mensuel FinTrack :"}\n${JSON.stringify(summary)}`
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
