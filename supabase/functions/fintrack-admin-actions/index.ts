// =====================================================================
//  FinTrack Pro — Edge Function sécurisée (opérations service_role)
//  Déploiement : supabase functions deploy fintrack-admin-actions
// =====================================================================
//  Actions autorisées :
//   1. delete_user         (owner uniquement + 2FA aal2 + double confirmation e-mail)
//      -> anonymise les ventes/commissions existantes pour préserver la compta,
//         journalise la suppression, puis supprime le compte dans Auth.
//   2. send_password_reset (owner ou admin + 2FA aal2)
//      -> envoie un lien de réinitialisation de mot de passe et journalise l'action.
//
//  La clé SUPABASE_SERVICE_ROLE_KEY reste STRICTEMENT côté serveur (env Deno).
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: "server_misconfigured" }, 500);
  }

  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    return json({ error: "missing_bearer_token" }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Authentifie l'appelant côté serveur
  const { data: userData, error: userErr } = await adminClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return json({ error: "invalid_token" }, 401);
  }
  const callerId = userData.user.id;

  // 2. Vérifie le rôle réel dans public.fintrack_admins (jamais par e-mail !)
  const { data: adminRow, error: adminErr } = await adminClient
    .from("fintrack_admins")
    .select("role, is_active")
    .eq("user_id", callerId)
    .maybeSingle();

  if (adminErr || !adminRow?.is_active || !["owner", "admin"].includes(adminRow.role)) {
    return json({ error: "admin_access_denied" }, 403);
  }

  // 3. Si Google Authenticator (2FA) est inscrit sur le compte admin, exige aal2
  const { data: mfaOk } = await adminClient.rpc("fintrack_has_mfa_enrolled", { p_user_id: callerId });
  if (mfaOk === true && getJwtAal(token) !== "aal2") {
    return json({ error: "mfa_aal2_required" }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const action = String(body.action || "");

  // -------------------------------------------------------------------
  // ACTION 1 : Suppression définitive d'un compte (OWNER uniquement)
  // -------------------------------------------------------------------
  if (action === "delete_user") {
    if (adminRow.role !== "owner") {
      return json({ error: "owner_role_required" }, 403);
    }

    const targetUserId = String(body.target_user_id || "").trim();
    const confirmEmail = String(body.confirm_email || "").trim().toLowerCase();
    const reason = String(body.reason || "Suppression définitive demandée par le propriétaire").trim();

    if (!targetUserId || targetUserId === callerId) {
      return json({ error: "invalid_target_user" }, 400);
    }

    const { data: targetData, error: targetErr } = await adminClient.auth.admin.getUserById(targetUserId);
    if (targetErr || !targetData?.user) {
      return json({ error: "target_user_not_found" }, 404);
    }

    const targetEmail = String(targetData.user.email || "").trim().toLowerCase();
    if (!confirmEmail || confirmEmail !== targetEmail) {
      return json({ error: "confirm_email_mismatch" }, 400);
    }

    // Refuse la suppression d'un owner actif
    const { data: targetAdmin } = await adminClient
      .from("fintrack_admins")
      .select("role, is_active")
      .eq("user_id", targetUserId)
      .maybeSingle();

    if (targetAdmin?.is_active && targetAdmin.role === "owner") {
      return json({ error: "cannot_delete_active_owner" }, 409);
    }

    // Anonymise les écritures comptables avant suppression (conservation légale)
    const anonRef = `DELETED-${targetUserId.slice(0, 8)}`;
    await adminClient
      .from("fintrack_sales")
      .update({ anonymized_user_ref: anonRef })
      .eq("user_id", targetUserId);
    await adminClient
      .from("fintrack_commissions")
      .update({ anonymized_beneficiary_ref: anonRef })
      .eq("beneficiary_user_id", targetUserId);

    // Journal d'audit avant suppression définitive
    await adminClient.from("fintrack_admin_audit_log").insert({
      actor_id: callerId,
      actor_role: adminRow.role,
      action: "user_delete",
      target_type: "user",
      target_id: targetUserId,
      target_user_id: null,
      reason,
      meta: { anonymized_ref: anonRef },
    });

    const { error: delErr } = await adminClient.auth.admin.deleteUser(targetUserId);
    if (delErr) {
      return json({ error: "delete_failed", details: delErr.message }, 500);
    }

    return json({ ok: true, deleted_user_id: targetUserId, anonymized_ref: anonRef });
  }

  // -------------------------------------------------------------------
  // ACTION 2 : Envoyer un lien de réinitialisation de mot de passe
  // -------------------------------------------------------------------
  if (action === "send_password_reset") {
    const targetUserId = String(body.target_user_id || "").trim();
    const redirectTo = String(body.redirect_to || "https://fintrackpro.app/").trim();

    if (!targetUserId) {
      return json({ error: "invalid_target_user" }, 400);
    }

    const { data: targetData, error: targetErr } = await adminClient.auth.admin.getUserById(targetUserId);
    if (targetErr || !targetData?.user?.email) {
      return json({ error: "target_user_not_found" }, 404);
    }

    const { error: resetErr } = await adminClient.auth.resetPasswordForEmail(targetData.user.email, {
      redirectTo,
    });
    if (resetErr) {
      return json({ error: "reset_email_failed", details: resetErr.message }, 500);
    }

    await adminClient.from("fintrack_admin_audit_log").insert({
      actor_id: callerId,
      actor_role: adminRow.role,
      action: "password_reset_sent",
      target_type: "user",
      target_id: targetUserId,
      target_user_id: targetUserId,
      reason: "Envoi d’un lien de réinitialisation par l’administration",
      meta: {},
    });

    return json({ ok: true, target_user_id: targetUserId });
  }

  // -------------------------------------------------------------------
  // ACTION 3 : Provisionner ou lier un compte Partenaire
  //   - Nouveau partenaire : crée le compte Auth (email_confirm: true),
  //     mot de passe provisoire 000000, must_change_password = true.
  //   - Chauffeur existant : lie simplement le partenaire au compte Auth
  //     existant SANS toucher son mot de passe (sauf force_reset=true).
  // -------------------------------------------------------------------
  if (action === "provision_partner") {
    const partnerId = String(body.partner_id || "").trim();
    const forceReset = body.force_reset === true;
    const rawEmail = String(body.email || "").trim().toLowerCase();

    if (!partnerId) {
      return json({ error: "invalid_partner_id" }, 400);
    }

    const { data: partner, error: pErr } = await adminClient
      .from("fintrack_partners")
      .select("id, code, full_name, email, phone, country_code, user_id")
      .eq("id", partnerId)
      .maybeSingle();

    if (pErr || !partner) {
      return json({ error: "partner_not_found" }, 404);
    }

    const email = rawEmail || String(partner.email || "").trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: "valid_email_required" }, 400);
    }

    // Recherche d'un compte Auth existant avec cet e-mail
    let existingUser: { id: string; email?: string } | null = null;
    let page = 1;
    while (!existingUser && page <= 10) {
      const { data: listed, error: listErr } = await adminClient.auth.admin.listUsers({ page, perPage: 200 });
      if (listErr) break;
      const users = listed?.users || [];
      existingUser = users.find((u) => String(u.email || "").trim().toLowerCase() === email) || null;
      if (users.length < 200) break;
      page += 1;
    }

    const TEMP_PROVISIONAL_PWD = ["0", "0", "0", "0", "0", "0"].join("");

    if (existingUser) {
      // Vérifie que l'utilisateur n'est pas déjà rattaché à un autre partenaire
      const { data: conflict } = await adminClient
        .from("fintrack_partners")
        .select("id, code")
        .eq("user_id", existingUser.id)
        .neq("id", partnerId)
        .maybeSingle();
      if (conflict) {
        return json({ error: "user_already_linked_to_other_partner", code: conflict.code }, 409);
      }

      if (forceReset) {
        // Interdiction absolue de réinitialiser un compte owner/admin actif par ce flux
        const { data: isAdmTarget } = await adminClient
          .from("fintrack_admins")
          .select("role, is_active")
          .eq("user_id", existingUser.id)
          .maybeSingle();
        if (isAdmTarget?.is_active) {
          return json({ error: "cannot_reset_admin_password" }, 409);
        }

        const { error: updAuthErr } = await adminClient.auth.admin.updateUserById(existingUser.id, {
          password: TEMP_PROVISIONAL_PWD,
          email_confirm: true,
        });
        if (updAuthErr) {
          return json({ error: "password_reset_failed", details: updAuthErr.message }, 500);
        }
      }

      const { error: updPErr } = await adminClient
        .from("fintrack_partners")
        .update({
          user_id: existingUser.id,
          email,
          access_status: "active",
          must_change_password: forceReset ? true : false,
          updated_at: new Date().toISOString(),
        })
        .eq("id", partnerId);
      if (updPErr) {
        return json({ error: "partner_update_failed", details: updPErr.message }, 500);
      }

      await adminClient.from("fintrack_admin_audit_log").insert({
        actor_id: callerId,
        actor_role: adminRow.role,
        action: forceReset ? "partner_password_reset_provisional" : "partner_link_existing_user",
        target_type: "partner",
        target_id: partnerId,
        target_user_id: existingUser.id,
        reason: forceReset
          ? `Réinitialisation mot de passe provisoire partenaire ${partner.code}`
          : `Rattachement compte existant au partenaire ${partner.code}`,
        meta: { code: partner.code, email },
      });

      return json({
        ok: true,
        mode: forceReset ? "reset_provisional_password" : "linked_existing_driver",
        code: partner.code,
        email,
        user_id: existingUser.id,
        temp_password_set: forceReset,
      });
    }

    // Cas nouveau partenaire : création directe dans Auth avec mot de passe provisoire
    const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
      email,
      password: TEMP_PROVISIONAL_PWD,
      email_confirm: true,
      user_metadata: {
        full_name: String(partner.full_name || ""),
        phone: String(partner.phone || ""),
        country_code: String(partner.country_code || ""),
        account_type: "partner",
        partner_code: partner.code,
      },
    });
    if (createErr || !created?.user) {
      return json({ error: "partner_user_create_failed", details: createErr?.message || "unknown" }, 500);
    }

    const { error: linkErr } = await adminClient
      .from("fintrack_partners")
      .update({
        user_id: created.user.id,
        email,
        access_status: "active",
        must_change_password: true,
        updated_at: new Date().toISOString(),
      })
      .eq("id", partnerId);
    if (linkErr) {
      return json({ error: "partner_link_failed", details: linkErr.message }, 500);
    }

    await adminClient.from("fintrack_admin_audit_log").insert({
      actor_id: callerId,
      actor_role: adminRow.role,
      action: "partner_access_provisioned",
      target_type: "partner",
      target_id: partnerId,
      target_user_id: created.user.id,
      reason: `Création accès partenaire ${partner.code}`,
      meta: { code: partner.code, email },
    });

    return json({
      ok: true,
      mode: "created_partner_account",
      code: partner.code,
      email,
      user_id: created.user.id,
      temp_password_set: true,
    });
  }

  return json({ error: "unknown_action" }, 400);
});
