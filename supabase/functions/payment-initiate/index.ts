// =====================================================================
//  FinTrack Pro — Edge Function : payment-initiate
//  Initialise un paiement d'abonnement multi-prestataires (Fapshi Live
//  par défaut pour le Cameroun, prêt pour Jèko Côte d'Ivoire).
//  AUCUN MFA/TOTP imposé aux chauffeurs ordinaires.
//  Déploiement : supabase functions deploy payment-initiate --no-verify-jwt=false
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { generateExternalId, getPlan } from "../_shared/payments/plans.ts";
import { getAdapter, selectProviderForCountry } from "../_shared/payments/registry.ts";
import {
  buildCorsHeaders,
  getPublicAppBaseUrl,
  type ProviderRow,
} from "../_shared/payments/types.ts";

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

  // 3. Détermination du pays (métadonnées profil prioritaires)
  const metaCountry = normalizeCountryCode(user.user_metadata?.country_code);
  const clientCountry = normalizeCountryCode(body.country_code);
  const countryCode = metaCountry || clientCountry || null;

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
