// =====================================================================
//  FinTrack Pro — Edge Function : payment-webhook-fapshi
//  Réception officielle des webhooks Fapshi (https://docs.fapshi.com) :
//    1. Vérifie l'en-tête statique `x-wh-secret` en temps constant (fail-closed).
//    2. Localise la transaction enregistrée dans Supabase.
//    3. Revérifie TOUJOURS le statut autoritatif via GET /payment-status/{transId}
//       avant d'activer quoi que ce soit.
//    4. Finalise de façon atomique et idempotente (abonnement + vente + reçu
//       FT-YYYYMM-XXXX + commissions G1/G2/G3 + audit).
//  Déploiement : supabase functions deploy payment-webhook-fapshi --no-verify-jwt
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { fapshiAdapter } from "../_shared/payments/fapshi.ts";
import type { ProviderRow } from "../_shared/payments/types.ts";

function jsonResp(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResp({ error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
  const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  const webhookSecret = (Deno.env.get("FAPSHI_WEBHOOK_SECRET") || "").trim();
  if (!supabaseUrl || !serviceRoleKey || !webhookSecret) {
    return jsonResp({ error: "server_misconfigured" }, 500);
  }

  // 1. Authentification officielle Fapshi : en-tête `x-wh-secret` comparé en temps constant
  if (!fapshiAdapter.verifyWebhook(req)) {
    return jsonResp({ error: "invalid_webhook_secret" }, 401);
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResp({ error: "invalid_json" }, 400);
  }

  const transId = typeof payload.transId === "string" ? payload.transId.trim() : "";
  const externalId = typeof payload.externalId === "string" ? payload.externalId.trim() : "";
  if (!transId && !externalId) {
    return jsonResp({ error: "missing_transaction_reference" }, 400);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 2. Recherche de la transaction enregistrée lors de l'initiation
  let tx: Record<string, unknown> | null = null;
  if (transId) {
    const { data } = await admin
      .from("fintrack_payment_transactions")
      .select("*")
      .eq("provider", "fapshi")
      .eq("provider_trans_id", transId)
      .maybeSingle();
    tx = (data as Record<string, unknown>) || null;
  }
  if (!tx && externalId) {
    const { data } = await admin
      .from("fintrack_payment_transactions")
      .select("*")
      .eq("provider", "fapshi")
      .eq("external_id", externalId)
      .maybeSingle();
    tx = (data as Record<string, unknown>) || null;
  }

  if (!tx) {
    return jsonResp({ ignored: true, reason: "transaction_not_found" }, 200);
  }

  if (tx.status === "successful") {
    return jsonResp({ status: "duplicate", external_id: tx.external_id }, 200);
  }

  const txTransId = String(tx.provider_trans_id || transId || "").trim();
  const txExternalId = String(tx.external_id || "");
  if (!txTransId) {
    return jsonResp({ ignored: true, reason: "missing_provider_trans_id" }, 200);
  }

  const { data: providerRow } = await admin
    .from("fintrack_payment_providers")
    .select("code, display_name, countries, currency, is_enabled, is_default, integration_mode, config")
    .eq("code", "fapshi")
    .maybeSingle();

  if (!providerRow) {
    return jsonResp({ error: "provider_missing" }, 500);
  }

  // 3. Double vérification serveur autoritative auprès de Fapshi
  let verified;
  try {
    verified = await fapshiAdapter.verifyTransaction(txTransId, providerRow as ProviderRow);
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 200) : "verify_failed";
    await admin.rpc("fintrack_update_payment_transaction_status", {
      p_external_id: txExternalId,
      p_status: "pending",
      p_error_message: msg,
    });
    return jsonResp({ error: "upstream_verification_failed" }, 502);
  }

  if (verified.externalId && verified.externalId !== txExternalId) {
    await admin.rpc("fintrack_update_payment_transaction_status", {
      p_external_id: txExternalId,
      p_status: "failed",
      p_error_message: "external_id_mismatch",
      p_raw_payload: verified.raw,
    });
    return jsonResp({ ignored: true, reason: "reference_mismatch" }, 200);
  }

  // 4. Si confirmé SUCCESSFUL + montant exact + devise exacte -> finalisation atomique
  if (verified.status === "successful") {
    if (verified.amount !== Number(tx.amount) || verified.currency !== String(tx.currency)) {
      await admin.rpc("fintrack_update_payment_transaction_status", {
        p_external_id: txExternalId,
        p_status: "failed",
        p_error_message: "amount_or_currency_mismatch",
        p_raw_payload: verified.raw,
      });
      return jsonResp({ ignored: true, reason: "amount_mismatch" }, 200);
    }

    const { data: fin, error: finErr } = await admin.rpc("fintrack_finalize_payment_transaction", {
      p_external_id: txExternalId,
      p_provider: "fapshi",
      p_provider_trans_id: verified.providerTransId || txTransId,
      p_amount: verified.amount,
      p_currency: verified.currency,
      p_provider_medium: verified.providerMedium,
      p_financial_trans_id: verified.financialTransId,
      p_provider_revenue: verified.providerRevenue,
      p_paid_at: verified.paidAt || new Date().toISOString(),
      p_raw_payload: verified.raw,
    });

    if (finErr) {
      return jsonResp({ error: "finalize_failed" }, 500);
    }

    return jsonResp(fin || { status: "granted" }, 200);
  }

  // Statut non final / échoué / expiré
  await admin.rpc("fintrack_update_payment_transaction_status", {
    p_external_id: txExternalId,
    p_status: verified.status,
    p_provider_trans_id: verified.providerTransId,
    p_provider_medium: verified.providerMedium,
    p_financial_trans_id: verified.financialTransId,
    p_provider_revenue: verified.providerRevenue,
    p_raw_payload: verified.raw,
  });

  return jsonResp({ status: verified.status, external_id: txExternalId }, 200);
});
