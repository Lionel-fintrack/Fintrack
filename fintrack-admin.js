/* FinTrack Pro — Pont discret de détection Administrateur (v2 / Étape 3)
   - Aucun sélecteur Chauffeur/Administrateur sur la page de connexion.
   - Vérifie silencieusement côté serveur (fintrack_is_admin) APRÈS la connexion.
   - Seuls les comptes vérifiés par Supabase voient le choix d’espace et le raccourci Administration.
   - L’espace complet vit dans admin.html (exclu du cache hors ligne sw.js). */
(function () {
  "use strict";

  const CHOICE_SESSION_KEY = "ft_admin_choice_shown_for";
  let adminVerified = false;
  let adminRole = null;
  let choiceOpen = false;

  function lang() {
    try { return (typeof LANG === "string" && LANG === "en") ? "en" : "fr"; } catch (_) { return "fr"; }
  }
  function t(fr, en) { return lang() === "en" ? en : fr; }

  function ensureChoiceModal() {
    let el = document.getElementById("ftAdminSpaceChoice");
    if (el) return el;
    el = document.createElement("div");
    el.id = "ftAdminSpaceChoice";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.style.cssText = "position:fixed;inset:0;z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(4,13,35,.68)";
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
          '<button type="button" id="ftChoiceDriver" style="width:100%;padding:14px 16px;border-radius:13px;background:#F5B000;color:#0B1F4B;font-weight:800;font-size:15px"></button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(el);
    el.querySelector("#ftChoiceAdmin").addEventListener("click", () => {
      closeChoice();
      open();
    });
    el.querySelector("#ftChoiceDriver").addEventListener("click", () => {
      closeChoice();
    });
    return el;
  }

  function openChoice() {
    const el = ensureChoiceModal();
    el.querySelector("#ftChoiceTitle").textContent = t("Quel espace souhaitez-vous ouvrir ?", "Which space would you like to open?");
    el.querySelector("#ftChoiceDesc").textContent = t(
      "Ce compte dispose des droits d’administration. Choisissez votre espace pour continuer.",
      "This account has administrator permissions. Choose your space to continue."
    );
    el.querySelector("#ftChoiceAdmin").textContent = t("Administration (2FA)", "Administration (2FA)");
    el.querySelector("#ftChoiceDriver").textContent = t("Mon espace chauffeur", "My driver space");
    choiceOpen = true;
    el.hidden = false;
  }

  function closeChoice() {
    choiceOpen = false;
    const el = document.getElementById("ftAdminSpaceChoice");
    if (el) el.hidden = true;
  }

  function open() {
    if (!adminVerified) return false;
    location.href = "admin.html";
    return true;
  }

  function close() {
    closeChoice();
  }

  async function onSessionStarted(opts) {
    adminVerified = false;
    adminRole = null;
    if (typeof sbClient === "undefined" || !sbClient || typeof cloudUser === "undefined" || !cloudUser) {
      return;
    }
    try {
      const [{ data: isAdm }, { data: role }] = await Promise.all([
        sbClient.rpc("fintrack_is_admin"),
        sbClient.rpc("fintrack_admin_role"),
      ]);
      adminVerified = isAdm === true;
      adminRole = role ? String(role) : null;
      if (adminVerified) {
        if (typeof render === "function") render();
        const uid = String(cloudUser.id || "");
        let alreadyPrompted = false;
        try { alreadyPrompted = sessionStorage.getItem(CHOICE_SESSION_KEY) === uid; } catch (_) {}
        const forcePrompt = Boolean(opts && opts.freshLogin);
        if (forcePrompt || !alreadyPrompted) {
          try { sessionStorage.setItem(CHOICE_SESSION_KEY, uid); } catch (_) {}
          openChoice();
        }
      }
    } catch (_) {
      adminVerified = false;
      adminRole = null;
    }
  }

  function onLogout() {
    adminVerified = false;
    adminRole = null;
    try { sessionStorage.removeItem(CHOICE_SESSION_KEY); } catch (_) {}
    closeChoice();
  }

  window.FinTrackAdmin = {
    open,
    close,
    onSessionStarted,
    onLogout,
    isOpen: () => choiceOpen,
    isVerified: () => adminVerified,
    getRole: () => adminRole,
  };
})();
