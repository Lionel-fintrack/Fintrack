/* FinTrack Pro — Module client de paiement multi-prestataires (v45.3)
   - Cameroun (+237 / CM) : Fapshi (paiement & activation automatiques).
   - Hors Cameroun (tout autre indicatif ou pays sans passerelle dédiée) :
     Lien externe Chariow + envoi de capture d'écran sur WhatsApp pour activation manuelle.
   - ZÉRO clé secrète côté navigateur : tout passe par les Edge Functions / RPC Supabase.
   - Ne JAMAIS afficher « Paiement réussi » sans confirmation serveur vérifiée.
   - Aucun MFA/TOTP imposé aux chauffeurs ordinaires. */
(function () {
  "use strict";

  if (window.FinTrackPayments) return;

  const PENDING_KEY = "ft_pending_payment_ref";
  const DEFAULT_WA_PHONE = "237686939143";
  const PLAN_LABELS = {
    monthly: { fr: "Mensuel (30 jours) — 2 500 FCFA", en: "Monthly (30 days) — 2,500 FCFA" },
    quarterly: { fr: "Trimestriel (90 jours) — 6 500 FCFA", en: "Quarterly (90 days) — 6,500 FCFA" },
    semiannual: { fr: "Semestriel (180 jours) — 12 000 FCFA", en: "Semi-annual (180 days) — 12,000 FCFA" },
    annual: { fr: "Annuel (365 jours) — 22 000 FCFA", en: "Annual (365 days) — 22,000 FCFA" },
  };

  const state = {
    busy: false,
    kind: "",        // "", "info", "pending", "ok", "err"
    status: "",      // "", "initiated", "pending", "successful", "failed", "expired", "cancelled"
    message: "",
    externalId: "",
    providerName: "",
    receiptNumber: "",
    warning: "",
    manualPlan: "",
    manualLink: "",
    whatsappPhone: DEFAULT_WA_PHONE,
    availableProvider: null,
    providerLoaded: false,
  };

  function isEn() {
    try { return typeof LANG === "string" && LANG === "en"; } catch (_) { return false; }
  }
  function t(fr, en) { return isEn() ? en : fr; }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  function safeRender() {
    try { if (typeof render === "function") render(); } catch (_) {}
  }
  function safeToast(msg, ms) {
    try { if (typeof toast === "function") toast(msg, ms || 4000); } catch (_) {}
  }
  function readStoredRef() {
    try { return (localStorage.getItem(PENDING_KEY) || "").trim(); } catch (_) { return ""; }
  }
  function writeStoredRef(ref) {
    try {
      if (ref) localStorage.setItem(PENDING_KEY, String(ref).trim());
      else localStorage.removeItem(PENDING_KEY);
    } catch (_) {}
  }
  function captureUrlRef() {
    try {
      const url = new URL(location.href);
      const ref = (url.searchParams.get("payment_ref") || "").trim();
      if (ref && /^[a-zA-Z0-9_-]{6,100}$/.test(ref)) {
        writeStoredRef(ref);
        sessionStorage.setItem(PENDING_KEY + "_return", ref);
        url.searchParams.delete("payment_ref");
        history.replaceState({}, document.title, url.pathname + url.search + url.hash);
        return ref;
      }
    } catch (_) {}
    return "";
  }
  function isSafeHttpsUrl(u) {
    try {
      const parsed = new URL(String(u || ""));
      return parsed.protocol === "https:";
    } catch (_) {
      return false;
    }
  }
  function getUserMeta() {
    try {
      return (typeof cloudUser !== "undefined" && cloudUser && cloudUser.user_metadata) || {};
    } catch (_) {
      return {};
    }
  }
  function getUserEmail() {
    try {
      return String((typeof cloudUser !== "undefined" && cloudUser && cloudUser.email) || "").trim();
    } catch (_) {
      return "";
    }
  }
  function getPhoneInfo() {
    const m = getUserMeta();
    const acc = (typeof S !== "undefined" && S && S.acc) || {};
    const dial = String(m.dial_code || acc.dial_code || "").trim().replace(/\s+/g, "");
    const phone = String(m.phone || acc.tel || "").trim().replace(/[\s().-]+/g, "");
    const cc = String(m.country_code || acc.country_code || "").trim().toUpperCase();
    return { dial, phone, cc: /^[A-Z]{2}$/.test(cc) ? cc : "" };
  }
  function isNonCameroonNumber() {
    const { dial, phone, cc } = getPhoneInfo();
    if (dial) {
      if (/^(\+?237|00237)$/.test(dial)) return false;
      if (/^(\+|00)\d{1,4}$/.test(dial)) return true;
    }
    if (phone) {
      if (/^(\+237|00237)/.test(phone)) return false;
      if (/^(\+|00)[1-9]\d{6,14}$/.test(phone)) return true;
    }
    if (cc && cc !== "CM") return true;
    return false;
  }
  function detectCountryCode() {
    const { dial, phone, cc } = getPhoneInfo();
    if (dial) {
      if (/^(\+?237|00237)$/.test(dial)) return "CM";
      if (/^(\+|00)\d{1,4}$/.test(dial)) return (cc && cc !== "CM") ? cc : "XX";
    }
    if (phone) {
      if (/^(\+237|00237)/.test(phone)) return "CM";
      if (/^(\+|00)[1-9]\d{6,14}$/.test(phone)) return (cc && cc !== "CM") ? cc : "XX";
    }
    return cc || null;
  }
  function getWhatsAppDigits() {
    const provWa = state.availableProvider && state.availableProvider.whatsapp_phone;
    const raw = String(state.whatsappPhone || provWa || DEFAULT_WA_PHONE).replace(/\D/g, "");
    return raw || DEFAULT_WA_PHONE;
  }
  function getConfiguredLink(planCode) {
    const p = state.availableProvider;
    if (!p || typeof p !== "object") return "";
    const links = (p.payment_links && typeof p.payment_links === "object") ? p.payment_links : {};
    const byPlan = typeof links[planCode] === "string" ? links[planCode].trim() : "";
    if (isSafeHttpsUrl(byPlan)) return byPlan;
    const defLink = typeof p.default_link === "string" ? p.default_link.trim() : (typeof links.default === "string" ? links.default.trim() : "");
    if (isSafeHttpsUrl(defLink)) return defLink;
    return "";
  }
  function isExternalLinkMode() {
    const p = state.availableProvider;
    if (p && p.available) {
      return p.integration_mode === "link" || p.code === "chariow";
    }
    return isNonCameroonNumber();
  }
  function getExternalProviderName() {
    const p = state.availableProvider;
    if (p && p.available && p.display_name) return String(p.display_name);
    return "Chariow";
  }
  function buildWhatsAppScreenshotUrl(planCode, externalId) {
    const email = getUserEmail() || "—";
    const { phone } = getPhoneInfo();
    const plInfo = PLAN_LABELS[planCode];
    const planLabel = plInfo ? (isEn() ? plInfo.en : plInfo.fr) : String(planCode || "");
    const lines = [
      t("Bonjour, je viens d’effectuer un paiement via " + getExternalProviderName() + " pour FinTrack Pro.", "Hello, I just made a payment via " + getExternalProviderName() + " for FinTrack Pro."),
      t("E-mail FinTrack : ", "FinTrack email: ") + email,
      phone ? (t("Téléphone : ", "Phone: ") + phone) : "",
      planLabel ? (t("Formule : ", "Plan: ") + planLabel) : "",
      externalId ? (t("Référence : ", "Reference: ") + externalId) : "",
      t("Voici ma capture d’écran de confirmation pour activer mon abonnement.", "Here is my payment screenshot to activate my subscription."),
    ].filter(Boolean).join("\n");
    return "https://wa.me/" + getWhatsAppDigits() + "?text=" + encodeURIComponent(lines);
  }

  async function extractEdgeError(err) {
    try {
      if (err && err.context && typeof err.context.json === "function") {
        const j = await err.context.json();
        if (j && j.error) return String(j.error);
      }
    } catch (_) {}
    return String((err && err.message) || err || "error");
  }

  async function loadProviderInfo(force) {
    if (state.providerLoaded && !force) return state.availableProvider;
    if (typeof sbClient === "undefined" || !sbClient || typeof cloudUser === "undefined" || !cloudUser) return null;
    try {
      const { data, error } = await sbClient.rpc("fintrack_get_available_payment_provider", {
        p_country_code: detectCountryCode(),
      });
      if (!error && data && typeof data === "object") {
        state.availableProvider = data;
        state.providerLoaded = true;
        if (data.whatsapp_phone) state.whatsappPhone = String(data.whatsapp_phone).replace(/\D/g, "") || DEFAULT_WA_PHONE;
        safeRender();
        return data;
      }
    } catch (_) {}
    return null;
  }

  function showChariowManualState(planCode, checkoutUrl, externalId, waPhone) {
    state.manualPlan = String(planCode || "");
    state.manualLink = isSafeHttpsUrl(checkoutUrl) ? String(checkoutUrl) : "";
    if (externalId) {
      state.externalId = String(externalId);
      writeStoredRef(state.externalId);
    }
    if (waPhone) state.whatsappPhone = String(waPhone).replace(/\D/g, "") || DEFAULT_WA_PHONE;
    state.providerName = getExternalProviderName();
    state.status = "pending";
    state.kind = "pending";
    if (state.manualLink) {
      state.message = t(
        "Lien de paiement " + state.providerName + " prêt ! Effectuez votre paiement puis envoyez votre capture d’écran sur WhatsApp pour l’activation manuelle.",
        state.providerName + " payment link ready! Complete your payment, then send your screenshot on WhatsApp for manual activation."
      );
    } else {
      state.message = t(
        "Paiement hors Cameroun via " + state.providerName + " : le lien est en cours de finalisation. Envoyez-nous un message sur WhatsApp pour recevoir le lien et activer votre abonnement.",
        "Payment outside Cameroon via " + state.providerName + ": the link is being finalized. Message us on WhatsApp to receive the link and activate your subscription."
      );
    }
    state.warning = t(
      "Après paiement, votre abonnement est activé manuellement dès réception et vérification de votre capture d’écran.",
      "After payment, your subscription is activated manually once your screenshot is received and verified."
    );
  }

  async function initiate(planCode) {
    if (state.busy) return;
    if (typeof sbClient === "undefined" || !sbClient || typeof cloudUser === "undefined" || !cloudUser) {
      safeToast(t("Connecte-toi pour souscrire à un abonnement.", "Sign in to subscribe."));
      return;
    }
    if (navigator.onLine === false) {
      safeToast(t("Une connexion Internet est nécessaire pour payer.", "An Internet connection is required to pay."));
      return;
    }
    if (!["monthly", "quarterly", "semiannual", "annual"].includes(String(planCode || ""))) {
      safeToast(t("Formule invalide.", "Invalid plan."));
      return;
    }

    state.busy = true;
    state.kind = "info";
    state.status = "initiated";
    state.receiptNumber = "";
    state.warning = "";
    state.manualLink = "";
    state.manualPlan = "";
    state.message = t("Initialisation du paiement…", "Initializing payment…");
    safeRender();

    const fallbackLink = isExternalLinkMode() ? getConfiguredLink(planCode) : "";

    try {
      const { data, error } = await sbClient.functions.invoke("payment-initiate", {
        body: {
          plan: planCode,
          country_code: detectCountryCode(),
        },
      });
      if (error || !data || !data.checkout_url) {
        const code = error ? await extractEdgeError(error) : "missing_checkout_url";
        if (isExternalLinkMode()) {
          // Graceful fallback : affiche le lien Chariow configuré (ou WhatsApp) sans bloquer l'utilisateur
          showChariowManualState(planCode, fallbackLink, "", state.whatsappPhone);
          state.busy = false;
          safeRender();
          if (fallbackLink) {
            try { window.location.assign(fallbackLink); } catch (_) {}
          }
          return;
        }
        if (code === "no_provider_for_country") {
          throw new Error(t(
            "Le paiement en ligne n’est pas encore activé pour votre pays. Contactez l’assistance depuis « Nous écrire ».",
            "Online payment is not yet active for your country. Contact support via “Write to us”."
          ));
        }
        if (code === "provider_not_configured" || code === "adapter_unavailable") {
          throw new Error(t(
            "La passerelle de paiement est en cours de finalisation. Réessayez bientôt ou contactez l’assistance.",
            "The payment gateway is being finalized. Please try again soon or contact support."
          ));
        }
        throw new Error(t(
          "Impossible d’initialiser le paiement pour le moment. Aucun montant n’a été débité.",
          "Could not initialize payment right now. You have not been charged."
        ));
      }

      if (!isSafeHttpsUrl(data.checkout_url)) {
        throw new Error(t("Lien de paiement invalide.", "Invalid payment link."));
      }

      state.externalId = String(data.external_id || "");
      state.providerName = String(data.provider_name || data.provider || "Fapshi");
      state.warning = data.warning ? String(data.warning) : "";
      if (state.externalId) writeStoredRef(state.externalId);

      // Flux lien externe (Chariow) : garde la référence + affiche les instructions de capture d'écran WhatsApp
      if (data.integration_mode === "link" || data.provider === "chariow") {
        showChariowManualState(planCode, data.checkout_url, state.externalId, data.whatsapp_phone || state.whatsappPhone);
        state.busy = false;
        safeRender();
        return;
      }

      // Flux API automatique (ex. Fapshi Cameroun) : redirection directe
      state.kind = "info";
      state.message = t(
        "Redirection sécurisée vers " + state.providerName + "…",
        "Redirecting securely to " + state.providerName + "…"
      );
      safeRender();
      location.href = data.checkout_url;
    } catch (e) {
      if (isExternalLinkMode()) {
        showChariowManualState(planCode, fallbackLink, "", state.whatsappPhone);
        state.busy = false;
        safeRender();
        return;
      }
      state.busy = false;
      state.kind = "err";
      state.status = "failed";
      state.message = (e && e.message) ? String(e.message) : t(
        "Erreur de connexion avec la passerelle de paiement.",
        "Error communicating with the payment gateway."
      );
      safeToast(state.message, 6000);
      safeRender();
    }
  }

  async function verify(explicitRef, opts) {
    const ref = String(explicitRef || state.externalId || readStoredRef() || "").trim();
    if (!ref || state.busy) return null;
    if (typeof sbClient === "undefined" || !sbClient || typeof cloudUser === "undefined" || !cloudUser) {
      return null;
    }
    if (navigator.onLine === false) {
      state.kind = "pending";
      state.message = t(
        "Hors connexion : impossible de vérifier votre paiement pour le moment.",
        "Offline: unable to verify your payment right now."
      );
      safeRender();
      return null;
    }

    state.busy = true;
    state.externalId = ref;
    state.kind = "pending";
    state.status = "pending";
    state.message = t(
      "Paiement en attente de confirmation par le serveur…",
      "Waiting for server confirmation of your payment…"
    );
    safeRender();

    try {
      const { data, error } = await sbClient.functions.invoke("payment-verify", {
        body: {
          external_id: ref,
          force: Boolean(opts && opts.force),
        },
      });
      if (error || !data) {
        const code = error ? await extractEdgeError(error) : "verify_failed";
        if (code === "transaction_not_found") {
          writeStoredRef("");
          state.kind = "err";
          state.status = "failed";
          state.message = t("Transaction introuvable.", "Transaction not found.");
        } else {
          state.kind = "pending";
          state.status = "pending";
          state.message = t(
            "Vérification momentanément impossible. Réessayez dans quelques secondes.",
            "Verification temporarily unavailable. Please retry in a few seconds."
          );
        }
        return null;
      }

      const st = String(data.status || "pending").toLowerCase();
      state.status = st;
      state.providerName = String(data.provider || state.providerName || "");

      if (st === "successful") {
        writeStoredRef("");
        state.manualLink = "";
        state.manualPlan = "";
        state.receiptNumber = String(data.receipt_number || "");
        state.kind = "ok";
        state.message = t(
          "Paiement confirmé ! Votre abonnement est maintenant actif" + (state.receiptNumber ? " (reçu " + state.receiptNumber + ")." : "."),
          "Payment confirmed! Your subscription is now active" + (state.receiptNumber ? " (receipt " + state.receiptNumber + ")." : ".")
        );
        try { if (typeof entRefresh === "function") await entRefresh(); } catch (_) {}
        safeToast(t("Abonnement activé ✓", "Subscription activated ✓"), 5000);
      } else if (data.manual_verification_required) {
        state.kind = "pending";
        state.message = t(
          "Paiement via lien externe (" + (state.providerName || "Chariow") + ") enregistré en attente. Envoyez votre capture d’écran sur WhatsApp pour une activation manuelle rapide.",
          "External link payment (" + (state.providerName || "Chariow") + ") logged as pending. Send your screenshot on WhatsApp for quick manual activation."
        );
      } else if (st === "failed" || st === "expired" || st === "cancelled") {
        writeStoredRef("");
        state.kind = "err";
        state.message = st === "expired"
          ? t("Le délai de paiement a expiré. Vous pouvez relancer une nouvelle souscription.", "The payment window expired. You can start a new checkout.")
          : t("Paiement échoué ou annulé. Aucun abonnement n’a été activé.", "Payment failed or cancelled. No subscription was activated.");
      } else {
        state.kind = "pending";
        state.message = t(
          "Paiement toujours en attente de confirmation. Si vous venez de payer, patientez quelques secondes puis touchez « Vérifier mon paiement ».",
          "Payment is still waiting for confirmation. If you just paid, wait a few seconds and tap “Verify payment”."
        );
      }
      return data;
    } finally {
      state.busy = false;
      safeRender();
    }
  }

  function consumePendingReturn() {
    let retRef = "";
    try {
      retRef = (sessionStorage.getItem(PENDING_KEY + "_return") || "").trim();
      if (retRef) sessionStorage.removeItem(PENDING_KEY + "_return");
    } catch (_) {}
    loadProviderInfo(false);
    const pendingRef = retRef || readStoredRef();
    if (retRef) {
      try { tab = "sub"; } catch (_) {}
      safeRender();
      verify(retRef, { force: true });
    } else if (pendingRef) {
      state.externalId = pendingRef;
      state.kind = "pending";
      state.status = "pending";
      state.message = t(
        "Un paiement récent est en attente de confirmation.",
        "A recent payment is waiting for confirmation."
      );
      safeRender();
    }
  }

  function isBusy() { return state.busy; }

  function renderBanner() {
    const ref = state.externalId || readStoredRef();
    const parts = [];
    const extMode = isExternalLinkMode();

    if (extMode && !state.message) {
      parts.push(
        '<div class="blk" role="status" style="border-left:6px solid var(--yel, #F5B000)">' +
          '<div class="note" style="margin:0;color:var(--ink)"><b>' +
            escHtml(t(
              "Paiement international via " + getExternalProviderName(),
              "International payment via " + getExternalProviderName()
            )) +
          '</b></div>' +
          '<div class="note" style="margin-top:6px">' +
            escHtml(t(
              "Votre numéro n’est pas camerounais : choisissez votre formule ci-dessous pour payer via le lien " + getExternalProviderName() + ", puis envoyez votre capture d’écran sur WhatsApp pour activer votre abonnement manuellement.",
              "Your number is outside Cameroon: pick your plan below to pay via the " + getExternalProviderName() + " link, then send your screenshot on WhatsApp so we can activate your subscription manually."
            )) +
          '</div>' +
        '</div>'
      );
    }

    if (state.message) {
      const border = state.kind === "ok"
        ? "var(--pos, #0B875B)"
        : (state.kind === "err" ? "var(--neg, #C62828)" : "var(--yel, #F5B000)");
      const waBtn = (extMode || state.manualLink) && state.status !== "successful" && state.kind !== "err"
        ? '<a class="btn" style="display:block;text-align:center;text-decoration:none;margin-top:8px" target="_blank" rel="noopener" href="' +
            escHtml(buildWhatsAppScreenshotUrl(state.manualPlan, ref)) + '">' +
            escHtml(t("Envoyer ma capture d’écran sur WhatsApp", "Send my screenshot on WhatsApp")) +
          '</a>'
        : '';
      const openLinkBtn = state.manualLink && state.status !== "successful"
        ? '<a class="btn alt" style="display:block;text-align:center;text-decoration:none;margin-top:8px" target="_blank" rel="noopener" href="' +
            escHtml(state.manualLink) + '">' +
            escHtml(t("Ouvrir le lien " + getExternalProviderName(), "Open " + getExternalProviderName() + " link")) +
          '</a>'
        : '';
      const verifyBtn = state.status !== "successful" && ref && state.kind !== "err" && !extMode
        ? '<button type="button" class="btn alt" data-a="subpaycheck" data-v="' + escHtml(ref) + '" style="margin-top:8px"' + (state.busy ? ' disabled' : '') + '>' +
            escHtml(t("Vérifier mon paiement", "Verify my payment")) + '</button>'
        : '';
      parts.push(
        '<div class="blk" role="status" style="border-left:6px solid ' + border + '">' +
          '<div class="note" style="margin:0;color:var(--ink)"><b>' + escHtml(state.message) + '</b></div>' +
          (state.warning ? '<div class="note" style="margin-top:6px">' + escHtml(state.warning) + '</div>' : '') +
          (ref && extMode ? '<div class="note" style="margin-top:6px">' + escHtml(t("Référence à joindre : ", "Reference to include: ")) + '<b>' + escHtml(ref) + '</b></div>' : '') +
          openLinkBtn +
          waBtn +
          verifyBtn +
        '</div>'
      );
    } else if (ref) {
      parts.push(
        '<div class="blk" role="status" style="border-left:6px solid var(--yel, #F5B000)">' +
          '<div class="note" style="margin:0">' + escHtml(t("Un paiement précédent est en attente de vérification.", "A previous payment is awaiting verification.")) + '</div>' +
          (extMode
            ? '<a class="btn" style="display:block;text-align:center;text-decoration:none;margin-top:8px" target="_blank" rel="noopener" href="' +
                escHtml(buildWhatsAppScreenshotUrl(state.manualPlan, ref)) + '">' +
                escHtml(t("Envoyer ma capture d’écran sur WhatsApp", "Send my screenshot on WhatsApp")) +
              '</a>'
            : '<button type="button" class="btn alt" data-a="subpaycheck" data-v="' + escHtml(ref) + '" style="margin-top:8px"' + (state.busy ? ' disabled' : '') + '>' +
                escHtml(t("Vérifier mon paiement", "Verify my payment")) +
              '</button>') +
        '</div>'
      );
    }
    return parts.join("");
  }

  function getButtonLabel() {
    if (state.busy) return t("Traitement…", "Processing…");
    if (isExternalLinkMode()) {
      return t("Payer via le lien " + getExternalProviderName(), "Pay via " + getExternalProviderName() + " link");
    }
    return t("Souscrire & payer", "Subscribe & pay");
  }

  function getFooterNote() {
    if (isExternalLinkMode()) {
      return t(
        "Pour les numéros hors Cameroun, le paiement se fait via le lien " + getExternalProviderName() + ". Après paiement, envoyez votre capture d’écran sur WhatsApp : votre abonnement sera activé manuellement dès vérification.",
        "For numbers outside Cameroon, payment is handled via the " + getExternalProviderName() + " link. After paying, send your screenshot on WhatsApp: your subscription will be activated manually once verified."
      );
    }
    return t(
      "Choisis simplement ta formule : tu es redirigé vers notre prestataire de paiement sécurisé, qui te présente les moyens de paiement disponibles et les instructions. Ton abonnement s’active automatiquement dès confirmation du serveur.",
      "Simply choose your plan: you are redirected to our secure payment provider with available payment methods and instructions. Your subscription activates automatically upon server confirmation."
    );
  }

  // Capture dès le chargement initial avant toute navigation interne
  captureUrlRef();

  window.FinTrackPayments = {
    initiate,
    verify,
    consumePendingReturn,
    loadProviderInfo,
    isBusy,
    isExternalLinkMode,
    isNonCameroonNumber,
    renderBanner,
    getButtonLabel,
    getFooterNote,
    buildWhatsAppScreenshotUrl,
    getState: () => Object.assign({}, state),
  };
})();
