/* FinTrack Pro — Module Chauffeur : « Parrainage » (Option A),
   « Nous écrire » (accessible même expiré), Annonces, Avis & Erreurs */
(function () {
  "use strict";

  let errSentCount = 0;
  let unreadAdminMsgs = [];
  let unreadForUser = null;
  let unreadChecking = false;
  let unreadLastCheck = 0;

  function isEn() {
    try { return typeof LANG === "string" && LANG === "en"; } catch (_) { return false; }
  }
  function t(fr, en) { return isEn() ? en : fr; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtXaf(v) {
    return Math.round(Number(v) || 0).toLocaleString(isEn() ? "en-GB" : "fr-FR") + " FCFA";
  }
  function fmtDt(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(isEn() ? "en-GB" : "fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  }
  function hasClient() {
    return typeof sbClient !== "undefined" && sbClient && typeof cloudUser !== "undefined" && cloudUser;
  }
  function appToast(m) {
    try { if (typeof toast === "function") toast(m, 3000); } catch (_) {}
  }

  // -------------------------------------------------------------------
  // 1. RUBRIQUE « PARRAINAGE » (code, solde, nb filleuls, courbe)
  //    JAMAIS les recettes ni les coordonnées des filleuls.
  // -------------------------------------------------------------------
  function referralView() {
    return (
      '<div class="ftp-wrap" id="ftpRefRoot">' +
        '<h1>' + esc(t("Parrainage", "Referrals")) + '</h1>' +
        '<div class="ftp-card"><p class="ftp-muted">' + esc(hasClient()
          ? t("Chargement de votre espace parrainage…", "Loading your referral space…")
          : t("Connectez-vous à votre compte FinTrack Pro pour obtenir votre code de parrainage et suivre vos gains.", "Sign in to your FinTrack Pro account to get your referral code and track earnings.")) + '</p></div>' +
      '</div>'
    );
  }

  async function bindReferralView() {
    const root = document.getElementById("ftpRefRoot");
    if (!root || !hasClient()) return;
    try {
      await sbClient.rpc("fintrack_get_or_create_my_referral_code");
      const [rSum, rCon] = await Promise.all([
        sbClient.rpc("fintrack_get_my_referral_summary"),
        sbClient.rpc("fintrack_get_my_consents"),
      ]);
      if (rSum.error) throw rSum.error;
      const d = rSum.data || {};
      const consents = rCon.data || {};
      const refStatusOn = Boolean(consents.consent_referral_status?.granted);
      const code = d.referral_code || "—";
      const shareUrl = code && code !== "—" ? "https://fintrackpro.app/?ref=" + encodeURIComponent(code) : "https://fintrackpro.app/";
      const shareTxt = t(
        "Rejoins FinTrack Pro pour mieux gérer tes recettes et dépenses VTC ! Inscris-toi ici avec mon code (" + code + ") : ",
        "Join FinTrack Pro to manage your ride-hailing income and expenses! Sign up here with my code (" + code + "): "
      ) + shareUrl;

      const earn = Array.isArray(d.monthly_earnings) ? d.monthly_earnings : [];
      const maxE = Math.max(1, ...earn.map((m) => Number(m.amount_xaf) || 0));
      const chartHtml = earn.length ? (
        '<div class="ftp-chart">' + earn.map((m) => {
          const h = Math.max(4, Math.round(((Number(m.amount_xaf) || 0) / maxE) * 70));
          return '<div class="ftp-bar-col" title="' + esc(m.month + ": " + fmtXaf(m.amount_xaf)) + '"><div class="ftp-bar" style="height:' + h + 'px"></div><span class="ftp-bar-lbl">' + esc(String(m.month).slice(5)) + '</span></div>';
        }).join("") + '</div>'
      ) : '<p class="ftp-muted" style="margin-top:8px">' + esc(t("La courbe mensuelle s’affichera dès votre premier filleul abonné.", "Your monthly chart will appear once your first referral subscribes.")) + '</p>';

      const refs = Array.isArray(d.referrals) ? d.referrals : [];
      const refListHtml = refs.length ? refs.map((r) => {
        const stLbl = r.status === "active" ? t("Abonné actif", "Active")
          : r.status === "trial" ? t("Essai", "Trial")
          : r.status === "expired" ? t("Expiré", "Expired")
          : t("Statut privé", "Private status");
        return '<div class="ftp-ref-row"><b>' + esc(r.display_name || t("Chauffeur", "Driver")) + '</b><span class="ftp-muted">' + esc(stLbl) + '</span></div>';
      }).join("") : '<p class="ftp-muted">' + esc(t("Aucun filleul direct pour le moment.", "No direct referrals yet.")) + '</p>';

      root.innerHTML =
        '<h1>' + esc(t("Parrainage", "Referrals")) + '</h1>' +
        '<div class="ftp-card">' +
          '<h2>' + esc(t("Votre code personnel", "Your personal code")) + '</h2>' +
          '<p class="ftp-muted">' + esc(t("Gagnez 20 % pendant 12 mois sur le premier abonnement payant de chaque filleul direct (payable après 14 jours).", "Earn 20% for 12 months from each direct referral’s first paid subscription (payable after 14 days).")) + '</p>' +
          '<div class="ftp-code-box"><span class="ftp-code-val" id="ftpMyCode">' + esc(code) + '</span>' +
          '<div class="ftp-row-actions">' +
            '<button type="button" class="ftp-btn gold" id="ftpCopyCode">' + esc(t("Copier", "Copy")) + '</button>' +
            '<a class="ftp-btn" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(shareTxt) + '">' + esc(t("Partager", "Share")) + '</a>' +
          '</div></div>' +
          '<div class="ftp-kpis">' +
            '<div class="ftp-kpi"><span>' + esc(t("En attente (14 j)", "Pending (14d)")) + '</span><strong>' + esc(fmtXaf(d.pending_xaf)) + '</strong></div>' +
            '<div class="ftp-kpi"><span>' + esc(t("Solde dû", "Balance due")) + '</span><strong>' + esc(fmtXaf(d.due_xaf)) + '</strong></div>' +
            '<div class="ftp-kpi"><span>' + esc(t("Déjà versé", "Paid out")) + '</span><strong>' + esc(fmtXaf(d.paid_xaf)) + '</strong></div>' +
          '</div>' +
        '</div>' +
        '<div class="ftp-card">' +
          '<h2>' + esc(t("Vos filleuls directs", "Direct referrals")) + ' : ' + esc(d.total_referrals || 0) + '</h2>' +
          '<div class="ftp-kpis" style="margin-bottom:10px">' +
            '<div class="ftp-kpi"><span>' + esc(t("Actifs", "Active")) + '</span><strong>' + esc(d.active_referrals || 0) + '</strong></div>' +
            '<div class="ftp-kpi"><span>' + esc(t("En essai", "In trial")) + '</span><strong>' + esc(d.trial_referrals || 0) + '</strong></div>' +
            '<div class="ftp-kpi"><span>' + esc(t("Expirés", "Expired")) + '</span><strong>' + esc(d.expired_referrals || 0) + '</strong></div>' +
          '</div>' +
          refListHtml +
          '<p class="ftp-muted" style="margin-top:8px">' + esc(t("Confidentialité : les recettes et coordonnées de vos filleuls ne sont jamais partagées.", "Privacy: referrals’ revenues and contact details are never shared.")) + '</p>' +
        '</div>' +
        '<div class="ftp-card"><h2>' + esc(t("Évolution mensuelle des gains", "Monthly earnings")) + '</h2>' + chartHtml + '</div>' +
        '<div class="ftp-card"><h2>' + esc(t("Vous avez un code parrain ?", "Have a referral code?")) + '</h2>' +
          '<p class="ftp-muted" style="margin-bottom:8px">' + esc(t("Saisissez le code de la personne qui vous a recommandé FinTrack Pro (modifiable une seule fois).", "Enter the code of whoever referred you to FinTrack Pro (set once).")) + '</p>' +
          '<form id="ftpAttachForm" style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<input id="ftpAttachInput" class="ftp-input" style="flex:1 1 160px;text-transform:uppercase" placeholder="Ex. P01 ou D-4K9M" required>' +
            '<button type="submit" class="ftp-btn navy">' + esc(t("Valider", "Apply")) + '</button>' +
          '</form>' +
          '<div id="ftpAttachMsg" class="ftp-muted" style="margin-top:6px"></div>' +
        '</div>' +
        '<div class="ftp-card"><h2>' + esc(t("Confidentialité parrainage", "Referral privacy")) + '</h2>' +
          '<label class="ftp-consent"><input type="checkbox" id="ftpConsentRef"' + (refStatusOn ? " checked" : "") + '>' +
          '<span>' + esc(t("J’accepte que mon parrain voie uniquement mon statut d’abonnement (actif / essai / expiré), sans mes recettes ni mes coordonnées.", "I allow my referrer to see only my subscription status (active / trial / expired), never my income or contact info.")) + '</span></label>' +
        '</div>';

      document.getElementById("ftpCopyCode")?.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(code); appToast(t("Code copié !", "Code copied!")); }
        catch (_) { appToast(code); }
      });
      document.getElementById("ftpConsentRef")?.addEventListener("change", async (e) => {
        try {
          const { error } = await sbClient.rpc("fintrack_set_consent", { p_consent_type: "consent_referral_status", p_granted: e.target.checked, p_version: "v1.0", p_channel: "app" });
          if (error) throw error;
          appToast(t("Préférence enregistrée.", "Preference saved."));
        } catch (err) { appToast(err.message); e.target.checked = !e.target.checked; }
      });
      document.getElementById("ftpAttachForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const c = document.getElementById("ftpAttachInput")?.value.trim().toUpperCase();
        const msg = document.getElementById("ftpAttachMsg");
        if (!c) return;
        try {
          const { error } = await sbClient.rpc("fintrack_attach_referrer", { p_code: c });
          if (error) throw error;
          appToast(t("Code parrain rattaché !", "Referral code linked!"));
          bindReferralView();
        } catch (err) {
          if (msg) msg.textContent = /REFERRER_ALREADY_SET/i.test(err.message || "")
            ? t("Un code parrain est déjà enregistré sur ce compte.", "A referral code is already locked on this account.")
            : /SELF_REFERRAL/i.test(err.message || "")
              ? t("Vous ne pouvez pas utiliser votre propre code.", "You cannot use your own code.")
              : (err.message || t("Code introuvable.", "Code not found."));
        }
      });
    } catch (e) {
      root.innerHTML = '<h1>' + esc(t("Parrainage", "Referrals")) + '</h1><div class="ftp-card"><p class="ftp-muted">' + esc(e.message || t("Service indisponible pour le moment.", "Service temporarily unavailable.")) + '</p></div>';
    }
  }

  // -------------------------------------------------------------------
  // 2. « NOUS ÉCRIRE » (accessible même si l'abonnement est expiré !)
  //    + case dédiée consent_support_contact (décochée par défaut)
  //    + annonces ciblées + avis chauffeur
  // -------------------------------------------------------------------
  function supportView() {
    return (
      '<div class="ftp-wrap" id="ftpSupRoot">' +
        '<h1>' + esc(t("Nous écrire", "Write to us")) + '</h1>' +
        '<div class="ftp-card"><p class="ftp-muted">' + esc(hasClient()
          ? t("Chargement de l’assistance…", "Loading support…")
          : t("Connectez-vous à votre compte FinTrack Pro pour échanger avec notre équipe.", "Sign in to your FinTrack Pro account to message our team.")) + '</p></div>' +
      '</div>'
    );
  }

  function planLabelDriver(p) {
    const map = {
      monthly: t("Mensuel (30 j)", "Monthly (30d)"),
      quarterly: t("Trimestriel (90 j)", "Quarterly (90d)"),
      semiannual: t("Semestriel (180 j)", "Semiannual (180d)"),
      annual: t("Annuel (365 j)", "Annual (365d)"),
    };
    return map[p] || p || "—";
  }
  function payMethodDriver(m) {
    if (m === "cash") return t("Espèces", "Cash");
    if (m === "bank") return t("Virement bancaire", "Bank transfer");
    if (m === "other") return t("Autre", "Other");
    return "Mobile Money";
  }
  function downloadMyReceiptHtml(rc) {
    if (!rc) return;
    const num = rc.receipt_number || "recu";
    const safeName = String(num).replace(/[^A-Za-z0-9_-]/g, "_");
    const isCancelled = rc.status === "cancelled" || rc.status === "refunded";
    const uName = cloudUser?.user_metadata?.full_name || cloudUser?.email || "Chauffeur";
    const uEmail = cloudUser?.email || "—";
    const html = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Reçu ' + esc(num) + ' — FinTrack Pro</title>' +
      '<style>body{font-family:Arial,sans-serif;background:#f4f6fb;margin:0;padding:24px;color:#0B1F4B}' +
      '.sheet{max-width:560px;margin:0 auto;background:#fff;border:1px solid #DDE3F0;border-radius:16px;padding:28px}' +
      '.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #F5B000;padding-bottom:16px;margin-bottom:18px}' +
      '.brand{font-size:22px;font-weight:800;color:#0B1F4B}.sub{font-size:12px;color:#56627F;margin-top:4px}' +
      '.badge{display:inline-block;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:700;background:' + (isCancelled ? '#FEE2E2;color:#991B1B' : '#DCFCE7;color:#166534') + '}' +
      '.row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #EEF1F7;font-size:14px}' +
      '.row span{color:#56627F}.total{display:flex;justify-content:space-between;align-items:center;margin-top:18px;padding:14px 16px;background:#0B1F4B;color:#fff;border-radius:12px;font-size:18px;font-weight:800}' +
      '.foot{margin-top:20px;font-size:12px;color:#56627F;text-align:center}.btn{display:block;width:100%;max-width:560px;margin:0 auto 14px;padding:12px;background:#0B1F4B;color:#fff;border:0;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer}' +
      '@media print{body{background:#fff;padding:0}.sheet{border:0}.btn{display:none}}</style></head>' +
      '<body><button type="button" class="btn" onclick="window.print()">Imprimer / Enregistrer en PDF</button>' +
      '<div class="sheet"><div class="top"><div><div class="brand">FinTrack Pro</div><div class="sub">Project Achievement Consulting<br>Yaoundé (Odza), BP 4320 — Cameroun<br>lionelngidjo@gmail.com · +237 686 939 143</div></div>' +
      '<div style="text-align:right"><b>' + esc(num) + '</b><br><span class="badge" style="margin-top:6px">' + esc(isCancelled ? "ANNULÉ / REMBOURSÉ" : "PAYÉ — VALIDE") + '</span></div></div>' +
      '<div class="row"><span>Client</span><b>' + esc(uName) + '</b></div>' +
      '<div class="row"><span>E-mail</span><b>' + esc(uEmail) + '</b></div>' +
      '<div class="row"><span>Formule</span><b>' + esc(planLabelDriver(rc.plan)) + ' (+' + esc(rc.days_added || 0) + ' j)</b></div>' +
      '<div class="row"><span>Mode</span><b>' + esc(payMethodDriver(rc.payment_method)) + '</b></div>' +
      (rc.payment_ref ? '<div class="row"><span>Référence</span><b>' + esc(rc.payment_ref) + '</b></div>' : '') +
      '<div class="row"><span>Date</span><b>' + esc(fmtDt(rc.paid_at)) + '</b></div>' +
      '<div class="total"><span>Montant payé</span><span>' + esc(fmtXaf(rc.amount_xaf)) + '</span></div>' +
      '<div class="foot">Merci pour votre confiance en FinTrack Pro !</div></div></body></html>';
    const blob = new Blob([html], { type: "text/html;charset=utf-8;" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = "recu-" + safeName + ".html";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    appToast(t("Reçu téléchargé ! Ouvrez-le pour imprimer / PDF.", "Receipt downloaded! Open it to print / save PDF."));
  }

  async function bindSupportView() {
    const root = document.getElementById("ftpSupRoot");
    if (!root || !hasClient()) return;
    try {
      const [rMsgs, rCon, rAnn, rRcpt] = await Promise.all([
        sbClient.rpc("fintrack_user_list_messages"),
        sbClient.rpc("fintrack_get_my_consents"),
        sbClient.rpc("fintrack_user_list_announcements"),
        sbClient.rpc("fintrack_user_list_my_receipts"),
      ]);
      const msgs = rMsgs.error ? [] : (rMsgs.data || []);
      const consents = rCon.error ? {} : (rCon.data || {});
      const anns = rAnn.error ? [] : (rAnn.data || []);
      const receipts = rRcpt.error ? [] : (rRcpt.data || []);
      if (!rMsgs.error) {
        unreadAdminMsgs = [];
        unreadLastCheck = Date.now();
        try { if (typeof loadNotifs === "function") loadNotifs(); } catch (_) {}
      }
      const supportConsent = Boolean(consents.consent_support_contact?.granted);
      const adminViewConsent = Boolean(consents.consent_admin_view?.granted);

      const annHtml = anns.map((a) =>
        '<div class="ftp-ann ' + esc(a.kind) + '"><b>' + esc(isEn() ? a.title_en : a.title_fr) + '</b><br>' + esc(isEn() ? a.body_en : a.body_fr) + '</div>'
      ).join("");

      const chatHtml = msgs.length ? msgs.map((m) =>
        '<div class="ftp-msg ' + esc(m.sender_type) + '">' + esc(m.body) + '<small>' + esc(fmtDt(m.created_at)) + '</small></div>'
      ).join("") : '<p class="ftp-muted" style="margin:0">' + esc(t("Aucun message encore. Posez-nous votre question ci-dessous (accessible même si votre abonnement est expiré).", "No messages yet. Ask your question below (accessible even when expired).")) + '</p>';

      let pickedRating = 5;
      root.innerHTML =
        '<h1>' + esc(t("Nous écrire", "Write to us")) + '</h1>' +
        (annHtml ? '<div class="ftp-card"><h2>' + esc(t("Annonces importantes", "Announcements")) + '</h2>' + annHtml + '</div>' : '') +
        '<div class="ftp-card">' +
          '<h2>' + esc(t("Assistance FinTrack Pro", "FinTrack Pro Support")) + '</h2>' +
          '<div class="ftp-chat" id="ftpChatBox">' + chatHtml + '</div>' +
          '<form id="ftpMsgForm">' +
            '<textarea id="ftpMsgInput" class="ftp-textarea" maxlength="4000" required placeholder="' + esc(t("Expliquez votre demande…", "Describe your request…")) + '"></textarea>' +
            '<label class="ftp-consent"><input type="checkbox" id="ftpConsentSupport"' + (supportConsent ? " checked" : "") + '>' +
              '<span>' + esc(t("J’autorise l’équipe FinTrack Pro à utiliser uniquement mes coordonnées (nom, e-mail, téléphone) pour me recontacter et répondre à ma demande.", "I allow FinTrack Pro staff to use only my contact details (name, email, phone) to reply to my request.")) + '</span>' +
            '</label>' +
            '<div style="margin-top:10px"><button type="submit" class="ftp-btn gold" style="width:100%" id="ftpMsgSend">' + esc(t("Envoyer le message", "Send message")) + '</button></div>' +
          '</form>' +
        '</div>' +
        '<div class="ftp-card">' +
          '<h2>' + esc(t("Donner votre avis", "Share feedback")) + '</h2>' +
          '<div class="ftp-stars" id="ftpStars">' + [1, 2, 3, 4, 5].map((n) => '<button type="button" class="ftp-star on" data-r="' + n + '" aria-label="' + n + '">★</button>').join("") + '</div>' +
          '<form id="ftpFbForm">' +
            '<textarea id="ftpFbInput" class="ftp-textarea" maxlength="2000" required placeholder="' + esc(t("Une idée d’amélioration ou un commentaire ?", "Any suggestion or feedback?")) + '"></textarea>' +
            '<div style="margin-top:10px"><button type="submit" class="ftp-btn navy" style="width:100%">' + esc(t("Envoyer mon avis", "Submit feedback")) + '</button></div>' +
          '</form>' +
        '</div>' +
        '<div class="ftp-card">' +
          '<h2>' + esc(t("Mes reçus d’abonnement", "My subscription receipts")) + '</h2>' +
          (receipts.length ? receipts.map((rc, idx) => (
            '<div class="ftp-ref-row" style="flex-wrap:wrap;gap:6px">' +
              '<div><b>' + esc(rc.receipt_number || "—") + ' · ' + esc(fmtXaf(rc.amount_xaf)) + '</b><br>' +
              '<span class="ftp-muted">' + esc(planLabelDriver(rc.plan)) + ' · ' + esc(payMethodDriver(rc.payment_method)) + ' · ' + esc(fmtDt(rc.paid_at)) + (rc.status !== "valid" ? " · " + esc(t("Annulé", "Cancelled")) : "") + '</span></div>' +
              '<button type="button" class="ftp-btn navy" data-ftp-rcpt="' + idx + '">' + esc(t("PDF / Imprimer", "PDF / Print")) + '</button>' +
            '</div>'
          )).join("") : '<p class="ftp-muted" style="margin:0">' + esc(rRcpt.error ? t("Historique des reçus bientôt disponible.", "Receipt history will be available shortly.") : t("Aucun paiement enregistré sur votre compte pour le moment.", "No payments recorded on your account yet.")) + '</p>') +
        '</div>' +
        '<div class="ftp-card">' +
          '<h2>' + esc(t("Confidentialité des données", "Data privacy")) + '</h2>' +
          '<label class="ftp-consent"><input type="checkbox" id="ftpConsentView"' + (adminViewConsent ? " checked" : "") + '>' +
            '<span>' + esc(t("J’autorise ponctuellement le support à consulter mes données synchronisées en lecture seule pour m’aider (sans jamais voir mon mot de passe ou PIN). Désactivé par défaut.", "I allow support to view my synced data read-only to help me (never passwords or PIN). Off by default.")) + '</span>' +
          '</label>' +
        '</div>';

      root.querySelectorAll("[data-ftp-rcpt]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const item = receipts[Number(btn.getAttribute("data-ftp-rcpt"))];
          if (item) downloadMyReceiptHtml(item);
        });
      });

      const chatBox = document.getElementById("ftpChatBox");
      if (chatBox) chatBox.scrollTop = chatBox.scrollHeight;

      document.getElementById("ftpConsentSupport")?.addEventListener("change", async (e) => {
        try {
          const { error } = await sbClient.rpc("fintrack_set_consent", { p_consent_type: "consent_support_contact", p_granted: e.target.checked, p_version: "v1.0", p_channel: "support" });
          if (error) throw error;
          appToast(t("Consentement de contact mis à jour.", "Contact consent updated."));
        } catch (err) { appToast(err.message); e.target.checked = !e.target.checked; }
      });

      document.getElementById("ftpConsentView")?.addEventListener("change", async (e) => {
        try {
          const { error } = await sbClient.rpc("fintrack_set_consent", { p_consent_type: "consent_admin_view", p_granted: e.target.checked, p_version: "v1.0", p_channel: "support" });
          if (error) throw error;
          appToast(t("Préférence de confidentialité enregistrée.", "Privacy preference saved."));
        } catch (err) { appToast(err.message); e.target.checked = !e.target.checked; }
      });

      document.getElementById("ftpMsgForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = document.getElementById("ftpMsgInput")?.value.trim();
        const btn = document.getElementById("ftpMsgSend");
        if (!body) return;
        btn.disabled = true;
        try {
          const { error } = await sbClient.rpc("fintrack_user_send_message", { p_body: body });
          if (error) throw error;
          appToast(t("Message envoyé !", "Message sent!"));
          bindSupportView();
        } catch (err) {
          btn.disabled = false;
          appToast(err.message || t("Erreur d’envoi.", "Send error."));
        }
      });

      const stars = document.querySelectorAll("#ftpStars .ftp-star");
      stars.forEach((b) => b.addEventListener("click", () => {
        pickedRating = Number(b.getAttribute("data-r")) || 5;
        stars.forEach((s) => s.classList.toggle("on", Number(s.getAttribute("data-r")) <= pickedRating));
      }));
      document.getElementById("ftpFbForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = document.getElementById("ftpFbInput")?.value.trim();
        if (!msg) return;
        try {
          const { error } = await sbClient.rpc("fintrack_user_submit_feedback", { p_rating: pickedRating, p_message: msg, p_app_version: "v36" });
          if (error) throw error;
          document.getElementById("ftpFbInput").value = "";
          appToast(t("Merci pour votre avis !", "Thank you for your feedback!"));
        } catch (err) { appToast(err.message); }
      });
    } catch (e) {
      root.innerHTML = '<h1>' + esc(t("Nous écrire", "Write to us")) + '</h1><div class="ftp-card"><p class="ftp-muted">' + esc(e.message || t("Service indisponible pour le moment.", "Service temporarily unavailable.")) + '</p></div>';
    }
  }

  // Rapport silencieux d'erreurs techniques (max 3 par session)
  window.addEventListener("error", (ev) => {
    if (errSentCount >= 3 || !hasClient()) return;
    const msg = String(ev?.message || "").trim();
    if (!msg || /ResizeObserver|Script error/i.test(msg)) return;
    errSentCount++;
    try {
      sbClient.rpc("fintrack_user_report_error", {
        p_app_version: "v36",
        p_platform: /Android/i.test(navigator.userAgent || "") ? "android" : "web",
        p_error_message: msg.slice(0, 500),
        p_context: String(ev?.filename || "").slice(0, 200),
      }).catch(() => {});
    } catch (_) {}
  });

  // -------------------------------------------------------------------
  // 3. DÉTECTION DES NOUVEAUX MESSAGES DE L'ASSISTANCE (sans les marquer lus)
  //    Alimente le centre de notifications + sonnerie + ouverture directe.
  // -------------------------------------------------------------------
  function formatMsgPreview(raw) {
    const clean = String(raw || "").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    return clean.length > 100 ? clean.slice(0, 97).trimEnd() + "…" : clean;
  }

  function getAlerts() {
    if (!hasClient() || unreadForUser !== cloudUser.id || !unreadAdminMsgs.length) return [];
    return unreadAdminMsgs.map((m) => {
      const preview = formatMsgPreview(m.body);
      return {
        id: "support-msg-" + m.id,
        type: "support",
        title: t("Nouveau message de l’assistance", "New support message"),
        body: preview
          ? t("Vous avez reçu un nouveau message : ", "You received a new message: ") + preview
          : t("Vous avez reçu un nouveau message de l’assistance. Ouvrez pour le lire et répondre.", "You received a new support message. Open to read and reply."),
        action: "support",
        priority: 0,
      };
    });
  }

  async function refreshUnreadMessages(opts) {
    const force = Boolean(opts && opts.force);
    if (!hasClient()) {
      unreadAdminMsgs = [];
      unreadForUser = null;
      unreadLastCheck = 0;
      return [];
    }
    if (unreadForUser !== cloudUser.id) {
      unreadForUser = cloudUser.id;
      unreadAdminMsgs = [];
      unreadLastCheck = 0;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) return unreadAdminMsgs;
    if (unreadChecking) return unreadAdminMsgs;
    if (!force && Date.now() - unreadLastCheck < 15000) return unreadAdminMsgs;

    unreadChecking = true;
    const reqUid = cloudUser.id;
    try {
      const { data, error } = await sbClient
        .from("fintrack_messages")
        .select("id, body, created_at")
        .eq("user_id", reqUid)
        .eq("sender_type", "admin")
        .eq("is_read_by_user", false)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error || !hasClient() || cloudUser.id !== reqUid) return unreadAdminMsgs;

      const prevKey = unreadAdminMsgs.map((m) => m.id).join(",");
      unreadAdminMsgs = Array.isArray(data) ? data : [];
      unreadLastCheck = Date.now();
      const nextKey = unreadAdminMsgs.map((m) => m.id).join(",");

      if (nextKey !== prevKey || unreadAdminMsgs.length > 0) {
        if (typeof scanFinTrackAlerts === "function") scanFinTrackAlerts();
        else if (typeof loadNotifs === "function") loadNotifs();
      }
      return unreadAdminMsgs;
    } catch (_) {
      return unreadAdminMsgs;
    } finally {
      unreadChecking = false;
    }
  }

  // Vérification régulière des messages entrants tant que l'app/page reste connectée et en ligne
  setInterval(() => {
    if (hasClient()) refreshUnreadMessages();
  }, 25000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && hasClient()) refreshUnreadMessages();
  });
  window.addEventListener("focus", () => {
    if (hasClient()) refreshUnreadMessages();
  });
  window.addEventListener("online", () => {
    if (hasClient()) refreshUnreadMessages({ force: true });
  });

  window.FinTrackPortal = {
    referralView,
    bindReferralView,
    supportView,
    bindSupportView,
    getAlerts,
    refreshUnreadMessages,
  };
})();
