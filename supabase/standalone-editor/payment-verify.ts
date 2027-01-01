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

// --- registry ---
const ADAPTERS: Record<string, PaymentProviderAdapter> = {
  fapshi: fapshiAdapter,
  jeko: jekoAdapter,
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
  }

  // Repli vers le prestataire par défaut actif (ex. Fapshi pour anciens comptes sans country_code)
  return enabled.find((p) => p.is_default === true) || null;
}

// --- handler ---
// =====================================================================
//  FinTrack Pro — Edge Function : payment-verify
//  Vérifie côté serveur l'état réel d'une transaction auprès du prestataire
//  (ex. Fapshi GET /payment-status/{transId}) et finalise de façon idempotente.
//  Respecte la limite officielle Fapshi (6 req/min par transId) via anti-rafale 12 s.
//  Ne fait JAMAIS confiance au navigateur pour activer un abonnement.
//  Déploiement : supabase functions deploy payment-verify --no-verify-jwt=false
// =====================================================================

const MIN_POLL_INTERVAL_MS = 12_000;

function jsonResp(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...buildCorsHeaders(req), "Content-Type": "application/json" },
  });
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

  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) {
    return jsonResp(req, { error: "not_authenticated" }, 401);
  }
  const callerId = userData.user.id;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResp(req, { error: "invalid_json" }, 400);
  }

  const externalId = String(body.external_id || "").trim();
  if (!externalId || !/^[a-zA-Z0-9_-]{6,100}$/.test(externalId)) {
    return jsonResp(req, { error: "invalid_external_id" }, 400);
  }

  const { data: tx, error: txErr } = await admin
    .from("fintrack_payment_transactions")
    .select("*")
    .eq("external_id", externalId)
    .maybeSingle();

  if (txErr || !tx) {
    return jsonResp(req, { error: "transaction_not_found" }, 404);
  }

  // Contrôle d'autorisation : propriétaire de la transaction ou manager actif
  if (tx.user_id !== callerId) {
    const { data: adm } = await admin
      .from("fintrack_admins")
      .select("role, is_active")
      .eq("user_id", callerId)
      .maybeSingle();
    if (!adm?.is_active || !["owner", "admin"].includes(adm.role)) {
      return jsonResp(req, { error: "forbidden" }, 403);
    }
  }

  // Déjà confirmée en base
  if (tx.status === "successful") {
    return jsonResp(req, {
      status: "successful",
      external_id: tx.external_id,
      provider: tx.provider,
      plan: tx.plan,
      amount: tx.amount,
      currency: tx.currency,
      receipt_number: tx.receipt_number,
      paid_at: tx.paid_at,
    });
  }

  // Mode lien statique : ne jamais auto-confirmer
  if (tx.integration_mode === "link" || !tx.provider_trans_id) {
    return jsonResp(req, {
      status: "pending",
      external_id: tx.external_id,
      provider: tx.provider,
      plan: tx.plan,
      amount: tx.amount,
      currency: tx.currency,
      manual_verification_required: true,
    });
  }

  // Anti-rafale (respecte la limite officielle 6 req/min de Fapshi)
  let canBypassCooldown = false;
  if (body.force === true && tx.user_id !== callerId) {
    canBypassCooldown = true;
  } else if (body.force === true) {
    const { data: admForce } = await admin
      .from("fintrack_admins")
      .select("role, is_active")
      .eq("user_id", callerId)
      .maybeSingle();
    canBypassCooldown = Boolean(admForce?.is_active && ["owner", "admin"].includes(admForce.role));
  }

  const lastCheckMs = tx.last_checked_at ? Date.parse(tx.last_checked_at) : 0;
  if (lastCheckMs > 0 && Date.now() - lastCheckMs < MIN_POLL_INTERVAL_MS && !canBypassCooldown) {
    return jsonResp(req, {
      status: tx.status,
      external_id: tx.external_id,
      provider: tx.provider,
      plan: tx.plan,
      amount: tx.amount,
      currency: tx.currency,
      rate_limited: true,
    });
  }

  const { data: providerRow } = await admin
    .from("fintrack_payment_providers")
    .select("code, display_name, countries, currency, is_enabled, is_default, integration_mode, config")
    .eq("code", tx.provider)
    .maybeSingle();

  const adapter = getAdapter(tx.provider);
  if (!providerRow || !adapter) {
    return jsonResp(req, { error: "adapter_unavailable" }, 503);
  }

  try {
    const check = await adapter.verifyTransaction(tx.provider_trans_id, providerRow as ProviderRow);

    if (check.externalId && check.externalId !== tx.external_id) {
      await admin.rpc("fintrack_update_payment_transaction_status", {
        p_external_id: tx.external_id,
        p_status: "failed",
        p_error_message: "external_id_mismatch",
        p_raw_payload: check.raw,
      });
      return jsonResp(req, { status: "failed", error: "reference_mismatch", external_id: tx.external_id }, 409);
    }

    if (check.status === "successful") {
      if (check.amount !== tx.amount || check.currency !== tx.currency) {
        await admin.rpc("fintrack_update_payment_transaction_status", {
          p_external_id: tx.external_id,
          p_status: "failed",
          p_error_message: "amount_or_currency_mismatch",
          p_raw_payload: check.raw,
        });
        return jsonResp(req, { status: "failed", error: "amount_mismatch", external_id: tx.external_id }, 409);
      }

      const { data: fin, error: finErr } = await admin.rpc("fintrack_finalize_payment_transaction", {
        p_external_id: tx.external_id,
        p_provider: tx.provider,
        p_provider_trans_id: check.providerTransId || tx.provider_trans_id,
        p_amount: check.amount,
        p_currency: check.currency,
        p_provider_medium: check.providerMedium,
        p_financial_trans_id: check.financialTransId,
        p_provider_revenue: check.providerRevenue,
        p_paid_at: check.paidAt || new Date().toISOString(),
        p_raw_payload: check.raw,
      });

      if (finErr) {
        return jsonResp(req, { error: "finalize_failed" }, 500);
      }

      return jsonResp(req, {
        status: "successful",
        external_id: tx.external_id,
        provider: tx.provider,
        plan: tx.plan,
        amount: tx.amount,
        currency: tx.currency,
        receipt_number: fin?.receipt_number || null,
        expires_at: fin?.expires_at || null,
        duplicate: fin?.status === "duplicate",
      });
    }

    await admin.rpc("fintrack_update_payment_transaction_status", {
      p_external_id: tx.external_id,
      p_status: check.status,
      p_provider_trans_id: check.providerTransId,
      p_provider_medium: check.providerMedium,
      p_financial_trans_id: check.financialTransId,
      p_provider_revenue: check.providerRevenue,
      p_raw_payload: check.raw,
    });

    return jsonResp(req, {
      status: check.status,
      external_id: tx.external_id,
      provider: tx.provider,
      plan: tx.plan,
      amount: tx.amount,
      currency: tx.currency,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 200) : "verify_error";
    await admin.rpc("fintrack_update_payment_transaction_status", {
      p_external_id: tx.external_id,
      p_status: tx.status === "initiated" ? "pending" : tx.status,
      p_error_message: msg,
    });
    return jsonResp(req, { error: "provider_verify_failed", status: tx.status, external_id: tx.external_id }, 502);
  }
});
