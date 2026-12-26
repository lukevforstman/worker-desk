// RED-first unit/UI tests for Spec Kit 002 Slice 1 (Worker Desk Navigation, Safe Controls & Task-Card Foundation)
// Covers US1 (T006), US2 (T010), US3 (T015), US4 (T020), US5 (T024) + FR-017 background poll preservation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

interface MockApiCall {
  url: string;
  method: string;
  body?: unknown;
}

interface MockElement {
  id: string;
  innerHTML: string;
  textContent: string;
  value: string;
  checked: boolean;
  hidden: boolean;
  disabled: boolean;
  open: boolean;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  className: string;
  classes: Set<string>;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  selectionStart: number | null;
  selectionEnd: number | null;
  classList: {
    toggle: (cls: string, force?: boolean) => void;
    add: (cls: string) => void;
    remove: (cls: string) => void;
    contains: (cls: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  contains: (node: unknown) => boolean;
  focus: () => void;
  setSelectionRange: (s: number, e: number) => void;
  onclick?: ((e?: unknown) => unknown) | null;
  onchange?: ((e?: unknown) => unknown) | null;
  oninput?: ((e?: unknown) => unknown) | null;
  onsubmit?: ((e?: unknown) => unknown) | null;
  onkeydown?: ((e?: unknown) => unknown) | null;
  listeners: Map<string, Array<(e: unknown) => void>>;
}

function makeEl(id: string): MockElement {
  const classes = new Set<string>();
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const el: MockElement = {
    id,
    innerHTML: "",
    textContent: "",
    value: "",
    checked: false,
    hidden: false,
    disabled: false,
    open: false,
    dataset: {},
    attrs: {},
    className: "",
    classes,
    scrollTop: 0,
    scrollHeight: 200,
    clientHeight: 200,
    selectionStart: null,
    selectionEnd: null,
    listeners,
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
      contains(cls: string) { return classes.has(cls); },
    },
    setAttribute(k: string, v: string) { el.attrs[k] = v; },
    getAttribute(k: string) { return el.attrs[k] ?? null; },
    removeAttribute(k: string) { delete el.attrs[k]; },
    addEventListener(ev: string, fn: (e: unknown) => void) {
      const arr = listeners.get(ev) ?? [];
      arr.push(fn);
      listeners.set(ev, arr);
    },
    contains() { return false; },
    focus() {},
    setSelectionRange(s: number, e: number) {
      el.selectionStart = s;
      el.selectionEnd = e;
    },
  };
  return el;
}

function makeCaseFixture(overrides: Partial<{
  caseId: string;
  convId: string;
  channel: "Telegram" | "WhatsApp";
  state: "open" | "claimed" | "waiting" | "resolved";
  assignee: string | null;
  priority: "urgent" | "high" | "normal" | "low";
  openCaseCount: number;
  automationState: "human" | "auto";
  category: string;
  categorySaved: boolean;
  windowStatus: "open" | "closing_soon" | "closed";
  windowRemaining: number | null;
  siteCode: string;
  summary: string;
}> = {}) {
  const caseId = overrides.caseId ?? "11111111-1111-4111-8111-111111111111";
  const channel = overrides.channel ?? "Telegram";
  const convId = overrides.convId ?? (channel === "Telegram" ? "conv_tg_slice1_01" : "conv_wa_slice1_01");
  const state = overrides.state ?? "claimed";
  const assignee = overrides.assignee !== undefined ? overrides.assignee : "staff-joost";
  const priority = overrides.priority ?? "normal";
  const category = overrides.category ?? "transport";
  const openCaseCount = overrides.openCaseCount ?? (state === "resolved" ? 0 : 1);
  const automationState = overrides.automationState ?? "human";
  const windowStatus = overrides.windowStatus ?? "open";
  const windowRemaining = overrides.windowRemaining !== undefined
    ? overrides.windowRemaining
    : (channel === "Telegram" ? null : 120);

  const workerProfile = {
    worker_ref: channel === "Telegram" ? "worker:tg_synth01" : "worker:wa_synth01",
    environment: "staging",
    display_name: "Marek Nowak",
    language: "en",
    masked_phone: channel === "Telegram" ? "" : "+31 6 **** 4821",
    site_code: overrides.siteCode ?? "",
    pickup_code: "",
    housing_code: "",
    opt_in_status: "opted_in",
  };

  const caseItem = {
    case_id: caseId,
    conversation_id: convId,
    channel,
    worker_ref: workerProfile.worker_ref,
    sup_id: priority === "urgent" ? "SUP-12" : "SUP-04",
    queue: priority === "urgent" ? "safety" : "operations",
    visibility: "standard",
    severity: priority === "urgent" ? "urgent" : "normal",
    state,
    assignee,
    version: 2,
    created_at: "2026-12-26T10:00:00.000Z",
    next_update_due: null,
    reopen_count: 0,
    outcome: state === "resolved" ? { code: "answered", confirmed_by: "staff-joost", confirmed_at: "2026-12-26T11:00:00.000Z" } : null,
    history: [{ at: "2026-12-26T10:05:00.000Z", actor: "staff-joost", from: "open", to: state }],
    automation_state: automationState,
    automation_version: 3,
    last_inbound_at: "2026-12-26T10:00:00.000Z",
    within_24h_window: windowStatus !== "closed",
    window_closes_at: null,
    window_status: windowStatus,
    window_remaining_minutes: windowRemaining,
    pending_auto_reply: false,
    attachment_present: false,
    preview: "Pickup van late near depot",
    category,
    priority,
    due_at: null,
    next_action_text: "Old next step text",
    next_action_type: "call",
    waiting_on: state === "waiting" ? "worker" : "none",
    waiting_since: null,
    summary: overrides.summary ?? "Pickup van late",
    language: "en",
    tags: ["pickup_late"],
    intake_form: {},
    worker_profile: workerProfile,
    notes_text: "",
    open_tasks_count: 0,
    next_task_due_at: null,
  };

  const caseDetail = {
    case: {
      case_id: caseId,
      conversation_id: convId,
      channel,
      worker_ref: workerProfile.worker_ref,
      sup_id: caseItem.sup_id,
      queue: caseItem.queue,
      visibility: "standard",
      severity: caseItem.severity,
      state,
      assignee,
      version: 2,
      created_at: "2026-12-26T10:00:00.000Z",
      next_update_due: null,
      reopen_count: 0,
      outcome: caseItem.outcome,
      history: caseItem.history,
    },
    conversation: {
      conversation_id: convId,
      automation_state: automationState,
      automation_version: 3,
      open_case_count: openCaseCount,
      last_inbound_at: "2026-12-26T10:00:00.000Z",
      first_contact_disclosed_at: "2026-12-26T09:59:00.000Z",
      within_24h_window: windowStatus !== "closed",
      window_closes_at: null,
      window_status: windowStatus,
      window_remaining_minutes: windowRemaining,
    },
    triage: {
      case_id: caseId,
      category,
      category_saved: overrides.categorySaved ?? true,
      priority,
      due_at: null,
      next_action_text: "Old next step text",
      next_action_type: "call",
      waiting_on: state === "waiting" ? "worker" : "none",
      waiting_since: null,
      summary: overrides.summary ?? "Pickup van late",
      language: "en",
      tags: ["pickup_late"],
      intake_form: {},
      updated_at: "2026-12-26T10:05:00.000Z",
    },
    worker_profile: workerProfile,
    case_events: [],
    tasks: [
      {
        task_id: "task-001",
        case_id: caseId,
        assignee: "staff-joost",
        title: "Confirm driver ETA",
        due_at: "2026-12-26T16:00:00.000Z",
        status: "open",
      },
    ],
    suggested_assignee: { actor: "staff-elvijs", display_name: "Elvijs" },
    staff_directory: [
      { actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1, on_duty: true },
      { actor: "staff-elvijs", display_name: "Elvijs", allowed_queues: ["intake", "operations"], open_load: 0, on_duty: true },
    ],
    controlled_tags: ["urgent_callback", "missing_hours", "sick_cover", "pickup_late", "housing_repair", "safety_check"],
    templates: [],
    active_viewers: [],
    sibling_cases: [{ case_id: caseId, state, queue: caseItem.queue, created_at: "2026-12-26T10:00:00.000Z" }],
    timeline: [
      { id: "m-1", kind: "worker", actor: workerProfile.worker_ref, body: "Van is late at depot", at: "2026-12-26T10:00:00.000Z" },
    ],
  };

  return { caseId, convId, caseItem, caseDetail };
}

function loadSlice1Harness(opts: {
  initialPath?: string;
  innerWidth?: number;
  staff?: Record<string, unknown>;
  cases?: Array<Record<string, unknown>>;
  detailsById?: Record<string, Record<string, unknown>>;
  conversations?: Array<Record<string, unknown>>;
  convDetailsById?: Record<string, Record<string, unknown>>;
  faqs?: Array<Record<string, unknown>>;
  staffOnDuty?: boolean;
  automationEnabled?: boolean;
  handbackResponse?: { status: number; body: Record<string, unknown> };
  resolveResponse?: { status: number; body: Record<string, unknown> };
  caseErrorById?: Record<string, { status: number; body: Record<string, unknown> }>;
  audioThrows?: boolean;
  dynamicCasesFn?: () => Array<Record<string, unknown>>;
}) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");

  const calls: MockApiCall[] = [];
  const elements = new Map<string, MockElement>();
  const getOrMake = (id: string) => {
    if (!elements.has(`#${id}`)) elements.set(`#${id}`, makeEl(id));
    return elements.get(`#${id}`)!;
  };

  for (const id of [
    "dkLogin", "dkApp", "dkLoginForm", "dkUser", "dkPass", "dkLoginErr", "dkAdminGuard",
    "dkBanner", "dkBannerClose", "dkKillSwitch", "dkControlsBtn", "dkControlsDrawer",
    "dkCloseModal", "dkReasonModal", "dkDuty", "dkDutyLbl", "dkMe", "dkToday", "dkSide",
    "dkList", "dkCase", "dkMenuBtn", "dkThemeBtn", "dkLogout", "dkPal", "dkPalIn",
    "dkPalList", "dkCmdBtn", "dkPhoneTabs", "dkAutosaveLbl",
  ]) {
    getOrMake(id);
  }

  const langButtons = [
    { dataset: { lang: "en" }, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, onclick: null as (() => void) | null },
    { dataset: { lang: "nl" }, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, onclick: null as (() => void) | null },
  ];
  const phoneTabButtons = [
    { dataset: { ptab: "board" }, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, removeAttribute(k: string) { delete this.attrs[k]; } },
    { dataset: { ptab: "conversations" }, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, removeAttribute(k: string) { delete this.attrs[k]; } },
    { dataset: { ptab: "faqs" }, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, removeAttribute(k: string) { delete this.attrs[k]; } },
  ];

  const docListeners = new Map<string, Array<(e: unknown) => void>>();
  const winListeners = new Map<string, Array<(e: unknown) => void>>();
  const intervals: Array<{ fn: () => void; ms: number }> = [];
  const storage = new Map<string, string>();
  const historyStack: string[] = [opts.initialPath ?? "/"];
  let historyIdx = 0;

  const locationObj = {
    pathname: opts.initialPath ?? "/",
    hash: "",
    search: "",
    assign() {},
  };

  const historyObj = {
    pushState(_state: unknown, _title: string, url: string) {
      historyStack.splice(historyIdx + 1);
      historyStack.push(url);
      historyIdx = historyStack.length - 1;
      locationObj.pathname = url.split("?")[0]!.split("#")[0]!;
    },
    replaceState(_state: unknown, _title: string, url: string) {
      historyStack[historyIdx] = url;
      locationObj.pathname = url.split("?")[0]!.split("#")[0]!;
    },
    back() {
      if (historyIdx > 0) {
        historyIdx -= 1;
        locationObj.pathname = historyStack[historyIdx]!.split("?")[0]!.split("#")[0]!;
        for (const fn of winListeners.get("popstate") ?? []) fn({});
      }
    },
  };

  const documentObj = {
    title: "Worker Desk · Flextalent4U",
    visibilityState: "visible",
    documentElement: { lang: "en", dataset: {} as Record<string, string> },
    activeElement: null as unknown,
    body: { addEventListener() {} },
    querySelector(sel: string) {
      if (sel === "#dkBoardWrap" || sel === "#dkReconBtn") return null;
      if (sel.startsWith("#")) return getOrMake(sel.slice(1));
      return elements.get(sel) ?? null;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-lang]") return langButtons;
      if (sel === "[data-ptab]") return phoneTabButtons;
      return [];
    },
    addEventListener(ev: string, fn: (e: unknown) => void) {
      const arr = docListeners.get(ev) ?? [];
      arr.push(fn);
      docListeners.set(ev, arr);
    },
  };

  let chimeCount = 0;
  class FakeAudioContext {
    currentTime = 0;
    destination = {};
    constructor() {
      if (opts.audioThrows) throw new Error("Autoplay blocked");
    }
    createOscillator() {
      return {
        type: "sine",
        frequency: { value: 440, setValueAtTime() {} },
        connect() {},
        start() { chimeCount += 1; },
        stop() {},
      };
    }
    createGain() {
      return {
        gain: { value: 0.1, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }
    close() { return Promise.resolve(); }
  }

  let promptCalls = 0;
  const staff = opts.staff ?? {
    username: "joost",
    actor: "staff-joost",
    displayName: "Joost",
    role: "staff",
    roleEn: "Operations & Payroll Lead",
    roleNl: "Teamleider Uitvoering & Salaris",
    allowedQueues: ["intake", "operations", "payroll", "safety"],
    canManageKillSwitch: true,
  };

  const jsonResp = (data: unknown, status = 200) => {
    const body = JSON.stringify(data);
    return { ok: status >= 200 && status < 300, status, text: async () => body, json: async () => data };
  };

  let autoEnabled = opts.automationEnabled ?? true;
  let staffOnDuty = opts.staffOnDuty ?? true;

  const fetchFn = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url === "/api/auth/me") return jsonResp({ staff });
    if (url === "/api/cases") {
      const cases = opts.dynamicCasesFn ? opts.dynamicCasesFn() : (opts.cases ?? []);
      return jsonResp({
        staff,
        staff_on_duty: staffOnDuty,
        automation_control: { automation_enabled: autoEnabled, version: 1 },
        counts: { open: cases.filter((c) => c.state === "open").length, claimed: 0, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
        cases,
        tasks: [],
        staff_directory: [
          { actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1, on_duty: staffOnDuty },
        ],
        controlled_tags: ["urgent_callback", "missing_hours", "sick_cover", "pickup_late", "housing_repair", "safety_check"],
        templates: [],
        unknown_replies: [],
      });
    }
    if (url === "/api/controls/automation" && method === "POST") {
      autoEnabled = body?.automation_enabled === true;
      return jsonResp({ ok: true, result: { automation_enabled: autoEnabled, version: 2 } });
    }
    if (url === "/api/staff/duty" && method === "POST") {
      staffOnDuty = body?.on_duty === true;
      return jsonResp({ ok: true, actor: staff.actor, on_duty: staffOnDuty });
    }
    if (url === "/api/conversations") {
      return jsonResp({
        conversations: opts.conversations ?? [],
        counts: { total: (opts.conversations ?? []).length, bot_only: 0, with_cases: (opts.conversations ?? []).length, failed_replies: 0 },
      });
    }
    if (url.startsWith("/api/conversations/") && url.endsWith("/handback") && method === "POST") {
      const r = opts.handbackResponse ?? { status: 200, body: { ok: true } };
      return jsonResp(r.body, r.status);
    }
    if (url.startsWith("/api/conversations/") && method === "GET") {
      const id = decodeURIComponent(url.slice("/api/conversations/".length));
      return jsonResp(opts.convDetailsById?.[id] ?? { error: "not_found" }, opts.convDetailsById?.[id] ? 200 : 404);
    }
    if (url === "/api/faqs") {
      const cards = opts.faqs ?? [
        {
          card_id: "FAQ-PAY-DAY",
          intent: "pay_day",
          locale: "en",
          version: 1,
          status: "approved",
          text: "Pay day is every Friday.",
          fallback_queue: "payroll",
          policy_owner: "SYNTH-OWNER",
          approved_by: "SYNTH-APPROVER",
          effective_from: "2026-01-01",
          review_by: "2027-01-01",
          synthetic: true,
          aliases: ["pay day"],
        },
      ];
      return jsonResp({ cards, conflicts: [], servable_count: cards.length, total_count: cards.length });
    }
    if (url.startsWith("/api/faqs/") && url.endsWith("/history")) {
      return jsonResp({ history: [] });
    }
    if (url.endsWith("/resolve") && method === "POST") {
      const r = opts.resolveResponse ?? { status: 200, body: { ok: true } };
      return jsonResp(r.body, r.status);
    }
    if (url.endsWith("/wait") || url.endsWith("/release") || url.endsWith("/reopen") || url.endsWith("/assign") || url.endsWith("/tasks")) {
      return jsonResp({ ok: true });
    }
    if (url.startsWith("/api/cases/") && method === "GET") {
      const id = decodeURIComponent(url.slice("/api/cases/".length));
      if (opts.caseErrorById?.[id]) {
        const e = opts.caseErrorById[id]!;
        return jsonResp(e.body, e.status);
      }
      const d = opts.detailsById?.[id];
      return d ? jsonResp(d, 200) : jsonResp({ error: "not_found" }, 404);
    }
    return jsonResp({ ok: true });
  };

  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval(fn: () => void, ms: number) {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval() {},
    fetch: fetchFn,
    document: documentObj,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
    },
    AudioContext: FakeAudioContext,
    webkitAudioContext: FakeAudioContext,
    prompt() {
      promptCalls += 1;
      return "should-never-be-called";
    },
    confirm: () => true,
    alert() {},
    URL,
    Date,
    Math,
    JSON,
    Intl,
    Map,
    Set,
    Promise,
    Error,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    encodeURIComponent,
    decodeURIComponent,
    crypto: { randomUUID: () => "uuid-synth-001" },
  };
  const windowObj = {
    innerWidth: opts.innerWidth ?? 1440,
    location: locationObj,
    history: historyObj,
    AudioContext: FakeAudioContext,
    webkitAudioContext: FakeAudioContext,
    matchMedia: () => ({ matches: false }),
    addEventListener(ev: string, fn: (e: unknown) => void) {
      const arr = winListeners.get(ev) ?? [];
      arr.push(fn);
      winListeners.set(ev, arr);
    },
    document: documentObj,
  };
  sandbox.window = windowObj;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(gdprJs, sandbox);
  vm.runInContext(deskJs, sandbox);

  const clickDoc = (matchFn: (sel: string) => unknown) => {
    for (const fn of docListeners.get("click") ?? []) {
      fn({ target: { closest: matchFn }, stopPropagation() {}, preventDefault() {} });
    }
  };

  const runLivePoll = async () => {
    const pollEntry = intervals.find((i) => i.ms === 8000);
    assert.ok(pollEntry, "8s live poll interval must be registered");
    pollEntry.fn();
    await flush();
  };

  return {
    calls,
    elements,
    documentObj,
    locationObj,
    historyObj,
    historyStack,
    langButtons,
    phoneTabButtons,
    clickDoc,
    runLivePoll,
    getChimeCount: () => chimeCount,
    getPromptCalls: () => promptCalls,
  };
}

async function flush() {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

// =============================================================================
// T006 [US1]: Clean bookmarkable URL routing & deterministic browser Back
// =============================================================================
test("T006 [US1]: Clean URL routes (/, /board, /cases/:id, /conversations, /faqs) + browser Back + EN/NL preserved + invalid case notice", async () => {
  const fix = makeCaseFixture();
  const ui = loadSlice1Harness({
    initialPath: "/board",
    cases: [fix.caseItem],
    detailsById: { [fix.caseId]: fix.caseDetail },
    conversations: [{ conversation_id: fix.convId, channel: "Telegram", automation_state: "human", bot_only: false, case_count: 1, has_failed_reply: false, worker_display_name: "Marek Nowak" }],
    convDetailsById: { [fix.convId]: { conversation: fix.caseDetail.conversation, worker_profile: fix.caseDetail.worker_profile, cases: [], timeline: [], decision_trace: [], can_escalate: false } },
  });
  await flush();

  // /board renders full Board with no case auto-opened
  assert.equal(ui.elements.get("#dkApp")!.dataset.mode, "board");
  assert.equal(ui.elements.get("#dkApp")!.classList.contains("has-case"), false, "/board must show full Board");
  assert.equal(ui.phoneTabButtons[0]!.attrs["aria-current"], "page");

  // Switch to NL before navigating so we assert language survives Back
  ui.langButtons[1]!.onclick?.();
  await flush();
  assert.equal(ui.documentObj.documentElement.lang, "nl");
  assert.match(String(ui.elements.get("#dkSide")!.innerHTML), /Gesprekken/, "Canonical NL tab label must be Gesprekken");

  // Open a case -> pushes /cases/:id
  (ui.elements.get("#dkList")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: fix.caseId } } : null) },
  });
  await flush();
  assert.equal(ui.locationObj.pathname, `/cases/${fix.caseId}`, "Opening a case must push /cases/:id");
  assert.equal(ui.elements.get("#dkApp")!.classList.contains("has-case"), true);

  // Press browser Back -> returns cleanly to /board with no open case and NL preserved
  ui.historyObj.back();
  await flush();
  assert.equal(ui.locationObj.pathname, "/board");
  assert.equal(ui.elements.get("#dkApp")!.classList.contains("has-case"), false, "Browser Back from case must return to full Board");
  assert.equal(ui.documentObj.documentElement.lang, "nl", "Language must stay NL across Back");

  // Direct load on /conversations and /faqs works without redirecting to Board
  const uiConv = loadSlice1Harness({
    initialPath: "/conversations",
    cases: [fix.caseItem],
    conversations: [{ conversation_id: fix.convId, channel: "Telegram", automation_state: "human", bot_only: false, case_count: 1, has_failed_reply: false, worker_display_name: "Marek Nowak" }],
  });
  await flush();
  assert.equal(uiConv.elements.get("#dkApp")!.dataset.mode, "conversations");
  assert.equal(uiConv.phoneTabButtons[1]!.attrs["aria-current"], "page");

  const uiFaq = loadSlice1Harness({ initialPath: "/faqs/FAQ-PAY-DAY/en", cases: [fix.caseItem] });
  await flush();
  assert.equal(uiFaq.elements.get("#dkApp")!.dataset.mode, "faqs");
  assert.equal(uiFaq.phoneTabButtons[2]!.attrs["aria-current"], "page");

  // Direct load on invalid /cases/:id shows localized Not Found notice + one-click Board return
  const uiBad = loadSlice1Harness({
    initialPath: "/cases/nonexistent-case-99",
    cases: [fix.caseItem],
    caseErrorById: { "nonexistent-case-99": { status: 404, body: { error: "not_found" } } },
  });
  await flush();
  const caseHtml = String(uiBad.elements.get("#dkCase")!.innerHTML);
  assert.match(caseHtml, /not found|niet gevonden/i, "Invalid direct /cases/:id must show localized not-found notice");
  assert.match(caseHtml, /data-act="back-to-board"|href="\/"/, "Not-found notice must provide one-click return to Board");
});

// =============================================================================
// T010 [US2]: Controls drawer 2-step Bot confirm, Close+Handback modal, zero window.prompt, FR-017 poll preservation
// =============================================================================
test("T010 [US2]: Controls drawer lead-only 2-step confirm, Close modal opt-in handback + 409 notice, zero window.prompt, FR-017 poll preservation", async () => {
  const deskJsSource = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  assert.equal(/\bprompt\s*\(/.test(deskJsSource), false, "desk/desk.js must contain ZERO window.prompt() calls");

  // 1. Lead user: Bot pause requires 2-step confirmation inside #dkControlsDrawer and stays open across 8s poll
  const fix = makeCaseFixture({ openCaseCount: 1 });
  const uiLead = loadSlice1Harness({
    initialPath: `/cases/${fix.caseId}`,
    cases: [fix.caseItem],
    detailsById: { [fix.caseId]: fix.caseDetail },
  });
  await flush();

  // Disabled Back to bot must be hidden on open cases
  const openCaseHtml = String(uiLead.elements.get("#dkCase")!.innerHTML);
  assert.doesNotMatch(openCaseHtml, /data-act="handback"[^>]*disabled/, "Disabled Back to bot must be hidden on open cases (FR-006)");

  // Open Controls drawer
  uiLead.elements.get("#dkControlsBtn")!.onclick?.();
  await flush();
  const drawer = uiLead.elements.get("#dkControlsDrawer")!;
  assert.equal(drawer.hidden, false, "#dkControlsDrawer must open when Controls button clicked");

  // Step 1 click starts confirmation without posting yet
  (drawer.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-ctrl-act]" ? { dataset: { ctrlAct: "ks-step1" } } : null) },
  });
  await flush();
  assert.equal(uiLead.calls.filter((c) => c.url === "/api/controls/automation").length, 0, "Step 1 must NOT toggle bot immediately");
  assert.match(String(drawer.innerHTML), /all workers|alle medewerkers/i, "Step 2 confirm must explain global impact across all workers");

  // FR-017: 8s background poll MUST preserve open Controls drawer and step-2 confirmation state
  await uiLead.runLivePoll();
  assert.equal(drawer.hidden, false, "FR-017: Background poll must NOT close open #dkControlsDrawer");
  assert.match(String(drawer.innerHTML), /data-ctrl-act="ks-confirm"/, "FR-017: Step 2 confirmation must stay open across 8s poll");

  // Step 2 confirm triggers POST /api/controls/automation
  (drawer.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-ctrl-act]" ? { dataset: { ctrlAct: "ks-confirm" } } : null) },
  });
  await flush();
  assert.equal(uiLead.calls.filter((c) => c.url === "/api/controls/automation" && c.method === "POST").length, 1);

  // 2. Non-lead operator: Controls drawer shows read-only bot status with NO toggle button
  const uiNonLead = loadSlice1Harness({
    initialPath: "/",
    staff: {
      username: "elvijs",
      actor: "staff-elvijs",
      displayName: "Elvijs",
      role: "staff",
      roleEn: "Coordinator",
      roleNl: "Coördinator",
      allowedQueues: ["intake", "operations"],
      canManageKillSwitch: false,
    },
    cases: [fix.caseItem],
  });
  await flush();
  uiNonLead.elements.get("#dkControlsBtn")!.onclick?.();
  await flush();
  assert.doesNotMatch(String(uiNonLead.elements.get("#dkControlsDrawer")!.innerHTML), /data-ctrl-act="ks-step1"/, "Non-lead must see read-only bot status with no toggle");

  // 3. Close modal with unchecked-by-default handback checkbox + 409 partial-success notice + FR-017 preservation
  const uiClose = loadSlice1Harness({
    initialPath: `/cases/${fix.caseId}`,
    cases: [fix.caseItem],
    detailsById: { [fix.caseId]: fix.caseDetail },
    handbackResponse: { status: 409, body: { error: "unresolved_cases_exist" } },
  });
  await flush();
  (uiClose.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-act]" ? { dataset: { act: "toggleResolve" } } : null) },
  });
  await flush();
  const closeModal = uiClose.elements.get("#dkCloseModal")!;
  assert.equal(closeModal.hidden, false, "Close case must open #dkCloseModal");
  const closeHtml = String(closeModal.innerHTML);
  assert.match(closeHtml, /id="dkCloseHandback"/, "Close modal must offer handback checkbox when open_case_count === 1");
  assert.doesNotMatch(closeHtml, /id="dkCloseHandback"[^>]*checked/, "Handback checkbox MUST default unchecked (I4)");

  // Check handback checkbox, verify FR-017 poll preserves modal + checkbox state
  (closeModal.onchange as (e: unknown) => void)?.({
    target: { id: "dkCloseHandback", checked: true, closest: () => null },
  });
  await uiClose.runLivePoll();
  assert.equal(closeModal.hidden, false, "FR-017: Background poll must NOT close #dkCloseModal");
  assert.match(String(closeModal.innerHTML), /id="dkCloseHandback"[^>]*checked/, "FR-017: Checked handback state must survive 8s poll");

  // Confirm close with outcome -> calls /resolve then /handback, and shows localized partial-success notice on 409
  (closeModal.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-resolve]" ? { dataset: { resolve: "answered" } } : null) },
  });
  await flush();
  assert.equal(uiClose.calls.filter((c) => c.url.endsWith("/resolve") && c.method === "POST").length, 1);
  assert.equal(uiClose.calls.filter((c) => c.url.endsWith("/handback") && c.method === "POST").length, 1);
  assert.match(String(uiClose.elements.get("#dkBanner")!.innerHTML), /closed|stayed with staff|open case/i, "409 handback after resolve must show clear partial-success notice");

  // 4. Open case with open_case_count === 2 hides handback checkbox
  const fixTwo = makeCaseFixture({ openCaseCount: 2 });
  const uiTwo = loadSlice1Harness({
    initialPath: `/cases/${fixTwo.caseId}`,
    cases: [fixTwo.caseItem],
    detailsById: { [fixTwo.caseId]: fixTwo.caseDetail },
  });
  await flush();
  (uiTwo.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-act]" ? { dataset: { act: "toggleResolve" } } : null) },
  });
  await flush();
  assert.doesNotMatch(String(uiTwo.elements.get("#dkCloseModal")!.innerHTML), /id="dkCloseHandback"/, "Must not offer handback checkbox when open_case_count > 1");

  // 5. Inline #dkReasonModal for Release preserves input across 8s poll and submits without window.prompt
  const uiReason = loadSlice1Harness({
    initialPath: `/cases/${fix.caseId}`,
    cases: [fix.caseItem],
    detailsById: { [fix.caseId]: fix.caseDetail },
  });
  await flush();
  (uiReason.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-act]" ? { dataset: { act: "release" } } : null) },
  });
  await flush();
  const reasonModal = uiReason.elements.get("#dkReasonModal")!;
  assert.equal(reasonModal.hidden, false, "Release must open inline #dkReasonModal");
  assert.equal(uiReason.getPromptCalls(), 0, "Release must never call window.prompt()");
  (reasonModal.oninput as (e: unknown) => void)?.({ target: { id: "dkReasonInput", value: "Shift ended" } });
  await uiReason.runLivePoll();
  assert.equal(reasonModal.hidden, false, "FR-017: Background poll must NOT close #dkReasonModal");
  assert.match(String(reasonModal.innerHTML), /Shift ended/, "FR-017: Typed reason must survive 8s poll");
});

// =============================================================================
// T015 [US3]: Telegram-clean workspace & Now / Worker / History right panel
// =============================================================================
test("T015 [US3]: Telegram hides No time limit while WhatsApp keeps window badge; Now/Worker/History accordions desktop vs 390px phone", async () => {
  const tgFix = makeCaseFixture({ channel: "Telegram", category: "sick" });
  const waFix = makeCaseFixture({
    caseId: "22222222-2222-4222-8222-222222222222",
    channel: "WhatsApp",
    windowStatus: "closing_soon",
    windowRemaining: 45,
  });

  // Desktop (1440px): Now open, Worker open, History closed; Telegram has zero "No time limit"; WhatsApp retains window badge
  const uiDesk = loadSlice1Harness({
    initialPath: `/cases/${tgFix.caseId}`,
    innerWidth: 1440,
    cases: [tgFix.caseItem, waFix.caseItem],
    detailsById: { [tgFix.caseId]: tgFix.caseDetail, [waFix.caseId]: waFix.caseDetail },
  });
  await flush();

  const boardHtml = String(uiDesk.elements.get("#dkList")!.innerHTML);
  assert.doesNotMatch(boardHtml, /No time limit|Geen tijdslimiet/i, "Telegram cards must omit 'No time limit' (FR-009)");
  assert.match(boardHtml, /Closes soon: 0 h 45 m/, "WhatsApp cards must retain 24h window badge (FR-009)");

  const caseHtml = String(uiDesk.elements.get("#dkCase")!.innerHTML);
  assert.doesNotMatch(caseHtml, /No time limit|Geen tijdslimiet/i, "Telegram case header must omit 'No time limit'");
  assert.match(caseHtml, /<details[^>]*data-section="now"[^>]*\bopen\b/, "Desktop: Now section open by default");
  assert.match(caseHtml, /<details[^>]*data-section="worker"[^>]*\bopen\b/, "Desktop: Worker section open by default");
  assert.match(caseHtml, /<details[^>]*data-section="history"/);
  assert.doesNotMatch(caseHtml, /<details[^>]*data-section="history"[^>]*\bopen\b/, "Desktop active case: History collapsed by default");

  // Clarify Q2 Option A: hide Next action, Next step, manual Due; keep compact Summary and sick non-diagnosis notice
  assert.doesNotMatch(caseHtml, /data-triage="next_action_type"/, "Next action must be hidden from default Now");
  assert.doesNotMatch(caseHtml, /data-triage="next_action_text"/, "Next step must be hidden from default Now");
  assert.doesNotMatch(caseHtml, /data-triage="due_at"/, "Manual Due must be hidden from default Now");
  assert.match(caseHtml, /data-triage="summary"/, "Compact Summary must remain in Now");
  assert.match(caseHtml, /Never write down a diagnosis/i, "Sick privacy notice must remain intact");
  assert.match(caseHtml, /data-act="toggle-tag-pop"/, "Tags must use compact + Tag popover instead of 12 permanently expanded buttons");

  // Phone (390px): Now open, Worker collapsed, History collapsed
  const uiPhone = loadSlice1Harness({
    initialPath: `/cases/${tgFix.caseId}`,
    innerWidth: 390,
    cases: [tgFix.caseItem],
    detailsById: { [tgFix.caseId]: tgFix.caseDetail },
  });
  await flush();
  const phoneHtml = String(uiPhone.elements.get("#dkCase")!.innerHTML);
  assert.match(phoneHtml, /<details[^>]*data-section="now"[^>]*\bopen\b/, "Phone: Now accordion open by default");
  assert.doesNotMatch(phoneHtml, /<details[^>]*data-section="worker"[^>]*\bopen\b/, "Phone: Worker accordion collapsed by default");
  assert.doesNotMatch(phoneHtml, /<details[^>]*data-section="history"[^>]*\bopen\b/, "Phone: History accordion collapsed by default");

  // Resolved case: History auto-expands
  const resFix = makeCaseFixture({ state: "resolved", openCaseCount: 0 });
  const uiRes = loadSlice1Harness({
    initialPath: `/cases/${resFix.caseId}`,
    innerWidth: 1440,
    cases: [resFix.caseItem],
    detailsById: { [resFix.caseId]: resFix.caseDetail },
  });
  await flush();
  assert.match(String(uiRes.elements.get("#dkCase")!.innerHTML), /<details[^>]*data-section="history"[^>]*\bopen\b/, "Resolved case must auto-expand History");
});

// =============================================================================
// T020 [US4]: Unified Wait popover, Task Card presets, PII guard, FR-017 poll preservation
// =============================================================================
test("T020 [US4]: Unified Wait popover (waiting_on + preset) & Task Card quick presets + PII guard + FR-017 poll preservation", async () => {
  const fix = makeCaseFixture();
  const ui = loadSlice1Harness({
    initialPath: `/cases/${fix.caseId}`,
    cases: [fix.caseItem],
    detailsById: { [fix.caseId]: fix.caseDetail },
  });
  await flush();

  // Open unified Wait popover
  (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-act]" ? { dataset: { act: "wait" } } : null) },
  });
  await flush();
  const caseHtmlWithWait = String(ui.elements.get("#dkCase")!.innerHTML);
  assert.match(caseHtmlWithWait, /data-wait-popover="1"/, "Clicking Wait must open unified Wait popover");

  // Select waiting_on=internal & preset=tomorrow_9, then run 8s poll to assert FR-017 preservation
  (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-wait-who]" ? { dataset: { waitWho: "internal" } } : null) },
  });
  (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-wait-preset]" ? { dataset: { waitPreset: "tomorrow_9" } } : null) },
  });
  await ui.runLivePoll();
  const afterPollWait = String(ui.elements.get("#dkCase")!.innerHTML);
  assert.match(afterPollWait, /data-wait-popover="1"/, "FR-017: Open Wait popover must stay open across 8s poll");
  assert.match(afterPollWait, /data-wait-who="internal"[^>]*aria-pressed="true"/, "FR-017: Selected waiting_on must survive 8s poll");

  // Confirm Wait -> sends waiting_on + next_update_due
  (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-wait-submit]" ? { dataset: { waitSubmit: "1" } } : null) },
  });
  await flush();
  const waitCall = ui.calls.find((c) => c.url === `/api/cases/${fix.caseId}/wait` && c.method === "POST");
  assert.ok(waitCall, "Confirming Wait popover must POST /api/cases/:id/wait");
  const wb = waitCall.body as Record<string, unknown>;
  assert.equal(wb.waiting_on, "internal");
  assert.equal(typeof wb.next_update_due, "string");
  assert.ok(Number.isFinite(Date.parse(String(wb.next_update_due))), "next_update_due must be valid ISO timestamp");

  // Task Card quick due preset (+2h) & FR-017 task draft preservation
  (ui.elements.get("#dkCase")!.oninput as (e: unknown) => void)?.({
    target: { id: "dkTaskTitle", value: "Call warehouse planner" },
  });
  await ui.runLivePoll();
  assert.match(String(ui.elements.get("#dkCase")!.innerHTML), /Call warehouse planner/, "FR-017: Unsent task draft must survive 8s poll");

  // IBAN blocked by piiAllowed() before POST /tasks
  ui.documentObj.querySelector("#dkTaskTitle")!.value = "Check NL91ABNA0417164300";
  await (ui.elements.get("#dkCase")!.onsubmit as (e: unknown) => Promise<void>)({
    target: { id: "dkTaskForm" },
    preventDefault() {},
  });
  assert.equal(ui.calls.filter((c) => c.url.endsWith("/tasks") && c.method === "POST").length, 0, "IBAN in task title must be blocked");

  // Clean title with +2h preset posts deterministic ISO due_at
  ui.documentObj.querySelector("#dkTaskTitle")!.value = "Call warehouse planner";
  await (ui.elements.get("#dkCase")!.onsubmit as (e: unknown) => Promise<void>)({
    target: { id: "dkTaskForm" },
    preventDefault() {},
  });
  const taskCall = ui.calls.find((c) => c.url === `/api/cases/${fix.caseId}/tasks` && c.method === "POST");
  assert.ok(taskCall, "Submitting Task Card with preset must POST /api/cases/:id/tasks");
  assert.equal((taskCall.body as Record<string, unknown>).title, "Call warehouse planner");
  assert.ok(Number.isFinite(Date.parse(String((taskCall.body as Record<string, unknown>).due_at))));
});

// =============================================================================
// T024 [US5]: Browser tab unread count (zero PII), urgent chime toggle, duty hydration
// =============================================================================
test("T024 [US5]: Browser tab unread badge (zero PII), urgent chime on new urgent case only, AudioContext error safety, duty hydration", async () => {
  const normalFix = makeCaseFixture({ state: "open", assignee: null, priority: "normal", summary: "SECRET_WORKER_TEXT_99" });
  const urgentFix = makeCaseFixture({
    caseId: "33333333-3333-4333-8333-333333333333",
    state: "open",
    assignee: null,
    priority: "urgent",
    summary: "RESTRICTED_SAFETY_TEXT_88",
  });

  let currentCases = [normalFix.caseItem];
  const ui = loadSlice1Harness({
    initialPath: "/",
    staffOnDuty: false,
    dynamicCasesFn: () => currentCases,
  });
  await flush();

  // Duty hydrates from GET /api/cases staff_on_duty: false
  assert.equal(ui.elements.get("#dkDuty")!.attrs["aria-checked"], "false", "Duty status must hydrate from staff_on_duty");

  // Browser tab title shows count ONLY (never worker text, name, or queue)
  assert.match(ui.documentObj.title, /^\(1\)\s+Worker Desk/, "Tab title must show unread/unassigned count");
  assert.equal(ui.documentObj.title.includes("SECRET_WORKER_TEXT_99"), false, "Tab title must NEVER leak worker text");
  assert.equal(ui.documentObj.title.includes("Marek"), false, "Tab title must NEVER leak worker name");
  assert.equal(ui.getChimeCount(), 0, "Initial load must not chime before new urgent case arrives");

  // New urgent case arrives on background poll -> updates title to (2) and chimes once
  currentCases = [normalFix.caseItem, urgentFix.caseItem];
  await ui.runLivePoll();
  assert.match(ui.documentObj.title, /^\(2\)\s+Worker Desk/);
  assert.equal(ui.documentObj.title.includes("RESTRICTED_SAFETY_TEXT_88"), false);
  assert.equal(ui.getChimeCount(), 1, "Newly arrived urgent case must trigger chime once");

  // Subsequent poll with same urgent case must NOT re-chime
  await ui.runLivePoll();
  assert.equal(ui.getChimeCount(), 1, "Already-seen urgent case must NOT re-chime");

  // AudioContext error (e.g. mobile autoplay block) never throws or crashes poll
  let errCases = [normalFix.caseItem];
  const uiBlocked = loadSlice1Harness({
    initialPath: "/",
    audioThrows: true,
    dynamicCasesFn: () => errCases,
  });
  await flush();
  errCases = [normalFix.caseItem, urgentFix.caseItem];
  await assert.doesNotReject(() => uiBlocked.runLivePoll(), "Blocked AudioContext must fail silently");
});

// =============================================================================
// Phase 9 Convergence: T034 (F2), T035 (F3), T036 (F4)
// =============================================================================
test("T034 [F2]: 390px phone syncs open-case class on direct /faqs/:cardId/:locale load and browser Back to /faqs", async () => {
  const fix = makeCaseFixture();
  // 1. Direct deep-link to /faqs/FAQ-PAY-DAY/en on 390px phone must set open-case so editor pane is visible
  const uiDirect = loadSlice1Harness({
    initialPath: "/faqs/FAQ-PAY-DAY/en",
    innerWidth: 390,
    cases: [fix.caseItem],
  });
  await flush();
  assert.equal(uiDirect.elements.get("#dkApp")!.dataset.mode, "faqs");
  assert.equal(
    uiDirect.elements.get("#dkApp")!.classList.contains("open-case"),
    true,
    "Direct /faqs/:cardId/:locale on 390px phone must set open-case class",
  );

  // 2. Starting at /faqs, opening a FAQ card, then pressing browser Back returns to /faqs list with open-case removed
  const uiBack = loadSlice1Harness({
    initialPath: "/faqs",
    innerWidth: 390,
    cases: [fix.caseItem],
  });
  await flush();
  assert.equal(uiBack.elements.get("#dkApp")!.classList.contains("open-case"), false, "/faqs list starts with open-case=false");

  (uiBack.elements.get("#dkList")!.onclick as (e: unknown) => void)({
    target: { closest: (sel: string) => (sel === "[data-faq-open]" ? { dataset: { faqOpen: "FAQ-PAY-DAY::en" } } : null) },
  });
  await flush();
  assert.equal(uiBack.locationObj.pathname, "/faqs/FAQ-PAY-DAY/en");
  assert.equal(uiBack.elements.get("#dkApp")!.classList.contains("open-case"), true);

  uiBack.historyObj.back();
  await flush();
  assert.equal(uiBack.locationObj.pathname, "/faqs");
  assert.equal(
    uiBack.elements.get("#dkApp")!.classList.contains("open-case"),
    false,
    "Browser Back from /faqs/:cardId/:locale to /faqs must remove open-case on phone",
  );
});

test("T035 [F3]: Localized zero-PII urgent count pill appears on /conversations, /faqs, and case view and links to Board (EN & NL)", async () => {
  const normalFix = makeCaseFixture({ state: "claimed", priority: "normal" });
  const urgentFix = makeCaseFixture({
    caseId: "44444444-4444-4444-8444-444444444444",
    state: "open",
    assignee: null,
    priority: "urgent",
    summary: "SECRET_SAFETY_TEXT_99",
  });

  for (const startPath of ["/conversations", "/faqs", `/cases/${normalFix.caseId}`]) {
    const ui = loadSlice1Harness({
      initialPath: startPath,
      cases: [normalFix.caseItem, urgentFix.caseItem],
      detailsById: { [normalFix.caseId]: normalFix.caseDetail },
      conversations: [{ conversation_id: normalFix.convId, channel: "Telegram", automation_state: "human", bot_only: false, case_count: 1, has_failed_reply: false, worker_display_name: "Marek Nowak" }],
    });
    await flush();

    // EN urgent pill visible in nav/alert bar with zero worker text/PII
    const navHtmlEn = `${String(ui.elements.get("#dkSide")!.innerHTML)} ${String(ui.elements.get("#dkToday")!.innerHTML)}`;
    assert.match(navHtmlEn, /data-urgent-alert="1"/, `[${startPath}] Must render urgent count pill`);
    assert.match(navHtmlEn, /1\s+urgent/i, `[${startPath}] EN pill must show urgent count`);
    assert.equal(navHtmlEn.includes("SECRET_SAFETY_TEXT_99"), false, "Urgent pill must never expose worker text");
    assert.equal(navHtmlEn.includes("Marek"), false, "Urgent pill must never expose worker name");

    // NL localization
    ui.langButtons[1]!.onclick?.();
    await flush();
    const navHtmlNl = `${String(ui.elements.get("#dkSide")!.innerHTML)} ${String(ui.elements.get("#dkToday")!.innerHTML)}`;
    assert.match(navHtmlNl, /data-urgent-alert="1"/);
    assert.match(navHtmlNl, /1\s+spoed/i, `[${startPath}] NL pill must localize urgent count`);

    // Clicking the urgent pill navigates to full Board (/)
    ui.clickDoc((sel) => (sel === "[data-urgent-alert]" ? { dataset: { urgentAlert: "1" } } : null));
    await flush();
    assert.equal(ui.elements.get("#dkApp")!.dataset.mode, "board", `[${startPath}] Clicking urgent pill must navigate to Board`);
    assert.equal(ui.locationObj.pathname, "/", `[${startPath}] Clicking urgent pill must navigate to /`);
    assert.equal(ui.elements.get("#dkApp")!.classList.contains("has-case"), false, `[${startPath}] Board must open cleanly with no stale case`);
  }

  // Zero urgent cases -> pill hidden
  const uiNone = loadSlice1Harness({ initialPath: "/faqs", cases: [normalFix.caseItem] });
  await flush();
  const noneHtml = `${String(uiNone.elements.get("#dkSide")!.innerHTML)} ${String(uiNone.elements.get("#dkToday")!.innerHTML)}`;
  assert.doesNotMatch(noneHtml, /data-urgent-alert="1"/, "Urgent pill must not appear when 0 urgent open cases exist");
});

test("T036 [F4]: Opening Controls drawer closes phone hamburger menu state on < 768px", async () => {
  const fix = makeCaseFixture();
  const ui = loadSlice1Harness({
    initialPath: "/",
    innerWidth: 390,
    cases: [fix.caseItem],
  });
  await flush();

  // Open phone hamburger menu
  ui.elements.get("#dkMenuBtn")!.onclick?.();
  await flush();
  assert.equal(ui.elements.get("#dkApp")!.classList.contains("menu-open"), true, "Phone menu opens when #dkMenuBtn clicked");
  assert.equal(ui.elements.get("#dkMenuBtn")!.attrs["aria-expanded"], "true");

  // Open Controls drawer -> phone menu MUST close cleanly behind drawer
  ui.elements.get("#dkControlsBtn")!.onclick?.();
  await flush();
  assert.equal(ui.elements.get("#dkControlsDrawer")!.hidden, false, "Controls drawer opens");
  assert.equal(
    ui.elements.get("#dkApp")!.classList.contains("menu-open"),
    false,
    "Opening Controls drawer must close phone menu-open state",
  );
  assert.equal(ui.elements.get("#dkMenuBtn")!.attrs["aria-expanded"], "false");
});
