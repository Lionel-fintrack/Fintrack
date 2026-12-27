// Edge Function Supabase : web-push-send
// Envoie des notifications Web Push chiffrées aux appareils enregistrés des utilisateurs
// (y compris lorsque FinTrack Pro est fermée sur Android Chrome/Edge et iOS 16.4+ PWA installée).
//
// Variables d'environnement requises (Supabase Secrets) :
//   SUPABASE_URL
//   SUPABASE_ANON_KEY
//   SUPABASE_SERVICE_ROLE_KEY
//   VAPID_PUBLIC_KEY
//   VAPID_PRIVATE_KEY
//   VAPID_SUBJECT          (ex: mailto:lionelngidjo@gmail.com)
//   PUSH_DISPATCH_SECRET   (optionnel : secret interne pour un cron serveur)
//
// Authentification (3 modes strictement contrôlés côté serveur) :
//   1. Secret interne serveur (header x-push-secret) : cible userId ou userIds.
//   2. Admin FinTrack Pro vérifié (public.fintrack_admins + 2FA aal2 si inscrit) :
//      - owner/admin/support : peut cibler userId ou userIds (ex: réponse assistance).
//      - owner/admin uniquement : peut cibler une audience ('all', 'trial', 'active', 'expired', 'followup').
//   3. Utilisateur chauffeur (Bearer JWT) : strictement limité à SON propre user_id.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-push-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const VALID_AUDIENCES = new Set(["all", "trial", "active", "expired", "followup"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function getJwtAal(token: string): string {
  try {
    const part = token.split(".")[1];
    if (!part) return "aal1";
    const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded));
    return String(payload?.aal || "aal1");
  } catch {
    return "aal1";
  }
}

function uniqueUuids(input: unknown): string[] {
  const arr = Array.isArray(input) ? input : (typeof input === "string" ? [input] : []);
  const out = new Set<string>();
  for (const item of arr) {
    const s = String(item || "").trim();
    if (UUID_RE.test(s)) out.add(s);
    if (out.size >= 500) break;
  }
  return [...out];
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const vapidPublic = (Deno.env.get("VAPID_PUBLIC_KEY") || "").trim();
  const vapidPrivate = (Deno.env.get("VAPID_PRIVATE_KEY") || "").trim();
  const vapidSubject = (Deno.env.get("VAPID_SUBJECT") || "mailto:support@fintrackpro.app").trim();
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

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  // Vérification de l'appelant
  const providedSecret = (req.headers.get("x-push-secret") || "").trim();
  const isInternal = dispatchSecret.length >= 16 && constantTimeEq(providedSecret, dispatchSecret);

  const requestedUserIds = uniqueUuids([
    ...(Array.isArray(body.userIds) ? body.userIds : []),
    ...(body.userId ? [body.userId] : [])
  ]);
  const requestedAudience = typeof body.audience === "string" ? body.audience.trim().toLowerCase() : "";
  const wantsRemoteTarget = requestedUserIds.length > 0 || (requestedAudience && requestedAudience !== "self");

  let targetUserIds: string[] = [];

  if (isInternal) {
    if (requestedUserIds.length > 0) {
      targetUserIds = requestedUserIds;
    } else if (VALID_AUDIENCES.has(requestedAudience)) {
      targetUserIds = await resolveAudienceUserIds(admin, requestedAudience);
    } else {
      return jsonResponse({ error: "missing_user_id" }, 400);
    }
  } else {
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token || !anonKey) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: "Bearer " + token } }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user?.id) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const callerId = userData.user.id;

    // Si l'appelant cible d'autres comptes ou une audience, exiger un rôle admin réel + aal2 si inscrit
    const targetsOnlySelf = requestedUserIds.length === 1 && requestedUserIds[0] === callerId && !requestedAudience;
    if (wantsRemoteTarget && !targetsOnlySelf) {
      const { data: adminRow, error: adminErr } = await admin
        .from("fintrack_admins")
        .select("role, is_active")
        .eq("user_id", callerId)
        .maybeSingle();

      if (adminErr || !adminRow?.is_active || !["owner", "admin", "support"].includes(adminRow.role)) {
        return jsonResponse({ error: "admin_access_denied" }, 403);
      }

      const { data: mfaEnrolled } = await admin.rpc("fintrack_has_mfa_enrolled", { p_user_id: callerId });
      if (mfaEnrolled === true && getJwtAal(token) !== "aal2") {
        return jsonResponse({ error: "mfa_aal2_required" }, 403);
      }

      if (VALID_AUDIENCES.has(requestedAudience)) {
        if (!["owner", "admin"].includes(adminRow.role)) {
          return jsonResponse({ error: "manager_required_for_broadcast" }, 403);
        }
        targetUserIds = await resolveAudienceUserIds(admin, requestedAudience);
      } else if (requestedUserIds.length > 0) {
        targetUserIds = requestedUserIds;
      } else {
        return jsonResponse({ error: "missing_recipients" }, 400);
      }
    } else {
      // Appel chauffeur : strictement limité à son propre compte
      targetUserIds = [callerId];
    }
  }

  if (targetUserIds.length === 0) {
    return jsonResponse({ ok: true, sent: 0, recipients: 0, reason: "no_recipients" });
  }

  const eventId = String(body.eventId || ("push-" + Date.now())).slice(0, 180);
  const categoryRaw = String(body.category || "ordinary");
  const category = ["ordinary", "reminder", "important"].includes(categoryRaw) ? categoryRaw : "ordinary";
  const action = String(body.action || "home").slice(0, 40);
  const rawTitle = String(body.title || "FinTrack Pro").slice(0, 120);
  const rawBody = String(body.body || "Nouvelle notification FinTrack Pro.").slice(0, 300);
  const lang = body.lang === "en" ? "en" : "fr";

  // Déduplication par destinataire (hors test explicite)
  let eligibleUserIds = targetUserIds;
  if (!body.isTest) {
    const filtered: string[] = [];
    for (const uid of targetUserIds) {
      const { error: logErr } = await admin
        .from("fintrack_push_log")
        .insert({ user_id: uid, event_id: eventId, category });
      if (!logErr) {
        filtered.push(uid);
      } else if (logErr.code === "23505") {
        // déjà envoyé pour cet utilisateur & cet eventId
      } else {
        console.error("push log error", logErr.code || logErr.message);
        filtered.push(uid);
      }
    }
    eligibleUserIds = filtered;
  }

  if (eligibleUserIds.length === 0) {
    return jsonResponse({ ok: true, skipped: "duplicate", sent: 0, recipients: targetUserIds.length });
  }

  const { data: subs, error: subErr } = await admin
    .from("fintrack_push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth, hide_details")
    .in("user_id", eligibleUserIds)
    .eq("enabled", true);

  if (subErr) {
    console.error("push subs error", subErr.code || subErr.message);
    return jsonResponse({ error: "db_error" }, 500);
  }
  if (!subs || subs.length === 0) {
    return jsonResponse({ ok: true, sent: 0, recipients: eligibleUserIds.length, reason: "no_subscriptions" });
  }

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);

  const vibePattern = category === "important"
    ? [240, 100, 240, 100, 240]
    : (category === "reminder" ? [180, 90, 180] : [120]);

  let sent = 0;
  let failed = 0;
  const expiredIds: string[] = [];

  for (const sub of subs) {
    const masked = !!sub.hide_details;
    const payload = JSON.stringify({
      eventId,
      type: action === "support" ? "support" : category,
      category,
      action,
      title: masked ? "FinTrack Pro" : rawTitle,
      body: masked
        ? (action === "support"
            ? (lang === "en" ? "New message from support — open FinTrack Pro to read." : "Nouveau message de l’assistance — ouvrez FinTrack Pro pour lire.")
            : (category === "reminder"
                ? (lang === "en" ? "New scheduled reminder." : "Nouveau rappel programmé.")
                : (category === "important"
                    ? (lang === "en" ? "Important alert — unlock FinTrack Pro to view." : "Alerte importante — déverrouillez FinTrack Pro pour consulter.")
                    : (lang === "en" ? "New notification." : "Nouvelle notification."))))
        : rawBody,
      silent: body.silent === true,
      vibrate: body.vibrate === false ? false : vibePattern
    });

    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        { TTL: 86400 }
      );
      sent++;
    } catch (err: unknown) {
      failed++;
      const statusCode = Number((err as { statusCode?: number })?.statusCode || 0);
      if (statusCode === 404 || statusCode === 410) {
        expiredIds.push(sub.id);
      } else {
        console.error("webpush send error", statusCode);
      }
    }
  }

  let removed = 0;
  if (expiredIds.length > 0) {
    await admin.from("fintrack_push_subscriptions").delete().in("id", expiredIds);
    removed = expiredIds.length;
  }

  return jsonResponse({ ok: true, sent, failed, removed, recipients: eligibleUserIds.length, totalDevices: subs.length });
});

async function resolveAudienceUserIds(
  // deno-lint-ignore no-explicit-any
  admin: any,
  audience: string
): Promise<string[]> {
  // On limite aux utilisateurs disposant d'au moins un appareil push actif (plus rapide et ciblé)
  const { data: pushRows, error: pErr } = await admin
    .from("fintrack_push_subscriptions")
    .select("user_id")
    .eq("enabled", true);
  if (pErr || !pushRows?.length) return [];

  const candidateIds = [...new Set<string>(pushRows.map((r: { user_id: string }) => String(r.user_id)))];
  if (audience === "all") return candidateIds;

  const now = Date.now();
  if (audience === "followup") {
    const { data: flagRows } = await admin
      .from("fintrack_user_flags")
      .select("user_id, crm_status")
      .in("user_id", candidateIds)
      .eq("crm_status", "followup");
    return (flagRows || []).map((r: { user_id: string }) => String(r.user_id));
  }

  const { data: subRows } = await admin
    .from("fintrack_subscriptions")
    .select("user_id, status, expires_at")
    .in("user_id", candidateIds);

  const out: string[] = [];
  for (const row of subRows || []) {
    const exp = row.expires_at ? new Date(row.expires_at).getTime() : null;
    const active = row.status === "active" && (!exp || exp > now);
    const trial = row.status === "trial" && !!exp && exp > now;
    const expired = (row.status === "active" || row.status === "trial") && !!exp && exp <= now;
    if (
      (audience === "active" && active) ||
      (audience === "trial" && trial) ||
      (audience === "expired" && expired)
    ) {
      out.push(String(row.user_id));
    }
  }
  return out;
}
