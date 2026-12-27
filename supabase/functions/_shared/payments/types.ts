export type PlanCode = "monthly" | "quarterly" | "semiannual" | "annual";

export type ProviderCode = "fapshi" | "jeko" | string;

export type PaymentStatus =
  | "initiated"
  | "pending"
  | "successful"
  | "failed"
  | "expired"
  | "cancelled";

export type IntegrationMode = "api" | "link";

export interface PlanDefinition {
  code: PlanCode;
  labelFr: string;
  amount: number;
  days: number;
}

export interface ProviderRow {
  code: string;
  display_name: string;
  countries: string[];
  currency: "XAF" | "XOF";
  is_enabled: boolean;
  is_default: boolean;
  integration_mode: IntegrationMode;
  config: Record<string, unknown> | null;
}

export interface InitiateRequest {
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

export interface InitiateResult {
  checkoutUrl: string;
  providerTransId: string | null;
  integrationMode: IntegrationMode;
  status: "initiated" | "pending";
  raw: Record<string, unknown>;
  warning?: string;
}

export interface VerifyResult {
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

export interface PaymentProviderAdapter {
  code: string;
  isConfigured(): boolean;
  initiate(req: InitiateRequest): Promise<InitiateResult>;
  verifyTransaction(providerTransId: string, providerRow: ProviderRow): Promise<VerifyResult>;
  verifyWebhook(req: Request): boolean;
}

export function constantTimeEqual(a: string, b: string): boolean {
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

export function sanitizeProviderPayload(input: unknown): Record<string, unknown> {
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

export function resolveAllowedOrigin(req: Request): string {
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

export function buildCorsHeaders(req: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": resolveAllowedOrigin(req),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

export function getPublicAppBaseUrl(): string {
  const raw = (Deno.env.get("APP_PUBLIC_URL") || "https://fintrackpro.app").trim().replace(/\/+$/, "");
  if (/^https:\/\//i.test(raw) || /^http:\/\/localhost(:\d+)?$/i.test(raw)) {
    return raw;
  }
  return "https://fintrackpro.app";
}
