// Probe test for Worker Desk composer channel-aware labels (desk/desk.js).
// Executes the real desk/desk.js bundle in a minimal DOM sandbox and asserts
// the composer's frame label ("Worker sees this · <channel>") and reply placeholder for both
// Telegram and WhatsApp cases in EN and NL, verifying channel comes from
// case.channel itself (never guessed from conversation_id), and that the
// internal note mode says only staff see it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

type Channel = "Telegram" | "WhatsApp";

interface StubElement {
  id?: string;
  innerHTML: string;
  textContent: string;
  value: string;
  hidden: boolean;
  disabled: boolean;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => void;
  };
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  focus: () => void;
  onclick?: (e?: unknown) => void;
  onchange?: (e?: unknown) => void;
  oninput?: (e?: unknown) => void;
  onsubmit?: (e?: unknown) => void;
  onkeydown?: (e?: unknown) => void;
}

function makeEl(id?: string, dataset: Record<string, string> = {}): StubElement {
  const attrs: Record<string, string> = {};
  return {
    id,
    innerHTML: "",
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    dataset,
    attrs,
    classList: {
      add() {},
      remove() {},
      toggle() {},
    },
    setAttribute(k, v) {
      attrs[k] = v;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    focus() {},
  };
}

function makeCaseFixture(opts: {
  caseId: string;
  conversationId: string;
  channel?: Channel;
  windowStatus?: "open" | "closing_soon" | "closed";
  within24hWindow?: boolean;
  templates?: Array<Record<string, unknown>>;
}): { listItem: Record<string, unknown>; detail: Record<string, unknown> } {
  const nowIso = "2026-12-15T00:15:00.000Z";
  const windowStatus = opts.windowStatus ?? "open";
  const within24hWindow = opts.within24hWindow ?? true;
  const listItem: Record<string, unknown> = {
    case_id: opts.caseId,
    conversation_id: opts.conversationId,
    ...(opts.channel !== undefined ? { channel: opts.channel } : {}),
    worker_ref: "wk_synth_01",
    sup_id: "SUP-01",
    queue: "intake",
    visibility: "standard",
    severity: "normal",
    state: "claimed",
    assignee: "staff-joost",
    version: 2,
    priority: "normal",
    category: "general",
    due_at: null,
    next_action_text: null,
    next_action_type: "reply",
    waiting_on: "none",
    summary: "[SYNTHETIC] Channel composer probe",
    preview: "[SYNTHETIC] Channel composer probe",
    language: "en",
    tags: [],
    open_tasks_count: 0,
    window_status: windowStatus,
    window_remaining_minutes: windowStatus === "closed" ? 0 : 1200,
    worker_profile: {
      worker_ref: "wk_synth_01",
      display_name: "Synthetic Worker",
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
      case_id: opts.caseId,
      conversation_id: opts.conversationId,
      ...(opts.channel !== undefined ? { channel: opts.channel } : {}),
      worker_ref: "wk_synth_01",
      sup_id: "SUP-01",
      queue: "intake",
      visibility: "standard",
      severity: "normal",
      state: "claimed",
      assignee: "staff-joost",
      version: 2,
      next_update_due: null,
      reopen_count: 0,
      outcome: null,
      history: [],
    },
    conversation: {
      conversation_id: opts.conversationId,
      ...(opts.channel !== undefined ? { channel: opts.channel } : {}),
      automation_state: "human",
      automation_version: 2,
      first_contact_disclosed_at: nowIso,
      last_inbound_at: nowIso,
      within_24h_window: within24hWindow,
      window_closes_at: null,
      window_status: windowStatus,
      window_remaining_minutes: windowStatus === "closed" ? 0 : 1200,
    },
    triage: {
      priority: "normal",
      category: "general",
      due_at: null,
      next_action_text: "",
      next_action_type: "reply",
      waiting_on: "none",
      summary: "[SYNTHETIC] Channel composer probe",
      language: "en",
      tags: [],
      intake_fields: {},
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
    templates: opts.templates ?? [],
    active_viewers: [],
    timeline: [],
  };

  return { listItem, detail };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

async function renderComposerForCase(opts: {
  caseId: string;
  conversationId: string;
  channel?: Channel;
  windowStatus?: "open" | "closing_soon" | "closed";
  within24hWindow?: boolean;
  templates?: Array<Record<string, unknown>>;
}): Promise<{
  getCaseHtml: () => string;
  setLang: (lang: "en" | "nl") => void;
  setComposerMode: (mode: "reply" | "note") => void;
}> {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const fixture = makeCaseFixture(opts);

  const elements = new Map<string, StubElement>();
  const getOrCreate = (selector: string): StubElement => {
    const existing = elements.get(selector);
    if (existing) return existing;
    const el = makeEl(selector.startsWith("#") ? selector.slice(1) : undefined);
    elements.set(selector, el);
    return el;
  };

  const langBtnEn = makeEl(undefined, { lang: "en" });
  const langBtnNl = makeEl(undefined, { lang: "nl" });
  const langButtons = [langBtnEn, langBtnNl];

  const documentStub = {
    documentElement: { lang: "en", dataset: {} as Record<string, string> },
    querySelector: (sel: string) => {
      if (sel === "#dkFaqConflictJump" || sel === "#dkReconBtn") return null;
      return getOrCreate(sel);
    },
    querySelectorAll: (sel: string) => {
      if (sel === "[data-lang]") return langButtons;
      return [];
    },
    addEventListener: () => {},
  };

  const fetchStub = async (url: string) => {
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
        triage_counts: { all_open: 1, unassigned: 0, mine_due_today: 0, waiting: 0, overdue: 0, window_closing_4h: 0 },
        counts: { open: 0, waiting: 0, unknown_outbox: 0, all: 1, intake: 1, by_queue: { intake: 1 } },
        queue_counts: { all: 1, intake: 1 },
        cases: [fixture.listItem],
        task_desk: { overdue: [], today: [], tomorrow: [], later: [], waiting: [] },
        unknown_outbox: [],
      };
    } else if (url === `/api/cases/${encodeURIComponent(opts.caseId)}`) {
      payload = fixture.detail;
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

  // No case opens by itself: open this one from the board, like a moderator would.
  getOrCreate("#dkList").onclick?.({
    target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: opts.caseId } } : null) },
  });
  await flushMicrotasks();

  const caseBox = getOrCreate("#dkCase");
  return {
    getCaseHtml: () => caseBox.innerHTML,
    setLang: (lang) => {
      const btn = lang === "nl" ? langBtnNl : langBtnEn;
      btn.onclick?.();
    },
    setComposerMode: (mode) => {
      caseBox.onclick?.({
        target: {
          closest: (sel: string) => (sel === "[data-cmode]" ? { dataset: { cmode: mode } } : null),
        },
      });
    },
  };
}

function extractComposer(html: string): { replyTab: string; noteTab: string; frame: string; placeholder: string } {
  const replyMatch = html.match(/<button[^>]*data-cmode="reply"[^>]*>([^<]+)<\/button>/);
  const noteMatch = html.match(/<button[^>]*data-cmode="note"[^>]*>([^<]+)<\/button>/);
  const frameMatch = html.match(/<label class="dk-frame-lbl"[^>]*>(?:<i[^>]*><\/i>)?([^<]+)<\/label>/);
  const placeholderMatch = html.match(/<textarea[^>]*id="dkDraft"[^>]*placeholder="([^"]+)"/);
  assert.ok(replyMatch, "Expected reply composer tab button in rendered HTML");
  assert.ok(noteMatch, "Expected internal note tab button in rendered HTML");
  assert.ok(frameMatch, "Expected composer frame label in rendered HTML");
  assert.ok(placeholderMatch, "Expected #dkDraft textarea with placeholder in rendered HTML");
  return {
    replyTab: replyMatch[1]!,
    noteTab: noteMatch[1]!,
    frame: frameMatch[1]!,
    placeholder: placeholderMatch[1]!,
  };
}

function expectReply(c: ReturnType<typeof extractComposer>, lang: "en" | "nl", channel: Channel): void {
  if (lang === "en") {
    assert.equal(c.replyTab, "Reply to worker");
    assert.equal(c.noteTab, "Internal note");
    assert.equal(c.frame, `Worker sees this · ${channel}`);
    assert.equal(c.placeholder, `Write to the worker on ${channel}…`);
  } else {
    assert.equal(c.replyTab, "Antwoord aan medewerker");
    assert.equal(c.noteTab, "Interne notitie");
    assert.equal(c.frame, `Medewerker ziet dit · ${channel}`);
    assert.equal(c.placeholder, `Schrijf de medewerker via ${channel}…`);
  }
}

test("Composer channel label probe: Telegram case renders Telegram tab & placeholder in EN and NL (from case.channel, not conversation_id)", async () => {
  // Deliberately use a non-conv_tg_ conversation_id so channel MUST come from case.channel itself.
  const rendered = await renderComposerForCase({
    caseId: "case-tg-probe-01",
    conversationId: "conv_opaque_probe_01",
    channel: "Telegram",
  });

  // EN
  const enHtml = rendered.getCaseHtml();
  expectReply(extractComposer(enHtml), "en", "Telegram");
  assert.equal(enHtml.includes("WhatsApp"), false, "Telegram case must not mention WhatsApp in EN");

  // NL
  rendered.setLang("nl");
  const nlHtml = rendered.getCaseHtml();
  expectReply(extractComposer(nlHtml), "nl", "Telegram");
  assert.equal(nlHtml.includes("WhatsApp"), false, "Telegram case must not mention WhatsApp in NL");

  // Internal note mode says only the team sees it
  rendered.setComposerMode("note");
  const nlNote = extractComposer(rendered.getCaseHtml());
  assert.equal(nlNote.noteTab, "Interne notitie");
  assert.equal(nlNote.frame, "Alleen het team ziet dit");
  assert.equal(nlNote.placeholder, "Schrijf een notitie voor het team…");
});

test("Composer channel label probe: WhatsApp case renders WhatsApp tab & placeholder in EN and NL (from case.channel, not conversation_id)", async () => {
  // Deliberately use a conv_tg_-prefixed conversation_id with channel='WhatsApp' to prove case.channel takes precedence over ID prefix.
  const rendered = await renderComposerForCase({
    caseId: "case-wa-probe-01",
    conversationId: "conv_tg_ignored_when_channel_set",
    channel: "WhatsApp",
  });

  // EN
  const enHtml = rendered.getCaseHtml();
  expectReply(extractComposer(enHtml), "en", "WhatsApp");
  assert.equal(enHtml.includes("Telegram"), false, "WhatsApp case must not mention Telegram in EN");

  // NL
  rendered.setLang("nl");
  const nlHtml = rendered.getCaseHtml();
  expectReply(extractComposer(nlHtml), "nl", "WhatsApp");
  assert.equal(nlHtml.includes("Telegram"), false, "WhatsApp case must not mention Telegram in NL");

  // Internal note mode says only staff see it
  rendered.setLang("en");
  rendered.setComposerMode("note");
  const enNote = extractComposer(rendered.getCaseHtml());
  assert.equal(enNote.noteTab, "Internal note");
  assert.equal(enNote.frame, "Only staff see this");
  assert.equal(enNote.placeholder, "Write a note for the team…");
});

test("Codex Blocker 1(a) probe: case with NO channel + conv_tg_ conversation_id keeps WhatsApp composer label in EN and NL (no prefix inference)", async () => {
  const rendered = await renderComposerForCase({
    caseId: "case-no-ch-tg-prefix-01",
    conversationId: "conv_tg_no_channel_field_01",
    channel: undefined,
  });

  // EN
  const enHtml = rendered.getCaseHtml();
  expectReply(extractComposer(enHtml), "en", "WhatsApp");
  assert.equal(/Worker sees this · Telegram|on Telegram…/.test(enHtml), false, "Composer must not guess Telegram from the id prefix");

  // NL
  rendered.setLang("nl");
  const nlHtml = rendered.getCaseHtml();
  expectReply(extractComposer(nlHtml), "nl", "WhatsApp");
  assert.equal(/Medewerker ziet dit · Telegram|via Telegram…/.test(nlHtml), false);
});

test("Codex Blocker 2 probe: claimed Telegram case with closed-window flags preserves exact base gating (template panel shown, free-text hidden)", async () => {
  const rendered = await renderComposerForCase({
    caseId: "case-tg-closed-window-01",
    conversationId: "conv_opaque_closed_01",
    channel: "Telegram",
    windowStatus: "closed",
    within24hWindow: false,
    templates: [
      {
        template_id: "tpl-approved-01",
        template_name: "followup_check_in",
        language: "en",
        approved: true,
        body_preview: "Hello, checking in on your request.",
      },
    ],
  });

  // EN
  const enHtml = rendered.getCaseHtml();
  const enReplyMatch = enHtml.match(/<button[^>]*data-cmode="reply"[^>]*>([^<]+)<\/button>/);
  assert.ok(enReplyMatch);
  assert.equal(enReplyMatch[1], "Reply to worker");
  assert.equal(enHtml.includes('class="dk-pill p-ch-telegram">Telegram<'), true, "Header must name the Telegram channel");
  assert.equal(enHtml.includes('class="dk-tpl-box"'), true, "Closed-window Telegram case must show template panel exactly like base main");
  assert.equal(enHtml.includes('id="dkDraft"'), false, "Closed-window case must not render free-text #dkDraft textarea");

  // NL
  rendered.setLang("nl");
  const nlHtml = rendered.getCaseHtml();
  const nlReplyMatch = nlHtml.match(/<button[^>]*data-cmode="reply"[^>]*>([^<]+)<\/button>/);
  assert.ok(nlReplyMatch);
  assert.equal(nlReplyMatch[1], "Antwoord aan medewerker");
  assert.equal(nlHtml.includes('class="dk-tpl-box"'), true, "Closed-window Telegram case must show template panel in NL too");
  assert.equal(nlHtml.includes('id="dkDraft"'), false, "Closed-window case must not render free-text #dkDraft textarea in NL");
});
