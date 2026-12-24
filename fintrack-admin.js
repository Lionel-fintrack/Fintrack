/* FinTrack Pro — Module Administrateur (RBAC vérifié exclusivement côté serveur via Supabase RPC) */
(function () {
  "use strict";

  if (window.FinTrackAdmin) return;

  const ROLE_KEY = "vtc_proto_v1_login_role";
  let desiredRole = readDesiredRole();
  let adminVerified = false;
  let adminOpen = false;
  let adminLoading = false;
  let adminData = null;
  let adminError = "";
  let adminNeedsSetup = false;
  let filterQuery = "";
  let filterStatus = "all";

  function lang() {
    try { return (typeof LANG === "string" && LANG === "en") ? "en" : "fr"; } catch (_) { return "fr"; }
  }

  function t(fr, en) {
    return lang() === "en" ? en : fr;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtMoney(v) {
    const n = Math.round(Number(v) || 0);
    return n.toLocaleString(lang() === "en" ? "en-GB" : "fr-FR") + " FCFA";
  }

  function fmtDate(iso) {
    if (!iso) return "—";
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return "—";
      return d.toLocaleString(lang() === "en" ? "en-GB" : "fr-FR", {
        day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
      });
    } catch (_) {
      return "—";
    }
  }

  function readDesiredRole() {
    try {
      const v = localStorage.getItem(ROLE_KEY);
      return v === "admin" ? "admin" : "driver";
    } catch (_) {
      return "driver";
    }
  }

  function setDesiredRole(role) {
    desiredRole = role === "admin" ? "admin" : "driver";
    try { localStorage.setItem(ROLE_KEY, desiredRole); } catch (_) {}
    syncRoleButtons();
  }

  function syncRoleButtons() {
    document.querySelectorAll("[data-ft-role]").forEach((btn) => {
      const r = btn.getAttribute("data-ft-role");
      btn.classList.toggle("on", r === desiredRole);
      btn.setAttribute("aria-pressed", r === desiredRole ? "true" : "false");
    });
    const note = document.getElementById("ftRoleNote");
    if (note) {
      note.textContent = desiredRole === "admin"
        ? t(
            "L’accès Administrateur est vérifié côté serveur Supabase. Un compte non autorisé s’ouvrira automatiquement en mode Chauffeur.",
            "Admin access is verified server-side by Supabase. Unauthorized accounts automatically open in Driver mode."
          )
        : t(
            "Mode Chauffeur : accès personnel à tes recettes, dépenses, rappels, véhicule et objectifs.",
            "Driver mode: personal access to your revenue, expenses, reminders, vehicle and goals."
          );
    }
  }

  function bindRoleSelector() {
    document.querySelectorAll("[data-ft-role]").forEach((btn) => {
      if (btn._ftBound) return;
      btn._ftBound = true;
      btn.addEventListener("click", () => setDesiredRole(btn.getAttribute("data-ft-role")));
    });
    syncRoleButtons();
  }

  function ensureOverlay() {
    let el = document.getElementById("ftAdminOverlay");
    if (!el) {
      el = document.createElement("div");
      el.id = "ftAdminOverlay";
      el.hidden = true;
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", t("Tableau de bord Administrateur", "Administrator Dashboard"));
      document.body.appendChild(el);
    }
    return el;
  }

  async function fetchOverview() {
    if (typeof sbClient === "undefined" || !sbClient || typeof cloudUser === "undefined" || !cloudUser) {
      return { ok: false, reason: "no_session" };
    }
    adminLoading = true;
    adminError = "";
    adminNeedsSetup = false;
    if (adminOpen) renderOverlay();
    try {
      const { data, error } = await sbClient.rpc("fintrack_admin_overview");
      if (error) {
        const msg = String(error.message || "");
        const code = String(error.code || "");
        if (/ADMIN_ACCESS_DENIED/i.test(msg) || code === "42501") {
          adminVerified = false;
          adminData = null;
          adminError = t(
            "Ce compte n’a pas encore les droits administrateur.",
            "This account does not have administrator rights yet."
          );
          return { ok: false, reason: "denied" };
        }
        if (/could not find the function|does not exist|schema cache/i.test(msg) || code === "PGRST202" || code === "42883") {
          adminVerified = false;
          adminNeedsSetup = true;
          adminError = t(
            "Le module SQL Administrateur n’est pas encore installé sur Supabase.",
            "The Admin SQL module is not installed on Supabase yet."
          );
          return { ok: false, reason: "setup_required" };
        }
        throw error;
      }
      adminVerified = true;
      adminData = data || null;
      adminError = "";
      adminNeedsSetup = false;
      return { ok: true, data };
    } catch (e) {
      adminError = String(e && e.message ? e.message : t("Erreur lors du chargement.", "Error while loading."));
      return { ok: false, reason: "error", error: e };
    } finally {
      adminLoading = false;
      if (adminOpen) renderOverlay();
    }
  }

  function statusLabel(st) {
    if (st === "active") return t("Actif", "Active");
    if (st === "trial") return t("Essai", "Trial");
    if (st === "expired") return t("Expiré", "Expired");
    return t("Aucun", "None");
  }

  function renderOverlay() {
    const el = ensureOverlay();
    if (!adminOpen) {
      el.hidden = true;
      return;
    }
    el.hidden = false;

    const header =
      '<div class="ft-adm-head">' +
        '<div class="ft-adm-title"><h1>FinTrack Pro</h1><span class="ft-adm-pill">' + esc(t("Administrateur", "Admin")) + '</span></div>' +
        '<div class="ft-adm-actions">' +
          '<button type="button" class="ft-adm-btn" data-ft-adm="refresh">' + esc(adminLoading ? t("Chargement…", "Loading…") : t("Actualiser", "Refresh")) + '</button>' +
          '<button type="button" class="ft-adm-btn primary" data-ft-adm="driver">' + esc(t("Mode Chauffeur", "Driver mode")) + '</button>' +
          '<button type="button" class="ft-adm-btn danger" data-ft-adm="logout">' + esc(t("Déconnexion", "Sign out")) + '</button>' +
        '</div>' +
      '</div>';

    if (adminLoading && !adminData) {
      el.innerHTML = '<div class="ft-adm-wrap">' + header + '<div class="ft-adm-card"><p style="margin:0;color:var(--muted)">' + esc(t("Vérification des droits serveur et chargement des données en direct…", "Verifying server permissions and loading live data…")) + '</p></div></div>';
      bindOverlayActions(el);
      return;
    }

    if (adminNeedsSetup) {
      el.innerHTML =
        '<div class="ft-adm-wrap">' + header +
          '<div class="ft-adm-card"><div class="ft-adm-setup">' +
            '<strong>' + esc(t("Activation rapide sur Supabase requise", "Quick Supabase setup required")) + '</strong><br>' +
            esc(t("Exécutez le fichier supabase/admin-module.sql dans Supabase → SQL Editor, puis ajoutez votre adresse e-mail dans la table public.fintrack_admins :", "Run supabase/admin-module.sql in Supabase → SQL Editor, then add your email to public.fintrack_admins:")) +
            '<code>insert into public.fintrack_admins (user_id, email, role) select id, email, \'super_admin\' from auth.users where lower(email) = lower(\'ujedyba@gmail.com\') on conflict (user_id) do update set is_active = true;</code>' +
          '</div></div>' +
        '</div>';
      bindOverlayActions(el);
      return;
    }

    if (!adminData) {
      el.innerHTML =
        '<div class="ft-adm-wrap">' + header +
          '<div class="ft-adm-card"><p style="margin:0;color:var(--neg);font-weight:700">' + esc(adminError || t("Accès administrateur indisponible.", "Administrator access unavailable.")) + '</p></div>' +
        '</div>';
      bindOverlayActions(el);
      return;
    }

    const k = adminData.kpis || {};
    const total = Math.max(1, Number(k.total_users) || 0);
    const pct = (n) => Math.min(100, Math.round(((Number(n) || 0) / total) * 100));

    const users = Array.isArray(adminData.users) ? adminData.users : [];
    const q = filterQuery.trim().toLowerCase();
    const filteredUsers = users.filter((u) => {
      if (filterStatus !== "all" && u.effective_status !== filterStatus) return false;
      if (!q) return true;
      return [u.email, u.full_name, u.city, u.country, u.activity, u.phone]
        .some((f) => String(f || "").toLowerCase().includes(q));
    });

    const userCards = filteredUsers.length
      ? filteredUsers.map((u) =>
          '<div class="ft-adm-user">' +
            '<div class="ft-adm-user-top">' +
              '<div><div class="ft-adm-user-name">' + esc(u.full_name || t("Utilisateur", "User")) + (u.is_admin ? ' <span class="ft-adm-badge trial">Admin</span>' : '') + '</div><div class="ft-adm-user-mail">' + esc(u.email) + '</div></div>' +
              '<span class="ft-adm-badge ' + esc(u.effective_status) + '">' + esc(statusLabel(u.effective_status)) + '</span>' +
            '</div>' +
            '<div class="ft-adm-user-meta">' +
              '<span>' + esc(t("Opérations", "Entries")) + ' : <b>' + esc(u.entries_count || 0) + '</b></span>' +
              '<span>' + esc(t("Rappels", "Reminders")) + ' : <b>' + esc(u.reminders_count || 0) + '</b></span>' +
              '<span>' + esc(t("Véhicule", "Vehicle")) + ' : <b>' + esc(u.vehicle_logs_count || 0) + '</b></span>' +
              '<span>' + esc(t("Recettes", "Revenue")) + ' : <b>' + esc(fmtMoney(u.total_revenue)) + '</b></span>' +
              '<span>' + esc(t("Dernière synchro", "Last sync")) + ' : <b>' + esc(fmtDate(u.last_sync_at || u.last_sign_in_at)) + '</b></span>' +
              (u.city || u.country ? '<span>' + esc([u.city, u.country].filter(Boolean).join(", ")) + '</span>' : '') +
              (u.sub_expires_at ? '<span>' + esc(t("Exp.", "Exp.")) + ' : <b>' + esc(fmtDate(u.sub_expires_at)) + '</b></span>' : '') +
            '</div>' +
          '</div>'
        ).join("")
      : '<p style="margin:0;color:var(--muted);font-size:13px">' + esc(t("Aucun utilisateur ne correspond au filtre.", "No users match this filter.")) + '</p>';

    const recent = Array.isArray(adminData.recent_activity) ? adminData.recent_activity : [];
    const activityHtml = recent.length
      ? recent.slice(0, 12).map((ev) =>
          '<div class="ft-adm-act-item">' +
            '<div><strong>' + esc(ev.full_name || ev.email || t("Utilisateur", "User")) + '</strong><small>' +
              esc(ev.event_type === "sync" ? t("Synchronisation cloud", "Cloud sync") : t("Inscription", "Sign-up")) +
              ' · ' + esc(ev.entries_count || 0) + ' ' + esc(t("opérations", "entries")) +
            '</small></div>' +
            '<small>' + esc(fmtDate(ev.event_at)) + '</small>' +
          '</div>'
        ).join("")
      : '<p style="margin:0;color:var(--muted);font-size:13px">' + esc(t("Aucune activité récente.", "No recent activity.")) + '</p>';

    el.innerHTML =
      '<div class="ft-adm-wrap">' +
        header +
        '<div class="ft-adm-kpis">' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Utilisateurs", "Users")) + '</span><strong>' + esc(k.total_users || 0) + '</strong><small>+' + esc(k.new_7d || 0) + ' ' + esc(t("ces 7 jours", "last 7d")) + '</small></div>' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Actifs (7 j)", "Active (7d)")) + '</span><strong>' + esc(k.active_7d || 0) + '</strong><small>' + esc(k.active_30d || 0) + ' ' + esc(t("sur 30 j", "in 30d")) + '</small></div>' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Abonnés / Essai", "Paid / Trial")) + '</span><strong>' + esc((Number(k.sub_active) || 0) + (Number(k.sub_trial) || 0)) + '</strong><small>' + esc(k.expiring_7d || 0) + ' ' + esc(t("échéances < 7 j", "expiring < 7d")) + '</small></div>' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Opérations totales", "Total entries")) + '</span><strong>' + esc(k.total_entries || 0) + '</strong><small>' + esc(k.total_reminders || 0) + ' ' + esc(t("rappels", "reminders")) + '</small></div>' +
        '</div>' +
        '<div class="ft-adm-kpis">' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Volume recettes", "Total revenue")) + '</span><strong style="font-size:16px">' + esc(fmtMoney(k.total_revenue)) + '</strong></div>' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Volume dépenses", "Total expenses")) + '</span><strong style="font-size:16px">' + esc(fmtMoney(k.total_expenses)) + '</strong></div>' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Carnets véhicule", "Vehicle logs")) + '</span><strong>' + esc(k.total_vehicle_logs || 0) + '</strong></div>' +
          '<div class="ft-adm-kpi"><span>' + esc(t("Appareils Push", "Push devices")) + '</span><strong>' + esc(k.push_devices || 0) + '</strong></div>' +
        '</div>' +
        '<div class="ft-adm-card">' +
          '<h2>' + esc(t("Répartition des abonnements", "Subscription breakdown")) + '</h2>' +
          '<div class="ft-adm-subbars">' +
            '<div class="ft-adm-subrow"><span>' + esc(t("Actifs", "Active")) + '</span><div class="ft-adm-track"><i style="width:' + pct(k.sub_active) + '%;background:var(--pos)"></i></div><b>' + esc(k.sub_active || 0) + '</b></div>' +
            '<div class="ft-adm-subrow"><span>' + esc(t("Essai gratuit", "Free trial")) + '</span><div class="ft-adm-track"><i style="width:' + pct(k.sub_trial) + '%;background:var(--yel)"></i></div><b>' + esc(k.sub_trial || 0) + '</b></div>' +
            '<div class="ft-adm-subrow"><span>' + esc(t("Expirés", "Expired")) + '</span><div class="ft-adm-track"><i style="width:' + pct(k.sub_expired) + '%;background:var(--neg)"></i></div><b>' + esc(k.sub_expired || 0) + '</b></div>' +
            '<div class="ft-adm-subrow"><span>' + esc(t("Aucun", "None")) + '</span><div class="ft-adm-track"><i style="width:' + pct(k.sub_none) + '%;background:var(--muted)"></i></div><b>' + esc(k.sub_none || 0) + '</b></div>' +
          '</div>' +
        '</div>' +
        '<div class="ft-adm-card">' +
          '<h2>' + esc(t("Suivi des utilisateurs", "Users overview")) + ' (' + filteredUsers.length + ')</h2>' +
          '<div class="ft-adm-filters">' +
            '<input id="ftAdmSearch" type="search" placeholder="' + esc(t("Rechercher par nom, e-mail, ville…", "Search by name, email, city…")) + '" value="' + esc(filterQuery) + '">' +
            '<select id="ftAdmStatus">' +
              '<option value="all"' + (filterStatus === "all" ? " selected" : "") + '>' + esc(t("Tous les statuts", "All statuses")) + '</option>' +
              '<option value="active"' + (filterStatus === "active" ? " selected" : "") + '>' + esc(t("Abonnement actif", "Active")) + '</option>' +
              '<option value="trial"' + (filterStatus === "trial" ? " selected" : "") + '>' + esc(t("Essai en cours", "Trial")) + '</option>' +
              '<option value="expired"' + (filterStatus === "expired" ? " selected" : "") + '>' + esc(t("Expiré", "Expired")) + '</option>' +
              '<option value="none"' + (filterStatus === "none" ? " selected" : "") + '>' + esc(t("Sans abonnement", "No plan")) + '</option>' +
            '</select>' +
          '</div>' +
          '<div class="ft-adm-user-list">' + userCards + '</div>' +
        '</div>' +
        '<div class="ft-adm-card">' +
          '<h2>' + esc(t("Activité récente", "Recent activity")) + '</h2>' +
          '<div class="ft-adm-act-list">' + activityHtml + '</div>' +
          '<p style="margin:10px 0 0;font-size:11.5px;color:var(--muted)">' + esc(t("Dernière actualisation : ", "Last updated: ")) + esc(fmtDate(adminData.generated_at)) + '</p>' +
        '</div>' +
      '</div>';

    bindOverlayActions(el);
  }

  function bindOverlayActions(el) {
    el.querySelectorAll("[data-ft-adm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.getAttribute("data-ft-adm");
        if (act === "refresh") fetchOverview();
        else if (act === "driver") close();
        else if (act === "logout") {
          close();
          if (typeof ftShowLogoutDialog === "function") ftShowLogoutDialog();
        }
      });
    });
    const search = el.querySelector("#ftAdmSearch");
    if (search) {
      search.addEventListener("input", () => {
        filterQuery = search.value;
        const pos = search.selectionStart;
        renderOverlay();
        const next = document.getElementById("ftAdmSearch");
        if (next) {
          next.focus();
          try { next.setSelectionRange(pos, pos); } catch (_) {}
        }
      });
    }
    const sel = el.querySelector("#ftAdmStatus");
    if (sel) {
      sel.addEventListener("change", () => {
        filterStatus = sel.value;
        renderOverlay();
      });
    }
  }

  async function open() {
    adminOpen = true;
    renderOverlay();
    const res = await fetchOverview();
    if (!res.ok && res.reason === "denied") {
      if (typeof toast === "function") {
        toast(t("Ce compte n’a pas encore les droits administrateur. Ouverture en mode Chauffeur.", "This account does not have admin permissions yet. Opening Driver mode."), 4500);
      }
      close();
      return false;
    }
    return res.ok;
  }

  function close() {
    adminOpen = false;
    const el = document.getElementById("ftAdminOverlay");
    if (el) el.hidden = true;
  }

  async function onSessionStarted() {
    bindRoleSelector();
    if (desiredRole === "admin") {
      await open();
    } else {
      // Vérifie discrètement si le compte possède les droits admin (pour afficher le raccourci dans Plus)
      if (typeof sbClient !== "undefined" && sbClient) {
        try {
          const { data } = await sbClient.rpc("fintrack_is_admin");
          adminVerified = data === true;
          if (adminVerified && typeof render === "function") render();
        } catch (_) {
          adminVerified = false;
        }
      }
    }
  }

  function onLogout() {
    adminVerified = false;
    adminData = null;
    adminError = "";
    adminNeedsSetup = false;
    close();
  }

  window.FinTrackAdmin = {
    open,
    close,
    refresh: fetchOverview,
    onSessionStarted,
    onLogout,
    isOpen: () => adminOpen,
    isVerified: () => adminVerified,
    getDesiredRole: () => desiredRole,
    setDesiredRole
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindRoleSelector, { once: true });
  } else {
    bindRoleSelector();
  }
})();
