// Spec Kit 001-worker-intake-conversation — Desk & Admin UI Render Unit Tests (T-4).
// Verifies EN/NL Intake Summary card + board pill in desk/desk.js and read-only
// Worker Intake card in desk/admin/admin.js with zero raw IDs and zero write-verb regressions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function loadDeskScriptIntoFakeDom(opts: {
  lang: "en" | "nl";
  caseItem: Record<string, unknown>;
  caseDetail: Record<string, unknown>;
}) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");

  const elements = new Map<string, Record<string, unknown>>();
  const makeEl = (id: string) => {
    const classes = new Set<string>();
    const el: Record<string, unknown> = {
      id,
      innerHTML: "",
      textContent: "",
      value: "",
      hidden: false,
      disabled: false,
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      className: "",
      classList: {
        toggle(cls: string, force?: boolean) {
          if (force === undefined) {
            if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          } else if (force) classes.add(cls);
          else classes.delete(cls);
        },
        add(cls: string) { classes.add(cls); },
        remove(cls: string) { classes.delete(cls); },
      },
      setAttribute(k: string, v: string) { (this.attrs as Record<string, string>)[k] = v; },
      getAttribute(k: string) { return (this.attrs as Record<string, string>)[k] ?? null; },
      addEventListener() {},
      contains() { return false; },
      focus() {},
    };
    elements.set(`#${id}`, el);
    return el;
  };

  for (const id of [
    "dkLogin", "dkApp", "dkLoginForm", "dkUser", "dkPass", "dkLoginErr",
    "dkKillSwitch", "dkDuty", "dkDutyLbl", "dkMe", "dkToday", "dkSide",
    "dkList", "dkCase", "dkMenuBtn", "dkThemeBtn", "dkLogoutBtn",
    "dkPalOverlay", "dkPalInput", "dkPalList", "dkFaqImportModal",
    "dkFaqImportJson", "dkFaqImportFile", "dkFaqImportErr", "dkFaqImportBtn",
    "dkFaqImportClose", "dkFaqImportGo", "dkErr", "dkErrMsg", "dkErrClose",
  ]) {
    makeEl(id);
  }

  const storage = new Map<string, string>([
    ["wd_lang", opts.lang],
    ["dk_lang", opts.lang],
  ]);
  const langButtons = [
    { dataset: { lang: "en" }, setAttribute() {}, onclick: null as (() => void) | null },
    { dataset: { lang: "nl" }, setAttribute() {}, onclick: null as (() => void) | null },
  ];

  const documentObj = {
    documentElement: { lang: opts.lang, dataset: {} as Record<string, string> },
    activeElement: null,
    body: { addEventListener() {} },
    querySelector(sel: string) {
      if (sel === "#dkBoardWrap" || sel === "#dkReconBtn") return null;
      if (sel.startsWith("#")) {
        if (!elements.has(sel)) makeEl(sel.slice(1));
        return elements.get(sel) ?? null;
      }
      return elements.get(sel) ?? null;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-lang]") return langButtons;
      return [];
    },
    addEventListener() {},
  };

  const jsonResp = (data: unknown, status = 200) => {
    const body = JSON.stringify(data);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
      json: async () => data,
    };
  };

  const apiHandler = async (url: string) => {
    if (url === "/api/auth/me") {
      return jsonResp({
        staff: {
          username: "joost",
          actor: "staff-joost",
          displayName: "Joost",
          role: "staff",
          roleEn: "Operations & Payroll Lead",
          roleNl: "Teamleider Uitvoering & Salaris",
          allowedQueues: ["intake", "operations", "payroll", "safety"],
          canManageKillSwitch: true,
        },
      });
    }
    if (url === "/api/cases") {
      return jsonResp({
        automation_control: { automation_enabled: true },
        counts: { open: 1, claimed: 0, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
        cases: [opts.caseItem],
        tasks: [],
        staff_directory: [],
        controlled_tags: [],
        templates: [],
        unknown_replies: [],
      });
    }
    if (url.startsWith("/api/cases/")) {
      return jsonResp(opts.caseDetail);
    }
    if (url === "/api/faqs") {
      return jsonResp({ cards: [], summary: {} });
    }
    return jsonResp({});
  };

  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Date,
    URL,
    encodeURIComponent,
    decodeURIComponent,
    document: documentObj,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    fetch: apiHandler,
    location: { hash: "", pathname: "/", search: "" },
    history: { replaceState() {} },
    addEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(gdprJs, ctx);
  vm.runInContext(deskJs, ctx);

  return { elements, ctx, langButtons };
}

test("desk/desk.js renders Intake Summary card & board pill in EN and NL with zero raw IDs", async () => {
  const caseId = "11111111-2222-4333-8444-555555555555";
  const caseItem = {
    case_id: caseId,
    conversation_id: "conv_tg_synth_01",
    channel: "Telegram",
    worker_ref: "worker:tg_0123456789abcdef",
    sup_id: "SUP-02",
    queue: "payroll",
    visibility: "restricted",
    severity: "routine",
    state: "open",
    assignee: null,
    version: 0,
    created_at: "2026-12-26T12:00:00.000Z",
    next_update_due: null,
    reopen_count: 0,
    outcome: null,
    history: [],
    automation_state: "auto",
    automation_version: 0,
    last_inbound_at: "2026-12-26T12:02:00.000Z",
    within_24h_window: true,
    window_closes_at: null,
    window_status: "open",
    window_remaining_minutes: null,
    pending_auto_reply: false,
    attachment_present: false,
    preview: "My pay is wrong this week",
    category: "pay",
    priority: "normal",
    due_at: null,
    next_action_text: "",
    next_action_type: "review",
    waiting_on: "none",
    waiting_since: null,
    summary: "Pay period check",
    language: "en",
    tags: [],
    intake_form: {},
    worker_profile: {
      worker_ref: "worker:tg_0123456789abcdef",
      environment: "staging",
      display_name: "Worker 0123456789abcdef",
      language: "en",
      masked_phone: "",
      site_code: null,
      pickup_code: null,
      housing_code: null,
      opt_in_status: "opted_in",
    },
    notes_text: "",
    open_tasks_count: 0,
    next_task_due_at: null,
    intake_badge: { status: "completed", answered_count: 2, max_steps: 2 },
  };
  const caseDetail = {
    case: caseItem,
    conversation: {
      conversation_id: caseItem.conversation_id,
      channel: "Telegram",
      automation_state: "auto",
      automation_version: 0,
      first_contact_disclosed_at: "2026-12-26T12:00:00.000Z",
      last_inbound_at: "2026-12-26T12:02:00.000Z",
      within_24h_window: true,
      window_closes_at: null,
      window_status: "open",
      window_remaining_minutes: null,
    },
    triage: {
      case_id: caseId,
      category: "pay",
      priority: "normal",
      due_at: null,
      next_action_text: "",
      next_action_type: "review",
      waiting_on: "none",
      waiting_since: null,
      summary: "Pay period check",
      language: "en",
      tags: [],
      intake_form: {},
      updated_at: "2026-12-26T12:02:00.000Z",
    },
    worker_profile: caseItem.worker_profile,
    case_events: [],
    tasks: [],
    suggested_assignee: null,
    staff_directory: [],
    controlled_tags: [],
    templates: [],
    active_viewers: [],
    intake_summary: {
      topic: "pay",
      status: "completed",
      answered_count: 2,
      max_steps: 2,
      missing_count: 0,
      answers: [
        {
          step: 1,
          question_key: "pay_period",
          label_en: "Pay period",
          label_nl: "Betaalperiode",
          answer: "Week 51",
          redacted: false,
          answered_at: "2026-12-26T12:01:00.000Z",
        },
        {
          step: 2,
          question_key: "issue_type",
          label_en: "What looks wrong",
          label_nl: "Wat er niet klopt",
          answer: "6 hours missing",
          redacted: false,
          answered_at: "2026-12-26T12:02:00.000Z",
        },
      ],
      updated_at: "2026-12-26T12:02:00.000Z",
    },
    timeline: [],
    audits: [],
  };

  for (const lang of ["en", "nl"] as const) {
    const { elements, langButtons } = loadDeskScriptIntoFakeDom({ lang, caseItem, caseDetail });
    await new Promise((r) => setTimeout(r, 60));
    if (lang === "nl") {
      langButtons[1]!.onclick?.();
      await new Promise((r) => setTimeout(r, 20));
    }
    const listHtml = String(elements.get("#dkList")?.innerHTML ?? "");
    assert.ok(listHtml.includes("Intake 2/2"), `Board card must show Intake 2/2 pill (${lang})`);
    assert.ok(!listHtml.includes("INTAKE-PAY-V1"), `Board card must never show raw card_id (${lang})`);

    // Open the case by triggering the delegated click handler on #dkList
    const listEl = elements.get("#dkList") as { onclick?: (e: unknown) => void };
    assert.equal(typeof listEl.onclick, "function", "#dkList must have click handler");
    listEl.onclick!({
      target: {
        closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: caseId } } : null),
      },
    });
    await new Promise((r) => setTimeout(r, 60));

    const caseHtml = String(elements.get("#dkCase")?.innerHTML ?? "");
    assert.ok(caseHtml.includes('data-card="intake-summary"'), `Details pane must render intake-summary card (${lang})`);
    assert.ok(caseHtml.includes(lang === "nl" ? "Intake-overzicht" : "Intake summary"), `Card title in ${lang}`);
    assert.ok(caseHtml.includes(lang === "nl" ? "Compleet" : "Complete"), `Status badge in ${lang}`);
    assert.ok(caseHtml.includes(lang === "nl" ? "Betaalperiode" : "Pay period"), `Q1 label in ${lang}`);
    assert.ok(caseHtml.includes("Week 51"), `Q1 answer visible (${lang})`);
    assert.ok(caseHtml.includes("6 hours missing"), `Q2 answer visible (${lang})`);
    assert.ok(!caseHtml.includes("INTAKE-PAY-V1"), `No raw card_id in Details pane (${lang})`);
  }

  // Verify EN & NL Intake Summary copy & structure directly from desk.js source
  const deskSrc = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  assert.ok(deskSrc.includes('intakeSummaryCard: "Intake summary"'));
  assert.ok(deskSrc.includes('intakeSummaryCard: "Intake-overzicht"'));
  assert.ok(deskSrc.includes('data-card="intake-summary"'));
});

test("desk/admin/admin.js renders read-only Worker Intake card in EN and NL with zero mutation verbs", async () => {
  const adminJs = readFileSync(new URL("../../desk/admin/admin.js", import.meta.url), "utf8");
  assert.equal(
    /\b(?:POST|PUT|PATCH|DELETE)\b/.test(adminJs),
    false,
    "desk/admin/admin.js must never contain write HTTP verbs",
  );

  const elements = new Map<string, Record<string, unknown>>();
  for (const id of ["admHeading", "admSubtitle", "admRoBadge", "admRefreshBtn", "admFooter", "admChecked", "admGrid", "admErrBanner"]) {
    elements.set(`#${id}`, { id, innerHTML: "", textContent: "", hidden: false, onclick: null });
  }
  const langButtons: Array<{ dataset: { lang: string }; setAttribute: () => void; onclick: (() => void) | null }> = [
    { dataset: { lang: "en" }, setAttribute() {}, onclick: null },
    { dataset: { lang: "nl" }, setAttribute() {}, onclick: null },
  ];
  const calls: Array<{ url: string; method: string }> = [];

  const sampleHealth = {
    checked_at: "2026-12-26T12:00:00.000Z",
    read_only: true,
    deploy: { deployed_sha: "d59e13c", deployed_sha_short: "d59e13c", environment: "staging", node_version: "v24", uptime_seconds: 60 },
    services: {
      desk: { status: "ok", port: 8787 },
      postgres: { status: "ok", latency_ms: 2 },
      telegram_webhook: { status: "ok", http_status: 200, adapter: "telegram" },
      waha_bridge: { status: "ok", http_status: 200, adapter: "waha" },
    },
    telegram_webhook_info: { status: "ok", url_configured: true, url_host: "example.test", url_path: "/webhooks/telegram", pending_update_count: 0, has_last_error: false, last_error_date: null, last_error_message: null },
    transports: { whatsapp_transport: "waha", telegram_enabled: true, telegram_bot_username: "@synth_bot", meta_configured: false },
    migrations: { total: 6, applied_count: 6, pending_count: 0, applied: ["0001"], pending: [] },
    bot: { status: "on", automation_enabled: true, updated_at: "2026-12-26T12:00:00.000Z" },
    classifier: { mode: "off", provider: "none", model: null, timeout_ms: 8000, calls_total: 0, shadow_calls_total: 0, applied_faq_total: 0, fallback_total: 0, last_outcome: null, last_latency_ms: null, last_error: null, last_called_at: null },
    intake: {
      enabled: false,
      table_present: true,
      active_sessions: 1,
      completed_total: 4,
      timed_out_total: 2,
      stopped_by_takeover_total: 1,
      stopped_by_worker_total: 1,
      preempted_total: 1,
    },
    dispatch: { status: "ok", timer_running: true, interval_ms: 30000, pending_queue_depth: 0, oldest_pending_lag_seconds: 0, dead_letter_failed_count: 0, unknown_count: 0, ticks_total: 5, skipped_overlaps_total: 0, last_tick_at: "2026-12-26T12:00:00.000Z", last_tick_duration_ms: 4, last_error: null },
    faq_sync: { table_present: true, environment: "staging", total_cards: 35, servable_cards: 35, approved_cards: 35, draft_cards: 0, retired_cards: 0, conflicts_count: 0, expiring_within_30d_count: 0, expired_cards_count: 0, synthetic_cards_count: 35, by_environment: { local: 4, staging: 35 } },
    recent_errors: { status: "ok", failed_outbox_count: 0, unknown_outbox_count: 0, last_failed_at: null, telegram_last_error: null },
    references: { repo_url: "https://github.com/lukevforstman/worker-desk", actions_url: "https://github.com/lukevforstman/worker-desk/actions", pulls_url: "https://github.com/lukevforstman/worker-desk/pulls", logs_url: null, not_collected_in_container: [] },
  };

  const ctx = vm.createContext({
    Date,
    Number,
    Math,
    String,
    document: {
      documentElement: { lang: "en" },
      querySelector: (sel: string) => elements.get(sel) ?? null,
      querySelectorAll: (sel: string) => (sel === "[data-lang]" ? langButtons : []),
    },
    fetch: async (url: string, init?: { method?: string }) => {
      calls.push({ url, method: init?.method ?? "GET" });
      return { ok: true, status: 200, json: async () => sampleHealth };
    },
  });
  vm.runInContext(adminJs, ctx);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "GET");

  const enHtml = String(elements.get("#admGrid")?.innerHTML ?? "");
  assert.ok(enHtml.includes('data-card="intake"'));
  assert.ok(enHtml.includes("Worker Intake"));
  assert.ok(enHtml.includes("Off"));

  // Switch to NL and assert Dutch headings
  langButtons[1]!.onclick?.();
  const nlHtml = String(elements.get("#admGrid")?.innerHTML ?? "");
  assert.ok(nlHtml.includes("Intake-gesprekken"));
  assert.ok(nlHtml.includes("Verlopen (15 min)"));
});
