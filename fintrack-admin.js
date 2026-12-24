/* FinTrack Pro — Pont discret de détection Administrateur (v3 / Étape 3)
   - Aucun sélecteur Chauffeur/Administrateur sur la page de connexion.
   - Vérifie silencieusement côté serveur (fintrack_is_admin) APRÈS la connexion.
   - Séparation STRICTE : une fois un espace choisi (Chauffeur ou Administration),
     il est IMPOSSIBLE de passer à l’autre sans se DÉCONNECTER d’abord. */
(function () {
  "use strict";

  const SPACE_KEY = "ft_active_space";
  let adminVerified = false;
  let adminRole = null;
  let choiceOpen = false;

  function lang() {
    try { return (typeof LANG === "string" && LANG === "en") ? "en" : "fr"; } catch (_) { return "fr"; }
  }
  function t(fr, en) { return lang() === "en" ? en : fr; }

  function readActiveSpace() {
    try {
      const v = localStorage.getItem(SPACE_KEY);
      return (v === "admin" || v === "driver") ? v : null;
    } catch (_) {
      return null;
    }
  }
  function saveActiveSpace(space) {
    try {
      if (space === "admin" || space === "driver") localStorage.setItem(SPACE_KEY, space);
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
          '<button type="button" id="ftChoiceDriver" style="width:100%;padding:14px 16px;border-radius:13px;background:#F5B000;color:#0B1F4B;font-weight:800;font-size:15px"></button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(el);
    el.querySelector("#ftChoiceAdmin").addEventListener("click", () => {
      saveActiveSpace("admin");
      closeChoice();
      location.href = "admin.html";
    });
    el.querySelector("#ftChoiceDriver").addEventListener("click", () => {
      saveActiveSpace("driver");
      closeChoice();
    });
    return el;
  }

  function openChoice() {
    const el = ensureChoiceModal();
    el.querySelector("#ftChoiceTitle").textContent = t("Quel espace souhaitez-vous ouvrir ?", "Which space would you like to open?");
    el.querySelector("#ftChoiceDesc").textContent = t(
      "Ce compte dispose des droits d’administration. Pour changer d’espace plus tard, vous devrez vous déconnecter.",
      "This account has administrator permissions. To switch spaces later, you must sign out first."
    );
    el.querySelector("#ftChoiceAdmin").textContent = t("Administration (2FA)", "Administration (2FA)");
    el.querySelector("#ftChoiceDriver").textContent = t("Mon espace chauffeur", "My driver space");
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
    // Séparation stricte : depuis l'espace chauffeur, on ne bascule jamais vers l'admin sans déconnexion.
    if (readActiveSpace() === "admin" && adminVerified) {
      location.href = "admin.html";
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
    if (typeof sbClient === "undefined" || !sbClient || typeof cloudUser === "undefined" || !cloudUser) {
      return;
    }
    const freshLogin = Boolean(opts && opts.freshLogin);
    if (freshLogin) saveActiveSpace(null);

    try {
      const [{ data: isAdm }, { data: role }] = await Promise.all([
        sbClient.rpc("fintrack_is_admin"),
        sbClient.rpc("fintrack_admin_role"),
      ]);
      adminVerified = isAdm === true;
      adminRole = role ? String(role) : null;

      if (!adminVerified) {
        saveActiveSpace("driver");
        return;
      }

      const activeSpace = readActiveSpace();
      if (activeSpace === "admin") {
        // Verrou : tant que la session admin est active, retour forcé vers admin.html
        location.replace("admin.html");
        return;
      }
      if (activeSpace === "driver" && !freshLogin) {
        // Verrou : session chauffeur en cours -> aucun accès direct vers l'admin sans déconnexion
        return;
      }
      // Nouvelle connexion d'un compte administrateur -> choix obligatoire de l'espace
      openChoice();
    } catch (_) {
      adminVerified = false;
      adminRole = null;
    }
  }

  function onLogout() {
    adminVerified = false;
    adminRole = null;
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
