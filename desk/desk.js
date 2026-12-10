// ENG-03 Staff Desk Frontend (Stage 1, no AI — real PostgreSQL API, D1–D10).
(() => {
  const COPY = {
    en: {
      eyebrow: "Flextalent4U internal", loginSub: "Sign in to manage worker support cases (Stage 1, no AI).",
      username: "Username", password: "Password", loginBtn: "Log in",
      loginNotice: "Stage 1 simple login (username = password). Final invite-only + MFA + recovery (A8e–f) comes later.",
      searchCmd: "Search or run a command", logout: "Log out", dutyOn: "On duty", dutyOff: "Off duty",
      views: "Views", queues: "Queues", unassigned: "Unassigned", mine: "My cases", waiting: "Waiting", resolved: "Resolved",
      all: "All queues", intake: "Intake", operations: "Operations", payroll: "Payroll", safety: "Safety", restricted_welfare: "Restricted welfare",
      searchPlaceholder: "Filter by worker ref, SUP, queue...", empty: "Nothing waiting here.",
      noCase: "No case open. Pick a case from the list.", claim: "Claim case", release: "Release", wait: "Set waiting",
      resume: "Resume", resolve: "Resolve", reopen: "Reopen", handback: "Handback to auto",
      replyTab: "Reply on WhatsApp", noteTab: "Internal note (staff only)", sendReply: "Send reply", saveNote: "Save note",
      claimToReply: "Claim this case to reply. A case has one owner at a time.",
      windowExpired: "24-hour reply window expired. Free-form WhatsApp replies blocked; internal notes still work.",
      history: "History", outcome: "Outcome", notResolved: "Not resolved yet", back: "Back",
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
      views: "Overzichten", queues: "Wachtrijen", unassigned: "Niet toegewezen", mine: "Mijn meldingen", waiting: "Wacht", resolved: "Afgerond",
      all: "Alle wachtrijen", intake: "Intake", operations: "Uitvoering", payroll: "Salaris", safety: "Veiligheid", restricted_welfare: "Welzijn (afgeschermd)",
      searchPlaceholder: "Filter op medewerker, SUP, wachtrij...", empty: "Niets te doen hier.",
      noCase: "Geen melding open. Kies een melding uit de lijst.", claim: "Oppakken", release: "Vrijgeven", wait: "Op wachten zetten",
      resume: "Hervatten", resolve: "Afronden", reopen: "Heropenen", handback: "Terug naar auto",
      replyTab: "Antwoord via WhatsApp", noteTab: "Interne notitie (alleen team)", sendReply: "Versturen", saveNote: "Notitie opslaan",
      claimToReply: "Pak deze melding op om te antwoorden. Een melding heeft altijd één eigenaar.",
      windowExpired: "24-uurs venster verlopen. Vrije WhatsApp-antwoorden geblokkeerd; interne notities werken nog wel.",
      history: "Geschiedenis", outcome: "Uitkomst", notResolved: "Nog niet afgerond", back: "Terug",
      outcomes: [
        ["answered", "Vraag beantwoord"],
        ["action_completed", "Opgelost door ons team"],
        ["referred", "Doorgezet naar de planner"],
        ["worker_withdrew", "Geen antwoord nodig"],
        ["duplicate", "Dubbele melding"],
      ],
    },
  };

  const state = {
    lang: "en",
    theme: window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    duty: true,
    staff: null,
    data: null,
    detail: null,
    view: "unassigned",
    queue: "all",
    search: "",
    selectedId: null,
    composerMode: "reply",
    draft: "",
    showResolve: false,
    showReconcile: false,
  };

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const L = () => COPY[state.lang];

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
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }

  function filteredCases() {
    if (!state.data) return [];
    const q = state.search.trim().toLowerCase();
    return state.data.cases.filter((c) => {
      if (state.view === "unassigned" && c.state !== "open") return false;
      if (state.view === "mine" && !(c.assignee === state.staff.actor && c.state !== "resolved")) return false;
      if (state.view === "waiting" && c.state !== "waiting") return false;
      if (state.view === "resolved" && c.state !== "resolved") return false;
      if (state.queue !== "all" && c.queue !== state.queue) return false;
      if (q && !`${c.worker_ref} ${c.sup_id} ${c.queue} ${c.preview}`.toLowerCase().includes(q)) return false;
      return true;
    });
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
    render();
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

    const cnt = state.data.counts;
    $("#dkToday").innerHTML =
      `<span class="dk-stat"><b>${cnt.open}</b>${esc(L().unassigned)}</span>` +
      `<span class="dk-stat"><b>${cnt.claimed}</b>Claimed</span>` +
      `<span class="dk-stat"><b>${cnt.waiting}</b>${esc(L().waiting)}</span>` +
      `<span class="dk-stat"><b>${cnt.resolved}</b>${esc(L().resolved)}</span>` +
      (cnt.overdue ? `<span class="dk-pill p-urgent">Overdue ${cnt.overdue}</span>` : "") +
      (cnt.unknown_outbox ? `<button type="button" class="btn btn-danger" id="dkReconBtn">Unknown outbox (${cnt.unknown_outbox})</button>` : "");
    if ($("#dkReconBtn")) {
      $("#dkReconBtn").onclick = () => { state.showReconcile = !state.showReconcile; renderCase(); };
    }

    // Sidebar: D1 Scoped Views + Queues (locked when not in allowedQueues)
    const views = [
      ["unassigned", L().unassigned, cnt.open],
      ["mine", L().mine, state.data.cases.filter((c) => c.assignee === state.staff.actor && c.state !== "resolved").length],
      ["waiting", L().waiting, cnt.waiting],
      ["resolved", L().resolved, cnt.resolved],
    ];
    const allQueues = ["all", "intake", "operations", "payroll", "safety", "restricted_welfare"];
    $("#dkSide").innerHTML =
      `<h2>${esc(L().views)}</h2>` +
      views.map(([k, lbl, n]) => `<button type="button" class="dk-q" data-view="${k}" aria-current="${state.view === k ? "page" : "false"}"><span>${esc(lbl)}</span><span>${n}</span></button>`).join("") +
      `<hr><h2>${esc(L().queues)}</h2>` +
      allQueues.map((q) => {
        const allowed = q === "all" || state.staff.allowedQueues.includes(q);
        const n = allowed ? state.data.cases.filter((c) => c.state !== "resolved" && (q === "all" || c.queue === q)).length : "🔒";
        return `<button type="button" class="dk-q" data-queue="${q}" ${allowed ? "" : "disabled"} aria-current="${state.queue === q ? "page" : "false"}"><span>${allowed ? "" : "🔒 "}${esc(L()[q])}</span><span>${n}</span></button>`;
      }).join("");

    // Case List
    const rows = filteredCases();
    $("#dkList").innerHTML =
      `<div class="dk-lhead"><h2>${esc(L()[state.view])}</h2><input type="search" id="dkSearch" value="${esc(state.search)}" placeholder="${esc(L().searchPlaceholder)}"/></div>` +
      `<div class="dk-rows" role="list">` +
      (rows.length
        ? rows.map((c) => `
          <button type="button" role="listitem" class="dk-row" data-id="${esc(c.case_id)}" aria-current="${c.case_id === state.selectedId}">
            <span class="dk-r1">
              <span class="dk-pill p-${c.severity}">${esc(c.sup_id)} · ${esc(c.severity)}</span>
              <b>Worker ${esc(c.worker_ref.slice(0, 6))}</b>
              <span class="dk-pill p-${c.automation_state}">${esc(c.automation_state.toUpperCase())}</span>
            </span>
            <span class="dk-prev">${esc(c.preview)}</span>
            <span class="dk-meta">${esc(c.queue)} · ${esc(c.state)} · ${esc(c.assignee || "unassigned")}</span>
          </button>`).join("")
        : `<div class="dk-empty">${esc(L().empty)}</div>`) +
      `</div>`;

    $("#dkSearch").oninput = (e) => { state.search = e.target.value; render(); };
    renderCase();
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
    const { case: k, conversation: conv, timeline } = state.detail;
    const isMine = k.assignee === state.staff.actor;
    const canReply = isMine && k.state !== "resolved" && conv.within_24h_window;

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
    if (k.state === "resolved") {
      actions.push(`<button type="button" class="btn" data-act="reopen">${esc(L().reopen)}</button>`);
    }
    if (conv.automation_state === "human") {
      actions.push(`<button type="button" class="btn btn-warn" data-act="handback">${esc(L().handback)}</button>`);
    }

    box.innerHTML = `
      <div class="dk-chead">
        <div class="dk-chead-row">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn dk-backbtn" data-act="back">← ${esc(L().back)}</button>
            <h2>Worker ${esc(k.worker_ref.slice(0, 6))}</h2>
            <span class="dk-pill p-${k.severity}">${esc(k.sup_id)} · ${esc(k.severity)}</span>
            <span class="dk-pill">${esc(k.queue)} · ${esc(k.state)} · v${k.version}</span>
            <span class="dk-pill p-${conv.automation_state}">${esc(conv.automation_state.toUpperCase())} v${conv.automation_version}</span>
            <span class="dk-pill ${conv.within_24h_window ? "p-auto" : "p-urgent"}">24h: ${conv.within_24h_window ? "Active" : "Expired"}</span>
            ${k.reopen_count ? `<span class="dk-pill">Reopened ${k.reopen_count}×</span>` : ""}
          </div>
          <div class="dk-cacts">${actions.join("")}</div>
        </div>
        ${state.showResolve ? `<div class="dk-cacts">${L().outcomes.map(([code, lbl]) => `<button type="button" class="btn btn-p" data-resolve="${code}">${esc(lbl)} (${code})</button>`).join("")}</div>` : ""}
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
                <button type="button" class="btn ${state.composerMode === "reply" ? "btn-p" : ""}" data-cmode="reply">${esc(L().replyTab)}</button>
                <button type="button" class="btn ${state.composerMode === "note" ? "btn-warn" : ""}" data-cmode="note">${esc(L().noteTab)}</button>
              </div>
              ${state.composerMode === "reply" && !canReply ? `<small style="color:var(--urgent)">${esc(!conv.within_24h_window ? L().windowExpired : L().claimToReply)}</small>` : ""}
            </div>
            <textarea id="dkDraft" ${state.composerMode === "reply" && !canReply ? "disabled" : ""} placeholder="${esc(state.composerMode === "note" ? L().noteTab : L().replyTab)}">${esc(state.draft)}</textarea>
            <div class="dk-comp-row">
              <span style="font-size:12px;color:var(--muted)">Stage 1 · No AI</span>
              <button type="submit" class="btn ${state.composerMode === "note" ? "btn-warn" : "btn-p"}" ${state.composerMode === "reply" && !canReply ? "disabled" : ""}>${esc(state.composerMode === "note" ? L().saveNote : L().sendReply)}</button>
            </div>
          </form>
        </div>
        <aside class="dk-hist">
          <h3>${esc(L().history)}</h3>
          <ol>${k.history.map((h) => `<li><b>${new Date(h.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${esc(h.actor)}</b>${esc(h.from)} → ${esc(h.to)}${h.reason ? ` (${esc(h.reason)})` : ""}</li>`).join("")}</ol>
          <h3>${esc(L().outcome)}</h3>
          <p style="margin:0;color:var(--muted)">${k.outcome ? `${esc(k.outcome.code)} by ${esc(k.outcome.confirmed_by)}` : esc(L().notResolved)}</p>
        </aside>
      </div>`;

    const draftEl = $("#dkDraft");
    if (draftEl) draftEl.oninput = (e) => { state.draft = e.target.value; };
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
      await refreshAll();
    } catch (err) {
      $("#dkLoginErr").textContent = err.message;
      $("#dkLoginErr").hidden = false;
    }
  };
  $("#dkLogout").onclick = async () => {
    await api("/api/auth/logout", "POST");
    state.staff = null; state.data = null; state.detail = null;
    render();
  };
  $("#dkKillSwitch").onclick = () => runAction(async () => {
    const ctrl = state.data.automation_control;
    await api("/api/controls/automation", "POST", { automation_enabled: !ctrl.automation_enabled, expected_version: ctrl.version });
  });
  $("#dkDuty").onclick = () => { state.duty = !state.duty; render(); };
  $("#dkThemeBtn").onclick = () => { state.theme = state.theme === "dark" ? "light" : "dark"; applyTheme(); };
  document.querySelectorAll("[data-lang]").forEach((b) => { b.onclick = () => { state.lang = b.dataset.lang; render(); }; });
  $("#dkSide").onclick = (e) => {
    const v = e.target.closest("[data-view]");
    if (v) { state.view = v.dataset.view; state.showReconcile = false; $("#dkApp").classList.remove("show-side"); render(); return; }
    const q = e.target.closest("[data-queue]");
    if (q && !q.disabled) { state.queue = q.dataset.queue; state.showReconcile = false; $("#dkApp").classList.remove("show-side"); render(); }
  };
  $("#dkList").onclick = (e) => {
    const row = e.target.closest("[data-id]");
    if (row) { state.showReconcile = false; state.showResolve = false; $("#dkApp").classList.add("open-case"); void refreshAll(row.dataset.id); }
  };
  $("#dkCase").onclick = (e) => {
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
    const k = state.detail.case, conv = state.detail.conversation;
    if (act.dataset.act === "back") { $("#dkApp").classList.remove("open-case"); return; }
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
  $("#dkCase").onsubmit = (e) => {
    if (e.target.id !== "dkComp") return;
    e.preventDefault();
    const text = state.draft.trim();
    if (!text) return;
    const k = state.detail.case;
    const ep = state.composerMode === "note" ? `/api/cases/${k.case_id}/notes` : `/api/cases/${k.case_id}/replies`;
    void runAction(async () => { await api(ep, "POST", { body: text }); state.draft = ""; });
  };
  $("#dkPhoneTabs").onclick = (e) => {
    const b = e.target.closest("[data-ptab]");
    if (!b) return;
    document.querySelectorAll("[data-ptab]").forEach((x) => x.removeAttribute("aria-current"));
    b.setAttribute("aria-current", "page");
    $("#dkApp").classList.remove("open-case", "show-side");
    if (b.dataset.ptab === "mine") { state.view = "mine"; render(); }
    else if (b.dataset.ptab === "cases") { state.view = "unassigned"; render(); }
    else if (b.dataset.ptab === "queues" || b.dataset.ptab === "more") { $("#dkApp").classList.add("show-side"); }
  };

  // Command palette (Ctrl+K) + keyboard shortcuts
  let palItems = [], palI = 0;
  function buildPal(q) {
    const all = [
      { label: "View: Unassigned", run: () => { state.view = "unassigned"; render(); } },
      { label: "View: My cases", run: () => { state.view = "mine"; render(); } },
      { label: "View: Waiting", run: () => { state.view = "waiting"; render(); } },
      { label: "View: Resolved", run: () => { state.view = "resolved"; render(); } },
      { label: "Toggle EN / NL", run: () => { state.lang = state.lang === "en" ? "nl" : "en"; render(); } },
      { label: "Toggle Light / Dark", run: () => { state.theme = state.theme === "dark" ? "light" : "dark"; applyTheme(); } },
    ];
    const f = q.trim().toLowerCase();
    palItems = f ? all.filter((x) => x.label.toLowerCase().includes(f)) : all;
    palI = Math.min(palI, Math.max(0, palItems.length - 1));
    $("#dkPalList").innerHTML = palItems.map((x, i) => `<li role="option" data-pi="${i}" aria-selected="${i === palI}">${esc(x.label)}</li>`).join("");
  }
  const openPal = () => { $("#dkPal").hidden = false; $("#dkPalIn").value = ""; palI = 0; buildPal(""); $("#dkPalIn").focus(); };
  const closePal = () => { $("#dkPal").hidden = true; };
  $("#dkCmdBtn").onclick = openPal;
  $("#dkPalIn").oninput = (e) => { palI = 0; buildPal(e.target.value); };
  $("#dkPalList").onclick = (e) => { const li = e.target.closest("[data-pi]"); if (li) { palItems[+li.dataset.pi]?.run(); closePal(); } };
  $("#dkPal").onclick = (e) => { if (e.target.id === "dkPal") closePal(); };
  addEventListener("keydown", (e) => {
    if (!state.staff) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#dkPal").hidden ? openPal() : closePal(); return; }
    if (e.key === "Escape" && !$("#dkPal").hidden) { closePal(); return; }
    if (!$("#dkPal").hidden) {
      if (e.key === "ArrowDown") { e.preventDefault(); palI = (palI + 1) % Math.max(1, palItems.length); buildPal($("#dkPalIn").value); }
      else if (e.key === "ArrowUp") { e.preventDefault(); palI = (palI - 1 + Math.max(1, palItems.length)) % Math.max(1, palItems.length); buildPal($("#dkPalIn").value); }
      else if (e.key === "Enter") { e.preventDefault(); palItems[palI]?.run(); closePal(); }
    }
  });

  applyTheme();
  api("/api/auth/me").then((r) => { state.staff = r.staff; return refreshAll(); }).catch(() => render());
})();
