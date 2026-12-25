/* FinTrack Pro — Sélecteur d'indicatif téléphonique avec drapeau et pays automatique
   Zéro dépendance externe. Détecte automatiquement le pays depuis :
   1) l'indicatif saisi/collé (+237, +225, +33…),
   2) le code ISO ou le nom du pays existant,
   3) le fuseau horaire / langue de l'appareil. */
(function () {
  "use strict";

  const COUNTRIES = [
    { iso: "CM", name: "Cameroun", dial: "+237", flag: "🇨🇲", tz: ["Africa/Douala"] },
    { iso: "CI", name: "Côte d’Ivoire", dial: "+225", flag: "🇨🇮", tz: ["Africa/Abidjan"] },
    { iso: "SN", name: "Sénégal", dial: "+221", flag: "🇸🇳", tz: ["Africa/Dakar"] },
    { iso: "GA", name: "Gabon", dial: "+241", flag: "🇬🇦", tz: ["Africa/Libreville"] },
    { iso: "CG", name: "Congo", dial: "+242", flag: "🇨🇬", tz: ["Africa/Brazzaville"] },
    { iso: "CD", name: "RD Congo", dial: "+243", flag: "🇨🇩", tz: ["Africa/Kinshasa", "Africa/Lubumbashi"] },
    { iso: "BJ", name: "Bénin", dial: "+229", flag: "🇧🇯", tz: ["Africa/Porto-Novo"] },
    { iso: "TG", name: "Togo", dial: "+228", flag: "🇹🇬", tz: ["Africa/Lome"] },
    { iso: "BF", name: "Burkina Faso", dial: "+226", flag: "🇧🇫", tz: ["Africa/Ouagadougou"] },
    { iso: "ML", name: "Mali", dial: "+223", flag: "🇲🇱", tz: ["Africa/Bamako"] },
    { iso: "NE", name: "Niger", dial: "+227", flag: "🇳🇪", tz: ["Africa/Niamey"] },
    { iso: "GN", name: "Guinée", dial: "+224", flag: "🇬🇳", tz: ["Africa/Conakry"] },
    { iso: "TD", name: "Tchad", dial: "+235", flag: "🇹🇩", tz: ["Africa/Ndjamena"] },
    { iso: "CF", name: "Centrafrique", dial: "+236", flag: "🇨🇫", tz: ["Africa/Bangui"] },
    { iso: "GQ", name: "Guinée équatoriale", dial: "+240", flag: "🇬🇶", tz: ["Africa/Malabo"] },
    { iso: "RW", name: "Rwanda", dial: "+250", flag: "🇷🇼", tz: ["Africa/Kigali"] },
    { iso: "BI", name: "Burundi", dial: "+257", flag: "🇧🇮", tz: ["Africa/Bujumbura"] },
    { iso: "MG", name: "Madagascar", dial: "+261", flag: "🇲🇬", tz: ["Indian/Antananarivo"] },
    { iso: "NG", name: "Nigeria", dial: "+234", flag: "🇳🇬", tz: ["Africa/Lagos"] },
    { iso: "GH", name: "Ghana", dial: "+233", flag: "🇬🇭", tz: ["Africa/Accra"] },
    { iso: "KE", name: "Kenya", dial: "+254", flag: "🇰🇪", tz: ["Africa/Nairobi"] },
    { iso: "ZA", name: "Afrique du Sud", dial: "+27", flag: "🇿🇦", tz: ["Africa/Johannesburg"] },
    { iso: "MA", name: "Maroc", dial: "+212", flag: "🇲🇦", tz: ["Africa/Casablanca"] },
    { iso: "DZ", name: "Algérie", dial: "+213", flag: "🇩🇿", tz: ["Africa/Algiers"] },
    { iso: "TN", name: "Tunisie", dial: "+216", flag: "🇹🇳", tz: ["Africa/Tunis"] },
    { iso: "EG", name: "Égypte", dial: "+20", flag: "🇪🇬", tz: ["Africa/Cairo"] },
    { iso: "FR", name: "France", dial: "+33", flag: "🇫🇷", tz: ["Europe/Paris"] },
    { iso: "BE", name: "Belgique", dial: "+32", flag: "🇧🇪", tz: ["Europe/Brussels"] },
    { iso: "CH", name: "Suisse", dial: "+41", flag: "🇨🇭", tz: ["Europe/Zurich"] },
    { iso: "CA", name: "Canada", dial: "+1", flag: "🇨🇦", tz: ["America/Toronto", "America/Montreal", "America/Vancouver"] },
    { iso: "US", name: "États-Unis", dial: "+1", flag: "🇺🇸", tz: ["America/New_York", "America/Chicago", "America/Los_Angeles"] },
    { iso: "GB", name: "Royaume-Uni", dial: "+44", flag: "🇬🇧", tz: ["Europe/London"] },
    { iso: "DE", name: "Allemagne", dial: "+49", flag: "🇩🇪", tz: ["Europe/Berlin"] },
    { iso: "ES", name: "Espagne", dial: "+34", flag: "🇪🇸", tz: ["Europe/Madrid"] },
    { iso: "IT", name: "Italie", dial: "+39", flag: "🇮🇹", tz: ["Europe/Rome"] },
    { iso: "PT", name: "Portugal", dial: "+351", flag: "🇵🇹", tz: ["Europe/Lisbon"] },
    { iso: "AE", name: "Émirats arabes unis", dial: "+971", flag: "🇦🇪", tz: ["Asia/Dubai"] }
  ];

  // Tri par longueur décroissante d'indicatif pour éviter les faux positifs (+237 avant +23)
  const BY_DIAL_DESC = COUNTRIES.slice().sort((a, b) => b.dial.length - a.dial.length);

  function injectStyles() {
    if (document.getElementById("ft-phone-styles")) return;
    const st = document.createElement("style");
    st.id = "ft-phone-styles";
    st.textContent =
      ".ft-phone-wrap{display:flex;align-items:stretch;gap:6px;width:100%;min-width:0}" +
      ".ft-phone-cc{position:relative;flex:0 0 auto;display:flex;align-items:center}" +
      ".ft-phone-select{appearance:none;-webkit-appearance:none;height:100%;min-height:44px;padding:0 24px 0 10px;border:1.5px solid var(--line,#DDE3F0);border-radius:11px;background:var(--bg,#F3F5FA);color:var(--ink,#0B1F4B);font:700 13.5px/1.2 inherit;cursor:pointer;max-width:118px;white-space:nowrap}" +
      ".ft-phone-select:focus{outline:3px solid #F5B000;outline-offset:1px}" +
      ".ft-phone-caret{position:absolute;right:8px;top:50%;transform:translateY(-50%);pointer-events:none;font-size:10px;color:var(--muted,#5A6785)}" +
      ".ft-phone-wrap input[type=tel]{flex:1 1 auto;min-width:0;margin:0}" +
      ".ft-phone-country-hint{font-size:11.5px;color:var(--muted,#5A6785);margin-top:4px;display:flex;align-items:center;gap:5px}";
    document.head.appendChild(st);
  }

  function findByIso(iso) {
    const k = String(iso || "").trim().toUpperCase();
    return COUNTRIES.find((c) => c.iso === k) || null;
  }

  function findByName(name) {
    const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const k = norm(name);
    if (!k) return null;
    return COUNTRIES.find((c) => norm(c.name) === k || c.iso.toLowerCase() === k) || null;
  }

  function findByPhone(raw) {
    const s = String(raw || "").trim().replace(/\s+/g, "");
    if (!s) return null;
    const normalized = s.startsWith("00") ? "+" + s.slice(2) : s;
    if (normalized.startsWith("+")) {
      for (const c of BY_DIAL_DESC) {
        if (normalized.startsWith(c.dial)) return c;
      }
    }
    return null;
  }

  function detectDeviceCountry() {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
      if (tz) {
        const hit = COUNTRIES.find((c) => c.tz.includes(tz));
        if (hit) return hit;
      }
    } catch (_) {}
    try {
      const loc = (navigator.language || "").split("-")[1];
      if (loc) {
        const hit = findByIso(loc);
        if (hit) return hit;
      }
    } catch (_) {}
    return COUNTRIES[0]; // CM par défaut
  }

  function stripDialPrefix(raw, dial) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const compact = s.replace(/\s+/g, "");
    const normalized = compact.startsWith("00") ? "+" + compact.slice(2) : compact;
    if (dial && normalized.startsWith(dial)) {
      return normalized.slice(dial.length).replace(/^[\s-]+/, "");
    }
    return s;
  }

  function formatFullPhone(raw, country) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const compact = s.replace(/[^\d+]/g, "");
    if (!compact) return "";
    if (compact.startsWith("+")) return compact;
    if (compact.startsWith("00")) return "+" + compact.slice(2);
    const d = (country && country.dial) || "+237";
    return d + compact.replace(/^0+(?=\d{6,})/, "");
  }

  /**
   * Attache un sélecteur drapeau + indicatif à un <input type="tel"> existant.
   * Retourne { getCountry, getFullPhone, setCountryIso, setRawValue, syncCountryLabel }.
   */
  function attach(inputEl, opts) {
    if (!inputEl) return null;
    if (inputEl._ftPhoneApi) return inputEl._ftPhoneApi;
    injectStyles();

    const options = opts || {};
    const existingVal = String(inputEl.value || "").trim();
    let current = findByPhone(existingVal)
      || findByIso(options.defaultIso)
      || findByName(options.defaultCountryName)
      || detectDeviceCountry();

    const wrap = document.createElement("div");
    wrap.className = "ft-phone-wrap";

    const ccWrap = document.createElement("div");
    ccWrap.className = "ft-phone-cc";

    const sel = document.createElement("select");
    sel.className = "ft-phone-select";
    sel.setAttribute("aria-label", options.ariaLabel || "Indicatif pays");
    sel.setAttribute("data-ro-ok", "1");
    if (inputEl.disabled) sel.disabled = true;

    COUNTRIES.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.iso;
      opt.textContent = c.flag + " " + c.dial;
      opt.title = c.name + " (" + c.dial + ")";
      if (c.iso === current.iso) opt.selected = true;
      sel.appendChild(opt);
    });

    const caret = document.createElement("span");
    caret.className = "ft-phone-caret";
    caret.textContent = "▾";

    ccWrap.appendChild(sel);
    ccWrap.appendChild(caret);

    const parent = inputEl.parentNode;
    parent.insertBefore(wrap, inputEl);
    wrap.appendChild(ccWrap);
    wrap.appendChild(inputEl);

    // Affiche le nom du pays détecté discrètement sous le champ si demandé
    let hintEl = null;
    if (options.showCountryHint !== false) {
      hintEl = document.createElement("div");
      hintEl.className = "ft-phone-country-hint";
      if (wrap.nextSibling) parent.insertBefore(hintEl, wrap.nextSibling);
      else parent.appendChild(hintEl);
    }

    function updateHint() {
      if (!hintEl) return;
      hintEl.textContent = current.flag + " " + current.name + " (" + current.dial + ")";
    }

    // Nettoyage de la valeur affichée si déjà en format international
    if (existingVal && existingVal.startsWith("+")) {
      const stripped = stripDialPrefix(existingVal, current.dial);
      if (stripped) inputEl.value = stripped;
    }
    updateHint();

    function notify() {
      updateHint();
      if (typeof options.onCountryChange === "function") {
        options.onCountryChange(current);
      }
    }

    sel.addEventListener("change", () => {
      const hit = findByIso(sel.value);
      if (hit) {
        current = hit;
        notify();
      }
    });

    inputEl.addEventListener("input", () => {
      const hit = findByPhone(inputEl.value);
      if (hit) {
        current = hit;
        sel.value = hit.iso;
        const stripped = stripDialPrefix(inputEl.value, hit.dial);
        if (stripped && stripped !== inputEl.value) {
          inputEl.value = stripped;
        }
        notify();
      }
    });

    const api = {
      getCountry: () => current,
      getFullPhone: () => formatFullPhone(inputEl.value, current),
      setCountryIso: (iso) => {
        const hit = findByIso(iso) || findByName(iso);
        if (hit) {
          current = hit;
          sel.value = hit.iso;
          notify();
        }
      },
      setRawValue: (val) => {
        const hit = findByPhone(val);
        if (hit) {
          current = hit;
          sel.value = hit.iso;
          inputEl.value = stripDialPrefix(val, hit.dial);
          notify();
        } else {
          inputEl.value = String(val || "");
        }
      },
      setDisabled: (dis) => {
        sel.disabled = !!dis;
        inputEl.disabled = !!dis;
      },
    };
    inputEl._ftPhoneApi = api;
    return api;
  }

  window.FinTrackPhone = {
    COUNTRIES,
    attach,
    findByIso,
    findByName,
    findByPhone,
    detectDeviceCountry,
    formatFullPhone,
  };
})();
