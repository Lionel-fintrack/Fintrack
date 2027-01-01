import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

// --- types ---
type PlanCode = "monthly" | "quarterly" | "semiannual" | "annual";

type ProviderCode = "fapshi" | "jeko" | string;

type PaymentStatus =
  | "initiated"
  | "pending"
  | "successful"
  | "failed"
  | "expired"
  | "cancelled";

type IntegrationMode = "api" | "link";

interface PlanDefinition {
  code: PlanCode;
  labelFr: string;
  amount: number;
  days: number;
}

interface ProviderRow {
  code: string;
  display_name: string;
  countries: string[];
  currency: "XAF" | "XOF";
  is_enabled: boolean;
  is_default: boolean;
  integration_mode: IntegrationMode;
  config: Record<string, unknown> | null;
}

interface InitiateRequest {
  externalId: string;
  userId: string;
  userEmail: string;
  plan: PlanDefinition;
  currency: "XAF" | "XOF";
  countryCode: string | null;
  redirectUrl: string;
  message: string;
  providerRow: ProviderRow;
}

interface InitiateResult {
  checkoutUrl: string;
  providerTransId: string | null;
  integrationMode: IntegrationMode;
  status: "initiated" | "pending";
  raw: Record<string, unknown>;
  warning?: string;
}

interface VerifyResult {
  status: PaymentStatus;
  providerTransId: string | null;
  externalId: string | null;
  amount: number | null;
  currency: "XAF" | "XOF";
  providerMedium: string | null;
  financialTransId: string | null;
  providerRevenue: number | null;
  paidAt: string | null;
  raw: Record<string, unknown>;
  errorMessage?: string;
}

interface PaymentProviderAdapter {
  code: string;
  isConfigured(): boolean;
  initiate(req: InitiateRequest): Promise<InitiateResult>;
  verifyTransaction(providerTransId: string, providerRow: ProviderRow): Promise<VerifyResult>;
  verifyWebhook(req: Request): boolean;
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function sanitizeProviderPayload(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object") return {};
  const src = input as Record<string, unknown>;
  const allow = [
    "transId",
    "status",
    "amount",
    "revenue",
    "medium",
    "transType",
    "externalId",
    "financialTransId",
    "dateInitiated",
    "dateConfirmed",
    "message",
  ];
  const out: Record<string, unknown> = {};
  for (const k of allow) {
    if (k in src && src[k] !== undefined) out[k] = src[k];
  }
  return out;
}

function resolveAllowedOrigin(req: Request): string {
  const origin = (req.headers.get("Origin") || "").trim().replace(/\/+$/, "");
  const appUrl = (Deno.env.get("APP_PUBLIC_URL") || "https://fintrackpro.app").replace(/\/+$/, "");
  const allowed = new Set([
    appUrl,
    "https://fintrackpro.app",
    "https://www.fintrackpro.app",
    "https://lionel-fintrack.github.io",
    "https://localhost",
    "http://localhost",
    "capacitor://localhost",
    "ionic://localhost",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);
  if (origin && allowed.has(origin)) return origin;
  return appUrl;
}

function buildCorsHeaders(req: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": resolveAllowedOrigin(req),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function getPublicAppBaseUrl(): string {
  const raw = (Deno.env.get("APP_PUBLIC_URL") || "https://fintrackpro.app").trim().replace(/\/+$/, "");
  if (/^https:\/\//i.test(raw) || /^http:\/\/localhost(:\d+)?$/i.test(raw)) {
    return raw;
  }
  return "https://fintrackpro.app";
}

// --- plans ---
// Source de vérité unique côté serveur : ne jamais faire confiance au montant envoyé par le navigateur.
const OFFICIAL_PLANS: Record<PlanCode, PlanDefinition> = {
  monthly: {
    code: "monthly",
    labelFr: "Mensuel (30 jours)",
    amount: 2500,
    days: 30,
  },
  quarterly: {
    code: "quarterly",
    labelFr: "Trimestriel (90 jours)",
    amount: 6500,
    days: 90,
  },
  semiannual: {
    code: "semiannual",
    labelFr: "Semestriel (180 jours)",
    amount: 12000,
    days: 180,
  },
  annual: {
    code: "annual",
    labelFr: "Annuel (365 jours)",
    amount: 22000,
    days: 365,
  },
};

function getPlan(planCode: unknown): PlanDefinition | null {
  if (typeof planCode !== "string") return null;
  const key = planCode.trim().toLowerCase() as PlanCode;
  return Object.prototype.hasOwnProperty.call(OFFICIAL_PLANS, key) ? OFFICIAL_PLANS[key] : null;
}

function generateExternalId(provider: string, userId: string): string {
  const prefix = provider.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6) || "pay";
  const shortUser = userId.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
  const rnd = crypto.randomUUID().replace(/-/g, "").slice(0, 12).toLowerCase();
  // Format compatible Fapshi : 1 à 100 caractères [a-zA-Z0-9_-]
  return `ft_${prefix}_${shortUser}_${rnd}`;
}

// --- fapshi ---
// Conforme à la documentation officielle Fapshi (https://docs.fapshi.com) :
//   - Production : https://live.fapshi.com
//   - Sandbox    : https://sandbox.fapshi.com
//   - Auth       : en-têtes `apiuser` et `apikey`
//   - Initiation : POST /initiate-pay -> { message, link, transId, dateInitiated }
//   - Statut     : GET  /payment-status/{transId} (max 6 req/min par transId)
//   - Webhook    : en-tête statique `x-wh-secret` (pas de HMAC)

function getFapshiBaseUrl(): string {
  const env = (Deno.env.get("FAPSHI_ENV") || "live").trim().toLowerCase();
  if (env === "sandbox") return "https://sandbox.fapshi.com";
  return "https://live.fapshi.com";
}

function getFapshiCredentials(): { apiUser: string; apiKey: string } {
  const apiUser = (Deno.env.get("FAPSHI_API_USER") || "").trim();
  const apiKey = (Deno.env.get("FAPSHI_API_KEY") || "").trim();
  return { apiUser, apiKey };
}

function mapFapshiStatus(rawStatus: unknown): PaymentStatus {
  const s = String(rawStatus || "").trim().toUpperCase();
  if (s === "SUCCESSFUL") return "successful";
  if (s === "FAILED") return "failed";
  if (s === "EXPIRED") return "expired";
  if (s === "PENDING") return "pending";
  return "initiated";
}

function isAllowedFapshiCheckoutUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "fapshi.com" || host.endsWith(".fapshi.com");
  } catch {
    return false;
  }
}

const fapshiAdapter: PaymentProviderAdapter = {
  code: "fapshi",

  isConfigured(): boolean {
    const { apiUser, apiKey } = getFapshiCredentials();
    return Boolean(apiUser && apiKey);
  },

  async initiate(req: InitiateRequest): Promise<InitiateResult> {
    const { apiUser, apiKey } = getFapshiCredentials();
    if (!apiUser || !apiKey) {
      throw new Error("FAPSHI_NOT_CONFIGURED");
    }

    const baseUrl = getFapshiBaseUrl();
    const body: Record<string, unknown> = {
      amount: Math.round(req.plan.amount),
      redirectUrl: req.redirectUrl,
      userId: req.userId.slice(0, 100),
      externalId: req.externalId.slice(0, 100),
      message: req.message.slice(0, 160),
    };
    if (req.userEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(req.userEmail)) {
      body.email = req.userEmail;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let resp: Response;
    try {
      resp = await fetch(`${baseUrl}/initiate-pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apiuser: apiUser,
          apikey: apiKey,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const data = await resp.json().catch(() => ({})) as Record<string, unknown>;
    if (!resp.ok) {
      const msg = typeof data.message === "string" ? data.message : `HTTP ${resp.status}`;
      throw new Error(`FAPSHI_INITIATE_FAILED:${msg}`);
    }

    const link = typeof data.link === "string" ? data.link.trim() : "";
    const transId = typeof data.transId === "string" ? data.transId.trim() : "";
    if (!link || !isAllowedFapshiCheckoutUrl(link) || !transId) {
      throw new Error("FAPSHI_INVALID_RESPONSE");
    }

    return {
      checkoutUrl: link,
      providerTransId: transId,
      integrationMode: "api",
      status: "initiated",
      raw: sanitizeProviderPayload(data),
    };
  },

  async verifyTransaction(providerTransId: string, _providerRow: ProviderRow): Promise<VerifyResult> {
    const { apiUser, apiKey } = getFapshiCredentials();
    if (!apiUser || !apiKey) {
      throw new Error("FAPSHI_NOT_CONFIGURED");
    }
    const tid = String(providerTransId || "").trim();
    if (!tid || !/^[a-zA-Z0-9_-]{4,120}$/.test(tid)) {
      throw new Error("FAPSHI_INVALID_TRANS_ID");
    }

    const baseUrl = getFapshiBaseUrl();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let resp: Response;
    try {
      resp = await fetch(`${baseUrl}/payment-status/${encodeURIComponent(tid)}`, {
        method: "GET",
        headers: {
          apiuser: apiUser,
          apikey: apiKey,
        },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const data = await resp.json().catch(() => ({})) as Record<string, unknown>;
    if (!resp.ok) {
      const msg = typeof data.message === "string" ? data.message : `HTTP ${resp.status}`;
      throw new Error(`FAPSHI_STATUS_FAILED:${msg}`);
    }

    const status = mapFapshiStatus(data.status);
    const amountNum = Number(data.amount);
    const revNum = Number(data.revenue);
    const paidAt = typeof data.dateConfirmed === "string" && data.dateConfirmed.trim()
      ? data.dateConfirmed.trim()
      : null;

    return {
      status,
      providerTransId: typeof data.transId === "string" && data.transId.trim() ? data.transId.trim() : tid,
      externalId: typeof data.externalId === "string" && data.externalId.trim() ? data.externalId.trim() : null,
      amount: Number.isFinite(amountNum) && amountNum > 0 ? Math.round(amountNum) : null,
      currency: "XAF",
      providerMedium: typeof data.medium === "string" ? data.medium.trim() : null,
      financialTransId: typeof data.financialTransId === "string" && data.financialTransId.trim()
        ? data.financialTransId.trim()
        : null,
      providerRevenue: Number.isFinite(revNum) && revNum >= 0 ? Math.round(revNum) : null,
      paidAt,
      raw: sanitizeProviderPayload(data),
    };
  },

  verifyWebhook(req: Request): boolean {
    const expected = (Deno.env.get("FAPSHI_WEBHOOK_SECRET") || "").trim();
    if (!expected) {
      // Fail-closed : refuse tant que le secret webhook n'est pas configuré côté serveur
      return false;
    }
    const provided = (req.headers.get("x-wh-secret") || "").trim();
    if (!provided) return false;
    return constantTimeEqual(provided, expected);
  },
};

// --- jeko ---
// Adaptateur Jèko (Côte d'Ivoire — XOF) préparé pour l'intégration future.
// IMPORTANT :
// - Aucune URL d'API, format JSON ni signature webhook Jèko n'est inventé ici.
// - Deux modes sont prévus :
//     1. "api"  : sera branché dès réception de la documentation API Checkout officielle Jèko.
//     2. "link" : utilise uniquement des liens HTTPS configurés par l'owner dans l'Admin.
//                 Un lien statique ne prouve JAMAIS un paiement : toute activation nécessite
//                 une vérification API officielle ou une confirmation manuelle vérifiée par l'Admin.

const jekoAdapter: PaymentProviderAdapter = {
  code: "jeko",

  isConfigured(): boolean {
    return Boolean((Deno.env.get("JEKO_API_KEY") || "").trim());
  },

  async initiate(req: InitiateRequest): Promise<InitiateResult> {
    const mode = req.providerRow.integration_mode;
    if (mode === "link") {
      const cfg = (req.providerRow.config || {}) as Record<string, unknown>;
      const links = (cfg.payment_links || {}) as Record<string, unknown>;
      const rawLink = typeof links[req.plan.code] === "string" ? String(links[req.plan.code]).trim() : "";
      if (!rawLink || !/^https:\/\//i.test(rawLink)) {
        throw new Error("JEKO_LINK_NOT_CONFIGURED");
      }
      return {
        checkoutUrl: rawLink,
        providerTransId: null,
        integrationMode: "link",
        status: "pending",
        raw: { mode: "link", plan: req.plan.code },
        warning:
          "Paiement par lien externe Jèko : l’abonnement ne sera pas activé automatiquement tant que l’API officielle Jèko n’est pas connectée (vérification requise).",
      };
    }

    throw new Error("JEKO_API_NOT_CONFIGURED");
  },

  async verifyTransaction(_providerTransId: string, _providerRow: ProviderRow): Promise<VerifyResult> {
    // Aucune API publique inventée : l'activation automatique Jèko reste désactivée
    // jusqu'à l'intégration de la documentation officielle Jèko Checkout.
    throw new Error("JEKO_API_NOT_CONFIGURED");
  },

  verifyWebhook(_req: Request): boolean {
    // Fail-closed jusqu'à intégration de la spécification webhook officielle Jèko.
    return false;
  },
};

// --- chariow ---
const chariowAdapter: PaymentProviderAdapter = {
  code: "chariow",
  isConfigured(): boolean {
    return true;
  },
  async initiate(req: InitiateRequest): Promise<InitiateResult> {
    const cfg = (req.providerRow.config || {}) as Record<string, unknown>;
    const links = (cfg.payment_links || {}) as Record<string, unknown>;
    const planLink = typeof links[req.plan.code] === "string" ? String(links[req.plan.code]).trim() : "";
    const defaultLink = typeof cfg.default_link === "string"
      ? String(cfg.default_link).trim()
      : (typeof links.default === "string" ? String(links.default).trim() : "");
    const rawLink = planLink || defaultLink;
    if (!rawLink || !/^https:\/\//i.test(rawLink)) {
      throw new Error("CHARIOW_LINK_NOT_CONFIGURED");
    }
    return {
      checkoutUrl: rawLink,
      providerTransId: null,
      integrationMode: "link",
      status: "pending",
      raw: { mode: "link", provider: "chariow", plan: req.plan.code, used_default_link: !planLink && Boolean(defaultLink) },
      warning: "Paiement via le lien Chariow : après votre paiement, envoyez votre capture d’écran sur WhatsApp pour l’activation manuelle de votre abonnement.",
    };
  },
  async verifyTransaction(_providerTransId: string, _providerRow: ProviderRow): Promise<VerifyResult> {
    throw new Error("CHARIOW_MANUAL_VERIFICATION_REQUIRED");
  },
  verifyWebhook(_req: Request): boolean {
    return false;
  },
};

// --- registry ---
const ADAPTERS: Record<string, PaymentProviderAdapter> = {
  fapshi: fapshiAdapter,
  jeko: jekoAdapter,
  chariow: chariowAdapter,
};

function getAdapter(code: string): PaymentProviderAdapter | null {
  const key = String(code || "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(ADAPTERS, key) ? ADAPTERS[key] : null;
}

function selectProviderForCountry(
  providers: ProviderRow[],
  countryCode: string | null | undefined,
): ProviderRow | null {
  const enabled = providers.filter((p) => p && p.is_enabled === true);
  if (!enabled.length) return null;

  const cc = String(countryCode || "").trim().toUpperCase();
  if (cc) {
    const exact = enabled.find((p) => Array.isArray(p.countries) && p.countries.map((c) => c.toUpperCase()).includes(cc));
    if (exact) return exact;
    const wildcard = enabled.find((p) => Array.isArray(p.countries) && p.countries.includes("*"));
    if (wildcard) return wildcard;
  }

  // Repli vers le prestataire par défaut actif (ex. Fapshi pour anciens comptes sans pays ni indicatif)
  return enabled.find((p) => p.is_default === true) || null;
}

// --- handler ---
// =====================================================================
//  FinTrack Pro — Edge Function : payment-initiate
//  Initialise un paiement d'abonnement multi-prestataires (Fapshi Live
//  par défaut pour le Cameroun, prêt pour Jèko Côte d'Ivoire).
//  AUCUN MFA/TOTP imposé aux chauffeurs ordinaires.
//  Déploiement : supabase functions deploy payment-initiate --no-verify-jwt=false
// =====================================================================

function jsonResp(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...buildCorsHeaders(req), "Content-Type": "application/json" },
  });
}

function normalizeCountryCode(raw: unknown): string | null {
  const s = String(raw || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? s : null;
}

function detectCountryFromPhone(rawPhone: unknown, rawDial: unknown): "CM" | "XX" | null {
  const dial = String(rawDial || "").trim().replace(/\s+/g, "");
  if (dial) {
    if (/^(\+?237|00237)$/.test(dial)) return "CM";
    if (/^(\+|00)\d{1,4}$/.test(dial)) return "XX";
  }
  const ph = String(rawPhone || "").trim().replace(/[\s().-]+/g, "");
  if (ph) {
    if (/^(\+237|00237)/.test(ph)) return "CM";
    if (/^(\+|00)[1-9]\d{6,14}$/.test(ph)) return "XX";
  }
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: buildCorsHeaders(req) });
  }
  if (req.method !== "POST") {
    return jsonResp(req, { error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
  const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResp(req, { error: "server_misconfigured" }, 500);
  }

  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    return jsonResp(req, { error: "not_authenticated" }, 401);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Authentification serveur de l'utilisateur (zéro MFA requis)
  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) {
    return jsonResp(req, { error: "not_authenticated" }, 401);
  }
  const user = userData.user;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResp(req, { error: "invalid_json" }, 400);
  }

  // 2. Formule et prix STRICTEMENT issus du serveur (tout montant client est ignoré)
  const plan = getPlan(body.plan);
  if (!plan) {
    return jsonResp(req, { error: "invalid_plan" }, 400);
  }

  // 3. Détermination du pays : l'indicatif téléphonique (+237 vs étranger) est prioritaire
  const phoneCountry = detectCountryFromPhone(user.user_metadata?.phone, user.user_metadata?.dial_code);
  const metaCountry = normalizeCountryCode(user.user_metadata?.country_code);
  const clientCountry = normalizeCountryCode(body.country_code);
  let countryCode: string | null = null;
  if (phoneCountry === "CM") {
    countryCode = "CM";
  } else if (phoneCountry === "XX") {
    countryCode = (metaCountry && metaCountry !== "CM") ? metaCountry : ((clientCountry && clientCountry !== "CM") ? clientCountry : "XX");
  } else {
    countryCode = metaCountry || clientCountry || null;
  }

  // 4. Lecture du registre des passerelles actives
  const { data: providersRaw, error: provErr } = await admin
    .from("fintrack_payment_providers")
    .select("code, display_name, countries, currency, is_enabled, is_default, integration_mode, config")
    .eq("is_enabled", true);

  if (provErr) {
    return jsonResp(req, { error: "provider_lookup_failed" }, 500);
  }

  const providerRow = selectProviderForCountry((providersRaw || []) as ProviderRow[], countryCode);
  if (!providerRow) {
    return jsonResp(req, { error: "no_provider_for_country", country_code: countryCode }, 422);
  }

  const adapter = getAdapter(providerRow.code);
  if (!adapter) {
    return jsonResp(req, { error: "adapter_unavailable", provider: providerRow.code }, 503);
  }

  if (providerRow.integration_mode === "api" && !adapter.isConfigured()) {
    return jsonResp(req, { error: "provider_not_configured", provider: providerRow.code }, 503);
  }

  // 5. Enregistrement préalable de la transaction en attente
  const externalId = generateExternalId(providerRow.code, user.id);
  const appBase = getPublicAppBaseUrl();
  const redirectUrl = `${appBase}/?payment_ref=${encodeURIComponent(externalId)}`;

  const { error: insErr } = await admin.from("fintrack_payment_transactions").insert({
    external_id: externalId,
    user_id: user.id,
    provider: providerRow.code,
    plan: plan.code,
    days_added: plan.days,
    amount: plan.amount,
    currency: providerRow.currency,
    country_code: countryCode || (providerRow.countries?.[0] ?? null),
    integration_mode: providerRow.integration_mode,
    status: "initiated",
  });

  if (insErr) {
    return jsonResp(req, { error: "transaction_create_failed" }, 500);
  }

  // 6. Appel de l'adaptateur officiel du prestataire (ex. Fapshi POST /initiate-pay)
  try {
    const result = await adapter.initiate({
      externalId,
      userId: user.id,
      userEmail: String(user.email || ""),
      plan,
      currency: providerRow.currency,
      countryCode,
      redirectUrl,
      message: `FinTrack Pro — Abonnement ${plan.labelFr}`,
      providerRow,
    });

    await admin
      .from("fintrack_payment_transactions")
      .update({
        provider_trans_id: result.providerTransId,
        checkout_url: result.checkoutUrl,
        integration_mode: result.integrationMode,
        status: result.status,
        raw_payload: result.raw,
        updated_at: new Date().toISOString(),
      })
      .eq("external_id", externalId);

    const cfg = (providerRow.config || {}) as Record<string, unknown>;
    const whatsappPhone = typeof cfg.whatsapp_phone === "string"
      ? cfg.whatsapp_phone.replace(/\D/g, "")
      : "";

    return jsonResp(req, {
      external_id: externalId,
      provider: providerRow.code,
      provider_name: providerRow.display_name,
      integration_mode: result.integrationMode,
      checkout_url: result.checkoutUrl,
      status: result.status,
      plan: plan.code,
      amount: plan.amount,
      currency: providerRow.currency,
      days_added: plan.days,
      warning: result.warning || null,
      whatsapp_phone: whatsappPhone || null,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 200) : "provider_error";
    await admin.rpc("fintrack_update_payment_transaction_status", {
      p_external_id: externalId,
      p_status: "failed",
      p_error_message: detail,
    });
    return jsonResp(req, { error: "provider_initiate_failed", provider: providerRow.code }, 502);
  }
});
