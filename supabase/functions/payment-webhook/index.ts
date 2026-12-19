// Edge Function Supabase : webhook de paiement idempotent (générique / multi-prestataires).
// Variables d'environnement requises (Supabase Secrets) :
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY
//   PAYMENT_WEBHOOK_SECRET
//
// Tarifs officiels FinTrack (FCFA) :
//   monthly    :  2 500 FCFA ->  30 jours
//   quarterly  :  6 500 FCFA ->  90 jours
//   semiannual : 12 000 FCFA -> 180 jours
//   annual     : 22 000 FCFA -> 365 jours
//
// Déploiement :
//   supabase functions deploy payment-webhook --no-verify-jwt

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const PLANS: Record<string, { amountXaf: number; days: number }> = {
  monthly: { amountXaf: 2500, days: 30 },
  quarterly: { amountXaf: 6500, days: 90 },
  semiannual: { amountXaf: 12000, days: 180 },
  annual: { amountXaf: 22000, days: 365 }
};

async function hmacHex(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405 });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const webhookSecret = Deno.env.get("PAYMENT_WEBHOOK_SECRET");
  if (!supabaseUrl || !serviceRoleKey || !webhookSecret) {
    return new Response(JSON.stringify({ error: "missing_server_config" }), { status: 500 });
  }

  const rawBody = await req.text();
  const signature = req.headers.get("x-fintrack-signature") ?? "";
  const expected = await hmacHex(rawBody, webhookSecret);
  if (!signature || !safeEqual(signature.toLowerCase(), expected.toLowerCase())) {
    return new Response(JSON.stringify({ error: "invalid_signature" }), { status: 401 });
  }

  let body: { event_id?: string; provider?: string; user_id?: string; plan?: string; amount_xaf?: number; status?: string };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400 });
  }

  if (body.status !== "paid" && body.status !== "succeeded") {
    return new Response(JSON.stringify({ ignored: true, reason: "status_not_paid" }), { status: 200 });
  }

  const plan = body.plan && PLANS[body.plan];
  if (!body.event_id || !body.user_id || !body.provider || !plan) {
    return new Response(JSON.stringify({ error: "missing_or_invalid_fields" }), { status: 400 });
  }

  if (Number(body.amount_xaf) !== plan.amountXaf) {
    return new Response(JSON.stringify({ error: "amount_mismatch" }), { status: 400 });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey);
  const { data, error } = await admin.rpc("fintrack_grant_paid_plan", {
    p_user_id: body.user_id,
    p_plan: body.plan,
    p_days: plan.days,
    p_event_id: body.event_id,
    p_provider: body.provider,
    p_amount_xaf: plan.amountXaf,
    p_raw: body
  });

  if (error) {
    return new Response(JSON.stringify({ error: "grant_failed", detail: error.message }), { status: 500 });
  }

  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
});
