// Bug fix regression tests for slug=admin-chat-mirror-ui-backend (Slice 3):
//   - P0-3: Visibility-aware polling (skips when document.visibilityState === 'hidden', resumes on visible),
//           preserves composer draft text, focus, caret selection, and scrolled-up scrollTop during poll updates,
//           plus explicit manual Refresh button on Staff Desk (EN & NL).
//   - P1-3: Runtime status indicators (Classifier, Intake, Webhook, Dispatch) rendered on Staff Desk (EN & NL).
//   - P1-3: Admin Health migrations cover all 0001-0010 (KNOWN_MIGRATION_IDS) and dead-letter counts split
//           by channel (Telegram vs WhatsApp/WAHA) in admin.js (strictly GET-only).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function loadDeskSlice3Harness(opts: {
  lang?: "en" | "nl";
  runtimeStatus?: Record<string, unknown>;
  timelineVersions?: Array<Array<Record<string, unknown>>>;
}) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");

  const calls: Array<{ url: string; method: string }> = [];
  const intervals: Array<{ fn: () => void | Promise<void>; ms: number }> = [];
  const docListeners = new Map<string, Array<() => void>>();
  const elements = new Map<string, Record<string, unknown>>();

  const convBox = { scrollTop: 0, scrollHeight: 1200, clientHeight: 400 };
  const draftEl = {
    id: "dkDraft",
    value: "",
    selectionStart: 0,
    selectionEnd: 0,
    dataset: { case: "case-s3-1", mode: "reply" },
    focused: false,
    focus() { this.focused = true; documentObj.activeElement = this; },
    setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; },
    oninput: null as ((e: unknown) => void) | null,
    onkeydown: null as ((e: unknown) => void) | null,
  };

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
        contains(cls: string) { return classes.has(cls); },
        add(cls: string) { classes.add(cls); },
        remove(cls: string) { classes.delete(cls); },
      },
      setAttribute(k: string, v: string) { (this.attrs as Record<string, string>)[k] = v; },
      getAttribute(k: string) { return (this.attrs as Record<string, string>)[k] ?? null; },
      addEventListener() {},
      contains(node: unknown) { return node === draftEl; },
      focus() {},
    };
    elements.set(`#${id}`, el);
    return el;
  };

  for (const id of [
    "dkLogin", "dkApp", "dkLoginForm", "dkUser", "dkPass", "dkLoginErr",
    "dkBanner", "dkBannerClose", "dkKillSwitch", "dkDuty", "dkDutyLbl",
    "dkMe", "dkToday", "dkSide", "dkList", "dkCase", "dkMenuBtn",
    "dkThemeBtn", "dkLogout", "dkPal", "dkPalIn", "dkPalList", "dkCmdBtn",
    "dkPhoneTabs", "dkAutosaveLbl", "dkAdminGuard", "dkRefreshBtn",
  ]) {
    makeEl(id);
  }

  const langButtons = [
    { dataset: { lang: "en" }, setAttribute() {}, onclick: null as (() => void) | null },
    { dataset: { lang: "nl" }, setAttribute() {}, onclick: null as (() => void) | null },
  ];

  let visibilityState: "visible" | "hidden" = "visible";

  const documentObj: Record<string, unknown> = {
    get visibilityState() { return visibilityState; },
    documentElement: { lang: opts.lang ?? "en", dataset: {} as Record<string, string> },
    activeElement: null as unknown,
    body: { addEventListener() {} },
    querySelector(sel: string) {
      if (sel === "#dkBoardWrap" || sel === "#dkReconBtn") return null;
      if (sel === ".dk-conv") return convBox;
      if (sel === ".dk-cmain") return { scrollTop: 0, scrollHeight: 400, clientHeight: 400 };
      if (sel === "#dkDraft") return draftEl;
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
    addEventListener(evt: string, fn: () => void) {
      const list = docListeners.get(evt) ?? [];
      list.push(fn);
      docListeners.set(evt, list);
    },
  };

  let detailFetchIdx = 0;
  const timelines = opts.timelineVersions ?? [
    [{ id: "ev-1", kind: "worker", at: "2026-12-26T16:00:00.000Z", actor: "Worker", body: "First message", case_id: "case-s3-1" }],
    [
      { id: "ev-1", kind: "worker", at: "2026-12-26T16:00:00.000Z", actor: "Worker", body: "First message", case_id: "case-s3-1" },
      { id: "ev-2", kind: "worker", at: "2026-12-26T16:01:00.000Z", actor: "Worker", body: "Second incoming message during poll", case_id: "case-s3-1" },
    ],
  ];

  const caseItem = {
    case_id: "case-s3-1",
    conversation_id: "conv_tg_s3_001",
    channel: "Telegram",
    worker_ref: "worker:tg_s3_001",
    sup_id: "SUP-11",
    queue: "intake",
    visibility: "queue",
    severity: "routine",
    state: "claimed",
    assignee: "staff-joost",
    version: 1,
    created_at: "2026-12-26T16:00:00.000Z",
    next_update_due: null,
    reopen_count: 0,
    outcome: null,
    history: [],
    automation_state: "human",
    automation_version: 1,
    last_inbound_at: "2026-12-26T16:00:00.000Z",
    within_24h_window: true,
    window_closes_at: null,
    window_status: "open",
    window_remaining_minutes: null,
    pending_auto_reply: false,
    attachment_present: false,
    preview: "First message",
    category: "intake",
    priority: "normal",
    due_at: null,
    next_action_text: "",
    next_action_type: "review",
    waiting_on: "none",
    waiting_since: null,
    summary: "",
    language: "en",
    tags: [],
    intake_form: {},
    worker_profile: {
      worker_ref: "worker:tg_s3_001",
      environment: "staging",
      display_name: "Worker",
      language: "en",
      masked_phone: "",
      site_code: null,
      pickup_code: null,
      housing_code: null,
      opt_in_status: "opted_in",
    },
  };

  const jsonResp = (data: unknown, status = 200) => {
    const body = JSON.stringify(data);
    return { ok: status >= 200 && status < 300, status, text: async () => body, json: async () => data };
  };

  const runtimeStatus = opts.runtimeStatus ?? {
    classifier_mode: "off",
    intake_enabled: false,
    webhook: { status: "ok", pending_update_count: 0, has_error: false },
    dispatch: { status: "ok", timer_running: true, pending_count: 0, dead_letter_telegram: 1, dead_letter_whatsapp: 6 },
  };

  const fetchMock = async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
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
        automation_control: { automation_enabled: true, version: 1 },
        runtime_status: runtimeStatus,
        counts: { open: 0, claimed: 1, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
        cases: [caseItem],
        tasks: [],
        staff_directory: [{ actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1 }],
        controlled_tags: [],
        templates: [],
        unknown_replies: [],
      });
    }
    if (url === "/api/faqs") return jsonResp({ cards: [], conflicts: [], servable_count: 35, total_count: 35 });
    if (url.startsWith("/api/cases/")) {
      const idx = Math.min(detailFetchIdx, timelines.length - 1);
      detailFetchIdx += 1;
      return jsonResp({
        case: { ...caseItem },
        conversation: {
          conversation_id: caseItem.conversation_id,
          channel: "Telegram",
          automation_state: "human",
          automation_version: 1,
          open_case_count: 1,
          first_contact_disclosed_at: "2026-12-26T16:00:00.000Z",
          last_inbound_at: "2026-12-26T16:00:00.000Z",
          within_24h_window: true,
          window_closes_at: null,
          window_status: "open",
          window_remaining_minutes: null,
        },
        sibling_cases: [],
        triage: {
          case_id: caseItem.case_id,
          category: "intake",
          category_saved: true,
          saved_category: "intake",
          priority: "normal",
          due_at: null,
          next_action_text: "",
          next_action_type: "review",
          waiting_on: "none",
          waiting_since: null,
          summary: "",
          language: "en",
          tags: [],
          intake_form: {},
          updated_at: "2026-12-26T16:00:00.000Z",
        },
        worker_profile: caseItem.worker_profile,
        case_events: [],
        tasks: [],
        suggested_assignee: null,
        staff_directory: [{ actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1 }],
        controlled_tags: [],
        templates: [],
        active_viewers: [],
        intake_summary: null,
        timeline: timelines[idx],
        audits: [],
      });
    }
    return jsonResp({});
  };

  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: (fn: () => void | Promise<void>, ms: number) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
    Date,
    URL,
    encodeURIComponent,
    decodeURIComponent,
    document: documentObj,
    fetch: fetchMock,
    location: { hash: "", pathname: "/", search: "" },
    addEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(gdprJs, ctx);
  vm.runInContext(deskJs, ctx);

  return {
    elements,
    calls,
    intervals,
    langButtons,
    convBox,
    draftEl,
    setVisibility(v: "visible" | "hidden") {
      visibilityState = v;
      for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

test("P0-3: Visibility-aware polling skips when hidden, updates when visible, preserves composer draft/focus/caret and scrolled-up scrollTop, and exposes Refresh button (EN & NL)", async () => {
  const ui = loadDeskSlice3Harness({ lang: "en" });
  await flush();

  // Verify Refresh button & runtime indicators rendered in #dkSide
  const sideHtml = String(ui.elements.get("#dkSide")!.innerHTML);
  assert.match(sideHtml, /data-act="refresh"|id="dkRefreshBtn"/, "Desk mode bar must render a Refresh button");

  // Open the case
  (ui.elements.get("#dkList")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: "case-s3-1" } } : null) },
  });
  await flush();

  // Find the live polling interval (distinct from 25s presence heartbeat)
  const pollInterval = ui.intervals.find((i) => i.ms > 0 && i.ms <= 15000);
  assert.ok(pollInterval, "Desk must register a visibility-aware live polling interval (<= 15s)");

  // 1. When tab is hidden, polling tick must NOT issue GET /api/cases
  const beforeHiddenCalls = ui.calls.filter((c) => c.url === "/api/cases").length;
  ui.setVisibility("hidden");
  await pollInterval.fn();
  await flush();
  assert.equal(
    ui.calls.filter((c) => c.url === "/api/cases").length,
    beforeHiddenCalls,
    "Live poll must skip network calls while document.visibilityState === 'hidden'",
  );

  // 2. Simulate operator typing a reply draft AND scrolled up reading older history
  ui.draftEl.value = "Draft reply in progress";
  ui.draftEl.focus();
  ui.draftEl.setSelectionRange(11, 11);
  ui.draftEl.oninput?.({ target: ui.draftEl });
  ui.convBox.scrollTop = 120; // scrolled far above bottom (scrollHeight 1200, clientHeight 400)

  // Return tab to visible and trigger poll -> new worker message arrives!
  ui.setVisibility("visible");
  await flush();

  const caseHtml = String(ui.elements.get("#dkCase")!.innerHTML);
  assert.match(caseHtml, /Second incoming message during poll/, "Background poll must pull new worker messages into open timeline");
  assert.match(caseHtml, /Draft reply in progress/, "Background poll must preserve unsent composer draft");
  assert.equal(ui.draftEl.focused, true, "Background poll must restore composer focus when typing");
  assert.equal(ui.draftEl.selectionStart, 11, "Background poll must preserve caret position");
  assert.equal(ui.convBox.scrollTop, 120, "Background poll must NOT yank scrollTop to bottom when user scrolled up");
});

test("P1-3: Staff Desk renders localized Classifier, Intake, Webhook, and Dispatch runtime indicators (EN & NL)", async () => {
  for (const lang of ["en", "nl"] as const) {
    const ui = loadDeskSlice3Harness({
      lang,
      runtimeStatus: {
        classifier_mode: "off",
        intake_enabled: false,
        webhook: { status: "ok", pending_update_count: 0, has_error: false },
        dispatch: { status: "warn", timer_running: true, pending_count: 0, dead_letter_telegram: 1, dead_letter_whatsapp: 6 },
      },
    });
    await flush();
    if (lang === "nl") {
      ui.langButtons[1]!.onclick?.();
      await flush();
    }
    const sideHtml = String(ui.elements.get("#dkSide")!.innerHTML);
    assert.match(sideHtml, /data-runtime-bar/, `[${lang}] Must render runtime indicators container`);
    if (lang === "en") {
      assert.match(sideHtml, /Classifier:\s*Off/i);
      assert.match(sideHtml, /Intake:\s*Off/i);
      assert.match(sideHtml, /Webhook:\s*OK/i);
      assert.match(sideHtml, /Dispatch/i);
    } else {
      assert.match(sideHtml, /Classificatie:\s*Uit/i);
      assert.match(sideHtml, /Intake:\s*Uit/i);
      assert.match(sideHtml, /Webhook:\s*OK/i);
      assert.match(sideHtml, /Verzending/i);
    }
  }
});

test("P1-3: admin-health exports 0001-0014 migration checks and admin.js renders per-channel dead-letter split while staying GET-only", async () => {
  const mod = await import("./admin-health.ts") as Record<string, unknown>;
  assert.ok(Array.isArray(mod.KNOWN_MIGRATION_IDS), "admin-health.ts must export KNOWN_MIGRATION_IDS");
  const ids = mod.KNOWN_MIGRATION_IDS as string[];
  assert.equal(ids.length, 14, `Expected 14 migrations (0001-0014), got ${ids.length}`);
  assert.ok(ids.some((x) => x.startsWith("0007_")));
  assert.ok(ids.some((x) => x.startsWith("0008_")));
  assert.ok(ids.some((x) => x.startsWith("0009_")));
  assert.ok(ids.some((x) => x.startsWith("0010_")));
  assert.ok(ids.some((x) => x.startsWith("0011_")));
  assert.ok(ids.some((x) => x.startsWith("0012_")));
  assert.ok(ids.some((x) => x.startsWith("0013_")));
  assert.ok(ids.some((x) => x.startsWith("0014_")));

  const adminJs = readFileSync(new URL("../../desk/admin/admin.js", import.meta.url), "utf8");
  assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(adminJs), false, "admin.js must remain strictly GET-only");

  const elements = new Map<string, { textContent: string; innerHTML: string; hidden: boolean; dataset: Record<string, string>; setAttribute: () => void }>();
  const getEl = (s: string) => {
    if (!elements.has(s)) elements.set(s, { textContent: "", innerHTML: "", hidden: false, dataset: {}, setAttribute() {} });
    return elements.get(s)!;
  };
  const langEn = { textContent: "", innerHTML: "", hidden: false, dataset: { lang: "en" }, setAttribute() {} };
  const langNl = { textContent: "", innerHTML: "", hidden: false, dataset: { lang: "nl" }, setAttribute() {}, onclick: undefined as (() => void) | undefined };

  const fakeSnap = {
    checked_at: "2026-12-26T18:00:00.000Z",
    read_only: true,
    deploy: { deployed_sha: "cdbb418", deployed_sha_short: "cdbb418", environment: "staging", node_version: "v24.23.0", uptime_seconds: 60 },
    services: {
      desk: { status: "ok", port: 8787 },
      postgres: { status: "ok", latency_ms: 8 },
      telegram_webhook: { status: "ok", http_status: 200, adapter: "telegram_live_test_period" },
      waha_bridge: { status: "ok", http_status: 200, adapter: "waha_demo_only" },
    },
    telegram_webhook_info: { status: "ok", url_configured: true, url_host: "desk.example", url_path: "/webhooks/telegram", pending_update_count: 0, has_last_error: false, last_error_date: null, last_error_message: null },
    transports: { whatsapp_transport: "waha", telegram_enabled: true, telegram_bot_username: "@TestBot", meta_configured: false },
    migrations: { total: 13, applied_count: 13, pending_count: 0, applied: ids, pending: [] },
    bot: { status: "on", automation_enabled: true, updated_at: "2026-12-26T12:00:00.000Z" },
    classifier: { mode: "off", provider: "none", model: null, timeout_ms: 8000, calls_total: 0, shadow_calls_total: 0, applied_faq_total: 0, fallback_total: 0, last_outcome: null, last_latency_ms: null, last_error: null, last_called_at: null },
    intake: { enabled: false, table_present: true, active_sessions: 0, completed_total: 0, timed_out_total: 0, stopped_by_takeover_total: 0, stopped_by_worker_total: 0, preempted_total: 0 },
    dispatch: { status: "ok", timer_running: true, interval_ms: 30000, pending_queue_depth: 0, oldest_pending_lag_seconds: 0, dead_letter_failed_count: 7, dead_letter_by_channel: { telegram: 1, whatsapp: 6 }, unknown_count: 0, ticks_total: 2, skipped_overlaps_total: 0, last_tick_at: "2026-12-26T18:00:00.000Z", last_tick_duration_ms: 10, last_error: null },
    faq_sync: { table_present: true, environment: "staging", total_cards: 35, servable_cards: 35, approved_cards: 35, draft_cards: 0, retired_cards: 0, conflicts_count: 0, expiring_within_30d_count: 0, expired_cards_count: 0, synthetic_cards_count: 35, by_environment: { local: 4, staging: 35 } },
    recent_errors: { status: "ok", failed_outbox_count: 7, failed_by_channel: { telegram: 1, whatsapp: 6 }, unknown_outbox_count: 0, last_failed_at: "2026-12-17T00:01:39.630Z", telegram_last_error: null },
    references: { repo_url: "https://github.com/lukevforstman/worker-desk", actions_url: "https://github.com/lukevforstman/worker-desk/actions", pulls_url: "https://github.com/lukevforstman/worker-desk/pulls", logs_url: null, not_collected_in_container: [] },
  };

  const sandbox: Record<string, unknown> = {
    document: {
      documentElement: { lang: "en" },
      querySelector: (s: string) => getEl(s),
      querySelectorAll: (s: string) => (s === "[data-lang]" ? [langEn, langNl] : []),
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => fakeSnap }),
    Date, Promise, Number, String, Boolean, Math, Error,
  };
  vm.runInNewContext(adminJs, sandbox, { filename: "desk/admin/admin.js" });
  await flush();

  const gridEn = getEl("#admGrid").innerHTML;
  assert.match(gridEn, /13 \/ 13/, "Admin migrations card must display 13 / 13");
  assert.match(gridEn, /0013/, "Admin migrations card must list 0013 chip");
  assert.match(gridEn, /Telegram:\s*1.*WhatsApp\/WAHA:\s*6/i, "Admin must show per-channel dead-letter split (Telegram: 1 · WhatsApp/WAHA: 6)");

  langNl.onclick?.();
  const gridNl = getEl("#admGrid").innerHTML;
  assert.match(gridNl, /Mislukt per kanaal/i, "Admin NL copy must show Mislukt per kanaal");
});
