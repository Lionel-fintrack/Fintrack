// Edge Function Supabase : web-push-config
// Renvoie UNIQUEMENT la clé publique VAPID (jamais la clé privée).
// Variable d'environnement (Supabase Secrets) :
//   VAPID_PUBLIC_KEY

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};

Deno.serve((req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  const publicKey = (Deno.env.get("VAPID_PUBLIC_KEY") || "").trim();
  const body = {
    configured: publicKey.length > 20,
    publicKey: publicKey.length > 20 ? publicKey : null
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=300"
    }
  });
});
