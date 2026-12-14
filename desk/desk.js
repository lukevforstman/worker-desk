// ENG-03 Staff Desk Frontend — Triage & Task Desk v1 (Stage 1, no AI — real PostgreSQL API).
(() => {
  const COPY = {
    en: {
      eyebrow: "Flextalent4U internal", loginSub: "Sign in to manage worker support cases (Stage 1, no AI).",
      username: "Username", password: "Password", loginBtn: "Log in",
      loginNotice: "Stage 1 simple login (username = password). Final invite-only + MFA + recovery (A8e–f) comes later.",
      searchCmd: "Search or run a command", logout: "Log out", dutyOn: "On duty", dutyOff: "Off duty",
      modeTriage: "Triage", modeTaskDesk: "Task Desk", modeFaqs: "FAQs",
      faqTitle: "Approved FAQ Editor", faqSearchPlaceholder: "Search card_id, intent, locale, status, text...",
      faqImportBtn: "Import JSON", faqSaveBtn: "Save FAQ", faqHistory: "Version history (old versions preserved)",
      faqNoCard: "Select an FAQ card from the list to inspect or edit.",
      triageViews: "Triage views", queues: "Queues",
      unassigned: "Unassigned", mine_due_today: "Mine due today", overdue: "Overdue", urgent: "Urgent",
      sick_today: "Sick today", pickup: "Pickup", pay: "Pay", waiting: "Waiting",
      window_closing_4h: "Window <4h", all_open: "All open", resolved: "Resolved",
      all: "All queues", intake: "Intake", operations: "Operations", payroll: "Payroll", safety: "Safety", restricted_welfare: "Restricted welfare",
      grp_overdue: "Overdue", grp_today: "Today", grp_tomorrow: "Tomorrow", grp_later: "Later", grp_waiting: "Waiting",
      searchPlaceholder: "Search worker ref, name, category, notes...", empty: "Nothing waiting here.",
      noCase: "No case open. Pick a case from the list.", claim: "Claim case", release: "Release", wait: "Set waiting",
      resume: "Resume", resolve: "Resolve", reopen: "Reopen", handback: "Handback to auto",
      replyTab: "Reply on WhatsApp", replyTabTelegram: "Reply on Telegram", noteTab: "Internal note (staff only)", sendReply: "Send reply", sending: "Sending...", saveNote: "Save note",
      claimToReply: "Claim this case to reply. A case has one owner at a time.",
      windowExpired: "24-hour WhatsApp window closed. Free-form reply locked; template-only mode active (unapproved templates blocked). Internal notes still work.",
      history: "History & Audit", outcome: "Outcome", notResolved: "Not resolved yet", back: "Back",
      workerCard: "Worker profile", triageCard: "Case triage", intakeCard: "Category intake", tasksCard: "Follow-up & Snooze",
      noDiagnosisNotice: "Operational sick-call details only — never record diagnosis or medical info.",
      privacyNotice: "No BSN, IBAN, ID number, or payslip uploads in these fields.",
      outcomes: [
        ["answered", "Answered the question"],
        ["action_completed", "Fixed by our team"],
        ["referred", "Passed to the planner"],
        ["worker_withdrew", "No reply needed"],
        ["duplicate", "Duplicate case"],
      ],
    },
    nl: {
      eyebrow: "Flextalent4U intern", loginSub: "Log in om meldingen te behandelen (Fase 1, geen AI).",
      username: "Gebruikersnaam", password: "Wachtwoord", loginBtn: "Inloggen",
      loginNotice: "Fase 1 eenvoudige login (gebruikersnaam = wachtwoord). Definitieve uitnodiging + MFA + herstel (A8e–f) volgt later.",
      searchCmd: "Zoek of voer een opdracht uit", logout: "Uitloggen", dutyOn: "Dienst aan", dutyOff: "Dienst uit",
      modeTriage: "Triage", modeTaskDesk: "Takenlijst", modeFaqs: "FAQs",
      faqTitle: "Goedgekeurde FAQ-editor", faqSearchPlaceholder: "Zoek op card_id, intent, taal, status, tekst...",
      faqImportBtn: "JSON importeren", faqSaveBtn: "FAQ opslaan", faqHistory: "Versiegeschiedenis (oude versies bewaard)",
      faqNoCard: "Kies een FAQ-kaart uit de lijst om te bekijken of te bewerken.",
      triageViews: "Triage-overzichten", queues: "Wachtrijen",
      unassigned: "Niet toegewezen", mine_due_today: "Mijn vandaag", overdue: "Verlopen", urgent: "Urgent",
      sick_today: "Ziek vandaag", pickup: "Vervoer / Pickup", pay: "Salaris", waiting: "Wachtend",
      window_closing_4h: "Venster <4u", all_open: "Alles open", resolved: "Afgerond",
      all: "Alle wachtrijen", intake: "Intake", operations: "Uitvoering", payroll: "Salaris", safety: "Veiligheid", restricted_welfare: "Welzijn (afgeschermd)",
      grp_overdue: "Verlopen", grp_today: "Vandaag", grp_tomorrow: "Morgen", grp_later: "Later", grp_waiting: "Wachtend",
      searchPlaceholder: "Zoek op medewerker, naam, categorie, notities...", empty: "Niets te doen hier.",
      noCase: "Geen melding open. Kies een melding uit de lijst.", claim: "Oppakken", release: "Vrijgeven", wait: "Op wachten zetten",
      resume: "Hervatten", resolve: "Afronden", reopen: "Heropenen", handback: "Terug naar auto",
      replyTab: "Antwoord via WhatsApp", replyTabTelegram: "Antwoord via Telegram", noteTab: "Interne notitie (alleen team)", sendReply: "Versturen", sending: "Versturen...", saveNote: "Notitie opslaan",
      claimToReply: "Pak deze melding op om te antwoorden. Een melding heeft altijd één eigenaar.",
      windowExpired: "24-uurs WhatsApp-venster gesloten. Vrije tekst geblokkeerd; alleen goedgekeurde templates. Interne notities werken nog wel.",
      history: "Geschiedenis & Audit", outcome: "Uitkomst", notResolved: "Nog niet afgerond", back: "Terug",
      workerCard: "Medewerkerprofiel", triageCard: "Triagevelden", intakeCard: "Categorie-intake", tasksCard: "Opvolging & Snooze",
      noDiagnosisNotice: "Alleen operationele ziekmelding — nooit diagnose of medische info invoeren.",
      privacyNotice: "Geen BSN, IBAN, ID-nummer of loonstrook in deze velden.",
      outcomes: [
        ["answered", "Vraag beantwoord"],
        ["action_completed", "Opgelost door ons team"],
        ["referred", "Doorgezet naar de planner"],
        ["worker_withdrew", "Geen antwoord nodig"],
        ["duplicate", "Dubbele melding"],
      ],
    },
  };

  const TRIAGE_VIEWS = [
    "unassigned",
    "mine_due_today",
    "overdue",
    "urgent",
    "sick_today",
    "pickup",
    "pay",
    "waiting",
    "window_closing_4h",
    "all_open",
    "resolved",
  ];

  const state = {
    lang: "en",
    theme: window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    duty: true,
    staff: null,
    data: null,
    detail: null,
    mode: window.location.pathname === "/faqs" || window.location.hash === "#faqs" ? "faqs" : "triage", // "triage" | "task_desk" | "faqs"
    view: "all_open",
    queue: "all",
    search: "",
    selectedId: null,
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
  const L = () => COPY[state.lang];
  let presenceTimer = null;

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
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
      const extra = Array.isArray(json.missing) ? ` (missing: ${json.missing.join(", ")})` : "";
      const err = new Error((json.message || json.error || `HTTP ${res.status}`) + extra);
      err.payload = json;
      throw err;
    }
    return json;
  }

  function formatWindowBadge(status, remainingMin) {
    if (status === "closed") return "24h: Closed (template only)";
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

  function matchesSearch(c, q) {
    if (!q) return true;
    const hay = [
      c.worker_ref,
      c.worker_profile?.display_name || "",
      c.sup_id,
      c.queue,
      c.category,
      c.priority,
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

  function matchesView(c) {
    const todayStr = new Date().toISOString().slice(0, 10);
    const nowMs = Date.now();
    const endOfToday = Date.parse(`${todayStr}T23:59:59.999Z`);
    const tasks = (state.data?.tasks || []).filter((t) => t.case_id === c.case_id && t.status !== "done");

    if (state.view === "resolved") return c.state === "resolved";
    if (c.state === "resolved") return false;
    if (state.view === "all_open") return true;
    if (state.view === "unassigned") return c.state === "open" && !c.assignee;
    if (state.view === "mine_due_today") {
      const ownDue = c.assignee === state.staff.actor && c.due_at && Date.parse(c.due_at) <= endOfToday;
      const taskDue = tasks.some((t) => t.assignee === state.staff.actor && Date.parse(t.due_at) <= endOfToday);
      return Boolean(ownDue || taskDue);
    }
    if (state.view === "overdue") {
      const caseOver = c.due_at && Date.parse(c.due_at) < nowMs;
      const taskOver = tasks.some((t) => Date.parse(t.due_at) < nowMs);
      return Boolean(caseOver || taskOver);
    }
    if (state.view === "urgent") return c.priority === "urgent";
    if (state.view === "sick_today") {
      if (c.category !== "sick") return false;
      const f = c.intake_form || {};
      return f.first_sick_date === todayStr || String(f.reported_at || "").slice(0, 10) === todayStr || String(c.created_at || "").slice(0, 10) === todayStr;
    }
    if (state.view === "pickup") return c.category === "transport";
    if (state.view === "pay") return c.category === "pay";
    if (state.view === "waiting") return c.state === "waiting" || c.waiting_on !== "none";
    if (state.view === "window_closing_4h") return c.window_status === "closing_soon";
    return true;
  }

  function filteredCases() {
    if (!state.data) return [];
    const q = state.search.trim().toLowerCase();
    return state.data.cases.filter((c) => {
      if (state.mode === "triage" && !matchesView(c)) return false;
      if (state.mode === "task_desk" && c.state === "resolved") return false;
      if (state.queue !== "all" && c.queue !== state.queue) return false;
      if (!matchesSearch(c, q)) return false;
      return true;
    });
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
    bar.textContent = `⚠ Collision warning: also viewing this case — ${viewers.map((v) => v.display_name).join(", ")}`;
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
    state.data = await api("/api/cases");
    if (selectId !== undefined) state.selectedId = selectId;
    const rows = filteredCases();
    if (state.selectedId && !state.data.cases.some((c) => c.case_id === state.selectedId)) {
      state.selectedId = rows[0]?.case_id ?? null;
    } else if (!state.selectedId && rows[0]) {
      state.selectedId = rows[0].case_id;
    }
    state.detail = state.selectedId ? await api(`/api/cases/${encodeURIComponent(state.selectedId)}`) : null;
    if (state.mode === "faqs" || !state.faqData) {
      await refreshFaqs(state.selectedFaqKey ?? undefined);
      return;
    }
    render();
  }

  function channelOf(item) {
    if (item && (item.channel === "Telegram" || item.channel === "WhatsApp")) return item.channel;
    return String(item?.conversation_id || "").startsWith("conv_tg_") ? "Telegram" : "WhatsApp";
  }

  function renderRowHtml(c) {
    const isLate = c.due_at && Date.parse(c.due_at) < Date.now() && c.state !== "resolved";
    const dueText = c.due_at ? new Date(c.due_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    const channel = channelOf(c);
    const winClass = c.window_status === "closed" ? "p-closed" : c.window_status === "closing_soon" ? "p-closing_soon" : "p-open";
    const winLabel = channel === "Telegram" ? "No 24h limit" : formatWindowBadge(c.window_status, c.window_remaining_minutes);
    return `
      <button type="button" role="listitem" class="dk-row" data-id="${esc(c.case_id)}" aria-current="${c.case_id === state.selectedId}">
        <span class="dk-r1">
          <span>
            <span class="dk-pill p-ch-${channel.toLowerCase()}">${esc(channel)}</span>
            <span class="dk-pill p-${esc(c.priority)}">${esc(c.priority.toUpperCase())}</span>
            <span class="dk-pill">${esc(c.category)}</span>
            <b>${esc(c.worker_profile?.display_name || `Worker ${c.worker_ref.slice(0, 6)}`)}</b>
          </span>
          <span class="dk-pill ${winClass}">${esc(winLabel)}</span>
        </span>
        <span class="dk-prev">${esc(c.summary || c.preview)}</span>
        ${c.next_action_text ? `<span class="dk-meta">Next (${esc(c.next_action_type)}): <b>${esc(c.next_action_text)}</b></span>` : ""}
        <span class="dk-meta">
          <span>${esc(c.queue)} · ${esc(c.state)} · ${esc(c.assignee || "unassigned")} · ${esc(c.language.toUpperCase())}</span>
          ${dueText ? `<span class="dk-due ${isLate ? "late" : ""}">Due ${esc(dueText)}</span>` : ""}
          ${c.waiting_on !== "none" ? `<span class="dk-pill p-human">Waiting: ${esc(c.waiting_on)}</span>` : ""}
          ${c.open_tasks_count ? `<span class="dk-pill">Tasks: ${c.open_tasks_count}</span>` : ""}
        </span>
        ${c.tags?.length ? `<span class="dk-tags">${c.tags.map((t) => `<span class="dk-tag">#${esc(t)}</span>`).join("")}</span>` : ""}
      </button>`;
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
    if (!state.staff || !state.data) return;

    const ctrl = state.data.automation_control;
    const ksBtn = $("#dkKillSwitch");
    ksBtn.textContent = ctrl.automation_enabled ? "Auto ON" : "Auto PAUSED";
    ksBtn.className = "dk-ks" + (ctrl.automation_enabled ? "" : " off");
    ksBtn.disabled = !state.staff.canManageKillSwitch;

    $("#dkDuty").setAttribute("aria-checked", String(state.duty));
    $("#dkDutyLbl").textContent = state.duty ? L().dutyOn : L().dutyOff;
    $("#dkMe").innerHTML = `<b>${esc(state.staff.displayName)}</b><small>${esc(state.lang === "nl" ? state.staff.roleNl : state.staff.roleEn)}</small>`;

    const tc = state.data.triage_counts || {};
    const cnt = state.data.counts;
    const faqConflictsCount = state.faqData?.conflicts?.length || 0;
    $("#dkToday").innerHTML =
      `<span class="dk-stat"><b>${tc.unassigned ?? cnt.open}</b>${esc(L().unassigned)}</span>` +
      `<span class="dk-stat"><b>${tc.mine_due_today ?? 0}</b>${esc(L().mine_due_today)}</span>` +
      `<span class="dk-stat"><b>${tc.waiting ?? cnt.waiting}</b>${esc(L().waiting)}</span>` +
      (tc.overdue ? `<span class="dk-pill p-urgent">Overdue ${tc.overdue}</span>` : "") +
      (tc.window_closing_4h ? `<span class="dk-pill p-closing_soon">Window &lt;4h: ${tc.window_closing_4h}</span>` : "") +
      (faqConflictsCount ? `<button type="button" class="btn btn-danger" id="dkFaqConflictJump">FAQ conflict (${faqConflictsCount})</button>` : "") +
      (cnt.unknown_outbox ? `<button type="button" class="btn btn-danger" id="dkReconBtn">Unknown outbox (${cnt.unknown_outbox})</button>` : "");
    if ($("#dkFaqConflictJump")) {
      $("#dkFaqConflictJump").onclick = () => { state.mode = "faqs"; window.location.hash = "faqs"; void refreshFaqs(); };
    }
    if ($("#dkReconBtn")) {
      $("#dkReconBtn").onclick = () => { state.showReconcile = !state.showReconcile; renderCase(); };
    }

    // Left Sidebar: Triage / Task Desk / FAQs mode switch + 10 Triage views + Queues
    const allQueues = ["all", "intake", "operations", "payroll", "safety", "restricted_welfare"];
    $("#dkSide").innerHTML =
      `<div class="dk-mode-seg" role="group" aria-label="Desk mode">
        <button type="button" data-mode="triage" aria-pressed="${state.mode === "triage"}">${esc(L().modeTriage)}</button>
        <button type="button" data-mode="task_desk" aria-pressed="${state.mode === "task_desk"}">${esc(L().modeTaskDesk)}</button>
        <button type="button" data-mode="faqs" aria-pressed="${state.mode === "faqs"}">${esc(L().modeFaqs)}${faqConflictsCount ? ` ⚠` : ""}</button>
      </div>` +
      `<h2>${esc(L().triageViews)}</h2>` +
      TRIAGE_VIEWS.map((k) => {
        const n = tc[k] ?? 0;
        const cntCls = (k === "overdue" || k === "urgent") && n > 0 ? "alert" : k === "window_closing_4h" && n > 0 ? "warn" : "";
        return `<button type="button" class="dk-q" data-view="${k}" aria-current="${state.mode === "triage" && state.view === k ? "page" : "false"}"><span>${esc(L()[k] || k)}</span><span class="dk-cnt ${cntCls}">${n}</span></button>`;
      }).join("") +
      `<hr><h2>${esc(L().queues)}</h2>` +
      allQueues.map((q) => {
        const allowed = q === "all" || state.staff.allowedQueues.includes(q);
        const n = allowed ? state.data.cases.filter((c) => c.state !== "resolved" && (q === "all" || c.queue === q)).length : "🔒";
        return `<button type="button" class="dk-q" data-queue="${q}" ${allowed ? "" : "disabled"} aria-current="${state.queue === q ? "page" : "false"}"><span>${allowed ? "" : "🔒 "}${esc(L()[q])}</span><span class="dk-cnt">${n}</span></button>`;
      }).join("");

    if (state.mode === "faqs") {
      renderFaqListAndEditor();
      return;
    }

    // Middle Pane: Triage list OR Task Desk grouped list (Overdue/Today/Tomorrow/Later/Waiting — list, NOT kanban)
    const rows = filteredCases();
    const byId = new Map(rows.map((c) => [c.case_id, c]));
    let listBody = "";
    if (state.mode === "task_desk") {
      const groups = state.data.task_desk_groups || { overdue: [], today: [], tomorrow: [], later: [], waiting: [] };
      const order = ["overdue", "today", "tomorrow", "later", "waiting"];
      const sections = order.map((g) => {
        const items = (groups[g] || []).map((id) => byId.get(id)).filter(Boolean);
        return `
          <div class="dk-group-hdr g-${g}"><span>${esc(L()[`grp_${g}`] || g)}</span><span>${items.length}</span></div>
          ${items.length ? items.map(renderRowHtml).join("") : `<div class="dk-meta" style="padding:8px 14px">${esc(L().empty)}</div>`}`;
      });
      listBody = sections.join("");
    } else {
      listBody = rows.length ? rows.map(renderRowHtml).join("") : `<div class="dk-empty">${esc(L().empty)}</div>`;
    }

    $("#dkList").innerHTML =
      `<div class="dk-lhead">
        <div class="dk-lhead-top">
          <h2>${esc(state.mode === "task_desk" ? L().modeTaskDesk : (L()[state.view] || state.view))}</h2>
          <span class="dk-pill">${rows.length}</span>
        </div>
        <input type="search" id="dkSearch" value="${esc(state.search)}" placeholder="${esc(L().searchPlaceholder)}"/>
      </div>
      <div class="dk-rows" role="list">${listBody}</div>`;

    $("#dkSearch").oninput = (e) => { state.search = e.target.value; render(); };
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
      if (!String(f.period ?? "").trim()) miss.push("pay.period");
      if (f.hours_disputed === undefined || f.hours_disputed === null || String(f.hours_disputed).trim() === "") miss.push("pay.hours_disputed");
    }
    if (triage.category === "sick") {
      if (!String(f.reported_at ?? "").trim()) miss.push("sick.reported_at");
      if (!String(f.first_sick_date ?? "").trim()) miss.push("sick.first_sick_date");
      if (!String(f.expected_duration ?? "").trim()) miss.push("sick.expected_duration");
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
          <h2>${esc(L().faqTitle)}</h2>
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
    if (state.showReconcile && state.data?.unknown_replies.length) {
      box.innerHTML = `<div class="dk-chead"><h2>Unknown Outbox Reconciliation (A7b)</h2><p style="margin:0;color:var(--muted)">Never auto-resend unknown sends. Confirm status manually.</p></div>` +
        `<div class="dk-conv">` +
        state.data.unknown_replies.map((r) => `
          <div class="dk-b">
            <div>${esc(r.body)}</div>
            <small>Reply ${esc(r.reply_id.slice(0, 8))} · Case ${esc(r.case_id.slice(0, 8))}</small>
            <div class="dk-cacts" style="margin-top:8px">
              <button type="button" class="btn btn-p" data-recon="${esc(r.reply_id)}" data-res="accepted">Mark Accepted</button>
              <button type="button" class="btn btn-danger" data-recon="${esc(r.reply_id)}" data-res="failed">Mark Failed (allow retry_of)</button>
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

    const channel = channelOf(k);
    const replyLabel = channel === "Telegram" ? L().replyTabTelegram : L().replyTab;
    const isMine = k.assignee === state.staff.actor;
    const isWindowClosed = channel !== "Telegram" && (conv.window_status === "closed" || !conv.within_24h_window);
    const canFreeReply = isMine && k.state !== "resolved" && !isWindowClosed;
    const missFields = missingResolveFields(triage);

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
    const winCls = conv.window_status === "closed" ? "p-closed" : conv.window_status === "closing_soon" ? "p-closing_soon" : "p-open";
    const winLabel = channel === "Telegram" ? "No 24h limit" : formatWindowBadge(conv.window_status, conv.window_remaining_minutes);

    box.innerHTML = `
      <div class="dk-collision" id="dkCollision" ${activeViewers?.length ? "" : "hidden"}>
        ${activeViewers?.length ? `⚠ Collision warning: also viewing this case — ${esc(activeViewers.map((v) => v.display_name).join(", "))}` : ""}
      </div>
      <div class="dk-chead">
        <div class="dk-chead-row">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <button type="button" class="btn dk-backbtn" data-act="back">← ${esc(L().back)}</button>
            <h2>${esc(wp.display_name)}</h2>
            <span class="dk-pill p-ch-${channel.toLowerCase()}">${esc(channel)}</span>
            <span class="dk-pill p-${esc(triage.priority)}">${esc(triage.priority.toUpperCase())}</span>
            <span class="dk-pill">${esc(triage.category)} · ${esc(k.sup_id)}</span>
            <span class="dk-pill">${esc(k.queue)} · ${esc(k.state)} · v${k.version}</span>
            <span class="dk-pill p-${conv.automation_state}">${esc(conv.automation_state.toUpperCase())} v${conv.automation_version}</span>
            <span class="dk-pill ${winCls}">${esc(winLabel)}</span>
            ${conv.first_contact_disclosed_at ? `<span class="dk-pill p-open">Disclosure sent</span>` : ""}
            ${wp.opt_in_status === "opted_out" ? `<span class="dk-pill p-urgent">OPTED OUT</span>` : ""}
            ${k.reopen_count ? `<span class="dk-pill">Reopened ${k.reopen_count}×</span>` : ""}
          </div>
          <div class="dk-cacts">${actions.join("")}</div>
        </div>
        <div class="dk-assign-bar">
          <label>Assignee:
            <select id="dkAssignSel" ${k.state === "resolved" ? "disabled" : ""}>
              <option value="">Unassigned</option>
              ${eligibleStaff.map((s) => `<option value="${esc(s.actor)}" ${k.assignee === s.actor ? "selected" : ""}>${esc(s.display_name)} (${s.on_duty ? "On duty" : "Off"} · ${s.languages.join("/").toUpperCase()} · ${s.open_load} open / ${s.due_today_load} due today)</option>`).join("")}
            </select>
          </label>
          ${suggested && k.state !== "resolved" ? `<span class="dk-suggest">Suggested: <b>${esc(suggested.display_name)}</b> (${esc(suggested.reason)}) ${k.assignee !== suggested.actor ? `<button type="button" class="btn" style="min-height:22px;padding:0 6px;font-size:11px" data-suggest="${esc(suggested.actor)}">Apply</button>` : ""}</span>` : ""}
        </div>
        ${state.showResolve ? `
          <div style="display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--line)">
            ${missFields.length ? `<div class="dk-privacy-note">Resolve gate: fill required fields in sidebar first — <b>${esc(missFields.join(", "))}</b></div>` : ""}
            <div class="dk-cacts">
              <span class="dk-pill">Category: ${esc(triage.category)}</span>
              ${L().outcomes.map(([code, lbl]) => `<button type="button" class="btn btn-p" data-resolve="${code}">${esc(lbl)} (${code})</button>`).join("")}
            </div>
          </div>` : ""}
      </div>

      <div class="dk-body">
        <div class="dk-thread">
          <div class="dk-conv">
            ${timeline.map((m) => `
              <div class="dk-b ${esc(m.kind)} ${m.state === "suppressed" ? "suppressed" : ""}">
                <div>${esc(m.body)}</div>
                <small>
                  <span>${esc(m.actor)} · ${new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  <span>
                    ${m.state ? `<span class="dk-pill">${esc(m.state.toUpperCase())}</span>` : ""}
                    ${m.state === "failed" && m.reply_id ? `<button type="button" class="btn" style="min-height:24px;padding:0 8px" data-retry="${esc(m.reply_id)}" data-body="${esc(m.body)}">Retry (retry_of)</button>` : ""}
                  </span>
                </small>
              </div>`).join("")}
          </div>

          <form class="dk-comp" id="dkComp">
            <div class="dk-comp-row">
              <div class="dk-cacts">
                <button type="button" class="btn ${state.composerMode === "reply" ? "btn-p" : ""}" data-cmode="reply">${esc(replyLabel)}</button>
                <button type="button" class="btn ${state.composerMode === "note" ? "btn-warn" : ""}" data-cmode="note">${esc(L().noteTab)}</button>
              </div>
              ${state.composerMode === "reply" && !isMine && k.state !== "resolved" ? `<small style="color:var(--urgent)">${esc(L().claimToReply)}</small>` : ""}
            </div>

            ${state.composerMode === "reply" && isWindowClosed ? `
              <div class="dk-tpl-box">
                <strong>${esc(L().windowExpired)}</strong>
                ${(templates || []).map((t) => `
                  <div class="dk-tpl-item">
                    <div>
                      <b>${esc(t.template_name)}</b> <span class="dk-pill">${esc(t.language.toUpperCase())}</span>
                      <span class="dk-pill ${t.approved ? "p-open" : "p-closed"}">${t.approved ? "APPROVED" : "UNAPPROVED"}</span>
                      <div style="color:var(--muted);margin-top:2px">${esc(t.body_preview)}</div>
                    </div>
                    <button type="button" class="btn" data-tpl-send="${esc(t.template_id)}" ${t.approved && isMine ? "" : "disabled"} title="${t.approved ? "Send approved template" : "Blocked until approved"}">Send template</button>
                  </div>`).join("")}
              </div>` : `
              <textarea id="dkDraft" ${state.composerMode === "reply" && !canFreeReply ? "disabled" : ""} placeholder="${esc(state.composerMode === "note" ? L().noteTab : replyLabel)}">${esc(state.draft)}</textarea>
              <div class="dk-comp-row">
                <span style="font-size:12px;color:var(--muted)">Stage 1 · No AI · Double-send protected</span>
                <button type="submit" id="dkSendBtn" class="btn ${state.composerMode === "note" ? "btn-warn" : "btn-p"}" ${state.sendingReply || (state.composerMode === "reply" && !canFreeReply) ? "disabled" : ""}>${esc(state.sendingReply ? L().sending : (state.composerMode === "note" ? L().saveNote : L().sendReply))}</button>
              </div>`}
          </form>
        </div>

        <aside class="dk-hist" id="dkSidebar">
          <section class="dk-card">
            <h3><span>${esc(L().workerCard)}</span><span class="dk-pill">${esc(wp.language.toUpperCase())}</span></h3>
            <dl class="dk-kv">
              <dt>Worker ref</dt><dd>${esc(wp.worker_ref)}</dd>
              <dt>Phone</dt><dd>${esc(wp.masked_phone)}</dd>
              <dt>Site</dt><dd>${esc(wp.site_code || "—")}</dd>
              <dt>Pickup</dt><dd>${esc(wp.pickup_code || "—")}</dd>
              <dt>Housing</dt><dd>${esc(wp.housing_code || "—")}</dd>
              <dt>Opt-in</dt><dd>${esc(wp.opt_in_status)}</dd>
              <dt>Disclosure</dt><dd>${conv.first_contact_disclosed_at ? "Disclosure sent" : "Pending"}</dd>
            </dl>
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
                  ${["urgent", "high", "normal", "low"].map((p) => `<option value="${p}" ${triage.priority === p ? "selected" : ""}>${p}</option>`).join("")}
                </select>
              </label>
              <label>Due at<input type="datetime-local" data-triage="due_at" value="${esc(toDatetimeLocal(triage.due_at))}" /></label>
              <label>Language
                <select data-triage="language">
                  ${["en", "nl", "pl", "ro", "other"].map((lg) => `<option value="${lg}" ${triage.language === lg ? "selected" : ""}>${lg.toUpperCase()}</option>`).join("")}
                </select>
              </label>
              <label>Next action type
                <select data-triage="next_action_type">
                  ${["review", "call", "reply", "escalate", "follow_up", "verify_docs", "cover_shift"].map((at) => `<option value="${at}" ${triage.next_action_type === at ? "selected" : ""}>${at}</option>`).join("")}
                </select>
              </label>
              <label>Waiting on
                <select data-triage="waiting_on">
                  ${["none", "worker", "internal"].map((w) => `<option value="${w}" ${triage.waiting_on === w ? "selected" : ""}>${w}</option>`).join("")}
                </select>
              </label>
            </div>
            <div class="dk-form-col">
              <label>Next action<input data-triage="next_action_text" value="${esc(triage.next_action_text || "")}" placeholder="Concrete next step..." /></label>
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
                      <small style="color:var(--muted)">Due ${new Date(t.due_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} · ${esc(t.status)}</small>
                    </div>
                    ${t.status !== "done" ? `
                      <div style="display:flex;gap:4px">
                        <button type="button" class="btn" style="min-height:24px;padding:0 6px;font-size:11px" data-task-snooze="${esc(t.task_id)}" title="Snooze +24h">+1d</button>
                        <button type="button" class="btn btn-p" style="min-height:24px;padding:0 6px;font-size:11px" data-task-done="${esc(t.task_id)}" title="Complete">✓</button>
                      </div>` : ""}
                  </div>`).join("")
              : `<small style="color:var(--muted)">No follow-ups scheduled.</small>`}
            <form id="dkTaskForm" class="dk-form-col" style="margin-top:4px">
              <input id="dkTaskTitle" placeholder="Follow-up task title..." required />
              <div style="display:flex;gap:4px">
                <input id="dkTaskDue" type="datetime-local" required />
                <button type="submit" class="btn btn-p" style="min-height:30px;padding:0 10px">Add</button>
              </div>
            </form>
          </section>

          <section class="dk-card">
            <h3>${esc(L().outcome)}</h3>
            <p style="margin:0;color:var(--muted)">${k.outcome ? `${esc(k.outcome.code)} by ${esc(k.outcome.confirmed_by)}` : esc(L().notResolved)}</p>
            <h3>${esc(L().history)}</h3>
            <ol>
              ${k.history.map((h) => `<li><b>${new Date(h.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${esc(h.actor)}</b>${esc(h.from)} → ${esc(h.to)}${h.reason ? ` (${esc(h.reason)})` : ""}</li>`).join("")}
              ${(caseEvents || []).slice(-8).map((ev) => `<li><b>${new Date(ev.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${esc(ev.actor)}</b>${esc(ev.event_type)}${ev.reason ? ` (${esc(ev.reason)})` : ""}</li>`).join("")}
            </ol>
          </section>
        </aside>
      </div>`;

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
          reason = prompt("Reason for reassignment (required for audit):");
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
      showBanner(err.message || "Validation failed", true);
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

  async function runAction(fn) {
    try {
      await fn();
      await refreshAll(state.selectedId);
    } catch (err) {
      showBanner(err.message || "Action failed", true);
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
      $("#dkLoginErr").textContent = err.message;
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
      state.mode = m.dataset.mode;
      state.showReconcile = false;
      state.faqError = "";
      $("#dkApp").classList.remove("show-side");
      if (state.mode === "faqs") { window.location.hash = "faqs"; void refreshFaqs(); return; }
      window.location.hash = "";
      render();
      return;
    }
    const v = e.target.closest("[data-view]");
    if (v) { state.mode = "triage"; state.view = v.dataset.view; state.showReconcile = false; $("#dkApp").classList.remove("show-side"); render(); return; }
    const q = e.target.closest("[data-queue]");
    if (q && !q.disabled) { state.queue = q.dataset.queue; state.showReconcile = false; $("#dkApp").classList.remove("show-side"); render(); }
  };

  $("#dkList").onclick = (e) => {
    const faqRow = e.target.closest("[data-faq-key]");
    if (faqRow) {
      state.faqError = "";
      $("#dkApp").classList.add("open-case");
      void refreshFaqs(faqRow.dataset.faqKey);
      return;
    }
    const row = e.target.closest("[data-id]");
    if (row) { state.showReconcile = false; state.showResolve = false; state.autosaveMsg = ""; $("#dkApp").classList.add("open-case"); void refreshAll(row.dataset.id); }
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
        reason = prompt("Reason for reassignment (required for audit):");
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
      const reason = prompt("Reason for releasing case:");
      if (reason) void runAction(() => api(`/api/cases/${k.case_id}/release`, "POST", { expected_version: k.version, reason }));
    }
    if (act.dataset.act === "reopen") {
      const reason = prompt("Reason for reopening case:");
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
      showBanner(err.message || "Send failed", true);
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
    if (b.dataset.ptab === "mine") { state.mode = "triage"; state.view = "mine_due_today"; render(); }
    else if (b.dataset.ptab === "cases") { state.mode = "triage"; state.view = "all_open"; render(); }
    else if (b.dataset.ptab === "queues" || b.dataset.ptab === "more") { $("#dkApp").classList.add("show-side"); }
  };

  // Command palette (Ctrl+K) + keyboard shortcuts
  let palItems = [], palI = 0;
  function buildPal(q) {
    const all = [
      { label: "Mode: Triage Views", run: () => { state.mode = "triage"; render(); } },
      { label: "Mode: Task Desk (Overdue/Today/Tomorrow/Later/Waiting)", run: () => { state.mode = "task_desk"; render(); } },
      { label: "Mode: FAQ Editor (Approved Answers)", run: () => { state.mode = "faqs"; window.location.hash = "faqs"; void refreshFaqs(); } },
      ...TRIAGE_VIEWS.map((v) => ({ label: `View: ${L()[v] || v}`, run: () => { state.mode = "triage"; state.view = v; render(); } })),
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
