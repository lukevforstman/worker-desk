// Bug fix regression tests for slug=admin-chat-mirror-ui-backend (Slice 2):
//   - P0-2: First-contact disclosure, /start, and STOP opt-out notices render in timeline (EN & NL)
//   - P1-2: Bot reply kinds (faq, safety, follow_up, acknowledgment, disclosure, optout), faq_card_id,
//           decision_source (rules/model), error_code, attachment_present display, and distinct Bot vs Staff CSS
//   - P1-1: Date dividers across multi-day chats, case dividers + clickable sibling case links,
//           auto-scroll to latest message, deterministic order helper, and cross-case Retry guard.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function loadDeskSlice2Harness(opts: {
  lang?: "en" | "nl";
  caseDetail: Record<string, unknown>;
  caseItem: Record<string, unknown>;
  siblingCaseItem?: Record<string, unknown>;
}) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");

  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const elements = new Map<string, Record<string, unknown>>();
  const convBox = { scrollTop: 0, scrollHeight: 1420 };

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
      contains() { return false; },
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
    "dkPhoneTabs", "dkAutosaveLbl", "dkAdminGuard",
  ]) {
    makeEl(id);
  }

  const langButtons = [
    { dataset: { lang: "en" }, setAttribute() {}, onclick: null as (() => void) | null },
    { dataset: { lang: "nl" }, setAttribute() {}, onclick: null as (() => void) | null },
  ];

  const documentObj = {
    documentElement: { lang: opts.lang ?? "en", dataset: {} as Record<string, string> },
    activeElement: null,
    body: { addEventListener() {} },
    querySelector(sel: string) {
      if (sel === "#dkBoardWrap" || sel === "#dkReconBtn") return null;
      if (sel === ".dk-conv") return convBox;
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
    return { ok: status >= 200 && status < 300, status, text: async () => body, json: async () => data };
  };

  const cases = opts.siblingCaseItem ? [opts.caseItem, opts.siblingCaseItem] : [opts.caseItem];
  const fetchMock = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body: parsedBody });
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
        counts: { open: 1, claimed: 0, waiting: 0, resolved: 1, overdue: 0, unknown_outbox: 0 },
        cases,
        tasks: [],
        staff_directory: [{ actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1 }],
        controlled_tags: [],
        templates: [],
        unknown_replies: [],
      });
    }
    if (url === "/api/faqs") {
      return jsonResp({ cards: [], conflicts: [], servable_count: 35, total_count: 35 });
    }
    if (url.startsWith("/api/cases/")) {
      return jsonResp(opts.caseDetail);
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
  return { elements, calls, langButtons, convBox };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

function makeRichMultiCaseDetail() {
  const case1Id = "case-1-old";
  const case2Id = "case-2-new";
  const convId = "conv_tg_synth_mirror_01";
  const workerProfile = {
    worker_ref: "worker:tg_synth_mirror_01",
    environment: "staging",
    display_name: "Worker",
    language: "en",
    masked_phone: "",
    site_code: null,
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  };
  const caseItem = {
    case_id: case2Id,
    conversation_id: convId,
    channel: "Telegram",
    worker_ref: workerProfile.worker_ref,
    sup_id: "SUP-11",
    queue: "intake",
    visibility: "queue",
    severity: "routine",
    state: "claimed",
    assignee: "staff-joost",
    version: 1,
    created_at: "2026-12-26T16:32:41.144Z",
    next_update_due: null,
    reopen_count: 0,
    outcome: null,
    history: [],
    automation_state: "human",
    automation_version: 2,
    last_inbound_at: "2026-12-26T16:32:41.137Z",
    within_24h_window: true,
    window_closes_at: null,
    window_status: "open",
    window_remaining_minutes: null,
    pending_auto_reply: false,
    attachment_present: true,
    preview: "New message on Dec 26",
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
    worker_profile: workerProfile,
  };
  const siblingCaseItem = {
    ...caseItem,
    case_id: case1Id,
    state: "resolved",
    assignee: null,
    created_at: "2026-12-14T20:31:18.538Z",
    outcome: { code: "answered", confirmed_by: "staff-joost", confirmed_at: "2026-12-26T16:31:00.000Z" },
    preview: "Old message on Dec 14",
  };

  const caseDetail = {
    case: { ...caseItem },
    conversation: {
      conversation_id: convId,
      channel: "Telegram",
      automation_state: "human",
      automation_version: 2,
      open_case_count: 1,
      first_contact_disclosed_at: "2026-12-14T20:31:18.550Z",
      last_inbound_at: "2026-12-26T16:32:41.137Z",
      within_24h_window: true,
      window_closes_at: null,
      window_status: "open",
      window_remaining_minutes: null,
    },
    sibling_cases: [
      { case_id: case1Id, state: "resolved", queue: "intake", sup_id: "SUP-11", created_at: "2026-12-14T20:31:18.538Z", is_current: false },
      { case_id: case2Id, state: "claimed", queue: "intake", sup_id: "SUP-11", created_at: "2026-12-26T16:32:41.144Z", is_current: true },
    ],
    triage: {
      case_id: case2Id,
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
      updated_at: "2026-12-26T16:32:41.144Z",
    },
    worker_profile: workerProfile,
    case_events: [],
    tasks: [],
    suggested_assignee: null,
    staff_directory: [{ actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1 }],
    controlled_tags: [],
    templates: [],
    active_viewers: [],
    intake_summary: null,
    timeline: [
      { id: "tg-start-101", kind: "start_command", at: "2026-12-14T20:31:10.000Z", actor: "Worker", body: "/start", case_id: null },
      { id: "notice-disclosure", kind: "disclosure", at: "2026-12-14T20:31:18.550Z", actor: "system", body: "Hello, this is Flextalent4U Worker Help — a test channel.", state: "accepted", case_id: null },
      { id: "ev-1", kind: "worker", at: "2026-12-14T20:31:18.520Z", actor: "Worker", body: "First question on Dec 14", text_ref: "text_ref:1", attachment_present: false, case_id: case1Id },
      { id: "stf-1", reply_id: "33333333-3333-4333-8333-333333333333", kind: "staff_reply", at: "2026-12-14T21:52:18.624Z", actor: "staff-joost", body: "Failed staff reply on Case 1", state: "failed", retry_of: null, provider_message_id: null, case_id: case1Id },
      { id: "ev-att", kind: "worker", at: "2026-12-17T00:01:39.191Z", actor: "Worker", body: "", text_ref: null, attachment_present: true, message_type: "image", case_id: case1Id },
      { id: "sys-faq", kind: "faq", at: "2026-12-26T15:26:49.700Z", actor: "system", body: "Your payslip is in Flexportal.", state: "failed", faq_card_id: "FAQ-PAYSLIP-LOCATION", decision_source: "rules", error_code: "400", provider_message_id: null, case_id: null },
      { id: "ev-2", kind: "worker", at: "2026-12-26T16:32:41.137Z", actor: "Worker", body: "Urgent question on Dec 26", text_ref: "text_ref:2", attachment_present: false, case_id: case2Id },
      { id: "sys-safety", kind: "safety", at: "2026-12-26T16:32:41.140Z", actor: "system", body: "Call 112 immediately if anyone is in danger.", state: "accepted", decision_source: "rules", error_code: null, case_id: case2Id },
      { id: "sys-follow", kind: "follow_up", at: "2026-12-26T16:32:41.144Z", actor: "system", body: "Which week is affected?", state: "accepted", decision_source: "rules", error_code: null, case_id: case2Id },
      { id: "cmd-stop", kind: "worker_command", at: "2026-12-26T16:35:00.000Z", actor: "Worker", body: "STOP", case_id: null },
      { id: "notice-optout", kind: "optout", at: "2026-12-26T16:35:00.001Z", actor: "system", body: "You will no longer receive messages.", state: "accepted", case_id: null },
    ],
    audits: [],
  };
  return { case1Id, case2Id, caseItem, siblingCaseItem, caseDetail };
}

test("Slice 2 UI: renders date dividers, case dividers, sibling links, disclosure/start/STOP, safety/follow_up/faq_card/source/error, attachment display, distinct bot vs staff classes, and auto-scrolls to latest (EN & NL)", async () => {
  const deskCss = readFileSync(new URL("../../desk/desk.css", import.meta.url), "utf8");
  assert.match(deskCss, /\.dk-b\.bot\b/, "CSS must style bot bubbles distinctly from staff_reply");
  assert.match(deskCss, /\.dk-b\.safety\b/, "CSS must highlight safety bubbles");
  assert.match(deskCss, /\.dk-date-sep\b/, "CSS must style date dividers");
  assert.match(deskCss, /\.dk-case-sep\b/, "CSS must style case boundary dividers");

  for (const lang of ["en", "nl"] as const) {
    const fix = makeRichMultiCaseDetail();
    const ui = loadDeskSlice2Harness({
      lang,
      caseItem: fix.caseItem,
      siblingCaseItem: fix.siblingCaseItem,
      caseDetail: fix.caseDetail,
    });
    await flush();
    if (lang === "nl") {
      ui.langButtons[1]!.onclick?.();
      await flush();
    }

    (ui.elements.get("#dkList")!.onclick as (e: unknown) => void)({
      target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: fix.case2Id } } : null) },
    });
    await flush();

    const html = String(ui.elements.get("#dkCase")!.innerHTML);

    // 1. Auto-scroll to latest message
    assert.equal(ui.convBox.scrollTop, ui.convBox.scrollHeight, `[${lang}] Opening case must auto-scroll .dk-conv to latest message`);

    // 2. Date dividers across Dec 14, Dec 17, Dec 26 (>= 3 separators)
    const dateSepCount = (html.match(/class="dk-date-sep"/g) || []).length;
    assert.ok(dateSepCount >= 3, `[${lang}] Expected >= 3 date dividers across Dec 14/17/26, got ${dateSepCount}`);

    // 3. Sibling cases bar + clickable link to sibling Case 1
    assert.match(html, /data-sibling-cases/, `[${lang}] Must render sibling cases bar for multi-case conversations`);
    assert.match(html, new RegExp(`data-open-case="${fix.case1Id}"`), `[${lang}] Must include clickable link to sibling case`);

    // 4. Case boundary dividers
    assert.match(html, new RegExp(`data-case-sep="${fix.case1Id}"`), `[${lang}] Must render case boundary divider for Case 1`);
    assert.match(html, new RegExp(`data-case-sep="${fix.case2Id}"`), `[${lang}] Must render case boundary divider for Case 2`);

    // 5. Disclosure, /start, STOP, opt-out rendered
    assert.match(html, /dk-b[^"]*disclosure/, `[${lang}] Must render disclosure bubble`);
    assert.match(html, /dk-b[^"]*start_command/, `[${lang}] Must render /start command marker`);
    assert.match(html, /dk-b[^"]*worker_command/, `[${lang}] Must render STOP command marker`);
    assert.match(html, /dk-b[^"]*optout/, `[${lang}] Must render opt-out bot notice`);

    // 6. Bot reply kinds preserved + faq_card_id + decision_source + error_code
    assert.match(html, /dk-b[^"]*bot[^"]*safety/, `[${lang}] Safety reply must carry bot + safety classes`);
    assert.match(html, /dk-b[^"]*bot[^"]*follow_up/, `[${lang}] Follow-up reply must carry bot + follow_up classes`);
    assert.match(html, /FAQ-PAYSLIP-LOCATION/, `[${lang}] FAQ bubble must surface faq_card_id`);
    assert.match(html, /400/, `[${lang}] Failed bot reply must surface error_code`);
    assert.match(html, lang === "en" ? /Rules/i : /Regels/i, `[${lang}] Bot reply must surface decision_source`);

    // 7. Attachment display (never raw "[Protected transcript unavailable]")
    assert.doesNotMatch(html, /Protected transcript unavailable/i, `[${lang}] Attachment event must not show raw unavailable fallback`);
    assert.match(html, lang === "en" ? /Attachment.*image/i : /Bijlage.*afbeelding/i, `[${lang}] Must render localized attachment label`);

    // 8. Cross-case Retry guard: failed staff_reply from Case 1 while viewing Case 2 must NOT offer Retry against Case 2
    assert.doesNotMatch(
      html,
      new RegExp(`data-retry="33333333-3333-4333-8333-333333333333"[^>]*data-case="${fix.case2Id}"`),
      `[${lang}] Cross-case failed reply must NOT bind Retry to the currently open sibling case`,
    );
    assert.match(
      html,
      new RegExp(`data-open-case="${fix.case1Id}"`),
      `[${lang}] Cross-case failed reply must point operator to open its owning case`,
    );

    // Clicking sibling case link opens Case 1 cleanly
    (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
      target: {
        closest: (sel: string) =>
          sel === "[data-open-case]" ? { dataset: { openCase: fix.case1Id } } : null,
      },
    });
    await flush();
    assert.ok(
      ui.calls.some((c) => c.url === `/api/cases/${fix.case1Id}`),
      `[${lang}] Clicking sibling case link must load /api/cases/${fix.case1Id}`,
    );
  }
});

test("Slice 2 backend helper: sortTimelineDeterministic orders same-millisecond events causally (start -> worker -> disclosure -> safety -> faq -> ack -> follow_up -> optout -> staff -> note)", async () => {
  const mod = await import("./desk-store.ts") as Record<string, unknown>;
  assert.equal(typeof mod.sortTimelineDeterministic, "function", "desk-store.ts must export sortTimelineDeterministic");
  const sortFn = mod.sortTimelineDeterministic as <T extends { id: string; kind: string; at: string }>(items: T[]) => T[];
  const ts = "2026-12-26T16:32:41.140Z";
  const shuffled = [
    { id: "n1", kind: "internal_note", at: ts },
    { id: "r1", kind: "staff_reply", at: ts },
    { id: "o1", kind: "optout", at: ts },
    { id: "fu1", kind: "follow_up", at: ts },
    { id: "a1", kind: "acknowledgment", at: ts },
    { id: "f1", kind: "faq", at: ts },
    { id: "s1", kind: "safety", at: ts },
    { id: "d1", kind: "disclosure", at: ts },
    { id: "w1", kind: "worker", at: ts },
    { id: "st1", kind: "start_command", at: ts },
  ];
  const sorted = sortFn(shuffled);
  assert.deepEqual(
    sorted.map((x) => x.kind),
    ["start_command", "worker", "disclosure", "safety", "faq", "acknowledgment", "follow_up", "optout", "staff_reply", "internal_note"],
  );

  // Spec 006 Slice 6B (T025): callback_solved sits deterministically between faq (4) and acknowledgment (5) at rank 4.5
  const withSolved = sortFn([
    { id: "a1", kind: "acknowledgment", at: ts },
    { id: "cb_solved:901", kind: "callback_solved", at: ts },
    { id: "f1", kind: "faq", at: ts },
  ]);
  assert.deepEqual(
    withSolved.map((x) => x.kind),
    ["faq", "callback_solved", "acknowledgment"],
    "TIMELINE_CAUSAL_RANK.callback_solved must be 4.5 (after faq, before acknowledgment)",
  );
});
