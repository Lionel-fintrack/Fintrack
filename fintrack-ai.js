/* FinTrack AI — Module frontend complet et indépendant
   - N'écrit jamais dans S sans validation explicite de l'utilisateur via wOK() + save().
   - Stocke la position et l'activation du bouton flottant hors de S (clés localStorage isolées).
   - Respecte la déconnexion stricte de 15 min et le mode hors ligne.
   - Prend en charge : Chat (Modules 1-3, 5-7), Bilan mensuel IA (Autres activités incluses),
     Saisie intelligente (Module 4), Lecture de justificatifs (Module 9) et Assistant vocal (Module 8). */
(function () {
  "use strict";

  if (window.FinTrackAI) return;

  const DRAG_THRESHOLD_PX = 10;
  const FAB_SIZE = 52;
  const SAFE_MARGIN = 8;
  const NAV_CLEARANCE = 76;
  const MAX_IMG_SIDE = 1280;

  const SPARKLES_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.4l-1.9-5.3L5 10.2l5.1-1.9z"/>' +
    '<path d="M19 3v3M20.5 4.5h-3M5 18v2M6 19H4"/></svg>';

  const SEND_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>';

  const COPY = {
    fr: {
      title: "FinTrack AI",
      subtitle: "Assistant financier intelligent",
      welcomeTitle: "Bonjour ! Comment puis-je vous aider ?",
      welcomeBody:
        "Posez vos questions sur vos dépenses, revenus, épargne, prévisions ou analysez votre bilan mensuel (VTC et Autres activités).",
      suggestions: [
        "Combien ai-je dépensé aujourd’hui ?",
        "Compare ce mois avec le mois dernier",
        "Analyse mes dépenses et anomalies",
        "Quelle est ma prévision de fin de mois ?",
        "Prépare l’analyse de mon bilan mensuel"
      ],
      fabToggle: "Bouton flottant déplaçable",
      newChat: "Effacer",
      close: "Fermer",
      modeChat: "Discussion",
      modeEntry: "＋ Saisie texte",
      modeReport: "📊 Bilan mensuel",
      scanTitle: "Lire un reçu ou une facture",
      micTitle: "Parler à FinTrack AI",
      placeholderChat: "Posez une question financière…",
      placeholderEntry: "Ex. : J’ai dépensé 3 500 FCFA au restaurant aujourd’hui",
      send: "Envoyer",
      offline: "Hors connexion — FinTrack AI nécessite Internet. Le reste de FinTrack fonctionne normalement.",
      disclaimer: "Aucune opération n’est enregistrée sans votre validation explicite.",
      openLabel: "Ouvrir FinTrack AI",
      fabLabel: "FinTrack AI (déplacer ou toucher pour ouvrir)",
      backendPending:
        "FinTrack AI est prêt côté application. Pour activer Gemini (gemini-3.5-flash-lite), exécutez supabase/ai-module.sql, ajoutez GEMINI_API_KEY dans les secrets Supabase et déployez supabase/functions/fintrack-ai.",
      errorPrefix: "Erreur FinTrack AI : ",
      noSession: "Reconnectez-vous pour utiliser FinTrack AI.",
      quotaTrial: (rem, lim) => "Essai (7 j) : " + rem + "/" + lim,
      quotaDaily: (rem, lim) => "Jour : " + rem + "/" + lim,
      trialLimitReached: "Vos 10 requêtes FinTrack AI de l’essai gratuit de 7 jours sont épuisées. Toutes les autres fonctions de FinTrack restent disponibles.",
      dailyLimitReached: "Votre limite de 10 requêtes FinTrack AI pour aujourd’hui est atteinte. Le quota se réinitialise demain.",
      noEntitlement: "FinTrack AI est réservé aux comptes en essai gratuit (7 jours) ou abonnés. La consultation classique reste intacte.",
      speak: "🔊 Écouter",
      downloadReport: "📄 Télécharger le bilan enrichi (IA)",
      draftTitle: "Vérifiez avant d’enregistrer",
      draftKind: "Type",
      draftExpense: "Dépense",
      draftRevenue: "Autre recette",
      draftOtherAct: "Autres activités",
      draftAmount: "Montant",
      draftCost: "Coût direct",
      draftCat: "Catégorie",
      draftAct: "Type d’activité",
      draftDesc: "Description",
      draftDate: "Date",
      draftSave: "Confirmer et enregistrer",
      draftCancel: "Annuler",
      draftSaved: "Opération enregistrée dans FinTrack.",
      draftDup: "Attention : une opération du même montant existe déjà à cette date.",
      draftInvalidAmt: "Entre un montant valide avant d’enregistrer.",
      receiptUnreadable: "Document illisible ou non reconnu comme justificatif. Essaie une photo plus nette.",
      receiptMeta: (m, t) => "Commerçant : " + (m || "—") + (t > 0 ? " · Taxe : " + t : ""),
      micUnsupported: "La dictée vocale n’est pas prise en charge par ce navigateur. Utilisez la saisie texte.",
      micListening: "Écoute en cours… parlez maintenant.",
      micError: "Microphone indisponible ou autorisation refusée.",
      monthlyPrompt: (ym) => "Analyse financière approfondie du bilan " + ym + "…",
      imgLoading: "Lecture du justificatif…"
    },
    en: {
      title: "FinTrack AI",
      subtitle: "Smart financial assistant",
      welcomeTitle: "Hello! How can I help you?",
      welcomeBody:
        "Ask about your expenses, revenue, savings, forecasts, or generate a deep monthly summary review (VTC & Other activities).",
      suggestions: [
        "How much did I spend today?",
        "Compare this month with last month",
        "Analyze my expenses and anomalies",
        "What is my month-end forecast?",
        "Prepare my monthly summary analysis"
      ],
      fabToggle: "Draggable floating button",
      newChat: "Clear",
      close: "Close",
      modeChat: "Chat",
      modeEntry: "＋ Smart entry",
      modeReport: "📊 Monthly review",
      scanTitle: "Scan a receipt or invoice",
      micTitle: "Speak to FinTrack AI",
      placeholderChat: "Ask a financial question…",
      placeholderEntry: "E.g.: Spent 3,500 FCFA at a restaurant today",
      send: "Send",
      offline: "Offline — FinTrack AI requires Internet. All other FinTrack features keep working normally.",
      disclaimer: "No transaction is ever saved without your explicit confirmation.",
      openLabel: "Open FinTrack AI",
      fabLabel: "FinTrack AI (drag or tap to open)",
      backendPending:
        "FinTrack AI is ready in the app. To enable Gemini (gemini-3.5-flash-lite), run supabase/ai-module.sql, set GEMINI_API_KEY in Supabase Secrets, and deploy supabase/functions/fintrack-ai.",
      errorPrefix: "FinTrack AI error: ",
      noSession: "Please sign in again to use FinTrack AI.",
      quotaTrial: (rem, lim) => "Trial (7d): " + rem + "/" + lim,
      quotaDaily: (rem, lim) => "Today: " + rem + "/" + lim,
      trialLimitReached: "You have used all 10 FinTrack AI requests included in your 7-day free trial. All other FinTrack features remain available.",
      dailyLimitReached: "You have reached your limit of 10 FinTrack AI requests for today. Your quota resets tomorrow.",
      noEntitlement: "FinTrack AI is available during the 7-day free trial or with an active subscription. Read-only mode remains available.",
      speak: "🔊 Listen",
      downloadReport: "📄 Download enriched summary (AI)",
      draftTitle: "Review before saving",
      draftKind: "Type",
      draftExpense: "Expense",
      draftRevenue: "Other revenue",
      draftOtherAct: "Other activities",
      draftAmount: "Amount",
      draftCost: "Direct cost",
      draftCat: "Category",
      draftAct: "Activity type",
      draftDesc: "Description",
      draftDate: "Date",
      draftSave: "Confirm & save",
      draftCancel: "Cancel",
      draftSaved: "Transaction saved to FinTrack.",
      draftDup: "Warning: a transaction with the same amount already exists on this date.",
      draftInvalidAmt: "Enter a valid amount before saving.",
      receiptUnreadable: "Document unreadable or not recognized as a receipt. Try a clearer photo.",
      receiptMeta: (m, t) => "Merchant: " + (m || "—") + (t > 0 ? " · Tax: " + t : ""),
      micUnsupported: "Voice input is not supported in this browser. Please use text input.",
      micListening: "Listening… speak now.",
      micError: "Microphone unavailable or permission denied.",
      monthlyPrompt: (ym) => "Deep financial analysis for " + ym + "…",
      imgLoading: "Reading receipt…"
    }
  };

  function getKeyPrefix() {
    try { return typeof KEY === "string" && KEY ? KEY : "vtc_proto_v1"; } catch (_) { return "vtc_proto_v1"; }
  }
  function getLang() {
    try {
      if (typeof LANG === "string") return LANG === "en" ? "en" : "fr";
      return localStorage.getItem(getKeyPrefix() + "_lang") === "en" ? "en" : "fr";
    } catch (_) { return "fr"; }
  }
  function t() { return COPY[getLang()]; }
  function getUserId() {
    try {
      if (typeof cloudUser !== "undefined" && cloudUser && cloudUser.id) return String(cloudUser.id);
      return localStorage.getItem(getKeyPrefix() + "_owner") || "anon";
    } catch (_) { return "anon"; }
  }
  function isSignedIn() {
    try {
      const gate = document.getElementById("authGate");
      if (gate && getComputedStyle(gate).display !== "none" && !gate.hidden) return false;
      if (typeof cloudUser !== "undefined") return !!cloudUser;
      return true;
    } catch (_) { return false; }
  }
  function hasBlockingOverlay() {
    const exit = document.getElementById("ftExitConfirm");
    if (exit && !exit.hidden) return true;
    const restore = document.getElementById("cloudRestoreOverlay");
    if (restore && restore.classList.contains("on")) return true;
    const gate = document.getElementById("authGate");
    if (gate && getComputedStyle(gate).display !== "none" && !gate.hidden) return true;
    return false;
  }

  function posStorageKey() { return getKeyPrefix() + "_ai_pos_" + getUserId(); }
  function fabEnabledKey() { return getKeyPrefix() + "_ai_fab_" + getUserId(); }
  function readFabEnabled() { try { return localStorage.getItem(fabEnabledKey()) === "1"; } catch (_) { return false; } }
  function writeFabEnabled(on) { try { localStorage.setItem(fabEnabledKey(), on ? "1" : "0"); } catch (_) {} }

  function clampPosition(x, y) {
    const vw = window.innerWidth || 360;
    const vh = window.innerHeight || 640;
    const maxX = Math.max(SAFE_MARGIN, vw - FAB_SIZE - SAFE_MARGIN);
    const maxY = Math.max(SAFE_MARGIN + 44, vh - FAB_SIZE - NAV_CLEARANCE);
    const cx = Number.isFinite(x) ? Math.min(Math.max(x, SAFE_MARGIN), maxX) : SAFE_MARGIN + 8;
    const cy = Number.isFinite(y) ? Math.min(Math.max(y, SAFE_MARGIN + 44), maxY) : maxY;
    return { x: Math.round(cx), y: Math.round(cy) };
  }
  function loadFabPosition() {
    try {
      const raw = localStorage.getItem(posStorageKey());
      if (!raw) return clampPosition(SAFE_MARGIN + 8, (window.innerHeight || 640) - FAB_SIZE - NAV_CLEARANCE);
      const parsed = JSON.parse(raw);
      return clampPosition(Number(parsed.x), Number(parsed.y));
    } catch (_) {
      return clampPosition(SAFE_MARGIN + 8, (window.innerHeight || 640) - FAB_SIZE - NAV_CLEARANCE);
    }
  }
  function saveFabPosition(x, y) {
    try { localStorage.setItem(posStorageKey(), JSON.stringify({ x: Math.round(x), y: Math.round(y) })); } catch (_) {}
  }

  let messages = [];
  let isOpen = false;
  let isBusy = false;
  let currentMode = "chat"; // "chat" | "entry"
  let lastSignedIn = false;
  let lastUid = null;
  let recognition = null;
  let isListening = false;

  let fabEl, panelEl, bodyEl, inputEl, sendEl, offlineEl, fabToggleEl, quotaEl, fileEl, micEl, modeChatBtn, modeEntryBtn;

  function renderQuota(q) {
    if (!quotaEl) return;
    if (!q || typeof q !== "object") { quotaEl.textContent = ""; quotaEl.classList.remove("low"); return; }
    const copy = t();
    if (q.scope === "trial_total") {
      quotaEl.textContent = copy.quotaTrial(q.remaining, q.limit);
      quotaEl.classList.toggle("low", Number(q.remaining) <= 2);
    } else if (q.scope === "daily") {
      quotaEl.textContent = copy.quotaDaily(q.remaining, q.limit);
      quotaEl.classList.toggle("low", Number(q.remaining) <= 2);
    } else {
      quotaEl.textContent = "";
      quotaEl.classList.remove("low");
    }
  }

  async function invokeAI(payload) {
    const copy = t();
    if (typeof sbClient === "undefined" || !sbClient || !sbClient.functions) {
      return { ok: false, info: copy.backendPending };
    }
    try {
      const res = await sbClient.functions.invoke("fintrack-ai", { method: "POST", body: payload });
      if (res && !res.error && res.data) {
        if (res.data.quota) renderQuota(res.data.quota);
        return { ok: true, data: res.data };
      }
      let errCode = "";
      let errQuota = res && res.data ? res.data.quota : null;
      if (res && res.error && res.error.context && typeof res.error.context.json === "function") {
        try {
          const eb = await res.error.context.json();
          errCode = String(eb?.error || "");
          if (eb?.quota) errQuota = eb.quota;
        } catch (_) {}
      }
      if (errQuota) renderQuota(errQuota);
      if (errCode === "trial_quota_reached") return { ok: false, info: copy.trialLimitReached };
      if (errCode === "daily_quota_reached") return { ok: false, info: copy.dailyLimitReached };
      if (errCode === "no_entitlement") return { ok: false, info: copy.noEntitlement };
      if (errCode === "missing_server_config") return { ok: false, info: copy.backendPending };
      const msg = res && res.error ? String(res.error.message || "") : "";
      const notDeployed = /404|not found|failed to send|FunctionsFetchError|edge function/i.test(msg);
      return { ok: false, info: notDeployed ? copy.backendPending : copy.errorPrefix + (errCode || msg || copy.backendPending) };
    } catch (_) {
      return { ok: false, info: copy.backendPending };
    }
  }

  async function refreshQuotaStatus() {
    if (!isSignedIn() || navigator.onLine === false) return;
    await invokeAI({ mode: "quota_status", lang: getLang() });
  }

  function applyFabPosition(x, y) {
    if (!fabEl) return;
    const p = clampPosition(x, y);
    fabEl.style.left = p.x + "px";
    fabEl.style.top = p.y + "px";
    fabEl.style.right = "auto";
    fabEl.style.bottom = "auto";
    return p;
  }

  function syncVisibility() {
    const signed = isSignedIn();
    const uid = getUserId();
    if ((!signed && lastSignedIn) || (lastUid && uid !== lastUid)) {
      messages = [];
      isBusy = false;
      stopVoice();
      closePanel();
    }
    lastSignedIn = signed;
    lastUid = uid;

    const blocked = hasBlockingOverlay();
    const showFab = signed && !blocked && readFabEnabled() && !isOpen;
    if (fabEl) {
      fabEl.hidden = !showFab;
      if (showFab) {
        const pos = loadFabPosition();
        applyFabPosition(pos.x, pos.y);
      }
    }
    if (panelEl && (!signed || blocked) && isOpen) closePanel();
    if (fabToggleEl) fabToggleEl.setAttribute("aria-pressed", readFabEnabled() ? "true" : "false");
    updateOfflineBanner();
  }

  function updateOfflineBanner() {
    if (!offlineEl) return;
    offlineEl.hidden = navigator.onLine !== false;
    offlineEl.textContent = t().offline;
  }

  function setMode(m) {
    currentMode = m === "entry" ? "entry" : "chat";
    if (modeChatBtn) modeChatBtn.setAttribute("aria-pressed", currentMode === "chat" ? "true" : "false");
    if (modeEntryBtn) modeEntryBtn.setAttribute("aria-pressed", currentMode === "entry" ? "true" : "false");
    if (inputEl) inputEl.placeholder = currentMode === "entry" ? t().placeholderEntry : t().placeholderChat;
  }

  function hasDuplicate(date, amt) {
    try {
      if (typeof S === "undefined" || !Array.isArray(S.entries)) return false;
      const n = Number(amt) || 0;
      if (n <= 0 || !date) return false;
      return S.entries.some((e) => e && e.date === date && Number(e.amt) === n);
    } catch (_) { return false; }
  }

  function commitDraft(draft, cardIdx) {
    const copy = t();
    const amt = Math.round(Number(draft.amount) || 0);
    if (amt <= 0) {
      if (typeof toast === "function") toast(copy.draftInvalidAmt);
      return;
    }
    // Garde-fou officiel FinTrack : bloque si essai/abonnement expiré
    if (typeof wOK === "function" && !wOK()) return;
    try {
      const today = typeof ymd === "function" ? ymd(new Date()) : new Date().toISOString().slice(0, 10);
      const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(draft.date) ? draft.date : today;
      const id = Date.now() + Math.floor(Math.random() * 1000);
      if (draft.kind === "oa") {
        S.entries.push({
          id, t: "oa",
          activity: draft.activity || "Autre",
          label: draft.description || "",
          date: safeDate,
          amt,
          cost: Math.max(0, Math.round(Number(draft.cost) || 0)),
          payment: draft.payment || "Espèces",
          client: "",
          note: ""
        });
      } else if (draft.kind === "r") {
        S.entries.push({
          id, t: "r", amt,
          cat: draft.category || "Autre",
          note: draft.description || "",
          date: safeDate,
          nc: 0
        });
      } else {
        S.entries.push({
          id, t: "d", amt,
          cat: draft.category || "Autre",
          note: draft.description || "",
          date: safeDate,
          av: false
        });
      }
      if (typeof save === "function") save();
      if (typeof render === "function") render();
      messages.splice(cardIdx, 1, { role: "info", text: "✓ " + copy.draftSaved + " (" + amt + " · " + safeDate + ")" });
      renderMessages();
      if (typeof toast === "function") toast(copy.draftSaved);
    } catch (err) {
      messages.push({ role: "info", text: copy.errorPrefix + String(err?.message || err) });
      renderMessages();
    }
  }

  function speakText(text) {
    if (!("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = getLang() === "en" ? "en-US" : "fr-FR";
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  function buildDraftCard(m, idx) {
    const copy = t();
    const d = m.draft;
    const card = document.createElement("div");
    card.className = "ft-ai-draft";
    const h = document.createElement("h4");
    h.textContent = copy.draftTitle;
    card.appendChild(h);

    if (m.meta) {
      const meta = document.createElement("div");
      meta.style.cssText = "font-size:12px;color:var(--muted)";
      meta.textContent = m.meta;
      card.appendChild(meta);
    }
    if (hasDuplicate(d.date, d.amount)) {
      const w = document.createElement("div");
      w.className = "ft-ai-draft-warn";
      w.textContent = copy.draftDup;
      card.appendChild(w);
    }

    const grid = document.createElement("div");
    grid.className = "ft-ai-draft-grid";

    const sel = document.createElement("select");
    [["d", copy.draftExpense], ["r", copy.draftRevenue], ["oa", copy.draftOtherAct]].forEach(([val, lab]) => {
      const o = document.createElement("option"); o.value = val; o.textContent = lab;
      if (d.kind === val) o.selected = true;
      sel.appendChild(o);
    });
    const lKind = document.createElement("label"); lKind.textContent = copy.draftKind; lKind.appendChild(sel);

    const iDate = document.createElement("input"); iDate.type = "date"; iDate.value = d.date || "";
    const lDate = document.createElement("label"); lDate.textContent = copy.draftDate; lDate.appendChild(iDate);

    const iAmt = document.createElement("input"); iAmt.type = "number"; iAmt.inputMode = "numeric"; iAmt.value = String(d.amount || 0);
    const lAmt = document.createElement("label"); lAmt.textContent = copy.draftAmount; lAmt.appendChild(iAmt);

    const iCat = document.createElement("input"); iCat.type = "text"; iCat.value = d.kind === "oa" ? (d.activity || "Autre") : (d.category || "Autre");
    const lCat = document.createElement("label"); lCat.textContent = d.kind === "oa" ? copy.draftAct : copy.draftCat; lCat.appendChild(iCat);

    const iCost = document.createElement("input"); iCost.type = "number"; iCost.inputMode = "numeric"; iCost.value = String(d.cost || 0);
    const lCost = document.createElement("label"); lCost.textContent = copy.draftCost; lCost.appendChild(iCost);
    lCost.style.display = d.kind === "oa" ? "flex" : "none";

    const iDesc = document.createElement("input"); iDesc.type = "text"; iDesc.value = d.description || "";
    const lDesc = document.createElement("label"); lDesc.className = "full"; lDesc.textContent = copy.draftDesc; lDesc.appendChild(iDesc);

    sel.addEventListener("change", () => {
      const isOa = sel.value === "oa";
      lCost.style.display = isOa ? "flex" : "none";
      lCat.firstChild.textContent = isOa ? copy.draftAct : copy.draftCat;
    });

    grid.append(lKind, lDate, lAmt, lCat, lCost, lDesc);
    card.appendChild(grid);

    const actions = document.createElement("div");
    actions.className = "ft-ai-draft-actions";
    const btnCancel = document.createElement("button");
    btnCancel.type = "button"; btnCancel.className = "ft-ai-btn-cancel"; btnCancel.textContent = copy.draftCancel;
    btnCancel.addEventListener("click", () => { messages.splice(idx, 1); renderMessages(); });

    const btnOk = document.createElement("button");
    btnOk.type = "button"; btnOk.className = "ft-ai-btn-ok"; btnOk.textContent = copy.draftSave;
    btnOk.addEventListener("click", () => {
      commitDraft({
        kind: sel.value,
        amount: iAmt.value,
        cost: iCost.value,
        category: sel.value === "oa" ? "" : iCat.value.trim(),
        activity: sel.value === "oa" ? iCat.value.trim() : "",
        description: iDesc.value.trim(),
        date: iDate.value,
        payment: d.payment || "Espèces"
      }, idx);
    });
    actions.append(btnCancel, btnOk);
    card.appendChild(actions);
    return card;
  }

  function renderMessages() {
    if (!bodyEl) return;
    const copy = t();
    bodyEl.innerHTML = "";

    if (!messages.length) {
      const welcome = document.createElement("div");
      welcome.className = "ft-ai-welcome";
      const st = document.createElement("strong"); st.textContent = copy.welcomeTitle;
      const p = document.createElement("div"); p.textContent = copy.welcomeBody;
      welcome.append(st, p);
      bodyEl.appendChild(welcome);

      const suggWrap = document.createElement("div");
      suggWrap.className = "ft-ai-suggestions";
      copy.suggestions.forEach((txt) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "ft-ai-chip"; b.textContent = txt;
        b.addEventListener("click", () => {
          if (txt === copy.suggestions[4]) {
            runMonthlyReview();
            return;
          }
          setMode("chat");
          inputEl.value = txt;
          sendMessage();
        });
        suggWrap.appendChild(b);
      });
      bodyEl.appendChild(suggWrap);
      return;
    }

    messages.forEach((m, idx) => {
      if (m.role === "draft") {
        bodyEl.appendChild(buildDraftCard(m, idx));
        return;
      }
      const div = document.createElement("div");
      div.className = "ft-ai-msg " + m.role;
      const txt = document.createElement("div");
      txt.textContent = m.text;
      div.appendChild(txt);

      if (m.role === "ai") {
        const tools = document.createElement("div");
        tools.className = "ft-ai-msg-tools";
        if ("speechSynthesis" in window) {
          const sp = document.createElement("button");
          sp.type = "button"; sp.className = "ft-ai-mini-btn"; sp.textContent = copy.speak;
          sp.addEventListener("click", () => speakText(m.text));
          tools.appendChild(sp);
        }
        if (m.reportYm && typeof window.FinTrackDownloadMonthReport === "function") {
          const dl = document.createElement("button");
          dl.type = "button"; dl.className = "ft-ai-mini-btn primary"; dl.textContent = copy.downloadReport;
          dl.addEventListener("click", () => window.FinTrackDownloadMonthReport(m.reportYm, m.text));
          tools.appendChild(dl);
        }
        if (tools.childNodes.length) div.appendChild(tools);
      }
      bodyEl.appendChild(div);
    });

    if (isBusy) {
      const typing = document.createElement("div");
      typing.className = "ft-ai-msg ai ft-ai-typing";
      typing.innerHTML = "<i></i><i></i><i></i>";
      bodyEl.appendChild(typing);
    }
    bodyEl.scrollTop = bodyEl.scrollHeight;
  }

  function openPanel() {
    if (!panelEl || !isSignedIn() || hasBlockingOverlay()) return;
    isOpen = true;
    panelEl.hidden = false;
    if (fabEl) fabEl.hidden = true;
    updateOfflineBanner();
    renderMessages();
    refreshQuotaStatus();
    if (typeof window.fintrackMarkActivity === "function") {
      try { window.fintrackMarkActivity(); } catch (_) {}
    }
    setTimeout(() => { try { inputEl && inputEl.focus(); } catch (_) {} }, 60);
  }

  function closePanel() {
    if (!panelEl) return;
    isOpen = false;
    panelEl.hidden = true;
    stopVoice();
    if (fabEl && isSignedIn() && !hasBlockingOverlay() && readFabEnabled()) fabEl.hidden = false;
  }

  function togglePanel() { if (isOpen) closePanel(); else openPanel(); }

  async function runMonthlyReview(ym) {
    const targetYm = ym && /^\d{4}-\d{2}$/.test(ym) ? ym : new Date().toISOString().slice(0, 7);
    if (!isOpen) openPanel();
    const copy = t();
    messages.push({ role: "user", text: copy.monthlyPrompt(targetYm) });
    if (navigator.onLine === false) {
      messages.push({ role: "info", text: copy.offline });
      renderMessages();
      return;
    }
    isBusy = true;
    if (sendEl) sendEl.disabled = true;
    renderMessages();
    const r = await invokeAI({ mode: "monthly_report", month: targetYm, lang: getLang() });
    isBusy = false;
    if (sendEl) sendEl.disabled = false;
    if (r.ok && r.data.reply) {
      messages.push({ role: "ai", text: r.data.reply, reportYm: targetYm });
    } else {
      messages.push({ role: "info", text: r.info || copy.backendPending });
    }
    renderMessages();
  }

  async function sendMessage() {
    if (isBusy || !inputEl) return;
    const text = inputEl.value.trim();
    if (!text) return;
    const copy = t();
    if (!isSignedIn()) { messages.push({ role: "info", text: copy.noSession }); renderMessages(); return; }

    inputEl.value = "";
    inputEl.style.height = "auto";
    messages.push({ role: "user", text });

    if (navigator.onLine === false) {
      messages.push({ role: "info", text: copy.offline });
      renderMessages();
      return;
    }

    isBusy = true;
    if (sendEl) sendEl.disabled = true;
    renderMessages();

    const mode = currentMode === "entry" ? "parse_transaction" : "chat";
    const r = await invokeAI({ mode, message: text, lang: getLang() });

    isBusy = false;
    if (sendEl) sendEl.disabled = false;

    if (r.ok) {
      if (mode === "parse_transaction" && r.data.draft) {
        const today = typeof ymd === "function" ? ymd(new Date()) : new Date().toISOString().slice(0, 10);
        messages.push({
          role: "draft",
          draft: Object.assign({ kind: "d", amount: 0, cost: 0, category: "Autre", activity: "Autre", description: "", date: today }, r.data.draft)
        });
      } else if (typeof r.data.reply === "string") {
        messages.push({ role: "ai", text: r.data.reply });
      }
    } else {
      messages.push({ role: "info", text: r.info || copy.backendPending });
    }
    renderMessages();
  }

  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          let w = img.width, h = img.height;
          if (Math.max(w, h) > MAX_IMG_SIDE) {
            const ratio = MAX_IMG_SIDE / Math.max(w, h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          const canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
          resolve({ mimeType: "image/jpeg", base64: dataUrl.split(",")[1] });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleReceiptFile(file) {
    if (!file || isBusy) return;
    const copy = t();
    if (navigator.onLine === false) { messages.push({ role: "info", text: copy.offline }); renderMessages(); return; }
    messages.push({ role: "user", text: "📷 " + copy.imgLoading });
    isBusy = true;
    renderMessages();
    try {
      const img = await compressImage(file);
      const r = await invokeAI({ mode: "scan_receipt", mimeType: img.mimeType, imageBase64: img.base64, lang: getLang() });
      isBusy = false;
      if (r.ok && r.data.draft) {
        const dr = r.data.draft;
        if (dr.readable === false) {
          messages.push({ role: "info", text: copy.receiptUnreadable });
        } else {
          const today = typeof ymd === "function" ? ymd(new Date()) : new Date().toISOString().slice(0, 10);
          messages.push({
            role: "draft",
            meta: copy.receiptMeta(dr.merchant, Number(dr.tax || 0)),
            draft: {
              kind: "d",
              amount: Number(dr.amount || 0),
              cost: 0,
              category: dr.category || "Autre",
              activity: "Autre",
              description: dr.description || dr.merchant || "",
              date: dr.date || today
            }
          });
        }
      } else {
        messages.push({ role: "info", text: r.info || copy.backendPending });
      }
    } catch (_) {
      isBusy = false;
      messages.push({ role: "info", text: copy.receiptUnreadable });
    }
    renderMessages();
  }

  function stopVoice() {
    isListening = false;
    if (micEl) micEl.classList.remove("listening");
    try { if (recognition) recognition.stop(); } catch (_) {}
  }

  function toggleVoice() {
    const copy = t();
    if (isListening) { stopVoice(); return; }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      messages.push({ role: "info", text: copy.micUnsupported });
      renderMessages();
      return;
    }
    try {
      recognition = new SR();
      recognition.lang = getLang() === "en" ? "en-US" : "fr-FR";
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onstart = () => {
        isListening = true;
        if (micEl) micEl.classList.add("listening");
        if (typeof toast === "function") toast(copy.micListening, 2200);
      };
      recognition.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || "";
        if (transcript && inputEl) {
          inputEl.value = (inputEl.value ? inputEl.value + " " : "") + transcript;
          inputEl.focus();
        }
      };
      recognition.onerror = () => {
        stopVoice();
        messages.push({ role: "info", text: copy.micError });
        renderMessages();
      };
      recognition.onend = stopVoice;
      recognition.start();
    } catch (_) {
      stopVoice();
      messages.push({ role: "info", text: copy.micError });
      renderMessages();
    }
  }

  function setupDraggableFab(btn) {
    let pointerId = null, startX = 0, startY = 0, originX = 0, originY = 0, moved = false;
    btn.addEventListener("pointerdown", (ev) => {
      if (ev.button && ev.button !== 0) return;
      pointerId = ev.pointerId; startX = ev.clientX; startY = ev.clientY;
      const rect = btn.getBoundingClientRect(); originX = rect.left; originY = rect.top; moved = false;
      try { btn.setPointerCapture(pointerId); } catch (_) {}
      btn.classList.add("dragging");
    });
    btn.addEventListener("pointermove", (ev) => {
      if (pointerId !== ev.pointerId) return;
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) moved = true;
      if (moved) applyFabPosition(originX + dx, originY + dy);
    });
    function finish(ev, cancelled) {
      if (pointerId !== ev.pointerId) return;
      btn.classList.remove("dragging");
      try { btn.releasePointerCapture(pointerId); } catch (_) {}
      pointerId = null;
      if (moved) {
        const rect = btn.getBoundingClientRect();
        const saved = applyFabPosition(rect.left, rect.top);
        saveFabPosition(saved.x, saved.y);
      } else if (!cancelled) openPanel();
    }
    btn.addEventListener("pointerup", (ev) => finish(ev, false));
    btn.addEventListener("pointercancel", (ev) => finish(ev, true));
    btn.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openPanel(); } });
  }

  function buildUI() {
    const copy = t();

    fabEl = document.createElement("button");
    fabEl.type = "button"; fabEl.id = "ftAiFab"; fabEl.hidden = true;
    fabEl.setAttribute("data-notr", "1");
    fabEl.setAttribute("aria-label", copy.fabLabel); fabEl.title = copy.fabLabel;
    fabEl.innerHTML = SPARKLES_SVG;
    setupDraggableFab(fabEl);
    document.body.appendChild(fabEl);

    panelEl = document.createElement("section");
    panelEl.id = "ftAiPanel"; panelEl.hidden = true;
    panelEl.setAttribute("role", "dialog");
    panelEl.setAttribute("aria-label", copy.title);
    panelEl.setAttribute("data-notr", "1");

    panelEl.innerHTML =
      '<div class="ft-ai-head">' +
        '<div class="ft-ai-title-wrap">' +
          '<div class="ft-ai-badge-icon">' + SPARKLES_SVG + '</div>' +
          '<div class="ft-ai-title-text"><strong>' + copy.title + '</strong><span>' + copy.subtitle + '</span></div>' +
        '</div>' +
        '<div class="ft-ai-head-actions">' +
          '<span class="ft-ai-quota" id="ftAiQuota"></span>' +
          '<button type="button" class="ft-ai-icon-btn" id="ftAiClose" aria-label="' + copy.close + '" title="' + copy.close + '">×</button>' +
        '</div>' +
      '</div>' +
      '<div class="ft-ai-toolbar">' +
        '<button type="button" class="ft-ai-toggle" id="ftAiFabToggle" aria-pressed="false">' +
          '<span class="ft-ai-toggle-pill" aria-hidden="true"></span><span>' + copy.fabToggle + '</span>' +
        '</button>' +
        '<button type="button" class="ft-ai-clear-btn" id="ftAiClear">' + copy.newChat + '</button>' +
      '</div>' +
      '<div class="ft-ai-offline" id="ftAiOffline" hidden></div>' +
      '<div class="ft-ai-body" id="ftAiBody" aria-live="polite"></div>' +
      '<div class="ft-ai-modes">' +
        '<button type="button" class="ft-ai-mode-btn" id="ftAiModeChat" aria-pressed="true">' + copy.modeChat + '</button>' +
        '<button type="button" class="ft-ai-mode-btn" id="ftAiModeEntry" aria-pressed="false">' + copy.modeEntry + '</button>' +
        '<button type="button" class="ft-ai-mode-btn" id="ftAiModeReport">' + copy.modeReport + '</button>' +
      '</div>' +
      '<form class="ft-ai-form" id="ftAiForm">' +
        '<input type="file" id="ftAiFile" accept="image/*" capture="environment" hidden>' +
        '<button type="button" class="ft-ai-aux-btn" id="ftAiScan" aria-label="' + copy.scanTitle + '" title="' + copy.scanTitle + '">📷</button>' +
        '<button type="button" class="ft-ai-aux-btn" id="ftAiMic" aria-label="' + copy.micTitle + '" title="' + copy.micTitle + '">🎙️</button>' +
        '<textarea class="ft-ai-input" id="ftAiInput" rows="1" placeholder="' + copy.placeholderChat + '"></textarea>' +
        '<button type="submit" class="ft-ai-send" id="ftAiSend" aria-label="' + copy.send + '" title="' + copy.send + '">' + SEND_SVG + '</button>' +
      '</form>' +
      '<div class="ft-ai-disclaimer">' + copy.disclaimer + '</div>';

    document.body.appendChild(panelEl);

    bodyEl = panelEl.querySelector("#ftAiBody");
    inputEl = panelEl.querySelector("#ftAiInput");
    sendEl = panelEl.querySelector("#ftAiSend");
    offlineEl = panelEl.querySelector("#ftAiOffline");
    fabToggleEl = panelEl.querySelector("#ftAiFabToggle");
    quotaEl = panelEl.querySelector("#ftAiQuota");
    fileEl = panelEl.querySelector("#ftAiFile");
    micEl = panelEl.querySelector("#ftAiMic");
    modeChatBtn = panelEl.querySelector("#ftAiModeChat");
    modeEntryBtn = panelEl.querySelector("#ftAiModeEntry");

    panelEl.querySelector("#ftAiClose").addEventListener("click", closePanel);
    panelEl.querySelector("#ftAiClear").addEventListener("click", () => { messages = []; renderMessages(); });
    modeChatBtn.addEventListener("click", () => setMode("chat"));
    modeEntryBtn.addEventListener("click", () => setMode("entry"));
    panelEl.querySelector("#ftAiModeReport").addEventListener("click", () => runMonthlyReview());

    panelEl.querySelector("#ftAiScan").addEventListener("click", () => fileEl.click());
    fileEl.addEventListener("change", () => {
      if (fileEl.files && fileEl.files[0]) handleReceiptFile(fileEl.files[0]);
      fileEl.value = "";
    });
    micEl.addEventListener("click", toggleVoice);

    fabToggleEl.addEventListener("click", () => {
      const next = !readFabEnabled();
      writeFabEnabled(next);
      fabToggleEl.setAttribute("aria-pressed", next ? "true" : "false");
      if (next && fabEl) { const pos = loadFabPosition(); applyFabPosition(pos.x, pos.y); }
    });

    panelEl.querySelector("#ftAiForm").addEventListener("submit", (ev) => { ev.preventDefault(); sendMessage(); });
    inputEl.addEventListener("input", () => {
      inputEl.style.height = "auto";
      inputEl.style.height = Math.min(inputEl.scrollHeight, 110) + "px";
    });
    inputEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); sendMessage(); }
    });

    const topBtn = document.getElementById("aiBtn");
    if (topBtn) {
      topBtn.setAttribute("aria-label", copy.openLabel);
      topBtn.title = copy.title;
      topBtn.addEventListener("click", (ev) => { ev.stopPropagation(); togglePanel(); });
    }

    // Boutons « Analyse IA » sur les cartes de bilan mensuel (sans toucher au routeur principal data-a)
    document.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-ai-monthly]");
      if (!btn) return;
      ev.preventDefault();
      runMonthlyReview(btn.getAttribute("data-ai-monthly"));
    });

    document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && isOpen) closePanel(); });
    window.addEventListener("resize", () => {
      if (fabEl && !fabEl.hidden) { const p = loadFabPosition(); const c = applyFabPosition(p.x, p.y); saveFabPosition(c.x, c.y); }
    });
    window.addEventListener("orientationchange", () => {
      setTimeout(() => {
        if (fabEl && !fabEl.hidden) { const p = loadFabPosition(); const c = applyFabPosition(p.x, p.y); saveFabPosition(c.x, c.y); }
      }, 150);
    });
    window.addEventListener("online", updateOfflineBanner);
    window.addEventListener("offline", updateOfflineBanner);

    const obs = new MutationObserver(syncVisibility);
    ["authGate", "ftExitConfirm", "cloudRestoreOverlay"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) obs.observe(el, { attributes: true, attributeFilter: ["style", "hidden", "class"] });
    });

    setInterval(syncVisibility, 5000);
    syncVisibility();
  }

  window.FinTrackAI = {
    open: openPanel,
    close: closePanel,
    toggle: togglePanel,
    analyzeMonth: runMonthlyReview,
    version: "full-v1"
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", buildUI, { once: true });
  else buildUI();
})();
