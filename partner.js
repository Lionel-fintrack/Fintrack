/* FinTrack Pro — Espace Partenaire (sous tutelle Admin, sans 2FA)
   - Changement de mot de passe obligatoire si le mot de passe provisoire est encore actif.
   - Confidentialité stricte : aucune recette, dépense, note ni coordonnée privée chauffeur.
   - QR code généré localement en pur SVG (zéro requête externe). */
(function () {
  "use strict";

  const SUPABASE_URL = "https://cimzdqtwtdzbjqnddtlj.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_3ml9dcpSYp7P_nwOfGLa8A_wiKeIz_I";
  const APP_URL = "https://fintrackpro.app/";
  const SPACE_KEY = "ft_active_space";

  let sb = null;
  let session = null;
  let lang = "fr";
  try { if (localStorage.getItem("vtc_proto_v1_lang") === "en") lang = "en"; } catch (_) {}

  let tab = "dash"; // dash | refs | comms | kit | profile
  let dash = null;
  let refsList = [];
  let commsList = [];
  let msgsList = [];
  let refsFilter = "all";
  let refsSearch = "";
  let commsFilter = "all";
  let phoneApi = null;

  function t(fr, en) { return lang === "en" ? en : fr; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtMoney(v) {
    return Math.round(Number(v) || 0).toLocaleString(lang === "en" ? "en-GB" : "fr-FR") + " FCFA";
  }
  function fmtDate(iso, withTime) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(lang === "en" ? "en-GB" : "fr-FR", withTime
      ? { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }
      : { day: "2-digit", month: "short", year: "numeric" });
  }
  function toast(msg, ms) {
    const el = document.getElementById("prtToast");
    if (!el) return;
    el.textContent = String(msg || "");
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.hidden = true; }, ms || 3200);
  }
  function mustChangePwd() {
    return Boolean(dash && dash.partner && dash.partner.must_change_password === true);
  }
  function methodLabel(m) {
    const map = {
      mobile_money: "Mobile Money",
      orange_money: "Orange Money",
      mtn_momo: "MTN MoMo",
      bank: t("Virement bancaire", "Bank transfer"),
      cash: t("Espèces", "Cash"),
    };
    return map[m] || m || "—";
  }
  function statusLabel(st) {
    const map = {
      active: t("Actif", "Active"),
      trial: t("En essai", "Trial"),
      expired: t("Expiré", "Expired"),
      none: t("Sans abonnement", "No plan"),
      pending: t("En attente 14 j", "Pending 14d"),
      due: t("Validée (due)", "Due"),
      paid: t("Payée", "Paid"),
      cancelled: t("Annulée", "Cancelled"),
    };
    return map[st] || st || "—";
  }

  // -------------------------------------------------------------------
  // QR code pur JS (ISO/IEC 18004, byte mode, EC level L, Versions 1..4)
  // Suffisant pour « https://fintrackpro.app/?ref=P01 » (29-78 octets).
  // -------------------------------------------------------------------
  const QR_SPEC = {
    1: { size: 21, dataBytes: 19, ecBytes: 7, align: [] },
    2: { size: 25, dataBytes: 34, ecBytes: 10, align: [18] },
    3: { size: 29, dataBytes: 55, ecBytes: 15, align: [22] },
    4: { size: 33, dataBytes: 80, ecBytes: 20, align: [26] },
  };
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();
  function gfMul(a, b) { return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]; }
  function rsGenPoly(deg) {
    let p = [1];
    for (let i = 0; i < deg; i++) {
      const next = new Array(p.length + 1).fill(0);
      const r = GF_EXP[i];
      for (let j = 0; j < p.length; j++) {
        next[j] ^= p[j];
        next[j + 1] ^= gfMul(p[j], r);
      }
      p = next;
    }
    return p;
  }
  function rsEncode(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef === 0) continue;
      for (let j = 0; j < gen.length; j++) buf[i + j] ^= gfMul(gen[j], coef);
    }
    return buf.slice(data.length);
  }
  function buildQrSvg(text) {
    try {
      const bytes = new TextEncoder().encode(String(text || ""));
      let ver = 1;
      while (ver <= 4 && bytes.length + 2 > QR_SPEC[ver].dataBytes) ver++;
      if (ver > 4) return "";
      const spec = QR_SPEC[ver];
      const bits = [];
      const pushBits = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
      pushBits(0b0100, 4); // byte mode
      pushBits(bytes.length, 8);
      bytes.forEach((b) => pushBits(b, 8));
      const maxBits = spec.dataBytes * 8;
      for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
      while (bits.length % 8 !== 0) bits.push(0);
      const data = new Uint8Array(spec.dataBytes);
      for (let i = 0; i < bits.length / 8; i++) {
        let b = 0;
        for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
        data[i] = b;
      }
      const pads = [0xec, 0x11];
      for (let i = bits.length / 8, pi = 0; i < spec.dataBytes; i++, pi++) data[i] = pads[pi & 1];
      const ec = rsEncode(data, spec.ecBytes);
      const codewords = new Uint8Array(data.length + ec.length);
      codewords.set(data, 0);
      codewords.set(ec, data.length);

      const N = spec.size;
      const mod = Array.from({ length: N }, () => new Int8Array(N).fill(-1));
      const fn = Array.from({ length: N }, () => new Uint8Array(N));
      const setF = (r, c, v) => { if (r >= 0 && r < N && c >= 0 && c < N) { mod[r][c] = v ? 1 : 0; fn[r][c] = 1; } };
      const drawFinder = (r0, c0) => {
        for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
          const inB = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark = inB && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setF(r0 + dr, c0 + dc, dark ? 1 : 0);
        }
      };
      drawFinder(0, 0); drawFinder(0, N - 7); drawFinder(N - 7, 0);
      spec.align.forEach((a) => {
        for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
          setF(a + dr, a + dc, (Math.max(Math.abs(dr), Math.abs(dc)) === 1) ? 0 : 1);
        }
      });
      for (let i = 8; i < N - 8; i++) { setF(6, i, i % 2 === 0 ? 1 : 0); setF(i, 6, i % 2 === 0 ? 1 : 0); }
      setF(N - 8, 8, 1); // dark module
      // reserve format bits
      for (let i = 0; i < 9; i++) { if (fn[8][i] === 0) fn[8][i] = 1; if (fn[i][8] === 0) fn[i][8] = 1; }
      for (let i = 0; i < 8; i++) { if (fn[8][N - 1 - i] === 0) fn[8][N - 1 - i] = 1; if (fn[N - 1 - i][8] === 0) fn[N - 1 - i][8] = 1; }

      // place data bits (mask 0: (r+c)%2 === 0)
      let bi = 0, up = true;
      const totalBits = codewords.length * 8;
      for (let col = N - 1; col >= 1; col -= 2) {
        if (col === 6) col = 5;
        for (let step = 0; step < N; step++) {
          const r = up ? (N - 1 - step) : step;
          for (let off = 0; off < 2; off++) {
            const c = col - off;
            if (fn[r][c]) continue;
            const rawBit = bi < totalBits ? ((codewords[bi >> 3] >>> (7 - (bi & 7))) & 1) : 0;
            bi++;
            mod[r][c] = rawBit ^ (((r + c) % 2 === 0) ? 1 : 0);
          }
        }
        up = !up;
      }

      // format info for EC level L (01) + mask 0 (000) -> 0x77c4 (15 bits)
      const fmt = 0x77c4;
      const fBit = (i) => (fmt >>> i) & 1;
      for (let i = 0; i <= 5; i++) mod[8][i] = fBit(14 - i);
      mod[8][7] = fBit(8); mod[8][8] = fBit(7); mod[7][8] = fBit(6);
      for (let i = 9; i < 15; i++) mod[14 - i][8] = fBit(14 - i);
      for (let i = 0; i < 7; i++) mod[N - 1 - i][8] = fBit(14 - i);
      for (let i = 7; i < 15; i++) mod[8][N - 15 + i] = fBit(14 - i);

      const q = 4, vb = N + q * 2;
      let path = "";
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        if (mod[r][c] === 1) path += "M" + (c + q) + " " + (r + q) + "h1v1h-1z";
      }
      return '<svg viewBox="0 0 ' + vb + ' ' + vb + '" shape-rendering="crispEdges" role="img" aria-label="QR code">' +
        '<rect width="' + vb + '" height="' + vb + '" fill="#fff"/>' +
        '<path d="' + path + '" fill="#0B1F4B"/></svg>';
    } catch (_) {
      return "";
    }
  }

  // -------------------------------------------------------------------
  // CSV & PDF printable statement
  // -------------------------------------------------------------------
  function csvCell(v) {
    let s = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function downloadCsv(filename, headers, rows) {
    const lines = [headers.map(csvCell).join(";")];
    rows.forEach((r) => lines.push(r.map(csvCell).join(";")));
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t("Export téléchargé", "Export downloaded"));
  }
  function downloadStatementHtml() {
    const p = dash?.partner || {};
    const k = dash?.kpis || {};
    const html = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Relevé Partenaire ' + esc(p.code) + '</title>' +
      '<style>body{font-family:Arial,sans-serif;padding:28px;color:#0B1F4B}h1{margin:0 0 6px}.kpis{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}.kpi{border:1px solid #DDE3F0;border-radius:10px;padding:10px 14px;min-width:140px}table{width:100%;border-collapse:collapse;margin-top:14px}th,td{border:1px solid #DDE3F0;padding:8px;text-align:left;font-size:13px}th{background:#F3F5FA}@media print{button{display:none}}</style></head><body>' +
      '<button onclick="window.print()" style="padding:10px 16px;background:#0B1F4B;color:#fff;border:0;border-radius:8px;cursor:pointer">Imprimer / Enregistrer en PDF</button>' +
      '<h1>FinTrack Pro — Relevé Partenaire</h1>' +
      '<p><b>' + esc(p.code) + '</b> · ' + esc(p.full_name || p.email) + ' · Généré le ' + esc(new Date().toLocaleString("fr-FR")) + '</p>' +
      '<div class="kpis">' +
        '<div class="kpi"><small>Solde disponible</small><br><b>' + esc(fmtMoney(k.due_xaf)) + '</b></div>' +
        '<div class="kpi"><small>En attente (14 j)</small><br><b>' + esc(fmtMoney(k.pending_xaf)) + '</b></div>' +
        '<div class="kpi"><small>Déjà payées</small><br><b>' + esc(fmtMoney(k.paid_xaf)) + '</b></div>' +
        '<div class="kpi"><small>Total gagné</small><br><b>' + esc(fmtMoney(k.total_earned_xaf)) + '</b></div>' +
      '</div>' +
      '<table><thead><tr><th>Date</th><th>Filleul</th><th>Niveau</th><th>Commission</th><th>Statut</th><th>Paiement</th></tr></thead><tbody>' +
      (commsList.length ? commsList.map((c) => '<tr><td>' + esc(fmtDate(c.created_at, false)) + '</td><td>' + esc(c.referred_label) + '</td><td>G' + esc(c.generation) + ' (' + esc(Math.round((Number(c.rate_applied) || 0) * 100)) + '%)</td><td>' + esc(fmtMoney(c.commission_xaf)) + '</td><td>' + esc(statusLabel(c.effective_status)) + '</td><td>' + esc(c.paid_out_at ? fmtDate(c.paid_out_at, false) + (c.payout_ref ? " · " + c.payout_ref : "") : "—") + '</td></tr>').join("") : '<tr><td colspan="6">Aucune commission enregistrée.</td></tr>') +
      '</tbody></table></body></html>';
    const blob = new Blob([html], { type: "text/html;charset=utf-8;" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = "fintrack-releve-" + String(p.code || "partenaire").toLowerCase() + ".html";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t("Relevé téléchargé — ouvrez-le pour enregistrer en PDF", "Statement downloaded — open to print as PDF"));
  }

  // -------------------------------------------------------------------
  // Modals & Sign out
  // -------------------------------------------------------------------
  function openModal(title, html) {
    const m = document.getElementById("prtModal");
    const c = document.getElementById("prtModalCard");
    if (!m || !c) return;
    c.innerHTML = '<div class="prt-modal-head"><h3>' + esc(title) + '</h3><button type="button" class="prt-close" data-prt-close aria-label="Fermer">×</button></div>' + html;
    m.hidden = false;
  }
  function closeModal() {
    const m = document.getElementById("prtModal");
    if (m) m.hidden = true;
  }
  async function performLogout() {
    try { localStorage.removeItem(SPACE_KEY); } catch (_) {}
    try { if (sb) await sb.auth.signOut({ scope: "local" }); } catch (_) {}
    location.replace("index.html");
  }

  // -------------------------------------------------------------------
  // Navigation & Gate
  // -------------------------------------------------------------------
  const NAV_ITEMS = [
    { id: "dash", fr: "Tableau de bord", en: "Dashboard", shortFr: "Accueil", shortEn: "Home", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>' },
    { id: "refs", fr: "Mes filleuls", en: "Referrals", shortFr: "Filleuls", shortEn: "Referrals", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>' },
    { id: "comms", fr: "Commissions", en: "Commissions", shortFr: "Gains", shortEn: "Earnings", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.8 0-3 .9-3 2s1.2 1.8 3 2 3 .9 3 2-1.2 2-3 2c-1.5 0-2.6-.6-3-1.5M12 6v2M12 16v2"/></svg>' },
    { id: "kit", fr: "Prospection", en: "Promo kit", shortFr: "Partager", shortEn: "Share", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><path d="M15 15h6v6h-6zM12 3v18M3 12h18"/></svg>' },
    { id: "profile", fr: "Profil & Aide", en: "Profile & Help", shortFr: "Profil", shortEn: "Profile", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>' },
  ];

  function renderChrome() {
    const locked = mustChangePwd();
    if (locked && tab !== "profile") tab = "profile";

    const p = dash?.partner || {};
    const cur = NAV_ITEMS.find((x) => x.id === tab) || NAV_ITEMS[0];
    document.getElementById("prtTitle").textContent = t(cur.fr, cur.en);
    document.getElementById("prtSub").textContent = p.code ? (p.code + (p.full_name ? " · " + p.full_name : "")) : "";
    document.getElementById("prtLangBtn").textContent = lang === "en" ? "EN" : "FR";

    const unread = Number(dash?.kpis?.unread_admin_messages) || 0;
    const dot = document.getElementById("prtNotifDot");
    if (dot) { dot.textContent = String(unread); dot.hidden = unread <= 0; }

    const banner = document.getElementById("prtPwdBanner");
    if (banner) {
      banner.hidden = !locked;
      document.getElementById("prtPwdBannerTitle").textContent = t("Changement de mot de passe obligatoire", "Password change required");
      document.getElementById("prtPwdBannerDesc").textContent = t(
        "Vous utilisez le mot de passe provisoire. Pour sécuriser votre compte avant toute activité, créez votre mot de passe personnel ci-dessous.",
        "You are using the provisional password. To secure your account before any activity, set your personal password below."
      );
      document.getElementById("prtPwdBannerBtn").textContent = t("Aller aux paramètres", "Go to security settings");
    }

    const side = document.getElementById("prtNavSide");
    if (side) {
      side.innerHTML = NAV_ITEMS.map((it) => {
        const dis = locked && it.id !== "profile" ? " disabled" : "";
        const badge = it.id === "profile" && unread > 0 ? '<span class="badge">' + unread + '</span>' : "";
        return '<button type="button" data-prt-tab="' + it.id + '" class="' + (tab === it.id ? "on" : "") + '"' + dis + '><span>' + esc(t(it.fr, it.en)) + '</span>' + badge + '</button>';
      }).join("");
    }
    const bottom = document.getElementById("prtNavBottom");
    if (bottom) {
      bottom.innerHTML = NAV_ITEMS.map((it) => {
        const dis = locked && it.id !== "profile" ? " disabled" : "";
        return '<button type="button" data-prt-tab="' + it.id + '" class="' + (tab === it.id ? "on" : "") + '"' + dis + '>' + it.icon + '<span>' + esc(t(it.shortFr, it.shortEn)) + '</span></button>';
      }).join("");
    }
    document.getElementById("prtLogoutSide").textContent = t("Se déconnecter", "Sign out");
  }

  // -------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------
  function renderDash() {
    const k = dash?.kpis || {};
    const p = dash?.partner || {};
    const monthly = Array.isArray(dash?.monthly_earnings) ? dash.monthly_earnings : [];
    const maxM = Math.max(1, ...monthly.map((m) => Number(m.amount_xaf) || 0));

    const chartHtml = monthly.length
      ? '<div class="prt-chart">' + monthly.map((m) => {
          const h = Math.max(6, Math.round(((Number(m.amount_xaf) || 0) / maxM) * 86));
          return '<div class="prt-bar-col" title="' + esc(m.month + " : " + fmtMoney(m.amount_xaf)) + '"><div class="prt-bar" style="height:' + h + 'px"></div><span class="prt-bar-lbl">' + esc(String(m.month).slice(5)) + '</span></div>';
        }).join("") + '</div>'
      : '<p class="prt-muted" style="margin:6px 0 0">' + esc(t("La courbe mensuelle apparaîtra dès votre premier filleul abonné.", "The monthly chart will appear after your first paid referral.")) + '</p>';

    const reqBanner = p.payout_requested_at
      ? '<div class="prt-ok" style="margin-top:0">' + esc(t("Demande de versement envoyée le ", "Payout request sent on ")) + esc(fmtDate(p.payout_requested_at, true)) + ' · ' + esc(t("En cours de traitement par l’administration.", "Being processed by administration.")) + '</div>'
      : '';

    return (
      '<div class="prt-hero">' +
        '<span class="prt-hero-lbl">' + esc(t("Solde disponible à encaisser", "Available balance")) + '</span>' +
        '<strong class="prt-hero-val">' + esc(fmtMoney(k.due_xaf)) + '</strong>' +
        '<div class="prt-hero-sub">' +
          '<span>' + esc(t("Code partenaire", "Partner code")) + ' : <b>' + esc(p.code) + '</b></span>' +
          (Number(k.due_xaf) > 0 && !p.payout_requested_at
            ? '<button type="button" class="prt-btn sm primary" data-prt-act="request-payout">' + esc(t("Demander un versement", "Request payout")) + '</button>'
            : '') +
        '</div>' +
      '</div>' +
      reqBanner +
      '<div class="prt-kpis">' +
        '<div class="prt-kpi"><span>' + esc(t("En attente (14 j)", "Pending (14d)")) + '</span><strong>' + esc(fmtMoney(k.pending_xaf)) + '</strong><small>' + esc(t("Délai de validation", "Hold period")) + '</small></div>' +
        '<div class="prt-kpi"><span>' + esc(t("Déjà payées", "Already paid")) + '</span><strong style="color:var(--pos)">' + esc(fmtMoney(k.paid_xaf)) + '</strong><small>' + esc(t("Total versé", "Paid out")) + '</small></div>' +
        '<div class="prt-kpi"><span>' + esc(t("Total gagné", "Total earned")) + '</span><strong>' + esc(fmtMoney(k.total_earned_xaf)) + '</strong><small>' + esc(t("Cumul historique", "All-time")) + '</small></div>' +
      '</div>' +
      '<div class="prt-card">' +
        '<h2><span>' + esc(t("Mes filleuls", "My referrals")) + ' (' + esc(k.total_referrals || 0) + ')</span><button type="button" class="prt-btn sm" data-prt-tab="refs">' + esc(t("Voir la liste", "View list")) + '</button></h2>' +
        '<div class="prt-kpis">' +
          '<div class="prt-kpi"><span>' + esc(t("Actifs", "Active")) + '</span><strong style="color:var(--pos)">' + esc(k.active_referrals || 0) + '</strong><small>G1 : ' + esc(k.g1_count || 0) + ' (20%)</small></div>' +
          '<div class="prt-kpi"><span>' + esc(t("En essai", "In trial")) + '</span><strong style="color:var(--warn)">' + esc(k.trial_referrals || 0) + '</strong><small>G2 : ' + esc(k.g2_count || 0) + ' (5%)</small></div>' +
          '<div class="prt-kpi"><span>' + esc(t("Expirés", "Expired")) + '</span><strong>' + esc(k.expired_referrals || 0) + '</strong><small>G3 : ' + esc(k.g3_count || 0) + ' (3%)</small></div>' +
        '</div>' +
      '</div>' +
      '<div class="prt-card"><h2>' + esc(t("Évolution mensuelle des commissions", "Monthly commissions")) + '</h2>' + chartHtml + '</div>' +
      '<div class="prt-card">' +
        '<h2><span>' + esc(t("Partager mon lien partenaire", "Share my partner link")) + '</span><button type="button" class="prt-btn sm primary" data-prt-tab="kit">' + esc(t("Ouvrir le kit & QR", "Open kit & QR")) + '</button></h2>' +
        '<p class="prt-muted" style="margin:0">' + esc(t("Recrutez facilement grâce à votre lien personnalisé et votre QR code.", "Recruit easily using your personal link and QR code.")) + '</p>' +
      '</div>'
    );
  }

  function renderRefs() {
    const q = refsSearch.trim().toLowerCase();
    const list = refsList.filter((r) => {
      if (refsFilter === "g1" && r.generation !== 1) return false;
      if (refsFilter === "g2" && r.generation !== 2) return false;
      if (refsFilter === "g3" && r.generation !== 3) return false;
      if (["active", "trial", "expired"].includes(refsFilter) && r.effective_status !== refsFilter) return false;
      if (q && !String(r.display_name || "").toLowerCase().includes(q)) return false;
      return true;
    });

    const filters = [
      ["all", t("Tous", "All")],
      ["g1", "G1 (20%)"],
      ["g2", "G2 (5%)"],
      ["g3", "G3 (3%)"],
      ["active", t("Actifs", "Active")],
      ["trial", t("En essai", "Trial")],
      ["expired", t("Expirés", "Expired")],
    ];

    return (
      '<div class="prt-card">' +
        '<h2>' + esc(t("Mes filleuls", "My referrals")) + ' (' + list.length + ')</h2>' +
        '<div class="prt-field"><input id="prtRefSearch" type="search" placeholder="' + esc(t("Rechercher par prénom…", "Search by name…")) + '" value="' + esc(refsSearch) + '"></div>' +
        '<div class="prt-filters">' + filters.map(([v, l]) => '<button type="button" class="prt-chip' + (refsFilter === v ? " on" : "") + '" data-prt-rfilt="' + v + '">' + esc(l) + '</button>').join("") + '</div>' +
        '<p class="prt-muted" style="margin:0 0 10px">' + esc(t("Confidentialité : seules les initiales, le niveau et le statut d’abonnement sont affichés. Aucune recette ni coordonnée privée n’est visible.", "Privacy: only initials, tier and subscription status are shown. No revenue or private contact info is visible.")) + '</p>' +
        (list.length ? '<div class="prt-list">' + list.map((r) => (
          '<div class="prt-item">' +
            '<div class="prt-item-top">' +
              '<div><div class="prt-item-title">' + esc(r.display_name || "Chauffeur") + '</div>' +
              '<div class="prt-item-sub">G' + esc(r.generation) + ' (' + esc(r.rate_pct) + '%) · ' + esc(t("Inscrit le", "Joined")) + ' ' + esc(fmtDate(r.joined_at, false)) + '</div></div>' +
              '<span class="prt-pill ' + esc(r.effective_status) + '">' + esc(statusLabel(r.effective_status)) + '</span>' +
            '</div>' +
            '<div class="prt-meta">' +
              '<span>' + esc(t("Commissions générées", "Commissions")) + ' : <b style="color:var(--pos)">' + esc(fmtMoney(r.commissions_xaf)) + '</b></span>' +
              (r.commission_window_ends_at ? '<span>' + esc(t("Fin fenêtre 12 mois", "12-mo window ends")) + ' : <b>' + esc(fmtDate(r.commission_window_ends_at, false)) + '</b></span>' : '') +
            '</div>' +
          '</div>'
        )).join("") + '</div>' : '<p class="prt-muted">' + esc(t("Aucun filleul dans ce filtre.", "No referrals in this filter.")) + '</p>') +
      '</div>'
    );
  }

  function renderComms() {
    const k = dash?.kpis || {};
    const p = dash?.partner || {};
    const list = commsList.filter((c) => commsFilter === "all" || c.effective_status === commsFilter);
    const payouts = commsList.filter((c) => c.effective_status === "paid");

    return (
      '<div class="prt-kpis">' +
        '<div class="prt-kpi"><span>' + esc(t("Solde disponible", "Available")) + '</span><strong style="color:var(--warn)">' + esc(fmtMoney(k.due_xaf)) + '</strong></div>' +
        '<div class="prt-kpi"><span>' + esc(t("En attente 14 j", "Pending 14d")) + '</span><strong>' + esc(fmtMoney(k.pending_xaf)) + '</strong></div>' +
        '<div class="prt-kpi"><span>' + esc(t("Déjà versées", "Paid")) + '</span><strong style="color:var(--pos)">' + esc(fmtMoney(k.paid_xaf)) + '</strong></div>' +
      '</div>' +
      '<div class="prt-card">' +
        '<h2><span>' + esc(t("Actions & versements", "Actions & payouts")) + '</span></h2>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
          '<button type="button" class="prt-btn primary" data-prt-act="request-payout"' + ((Number(k.due_xaf) <= 0 || p.payout_requested_at) ? " disabled" : "") + '>' + esc(p.payout_requested_at ? t("Demande en cours", "Request pending") : t("Demander un versement", "Request payout")) + '</button>' +
          '<button type="button" class="prt-btn navy" data-prt-act="export-pdf">' + esc(t("Relevé PDF / Imprimer", "Statement PDF / Print")) + '</button>' +
          '<button type="button" class="prt-btn" data-prt-act="export-csv">' + esc(t("Export CSV", "Export CSV")) + '</button>' +
        '</div>' +
        (p.payout_requested_at ? '<p class="prt-muted" style="margin:8px 0 0">' + esc(t("Demande enregistrée le ", "Request sent on ")) + esc(fmtDate(p.payout_requested_at, true)) + '.</p>' : '') +
      '</div>' +
      '<div class="prt-card">' +
        '<h2><span>' + esc(t("Historique des commissions", "Commissions history")) + ' (' + list.length + ')</span></h2>' +
        '<div class="prt-filters">' + [["all", t("Toutes", "All")], ["pending", t("Attente 14 j", "Pending")], ["due", t("Dues", "Due")], ["paid", t("Payées", "Paid")], ["cancelled", t("Annulées", "Cancelled")]].map(([v, l]) =>
          '<button type="button" class="prt-chip' + (commsFilter === v ? " on" : "") + '" data-prt-cfilt="' + v + '">' + esc(l) + '</button>').join("") +
        '</div>' +
        (list.length ? '<div class="prt-list">' + list.map((c) => (
          '<div class="prt-item">' +
            '<div class="prt-item-top">' +
              '<div><div class="prt-item-title">' + esc(fmtMoney(c.commission_xaf)) + ' · G' + esc(c.generation) + ' (' + esc(Math.round((Number(c.rate_applied) || 0) * 100)) + '%)</div>' +
              '<div class="prt-item-sub">' + esc(t("Filleul", "Referral")) + ' : ' + esc(c.referred_label) + ' · ' + esc(fmtDate(c.created_at, false)) + '</div></div>' +
              '<span class="prt-pill ' + esc(c.effective_status) + '">' + esc(statusLabel(c.effective_status)) + '</span>' +
            '</div>' +
            '<div class="prt-meta">' +
              '<span>' + esc(t("Payable dès", "Payable from")) + ' : <b>' + esc(fmtDate(c.payable_at, false)) + '</b></span>' +
              (c.paid_out_at ? '<span>' + esc(t("Versée le", "Paid on")) + ' : <b>' + esc(fmtDate(c.paid_out_at, false)) + '</b> · ' + esc(methodLabel(c.payout_method)) + (c.payout_ref ? " (" + esc(c.payout_ref) + ")" : "") + '</span>' : '') +
            '</div>' +
          '</div>'
        )).join("") + '</div>' : '<p class="prt-muted">' + esc(t("Aucune commission dans ce filtre.", "No commissions in this filter.")) + '</p>') +
      '</div>' +
      (payouts.length ? '<div class="prt-card"><h2>' + esc(t("Versements reçus", "Payouts received")) + ' (' + payouts.length + ')</h2><div class="prt-list">' +
        payouts.map((c) => '<div class="prt-item"><div class="prt-item-top"><b>' + esc(fmtMoney(c.commission_xaf)) + '</b><span class="prt-muted">' + esc(fmtDate(c.paid_out_at, false)) + '</span></div><div class="prt-item-sub">' + esc(methodLabel(c.payout_method)) + (c.payout_ref ? " · " + esc(c.payout_ref) : "") + '</div></div>').join("") +
      '</div></div>' : '')
    );
  }

  function renderKit() {
    const p = dash?.partner || {};
    const code = p.code || "—";
    const refUrl = APP_URL + "?ref=" + encodeURIComponent(code);
    const waText = t(
      "Rejoins FinTrack Pro pour mieux suivre tes recettes et dépenses VTC ! Inscris-toi ici avec mon code partenaire (" + code + ") : " + refUrl,
      "Join FinTrack Pro to track your ride-hailing income and expenses! Sign up with my partner code (" + code + "): " + refUrl
    );
    const qrSvg = buildQrSvg(refUrl);

    return (
      '<div class="prt-card">' +
        '<h2>' + esc(t("Votre code & lien de parrainage", "Your referral code & link")) + '</h2>' +
        '<div class="prt-code-box">' +
          '<div><div class="prt-muted">' + esc(t("Code partenaire officiel", "Official partner code")) + '</div><div class="prt-code-val">' + esc(code) + '</div></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" class="prt-btn primary" data-prt-act="copy-code">' + esc(t("Copier le code", "Copy code")) + '</button>' +
            '<button type="button" class="prt-btn navy" data-prt-act="copy-link">' + esc(t("Copier le lien", "Copy link")) + '</button>' +
          '</div>' +
        '</div>' +
        '<p class="prt-muted" style="margin:10px 0 12px;word-break:break-all"><b>' + esc(refUrl) + '</b></p>' +
        '<a class="prt-btn primary block" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(waText) + '">' + esc(t("Partager sur WhatsApp", "Share on WhatsApp")) + '</a>' +
      '</div>' +
      '<div class="prt-card">' +
        '<h2>' + esc(t("QR code à faire scanner", "QR code to scan")) + '</h2>' +
        '<div class="prt-qr-wrap">' + (qrSvg || '<p class="prt-muted">—</p>') +
          '<div class="prt-muted" style="text-align:center">' + esc(t("Faites scanner ce code par un chauffeur pour ouvrir directement la page d’inscription avec votre code pré-rempli.", "Have a driver scan this code to open sign-up with your code pre-filled.")) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="prt-card">' +
        '<h2>' + esc(t("Barème des commissions (12 mois)", "Commission rates (12 months)")) + '</h2>' +
        '<div class="prt-rates">' +
          '<div class="prt-rate"><strong>20%</strong><span>G1 · ' + esc(t("Directs", "Direct")) + '</span></div>' +
          '<div class="prt-rate"><strong>5%</strong><span>G2 · ' + esc(t("2e niveau", "Tier 2")) + '</span></div>' +
          '<div class="prt-rate"><strong>3%</strong><span>G3 · ' + esc(t("3e niveau", "Tier 3")) + '</span></div>' +
        '</div>' +
        '<p class="prt-muted" style="margin:10px 0 0">' + esc(t("Les commissions courent pendant 12 mois à partir du premier abonnement payant de chaque chauffeur et deviennent payables après 14 jours.", "Commissions apply for 12 months from each driver's first paid plan and become payable after a 14-day hold.")) + '</p>' +
      '</div>'
    );
  }

  function renderProfile() {
    const p = dash?.partner || {};
    const locked = mustChangePwd();

    const securityCard =
      '<div class="prt-card" id="prtSecurityCard"' + (locked ? ' style="border:2px solid var(--gold)"' : '') + '>' +
        '<h2><span>' + esc(t("Sécurité — Mot de passe", "Security — Password")) + '</span>' +
          (locked ? '<span class="prt-pill trial">' + esc(t("Action requise", "Required")) + '</span>' : '<span class="prt-pill active">' + esc(t("Sécurisé", "Secured")) + '</span>') +
        '</h2>' +
        '<p class="prt-muted" style="margin:0 0 12px">' + esc(locked
          ? t("Choisissez un nouveau mot de passe personnel différent de votre mot de passe provisoire (au moins 8 caractères).", "Choose a new personal password different from your provisional password (at least 8 characters).")
          : t("Vous pouvez modifier votre mot de passe à tout moment ci-dessous (au moins 8 caractères).", "You can update your password anytime below (at least 8 characters).")) + '</p>' +
        '<form id="prtPwdForm">' +
          '<div class="prt-field"><label for="prtNewPwd">' + esc(t("Nouveau mot de passe", "New password")) + '</label><input id="prtNewPwd" type="password" autocomplete="new-password" minlength="8" required placeholder="' + esc(t("Minimum 8 caractères", "At least 8 characters")) + '"></div>' +
          '<div class="prt-field"><label for="prtNewPwd2">' + esc(t("Confirmer le nouveau mot de passe", "Confirm new password")) + '</label><input id="prtNewPwd2" type="password" autocomplete="new-password" minlength="8" required placeholder="' + esc(t("Saisir à nouveau", "Re-enter password")) + '"></div>' +
          '<button type="submit" class="prt-btn primary block" id="prtPwdSaveBtn">' + esc(t("Enregistrer mon nouveau mot de passe", "Save my new password")) + '</button>' +
        '</form>' +
        '<div id="prtPwdMsg"></div>' +
      '</div>';

    if (locked) {
      return securityCard;
    }

    const payoutCard =
      '<div class="prt-card">' +
        '<h2>' + esc(t("Mes coordonnées de versement", "My payout details")) + '</h2>' +
        '<form id="prtPayoutForm">' +
          '<div class="prt-field"><label for="prtPayMethod">' + esc(t("Mode de paiement préféré", "Preferred payout method")) + '</label>' +
            '<select id="prtPayMethod">' +
              [["mobile_money", "Mobile Money"], ["orange_money", "Orange Money"], ["mtn_momo", "MTN MoMo"], ["bank", t("Virement bancaire", "Bank transfer")], ["cash", t("Espèces", "Cash")]]
                .map(([v, l]) => '<option value="' + v + '"' + (p.payout_method === v ? " selected" : "") + '>' + esc(l) + '</option>').join("") +
            '</select></div>' +
          '<div class="prt-row-2">' +
            '<div class="prt-field"><label for="prtPayAccount">' + esc(t("Numéro / Compte", "Number / Account")) + '</label><input id="prtPayAccount" value="' + esc(p.payout_account || "") + '" placeholder="' + esc(t("Numéro Mobile Money ou IBAN", "Mobile Money number or account")) + '"></div>' +
            '<div class="prt-field"><label for="prtPayHolder">' + esc(t("Nom du titulaire", "Account holder")) + '</label><input id="prtPayHolder" value="' + esc(p.payout_holder || "") + '" placeholder="' + esc(t("Ex. Jean Dupont", "E.g. John Doe")) + '"></div>' +
          '</div>' +
          '<div class="prt-field"><label for="prtPhone">' + esc(t("Téléphone de contact", "Contact phone")) + '</label><input id="prtPhone" type="tel" inputmode="tel" value="' + esc(p.phone || "") + '" placeholder="' + esc(t("Numéro sans indicatif", "Number without dial code")) + '"></div>' +
          '<button type="submit" class="prt-btn navy block">' + esc(t("Enregistrer mes coordonnées", "Save payout details")) + '</button>' +
        '</form>' +
        '<div id="prtPayoutMsg"></div>' +
      '</div>';

    const supportCard =
      '<div class="prt-card">' +
        '<h2>' + esc(t("Contacter l’administration", "Contact administration")) + '</h2>' +
        '<div class="prt-msgs" id="prtMsgsBox">' +
          (msgsList.length ? msgsList.map((m) =>
            '<div class="prt-msg ' + esc(m.sender_type === "admin" ? "admin" : "user") + '">' + esc(m.body) + '<small>' + esc(fmtDate(m.created_at, true)) + '</small></div>'
          ).join("") : '<p class="prt-muted">' + esc(t("Aucun message pour le moment. Écrivez-nous si vous avez une question sur vos filleuls ou versements.", "No messages yet. Write to us if you have questions about your referrals or payouts.")) + '</p>') +
        '</div>' +
        '<form id="prtMsgForm" style="display:flex;gap:8px">' +
          '<input id="prtMsgInput" style="flex:1;padding:10px 12px;border:1.5px solid var(--line);border-radius:11px;background:var(--bg)" placeholder="' + esc(t("Votre message…", "Your message…")) + '" required>' +
          '<button type="submit" class="prt-btn primary">' + esc(t("Envoyer", "Send")) + '</button>' +
        '</form>' +
      '</div>';

    return securityCard + payoutCard + supportCard;
  }

  function renderContent() {
    const root = document.getElementById("prtContent");
    if (!root) return;
    phoneApi = null;
    if (tab === "dash") root.innerHTML = renderDash();
    else if (tab === "refs") root.innerHTML = renderRefs();
    else if (tab === "comms") root.innerHTML = renderComms();
    else if (tab === "kit") root.innerHTML = renderKit();
    else root.innerHTML = renderProfile();
    bindViewHandlers();
  }

  function bindViewHandlers() {
    // Search referrals
    const srch = document.getElementById("prtRefSearch");
    if (srch) {
      srch.addEventListener("input", () => {
        refsSearch = srch.value;
        const pos = srch.selectionStart;
        renderContent();
        const again = document.getElementById("prtRefSearch");
        if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) {} }
      });
    }

    // Phone picker in profile
    const phEl = document.getElementById("prtPhone");
    if (phEl && window.FinTrackPhone) {
      phoneApi = window.FinTrackPhone.attach(phEl, {
        defaultIso: (dash?.partner?.country_code) || undefined,
      });
    }

    // Forced or voluntary password change
    document.getElementById("prtPwdForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const p1 = document.getElementById("prtNewPwd").value;
      const p2 = document.getElementById("prtNewPwd2").value;
      const msg = document.getElementById("prtPwdMsg");
      const btn = document.getElementById("prtPwdSaveBtn");
      if (msg) msg.innerHTML = "";
      if (/^(\d)\1+$/.test(p1)) {
        if (msg) msg.innerHTML = '<div class="prt-err">' + esc(t("Choisissez un mot de passe plus sûr (pas de suite répétée ni de mot de passe provisoire).", "Choose a stronger password (no repeated digits or provisional password).")) + '</div>';
        return;
      }
      if (p1.length < 8) {
        if (msg) msg.innerHTML = '<div class="prt-err">' + esc(t("Minimum 8 caractères.", "At least 8 characters.")) + '</div>';
        return;
      }
      if (p1 !== p2) {
        if (msg) msg.innerHTML = '<div class="prt-err">' + esc(t("Les deux mots de passe ne correspondent pas.", "Passwords do not match.")) + '</div>';
        return;
      }
      btn.disabled = true;
      try {
        const { error: uErr } = await sb.auth.updateUser({ password: p1 });
        if (uErr) throw uErr;
        const { error: rErr } = await sb.rpc("fintrack_partner_mark_password_changed");
        if (rErr) throw rErr;
        toast(t("Mot de passe modifié ✓ Votre espace est débloqué !", "Password updated! Your space is unlocked."));
        await loadAll();
        tab = "dash";
        renderChrome();
        renderContent();
      } catch (err) {
        if (msg) msg.innerHTML = '<div class="prt-err">' + esc(err.message || t("Impossible de modifier le mot de passe.", "Could not update password.")) + '</div>';
      } finally {
        btn.disabled = false;
      }
    });

    // Payout info save
    document.getElementById("prtPayoutForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = document.getElementById("prtPayoutMsg");
      const fullPhone = phoneApi ? phoneApi.getFullPhone() : (document.getElementById("prtPhone")?.value || "");
      const cc = phoneApi ? phoneApi.getCountry().iso : (dash?.partner?.country_code || "");
      try {
        const { error } = await sb.rpc("fintrack_partner_update_payout_info", {
          p_payout_method: document.getElementById("prtPayMethod").value,
          p_payout_account: document.getElementById("prtPayAccount").value.trim(),
          p_payout_holder: document.getElementById("prtPayHolder").value.trim(),
          p_phone: fullPhone || null,
          p_whatsapp: fullPhone || null,
          p_country_code: cc || null,
        });
        if (error) throw error;
        toast(t("Coordonnées enregistrées ✓", "Payout details saved"));
        if (msg) msg.innerHTML = '<div class="prt-ok">' + esc(t("Coordonnées enregistrées.", "Saved.")) + '</div>';
        await loadDashboard();
      } catch (err) {
        if (msg) msg.innerHTML = '<div class="prt-err">' + esc(err.message) + '</div>';
      }
    });

    // Support message send
    document.getElementById("prtMsgForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = document.getElementById("prtMsgInput");
      const body = (inp?.value || "").trim();
      if (!body) return;
      try {
        const { error } = await sb.rpc("fintrack_partner_send_message", { p_body: body });
        if (error) throw error;
        inp.value = "";
        await loadMessages();
        renderContent();
        toast(t("Message envoyé à l’administration", "Message sent to admin"));
      } catch (err) {
        toast(err.message || t("Envoi impossible", "Send failed"));
      }
    });
  }

  // -------------------------------------------------------------------
  // Data loading
  // -------------------------------------------------------------------
  async function loadDashboard() {
    const { data, error } = await sb.rpc("fintrack_partner_dashboard");
    if (error) throw error;
    dash = data;
  }
  async function loadMessages() {
    const { data, error } = await sb.rpc("fintrack_partner_list_messages");
    if (!error && Array.isArray(data)) msgsList = data;
  }
  async function loadAll() {
    await loadDashboard();
    if (!mustChangePwd()) {
      const [rRes, cRes] = await Promise.all([
        sb.rpc("fintrack_partner_list_referrals"),
        sb.rpc("fintrack_partner_list_commissions"),
      ]);
      if (!rRes.error && Array.isArray(rRes.data)) refsList = rRes.data;
      if (!cRes.error && Array.isArray(cRes.data)) commsList = cRes.data;
    }
    await loadMessages();
  }

  function renderNotifications() {
    const body = document.getElementById("prtNotifBody");
    if (!body) return;
    const notes = [];
    if (mustChangePwd()) notes.push(t("Veuillez changer votre mot de passe provisoire dans Profil & Aide.", "Please change your provisional password in Profile & Help."));
    if (Number(dash?.kpis?.due_xaf) > 0) notes.push(t("Vous avez un solde disponible de ", "Available balance: ") + fmtMoney(dash.kpis.due_xaf));
    if (Number(dash?.kpis?.unread_admin_messages) > 0) notes.push(t("Nouvelle réponse de l’administration dans Profil & Aide.", "New reply from administration in Profile & Help."));
    if (dash?.partner?.payout_requested_at) notes.push(t("Demande de versement en cours de traitement.", "Payout request is being processed."));
    body.innerHTML = notes.length
      ? notes.map((n) => '<div class="prt-item" style="margin-bottom:8px">' + esc(n) + '</div>').join("")
      : '<p class="prt-muted" style="margin:0">' + esc(t("Aucune notification.", "No notifications.")) + '</p>';
  }

  // Global event delegation
  document.addEventListener("click", async (ev) => {
    const tabBtn = ev.target.closest("[data-prt-tab]");
    if (tabBtn) {
      const next = tabBtn.getAttribute("data-prt-tab");
      if (mustChangePwd() && next !== "profile") {
        toast(t("Changez d’abord votre mot de passe provisoire.", "Change your provisional password first."));
        return;
      }
      tab = next;
      renderChrome();
      renderContent();
      return;
    }
    const rfilt = ev.target.closest("[data-prt-rfilt]");
    if (rfilt) { refsFilter = rfilt.getAttribute("data-prt-rfilt"); renderContent(); return; }
    const cfilt = ev.target.closest("[data-prt-cfilt]");
    if (cfilt) { commsFilter = cfilt.getAttribute("data-prt-cfilt"); renderContent(); return; }
    if (ev.target.closest("[data-prt-close]")) { closeModal(); return; }

    const actBtn = ev.target.closest("[data-prt-act]");
    if (!actBtn) return;
    const act = actBtn.getAttribute("data-prt-act");
    const p = dash?.partner || {};
    const refUrl = APP_URL + "?ref=" + encodeURIComponent(p.code || "");

    if (act === "copy-code") {
      try { await navigator.clipboard.writeText(p.code || ""); toast(t("Code copié !", "Code copied!")); } catch (_) { toast(p.code || ""); }
    } else if (act === "copy-link") {
      try { await navigator.clipboard.writeText(refUrl); toast(t("Lien copié !", "Link copied!")); } catch (_) { toast(refUrl); }
    } else if (act === "export-csv") {
      downloadCsv("fintrack-commissions-" + String(p.code || "partenaire").toLowerCase() + ".csv",
        ["Date", "Filleul", "Niveau", "Taux", "Commission_XAF", "Statut", "Payee_le", "Ref"],
        commsList.map((c) => [c.created_at, c.referred_label, "G" + c.generation, c.rate_applied, c.commission_xaf, c.effective_status, c.paid_out_at || "", c.payout_ref || ""]));
    } else if (act === "export-pdf") {
      downloadStatementHtml();
    } else if (act === "request-payout") {
      const due = Number(dash?.kpis?.due_xaf) || 0;
      openModal(t("Demander un versement", "Request payout"),
        '<p class="prt-muted">' + esc(t("Solde disponible : ", "Available balance: ")) + '<b>' + esc(fmtMoney(due)) + '</b></p>' +
        (p.payout_account ? '<p class="prt-muted">' + esc(methodLabel(p.payout_method)) + ' · <b>' + esc(p.payout_account) + '</b> (' + esc(p.payout_holder || "") + ')</p>' : '<div class="prt-err">' + esc(t("Pensez à renseigner vos coordonnées de versement dans Profil & Aide.", "Remember to set your payout details in Profile & Help.")) + '</div>') +
        '<form id="prtReqForm">' +
          '<div class="prt-field"><label>' + esc(t("Message / précision (facultatif)", "Note (optional)")) + '</label><textarea name="note" maxlength="300"></textarea></div>' +
          '<button type="submit" class="prt-btn primary block">' + esc(t("Envoyer la demande", "Send request")) + '</button>' +
        '</form><div id="prtReqMsg"></div>'
      );
      document.getElementById("prtReqForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const note = String(new FormData(e.currentTarget).get("note") || "");
        try {
          const { error } = await sb.rpc("fintrack_partner_request_payout", { p_note: note });
          if (error) throw error;
          toast(t("Demande de versement envoyée !", "Payout request sent!"));
          closeModal();
          await loadAll();
          renderChrome();
          renderContent();
        } catch (err) {
          document.getElementById("prtReqMsg").innerHTML = '<div class="prt-err">' + esc(err.message) + '</div>';
        }
      });
    }
  });

  document.getElementById("prtPwdBannerBtn")?.addEventListener("click", () => {
    tab = "profile";
    renderChrome();
    renderContent();
    document.getElementById("prtNewPwd")?.focus();
  });
  document.getElementById("prtLangBtn")?.addEventListener("click", () => {
    lang = lang === "en" ? "fr" : "en";
    try { localStorage.setItem("vtc_proto_v1_lang", lang); } catch (_) {}
    renderChrome();
    renderContent();
  });
  document.getElementById("prtNotifBtn")?.addEventListener("click", () => {
    const pan = document.getElementById("prtNotifPanel");
    if (!pan) return;
    pan.hidden = !pan.hidden;
    if (!pan.hidden) renderNotifications();
  });
  document.getElementById("prtNotifClose")?.addEventListener("click", () => {
    document.getElementById("prtNotifPanel").hidden = true;
  });
  document.getElementById("prtRefreshBtn")?.addEventListener("click", async () => {
    try {
      await loadAll();
      renderChrome();
      renderContent();
      toast(t("Données actualisées", "Data refreshed"));
    } catch (err) {
      toast(err.message || t("Actualisation impossible", "Refresh failed"));
    }
  });
  function askLogout() {
    openModal(t("Se déconnecter ?", "Sign out?"),
      '<p class="prt-muted">' + esc(t("Vous devrez saisir votre e-mail et votre mot de passe pour revenir.", "You will need your email and password to sign back in.")) + '</p>' +
      '<div style="display:grid;gap:8px;margin-top:12px">' +
        '<button type="button" class="prt-btn danger block" id="prtConfirmLogout">' + esc(t("Se déconnecter", "Sign out")) + '</button>' +
        '<button type="button" class="prt-btn block" data-prt-close>' + esc(t("Rester", "Stay")) + '</button>' +
      '</div>'
    );
    document.getElementById("prtConfirmLogout")?.addEventListener("click", performLogout);
  }
  document.getElementById("prtLogoutBtn")?.addEventListener("click", askLogout);
  document.getElementById("prtLogoutSide")?.addEventListener("click", askLogout);

  // -------------------------------------------------------------------
  // Bootstrap (AUCUNE 2FA requise pour l'Espace Partenaire)
  // -------------------------------------------------------------------
  function showGateError(title, desc) {
    document.getElementById("prtShell").hidden = true;
    document.getElementById("prtGate").hidden = false;
    document.getElementById("prtGateBody").innerHTML =
      '<h1>' + esc(title) + '</h1><p>' + esc(desc) + '</p>' +
      '<button type="button" class="prt-btn navy block" id="prtBackLogin">' + esc(t("Retour à la connexion", "Back to sign in")) + '</button>';
    document.getElementById("prtBackLogin")?.addEventListener("click", performLogout);
  }

  async function boot() {
    try {
      if (!window.supabase || !window.supabase.createClient) {
        showGateError(t("Chargement impossible", "Unable to load"), t("Vérifiez votre connexion Internet et rechargez la page.", "Check your internet connection and reload."));
        return;
      }
      sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      });
      const { data, error } = await sb.auth.getSession();
      if (error || !data?.session) {
        location.replace("index.html");
        return;
      }
      session = data.session;

      await loadAll();
      try { localStorage.setItem(SPACE_KEY, "partner"); } catch (_) {}

      document.getElementById("prtGate").hidden = true;
      document.getElementById("prtShell").hidden = false;
      if (mustChangePwd()) tab = "profile";
      renderChrome();
      renderContent();
    } catch (err) {
      const m = String(err && err.message || "");
      if (/PARTNER_ACCESS_SUSPENDED/i.test(m)) {
        showGateError(t("Accès partenaire suspendu", "Partner access suspended"), t("Votre accès partenaire est temporairement suspendu par l’administration FinTrack Pro.", "Your partner access is temporarily suspended by FinTrack Pro administration."));
      } else if (/PARTNER_ACCESS_DENIED/i.test(m)) {
        showGateError(t("Accès réservé aux partenaires", "Partners only"), t("Ce compte n’est pas rattaché à un profil partenaire actif.", "This account is not linked to an active partner profile."));
      } else {
        showGateError(t("Erreur de chargement", "Loading error"), m || t("Assurez-vous que fintrack-partner-step9.sql a été exécuté sur Supabase.", "Ensure fintrack-partner-step9.sql has been executed on Supabase."));
      }
    }
  }

  boot();
})();
