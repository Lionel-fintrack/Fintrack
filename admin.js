/* FinTrack Pro — Espace Administration sécurisé (v1 / Étape 3)
   - Aucune clé service_role côté navigateur.
   - Vérification de rôle 100 % côté serveur (fintrack_admins + RLS + RPC security definer).
   - Double authentification Google Authenticator (TOTP / aal2) intégrée. */
(function () {
  "use strict";

  const SUPABASE_URL = "https://cimzdqtwtdzbjqnddtlj.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_3ml9dcpSYp7P_nwOfGLa8A_wiKeIz_I";
  const EDGE_ADMIN_URL = SUPABASE_URL + "/functions/v1/fintrack-admin-actions";
  const EDGE_PUSH_URL = SUPABASE_URL + "/functions/v1/web-push-send";
  const LANG_KEY = "vtc_proto_v1_lang";
  const SPACE_KEY = "ft_active_space";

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
  let finPeriod = "month";
  let finRefDate = new Date().toISOString().slice(0, 10);
  let finData = null;
  let finLoading = false;
  let finError = "";
  // Étape 5 — Messagerie
  let msgTemplates = [];
  let msgThreads = [];
  let msgLoading = false;
  let msgError = "";
  // Étape 6 — Partenaires & Commissions
  let partnersList = [];
  let commList = [];
  let commFilter = "all";
  let partLoading = false;
  let partError = "";
  // Étape 7 — Santé, Annonces, Avis, Erreurs & Paramètres
  let healthData = null;
  let annList = [];
  let fbList = [];
  let errList = [];
  let settingsData = null;
  let healthLoading = false;
  let healthError = "";
  // Étape 10 — Passerelles de paiement multi-prestataires (Fapshi Live + Jèko préparé)
  let paymentProviders = [];
  let paymentTxs = [];

  const EXP_CATS = {
    ads: { fr: "Publicité", en: "Advertising" },
    travel: { fr: "Déplacements", en: "Travel" },
    mobile_money_fees: { fr: "Frais Mobile Money", en: "Mobile Money fees" },
    hosting: { fr: "Hébergement", en: "Hosting" },
    ai: { fr: "Intelligence artificielle", en: "AI" },
    other: { fr: "Autre", en: "Other" },
  };
  const FIXED_PERIODS = {
    monthly: { fr: "Mensuelle", en: "Monthly" },
    quarterly: { fr: "Trimestrielle", en: "Quarterly" },
    annual: { fr: "Annuelle", en: "Annual" },
  };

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
  function saveActiveSpace(space) {
    try {
      if (space === "admin" || space === "driver") localStorage.setItem(SPACE_KEY, space);
      else localStorage.removeItem(SPACE_KEY);
    } catch (_) {}
  }
  function closePopovers() {
    const np = document.getElementById("admNotifPanel");
    const sp = document.getElementById("admSearchPanel");
    if (np) np.hidden = true;
    if (sp) sp.hidden = true;
  }
  function togglePopover(id) {
    const target = document.getElementById(id);
    if (!target) return;
    const willOpen = target.hidden;
    closePopovers();
    target.hidden = !willOpen;
    if (willOpen && id === "admNotifPanel") renderNotifPanel();
    if (willOpen && id === "admSearchPanel") {
      const inp = document.getElementById("admGlobalSearchInput");
      if (inp) {
        inp.placeholder = t("Nom, e-mail, téléphone, N° reçu, action…", "Name, email, phone, receipt #, action…");
        renderGlobalSearch(inp.value);
        setTimeout(() => { try { inp.focus(); } catch (_) {} }, 20);
      }
    }
  }
  async function performSignOut() {
    closePopovers();
    closeModal();
    saveActiveSpace(null);
    try {
      if (sb && sb.auth) await sb.auth.signOut({ scope: "local" });
    } catch (_) {}
    location.replace("index.html");
  }
  function openLogoutModal() {
    closePopovers();
    openModal(
      t("Déconnexion de l’administration", "Sign out of Administration"),
      '<p class="adm-muted" style="margin:0 0 16px">' +
        esc(t(
          "Voulez-vous vous déconnecter de l’espace Administrateur ? Pour ouvrir votre espace chauffeur, vous devrez vous reconnecter.",
          "Do you want to sign out of the Administrator space? To open your driver space, you will need to sign in again."
        )) +
      '</p>' +
      '<div style="display:grid;gap:8px">' +
        '<button type="button" class="adm-btn danger block" id="admLogoutConfirmBtn">' + esc(t("Oui, se déconnecter", "Yes, sign out")) + '</button>' +
        '<button type="button" class="adm-btn block" data-adm-close>' + esc(t("Rester connecté", "Stay signed in")) + '</button>' +
      '</div>'
    );
    document.getElementById("admLogoutConfirmBtn")?.addEventListener("click", () => performSignOut());
  }
  function showShell() {
    document.getElementById("admGate").hidden = true;
    document.getElementById("admShell").hidden = false;
    saveActiveSpace("admin");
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
  function paymentMethodLabel(m) {
    if (m === "cash") return t("Espèces", "Cash");
    if (m === "bank") return t("Virement bancaire", "Bank transfer");
    if (m === "other") return t("Autre", "Other");
    return "Mobile Money";
  }
  function buildWhatsAppReceiptUrl(sale) {
    const lines = [
      "FinTrack Pro — Reçu d'abonnement",
      "N° : " + (sale.receipt_number || "—"),
      "Client : " + (sale.user_name || sale.user_email || "Chauffeur"),
      "Formule : " + planLabel(sale.plan) + " (+" + (sale.days_added || 0) + " jours)",
      "Montant : " + fmtMoney(sale.amount_xaf),
      "Mode : " + paymentMethodLabel(sale.payment_method),
      sale.payment_ref ? "Réf. : " + sale.payment_ref : "",
      "Date : " + fmtDate(sale.paid_at, true),
      "Merci pour votre confiance !",
    ].filter(Boolean).join("\n");
    const phone = String(sale.user_phone || "").replace(/\D/g, "");
    const base = phone ? "https://wa.me/" + phone : "https://wa.me/";
    return base + "?text=" + encodeURIComponent(lines);
  }
  function downloadSaleReceiptHtml(sale) {
    if (!sale) return;
    const rcpt = sale.receipt_number || "recu";
    const safeName = String(rcpt).replace(/[^A-Za-z0-9_-]/g, "_");
    const isCancelled = sale.status === "cancelled";
    const html = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Reçu ' + esc(rcpt) + ' — FinTrack Pro</title>' +
      '<style>body{font-family:Arial,sans-serif;background:#f4f6fb;margin:0;padding:24px;color:#0B1F4B}' +
      '.sheet{max-width:560px;margin:0 auto;background:#fff;border:1px solid #DDE3F0;border-radius:16px;padding:28px}' +
      '.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #F5B000;padding-bottom:16px;margin-bottom:18px}' +
      '.brand{font-size:22px;font-weight:800;color:#0B1F4B}.sub{font-size:12px;color:#56627F;margin-top:4px}' +
      '.badge{display:inline-block;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:700;background:' + (isCancelled ? '#FEE2E2;color:#991B1B' : '#DCFCE7;color:#166534') + '}' +
      '.num{font-size:18px;font-weight:800;text-align:right}.row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #EEF1F7;font-size:14px}' +
      '.row span{color:#56627F}.row b{text-align:right}.total{display:flex;justify-content:space-between;align-items:center;margin-top:18px;padding:14px 16px;background:#0B1F4B;color:#fff;border-radius:12px;font-size:18px;font-weight:800}' +
      '.foot{margin-top:20px;font-size:12px;color:#56627F;line-height:1.5;text-align:center}' +
      '.printbtn{display:block;width:100%;max-width:560px;margin:0 auto 14px;padding:12px 16px;background:#0B1F4B;color:#fff;border:0;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer}' +
      '@media print{body{background:#fff;padding:0}.sheet{border:0;box-shadow:none}.printbtn{display:none}}</style></head>' +
      '<body><button type="button" class="printbtn" onclick="window.print()">Imprimer / Enregistrer en PDF</button>' +
      '<div class="sheet">' +
        '<div class="top"><div><div class="brand">FinTrack Pro</div><div class="sub">Project Achievement Consulting<br>Yaoundé (Odza), BP 4320 — Cameroun<br>lionelngidjo@gmail.com · +237 686 939 143</div></div>' +
        '<div><div class="num">' + esc(rcpt) + '</div><div style="text-align:right;margin-top:6px"><span class="badge">' + esc(isCancelled ? "ANNULÉ / REMBOURSÉ" : "PAYÉ — VALIDE") + '</span></div></div></div>' +
        '<h2 style="margin:0 0 12px;font-size:16px">Reçu d’abonnement FinTrack Pro</h2>' +
        '<div class="row"><span>Chauffeur / Client</span><b>' + esc(sale.user_name || "Chauffeur") + '</b></div>' +
        '<div class="row"><span>E-mail</span><b>' + esc(sale.user_email || "—") + '</b></div>' +
        (sale.user_phone ? '<div class="row"><span>Téléphone</span><b>' + esc(sale.user_phone) + '</b></div>' : '') +
        '<div class="row"><span>Formule activée</span><b>' + esc(planLabel(sale.plan)) + ' (+' + esc(sale.days_added || 0) + ' jours)</b></div>' +
        (sale.expires_at ? '<div class="row"><span>Nouvelle expiration</span><b>' + esc(fmtDate(sale.expires_at, false)) + '</b></div>' : '') +
        '<div class="row"><span>Mode de paiement</span><b>' + esc(paymentMethodLabel(sale.payment_method)) + '</b></div>' +
        (sale.payment_ref ? '<div class="row"><span>Référence paiement</span><b>' + esc(sale.payment_ref) + '</b></div>' : '') +
        '<div class="row"><span>Date de paiement</span><b>' + esc(fmtDate(sale.paid_at, true)) + '</b></div>' +
        (isCancelled && sale.cancel_reason ? '<div class="row"><span>Motif d’annulation</span><b>' + esc(sale.cancel_reason) + '</b></div>' : '') +
        '<div class="total"><span>Montant reçu</span><span>' + esc(fmtMoney(sale.amount_xaf)) + '</span></div>' +
        '<div class="foot">Ce reçu atteste l’activation manuelle ou enregistrée de votre abonnement FinTrack Pro.<br>Merci pour votre confiance !</div>' +
      '</div></body></html>';
    const blob = new Blob([html], { type: "text/html;charset=utf-8;" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = "recu-" + safeName + ".html";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t("Reçu téléchargé : ouvrez-le pour l’envoyer ou l’enregistrer en PDF.", "Receipt downloaded: open it to share or save as PDF."), 4200);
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
      saveActiveSpace(null);
      showGate(
        t("Accès refusé", "Access denied"),
        t("Ce compte n’a pas les droits administrateur. Déconnectez-vous pour revenir à la connexion.", "This account does not have administrator permissions. Sign out to return to login."),
        '<button type="button" class="adm-btn danger block" data-adm-logout-now>' + esc(t("Se déconnecter", "Sign out")) + '</button>'
      );
      return;
    }
    myRole = String(roleData);
    saveActiveSpace("admin");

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
          '<button type="button" class="adm-btn block" data-adm-logout-now>' + esc(t("Se déconnecter", "Sign out")) + '</button>' +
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
          '<button type="button" class="adm-btn block" data-adm-logout-now>' + esc(t("Se déconnecter", "Sign out")) + '</button>' +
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
      '<div style="margin-top:10px"><button type="button" class="adm-btn block" data-adm-logout-now>' + esc(t("Se déconnecter", "Sign out")) + '</button></div>'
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

  function computeAlerts() {
    const k = dash?.kpis || {};
    const items = [];
    if (Number(k.unread_messages) > 0) {
      items.push({
        count: Number(k.unread_messages),
        title: t("Messages non lus", "Unread messages"),
        sub: t("Ouvrir la messagerie", "Open messages"),
        goto: "messages",
        warn: true,
      });
    }
    if (Number(k.trials_ending_3d) > 0) {
      items.push({
        count: Number(k.trials_ending_3d),
        title: t("Essais finissant sous 3 jours", "Trials ending in < 3 days"),
        sub: t("Voir les comptes en essai", "View trial accounts"),
        filter: "trial",
        warn: true,
      });
    }
    if (Number(k.subs_renew_7d) > 0) {
      items.push({
        count: Number(k.subs_renew_7d),
        title: t("Abonnements à renouveler (< 7 j)", "Subscriptions renewing (< 7d)"),
        sub: t("Voir les abonnés actifs", "View active subscribers"),
        filter: "active",
        warn: true,
      });
    }
    if ((myRole === "owner" || myRole === "admin") && Number(k.commissions_to_pay_xaf) > 0) {
      items.push({
        count: 1,
        badgeText: fmtMoney(k.commissions_to_pay_xaf),
        title: t("Commissions dues à régler", "Commissions due for payout"),
        sub: t("Ouvrir l’onglet Partenaires", "Open Partners tab"),
        goto: "partners",
        warn: true,
      });
    }
    if (Number(k.blocked_count) > 0) {
      items.push({
        count: Number(k.blocked_count),
        title: t("Comptes suspendus / bannis", "Suspended / banned accounts"),
        sub: t("Consulter la liste bloquée", "Review blocked accounts"),
        filter: "blocked",
        warn: false,
      });
    }
    return items;
  }

  function updateNotifBadge() {
    const dot = document.getElementById("admNotifDot");
    if (!dot) return;
    const total = computeAlerts().reduce((acc, it) => acc + (Number(it.count) || 0), 0);
    if (total > 0) {
      dot.textContent = total > 99 ? "99+" : String(total);
      dot.hidden = false;
    } else {
      dot.textContent = "";
      dot.hidden = true;
    }
  }

  function renderNotifPanel() {
    const titleEl = document.getElementById("admNotifTitle");
    if (titleEl) titleEl.textContent = t("Alertes & notifications", "Alerts & notifications");
    const body = document.getElementById("admNotifBody");
    if (!body) return;
    const alerts = computeAlerts();
    if (!alerts.length) {
      body.innerHTML = '<p class="adm-muted" style="margin:6px 0">' + esc(t("Aucune alerte prioritaire pour le moment.", "No priority alerts right now.")) + '</p>';
      return;
    }
    body.innerHTML = '<div class="adm-list">' + alerts.map((a) => {
      const attr = a.goto ? 'data-adm-goto="' + esc(a.goto) + '"' : 'data-adm-filter="' + esc(a.filter) + '"';
      return (
        '<button type="button" class="adm-todo ' + (a.warn ? "warn" : "") + '" ' + attr + ' style="width:100%">' +
          '<strong style="font-size:15px">' + esc(a.badgeText || a.count) + ' — ' + esc(a.title) + '</strong>' +
          '<span>' + esc(a.sub) + '</span>' +
        '</button>'
      );
    }).join("") + '</div>';
  }

  function renderGlobalSearch(rawQuery) {
    const titleEl = document.getElementById("admSearchTitle");
    if (titleEl) titleEl.textContent = t("Recherche rapide", "Quick search");
    const box = document.getElementById("admGlobalSearchResults");
    if (!box) return;
    const q = String(rawQuery || "").trim().toLowerCase();
    if (!q) {
      box.innerHTML = '<p class="adm-muted" style="margin:4px 0">' + esc(t("Tapez un nom, e-mail, téléphone, numéro de reçu ou action d’audit.", "Type a name, email, phone, receipt number, or audit action.")) + '</p>';
      return;
    }
    const drivers = (dash?.users || []).filter((u) =>
      [u.full_name, u.email, u.phone, u.city, u.country].some((v) => String(v || "").toLowerCase().includes(q))
    ).slice(0, 6);
    const sales = (myRole === "owner" || myRole === "admin")
      ? salesList.filter((s) =>
          [s.receipt_number, s.payment_ref, s.user_email, s.user_name].some((v) => String(v || "").toLowerCase().includes(q))
        ).slice(0, 5)
      : [];
    const audits = myRole === "owner"
      ? auditList.filter((a) =>
          [a.action, a.reason, a.actor_email].some((v) => String(v || "").toLowerCase().includes(q))
        ).slice(0, 4)
      : [];

    if (!drivers.length && !sales.length && !audits.length) {
      box.innerHTML = '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucun résultat.", "No results.")) + '</p>';
      return;
    }

    const parts = [];
    if (drivers.length) {
      parts.push('<div class="adm-muted" style="font-weight:700">' + esc(t("Chauffeurs", "Drivers")) + '</div>');
      drivers.forEach((u) => {
        parts.push(
          '<button type="button" class="adm-item" data-adm-search-driver="' + esc(u.user_id) + '" style="text-align:left;width:100%;padding:10px 12px">' +
            '<div class="adm-item-top"><div class="adm-item-title">' + esc(u.full_name || u.email) + '</div>' +
            '<span class="adm-pill ' + esc(u.effective_status) + '">' + esc(statusLabel(u.effective_status)) + '</span></div>' +
            '<div class="adm-item-sub">' + esc(u.email) + (u.phone ? " · " + esc(u.phone) : "") + '</div>' +
          '</button>'
        );
      });
    }
    if (sales.length) {
      parts.push('<div class="adm-muted" style="font-weight:700;margin-top:6px">' + esc(t("Ventes & Reçus", "Sales & Receipts")) + '</div>');
      sales.forEach((s) => {
        parts.push(
          '<button type="button" class="adm-item" data-adm-goto="sales" style="text-align:left;width:100%;padding:10px 12px">' +
            '<div class="adm-item-top"><div class="adm-item-title">' + esc(s.receipt_number || "—") + ' · ' + esc(fmtMoney(s.amount_xaf)) + '</div>' +
            '<span class="adm-pill ' + esc(s.status) + '">' + esc(statusLabel(s.status)) + '</span></div>' +
            '<div class="adm-item-sub">' + esc(s.user_name || "") + ' (' + esc(s.user_email || "") + ')</div>' +
          '</button>'
        );
      });
    }
    if (audits.length) {
      parts.push('<div class="adm-muted" style="font-weight:700;margin-top:6px">' + esc(t("Journal d’audit", "Audit log")) + '</div>');
      audits.forEach((a) => {
        parts.push(
          '<button type="button" class="adm-item" data-adm-goto="team" style="text-align:left;width:100%;padding:10px 12px">' +
            '<div class="adm-item-title">' + esc(a.action) + '</div>' +
            '<div class="adm-item-sub">' + esc(a.actor_email || "") + (a.reason ? " · " + esc(a.reason) : "") + '</div>' +
          '</button>'
        );
      });
    }
    box.innerHTML = parts.join("");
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
    document.getElementById("admLogoutBtn").textContent = t("Déconnexion", "Sign out");

    const notifBtn = document.getElementById("admNotifBtn");
    if (notifBtn) { notifBtn.setAttribute("aria-label", t("Notifications", "Notifications")); notifBtn.title = t("Notifications", "Notifications"); }
    const searchBtn = document.getElementById("admSearchBtn");
    if (searchBtn) { searchBtn.setAttribute("aria-label", t("Rechercher", "Search")); searchBtn.title = t("Rechercher", "Search"); }
    const refreshBtn = document.getElementById("admRefreshBtn");
    if (refreshBtn) {
      const rLabel = loading ? t("Chargement…", "Loading…") : t("Actualiser", "Refresh");
      refreshBtn.setAttribute("aria-label", rLabel);
      refreshBtn.setAttribute("aria-busy", loading ? "true" : "false");
      refreshBtn.title = rLabel;
      refreshBtn.disabled = loading;
      refreshBtn.style.opacity = loading ? ".5" : "";
    }
    const logoutTopBtn = document.getElementById("admLogoutTopBtn");
    if (logoutTopBtn) { logoutTopBtn.setAttribute("aria-label", t("Se déconnecter", "Sign out")); logoutTopBtn.title = t("Se déconnecter", "Sign out"); }

    updateNotifBadge();
    const np = document.getElementById("admNotifPanel");
    if (np && !np.hidden) renderNotifPanel();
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
        tasks.push(sb.rpc("fintrack_admin_list_payment_providers").then((r) => { if (!r.error && Array.isArray(r.data)) paymentProviders = r.data; }));
        tasks.push(sb.rpc("fintrack_admin_list_payment_transactions", { p_limit: 100 }).then((r) => { if (!r.error && Array.isArray(r.data)) paymentTxs = r.data; }));
        tasks.push(loadFinance(false));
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

  function expCatLabel(cat) {
    const it = EXP_CATS[cat];
    return it ? (lang === "en" ? it.en : it.fr) : (cat || "—");
  }
  function fixedPeriodLabel(p) {
    const it = FIXED_PERIODS[p];
    return it ? (lang === "en" ? it.en : it.fr) : (p || "—");
  }
  function shiftIsoDate(period, iso, delta) {
    const parts = String(iso || "").split("-").map(Number);
    const d = (parts.length === 3 && parts[0])
      ? new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]))
      : new Date();
    if (period === "day") d.setUTCDate(d.getUTCDate() + delta);
    else if (period === "week") d.setUTCDate(d.getUTCDate() + delta * 7);
    else if (period === "month") d.setUTCMonth(d.getUTCMonth() + delta);
    else if (period === "year") d.setUTCFullYear(d.getUTCFullYear() + delta);
    return d.toISOString().slice(0, 10);
  }
  function formatPeriodRange(fd) {
    if (!fd) return finRefDate;
    const locale = lang === "en" ? "en-GB" : "fr-FR";
    const parse = (s) => {
      const [y, m, dd] = String(s).split("-").map(Number);
      return new Date(Date.UTC(y, m - 1, dd, 12));
    };
    if (fd.period === "day") {
      return parse(fd.start_date).toLocaleDateString(locale, { weekday: "short", day: "2-digit", month: "long", year: "numeric", timeZone: "UTC" });
    }
    if (fd.period === "week") {
      return parse(fd.start_date).toLocaleDateString(locale, { day: "2-digit", month: "short", timeZone: "UTC" }) +
        " – " + parse(fd.end_date).toLocaleDateString(locale, { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
    }
    if (fd.period === "year") {
      return String(parse(fd.start_date).getUTCFullYear());
    }
    return parse(fd.start_date).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
  }

  async function loadFinance(rerender = true) {
    if (myRole !== "owner" && myRole !== "admin") return;
    finLoading = true;
    finError = "";
    if (rerender && tab === "finance") renderContent();
    try {
      const { data, error } = await sb.rpc("fintrack_admin_finance_summary", {
        p_period: finPeriod,
        p_ref_date: finRefDate,
      });
      if (error) throw error;
      finData = data;
    } catch (e) {
      finData = null;
      finError = e?.message || t("Impossible de charger les finances.", "Could not load finance summary.");
    } finally {
      finLoading = false;
      if (rerender && tab === "finance") renderContent();
    }
  }

  async function compressReceiptImage(file) {
    if (!file) return null;
    if (file.type === "application/pdf") {
      if (file.size > 5 * 1024 * 1024) throw new Error(t("PDF trop lourd (max 5 Mo).", "PDF too large (max 5 MB)."));
      return { blob: file, ext: "pdf", contentType: "application/pdf" };
    }
    if (!String(file.type || "").startsWith("image/")) {
      throw new Error(t("Format non pris en charge (image ou PDF uniquement).", "Unsupported file format (image or PDF only)."));
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(t("Lecture du fichier impossible.", "Could not read file.")));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error(t("Image invalide.", "Invalid image.")));
        img.onload = () => {
          const maxDim = 1280;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > maxDim || h > maxDim) {
            const ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) { resolve({ blob: file, ext: "jpg", contentType: file.type }); return; }
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob((blob) => {
            if (!blob) { reject(new Error(t("Compression impossible.", "Compression failed."))); return; }
            resolve({ blob, ext: "jpg", contentType: "image/jpeg" });
          }, "image/jpeg", 0.72);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function uploadReceiptToBucket(file) {
    const packed = await compressReceiptImage(file);
    if (!packed) return null;
    if (packed.blob.size > 5 * 1024 * 1024) {
      throw new Error(t("Fichier compressé encore trop lourd (max 5 Mo).", "Compressed file still too large (max 5 MB)."));
    }
    const ym = new Date().toISOString().slice(0, 7);
    const id = (crypto && crypto.randomUUID) ? crypto.randomUUID() : (Date.now() + "-" + Math.random().toString(36).slice(2, 10));
    const path = "expenses/" + ym + "/" + id + "." + packed.ext;
    const { error } = await sb.storage.from("admin-receipts").upload(path, packed.blob, {
      contentType: packed.contentType,
      upsert: false,
    });
    if (error) throw error;
    return path;
  }

  async function openReceiptPreview(path) {
    if (!path) return;
    openModal(t("Justificatif privé", "Private receipt"), '<p class="adm-muted">' + esc(t("Génération du lien sécurisé…", "Generating secure link…")) + '</p>');
    try {
      const { data, error } = await sb.storage.from("admin-receipts").createSignedUrl(path, 120);
      if (error || !data?.signedUrl) throw (error || new Error(t("Lien indisponible.", "Link unavailable.")));
      const isPdf = /\.pdf($|\?)/i.test(path);
      const body = isPdf
        ? '<p class="adm-muted" style="margin:0 0 12px">' + esc(t("Lien temporaire privé (valable 2 minutes).", "Private temporary link (valid 2 minutes).")) + '</p>' +
          '<a class="adm-btn primary block" href="' + esc(data.signedUrl) + '" target="_blank" rel="noopener">' + esc(t("Ouvrir le PDF", "Open PDF")) + '</a>'
        : '<img class="adm-receipt-img" src="' + esc(data.signedUrl) + '" alt="' + esc(t("Justificatif", "Receipt")) + '">' +
          '<p class="adm-muted" style="margin:10px 0 0">' + esc(t("Lien privé temporaire (expire dans 2 minutes).", "Temporary private link (expires in 2 minutes).")) + '</p>';
      document.getElementById("admModalCard").innerHTML =
        '<div class="adm-modal-head"><h3>' + esc(t("Justificatif privé", "Private receipt")) + '</h3>' +
        '<button type="button" class="adm-close" data-adm-close aria-label="Fermer">×</button></div>' + body;
    } catch (e) {
      document.getElementById("admModalCard").innerHTML =
        '<div class="adm-modal-head"><h3>' + esc(t("Justificatif privé", "Private receipt")) + '</h3>' +
        '<button type="button" class="adm-close" data-adm-close aria-label="Fermer">×</button></div>' +
        '<div class="adm-err">' + esc(e.message) + '</div>';
    }
  }

  function renderFinance() {
    if (myRole !== "owner" && myRole !== "admin") {
      return '<div class="adm-card"><p class="adm-muted">' + esc(t("Accès réservé aux rôles owner et admin.", "Restricted to owner and admin roles.")) + '</p></div>';
    }

    const tabsHtml = [
      ["day", t("Jour", "Day")],
      ["week", t("Semaine", "Week")],
      ["month", t("Mois", "Month")],
      ["year", t("Année", "Year")],
    ].map(([id, lbl]) =>
      '<button type="button" data-adm-fin-period="' + id + '" class="' + (finPeriod === id ? "on" : "") + '">' + esc(lbl) + '</button>'
    ).join("");

    const periodBar =
      '<div class="adm-period-bar">' +
        '<div class="adm-period-tabs" role="tablist" aria-label="Période">' + tabsHtml + '</div>' +
        '<div class="adm-period-nav">' +
          '<button type="button" data-adm-fin-shift="-1" aria-label="Précédent">‹</button>' +
          '<span class="adm-period-label">' + esc(formatPeriodRange(finData)) + '</span>' +
          '<button type="button" data-adm-fin-shift="1" aria-label="Suivant">›</button>' +
          '<button type="button" data-adm-fin-today style="width:auto;padding:0 10px;font-size:12px">' + esc(t("Aujourd’hui", "Today")) + '</button>' +
        '</div>' +
      '</div>';

    if (finLoading && !finData) {
      return periodBar + '<div class="adm-card"><p class="adm-muted">' + esc(t("Calcul des finances en cours…", "Calculating finances…")) + '</p></div>';
    }
    if (finError) {
      return periodBar +
        '<div class="adm-card"><div class="adm-err">' + esc(finError) + '</div>' +
        '<p class="adm-muted" style="margin-top:10px">' + esc(t("Vérifiez que fintrack-admin-step4.sql a bien été exécuté dans Supabase → SQL Editor.", "Please verify that fintrack-admin-step4.sql has been executed in Supabase → SQL Editor.")) + '</p></div>';
    }
    if (!finData) {
      return periodBar + '<div class="adm-card"><p class="adm-muted">' + esc(t("Aucune donnée financière.", "No financial data.")) + '</p></div>';
    }

    const d = finData;
    const net = Number(d.net_profit_xaf) || 0;
    const isNeg = net < 0;
    const be = d.break_even || {};
    const bePct = Math.max(0, Math.min(100, Number(be.progress_pct) || 0));
    const commAi = (Number(d.commissions_xaf) || 0) + (Number(d.ai_estimated_cost_xaf) || 0);

    // Chart bars
    const series = d.series || [];
    const maxVal = Math.max(1, ...series.map((s) => Math.max(Number(s.revenue_xaf) || 0, Number(s.cost_xaf) || 0)));
    const chartHtml = series.length ? (
      '<div class="adm-card"><h2>' + esc(t("Encaissements vs Coûts totaux", "Revenue vs Total costs")) + '</h2>' +
        '<div class="adm-chart-wrap"><div class="adm-chart">' +
          series.map((s) => {
            const rh = Math.max(2, Math.round(((Number(s.revenue_xaf) || 0) / maxVal) * 116));
            const ch = Math.max(2, Math.round(((Number(s.cost_xaf) || 0) / maxVal) * 116));
            const tip = s.key + " — +" + fmtMoney(s.revenue_xaf) + " / -" + fmtMoney(s.cost_xaf);
            return (
              '<div class="adm-chart-col" title="' + esc(tip) + '">' +
                '<div class="adm-chart-bars">' +
                  '<span class="adm-bar-rev" style="height:' + (Number(s.revenue_xaf) > 0 ? rh : 2) + 'px"></span>' +
                  '<span class="adm-bar-cost" style="height:' + (Number(s.cost_xaf) > 0 ? ch : 2) + 'px"></span>' +
                '</div>' +
                '<span class="adm-chart-lbl">' + esc(s.label) + '</span>' +
              '</div>'
            );
          }).join("") +
        '</div></div>' +
        '<div class="adm-chart-legend">' +
          '<span><i style="background:var(--pos)"></i>' + esc(t("Encaissements", "Revenue")) + '</span>' +
          '<span><i style="background:var(--neg)"></i>' + esc(t("Coûts (variables + fixes proratisés + commissions)", "Costs (variable + prorated fixed + commissions)")) + '</span>' +
        '</div>' +
      '</div>'
    ) : "";

    // Category breakdown
    const catMap = d.expenses_by_category || {};
    const maxCat = Math.max(1, ...Object.keys(EXP_CATS).map((k) => Number(catMap[k]) || 0));
    const catBarsHtml = Object.keys(EXP_CATS).map((k) => {
      const val = Number(catMap[k]) || 0;
      const pct = val > 0 ? Math.max(3, Math.round((val / maxCat) * 100)) : 0;
      return '<div class="adm-bar-row"><span>' + esc(expCatLabel(k)) + '</span><div class="adm-track"><i style="width:' + pct + '%;background:var(--navy)"></i></div><b style="width:auto;min-width:86px;text-align:right;font-size:12px">' + esc(fmtMoney(val)) + '</b></div>';
    }).join("");

    // Variable expenses list
    const expList = d.expenses || [];
    const expHtml = expList.length ? expList.map((e) => (
      '<div class="adm-item">' +
        '<div class="adm-item-top">' +
          '<div>' +
            '<div class="adm-item-title">' + esc(expCatLabel(e.category)) + ' · ' + esc(fmtMoney(e.amount_xaf)) + '</div>' +
            '<div class="adm-item-sub">' + esc(fmtDate(e.expense_date + "T12:00:00Z", false)) + (e.note ? " — " + esc(e.note) : "") + '</div>' +
          '</div>' +
          (e.receipt_path ? '<span class="adm-pill info">' + esc(t("Justificatif", "Receipt")) + '</span>' : '') +
        '</div>' +
        '<div class="adm-actions">' +
          (e.receipt_path ? '<button type="button" class="adm-btn sm navy" data-adm-act="view-receipt" data-path="' + esc(e.receipt_path) + '">' + esc(t("Voir justificatif", "View receipt")) + '</button>' : '') +
          '<button type="button" class="adm-btn sm" data-adm-act="edit-expense" data-eid="' + esc(e.id) + '">' + esc(t("Modifier", "Edit")) + '</button>' +
          '<button type="button" class="adm-btn sm danger" data-adm-act="delete-expense" data-eid="' + esc(e.id) + '">' + esc(t("Supprimer", "Delete")) + '</button>' +
        '</div>' +
      '</div>'
    )).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucune dépense variable sur cette période.", "No variable expenses in this period.")) + '</p>';

    // Fixed costs list
    const fcList = d.fixed_costs || [];
    const fcHtml = fcList.length ? fcList.map((fc) => (
      '<div class="adm-item">' +
        '<div class="adm-item-top">' +
          '<div>' +
            '<div class="adm-item-title">' + esc(fc.label) + ' · ' + esc(fmtMoney(fc.amount_xaf)) + ' <span class="adm-muted">(' + esc(fixedPeriodLabel(fc.periodicity)) + ')</span></div>' +
            '<div class="adm-item-sub">' +
              esc(t("Début", "Start")) + " : " + esc(fc.start_date) +
              (fc.end_date ? " · " + esc(t("Fin", "End")) + " : " + esc(fc.end_date) : " · " + esc(t("Sans date de fin", "No end date"))) +
              (fc.notes ? " — " + esc(fc.notes) : "") +
            '</div>' +
          '</div>' +
          '<span class="adm-pill ' + (fc.is_active ? "active" : "cancelled") + '">' + (fc.is_active ? t("Active", "Active") : t("En pause", "Paused")) + '</span>' +
        '</div>' +
        '<div class="adm-meta">' +
          '<span>' + esc(t("Prorata période", "Period prorated")) + ' : <b>' + esc(fmtMoney(fc.prorated_xaf)) + '</b></span>' +
          '<span>' + esc(t("Jours actifs", "Active days")) + ' : <b>' + esc(fc.active_days || 0) + ' / ' + esc(d.days_count || 0) + '</b></span>' +
          '<span>' + esc(t("Coût / jour", "Daily rate")) + ' : <b>' + esc(Math.round(Number(fc.daily_rate_ref_xaf) || 0).toLocaleString(lang === "en" ? "en-GB" : "fr-FR")) + ' FCFA/j</b></span>' +
        '</div>' +
        '<div class="adm-actions">' +
          '<button type="button" class="adm-btn sm" data-adm-act="edit-fixed" data-fid="' + esc(fc.id) + '">' + esc(t("Modifier", "Edit")) + '</button>' +
          '<button type="button" class="adm-btn sm ' + (fc.is_active ? "danger" : "navy") + '" data-adm-act="toggle-fixed" data-fid="' + esc(fc.id) + '">' + (fc.is_active ? t("Mettre en pause", "Pause") : t("Réactiver", "Resume")) + '</button>' +
        '</div>' +
      '</div>'
    )).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucune charge fixe enregistrée (ex. serveur, nom de domaine, loyer, forfait internet).", "No fixed costs yet (e.g. hosting, domain, rent, internet).")) + '</p>';

    return (
      periodBar +
      '<section class="adm-hero-net ' + (isNeg ? "neg" : "") + '">' +
        '<div class="adm-hero-top">' +
          '<div>' +
            '<div class="adm-hero-eyebrow">' + esc(t("Bénéfice net de la période", "Period net profit")) + ' (' + esc(d.days_count || 1) + ' ' + esc(t("j", "d")) + ')</div>' +
            '<div class="adm-hero-val">' + (net >= 0 ? "+" : "") + esc(fmtMoney(net)) + '</div>' +
          '</div>' +
          '<span class="adm-hero-pill">' + esc(t("Marge", "Margin")) + ' : ' + esc(d.margin_pct || 0) + '%</span>' +
        '</div>' +
        '<div class="adm-hero-breakdown">' +
          '<span>' + esc(t("Encaissements", "Revenue")) + ' : <b>' + esc(fmtMoney(d.revenue_xaf)) + '</b> (' + esc(d.sales_count || 0) + ' ' + esc(t("ventes", "sales")) + ')</span>' +
          '<span>− ' + esc(t("Variables", "Variable")) + ' : <b>' + esc(fmtMoney(d.variable_expenses_xaf)) + '</b></span>' +
          '<span>− ' + esc(t("Fixes proratisées", "Prorated fixed")) + ' : <b>' + esc(fmtMoney(d.fixed_costs_prorated_xaf)) + '</b></span>' +
          '<span>− ' + esc(t("Commissions", "Commissions")) + ' : <b>' + esc(fmtMoney(d.commissions_xaf)) + '</b></span>' +
          '<span>− ' + esc(t("IA estimée", "Est. AI")) + ' : <b>' + esc(fmtMoney(d.ai_estimated_cost_xaf)) + '</b></span>' +
        '</div>' +
      '</section>' +
      '<div class="adm-card">' +
        '<h2><span>' + esc(t("Point mort (seuil de rentabilité)", "Break-even point")) + '</span>' +
        '<span class="adm-pill ' + (be.reached ? "active" : "trial") + '">' + (be.reached ? t("Atteint", "Reached") : t("En cours", "In progress")) + '</span></h2>' +
        '<div class="adm-be-track"><i class="adm-be-fill ' + (be.reached ? "ok" : "") + '" style="width:' + bePct + '%"></i></div>' +
        '<div class="adm-meta">' +
          '<span>' + esc(t("Couverture", "Coverage")) + ' : <b>' + esc(bePct) + '%</b></span>' +
          '<span>' + esc(t("Coûts à couvrir", "Costs to cover")) + ' : <b>' + esc(fmtMoney(be.costs_to_cover_xaf)) + '</b></span>' +
          (be.reached
            ? '<span>' + esc(t("Excédent", "Surplus")) + ' : <b style="color:var(--pos)">+' + esc(fmtMoney(be.surplus_xaf)) + '</b></span>'
            : '<span>' + esc(t("Manque", "Missing")) + ' : <b style="color:var(--neg)">' + esc(fmtMoney(be.missing_xaf)) + '</b> (~<b>' + esc(be.subs_needed_more || 0) + '</b> ' + esc(t("abonnements", "subscriptions")) + ')</span>') +
          '<span>' + esc(t("Panier moyen", "Avg ticket")) + ' : <b>' + esc(fmtMoney(be.avg_sale_xaf)) + '</b></span>' +
        '</div>' +
      '</div>' +
      '<div class="adm-kpis">' +
        '<div class="adm-kpi"><span>' + esc(t("Encaissements", "Revenue")) + '</span><strong>' + esc(fmtMoney(d.revenue_xaf)) + '</strong><small>' + esc(d.sales_count || 0) + ' ' + esc(t("ventes valides", "valid sales")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Dépenses variables", "Variable expenses")) + '</span><strong>' + esc(fmtMoney(d.variable_expenses_xaf)) + '</strong><small>' + esc(expList.length) + ' ' + esc(t("écritures", "entries")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Charges fixes proratisées", "Prorated fixed costs")) + '</span><strong>' + esc(fmtMoney(d.fixed_costs_prorated_xaf)) + '</strong><small>' + esc(t("Au jour calendaire réel", "Real calendar days")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Commissions & IA", "Commissions & AI")) + '</span><strong>' + esc(fmtMoney(commAi)) + '</strong><small>' + esc(t("Comm.", "Comm.")) + ' ' + esc(fmtMoney(d.commissions_xaf)) + ' · IA ' + esc(d.ai_requests || 0) + ' req.</small></div>' +
      '</div>' +
      chartHtml +
      '<div class="adm-card">' +
        '<h2><span>' + esc(t("Dépenses variables", "Variable expenses")) + ' (' + expList.length + ')</span>' +
        '<button type="button" class="adm-btn sm primary" data-adm-act="add-expense">' + esc(t("+ Nouvelle dépense", "+ New expense")) + '</button></h2>' +
        '<div class="adm-bars" style="margin-bottom:14px">' + catBarsHtml + '</div>' +
        '<div class="adm-list">' + expHtml + '</div>' +
      '</div>' +
      '<div class="adm-card">' +
        '<h2><span>' + esc(t("Charges fixes proratisées", "Prorated fixed costs")) + ' (' + fcList.length + ')</span>' +
        '<button type="button" class="adm-btn sm primary" data-adm-act="add-fixed">' + esc(t("+ Nouvelle charge fixe", "+ New fixed cost")) + '</button></h2>' +
        '<p class="adm-muted" style="margin:-6px 0 12px">' + esc(t("Proratisé au jour calendaire réel : mois (28/29/30/31 j), trimestre réel (90/91/92 j), année (365/366 j).", "Prorated on real calendar days: month (28/29/30/31d), real quarter (90/91/92d), year (365/366d).")) + '</p>' +
        '<div class="adm-list">' + fcHtml + '</div>' +
      '</div>'
    );
  }

  function openExpenseModal(existing) {
    const isEdit = Boolean(existing && existing.id);
    const today = new Date().toISOString().slice(0, 10);
    openModal(
      isEdit ? t("Modifier la dépense", "Edit expense") : t("Nouvelle dépense variable", "New variable expense"),
      '<form id="admExpForm">' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Date", "Date")) + '</label><input type="date" name="expense_date" value="' + esc(isEdit ? existing.expense_date : (finPeriod === "day" ? finRefDate : today)) + '" required></div>' +
          '<div class="adm-field"><label>' + esc(t("Catégorie", "Category")) + '</label><select name="category">' +
            Object.entries(EXP_CATS).map(([k, v]) => '<option value="' + k + '"' + (isEdit && existing.category === k ? " selected" : "") + '>' + esc(lang === "en" ? v.en : v.fr) + '</option>').join("") +
          '</select></div>' +
        '</div>' +
        '<div class="adm-field"><label>' + esc(t("Montant (FCFA)", "Amount (FCFA)")) + '</label><input type="number" name="amount_xaf" min="0" required value="' + esc(isEdit ? existing.amount_xaf : "") + '"></div>' +
        '<div class="adm-field"><label>' + esc(t("Note / détail", "Note / details")) + '</label><textarea name="note">' + esc(isEdit ? (existing.note || "") : "") + '</textarea></div>' +
        '<div class="adm-field"><label>' + esc(t("Photo de justificatif (privée, compressée auto.)", "Receipt photo (private, auto-compressed)")) + '</label>' +
          '<input type="file" name="receipt" accept="image/*,application/pdf">' +
          '<span class="adm-file-info">' + esc(isEdit && existing.receipt_path ? t("Un justificatif est déjà joint. Choisissez un nouveau fichier pour le remplacer.", "A receipt is already attached. Choose a new file to replace it.") : t("Stockage privé chiffré (bucket admin-receipts). Image ou PDF ≤ 5 Mo.", "Private storage (admin-receipts bucket). Image or PDF ≤ 5 MB.")) + '</span>' +
        '</div>' +
        '<button type="submit" class="adm-btn primary block" id="admExpSubmit">' + esc(isEdit ? t("Enregistrer les modifications", "Save changes") : t("Ajouter la dépense", "Add expense")) + '</button>' +
      '</form>' +
      '<div id="admModalMsg"></div>'
    );
    document.getElementById("admExpForm")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById("admExpSubmit");
      btn.disabled = true;
      const fd = new FormData(ev.currentTarget);
      try {
        let receiptPath = null;
        const file = ev.currentTarget.querySelector('input[name="receipt"]')?.files?.[0];
        if (file) {
          btn.textContent = t("Compression & envoi du reçu…", "Compressing & uploading receipt…");
          receiptPath = await uploadReceiptToBucket(file);
        }
        const { error } = await sb.rpc("fintrack_admin_save_expense", {
          p_id: isEdit ? existing.id : null,
          p_expense_date: String(fd.get("expense_date") || today),
          p_category: String(fd.get("category") || "other"),
          p_amount_xaf: Math.max(0, Math.round(Number(fd.get("amount_xaf")) || 0)),
          p_note: String(fd.get("note") || ""),
          p_receipt_path: receiptPath,
        });
        if (error) throw error;
        toast(isEdit ? t("Dépense mise à jour !", "Expense updated!") : t("Dépense ajoutée !", "Expense added!"));
        closeModal();
        await loadFinance(true);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = isEdit ? t("Enregistrer les modifications", "Save changes") : t("Ajouter la dépense", "Add expense");
        document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  function openFixedCostModal(existing) {
    const isEdit = Boolean(existing && existing.id);
    const today = new Date().toISOString().slice(0, 10);
    openModal(
      isEdit ? t("Modifier la charge fixe", "Edit fixed cost") : t("Nouvelle charge fixe", "New fixed cost"),
      '<form id="admFixedForm">' +
        '<div class="adm-field"><label>' + esc(t("Libellé (ex. Serveur, Nom de domaine, Internet)", "Label (e.g. Hosting, Domain, Internet)")) + '</label><input name="label" required value="' + esc(isEdit ? existing.label : "") + '"></div>' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Montant (FCFA)", "Amount (FCFA)")) + '</label><input type="number" name="amount_xaf" min="0" required value="' + esc(isEdit ? existing.amount_xaf : "") + '"></div>' +
          '<div class="adm-field"><label>' + esc(t("Périodicité", "Periodicity")) + '</label><select name="periodicity">' +
            Object.entries(FIXED_PERIODS).map(([k, v]) => '<option value="' + k + '"' + (isEdit && existing.periodicity === k ? " selected" : "") + '>' + esc(lang === "en" ? v.en : v.fr) + '</option>').join("") +
          '</select></div>' +
        '</div>' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Date de début", "Start date")) + '</label><input type="date" name="start_date" required value="' + esc(isEdit ? existing.start_date : today) + '"></div>' +
          '<div class="adm-field"><label>' + esc(t("Date de fin (optionnel)", "End date (optional)")) + '</label><input type="date" name="end_date" value="' + esc(isEdit && existing.end_date ? existing.end_date : "") + '"></div>' +
        '</div>' +
        '<div class="adm-field"><label>' + esc(t("Notes", "Notes")) + '</label><textarea name="notes">' + esc(isEdit ? (existing.notes || "") : "") + '</textarea></div>' +
        '<button type="submit" class="adm-btn primary block" id="admFixedSubmit">' + esc(isEdit ? t("Enregistrer", "Save") : t("Créer la charge fixe", "Create fixed cost")) + '</button>' +
      '</form>' +
      '<div id="admModalMsg"></div>'
    );
    document.getElementById("admFixedForm")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById("admFixedSubmit");
      btn.disabled = true;
      const fd = new FormData(ev.currentTarget);
      const endVal = String(fd.get("end_date") || "").trim();
      try {
        const { error } = await sb.rpc("fintrack_admin_save_fixed_cost", {
          p_id: isEdit ? existing.id : null,
          p_label: String(fd.get("label") || ""),
          p_amount_xaf: Math.max(0, Math.round(Number(fd.get("amount_xaf")) || 0)),
          p_periodicity: String(fd.get("periodicity") || "monthly"),
          p_start_date: String(fd.get("start_date") || today),
          p_end_date: endVal || null,
          p_notes: String(fd.get("notes") || ""),
          p_is_active: isEdit ? Boolean(existing.is_active) : true,
        });
        if (error) throw error;
        toast(isEdit ? t("Charge fixe mise à jour !", "Fixed cost updated!") : t("Charge fixe ajoutée !", "Fixed cost added!"));
        closeModal();
        await loadFinance(true);
      } catch (err) {
        btn.disabled = false;
        document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  // -------------------------------------------------------------------
  // ÉTAPE 5 : MESSAGERIE & ASSISTANCE
  // -------------------------------------------------------------------
  async function loadMessages(rerender = true) {
    msgLoading = true;
    msgError = "";
    if (rerender && tab === "messages") renderContent();
    try {
      const [rTpl, rThr] = await Promise.all([
        sb.rpc("fintrack_admin_list_templates"),
        sb.rpc("fintrack_admin_list_message_threads"),
      ]);
      if (rTpl.error) throw rTpl.error;
      if (rThr.error) throw rThr.error;
      msgTemplates = rTpl.data || [];
      msgThreads = rThr.data || [];
    } catch (e) {
      msgError = e?.message || t("Impossible de charger la messagerie.", "Could not load messages.");
    } finally {
      msgLoading = false;
      if (rerender && tab === "messages") renderContent();
    }
  }

  function renderMessages() {
    const isManager = myRole === "owner" || myRole === "admin";
    if (msgLoading && !msgThreads.length && !msgTemplates.length) {
      return '<div class="adm-card"><p class="adm-muted">' + esc(t("Chargement de la messagerie…", "Loading messages…")) + '</p></div>';
    }
    if (msgError) {
      return '<div class="adm-card"><div class="adm-err">' + esc(msgError) + '</div>' +
        '<p class="adm-muted" style="margin-top:8px">' + esc(t("Vérifiez que fintrack-admin-step567.sql a bien été exécuté dans Supabase → SQL Editor.", "Verify fintrack-admin-step567.sql has been executed in Supabase → SQL Editor.")) + '</p></div>';
    }

    const threadHtml = msgThreads.length ? msgThreads.map((th) => (
      '<div class="adm-item">' +
        '<div class="adm-item-top">' +
          '<div>' +
            '<div class="adm-item-title">' + esc(th.full_name || th.email) +
              (th.unread_count > 0 ? ' <span class="adm-unread-dot">' + esc(th.unread_count) + '</span>' : '') +
            '</div>' +
            '<div class="adm-item-sub">' + esc(th.email) + (th.phone ? ' · ' + esc(th.phone) : '') + ' · ' +
              (th.consent_support_contact
                ? '<span style="color:var(--pos);font-weight:700">' + esc(t("Contact autorisé", "Contact allowed")) + '</span>'
                : '<span>' + esc(t("Contact non autorisé", "No contact consent")) + '</span>') +
            '</div>' +
          '</div>' +
          '<span class="adm-muted">' + esc(fmtDate(th.last_at, true)) + '</span>' +
        '</div>' +
        '<div style="font-size:13px;color:var(--ink)">' + (th.last_sender === "admin" ? "<b>" + esc(t("Vous : ", "You: ")) + "</b>" : "") + esc(String(th.last_body || "").slice(0, 180)) + '</div>' +
        '<div class="adm-actions">' +
          '<button type="button" class="adm-btn sm primary" data-adm-act="open-thread" data-uid="' + esc(th.user_id) + '">' + esc(t("Ouvrir & répondre", "Open & reply")) + '</button>' +
          (th.consent_support_contact && th.phone
            ? '<a class="adm-btn sm" target="_blank" rel="noopener" href="https://wa.me/' + esc(String(th.phone).replace(/\D/g, "")) + '">WhatsApp</a>'
            : '') +
        '</div>' +
      '</div>'
    )).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucune conversation pour le moment.", "No conversations yet.")) + '</p>';

    return (
      '<div class="adm-card">' +
        '<h2><span>' + esc(t("Nouveau message", "New message")) + '</span>' +
        '<button type="button" class="adm-btn sm" data-adm-act="reload-messages">' + esc(t("Actualiser", "Refresh")) + '</button></h2>' +
        '<form id="admSendMsgForm">' +
          '<div class="adm-row-2">' +
            '<div class="adm-field"><label>' + esc(t("Destinataires", "Recipients")) + '</label><select name="audience" id="admMsgAudience">' +
              '<option value="selected">' + esc(t("Un chauffeur précis", "One specific driver")) + '</option>' +
              (isManager ? '<option value="trial">' + esc(t("Tous en essai", "All trial users")) + '</option>' : '') +
              (isManager ? '<option value="active">' + esc(t("Tous les abonnés actifs", "All active subscribers")) + '</option>' : '') +
              (isManager ? '<option value="expired">' + esc(t("Tous les comptes expirés", "All expired accounts")) + '</option>' : '') +
              (isManager ? '<option value="followup">' + esc(t("Segment « À relancer »", "Follow-up segment")) + '</option>' : '') +
              (isManager ? '<option value="all">' + esc(t("Tous les chauffeurs", "All drivers")) + '</option>' : '') +
            '</select></div>' +
            '<div class="adm-field" id="admMsgUserWrap"><label>' + esc(t("Chauffeur", "Driver")) + '</label><select name="user_id">' +
              (dash?.users || []).map((u) => '<option value="' + esc(u.user_id) + '">' + esc((u.full_name || u.email) + " (" + u.email + ")") + '</option>').join("") +
            '</select></div>' +
          '</div>' +
          '<div class="adm-field"><label>' + esc(t("Modèle rapide (optionnel)", "Quick template (optional)")) + '</label><select name="template_key" id="admMsgTplSel">' +
            '<option value="">— ' + esc(t("Message libre", "Custom message")) + ' —</option>' +
            msgTemplates.map((tp) => '<option value="' + esc(tp.key) + '">' + esc(lang === "en" ? tp.title_en : tp.title_fr) + '</option>').join("") +
          '</select></div>' +
          '<div class="adm-field"><label>' + esc(t("Message", "Message")) + '</label><textarea name="body" id="admMsgBody" required maxlength="4000" placeholder="' + esc(t("Écrivez votre message ici…", "Write your message here…")) + '"></textarea></div>' +
          '<button type="submit" class="adm-btn primary" id="admMsgSendBtn">' + esc(t("Envoyer le message", "Send message")) + '</button>' +
        '</form>' +
        '<div id="admMsgFormRes"></div>' +
      '</div>' +
      '<div class="adm-card"><h2>' + esc(t("Conversations chauffeurs", "Driver conversations")) + ' (' + msgThreads.length + ')</h2>' +
        '<div class="adm-list">' + threadHtml + '</div>' +
      '</div>'
    );
  }

  function bindMessageComposer() {
    const aud = document.getElementById("admMsgAudience");
    const wrap = document.getElementById("admMsgUserWrap");
    const syncAud = () => { if (wrap && aud) wrap.style.display = aud.value === "selected" ? "" : "none"; };
    aud?.addEventListener("change", syncAud);
    syncAud();

    const tplSel = document.getElementById("admMsgTplSel");
    const bodyEl = document.getElementById("admMsgBody");
    tplSel?.addEventListener("change", () => {
      const tp = msgTemplates.find((x) => x.key === tplSel.value);
      if (tp && bodyEl) bodyEl.value = lang === "en" ? tp.body_en : tp.body_fr;
    });

    document.getElementById("admSendMsgForm")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById("admMsgSendBtn");
      const res = document.getElementById("admMsgFormRes");
      const fd = new FormData(ev.currentTarget);
      const audience = String(fd.get("audience") || "selected");
      const userId = String(fd.get("user_id") || "");
      const body = String(fd.get("body") || "").trim();
      const tplKey = String(fd.get("template_key") || "") || null;
      if (!body) return;
      btn.disabled = true;
      res.innerHTML = "";
      try {
        const { data, error } = await sb.rpc("fintrack_admin_send_message", {
          p_body: body,
          p_user_ids: audience === "selected" ? (userId ? [userId] : []) : null,
          p_audience: audience,
          p_template_key: tplKey,
        });
        if (error) throw error;
        const preview = body.replace(/\s+/g, " ").trim().slice(0, 110);
        sendAdminWebPush({
          userIds: audience === "selected" && userId ? [userId] : undefined,
          audience: audience === "selected" ? undefined : audience,
          eventId: "support-batch-" + (data?.batch_id || Date.now()),
          category: "ordinary",
          action: "support",
          title: "Nouveau message de l’assistance",
          body: preview || "Vous avez reçu un nouveau message de l’assistance FinTrack Pro.",
        });
        toast(t("Message envoyé à ", "Message sent to ") + (data?.sent_count || 0) + t(" destinataire(s).", " recipient(s)."));
        if (bodyEl) bodyEl.value = "";
        await loadMessages(true);
      } catch (err) {
        res.innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      } finally {
        btn.disabled = false;
      }
    });
  }

  async function openThreadModal(uid) {
    const th = msgThreads.find((x) => x.user_id === uid);
    const title = th ? (th.full_name || th.email) : t("Conversation", "Conversation");
    openModal(title, '<p class="adm-muted">' + esc(t("Chargement des messages…", "Loading messages…")) + '</p>');
    try {
      const { data, error } = await sb.rpc("fintrack_admin_get_thread", { p_user_id: uid });
      if (error) throw error;
      const msgs = data || [];
      const bubbles = msgs.length ? msgs.map((m) =>
        '<div class="adm-bubble ' + esc(m.sender_type) + '">' + esc(m.body) + '<small>' + esc(fmtDate(m.created_at, true)) + '</small></div>'
      ).join("") : '<p class="adm-muted" style="margin:0">' + esc(t("Aucun message.", "No messages.")) + '</p>';
      document.getElementById("admModalCard").innerHTML =
        '<div class="adm-modal-head"><h3>' + esc(title) + '</h3><button type="button" class="adm-close" data-adm-close>×</button></div>' +
        '<div class="adm-chat" id="admChatBox">' + bubbles + '</div>' +
        '<form id="admReplyForm">' +
          '<div class="adm-field"><textarea name="body" required maxlength="4000" placeholder="' + esc(t("Votre réponse…", "Your reply…")) + '"></textarea></div>' +
          '<button type="submit" class="adm-btn primary block">' + esc(t("Envoyer la réponse", "Send reply")) + '</button>' +
        '</form><div id="admModalMsg"></div>';
      const box = document.getElementById("admChatBox");
      if (box) box.scrollTop = box.scrollHeight;
      document.getElementById("admReplyForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = String(new FormData(e.currentTarget).get("body") || "").trim();
        if (!body) return;
        try {
          const { data: sData, error: sErr } = await sb.rpc("fintrack_admin_send_message", {
            p_body: body,
            p_user_ids: [uid],
            p_audience: "selected",
            p_template_key: null,
          });
          if (sErr) throw sErr;
          const preview = body.replace(/\s+/g, " ").trim().slice(0, 110);
          sendAdminWebPush({
            userIds: [uid],
            eventId: "support-reply-" + (sData?.batch_id || Date.now()),
            category: "ordinary",
            action: "support",
            title: "Nouveau message de l’assistance",
            body: preview || "Vous avez reçu une réponse de l’assistance FinTrack Pro.",
          });
          toast(t("Réponse envoyée !", "Reply sent!"));
          await openThreadModal(uid);
          loadMessages(true);
          sb.rpc("fintrack_admin_dashboard_v2").then((r) => { if (!r.error && r.data) { dash = r.data; renderNav(); } });
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } catch (e) {
      document.getElementById("admModalCard").innerHTML =
        '<div class="adm-modal-head"><h3>' + esc(title) + '</h3><button type="button" class="adm-close" data-adm-close>×</button></div>' +
        '<div class="adm-err">' + esc(e.message) + '</div>';
    }
  }

  // -------------------------------------------------------------------
  // ÉTAPE 6 : PARTENAIRES, CODES OPTION A & COMMISSIONS
  // -------------------------------------------------------------------
  async function loadPartners(rerender = true) {
    if (myRole !== "owner" && myRole !== "admin") return;
    partLoading = true;
    partError = "";
    if (rerender && tab === "partners") renderContent();
    try {
      const [rP, rC] = await Promise.all([
        sb.rpc("fintrack_admin_list_partners"),
        sb.rpc("fintrack_admin_list_commissions", { p_status: commFilter, p_partner_id: null, p_limit: 250 }),
      ]);
      if (rP.error) throw rP.error;
      if (rC.error) throw rC.error;
      partnersList = rP.data || [];
      commList = rC.data || [];
    } catch (e) {
      partError = e?.message || t("Impossible de charger les partenaires.", "Could not load partners.");
    } finally {
      partLoading = false;
      if (rerender && tab === "partners") renderContent();
    }
  }

  function buildPartnerWhatsAppUrl(p) {
    const lines = [
      "FinTrack Pro — Relevé Partenaire",
      "Code : " + (p.code || "—"),
      p.full_name ? "Nom : " + p.full_name : "",
      "Filleuls : G1=" + (p.g1_count || 0) + " · G2=" + (p.g2_count || 0) + " · G3=" + (p.g3_count || 0),
      "En attente (14 j) : " + fmtMoney(p.pending_xaf),
      "Dues à régler : " + fmtMoney(p.due_xaf),
      "Déjà versées : " + fmtMoney(p.paid_xaf),
      "Merci pour votre partenariat !",
    ].filter(Boolean).join("\n");
    const phone = String(p.whatsapp || p.phone || "").replace(/\D/g, "");
    return (phone ? "https://wa.me/" + phone : "https://wa.me/") + "?text=" + encodeURIComponent(lines);
  }

  function buildPartnerAccessWhatsAppUrl(p, mode, tempPassword) {
    const isDriverLink = mode === "linked_existing_driver";
    const pwdLine = isDriverLink
      ? t("Utilisez votre mot de passe chauffeur habituel : à la connexion, choisissez « Espace Partenaire ».", "Use your usual driver password: on sign-in, select 'Partner Space'.")
      : (tempPassword
          ? t("Mot de passe provisoire (usage unique) : ", "One-time provisional password: ") + tempPassword + t(" (à changer obligatoirement dès la première connexion).", " (must be changed on first sign-in).")
          : t("Utilisez le mot de passe provisoire qui vous a été transmis séparément (à changer dès la première connexion).", "Use the provisional password shared separately (must be changed on first sign-in)."));
    const lines = [
      t("Bonjour " + (p.full_name || "Partenaire") + ",", "Hello " + (p.full_name || "Partner") + ","),
      t("Votre Espace Partenaire FinTrack Pro est prêt !", "Your FinTrack Pro Partner Space is ready!"),
      t("Lien de connexion : https://fintrackpro.app/", "Login link: https://fintrackpro.app/"),
      t("Code partenaire : ", "Partner code: ") + p.code,
      t("Adresse e-mail : ", "Email: ") + (p.email || ""),
      pwdLine,
    ].join("\n");
    const phone = String(p.whatsapp || p.phone || "").replace(/\D/g, "");
    return (phone ? "https://wa.me/" + phone : "https://wa.me/") + "?text=" + encodeURIComponent(lines);
  }

  async function invokeProvisionPartner(partner, email, forceReset) {
    // 1) Tente d'abord l'Edge Function (création compte Auth avec MDP provisoire aléatoire unique ou lien chauffeur existant)
    try {
      const { data: sessData } = await sb.auth.getSession();
      const accessToken = sessData?.session?.access_token || "";
      const res = await fetch(SUPABASE_URL + "/functions/v1/fintrack-admin-actions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + accessToken,
          "apikey": SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({
          action: "provision_partner",
          partner_id: partner.id,
          email: String(email || partner.email || "").trim().toLowerCase(),
          force_reset: forceReset === true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json && json.ok) return json;
      if (res.status === 409) throw new Error(json.error === "cannot_reset_admin_password"
        ? t("Impossible de réinitialiser un compte administrateur actif.", "Cannot reset an active admin account.")
        : t("Cet e-mail est déjà rattaché à un autre partenaire (" + (json.code || "") + ").", "This email is already linked to another partner."));
      if (json?.error) throw new Error(json.details || json.error);
    } catch (fnErr) {
      // 2) Fallback SQL si l'Edge Function n'est pas déployée : rattache un chauffeur existant
      if (!forceReset) {
        const { data: linkRes, error: linkErr } = await sb.rpc("fintrack_admin_link_existing_partner_user", {
          p_partner_id: partner.id,
          p_email: String(email || partner.email || "").trim().toLowerCase(),
        });
        if (!linkErr && linkRes?.linked) return linkRes;
      }
      throw fnErr;
    }
    throw new Error(t("Création d’accès impossible pour le moment.", "Could not provision partner access."));
  }

  function showPartnerCredentialsModal(partner, mode, tempPassword) {
    const isDriverLink = mode === "linked_existing_driver";
    const waUrl = buildPartnerAccessWhatsAppUrl(partner, mode, tempPassword);
    const pwdBlock = isDriverLink
      ? esc(t("Son mot de passe chauffeur habituel reste inchangé. À sa prochaine connexion, il choisira entre « Espace Partenaire » et « Mon espace chauffeur ».", "Their usual driver password is unchanged. On next login, they will choose between 'Partner Space' and 'My driver space'."))
      : (tempPassword
          ? esc(t("Mot de passe provisoire unique : ", "One-time provisional password: ")) +
            '<div style="display:flex;gap:8px;align-items:center;margin:8px 0 6px">' +
              '<input id="admTempPwdVal" type="text" readonly value="' + esc(tempPassword) + '" style="flex:1;font-family:monospace;font-weight:700;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;color:#0f172a">' +
              '<button type="button" class="adm-btn sm" id="admCopyTempPwd">' + esc(t("Copier", "Copy")) + '</button>' +
            '</div>' +
            '<small>' + esc(t("Affiché une seule fois. Il devra obligatoirement le changer dès sa première connexion.", "Shown only once. They will be required to change it on first login.")) + '</small>'
          : '<small>' + esc(t("Mot de passe provisoire mis à jour. Utilisez « Réinit. mot de passe » pour en générer un nouveau si nécessaire.", "Provisional password updated. Use 'Reset password' to generate a new one if needed.")) + '</small>');
    openModal(
      isDriverLink ? t("Chauffeur activé comme partenaire !", "Driver activated as partner!") : t("Compte partenaire prêt !", "Partner account ready!"),
      '<div class="adm-ok">' +
        '<b>' + esc(partner.code) + '</b>' + (partner.full_name ? " · " + esc(partner.full_name) : "") + '<br>' +
        esc(t("E-mail", "Email")) + ' : <b>' + esc(partner.email || "—") + '</b><br>' +
        pwdBlock +
      '</div>' +
      '<div style="display:grid;gap:8px;margin-top:14px">' +
        '<a class="adm-btn primary block" target="_blank" rel="noopener" href="' + esc(waUrl) + '">' + esc(t("Envoyer les accès sur WhatsApp", "Send access on WhatsApp")) + '</a>' +
        '<button type="button" class="adm-btn block" data-adm-close>' + esc(t("Fermer", "Close")) + '</button>' +
      '</div>'
    );
    const copyBtn = document.getElementById("admCopyTempPwd");
    const pwdInp = document.getElementById("admTempPwdVal");
    if (copyBtn && pwdInp) {
      copyBtn.addEventListener("click", async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(pwdInp.value);
          } else {
            pwdInp.select();
            document.execCommand("copy");
          }
          toast(t("Mot de passe provisoire copié", "Provisional password copied"));
        } catch (_) {
          pwdInp.select();
        }
      });
    }
  }

  function renderPartners() {
    if (myRole !== "owner" && myRole !== "admin") {
      return '<div class="adm-card"><p class="adm-muted">' + esc(t("Accès réservé aux rôles owner et admin.", "Restricted to owner and admin roles.")) + '</p></div>';
    }
    if (partLoading && !partnersList.length && !commList.length) {
      return '<div class="adm-card"><p class="adm-muted">' + esc(t("Chargement des partenaires…", "Loading partners…")) + '</p></div>';
    }
    if (partError) {
      return '<div class="adm-card"><div class="adm-err">' + esc(partError) + '</div>' +
        '<p class="adm-muted" style="margin-top:8px">' + esc(t("Vérifiez que fintrack-admin-step567.sql et fintrack-partner-step9.sql ont bien été exécutés dans Supabase → SQL Editor.", "Verify fintrack-admin-step567.sql and fintrack-partner-step9.sql have been run in Supabase → SQL Editor.")) + '</p></div>';
    }

    const totalDue = partnersList.reduce((a, p) => a + (Number(p.due_xaf) || 0), 0);
    const totalPend = partnersList.reduce((a, p) => a + (Number(p.pending_xaf) || 0), 0);
    const totalPaid = partnersList.reduce((a, p) => a + (Number(p.paid_xaf) || 0), 0);
    const payoutReqCount = partnersList.filter((p) => Boolean(p.payout_requested_at)).length;

    const partHtml = partnersList.length ? partnersList.map((p) => {
      const hasAccount = Boolean(p.user_id);
      const isSuspended = p.access_status === "suspended";
      return (
      '<div class="adm-item"' + (p.payout_requested_at ? ' style="border:2px solid var(--gold)"' : '') + '>' +
        '<div class="adm-item-top">' +
          '<div><div class="adm-item-title">' + esc(p.code) + (p.full_name ? " · " + esc(p.full_name) : "") + '</div>' +
          '<div class="adm-item-sub">' + esc([p.phone, p.email, p.country_code].filter(Boolean).join(" · ") || t("Coordonnées non renseignées", "No contact info")) + '</div></div>' +
          '<div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end">' +
            (p.payout_requested_at ? '<span class="adm-pill trial">' + esc(t("Versement demandé !", "Payout requested!")) + '</span>' : '') +
            '<span class="adm-pill ' + (p.status === "active" && !isSuspended ? "active" : "cancelled") + '">' +
              (isSuspended ? t("Accès suspendu", "Access suspended") : (p.status === "active" ? t("Actif", "Active") : t("En pause", "Paused"))) +
            '</span>' +
          '</div>' +
        '</div>' +
        '<div class="adm-meta">' +
          '<span>G1 (20%) : <b>' + esc(p.g1_count || 0) + '</b></span>' +
          '<span>G2 (5%) : <b>' + esc(p.g2_count || 0) + '</b></span>' +
          '<span>G3 (3%) : <b>' + esc(p.g3_count || 0) + '</b></span>' +
          '<span>' + esc(t("Attente 14 j", "Pending 14d")) + ' : <b>' + esc(fmtMoney(p.pending_xaf)) + '</b></span>' +
          '<span>' + esc(t("Dues", "Due")) + ' : <b style="color:var(--warn)">' + esc(fmtMoney(p.due_xaf)) + '</b></span>' +
          '<span>' + esc(t("Payées", "Paid")) + ' : <b style="color:var(--pos)">' + esc(fmtMoney(p.paid_xaf)) + '</b></span>' +
          '<span>' + esc(t("Compte", "Account")) + ' : <b>' + esc(hasAccount ? (p.must_change_password ? t("MDP à changer", "Pwd pending") : t("Actif", "Linked")) : t("Non créé", "Not created")) + '</b></span>' +
          (p.payout_account ? '<span>' + esc(t("Versement", "Payout")) + ' : <b>' + esc([p.payout_method, p.payout_account, p.payout_holder].filter(Boolean).join(" · ")) + '</b></span>' : '') +
        '</div>' +
        '<div class="adm-actions">' +
          '<button type="button" class="adm-btn sm navy" data-adm-act="view-partner-refs" data-pid="' + esc(p.id) + '">' + esc(t("Voir les filleuls", "View referrals")) + '</button>' +
          (p.email ? '<button type="button" class="adm-btn sm primary" data-adm-act="provision-partner" data-pid="' + esc(p.id) + '">' + esc(hasAccount ? t("Réinit. mot de passe", "Reset password") : t("Activer accès", "Activate access")) + '</button>' : '') +
          (p.email && hasAccount ? '<a class="adm-btn sm" target="_blank" rel="noopener" href="' + esc(buildPartnerAccessWhatsAppUrl(p, p.must_change_password ? "created_partner_account" : "linked_existing_driver")) + '">' + esc(t("Accès WhatsApp", "WhatsApp access")) + '</a>' : '') +
          '<a class="adm-btn sm" target="_blank" rel="noopener" href="' + esc(buildPartnerWhatsAppUrl(p)) + '">' + esc(t("Relevé WhatsApp", "WhatsApp statement")) + '</a>' +
          (hasAccount ? '<button type="button" class="adm-btn sm ' + (isSuspended ? "ok" : "danger") + '" data-adm-act="toggle-partner-access" data-pid="' + esc(p.id) + '" data-next="' + (isSuspended ? "active" : "suspended") + '">' + esc(isSuspended ? t("Réactiver accès", "Restore access") : t("Suspendre accès", "Suspend access")) + '</button>' : '') +
          (p.payout_requested_at ? '<button type="button" class="adm-btn sm ok" data-adm-act="clear-payout-req" data-pid="' + esc(p.id) + '">' + esc(t("Versement traité", "Payout handled")) + '</button>' : '') +
          '<button type="button" class="adm-btn sm" data-adm-act="edit-partner" data-pid="' + esc(p.id) + '">' + esc(t("Modifier", "Edit")) + '</button>' +
        '</div>' +
      '</div>');
    }).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucun partenaire pour l’instant. Cliquez sur « + Générer un code partenaire » pour créer un code unique aléatoire.", "No partners yet. Click '+ Generate partner code' to create a unique random code.")) + '</p>';

    const commHtml = commList.length ? commList.map((c) => (
      '<div class="adm-item">' +
        '<div class="adm-item-top">' +
          '<div><div class="adm-item-title">' + esc(c.beneficiary_label) + ' · ' + esc(fmtMoney(c.commission_xaf)) + '</div>' +
          '<div class="adm-item-sub">G' + esc(c.generation) + ' (' + esc(Math.round((Number(c.rate_applied) || 0) * 100)) + '%) · ' + esc(t("Filleul", "Referred")) + ' : ' + esc(c.referred_label) + (c.receipt_number ? " · " + esc(c.receipt_number) : "") + '</div></div>' +
          '<span class="adm-pill ' + esc(c.effective_status === "paid" ? "active" : (c.effective_status === "due" ? "trial" : (c.effective_status === "cancelled" ? "cancelled" : "info"))) + '">' +
            esc({ pending: t("Attente 14 j", "Pending 14d"), due: t("Due", "Due"), paid: t("Payée", "Paid"), cancelled: t("Annulée", "Cancelled") }[c.effective_status] || c.effective_status) +
          '</span>' +
        '</div>' +
        '<div class="adm-meta">' +
          '<span>' + esc(t("Vente", "Sale")) + ' : <b>' + esc(fmtMoney(c.sale_amount_xaf)) + '</b></span>' +
          '<span>' + esc(t("Payable dès", "Payable from")) + ' : <b>' + esc(fmtDate(c.payable_at, false)) + '</b></span>' +
          (c.paid_out_at ? '<span>' + esc(t("Versée le", "Paid on")) + ' : <b>' + esc(fmtDate(c.paid_out_at, false)) + '</b>' + (c.payout_ref ? " (" + esc(c.payout_ref) + ")" : "") + '</span>' : '') +
        '</div>' +
        (c.effective_status === "due"
          ? '<div class="adm-actions"><button type="button" class="adm-btn sm ok" data-adm-act="pay-commission" data-cid="' + esc(c.id) + '" data-amt="' + esc(c.commission_xaf) + '">' + esc(t("Marquer payée", "Mark paid")) + '</button></div>'
          : '') +
      '</div>'
    )).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucune commission dans ce filtre.", "No commissions in this filter.")) + '</p>';

    return (
      '<div class="adm-kpis">' +
        '<div class="adm-kpi"><span>' + esc(t("Partenaires créés", "Partners created")) + '</span><strong>' + esc(partnersList.length) + '</strong><small>' + esc(payoutReqCount ? payoutReqCount + " " + t("demande(s) versement", "payout request(s)") : t("Codes aléatoires (P01 conservé)", "Random codes (P01 kept)")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("En attente (14 j)", "Pending (14d)")) + '</span><strong>' + esc(fmtMoney(totalPend)) + '</strong><small>' + esc(t("Délai anti-remboursement", "Refund hold")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Dues à payer", "Due to pay")) + '</span><strong>' + esc(fmtMoney(totalDue)) + '</strong><small>' + esc(t("Prêtes au versement", "Ready for payout")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Déjà versées", "Already paid")) + '</span><strong>' + esc(fmtMoney(totalPaid)) + '</strong><small>' + esc(t("Historique cumulé", "All-time paid")) + '</small></div>' +
      '</div>' +
      '<div class="adm-card">' +
        '<h2><span>' + esc(t("Partenaires officiels & Comptes Partenaires", "Official partners & Partner accounts")) + '</span>' +
        '<button type="button" class="adm-btn sm primary" data-adm-act="add-partner">' + esc(t("+ Générer un code partenaire", "+ Generate partner code")) + '</button></h2>' +
        '<p class="adm-muted" style="margin:-6px 0 12px">' + esc(t("Nouveau partenaire : crée un code aléatoire unique (sans suite logique ; P01 reste intact) et son compte avec un mot de passe provisoire aléatoire affiché une seule fois (changement obligatoire). Chauffeur existant : saisissez son e-mail pour activer son espace partenaire sans toucher son mot de passe.", "New partner: creates a unique random code (non-sequential; P01 remains intact) and account with a one-time random provisional password (change required). Existing driver: enter their email to enable Partner Space without changing their password.")) + '</p>' +
        '<div class="adm-list">' + partHtml + '</div>' +
      '</div>' +
      '<div class="adm-card">' +
        '<h2><span>' + esc(t("Registre des commissions", "Commissions ledger")) + ' (' + commList.length + ')</span>' +
          '<select id="admCommFilter" style="padding:6px 10px;border:1.5px solid var(--line);border-radius:9px;background:var(--bg);font-size:12.5px">' +
            [["all", t("Toutes", "All")], ["pending", t("En attente 14 j", "Pending 14d")], ["due", t("Dues", "Due")], ["paid", t("Payées", "Paid")], ["cancelled", t("Annulées", "Cancelled")]]
              .map(([v, l]) => '<option value="' + v + '"' + (commFilter === v ? " selected" : "") + '>' + esc(l) + '</option>').join("") +
          '</select>' +
        '</h2>' +
        '<div class="adm-list">' + commHtml + '</div>' +
      '</div>'
    );
  }

  function openPartnerModal(existing) {
    const isEdit = Boolean(existing && existing.id);
    openModal(
      isEdit ? (t("Modifier partenaire ", "Edit partner ") + existing.code) : t("Générer un code & compte partenaire", "Generate partner code & account"),
      '<form id="admPartForm">' +
        '<div class="adm-field"><label>' + esc(t("Nom complet", "Full name")) + ' *</label><input name="full_name" required placeholder="' + esc(t("Ex. Jean Dupont", "E.g. John Doe")) + '" value="' + esc(isEdit ? existing.full_name : "") + '"></div>' +
        '<div class="adm-field"><label>E-mail *</label><input type="email" name="email" required placeholder="partenaire@email.com" value="' + esc(isEdit ? existing.email : "") + '"></div>' +
        '<div class="adm-field"><label>' + esc(t("Téléphone (pays détecté automatiquement)", "Phone (country auto-detected)")) + ' *</label><input id="admPartPhone" name="phone" type="tel" inputmode="tel" required placeholder="' + esc(t("Numéro sans indicatif", "Number without dial code")) + '" value="' + esc(isEdit ? existing.phone : "") + '"></div>' +
        (isEdit ? '<div class="adm-field"><label>' + esc(t("Statut", "Status")) + '</label><select name="status"><option value="active"' + (existing.status === "active" ? " selected" : "") + '>' + esc(t("Actif", "Active")) + '</option><option value="paused"' + (existing.status === "paused" ? " selected" : "") + '>' + esc(t("En pause", "Paused")) + '</option></select></div>' : '') +
        '<div class="adm-field"><label>' + esc(t("Notes internes", "Internal notes")) + '</label><textarea name="notes">' + esc(isEdit ? existing.notes : "") + '</textarea></div>' +
        (isEdit ? '' : '<p class="adm-muted" style="margin:0 0 10px">' + esc(t("Si l’e-mail est nouveau, un accès avec un mot de passe provisoire aléatoire sera créé et affiché une seule fois. S’il appartient déjà à un chauffeur, son espace partenaire sera simplement activé.", "If email is new, an account with a one-time random provisional password will be created and shown once. If it belongs to an existing driver, their partner access will simply be enabled.")) + '</p>') +
        '<button type="submit" class="adm-btn primary block" id="admPartSubmit">' + esc(isEdit ? t("Enregistrer", "Save") : t("Générer le code & activer l’accès", "Generate code & activate access")) + '</button>' +
      '</form><div id="admModalMsg"></div>'
    );
    const phoneInput = document.getElementById("admPartPhone");
    const phoneApi = (phoneInput && window.FinTrackPhone)
      ? window.FinTrackPhone.attach(phoneInput, { defaultIso: isEdit ? existing.country_code : undefined })
      : null;

    document.getElementById("admPartForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const btn = document.getElementById("admPartSubmit");
      if (btn) btn.disabled = true;
      const fullPhone = phoneApi ? phoneApi.getFullPhone() : String(fd.get("phone") || "").trim();
      const countryIso = phoneApi ? phoneApi.getCountry().iso : (isEdit ? (existing.country_code || "CM") : "CM");
      const email = String(fd.get("email") || "").trim().toLowerCase();
      try {
        if (isEdit) {
          const { error } = await sb.rpc("fintrack_admin_update_partner", {
            p_id: existing.id,
            p_full_name: String(fd.get("full_name") || ""),
            p_phone: fullPhone,
            p_whatsapp: fullPhone,
            p_email: email,
            p_country_code: countryIso,
            p_notes: String(fd.get("notes") || ""),
            p_status: String(fd.get("status") || "active"),
          });
          if (error) throw error;
          toast(t("Partenaire mis à jour !", "Partner updated!"));
          closeModal();
          await loadPartners(true);
        } else {
          const { data, error } = await sb.rpc("fintrack_admin_generate_partner", {
            p_full_name: String(fd.get("full_name") || ""),
            p_phone: fullPhone,
            p_whatsapp: fullPhone,
            p_email: email,
            p_country_code: countryIso,
            p_notes: String(fd.get("notes") || ""),
          });
          if (error) throw error;
          let provMode = "created_partner_account";
          let provTempPwd = "";
          let provWarn = "";
          try {
            const pRes = await invokeProvisionPartner(data, email, false);
            provMode = pRes.mode || provMode;
            provTempPwd = pRes.temp_password || "";
          } catch (pErr) {
            provWarn = pErr.message || "";
          }
          await loadPartners(true);
          if (provWarn) {
            openModal(t("Code créé : ", "Code created: ") + (data?.code || ""),
              '<div class="adm-ok">' + esc(t("Le code partenaire ", "Partner code ")) + '<b>' + esc(data?.code || "") + '</b> ' + esc(t("est créé, mais l’accès automatique n’a pas pu être finalisé : ", "was created, but auto-provisioning did not finish: ")) + esc(provWarn) + '</div>' +
              '<p class="adm-muted" style="margin-top:8px">' + esc(t("Assurez-vous d’avoir exécuté fintrack-partner-step9.sql et déployé l’Edge Function fintrack-admin-actions.", "Ensure fintrack-partner-step9.sql is run and fintrack-admin-actions Edge Function is deployed.")) + '</p>' +
              '<button type="button" class="adm-btn block" data-adm-close>' + esc(t("Fermer", "Close")) + '</button>'
            );
          } else {
            showPartnerCredentialsModal(data, provMode, provTempPwd);
          }
        }
      } catch (err) {
        if (btn) btn.disabled = false;
        document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  // -------------------------------------------------------------------
  // ÉTAPE 7 : SANTÉ, EXPORTS CSV/EXCEL/PDF, ANNONCES, AVIS & PARAMÈTRES
  // -------------------------------------------------------------------
  function csvCell(v) {
    let s = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function downloadCsv(filename, headers, rows) {
    const bom = "\uFEFF";
    const lines = [headers.map(csvCell).join(";")];
    rows.forEach((r) => lines.push(r.map(csvCell).join(";")));
    const blob = new Blob([bom + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t("Export téléchargé : ", "Export downloaded: ") + filename);
  }
  function downloadFinanceReportPdfHtml() {
    const fd = finData || {};
    const html = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Rapport FinTrack Pro</title>' +
      '<style>body{font-family:Arial,sans-serif;padding:28px;color:#0B1F4B}h1{margin:0 0 6px}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #DDE3F0;padding:8px;text-align:left;font-size:13px}th{background:#F3F5FA}.kpi{display:inline-block;margin:8px 16px 8px 0;padding:10px 14px;border:1px solid #DDE3F0;border-radius:10px}@media print{button{display:none}}</style></head>' +
      '<body><button onclick="window.print()" style="padding:10px 16px;background:#0B1F4B;color:#fff;border:0;border-radius:8px;cursor:pointer">Imprimer / Enregistrer en PDF</button>' +
      '<h1>FinTrack Pro — Rapport financier</h1><p>Période : ' + esc(formatPeriodRange(fd)) + ' · Généré le ' + esc(new Date().toLocaleString("fr-FR")) + '</p>' +
      '<div class="kpi"><b>Encaissements</b><br>' + esc(fmtMoney(fd.revenue_xaf || 0)) + '</div>' +
      '<div class="kpi"><b>Dépenses variables</b><br>' + esc(fmtMoney(fd.variable_expenses_xaf || 0)) + '</div>' +
      '<div class="kpi"><b>Charges fixes proratisées</b><br>' + esc(fmtMoney(fd.fixed_costs_prorated_xaf || 0)) + '</div>' +
      '<div class="kpi"><b>Bénéfice net</b><br>' + esc(fmtMoney(fd.net_profit_xaf || 0)) + '</div>' +
      '<h2>Ventes récentes</h2><table><thead><tr><th>Reçu</th><th>Client</th><th>Formule</th><th>Montant</th><th>Date</th></tr></thead><tbody>' +
      salesList.slice(0, 100).map((s) => '<tr><td>' + esc(s.receipt_number) + '</td><td>' + esc(s.user_name || s.user_email) + '</td><td>' + esc(planLabel(s.plan)) + '</td><td>' + esc(fmtMoney(s.amount_xaf)) + '</td><td>' + esc(fmtDate(s.paid_at, false)) + '</td></tr>').join("") +
      '</tbody></table></body></html>';
    const blob = new Blob([html], { type: "text/html;charset=utf-8;" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = "fintrack-rapport-financier-" + new Date().toISOString().slice(0, 10) + ".html";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t("Rapport téléchargé (ouvrez-le puis Imprimer → Enregistrer en PDF).", "Report downloaded (open it then Print → Save as PDF)."), 4200);
  }

  async function loadHealth(rerender = true) {
    healthLoading = true;
    healthError = "";
    if (rerender && tab === "health") renderContent();
    try {
      const [rH, rA, rF, rE, rS] = await Promise.all([
        sb.rpc("fintrack_admin_health_summary"),
        sb.rpc("fintrack_admin_list_announcements"),
        sb.rpc("fintrack_admin_list_feedback"),
        sb.rpc("fintrack_admin_list_client_errors", { p_limit: 80 }),
        sb.rpc("fintrack_admin_get_settings"),
      ]);
      if (rH.error) throw rH.error;
      healthData = rH.data;
      annList = rA.error ? [] : (rA.data || []);
      fbList = rF.error ? [] : (rF.data || []);
      errList = rE.error ? [] : (rE.data || []);
      settingsData = rS.error ? null : rS.data;
    } catch (e) {
      healthError = e?.message || t("Impossible de charger la santé.", "Could not load health data.");
    } finally {
      healthLoading = false;
      if (rerender && tab === "health") renderContent();
    }
  }

  function renderHealth() {
    const isOwner = myRole === "owner";
    const isManager = myRole === "owner" || myRole === "admin";
    if (healthLoading && !healthData) {
      return '<div class="adm-card"><p class="adm-muted">' + esc(t("Chargement de la santé & des exports…", "Loading health & exports…")) + '</p></div>';
    }
    if (healthError) {
      return '<div class="adm-card"><div class="adm-err">' + esc(healthError) + '</div>' +
        '<p class="adm-muted" style="margin-top:8px">' + esc(t("Vérifiez que fintrack-admin-step567.sql a bien été exécuté dans Supabase → SQL Editor.", "Verify fintrack-admin-step567.sql has been executed in Supabase → SQL Editor.")) + '</p></div>';
    }
    const h = healthData || {};
    const mbUsed = ((Number(h.receipts_bytes) || 0) / (1024 * 1024)).toFixed(2);
    const st = settingsData || {};

    return (
      '<div class="adm-kpis">' +
        '<div class="adm-kpi"><span>' + esc(t("FinTrack AI (total)", "FinTrack AI (total)")) + '</span><strong>' + esc(h.ai_requests_total || 0) + '</strong><small>' + esc(fmtMoney(h.ai_estimated_cost_xaf)) + ' (' + esc(h.ai_cost_per_request_xaf || 0) + ' F/req.)</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Stockage reçus privés", "Private receipts storage")) + '</span><strong>' + esc(mbUsed) + ' Mo</strong><small>' + esc(h.receipts_count || 0) + ' ' + esc(t("fichiers / 1 024 Mo", "files / 1,024 MB")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Erreurs techniques (7 j)", "Client errors (7d)")) + '</span><strong>' + esc(h.errors_7d || 0) + '</strong><small>' + esc(errList.length) + ' ' + esc(t("affichées", "shown")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Nouveaux avis / Annonces", "New feedback / Announcements")) + '</span><strong>' + esc(h.new_feedback || 0) + ' / ' + esc(h.active_announcements || 0) + '</strong><small>' + esc(h.total_users || 0) + ' ' + esc(t("chauffeurs", "drivers")) + '</small></div>' +
      '</div>' +
      '<div class="adm-card"><h2>' + esc(t("Exports CSV / Excel & Rapport PDF", "CSV / Excel exports & PDF report")) + '</h2>' +
        '<div class="adm-export-grid">' +
          '<button type="button" class="adm-btn" data-adm-export="drivers">' + esc(t("Chauffeurs (.csv)", "Drivers (.csv)")) + '</button>' +
          (isManager ? '<button type="button" class="adm-btn" data-adm-export="sales">' + esc(t("Ventes & Reçus (.csv)", "Sales & Receipts (.csv)")) + '</button>' : '') +
          (isManager ? '<button type="button" class="adm-btn" data-adm-export="expenses">' + esc(t("Dépenses (.csv)", "Expenses (.csv)")) + '</button>' : '') +
          (isManager ? '<button type="button" class="adm-btn" data-adm-export="partners">' + esc(t("Partenaires (.csv)", "Partners (.csv)")) + '</button>' : '') +
          (isManager ? '<button type="button" class="adm-btn" data-adm-export="commissions">' + esc(t("Commissions (.csv)", "Commissions (.csv)")) + '</button>' : '') +
          (isOwner ? '<button type="button" class="adm-btn" data-adm-export="audit">' + esc(t("Journal d’audit (.csv)", "Audit log (.csv)")) + '</button>' : '') +
          (isManager ? '<button type="button" class="adm-btn primary" data-adm-export="pdf">' + esc(t("Rapport financier (PDF)", "Financial report (PDF)")) + '</button>' : '') +
        '</div>' +
      '</div>' +
      (isOwner ? (
        '<div class="adm-card"><h2>' + esc(t("Paramètres globaux & coût FinTrack AI (owner)", "Global settings & FinTrack AI cost (owner)")) + '</h2>' +
          '<form id="admSettingsForm">' +
            '<div class="adm-row-3">' +
              '<div class="adm-field"><label>' + esc(t("Coût unitaire IA (FCFA/req.)", "AI unit cost (FCFA/req.)")) + '</label><input type="number" step="0.01" min="0" name="ai_cost_per_request_xaf" value="' + esc(st.ai_cost_per_request_xaf ?? 0) + '"></div>' +
              '<div class="adm-field"><label>' + esc(t("Délai commission (jours)", "Commission hold (days)")) + '</label><input type="number" min="0" max="90" name="commission_hold_days" value="' + esc(st.commission_hold_days ?? 14) + '"></div>' +
              '<div class="adm-field"><label>' + esc(t("Fenêtre commission (mois)", "Commission window (months)")) + '</label><input type="number" min="1" max="60" name="commission_window_months" value="' + esc(st.commission_window_months ?? 12) + '"></div>' +
            '</div>' +
            '<div class="adm-row-3">' +
              '<div class="adm-field"><label>' + esc(t("Taux Partenaire G1 (ex. 0.20)", "Partner G1 rate")) + '</label><input type="number" step="0.01" min="0" max="0.6" name="partner_rate_g1" value="' + esc(st.partner_rate_g1 ?? 0.2) + '"></div>' +
              '<div class="adm-field"><label>' + esc(t("Taux Partenaire G2 (ex. 0.05)", "Partner G2 rate")) + '</label><input type="number" step="0.01" min="0" max="0.3" name="partner_rate_g2" value="' + esc(st.partner_rate_g2 ?? 0.05) + '"></div>' +
              '<div class="adm-field"><label>' + esc(t("Taux Partenaire G3 (ex. 0.03)", "Partner G3 rate")) + '</label><input type="number" step="0.01" min="0" max="0.2" name="partner_rate_g3" value="' + esc(st.partner_rate_g3 ?? 0.03) + '"></div>' +
            '</div>' +
            '<div class="adm-row-3">' +
              '<div class="adm-field"><label>' + esc(t("Taux Direct Utilisateur", "User direct rate")) + '</label><input type="number" step="0.01" min="0" max="0.6" name="user_direct_rate" value="' + esc(st.user_direct_rate ?? 0.2) + '"></div>' +
              '<div class="adm-field"><label>' + esc(t("Objectif mensuel CA (FCFA)", "Monthly target revenue")) + '</label><input type="number" min="0" name="monthly_target_revenue_xaf" value="' + esc(st.monthly_target_revenue_xaf ?? 0) + '"></div>' +
              '<div class="adm-field"><label>' + esc(t("Objectif abonnés / mois", "Monthly target subscribers")) + '</label><input type="number" min="0" name="monthly_target_subscribers" value="' + esc(st.monthly_target_subscribers ?? 0) + '"></div>' +
            '</div>' +
            '<button type="submit" class="adm-btn primary">' + esc(t("Enregistrer les paramètres", "Save settings")) + '</button>' +
          '</form><div id="admSetRes"></div>' +
        '</div>' +
        renderPaymentProvidersCard()
      ) : '') +
      '<div class="adm-card"><h2><span>' + esc(t("Annonces ciblées", "Targeted announcements")) + ' (' + annList.length + ')</span>' +
        (isManager ? '<button type="button" class="adm-btn sm primary" data-adm-act="add-announcement">' + esc(t("+ Nouvelle annonce", "+ New announcement")) + '</button>' : '') + '</h2>' +
        '<div class="adm-list">' + (annList.length ? annList.map((a) => (
          '<div class="adm-item">' +
            '<div class="adm-item-top"><div><div class="adm-item-title">' + esc(a.title_fr) + '</div><div class="adm-item-sub">' + esc(a.kind) + ' · ' + esc(t("Audience", "Audience")) + ' : ' + esc(a.audience) + '</div></div>' +
            '<span class="adm-pill ' + (a.is_active ? "active" : "cancelled") + '">' + (a.is_active ? t("Active", "Active") : t("Inactive", "Inactive")) + '</span></div>' +
            '<div style="font-size:13px">' + esc(a.body_fr) + '</div>' +
            (isManager ? '<div class="adm-actions"><button type="button" class="adm-btn sm" data-adm-act="edit-announcement" data-aid="' + esc(a.id) + '">' + esc(t("Modifier", "Edit")) + '</button>' +
              '<button type="button" class="adm-btn sm danger" data-adm-act="delete-announcement" data-aid="' + esc(a.id) + '">' + esc(t("Supprimer", "Delete")) + '</button></div>' : '') +
          '</div>'
        )).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucune annonce.", "No announcements.")) + '</p>') + '</div>' +
      '</div>' +
      '<div class="adm-card"><h2>' + esc(t("Avis chauffeurs", "Driver feedback")) + ' (' + fbList.length + ')</h2>' +
        '<div class="adm-list">' + (fbList.length ? fbList.map((fb) => (
          '<div class="adm-item">' +
            '<div class="adm-item-top"><div><div class="adm-item-title">' + esc(fb.email) + (fb.rating ? ' <span class="adm-stars">' + "★".repeat(Math.max(1, Math.min(5, fb.rating))) + '</span>' : '') + '</div>' +
            '<div class="adm-item-sub">' + esc(fmtDate(fb.created_at, true)) + (fb.app_version ? " · " + esc(fb.app_version) : "") + '</div></div>' +
            '<span class="adm-pill ' + (fb.status === "resolved" ? "active" : (fb.status === "new" ? "trial" : "info")) + '">' + esc(fb.status) + '</span></div>' +
            '<div style="font-size:13.5px">' + esc(fb.message) + '</div>' +
            '<div class="adm-actions">' +
              (fb.status !== "reviewed" ? '<button type="button" class="adm-btn sm" data-adm-act="fb-status" data-fid="' + esc(fb.id) + '" data-st="reviewed">' + esc(t("Marquer lu", "Mark reviewed")) + '</button>' : '') +
              (fb.status !== "resolved" ? '<button type="button" class="adm-btn sm ok" data-adm-act="fb-status" data-fid="' + esc(fb.id) + '" data-st="resolved">' + esc(t("Résolu", "Resolved")) + '</button>' : '') +
            '</div>' +
          '</div>'
        )).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucun avis reçu.", "No feedback yet.")) + '</p>') + '</div>' +
      '</div>' +
      '<div class="adm-card"><h2>' + esc(t("Journal des erreurs techniques", "Technical error log")) + ' (' + errList.length + ')</h2>' +
        '<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Date</th><th>Utilisateur</th><th>Version / Plateforme</th><th>Erreur</th></tr></thead><tbody>' +
        (errList.length ? errList.map((e) =>
          '<tr><td>' + esc(fmtDate(e.created_at, true)) + '</td><td>' + esc(e.user_email) + '</td><td>' + esc([e.app_version, e.platform].filter(Boolean).join(" / ") || "—") + '</td><td>' + esc(e.error_message) + (e.context ? '<br><span class="adm-muted">' + esc(e.context) + '</span>' : '') + '</td></tr>'
        ).join("") : '<tr><td colspan="4" class="adm-muted">' + esc(t("Aucune erreur enregistrée.", "No errors recorded.")) + '</td></tr>') +
        '</tbody></table></div>' +
      '</div>' +
      renderUsageBreakdownCard()
    );
  }

  function renderUsageBreakdownCard() {
    const users = dash?.users || [];
    const now = Date.now();
    const d7 = 7 * 86400000;
    const d30 = 30 * 86400000;
    let act7 = 0, inact7_30 = 0, inact30 = 0;
    const cities = {};
    users.forEach((u) => {
      const ts = new Date(u.last_sync_at || u.last_sign_in_at || u.created_at || 0).getTime();
      const age = now - (Number.isFinite(ts) ? ts : 0);
      if (age <= d7) act7++;
      else if (age <= d30) inact7_30++;
      else inact30++;
      const c = String(u.city || u.country || "").trim();
      if (c) cities[c] = (cities[c] || 0) + 1;
    });
    const topCities = Object.entries(cities).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const errByPlat = {};
    errList.forEach((e) => {
      const k = [e.app_version || "?", e.platform || "web"].join(" / ");
      errByPlat[k] = (errByPlat[k] || 0) + 1;
    });
    const topPlats = Object.entries(errByPlat).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const tot = Math.max(1, users.length);
    return (
      '<div class="adm-row-2">' +
        '<div class="adm-card"><h2>' + esc(t("Activité & villes des chauffeurs", "Driver activity & cities")) + '</h2><div class="adm-bars">' +
          '<div class="adm-bar-row"><span>' + esc(t("Actifs < 7 j", "Active < 7d")) + '</span><div class="adm-track"><i style="width:' + Math.round((act7 / tot) * 100) + '%;background:var(--pos)"></i></div><b>' + act7 + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Inactifs 7–30 j", "Inactive 7–30d")) + '</span><div class="adm-track"><i style="width:' + Math.round((inact7_30 / tot) * 100) + '%;background:var(--gold)"></i></div><b>' + inact7_30 + '</b></div>' +
          '<div class="adm-bar-row"><span>' + esc(t("Inactifs > 30 j", "Inactive > 30d")) + '</span><div class="adm-track"><i style="width:' + Math.round((inact30 / tot) * 100) + '%;background:var(--neg)"></i></div><b>' + inact30 + '</b></div>' +
        '</div>' +
        (topCities.length ? '<div class="adm-meta" style="margin-top:10px">' + topCities.map(([c, n]) => '<span>' + esc(c) + ' : <b>' + n + '</b></span>').join("") + '</div>' : '<p class="adm-muted" style="margin:8px 0 0">' + esc(t("Aucune ville renseignée.", "No cities reported yet.")) + '</p>') +
        '</div>' +
        '<div class="adm-card"><h2>' + esc(t("Versions & plateformes (erreurs signalées)", "Versions & platforms (reported errors)")) + '</h2>' +
          (topPlats.length ? '<div class="adm-meta">' + topPlats.map(([k, n]) => '<span>' + esc(k) + ' : <b>' + n + '</b></span>').join("") + '</div>' : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucune erreur signalée par version / appareil.", "No version/device errors reported.")) + '</p>') +
          '<p class="adm-muted" style="margin:10px 0 0">' + esc(t("Les erreurs techniques PWA / Android sont remontées automatiquement de manière silencieuse (max 3 par session).", "PWA / Android errors are reported silently (max 3 per session).")) + '</p>' +
        '</div>' +
      '</div>'
    );
  }

  function bindSettingsForm() {
    document.getElementById("admSettingsForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const res = document.getElementById("admSetRes");
      res.innerHTML = "";
      try {
        const { error } = await sb.rpc("fintrack_admin_update_settings", {
          p_partner_rate_g1: Number(fd.get("partner_rate_g1")),
          p_partner_rate_g2: Number(fd.get("partner_rate_g2")),
          p_partner_rate_g3: Number(fd.get("partner_rate_g3")),
          p_user_direct_rate: Number(fd.get("user_direct_rate")),
          p_commission_hold_days: Math.round(Number(fd.get("commission_hold_days"))),
          p_commission_window_months: Math.round(Number(fd.get("commission_window_months"))),
          p_ai_cost_per_request_xaf: Number(fd.get("ai_cost_per_request_xaf")),
          p_monthly_target_revenue_xaf: Math.round(Number(fd.get("monthly_target_revenue_xaf"))),
          p_monthly_target_subscribers: Math.round(Number(fd.get("monthly_target_subscribers"))),
        });
        if (error) throw error;
        toast(t("Paramètres enregistrés !", "Settings saved!"));
        await loadHealth(true);
      } catch (err) {
        res.innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
    bindPaymentProviderForms();
  }

  function renderPaymentProvidersCard() {
    if (!paymentProviders.length) {
      return '<div class="adm-card"><h2>' + esc(t("Passerelles de paiement (Fapshi / Chariow / Jèko)", "Payment gateways (Fapshi / Chariow / Jèko)")) + '</h2>' +
        '<p class="adm-muted" style="margin:0">' + esc(t("Exécutez fintrack-payments-step10.sql et fintrack-chariow-link.sql dans Supabase → SQL Editor pour activer la gestion des passerelles.", "Run fintrack-payments-step10.sql and fintrack-chariow-link.sql in Supabase → SQL Editor to manage gateways.")) + '</p></div>';
    }
    return '<div class="adm-card"><h2>' + esc(t("Passerelles de paiement (multi-prestataires)", "Payment gateways (multi-provider)")) + '</h2>' +
      '<p class="adm-muted" style="margin:0 0 12px">' + esc(t("Aucune clé API secrète n’est stockée ici : les clés Fapshi Live restent exclusivement dans Supabase → Edge Functions → Secrets.", "No secret API keys are stored here: Fapshi Live keys live exclusively in Supabase → Edge Functions → Secrets.")) + '</p>' +
      paymentProviders.map((p) => {
        const cfg = (p.config && typeof p.config === "object") ? p.config : {};
        const links = (cfg.payment_links && typeof cfg.payment_links === "object") ? cfg.payment_links : {};
        const isChariow = p.code === "chariow";
        const isJeko = p.code === "jeko";
        const showLinks = isChariow || isJeko || p.integration_mode === "link";
        const countryLabel = (p.countries || []).map((c) => c === "*" ? t("Hors CM (tous)", "Outside CM (all)") : c).join(", ") || "—";
        return '<form class="adm-item adm-pay-prov-form" data-pcode="' + esc(p.code) + '" style="margin-bottom:12px">' +
          '<div class="adm-item-top"><div><div class="adm-item-title">' + esc(p.display_name) + ' (' + esc(countryLabel) + ' · ' + esc(p.currency) + ')</div>' +
          '<div class="adm-item-sub">' + esc(cfg.notes ? cfg.notes : p.code) + '</div></div>' +
          '<span class="adm-pill ' + (p.is_enabled ? "active" : "cancelled") + '">' + esc(p.is_enabled ? t("Active", "Enabled") : t("Inactive", "Disabled")) + '</span></div>' +
          '<div class="adm-row-3" style="margin-top:8px">' +
            '<label style="display:flex;align-items:center;gap:8px;font-weight:700"><input type="checkbox" name="is_enabled"' + (p.is_enabled ? " checked" : "") + '> ' + esc(t("Activée", "Enabled")) + '</label>' +
            '<label style="display:flex;align-items:center;gap:8px;font-weight:700"><input type="checkbox" name="is_default"' + (p.is_default ? " checked" : "") + '> ' + esc(t("Par défaut (pays non renseigné)", "Default (unknown country)")) + '</label>' +
            '<div class="adm-field" style="margin:0"><label>' + esc(t("Mode d’intégration", "Integration mode")) + '</label><select name="integration_mode">' +
              '<option value="api"' + (p.integration_mode === "api" ? " selected" : "") + '>API officielle</option>' +
              '<option value="link"' + (p.integration_mode === "link" ? " selected" : "") + '>' + esc(t("Lien de paiement (vérif. manuelle)", "Payment link (manual verify)")) + '</option>' +
            '</select></div>' +
          '</div>' +
          (showLinks ? (
            '<div class="adm-muted" style="margin:8px 0;font-size:12.5px">⚠️ ' + esc(isChariow
              ? t("Lien Chariow (numéros hors Cameroun ≠ +237) : après paiement, le client envoie sa capture d’écran sur WhatsApp et vous activez l’abonnement manuellement dans sa fiche.", "Chariow link (non-Cameroon numbers ≠ +237): after paying, the customer sends their screenshot on WhatsApp and you activate their subscription manually.")
              : t("Mode lien externe : un lien statique ne prouve JAMAIS un paiement. L’abonnement ne sera pas activé automatiquement tant que l’API officielle n’est pas intégrée.", "External link mode: a static link NEVER proves payment. Subscriptions will not auto-activate until the official API is integrated.")) + '</div>' +
            '<div class="adm-row-2">' +
              '<div class="adm-field"><label>' + esc(t("Lien général (repli si un seul lien)", "General link (fallback if single link)")) + '</label><input type="url" name="default_link" placeholder="https://..." value="' + esc(cfg.default_link || "") + '"></div>' +
              '<div class="adm-field"><label>' + esc(t("WhatsApp pour captures d’écran", "WhatsApp for screenshots")) + '</label><input type="tel" name="whatsapp_phone" placeholder="237686939143" value="' + esc(cfg.whatsapp_phone || "237686939143") + '"></div>' +
            '</div>' +
            '<div class="adm-row-2">' +
              '<div class="adm-field"><label>Lien Mensuel (2 500)</label><input type="url" name="link_monthly" placeholder="https://..." value="' + esc(links.monthly || "") + '"></div>' +
              '<div class="adm-field"><label>Lien Trimestriel (6 500)</label><input type="url" name="link_quarterly" placeholder="https://..." value="' + esc(links.quarterly || "") + '"></div>' +
            '</div>' +
            '<div class="adm-row-2">' +
              '<div class="adm-field"><label>Lien Semestriel (12 000)</label><input type="url" name="link_semiannual" placeholder="https://..." value="' + esc(links.semiannual || "") + '"></div>' +
              '<div class="adm-field"><label>Lien Annuel (22 000)</label><input type="url" name="link_annual" placeholder="https://..." value="' + esc(links.annual || "") + '"></div>' +
            '</div>'
          ) : '') +
          '<div class="adm-actions"><button type="submit" class="adm-btn sm primary">' + esc(t("Enregistrer", "Save")) + ' ' + esc(p.display_name) + '</button></div>' +
        '</form>';
      }).join("") +
      '<div id="admPayProvMsg"></div></div>';
  }

  function bindPaymentProviderForms() {
    document.querySelectorAll(".adm-pay-prov-form").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const code = form.getAttribute("data-pcode");
        const fd = new FormData(form);
        const msgBox = document.getElementById("admPayProvMsg");
        if (msgBox) msgBox.innerHTML = "";
        const existing = paymentProviders.find((x) => x.code === code) || {};
        const nextCfg = Object.assign({}, existing.config || {});
        const mode = String(fd.get("integration_mode") || "api");
        if (code === "chariow" || code === "jeko" || mode === "link") {
          nextCfg.default_link = String(fd.get("default_link") || "").trim();
          nextCfg.whatsapp_phone = String(fd.get("whatsapp_phone") || "237686939143").replace(/\D/g, "") || "237686939143";
          nextCfg.payment_links = {
            monthly: String(fd.get("link_monthly") || "").trim(),
            quarterly: String(fd.get("link_quarterly") || "").trim(),
            semiannual: String(fd.get("link_semiannual") || "").trim(),
            annual: String(fd.get("link_annual") || "").trim(),
          };
        }
        try {
          const { error } = await sb.rpc("fintrack_admin_update_payment_provider", {
            p_code: code,
            p_is_enabled: fd.get("is_enabled") === "on",
            p_is_default: fd.get("is_default") === "on",
            p_integration_mode: mode,
            p_config: nextCfg,
          });
          if (error) throw error;
          toast(t("Passerelle mise à jour !", "Gateway updated!"));
          const rP = await sb.rpc("fintrack_admin_list_payment_providers");
          if (!rP.error && Array.isArray(rP.data)) paymentProviders = rP.data;
          renderContent();
        } catch (err) {
          if (msgBox) msgBox.innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    });
  }

  async function sendAdminWebPush(payload) {
    try {
      if (!sb || !payload) return;
      const { data: sd } = await sb.auth.getSession();
      const token = sd && sd.session ? sd.session.access_token : "";
      if (!token) return;
      await fetch(EDGE_PUSH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + token,
        },
        body: JSON.stringify(payload),
      });
    } catch (_) {
      // Envoi push best-effort : ne bloque jamais l'enregistrement du message/annonce
    }
  }

  function openAnnouncementModal(existing) {
    const isEdit = Boolean(existing && existing.id);
    openModal(isEdit ? t("Modifier l’annonce", "Edit announcement") : t("Nouvelle annonce ciblée", "New announcement"), (
      '<form id="admAnnForm">' +
        '<div class="adm-row-2">' +
          '<div class="adm-field"><label>' + esc(t("Type", "Kind")) + '</label><select name="kind"><option value="info"' + (isEdit && existing.kind === "info" ? " selected" : "") + '>Info</option><option value="update"' + (isEdit && existing.kind === "update" ? " selected" : "") + '>' + esc(t("Mise à jour", "Update")) + '</option><option value="maintenance"' + (isEdit && existing.kind === "maintenance" ? " selected" : "") + '>Maintenance</option></select></div>' +
          '<div class="adm-field"><label>' + esc(t("Audience", "Audience")) + '</label><select name="audience"><option value="all"' + (isEdit && existing.audience === "all" ? " selected" : "") + '>' + esc(t("Tous", "All")) + '</option><option value="trial"' + (isEdit && existing.audience === "trial" ? " selected" : "") + '>' + esc(t("Essai", "Trial")) + '</option><option value="active"' + (isEdit && existing.audience === "active" ? " selected" : "") + '>' + esc(t("Actifs", "Active")) + '</option><option value="expired"' + (isEdit && existing.audience === "expired" ? " selected" : "") + '>' + esc(t("Expirés", "Expired")) + '</option></select></div>' +
        '</div>' +
        '<div class="adm-field"><label>' + esc(t("Titre (FR)", "Title (FR)")) + '</label><input name="title_fr" required value="' + esc(isEdit ? existing.title_fr : "") + '"></div>' +
        '<div class="adm-field"><label>' + esc(t("Message (FR)", "Body (FR)")) + '</label><textarea name="body_fr" required>' + esc(isEdit ? existing.body_fr : "") + '</textarea></div>' +
        '<div class="adm-field"><label>' + esc(t("Titre (EN, optionnel)", "Title (EN, optional)")) + '</label><input name="title_en" value="' + esc(isEdit ? (existing.title_en || "") : "") + '"></div>' +
        '<div class="adm-field"><label>' + esc(t("Message (EN, optionnel)", "Body (EN, optional)")) + '</label><textarea name="body_en">' + esc(isEdit ? (existing.body_en || "") : "") + '</textarea></div>' +
        '<label style="display:flex;align-items:center;gap:8px;margin:0 0 12px;font-weight:700"><input type="checkbox" name="is_active"' + (!isEdit || existing.is_active ? " checked" : "") + '> ' + esc(t("Annonce active", "Active announcement")) + '</label>' +
        '<button type="submit" class="adm-btn primary block">' + esc(isEdit ? t("Enregistrer", "Save") : t("Publier l’annonce", "Publish announcement")) + '</button>' +
      '</form><div id="admModalMsg"></div>'
    ));
    document.getElementById("admAnnForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      try {
        const { error } = await sb.rpc("fintrack_admin_save_announcement", {
          p_id: isEdit ? existing.id : null,
          p_title_fr: String(fd.get("title_fr") || ""),
          p_body_fr: String(fd.get("body_fr") || ""),
          p_title_en: String(fd.get("title_en") || ""),
          p_body_en: String(fd.get("body_en") || ""),
          p_kind: String(fd.get("kind") || "info"),
          p_audience: String(fd.get("audience") || "all"),
          p_ends_at: null,
          p_is_active: fd.get("is_active") === "on",
        });
        if (error) throw error;
        if (!isEdit && fd.get("is_active") === "on") {
          const kind = String(fd.get("kind") || "info");
          const annTitle = String(fd.get("title_fr") || "").trim().slice(0, 110) || "Annonce FinTrack Pro";
          const annBody = String(fd.get("body_fr") || "").replace(/\s+/g, " ").trim().slice(0, 140);
          sendAdminWebPush({
            audience: String(fd.get("audience") || "all"),
            eventId: "ann-" + Date.now(),
            category: kind === "maintenance" ? "important" : "ordinary",
            action: "support",
            title: annTitle,
            body: annBody || "Nouvelle annonce disponible dans Nous écrire.",
          });
        }
        toast(t("Annonce enregistrée !", "Announcement saved!"));
        closeModal();
        await loadHealth(true);
      } catch (err) {
        document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  function renderContent() {
    const root = document.getElementById("admContent");
    if (!dash) {
      root.innerHTML = '<div class="adm-card"><p class="adm-muted">' + esc(t("Chargement…", "Loading…")) + '</p></div>';
      return;
    }
    if (tab === "dashboard") root.innerHTML = renderDashboard();
    else if (tab === "drivers") root.innerHTML = renderDrivers();
    else if (tab === "sales") { root.innerHTML = renderSales(); bindManualActivate(); }
    else if (tab === "finance") root.innerHTML = renderFinance();
    else if (tab === "messages") { root.innerHTML = renderMessages(); bindMessageComposer(); }
    else if (tab === "partners") root.innerHTML = renderPartners();
    else if (tab === "team") root.innerHTML = renderTeam();
    else if (tab === "health") { root.innerHTML = renderHealth(); bindSettingsForm(); }
    else root.innerHTML = renderNextStepCard(tab);
  }

  function computeBusinessStats() {
    const users = dash?.users || [];
    const now = Date.now();
    const d7 = 7 * 86400000;
    let mrr = 0;
    let buyers = 0;
    let repeaters = 0;
    let inactive7 = 0;
    users.forEach((u) => {
      if (u.effective_status === "active" && u.sub_plan && PLANS[u.sub_plan]) {
        const months = u.sub_plan === "annual" ? 12 : (u.sub_plan === "semiannual" ? 6 : (u.sub_plan === "quarterly" ? 3 : 1));
        mrr += Math.round(PLANS[u.sub_plan].price / months);
      }
      if ((Number(u.sales_count) || 0) >= 1) buyers++;
      if ((Number(u.sales_count) || 0) >= 2) repeaters++;
      const ts = new Date(u.last_sync_at || u.last_sign_in_at || u.created_at || 0).getTime();
      if (now - (Number.isFinite(ts) ? ts : 0) > d7) inactive7++;
    });
    let cashXaf = 0, mmXaf = 0, bankOtherXaf = 0;
    salesList.forEach((s) => {
      if (s.status !== "valid") return;
      const amt = Number(s.amount_xaf) || 0;
      if (s.payment_method === "cash") cashXaf += amt;
      else if (s.payment_method === "mobile_money") mmXaf += amt;
      else bankOtherXaf += amt;
    });
    const renewalRate = buyers > 0 ? Math.round((repeaters / buyers) * 100) : 0;
    return { mrr, buyers, repeaters, renewalRate, inactive7, cashXaf, mmXaf, bankOtherXaf };
  }

  function buildFollowupWhatsAppUrl(u, reasonText) {
    const name = u.full_name ? " " + u.full_name : "";
    const msg =
      "Bonjour" + name + ", c'est l'équipe FinTrack Pro ! " + reasonText +
      " Besoin d'un coup de main ou souhaitez-vous activer / prolonger votre abonnement ? Écrivez-nous ici ou sur https://fintrackpro.app/";
    const phone = String(u.phone || "").replace(/\D/g, "");
    return (phone ? "https://wa.me/" + phone : "https://wa.me/") + "?text=" + encodeURIComponent(msg);
  }

  function buildFollowupQueue() {
    const users = dash?.users || [];
    const now = Date.now();
    const h48 = 2 * 86400000;
    const d14 = 14 * 86400000;
    const d7 = 7 * 86400000;
    const items = [];
    users.forEach((u) => {
      if (u.account_status !== "active") return;
      const expTs = u.sub_expires_at ? new Date(u.sub_expires_at).getTime() : NaN;
      const actTs = new Date(u.last_sync_at || u.last_sign_in_at || u.created_at || 0).getTime();
      if (u.effective_status === "trial" && Number.isFinite(expTs) && expTs - now <= h48 && expTs > now) {
        items.push({ u, prio: 1, tag: t("Essai < 48 h", "Trial < 48h"), pill: "trial", reason: t("Votre essai gratuit FinTrack Pro se termine très bientôt.", "Your FinTrack Pro free trial is ending very soon.") });
      } else if (u.effective_status === "expired" && Number.isFinite(expTs) && now - expTs <= d14) {
        items.push({ u, prio: 2, tag: t("Expiré récent", "Recently expired"), pill: "expired", reason: t("Votre accès FinTrack Pro est arrivé à expiration.", "Your FinTrack Pro access has expired.") });
      } else if (u.crm_status === "followup") {
        items.push({ u, prio: 3, tag: t("Relance CRM", "CRM follow-up"), pill: "info", reason: t("Nous faisons un petit point concernant votre compte FinTrack Pro.", "Checking in regarding your FinTrack Pro account.") });
      } else if (Number.isFinite(actTs) && now - actTs > d7) {
        items.push({ u, prio: 4, tag: t("Inactif ≥ 7 j", "Inactive ≥ 7d"), pill: "cancelled", reason: t("Nous n'avons plus vu d'activité récente sur votre compte FinTrack Pro.", "We haven't seen recent activity on your FinTrack Pro account.") });
      }
    });
    return items.sort((a, b) => a.prio - b.prio).slice(0, 12);
  }

  function renderDashboard() {
    const k = dash.kpis || {};
    const ss = dash.sales_summary || {};
    const bs = computeBusinessStats();
    const followups = buildFollowupQueue();
    const total = Math.max(1, Number(k.total_users) || 0);
    const pct = (n) => Math.min(100, Math.round(((Number(n) || 0) / total) * 100));
    const conv = Number(k.total_trial_users) > 0
      ? Math.round(((Number(k.converted_from_trial) || 0) / Number(k.total_trial_users)) * 100)
      : 0;
    const canManage = myRole === "owner" || myRole === "admin";

    const followupHtml = followups.length ? followups.map((it) => (
      '<div class="adm-item">' +
        '<div class="adm-item-top">' +
          '<div><div class="adm-item-title">' + esc(it.u.full_name || it.u.email) + '</div>' +
          '<div class="adm-item-sub">' + esc([it.u.email, it.u.phone, it.u.city].filter(Boolean).join(" · ")) + '</div></div>' +
          '<span class="adm-pill ' + esc(it.pill) + '">' + esc(it.tag) + '</span>' +
        '</div>' +
        '<div class="adm-actions">' +
          '<a class="adm-btn sm primary" target="_blank" rel="noopener" href="' + esc(buildFollowupWhatsAppUrl(it.u, it.reason)) + '">' + esc(t("Relancer WhatsApp", "Follow up WhatsApp")) + '</a>' +
          (canManage ? '<button type="button" class="adm-btn sm navy" data-adm-act="activate" data-uid="' + esc(it.u.user_id) + '">' + esc(t("Activer", "Activate")) + '</button>' : '') +
          '<button type="button" class="adm-btn sm" data-adm-act="open-driver" data-uid="' + esc(it.u.user_id) + '">' + esc(t("Fiche", "Profile")) + '</button>' +
        '</div>' +
      '</div>'
    )).join("") : '<p class="adm-muted" style="margin:4px 0">' + esc(t("Aucune relance urgente aujourd’hui.", "No urgent follow-ups today.")) + '</p>';

    return (
      '<div class="adm-kpis">' +
        '<div class="adm-kpi navy"><span>' + esc(t("Encaissements du mois", "This month revenue")) + '</span><strong>' + esc(fmtMoney(ss.month_sales_xaf)) + '</strong><small>' + esc(t("MRR estimé : ", "Est. MRR: ")) + esc(fmtMoney(bs.mrr)) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Chauffeurs inscrits", "Registered drivers")) + '</span><strong>' + esc(k.total_users || 0) + '</strong><small>+' + esc(k.new_today || 0) + ' ' + esc(t("aujourd’hui", "today")) + ' · +' + esc(k.new_7d || 0) + ' / 7 j</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Abonnés / Essais", "Paid / Trials")) + '</span><strong>' + esc(k.sub_active || 0) + ' / ' + esc(k.sub_trial || 0) + '</strong><small>' + esc(conv) + '% ' + esc(t("conversion", "conv.")) + ' · ' + esc(bs.renewalRate) + '% ' + esc(t("renouvellement", "renewal")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Actifs 7 j / Inactifs ≥ 7 j", "Active 7d / Inactive ≥ 7d")) + '</span><strong>' + esc(k.active_7d || 0) + ' / ' + esc(bs.inactive7) + '</strong><small>' + esc(k.blocked_count || 0) + ' ' + esc(t("comptes bloqués", "blocked")) + '</small></div>' +
      '</div>' +
      '<div class="adm-card"><h2><span>' + esc(t("À traiter maintenant", "Action items")) + '</span>' +
        (canManage ? '<button type="button" class="adm-btn sm primary" data-adm-goto="sales">' + esc(t("+ Activer un abonnement", "+ Activate subscription")) + '</button>' : '') +
      '</h2><div class="adm-todo-grid">' +
        '<button type="button" class="adm-todo ' + (k.unread_messages > 0 ? "warn" : "") + '" data-adm-goto="messages"><strong>' + esc(k.unread_messages || 0) + '</strong><span>' + esc(t("Messages non lus", "Unread messages")) + '</span></button>' +
        '<button type="button" class="adm-todo ' + (k.trials_ending_3d > 0 ? "warn" : "") + '" data-adm-filter="trial"><strong>' + esc(k.trials_ending_3d || 0) + '</strong><span>' + esc(t("Essais finissant < 3 j", "Trials ending < 3d")) + '</span></button>' +
        '<button type="button" class="adm-todo ' + (bs.inactive7 > 0 ? "warn" : "") + '" data-adm-filter="inactive7d"><strong>' + esc(bs.inactive7) + '</strong><span>' + esc(t("Inactifs ≥ 7 j", "Inactive ≥ 7d")) + '</span></button>' +
        '<button type="button" class="adm-todo ' + (k.commissions_to_pay_xaf > 0 ? "warn" : "") + '" data-adm-goto="partners"><strong>' + esc(fmtMoney(k.commissions_to_pay_xaf)) + '</strong><span>' + esc(t("Commissions dues", "Commissions due")) + '</span></button>' +
      '</div></div>' +
      '<div class="adm-card"><h2><span>' + esc(t("À relancer aujourd’hui", "Follow-ups today")) + ' (' + followups.length + ')</span>' +
        '<button type="button" class="adm-btn sm" data-adm-filter="inactive7d">' + esc(t("Voir les inactifs", "View inactive")) + '</button></h2>' +
        '<div class="adm-list">' + followupHtml + '</div>' +
      '</div>' +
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
        '</div><p class="adm-muted" style="margin:12px 0 0">Mobile Money : <b>' + esc(fmtMoney(ss.pay_mobile_money_xaf)) + '</b> · Espèces : <b>' + esc(fmtMoney(ss.pay_cash_xaf)) + '</b> · Cumul : <b>' + esc(fmtMoney(ss.total_sales_xaf)) + '</b></p></div>' +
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
    const d7 = 7 * 86400000;
    const now = Date.now();
    return list.filter((u) => {
      if (filterSt === "blocked" && u.account_status === "active") return false;
      else if (filterSt === "followup" && u.crm_status !== "followup") return false;
      else if (filterSt === "inactive7d") {
        const ts = new Date(u.last_sync_at || u.last_sign_in_at || u.created_at || 0).getTime();
        if (now - (Number.isFinite(ts) ? ts : 0) <= d7) return false;
      }
      else if (!["all", "blocked", "followup", "inactive7d"].includes(filterSt) && u.effective_status !== filterSt) return false;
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
            '<option value="inactive7d"' + (filterSt === "inactive7d" ? " selected" : "") + '>' + esc(t("Inactifs ≥ 7 j", "Inactive ≥ 7d")) + '</option>' +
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
          expires_at: data.expires_at,
          status: "valid",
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
            '<button type="button" class="adm-btn navy block" id="admModalDownloadRcpt">' + esc(t("Télécharger le reçu (PDF / Imprimer)", "Download receipt (PDF / Print)")) + '</button>' +
            '<button type="button" class="adm-btn block" data-adm-close>' + esc(t("Fermer", "Close")) + '</button>' +
          '</div>';
        document.getElementById("admModalDownloadRcpt")?.addEventListener("click", () => downloadSaleReceiptHtml(saleObj));
        await loadAll();
      } catch (err) {
        btn.disabled = false;
        document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  function sortedDriversForActivation(query) {
    const rank = { expired: 0, trial: 1, none: 2, active: 3 };
    const q = String(query || "").trim().toLowerCase();
    return (dash?.users || [])
      .filter((u) => !q || [u.full_name, u.email, u.phone].some((v) => String(v || "").toLowerCase().includes(q)))
      .slice()
      .sort((a, b) => {
        const ra = rank[a.effective_status] ?? 4;
        const rb = rank[b.effective_status] ?? 4;
        if (ra !== rb) return ra - rb;
        return String(a.full_name || a.email || "").localeCompare(String(b.full_name || b.email || ""));
      });
  }

  function renderManualActivateCard() {
    const today = new Date().toISOString().slice(0, 10);
    const list = sortedDriversForActivation("");
    const opts = list.map((u) => (
      '<option value="' + esc(u.user_id) + '">' +
        esc((u.full_name || u.email) + " — " + statusLabel(u.effective_status) + (u.phone ? " · " + u.phone : "")) +
      '</option>'
    )).join("");
    return (
      '<div class="adm-card" id="admManualActivateCard">' +
        '<h2><span>' + esc(t("Activation manuelle (paiement reçu)", "Manual activation (payment received)")) + '</span></h2>' +
        '<p class="adm-muted" style="margin:-6px 0 12px">' + esc(t("Un chauffeur vous a payé en espèces ou par Mobile Money ? Sélectionnez son compte, validez le montant reçu : son abonnement s’active aussitôt avec génération automatique du reçu N° FT-AAAAMM-XXXX et des commissions parrainage.", "Driver paid in cash or Mobile Money? Select their account and confirm the amount: the subscription activates immediately with automatic FT-YYYYMM-XXXX receipt and referral commissions.")) + '</p>' +
        '<form id="admManualActForm">' +
          '<div class="adm-field"><label for="admManSearch">' + esc(t("Rechercher un chauffeur (nom, e-mail, tél.)", "Search driver (name, email, phone)")) + '</label>' +
            '<input id="admManSearch" type="search" placeholder="' + esc(t("Ex. Jean, 690…, gmail…", "e.g. John, 690…, gmail…")) + '" autocomplete="off"></div>' +
          '<div class="adm-field"><label for="admManDriver">' + esc(t("Compte chauffeur", "Driver account")) + ' *</label>' +
            '<select id="admManDriver" name="user_id" required>' +
              (list.length ? opts : '<option value="">' + esc(t("Aucun chauffeur trouvé", "No driver found")) + '</option>') +
            '</select></div>' +
          '<div class="adm-row-2">' +
            '<div class="adm-field"><label for="admManPlan">' + esc(t("Formule", "Plan")) + '</label>' +
              '<select id="admManPlan" name="plan">' +
                Object.entries(PLANS).map(([k, v]) => '<option value="' + k + '">' + esc((lang === "en" ? v.en : v.fr) + " — " + fmtMoney(v.price)) + '</option>').join("") +
              '</select></div>' +
            '<div class="adm-field"><label for="admManAmount">' + esc(t("Montant reçu (FCFA)", "Amount received (FCFA)")) + '</label>' +
              '<input id="admManAmount" name="amount" type="number" min="0" value="2500" required></div>' +
          '</div>' +
          '<div class="adm-row-2">' +
            '<div class="adm-field"><label for="admManMethod">' + esc(t("Mode de paiement", "Payment method")) + '</label>' +
              '<select id="admManMethod" name="method">' +
                '<option value="cash">' + esc(t("Espèces (en main propre)", "Cash (in person)")) + '</option>' +
                '<option value="mobile_money">Mobile Money</option>' +
                '<option value="bank">' + esc(t("Virement bancaire", "Bank transfer")) + '</option>' +
                '<option value="other">' + esc(t("Autre", "Other")) + '</option>' +
              '</select></div>' +
            '<div class="adm-field"><label for="admManDate">' + esc(t("Date de paiement", "Payment date")) + '</label>' +
              '<input id="admManDate" name="paid_at" type="date" value="' + today + '" required></div>' +
          '</div>' +
          '<div class="adm-field"><label for="admManRef">' + esc(t("Référence / note (facultatif)", "Reference / note (optional)")) + '</label>' +
            '<input id="admManRef" name="ref" placeholder="' + esc(t("Ex. Reçu main propre Yaoundé / ID OM-MOMO", "e.g. Cash Yaoundé / OM-MOMO ID")) + '"></div>' +
          '<button type="submit" class="adm-btn primary block" id="admManSubmit"' + (list.length ? '' : ' disabled') + '>' + esc(t("Activer & générer le reçu", "Activate & generate receipt")) + '</button>' +
        '</form>' +
        '<div id="admManMsg" style="margin-top:8px"></div>' +
      '</div>'
    );
  }

  function bindManualActivate() {
    const searchInp = document.getElementById("admManSearch");
    const driverSel = document.getElementById("admManDriver");
    const planSel = document.getElementById("admManPlan");
    const amtInp = document.getElementById("admManAmount");
    const form = document.getElementById("admManualActForm");
    if (!form) return;

    searchInp?.addEventListener("input", () => {
      const filtered = sortedDriversForActivation(searchInp.value);
      if (!driverSel) return;
      driverSel.innerHTML = filtered.length
        ? filtered.map((u) => '<option value="' + esc(u.user_id) + '">' + esc((u.full_name || u.email) + " — " + statusLabel(u.effective_status) + (u.phone ? " · " + u.phone : "")) + '</option>').join("")
        : '<option value="">' + esc(t("Aucun chauffeur trouvé", "No driver found")) + '</option>';
      const btn = document.getElementById("admManSubmit");
      if (btn) btn.disabled = !filtered.length;
    });
    planSel?.addEventListener("change", () => {
      if (PLANS[planSel.value] && amtInp) amtInp.value = String(PLANS[planSel.value].price);
    });
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const msgBox = document.getElementById("admManMsg");
      const btn = document.getElementById("admManSubmit");
      if (msgBox) msgBox.innerHTML = "";
      const fd = new FormData(form);
      const uid = String(fd.get("user_id") || "");
      const u = findDriver(uid);
      if (!u) {
        if (msgBox) msgBox.innerHTML = '<div class="adm-err">' + esc(t("Sélectionnez un compte chauffeur valide.", "Select a valid driver account.")) + '</div>';
        return;
      }
      const plan = String(fd.get("plan") || "monthly");
      const method = String(fd.get("method") || "cash");
      const amount = Number(fd.get("amount")) || 0;
      const ref = String(fd.get("ref") || "");
      const paidDate = String(fd.get("paid_at") || new Date().toISOString().slice(0, 10));
      const eventId = makeEventId("sub");
      btn.disabled = true;
      try {
        const { data, error } = await sb.rpc("fintrack_admin_activate_subscription", {
          p_user_id: uid,
          p_plan: plan,
          p_event_id: eventId,
          p_payment_method: method,
          p_payment_ref: ref,
          p_paid_at: new Date(paidDate + "T12:00:00Z").toISOString(),
          p_country_code: u.country || null,
          p_amount_xaf: amount,
        });
        if (error) throw error;
        if (data?.status === "duplicate") {
          toast(t("Activation déjà enregistrée (doublon bloqué).", "Already recorded (duplicate blocked)."));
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
          expires_at: data.expires_at,
          status: "valid",
          payment_method: method,
          payment_ref: ref,
          paid_at: new Date(paidDate + "T12:00:00Z").toISOString(),
        };
        const waUrl = buildWhatsAppReceiptUrl(saleObj);
        openModal(t("Abonnement activé !", "Subscription activated!"), (
          '<div class="adm-ok">' + esc(t("Reçu N° ", "Receipt #")) + '<b>' + esc(data.receipt_number) + '</b><br>' +
          esc(u.full_name || u.email) + ' · +' + esc(data.days_added) + ' ' + esc(t("jours ajoutés — expire le ", "days added — expires ")) + esc(fmtDate(data.expires_at, false)) + '</div>' +
          '<div style="display:grid;gap:8px;margin-top:14px">' +
            '<a class="adm-btn primary block" target="_blank" rel="noopener" href="' + esc(waUrl) + '">' + esc(t("Partager le reçu sur WhatsApp", "Share receipt on WhatsApp")) + '</a>' +
            '<button type="button" class="adm-btn navy block" id="admManDownloadRcpt">' + esc(t("Télécharger le reçu (PDF / Imprimer)", "Download receipt (PDF / Print)")) + '</button>' +
            '<button type="button" class="adm-btn block" data-adm-close>' + esc(t("Fermer", "Close")) + '</button>' +
          '</div>'
        ));
        document.getElementById("admManDownloadRcpt")?.addEventListener("click", () => downloadSaleReceiptHtml(saleObj));
        await loadAll();
      } catch (err) {
        btn.disabled = false;
        if (msgBox) msgBox.innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
      }
    });
  }

  function renderSales() {
    const bs = computeBusinessStats();
    const cashboxHtml =
      '<div class="adm-kpis">' +
        '<div class="adm-kpi"><span>' + esc(t("Espèces (main propre)", "Cash received")) + '</span><strong>' + esc(fmtMoney(bs.cashXaf)) + '</strong><small>' + esc(t("Ventes valides", "Valid sales")) + '</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Mobile Money", "Mobile Money")) + '</span><strong>' + esc(fmtMoney(bs.mmXaf)) + '</strong><small>OM / MTN MoMo</small></div>' +
        '<div class="adm-kpi"><span>' + esc(t("Virement / Autre", "Bank / Other")) + '</span><strong>' + esc(fmtMoney(bs.bankOtherXaf)) + '</strong><small>' + esc(t("Autres modes", "Other methods")) + '</small></div>' +
        '<div class="adm-kpi navy"><span>' + esc(t("MRR estimé", "Estimated MRR")) + '</span><strong>' + esc(fmtMoney(bs.mrr)) + '</strong><small>' + esc(bs.renewalRate) + '% ' + esc(t("renouvellement", "renewal")) + '</small></div>' +
      '</div>';
    const manualCard = (myRole === "owner" || myRole === "admin") ? renderManualActivateCard() : "";
    const listHtml = !salesList.length
      ? '<div class="adm-card"><h2>' + esc(t("Historique Ventes & Reçus", "Sales & Receipts history")) + '</h2><p class="adm-muted">' + esc(t("Aucune vente enregistrée pour le moment.", "No sales recorded yet.")) + '</p></div>'
      : '<div class="adm-card"><h2><span>' + esc(t("Historique Ventes & Reçus", "Sales & Receipts history")) + ' (' + salesList.length + ')</span>' +
          '<button type="button" class="adm-btn sm primary" data-adm-act="focus-manual-activate">' + esc(t("+ Activer un abonnement", "+ Activate subscription")) + '</button></h2>' +
          '<div class="adm-list">' + salesList.map((s) => (
            '<div class="adm-item">' +
              '<div class="adm-item-top">' +
                '<div><div class="adm-item-title">' + esc(s.receipt_number || "—") + ' · ' + esc(fmtMoney(s.amount_xaf)) + '</div>' +
                '<div class="adm-item-sub">' + esc(s.user_name) + ' (' + esc(s.user_email) + ') · ' + esc(planLabel(s.plan)) + '</div></div>' +
                '<span class="adm-pill ' + esc(s.status) + '">' + esc(statusLabel(s.status)) + '</span>' +
              '</div>' +
              '<div class="adm-meta">' +
                '<span>' + esc(fmtDate(s.paid_at, true)) + '</span>' +
                '<span>' + esc(paymentMethodLabel(s.payment_method)) + (s.payment_ref ? " · " + esc(s.payment_ref) : "") + '</span>' +
                (s.cancel_reason ? '<span>' + esc(t("Motif", "Reason")) + ' : <b>' + esc(s.cancel_reason) + '</b></span>' : '') +
              '</div>' +
              '<div class="adm-actions">' +
                '<a class="adm-btn sm primary" target="_blank" rel="noopener" href="' + esc(buildWhatsAppReceiptUrl(s)) + '">' + esc(t("Reçu WhatsApp", "WhatsApp receipt")) + '</a>' +
                '<button type="button" class="adm-btn sm navy" data-adm-act="download-receipt" data-sid="' + esc(s.id) + '">' + esc(t("Reçu PDF / Imprimer", "Receipt PDF / Print")) + '</button>' +
                (s.status === "valid" ? '<button type="button" class="adm-btn sm danger" data-adm-act="cancel-sale" data-sid="' + esc(s.id) + '">' + esc(t("Annuler / Rembourser", "Cancel / Refund")) + '</button>' : '') +
              '</div>' +
            '</div>'
          )).join("") + '</div></div>';
    const onlineTxCard = renderOnlinePaymentTxCard();
    return cashboxHtml + manualCard + onlineTxCard + listHtml;
  }

  function renderOnlinePaymentTxCard() {
    if (!paymentTxs.length) return "";
    return '<div class="adm-card"><h2>' + esc(t("Transactions de paiement en ligne", "Online payment transactions")) + ' (' + paymentTxs.length + ')</h2>' +
      '<div class="adm-list">' + paymentTxs.map((tx) => {
        const pillCls = tx.status === "successful" ? "active" : (tx.status === "pending" || tx.status === "initiated" ? "trial" : "cancelled");
        const canRecheck = tx.status !== "successful" && tx.integration_mode === "api" && Boolean(tx.provider_trans_id);
        return '<div class="adm-item">' +
          '<div class="adm-item-top">' +
            '<div><div class="adm-item-title">' + esc(String(tx.provider || "").toUpperCase()) + ' · ' + esc(fmtMoney(tx.amount)) + ' (' + esc(tx.currency || "XAF") + ')</div>' +
            '<div class="adm-item-sub">' + esc(tx.user_name) + ' (' + esc(tx.user_email) + ') · ' + esc(planLabel(tx.plan)) + '</div></div>' +
            '<span class="adm-pill ' + pillCls + '">' + esc(tx.status) + '</span>' +
          '</div>' +
          '<div class="adm-meta">' +
            '<span>' + esc(fmtDate(tx.created_at, true)) + '</span>' +
            '<span>Ref : ' + esc(tx.external_id) + '</span>' +
            (tx.provider_trans_id ? '<span>ID : ' + esc(tx.provider_trans_id) + '</span>' : '') +
            (tx.receipt_number ? '<span>' + esc(t("Reçu", "Receipt")) + ' : <b>' + esc(tx.receipt_number) + '</b></span>' : '') +
            (tx.error_message ? '<span style="color:var(--adm-neg,#c62828)">' + esc(tx.error_message) + '</span>' : '') +
          '</div>' +
          (canRecheck ? '<div class="adm-actions"><button type="button" class="adm-btn sm primary" data-adm-act="verify-pay-tx" data-ext="' + esc(tx.external_id) + '">' + esc(t("Revérifier auprès du prestataire", "Re-verify with provider")) + '</button></div>' : '') +
        '</div>';
      }).join("") + '</div></div>';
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
    return '<div class="adm-card"><h2>' + esc(section || "Module") + '</h2><p class="adm-muted" style="margin:0">' + esc(t("Module prêt.", "Module ready.")) + '</p></div>';
  }

  // Event delegation
  document.addEventListener("click", async (ev) => {
    const popClose = ev.target.closest("[data-adm-pop-close]");
    if (popClose) { closePopovers(); return; }

    const logoutNow = ev.target.closest("[data-adm-logout-now]");
    if (logoutNow) { await performSignOut(); return; }

    const closeEl = ev.target.closest("[data-adm-close]");
    if (closeEl) { closeModal(); return; }

    const searchDriver = ev.target.closest("[data-adm-search-driver]");
    if (searchDriver) {
      closePopovers();
      openDriverModal(searchDriver.getAttribute("data-adm-search-driver"));
      return;
    }

    const tabBtn = ev.target.closest("[data-adm-tab]");
    if (tabBtn) {
      closePopovers();
      tab = tabBtn.getAttribute("data-adm-tab");
      renderNav();
      renderContent();
      if (tab === "finance" && !finData && !finLoading) loadFinance(true);
      else if (tab === "messages" && !msgThreads.length && !msgLoading) loadMessages(true);
      else if (tab === "partners" && !partnersList.length && !partLoading) loadPartners(true);
      else if (tab === "health" && !healthData && !healthLoading) loadHealth(true);
      return;
    }

    const expBtn = ev.target.closest("[data-adm-export]");
    if (expBtn) {
      const kind = expBtn.getAttribute("data-adm-export");
      const today = new Date().toISOString().slice(0, 10);
      if (kind === "drivers") {
        downloadCsv("fintrack-chauffeurs-" + today + ".csv",
          ["ID", "Nom", "Email", "Telephone", "Ville", "Pays", "Statut", "Expiration", "CRM", "Paye_XAF"],
          (dash?.users || []).map((u) => [u.user_id, u.full_name, u.email, u.phone, u.city, u.country, u.effective_status, u.sub_expires_at || "", u.crm_status, u.paid_total_xaf || 0]));
      } else if (kind === "sales") {
        downloadCsv("fintrack-ventes-" + today + ".csv",
          ["Recu", "Client", "Email", "Formule", "Jours", "Montant_XAF", "Mode", "Ref", "Statut", "Date"],
          salesList.map((s) => [s.receipt_number, s.user_name, s.user_email, s.plan, s.days_added, s.amount_xaf, s.payment_method, s.payment_ref || "", s.status, s.paid_at]));
      } else if (kind === "expenses") {
        downloadCsv("fintrack-depenses-" + today + ".csv",
          ["Date", "Categorie", "Montant_XAF", "Note", "Justificatif"],
          (finData?.expenses || []).map((e) => [e.expense_date, e.category, e.amount_xaf, e.note || "", e.receipt_path ? "Oui" : "Non"]));
      } else if (kind === "partners") {
        downloadCsv("fintrack-partenaires-" + today + ".csv",
          ["Code", "Nom", "Telephone", "WhatsApp", "Email", "Pays", "Statut", "G1", "G2", "G3", "Attente_XAF", "Dues_XAF", "Payees_XAF"],
          partnersList.map((p) => [p.code, p.full_name, p.phone, p.whatsapp, p.email, p.country_code, p.status, p.g1_count, p.g2_count, p.g3_count, p.pending_xaf, p.due_xaf, p.paid_xaf]));
      } else if (kind === "commissions") {
        downloadCsv("fintrack-commissions-" + today + ".csv",
          ["Beneficiaire", "Type", "Filleul", "Gen", "Taux", "Vente_XAF", "Commission_XAF", "Statut", "Payable_le", "Payee_le", "Ref"],
          commList.map((c) => [c.beneficiary_label, c.beneficiary_type, c.referred_label, c.generation, c.rate_applied, c.sale_amount_xaf, c.commission_xaf, c.effective_status, c.payable_at, c.paid_out_at || "", c.payout_ref || ""]));
      } else if (kind === "audit") {
        downloadCsv("fintrack-audit-" + today + ".csv",
          ["Date", "Admin", "Action", "Cible", "Motif"],
          auditList.map((a) => [a.created_at, a.actor_email, a.action, a.target_type || "", a.reason || ""]));
      } else if (kind === "pdf") {
        downloadFinanceReportPdfHtml();
      }
      return;
    }

    const finPerBtn = ev.target.closest("[data-adm-fin-period]");
    if (finPerBtn) {
      finPeriod = finPerBtn.getAttribute("data-adm-fin-period") || "month";
      loadFinance(true);
      return;
    }
    const finShiftBtn = ev.target.closest("[data-adm-fin-shift]");
    if (finShiftBtn) {
      const delta = Number(finShiftBtn.getAttribute("data-adm-fin-shift")) || 0;
      finRefDate = shiftIsoDate(finPeriod, finRefDate, delta);
      loadFinance(true);
      return;
    }
    if (ev.target.closest("[data-adm-fin-today]")) {
      finRefDate = new Date().toISOString().slice(0, 10);
      loadFinance(true);
      return;
    }

    const gotoBtn = ev.target.closest("[data-adm-goto]");
    if (gotoBtn) {
      closePopovers();
      tab = gotoBtn.getAttribute("data-adm-goto");
      renderNav();
      renderContent();
      return;
    }

    const filtBtn = ev.target.closest("[data-adm-filter]");
    if (filtBtn) {
      closePopovers();
      filterSt = filtBtn.getAttribute("data-adm-filter");
      tab = "drivers";
      renderNav();
      renderContent();
      return;
    }

    // Ferme les popovers en cas de clic à l'extérieur
    if (!ev.target.closest("#admNotifPanel") && !ev.target.closest("#admSearchPanel") && !ev.target.closest("#admTopBar")) {
      closePopovers();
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
    } else if (act === "add-expense") {
      openExpenseModal(null);
    } else if (act === "edit-expense") {
      const eid = actBtn.getAttribute("data-eid");
      const found = (finData?.expenses || []).find((x) => x.id === eid);
      if (found) openExpenseModal(found);
    } else if (act === "view-receipt") {
      await openReceiptPreview(actBtn.getAttribute("data-path"));
    } else if (act === "download-receipt") {
      const sid = actBtn.getAttribute("data-sid");
      const foundSale = salesList.find((x) => x.id === sid);
      if (foundSale) downloadSaleReceiptHtml(foundSale);
    } else if (act === "focus-manual-activate") {
      const card = document.getElementById("admManualActivateCard");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
      document.getElementById("admManSearch")?.focus();
    } else if (act === "verify-pay-tx") {
      const extId = actBtn.getAttribute("data-ext");
      if (!extId) return;
      actBtn.disabled = true;
      try {
        const { data, error } = await sb.functions.invoke("payment-verify", {
          body: { external_id: extId, force: true },
        });
        if (error) throw error;
        toast(t("Statut vérifié : ", "Verified status: ") + (data?.status || "—"));
        await loadAll();
      } catch (err) {
        toast(err.message || t("Vérification impossible.", "Verification failed."));
      } finally {
        actBtn.disabled = false;
      }
    } else if (act === "delete-expense") {
      const eid = actBtn.getAttribute("data-eid");
      openModal(t("Supprimer cette dépense", "Delete expense"), (
        '<p class="adm-muted">' + esc(t("Suppression logique (conservée dans le journal d’audit).", "Soft delete (preserved in the audit log).")) + '</p>' +
        '<form id="admDelExpForm"><div class="adm-field"><label>' + esc(t("Motif obligatoire", "Reason")) + '</label><input name="reason" required></div>' +
        '<button type="submit" class="adm-btn danger block">' + esc(t("Confirmer la suppression", "Confirm deletion")) + '</button></form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admDelExpForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = String(new FormData(e.currentTarget).get("reason") || "");
        try {
          const { error } = await sb.rpc("fintrack_admin_delete_expense", { p_id: eid, p_reason: reason });
          if (error) throw error;
          toast(t("Dépense supprimée.", "Expense deleted."));
          closeModal();
          await loadFinance(true);
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "add-fixed") {
      openFixedCostModal(null);
    } else if (act === "edit-fixed") {
      const fid = actBtn.getAttribute("data-fid");
      const found = (finData?.fixed_costs || []).find((x) => x.id === fid);
      if (found) openFixedCostModal(found);
    } else if (act === "toggle-fixed") {
      const fid = actBtn.getAttribute("data-fid");
      const found = (finData?.fixed_costs || []).find((x) => x.id === fid);
      if (!found) return;
      const nextActive = !found.is_active;
      openModal(nextActive ? t("Réactiver la charge fixe", "Resume fixed cost") : t("Mettre en pause la charge fixe", "Pause fixed cost"), (
        '<p class="adm-muted">' + esc(found.label) + ' — ' + esc(fmtMoney(found.amount_xaf)) + '</p>' +
        '<form id="admTogFixForm"><div class="adm-field"><label>' + esc(t("Motif (optionnel)", "Reason (optional)")) + '</label><input name="reason"></div>' +
        '<button type="submit" class="adm-btn ' + (nextActive ? "navy" : "danger") + ' block">' + esc(nextActive ? t("Réactiver", "Resume") : t("Mettre en pause", "Pause")) + '</button></form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admTogFixForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = String(new FormData(e.currentTarget).get("reason") || "");
        try {
          const { error } = await sb.rpc("fintrack_admin_toggle_fixed_cost", { p_id: fid, p_is_active: nextActive, p_reason: reason });
          if (error) throw error;
          toast(nextActive ? t("Charge fixe réactivée.", "Fixed cost resumed.") : t("Charge fixe mise en pause.", "Fixed cost paused."));
          closeModal();
          await loadFinance(true);
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "reload-messages") {
      await loadMessages(true);
    } else if (act === "open-thread") {
      await openThreadModal(uid);
    } else if (act === "add-partner") {
      openPartnerModal(null);
    } else if (act === "edit-partner") {
      const pid = actBtn.getAttribute("data-pid");
      const found = partnersList.find((x) => x.id === pid);
      if (found) openPartnerModal(found);
    } else if (act === "provision-partner") {
      const pid = actBtn.getAttribute("data-pid");
      const partner = partnersList.find((x) => x.id === pid);
      if (!partner) return;
      const forceReset = Boolean(partner.user_id);
      actBtn.disabled = true;
      try {
        const res = await invokeProvisionPartner(partner, partner.email, forceReset);
        await loadPartners(true);
        showPartnerCredentialsModal(partner, res.mode || (forceReset ? "reset_provisional_password" : "created_partner_account"), res.temp_password || "");
      } catch (err) {
        toast(err.message || t("Action impossible", "Action failed"));
      } finally {
        actBtn.disabled = false;
      }
    } else if (act === "toggle-partner-access") {
      const pid = actBtn.getAttribute("data-pid");
      const nextSt = actBtn.getAttribute("data-next") || "suspended";
      try {
        const { error } = await sb.rpc("fintrack_admin_set_partner_access", {
          p_partner_id: pid,
          p_access_status: nextSt,
          p_reason: nextSt === "suspended" ? "Accès suspendu par l’administrateur" : "Accès réactivé par l’administrateur",
        });
        if (error) throw error;
        toast(nextSt === "suspended" ? t("Accès partenaire suspendu.", "Partner access suspended.") : t("Accès partenaire réactivé !", "Partner access restored!"));
        await loadPartners(true);
      } catch (err) {
        toast(err.message);
      }
    } else if (act === "clear-payout-req") {
      const pid = actBtn.getAttribute("data-pid");
      try {
        const { error } = await sb.rpc("fintrack_admin_clear_payout_request", { p_partner_id: pid });
        if (error) throw error;
        toast(t("Demande de versement marquée traitée.", "Payout request cleared."));
        await loadPartners(true);
      } catch (err) {
        toast(err.message);
      }
    } else if (act === "view-partner-refs") {
      const pid = actBtn.getAttribute("data-pid");
      const partner = partnersList.find((x) => x.id === pid);
      if (!partner) return;
      openModal(t("Filleuls de ", "Referrals of ") + partner.code, '<p class="adm-muted">' + esc(t("Chargement de la liste nominative…", "Loading referral list…")) + '</p>');
      try {
        const { data, error } = await sb.rpc("fintrack_admin_list_partner_referrals", { p_partner_id: pid });
        if (error) throw error;
        const rows = Array.isArray(data) ? data : [];
        document.getElementById("admModalCard").innerHTML =
          '<div class="adm-modal-head"><h3>' + esc(t("Filleuls de ", "Referrals of ") + partner.code + (partner.full_name ? " · " + partner.full_name : "")) + ' (' + rows.length + ')</h3><button type="button" class="adm-close" data-adm-close>×</button></div>' +
          (rows.length ? '<div class="adm-list" style="max-height:60vh;overflow:auto">' + rows.map((r) => (
            '<div class="adm-item">' +
              '<div class="adm-item-top">' +
                '<div><div class="adm-item-title">G' + esc(r.generation) + ' · ' + esc(r.full_name || r.email) + '</div>' +
                '<div class="adm-item-sub">' + esc([r.email, r.phone, r.referral_code ? "Code " + r.referral_code : ""].filter(Boolean).join(" · ")) + '</div></div>' +
                '<span class="adm-pill ' + esc(r.effective_status) + '">' + esc(statusLabel(r.effective_status)) + '</span>' +
              '</div>' +
              '<div class="adm-meta">' +
                '<span>' + esc(t("Inscrit", "Joined")) + ' : <b>' + esc(fmtDate(r.joined_at, false)) + '</b></span>' +
                '<span>' + esc(t("Payé", "Paid")) + ' : <b>' + esc(fmtMoney(r.total_paid_xaf)) + '</b> (' + esc(r.sales_count || 0) + ')</span>' +
                '<span>' + esc(t("Commission", "Commission")) + ' : <b style="color:var(--pos)">' + esc(fmtMoney(r.commissions_xaf)) + '</b></span>' +
              '</div>' +
            '</div>'
          )).join("") + '</div>' : '<p class="adm-muted">' + esc(t("Aucun filleul inscrit sous ce partenaire pour le moment.", "No referrals linked to this partner yet.")) + '</p>') +
          '<button type="button" class="adm-btn block" style="margin-top:12px" data-adm-close>' + esc(t("Fermer", "Close")) + '</button>';
      } catch (err) {
        document.getElementById("admModalCard").innerHTML =
          '<div class="adm-modal-head"><h3>' + esc(t("Filleuls", "Referrals")) + '</h3><button type="button" class="adm-close" data-adm-close>×</button></div>' +
          '<div class="adm-err">' + esc(err.message) + '</div>' +
          '<p class="adm-muted" style="margin-top:8px">' + esc(t("Exécutez fintrack-admin-step8.sql dans Supabase → SQL Editor pour activer cette liste.", "Run fintrack-admin-step8.sql in Supabase → SQL Editor to enable this list.")) + '</p>' +
          '<button type="button" class="adm-btn block" style="margin-top:10px" data-adm-close>' + esc(t("Fermer", "Close")) + '</button>';
      }
    } else if (act === "pay-commission") {
      const cid = actBtn.getAttribute("data-cid");
      const amt = actBtn.getAttribute("data-amt") || "0";
      openModal(t("Marquer cette commission payée", "Mark commission as paid"), (
        '<p class="adm-muted">' + esc(t("Montant : ", "Amount: ")) + '<b>' + esc(fmtMoney(amt)) + '</b></p>' +
        '<form id="admPayCommForm">' +
          '<div class="adm-field"><label>' + esc(t("Mode de versement", "Payout method")) + '</label><select name="method"><option value="mobile_money">Mobile Money</option><option value="cash">' + esc(t("Espèces", "Cash")) + '</option><option value="bank">' + esc(t("Virement", "Bank")) + '</option></select></div>' +
          '<div class="adm-field"><label>' + esc(t("Référence transaction", "Transaction reference")) + '</label><input name="ref" placeholder="OM/MOMO/ID"></div>' +
          '<button type="submit" class="adm-btn ok block">' + esc(t("Confirmer le paiement", "Confirm payout")) + '</button>' +
        '</form><div id="admModalMsg"></div>'
      ));
      document.getElementById("admPayCommForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          const { error } = await sb.rpc("fintrack_admin_mark_commission_paid", {
            p_commission_ids: [cid],
            p_payout_method: String(fd.get("method") || "mobile_money"),
            p_payout_ref: String(fd.get("ref") || ""),
          });
          if (error) throw error;
          toast(t("Commission marquée payée !", "Commission marked as paid!"));
          closeModal();
          await loadPartners(true);
        } catch (err) {
          document.getElementById("admModalMsg").innerHTML = '<div class="adm-err">' + esc(err.message) + '</div>';
        }
      });
    } else if (act === "add-announcement") {
      openAnnouncementModal(null);
    } else if (act === "edit-announcement") {
      const aid = actBtn.getAttribute("data-aid");
      const found = annList.find((x) => x.id === aid);
      if (found) openAnnouncementModal(found);
    } else if (act === "delete-announcement") {
      const aid = actBtn.getAttribute("data-aid");
      try {
        const { error } = await sb.rpc("fintrack_admin_delete_announcement", { p_id: aid });
        if (error) throw error;
        toast(t("Annonce supprimée.", "Announcement deleted."));
        await loadHealth(true);
      } catch (err) { toast(err.message); }
    } else if (act === "fb-status") {
      const fid = actBtn.getAttribute("data-fid");
      const st = actBtn.getAttribute("data-st");
      try {
        const { error } = await sb.rpc("fintrack_admin_update_feedback_status", { p_id: fid, p_status: st });
        if (error) throw error;
        toast(t("Statut de l’avis mis à jour.", "Feedback status updated."));
        await loadHealth(true);
      } catch (err) { toast(err.message); }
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
    } else if (ev.target && ev.target.id === "admGlobalSearchInput") {
      renderGlobalSearch(ev.target.value);
    }
  });
  document.addEventListener("change", (ev) => {
    if (ev.target && ev.target.id === "admStatusFilter") {
      filterSt = ev.target.value;
      renderContent();
    } else if (ev.target && ev.target.id === "admCommFilter") {
      commFilter = ev.target.value;
      loadPartners(true);
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      closePopovers();
      closeModal();
    }
  });

  document.getElementById("admNotifBtn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    togglePopover("admNotifPanel");
  });
  document.getElementById("admSearchBtn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    togglePopover("admSearchPanel");
  });
  document.getElementById("admRefreshBtn")?.addEventListener("click", () => {
    closePopovers();
    loadAll();
  });
  document.getElementById("admLangBtn")?.addEventListener("click", () => {
    lang = lang === "fr" ? "en" : "fr";
    try { localStorage.setItem(LANG_KEY, lang); } catch (_) {}
    renderNav();
    renderContent();
    const sp = document.getElementById("admSearchPanel");
    if (sp && !sp.hidden) renderGlobalSearch(document.getElementById("admGlobalSearchInput")?.value || "");
  });
  document.getElementById("admLogoutBtn")?.addEventListener("click", () => openLogoutModal());
  document.getElementById("admLogoutTopBtn")?.addEventListener("click", () => openLogoutModal());

  init();
})();
