/* FinTrack Pro — Espace Administration sécurisé (v1 / Étape 3)
   - Aucune clé service_role côté navigateur.
   - Vérification de rôle 100 % côté serveur (fintrack_admins + RLS + RPC security definer).
   - Double authentification Google Authenticator (TOTP / aal2) intégrée. */
(function () {
  "use strict";

  const SUPABASE_URL = "https://cimzdqtwtdzbjqnddtlj.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_3ml9dcpSYp7P_nwOfGLa8A_wiKeIz_I";
  const EDGE_ADMIN_URL = SUPABASE_URL + "/functions/v1/fintrack-admin-actions";
  const LANG_KEY = "vtc_proto_v1_lang";

  const PLANS = {
    monthly: { days: 30, price: 2500, fr: "Mensuel (30 j)", en: "Monthly (30d)" },
    quarterly: { days: 90, price: 6500, fr: "Trimestriel (90 j)", en: "Quarterly (90d)" },
    semiannual: { days: 180, price: 12000, fr: "Semestriel (180 j)", en: "Semiannual (180d)" },
    annual: { days: 365, price: 22000, fr: "Annuel (365 j)", en: "Annual (365d)" },
  };

  let lang = readLang();
  let sb = null;
  let session = null;
  let myRole = null;
  let tab = "dashboard";
  let dash = null;
  let salesList = [];
  let teamList = [];
  let auditList = [];
  let filterQ = "";
  let filterSt = "all";
  let loading = false;

  function readLang() {
    try { return localStorage.getItem(LANG_KEY) === "en" ? "en" : "fr"; } catch (_) { return "fr"; }
  }
  function t(fr, en) { return lang === "en" ? en : fr; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtMoney(v) {
    return Math.round(Number(v) || 0).toLocaleString(lang === "en" ? "en-GB" : "fr-FR") + " FCFA";
  }
  function fmtDate(iso, withTime = true) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(lang === "en" ? "en-GB" : "fr-FR", withTime
      ? { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }
      : { day: "2-digit", month: "short", year: "numeric" });
  }
  function toast(msg, ms = 3200) {
    const el = document.getElementById("admToast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, ms);
  }
  function openModal(title, bodyHtml) {
    const m = document.getElementById("admModal");
    const c = document.getElementById("admModalCard");
    if (!m || !c) return;
    c.innerHTML =
      '<div class="adm-modal-head"><h3>' + esc(title) + '</h3>' +
      '<button type="button" class="adm-close" data-adm-close aria-label="Fermer">×</button></div>' +
      bodyHtml;
    m.hidden = false;
  }
  function closeModal() {
    const m = document.getElementById("admModal");
    if (m) m.hidden = true;
  }
  function showGate(title, desc, bodyHtml) {
    document.getElementById("admShell").hidden = true;
    const g = document.getElementById("admGate");
    g.hidden = false;
    document.getElementById("admGateTitle").textContent = title;
    document.getElementById("admGateDesc").textContent = desc;
    document.getElementById("admGateBody").innerHTML = bodyHtml || "";
  }
  function showShell() {
    document.getElementById("admGate").hidden = true;
    document.getElementById("admShell").hidden = false;
    const roleTag = document.getElementById("admRoleTag");
    if (roleTag) roleTag.textContent = myRole === "owner" ? "Owner" : (myRole === "support" ? "Support" : "Admin");
  }
  function statusLabel(st) {
    const map = {
      active: t("Actif", "Active"),
      trial: t("Essai", "Trial"),
      expired: t("Expiré", "Expired"),
      none: t("Sans accès", "No plan"),
      suspended: t("Suspendu", "Suspended"),
      banned: t("Banni", "Banned"),
      valid: t("Valide", "Valid"),
      cancelled: t("Annulé", "Cancelled"),
      refunded: t("Remboursé", "Refunded"),
    };
    return map[st] || st || "—";
  }
  function crmLabel(st) {
    const map = {
      new: t("Nouveau", "New"),
      contacted: t("Contacté", "Contacted"),
      followup: t("À relancer", "Follow up"),
      interested: t("Intéressé", "Interested"),
      refused: t("Refus", "Refused"),
      converted: t("Converti", "Converted"),
    };
    return map[st] || st || "—";
  }
  function planLabel(p) {
    const item = PLANS[p];
    return item ? (lang === "en" ? item.en : item.fr) : (p || "—");
  }
  function makeEventId(prefix = "adm") {
    try {
      if (crypto && crypto.randomUUID) return prefix + "-" + crypto.randomUUID();
    } catch (_) {}
    return prefix + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
  }
  function buildWhatsAppReceiptUrl(sale) {
    const lines = [
      "FinTrack Pro — Reçu d'abonnement",
      "N° : " + (sale.receipt_number || "—"),
      "Client : " + (sale.user_name || sale.user_email || "Chauffeur"),
      "Formule : " + planLabel(sale.plan) + " (+" + (sale.days_added || 0) + " jours)",
      "Montant : " + fmtMoney(sale.amount_xaf),
      "Mode : " + (sale.payment_method === "cash" ? "Espèces" : "Mobile Money"),
      sale.payment_ref ? "Réf. : " + sale.payment_ref : "",
      "Date : " + fmtDate(sale.paid_at, true),
      "Merci pour votre confiance !",
    ].filter(Boolean).join("\n");
    const phone = String(sale.user_phone || "").replace(/\D/g, "");
    const base = phone ? "https://wa.me/" + phone : "https://wa.me/";
    return base + "?text=" + encodeURIComponent(lines);
  }

  async function callEdge(payload) {
    const { data: sessData } = await sb.auth.getSession();
    const token = sessData?.session?.access_token;
    if (!token) throw new Error(t("Session expirée.", "Session expired."));
    const res = await fetch(EDGE_ADMIN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token,
      },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || ("HTTP " + res.status));
    }
    return body;
  }

  async function init() {
    if (!window.supabase || !window.supabase.createClient) {
      showGate(t("Erreur de chargement", "Loading error"), t("La bibliothèque Supabase est introuvable.", "Supabase library missing."), '<a class="adm-btn primary block" href="index.html">' + esc(t("Retour à FinTrack Pro", "Back to FinTrack Pro")) + '</a>');
      return;
    }
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });

    const { data, error } = await sb.auth.getSession();
    if (error || !data?.session?.user) {
      showGate(
        t("Connexion requise", "Sign-in required"),
        t("Connectez-vous d’abord depuis la page d’accueil FinTrack Pro.", "Please sign in first from the FinTrack Pro home page."),
        '<a class="adm-btn primary block" href="index.html">' + esc(t("Aller à la connexion", "Go to sign-in")) + '</a>'
      );
      return;
    }
    session = data.session;

    // 1. Vérification serveur stricte du rôle
    const [{ data: isAdm }, { data: roleData }] = await Promise.all([
      sb.rpc("fintrack_is_admin"),
      sb.rpc("fintrack_admin_role"),
    ]);
    if (isAdm !== true || !roleData) {
      showGate(
        t("Accès refusé", "Access denied"),
        t("Ce compte n’a pas les droits administrateur.", "This account does not have administrator permissions."),
        '<a class="adm-btn navy block" href="index.html">' + esc(t("Retour à mon espace chauffeur", "Back to driver space")) + '</a>'
      );
      return;
    }
    myRole = String(roleData);

    // 2. Double authentification Google Authenticator (TOTP / aal2)
    await checkMfaAndLoad();
  }

  async function checkMfaAndLoad() {
    try {
      const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
      const { data: factors } = await sb.auth.mfa.listFactors();
      const verifiedTotp = (factors?.totp || []).filter((f) => f.status === "verified");

      if (verifiedTotp.length > 0 && aal?.currentLevel !== "aal2") {
        renderMfaVerify(verifiedTotp[0].id);
        return;
      }
      if (verifiedTotp.length === 0) {
        await renderMfaEnroll();
        return;
      }
    } catch (e) {
      console.warn("FinTrack Admin MFA check:", e);
    }

    showShell();
    renderNav();
    await loadAll();
  }

  async function renderMfaEnroll() {
    showGate(
      t("Activer Google Authenticator (2FA)", "Enable Google Authenticator (2FA)"),
      t("Protection obligatoire pour l’espace Administration : scannez ce QR code avec Google Authenticator puis entrez le code à 6 chiffres.", "Mandatory protection for Admin space: scan this QR code with Google Authenticator and enter the 6-digit code."),
      '<p class="adm-muted">' + esc(t("Préparation du QR code…", "Preparing QR code…")) + '</p>'
    );
    try {
      // Nettoie un éventuel facteur non vérifié restant
      const { data: existing } = await sb.auth.mfa.listFactors();
      for (const f of (existing?.totp || []).filter((x) => x.status !== "verified")) {
        try { await sb.auth.mfa.unenroll({ factorId: f.id }); } catch (_) {}
      }
      const { data: enrolled, error } = await sb.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "FinTrack Admin",
      });
      if (error) throw error;
      const qr = enrolled?.totp?.qr_code || "";
      const secret = enrolled?.totp?.secret || "";
      const factorId = enrolled.id;

      document.getElementById("admGateBody").innerHTML =
        (qr ? '<div class="adm-qr"><img src="' + esc(qr) + '" alt="QR Code Google Authenticator"></div>' : "") +
        (secret ? '<div class="adm-secret">' + esc(secret) + '</div>' : "") +
        '<form id="admMfaForm">' +
          '<div class="adm-field"><label for="admMfaCode">' + esc(t("Code à 6 chiffres", "6-digit code")) + '</label>' +
          '<input id="admMfaCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required placeholder="123456"></div>' +
          '<button class="adm-btn primary block" type="submit">' + esc(t("Activer et ouvrir l’administration", "Enable and open Admin")) + '</button>' +
        '</form>' +
        '<div id="admMfaErr"></div>' +
        '<div style="margin-top:10px;display:flex;gap:8px">' +
          '<a class="adm-btn block" href="index.html">' + esc(t("Retour chauffeur", "Driver mode")) + '</a>' +
        '</div>';

      document.getElementById("admMfaForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const code = document.getElementById("admMfaCode").value.trim();
        const errBox = document.getElementById("admMfaErr");
        errBox.innerHTML = "";
        try {
          const { error: vErr } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
          if (vErr) throw vErr;
          toast(t("Google Authenticator activé !", "Google Authenticator enabled!"));
          showShell();
          renderNav();
          await loadAll();
        } catch (err) {
          errBox.innerHTML = '<div class="adm-err">' + esc(err.message || t("Code invalide.", "Invalid code.")) + '</div>';
        }
      });
    } catch (e) {
      document.getElementById("admGateBody").innerHTML =
        '<div class="adm-err">' + esc(e.message || t("Impossible d’initialiser la 2FA.", "Could not initialize 2FA.")) + '</div>' +
        '<p class="adm-muted" style="margin-top:10px">' + esc(t("Vérifiez que MFA (TOTP) est activé dans Supabase → Authentication → MFA.", "Ensure MFA (TOTP) is enabled in Supabase → Authentication → MFA.")) + '</p>' +
        '<div style="margin-top:12px;display:grid;gap:8px">' +
          '<button type="button" class="adm-btn primary block" id="admSkipMfaOnce">' + esc(t("Réessayer", "Retry")) + '</button>' +
          '<a class="adm-btn block" href="index.html">' + esc(t("Retour espace chauffeur", "Back to driver space")) + '</a>' +
        '</div>';
      document.getElementById("admSkipMfaOnce")?.addEventListener("click", () => checkMfaAndLoad());
    }
  }

  function renderMfaVerify(factorId) {
    showGate(
      t("Vérification Google Authenticator", "Google Authenticator verification"),
      t("Saisissez le code à 6 chiffres affiché dans Google Authenticator.", "Enter the 6-digit code shown in Google Authenticator."),
      '<form id="admMfaVerifyForm">' +
        '<div class="adm-field"><label for="admMfaVCode">' + esc(t("Code à 6 chiffres", "6-digit code")) + '</label>' +
        '<input id="admMfaVCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required placeholder="123456" autofocus></div>' +
        '<button class="adm-btn primary block" type="submit">' + esc(t("Valider et entrer", "Verify and enter")) + '</button>' +
      '</form>' +
      '<div id="admMfaErr"></div>' +
      '<div style="margin-top:10px"><a class="adm-btn block" href="index.html">' + esc(t("Retour espace chauffeur", "Back to driver space")) + '</a></div>'
    );
    document.getElementById("admMfaVerifyForm").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const code = document.getElementById("admMfaVCode").value.trim();
      const errBox = document.getElementById("admMfaErr");
      errBox.innerHTML = "";
      try {
        const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
        if (error) throw error;
        showShell();
        renderNav();
        await loadAll();
      } catch (err) {
        errBox.innerHTML = '<div class="adm-err">' + esc(err.message || t("Code incorrect.", "Incorrect code.")) + '</div>';
      }
    });
  }

  function navItems() {
    const unread = dash?.kpis?.unread_messages || 0;
    const items = [
      { id: "dashboard", label: t("Tableau de bord", "Dashboard") },
      { id: "drivers", label: t("Chauffeurs", "Drivers"), badge: dash?.kpis?.total_users || 0 },
    ];
    if (myRole === "owner" || myRole === "admin") {
      items.push({ id: "sales", label: t("Ventes & Reçus", "Sales & Receipts") });
      items.push({ id: "finance", label: t("Dépenses & Bénéfice", "Expenses & Profit") });
    }
    items.push({ id: "messages", label: t("Messages", "Messages"), badge: unread || "" });
    if (myRole === "owner" || myRole === "admin") {
      items.push({ id: "partners", label: t("Partenaires", "Partners") });
    }
    if (myRole === "owner") {
      items.push({ id: "team", label: t("Équipe & Audit", "Team & Audit") });
    }
    items.push({ id: "health", label: t("Santé & Exports", "Health & Exports") });
    return items;
  }

  function renderNav() {
    const items = navItems();
    const html = items.map((it) =>
      '<button type="button" data-adm-tab="' + it.id + '" class="' + (tab === it.id ? "on" : "") + '">' +
      '<span>' + esc(it.label) + '</span>' +
      (it.badge !== undefined && it.badge !== "" ? '<span class="badge">' + esc(it.badge) + '</span>' : '') +
      '</button>'
    ).join("");
    document.getElementById("admNav").innerHTML = html;
    document.getElementById("admNavMobile").innerHTML = items.map((it) =>
      '<button type="button" data-adm-tab="' + it.id + '" class="' + (tab === it.id ? "on" : "") + '">' + esc(it.label) + '</button>'
    ).join("");
    const activeItem = items.find((i) => i.id === tab);
    document.getElementById("admPageTitle").textContent = activeItem ? activeItem.label : "FinTrack Admin";
    document.getElementById("admLangBtn").textContent = lang === "fr" ? "EN" : "FR";
    document.getElementById("admDriverLink").textContent = t("Espace chauffeur", "Driver space");
    document.getElementById("admLogoutBtn").textContent = t("Déconnexion", "Sign out");
    document.getElementById("admRefreshBtn").textContent = loading ? t("Chargement…", "Loading…") : t("Actualiser", "Refresh");
  }

  async function loadAll() {
    loading = true;
    renderNav();
    try {
      const { data, error } = await sb.rpc("fintrack_admin_dashboard_v2");
      if (error) {
        if (/MFA_AAL2_REQUIRED/i.test(error.message || "")) {
          await checkMfaAndLoad();
          return;
        }
        throw error;
      }
      dash = data;
      myRole = data?.me?.role || myRole;
      document.getElementById("admLastUpdated").textContent = t("Actualisé : ", "Updated: ") + fmtDate(data?.generated_at, true);

      const tasks = [];
      if (myRole === "owner" || myRole === "admin") {
        tasks.push(sb.rpc("fintrack_admin_list_sales", { p_limit: 200 }).then((r) => { if (!r.error) salesList = r.data || []; }));
        tasks.push(sb.rpc("fintrack_admin_list_audit", { p_limit: 120 }).then((r) => { if (!r.error) auditList = r.data || []; }));
      }
      if (myRole === "owner") {
        tasks.push(sb.rpc("fintrack_admin_list_team").then((r) => { if (!r.error) teamList = r.data || []; }));
      }
      await Promise.all(tasks);
    } catch (e) {
      document.getElementById("admContent").innerHTML =
        '<div class="adm-card"><div class="adm-err">' + esc(e.message || t("Erreur de chargement.", "Loading error.")) + '</div>' +
        '<p class="adm-muted" style="margin-top:10px">' + esc(t("Vérifiez que fintrack-admin.sql et fintrack-admin-step3.sql ont bien été exécutés dans Supabase → SQL Editor.", "Please verify that fintrack-admin.sql and fintrack-admin-step3.sql have been executed in Supabase → SQL Editor.")) + '</p></div>';
      loading = false;
      renderNav();
      return;
    }
    loading = false;
    renderNav();
    renderContent();
  }

  function renderContent() {
    const root = document.getElementById("admContent");
    if (!dash) {
      root.innerHTML = '<div class="adm-card"><p class="adm-muted">' + esc(t("Chargement…", "Loading…")) + '</p></div>';
      return;
    }
    if (tab === "dashboard") root.innerHTML = renderDashboard();
    else if (tab === "drivers") root.innerHTML = renderDrivers();
    else if (tab === "sales") root.innerHTML = renderSales();
    else if (tab === "team") root.innerHTML = renderTeam();
    else root.innerHTML = renderNextStepCard(tab);
  }

  function renderDashboard() {
    const k = dash.kpis || {};
    const ss = dash.sales_summary || {};
    const total = Math.max(1, Number(k.total_users) || 0);
    const pct = (n) => Math.min(100, Math.round(((Number(n) || 0) / total) * 100));
    const conv = Number(k.total_trial_users) > 0
      ? Math.round(((Number(k.converted_from_trial) || 0) / Number(k.total_trial_users)) * 100)
      : 0;

    return (
      '<div class="adm-kpis">' +
        '<div class="adm-kpi navy"><span>' + esc(t("Encaissements du mois", "This month revenue")) + '</span><strong>' + esc(fmtMoney(ss.month_sales_xaf)) + '</strong><small>' + esc(t("Total cumulé : ", "All-time: ")) + esc(fmtMoney(ss.total_sales_xaf)) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Chauffeurs inscrits", "Registered drivers")) + '</span><strong>' + esc(k.total_users || 0) + '</strong><small>+' + esc(k.new_today || 0) + ' ' + esc(t("aujourd’hui", "today")) + ' · +' + esc(k.new_7d || 0) + ' / 7 j</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Abonnés / Essais", "Paid / Trials")) + '</span><strong>' + esc(k.sub_active || 0) + ' / ' + esc(k.sub_trial || 0) + '</strong><small>' + esc(k.sub_expired || 0) + ' ' + esc(t("expirés", "expired")) + ' · ' + esc(conv) + '% ' + esc(t("conversion", "conversion")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Actifs 7 j / 30 j", "Active 7d / 30d")) + '</span><strong>' + esc(k.active_7d || 0) + ' / ' + esc(k.active_30d || 0) + '</strong><small>' + esc(k.blocked_count || 0) + ' ' + esc(t("comptes bloqués", "blocked")) + '</small></div>' +
      '</div>' +
      '<div class="adm-card"><h2>' + esc(t("À traiter maintenant", "Action items")) + '</h2><div class="adm-todo-grid">' +
        '<button type="button" class="adm-todo ' + (k.unread_messages > 0 ? "warn" : "") + '" data-adm-goto="messages"><strong>' + esc(k.unread_messages || 0) + '</strong><span>' + esc(t("Messages non lus", "Unread messages")) + '</span></button>' +
        '<button type="button" class="adm-todo ' + (k.trials_ending_3d > 0 ? "warn" : "") + '" data-adm-filter="trial"><strong>' + esc(k.trials_ending_3d || 0) + '</strong><span>' + esc(t("Essais finissant < 3 j", "Trials ending < 3d")) + '</span></button>' +
        '<button type="button" class="adm-todo ' + (k.subs_renew_7d > 0 ? "warn" : "") + '" data-adm-filter="active"><strong>' + esc(k.subs_renew_7d || 0) + '</strong><span>' + esc(t("À renouveler < 7 j", "Renewals < 7d")) + '</span></button>' +
        '<button type="button" class="adm-todo ' + (k.commissions_to_pay_xaf > 0 ? "warn" : "") + '" data-adm-goto="partners"><strong>' + esc(fmtMoney(k.commissions_to_pay_xaf)) + '</strong><span>' + esc(t("Commissions dues", "Commissions due")) + '</span></button>' +
      '</div></div>' +
      '<div class="adm-row-2">' +
        '<div class="adm-card"><h2>' + esc(t("Répartition des comptes", "Account breakdown")) + '</h2><div class="adm-bars">' +
          '<div class="adm-bar-row"><span>' + esc(t("Abonnés actifs", "Active")) + '</span><div class="adm-track"><i style="width:' + pct(k.sub_active) + '%;background:var(--pos)"></i></div><b>' + esc(k.sub_active || 0) + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Essais gratuits", "Trials")) + '</span><div class="adm-track"><i style="width:' + pct(k.sub_trial) + '%;background:var(--gold)"></i></div><b>' + esc(k.sub_trial || 0) + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Expirés", "Expired")) + '</span><div class="adm-track"><i style="width:' + pct(k.sub_expired) + '%;background:var(--neg)"></i></div><b>' + esc(k.sub_expired || 0) + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Sans accès", "No plan")) + '</span><div class="adm-track"><i style="width:' + pct(k.sub_none) + '%;background:var(--muted)"></i></div><b>' + esc(k.sub_none || 0) + '</b></div>' +
        '</div></div>' +
        '<div class="adm-card"><h2>' + esc(t("Ventes par formule", "Sales by plan")) + '</h2><div class="adm-bars">' +
          '<div class="adm-bar-row"><span>' + esc(t("Mensuel", "Monthly")) + '</span><div class="adm-track"><i style="width:100%;background:var(--navy)"></i></div><b>' + esc(ss.plan_monthly || 0) + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Trimestriel", "Quarterly")) + '</span><div class="adm-track"><i style="width:100%;background:#1D4ED8"></i></div><b>' + esc(ss.plan_quarterly || 0) + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Semestriel", "Semiannual")) + '</span><div class="adm-track"><i style="width:100%;background:#0F766E"></i></div><b>' + esc(ss.plan_semiannual || 0) + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Annuel", "Annual")) + '</span><div class="adm-track"><i style="width:100%;background:var(--gold)"></i></div><b>' + esc(ss.plan_annual || 0) + '</b></div>' +
        '</div><p class="adm-muted" style="margin:12px 0 0">Mobile Money : <b>' + esc(fmtMoney(ss.pay_mobile_money_xaf)) + '</b> · Espèces : <b>' + esc(fmtMoney(ss.pay_cash_xaf)) + '</b></p></div>' +
      '</div>' +
      '<div class="adm-card"><h2>' + esc(t("Santé FinTrack AI (aperçu)", "FinTrack AI health (preview)")) + '</h2>' +
        '<div class="adm-meta"><span>' + esc(t("Requêtes IA enregistrées", "AI requests logged")) + ' : <b>' + esc(k.ai_requests_total || 0) + '</b></span>' +
        '<span>' + esc(t("Coût estimé", "Estimated cost")) + ' : <b>' + esc(fmtMoney(k.ai_estimated_cost_xaf)) + '</b></span>' +
        '<span>' + esc(t("Commissions en attente (14 j)", "Pending commissions (14d)")) + ' : <b>' + esc(fmtMoney(k.commissions_pending_xaf)) + '</b></span></div>' +
      '</div>'
    );
  }

  function filteredDrivers() {
    const list = dash?.users || [];
    const q = filterQ.trim().toLowerCase();
    return list.filter((u) => {
      if (filterSt === "blocked" && u.account_status === "active") return false;
      else if (filterSt === "followup" && u.crm_status !== "followup") return false;
      else if (!["all", "blocked", "followup"].includes(filterSt) && u.effective_status !== filterSt) return false;
      if (!q) return true;
      return [u.email, u.full_name, u.phone, u.city, u.country].some((v) => String(v || "").toLowerCase().includes(q));
    });
  }

  function renderDrivers() {
    const list = filteredDrivers();
    const canManage = myRole === "owner" || myRole === "admin";
    return (
      '<div class="adm-card">' +
        '<h2>' + esc(t("Gestion des chauffeurs", "Drivers management")) + ' (' + list.length + ')</h2>' +
        '<div class="adm-filters">' +
          '<input id="admSearch" type="search" value="' + esc(filterQ) + '" placeholder="' + esc(t("Rechercher nom, e-mail, téléphone, ville…", "Search name, email, phone, city…")) + '">' +
          '<select id="admStatusFilter">' +
            '<option value="all"' + (filterSt === "all" ? " selected" : "") + '>' + esc(t("Tous", "All")) + '</option>' +
            '<option value="active"' + (filterSt === "active" ? " selected" : "") + '>' + esc(t("Abonnés actifs", "Active")) + '</option>' +
            '<option value="trial"' + (filterSt === "trial" ? " selected" : "") + '>' + esc(t("Essai en cours", "Trial")) + '</option>' +
            '<option value="expired"' + (filterSt === "expired" ? " selected" : "") + '>' + esc(t("Expirés", "Expired")) + '</option>' +
            '<option value="none"' + (filterSt === "none" ? " selected" : "") + '>' + esc(t("Sans accès", "No plan")) + '</option>' +
            '<option value="blocked"' + (filterSt === "blocked" ? " selected" : "") + '>' + esc(t("Suspendus / Bannis", "Suspended / Banned")) + '</option>' +
            '<option value="followup"' + (filterSt === "followup" ? " selected" : "") + '>' + esc(t("À relancer", "Follow up")) + '</option>' +
          '</select>' +
        '</div>' +
        '<div class="adm-list">' +
          (list.length ? list.map((u) => (
            '<div class="adm-item">' +
              '<div class="adm-item-top">' +
                '<div>' +
                  '<div class="adm-item-title">' + esc(u.full_name || t("Chauffeur", "Driver")) +
                    (u.is_admin ? ' <span class="adm-pill info">Admin</span>' : '') +
                    (u.account_status !== "active" ? ' <span class="adm-pill ' + esc(u.account_status) + '">' + esc(statusLabel(u.account_status)) + '</span>' : '') +
                  '</div>' +
                  '<div class="adm-item-sub">' + esc(u.email) + (u.phone ? ' · ' + esc(u.phone) : '') + (u.country || u.city ? ' · ' + esc([u.city, u.country].filter(Boolean).join(", ")) : '') + '</div>' +
                '</div>' +
                '<span class="adm-pill ' + esc(u.effective_status) + '">' + esc(statusLabel(u.effective_status)) + '</span>' +
              '</div>' +
              '<div class="adm-meta">' +
                '<span>' + esc(t("Expire", "Expires")) + ' : <b>' + esc(fmtDate(u.sub_expires_at, false)) + '</b></span>' +
                '<span>' + esc(t("Réactivations essai", "Trial reactivations")) + ' : <b>' + esc(u.trial_reactivations_count || 0) + '</b></span>' +
                '<span>' + esc(t("CRM", "CRM")) + ' : <b>' + esc(crmLabel(u.crm_status)) + '</b></span>' +
                '<span>' + esc(t("Accord données", "Data consent")) + ' : <b>' + (u.consent_admin_view ? t("Oui", "Yes") : t("Non", "No")) + '</b></span>' +
                (canManage ? '<span>' + esc(t("Payé cumulé", "Total paid")) + ' : <b>' + esc(fmtMoney(u.paid_total_xaf)) + '</b></span>' : '') +
              '</div>' +
              '<div class="adm-actions">' +
                '<button type="button" class="adm-btn sm navy" data-adm-act="open-driver" data-uid="' + esc(u.user_id) + '">' + esc(t("Ouvrir la fiche", "Open profile")) + '</button>' +
                (canManage ? '<button type="button" class="adm-btn sm primary" data-adm-act="activate" data-uid="' + esc(u.user_id) + '">' + esc(t("Activer abonnement", "Activate plan")) + '</button>' : '') +
                (canManage ? '<button type="button" class="adm-btn sm" data-adm-act="reactivate-trial" data-uid="' + esc(u.user_id) + '">' + esc(t("+7 j essai (0 FCFA)", "+7d trial (0 FCFA)")) + '</button>' : '') +
              '</div>' +
            '</div>'
          )).join("") : '<p class="adm-muted">' + esc(t("Aucun chauffeur trouvé.", "No driver found.")) + '</p>') +
        '</div>' +
      '</div>'
    );
  }

  function findDriver(uid) {
    return (dash?.users || []).find((u) => u.user_id === uid);
  }

  function openDriverModal(uid) {
    const u = findDriver(uid);
    if (!u) return;
    const canManage = myRole === "owner" || myRole === "admin";
    const isOwner = myRole === "owner";

    openModal(u.full_name || u.email, (
      '<div class="adm-meta" style="margin-bottom:14px">' +
        '<span><b>' + esc(u.email) + '</b></span>' +
        '<span class="adm-pill ' + esc(u.effective_status) + '">' + esc(statusLabel(u.effective_status)) + '</span>' +
        (u.account_status !== "active" ? '<span class="adm-pill ' + esc(u.account_status) + '">' + esc(statusLabel(u.account_status)) + '</span>' : '') +
      '</div>' +
      '<div class="adm-meta" style="margin-bottom:14px">' +
        '<span>' + esc(t("Inscription", "Joined")) + ' : <b>' + esc(fmtDate(u.created_at, false)) + '</b></span>' +
        '<span>' + esc(t("Dernière synchro", "Last sync")) + ' : <b>' + esc(fmtDate(u.last_sync_at)) + '</b></span>' +
        '<span>' + esc(t("Expiration", "Expires")) + ' : <b>' + esc(fmtDate(u.sub_expires_at)) + '</b></span>' +
        '<span>' + esc(t("Réactivations essai", "Trial reactivations")) + ' : <b>' + esc(u.trial_reactivations_count || 0) + '</b></span>' +
        '<span>' + esc(t("Accord lecture données", "Payload consent")) + ' : <b>' + (u.consent_admin_view ? t("Accordé", "Granted") : t("Non accordé", "Not granted")) + '</b></span>' +
        '<span>' + esc(t("Accord contact assistance", "Support contact consent")) + ' : <b>' + (u.consent_support_contact ? t("Accordé", "Granted") : t("Non accordé", "Not granted")) + '</b></span>' +
      '</div>' +
      (canManage ? (
        '<div class="adm-actions" style="margin-bottom:16px">' +
          '<button type="button" class="adm-btn sm primary" data-adm-act="activate" data-uid="' + esc(uid) + '">' + esc(t("Activer abonnement", "Activate plan")) + '</button>' +
          '<button type="button" class="adm-btn sm" data-adm-act="reactivate-trial" data-uid="' + esc(uid) + '">' + esc(t("Réactiver essai (+7 j / 0 FCFA)", "Reactivate trial (+7d / 0 FCFA)")) + '</button>' +
          '<button type="button" class="adm-btn sm" data-adm-act="view-payload" data-uid="' + esc(uid) + '">' + esc(t("Voir données (lecture seule)", "View data (read-only)")) + '</button>' +
          '<button type="button" class="adm-btn sm" data-adm-act="reset-pwd" data-uid="' + esc(uid) + '">' + esc(t("Envoyer lien mot de passe", "Send password reset")) + '</button>' +
          (u.account_status === "active"
            ? '<button type="button" class="adm-btn sm danger" data-adm-act="set-status" data-status="suspended" data-uid="' + esc(uid) + '">' + esc(t("Suspendre", "Suspend")) + '</button>' +
              '<button type="button" class="adm-btn sm danger" data-adm-act="set-status" data-status="banned" data-uid="' + esc(uid) + '">' + esc(t("Bannir", "Ban")) + '</button>'
            : '<button type="button" class="adm-btn sm navy" data-adm-act="set-status" data-status="active" data-uid="' + esc(uid) + '">' + esc(t("Lever le blocage", "Unblock")) + '</button>') +
          (isOwner && !u.is_admin ? '<button type="button" class="adm-btn sm danger" data-adm-act="delete-user" data-uid="' + esc(uid) + '">' + esc(t("Supprimer le compte", "Delete account")) + '</button>' : '') +
        '</div>'
      ) : '') +
      '<form id="admCrmForm" data-uid="' + esc(uid) + '">' +
        '<h4 style="margin:6px 0 10px">' + esc(t("Coordonnées & suivi commercial", "Details & CRM")) + '</h4>' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Nom complet", "Full name")) + '</label><input name="full_name" value="' + esc(u.full_name || "") + '"></div>' +
          '<div class="adm-field"><label>' + esc(t("Téléphone", "Phone")) + '</label><input name="phone" value="' + esc(u.phone || "") + '"></div>' +
        '</div>' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Statut commercial", "CRM status")) + '</label><select name="crm_status">' +
            ["new", "contacted", "followup", "interested", "refused", "converted"].map((s) =>
              '<option value="' + s + '"' + (u.crm_status === s ? " selected" : "") + '>' + esc(crmLabel(s)) + '</option>'
            ).join("") +
          '</select></div>' +
          '<div class="adm-field"><label>' + esc(t("Prochaine relance", "Next follow-up")) + '</label><input type="date" name="next_followup" value="' + esc(u.crm_next_followup_at || "") + '"></div>' +
        '</div>' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Pays (code ISO, ex. CM, CI)", "Country code (CM, CI)")) + '</label><input name="country_code" maxlength="4" value="' + esc(u.country || "") + '"></div>' +
          '<div class="adm-field"><label>' + esc(t("Motif / raison refus ou départ", "Reason")) + '</label><input name="crm_reason" value="' + esc(u.crm_reason || "") + '"></div>' +
        '</div>' +
        '<div class="adm-field"><label>' + esc(t("Notes internes", "Internal notes")) + '</label><textarea name="crm_notes">' + esc(u.crm_notes || "") + '</textarea></div>' +
        '<button type="submit" class="adm-btn navy block">' + esc(t("Enregistrer la fiche", "Save profile")) + '</button>' +
      '</form>' +
      '<div id="admModalMsg"></div>'
    ));

    document.getElementById("admCrmForm")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.currentTarget);
      try {
        const { error } = await sb.rpc("fintrack_admin_update_driver_crm", {
          p_user_id: uid,
          p_crm_status: String(fd.get("crm_status") || "new"),
          p_crm_reason: String(fd.get("crm_reason") || ""),
          p_next_followup: fd.get("next_followup") || null,
          p_crm_notes: String(fd.get("crm_notes") || ""),
          p_full_name: String(fd.get("full_name") || ""),
          p_phone: String(fd.get("phone") || ""),
          p_country_code: String(fd.get("country_code") || ""),
        });
        if (error) throw error;
        toast(t("Fiche enregistrée !", "Profile saved!"));
        closeModal();
        await loadAll();
      } catch (err) {
        document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  function openActivateModal(uid) {
    const u = findDriver(uid);
    if (!u) return;
    const eventId = makeEventId("sub");
    const today = new Date().toISOString().slice(0, 10);
    openModal(t("Activer un abonnement", "Activate subscription"), (
      '<p class="adm-muted" style="margin:0 0 12px">' + esc(u.full_name || u.email) + ' (' + esc(u.email) + ')</p>' +
      '<form id="admActForm">' +
        '<div class="adm-field"><label>' + esc(t("Formule", "Plan")) + '</label><select name="plan" id="admPlanSel">' +
          Object.entries(PLANS).map(([k, v]) => '<option value="' + k + '">' + esc((lang === "en" ? v.en : v.fr) + " — " + fmtMoney(v.price)) + '</option>').join("") +
        '</select></div>' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Mode de paiement", "Payment method")) + '</label><select name="method">' +
            '<option value="mobile_money">Mobile Money</option>' +
            '<option value="cash">' + esc(t("Espèces", "Cash")) + '</option>' +
            '<option value="bank">' + esc(t("Virement", "Bank")) + '</option>' +
          '</select></div>' +
          '<div class="adm-field"><label>' + esc(t("Montant (FCFA)", "Amount (FCFA)")) + '</label><input type="number" name="amount" id="admAmtInput" min="0" value="2500" required></div>' +
        '</div>' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Référence paiement", "Payment reference")) + '</label><input name="ref" placeholder="OM/MOMO/ID"></div>' +
          '<div class="adm-field"><label>' + esc(t("Date de paiement", "Payment date")) + '</label><input type="date" name="paid_at" value="' + today + '" required></div>' +
        '</div>' +
        '<input type="hidden" name="event_id" value="' + esc(eventId) + '">' +
        '<button type="submit" class="adm-btn primary block" id="admActSubmit">' + esc(t("Confirmer l’activation", "Confirm activation")) + '</button>' +
      '</form>' +
      '<div id="admModalMsg"></div>'
    ));

    const sel = document.getElementById("admPlanSel");
    const amt = document.getElementById("admAmtInput");
    sel?.addEventListener("change", () => {
      if (PLANS[sel.value]) amt.value = String(PLANS[sel.value].price);
    });

    document.getElementById("admActForm")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById("admActSubmit");
      btn.disabled = true;
      const fd = new FormData(ev.currentTarget);
      const plan = String(fd.get("plan"));
      const amount = Number(fd.get("amount")) || 0;
      const paidDate = String(fd.get("paid_at") || today);
      try {
        const { data, error } = await sb.rpc("fintrack_admin_activate_subscription", {
          p_user_id: uid,
          p_plan: plan,
          p_event_id: String(fd.get("event_id")),
          p_payment_method: String(fd.get("method")),
          p_payment_ref: String(fd.get("ref") || ""),
          p_paid_at: new Date(paidDate + "T12:00:00Z").toISOString(),
          p_country_code: u.country || null,
          p_amount_xaf: amount,
        });
        if (error) throw error;
        if (data?.status === "duplicate") {
          toast(t("Activation déjà enregistrée (doublon bloqué).", "Already recorded (duplicate blocked)."));
          closeModal();
          return;
        }
        const saleObj = {
          receipt_number: data.receipt_number,
          user_name: u.full_name,
          user_email: u.email,
          user_phone: u.phone,
          plan: data.plan,
          days_added: data.days_added,
          amount_xaf: data.amount_xaf,
          payment_method: String(fd.get("method")),
          payment_ref: String(fd.get("ref") || ""),
          paid_at: new Date(paidDate + "T12:00:00Z").toISOString(),
        };
        const waUrl = buildWhatsAppReceiptUrl(saleObj);
        document.getElementById("admModalCard").innerHTML =
          '<div class="adm-modal-head"><h3>' + esc(t("Abonnement activé !", "Subscription activated!")) + '</h3><button type="button" class="adm-close" data-adm-close>×</button></div>' +
          '<div class="adm-ok">' + esc(t("Reçu N° ", "Receipt #")) + '<b>' + esc(data.receipt_number) + '</b><br>' +
          '+' + esc(data.days_added) + ' ' + esc(t("jours ajoutés — expire le ", "days added — expires ")) + esc(fmtDate(data.expires_at, false)) + '</div>' +
          '<div style="display:grid;gap:8px;margin-top:14px">' +
            '<a class="adm-btn primary block" target="_blank" rel="noopener" href="' + esc(waUrl) + '">' + esc(t("Partager le reçu sur WhatsApp", "Share receipt on WhatsApp")) + '</a>' +
            '<button type="button" class="adm-btn block" data-adm-close>' + esc(t("Fermer", "Close")) + '</button>' +
          '</div>';
        await loadAll();
      } catch (err) {
        btn.disabled = false;
        document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  function renderSales() {
    if (!salesList.length) {
      return '<div class="adm-card"><h2>' + esc(t("Ventes & Reçus", "Sales & Receipts")) + '</h2><p class="adm-muted">' + esc(t("Aucune vente enregistrée pour le moment.", "No sales recorded yet.")) + '</p></div>';
    }
    return (
      '<div class="adm-card"><h2>' + esc(t("Ventes & Reçus", "Sales & Receipts")) + ' (' + salesList.length + ')</h2>' +
      '<div class="adm-list">' + salesList.map((s) => (
        '<div class="adm-item">' +
          '<div class="adm-item-top">' +
            '<div><div class="adm-item-title">' + esc(s.receipt_number || "—") + ' · ' + esc(fmtMoney(s.amount_xaf)) + '</div>' +
            '<div class="adm-item-sub">' + esc(s.user_name) + ' (' + esc(s.user_email) + ') · ' + esc(planLabel(s.plan)) + '</div></div>' +
            '<span class="adm-pill ' + esc(s.status) + '">' + esc(statusLabel(s.status)) + '</span>' +
          '</div>' +
          '<div class="adm-meta">' +
            '<span>' + esc(fmtDate(s.paid_at, true)) + '</span>' +
            '<span>' + esc(s.payment_method === "cash" ? t("Espèces", "Cash") : "Mobile Money") + (s.payment_ref ? " · " + esc(s.payment_ref) : "") + '</span>' +
            (s.cancel_reason ? '<span>' + esc(t("Motif", "Reason")) + ' : <b>' + esc(s.cancel_reason) + '</b></span>' : '') +
          '</div>' +
          '<div class="adm-actions">' +
            '<a class="adm-btn sm primary" target="_blank" rel="noopener" href="' + esc(buildWhatsAppReceiptUrl(s)) + '">' + esc(t("Reçu WhatsApp", "WhatsApp receipt")) + '</a>' +
            (s.status === "valid" ? '<button type="button" class="adm-btn sm danger" data-adm-act="cancel-sale" data-sid="' + esc(s.id) + '">' + esc(t("Annuler / Rembourser", "Cancel / Refund")) + '</button>' : '') +
          '</div>' +
        '</div>'
      )).join("") + '</div></div>'
    );
  }

  function renderTeam() {
    if (myRole !== "owner") {
      return '<div class="adm-card"><p class="adm-muted">' + esc(t("Réservé au propriétaire (owner).", "Owner only.")) + '</p></div>';
    }
    return (
      '<div class="adm-card">' +
        '<h2>' + esc(t("Équipe & Administrateurs", "Team & Administrators")) +
          '<button type="button" class="adm-btn sm primary" data-adm-act="add-admin">' + esc(t("+ Ajouter un admin", "+ Add admin")) + '</button>' +
        '</h2>' +
        '<div class="adm-list">' + teamList.map((m) => (
          '<div class="adm-item">' +
            '<div class="adm-item-top">' +
              '<div><div class="adm-item-title">' + esc(m.full_name || m.email) + '</div>' +
              '<div class="adm-item-sub">' + esc(m.email) + '</div></div>' +
              '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
                '<span class="adm-pill info">' + esc(m.role) + '</span>' +
                '<span class="adm-pill ' + (m.is_active ? "active" : "cancelled") + '">' + (m.is_active ? t("Actif", "Active") : t("Révoqué", "Revoked")) + '</span>' +
                '<span class="adm-pill ' + (m.mfa_enrolled ? "active" : "trial") + '">' + (m.mfa_enrolled ? "2FA OK" : t("2FA en attente", "2FA pending")) + '</span>' +
              '</div>' +
            '</div>' +
            (m.is_active && m.user_id !== session.user.id
              ? '<div class="adm-actions"><button type="button" class="adm-btn sm danger" data-adm-act="revoke-admin" data-uid="' + esc(m.user_id) + '" data-email="' + esc(m.email) + '">' + esc(t("Retirer l’accès", "Revoke access")) + '</button></div>'
              : '') +
          '</div>'
        )).join("") + '</div>' +
      '</div>' +
      '<div class="adm-card"><h2>' + esc(t("Journal d’audit immuable", "Immutable audit log")) + ' (' + auditList.length + ')</h2>' +
        '<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Date</th><th>Admin</th><th>Action</th><th>Motif</th></tr></thead><tbody>' +
        (auditList.length ? auditList.map((l) =>
          '<tr><td>' + esc(fmtDate(l.created_at, true)) + '</td><td>' + esc(l.actor_email) + '</td><td><b>' + esc(l.action) + '</b></td><td>' + esc(l.reason || "—") + '</td></tr>'
        ).join("") : '<tr><td colspan="4" class="adm-muted">' + esc(t("Aucune action enregistrée.", "No audit records yet.")) + '</td></tr>') +
        '</tbody></table></div>' +
      '</div>'
    );
  }

  function renderNextStepCard(section) {
    const info = {
      finance: [t("Dépenses, charges fixes & bénéfice net", "Expenses, fixed costs & net profit"), t("Prévu à l’étape 4 : onglets Jour/Semaine/Mois/Année, grande carte Bénéfice net, charges fixes proratisées au jour réel, reçus privés et point mort.", "Planned in Step 4: Day/Week/Month/Year tabs, Net profit hero card, prorated fixed costs, private receipts, and break-even.")],
      messages: [t("Messages & assistance", "Messages & support"), t("Prévu à l’étape 5 : envoi individuel/groupe/tous avec modèles, fil « Nous écrire » accessible même expiré, et case de consentement contact dédiée.", "Planned in Step 5: direct/group/all messaging with templates, 'Write to us' thread accessible even when expired, and dedicated contact consent box.")],
      partners: [t("Partenaires & parrainage Option A", "Partners & Option A referrals"), t("Prévu à l’étape 6 : bouton « + Générer un code partenaire » (P01, P02…), suivi G1/G2/G3, commissions 20/5/3 %, relevés WhatsApp et rubrique « Parrainage » côté chauffeur.", "Planned in Step 6: '+ Generate partner code' button (P01, P02…), G1/G2/G3 tracking, 20/5/3% commissions, WhatsApp statements, and driver 'Referrals' tab.")],
      health: [t("Santé, exports & finitions", "Health, exports & polish"), t("Prévu à l’étape 7 : exports CSV/Excel/PDF, annonces, avis, erreurs techniques, coût FinTrack AI modifiable et mises à jour natives Android.", "Planned in Step 7: CSV/Excel/PDF exports, announcements, feedback, error logs, editable FinTrack AI unit cost, and native Android updates.")],
    };
    const row = info[section] || ["Module", ""];
    return '<div class="adm-card"><h2>' + esc(row[0]) + '</h2><p class="adm-muted" style="margin:0">' + esc(row[1]) + '</p></div>';
  }

  // Event delegation
  document.addEventListener("click", async (ev) => {
    const closeEl = ev.target.closest("[data-adm-close]");
    if (closeEl) { closeModal(); return; }

    const tabBtn = ev.target.closest("[data-adm-tab]");
    if (tabBtn) {
      tab = tabBtn.getAttribute("data-adm-tab");
      renderNav();
      renderContent();
      return;
    }

    const gotoBtn = ev.target.closest("[data-adm-goto]");
    if (gotoBtn) {
      tab = gotoBtn.getAttribute("data-adm-goto");
      renderNav();
      renderContent();
      return;
    }

    const filtBtn = ev.target.closest("[data-adm-filter]");
    if (filtBtn) {
      filterSt = filtBtn.getAttribute("data-adm-filter");
      tab = "drivers";
      renderNav();
      renderContent();
      return;
    }

    const actBtn = ev.target.closest("[data-adm-act]");
    if (!actBtn) return;
    const act = actBtn.getAttribute("data-adm-act");
    const uid = actBtn.getAttribute("data-uid");

    if (act === "open-driver") openDriverModal(uid);
    else if (act === "activate") openActivateModal(uid);
    else if (act === "reactivate-trial") {
      openModal(t("Réactiver l’essai (+7 jours, 0 FCFA)", "Reactivate trial (+7 days, 0 FCFA)"), (
        '<p class="adm-muted">' + esc(t("Ajoute exactement 7 jours gratuits, sans créer de vente ni de commission.", "Adds exactly 7 free days, with no sale and no commission.")) + '</p>' +
        '<form id="admTrialForm"><div class="adm-field"><label>' + esc(t("Motif", "Reason")) + '</label><input name="reason" value="' + esc(t("Prolongation d’essai accordée par l’administrateur", "Trial extension granted by admin")) + '"></div>' +
        '<button type="submit" class="adm-btn primary block">' + esc(t("Confirmer +7 jours", "Confirm +7 days")) + '</button></form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admTrialForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = new FormData(e.currentTarget).get("reason");
        try {
          const { data, error } = await sb.rpc("fintrack_admin_reactivate_trial", { p_user_id: uid, p_reason: String(reason || "") });
          if (error) throw error;
          toast(t("Essai prolongé (+7 j, 0 FCFA). Total : ", "Trial extended (+7d, 0 FCFA). Total: ") + data.reactivations_count);
          closeModal();
          await loadAll();
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "set-status") {
      const nextSt = actBtn.getAttribute("data-status");
      openModal(t("Changer le statut du compte", "Change account status"), (
        '<p class="adm-muted">' + esc(t("Le blocage est appliqué côté serveur (écritures immédiatement refusées).", "Blocking is enforced server-side (writes immediately refused).")) + '</p>' +
        '<form id="admStForm"><div class="adm-field"><label>' + esc(t("Motif (obligatoire pour bloquer)", "Reason")) + '</label><input name="reason" ' + (nextSt !== "active" ? "required" : "") + '></div>' +
        '<button type="submit" class="adm-btn ' + (nextSt === "active" ? "navy" : "danger") + ' block">' + esc(t("Confirmer : ", "Confirm: ") + statusLabel(nextSt)) + '</button></form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admStForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = String(new FormData(e.currentTarget).get("reason") || "");
        try {
          const { error } = await sb.rpc("fintrack_admin_set_account_status", { p_user_id: uid, p_status: nextSt, p_reason: reason });
          if (error) throw error;
          toast(t("Statut mis à jour !", "Status updated!"));
          closeModal();
          await loadAll();
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "view-payload") {
      try {
        const { data, error } = await sb.rpc("fintrack_admin_view_driver_payload", { p_user_id: uid });
        if (error) throw error;
        if (!data?.allowed) {
          openModal(t("Consultation refusée", "Access denied"), '<div class="adm-err">' + esc(t("Ce chauffeur n’a pas encore donné son accord de confidentialité (consent_admin_view).", "This driver has not granted privacy consent (consent_admin_view) yet.")) + '</div>');
          return;
        }
        openModal(t("Données synchronisées (lecture seule)", "Synced data (read-only)"), (
          '<p class="adm-muted" style="margin:0 0 8px">' + esc(t("Consultation journalisée. Les mots de passe/PIN sont exclus.", "Logged access. Passwords/PINs excluded.")) + ' · ' + esc(fmtDate(data.updated_at)) + '</p>' +
          '<pre class="adm-pre">' + esc(JSON.stringify(data.payload || {}, null, 2)) + '</pre>'
        ));
      } catch (err) {
        toast(err.message);
      }
    } else if (act === "reset-pwd") {
      try {
        await callEdge({ action: "send_password_reset", target_user_id: uid });
        toast(t("Lien de réinitialisation envoyé !", "Password reset link sent!"));
      } catch (err) {
        toast(t("Erreur Edge Function : ", "Edge Function error: ") + err.message, 4500);
      }
    } else if (act === "delete-user") {
      const u = findDriver(uid);
      if (!u) return;
      openModal(t("Supprimer définitivement le compte", "Permanently delete account"), (
        '<div class="adm-err" style="margin:0 0 12px">' + esc(t("Action irréversible. Les ventes historiques sont anonymisées pour préserver la comptabilité.", "Irreversible action. Historical sales are anonymized to preserve accounting.")) + '</div>' +
        '<form id="admDelForm">' +
          '<div class="adm-field"><label>' + esc(t("Tapez exactement l’e-mail pour confirmer : ", "Type the exact email to confirm: ")) + '<b>' + esc(u.email) + '</b></label><input name="confirm_email" required></div>' +
          '<div class="adm-field"><label>' + esc(t("Motif", "Reason")) + '</label><input name="reason" required></div>' +
          '<button type="submit" class="adm-btn danger block">' + esc(t("Supprimer définitivement", "Delete permanently")) + '</button>' +
        '</form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admDelForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          await callEdge({
            action: "delete_user",
            target_user_id: uid,
            confirm_email: String(fd.get("confirm_email") || ""),
            reason: String(fd.get("reason") || ""),
          });
          toast(t("Compte supprimé et ventes anonymisées.", "Account deleted and sales anonymized."));
          closeModal();
          await loadAll();
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "cancel-sale") {
      const sid = actBtn.getAttribute("data-sid");
      openModal(t("Annuler / Rembourser cette vente", "Cancel / Refund sale"), (
        '<p class="adm-muted">' + esc(t("Les commissions associées seront automatiquement annulées.", "Linked commissions will be automatically cancelled.")) + '</p>' +
        '<form id="admCancelSaleForm">' +
          '<div class="adm-field"><label>' + esc(t("Type", "Type")) + '</label><select name="status"><option value="refunded">' + esc(t("Remboursée", "Refunded")) + '</option><option value="cancelled">' + esc(t("Annulée (erreur)", "Cancelled (error)")) + '</option></select></div>' +
          '<div class="adm-field"><label>' + esc(t("Motif obligatoire", "Reason")) + '</label><input name="reason" required></div>' +
          '<button type="submit" class="adm-btn danger block">' + esc(t("Confirmer l’annulation", "Confirm cancellation")) + '</button>' +
        '</form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admCancelSaleForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          const { error } = await sb.rpc("fintrack_admin_cancel_sale", { p_sale_id: sid, p_status: String(fd.get("status")), p_reason: String(fd.get("reason")) });
          if (error) throw error;
          toast(t("Vente et commissions annulées.", "Sale and commissions cancelled."));
          closeModal();
          await loadAll();
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "add-admin") {
      openModal(t("Ajouter un administrateur", "Add administrator"), (
        '<p class="adm-muted">' + esc(t("La personne doit d’abord créer un compte FinTrack Pro classique avec son propre e-mail.", "The person must first create a standard FinTrack Pro account with their own email.")) + '</p>' +
        '<form id="admAddMemForm">' +
          '<div class="adm-field"><label>E-mail</label><input type="email" name="email" required placeholder="collaborateur@email.com"></div>' +
          '<div class="adm-field"><label>' + esc(t("Rôle", "Role")) + '</label><select name="role"><option value="admin">admin</option><option value="support">support</option><option value="owner">owner</option></select></div>' +
          '<div class="adm-field"><label>' + esc(t("Note", "Note")) + '</label><input name="notes"></div>' +
          '<button type="submit" class="adm-btn primary block">' + esc(t("Accorder l’accès", "Grant access")) + '</button>' +
        '</form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admAddMemForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          const { error } = await sb.rpc("fintrack_admin_add_member", { p_email: String(fd.get("email")), p_role: String(fd.get("role")), p_notes: String(fd.get("notes") || "") });
          if (error) throw error;
          toast(t("Accès administrateur ajouté !", "Administrator access added!"));
          closeModal();
          await loadAll();
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "revoke-admin") {
      const email = actBtn.getAttribute("data-email") || "";
      openModal(t("Retirer l’accès administrateur", "Revoke admin access"), (
        '<p class="adm-muted">' + esc(t("Révocation immédiate côté serveur pour ", "Immediate server-side revocation for ")) + '<b>' + esc(email) + '</b>. ' + esc(t("Son compte chauffeur personnel reste intact.", "Their personal driver account remains intact.")) + '</p>' +
        '<form id="admRevForm"><div class="adm-field"><label>' + esc(t("Motif", "Reason")) + '</label><input name="reason" required></div>' +
        '<button type="submit" class="adm-btn danger block">' + esc(t("Confirmer la révocation", "Confirm revocation")) + '</button></form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admRevForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = String(new FormData(e.currentTarget).get("reason") || "");
        try {
          const { error } = await sb.rpc("fintrack_admin_revoke_member", { p_user_id: uid, p_reason: reason });
          if (error) throw error;
          toast(t("Accès admin retiré.", "Admin access revoked."));
          closeModal();
          await loadAll();
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    }
  });

  document.addEventListener("input", (ev) => {
    if (ev.target && ev.target.id === "admSearch") {
      filterQ = ev.target.value;
      const pos = ev.target.selectionStart;
      renderContent();
      const next = document.getElementById("admSearch");
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
    }
  });
  document.addEventListener("change", (ev) => {
    if (ev.target && ev.target.id === "admStatusFilter") {
      filterSt = ev.target.value;
      renderContent();
    }
  });

  document.getElementById("admRefreshBtn")?.addEventListener("click", () => loadAll());
  document.getElementById("admLangBtn")?.addEventListener("click", () => {
    lang = lang === "fr" ? "en" : "fr";
    try { localStorage.setItem(LANG_KEY, lang); } catch (_) {}
    renderNav();
    renderContent();
  });
  document.getElementById("admLogoutBtn")?.addEventListener("click", async () => {
    try { await sb.auth.signOut({ scope: "local" }); } catch (_) {}
    location.href = "index.html";
  });

  init();
})();
