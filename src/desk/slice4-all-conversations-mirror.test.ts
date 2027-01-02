import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const REPO = resolve(new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const DESK_HTML = readFileSync(resolve(REPO, "desk/index.html"), "utf8");
const DESK_JS = readFileSync(resolve(REPO, "desk/desk.js"), "utf8");
const ADMIN_HTML = readFileSync(resolve(REPO, "desk/admin/index.html"), "utf8");
const ADMIN_JS = readFileSync(resolve(REPO, "desk/admin/admin.js"), "utf8");

interface FakeEl {
  id: string;
  tagName: string;
  innerHTML: string;
  textContent: string;
  value: string;
  hidden: boolean;
  disabled: boolean;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  classes: Set<string>;
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    toggle: (c: string, force?: boolean) => void;
    contains: (c: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  focus: () => void;
  contains: (other: unknown) => boolean;
  onclick?: (e?: unknown) => void;
  oninput?: (e?: unknown) => void;
  onchange?: (e?: unknown) => void;
  onsubmit?: (e?: unknown) => void;
  _listeners: Map<string, Array<(e: unknown) => void>>;
}

function makeEl(id = "", tagName = "DIV", dataset: Record<string, string> = {}): FakeEl {
  const classes = new Set<string>();
  const attrs: Record<string, string> = {};
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  return {
    id,
    tagName,
    innerHTML: "",
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    dataset,
    attrs,
    classes,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k]! : null; },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev)!.push(fn);
    },
    focus() {},
    contains() { return false; },
    _listeners: listeners,
  };
}

test("Slice 4 Staff Desk: Conversations mode shows bot-only & failed FAQ chats, Bot/LLM trace, and escalates to case (EN & NL)", async () => {
  assert.equal(
    DESK_HTML.includes('data-ptab="conversations"'),
    true,
    "desk/index.html phone tab bar must include Conversations tab (data-ptab=\"conversations\")",
  );

  const elements = new Map<string, FakeEl>();
  const getEl = (sel: string): FakeEl => {
    if (!elements.has(sel)) elements.set(sel, makeEl(sel.replace(/^#/, "")));
    return elements.get(sel)!;
  };
  const langEn = makeEl("", "BUTTON", { lang: "en" });
  const langNl = makeEl("", "BUTTON", { lang: "nl" });
  const ptabBoard = makeEl("", "BUTTON", { ptab: "board" });
  const ptabConvs = makeEl("", "BUTTON", { ptab: "conversations" });
  const ptabFaqs = makeEl("", "BUTTON", { ptab: "faqs" });

  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  let escalated = false;

  const STAFF = {
    username: "joost",
    actor: "staff-joost",
    displayName: "Joost",
    role: "staff",
    roleEn: "Operations & Payroll Lead",
    roleNl: "Teamleider Uitvoering & Salaris",
    allowedQueues: ["intake", "operations", "payroll", "safety"],
    languages: ["en", "nl"],
    canManageKillSwitch: true,
  };

  const CONV_SUMMARY = {
    conversation_id: "conv_tg_botonly_s4",
    channel: "Telegram",
    worker_ref: "worker:synth_botonly_s4",
    worker_display_name: "Worker BotOnly",
    worker_language: "en",
    automation_state: "auto",
    automation_version: 0,
    last_inbound_at: "2026-12-26T15:26:49.000Z",
    case_count: 0,
    open_case_count: 0,
    bot_only: true,
    has_failed_reply: true,
    failed_reply_count: 1,
    latest_case_id: null,
    latest_case_state: null,
    latest_case_queue: null,
    latest_reply_kind: "faq",
    latest_reply_state: "failed",
    latest_faq_card_id: "FAQ-PAYSLIP-LOCATION",
    latest_decision_source: "rules",
    preview: "Where can I download my payslip?",
  };

  const CONV_DETAIL = {
    conversation: {
      conversation_id: "conv_tg_botonly_s4",
      channel: "Telegram",
      automation_state: "auto",
      automation_version: 0,
      open_case_count: 0,
      bot_only: true,
      has_failed_reply: true,
      first_contact_disclosed_at: "2026-12-26T15:26:49.100Z",
      last_inbound_at: "2026-12-26T15:26:49.000Z",
      within_24h_window: true,
      window_closes_at: null,
      window_status: "open",
      window_remaining_minutes: null,
    },
    worker_profile: {
      worker_ref: "worker:synth_botonly_s4",
      environment: "staging",
      display_name: "Worker BotOnly",
      language: "en",
      masked_phone: "",
      site_code: null,
      pickup_code: null,
      housing_code: null,
      opt_in_status: "opted_in",
    },
    cases: [],
    can_escalate: true,
    timeline: [
      { id: "tg-start-1", kind: "start_command", at: "2026-12-26T15:26:40.000Z", actor: "Worker BotOnly", body: "/start", case_id: null },
      { id: "ev-1", kind: "worker", at: "2026-12-26T15:26:49.000Z", actor: "Worker BotOnly", body: "Where can I download my payslip?", attachment_present: false, message_type: "text", case_id: null },
      { id: "notice-disclosure", kind: "disclosure", at: "2026-12-26T15:26:49.100Z", actor: "system", body: "Hello, this is Flextalent4U Worker Help.", state: "accepted", case_id: null },
      { id: "sys-faq-1", kind: "faq", at: "2026-12-26T15:26:49.700Z", actor: "system", body: "You can find payslips in the portal.", state: "failed", faq_card_id: "FAQ-PAYSLIP-LOCATION", decision_source: "rules", error_code: "400", case_id: null },
    ],
    decision_trace: [
      {
        action_id: "act-s4-1",
        event_id: "ev-1",
        at: "2026-12-26T15:26:49.500Z",
        kind: "answer_faq",
        source: "rules",
        validation_result: "accepted",
        faq_card_id: "FAQ-PAYSLIP-LOCATION",
        sup_id: "SUP-01",
        queue: null,
        reply_state: "failed",
        error_code: "400",
        case_id: null,
      },
    ],
  };

  const ESCALATED_CASE = {
    case_id: "case-escalated-s4",
    conversation_id: "conv_tg_botonly_s4",
    channel: "Telegram",
    worker_ref: "worker:synth_botonly_s4",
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
    last_inbound_at: "2026-12-26T15:26:49.000Z",
    within_24h_window: true,
    window_closes_at: null,
    window_status: "open",
    window_remaining_minutes: null,
    pending_auto_reply: false,
    attachment_present: false,
    preview: "Where can I download my payslip?",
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
    worker_profile: CONV_DETAIL.worker_profile,
  };

  const docListeners = new Map<string, Array<(e: unknown) => void>>();
  const docObj = {
    documentElement: { lang: "en", dataset: {} as Record<string, string> },
    visibilityState: "visible",
    activeElement: null,
    querySelector: (sel: string) => {
      if (sel === "#dkEscalateQueue") {
        const el = getEl("#dkEscalateQueue");
        if (!el.value) el.value = "intake";
        return el;
      }
      return getEl(sel);
    },
    querySelectorAll: (sel: string) => {
      if (sel === "[data-lang]") return [langEn, langNl];
      if (sel === "[data-ptab]") return [ptabBoard, ptabConvs, ptabFaqs];
      return [];
    },
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev)!.push(fn);
    },
  };

  const pendingFetches: Array<Promise<unknown>> = [];
  const winObj: Record<string, unknown> = {
    innerWidth: 1440,
    location: { pathname: "/", href: "http://127.0.0.1/", assign() {}, reload() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (fn: () => void) => { fn(); return 1; },
    clearTimeout() {},
  };

  vm.runInNewContext(
    DESK_JS,
    {
      window: winObj,
      document: docObj,
      localStorage: winObj.localStorage,
      setInterval: winObj.setInterval,
      clearInterval: winObj.clearInterval,
      setTimeout: winObj.setTimeout,
      clearTimeout: winObj.clearTimeout,
      fetch: (url: string, init?: { method?: string; body?: string }) => {
        const method = (init?.method ?? "GET").toUpperCase();
        const body = init?.body ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });
        const p = Promise.resolve().then(() => {
          if (url === "/api/auth/me") return { ok: true, status: 200, async json() { return { staff: STAFF }; } };
          if (url === "/api/cases") {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  staff: STAFF,
                  automation_control: { automation_enabled: true, version: 1, updated_at: "2026-12-26T15:00:00.000Z" },
                  counts: { open: 0, claimed: escalated ? 1 : 0, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
                  cases: escalated ? [ESCALATED_CASE] : [],
                  tasks: [],
                  staff_directory: [{ actor: "staff-joost", display_name: "Joost", allowed_queues: STAFF.allowedQueues, open_load: 0 }],
                  controlled_tags: [],
                  templates: [],
                  unknown_replies: [],
                  runtime_status: { classifier_mode: "off", intake_enabled: false, webhook: { status: "ok", pending_update_count: 0, has_error: false }, dispatch: { status: "warn", timer_running: true, pending_count: 0, dead_letter_telegram: 1, dead_letter_whatsapp: 0 } },
                };
              },
            };
          }
          if (url === "/api/faqs") return { ok: true, status: 200, async json() { return { cards: [], conflicts: [], servable_count: 0, total_count: 0 }; } };
          if (url === "/api/conversations") {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  counts: { total: 1, bot_only: 1, with_cases: 0, failed_replies: 1, auto: 1, human: 0 },
                  conversations: [CONV_SUMMARY],
                };
              },
            };
          }
          if (url === "/api/conversations/conv_tg_botonly_s4") {
            return { ok: true, status: 200, async json() { return CONV_DETAIL; } };
          }
          if (url === "/api/conversations/conv_tg_botonly_s4/escalate" && method === "POST") {
            escalated = true;
            return { ok: true, status: 200, async json() { return { ok: true, case_id: "case-escalated-s4", queue: "intake", state: "claimed", automation_state: "human" }; } };
          }
          if (url === "/api/cases/case-escalated-s4") {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  case: ESCALATED_CASE,
                  conversation: { ...CONV_DETAIL.conversation, automation_state: "human", open_case_count: 1 },
                  sibling_cases: [{ case_id: "case-escalated-s4", state: "claimed", queue: "intake", sup_id: "SUP-11", created_at: "2026-12-26T16:00:00.000Z", is_current: true }],
                  triage: { case_id: "case-escalated-s4", category: "intake", category_saved: true, saved_category: "intake", priority: "normal", due_at: null, next_action_text: "", next_action_type: "review", waiting_on: "none", waiting_since: null, summary: "", language: "en", tags: [], intake_form: {}, updated_at: "2026-12-26T16:00:00.000Z" },
                  worker_profile: CONV_DETAIL.worker_profile,
                  case_events: [],
                  tasks: [],
                  suggested_assignee: null,
                  staff_directory: [{ actor: "staff-joost", display_name: "Joost", allowed_queues: STAFF.allowedQueues, open_load: 1 }],
                  controlled_tags: [],
                  templates: [],
                  active_viewers: [],
                  intake_summary: null,
                  timeline: CONV_DETAIL.timeline,
                  audits: [],
                };
              },
            };
          }
          return { ok: true, status: 200, async json() { return {}; } };
        });
        pendingFetches.push(p);
        return p;
      },
      Date, Promise, Number, String, Boolean, Math, Error, RegExp, Object, Array, Set, Map, JSON,
      encodeURIComponent, decodeURIComponent,
      console,
    },
    { filename: "desk/desk.js" },
  );

  const flush = async () => {
    for (let i = 0; i < 12; i += 1) {
      await Promise.all(pendingFetches);
      await new Promise((r) => setImmediate(r));
    }
  };
  await flush();

  // 1. #dkSide must render Conversations mode button
  const sideHtml = getEl("#dkSide").innerHTML;
  assert.equal(sideHtml.includes('data-mode="conversations"'), true, "Mode bar must expose Conversations tab");
  assert.equal(sideHtml.includes("Conversations"), true);

  // 2. Click Conversations tab via delegated document click handler
  const clickHandlers = docListeners.get("click") ?? [];
  const fireClick = (attrs: Record<string, string>) => {
    const fakeBtn = {
      dataset: { ...attrs },
      closest: (sel: string) => {
        if (sel === "[data-mode]" && attrs.mode) return fakeBtn;
        if (sel === "[data-conv-id]" && attrs.convId) return fakeBtn;
        if (sel === "[data-act]" && attrs.act) return fakeBtn;
        if (sel === "[data-conv-filter]" && attrs.convFilter) return fakeBtn;
        return null;
      },
    };
    for (const h of clickHandlers) h({ target: fakeBtn, preventDefault() {} });
  };

  fireClick({ mode: "conversations" });
  await flush();

  assert.equal(calls.some((c) => c.url === "/api/conversations" && c.method === "GET"), true, "Must fetch GET /api/conversations");
  const listHtml = getEl("#dkList").innerHTML;
  assert.equal(listHtml.includes("conv_tg_botonly_s4"), true, "Bot-only conversation must be listed");
  assert.equal(listHtml.includes("Bot only"), true, "Bot-only badge must appear");
  assert.equal(listHtml.includes("Failed reply"), true, "Failed reply badge/filter must appear");

  // 3. Click conversation -> fetches GET /api/conversations/:id, renders timeline + Bot/LLM trace + Escalate button
  fireClick({ convId: "conv_tg_botonly_s4" });
  await flush();

  assert.equal(calls.some((c) => c.url === "/api/conversations/conv_tg_botonly_s4" && c.method === "GET"), true);
  const caseHtml = getEl("#dkCase").innerHTML;
  assert.equal(caseHtml.includes("FAQ-PAYSLIP-LOCATION"), true, "Exact FAQ card ID must render in conversation mirror");
  assert.equal(caseHtml.includes("Error 400"), true, "Failed FAQ error code must render");
  assert.equal(caseHtml.includes("answer_faq"), true, "Bot/LLM decision trace must render action kind");
  assert.equal(caseHtml.includes('data-act="escalate-conv"'), true, "Escalate to case button must render for bot-only chat");

  // 4. Switch language to NL and confirm Dutch labels
  langNl.onclick?.();
  await flush();
  assert.equal(getEl("#dkSide").innerHTML.includes("Gesprekken"), true, "Dutch Conversations tab label");
  assert.equal(getEl("#dkCase").innerHTML.includes("Doorzetten naar zaak"), true, "Dutch Escalate button label");

  // 5. Escalate conversation -> POST /api/conversations/:id/escalate and open resulting case in Board mode
  fireClick({ act: "escalate-conv", convId: "conv_tg_botonly_s4" });
  await flush();
  assert.equal(
    calls.some((c) => c.url === "/api/conversations/conv_tg_botonly_s4/escalate" && c.method === "POST"),
    true,
    "Must POST /api/conversations/:id/escalate",
  );
  assert.equal(getEl("#dkApp").dataset.mode, "board", "Escalating must switch to Board mode with the new case");
});

test("Slice 4 Admin UI: strictly GET-only, shows aggregate Conversations & Cases card, and lazy-loads Read-only Chat Mirror + Bot/LLM trace (EN & NL)", async () => {
  assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(ADMIN_JS), false, "desk/admin/admin.js must contain ZERO mutating HTTP methods");
  assert.equal(ADMIN_HTML.includes("admTabHealth"), true, "desk/admin/index.html must include System Health tab button");
  assert.equal(ADMIN_HTML.includes("admTabMirror"), true, "desk/admin/index.html must include Chat Mirror tab button");

  const elements = new Map<string, FakeEl>();
  const getEl = (sel: string): FakeEl => {
    if (!elements.has(sel)) elements.set(sel, makeEl(sel.replace(/^#/, "")));
    return elements.get(sel)!;
  };
  const langEn = makeEl("", "BUTTON", { lang: "en" });
  const langNl = makeEl("", "BUTTON", { lang: "nl" });
  const tabHealth = getEl("#admTabHealth");
  const tabMirror = getEl("#admTabMirror");

  const methodsCalled: Array<{ url: string; method: string }> = [];
  const pendingFetches: Array<Promise<unknown>> = [];

  const mockHealth = {
    read_only: true,
    generated_at: "2026-12-26T18:30:00.000Z",
    deploy: { deployed_sha: "d2670cbf", deployed_sha_short: "d2670cb", environment: "staging", node_version: "v24.11.1", uptime_seconds: 120 },
    services: { desk: { status: "ok", port: 3000 }, postgres: { status: "ok", latency_ms: 3 }, telegram_webhook: { status: "ok", http_status: 200 }, waha_bridge: { status: "ok", http_status: 200 } },
    telegram_webhook_info: { status: "ok", url_configured: true, url_host: "desk.example.invalid", url_path: "/webhooks/telegram", pending_update_count: 0, has_last_error: false, last_error_date: null, last_error_message: null },
    transports: { telegram_enabled: true, telegram_bot_handle: "@TestBot", whatsapp_transport: "waha", meta_cloud_configured: false },
    migrations: { total: 13, applied_count: 13, pending_count: 0, applied: ["0001_slice_1_persistence"], pending: [] },
    bot: { status: "on", automation_enabled: true, updated_at: "2026-12-26T16:00:00.000Z" },
    classifier: { mode: "off", model: null, last_latency_ms: null, last_error: null, calls_total: 0 },
    intake: { enabled: false, table_present: true, active_sessions: 0, completed_total: 0, timed_out_total: 0, stopped_by_takeover_total: 0, stopped_by_worker_total: 0, preempted_total: 0 },
    dispatch: { status: "ok", timer_running: true, interval_ms: 30000, pending_queue_depth: 0, oldest_pending_lag_seconds: 0, dead_letter_failed_count: 1, dead_letter_by_channel: { telegram: 1, whatsapp: 0 }, last_tick_at: null, last_error: null },
    faq_sync: { table_present: true, total_cards: 35, servable_cards: 35, draft_cards: 0, retired_cards: 0, conflicts_count: 0, expiring_within_30d_count: 0, expired_cards_count: 0, by_environment: { local: 4, staging: 35 } },
    recent_errors: { status: "ok", failed_outbox_count: 1, failed_by_channel: { telegram: 1, whatsapp: 0 }, unknown_outbox_count: 0, last_failed_at: null, telegram_last_error: null },
    conversations_overview: {
      status: "ok",
      total_conversations: 5,
      bot_only_conversations: 2,
      auto_conversations: 3,
      human_conversations: 2,
      failed_reply_conversations: 2,
      cases_total: 4,
      cases_by_state: { open: 2, claimed: 1, waiting: 0, resolved: 1 },
    },
    references: { repo_url: "https://example.invalid/repo", actions_url: "https://example.invalid/ci", pulls_url: "https://example.invalid/pr", logs_url: null },
  };

  const mockAdminConvs = {
    read_only: true,
    counts: { total: 1, bot_only: 1, with_cases: 0, failed_replies: 1, auto: 1, human: 0 },
    conversations: [
      {
        conversation_id: "conv_tg_botonly_adm",
        channel: "Telegram",
        worker_display_name: "Synthetic Worker A",
        worker_language: "en",
        automation_state: "auto",
        last_inbound_at: "2026-12-26T15:26:49.000Z",
        case_count: 0,
        open_case_count: 0,
        bot_only: true,
        has_failed_reply: true,
        failed_reply_count: 1,
        restricted: false,
        latest_faq_card_id: "FAQ-PAYSLIP-LOCATION",
        latest_decision_source: "rules",
        preview: "Where can I find my payslip?",
      },
    ],
  };

  const mockAdminConvDetail = {
    read_only: true,
    conversation: {
      conversation_id: "conv_tg_botonly_adm",
      channel: "Telegram",
      automation_state: "auto",
      open_case_count: 0,
      bot_only: true,
      has_failed_reply: true,
      last_inbound_at: "2026-12-26T15:26:49.000Z",
    },
    worker_profile: { display_name: "Synthetic Worker A", language: "en", opt_in_status: "opted_in" },
    cases: [],
    timeline: [
      { id: "ev-1", kind: "worker", at: "2026-12-26T15:26:49.000Z", actor: "Synthetic Worker A", body: "Where can I find my payslip?", attachment_present: false, message_type: "text", case_id: null },
      { id: "sys-1", kind: "faq", at: "2026-12-26T15:26:49.700Z", actor: "system", body: "Payslips are in the worker portal.", state: "failed", faq_card_id: "FAQ-PAYSLIP-LOCATION", decision_source: "rules", error_code: "400", case_id: null },
    ],
    decision_trace: [
      { action_id: "act-adm-1", event_id: "ev-1", at: "2026-12-26T15:26:49.500Z", kind: "answer_faq", source: "model", validation_result: "accepted", faq_card_id: "FAQ-PAYSLIP-LOCATION", sup_id: "SUP-01", queue: null, reply_state: "failed", error_code: "400", case_id: null },
    ],
  };

  const docListeners = new Map<string, Array<(e: unknown) => void>>();
  vm.runInNewContext(
    ADMIN_JS,
    {
      document: {
        documentElement: { lang: "en" },
        querySelector: (sel: string) => getEl(sel),
        querySelectorAll: (sel: string) => (sel === "[data-lang]" ? [langEn, langNl] : []),
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          if (!docListeners.has(ev)) docListeners.set(ev, []);
          docListeners.get(ev)!.push(fn);
        },
      },
      fetch: (url: string, init?: { method?: string }) => {
        const method = (init?.method ?? "GET").toUpperCase();
        assert.equal(method, "GET", `Admin JS must only call GET, got ${method} ${url}`);
        methodsCalled.push({ url, method });
        const p = Promise.resolve().then(() => {
          if (url === "/api/admin/health") return { ok: true, status: 200, async json() { return mockHealth; } };
          if (url === "/api/admin/conversations") return { ok: true, status: 200, async json() { return mockAdminConvs; } };
          if (url === "/api/admin/conversations/conv_tg_botonly_adm") return { ok: true, status: 200, async json() { return mockAdminConvDetail; } };
          return { ok: false, status: 404, async json() { return { error: "not_found" }; } };
        });
        pendingFetches.push(p);
        return p;
      },
      Date, Promise, Number, String, Boolean, Math, Error, encodeURIComponent,
    },
    { filename: "desk/admin/admin.js" },
  );

  const flush = async () => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.all(pendingFetches);
      await new Promise((r) => setImmediate(r));
    }
  };
  await flush();

  // Boot calls ONLY GET /api/admin/health (preserves existing health test invariant!)
  assert.deepEqual(methodsCalled, [{ url: "/api/admin/health", method: "GET" }]);
  const gridEn = getEl("#admGrid").innerHTML;
  assert.equal(gridEn.includes('data-card="conversations"'), true, "System Health must render aggregate Conversations & Cases card");
  assert.equal(gridEn.includes("Bot-only"), true);
  assert.equal(gridEn.includes("Open: 2"), true);

  // Switch to Chat Mirror tab -> lazy-loads GET /api/admin/conversations + GET /api/admin/conversations/:id
  tabMirror.onclick?.();
  await flush();
  assert.equal(methodsCalled.some((c) => c.url === "/api/admin/conversations" && c.method === "GET"), true);
  assert.equal(methodsCalled.some((c) => c.url === "/api/admin/conversations/conv_tg_botonly_adm" && c.method === "GET"), true);

  const mirrorHtmlEn = getEl("#admMirror").innerHTML;
  assert.equal(mirrorHtmlEn.includes("<form"), false, "Admin Chat Mirror must be strictly read-only with zero forms");
  assert.equal(mirrorHtmlEn.includes("FAQ-PAYSLIP-LOCATION"), true);
  assert.equal(mirrorHtmlEn.includes("Where can I find my payslip?"), true);
  assert.equal(mirrorHtmlEn.includes("answer_faq"), true, "Admin Chat Mirror must render Bot/LLM decision trace");
  assert.equal(mirrorHtmlEn.includes("Model"), true, "Admin Chat Mirror must show model vs rules source");

  // Switch to NL -> Dutch headings & trace labels
  langNl.onclick?.();
  const mirrorHtmlNl = getEl("#admMirror").innerHTML;
  assert.equal(mirrorHtmlNl.includes("Alleen-lezen gespreksspiegel"), true);
  assert.equal(mirrorHtmlNl.includes("Bot / LLM-besluitspoor"), true);

  // Switch back to Health tab cleanly
  tabHealth.onclick?.();
  assert.equal(getEl("#admGrid").hidden, false);
  assert.equal(getEl("#admMirror").hidden, true);
});

test("Slice 4 RBAC helper: I7/I8 enforces strict queue isolation on bot-only, payroll, and restricted_welfare conversations", async () => {
  const storeMod = await import("./desk-store.ts") as Record<string, unknown>;
  assert.equal(typeof storeMod.loadScopedConversations, "function", "desk-store must export loadScopedConversations");
  assert.equal(typeof storeMod.loadScopedConversationDetail, "function", "desk-store must export loadScopedConversationDetail");
  assert.equal(typeof storeMod.escalateConversationToCase, "function", "desk-store must export escalateConversationToCase");
  assert.equal(typeof storeMod.loadAdminReadOnlyConversations, "function", "desk-store must export loadAdminReadOnlyConversations");
  assert.equal(typeof storeMod.loadAdminReadOnlyConversationDetail, "function", "desk-store must export loadAdminReadOnlyConversationDetail");
  assert.equal(typeof storeMod.canStaffAccessConversation, "function", "desk-store must export canStaffAccessConversation");

  const canAccess = storeMod.canStaffAccessConversation as (
    allowedQueues: readonly string[],
    caseQueues: readonly string[],
  ) => boolean;

  // Bot-only (no cases): visible to staff with intake access, hidden from staff without intake
  assert.equal(canAccess(["intake", "operations"], []), true);
  assert.equal(canAccess(["payroll"], []), false);

  // Restricted welfare only: dorine YES, joost NO, elvijs NO
  assert.equal(canAccess(["intake", "operations", "restricted_welfare"], ["restricted_welfare"]), true);
  assert.equal(canAccess(["intake", "operations", "payroll", "safety"], ["restricted_welfare"]), false);
  assert.equal(canAccess(["intake", "operations"], ["restricted_welfare"]), false);

  // Payroll only: joost YES, elvijs NO, dorine NO
  assert.equal(canAccess(["intake", "operations", "payroll", "safety"], ["payroll"]), true);
  assert.equal(canAccess(["intake", "operations"], ["payroll"]), false);
  assert.equal(canAccess(["intake", "operations", "restricted_welfare"], ["payroll"]), false);

  // Mixed conversation (intake + restricted_welfare): elvijs sees only authorized portion (access true, unauthorized stripped)
  assert.equal(canAccess(["intake", "operations"], ["intake", "restricted_welfare"]), true);
});

test("Spec 006 Slice 6A (T011): P3 Desk status labels render Needs staff / Bot paused (never Bot answering) and /faqs warns on unregistered intent (EN & NL)", async () => {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");

  for (const lang of ["en", "nl"] as const) {
    for (const automationEnabled of [true, false]) {
      const elements = new Map<string, { innerHTML: string; textContent: string; value: string; hidden: boolean; dataset: Record<string, string>; classList: { toggle: () => void; add: () => void; remove: () => void; contains: () => boolean }; setAttribute: () => void; addEventListener: () => void; onclick?: (e?: unknown) => void }>();
      const getEl = (sel: string) => {
        if (!elements.has(sel)) {
          elements.set(sel, {
            innerHTML: "",
            textContent: "",
            value: "",
            hidden: false,
            dataset: {},
            classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
            setAttribute() {},
            addEventListener() {},
          });
        }
        return elements.get(sel)!;
      };
      const docListeners = new Map<string, Array<(e?: unknown) => void>>();
      const pending: Array<Promise<unknown>> = [];
      const langBtns = [
        { dataset: { lang: "en" }, setAttribute() {}, onclick: undefined as (() => void) | undefined },
        { dataset: { lang: "nl" }, setAttribute() {}, onclick: undefined as (() => void) | undefined },
      ];

      vm.runInNewContext(
        `${gdprJs}\n${deskJs}`,
        {
          window: { addEventListener() {}, location: { pathname: "/conversations", search: "" }, history: { pushState() {}, replaceState() {} }, matchMedia: () => ({ matches: false }) },
          document: {
            visibilityState: "visible",
            title: "",
            documentElement: { lang, dataset: {} },
            body: { addEventListener() {} },
            querySelector: (sel: string) => getEl(sel),
            querySelectorAll: (sel: string) => (sel === "[data-lang]" ? langBtns : []),
            addEventListener: (ev: string, fn: (e?: unknown) => void) => {
              const arr = docListeners.get(ev) ?? [];
              arr.push(fn);
              docListeners.set(ev, arr);
            },
          },
          localStorage: { getItem: (k: string) => (k === "wd_desk_lang" ? lang : null), setItem() {}, removeItem() {} },
          setInterval: () => 1,
          clearInterval: () => {},
          setTimeout: () => 1,
          clearTimeout: () => {},
          fetch: (url: string) => {
            const p = Promise.resolve().then(async () => {
              if (url === "/api/auth/me") {
                return { ok: true, status: 200, async json() { return { staff: { username: "joost", actor: "staff-joost", displayName: "Joost", role: "staff", roleEn: "Lead", roleNl: "Leider", allowedQueues: ["intake", "operations", "payroll", "safety"], languages: ["en", "nl"], canManageKillSwitch: true } }; } };
              }
              if (url === "/api/cases") {
                return {
                  ok: true,
                  status: 200,
                  async json() {
                    return {
                      staff_on_duty: true,
                      automation_control: { automation_enabled: automationEnabled, version: 1, updated_by: "staff-joost", updated_at: "2026-12-26T16:00:00.000Z" },
                      counts: { open: 1, claimed: 0, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
                      triage_counts: {},
                      task_desk_groups: { overdue: [], due_today: [], waiting_on_worker: [], unassigned: [] },
                      cases: [],
                      tasks: [],
                      staff_directory: [],
                      controlled_tags: [],
                      templates: [],
                      unknown_replies: [],
                    };
                  },
                };
              }
              if (url === "/api/conversations") {
                return {
                  ok: true,
                  status: 200,
                  async json() {
                    return {
                      automation_enabled: automationEnabled,
                      counts: { total: 2, bot_only: 1, with_cases: 1, failed_replies: 0, auto: 2, human: 0 },
                      conversations: [
                        {
                          conversation_id: "conv_tg_unclaimed_open",
                          channel: "Telegram",
                          worker_ref: "worker:tg_1",
                          worker_display_name: "Worker One",
                          worker_language: "en",
                          automation_state: "auto",
                          automation_version: 0,
                          last_inbound_at: "2027-01-01T21:00:00.000Z",
                          case_count: 1,
                          open_case_count: 1,
                          bot_only: false,
                          has_failed_reply: false,
                          failed_reply_count: 0,
                          restricted: false,
                          latest_case_id: "case-open-1",
                          latest_case_state: "open",
                          latest_case_queue: "operations",
                          latest_reply_kind: "acknowledgment",
                          latest_reply_state: "accepted",
                          latest_faq_card_id: null,
                          latest_decision_source: "rules",
                          preview: "I need safety shoes",
                        },
                        {
                          conversation_id: "conv_tg_botonly_ok",
                          channel: "Telegram",
                          worker_ref: "worker:tg_2",
                          worker_display_name: "Worker Two",
                          worker_language: "en",
                          automation_state: "auto",
                          automation_version: 0,
                          last_inbound_at: "2027-01-01T20:00:00.000Z",
                          case_count: 0,
                          open_case_count: 0,
                          bot_only: true,
                          has_failed_reply: false,
                          failed_reply_count: 0,
                          restricted: false,
                          latest_case_id: null,
                          latest_case_state: null,
                          latest_case_queue: null,
                          latest_reply_kind: "faq",
                          latest_reply_state: "accepted",
                          latest_faq_card_id: "FAQ-PAY-DAY",
                          latest_decision_source: "rules",
                          preview: "When is payday?",
                        },
                      ],
                    };
                  },
                };
              }
              return { ok: true, status: 200, async json() { return {}; } };
            });
            pending.push(p);
            return p;
          },
          Date, Promise, Number, String, Boolean, Math, Error, RegExp, Object, Array, Set, Map, JSON,
          encodeURIComponent, decodeURIComponent, console,
        },
        { filename: "desk/desk.js" },
      );

      for (let i = 0; i < 10; i++) {
        await Promise.all(pending);
        await new Promise((r) => setImmediate(r));
      }
      if (lang === "nl") {
        langBtns[1]!.onclick?.();
        for (let i = 0; i < 5; i++) {
          await Promise.all(pending);
          await new Promise((r) => setImmediate(r));
        }
      }

      const listHtml = getEl("#dkList").innerHTML;
      if (!automationEnabled) {
        const expectedPaused = lang === "en" ? "Bot paused" : "Bot gepauzeerd";
        const forbiddenAuto = lang === "en" ? "Bot answering" : "Bot antwoordt";
        assert.equal(listHtml.includes(expectedPaused), true, `[${lang}] global pause must show ${expectedPaused}`);
        assert.equal(listHtml.includes(forbiddenAuto), false, `[${lang}] global pause must NEVER show ${forbiddenAuto}`);
      } else {
        const expectedNeeds = lang === "en" ? "Needs staff" : "Team nodig";
        const expectedBot = lang === "en" ? "Bot answering" : "Bot antwoordt";
        assert.equal(listHtml.includes(expectedNeeds), true, `[${lang}] open unclaimed case must show ${expectedNeeds}`);
        assert.equal(listHtml.includes('data-conv-status="needs_staff"'), true);
        assert.equal(listHtml.includes(expectedBot), true, `[${lang}] bot-only chat with 0 open cases still shows ${expectedBot}`);
      }
    }
  }
});

test("Spec 006 Slice 6B (T025 UI): Desk & read-only Admin render Solved/Opgelost filter chip + count and callback_solved thread marker (EN & NL)", () => {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const adminJs = readFileSync(new URL("../../desk/admin/admin.js", import.meta.url), "utf8");
  assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(adminJs), false, "Admin JS must stay strictly GET-only");

  assert.match(deskJs, /callback_solved/, "desk.js must support callback_solved timeline kind");
  assert.match(deskJs, /has_solved_feedback/, "desk.js must support has_solved_feedback filter/badge");
  assert.match(deskJs, /convFilterSolved/, "desk.js must localize Solved / Opgelost filter chip");
  assert.match(adminJs, /callback_solved/, "admin.js must mirror callback_solved timeline kind");
  assert.match(adminJs, /has_solved_feedback/, "admin.js must support has_solved_feedback filter/badge");
  assert.match(adminJs, /mirrorFilterSolved/, "admin.js must localize Solved / Opgelost filter chip");
});

test("Spec 006 Slice 6C (T034/T039 UI): Staff Desk /faqs loads GET /api/faqs/gaps and renders compact read-only FAQ Gaps panel (EN & NL, zero auto-publish)", async () => {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");
  assert.match(deskJs, /\/api\/faqs\/gaps/, "desk.js must fetch GET /api/faqs/gaps");
  assert.match(deskJs, /dkFaqGaps/, "desk.js must render FAQ Gaps container id=dkFaqGaps");
  assert.match(deskJs, /faqGapsTitle/, "desk.js must localize FAQ Gaps title EN/NL");
  assert.match(deskJs, /FAQ-hiaten/, "desk.js must include Dutch FAQ Gaps title");

  // Run desk.js in sandboxed VM navigating to /faqs and verify rendered gap rows & zero auto-publish controls
  const els = new Map<string, ReturnType<typeof makeEl>>();
  const getEl = (sel: string) => {
    if (!els.has(sel)) els.set(sel, makeEl(sel.replace(/^#/, "")));
    return els.get(sel)!;
  };
  const langEn = { dataset: { lang: "en" }, setAttribute() {}, onclick: undefined as (() => void) | undefined };
  const langNl = { dataset: { lang: "nl" }, setAttribute() {}, onclick: undefined as (() => void) | undefined };
  const docListeners = new Map<string, Array<(e: unknown) => void>>();
  const pending: Promise<unknown>[] = [];
  let gapsRequested = false;

  vm.runInNewContext(
    `${gdprJs}\n${deskJs}`,
    {
      window: {
        location: { pathname: "/faqs", search: "", hash: "" },
        history: { replaceState() {}, pushState() {} },
        addEventListener() {},
        innerWidth: 1400,
        matchMedia: () => ({ matches: false, addEventListener() {} }),
      },
      document: {
        hidden: false,
        visibilityState: "visible",
        title: "",
        activeElement: null,
        querySelector: (s: string) => getEl(s),
        querySelectorAll: (s: string) => (s === "[data-lang]" ? [langEn, langNl] : []),
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          const arr = docListeners.get(ev) ?? [];
          arr.push(fn);
          docListeners.set(ev, arr);
        },
        body: makeEl("body"),
        documentElement: { lang: "en", dataset: {} },
      },
      localStorage: {
        store: new Map<string, string>([["wd_desk_lang", "en"]]),
        getItem(k: string) { return this.store.get(k) ?? null; },
        setItem(k: string, v: string) { this.store.set(k, v); },
        removeItem(k: string) { this.store.delete(k); },
      },
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      fetch: (url: string) => {
        const p = Promise.resolve().then(() => {
          if (url === "/api/auth/me") {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  authenticated: true,
                  staff: { username: "joost", actor: "staff-joost", displayName: "Joost", role: "staff", allowedQueues: ["intake", "operations", "payroll", "safety"], canManageKillSwitch: true },
                };
              },
            };
          }
          if (url === "/api/faqs") {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  environment: "staging",
                  total_count: 1,
                  servable_count: 1,
                  conflicts: [],
                  cards: [
                    {
                      card_id: "FAQ-PAY-DAY",
                      sup_id: "SUP-01",
                      intent: "pay_day",
                      version: 1,
                      locale: "en",
                      status: "approved",
                      text: "Weekly wages are paid on Friday.",
                      aliases: ["when is payday"],
                      policy_owner: "SYNTH",
                      approved_by: "SYNTH",
                      effective_from: "2026-12-08",
                      review_by: "2027-03-08",
                      fallback_queue: "payroll",
                      synthetic: true,
                      conflict: false,
                      topic_registry_registered: true,
                      allowed_topics: ["pay"],
                    },
                  ],
                };
              },
            };
          }
          if (url === "/api/faqs/gaps") {
            gapsRequested = true;
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  excluded_restricted: true,
                  gaps: [
                    {
                      topic: "ppe",
                      reason_code: "no_matching_card",
                      occurrence_count: 4,
                      correction_count: 1,
                      last_seen_at: "2027-01-02T07:00:00.000Z",
                    },
                  ],
                };
              },
            };
          }
          if (url.startsWith("/api/faqs/FAQ-PAY-DAY/en/history")) {
            return { ok: true, status: 200, async json() { return { history: [] }; } };
          }
          if (url.startsWith("/api/cases")) {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  staff_on_duty: true,
                  automation_control: { automation_enabled: true, version: 1, updated_by: "staff-joost", updated_at: "2027-01-02T07:00:00.000Z" },
                  counts: { open: 0, claimed: 0, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
                  triage_counts: {},
                  task_desk_groups: { overdue: [], due_today: [], waiting_on_worker: [], unassigned: [] },
                  cases: [],
                  tasks: [],
                  staff_directory: [],
                  controlled_tags: [],
                  templates: [],
                  unknown_replies: [],
                  runtime_status: {},
                };
              },
            };
          }
          return { ok: true, status: 200, async json() { return {}; } };
        });
        pending.push(p);
        return p;
      },
      Date, Promise, Number, String, Boolean, Math, Error, RegExp, Object, Array, Set, Map, JSON,
      encodeURIComponent, decodeURIComponent, console,
    },
    { filename: "desk/desk.js" },
  );

  for (let i = 0; i < 12; i += 1) {
    await Promise.all(pending);
    await new Promise((r) => setImmediate(r));
  }

  assert.equal(gapsRequested, true, "Opening /faqs must fetch GET /api/faqs/gaps");
  const listHtml = getEl("#dkList").innerHTML;
  assert.ok(listHtml.includes('id="dkFaqGaps"'), "/faqs must render #dkFaqGaps panel");
  assert.ok(listHtml.includes("ppe"), "FAQ Gaps panel must display redacted topic");
  assert.ok(listHtml.includes("no_matching_card"), "FAQ Gaps panel must display reason_code");
  assert.ok(listHtml.includes("4"), "FAQ Gaps panel must display occurrence_count");
  assert.equal(/auto-?publish/i.test(listHtml.replace(/no auto-?publish/gi, "")), false, "Must never expose auto-publish action");

  // Switch to NL and confirm Dutch localization
  langNl.onclick?.();
  for (let i = 0; i < 6; i += 1) {
    await Promise.all(pending);
    await new Promise((r) => setImmediate(r));
  }
  assert.ok(getEl("#dkList").innerHTML.includes("FAQ-hiaten"), "NL view must render Dutch FAQ Gaps heading");
});
