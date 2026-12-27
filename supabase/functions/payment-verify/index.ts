// =====================================================================
//  FinTrack Pro — Edge Function : payment-verify
//  Vérifie côté serveur l'état réel d'une transaction auprès du prestataire
//  (ex. Fapshi GET /payment-status/{transId}) et finalise de façon idempotente.
//  Respecte la limite officielle Fapshi (6 req/min par transId) via anti-rafale 12 s.
//  Ne fait JAMAIS confiance au navigateur pour activer un abonnement.
//  Déploiement : supabase functions deploy payment-verify --no-verify-jwt=false
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { getAdapter } from "../_shared/payments/registry.ts";
import { buildCorsHeaders, type ProviderRow } from "../_shared/payments/types.ts";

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
  const lastCheckMs = tx.last_checked_at ? Date.parse(tx.last_checked_at) : 0;
  if (lastCheckMs > 0 && Date.now() - lastCheckMs < MIN_POLL_INTERVAL_MS && body.force !== true) {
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
