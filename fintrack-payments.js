/* FinTrack Pro — Module client de paiement multi-prestataires (v39)
   - Parcours strictement simplifié : l'utilisateur choisit UNIQUEMENT sa formule.
   - ZÉRO sélecteur d'opérateur Mobile Money ou de moyen de paiement dans FinTrack Pro.
   - ZÉRO clé secrète côté navigateur : tout passe par les Edge Functions Supabase.
   - Ne JAMAIS afficher « Paiement réussi » sans confirmation serveur vérifiée.
   - Aucun MFA/TOTP imposé aux chauffeurs ordinaires. */
(function () {
  "use strict";

  if (window.FinTrackPayments) return;

  const PENDING_KEY = "ft_pending_payment_ref";
  const state = {
    busy: false,
    kind: "",        // "", "info", "pending", "ok", "err"
    status: "",      // "", "initiated", "pending", "successful", "failed", "expired", "cancelled"
    message: "",
    externalId: "",
    providerName: "",
    receiptNumber: "",
    warning: "",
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
  function detectCountryCode() {
    try {
      const m = (typeof cloudUser !== "undefined" && cloudUser && cloudUser.user_metadata) || {};
      const cc = String(m.country_code || (typeof S !== "undefined" && S && S.acc && S.acc.country_code) || "").trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(cc)) return cc;
    } catch (_) {}
    return null;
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
        return data;
      }
    } catch (_) {}
    return null;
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
    state.message = t("Initialisation du paiement…", "Initializing payment…");
    safeRender();

    try {
      const { data, error } = await sbClient.functions.invoke("payment-initiate", {
        body: {
          plan: planCode,
          country_code: detectCountryCode(),
        },
      });
      if (error || !data || !data.checkout_url) {
        const code = error ? await extractEdgeError(error) : "missing_checkout_url";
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

      state.kind = "info";
      state.message = t(
        "Redirection sécurisée vers " + state.providerName + "…",
        "Redirecting securely to " + state.providerName + "…"
      );
      safeRender();

      // Redirection directe : le prestataire présente lui-même les moyens de paiement
      location.href = data.checkout_url;
    } catch (e) {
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
          "Paiement via lien externe enregistré en attente. L’abonnement sera activé après vérification confirmée.",
          "External link payment logged as pending. Your subscription will be activated once verified."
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
    if (state.message) {
      const border = state.kind === "ok"
        ? "var(--pos, #0B875B)"
        : (state.kind === "err" ? "var(--neg, #C62828)" : "var(--yel, #F5B000)");
      parts.push(
        '<div class="blk" role="status" style="border-left:6px solid ' + border + '">' +
          '<div class="note" style="margin:0;color:var(--ink)"><b>' + escHtml(state.message) + '</b></div>' +
          (state.warning ? '<div class="note" style="margin-top:6px">' + escHtml(state.warning) + '</div>' : '') +
          (state.status !== "successful" && ref && state.kind !== "err"
            ? '<button type="button" class="btn alt" data-a="subpaycheck" data-v="' + escHtml(ref) + '" style="margin-top:8px"' + (state.busy ? ' disabled' : '') + '>' +
              escHtml(t("Vérifier mon paiement", "Verify my payment")) + '</button>'
            : '') +
        '</div>'
      );
    } else if (ref) {
      parts.push(
        '<div class="blk" role="status" style="border-left:6px solid var(--yel, #F5B000)">' +
          '<div class="note" style="margin:0">' + escHtml(t("Un paiement précédent est en attente de vérification.", "A previous payment is awaiting verification.")) + '</div>' +
          '<button type="button" class="btn alt" data-a="subpaycheck" data-v="' + escHtml(ref) + '" style="margin-top:8px"' + (state.busy ? ' disabled' : '') + '>' +
            escHtml(t("Vérifier mon paiement", "Verify my payment")) +
          '</button>' +
        '</div>'
      );
    }
    return parts.join("");
  }

  function getButtonLabel() {
    if (state.busy) return t("Traitement…", "Processing…");
    return t("Souscrire & payer", "Subscribe & pay");
  }

  // Capture dès le chargement initial avant toute navigation interne
  captureUrlRef();

  window.FinTrackPayments = {
    initiate,
    verify,
    consumePendingReturn,
    loadProviderInfo,
    isBusy,
    renderBanner,
    getButtonLabel,
    getState: () => Object.assign({}, state),
  };
})();
