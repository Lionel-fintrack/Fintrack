/* FinTrack Pro — Module Sécurité, Mot de passe, Verrouillage par code PIN à 4 chiffres et gestion de session.
   - Regroupe dans Réglages → Sécurité & confidentialité : mot de passe du compte, code PIN 4 chiffres
     (haché en PBKDF2-SHA256), verrouillage en arrière-plan, délai d'inactivité, confidentialité d'affichage,
     montants masqués par défaut, confirmation PIN avant action sensible, et gestion des sessions actives.
   - Sans biométrie / Face ID (retiré sur demande explicite). */
(function () {
  "use strict";

  if (window.FinTrackSecurity) return;

  const PREFS_SUFFIX = "_sec_prefs_v1";
  const PIN_SUFFIX = "_sec_pin_v1_";
  const LOCK_STATE_SUFFIX = "_sec_locked_v1";
  const PBKDF2_ITERATIONS = 100000;
  const ALLOWED_TIMEOUTS = [0, 1, 5, 15, 30, -1]; // minutes ; 0 = immédiat en arrière-plan ; -1 = jamais

  const DEFAULT_PREFS = {
    pinTimeoutMin: 15,          // délai avant verrouillage PIN (si PIN actif)
    lockOnBackground: true,     // verrouille immédiatement dès qu'on quitte l'app (défaut si PIN actif)
    idleModeNoPin: "stay",      // "stay" (recommandé pour rappels) | "logout15" (ancien mode strict)
    hideNotifDetails: false,    // masque montants/noms sur les notifications système
    hideAmountsByDefault: false,// masque les montants de l'accueil à chaque ouverture de l'app
    requirePinSensitive: true,  // demande le PIN avant effacement des données / changement d'e-mail
    updatedAt: 0
  };

  let locked = false;
  let pinBuffer = "";
  let pinError = "";
  let formMode = null; // null | "setup" | "change" | "disable"
  let formError = "";
  let formBusy = false;
  let passBusy = false;
  let sessBusy = false;
  let cooldownTimer = null;
  let overlayEl = null;
  let sensModalEl = null;
  let initialized = false;
  let backgroundedAt = 0;

  const COPY = {
    fr: {
      sectionTitle: "Sécurité et confidentialité",
      passSectionTitle: "Mot de passe du compte",
      passLabelNew: "Nouveau mot de passe",
      passLabelConfirm: "Confirmer le nouveau mot de passe",
      passNote: "6 caractères minimum. Ton mot de passe n’est jamais enregistré dans FinTrack Pro : il est transmis directement au service d’authentification.",
      passBtn: "Changer mon mot de passe",
      passShortErr: "6 caractères minimum.",
      passMismatchErr: "Les deux mots de passe ne correspondent pas.",
      passSameErr: "Le nouveau mot de passe doit être différent de l’ancien.",
      passReauthErr: "Par sécurité, reconnecte-toi puis réessaie.",
      passOkToast: "Mot de passe modifié ✓",
      passOfflineErr: "Une connexion Internet est nécessaire pour modifier ton mot de passe.",
      passSignedOutErr: "Connecte-toi pour modifier ton mot de passe.",
      passGenericErr: "Modification impossible pour le moment.",
      pinSectionTitle: "Verrouillage par code PIN",
      pinTitle: "Code PIN à 4 chiffres",
      pinActive: "Activé",
      pinInactive: "Désactivé",
      pinDescOn: "Votre session reste ouverte pour que vos rappels et notifications restent actifs, mais l’écran est protégé par votre code PIN après inactivité.",
      pinDescOff: "Optionnel. Activez un code PIN à 4 chiffres pour verrouiller FinTrack Pro sans vous déconnecter.",
      btnSetup: "Activer un code PIN",
      btnChange: "Modifier le code PIN",
      btnDisable: "Désactiver le code PIN",
      btnLockNow: "Verrouiller maintenant",
      btnCancel: "Annuler",
      btnConfirm: "Enregistrer",
      btnValidate: "Valider",
      labelCurrentPin: "Code PIN actuel (4 chiffres)",
      labelNewPin: "Nouveau code PIN (4 chiffres)",
      labelConfirmPin: "Confirmer le code PIN",
      errPinFormat: "Entrez exactement 4 chiffres.",
      errPinMismatch: "Les deux codes PIN ne correspondent pas.",
      errPinWrong: "Code PIN incorrect.",
      errCurrentWrong: "Le code PIN actuel est incorrect.",
      errNoCrypto: "Votre navigateur ne permet pas le chiffrement sécurisé local du code PIN.",
      errCooldown: (s) => "Trop d’essais. Réessayez dans " + s + " s.",
      errAttemptsLeft: (n) => "Code incorrect (" + n + " essai" + (n > 1 ? "s" : "") + " restant" + (n > 1 ? "s" : "") + ").",
      savedToast: "Paramètres de sécurité enregistrés.",
      pinEnabledToast: "Code PIN activé.",
      pinChangedToast: "Code PIN mis à jour.",
      pinDisabledToast: "Code PIN désactivé.",
      timeoutLabel: "Verrouillage automatique par PIN",
      timeouts: {
        "0": "Immédiat (en quittant l’application)",
        "1": "Après 1 minute d’inactivité",
        "5": "Après 5 minutes d’inactivité",
        "15": "Après 15 minutes d’inactivité (recommandé)",
        "30": "Après 30 minutes d’inactivité",
        "-1": "Manuel uniquement (ne pas verrouiller seul)"
      },
      lockBgTitle: "Verrouiller dès le passage en arrière-plan",
      lockBgDesc: "Activé par défaut avec le code PIN : dès que vous quittez FinTrack Pro, le PIN est demandé au retour tout en gardant la session active pour vos rappels.",
      noPinTitle: "Si aucun code PIN n’est activé",
      noPinStay: "Rester connecté (recommandé)",
      noPinLogout: "Déconnecter après 15 min",
      noPinDesc: "Garder la session active évite d’interrompre vos rappels et alertes programmés. Choisissez la déconnexion automatique uniquement sur un téléphone partagé.",
      privacySectionTitle: "Confidentialité",
      hideNotifTitle: "Notifications discrètes",
      hideNotifDesc: "Masque les montants et noms de clients dans les notifications affichées sur l’écran verrouillé du téléphone.",
      hideAmtDefTitle: "Masquer les montants au lancement",
      hideAmtDefDesc: "À chaque ouverture de FinTrack Pro, les deux premiers blocs de l’accueil sont masqués jusqu’à ce que vous appuyiez sur l’icône œil.",
      sensPinTitle: "Confirmation par PIN pour actions sensibles",
      sensPinDesc: "Demande votre code PIN avant d’effacer toutes les données ou de modifier votre adresse e-mail.",
      sensModalTitle: "Confirmation de sécurité",
      sensModalDefaultSub: "Saisissez votre code PIN à 4 chiffres pour autoriser cette action.",
      on: "Activé",
      off: "Désactivé",
      bgHonestNote: "Rappel technique : tant que FinTrack Pro reste ouverte ou en mémoire sur le téléphone, vos rappels et sons locaux se déclenchent normalement même sous le verrou PIN. Si Android/iOS ferme complètement l’application, les alertes garanties app fermée nécessitent Web Push ou la couche Android native.",
      sessSectionTitle: "Sessions et appareils",
      sessAccountLabel: "Compte connecté",
      sessNoAccount: "Aucun compte connecté",
      sessNote: "Si vous avez prêté ou perdu un autre téléphone, déconnectez toutes vos autres sessions en un clic.",
      sessLogoutOthers: "Déconnecter mes autres appareils",
      sessLogoutOthersConfirm: "Déconnecter votre compte FinTrack Pro sur tous les autres téléphones et navigateurs ? Cet appareil restera connecté.",
      sessLogoutOthersOk: "Les autres appareils ont été déconnectés.",
      sessLogoutOthersErr: "Impossible de déconnecter les autres appareils pour le moment.",
      sessLogoutThis: "Se déconnecter de cet appareil",
      sessLogoutThisConfirm: "Se déconnecter de FinTrack Pro sur cet appareil ?",
      lockTitle: "FinTrack Pro est verrouillée",
      lockSub: "Saisissez votre code PIN à 4 chiffres pour reprendre votre session.",
      lockClear: "Effacer",
      lockBack: "⌫",
      lockForgot: "Code PIN oublié ? Se déconnecter",
      lockForgotConfirm: "Se déconnecter de votre compte et réinitialiser le code PIN local sur cet appareil ? Vous devrez ressaisir votre e-mail et mot de passe.",
      lockBgInfo: "Session maintenue active pour vos rappels",
      signedOutNoUserToast: "Connectez-vous d’abord pour configurer un code PIN."
    },
    en: {
      sectionTitle: "Security and privacy",
      passSectionTitle: "Account password",
      passLabelNew: "New password",
      passLabelConfirm: "Confirm new password",
      passNote: "Minimum 6 characters. Your password is never stored inside FinTrack Pro: it is sent directly to the authentication service.",
      passBtn: "Change my password",
      passShortErr: "Minimum 6 characters.",
      passMismatchErr: "Both passwords do not match.",
      passSameErr: "The new password must be different from the old one.",
      passReauthErr: "For security, please sign in again and retry.",
      passOkToast: "Password updated ✓",
      passOfflineErr: "An internet connection is required to change your password.",
      passSignedOutErr: "Please sign in to change your password.",
      passGenericErr: "Unable to update password right now.",
      pinSectionTitle: "PIN code lock",
      pinTitle: "4-digit PIN code",
      pinActive: "Enabled",
      pinInactive: "Disabled",
      pinDescOn: "Your session stays signed in so reminders and notifications stay active, while your screen is protected by your PIN after inactivity.",
      pinDescOff: "Optional. Enable a 4-digit PIN to lock FinTrack Pro without signing out.",
      btnSetup: "Enable a PIN code",
      btnChange: "Change PIN code",
      btnDisable: "Disable PIN code",
      btnLockNow: "Lock now",
      btnCancel: "Cancel",
      btnConfirm: "Save",
      btnValidate: "Confirm",
      labelCurrentPin: "Current PIN (4 digits)",
      labelNewPin: "New PIN (4 digits)",
      labelConfirmPin: "Confirm PIN code",
      errPinFormat: "Enter exactly 4 digits.",
      errPinMismatch: "Both PIN codes do not match.",
      errPinWrong: "Incorrect PIN code.",
      errCurrentWrong: "Current PIN code is incorrect.",
      errNoCrypto: "Your browser does not support secure local PIN encryption.",
      errCooldown: (s) => "Too many attempts. Try again in " + s + " s.",
      errAttemptsLeft: (n) => "Wrong PIN (" + n + " attempt" + (n > 1 ? "s" : "") + " left).",
      savedToast: "Security settings saved.",
      pinEnabledToast: "PIN code enabled.",
      pinChangedToast: "PIN code updated.",
      pinDisabledToast: "PIN code disabled.",
      timeoutLabel: "Automatic PIN lock delay",
      timeouts: {
        "0": "Immediately (when leaving the app)",
        "1": "After 1 minute of inactivity",
        "5": "After 5 minutes of inactivity",
        "15": "After 15 minutes of inactivity (recommended)",
        "30": "After 30 minutes of inactivity",
        "-1": "Manual only (never auto-lock)"
      },
      lockBgTitle: "Lock immediately in background",
      lockBgDesc: "Enabled by default with PIN: as soon as you leave FinTrack Pro, your PIN is asked on return while keeping your session active for reminders.",
      noPinTitle: "When no PIN code is enabled",
      noPinStay: "Stay signed in (recommended)",
      noPinLogout: "Sign out after 15 min",
      noPinDesc: "Staying signed in prevents scheduled reminders and alerts from stopping. Use auto-logout only on a shared phone.",
      privacySectionTitle: "Privacy",
      hideNotifTitle: "Discreet notifications",
      hideNotifDesc: "Hides amounts and client names inside notifications shown on the phone lock screen.",
      hideAmtDefTitle: "Hide amounts on launch",
      hideAmtDefDesc: "Each time FinTrack Pro opens, the first two home blocks stay hidden until you tap the eye icon.",
      sensPinTitle: "Require PIN for sensitive actions",
      sensPinDesc: "Asks for your PIN code before erasing all data or changing your email address.",
      sensModalTitle: "Security confirmation",
      sensModalDefaultSub: "Enter your 4-digit PIN code to authorize this action.",
      on: "Enabled",
      off: "Disabled",
      bgHonestNote: "Technical note: while FinTrack Pro stays open or kept in memory, reminders and local sounds work normally even under the PIN lock. If Android/iOS closes the app completely, guaranteed closed-app alerts require Web Push or the companion native Android layer.",
      sessSectionTitle: "Sessions and devices",
      sessAccountLabel: "Signed-in account",
      sessNoAccount: "No signed-in account",
      sessNote: "If you lent or lost another phone, sign out all your other sessions in one tap.",
      sessLogoutOthers: "Sign out other devices",
      sessLogoutOthersConfirm: "Sign out of FinTrack Pro on all other phones and browsers? This device will stay signed in.",
      sessLogoutOthersOk: "Other devices have been signed out.",
      sessLogoutOthersErr: "Unable to sign out other devices right now.",
      sessLogoutThis: "Sign out of this device",
      sessLogoutThisConfirm: "Sign out of FinTrack Pro on this device?",
      lockTitle: "FinTrack Pro is locked",
      lockSub: "Enter your 4-digit PIN to resume your session.",
      lockClear: "Clear",
      lockBack: "⌫",
      lockForgot: "Forgot PIN? Sign out",
      lockForgotConfirm: "Sign out of your account and reset the local PIN on this device? You will need to sign in again with your email and password.",
      lockBgInfo: "Session kept active for your reminders",
      signedOutNoUserToast: "Please sign in first to configure a PIN code."
    }
  };

  function keyBase() {
    try { return typeof KEY === "string" && KEY ? KEY : "vtc_proto_v1"; } catch (_) { return "vtc_proto_v1"; }
  }
  function getLang() {
    try {
      if (typeof LANG === "string") return LANG === "en" ? "en" : "fr";
      return localStorage.getItem(keyBase() + "_lang") === "en" ? "en" : "fr";
    } catch (_) { return "fr"; }
  }
  function tr() { return COPY[getLang()]; }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function lsSet(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) {} }
  function notifyToast(msg) { try { if (typeof toast === "function") toast(msg); } catch (_) {} }
  function rerender() { try { if (typeof render === "function") render(); } catch (_) {} }

  function currentUserId() {
    try {
      if (typeof cloudUser !== "undefined" && cloudUser && cloudUser.id) return String(cloudUser.id);
      const owner = lsGet(keyBase() + "_owner");
      return owner ? String(owner) : "";
    } catch (_) { return ""; }
  }
  function currentUserEmail() {
    try {
      if (typeof cloudUser !== "undefined" && cloudUser && cloudUser.email) return String(cloudUser.email);
      return "";
    } catch (_) { return ""; }
  }
  function isSignedIn() {
    try { return typeof cloudUser !== "undefined" && !!cloudUser; } catch (_) { return false; }
  }
  function pinStorageKey(uid) {
    const id = uid || currentUserId() || "default";
    return keyBase() + PIN_SUFFIX + id;
  }

  function normalizePrefs(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const t = Number(r.pinTimeoutMin);
    return {
      pinTimeoutMin: ALLOWED_TIMEOUTS.includes(t) ? t : DEFAULT_PREFS.pinTimeoutMin,
      lockOnBackground: typeof r.lockOnBackground === "boolean" ? r.lockOnBackground : DEFAULT_PREFS.lockOnBackground,
      idleModeNoPin: r.idleModeNoPin === "logout15" ? "logout15" : "stay",
      hideNotifDetails: !!r.hideNotifDetails,
      hideAmountsByDefault: !!r.hideAmountsByDefault,
      requirePinSensitive: typeof r.requirePinSensitive === "boolean" ? r.requirePinSensitive : DEFAULT_PREFS.requirePinSensitive,
      updatedAt: Number(r.updatedAt) || 0
    };
  }

  function getPrefs() {
    let raw = null;
    try { raw = JSON.parse(lsGet(keyBase() + PREFS_SUFFIX) || "null"); } catch (_) {}
    return normalizePrefs(raw);
  }

  function savePrefs(patch) {
    const next = normalizePrefs(Object.assign({}, getPrefs(), patch || {}, { updatedAt: Date.now() }));
    lsSet(keyBase() + PREFS_SUFFIX, JSON.stringify(next));
    return next;
  }

  function readPinRecord(uid) {
    let raw = null;
    try { raw = JSON.parse(lsGet(pinStorageKey(uid)) || "null"); } catch (_) {}
    if (!raw || typeof raw !== "object" || !raw.hash || !raw.salt) return null;
    return {
      hash: String(raw.hash),
      salt: String(raw.salt),
      iters: Number(raw.iters) || PBKDF2_ITERATIONS,
      attempts: Number(raw.attempts) || 0,
      lockUntil: Number(raw.lockUntil) || 0,
      updatedAt: Number(raw.updatedAt) || 0
    };
  }

  function writePinRecord(rec, uid) {
    if (!rec) lsSet(pinStorageKey(uid), null);
    else lsSet(pinStorageKey(uid), JSON.stringify(rec));
  }

  function hasPin(uid) {
    return !!readPinRecord(uid);
  }

  // --- Cryptographie locale (PBKDF2-SHA256 + sel aléatoire + comparaison temps constant) ---
  function getSubtle() {
    try {
      const c = (typeof crypto !== "undefined" && crypto) || (typeof window !== "undefined" && window.crypto);
      return c && c.subtle ? c : null;
    } catch (_) { return null; }
  }

  function bytesToB64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function b64ToBytes(b64) {
    const bin = atob(String(b64 || ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function constantTimeEqual(a, b) {
    const sa = String(a || "");
    const sb = String(b || "");
    if (sa.length !== sb.length) return false;
    let diff = 0;
    for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    return diff === 0;
  }

  async function derivePinHash(pin, saltB64, iters) {
    const c = getSubtle();
    if (!c) throw new Error("NO_WEB_CRYPTO");
    const enc = new TextEncoder();
    const keyMat = await c.subtle.importKey("raw", enc.encode(String(pin)), "PBKDF2", false, ["deriveBits"]);
    const salt = b64ToBytes(saltB64);
    const bits = await c.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: iters || PBKDF2_ITERATIONS, hash: "SHA-256" },
      keyMat,
      256
    );
    return bytesToB64(new Uint8Array(bits));
  }

  async function setPin(pin, uid) {
    if (!/^\d{4}$/.test(String(pin || ""))) return { ok: false, reason: "format" };
    const c = getSubtle();
    if (!c) return { ok: false, reason: "no_crypto" };
    const saltBytes = new Uint8Array(16);
    c.getRandomValues(saltBytes);
    const salt = bytesToB64(saltBytes);
    const hash = await derivePinHash(pin, salt, PBKDF2_ITERATIONS);
    writePinRecord({ hash, salt, iters: PBKDF2_ITERATIONS, attempts: 0, lockUntil: 0, updatedAt: Date.now() }, uid);
    return { ok: true };
  }

  function cooldownRemainingSec(uid) {
    const rec = readPinRecord(uid);
    if (!rec || !rec.lockUntil) return 0;
    const rem = Math.ceil((rec.lockUntil - Date.now()) / 1000);
    return rem > 0 ? rem : 0;
  }

  async function verifyPin(pin, uid) {
    const rec = readPinRecord(uid);
    if (!rec) return { ok: false, reason: "no_pin" };
    const wait = cooldownRemainingSec(uid);
    if (wait > 0) return { ok: false, reason: "cooldown", waitSec: wait };
    if (!/^\d{4}$/.test(String(pin || ""))) return { ok: false, reason: "format" };
    let candidate = "";
    try {
      candidate = await derivePinHash(pin, rec.salt, rec.iters);
    } catch (_) {
      return { ok: false, reason: "no_crypto" };
    }
    if (constantTimeEqual(candidate, rec.hash)) {
      rec.attempts = 0;
      rec.lockUntil = 0;
      writePinRecord(rec, uid);
      return { ok: true };
    }
    const nextAttempts = (rec.attempts || 0) + 1;
    let lockUntil = 0;
    if (nextAttempts >= 10) lockUntil = Date.now() + 5 * 60 * 1000;
    else if (nextAttempts >= 8) lockUntil = Date.now() + 2 * 60 * 1000;
    else if (nextAttempts >= 5) lockUntil = Date.now() + 30 * 1000;
    rec.attempts = nextAttempts;
    rec.lockUntil = lockUntil;
    writePinRecord(rec, uid);
    const waitSec = lockUntil ? Math.ceil((lockUntil - Date.now()) / 1000) : 0;
    const attemptsLeft = nextAttempts < 5 ? 5 - nextAttempts : 0;
    return { ok: false, reason: waitSec ? "cooldown" : "wrong", waitSec, attemptsLeft };
  }

  function clearPin(uid) {
    writePinRecord(null, uid);
    lsSet(keyBase() + LOCK_STATE_SUFFIX, null);
    locked = false;
    pinBuffer = "";
    pinError = "";
    renderLockOverlay();
  }

  // --- Règles de verrouillage / confidentialité ---
  function shouldAutoLogoutOnIdle(elapsedMs) {
    if (hasPin()) return false;
    const prefs = getPrefs();
    if (prefs.idleModeNoPin !== "logout15") return false;
    return Number(elapsedMs) >= 15 * 60 * 1000;
  }

  function shouldLockWithPinOnIdle(elapsedMs) {
    if (!hasPin()) return false;
    const prefs = getPrefs();
    if (prefs.pinTimeoutMin < 0) return false;
    if (prefs.pinTimeoutMin === 0) return false;
    return Number(elapsedMs) >= prefs.pinTimeoutMin * 60 * 1000;
  }

  function shouldHideNotifDetails() {
    return !!getPrefs().hideNotifDetails;
  }

  function shouldHideAmountsByDefault() {
    return !!getPrefs().hideAmountsByDefault;
  }

  // --- Modale de confirmation par PIN pour actions sensibles ---
  function confirmSensitiveAction(reasonLabel) {
    if (!hasPin() || !getPrefs().requirePinSensitive) return Promise.resolve(true);
    const c = tr();
    return new Promise((resolve) => {
      if (sensModalEl) { sensModalEl.remove(); sensModalEl = null; }
      const modal = document.createElement("div");
      modal.id = "ftSecSensModal";
      modal.className = "ft-sens-modal";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.innerHTML = '<div class="ft-sens-card">' +
        '<h3>' + escHtml(c.sensModalTitle) + '</h3>' +
        '<p>' + escHtml(reasonLabel || c.sensModalDefaultSub) + '</p>' +
        '<input id="ftSensPinInput" class="ft-sec-pin-input" type="password" inputmode="numeric" maxlength="4" pattern="\\d{4}" autocomplete="off" data-ro-ok="1" aria-label="PIN">' +
        '<div class="ft-sec-error" id="ftSensPinErr" role="alert"></div>' +
        '<div class="ft-sec-actions">' +
          '<button type="button" class="btn" id="ftSensOk">' + escHtml(c.btnValidate) + '</button>' +
          '<button type="button" class="btn alt" id="ftSensCancel">' + escHtml(c.btnCancel) + '</button>' +
        '</div>' +
      '</div>';
      document.body.appendChild(modal);
      sensModalEl = modal;

      const inp = modal.querySelector("#ftSensPinInput");
      const errEl = modal.querySelector("#ftSensPinErr");
      const okBtn = modal.querySelector("#ftSensOk");
      const cancelBtn = modal.querySelector("#ftSensCancel");

      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        document.removeEventListener("keydown", onKey);
        if (modal.parentNode) modal.parentNode.removeChild(modal);
        if (sensModalEl === modal) sensModalEl = null;
        resolve(val);
      };

      const check = async () => {
        const v = String((inp && inp.value) || "").trim();
        if (!/^\d{4}$/.test(v)) {
          if (errEl) errEl.textContent = c.errPinFormat;
          return;
        }
        if (okBtn) okBtn.disabled = true;
        const res = await verifyPin(v);
        if (okBtn) okBtn.disabled = false;
        if (res.ok) {
          finish(true);
          return;
        }
        if (inp) inp.value = "";
        if (errEl) {
          if (res.reason === "cooldown") errEl.textContent = c.errCooldown(res.waitSec || 30);
          else if (res.attemptsLeft > 0) errEl.textContent = c.errAttemptsLeft(res.attemptsLeft);
          else errEl.textContent = c.errPinWrong;
        }
      };

      const onKey = (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); finish(false); }
        else if (ev.key === "Enter") { ev.preventDefault(); check(); }
      };

      document.addEventListener("keydown", onKey);
      okBtn.addEventListener("click", check);
      cancelBtn.addEventListener("click", () => finish(false));
      modal.addEventListener("click", (ev) => { if (ev.target === modal) finish(false); });
      setTimeout(() => { try { inp && inp.focus(); } catch (_) {} }, 30);
    });
  }

  // --- Contrôle de l'écran de verrouillage ---
  function setAppInert(isInert) {
    try {
      const app = document.getElementById("app") || document.querySelector(".wrap");
      if (app) {
        if (isInert) { app.setAttribute("aria-hidden", "true"); app.inert = true; }
        else { app.removeAttribute("aria-hidden"); app.inert = false; }
      }
    } catch (_) {}
  }

  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    overlayEl = document.createElement("div");
    overlayEl.id = "ftPinLockOverlay";
    overlayEl.className = "ft-lock-overlay";
    overlayEl.setAttribute("role", "dialog");
    overlayEl.setAttribute("aria-modal", "true");
    overlayEl.setAttribute("aria-label", tr().lockTitle);
    overlayEl.hidden = true;
    overlayEl.addEventListener("click", (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest("[data-ft-lock]") : null;
      if (!btn) return;
      const act = btn.getAttribute("data-ft-lock");
      if (act === "digit") handleDigit(btn.getAttribute("data-d") || "");
      else if (act === "back") { pinBuffer = pinBuffer.slice(0, -1); pinError = ""; updateLockDisplay(); }
      else if (act === "clear") { pinBuffer = ""; pinError = ""; updateLockDisplay(); }
      else if (act === "forgot") handleForgotPin();
    });
    if (document.body) document.body.appendChild(overlayEl);
    return overlayEl;
  }

  function startCooldownTick() {
    if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
    if (!locked) return;
    const rem = cooldownRemainingSec();
    if (rem <= 0) return;
    cooldownTimer = setInterval(() => {
      const left = cooldownRemainingSec();
      if (left <= 0) {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
        pinError = "";
        updateLockDisplay();
      } else {
        pinError = tr().errCooldown(left);
        updateLockDisplay();
      }
    }, 1000);
  }

  function updateLockDisplay() {
    if (!overlayEl || overlayEl.hidden) return;
    const wait = cooldownRemainingSec();
    const hasErr = !!pinError;
    overlayEl.querySelectorAll(".ft-lock-dot").forEach((dot, idx) => {
      dot.classList.toggle("on", idx < pinBuffer.length);
      dot.classList.toggle("err", hasErr && idx < 4 && pinBuffer.length === 0 && wait === 0);
    });
    const errEl = overlayEl.querySelector(".ft-lock-err");
    if (errEl) errEl.textContent = pinError || "";
    overlayEl.querySelectorAll("[data-ft-lock='digit']").forEach((b) => {
      b.disabled = wait > 0;
    });
  }

  function renderLockOverlay() {
    const el = ensureOverlay();
    if (!locked || !isSignedIn() || !hasPin()) {
      el.hidden = true;
      setAppInert(false);
      if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
      return;
    }
    const c = tr();
    el.setAttribute("aria-label", c.lockTitle);
    const keys = [
      ["1", ""], ["2", ""], ["3", ""],
      ["4", ""], ["5", ""], ["6", ""],
      ["7", ""], ["8", ""], ["9", ""],
      ["clear", c.lockClear], ["0", ""], ["back", c.lockBack]
    ];
    const padHtml = keys.map(([k, lab]) => {
      if (k === "clear") return '<button type="button" class="ft-lock-key fn" data-ft-lock="clear">' + escHtml(lab) + '</button>';
      if (k === "back") return '<button type="button" class="ft-lock-key fn" data-ft-lock="back" aria-label="Effacer un chiffre">' + escHtml(lab) + '</button>';
      return '<button type="button" class="ft-lock-key" data-ft-lock="digit" data-d="' + k + '">' + k + '</button>';
    }).join("");
    el.innerHTML = '<div class="ft-lock-card">' +
      '<div class="ft-lock-logo" aria-hidden="true">FT</div>' +
      '<h2 class="ft-lock-title">' + escHtml(c.lockTitle) + '</h2>' +
      '<p class="ft-lock-sub">' + escHtml(c.lockSub) + '</p>' +
      '<div class="ft-lock-dots" aria-hidden="true">' +
        '<span class="ft-lock-dot"></span><span class="ft-lock-dot"></span><span class="ft-lock-dot"></span><span class="ft-lock-dot"></span>' +
      '</div>' +
      '<div class="ft-lock-err" role="alert"></div>' +
      '<div class="ft-lock-pad">' + padHtml + '</div>' +
      '<div class="ft-lock-footer">' +
        '<button type="button" class="ft-lock-link" data-ft-lock="forgot">' + escHtml(c.lockForgot) + '</button>' +
      '</div>' +
      '<div class="ft-lock-note">' + escHtml(c.lockBgInfo) + '</div>' +
    '</div>';
    el.hidden = false;
    setAppInert(true);
    const wait = cooldownRemainingSec();
    if (wait > 0) {
      pinError = c.errCooldown(wait);
      startCooldownTick();
    }
    updateLockDisplay();
  }

  async function handleDigit(d) {
    if (!/^\d$/.test(d)) return;
    if (cooldownRemainingSec() > 0) return;
    if (pinBuffer.length >= 4) return;
    pinBuffer += d;
    pinError = "";
    updateLockDisplay();
    if (pinBuffer.length === 4) {
      const attempt = pinBuffer;
      const res = await verifyPin(attempt);
      if (res.ok) {
        unlock();
        return;
      }
      pinBuffer = "";
      if (res.reason === "cooldown") {
        pinError = tr().errCooldown(res.waitSec || 30);
        startCooldownTick();
      } else if (res.attemptsLeft > 0) {
        pinError = tr().errAttemptsLeft(res.attemptsLeft);
      } else {
        pinError = tr().errPinWrong;
      }
      updateLockDisplay();
    }
  }

  async function handleForgotPin() {
    const c = tr();
    let ok = false;
    try {
      if (typeof ftModalConfirm === "function") {
        ok = await ftModalConfirm({
          title: c.lockForgot,
          message: c.lockForgotConfirm,
          okLabel: getLang() === "en" ? "Sign out" : "Se déconnecter",
          cancelLabel: c.btnCancel,
          danger: true
        });
      } else {
        ok = confirm(c.lockForgotConfirm);
      }
    } catch (_) { ok = false; }
    if (!ok) return;
    clearPin();
    try {
      if (typeof sbClient !== "undefined" && sbClient && sbClient.auth) {
        await sbClient.auth.signOut({ scope: "local" });
      }
    } catch (_) {}
    try {
      if (typeof fintrackClearLocalAuthToken === "function") fintrackClearLocalAuthToken();
      if (typeof fintrackFinishLocalLogout === "function") fintrackFinishLocalLogout();
    } catch (_) {}
  }

  function lock() {
    if (!isSignedIn() || !hasPin()) return false;
    locked = true;
    pinBuffer = "";
    pinError = "";
    lsSet(keyBase() + LOCK_STATE_SUFFIX, "1");
    renderLockOverlay();
    return true;
  }

  function unlock() {
    locked = false;
    pinBuffer = "";
    pinError = "";
    lsSet(keyBase() + LOCK_STATE_SUFFIX, null);
    try {
      if (typeof fintrackMarkActivity === "function") fintrackMarkActivity();
    } catch (_) {}
    renderLockOverlay();
  }

  function isLocked() {
    return !!locked;
  }

  function onLogout() {
    locked = false;
    pinBuffer = "";
    pinError = "";
    formMode = null;
    formError = "";
    if (sensModalEl) { sensModalEl.remove(); sensModalEl = null; }
    lsSet(keyBase() + LOCK_STATE_SUFFIX, null);
    if (overlayEl) overlayEl.hidden = true;
    setAppInert(false);
    if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
  }

  function onSessionRestored(elapsedMs) {
    if (!hasPin()) return;
    const wasLocked = lsGet(keyBase() + LOCK_STATE_SUFFIX) === "1";
    if (wasLocked || shouldLockWithPinOnIdle(elapsedMs)) {
      lock();
    }
  }

  // --- Actions Compte : mot de passe & sessions ---
  async function submitPasswordChange() {
    if (passBusy) return;
    const c = tr();
    if (typeof sbClient === "undefined" || !sbClient || !isSignedIn()) {
      notifyToast(c.passSignedOutErr);
      return;
    }
    if (navigator.onLine === false) {
      notifyToast(c.passOfflineErr);
      return;
    }
    const p1 = document.getElementById("ftSecPass1");
    const p2 = document.getElementById("ftSecPass2");
    const a = p1 ? String(p1.value || "") : "";
    const b = p2 ? String(p2.value || "") : "";
    if (a.length < 6) { notifyToast(c.passShortErr); return; }
    if (a !== b) { notifyToast(c.passMismatchErr); return; }

    passBusy = true;
    try {
      const { error } = await sbClient.auth.updateUser({ password: a });
      if (error) throw error;
      if (p1) p1.value = "";
      if (p2) p2.value = "";
      notifyToast(c.passOkToast);
    } catch (err) {
      const m = String((err && err.message) || "");
      if (/different from the old|same_password/i.test(m)) notifyToast(c.passSameErr);
      else if (/reauth|recent/i.test(m)) notifyToast(c.passReauthErr);
      else notifyToast(typeof frErr === "function" ? frErr(m, c.passGenericErr) : c.passGenericErr);
    } finally {
      passBusy = false;
    }
  }

  async function handleLogoutOthers() {
    if (sessBusy) return;
    const c = tr();
    if (typeof sbClient === "undefined" || !sbClient || !isSignedIn()) {
      notifyToast(c.passSignedOutErr);
      return;
    }
    if (navigator.onLine === false) {
      notifyToast(c.passOfflineErr);
      return;
    }
    let ok = false;
    try {
      if (typeof ftModalConfirm === "function") {
        ok = await ftModalConfirm({
          title: c.sessLogoutOthers,
          message: c.sessLogoutOthersConfirm,
          okLabel: c.sessLogoutOthers,
          cancelLabel: c.btnCancel,
          danger: true
        });
      } else {
        ok = confirm(c.sessLogoutOthersConfirm);
      }
    } catch (_) { ok = false; }
    if (!ok) return;
    sessBusy = true;
    try {
      const { error } = await sbClient.auth.signOut({ scope: "others" });
      if (error) throw error;
      notifyToast(c.sessLogoutOthersOk);
    } catch (_) {
      notifyToast(c.sessLogoutOthersErr);
    } finally {
      sessBusy = false;
    }
  }

  async function handleLogoutThis() {
    const c = tr();
    let ok = false;
    try {
      if (typeof ftModalConfirm === "function") {
        ok = await ftModalConfirm({
          title: c.sessLogoutThis,
          message: c.sessLogoutThisConfirm,
          okLabel: getLang() === "en" ? "Sign out" : "Se déconnecter",
          cancelLabel: c.btnCancel,
          danger: true
        });
      } else {
        ok = confirm(c.sessLogoutThisConfirm);
      }
    } catch (_) { ok = false; }
    if (!ok) return;
    onLogout();
    try {
      if (typeof sbClient !== "undefined" && sbClient && sbClient.auth) {
        await sbClient.auth.signOut();
      }
    } catch (_) {}
    try {
      if (typeof fintrackClearLocalAuthToken === "function") fintrackClearLocalAuthToken();
      if (typeof fintrackFinishLocalLogout === "function") fintrackFinishLocalLogout();
    } catch (_) {}
  }

  // --- Interface Réglages → Sécurité et confidentialité ---
  function renderSettings() {
    const c = tr();
    const prefs = getPrefs();
    const pinOn = hasPin();
    const cryptoOk = !!getSubtle();
    const signed = isSignedIn();
    const dis = signed ? "" : " disabled";
    const email = currentUserEmail();

    const timeoutOpts = ALLOWED_TIMEOUTS.map((m) => {
      const sel = prefs.pinTimeoutMin === m ? " selected" : "";
      return '<option value="' + m + '"' + sel + '>' + escHtml(c.timeouts[String(m)]) + '</option>';
    }).join("");

    let formHtml = "";
    if (formMode === "setup" || formMode === "change" || formMode === "disable") {
      formHtml = '<div class="ft-sec-pin-form" data-ft-sec-form="' + formMode + '">' +
        (formMode === "change" || formMode === "disable"
          ? '<label for="ftSecCurrentPin">' + escHtml(c.labelCurrentPin) + '</label>' +
            '<input id="ftSecCurrentPin" class="ft-sec-pin-input" type="password" inputmode="numeric" maxlength="4" pattern="\\d{4}" autocomplete="off" data-ro-ok="1">'
          : "") +
        (formMode === "setup" || formMode === "change"
          ? '<label for="ftSecNewPin">' + escHtml(c.labelNewPin) + '</label>' +
            '<input id="ftSecNewPin" class="ft-sec-pin-input" type="password" inputmode="numeric" maxlength="4" pattern="\\d{4}" autocomplete="off" data-ro-ok="1">' +
            '<label for="ftSecConfirmPin">' + escHtml(c.labelConfirmPin) + '</label>' +
            '<input id="ftSecConfirmPin" class="ft-sec-pin-input" type="password" inputmode="numeric" maxlength="4" pattern="\\d{4}" autocomplete="off" data-ro-ok="1">'
          : "") +
        '<div class="ft-sec-error" role="alert">' + escHtml(formError) + '</div>' +
        '<div class="ft-sec-actions">' +
          '<button type="button" class="btn" data-a="secpinsave"' + (formBusy ? " disabled" : "") + '>' + escHtml(c.btnConfirm) + '</button>' +
          '<button type="button" class="btn alt" data-a="secpincancel">' + escHtml(c.btnCancel) + '</button>' +
        '</div>' +
      '</div>';
    }

    const pinButtons = pinOn
      ? '<div class="ft-sec-actions">' +
          '<button type="button" class="btn" data-a="seclocknow">' + escHtml(c.btnLockNow) + '</button>' +
          '<button type="button" class="btn alt" data-a="secpinform" data-v="change">' + escHtml(c.btnChange) + '</button>' +
          '<button type="button" class="btn alt" data-a="secpinform" data-v="disable">' + escHtml(c.btnDisable) + '</button>' +
        '</div>'
      : '<div class="ft-sec-actions">' +
          '<button type="button" class="btn" data-a="secpinform" data-v="setup">' + escHtml(c.btnSetup) + '</button>' +
        '</div>';

    const pinOptionsHtml = pinOn
      ? '<div class="blk">' +
          '<label for="ftSecTimeout"><b>' + escHtml(c.timeoutLabel) + '</b></label>' +
          '<select id="ftSecTimeout" class="ft-sec-select" data-ft-sec-timeout="1" data-ro-ok="1">' + timeoutOpts + '</select>' +
          '<div class="row" style="margin-top:14px"><b>' + escHtml(c.lockBgTitle) + '</b><span>' + escHtml(prefs.lockOnBackground ? c.on : c.off) + '</span></div>' +
          '<div class="chips" style="margin-top:8px">' +
            '<button type="button" data-a="seclockbg" data-v="1" class="' + (prefs.lockOnBackground ? "on" : "") + '">' + escHtml(c.on) + '</button>' +
            '<button type="button" data-a="seclockbg" data-v="0" class="' + (!prefs.lockOnBackground ? "on" : "") + '">' + escHtml(c.off) + '</button>' +
          '</div>' +
          '<div class="note">' + escHtml(c.lockBgDesc) + '</div>' +
        '</div>' +
        '<div class="blk">' +
          '<div class="row" style="margin-top:0"><b>' + escHtml(c.sensPinTitle) + '</b><span>' + escHtml(prefs.requirePinSensitive ? c.on : c.off) + '</span></div>' +
          '<div class="chips" style="margin-top:8px">' +
            '<button type="button" data-a="secsenspin" data-v="1" class="' + (prefs.requirePinSensitive ? "on" : "") + '">' + escHtml(c.on) + '</button>' +
            '<button type="button" data-a="secsenspin" data-v="0" class="' + (!prefs.requirePinSensitive ? "on" : "") + '">' + escHtml(c.off) + '</button>' +
          '</div>' +
          '<div class="note">' + escHtml(c.sensPinDesc) + '</div>' +
        '</div>'
      : '<div class="blk">' +
          '<b>' + escHtml(c.noPinTitle) + '</b>' +
          '<div class="chips" style="margin-top:8px">' +
            '<button type="button" data-a="secidle" data-v="stay" class="' + (prefs.idleModeNoPin === "stay" ? "on" : "") + '">' + escHtml(c.noPinStay) + '</button>' +
            '<button type="button" data-a="secidle" data-v="logout15" class="' + (prefs.idleModeNoPin === "logout15" ? "on" : "") + '">' + escHtml(c.noPinLogout) + '</button>' +
          '</div>' +
          '<div class="note">' + escHtml(c.noPinDesc) + '</div>' +
        '</div>';

    return '<div class="ft-sec-card">' +
      '<div class="sec">' +
        '<h2>' + escHtml(c.passSectionTitle) + '</h2>' +
        (signed ? "" : '<div class="note">' + escHtml(c.passSignedOutErr) + '</div>') +
        '<label for="ftSecPass1">' + escHtml(c.passLabelNew) + '</label>' +
        '<input id="ftSecPass1" data-ro-ok="1" type="password" autocomplete="new-password" minlength="6"' + dis + '>' +
        '<label for="ftSecPass2">' + escHtml(c.passLabelConfirm) + '</label>' +
        '<input id="ftSecPass2" data-ro-ok="1" type="password" autocomplete="new-password" minlength="6"' + dis + '>' +
        '<div class="note">' + escHtml(c.passNote) + '</div>' +
        '<button type="button" class="btn alt" data-a="secpasssave"' + dis + '>' + escHtml(c.passBtn) + '</button>' +
      '</div>' +
      '<div class="sec">' +
        '<h2>' + escHtml(c.pinSectionTitle) + '</h2>' +
        '<div class="blk">' +
          '<div class="row" style="margin-top:0"><b>' + escHtml(c.pinTitle) + '</b><span class="ft-sec-badge ' + (pinOn ? "ok" : "warn") + '">' + escHtml(pinOn ? c.pinActive : c.pinInactive) + '</span></div>' +
          '<div class="note">' + escHtml(pinOn ? c.pinDescOn : c.pinDescOff) + '</div>' +
          (!cryptoOk ? '<div class="ft-sec-warn-box">' + escHtml(c.errNoCrypto) + '</div>' : "") +
          (formHtml || pinButtons) +
        '</div>' +
        pinOptionsHtml +
        '<div class="ft-sec-warn-box">' + escHtml(c.bgHonestNote) + '</div>' +
      '</div>' +
      '<div class="sec">' +
        '<h2>' + escHtml(c.privacySectionTitle) + '</h2>' +
        '<div class="blk">' +
          '<div class="row" style="margin-top:0"><b>' + escHtml(c.hideNotifTitle) + '</b><span>' + escHtml(prefs.hideNotifDetails ? c.on : c.off) + '</span></div>' +
          '<div class="chips" style="margin-top:8px">' +
            '<button type="button" data-a="sechidenotif" data-v="1" class="' + (prefs.hideNotifDetails ? "on" : "") + '">' + escHtml(c.on) + '</button>' +
            '<button type="button" data-a="sechidenotif" data-v="0" class="' + (!prefs.hideNotifDetails ? "on" : "") + '">' + escHtml(c.off) + '</button>' +
          '</div>' +
          '<div class="note">' + escHtml(c.hideNotifDesc) + '</div>' +
        '</div>' +
        '<div class="blk">' +
          '<div class="row" style="margin-top:0"><b>' + escHtml(c.hideAmtDefTitle) + '</b><span>' + escHtml(prefs.hideAmountsByDefault ? c.on : c.off) + '</span></div>' +
          '<div class="chips" style="margin-top:8px">' +
            '<button type="button" data-a="sechideamtdef" data-v="1" class="' + (prefs.hideAmountsByDefault ? "on" : "") + '">' + escHtml(c.on) + '</button>' +
            '<button type="button" data-a="sechideamtdef" data-v="0" class="' + (!prefs.hideAmountsByDefault ? "on" : "") + '">' + escHtml(c.off) + '</button>' +
          '</div>' +
          '<div class="note">' + escHtml(c.hideAmtDefDesc) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="sec">' +
        '<h2>' + escHtml(c.sessSectionTitle) + '</h2>' +
        '<div class="note" style="margin-top:0">' + escHtml(c.sessAccountLabel) + '</div>' +
        '<div class="ft-sec-session-email">' + escHtml(email || c.sessNoAccount) + '</div>' +
        '<div class="note">' + escHtml(c.sessNote) + '</div>' +
        '<div class="ft-sec-actions">' +
          '<button type="button" class="btn alt" data-a="seclogoutothers"' + dis + '>' + escHtml(c.sessLogoutOthers) + '</button>' +
          '<button type="button" class="btn alt ft-sec-danger" data-a="seclogoutthis"' + dis + '>' + escHtml(c.sessLogoutThis) + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function openForm(mode) {
    if (!isSignedIn()) { notifyToast(tr().signedOutNoUserToast); return; }
    formMode = mode;
    formError = "";
    formBusy = false;
    rerender();
  }

  function cancelForm() {
    formMode = null;
    formError = "";
    formBusy = false;
    rerender();
  }

  async function submitForm() {
    if (formBusy) return;
    const c = tr();
    const curEl = document.getElementById("ftSecCurrentPin");
    const newEl = document.getElementById("ftSecNewPin");
    const cfmEl = document.getElementById("ftSecConfirmPin");
    const curVal = curEl ? String(curEl.value || "").trim() : "";
    const newVal = newEl ? String(newEl.value || "").trim() : "";
    const cfmVal = cfmEl ? String(cfmEl.value || "").trim() : "";

    formBusy = true;
    formError = "";

    try {
      if (formMode === "setup") {
        if (!/^\d{4}$/.test(newVal)) { formError = c.errPinFormat; return; }
        if (newVal !== cfmVal) { formError = c.errPinMismatch; return; }
        const res = await setPin(newVal);
        if (!res.ok) { formError = res.reason === "no_crypto" ? c.errNoCrypto : c.errPinFormat; return; }
        formMode = null;
        notifyToast(c.pinEnabledToast);
      } else if (formMode === "change") {
        const chk = await verifyPin(curVal);
        if (!chk.ok) {
          formError = chk.reason === "cooldown" ? c.errCooldown(chk.waitSec || 30) : c.errCurrentWrong;
          return;
        }
        if (!/^\d{4}$/.test(newVal)) { formError = c.errPinFormat; return; }
        if (newVal !== cfmVal) { formError = c.errPinMismatch; return; }
        const res = await setPin(newVal);
        if (!res.ok) { formError = res.reason === "no_crypto" ? c.errNoCrypto : c.errPinFormat; return; }
        formMode = null;
        notifyToast(c.pinChangedToast);
      } else if (formMode === "disable") {
        const chk = await verifyPin(curVal);
        if (!chk.ok) {
          formError = chk.reason === "cooldown" ? c.errCooldown(chk.waitSec || 30) : c.errCurrentWrong;
          return;
        }
        clearPin();
        formMode = null;
        notifyToast(c.pinDisabledToast);
      }
    } finally {
      formBusy = false;
      rerender();
    }
  }

  function handleAction(a, v) {
    const c = tr();
    if (a === "secpinform") { openForm(v); return true; }
    if (a === "secpincancel") { cancelForm(); return true; }
    if (a === "secpinsave") { submitForm(); return true; }
    if (a === "secpasssave") { submitPasswordChange(); return true; }
    if (a === "seclogoutothers") { handleLogoutOthers(); return true; }
    if (a === "seclogoutthis") { handleLogoutThis(); return true; }
    if (a === "seclocknow") { lock(); return true; }
    if (a === "seclockbg") { savePrefs({ lockOnBackground: v === "1" }); notifyToast(c.savedToast); rerender(); return true; }
    if (a === "secsenspin") { savePrefs({ requirePinSensitive: v === "1" }); notifyToast(c.savedToast); rerender(); return true; }
    if (a === "secidle") { savePrefs({ idleModeNoPin: v === "logout15" ? "logout15" : "stay" }); notifyToast(c.savedToast); rerender(); return true; }
    if (a === "sechideamtdef") {
      const nextVal = v === "1";
      savePrefs({ hideAmountsByDefault: nextVal });
      try {
        if (typeof hideHomeAmounts !== "undefined") hideHomeAmounts = nextVal;
        lsSet(keyBase() + "_hide_amounts_v1", nextVal ? "1" : "0");
      } catch (_) {}
      notifyToast(c.savedToast);
      rerender();
      return true;
    }
    if (a === "sechidenotif") {
      const nextVal = v === "1";
      savePrefs({ hideNotifDetails: nextVal });
      try {
        if (window.FinTrackNotifs && typeof window.FinTrackNotifs.syncPushPrivacy === "function") {
          window.FinTrackNotifs.syncPushPrivacy(nextVal);
        }
      } catch (_) {}
      notifyToast(c.savedToast);
      rerender();
      return true;
    }
    return false;
  }

  function init() {
    if (initialized) return;
    initialized = true;

    document.addEventListener("change", (ev) => {
      const sel = ev.target && ev.target.closest ? ev.target.closest("[data-ft-sec-timeout]") : null;
      if (!sel) return;
      savePrefs({ pinTimeoutMin: Number(sel.value) });
      notifyToast(tr().savedToast);
      rerender();
    });

    document.addEventListener("keydown", (ev) => {
      if (!locked) return;
      if (/^\d$/.test(ev.key)) { ev.preventDefault(); handleDigit(ev.key); }
      else if (ev.key === "Backspace") { ev.preventDefault(); pinBuffer = pinBuffer.slice(0, -1); pinError = ""; updateLockDisplay(); }
      else if (ev.key === "Escape") { ev.preventDefault(); pinBuffer = ""; pinError = ""; updateLockDisplay(); }
    });

    const lockIfBackgroundEnabled = () => {
      backgroundedAt = Date.now();
      const prefs = getPrefs();
      if (isSignedIn() && hasPin() && (prefs.lockOnBackground || prefs.pinTimeoutMin === 0)) {
        lock();
      }
    };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        lockIfBackgroundEnabled();
      } else {
        if (isSignedIn() && hasPin() && backgroundedAt > 0) {
          const awayMs = Date.now() - backgroundedAt;
          if (shouldLockWithPinOnIdle(awayMs)) lock();
        }
        backgroundedAt = 0;
      }
    });
    window.addEventListener("pagehide", lockIfBackgroundEnabled);
  }

  window.FinTrackSecurity = {
    version: "2.0.0",
    ALLOWED_TIMEOUTS,
    getPrefs,
    savePrefs,
    hasPin,
    setPin,
    verifyPin,
    clearPin,
    isLocked,
    lock,
    unlock,
    onLogout,
    onSessionRestored,
    shouldAutoLogoutOnIdle,
    shouldLockWithPinOnIdle,
    shouldHideNotifDetails,
    shouldHideAmountsByDefault,
    confirmSensitiveAction,
    renderSettings,
    handleAction
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
