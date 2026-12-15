// ENG-03 Staff Desk Frontend — Moderator Board (UI-only, existing /api/cases & /api/faqs endpoints).
(() => {
  const COPY = {
    en: {
      eyebrow: "Flextalent4U internal", loginSub: "Sign in to answer worker messages.",
      username: "Username", password: "Password", loginBtn: "Log in",
      loginNotice: "Sign in with your team account.",
      searchCmd: "Search or run a command", logout: "Log out", dutyOn: "On duty", dutyOff: "Off duty",
      autoOn: "Auto replies ON", autoPaused: "Auto replies PAUSED",
      modeBoard: "Board", modeFaqs: "FAQs",
      colUnassigned: "Unassigned", colMine: "Mine", colClaimedByOthers: "Claimed by others", colWaiting: "Waiting", colResolved: "Resolved",
      faqTitle: "Approved FAQ Editor", faqSearchPlaceholder: "Search card_id, intent, locale, status, text...",
      faqImportBtn: "Import JSON", faqSaveBtn: "Save FAQ", faqHistory: "Version history (old versions preserved)",
      faqNoCard: "Select an FAQ card from the list to inspect or edit.",
      backToBoard: "Back to board",
      searchPlaceholder: "Search by worker name, message, or category...", empty: "Nothing waiting here.",
      noCase: "No conversation open. Pick a card from the board.",
      claim: "Claim case", claimShort: "Claim", release: "Release", wait: "Set waiting",
      resume: "Resume", resolve: "Resolve", reopen: "Reopen", handback: "Return to automatic replies",
      replyTab: "Reply on WhatsApp", replyTabTelegram: "Reply on Telegram",
      noteTab: "Internal note (staff only)", sendReply: "Send reply", sending: "Sending...", saveNote: "Save note",
      claimToReply: "Claim this case to reply. A case has one owner at a time.",
      windowExpired: "24-hour window closed. Pick an approved template below, or switch to an internal note.",
      windowClosedNoTemplates: "Window closed. Ask the moderator to approve a template, or send an internal note.",
      sendTemplate: "Send template",
      retrySend: "Retry sending",
      details: "Details",
      history: "History", outcome: "Outcome", notResolved: "Not resolved yet", back: "Back",
      workerCard: "Worker profile", triageCard: "Case details", intakeCard: "Category details", tasksCard: "Follow-ups",
      workerFallback: "Worker", autoActor: "Auto",
      duePrefix: "Due",
      stateLabels: { open: "Open", claimed: "Claimed", waiting: "Waiting", resolved: "Resolved" },
      priorityLabels: { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" },
      waitingReasons: { worker: "Waiting on worker", internal: "Waiting on team" },
      replyStateLabels: {
        pending: "Sending", sending: "Sending", accepted: "Sent", sent: "Sent",
        delivered: "Delivered", read: "Read", failed: "Not sent", suppressed: "Cancelled", unknown: "Unconfirmed",
      },
      autoModeLabels: { human: "Team replying", auto: "Automatic replies" },
      disclosureSent: "Disclosure sent", disclosurePending: "Disclosure pending",
      optedOut: "OPTED OUT",
      reopenedPrefix: "Reopened",
      assigneeLabel: "Assigned to", unassignedOpt: "Unassigned",
      suggestedLabel: "Suggested", applyBtn: "Assign",
      resolveNeedFields: "Fill in the required fields under Details before resolving:",
      noDiagnosisNotice: "Operational sick-call details only — never record diagnosis or medical info.",
      privacyNotice: "Never enter BSN, IBAN, ID numbers, or payslip uploads here.",
      noFollowUps: "No follow-ups scheduled.",
      addBtn: "Add",
      reconcileTitle: "Unconfirmed messages",
      reconcileSub: "Check whether each message arrived before sending again.",
      markSent: "Mark as sent", markFailed: "Mark as not sent (allow retry)",
      unconfirmedAlert: "Unconfirmed messages to check",
      errConflict: "This case was just updated by someone else. Refresh the board and try again.",
      errWindowClosed: "Window closed. Ask the moderator to approve a template, or send an internal note.",
      errResolveGate: "Fill in the required fields under Details, then try resolving again.",
      errForbidden: "You do not have permission for this action. Ask a supervisor if you need access.",
      errNotFound: "This case could not be found. Pick another card from the board.",
      errGeneric: "Something went wrong. Please try again.",
      errSend: "Could not send message. Check your connection and try again.",
      errSave: "Could not save changes. Please review the fields and try again.",
      promptReassign: "Why are you reassigning this case?",
      promptRelease: "Why are you releasing this case?",
      promptReopen: "Why are you reopening this case?",
      outcomes: [
        ["answered", "Answered the question"],
        ["action_completed", "Fixed by our team"],
        ["referred", "Passed to the planner"],
        ["worker_withdrew", "No reply needed"],
        ["duplicate", "Duplicate case"],
      ],
    },
    nl: {
      eyebrow: "Flextalent4U intern", loginSub: "Log in om berichten van medewerkers te beantwoorden.",
      username: "Gebruikersnaam", password: "Wachtwoord", loginBtn: "Inloggen",
      loginNotice: "Log in met je teamaccount.",
      searchCmd: "Zoek of voer een opdracht uit", logout: "Uitloggen", dutyOn: "Dienst aan", dutyOff: "Dienst uit",
      autoOn: "Auto-antwoorden AAN", autoPaused: "Auto-antwoorden GEPAUZEERD",
      modeBoard: "Bord", modeFaqs: "FAQs",
      colUnassigned: "Niet toegewezen", colMine: "Mijn", colClaimedByOthers: "Opgepakt door anderen", colWaiting: "Wachtend", colResolved: "Afgerond",
      faqTitle: "Goedgekeurde FAQ-editor", faqSearchPlaceholder: "Zoek op card_id, intent, taal, status, tekst...",
      faqImportBtn: "JSON importeren", faqSaveBtn: "FAQ opslaan", faqHistory: "Versiegeschiedenis (oude versies bewaard)",
      faqNoCard: "Kies een FAQ-kaart uit de lijst om te bekijken of te bewerken.",
      backToBoard: "Terug naar bord",
      searchPlaceholder: "Zoek op naam, bericht of categorie...", empty: "Niets te doen hier.",
      noCase: "Geen gesprek open. Kies een kaart van het bord.",
      claim: "Oppakken", claimShort: "Oppakken", release: "Vrijgeven", wait: "Op wachten zetten",
      resume: "Hervatten", resolve: "Afronden", reopen: "Heropenen", handback: "Terug naar automatisch",
      replyTab: "Antwoord via WhatsApp", replyTabTelegram: "Antwoord via Telegram",
      noteTab: "Interne notitie (alleen team)", sendReply: "Versturen", sending: "Versturen...", saveNote: "Notitie opslaan",
      claimToReply: "Pak deze melding op om te antwoorden. Een melding heeft altijd één eigenaar.",
      windowExpired: "24-uursvenster gesloten. Kies hieronder een goedgekeurd sjabloon, of plaats een interne notitie.",
      windowClosedNoTemplates: "Venster gesloten. Vraag de moderator een sjabloon goed te keuren, of plaats een interne notitie.",
      sendTemplate: "Sjabloon versturen",
      retrySend: "Opnieuw versturen",
      details: "Details",
      history: "Geschiedenis", outcome: "Uitkomst", notResolved: "Nog niet afgerond", back: "Terug",
      workerCard: "Medewerkerprofiel", triageCard: "Meldingdetails", intakeCard: "Categoriedetails", tasksCard: "Opvolging",
      workerFallback: "Medewerker", autoActor: "Automatisch",
      duePrefix: "Deadline",
      stateLabels: { open: "Open", claimed: "Opgepakt", waiting: "Wachtend", resolved: "Afgerond" },
      priorityLabels: { urgent: "Urgent", high: "Hoog", normal: "Normaal", low: "Laag" },
      waitingReasons: { worker: "Wacht op medewerker", internal: "Wacht op team" },
      replyStateLabels: {
        pending: "Versturen", sending: "Versturen", accepted: "Verstuurd", sent: "Verstuurd",
        delivered: "Afgeleverd", read: "Gelezen", failed: "Niet verstuurd", suppressed: "Geannuleerd", unknown: "Onbevestigd",
      },
      autoModeLabels: { human: "Team antwoordt", auto: "Automatische antwoorden" },
      disclosureSent: "Intro verstuurd", disclosurePending: "Intro wacht",
      optedOut: "Afgemeld",
      reopenedPrefix: "Heropend",
      assigneeLabel: "Toegewezen aan", unassignedOpt: "Niet toegewezen",
      suggestedLabel: "Suggestie", applyBtn: "Toewijzen",
      resolveNeedFields: "Vul eerst de verplichte velden bij Details in voordat je afrondt:",
      noDiagnosisNotice: "Alleen operationele ziekmelding — nooit diagnose of medische info invoeren.",
      privacyNotice: "Voer hier nooit BSN, IBAN, ID-nummer of loonstrook in.",
      noFollowUps: "Geen opvolging gepland.",
      addBtn: "Toevoegen",
      reconcileTitle: "Onbevestigde berichten",
      reconcileSub: "Controleer eerst of elk bericht is aangekomen voordat je opnieuw verstuurt.",
      markSent: "Markeer als verstuurd", markFailed: "Markeer als niet verstuurd (opnieuw proberen)",
      unconfirmedAlert: "Onbevestigde berichten controleren",
      errConflict: "Deze melding is net door iemand anders bijgewerkt. Vernieuw het bord en probeer opnieuw.",
      errWindowClosed: "Venster gesloten. Vraag de moderator een sjabloon goed te keuren, of plaats een interne notitie.",
      errResolveGate: "Vul eerst de verplichte velden bij Details in en rond daarna af.",
      errForbidden: "Je hebt geen rechten voor deze actie. Vraag een leidinggevende om toegang.",
      errNotFound: "Deze melding is niet gevonden. Kies een andere kaart op het bord.",
      errGeneric: "Er ging iets mis. Probeer het opnieuw.",
      errSend: "Bericht versturen is niet gelukt. Controleer je verbinding en probeer opnieuw.",
      errSave: "Opslaan is niet gelukt. Controleer de velden en probeer opnieuw.",
      promptReassign: "Waarom wijs je deze melding opnieuw toe?",
      promptRelease: "Waarom geef je deze melding vrij?",
      promptReopen: "Waarom heropen je deze melding?",
      outcomes: [
        ["answered", "Vraag beantwoord"],
        ["action_completed", "Opgelost door ons team"],
        ["referred", "Doorgezet naar de planner"],
        ["worker_withdrew", "Geen antwoord nodig"],
        ["duplicate", "Dubbele melding"],
      ],
    },
  };

  const BOARD_COLUMNS = ["unassigned", "mine", "claimed_by_others", "waiting", "resolved"];
  const RAW_ID_RE = /^(?:worker:[a-z0-9_-]+|wk_[a-z0-9_-]+|conv_[a-z0-9_-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  const DEFAULT_REF_NAME_RE = /^Worker\s+(?:worker|wk_|tg_|waha_|[0-9a-f]{6,})/i;

  const state = {
    lang: "en",
    theme: window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    duty: true,
    staff: null,
    data: null,
    detail: null,
    mode: window.location.pathname === "/faqs" || window.location.hash === "#faqs" ? "faqs" : "board", // "board" | "faqs"
    search: "",
    selectedId: null,
    detailsOpen: false,
    faqData: null,
    faqSearch: "",
    selectedFaqKey: null,
    faqHistory: [],
    faqError: "",
    showFaqImport: false,
    faqImportText: "",
    composerMode: "reply",
    draft: "",
    sendingReply: false,
    pendingReplyIdemKey: null,
    showResolve: false,
    showReconcile: false,
    autosaveMsg: "",
  };

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const L = () => COPY[state.lang] || COPY.en;
  let presenceTimer = null;

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
  }

  function workerDisplayName(item) {
    const raw = String(item?.worker_profile?.display_name ?? item?.display_name ?? "").trim();
    if (!raw || RAW_ID_RE.test(raw) || DEFAULT_REF_NAME_RE.test(raw)) return L().workerFallback;
    return raw;
  }

  function actorDisplayName(actor, staffDir, workerName) {
    const raw = String(actor ?? "").trim();
    if (!raw) return L().workerFallback;
    if (raw === "system" || raw === "bot" || raw === "auto") return L().autoActor;
    const staffMatch = (staffDir || []).find((s) => s.actor === raw);
    if (staffMatch?.display_name) return staffMatch.display_name;
    if (raw.startsWith("staff-")) {
      const rest = raw.slice(6);
      return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : L().autoActor;
    }
    if (RAW_ID_RE.test(raw) || DEFAULT_REF_NAME_RE.test(raw)) return workerName || L().workerFallback;
    return raw;
  }

  function friendlyError(err, fallbackKey = "errGeneric") {
    const code = String(err?.payload?.error || err?.code || "").toLowerCase();
    if (code === "conflict" || code === "version_conflict" || code === "already_claimed") return L().errConflict;
    if (code === "window_expired") return L().errWindowClosed;
    if (code === "resolve_gate_failed") return L().errResolveGate;
    if (code === "forbidden") return L().errForbidden;
    if (code === "not_found") return L().errNotFound;
    return L()[fallbackKey] || L().errGeneric;
  }

  function showBanner(msg, isErr = false) {
    const el = $("#dkBanner");
    el.className = "dk-banner" + (isErr ? " err" : "");
    el.innerHTML = `<span>${esc(msg)}</span><button type="button" class="btn" id="dkBannerClose">OK</button>`;
    el.hidden = false;
    $("#dkBannerClose").onclick = () => { el.hidden = true; };
  }

  async function api(path, method = "GET", body) {
    const res = await fetch(path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) {
      const extra = Array.isArray(json.missing) ? ` (${json.missing.join(", ")})` : "";
      const err = new Error((json.message || json.error || `HTTP ${res.status}`) + extra);
      err.payload = json;
      throw err;
    }
    return json;
  }

  function formatWindowBadge(status, remainingMin) {
    if (status === "closed") return "24h: Closed";
    if (remainingMin == null) return "24h: Active";
    const hrs = Math.floor(remainingMin / 60);
    const mins = remainingMin % 60;
    if (status === "closing_soon") return `24h: <4h (${hrs}h ${mins}m)`;
    return `24h: ${hrs}h ${mins}m`;
  }

  function toDatetimeLocal(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }

  function channelOf(item) {
    if (item && (item.channel === "Telegram" || item.channel === "WhatsApp")) return item.channel;
    return String(item?.conversation_id || "").startsWith("conv_tg_") ? "Telegram" : "WhatsApp";
  }

  // Exact single-column assignment, precedence:
  // Resolved > Waiting > Mine > Claimed by others > Unassigned.
  // Fail-visible: never returns null for any case.
  function boardColumnOf(c, actor) {
    if (c.state === "resolved") return "resolved";
    if (c.state === "waiting" || (c.waiting_on && c.waiting_on !== "none")) return "waiting";
    if (c.state === "claimed" && actor && c.assignee === actor) return "mine";
    if (c.state === "claimed" && c.assignee && c.assignee !== actor) return "claimed_by_others";
    if (c.state === "open" && !c.assignee) return "unassigned";
    return "unassigned";
  }

  // Strip technical IDs from card preview display only (never alters stored values).
  function sanitizeCardPreview(text) {
    return String(text ?? "")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
      .replace(/\bworker:(?:tg|waha)_[a-z0-9_-]+\b/gi, "")
      .replace(/\bworker:[a-z0-9_-]+\b/gi, "")
      .replace(/\bSUP-\d+\b/gi, "")
      .replace(/\bv\d+\b/gi, "")
      .replace(/\s+/g, " ")
      .replace(/^[\s·|:,-]+|[\s·|:,-]+$/g, "")
      .trim();
  }

  function cardPreviewText(c) {
    return sanitizeCardPreview(c.summary) || sanitizeCardPreview(c.preview) || "";
  }

  function matchesSearch(c, q) {
    if (!q) return true;
    const hay = [
      workerDisplayName(c),
      channelOf(c),
      c.category || "",
      c.priority || "",
      c.state || "",
      c.summary || "",
      c.next_action_text || "",
      c.preview || "",
      c.notes_text || "",
      (c.tags || []).join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }

  function filteredCases() {
    if (!state.data) return [];
    const q = state.search.trim().toLowerCase();
    return state.data.cases.filter((c) => matchesSearch(c, q));
  }

  function startPresenceHeartbeat() {
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = setInterval(async () => {
      if (!state.staff || !state.selectedId) return;
      try {
        const res = await api(`/api/cases/${encodeURIComponent(state.selectedId)}/presence`, "POST", {});
        if (state.detail && state.detail.case.case_id === state.selectedId) {
          state.detail.active_viewers = res.active_viewers || [];
          renderCollisionBar();
        }
      } catch {
        // Ignore transient presence heartbeat errors
      }
    }, 25000);
  }

  function renderCollisionBar() {
    const bar = $("#dkCollision");
    if (!bar || !state.detail) return;
    const viewers = state.detail.active_viewers || [];
    if (!viewers.length) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.textContent = `⚠ Also viewing: ${viewers.map((v) => v.display_name).join(", ")}`;
  }

  function faqKeyOf(c) {
    return `${c.card_id}::${c.locale}`;
  }

  async function refreshFaqs(selectKey) {
    state.faqData = await api("/api/faqs");
    if (selectKey !== undefined) state.selectedFaqKey = selectKey;
    const all = state.faqData?.cards || [];
    if (state.selectedFaqKey && !all.some((c) => faqKeyOf(c) === state.selectedFaqKey)) {
      state.selectedFaqKey = all[0] ? faqKeyOf(all[0]) : null;
    } else if (!state.selectedFaqKey && all[0]) {
      const firstConflict = all.find((c) => c.conflict);
      state.selectedFaqKey = faqKeyOf(firstConflict || all[0]);
    }
    const sel = all.find((c) => faqKeyOf(c) === state.selectedFaqKey) || null;
    if (sel) {
      const h = await api(`/api/faqs/${encodeURIComponent(sel.card_id)}/${encodeURIComponent(sel.locale)}/history`);
      state.faqHistory = h.history || [];
    } else {
      state.faqHistory = [];
    }
    render();
  }

  async function refreshAll(selectId) {
    const prevId = state.selectedId;
    state.data = await api("/api/cases");
    if (selectId !== undefined) state.selectedId = selectId;
    const rows = filteredCases();
    if (state.selectedId && !state.data.cases.some((c) => c.case_id === state.selectedId)) {
      state.selectedId = rows[0]?.case_id ?? null;
    } else if (!state.selectedId && rows[0]) {
      state.selectedId = rows[0].case_id;
    }
    if (state.selectedId !== prevId) {
      state.detailsOpen = false;
    }
    state.detail = state.selectedId ? await api(`/api/cases/${encodeURIComponent(state.selectedId)}`) : null;
    if (state.mode === "faqs" || !state.faqData) {
      await refreshFaqs(state.selectedFaqKey ?? undefined);
      return;
    }
    render();
  }

  function renderBoardCardHtml(c, col) {
    const isLate = c.due_at && Date.parse(c.due_at) < Date.now() && c.state !== "resolved";
    const dueText = c.due_at ? new Date(c.due_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    const channel = channelOf(c);
    const winClass = c.window_status === "closed" ? "p-closed" : c.window_status === "closing_soon" ? "p-closing_soon" : "p-open";
    const winLabel = channel === "Telegram" ? "No 24h limit" : formatWindowBadge(c.window_status, c.window_remaining_minutes);
    const name = workerDisplayName(c);
    const stateLbl = L().stateLabels[c.state] || c.state;
    const prioLbl = L().priorityLabels[c.priority] || c.priority;
    const waitReason = c.waiting_on && c.waiting_on !== "none" ? (L().waitingReasons[c.waiting_on] || c.waiting_on) : "";
    const isUnassigned = col === "unassigned" && c.state === "open" && !c.assignee;
    const previewText = cardPreviewText(c);

    return `
      <div role="listitem" class="dk-board-card" data-id="${esc(c.case_id)}" aria-current="${c.case_id === state.selectedId}" tabindex="0">
        <div class="dk-r1">
          <span style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">
            <span class="dk-pill p-ch-${channel.toLowerCase()}">${esc(channel)}</span>
            <span class="dk-pill p-${esc(c.priority)}">${esc(prioLbl)}</span>
          </span>
          <span class="dk-pill ${winClass}">${esc(winLabel)}</span>
        </div>
        <b>${esc(name)}</b>
        ${previewText ? `<span class="dk-prev">${esc(previewText)}</span>` : ""}
        <div class="dk-card-foot">
          <span class="dk-meta">
            <span>${esc(stateLbl)}</span>
            ${waitReason ? `<span class="dk-pill p-human">${esc(waitReason)}</span>` : ""}
            ${dueText ? `<span class="dk-pill dk-due ${isLate ? "late" : ""}">${esc(L().duePrefix)} ${esc(dueText)}</span>` : ""}
          </span>
          ${isUnassigned ? `<button type="button" class="btn btn-p dk-card-claim" data-card-claim="${esc(c.case_id)}" data-version="${c.version}">${esc(L().claimShort)}</button>` : ""}
        </div>
      </div>`;
  }

  function render() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const v = L()[el.dataset.i18n];
      if (typeof v === "string") el.textContent = v;
    });
    document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === state.lang)));

    $("#dkLogin").hidden = Boolean(state.staff);
    $("#dkApp").hidden = !state.staff;
    $("#dkApp").dataset.mode = state.mode;
    if (!state.staff || !state.data) return;

    const ctrl = state.data.automation_control;
    const ksBtn = $("#dkKillSwitch");
    ksBtn.textContent = ctrl.automation_enabled ? L().autoOn : L().autoPaused;
    ksBtn.className = "dk-ks" + (ctrl.automation_enabled ? "" : " off");
    ksBtn.disabled = !state.staff.canManageKillSwitch;

    $("#dkDuty").setAttribute("aria-checked", String(state.duty));
    $("#dkDutyLbl").textContent = state.duty ? L().dutyOn : L().dutyOff;
    $("#dkMe").innerHTML = `<b>${esc(state.staff.displayName)}</b><small>${esc(state.lang === "nl" ? state.staff.roleNl : state.staff.roleEn)}</small>`;

    // Top bar: no duplicated counts (board headers carry column counts).
    // Only show an alert bar if unconfirmed sends require manual review.
    const unknownCount = state.data.unknown_replies?.length || state.data.counts?.unknown_outbox || 0;
    const todayBar = $("#dkToday");
    if (state.mode === "board" && unknownCount > 0) {
      todayBar.hidden = false;
      todayBar.innerHTML = `<button type="button" class="btn btn-danger" id="dkReconBtn">${esc(L().unconfirmedAlert)} (${unknownCount})</button>`;
      if ($("#dkReconBtn")) {
        $("#dkReconBtn").onclick = () => { state.showReconcile = !state.showReconcile; renderCase(); };
      }
    } else {
      todayBar.innerHTML = "";
      todayBar.hidden = true;
    }

    // Left rail: ONLY Board / FAQs mode switch (no 11 Triage views, no 6 queues).
    $("#dkSide").innerHTML =
      `<div class="dk-mode-seg" role="group" aria-label="Desk mode">
        <button type="button" data-mode="board" aria-pressed="${state.mode === "board"}">${esc(L().modeBoard)}</button>
        <button type="button" data-mode="faqs" aria-pressed="${state.mode === "faqs"}">${esc(L().modeFaqs)}</button>
      </div>`;

    // One mode at a time: FAQs replaces the board completely.
    if (state.mode === "faqs") {
      renderFaqListAndEditor();
      return;
    }

    // Moderator Board: 5 columns — Unassigned / Mine / Claimed by others / Waiting / Resolved.
    // Empty columns are hidden.
    const rows = filteredCases();
    const grouped = { unassigned: [], mine: [], claimed_by_others: [], waiting: [], resolved: [] };
    for (const c of rows) {
      const col = boardColumnOf(c, state.staff.actor);
      grouped[col].push(c);
    }

    const colTitles = {
      unassigned: L().colUnassigned,
      mine: L().colMine,
      claimed_by_others: L().colClaimedByOthers,
      waiting: L().colWaiting,
      resolved: L().colResolved,
    };

    const visibleCols = BOARD_COLUMNS.filter((col) => grouped[col].length > 0);
    const boardBody = visibleCols.length
      ? `<div class="dk-board" id="dkBoard">${visibleCols.map((col) => `
          <section class="dk-col" data-col="${col}" aria-label="${esc(colTitles[col])}">
            <header class="dk-col-hdr">
              <span>${esc(colTitles[col])}</span>
              <span class="dk-pill" data-col-count="${col}">${grouped[col].length}</span>
            </header>
            <div class="dk-col-cards" role="list">
              ${grouped[col].map((c) => renderBoardCardHtml(c, col)).join("")}
            </div>
          </section>`).join("")}</div>`
      : `<div class="dk-empty">${esc(L().empty)}</div>`;

    const listEl = $("#dkList");
    const existingWrap = $("#dkBoardWrap");
    if (existingWrap && typeof listEl.contains === "function" && listEl.contains(existingWrap)) {
      const titleEl = $("#dkBoardTitle");
      if (titleEl) titleEl.textContent = L().modeBoard;
      const searchInput = $("#dkSearch");
      if (searchInput) {
        searchInput.placeholder = L().searchPlaceholder;
        if (searchInput.value !== state.search) searchInput.value = state.search;
      }
      existingWrap.innerHTML = boardBody;
    } else {
      const active = document.activeElement;
      const hadSearchFocus = Boolean(active && active.id === "dkSearch");
      const selStart = hadSearchFocus && typeof active.selectionStart === "number" ? active.selectionStart : null;
      const selEnd = hadSearchFocus && typeof active.selectionEnd === "number" ? active.selectionEnd : selStart;

      listEl.innerHTML =
        `<div class="dk-lhead">
          <div class="dk-lhead-top">
            <h2 id="dkBoardTitle">${esc(L().modeBoard)}</h2>
          </div>
          <input type="search" id="dkSearch" value="${esc(state.search)}" placeholder="${esc(L().searchPlaceholder)}"/>
        </div>
        <div class="dk-board-wrap" id="dkBoardWrap">${boardBody}</div>`;

      const searchInput = $("#dkSearch");
      if (searchInput) {
        searchInput.value = state.search;
        searchInput.oninput = (e) => { state.search = e.target.value; render(); };
        if (hadSearchFocus) {
          searchInput.focus();
          if (selStart != null && typeof searchInput.setSelectionRange === "function") {
            searchInput.setSelectionRange(selStart, selEnd ?? selStart);
          }
        }
      }
    }
    renderCase();
  }

  function renderIntakeFormFields(category, form) {
    const f = form || {};
    if (category === "pay") {
      return `
        <div class="dk-form-grid">
          <label>Period *<input data-intake="period" value="${esc(f.period || "")}" placeholder="e.g. Week 48" /></label>
          <label>Hours disputed *<input type="number" step="0.5" data-intake="hours_disputed" value="${esc(f.hours_disputed ?? "")}" placeholder="e.g. 6" /></label>
        </div>
        <div class="dk-form-col">
          <label>Docs status
            <select data-intake="docs_status">
              <option value="" ${!f.docs_status ? "selected" : ""}>—</option>
              <option value="none" ${f.docs_status === "none" ? "selected" : ""}>None</option>
              <option value="requested" ${f.docs_status === "requested" ? "selected" : ""}>Requested</option>
              <option value="received_verified" ${f.docs_status === "received_verified" ? "selected" : ""}>Received & verified</option>
            </select>
          </label>
        </div>`;
    }
    if (category === "sick") {
      // Strictly NO diagnosis field anywhere!
      return `
        <p class="dk-privacy-note">${esc(L().noDiagnosisNotice)}</p>
        <div class="dk-form-grid">
          <label>Reported at *<input type="datetime-local" data-intake="reported_at" value="${esc(toDatetimeLocal(f.reported_at))}" /></label>
          <label>First sick date *<input type="date" data-intake="first_sick_date" value="${esc(f.first_sick_date || "")}" /></label>
          <label>Expected duration *<input data-intake="expected_duration" value="${esc(f.expected_duration || "")}" placeholder="e.g. 2 days" /></label>
          <label>Shifts to cover<input data-intake="shifts_to_cover" value="${esc(f.shifts_to_cover || "")}" placeholder="e.g. Thu early" /></label>
        </div>
        <label class="dk-chk"><input type="checkbox" data-intake="arbodienst_notified" ${f.arbodienst_notified ? "checked" : ""} /> Arbodienst notified</label>`;
    }
    if (category === "transport") {
      return `
        <div class="dk-form-grid">
          <label>Date<input type="date" data-intake="date" value="${esc(f.date || "")}" /></label>
          <label>Shift<input data-intake="shift" value="${esc(f.shift || "")}" placeholder="e.g. Early 06:00" /></label>
        </div>
        <div class="dk-form-col">
          <label>Pickup point<input data-intake="pickup_point" value="${esc(f.pickup_point || "")}" placeholder="e.g. PICKUP-ZUID-04" /></label>
          <label class="dk-chk"><input type="checkbox" data-intake="confirmed" ${f.confirmed ? "checked" : ""} /> Pickup confirmed</label>
        </div>`;
    }
    if (category === "housing") {
      return `
        <div class="dk-form-col">
          <label>Location code<input data-intake="location_code" value="${esc(f.location_code || "")}" placeholder="e.g. HSG-ROT-12" /></label>
          <label>Issue<input data-intake="issue" value="${esc(f.issue || "")}" placeholder="e.g. Boiler no hot water" /></label>
          <label class="dk-chk"><input type="checkbox" data-intake="safety_flag" ${f.safety_flag ? "checked" : ""} /> Safety flag</label>
        </div>`;
    }
    if (category === "contract") {
      return `
        <div class="dk-form-grid">
          <label>Doc type<input data-intake="doc_type" value="${esc(f.doc_type || "")}" placeholder="e.g. Phase A extension" /></label>
          <label>Deadline<input type="date" data-intake="deadline" value="${esc(f.deadline || "")}" /></label>
        </div>`;
    }
    return `
      <div class="dk-form-col">
        <label>Location code<input data-intake="location_code" value="${esc(f.location_code || "")}" placeholder="Site code" /></label>
        <label>Summary note<input data-intake="summary_note" value="${esc(f.summary_note || "")}" placeholder="Operational context" /></label>
        <label class="dk-chk"><input type="checkbox" data-intake="callback_requested" ${f.callback_requested ? "checked" : ""} /> Callback requested</label>
      </div>`;
  }

  function missingResolveFields(triage) {
    const f = triage.intake_form || {};
    const miss = [];
    if (triage.category === "pay") {
      if (!String(f.period ?? "").trim()) miss.push("Period");
      if (f.hours_disputed === undefined || f.hours_disputed === null || String(f.hours_disputed).trim() === "") miss.push("Hours disputed");
    }
    if (triage.category === "sick") {
      if (!String(f.reported_at ?? "").trim()) miss.push("Reported at");
      if (!String(f.first_sick_date ?? "").trim()) miss.push("First sick date");
      if (!String(f.expected_duration ?? "").trim()) miss.push("Expected duration");
    }
    return miss;
  }

  function renderFaqListAndEditor() {
    const fd = state.faqData || { cards: [], conflicts: [], servable_count: 0, total_count: 0 };
    const q = state.faqSearch.trim().toLowerCase();
    const list = fd.cards.filter((c) => {
      if (!q) return true;
      return [c.card_id, c.intent, c.locale, c.status, c.text, c.policy_owner || "", c.approved_by || "", c.fallback_queue]
        .join(" ").toLowerCase().includes(q);
    });

    const conflictBanner = fd.conflicts.length
      ? `<div class="dk-faq-conflict-bar" role="alert" id="dkFaqConflictBanner">
          <span>⚠ FAQ CONFLICT DETECTED (${fd.conflicts.length}): neither conflicting card is auto-served.</span>
          ${fd.conflicts.map((cf) => `<span>• <b>${esc(cf.intent)} (${esc(cf.locale)})</b>: ${esc(cf.card_ids.join(" vs "))} — retire one to resolve.</span>`).join("")}
        </div>`
      : "";

    $("#dkList").innerHTML =
      `<div class="dk-lhead">
        <div class="dk-lhead-top">
          <div style="display:flex;gap:8px;align-items:center">
            <button type="button" class="btn" data-act="back-to-board" style="min-height:28px;padding:0 8px;font-size:12px">← ${esc(L().backToBoard)}</button>
            <h2>${esc(L().faqTitle)}</h2>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="dk-pill">${fd.servable_count}/${fd.total_count} servable</span>
            <button type="button" class="btn" id="dkFaqImportToggle" style="min-height:28px;padding:0 8px;font-size:12px">${esc(L().faqImportBtn)}</button>
          </div>
        </div>
        <input type="search" id="dkFaqSearch" value="${esc(state.faqSearch)}" placeholder="${esc(L().faqSearchPlaceholder)}" />
      </div>
      ${conflictBanner}
      <div class="dk-rows" role="list">
        ${list.length
          ? list.map((c) => {
              const key = faqKeyOf(c);
              return `
                <button type="button" role="listitem" class="dk-row" data-faq-key="${esc(key)}" aria-current="${key === state.selectedFaqKey}">
                  <span class="dk-r1">
                    <span>
                      <b>${esc(c.card_id)}</b>
                      <span class="dk-pill p-${esc(c.status)}">${esc(c.status.toUpperCase())}</span>
                      ${c.conflict ? `<span class="dk-pill p-conflict">CONFLICT</span>` : ""}
                      ${c.synthetic ? `<span class="dk-pill">SYNTHETIC</span>` : ""}
                    </span>
                    <span class="dk-pill">${esc(c.locale.toUpperCase())} · v${c.version}</span>
                  </span>
                  <span class="dk-prev">${esc(c.text)}</span>
                  <span class="dk-meta">
                    <span>intent: <b>${esc(c.intent)}</b></span>
                    <span>queue: ${esc(c.fallback_queue)}</span>
                    <span>owner: ${esc(c.policy_owner || "—")}</span>
                    <span>approved_by: ${esc(c.approved_by || "—")}</span>
                    <span>review_by: ${esc(c.review_by)}</span>
                  </span>
                </button>`;
            }).join("")
          : `<div class="dk-empty">${esc(L().empty)}</div>`}
      </div>`;

    $("#dkFaqSearch").oninput = (e) => { state.faqSearch = e.target.value; renderFaqListAndEditor(); };
    $("#dkFaqImportToggle").onclick = () => { state.showFaqImport = !state.showFaqImport; state.faqError = ""; renderFaqEditorPane(); };
    renderFaqEditorPane();
  }

  function renderFaqEditorPane() {
    const box = $("#dkCase");
    const fd = state.faqData || { cards: [], conflicts: [] };
    const sel = fd.cards.find((c) => faqKeyOf(c) === state.selectedFaqKey) || null;

    const importCard = state.showFaqImport
      ? `<section class="dk-card">
          <h3><span>Manual Notion Sync v1 — Import JSON (Draft only)</span><button type="button" class="btn" id="dkFaqImportClose" style="min-height:24px;padding:0 8px;font-size:11px">Close</button></h3>
          <p class="dk-note">Upload or paste a JSON array matching frozen <code>contracts/faq-card.schema.json</code>. Whole file is rejected if any card fails schema or GDPR checks. All imported cards land as <b>draft</b> only (never auto-approved).</p>
          <form id="dkFaqImportForm" class="dk-faq-form dk-form-col">
            <input type="file" id="dkFaqFile" accept=".json,application/json" />
            <textarea id="dkFaqImportJson" placeholder='[{"card_id":"FAQ-EXAMPLE", ...}]'>${esc(state.faqImportText)}</textarea>
            <div class="dk-comp-row">
              <span class="dk-note">Offline file import only — no live Notion API call.</span>
              <button type="submit" class="btn btn-p">Validate &amp; Import as Draft</button>
            </div>
          </form>
        </section>`
      : "";

    if (!sel) {
      box.innerHTML = `<div class="dk-faq-wrap">${importCard}<div class="dk-empty">${esc(L().faqNoCard)}</div></div>`;
      wireFaqPaneEvents();
      return;
    }

    box.innerHTML = `
      <div class="dk-chead">
        <div class="dk-chead-row">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <button type="button" class="btn dk-backbtn" data-act="back">← ${esc(L().back)}</button>
            <h2>${esc(sel.card_id)}</h2>
            <span class="dk-pill p-${esc(sel.status)}">${esc(sel.status.toUpperCase())}</span>
            <span class="dk-pill">${esc(sel.intent)} · ${esc(sel.locale.toUpperCase())} · v${sel.version}</span>
            <span class="dk-pill">${esc(sel.sup_id)} · ${esc(sel.fallback_queue)}</span>
            <span class="dk-pill">synthetic: ${sel.synthetic ? "true" : "false"}</span>
            ${sel.conflict ? `<span class="dk-pill p-conflict">CONFLICT with ${esc(sel.conflicting_card_ids.join(", "))}</span>` : ""}
          </div>
          <span class="dk-note">Only status=approved (non-conflicting) cards can be served.</span>
        </div>
      </div>
      <div class="dk-faq-wrap">
        ${importCard}
        ${sel.conflict ? `<div class="dk-err" role="alert">Conflict: multiple approved cards exist for <b>${esc(sel.intent)} (${esc(sel.locale)})</b> (${esc([sel.card_id, ...sel.conflicting_card_ids].sort().join(" vs "))}). Neither is auto-served. Retire one card before saving changes as approved.</div>` : ""}
        ${state.faqError ? `<div class="dk-err" role="alert" id="dkFaqErr">${esc(state.faqError)}</div>` : ""}
        <section class="dk-card">
          <h3><span>Edit FAQ Card</span><span>v${sel.version} · ${esc(sel.environment)}</span></h3>
          <form id="dkFaqEditForm" class="dk-faq-form dk-form-col">
            <label>Answer text (max 1024 chars · GDPR-checked: no BSN, IBAN, DOB, address, diagnosis, payslip doc, or ID copy)
              <textarea id="dkFaqText" maxlength="1024" required>${esc(sel.text)}</textarea>
            </label>
            <div class="dk-form-grid">
              <label>Status
                <select id="dkFaqStatus">
                  <option value="draft" ${sel.status === "draft" ? "selected" : ""}>draft</option>
                  <option value="approved" ${sel.status === "approved" ? "selected" : ""}>approved</option>
                  <option value="retired" ${sel.status === "retired" ? "selected" : ""}>retired</option>
                </select>
              </label>
              <label>Fallback queue
                <select id="dkFaqQueue">
                  ${["intake", "operations", "payroll", "safety", "restricted_welfare"].map((q) => `<option value="${q}" ${sel.fallback_queue === q ? "selected" : ""}>${q}</option>`).join("")}
                </select>
              </label>
              <label>Policy owner (required to approve)
                <input id="dkFaqOwner" value="${esc(sel.policy_owner || "")}" placeholder="e.g. SYNTH-OWNER-PAYROLL" />
              </label>
              <label>Approved by (required to approve)
                <input id="dkFaqApprover" value="${esc(sel.approved_by || "")}" placeholder="e.g. SYNTH-OWNER-PAYROLL" />
              </label>
              <label>Review by (YYYY-MM-DD)
                <input id="dkFaqReviewBy" type="date" value="${esc(sel.review_by)}" required />
              </label>
              <label>Source ref (read-only)
                <input value="${esc(sel.source_ref)}" disabled />
              </label>
            </div>
            <div class="dk-comp-row">
              <span class="dk-note">Editing an approved card bumps version to v${sel.version + 1} and preserves v${sel.version} in history.</span>
              <button type="submit" class="btn btn-p" id="dkFaqSaveBtn">${esc(L().faqSaveBtn)}</button>
            </div>
          </form>
        </section>

        <section class="dk-card">
          <h3><span>${esc(L().faqHistory)}</span><span>${state.faqHistory.length} version(s)</span></h3>
          ${state.faqHistory.map((h) => `
            <div class="dk-faq-hist-row">
              <div class="dk-r1">
                <span><b>v${h.version}</b> <span class="dk-pill p-${esc(h.status)}">${esc(h.status.toUpperCase())}</span> ${h.is_current ? `<span class="dk-pill p-open">CURRENT</span>` : ""}</span>
                <span class="dk-note">by ${esc(h.updated_by)} · owner: ${esc(h.policy_owner || "—")} · approved_by: ${esc(h.approved_by || "—")}</span>
              </div>
              <div>${esc(h.text)}</div>
            </div>`).join("")}
        </section>
      </div>`;
    wireFaqPaneEvents();
  }

  function wireFaqPaneEvents() {
    const closeBtn = $("#dkFaqImportClose");
    if (closeBtn) closeBtn.onclick = () => { state.showFaqImport = false; renderFaqEditorPane(); };
    const fileInput = $("#dkFaqFile");
    if (fileInput) {
      fileInput.onchange = async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        state.faqImportText = await f.text();
        const ta = $("#dkFaqImportJson");
        if (ta) ta.value = state.faqImportText;
      };
    }
  }

  function renderCase() {
    const box = $("#dkCase");
    if (state.showReconcile && state.data?.unknown_replies?.length) {
      box.innerHTML = `<div class="dk-chead"><h2>${esc(L().reconcileTitle)}</h2><p style="margin:0;color:var(--muted)">${esc(L().reconcileSub)}</p></div>` +
        `<div class="dk-conv">` +
        state.data.unknown_replies.map((r) => `
          <div class="dk-b">
            <div>${esc(r.body)}</div>
            <div class="dk-cacts" style="margin-top:8px">
              <button type="button" class="btn btn-p" data-recon="${esc(r.reply_id)}" data-res="accepted">${esc(L().markSent)}</button>
              <button type="button" class="btn btn-danger" data-recon="${esc(r.reply_id)}" data-res="failed">${esc(L().markFailed)}</button>
            </div>
          </div>`).join("") + `</div>`;
      return;
    }

    if (!state.detail) {
      box.innerHTML = `<div class="dk-empty">${esc(L().noCase)}</div>`;
      return;
    }
    const {
      case: k,
      conversation: conv,
      triage,
      worker_profile: wp,
      case_events: caseEvents,
      tasks,
      suggested_assignee: suggested,
      staff_directory: staffDir,
      controlled_tags: allTags,
      templates,
      active_viewers: activeViewers,
      timeline,
    } = state.detail;

    const isMine = k.assignee === state.staff.actor;
    const isWindowClosed = conv.window_status === "closed" || !conv.within_24h_window;
    const canFreeReply = isMine && k.state !== "resolved" && !isWindowClosed;
    const missFields = missingResolveFields(triage);
    const approvedTemplates = (templates || []).filter((t) => Boolean(t.approved));

    const actions = [];
    if (k.state === "open") actions.push(`<button type="button" class="btn btn-p" data-act="claim">${esc(L().claim)}</button>`);
    if (isMine && k.state === "claimed") {
      actions.push(`<button type="button" class="btn" data-act="wait">${esc(L().wait)}</button>`);
      actions.push(`<button type="button" class="btn" data-act="release">${esc(L().release)}</button>`);
      actions.push(`<button type="button" class="btn btn-p" data-act="toggleResolve">${esc(L().resolve)}</button>`);
    }
    if (isMine && k.state === "waiting") {
      actions.push(`<button type="button" class="btn" data-act="resume">${esc(L().resume)}</button>`);
      actions.push(`<button type="button" class="btn btn-p" data-act="toggleResolve">${esc(L().resolve)}</button>`);
    }
    if (k.state === "resolved") actions.push(`<button type="button" class="btn" data-act="reopen">${esc(L().reopen)}</button>`);
    if (conv.automation_state === "human") actions.push(`<button type="button" class="btn btn-warn" data-act="handback">${esc(L().handback)}</button>`);

    const eligibleStaff = (staffDir || []).filter((s) => s.allowed_queues.includes(k.queue));
    const channel = channelOf(k);
    const replyLabel = k.channel === "Telegram" ? L().replyTabTelegram : L().replyTab;
    const winCls = conv.window_status === "closed" ? "p-closed" : conv.window_status === "closing_soon" ? "p-closing_soon" : "p-open";
    const winLabel = channel === "Telegram" ? "No 24h limit" : formatWindowBadge(conv.window_status, conv.window_remaining_minutes);
    const wName = workerDisplayName(wp);
    const stateLbl = L().stateLabels[k.state] || k.state;
    const prioLbl = L().priorityLabels[triage.priority] || triage.priority;
    const autoLbl = L().autoModeLabels[conv.automation_state] || conv.automation_state;
    const outcomeEntry = k.outcome ? L().outcomes.find(([code]) => code === k.outcome.code) : null;

    const composerClosedSection = approvedTemplates.length > 0
      ? `<div class="dk-tpl-box">
          <strong>${esc(L().windowExpired)}</strong>
          ${approvedTemplates.map((t) => `
            <div class="dk-tpl-item">
              <div>
                <b>${esc(t.template_name)}</b> <span class="dk-pill">${esc(t.language.toUpperCase())}</span>
                <div style="color:var(--muted);margin-top:2px">${esc(t.body_preview)}</div>
              </div>
              <button type="button" class="btn btn-p" data-tpl-send="${esc(t.template_id)}" ${isMine ? "" : "disabled"}>${esc(L().sendTemplate)}</button>
            </div>`).join("")}
        </div>`
      : `<p class="dk-window-closed-msg" id="dkWindowClosedMsg">${esc(L().windowClosedNoTemplates)}</p>`;

    box.innerHTML = `
      <div class="dk-collision" id="dkCollision" ${activeViewers?.length ? "" : "hidden"}>
        ${activeViewers?.length ? `⚠ Also viewing: ${esc(activeViewers.map((v) => v.display_name).join(", "))}` : ""}
      </div>
      <div class="dk-chead">
        <div class="dk-chead-row">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <button type="button" class="btn dk-backbtn" data-act="back">← ${esc(L().back)}</button>
            <h2>${esc(wName)}</h2>
            <span class="dk-pill p-ch-${channel.toLowerCase()}">${esc(channel)}</span>
            <span class="dk-pill p-${esc(triage.priority)}">${esc(prioLbl)}</span>
            <span class="dk-pill">${esc(stateLbl)}</span>
            <span class="dk-pill p-${conv.automation_state}">${esc(autoLbl)}</span>
            <span class="dk-pill ${winCls}">${esc(winLabel)}</span>
            ${wp.opt_in_status === "opted_out" ? `<span class="dk-pill p-urgent">${esc(L().optedOut)}</span>` : ""}
            ${k.reopen_count ? `<span class="dk-pill">${esc(L().reopenedPrefix)} ${k.reopen_count}×</span>` : ""}
          </div>
          <div class="dk-cacts">${actions.join("")}</div>
        </div>
        ${state.showResolve ? `
          <div style="display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--line)">
            ${missFields.length ? `<div class="dk-privacy-note">${esc(L().resolveNeedFields)} <b>${esc(missFields.join(", "))}</b></div>` : ""}
            <div class="dk-cacts">
              ${L().outcomes.map(([code, lbl]) => `<button type="button" class="btn btn-p" data-resolve="${code}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>` : ""}
      </div>

      <div class="dk-body">
        <div class="dk-thread">
          <div class="dk-conv">
            ${timeline.map((m) => {
              const sender = m.kind === "worker" ? wName : actorDisplayName(m.actor, staffDir, wName);
              const stLabel = m.state ? (L().replyStateLabels[m.state] || m.state) : "";
              return `
              <div class="dk-b ${esc(m.kind)} ${m.state === "suppressed" ? "suppressed" : ""}">
                <div>${esc(m.body)}</div>
                <small>
                  <span>${esc(sender)} · ${new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  <span>
                    ${stLabel ? `<span class="dk-pill">${esc(stLabel)}</span>` : ""}
                    ${m.state === "failed" && m.reply_id ? `<button type="button" class="btn" style="min-height:24px;padding:0 8px" data-retry="${esc(m.reply_id)}" data-body="${esc(m.body)}">${esc(L().retrySend)}</button>` : ""}
                  </span>
                </small>
              </div>`;
            }).join("")}
          </div>

          <form class="dk-comp" id="dkComp">
            <div class="dk-comp-row">
              <div class="dk-cacts">
                <button type="button" class="btn ${state.composerMode === "reply" ? "btn-p" : ""}" data-cmode="reply">${esc(replyLabel)}</button>
                <button type="button" class="btn ${state.composerMode === "note" ? "btn-warn" : ""}" data-cmode="note">${esc(L().noteTab)}</button>
              </div>
              ${state.composerMode === "reply" && !isMine && k.state !== "resolved" ? `<small style="color:var(--urgent)">${esc(L().claimToReply)}</small>` : ""}
            </div>

            ${state.composerMode === "reply" && isWindowClosed
              ? composerClosedSection
              : `<textarea id="dkDraft" ${state.composerMode === "reply" && !canFreeReply ? "disabled" : ""} placeholder="${esc(state.composerMode === "note" ? L().noteTab : replyLabel)}">${esc(state.draft)}</textarea>
                <div class="dk-comp-row">
                  <span></span>
                  <button type="submit" id="dkSendBtn" class="btn ${state.composerMode === "note" ? "btn-warn" : "btn-p"}" ${state.sendingReply || (state.composerMode === "reply" && !canFreeReply) ? "disabled" : ""}>${esc(state.sendingReply ? L().sending : (state.composerMode === "note" ? L().saveNote : L().sendReply))}</button>
                </div>`}
          </form>
        </div>

        <details class="dk-details" id="dkDetails"${state.detailsOpen ? " open" : ""}>
          <summary class="dk-details-summary" id="dkDetailsToggle">${esc(L().details)}</summary>
          <aside class="dk-details-body dk-hist" id="dkSidebar">
            <section class="dk-card">
              <h3><span>${esc(L().workerCard)}</span><span class="dk-pill">${esc(wp.language.toUpperCase())}</span></h3>
              <dl class="dk-kv">
                <dt>Name</dt><dd>${esc(wName)}</dd>
                <dt>Phone</dt><dd>${esc(wp.masked_phone)}</dd>
                ${wp.site_code ? `<dt>Site</dt><dd>${esc(wp.site_code)}</dd>` : ""}
                ${wp.pickup_code ? `<dt>Pickup</dt><dd>${esc(wp.pickup_code)}</dd>` : ""}
                ${wp.housing_code ? `<dt>Housing</dt><dd>${esc(wp.housing_code)}</dd>` : ""}
                <dt>Opt-in</dt><dd>${esc(wp.opt_in_status === "opted_out" ? L().optedOut : "Active")}</dd>
                <dt>Intro</dt><dd>${esc(conv.first_contact_disclosed_at ? L().disclosureSent : L().disclosurePending)}</dd>
              </dl>
              <div class="dk-assign-bar">
                <label>${esc(L().assigneeLabel)}:
                  <select id="dkAssignSel" ${k.state === "resolved" ? "disabled" : ""}>
                    <option value="">${esc(L().unassignedOpt)}</option>
                    ${eligibleStaff.map((s) => `<option value="${esc(s.actor)}" ${k.assignee === s.actor ? "selected" : ""}>${esc(s.display_name)}</option>`).join("")}
                  </select>
                </label>
                ${suggested && k.state !== "resolved" && k.assignee !== suggested.actor ? `<span class="dk-suggest">${esc(L().suggestedLabel)}: <b>${esc(suggested.display_name)}</b> <button type="button" class="btn" style="min-height:22px;padding:0 6px;font-size:11px" data-suggest="${esc(suggested.actor)}">${esc(L().applyBtn)}</button></span>` : ""}
              </div>
            </section>

            <section class="dk-card">
              <h3><span>${esc(L().triageCard)}</span><span style="font-size:10px;color:var(--teal-text)" id="dkAutosaveLbl">${esc(state.autosaveMsg)}</span></h3>
              <div class="dk-form-grid">
                <label>Category
                  <select data-triage="category">
                    ${["pay", "sick", "transport", "housing", "contract", "safety", "intake"].map((cat) => `<option value="${cat}" ${triage.category === cat ? "selected" : ""}>${cat}</option>`).join("")}
                  </select>
                </label>
                <label>Priority
                  <select data-triage="priority">
                    ${["urgent", "high", "normal", "low"].map((p) => `<option value="${p}" ${triage.priority === p ? "selected" : ""}>${esc(L().priorityLabels[p] || p)}</option>`).join("")}
                  </select>
                </label>
                <label>Due date<input type="datetime-local" data-triage="due_at" value="${esc(toDatetimeLocal(triage.due_at))}" /></label>
                <label>Language
                  <select data-triage="language">
                    ${["en", "nl", "pl", "ro", "other"].map((lg) => `<option value="${lg}" ${triage.language === lg ? "selected" : ""}>${lg.toUpperCase()}</option>`).join("")}
                  </select>
                </label>
                <label>Next action
                  <select data-triage="next_action_type">
                    ${["review", "call", "reply", "escalate", "follow_up", "verify_docs", "cover_shift"].map((at) => `<option value="${at}" ${triage.next_action_type === at ? "selected" : ""}>${at.replace(/_/g, " ")}</option>`).join("")}
                  </select>
                </label>
                <label>Waiting on
                  <select data-triage="waiting_on">
                    ${["none", "worker", "internal"].map((w) => `<option value="${w}" ${triage.waiting_on === w ? "selected" : ""}>${w === "none" ? "—" : esc(L().waitingReasons[w] || w)}</option>`).join("")}
                  </select>
                </label>
              </div>
              <div class="dk-form-col">
                <label>Next step<input data-triage="next_action_text" value="${esc(triage.next_action_text || "")}" placeholder="Concrete next step..." /></label>
                <label>Summary<input data-triage="summary" value="${esc(triage.summary || "")}" placeholder="Short case summary..." /></label>
                ${triage.waiting_since ? `<small style="color:var(--muted)">Waiting since: ${new Date(triage.waiting_since).toLocaleString()}</small>` : ""}
              </div>
              <div class="dk-tag-picker">
                ${(allTags || []).map((tag) => `<button type="button" class="dk-tag-btn ${(triage.tags || []).includes(tag) ? "on" : ""}" data-toggle-tag="${esc(tag)}">#${esc(tag)}</button>`).join("")}
              </div>
            </section>

            <section class="dk-card">
              <h3><span>${esc(L().intakeCard)} (${esc(triage.category)})</span></h3>
              ${renderIntakeFormFields(triage.category, triage.intake_form)}
              <small style="color:var(--muted)">${esc(L().privacyNotice)}</small>
            </section>

            <section class="dk-card">
              <h3><span>${esc(L().tasksCard)}</span><span>${(tasks || []).filter((t) => t.status !== "done").length}</span></h3>
              ${(tasks || []).length
                ? tasks.map((t) => `
                    <div class="dk-task-item ${t.status === "done" ? "done" : ""}">
                      <div>
                        <div><b>${esc(t.title)}</b></div>
                        <small style="color:var(--muted)">${esc(L().duePrefix)} ${new Date(t.due_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</small>
                      </div>
                      ${t.status !== "done" ? `
                        <div style="display:flex;gap:4px">
                          <button type="button" class="btn" style="min-height:24px;padding:0 6px;font-size:11px" data-task-snooze="${esc(t.task_id)}" title="Snooze 1 day">+1d</button>
                          <button type="button" class="btn btn-p" style="min-height:24px;padding:0 6px;font-size:11px" data-task-done="${esc(t.task_id)}" title="Complete">✓</button>
                        </div>` : ""}
                    </div>`).join("")
                : `<small style="color:var(--muted)">${esc(L().noFollowUps)}</small>`}
              <form id="dkTaskForm" class="dk-form-col" style="margin-top:4px">
                <input id="dkTaskTitle" placeholder="Follow-up note..." required />
                <div style="display:flex;gap:4px">
                  <input id="dkTaskDue" type="datetime-local" required />
                  <button type="submit" class="btn btn-p" style="min-height:30px;padding:0 10px">${esc(L().addBtn)}</button>
                </div>
              </form>
            </section>

            <section class="dk-card">
              <h3>${esc(L().outcome)}</h3>
              <p style="margin:0;color:var(--muted)">${k.outcome ? `${esc(outcomeEntry ? outcomeEntry[1] : k.outcome.code)} · ${esc(actorDisplayName(k.outcome.confirmed_by, staffDir, wName))}` : esc(L().notResolved)}</p>
              <h3>${esc(L().history)}</h3>
              <ol>
                ${(k.history || []).map((h) => `<li><b>${new Date(h.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${esc(actorDisplayName(h.actor, staffDir, wName))}</b>${esc(L().stateLabels[h.from] || h.from)} → ${esc(L().stateLabels[h.to] || h.to)}${h.reason ? ` (${esc(h.reason)})` : ""}</li>`).join("")}
                ${(caseEvents || []).slice(-8).map((ev) => `<li><b>${new Date(ev.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${esc(actorDisplayName(ev.actor, staffDir, wName))}</b>${esc(String(ev.event_type || "").replace(/_/g, " "))}${ev.reason ? ` (${esc(ev.reason)})` : ""}</li>`).join("")}
              </ol>
            </section>
          </aside>
        </details>
      </div>`;

    const detailsEl = $("#dkDetails");
    if (detailsEl) {
      detailsEl.ontoggle = () => { state.detailsOpen = Boolean(detailsEl.open); };
    }

    const draftEl = $("#dkDraft");
    if (draftEl) {
      draftEl.oninput = (e) => {
        state.draft = e.target.value;
        state.pendingReplyIdemKey = null;
      };
    }

    const assignSel = $("#dkAssignSel");
    if (assignSel) {
      assignSel.onchange = async () => {
        const target = assignSel.value;
        if (!target || target === k.assignee) return;
        let reason;
        if (k.assignee) {
          reason = prompt(L().promptReassign);
          if (!reason || !reason.trim()) {
            assignSel.value = k.assignee || "";
            return;
          }
        }
        await runAction(() => api(`/api/cases/${k.case_id}/assign`, "POST", { target_actor: target, expected_version: k.version, reason }));
      };
    }
  }

  async function saveTriagePatch(patch) {
    if (!state.detail) return;
    try {
      state.autosaveMsg = "Saving...";
      const lbl = $("#dkAutosaveLbl");
      if (lbl) lbl.textContent = state.autosaveMsg;
      await api(`/api/cases/${state.detail.case.case_id}/triage`, "PATCH", patch);
      state.autosaveMsg = "Saved";
      await refreshAll(state.selectedId);
    } catch (err) {
      state.autosaveMsg = "";
      showBanner(friendlyError(err, "errSave"), true);
      await refreshAll(state.selectedId);
    }
  }

  function collectIntakeForm() {
    const out = {};
    document.querySelectorAll("[data-intake]").forEach((el) => {
      const key = el.dataset.intake;
      if (el.type === "checkbox") {
        out[key] = el.checked;
      } else if (el.type === "number") {
        if (el.value !== "") out[key] = Number(el.value);
      } else if (el.type === "datetime-local") {
        if (el.value) out[key] = new Date(el.value).toISOString();
      } else if (el.value !== "") {
        out[key] = el.value;
      }
    });
    return out;
  }

  async function runAction(fn, selectAfterId) {
    try {
      await fn();
      await refreshAll(selectAfterId !== undefined ? selectAfterId : state.selectedId);
    } catch (err) {
      showBanner(friendlyError(err), true);
    }
  }

  // Event listeners
  $("#dkLoginForm").onsubmit = async (e) => {
    e.preventDefault();
    $("#dkLoginErr").hidden = true;
    try {
      const res = await api("/api/auth/login", "POST", { username: $("#dkUser").value, password: $("#dkPass").value });
      state.staff = res.staff;
      startPresenceHeartbeat();
      await refreshAll();
    } catch (err) {
      $("#dkLoginErr").textContent = friendlyError(err);
      $("#dkLoginErr").hidden = false;
    }
  };
  $("#dkLogout").onclick = async () => {
    if (presenceTimer) clearInterval(presenceTimer);
    await api("/api/auth/logout", "POST");
    state.staff = null; state.data = null; state.detail = null;
    render();
  };
  $("#dkKillSwitch").onclick = () => runAction(async () => {
    const ctrl = state.data.automation_control;
    await api("/api/controls/automation", "POST", { automation_enabled: !ctrl.automation_enabled, expected_version: ctrl.version });
  });
  $("#dkDuty").onclick = () => runAction(async () => {
    state.duty = !state.duty;
    await api("/api/staff/duty", "POST", { on_duty: state.duty });
  });
  $("#dkThemeBtn").onclick = () => { state.theme = state.theme === "dark" ? "light" : "dark"; applyTheme(); };
  document.querySelectorAll("[data-lang]").forEach((b) => { b.onclick = () => { state.lang = b.dataset.lang; render(); }; });

  $("#dkSide").onclick = (e) => {
    const m = e.target.closest("[data-mode]");
    if (m) {
      state.mode = m.dataset.mode === "faqs" ? "faqs" : "board";
      state.showReconcile = false;
      state.faqError = "";
      $("#dkApp").classList.remove("show-side");
      if (state.mode === "faqs") { window.location.hash = "faqs"; void refreshFaqs(); return; }
      window.location.hash = "";
      render();
    }
  };

  $("#dkList").onclick = (e) => {
    const backBoard = e.target.closest('[data-act="back-to-board"]');
    if (backBoard) {
      state.mode = "board";
      state.faqError = "";
      window.location.hash = "";
      render();
      return;
    }
    const claimBtn = e.target.closest("[data-card-claim]");
    if (claimBtn) {
      e.stopPropagation?.();
      const caseId = claimBtn.dataset.cardClaim;
      const version = Number(claimBtn.dataset.version);
      state.showReconcile = false;
      state.showResolve = false;
      state.autosaveMsg = "";
      state.detailsOpen = false;
      $("#dkApp").classList.add("open-case");
      void runAction(
        () => api(`/api/cases/${encodeURIComponent(caseId)}/claim`, "POST", { expected_version: version }),
        caseId,
      );
      return;
    }
    const faqRow = e.target.closest("[data-faq-key]");
    if (faqRow) {
      state.faqError = "";
      $("#dkApp").classList.add("open-case");
      void refreshFaqs(faqRow.dataset.faqKey);
      return;
    }
    const row = e.target.closest("[data-id]");
    if (row) {
      state.showReconcile = false;
      state.showResolve = false;
      state.autosaveMsg = "";
      $("#dkApp").classList.add("open-case");
      void refreshAll(row.dataset.id);
    }
  };

  $("#dkCase").onchange = (e) => {
    const tr = e.target.closest("[data-triage]");
    if (tr) {
      const key = tr.dataset.triage;
      const val = tr.type === "datetime-local" ? (tr.value ? new Date(tr.value).toISOString() : null) : tr.value;
      void saveTriagePatch({ [key]: val });
      return;
    }
    const inf = e.target.closest("[data-intake]");
    if (inf) {
      void saveTriagePatch({ intake_form: collectIntakeForm() });
    }
  };

  $("#dkCase").onclick = (e) => {
    const tagBtn = e.target.closest("[data-toggle-tag]");
    if (tagBtn && state.detail) {
      const tag = tagBtn.dataset.toggleTag;
      const cur = new Set(state.detail.triage.tags || []);
      if (cur.has(tag)) cur.delete(tag); else cur.add(tag);
      void saveTriagePatch({ tags: [...cur] });
      return;
    }
    const sug = e.target.closest("[data-suggest]");
    if (sug && state.detail) {
      const k = state.detail.case;
      let reason;
      if (k.assignee) {
        reason = prompt(L().promptReassign);
        if (!reason || !reason.trim()) return;
      }
      void runAction(() => api(`/api/cases/${k.case_id}/assign`, "POST", { target_actor: sug.dataset.suggest, expected_version: k.version, reason }));
      return;
    }
    const td = e.target.closest("[data-task-done]");
    if (td) { void runAction(() => api(`/api/tasks/${td.dataset.taskDone}/complete`, "POST", {})); return; }
    const ts = e.target.closest("[data-task-snooze]");
    if (ts) {
      const nextDue = new Date(Date.now() + 24 * 3600_000).toISOString();
      void runAction(() => api(`/api/tasks/${ts.dataset.taskSnooze}/snooze`, "POST", { due_at: nextDue }));
      return;
    }
    const tpl = e.target.closest("[data-tpl-send]");
    if (tpl && !tpl.disabled && state.detail) {
      void runAction(() => api(`/api/cases/${state.detail.case.case_id}/template-replies`, "POST", { template_id: tpl.dataset.tplSend }));
      return;
    }
    const cm = e.target.closest("[data-cmode]");
    if (cm) { state.composerMode = cm.dataset.cmode; renderCase(); return; }
    const rec = e.target.closest("[data-recon]");
    if (rec) { void runAction(() => api(`/api/replies/${rec.dataset.recon}/reconcile`, "POST", { resolution: rec.dataset.res })); return; }
    const ret = e.target.closest("[data-retry]");
    if (ret) { void runAction(() => api(`/api/cases/${state.detail.case.case_id}/replies`, "POST", { body: ret.dataset.body, retry_of: ret.dataset.retry })); return; }
    const resBtn = e.target.closest("[data-resolve]");
    if (resBtn) { state.showResolve = false; void runAction(() => api(`/api/cases/${state.detail.case.case_id}/resolve`, "POST", { expected_version: state.detail.case.version, outcome_code: resBtn.dataset.resolve })); return; }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "back") { $("#dkApp").classList.remove("open-case"); return; }
    if (!state.detail) return;
    const k = state.detail.case, conv = state.detail.conversation;
    if (act.dataset.act === "toggleResolve") { state.showResolve = !state.showResolve; renderCase(); return; }
    if (act.dataset.act === "claim") return void runAction(() => api(`/api/cases/${k.case_id}/claim`, "POST", { expected_version: k.version }));
    if (act.dataset.act === "wait") return void runAction(() => api(`/api/cases/${k.case_id}/wait`, "POST", { expected_version: k.version }));
    if (act.dataset.act === "resume") return void runAction(() => api(`/api/cases/${k.case_id}/resume`, "POST", { expected_version: k.version }));
    if (act.dataset.act === "release") {
      const reason = prompt(L().promptRelease);
      if (reason) void runAction(() => api(`/api/cases/${k.case_id}/release`, "POST", { expected_version: k.version, reason }));
    }
    if (act.dataset.act === "reopen") {
      const reason = prompt(L().promptReopen);
      if (reason) void runAction(() => api(`/api/cases/${k.case_id}/reopen`, "POST", { expected_version: k.version, reason }));
    }
    if (act.dataset.act === "handback") return void runAction(() => api(`/api/conversations/${encodeURIComponent(conv.conversation_id)}/handback`, "POST", { expected_automation_version: conv.automation_version }));
  };

  $("#dkCase").onsubmit = async (e) => {
    if (e.target.id === "dkFaqEditForm") {
      e.preventDefault();
      const sel = state.faqData?.cards?.find((c) => faqKeyOf(c) === state.selectedFaqKey);
      if (!sel) return;
      state.faqError = "";
      try {
        await api(`/api/faqs/${encodeURIComponent(sel.card_id)}/${encodeURIComponent(sel.locale)}`, "PUT", {
          text: $("#dkFaqText").value,
          status: $("#dkFaqStatus").value,
          policy_owner: $("#dkFaqOwner").value.trim() || null,
          approved_by: $("#dkFaqApprover").value.trim() || null,
          review_by: $("#dkFaqReviewBy").value,
          fallback_queue: $("#dkFaqQueue").value,
        });
        showBanner(`Saved ${sel.card_id} (${sel.locale}).`);
        await refreshFaqs(state.selectedFaqKey);
      } catch (err) {
        state.faqError = err.message || "Failed to save FAQ";
        renderFaqEditorPane();
      }
      return;
    }
    if (e.target.id === "dkFaqImportForm") {
      e.preventDefault();
      state.faqError = "";
      const rawJson = $("#dkFaqImportJson")?.value || "";
      state.faqImportText = rawJson;
      try {
        const res = await api("/api/faqs/import", "POST", { raw_json: rawJson });
        state.showFaqImport = false;
        state.faqImportText = "";
        showBanner(`Imported ${res.count} FAQ card(s) as DRAFT only.`);
        await refreshFaqs();
      } catch (err) {
        state.faqError = err.message || "Import rejected";
        renderFaqEditorPane();
      }
      return;
    }
    if (e.target.id === "dkTaskForm") {
      e.preventDefault();
      const title = $("#dkTaskTitle")?.value?.trim() || "";
      const dueRaw = $("#dkTaskDue")?.value || "";
      if (!title || !dueRaw || !state.detail) return;
      await runAction(() => api(`/api/cases/${state.detail.case.case_id}/tasks`, "POST", { title, due_at: new Date(dueRaw).toISOString() }));
      return;
    }
    if (e.target.id !== "dkComp") return;
    e.preventDefault();
    if (state.sendingReply) return;
    const text = state.draft.trim();
    if (!text || !state.detail) return;
    const k = state.detail.case;
    const isNote = state.composerMode === "note";
    const ep = isNote ? `/api/cases/${k.case_id}/notes` : `/api/cases/${k.case_id}/replies`;
    if (!isNote && !state.pendingReplyIdemKey) {
      state.pendingReplyIdemKey = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID()
        : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    state.sendingReply = true;
    const sendBtn = $("#dkSendBtn");
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = L().sending; }
    try {
      await api(ep, "POST", isNote ? { body: text } : { body: text, idempotency_key: state.pendingReplyIdemKey });
      state.draft = "";
      state.pendingReplyIdemKey = null;
      await refreshAll(state.selectedId);
    } catch (err) {
      showBanner(friendlyError(err, "errSend"), true);
    } finally {
      state.sendingReply = false;
      renderCase();
    }
  };

  $("#dkPhoneTabs").onclick = (e) => {
    const b = e.target.closest("[data-ptab]");
    if (!b) return;
    document.querySelectorAll("[data-ptab]").forEach((x) => x.removeAttribute("aria-current"));
    b.setAttribute("aria-current", "page");
    $("#dkApp").classList.remove("open-case", "show-side");
    if (b.dataset.ptab === "faqs") { state.mode = "faqs"; window.location.hash = "faqs"; void refreshFaqs(); }
    else { state.mode = "board"; window.location.hash = ""; render(); }
  };

  // Command palette (Ctrl+K) + keyboard shortcuts
  let palItems = [], palI = 0;
  function buildPal(q) {
    const all = [
      { label: L().modeBoard, run: () => { state.mode = "board"; window.location.hash = ""; render(); } },
      { label: L().modeFaqs, run: () => { state.mode = "faqs"; window.location.hash = "faqs"; void refreshFaqs(); } },
      { label: "Toggle EN / NL", run: () => { state.lang = state.lang === "en" ? "nl" : "en"; render(); } },
      { label: "Toggle Light / Dark", run: () => { state.theme = state.theme === "dark" ? "light" : "dark"; applyTheme(); } },
    ];
    const f = q.trim().toLowerCase();
    palItems = f ? all.filter((x) => x.label.toLowerCase().includes(f)) : all;
    palI = 0;
    $("#dkPalList").innerHTML = palItems.map((x, i) => `<li role="option" data-pi="${i}" aria-selected="${i === palI}">${esc(x.label)}</li>`).join("");
  }
  function openPal() { $("#dkPal").hidden = false; $("#dkPalIn").value = ""; buildPal(""); $("#dkPalIn").focus(); }
  function closePal() { $("#dkPal").hidden = true; }
  $("#dkCmdBtn").onclick = openPal;
  $("#dkPal").onclick = (e) => {
    if (e.target.id === "dkPal") closePal();
    const li = e.target.closest("[data-pi]");
    if (li) { palItems[Number(li.dataset.pi)]?.run(); closePal(); }
  };
  $("#dkPalIn").oninput = (e) => buildPal(e.target.value);
  $("#dkPalIn").onkeydown = (e) => {
    if (e.key === "Escape") closePal();
    else if (e.key === "ArrowDown") { e.preventDefault(); palI = (palI + 1) % Math.max(1, palItems.length); buildPal($("#dkPalIn").value); }
    else if (e.key === "ArrowUp") { e.preventDefault(); palI = (palI - 1 + palItems.length) % Math.max(1, palItems.length); buildPal($("#dkPalIn").value); }
    else if (e.key === "Enter") { e.preventDefault(); palItems[palI]?.run(); closePal(); }
  };
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && state.staff) { e.preventDefault(); openPal(); }
  });

  // Boot: restore existing session if cookie is valid
  applyTheme();
  api("/api/auth/me").then((r) => { state.staff = r.staff; startPresenceHeartbeat(); return refreshAll(); }).catch(() => render());
})();
