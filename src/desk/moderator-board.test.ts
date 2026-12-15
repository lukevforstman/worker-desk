// Probe tests for Step 2 Moderator Board (desk/desk.js).
// Executes the real desk/desk.js bundle in a minimal DOM sandbox and asserts:
//   (a) each live case lands in exactly the right column (Resolved > Waiting > Mine > Unassigned) and in no other
//   (b) empty columns are hidden (never shown as 0)
//   (c) an unassigned card shows a Claim button, one click claims + opens + unlocks reply, and zero raw IDs appear on cards
//   (d) details (worker profile, triage, tasks, outcome, history) start collapsed behind one "Details" section
//   (e) with window closed and zero approved templates, no template box renders and the plain-words line shows
//   (f) with one approved template, the template box renders with an enabled send button (unapproved hidden)
//   (g) sidebar shows only Board / FAQs (no 11 Triage views, no 6 queues, no Task Desk, no duplicated top-bar counts),
//       opening FAQs replaces the board completely, Back returns to the board, and plain words EN + NL contain no raw jargon.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

interface StubElement {
  id?: string;
  innerHTML: string;
  textContent: string;
  value: string;
  placeholder: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  hidden: boolean;
  disabled: boolean;
  open?: boolean;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  classes: Set<string>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => void;
  };
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  focus: () => void;
  setSelectionRange: (start: number, end: number) => void;
  onclick?: (e?: unknown) => void;
  onchange?: (e?: unknown) => void;
  oninput?: (e?: unknown) => void;
  onsubmit?: (e?: unknown) => void;
  onkeydown?: (e?: unknown) => void;
  ontoggle?: (e?: unknown) => void;
}

function makeEl(id?: string, dataset: Record<string, string> = {}, onFocus?: (el: StubElement) => void): StubElement {
  const attrs: Record<string, string> = {};
  const classes = new Set<string>();
  const el: StubElement = {
    id,
    innerHTML: "",
    textContent: "",
    value: "",
    placeholder: "",
    selectionStart: null,
    selectionEnd: null,
    hidden: false,
    disabled: false,
    dataset,
    attrs,
    classes,
    classList: {
      add(...cls: string[]) {
        for (const c of cls) classes.add(c);
      },
      remove(...cls: string[]) {
        for (const c of cls) classes.delete(c);
      },
      toggle(cls: string, force?: boolean) {
        if (force === true) classes.add(cls);
        else if (force === false) classes.delete(cls);
        else if (classes.has(cls)) classes.delete(cls);
        else classes.add(cls);
      },
    },
    setAttribute(k, v) {
      attrs[k] = v;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    focus() {
      onFocus?.(el);
    },
    setSelectionRange(start, end) {
      el.selectionStart = start;
      el.selectionEnd = end;
    },
  };
  return el;
}

interface CaseSpec {
  case_id: string;
  conversation_id: string;
  channel: "Telegram" | "WhatsApp";
  worker_ref: string;
  display_name: string;
  sup_id?: string;
  state: "open" | "claimed" | "waiting" | "resolved";
  assignee: string | null;
  waiting_on?: "none" | "worker" | "internal";
  priority?: "urgent" | "high" | "normal" | "low";
  due_at?: string | null;
  summary: string;
  preview?: string;
  version?: number;
  window_status?: "open" | "closing_soon" | "closed";
  within_24h_window?: boolean;
  templates?: Array<{
    template_id: string;
    template_name: string;
    language: string;
    approved: boolean;
    body_preview: string;
  }>;
}

function buildCaseData(spec: CaseSpec) {
  const nowIso = "2026-12-15T00:30:00.000Z";
  const waitingOn = spec.waiting_on ?? "none";
  const windowStatus = spec.window_status ?? "open";
  const within24h = spec.within_24h_window ?? windowStatus !== "closed";
  const version = spec.version ?? 1;
  const priority = spec.priority ?? "normal";
  const supId = spec.sup_id ?? "SUP-01";

  const listItem = {
    case_id: spec.case_id,
    conversation_id: spec.conversation_id,
    channel: spec.channel,
    worker_ref: spec.worker_ref,
    sup_id: supId,
    queue: "intake",
    visibility: "standard",
    severity: "normal",
    state: spec.state,
    assignee: spec.assignee,
    version,
    priority,
    category: "intake",
    due_at: spec.due_at ?? null,
    next_action_text: null,
    next_action_type: "reply",
    waiting_on: waitingOn,
    summary: spec.summary,
    preview: spec.preview ?? spec.summary,
    language: "en",
    tags: [],
    open_tasks_count: 0,
    window_status: windowStatus,
    window_remaining_minutes: windowStatus === "closed" ? 0 : 900,
    worker_profile: {
      worker_ref: spec.worker_ref,
      display_name: spec.display_name,
      language: "en",
      masked_phone: "+31 6 **** 0001",
      site_code: "SITE-01",
      pickup_code: null,
      housing_code: null,
      opt_in_status: "opted_in",
    },
  };

  const detail = {
    case: {
      case_id: spec.case_id,
      conversation_id: spec.conversation_id,
      channel: spec.channel,
      worker_ref: spec.worker_ref,
      sup_id: supId,
      queue: "intake",
      visibility: "standard",
      severity: "normal",
      state: spec.state,
      assignee: spec.assignee,
      version,
      next_update_due: null,
      reopen_count: 0,
      outcome: spec.state === "resolved" ? { code: "answered", confirmed_by: "staff-joost" } : null,
      history: [{ at: nowIso, actor: "staff-joost", from: "open", to: spec.state }],
    },
    conversation: {
      conversation_id: spec.conversation_id,
      channel: spec.channel,
      automation_state: spec.state === "open" ? "auto" : "human",
      automation_version: 2,
      first_contact_disclosed_at: nowIso,
      last_inbound_at: nowIso,
      within_24h_window: within24h,
      window_closes_at: null,
      window_status: windowStatus,
      window_remaining_minutes: windowStatus === "closed" ? 0 : 900,
    },
    triage: {
      priority,
      category: "intake",
      due_at: spec.due_at ?? null,
      next_action_text: "",
      next_action_type: "reply",
      waiting_on: waitingOn,
      summary: spec.summary,
      language: "en",
      tags: [],
      intake_form: {},
    },
    worker_profile: listItem.worker_profile,
    case_events: [],
    tasks: [],
    suggested_assignee: null,
    staff_directory: [
      {
        actor: "staff-joost",
        display_name: "Joost",
        allowed_queues: ["intake", "operations", "payroll", "safety"],
        on_duty: true,
        languages: ["en", "nl"],
        open_load: 1,
        due_today_load: 0,
      },
    ],
    controlled_tags: [],
    templates: spec.templates ?? [],
    active_viewers: [],
    timeline: [
      {
        kind: "worker",
        actor: spec.worker_ref,
        at: nowIso,
        body: spec.summary,
      },
    ],
  };

  return { listItem, detail };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

async function mountBoard(specs: CaseSpec[]) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const mutableSpecs = specs.map((s) => ({ ...s }));
  const apiCalls: Array<{ url: string; method: string; body: unknown }> = [];

  const elements = new Map<string, StubElement>();
  let activeElement: StubElement | null = null;
  const onFocus = (el: StubElement) => {
    activeElement = el;
  };
  const getOrCreate = (selector: string): StubElement => {
    const existing = elements.get(selector);
    if (existing) return existing;
    const el = makeEl(selector.startsWith("#") ? selector.slice(1) : undefined, {}, onFocus);
    elements.set(selector, el);
    return el;
  };

  // Mirror real browser behavior on #dkList: rewriting #dkList.innerHTML destroys any prior #dkSearch
  // element (dropping document.activeElement if it had focus) and mints a fresh #dkSearch node.
  const dkList = getOrCreate("#dkList");
  let listHtmlVal = "";
  Object.defineProperty(dkList, "innerHTML", {
    get() {
      return listHtmlVal;
    },
    set(v: string) {
      listHtmlVal = String(v);
      const prevSearch = elements.get("#dkSearch");
      if (prevSearch && activeElement === prevSearch) {
        activeElement = null;
      }
      elements.delete("#dkSearch");
      elements.delete("#dkBoardWrap");
      if (listHtmlVal.includes('id="dkSearch"')) {
        const fresh = makeEl("dkSearch", {}, onFocus);
        const valMatch = listHtmlVal.match(/id="dkSearch"[^>]*value="([^"]*)"/);
        if (valMatch) fresh.value = valMatch[1]!;
        elements.set("#dkSearch", fresh);
      }
    },
  });

  const langBtnEn = makeEl(undefined, { lang: "en" }, onFocus);
  const langBtnNl = makeEl(undefined, { lang: "nl" }, onFocus);
  const langButtons = [langBtnEn, langBtnNl];

  const documentStub = {
    documentElement: { lang: "en", dataset: {} as Record<string, string> },
    get activeElement() {
      return activeElement;
    },
    querySelector: (sel: string) => {
      if (sel === "#dkReconBtn" || sel === "#dkBoardWrap") return null;
      return getOrCreate(sel);
    },
    querySelectorAll: (sel: string) => {
      if (sel === "[data-lang]") return langButtons;
      return [];
    },
    addEventListener: () => {},
  };

  const fetchStub = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const parsedBody = init?.body ? JSON.parse(init.body) : undefined;
    apiCalls.push({ url, method, body: parsedBody });

    let payload: unknown = {};
    if (url === "/api/auth/me") {
      payload = {
        staff: {
          actor: "staff-joost",
          displayName: "Joost",
          roleEn: "Coordinator",
          roleNl: "Coördinator",
          allowedQueues: ["intake", "operations", "payroll", "safety"],
          canManageKillSwitch: true,
        },
      };
    } else if (url === "/api/cases") {
      const built = mutableSpecs.map(buildCaseData);
      payload = {
        staff: {
          actor: "staff-joost",
          displayName: "Joost",
          roleEn: "Coordinator",
          roleNl: "Coördinator",
          allowedQueues: ["intake", "operations", "payroll", "safety"],
          canManageKillSwitch: true,
        },
        automation_control: { automation_enabled: true, version: 1 },
        triage_counts: { unassigned: 1, mine_due_today: 0, waiting: 0, overdue: 0, window_closing_4h: 0 },
        counts: { open: 1, waiting: 0, unknown_outbox: 0 },
        cases: built.map((b) => b.listItem),
        unknown_replies: [],
      };
    } else if (url.startsWith("/api/cases/") && url.endsWith("/claim") && method === "POST") {
      const id = decodeURIComponent(url.slice("/api/cases/".length, -"/claim".length));
      const target = mutableSpecs.find((s) => s.case_id === id);
      if (target) {
        target.state = "claimed";
        target.assignee = "staff-joost";
        target.version = (target.version ?? 1) + 1;
      }
      payload = { ok: true };
    } else if (url.startsWith("/api/cases/") && method === "GET") {
      const id = decodeURIComponent(url.slice("/api/cases/".length));
      const target = mutableSpecs.find((s) => s.case_id === id);
      payload = target ? buildCaseData(target).detail : null;
    } else if (url === "/api/faqs") {
      payload = { cards: [], conflicts: [], servable_count: 0, total_count: 0 };
    }

    return {
      ok: true,
      status: 200,
      async json() {
        return payload;
      },
    };
  };

  const sandbox = {
    window: {
      matchMedia: () => ({ matches: false }),
      location: { pathname: "/", hash: "" },
    },
    document: documentStub,
    fetch: fetchStub,
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    console,
    crypto: globalThis.crypto,
    URLSearchParams,
    Date,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Error,
    encodeURIComponent,
  };

  vm.runInNewContext(deskJs, sandbox, { filename: "desk/desk.js" });
  await flushMicrotasks();

  return {
    apiCalls,
    getSideHtml: () => getOrCreate("#dkSide").innerHTML,
    getTodayBar: () => getOrCreate("#dkToday"),
    getListHtml: () => getOrCreate("#dkList").innerHTML,
    getCaseHtml: () => getOrCreate("#dkCase").innerHTML,
    getAppDataset: () => getOrCreate("#dkApp").dataset,
    getActiveElement: () => activeElement,
    getSearchInput: () => elements.get("#dkSearch") ?? null,
    setLang: (lang: "en" | "nl") => {
      (lang === "nl" ? langBtnNl : langBtnEn).onclick?.();
    },
    setSearch: (q: string) => {
      const s = getOrCreate("#dkSearch");
      s.value = q;
      s.selectionStart = q.length;
      s.selectionEnd = q.length;
      s.oninput?.({ target: s });
    },
    typeSearchChar: (ch: string) => {
      const s = elements.get("#dkSearch");
      assert.ok(s, "Expected #dkSearch input to exist");
      if (activeElement !== s) s.focus();
      s.value = (s.value || "") + ch;
      s.selectionStart = s.value.length;
      s.selectionEnd = s.value.length;
      s.oninput?.({ target: s });
    },
    clickCardClaim: async (caseId: string, version: number) => {
      getOrCreate("#dkList").onclick?.({
        stopPropagation() {},
        target: {
          closest: (sel: string) =>
            sel === "[data-card-claim]" ? { dataset: { cardClaim: caseId, version: String(version) } } : null,
        },
      });
      await flushMicrotasks();
    },
    clickMode: async (mode: "board" | "faqs") => {
      getOrCreate("#dkSide").onclick?.({
        target: {
          closest: (sel: string) => (sel === "[data-mode]" ? { dataset: { mode } } : null),
        },
      });
      await flushMicrotasks();
    },
    clickBackToBoard: () => {
      getOrCreate("#dkList").onclick?.({
        target: {
          closest: (sel: string) => (sel === '[data-act="back-to-board"]' ? { dataset: { act: "back-to-board" } } : null),
        },
      });
    },
  };
}

function extractColumns(listHtml: string): Record<string, { count: number; cardIds: string[]; html: string }> {
  const result: Record<string, { count: number; cardIds: string[]; html: string }> = {};
  const colRe = /<section class="dk-col" data-col="([^"]+)"[\s\S]*?<\/section>/g;
  for (const m of listHtml.matchAll(colRe)) {
    const col = m[1]!;
    const block = m[0]!;
    const cntMatch = block.match(/data-col-count="[^"]+">(\d+)</);
    const ids = [...block.matchAll(/class="dk-board-card" data-id="([^"]+)"/g)].map((x) => x[1]!);
    result[col] = {
      count: cntMatch ? Number(cntMatch[1]) : -1,
      cardIds: ids,
      html: block,
    };
  }
  return result;
}

function visibleText(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

test("Probe (a) & (b): each live case lands in exactly one column (Resolved > Waiting > Mine > Unassigned) and empty columns are hidden", async () => {
  const mounted = await mountBoard([
    // Precedence: resolved wins over waiting + mine
    {
      case_id: "11111111-1111-4111-8111-111111111111",
      conversation_id: "conv_tg_resolved",
      channel: "Telegram",
      worker_ref: "worker:tg_res01",
      display_name: "Anna Resolved",
      state: "resolved",
      assignee: "staff-joost",
      waiting_on: "worker",
      summary: "Already handled payslip question",
    },
    // Precedence: waiting_on != none wins over mine
    {
      case_id: "22222222-2222-4222-8222-222222222222",
      conversation_id: "conv_wa_wait_on",
      channel: "WhatsApp",
      worker_ref: "worker:waha_wait01",
      display_name: "Bram Waiting",
      state: "claimed",
      assignee: "staff-joost",
      waiting_on: "worker",
      summary: "Waiting for worker confirmation",
    },
    // Mine: claimed by signed-in staff, waiting_on === none
    {
      case_id: "33333333-3333-4333-8333-333333333333",
      conversation_id: "conv_tg_mine",
      channel: "Telegram",
      worker_ref: "worker:tg_mine01",
      display_name: "Clara Mine",
      state: "claimed",
      assignee: "staff-joost",
      waiting_on: "none",
      summary: "Checking shift start time",
    },
    // Unassigned: state open with no assignee
    {
      case_id: "44444444-4444-4444-8444-444444444444",
      conversation_id: "conv_tg_unassigned",
      channel: "Telegram",
      worker_ref: "worker:tg_un01",
      display_name: "Daan Unassigned",
      state: "open",
      assignee: null,
      waiting_on: "none",
      summary: "Missed bus pickup this morning",
      due_at: "2026-12-16T08:00:00.000Z",
    },
  ]);

  const cols = extractColumns(mounted.getListHtml());
  assert.deepEqual(Object.keys(cols), ["unassigned", "mine", "waiting", "resolved"]);
  assert.deepEqual(cols.unassigned?.cardIds, ["44444444-4444-4444-8444-444444444444"]);
  assert.deepEqual(cols.mine?.cardIds, ["33333333-3333-4333-8333-333333333333"]);
  assert.deepEqual(cols.waiting?.cardIds, ["22222222-2222-4222-8222-222222222222"]);
  assert.deepEqual(cols.resolved?.cardIds, ["11111111-1111-4111-8111-111111111111"]);
  assert.equal(cols.unassigned?.count, 1);
  assert.equal(cols.mine?.count, 1);
  assert.equal(cols.waiting?.count, 1);
  assert.equal(cols.resolved?.count, 1);

  // Every case appears in exactly one column (no duplicates)
  const allRenderedIds = Object.values(cols).flatMap((c) => c.cardIds);
  assert.equal(allRenderedIds.length, 4);
  assert.equal(new Set(allRenderedIds).size, 4);

  // Probe (b): empty columns are HIDDEN (never shown as 0)
  const onlyUnassigned = await mountBoard([
    {
      case_id: "55555555-5555-4555-8555-555555555555",
      conversation_id: "conv_tg_only",
      channel: "Telegram",
      worker_ref: "worker:tg_only01",
      display_name: "Eva Only",
      state: "open",
      assignee: null,
      waiting_on: "none",
      summary: "Where is my schedule?",
    },
  ]);
  const colsOnly = extractColumns(onlyUnassigned.getListHtml());
  assert.deepEqual(Object.keys(colsOnly), ["unassigned"]);
  assert.equal(onlyUnassigned.getListHtml().includes('data-col="mine"'), false);
  assert.equal(onlyUnassigned.getListHtml().includes('data-col="waiting"'), false);
  assert.equal(onlyUnassigned.getListHtml().includes('data-col="resolved"'), false);

  // Search filters across all columns and hides columns that become empty
  mounted.setSearch("Clara");
  const searchedCols = extractColumns(mounted.getListHtml());
  assert.deepEqual(Object.keys(searchedCols), ["mine"]);
  assert.deepEqual(searchedCols.mine?.cardIds, ["33333333-3333-4333-8333-333333333333"]);
});

test("Probe (c) & (d): unassigned card shows Claim button, zero raw IDs on card, one-click Claim unlocks reply, and Details starts collapsed", async () => {
  const uuid = "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab";
  const mounted = await mountBoard([
    {
      case_id: uuid,
      conversation_id: "conv_tg_probe_claim",
      channel: "Telegram",
      worker_ref: "worker:tg_54c8716e96f7",
      display_name: "Worker worker", // mimics defaultWorkerProfile fallback for worker:tg_...
      sup_id: "SUP-04",
      state: "open",
      assignee: null,
      waiting_on: "none",
      priority: "urgent",
      version: 1,
      summary: "Need help with pickup point",
      due_at: "2026-12-16T07:00:00.000Z",
    },
  ]);

  const listHtml = mounted.getListHtml();
  const cols = extractColumns(listHtml);
  const cardHtml = cols.unassigned!.html;
  const cardVisible = visibleText(cardHtml);

  // Claim button present on unassigned card
  assert.equal(cardHtml.includes(`data-card-claim="${uuid}"`), true);
  assert.equal(cardVisible.includes("Claim"), true);
  assert.equal(cardVisible.includes("Telegram"), true);
  assert.equal(cardVisible.includes("No 24h limit"), true);
  assert.equal(cardVisible.includes("Urgent"), true);
  assert.equal(cardVisible.includes("Need help with pickup point"), true);

  // ZERO raw IDs on card visible text: no UUID, no worker:tg_ / worker:waha_, no SUP code, no version v0/v1
  assert.equal(cardVisible.includes(uuid), false, "Card must not show UUID");
  assert.equal(/worker:(?:tg|waha)_/i.test(cardVisible), false, "Card must not show raw worker: ref");
  assert.equal(cardVisible.includes("Worker worker"), false, "Card must replace raw default fallback with plain Worker");
  assert.equal(/\bSUP-\d+\b/.test(cardVisible), false, "Card must not show SUP code");
  assert.equal(/\bv[0-9]+\b/.test(cardVisible), false, "Card must not show version v0/v1");

  // Probe (d): Details section starts COLLAPSED (no open attribute on <details id="dkDetails">)
  const initialCaseHtml = mounted.getCaseHtml();
  assert.equal(/<details[^>]*id="dkDetails"[^>]*>/.test(initialCaseHtml), true, "Details section must render");
  assert.equal(/<details[^>]*id="dkDetails"[^>]*\bopen\b/.test(initialCaseHtml), false, "Details section must start collapsed");

  // Unclaimed case has disabled reply textarea before claiming
  assert.equal(/<textarea[^>]*id="dkDraft"[^>]*\bdisabled\b/.test(initialCaseHtml), true, "Reply must stay locked before claim");

  // One-click Claim on the card calls exact claim API, moves card to Mine, opens it, and unlocks reply immediately
  await mounted.clickCardClaim(uuid, 1);
  const claimCall = mounted.apiCalls.find((c) => c.url === `/api/cases/${uuid}/claim` && c.method === "POST");
  assert.ok(claimCall, "One-click Claim must call POST /api/cases/:id/claim");
  assert.deepEqual(claimCall.body, { expected_version: 1 });

  const afterCols = extractColumns(mounted.getListHtml());
  assert.deepEqual(Object.keys(afterCols), ["mine"]);
  assert.equal(afterCols.mine?.html.includes("data-card-claim="), false, "Claimed card must not show Claim button");

  const afterCaseHtml = mounted.getCaseHtml();
  assert.equal(/<textarea[^>]*id="dkDraft"[^>]*\bdisabled\b/.test(afterCaseHtml), false, "Reply must unlock immediately after claiming");
  assert.equal(/<details[^>]*id="dkDetails"[^>]*\bopen\b/.test(afterCaseHtml), false, "Details remains collapsed after opening claimed case");

  // Plain words check on moderator screen: no HUMAN/AUTO versions, no retry_of, no SUP codes, no worker: refs
  const caseVisible = visibleText(afterCaseHtml);
  assert.equal(/\b(?:HUMAN|AUTO)\s+v\d+\b/.test(caseVisible), false);
  assert.equal(caseVisible.includes("retry_of"), false);
  assert.equal(/\bSUP-\d+\b/.test(caseVisible), false);
  assert.equal(/worker:(?:tg|waha)_/i.test(caseVisible), false);
});

test("Probe (e) & (f): closed WhatsApp window hides template box when 0 approved templates (plain-words line shown) and shows box with enabled send button when 1 approved template exists", async () => {
  // (e) Closed window + 4 UNAPPROVED templates (exact staging state) -> NO dk-tpl-box, plain-words line shown in EN & NL
  const noApproved = await mountBoard([
    {
      case_id: "66666666-6666-4666-8666-666666666666",
      conversation_id: "conv_wa_closed_unapproved",
      channel: "WhatsApp",
      worker_ref: "worker:waha_01",
      display_name: "Marek Kowalski",
      state: "claimed",
      assignee: "staff-joost",
      waiting_on: "none",
      summary: "Payslip follow-up",
      window_status: "closed",
      within_24h_window: false,
      templates: [
        { template_id: "t1", template_name: "tpl_1", language: "en", approved: false, body_preview: "Draft 1" },
        { template_id: "t2", template_name: "tpl_2", language: "nl", approved: false, body_preview: "Draft 2" },
      ],
    },
  ]);

  const enClosed = noApproved.getCaseHtml();
  assert.equal(enClosed.includes('class="dk-tpl-box"'), false, "Template box must be hidden when zero approved templates exist");
  assert.equal(enClosed.includes("data-tpl-send="), false, "No disabled template buttons when zero approved templates exist");
  assert.equal(enClosed.includes('id="dkDraft"'), false, "Free-text reply must stay hidden when window is closed");
  assert.equal(
    enClosed.includes("Window closed. Ask the moderator to approve a template, or send an internal note."),
    true,
    "Plain-words closed-window notice must render in EN",
  );

  noApproved.setLang("nl");
  const nlClosed = noApproved.getCaseHtml();
  assert.equal(nlClosed.includes('class="dk-tpl-box"'), false);
  assert.equal(
    nlClosed.includes("Venster gesloten. Vraag de moderator een sjabloon goed te keuren, of plaats een interne notitie."),
    true,
    "Plain-words closed-window notice must render in NL",
  );

  // (f) Closed window + 1 approved + 1 unapproved template -> dk-tpl-box renders ONLY approved template with enabled send button
  const oneApproved = await mountBoard([
    {
      case_id: "77777777-7777-4777-8777-777777777777",
      conversation_id: "conv_wa_closed_approved",
      channel: "WhatsApp",
      worker_ref: "worker:waha_02",
      display_name: "Marek Kowalski",
      state: "claimed",
      assignee: "staff-joost",
      waiting_on: "none",
      summary: "Payslip follow-up",
      window_status: "closed",
      within_24h_window: false,
      templates: [
        { template_id: "t-unapp", template_name: "draft_only", language: "en", approved: false, body_preview: "Must stay hidden" },
        { template_id: "t-app", template_name: "approved_followup", language: "en", approved: true, body_preview: "Your payslip update is ready." },
      ],
    },
  ]);

  const approvedHtml = oneApproved.getCaseHtml();
  assert.equal(approvedHtml.includes('class="dk-tpl-box"'), true, "Template box must render when >=1 approved template exists");
  assert.equal(approvedHtml.includes("approved_followup"), true);
  assert.equal(approvedHtml.includes("draft_only"), false, "Unapproved templates must not clutter the box");
  const sendBtnMatch = approvedHtml.match(/<button[^>]*data-tpl-send="t-app"[^>]*>/);
  assert.ok(sendBtnMatch, "Expected send button for approved template");
  assert.equal(/\bdisabled\b/.test(sendBtnMatch[0]!), false, "Approved template send button must be enabled for claimed owner");
});

test("Sidebar simplification & one-mode-at-a-time: Board/FAQs only, no Triage views/queues/Task Desk/top-bar counts, Back returns to board", async () => {
  const mounted = await mountBoard([
    {
      case_id: "88888888-8888-4888-8888-888888888888",
      conversation_id: "conv_tg_mode",
      channel: "Telegram",
      worker_ref: "worker:tg_mode01",
      display_name: "Klara Mode",
      state: "open",
      assignee: null,
      waiting_on: "none",
      summary: "Question about housing",
    },
  ]);

  const sideHtml = mounted.getSideHtml();
  assert.equal(sideHtml.includes('data-mode="board"'), true);
  assert.equal(sideHtml.includes('data-mode="faqs"'), true);
  assert.equal(sideHtml.includes("data-view="), false, "11 Triage views must be removed from sidebar");
  assert.equal(sideHtml.includes("data-queue="), false, "6 queues must be removed from sidebar");
  assert.equal(sideHtml.includes("task_desk"), false, "Task Desk must be removed");
  assert.equal(mounted.getTodayBar().hidden, true, "Duplicated top-bar counts must be removed");
  assert.equal(mounted.getAppDataset().mode, "board");

  // Open FAQs: replaces board entirely, Back returns to board
  await mounted.clickMode("faqs");
  assert.equal(mounted.getAppDataset().mode, "faqs");
  assert.equal(mounted.getListHtml().includes('id="dkBoard"'), false, "Opening FAQs must replace the board completely");
  assert.equal(mounted.getListHtml().includes('data-act="back-to-board"'), true, "FAQs view must include Back to board control");

  mounted.clickBackToBoard();
  assert.equal(mounted.getAppDataset().mode, "board");
  assert.equal(mounted.getListHtml().includes('id="dkBoard"'), true, "Back must return to the board");
});

test("Codex Blocker 1 probe: 6 cases incl. peer-claimed render all 6 cards, peer sits in 'Claimed by others' (EN/NL) and is searchable", async () => {
  const mounted = await mountBoard([
    {
      case_id: "c1000000-0000-4000-8000-000000000001",
      conversation_id: "conv_tg_b1_1",
      channel: "Telegram",
      worker_ref: "worker:tg_b1_1",
      display_name: "Open One",
      state: "open",
      assignee: null,
      summary: "Unassigned shift question",
    },
    {
      case_id: "c1000000-0000-4000-8000-000000000002",
      conversation_id: "conv_tg_b1_2",
      channel: "Telegram",
      worker_ref: "worker:tg_b1_2",
      display_name: "Mine One",
      state: "claimed",
      assignee: "staff-joost",
      summary: "Joost claimed payslip question",
    },
    {
      case_id: "c1000000-0000-4000-8000-000000000003",
      conversation_id: "conv_wa_b1_3",
      channel: "WhatsApp",
      worker_ref: "worker:waha_b1_3",
      display_name: "Peer Worker",
      state: "claimed",
      assignee: "staff-dorine",
      summary: "Unique peer housing heating issue",
    },
    {
      case_id: "c1000000-0000-4000-8000-000000000004",
      conversation_id: "conv_tg_b1_4",
      channel: "Telegram",
      worker_ref: "worker:tg_b1_4",
      display_name: "Waiting One",
      state: "waiting",
      assignee: "staff-dorine",
      waiting_on: "worker",
      summary: "Waiting for photo of meter",
    },
    {
      case_id: "c1000000-0000-4000-8000-000000000005",
      conversation_id: "conv_tg_b1_5",
      channel: "Telegram",
      worker_ref: "worker:tg_b1_5",
      display_name: "Resolved One",
      state: "resolved",
      assignee: "staff-dorine",
      summary: "Finished contract question",
    },
    {
      // Unexpected edge state (open with non-null assignee): must fail-visible in unassigned, never disappear
      case_id: "c1000000-0000-4000-8000-000000000006",
      conversation_id: "conv_tg_b1_6",
      channel: "Telegram",
      worker_ref: "worker:tg_b1_6",
      display_name: "Unexpected Edge",
      state: "open",
      assignee: "staff-dorine",
      summary: "Edge state fail-visible check",
    },
  ]);

  const cols = extractColumns(mounted.getListHtml());
  assert.deepEqual(Object.keys(cols), ["unassigned", "mine", "claimed_by_others", "waiting", "resolved"]);
  const allIds = Object.values(cols).flatMap((c) => c.cardIds);
  assert.equal(allIds.length, 6, "All 6 cases must render on the board");
  assert.equal(new Set(allIds).size, 6);
  assert.deepEqual(cols.claimed_by_others?.cardIds, ["c1000000-0000-4000-8000-000000000003"]);
  assert.equal(cols.claimed_by_others?.count, 1);
  assert.equal(visibleText(cols.claimed_by_others!.html).includes("Claimed by others"), true);
  assert.equal(cols.claimed_by_others!.html.includes("data-card-claim="), false, "Peer-claimed card must not show Claim button");

  // NL column label
  mounted.setLang("nl");
  const nlCols = extractColumns(mounted.getListHtml());
  assert.equal(visibleText(nlCols.claimed_by_others!.html).includes("Opgepakt door anderen"), true);

  // Search by peer case summary finds it in claimed_by_others
  mounted.setSearch("peer housing heating");
  const searched = extractColumns(mounted.getListHtml());
  assert.deepEqual(Object.keys(searched), ["claimed_by_others"]);
  assert.deepEqual(searched.claimed_by_others?.cardIds, ["c1000000-0000-4000-8000-000000000003"]);
});

test("Codex Blocker 2 probe: card preview strips UUID, worker:tg_/waha_ ref, SUP-xx, and v0/v1 in EN & NL while search still finds ordinary words", async () => {
  const dirtyUuid = "deadbeef-1234-4567-89ab-cdef01234567";
  const mounted = await mountBoard([
    {
      case_id: "d1000000-0000-4000-8000-000000000001",
      conversation_id: "conv_tg_b2_1",
      channel: "Telegram",
      worker_ref: "worker:tg_54c8716e",
      display_name: "Lukas Nowak",
      state: "open",
      assignee: null,
      summary: `Ref ${dirtyUuid} worker:tg_54c8716e SUP-02 v1 missing overtime hours`,
    },
    {
      // Summary has ONLY technical IDs -> falls back to sanitized preview
      case_id: "d1000000-0000-4000-8000-000000000002",
      conversation_id: "conv_wa_b2_2",
      channel: "WhatsApp",
      worker_ref: "worker:waha_998877",
      display_name: "Piotr Zielinski",
      state: "claimed",
      assignee: "staff-joost",
      summary: `${dirtyUuid} worker:waha_998877 SUP-04 v0`,
      preview: "Clean fallback preview text",
    },
    {
      // Both summary and preview have ONLY technical IDs -> renders NO preview line at all
      case_id: "d1000000-0000-4000-8000-000000000003",
      conversation_id: "conv_tg_b2_3",
      channel: "Telegram",
      worker_ref: "worker:tg_empty01",
      display_name: "Elena Popescu",
      state: "resolved",
      assignee: "staff-joost",
      summary: `${dirtyUuid} worker:tg_empty01 SUP-05 v2`,
      preview: `${dirtyUuid} SUP-05 v2`,
    },
  ]);

  const assertClean = (lang: "en" | "nl") => {
    mounted.setLang(lang);
    const cols = extractColumns(mounted.getListHtml());

    const c1Text = visibleText(cols.unassigned!.html);
    assert.equal(c1Text.includes(dirtyUuid), false, `UUID must not appear in ${lang}`);
    assert.equal(c1Text.includes("worker:tg_54c8716e"), false, `worker:tg_ ref must not appear in ${lang}`);
    assert.equal(c1Text.includes("SUP-02"), false, `SUP-02 must not appear in ${lang}`);
    assert.equal(/\bv1\b/.test(c1Text), false, `v1 must not appear in ${lang}`);
    assert.equal(c1Text.includes("missing overtime hours"), true, `Ordinary words must remain visible in ${lang}`);

    const c2Text = visibleText(cols.mine!.html);
    assert.equal(c2Text.includes("Clean fallback preview text"), true, `Should fall back to sanitized preview in ${lang}`);
    assert.equal(c2Text.includes("worker:waha_998877"), false);
    assert.equal(c2Text.includes("SUP-04"), false);
    assert.equal(/\bv0\b/.test(c2Text), false);

    assert.equal(cols.resolved!.html.includes('class="dk-prev"'), false, `Empty sanitized preview must omit preview line in ${lang}`);
  };

  assertClean("en");
  assertClean("nl");

  // Search must still find case 1 by its ordinary words
  mounted.setSearch("overtime hours");
  const found = extractColumns(mounted.getListHtml());
  assert.deepEqual(Object.keys(found), ["unassigned"]);
  assert.deepEqual(found.unassigned?.cardIds, ["d1000000-0000-4000-8000-000000000001"]);
});

test("Codex Blocker 3 probe: typing 'am' one character at a time preserves full text, focus, and caret in #dkSearch", async () => {
  const mounted = await mountBoard([
    {
      case_id: "e1000000-0000-4000-8000-000000000001",
      conversation_id: "conv_tg_b3_1",
      channel: "Telegram",
      worker_ref: "worker:tg_am01",
      display_name: "Amir Hassan",
      state: "open",
      assignee: null,
      summary: "Question about Amsterdam pickup",
    },
    {
      case_id: "e1000000-0000-4000-8000-000000000002",
      conversation_id: "conv_wa_b3_2",
      channel: "WhatsApp",
      worker_ref: "worker:waha_ot02",
      display_name: "Tomek Kowal",
      state: "open",
      assignee: null,
      summary: "Utrecht housing key",
    },
  ]);

  const initialSearch = mounted.getSearchInput();
  assert.ok(initialSearch);
  initialSearch.focus();
  assert.equal(mounted.getActiveElement(), initialSearch);

  // Keystroke 1: "a"
  mounted.typeSearchChar("a");
  const afterA = mounted.getSearchInput();
  assert.ok(afterA);
  assert.equal(afterA.value, "a", "Search input must hold 'a' after first keystroke");
  assert.equal(mounted.getActiveElement(), afterA, "Focus must remain on #dkSearch after first keystroke");
  assert.equal(afterA.selectionStart, 1);

  // Keystroke 2: "m" -> "am"
  mounted.typeSearchChar("m");
  const afterAm = mounted.getSearchInput();
  assert.ok(afterAm);
  assert.equal(afterAm.value, "am", "Search input must hold 'am' after second keystroke");
  assert.equal(mounted.getActiveElement(), afterAm, "Focus must remain on #dkSearch after second keystroke");
  assert.equal(afterAm.selectionStart, 2);

  // Board filtered down to matching card
  const cols = extractColumns(mounted.getListHtml());
  assert.deepEqual(cols.unassigned?.cardIds, ["e1000000-0000-4000-8000-000000000001"]);
});
