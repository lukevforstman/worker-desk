// Probe tests for Step 2 Moderator Board (desk/desk.js).
// Executes the real desk/desk.js bundle in a minimal DOM sandbox and asserts:
//   (a) each live case lands in exactly the right column (Resolved > Waiting > Mine > Unassigned) and in no other
//   (b) empty columns are hidden (never shown as 0)
//   (c) an unassigned card shows a "Take case" button, one click claims + opens + unlocks reply, and zero raw IDs appear on cards
//   (d) no case opens by itself; an open case shows details (worker, case, to-do, history) in their own pane, never a capped <details>
//   (e) with window closed and zero approved templates, no template box renders and the plain-words line shows
//   (f) with one approved template, the template box renders with an enabled send button (unapproved hidden)
//   (g) sidebar shows only Board / FAQs (no 11 Triage views, no 6 queues, no Task Desk, no duplicated top-bar counts),
//       opening FAQs replaces the board completely, Back returns to the board, and plain words EN + NL contain no raw jargon.
//   (h) composer safety: reply and internal note keep separate drafts per case, and a BSN/IBAN look-alike blocks sending.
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
  masked_phone?: string;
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
      masked_phone: spec.masked_phone ?? "+31 6 **** 0001",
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

interface FaqCardSpec {
  card_id: string;
  intent: string;
  locale: string;
  status: "approved" | "draft" | "retired";
  text: string;
  fallback_queue: string;
  synthetic: boolean;
  version?: number;
}

async function mountBoard(specs: CaseSpec[], opts: { faqCards?: FaqCardSpec[] } = {}) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const mutableSpecs = specs.map((s) => ({ ...s }));
  const faqCards = (opts.faqCards ?? []).map((c) => ({
    environment: "local", sup_id: "SUP-01", aliases: [], policy_owner: "SYNTH-OWNER-PAYROLL", approved_by: "SYNTH-OWNER-PAYROLL",
    source_ref: "synthetic", effective_from: "2026-01-01", review_by: "2099-12-31", is_current: true, updated_by: "seed", conflict: false,
    conflicting_card_ids: [], history_count: 1, version: 1, ...c,
  }));
  const apiCalls: Array<{ url: string; method: string; body: unknown }> = [];
  // Case-detail responses can be held back to simulate a slow network for one case.
  const heldDetails = new Map<string, Promise<void>>();
  let confirmAnswer = false;
  const confirmPrompts: string[] = [];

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
      // The FAQ list header lives in #dkList too: rewriting it destroys the FAQ search box, its chips and rows.
      const prevFaqSearch = elements.get("#dkFaqSearch");
      if (prevFaqSearch && activeElement === prevFaqSearch) activeElement = null;
      for (const sel of ["#dkFaqSearch", "#dkFaqRows", "#dkFaqLangs"]) elements.delete(sel);
      const faqVal = listHtmlVal.match(/id="dkFaqSearch"[^>]*value="([^"]*)"/);
      if (faqVal) getOrCreate("#dkFaqSearch").value = faqVal[1]!;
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
      const hold = heldDetails.get(id);
      if (hold) await hold;
      const target = mutableSpecs.find((s) => s.case_id === id);
      payload = target ? buildCaseData(target).detail : null;
    } else if (url === "/api/faqs") {
      payload = {
        cards: faqCards,
        conflicts: [],
        servable_count: faqCards.filter((c) => c.status === "approved").length,
        total_count: faqCards.length,
      };
    } else if (url.startsWith("/api/faqs/") && url.endsWith("/history")) {
      const [, , , cardId, locale] = url.split("/");
      const c = faqCards.find((x) => x.card_id === decodeURIComponent(cardId!) && x.locale === decodeURIComponent(locale!));
      payload = { history: c ? [{ ...c, is_current: true }] : [] };
    } else if (url.startsWith("/api/faqs/") && method === "PUT") {
      const [, , , cardId, locale] = url.split("/");
      const c = faqCards.find((x) => x.card_id === decodeURIComponent(cardId!) && x.locale === decodeURIComponent(locale!));
      if (c) Object.assign(c, parsedBody, { version: c.version + 1 });
      payload = { ok: true };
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
    confirm: (msg: string) => {
      confirmPrompts.push(msg);
      return confirmAnswer;
    },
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
    getHtml: (sel: string) => getOrCreate(sel).innerHTML,
    getEl: (sel: string) => getOrCreate(sel),
    typeFaqSearchChar: (ch: string) => {
      const box = getOrCreate("#dkFaqSearch");
      if (activeElement !== box) box.focus();
      box.value = (box.value || "") + ch;
      box.oninput?.({ target: box });
    },
    clickFaqLang: (code: string) => {
      getOrCreate("#dkFaqLangs").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-faq-lang]" ? { dataset: { faqLang: code } } : null) },
      });
    },
    openFaq: async (key: string) => {
      getOrCreate("#dkList").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-faq-key]" ? { dataset: { faqKey: key } } : null) },
      });
      await flushMicrotasks();
    },
    openFaqTopic: async (key: string) => {
      getOrCreate("#dkList").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-faq-open]" ? { dataset: { faqOpen: key } } : null) },
      });
      await flushMicrotasks();
    },
    // Fills the editor fields the way a browser form holds them, then presses the form's submit button.
    submitFaq: async (vals: Record<string, string>) => {
      const ids: Record<string, string> = {
        text: "#dkFaqText", status: "#dkFaqStatus", fallback_queue: "#dkFaqQueue",
        policy_owner: "#dkFaqOwner", approved_by: "#dkFaqApprover", review_by: "#dkFaqReviewBy",
      };
      for (const [k, v] of Object.entries(vals)) getOrCreate(ids[k]!).value = v;
      await getOrCreate("#dkCase").onsubmit?.({ target: { id: "dkFaqEditForm" }, preventDefault() {} });
      await flushMicrotasks();
    },
    confirmFaq: async () => {
      getOrCreate("#dkFaqConfirmBtn").onclick?.({});
      await flushMicrotasks();
    },
    keepEditingFaq: () => {
      getOrCreate("[data-faq-edit]").onclick?.({});
    },
    confirmPrompts,
    setConfirmAnswer: (v: boolean) => {
      confirmAnswer = v;
    },
    holdDetail: (caseId: string) => {
      let release!: () => void;
      heldDetails.set(caseId, new Promise<void>((r) => { release = r; }));
      return async () => {
        heldDetails.delete(caseId);
        release();
        await flushMicrotasks();
      };
    },
    startOpenCase: (caseId: string) => {
      getOrCreate("#dkList").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: caseId } } : null) },
      });
    },
    // Simulates text that reached the textarea without an "input" event (paste, autofill), then Ctrl+Enter.
    pressCtrlEnter: async (value: string, draftFor: { case: string; mode: "reply" | "note" }) => {
      const ta = getOrCreate("#dkDraft");
      ta.value = value;
      ta.dataset = { case: draftFor.case, mode: draftFor.mode };
      ta.onkeydown?.({ ctrlKey: true, key: "Enter", preventDefault() {} });
      await flushMicrotasks();
    },
    clickRetry: async (caseId: string, replyId: string, body: string) => {
      getOrCreate("#dkCase").onclick?.({
        target: {
          closest: (sel: string) => (sel === "[data-retry]" ? { dataset: { retry: replyId, case: caseId, body } } : null),
        },
      });
      await flushMicrotasks();
    },
    submitTask: async (title: string) => {
      getOrCreate("#dkTaskTitle").value = title;
      getOrCreate("#dkTaskDue").value = "2026-12-20T10:00";
      await getOrCreate("#dkCase").onsubmit?.({ target: { id: "dkTaskForm" }, preventDefault() {} });
      await flushMicrotasks();
    },
    getBanner: () => getOrCreate("#dkBanner"),
    getAppClasses: () => getOrCreate("#dkApp").classes,
    openCase: async (caseId: string) => {
      getOrCreate("#dkList").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: caseId } } : null) },
      });
      await flushMicrotasks();
    },
    closeCase: async () => {
      getOrCreate("#dkCase").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-act]" ? { dataset: { act: "back" } } : null) },
      });
      await flushMicrotasks();
    },
    typeDraft: (text: string) => {
      getOrCreate("#dkDraft").oninput?.({ target: { value: text } });
    },
    setComposerMode: (mode: "reply" | "note") => {
      getOrCreate("#dkCase").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-cmode]" ? { dataset: { cmode: mode } } : null) },
      });
    },
    submitComposer: async () => {
      await getOrCreate("#dkCase").onsubmit?.({ target: { id: "dkComp" }, preventDefault() {} });
      await flushMicrotasks();
    },
    clickPiiOverride: async () => {
      getOrCreate("#dkCase").onclick?.({
        target: { closest: (sel: string) => (sel === "[data-pii-override]" ? { dataset: { piiOverride: "bsn" } } : null) },
      });
      await flushMicrotasks();
    },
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

test("Probe (c) & (d): unassigned card shows Take case button, zero raw IDs on card, one-click Take case unlocks reply, and Details sit in their own pane", async () => {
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

  // Take case button present on unassigned card
  assert.equal(cardHtml.includes(`data-card-claim="${uuid}"`), true);
  assert.equal(cardVisible.includes("Take case"), true);
  assert.equal(cardVisible.includes("Telegram"), true);
  assert.equal(cardVisible.includes("No time limit"), true);
  assert.equal(cardVisible.includes("Urgent"), true);
  assert.equal(cardVisible.includes("Need help with pickup point"), true);

  // ZERO raw IDs on card visible text: no UUID, no worker:tg_ / worker:waha_, no SUP code, no version v0/v1
  assert.equal(cardVisible.includes(uuid), false, "Card must not show UUID");
  assert.equal(/worker:(?:tg|waha)_/i.test(cardVisible), false, "Card must not show raw worker: ref");
  assert.equal(cardVisible.includes("Worker worker"), false, "Card must replace raw default fallback with plain Worker");
  assert.equal(/\bSUP-\d+\b/.test(cardVisible), false, "Card must not show SUP code");
  assert.equal(/\bv[0-9]+\b/.test(cardVisible), false, "Card must not show version v0/v1");

  // Probe (d): no case opens by itself, so the board starts full width
  assert.equal(mounted.getCaseHtml(), "", "No case may open automatically");
  assert.equal(mounted.getAppClasses().has("has-case"), false, "Board must start full width");

  // Opening the card shows details in their own pane (no capped <details> drawer)
  await mounted.openCase(uuid);
  assert.equal(mounted.getAppClasses().has("has-case"), true, "Opening a case switches to list | case | details");
  const initialCaseHtml = mounted.getCaseHtml();
  assert.equal(/<aside class="dk-dpane" id="dkDetails"/.test(initialCaseHtml), true, "Details pane must render");
  assert.equal(/<details\b/.test(initialCaseHtml), false, "Case details must not hide in a <details> drawer");
  for (const label of ["Worker", "Channel", "Messages", "Topic", "Next action", "To do", "History"]) {
    assert.equal(visibleText(initialCaseHtml).includes(label), true, `Details must show plain label "${label}"`);
  }
  assert.equal(initialCaseHtml.includes("<dt>Phone</dt>"), false, "Telegram case must show Channel, never Phone");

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
  assert.equal(/<aside class="dk-dpane" id="dkDetails"/.test(afterCaseHtml), true, "Details pane stays visible after claiming");

  // Back to the board closes the case again
  await mounted.closeCase();
  assert.equal(mounted.getAppClasses().has("has-case"), false, "Back must return to the full-width board");
  await mounted.openCase(uuid);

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

  await noApproved.openCase("66666666-6666-4666-8666-666666666666");
  const enClosed = noApproved.getCaseHtml();
  assert.equal(enClosed.includes('class="dk-tpl-box"'), false, "Template box must be hidden when zero approved templates exist");
  assert.equal(enClosed.includes("data-tpl-send="), false, "No disabled template buttons when zero approved templates exist");
  assert.equal(enClosed.includes('id="dkDraft"'), false, "Free-text reply must stay hidden when window is closed");
  assert.equal(
    enClosed.includes("Reply window closed. There is no approved template yet, so you can only add an internal note."),
    true,
    "Plain-words closed-window notice must render in EN",
  );

  noApproved.setLang("nl");
  const nlClosed = noApproved.getCaseHtml();
  assert.equal(nlClosed.includes('class="dk-tpl-box"'), false);
  assert.equal(
    nlClosed.includes("Antwoordtijd voorbij. Er is nog geen goedgekeurd sjabloon, dus je kunt alleen een interne notitie plaatsen."),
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

  await oneApproved.openCase("77777777-7777-4777-8777-777777777777");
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

test("Codex Blocker 1 probe: 6 cases incl. peer-claimed render all 6 cards, peer sits in 'Others have it' (EN/NL) and is searchable", async () => {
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
  assert.equal(visibleText(cols.claimed_by_others!.html).includes("Others have it"), true);
  assert.equal(visibleText(cols.claimed_by_others!.html).includes("With Dorine"), true, "Peer card must say who has it");
  assert.equal(cols.claimed_by_others!.html.includes("data-card-claim="), false, "Peer-claimed card must not show Claim button");

  // NL column label
  mounted.setLang("nl");
  const nlCols = extractColumns(mounted.getListHtml());
  assert.equal(visibleText(nlCols.claimed_by_others!.html).includes("Bij collega"), true);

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

function mineSpec(caseId: string, name: string): CaseSpec {
  return {
    case_id: caseId,
    conversation_id: `conv_wa_${caseId.slice(0, 4)}`,
    channel: "WhatsApp",
    worker_ref: `worker:waha_${caseId.slice(0, 4)}`,
    display_name: name,
    state: "claimed",
    assignee: "staff-joost",
    waiting_on: "none",
    summary: `Question from ${name}`,
  };
}

function draftOf(caseHtml: string): string {
  const m = caseHtml.match(/<textarea[^>]*id="dkDraft"[^>]*>([\s\S]*?)<\/textarea>/);
  assert.ok(m, "Expected #dkDraft textarea");
  return m[1]!;
}

test("Probe (h1): reply and internal note keep separate drafts per case; a note can never be sent as a reply", async () => {
  const caseA = "f1000000-0000-4000-8000-00000000000a";
  const caseB = "f1000000-0000-4000-8000-00000000000b";
  const mounted = await mountBoard([mineSpec(caseA, "Anna Draft"), mineSpec(caseB, "Bram Draft")]);
  const note = "Internal: worker sounded upset, check payslip first";

  await mounted.openCase(caseA);
  mounted.setComposerMode("note");
  let html = mounted.getCaseHtml();
  assert.equal(visibleText(html).includes("Only staff see this"), true, "Note frame must say only staff see it");
  assert.match(html, /<button[^>]*id="dkSendBtn"[^>]*>Save note<\/button>/);
  mounted.typeDraft(note);

  // Switching to Reply must NOT carry the note text along
  mounted.setComposerMode("reply");
  html = mounted.getCaseHtml();
  assert.equal(draftOf(html), "", "Reply draft must stay empty after typing a note");
  assert.equal(html.includes(note), false, "Note text must not appear anywhere in reply mode");
  assert.equal(visibleText(html).includes("Worker sees this · WhatsApp"), true, "Reply frame must name the worker and channel");
  assert.match(html, /<button[^>]*id="dkSendBtn"[^>]*>Send to worker<\/button>/);

  // Another case never shows this case's draft
  await mounted.openCase(caseB);
  html = mounted.getCaseHtml();
  assert.equal(html.includes(note), false, "Draft must not follow you to another case");
  assert.equal(draftOf(html), "");

  // Back on case A: it remembers the last mode (Reply, still empty) and the note is kept in Note mode
  await mounted.openCase(caseA);
  html = mounted.getCaseHtml();
  assert.equal(visibleText(html).includes("Worker sees this"), true, "Case A must come back in its last mode");
  assert.equal(draftOf(html), "");
  mounted.setComposerMode("note");
  html = mounted.getCaseHtml();
  assert.equal(visibleText(html).includes("Only staff see this"), true);
  assert.equal(draftOf(html), note, "The note must still be there in Note mode");

  // Saving the note posts to /notes only, then clears the note draft
  await mounted.submitComposer();
  const notePost = mounted.apiCalls.find((c) => c.url === `/api/cases/${caseA}/notes` && c.method === "POST");
  assert.ok(notePost, "Note must be saved through /notes");
  assert.deepEqual(notePost.body, { body: note });
  assert.equal(mounted.apiCalls.some((c) => c.url.endsWith("/replies")), false, "A note must never call /replies");
  assert.equal(draftOf(mounted.getCaseHtml()), "", "Note draft clears after a successful save");
});

test("Probe (h2): IBAN always blocks sending; a BSN look-alike blocks until the moderator confirms it is not a BSN", async () => {
  const caseA = "f2000000-0000-4000-8000-00000000000a";
  const mounted = await mountBoard([mineSpec(caseA, "Clara Privacy")]);
  await mounted.openCase(caseA);
  const replyCalls = () => mounted.apiCalls.filter((c) => c.url === `/api/cases/${caseA}/replies` && c.method === "POST");

  mounted.typeDraft("Your bank is NL91 ABNA 0417 1643 00, right?");
  await mounted.submitComposer();
  let html = mounted.getCaseHtml();
  assert.equal(replyCalls().length, 0, "IBAN must block the reply");
  assert.equal(visibleText(html).includes("This looks like an IBAN"), true);
  assert.equal(html.includes("data-pii-override"), false, "IBAN has no override");

  mounted.typeDraft("Is your number 111 222 333?");
  await mounted.submitComposer();
  html = mounted.getCaseHtml();
  assert.equal(replyCalls().length, 0, "BSN look-alike must block the reply");
  assert.equal(visibleText(html).includes("This looks like a BSN"), true);
  assert.equal(html.includes("data-pii-override"), true, "BSN warning offers a confirm button");

  await mounted.clickPiiOverride();
  assert.equal(replyCalls().length, 1, "Confirmed 'not a BSN' sends once");
  assert.equal((replyCalls()[0]!.body as { body: string }).body, "Is your number 111 222 333?");

  // Ordinary text with a 10-digit phone number is not blocked
  mounted.typeDraft("Call us on 0612345678 tomorrow");
  await mounted.submitComposer();
  assert.equal(replyCalls().length, 2, "Plain text with a phone number sends normally");
});

test("Probe (i): NL mode shows Dutch words in board, composer and details (no English fallbacks)", async () => {
  const caseA = "f3000000-0000-4000-8000-00000000000a";
  const mounted = await mountBoard([mineSpec(caseA, "Daan Taal")]);
  mounted.setLang("nl");
  await mounted.openCase(caseA);
  const listText = visibleText(mounted.getListHtml());
  const caseText = visibleText(mounted.getCaseHtml());
  assert.equal(listText.includes("Van mij"), true);
  for (const nl of ["Antwoord aan medewerker", "Interne notitie", "Medewerker ziet dit · WhatsApp", "Stuur naar medewerker", "Telefoon", "Onderwerp", "Volgende actie", "Te doen", "Geschiedenis"]) {
    assert.equal(caseText.includes(nl), true, `NL case view must show "${nl}"`);
  }
  for (const en of ["Phone", "Next action", "Send to worker", "Worker sees this", "Follow-up note"]) {
    assert.equal(caseText.includes(en), false, `NL case view must not show English "${en}"`);
  }
});

test("Probe (h3): a slow case response never replaces the case that is open now, and a send goes only to the open case", async () => {
  const caseA = "f4000000-0000-4000-8000-00000000000a";
  const caseB = "f4000000-0000-4000-8000-00000000000b";
  const mounted = await mountBoard([mineSpec(caseA, "Anna Slow"), mineSpec(caseB, "Bram Fast")]);
  const posts = () => mounted.apiCalls.filter((c) => c.method === "POST" && /\/(replies|notes)$/.test(c.url));

  // Click A (slow), then B before A answers; A's late answer must be dropped.
  const releaseA = mounted.holdDetail(caseA);
  mounted.startOpenCase(caseA);
  await flushMicrotasks();
  await mounted.openCase(caseB);
  assert.equal(visibleText(mounted.getCaseHtml()).includes("Bram Fast"), true, "B is open");
  await releaseA();
  let text = visibleText(mounted.getCaseHtml());
  assert.equal(text.includes("Bram Fast"), true, "B stays open after A's late answer");
  assert.equal(text.includes("Anna Slow"), false, "A's late answer must not show");

  // While B is loading, the composer of the previous case must not send anywhere.
  await mounted.openCase(caseA);
  mounted.typeDraft("Reply meant for Anna");
  const releaseB = mounted.holdDetail(caseB);
  mounted.startOpenCase(caseB);
  await flushMicrotasks();
  await mounted.submitComposer();
  await mounted.pressCtrlEnter("Reply meant for Anna", { case: caseA, mode: "reply" });
  assert.equal(posts().length, 0, "Nothing is sent while the newly opened case is still loading");
  await releaseB();

  // Once B is open, a send goes to B only, with B's own draft.
  mounted.typeDraft("Reply for Bram");
  await mounted.submitComposer();
  assert.deepEqual(posts().map((c) => c.url), [`/api/cases/${caseB}/replies`]);
  assert.equal((posts()[0]!.body as { body: string }).body, "Reply for Bram");
});

test("Probe (h4): IBAN is blocked on every send path (look-alike spaces, Ctrl+Enter, Retry, to-do); BSN on Retry needs a confirm", async () => {
  const caseA = "f5000000-0000-4000-8000-00000000000a";
  const caseB = "f5000000-0000-4000-8000-00000000000b";
  const mounted = await mountBoard([mineSpec(caseA, "Eva Bank"), mineSpec(caseB, "Finn Other")]);
  await mounted.openCase(caseA);
  const sends = () => mounted.apiCalls.filter((c) => c.method === "POST" && /\/(replies|notes|tasks)$/.test(c.url));
  const nbspIban = "Your bank is NL91\u00A0ABNA\u00A00417\u00A01643\u00A000?";

  // Non-breaking / narrow / zero-width spaces cannot hide an IBAN, in reply or in note mode.
  for (const variant of [
    nbspIban,
    "NL91\u202FABNA\u202F0417\u202F1643\u202F00",
    "NL91\u200BABNA\u200B0417\u200B1643\u200B00",
    "nl91-abna-0417-1643-00",
  ]) {
    mounted.typeDraft(variant);
    await mounted.submitComposer();
  }
  mounted.setComposerMode("note");
  mounted.typeDraft(nbspIban);
  await mounted.submitComposer();
  assert.equal(sends().length, 0, "IBAN variants must never be sent");
  assert.equal(visibleText(mounted.getCaseHtml()).includes("This looks like an IBAN"), true);
  mounted.setComposerMode("reply");

  // Ctrl+Enter reads the live textarea, even when no input event fired (paste/autofill).
  mounted.typeDraft("Hello");
  await mounted.pressCtrlEnter(nbspIban, { case: caseA, mode: "reply" });
  assert.equal(sends().length, 0, "Ctrl+Enter must check what is in the textarea now");
  assert.equal(visibleText(mounted.getCaseHtml()).includes("This looks like an IBAN"), true);

  // Retry: IBAN blocks with a banner; BSN needs a confirm; another case's retry button is ignored.
  await mounted.clickRetry(caseA, "r-1", nbspIban);
  assert.equal(sends().length, 0, "Retry must not resend an IBAN");
  assert.equal(mounted.getBanner().innerHTML.includes("This looks like an IBAN"), true);
  mounted.setConfirmAnswer(false);
  await mounted.clickRetry(caseA, "r-2", "Is your number 111\u00A0222\u00A0333?");
  assert.equal(sends().length, 0, "Retry of a BSN look-alike waits for a confirm");
  assert.equal(mounted.confirmPrompts.length, 1);
  mounted.setConfirmAnswer(true);
  await mounted.clickRetry(caseA, "r-2", "Is your number 111 222 333?");
  assert.equal(sends().length, 1, "Confirmed BSN retry is sent once");
  assert.deepEqual(sends()[0]!.body, { body: "Is your number 111 222 333?", retry_of: "r-2" });
  assert.equal(sends()[0]!.url, `/api/cases/${caseA}/replies`);
  await mounted.clickRetry(caseB, "r-3", "Plain retry");
  assert.equal(sends().length, 1, "A retry button from another case must not send");

  // To-do title is checked too.
  await mounted.submitTask(`Check ${nbspIban}`);
  assert.equal(sends().length, 1, "A to-do with an IBAN must not be saved");
  await mounted.submitTask("Call back about payslip");
  assert.equal(sends().at(-1)!.url, `/api/cases/${caseA}/tasks`, "Plain to-do saves normally");

  // Plain Ctrl+Enter still works and sends exactly what is in the textarea.
  await mounted.pressCtrlEnter("See you Monday", { case: caseA, mode: "reply" });
  assert.equal(sends().at(-1)!.url, `/api/cases/${caseA}/replies`);
  assert.equal((sends().at(-1)!.body as { body: string }).body, "See you Monday");
});

const FAQ_FIXTURE: FaqCardSpec[] = [
  { card_id: "FAQ-PAY-DAY", intent: "pay_day", locale: "en", status: "approved", text: "Most agencies pay every week or every four weeks.", fallback_queue: "payroll", synthetic: true },
  { card_id: "FAQ-PAY-DAY", intent: "pay_day", locale: "nl", status: "approved", text: "De meeste bureaus betalen elke week of elke vier weken.", fallback_queue: "payroll", synthetic: true },
  { card_id: "FAQ-PAY-DAY", intent: "pay_day", locale: "pl", status: "approved", text: "Większość agencji wypłaca co tydzień.", fallback_queue: "payroll", synthetic: true },
  { card_id: "FAQ-BSN", intent: "bsn_info", locale: "en", status: "approved", text: "Your BSN is your Dutch citizen service number.", fallback_queue: "operations", synthetic: true },
  { card_id: "FAQ-BSN", intent: "bsn_info", locale: "nl", status: "approved", text: "Je BSN is je burgerservicenummer.", fallback_queue: "operations", synthetic: true },
  { card_id: "FAQ-BSN", intent: "bsn_info", locale: "lv", status: "draft", text: "BSN ir jūsu Nīderlandes pilsoņa numurs.", fallback_queue: "operations", synthetic: true },
  { card_id: "FAQ-HOUSING", intent: "housing_checkin_time", locale: "nl", status: "approved", text: "Inchecken in de huisvesting kan vanaf 15:00.", fallback_queue: "operations", synthetic: false },
];

const PAY_EN = {
  text: "Most agencies pay every week or every four weeks.", status: "approved", fallback_queue: "payroll",
  policy_owner: "SYNTH-OWNER-PAYROLL", approved_by: "SYNTH-OWNER-PAYROLL", review_by: "2099-12-31",
};

const topicRows = (html: string) => (html.match(/class="dk-ftopic"/g) || []).length;

test("Probe (j1): FAQ search keeps focus and every typed letter (no list rebuild while typing)", async () => {
  const mounted = await mountBoard([], { faqCards: FAQ_FIXTURE });
  await mounted.clickMode("faqs");
  const box = mounted.getEl("#dkFaqSearch");
  for (const ch of "pay") mounted.typeFaqSearchChar(ch);
  assert.equal(mounted.getActiveElement(), box, "The search box must keep focus while typing");
  assert.equal(mounted.getEl("#dkFaqSearch").value, "pay", "Every typed letter must stay in the search box");
  const rows = visibleText(mounted.getHtml("#dkFaqRows"));
  assert.equal(rows.includes("Pay day"), true);
  assert.equal(rows.includes("BSN number"), false, "Rows must filter to the search");
  for (const ch of "zzz") mounted.typeFaqSearchChar(ch);
  assert.equal(visibleText(mounted.getHtml("#dkFaqRows")).includes("No answers match “payzzz”."), true);
});

test("Probe (j2): a fresh FAQ screen starts on English with honest counts; topics are grouped by team; one test-data banner", async () => {
  const mounted = await mountBoard([], { faqCards: FAQ_FIXTURE });
  await mounted.clickMode("faqs");
  const list = mounted.getListHtml();
  const text = visibleText(list);

  // Fresh session: English filter, the language the bot actually sends
  assert.match(list, /data-faq-lang="en"\s+aria-pressed="true"[^>]*>EN <b>2<\/b>/, "English is the default filter");
  assert.match(list, /data-faq-lang="all"\s+aria-pressed="false"[^>]*>All <b>7<\/b>/);
  assert.equal(topicRows(list), 2, "Only topics with an English answer");
  assert.equal(text.includes("1 topic(s) have no English answer yet."), true);
  // Honest counts: 6 answers are Live, but the bot only sends the 2 English ones
  assert.equal(text.includes("6 of 7 live · bot sends 2 · 3 topics"), true, "Summary separates Live from what the bot sends");

  // Grouping by team, plain topic names, every language of a topic shown with its state in words
  assert.match(list, /<h3 class="dk-fsec-h"><span>Operations<\/span><span class="dk-fsec-n">1<\/span><\/h3>/);
  assert.match(list, /<h3 class="dk-fsec-h"><span>Payroll<\/span><span class="dk-fsec-n">1<\/span><\/h3>/);
  assert.equal(text.includes("BSN number") && !text.includes("Bsn info"), true);
  assert.match(list, /<b>LV<\/b><span>Draft<\/span>/, "Draft state is written on the chip");
  assert.match(list, /<b>PL<\/b><span>Live<\/span>/, "Live state is written on the chip");
  const keys = [...list.matchAll(/data-faq-key="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(keys.length, new Set(keys).size, "Each answer has exactly one key (its language chip)");

  // One banner instead of a "Test data" pill on every row
  assert.equal(text.includes("6 of 7 answers are test answers"), true);
  assert.equal(text.includes("Test data"), false);

  // Other filters still work
  mounted.clickFaqLang("lv");
  const lvRows = mounted.getHtml("#dkFaqRows");
  assert.equal(topicRows(lvRows), 1, "Only topics with a Latvian answer");
  assert.equal(visibleText(lvRows).includes("BSN ir jūsu Nīderlandes pilsoņa numurs."), true, "Preview in the chosen language");
  assert.match(mounted.getHtml("#dkFaqLangs"), /data-faq-lang="lv"\s+aria-pressed="true"/);
  mounted.clickFaqLang("all");
  assert.equal(topicRows(mounted.getHtml("#dkFaqRows")), 3);
});

test("Probe (j3): saving an FAQ answer needs a check step; nothing is sent until the moderator confirms", async () => {
  const mounted = await mountBoard([], { faqCards: FAQ_FIXTURE });
  await mounted.clickMode("faqs");
  await mounted.openFaq("FAQ-PAY-DAY::en");
  const puts = () => mounted.apiCalls.filter((c) => c.method === "PUT");
  let html = mounted.getCaseHtml();
  assert.equal(visibleText(html).includes("Pay day · English"), true);
  assert.equal(visibleText(html).includes("The bot sends this answer to workers."), true);
  assert.match(html, /<button type="submit" class="btn btn-p" id="dkFaqSaveBtn">Check change<\/button>/);

  await mounted.submitFaq(PAY_EN);
  assert.equal(puts().length, 0);
  assert.equal(visibleText(mounted.getCaseHtml()).includes("Nothing has changed yet."), true);

  const newText = "Most agencies pay every week. Your contract shows your pay day.";
  await mounted.submitFaq({ ...PAY_EN, text: newText });
  assert.equal(puts().length, 0, "Check step must not save");
  html = mounted.getCaseHtml();
  const text = visibleText(html);
  assert.equal(text.includes("Check your change before saving"), true);
  assert.equal(text.includes(PAY_EN.text) && text.includes(newText), true);
  assert.equal(text.includes("Workers who ask about “Pay day” get the new text straight away."), true);
  assert.match(html, /<fieldset class="dk-ffields" disabled>/);
  assert.match(html, /id="dkFaqConfirmBtn" data-faq-confirm="1">Save and go live<\/button>/);

  mounted.keepEditingFaq();
  html = mounted.getCaseHtml();
  assert.equal(html.includes('id="dkFaqReview"'), false);
  assert.equal(html.includes(newText), true, "Typed text survives going back");

  await mounted.submitFaq({ ...PAY_EN, text: newText });
  await mounted.confirmFaq();
  assert.equal(puts().length, 1);
  assert.equal(puts()[0]!.url, "/api/faqs/FAQ-PAY-DAY/en");
  assert.deepEqual(puts()[0]!.body, { ...PAY_EN, text: newText }, "Same PUT body as before: no API change");

  // Retiring a sent answer: the bot stops sending it (no team promise)
  mounted.keepEditingFaq();
  await mounted.openFaq("FAQ-PAY-DAY::en");
  await mounted.submitFaq({ ...PAY_EN, status: "retired" });
  assert.equal(visibleText(mounted.getCaseHtml()).includes("The bot stops sending this answer (it is not Live). Workers who ask about “Pay day” then go to the staff queue."), true);

  // An IBAN in an answer is blocked before the check step
  await mounted.openFaq("FAQ-PAY-DAY::nl");
  await mounted.submitFaq({ ...PAY_EN, text: "Betaling naar NL91 ABNA 0417 1643 00", fallback_queue: "payroll" });
  assert.equal(mounted.getCaseHtml().includes('id="dkFaqReview"'), false);
  assert.equal(puts().length, 1);
});

test("Probe (j4): FAQ screen in NL uses Dutch topic, team, language and banner words", async () => {
  const mounted = await mountBoard([], { faqCards: FAQ_FIXTURE });
  mounted.setLang("nl");
  await mounted.clickMode("faqs");
  mounted.clickFaqLang("all");
  const list = visibleText(mounted.getListHtml());
  const rows = visibleText(mounted.getHtml("#dkFaqRows"));
  for (const nl of ["Betaaldag", "BSN-nummer", "Salarisadministratie", "Operatie", "Concept"]) assert.equal(rows.includes(nl), true, `NL rows show "${nl}"`);
  assert.equal(list.includes("6 van 7 antwoorden zijn testantwoorden"), true);
  assert.equal(list.includes("6 van 7 live · bot stuurt 2 · 3 onderwerpen"), true);
  assert.equal(rows.includes("De meeste bureaus betalen"), true, "With All, the preview follows the desk language");
  assert.match(mounted.getHtml("#dkFaqRows"), /data-faq-open="FAQ-PAY-DAY::nl"/);
  await mounted.openFaqTopic("FAQ-PAY-DAY::nl");
  const ed = visibleText(mounted.getCaseHtml());
  assert.equal(ed.includes("Betaaldag · Nederlands"), true);
  assert.equal(ed.includes("De bot stuurt dit antwoord niet: de bot stuurt voorlopig alleen Engelse antwoorden."), true);
  assert.match(mounted.getCaseHtml(), />Wijziging controleren<\/button>/);
});

test("Probe (j5): clash alternatives share one topic row; a live save on either is blocked before Confirm", async () => {
  const clashA = { card_id: "FAQ-HOUSING-A", intent: "housing_checkin_time", locale: "en", status: "approved" as const, text: "Check-in from 14:00.", fallback_queue: "operations", synthetic: true };
  const clashB = { ...clashA, card_id: "FAQ-HOUSING-B", text: "Check-in from 17:00." };
  const mounted = await mountBoard([], {
    faqCards: [
      { ...clashA, conflict: true, conflicting_card_ids: ["FAQ-HOUSING-B"] } as FaqCardSpec,
      { ...clashB, conflict: true, conflicting_card_ids: ["FAQ-HOUSING-A"] } as FaqCardSpec,
    ],
  });
  await mounted.clickMode("faqs");
  const list = mounted.getListHtml();
  assert.equal(topicRows(list), 1, "Both alternatives sit in one topic row");
  assert.equal((list.match(/<b>EN<\/b><span>Clash<\/span>/g) || []).length, 2, "Each alternative chip says Clash");
  assert.match(list, /aria-label="English, Clash · alternative 2"/);
  assert.equal(visibleText(list).includes("bot sends 0"), true, "A clash means the bot sends neither");

  await mounted.openFaq("FAQ-HOUSING-A::en");
  assert.equal(visibleText(mounted.getCaseHtml()).includes("another live answer covers the same topic and language"), true);
  const base = { ...PAY_EN, fallback_queue: "operations" };
  await mounted.submitFaq({ ...base, text: "Check-in from 14:00 on weekdays." });
  const html = mounted.getCaseHtml();
  assert.equal(visibleText(html).includes("cannot be saved as Live"), true);
  assert.match(html, /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
  await mounted.confirmFaq();
  assert.equal(mounted.apiCalls.some((c) => c.method === "PUT"), false, "No PUT for a blocked live save");

  mounted.keepEditingFaq();
  await mounted.submitFaq({ ...base, text: "Check-in from 14:00.", status: "retired" });
  await mounted.confirmFaq();
  assert.equal(mounted.apiCalls.filter((c) => c.method === "PUT").length, 1, "Retiring one alternative is allowed");
});

test("Probe (j6): the preview tells the truth for answers the bot does not send (Polish, real data)", async () => {
  const mounted = await mountBoard([], { faqCards: FAQ_FIXTURE });
  await mounted.clickMode("faqs");
  await mounted.openFaq("FAQ-PAY-DAY::pl");
  let text = visibleText(mounted.getCaseHtml());
  assert.equal(text.includes("The bot does not send this answer: the bot only sends English answers for now."), true);
  await mounted.submitFaq({ ...PAY_EN, text: "Większość agencji wypłaca co tydzień lub co cztery tygodnie." });
  text = visibleText(mounted.getCaseHtml());
  assert.equal(text.includes("Workers do not get this text: the bot only sends English answers for now."), true);
  assert.equal(text.includes("straight away"), false, "Never promise a Polish text reaches workers");
  assert.equal(mounted.apiCalls.some((c) => c.method === "PUT"), false);

  // A real (non-test) answer is not sent during the trial either
  await mounted.openFaq("FAQ-HOUSING::nl");
  assert.equal(visibleText(mounted.getCaseHtml()).includes("The bot does not send this answer"), true);
});

test("Probe (j7): promoting a draft to Live is checked against other live answers for the same topic and language", async () => {
  const live = { card_id: "FAQ-PAY-DAY", intent: "pay_day", locale: "en", status: "approved" as const, text: "Pay every week.", fallback_queue: "payroll", synthetic: true };
  const draft = { ...live, card_id: "FAQ-PAY-DAY-NEW", status: "draft" as const, text: "Pay every four weeks." };
  const mounted = await mountBoard([], { faqCards: [live, draft] });
  await mounted.clickMode("faqs");
  await mounted.openFaq("FAQ-PAY-DAY-NEW::en");
  const base = { ...PAY_EN, text: draft.text, status: "draft" };
  await mounted.submitFaq({ ...base, status: "approved" });
  const html = mounted.getCaseHtml();
  assert.equal(visibleText(html).includes("Another live answer already covers “Pay day” in English, so this one cannot be saved as Live."), true);
  assert.match(html, /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
  await mounted.confirmFaq();
  assert.equal(mounted.apiCalls.some((c) => c.method === "PUT"), false, "Promotion is blocked before Confirm");

  // Saving the draft text as a draft is still possible and is honest about workers
  mounted.keepEditingFaq();
  await mounted.submitFaq({ ...base, text: "Pay every four weeks, on Friday." });
  assert.equal(visibleText(mounted.getCaseHtml()).includes("Workers do not get this text: it is not Live."), true);
  await mounted.confirmFaq();
  assert.equal(mounted.apiCalls.filter((c) => c.method === "PUT").length, 1);
});

test("Probe (j8): an English answer with an ID-shaped code is never promised to workers and is not saved as Live", async () => {
  // Fictional codes only. The router (containsSensitiveIdentifier in route.ts) never sends text that matches.
  const clean = { card_id: "FAQ-PAY-DAY", intent: "pay_day", locale: "en", status: "approved" as const, text: PAY_EN.text, fallback_queue: "payroll", synthetic: true };
  const stored = { card_id: "FAQ-FIRST-DAY", intent: "first_day_checklist", locale: "en", status: "approved" as const, text: "Your gate code is QZ7654321.", fallback_queue: "operations", synthetic: true };
  const mounted = await mountBoard([], { faqCards: [clean, stored] });
  await mounted.clickMode("faqs");
  assert.equal(visibleText(mounted.getListHtml()).includes("2 of 2 live · bot sends 1 · 2 topics"), true, "Counts follow the router guard");

  await mounted.openFaq("FAQ-PAY-DAY::en");
  // AB1234567: the server would save it, the router never sends it. 9 digits: the server refuses the save itself.
  const cases: Array<[string, string]> = [
    ["Your reference is AB1234567.", "The bot never sends a text with a code or number shaped like an ID"],
    ["Call desk line 123456789.", "The server refuses this save"],
    ["Use number 123 456 789.", "The server refuses this save"],
  ];
  for (const [text, reason] of cases) {
    for (const status of ["approved", "draft"]) {
      await mounted.submitFaq({ ...PAY_EN, text, status });
      const html = mounted.getCaseHtml();
      const seen = visibleText(html);
      assert.equal(seen.includes(reason), true, `${text} / ${status}`);
      assert.equal(seen.includes("straight away"), false, "No delivery promise for ID-shaped text");
      assert.match(html, /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
      await mounted.confirmFaq();
      assert.equal(mounted.apiCalls.some((c) => c.method === "PUT"), false, "Blocked before Confirm");
      mounted.keepEditingFaq();
    }
  }

  // Digits that are not ID-shaped still go out straight away
  await mounted.submitFaq({ ...PAY_EN, text: "Pay day is day 25 of each month." });
  assert.equal(visibleText(mounted.getCaseHtml()).includes("Workers who ask about “Pay day” get the new text straight away."), true);
  await mounted.confirmFaq();
  assert.equal(mounted.apiCalls.filter((c) => c.method === "PUT").length, 1);

  // A stored ID-shaped answer is shown as not sent, and can still be retired
  await mounted.openFaq("FAQ-FIRST-DAY::en");
  assert.equal(visibleText(mounted.getCaseHtml()).includes("The bot does not send this answer: the text contains a code or number shaped like an ID"), true);
  await mounted.submitFaq({ ...PAY_EN, text: stored.text, status: "retired", policy_owner: "SYNTH-OWNER-PAYROLL" });
  assert.equal(visibleText(mounted.getCaseHtml()).includes("Workers do not get this text: it is not Live."), true);
  await mounted.confirmFaq();
  assert.equal(mounted.apiCalls.filter((c) => c.method === "PUT").length, 2);
});

test("Probe (j9): a stored answer with a 9-digit number (compact or grouped) explains before Confirm how to retire it", async () => {
  // Fictional numbers. The server's save check refuses any save while the text has 9 digits, Retired too (400).
  const base = { intent: "first_day_checklist", locale: "en", status: "approved" as const, fallback_queue: "operations", synthetic: true };
  const compact = { ...base, card_id: "FAQ-FIRST-DAY", text: "Call the site desk on 123456789 before you start." };
  const grouped = { ...base, card_id: "FAQ-HOUSE-IN", intent: "housing_checkin_time", text: "Check-in desk: 123 456 789, from 15:00." };
  const mounted = await mountBoard([], { faqCards: [compact, grouped] });
  await mounted.clickMode("faqs");
  const owner = { policy_owner: "SYNTH-OWNER-OPS", approved_by: "SYNTH-OWNER-OPS", review_by: "2099-12-31", fallback_queue: "operations" };
  let puts = 0;
  for (const card of [compact, grouped]) {
    await mounted.openFaq(`${card.card_id}::en`);
    assert.equal(visibleText(mounted.getCaseHtml()).includes("Every save of this answer is refused while it is there, Retired too. To retire or change it, remove it from the text in the same save."), true, card.card_id);

    // Retire with the text unchanged: blocked before Confirm with the plain reason, no PUT (the server would answer 400)
    await mounted.submitFaq({ ...owner, text: card.text, status: "retired" });
    let html = mounted.getCaseHtml();
    assert.equal(visibleText(html).includes("The server refuses this save: the text contains a BSN reference or a BSN-like number. This also applies to Retired and Draft. Remove it from the text in this same save, then check again."), true, card.card_id);
    assert.match(html, /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
    await mounted.confirmFaq();
    assert.equal(mounted.apiCalls.filter((c) => c.method === "PUT").length, puts, "No PUT while the number is in the text");

    // Same save with the number removed: allowed, and honest about workers
    mounted.keepEditingFaq();
    const cleaned = card.text.replace(/ on 123456789| 123 456 789,/, "");
    await mounted.submitFaq({ ...owner, text: cleaned, status: "retired" });
    html = mounted.getCaseHtml();
    assert.equal(visibleText(html).includes("The server refuses this save"), false);
    assert.doesNotMatch(html, /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
    await mounted.confirmFaq();
    puts += 1;
    const put = mounted.apiCalls.filter((c) => c.method === "PUT")[puts - 1] as { body?: { status?: string; text?: string } } | undefined;
    assert.equal(put?.body?.status, "retired");
    assert.equal(put?.body?.text, cleaned);
  }
});

test("Probe (j10): the desk warns before Confirm exactly when the server's save check would refuse the card", async () => {
  const { validateFaqGdpr } = await import("../core/cases/faq-store.ts");
  const serverRefuses = (card: { card_id: string; intent: string; text: string }) => {
    try { validateFaqGdpr({ ...card, sup_id: "SUP-01", locale: "en", aliases: [], policy_owner: "SYNTH-OWNER-PAYROLL", approved_by: "SYNTH-OWNER-PAYROLL", source_ref: null }); return false; }
    catch { return true; }
  };
  // Fictional texts. Each is checked by the real server function and by the desk; the two must agree.
  const texts = [
    "Most agencies pay every week or every four weeks.", "Pay day is day 25 of each month.", "Check-in is from 15:00 at the gate.",
    "Your BSN is on your residence letter.", "Call 123456789 for help.", "Use number 123 456 789.", "Your reference is AB1234567.",
    "Pay to NL91 ABNA 0417 1643 00.", "Never share your IBAN here.", "Write your date of birth.", "Born on 12 March 1990.",
    "Form date 1990-03-12.", "Keys at 1234 AB.", "Go to Kerkstraat 12.", "Meet at 12 Main Street.", "If you have the flu, stay home.",
    "I have a cold today.", "Send a photo of your payslip.", "Upload a copy of your passport.", "What made you sick?",
    "Welke klachten heb je?", "Call ١٢٣٤٥٦٧٨٩ now.", "Code １２３４５６７８９.", "Ask your planner if you are not sure.",
  ];
  const ids = [
    { card_id: "FAQ-PAY-DAY", intent: "pay_day" }, { card_id: "FAQ-BSN", intent: "bsn_info" },
    { card_id: "FAQ-BANK", intent: "collect_iban_details" },
  ];
  let refusedSeen = 0, okSeen = 0;
  for (const id of ids) {
    for (const text of texts) {
      const card = { ...id, locale: "en", status: "approved" as const, text, fallback_queue: "payroll", synthetic: true };
      const mounted = await mountBoard([], { faqCards: [card] });
      await mounted.clickMode("faqs");
      await mounted.openFaq(`${id.card_id}::en`);
      const expected = serverRefuses({ ...id, text });
      const shown = mounted.getCaseHtml().includes('id="dkFaqGdpr"');
      assert.equal(shown, expected, `${id.card_id} / ${text}: server refuses=${expected}, desk warns=${shown}`);
      if (expected) refusedSeen += 1; else okSeen += 1;
    }
  }
  assert.ok(refusedSeen > 20 && okSeen >= 4, `The corpus covers both outcomes (refused ${refusedSeen}, accepted ${okSeen})`);

  // The seeded BSN topic: warned up front, every save blocked before Confirm (the server would answer 400)
  const bsn = { card_id: "FAQ-BSN", intent: "bsn_info", locale: "en", status: "approved" as const, text: "Ask your planner where to find your citizen service number.", fallback_queue: "operations", synthetic: true };
  const mounted = await mountBoard([], { faqCards: [bsn] });
  await mounted.clickMode("faqs");
  await mounted.openFaq("FAQ-BSN::en");
  assert.equal(visibleText(mounted.getCaseHtml()).includes("This answer cannot be saved from the desk: the server refuses its answer ID because it contains a BSN reference or a BSN-like number. Every save is refused, Retired too."), true);
  for (const status of ["approved", "retired"]) {
    await mounted.submitFaq({ ...PAY_EN, text: bsn.text + " Thank you.", status, fallback_queue: "operations" });
    const html = mounted.getCaseHtml();
    assert.equal(visibleText(html).includes("straight away"), false, "No delivery promise for a save the server refuses");
    assert.match(html, /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
    await mounted.confirmFaq();
    mounted.keepEditingFaq();
  }
  assert.equal(mounted.apiCalls.some((c) => c.method === "PUT"), false);

  // A number as approver is refused by the server too
  const pay = await mountBoard([], { faqCards: [{ ...bsn, card_id: "FAQ-PAY-DAY", intent: "pay_day", text: PAY_EN.text }] });
  await pay.clickMode("faqs");
  await pay.openFaq("FAQ-PAY-DAY::en");
  await pay.submitFaq({ ...PAY_EN, approved_by: "1234567" });
  assert.equal(visibleText(pay.getCaseHtml()).includes("The server refuses this save: Approved by must be a role or name, not a number."), true);
  await pay.confirmFaq();
  assert.equal(pay.apiCalls.some((c) => c.method === "PUT"), false);

  // Exact educational-template whitelist: FAQ-BSN allows exact approved templates and rejects any unwhitelisted phrasing
  const bsnWarn = {
    card_id: "FAQ-BSN",
    intent: "bsn_info",
    locale: "en",
    status: "approved" as const,
    text: "Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat.",
    fallback_queue: "operations",
    synthetic: true,
  };
  const bsnEd = await mountBoard([], { faqCards: [bsnWarn] });
  await bsnEd.clickMode("faqs");
  await bsnEd.openFaq("FAQ-BSN::en");
  assert.equal(bsnEd.getCaseHtml().includes('id="dkFaqGdpr"'), false, "Whitelisted educational FAQ-BSN template must not be GDPR-blocked");
  await bsnEd.submitFaq({
    ...PAY_EN,
    fallback_queue: "operations",
    text: "Never send your BSN. Please put your BSN in the box below.",
  });
  assert.match(bsnEd.getCaseHtml(), /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
  await bsnEd.confirmFaq();
  assert.equal(bsnEd.apiCalls.filter((c) => c.method === "PUT").length, 0, "Unwhitelisted BSN box phrasing must be blocked before PUT");
  bsnEd.keepEditingFaq();
  await bsnEd.submitFaq({
    ...PAY_EN,
    fallback_queue: "operations",
    text: "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat.",
  });
  assert.doesNotMatch(bsnEd.getCaseHtml(), /id="dkFaqConfirmBtn" data-faq-confirm="1" disabled>/);
  await bsnEd.confirmFaq();
  assert.equal(bsnEd.apiCalls.filter((c) => c.method === "PUT").length, 1);
});

test("Fix 1 masking probe: defensive UI covers telegram, waha, legacy-numeric-fake, phone, and empty shapes — 16+ hex distinct tags, zero ··aque/··rker/fake phone mask, Channel/Kanaal label for opaque channels", async () => {
  const tg1 = "99999999-1111-4111-8111-111111111111";
  const tg2 = "99999999-2222-4222-8222-222222222222";
  const waBad = "99999999-3333-4333-8333-333333333333";
  const waRaw = "99999999-4444-4444-8444-444444444444";
  const waGood = "99999999-5555-4555-8555-555555555555";
  const emptyCase = "99999999-6666-4666-8666-666666666666";
  const legacyNumFake = "99999999-7777-4777-8777-777777777777";
  const tgFakePhone = "99999999-8888-4888-8888-888888888888";
  const rawSynthPhone = "+31600008888";

  const mounted = await mountBoard([
    {
      case_id: tg1,
      conversation_id: "conv_tg_54c8716e96f79e3e6918f54e",
      channel: "Telegram",
      worker_ref: "worker:tg_e84c948d0c891cebd52ab171",
      display_name: "Worker 2AB171",
      masked_phone: "Telegram (opaque)",
      state: "claimed",
      assignee: "staff-joost",
      summary: "Shift start question",
    },
    {
      case_id: tg2,
      conversation_id: "conv_tg_99a11223344556677889900a",
      channel: "Telegram",
      worker_ref: "worker:tg_f6f5a8bbfcb9ca563acf72d6",
      display_name: "Worker CF72D6",
      masked_phone: "Telegram (opaque)",
      state: "open",
      assignee: null,
      summary: "Housing arrival question",
    },
    {
      case_id: waBad,
      conversation_id: "conv_waha_fallback_01",
      channel: "WhatsApp",
      worker_ref: "worker:waha_a1008eb73e7adaaafa534a0e",
      display_name: "Worker worker",
      masked_phone: "+31 6 **** rker",
      state: "claimed",
      assignee: "staff-joost",
      summary: "Missing hours on payslip",
    },
    {
      case_id: waRaw,
      conversation_id: "conv_waha_raw_02",
      channel: "WhatsApp",
      worker_ref: "worker:waha_11223344556677889900ccdd",
      display_name: "Worker worker",
      masked_phone: rawSynthPhone,
      state: "open",
      assignee: null,
      summary: "Schedule check",
    },
    {
      case_id: waGood,
      conversation_id: "conv_wa_good_03",
      channel: "WhatsApp",
      worker_ref: "worker:waha_99887766554433221100aabb",
      display_name: "Worker",
      masked_phone: "+31 6 **** 4821",
      state: "open",
      assignee: null,
      summary: "Pickup confirmation",
    },
    {
      case_id: emptyCase,
      conversation_id: "",
      channel: "Telegram",
      worker_ref: "",
      display_name: "",
      masked_phone: "",
      state: "open",
      assignee: null,
      summary: "Empty profile fields check",
    },
    {
      case_id: legacyNumFake,
      conversation_id: "conv_wa_legacy_num",
      channel: "WhatsApp",
      worker_ref: "wk1234",
      display_name: "Worker wk1234",
      masked_phone: "+31 6 **** 1234",
      state: "open",
      assignee: null,
      summary: "Legacy numeric fake mask provenance check",
    },
    {
      case_id: tgFakePhone,
      conversation_id: "conv_tg_fake_phone",
      channel: "Telegram",
      worker_ref: "worker:tg_9999000011112222",
      display_name: "Worker 112222",
      masked_phone: "+31 6 **** 4821",
      state: "open",
      assignee: null,
      summary: "Telegram with fake phone provenance check",
    },
  ]);

  const listHtml = mounted.getListHtml();
  const listText = visibleText(listHtml);
  assert.equal(listText.includes("··aque"), false, "Must never slice 'aque' from Telegram (opaque)");
  assert.equal(listText.includes("··rker"), false, "Must never slice 'rker' from +31 6 **** rker");
  assert.equal(listText.includes("+31 6 **** rker"), false);
  assert.equal(listText.includes("Telegram (opaque)"), false);
  assert.equal(listText.includes(rawSynthPhone), false, "Must never show raw unmasked phone");
  assert.equal(listText.includes("Worker ··4821"), true, "Genuine masked phone keeps last-4 digits disambiguator");
  assert.equal(listText.includes("Worker ··1234"), false, "Legacy numeric fake mask (+31 6 **** 1234 for wk1234) must be rejected");

  const cardName = (html: string, id: string) => {
    const idx = html.indexOf(`data-id="${id}"`);
    assert.notEqual(idx, -1);
    const m = html.slice(idx, idx + 800).match(/<b class="dk-card-name">([^<]+)<\/b>/);
    assert.ok(m);
    return m[1]!.trim();
  };
  const nTg1 = cardName(listHtml, tg1);
  const nTg2 = cardName(listHtml, tg2);
  const nWaBad = cardName(listHtml, waBad);
  const nEmpty = cardName(listHtml, emptyCase);
  const nLegacyNum = cardName(listHtml, legacyNumFake);
  const nTgFake = cardName(listHtml, tgFakePhone);
  for (const [label, got] of [
    ["tg1", nTg1],
    ["tg2", nTg2],
    ["waBad", nWaBad],
    ["empty", nEmpty],
    ["legacyNum", nLegacyNum],
    ["tgFake", nTgFake],
  ] as const) {
    assert.match(got, /^Worker #[0-9A-F]{16,}$/, `Expected 16+ hex tag for ${label}, got "${got}"`);
  }
  const distinct = new Set([nTg1, nTg2, nWaBad, nEmpty, nLegacyNum, nTgFake]);
  assert.equal(distinct.size, 6, "All 6 distinct opaque/legacy workers must have distinct 16+ hex labels");

  // Search by 16+ hex tag finds the matching Telegram case
  mounted.setSearch(nTg2.split(" ")[1]!);
  const filteredCols = extractColumns(mounted.getListHtml());
  assert.deepEqual(filteredCols.unassigned?.cardIds, [tg2]);
  mounted.setSearch("");

  // Opening Telegram opaque case uses Channel label (not Phone) and "Telegram (ID hidden)"
  await mounted.openCase(tg1);
  const tgHtml = mounted.getCaseHtml();
  assert.equal(tgHtml.includes("<dt>Channel</dt><dd>Telegram (ID hidden)</dd>"), true);
  assert.equal(tgHtml.includes("<dt>Phone</dt>"), false);
  assert.equal(visibleText(tgHtml).includes("Telegram (opaque)"), false);
  assert.equal(visibleText(tgHtml).includes(nTg1), true);

  // Opening Telegram case with fake numeric phone STILL uses Channel label (never Phone)
  await mounted.openCase(tgFakePhone);
  const tgFakeHtml = mounted.getCaseHtml();
  assert.equal(tgFakeHtml.includes("<dt>Channel</dt><dd>Telegram (ID hidden)</dd>"), true);
  assert.equal(tgFakeHtml.includes("<dt>Phone</dt>"), false);
  assert.equal(tgFakeHtml.includes("4821"), false);

  // Opening WhatsApp legacy numeric fake mask uses Channel label (never Phone)
  await mounted.openCase(legacyNumFake);
  const legacyNumHtml = mounted.getCaseHtml();
  assert.equal(legacyNumHtml.includes("<dt>Channel</dt><dd>WhatsApp (number hidden)</dd>"), true);
  assert.equal(legacyNumHtml.includes("<dt>Phone</dt>"), false);
  assert.equal(legacyNumHtml.includes("+31 6 **** 1234"), false);

  // Opening WhatsApp legacy broken mask uses Channel label (not Phone) and "WhatsApp (number hidden)"
  await mounted.openCase(waBad);
  const waBadHtml = mounted.getCaseHtml();
  assert.equal(waBadHtml.includes("<dt>Channel</dt><dd>WhatsApp (number hidden)</dd>"), true);
  assert.equal(waBadHtml.includes("<dt>Phone</dt>"), false);
  assert.equal(visibleText(waBadHtml).includes("··rker"), false);
  assert.equal(visibleText(waBadHtml).includes("**** rker"), false);

  // Opening WhatsApp raw phone leak never displays raw phone
  await mounted.openCase(waRaw);
  const waRawHtml = mounted.getCaseHtml();
  assert.equal(waRawHtml.includes(rawSynthPhone), false);
  assert.equal(waRawHtml.includes("<dt>Channel</dt><dd>WhatsApp (number hidden)</dd>"), true);

  // Opening genuine masked phone keeps Phone label and "+31 6 **** 4821"
  await mounted.openCase(waGood);
  const waGoodHtml = mounted.getCaseHtml();
  assert.equal(waGoodHtml.includes("<dt>Phone</dt><dd>+31 6 **** 4821</dd>"), true);

  // Opening empty profile case uses Channel label (not Phone) and renders cleanly with zero broken mask
  await mounted.openCase(emptyCase);
  const emptyHtml = mounted.getCaseHtml();
  assert.equal(emptyHtml.includes("<dt>Channel</dt><dd>Telegram (ID hidden)</dd>"), true);
  assert.equal(emptyHtml.includes("<dt>Phone</dt>"), false);
  assert.equal(visibleText(emptyHtml).includes(nEmpty), true);

  // Switch to NL and confirm Dutch Kanaal/Telefoon labels + Medewerker #16HEX
  mounted.setLang("nl");
  const nlList = mounted.getListHtml();
  assert.equal(visibleText(nlList).includes("··aque"), false);
  assert.equal(visibleText(nlList).includes("··rker"), false);
  assert.match(cardName(nlList, tg1), /^Medewerker #[0-9A-F]{16,}$/);
  assert.match(cardName(nlList, emptyCase), /^Medewerker #[0-9A-F]{16,}$/);
  assert.equal(cardName(nlList, waGood), "Medewerker ··4821", "Bare display_name 'Worker' must localize to 'Medewerker' in NL");
  await mounted.openCase(tg1);
  assert.equal(mounted.getCaseHtml().includes("<dt>Kanaal</dt><dd>Telegram (ID afgeschermd)</dd>"), true);
  assert.equal(mounted.getCaseHtml().includes("<dt>Telefoon</dt>"), false);
  await mounted.openCase(waBad);
  assert.equal(mounted.getCaseHtml().includes("<dt>Kanaal</dt><dd>WhatsApp (nummer afgeschermd)</dd>"), true);
  await mounted.openCase(emptyCase);
  assert.equal(mounted.getCaseHtml().includes("<dt>Kanaal</dt><dd>Telegram (ID afgeschermd)</dd>"), true);
  await mounted.openCase(waGood);
  assert.equal(mounted.getCaseHtml().includes("<dt>Telefoon</dt><dd>+31 6 **** 4821</dd>"), true);

  // Board render check: 200 sequential opaque workers render 200 distinct 16+ hex tags on the board
  const bulkSpecs: CaseSpec[] = Array.from({ length: 200 }, (_, idx) => ({
    case_id: `88880000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
    conversation_id: idx % 2 === 0 ? `conv_tg_bulk_${idx}` : `conv_waha_bulk_${idx}`,
    channel: idx % 2 === 0 ? "Telegram" : "WhatsApp",
    worker_ref: idx % 2 === 0 ? `worker:tg_bulk_${idx}` : `worker:waha_bulk_${idx}`,
    display_name: "Worker",
    masked_phone: "",
    state: "open",
    assignee: null,
    summary: `Bulk collision test ${idx}`,
  }));
  const bulkMounted = await mountBoard(bulkSpecs);
  const bulkHtml = bulkMounted.getListHtml();
  const bulkNames = [...bulkHtml.matchAll(/<b class="dk-card-name">([^<]+)<\/b>/g)].map((m) => m[1]!.trim());
  assert.equal(bulkNames.length, 200);
  for (const name of bulkNames) {
    assert.match(name, /^Worker #[0-9A-F]{16,}$/);
  }
  assert.equal(new Set(bulkNames).size, 200, "200 sequential workers must produce 200 distinct 16+ hex tags with 0 collisions");

  // Large-sample collision test: 100,000 distinct refs through desk/desk.js's real opaqueWorkerCode (exceeds 32-bit birthday bound 65,536)
  const deskJsSource = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const fnMatch = deskJsSource.match(/function opaqueWorkerCode\(ref\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(fnMatch, "Expected opaqueWorkerCode(ref) definition in desk/desk.js");
  const realOpaqueWorkerCode = vm.runInNewContext(`(${fnMatch[0]})`, { Math, String }) as (ref: string) => string;

  const SAMPLE_SIZE = 100_000;
  const seenTags = new Set<string>();
  for (let i = 0; i < SAMPLE_SIZE; i += 1) {
    const ref =
      i % 4 === 0
        ? `worker:tg_${i.toString(16).padStart(24, "0")}`
        : i % 4 === 1
          ? `worker:waha_${i.toString(16).padStart(24, "0")}`
          : i % 4 === 2
            ? `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`
            : `worker:tg_seq_${i}`;
    const tag = realOpaqueWorkerCode(ref);
    assert.match(tag, /^[0-9A-F]{16,}$/, `Expected 16+ hex tag for ${ref}, got "${tag}"`);
    seenTags.add(tag);
  }
  assert.equal(seenTags.size, SAMPLE_SIZE, `Expected 0 collisions across ${SAMPLE_SIZE} distinct worker refs`);
  assert.equal(
    realOpaqueWorkerCode("worker:tg_e84c948d0c891cebd52ab171"),
    realOpaqueWorkerCode("worker:tg_e84c948d0c891cebd52ab171"),
    "opaqueWorkerCode must be strictly deterministic",
  );
  assert.equal(realOpaqueWorkerCode(""), "");
  assert.equal(realOpaqueWorkerCode("   "), "");
});
