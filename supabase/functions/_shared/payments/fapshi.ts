import {
  constantTimeEqual,
  sanitizeProviderPayload,
  type InitiateRequest,
  type InitiateResult,
  type PaymentProviderAdapter,
  type PaymentStatus,
  type ProviderRow,
  type VerifyResult,
} from "./types.ts";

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

export const fapshiAdapter: PaymentProviderAdapter = {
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
