// Edge Function Supabase : jeton signé des droits d'écriture (essai / abonnement).
// Empêche la falsification du cache local et l'étalement de l'essai hors ligne.
// Variables d'environnement requises (Supabase Secrets) :
//   SUPABASE_URL
//   SUPABASE_ANON_KEY
//   ENTITLEMENT_SIGNING_SECRET  (chaîne aléatoire longue, >= 32 caractères)
//
// Déploiement :
//   supabase functions deploy entitlement-token --no-verify-jwt=false

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signPayload(payloadB64: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)));
  return toBase64Url(sig);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const signingSecret = Deno.env.get("ENTITLEMENT_SIGNING_SECRET");
  if (!supabaseUrl || !supabaseAnonKey || !signingSecret) {
    return new Response(JSON.stringify({ error: "missing_server_config" }), {
      status: 500,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
    });
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "not_authenticated" }), {
      status: 401,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
    });
  }

  const client = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } }
  });

  const { data: userData, error: userErr } = await client.auth.getUser();
  if (userErr || !userData?.user) {
    return new Response(JSON.stringify({ error: "not_authenticated" }), {
      status: 401,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
    });
  }

  const { data: entitlement, error: rpcErr } = await client.rpc("fintrack_entitlement");
  if (rpcErr || !entitlement) {
    return new Response(JSON.stringify({ error: "entitlement_lookup_failed", detail: rpcErr?.message }), {
      status: 500,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
    });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const claims = {
    sub: userData.user.id,
    state: entitlement.state,
    plan: entitlement.plan ?? null,
    canWrite: entitlement.can_write === true,
    expiresAt: entitlement.expires_at ?? null,
    iat: nowSec,
    // Le jeton hors ligne est valide 24 h max (ou moins si l'abonnement expire avant).
    exp: Math.min(
      nowSec + 86400,
      entitlement.expires_at ? Math.floor(new Date(entitlement.expires_at).getTime() / 1000) : nowSec + 3600
    )
  };

  const payloadB64 = toBase64Url(JSON.stringify(claims));
  const signature = await signPayload(payloadB64, signingSecret);

  return new Response(JSON.stringify({
    entitlement,
    token: `${payloadB64}.${signature}`
  }), {
    status: 200,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
  });
});
