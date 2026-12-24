// Edge Function Supabase : web-push-send
// Envoie des notifications Web Push chiffrées aux appareils enregistrés de l'utilisateur
// (y compris lorsque FinTrack est fermée sur Android Chrome/Edge et iOS 16.4+ PWA installée).
//
// Variables d'environnement requises (Supabase Secrets) :
//   SUPABASE_URL
//   SUPABASE_ANON_KEY
//   SUPABASE_SERVICE_ROLE_KEY
//   VAPID_PUBLIC_KEY
//   VAPID_PRIVATE_KEY
//   VAPID_SUBJECT          (ex: mailto:contact@votre-domaine.com)
//   PUSH_DISPATCH_SECRET   (optionnel : secret interne pour un cron serveur)
//
// Authentification :
//   - Appel utilisateur (Bearer JWT) : autorisé UNIQUEMENT à envoyer un Push vers SON propre compte.
//   - Appel interne serveur (header x-push-secret) : autorisé à cibler un userId précis (rappels auto).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-push-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" }
  });
}

function constantTimeEq(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const vapidPublic = (Deno.env.get("VAPID_PUBLIC_KEY") || "").trim();
  const vapidPrivate = (Deno.env.get("VAPID_PRIVATE_KEY") || "").trim();
  const vapidSubject = (Deno.env.get("VAPID_SUBJECT") || "mailto:support@fintrack.app").trim();
  const dispatchSecret = (Deno.env.get("PUSH_DISPATCH_SECRET") || "").trim();

  if (!supabaseUrl || !serviceKey || !vapidPublic || !vapidPrivate) {
    return jsonResponse({ error: "web_push_not_configured" }, 503);
  }

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  // Vérification de l'appelant (soit secret interne serveur, soit JWT utilisateur strictement limité à lui-même)
  const providedSecret = (req.headers.get("x-push-secret") || "").trim();
  const isInternal = dispatchSecret.length >= 16 && constantTimeEq(providedSecret, dispatchSecret);
  let targetUserId = "";

  if (isInternal) {
    targetUserId = String(body.userId || "").trim();
    if (!targetUserId) return jsonResponse({ error: "missing_user_id" }, 400);
  } else {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ") || !anonKey) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user?.id) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    targetUserId = userData.user.id;
  }

  const eventId = String(body.eventId || ("push-" + Date.now())).slice(0, 180);
  const categoryRaw = String(body.category || "ordinary");
  const category = ["ordinary", "reminder", "important"].includes(categoryRaw) ? categoryRaw : "ordinary";
  const action = String(body.action || "home").slice(0, 40);
  const rawTitle = String(body.title || "FinTrack Pro").slice(0, 120);
  const rawBody = String(body.body || "Nouvelle notification FinTrack Pro.").slice(0, 300);
  const lang = body.lang === "en" ? "en" : "fr";

  const admin = createClient(supabaseUrl, serviceKey);

  // Déduplication idempotente (hors test explicite)
  if (!body.isTest) {
    const { error: logErr } = await admin
      .from("fintrack_push_log")
      .insert({ user_id: targetUserId, event_id: eventId, category });
    if (logErr) {
      if (logErr.code === "23505") {
        return jsonResponse({ ok: true, skipped: "duplicate", sent: 0 });
      }
      console.error("push log error", logErr);
    }
  }

  const { data: subs, error: subErr } = await admin
    .from("fintrack_push_subscriptions")
    .select("id, endpoint, p256dh, auth, hide_details")
    .eq("user_id", targetUserId)
    .eq("enabled", true);

  if (subErr) {
    console.error("push subs error", subErr);
    return jsonResponse({ error: "db_error" }, 500);
  }
  if (!subs || subs.length === 0) {
    return jsonResponse({ ok: true, sent: 0, reason: "no_subscriptions" });
  }

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);

  let sent = 0;
  let removed = 0;
  const expiredIds: string[] = [];

  for (const sub of subs) {
    const masked = !!sub.hide_details;
    const payload = JSON.stringify({
      eventId,
      type: category,
      category,
      action,
      title: masked ? "FinTrack Pro" : rawTitle,
      body: masked
        ? (category === "reminder"
            ? (lang === "en" ? "New scheduled reminder." : "Nouveau rappel programmé.")
            : (category === "important"
                ? (lang === "en" ? "Important alert — unlock FinTrack Pro to view." : "Alerte importante — déverrouillez FinTrack Pro pour consulter.")
                : (lang === "en" ? "New notification." : "Nouvelle notification.")))
        : rawBody,
      silent: body.silent === true,
      vibrate: category === "important" ? [240, 100, 240, 100, 240] : (category === "reminder" ? [180, 90, 180] : [120])
    });

    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        { TTL: 86400 }
      );
      sent++;
    } catch (err: unknown) {
      const statusCode = Number((err as { statusCode?: number })?.statusCode || 0);
      if (statusCode === 404 || statusCode === 410) {
        expiredIds.push(sub.id);
      } else {
        console.error("webpush send error", statusCode);
      }
    }
  }

  if (expiredIds.length > 0) {
    await admin.from("fintrack_push_subscriptions").delete().in("id", expiredIds);
    removed = expiredIds.length;
  }

  return jsonResponse({ ok: true, sent, removed, total: subs.length });
});
