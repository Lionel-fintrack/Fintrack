/* FinTrack Pro — Pont discret de détection Administrateur & Partenaire (v37)
   - Aucun sélecteur de rôle sur la page de connexion.
   - Vérifie silencieusement côté serveur (fintrack_is_admin + fintrack_partner_access_info) APRÈS la connexion.
   - Compte partenaire dédié (account_type === "partner", sans compte chauffeur) : redirection directe vers partner.html (sans 2FA).
   - Chauffeur devenu partenaire : fenêtre de choix « Espace Partenaire / Mon espace chauffeur » (JAMAIS Administration !).
   - Compte administrateur : fenêtre de choix « Administration (2FA) / (Espace Partenaire) / Mon espace chauffeur ».
   - Séparation STRICTE : impossible de changer d’espace sans se déconnecter d’abord. */
(function () {
  "use strict";

  const SPACE_KEY = "ft_active_space";
  let adminVerified = false;
  let adminRole = null;
  let partnerVerified = false;
  let partnerInfo = null;
  let choiceOpen = false;

  function lang() {
    try { return (typeof LANG === "string" && LANG === "en") ? "en" : "fr"; } catch (_) { return "fr"; }
  }
  function t(fr, en) { return lang() === "en" ? en : fr; }

  function readActiveSpace() {
    try {
      const v = localStorage.getItem(SPACE_KEY);
      return (v === "admin" || v === "driver" || v === "partner") ? v : null;
    } catch (_) {
      return null;
    }
  }
  function saveActiveSpace(space) {
    try {
      if (space === "admin" || space === "driver" || space === "partner") localStorage.setItem(SPACE_KEY, space);
      else localStorage.removeItem(SPACE_KEY);
    } catch (_) {}
  }

  function ensureChoiceModal() {
    let el = document.getElementById("ftAdminSpaceChoice");
    if (el) return el;
    el = document.createElement("div");
    el.id = "ftAdminSpaceChoice";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.style.cssText = "position:fixed;inset:0;z-index:2100;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(4,13,35,.72)";
    el.innerHTML =
      '<div style="width:100%;max-width:410px;background:var(--panel,#fff);color:var(--ink,#0B1F4B);border-radius:22px;padding:24px;box-shadow:0 22px 64px rgba(0,0,0,.35);border:1px solid var(--line,#DDE2EE)">' +
        '<div style="display:flex;align-items:center;gap:9px;margin-bottom:10px">' +
          '<span style="width:11px;height:11px;border-radius:4px;background:#F5B000;display:inline-block"></span>' +
          '<strong style="font:700 17px Poppins,system-ui,sans-serif">FinTrack Pro</strong>' +
        '</div>' +
        '<h2 id="ftChoiceTitle" style="margin:0 0 8px;font-size:20px;font-style:normal"></h2>' +
        '<p id="ftChoiceDesc" style="margin:0 0 18px;color:var(--muted,#56627F);font-size:14px;line-height:1.45"></p>' +
        '<div style="display:grid;gap:10px">' +
          '<button type="button" id="ftChoiceAdmin" style="width:100%;padding:14px 16px;border-radius:13px;background:#0B1F4B;color:#fff;font-weight:800;font-size:15px"></button>' +
          '<button type="button" id="ftChoicePartner" style="width:100%;padding:14px 16px;border-radius:13px;background:#17347A;color:#fff;font-weight:800;font-size:15px;display:none"></button>' +
          '<button type="button" id="ftChoiceDriver" style="width:100%;padding:14px 16px;border-radius:13px;background:#F5B000;color:#0B1F4B;font-weight:800;font-size:15px"></button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(el);
    el.querySelector("#ftChoiceAdmin").addEventListener("click", () => {
      saveActiveSpace("admin");
      closeChoice();
      location.href = "admin.html";
    });
    el.querySelector("#ftChoicePartner").addEventListener("click", () => {
      saveActiveSpace("partner");
      closeChoice();
      location.href = "partner.html";
    });
    el.querySelector("#ftChoiceDriver").addEventListener("click", () => {
      saveActiveSpace("driver");
      closeChoice();
    });
    return el;
  }

  function openChoice() {
    const el = ensureChoiceModal();
    const btnAdm = el.querySelector("#ftChoiceAdmin");
    const btnPrt = el.querySelector("#ftChoicePartner");
    const btnDrv = el.querySelector("#ftChoiceDriver");

    el.querySelector("#ftChoiceTitle").textContent = t("Quel espace souhaitez-vous ouvrir ?", "Which space would you like to open?");
    if (adminVerified && partnerVerified) {
      el.querySelector("#ftChoiceDesc").textContent = t(
        "Ce compte dispose de plusieurs espaces. Pour changer d’espace plus tard, vous devrez vous déconnecter.",
        "This account has multiple spaces. To switch spaces later, you must sign out first."
      );
    } else if (adminVerified) {
      el.querySelector("#ftChoiceDesc").textContent = t(
        "Ce compte dispose des droits d’administration. Pour changer d’espace plus tard, vous devrez vous déconnecter.",
        "This account has administrator permissions. To switch spaces later, you must sign out first."
      );
    } else {
      el.querySelector("#ftChoiceDesc").textContent = t(
        "Votre compte est également partenaire officiel (" + (partnerInfo?.code || "") + "). Pour changer d’espace plus tard, vous devrez vous déconnecter.",
        "Your account is also an official partner (" + (partnerInfo?.code || "") + "). To switch spaces later, you must sign out first."
      );
    }

    btnAdm.style.display = adminVerified ? "block" : "none";
    btnAdm.textContent = t("Administration (2FA)", "Administration (2FA)");
    btnPrt.style.display = partnerVerified ? "block" : "none";
    btnPrt.textContent = t("Espace Partenaire", "Partner Space") + (partnerInfo?.code ? " (" + partnerInfo.code + ")" : "");
    btnDrv.textContent = t("Mon espace chauffeur", "My driver space");

    choiceOpen = true;
    el.hidden = false;
    el.style.display = "flex";
  }

  function closeChoice() {
    choiceOpen = false;
    const el = document.getElementById("ftAdminSpaceChoice");
    if (el) {
      el.hidden = true;
      el.style.display = "none";
    }
  }

  function open() {
    const sp = readActiveSpace();
    if (sp === "admin" && adminVerified) {
      location.href = "admin.html";
      return true;
    }
    if (sp === "partner" && partnerVerified) {
      location.href = "partner.html";
      return true;
    }
    return false;
  }

  function close() {
    closeChoice();
  }

  async function onSessionStarted(opts) {
    adminVerified = false;
    adminRole = null;
    partnerVerified = false;
    partnerInfo = null;
    if (typeof sbClient === "undefined" || !sbClient || typeof cloudUser === "undefined" || !cloudUser) {
      return;
    }
    const freshLogin = Boolean(opts && opts.freshLogin);
    if (freshLogin) saveActiveSpace(null);

    try {
      const [admRes, roleRes, prtRes] = await Promise.all([
        sbClient.rpc("fintrack_is_admin"),
        sbClient.rpc("fintrack_admin_role"),
        sbClient.rpc("fintrack_partner_access_info").then((r) => r, () => ({ data: null, error: true })),
      ]);
      adminVerified = admRes?.data === true;
      adminRole = roleRes?.data ? String(roleRes.data) : null;
      if (prtRes && !prtRes.error && prtRes.data && prtRes.data.is_partner === true) {
        partnerVerified = true;
        partnerInfo = prtRes.data;
      }

      if (!adminVerified && !partnerVerified) {
        saveActiveSpace("driver");
        return;
      }

      const activeSpace = readActiveSpace();
      if (activeSpace === "admin" && adminVerified) {
        location.replace("admin.html");
        return;
      }
      if (activeSpace === "partner" && partnerVerified) {
        location.replace("partner.html");
        return;
      }

      // Compte strictement Partenaire (créé par l'Admin sans compte chauffeur)
      const isDedicatedPartner = !adminVerified && partnerVerified && (
        (cloudUser.user_metadata && cloudUser.user_metadata.account_type === "partner")
        || (partnerInfo && partnerInfo.must_change_password === true)
      );
      if (isDedicatedPartner) {
        saveActiveSpace("partner");
        location.replace("partner.html");
        return;
      }

      if (activeSpace === "driver" && !freshLogin) {
        // Verrou : session chauffeur en cours -> aucun accès direct vers admin/partenaire sans déconnexion
        return;
      }

      // Nouvelle connexion d'un compte Admin et/ou Chauffeur-Partenaire -> choix obligatoire
      openChoice();
    } catch (_) {
      adminVerified = false;
      adminRole = null;
      partnerVerified = false;
      partnerInfo = null;
    }
  }

  function onLogout() {
    adminVerified = false;
    adminRole = null;
    partnerVerified = false;
    partnerInfo = null;
    saveActiveSpace(null);
    closeChoice();
  }

  window.FinTrackAdmin = {
    open,
    close,
    onSessionStarted,
    onLogout,
    isOpen: () => choiceOpen,
    isVerified: () => false, // jamais de raccourci direct depuis l'espace chauffeur
    getRole: () => adminRole,
  };
})();
