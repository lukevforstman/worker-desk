// Bug fix regression tests for slug=back-to-bot-fails:
//   - Back to bot button gating when conversation.open_case_count > 0 vs === 0 (EN & NL)
//   - Friendly error mapping for 409 unresolved_cases_exist and not_in_human_mode (EN & NL, never generic)
//   - Unsaved category placeholder option + missing required field warning + onchange save for intake (EN & NL)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

interface MockApiCall {
  url: string;
  method: string;
  body?: unknown;
}

function loadDeskUi(opts: {
  lang: "en" | "nl";
  caseItem: Record<string, unknown>;
  caseDetail: Record<string, unknown>;
  handbackResponse?: { status: number; body: Record<string, unknown> };
  triagePatchResponse?: { status: number; body: Record<string, unknown> };
}) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");

  const calls: MockApiCall[] = [];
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
    "dkBanner", "dkBannerClose", "dkKillSwitch", "dkControlsBtn", "dkControlsDrawer",
    "dkCloseModal", "dkReasonModal", "dkDuty", "dkDutyLbl",
    "dkMe", "dkToday", "dkSide", "dkList", "dkCase", "dkMenuBtn",
    "dkThemeBtn", "dkLogout", "dkPal", "dkPalIn", "dkPalList", "dkCmdBtn",
    "dkPhoneTabs", "dkAutosaveLbl",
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

  const apiHandler = async (url: string, init?: { method?: string; body?: string }) => {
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
        counts: { open: 0, claimed: 1, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
        cases: [opts.caseItem],
        tasks: [],
        staff_directory: [
          { actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1 },
        ],
        controlled_tags: [],
        templates: [],
        unknown_replies: [],
      });
    }
    if (url.endsWith("/handback") && method === "POST") {
      const r = opts.handbackResponse ?? { status: 200, body: { ok: true } };
      return jsonResp(r.body, r.status);
    }
    if (url.endsWith("/triage") && method === "PATCH") {
      const r = opts.triagePatchResponse ?? { status: 200, body: { ok: true } };
      return jsonResp(r.body, r.status);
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

  return { elements, calls, langButtons };
}

function makeFixture(overrides: {
  caseState?: "claimed" | "resolved";
  openCaseCount?: number;
  categorySaved?: boolean;
  savedCategory?: string | null;
}) {
  const caseId = "d8fd1e16-449d-4472-8000-000000000001";
  const convId = "conv_tg_54c8716e96abcdef";
  const caseState = overrides.caseState ?? "claimed";
  const openCaseCount = overrides.openCaseCount ?? (caseState === "resolved" ? 0 : 1);
  const categorySaved = overrides.categorySaved ?? false;
  const savedCategory = overrides.savedCategory ?? (categorySaved ? "intake" : null);

  const caseItem = {
    case_id: caseId,
    conversation_id: convId,
    channel: "Telegram",
    worker_ref: "worker:tg_0123456789abcdef",
    sup_id: "SUP-11",
    queue: "intake",
    visibility: "queue",
    severity: "routine",
    state: caseState,
    assignee: caseState === "resolved" ? null : "staff-joost",
    version: 1,
    created_at: "2026-12-26T12:00:00.000Z",
    next_update_due: null,
    reopen_count: 0,
    outcome: caseState === "resolved" ? { code: "answered", confirmed_by: "staff-joost", confirmed_at: "2026-12-26T12:10:00.000Z" } : null,
    history: [],
    automation_state: "human",
    automation_version: 1,
    last_inbound_at: "2026-12-26T12:02:00.000Z",
    within_24h_window: true,
    window_closes_at: null,
    window_status: "open",
    window_remaining_minutes: null,
    pending_auto_reply: false,
    attachment_present: false,
    preview: "Question about work",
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
      worker_ref: "worker:tg_0123456789abcdef",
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

  const caseDetail = {
    case: { ...caseItem },
    conversation: {
      conversation_id: convId,
      channel: "Telegram",
      automation_state: "human",
      automation_version: 1,
      open_case_count: openCaseCount,
      first_contact_disclosed_at: "2026-12-14T20:31:18.000Z",
      last_inbound_at: "2026-12-26T15:26:49.000Z",
      within_24h_window: true,
      window_closes_at: null,
      window_status: "open",
      window_remaining_minutes: null,
    },
    triage: {
      case_id: caseId,
      category: "intake",
      category_saved: categorySaved,
      saved_category: savedCategory,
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
      updated_at: "2026-12-26T12:00:00.000Z",
    },
    worker_profile: caseItem.worker_profile,
    case_events: [],
    tasks: [],
    suggested_assignee: null,
    staff_directory: [
      { actor: "staff-joost", display_name: "Joost", allowed_queues: ["intake", "operations", "payroll", "safety"], open_load: 1 },
    ],
    controlled_tags: [],
    templates: [],
    active_viewers: [],
    timeline: [],
  };

  return { caseId, convId, caseItem, caseDetail };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

test("Back to bot is disabled with EN/NL tooltip while open_case_count > 0, and enabled when 0", async () => {
  for (const lang of ["en", "nl"] as const) {
    const openFix = makeFixture({ caseState: "claimed", openCaseCount: 1, categorySaved: false });
    const uiOpen = loadDeskUi({ lang, caseItem: openFix.caseItem, caseDetail: openFix.caseDetail });
    await flushMicrotasks();
    if (lang === "nl") {
      uiOpen.langButtons[1]!.onclick?.();
      await flushMicrotasks();
    }

    const dkList = uiOpen.elements.get("#dkList")!;
    (dkList.onclick as (e: unknown) => void)({
      target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: openFix.caseId } } : null) },
    });
    await flushMicrotasks();

    const htmlOpen = String(uiOpen.elements.get("#dkCase")!.innerHTML);
    // FR-006: Disabled standalone Back to bot is hidden while open_case_count > 0
    assert.doesNotMatch(htmlOpen, /data-act="handback"/, `[${lang}] Standalone Back to bot must be hidden while open_case_count > 0`);

    // FR-007: Opening Close case modal offers unchecked-by-default handback opt-in when open_case_count === 1
    const dkCase = uiOpen.elements.get("#dkCase")!;
    (dkCase.onclick as (e: unknown) => void)({
      target: {
        closest: (sel: string) =>
          sel === "[data-act]" ? { dataset: { act: "toggleResolve" } } : null,
      },
    });
    await flushMicrotasks();
    const closeModalHtml = String(uiOpen.elements.get("#dkCloseModal")!.innerHTML);
    assert.match(closeModalHtml, /id="dkCloseHandback"/, `[${lang}] Close modal must offer opt-in handback checkbox when open_case_count === 1`);
    assert.doesNotMatch(closeModalHtml, /id="dkCloseHandback"[^>]*checked/, `[${lang}] Handback checkbox must default unchecked`);
    assert.equal(
      uiOpen.calls.filter((c) => c.url.endsWith("/handback")).length,
      0,
      `[${lang}] Opening Close modal must not fire POST /handback`,
    );

    // Once resolved with open_case_count === 0, Back to bot is enabled and fires POST /handback
    const resFix = makeFixture({ caseState: "resolved", openCaseCount: 0, categorySaved: true });
    const uiRes = loadDeskUi({ lang, caseItem: resFix.caseItem, caseDetail: resFix.caseDetail });
    await flushMicrotasks();
    if (lang === "nl") {
      uiRes.langButtons[1]!.onclick?.();
      await flushMicrotasks();
    }
    (uiRes.elements.get("#dkList")!.onclick as (e: unknown) => void)({
      target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: resFix.caseId } } : null) },
    });
    await flushMicrotasks();

    const htmlRes = String(uiRes.elements.get("#dkCase")!.innerHTML);
    assert.match(htmlRes, /data-act="handback"/);
    assert.doesNotMatch(htmlRes, /data-act="handback"[^>]*disabled/, `[${lang}] Back to bot must be enabled when open_case_count === 0`);

    (uiRes.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
      target: {
        closest: (sel: string) =>
          sel === "[data-act]" ? { dataset: { act: "handback" }, disabled: false } : null,
      },
    });
    await flushMicrotasks();
    assert.equal(
      uiRes.calls.filter((c) => c.url.endsWith("/handback") && c.method === "POST").length,
      1,
      `[${lang}] Enabled Back to bot must fire POST /handback`,
    );
  }
});

test("friendlyError maps 409 unresolved_cases_exist and not_in_human_mode cleanly in EN and NL (never generic)", async () => {
  for (const [errCode, enRegex, nlRegex] of [
    ["unresolved_cases_exist", /Close all open cases.*handing back/i, /Sluit eerst alle open meldingen.*bot/i],
    ["not_in_human_mode", /already handled by the bot/i, /al door de bot/i],
  ] as const) {
    for (const lang of ["en", "nl"] as const) {
      const fix = makeFixture({ caseState: "resolved", openCaseCount: 0, categorySaved: true });
      const ui = loadDeskUi({
        lang,
        caseItem: fix.caseItem,
        caseDetail: fix.caseDetail,
        handbackResponse: { status: 409, body: { error: errCode } },
      });
      await flushMicrotasks();
      if (lang === "nl") {
        ui.langButtons[1]!.onclick?.();
        await flushMicrotasks();
      }
      (ui.elements.get("#dkList")!.onclick as (e: unknown) => void)({
        target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: fix.caseId } } : null) },
      });
      await flushMicrotasks();

      // Simulate stale tab clicking enabled Back to bot and receiving 409
      (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
        target: {
          closest: (sel: string) =>
            sel === "[data-act]" ? { dataset: { act: "handback" }, disabled: false } : null,
        },
      });
      await flushMicrotasks();

      const bannerHtml = String(ui.elements.get("#dkBanner")!.innerHTML);
      assert.doesNotMatch(bannerHtml, /Something went wrong|Er ging iets mis/i, `[${lang}/${errCode}] Must not show generic error`);
      assert.match(bannerHtml, lang === "en" ? enRegex : nlRegex, `[${lang}/${errCode}] Must show specific localized error`);
    }
  }
});

test("unsaved category shows placeholder option + missing Category warning in Close case drawer and saves intake on change (EN & NL)", async () => {
  for (const lang of ["en", "nl"] as const) {
    const fix = makeFixture({ caseState: "claimed", openCaseCount: 1, categorySaved: false, savedCategory: null });
    const ui = loadDeskUi({ lang, caseItem: fix.caseItem, caseDetail: fix.caseDetail });
    await flushMicrotasks();
    if (lang === "nl") {
      ui.langButtons[1]!.onclick?.();
      await flushMicrotasks();
    }
    (ui.elements.get("#dkList")!.onclick as (e: unknown) => void)({
      target: { closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: fix.caseId } } : null) },
    });
    await flushMicrotasks();

    // Open the Close case drawer
    const dkCase = ui.elements.get("#dkCase")!;
    (dkCase.onclick as (e: unknown) => void)({
      target: {
        closest: (sel: string) =>
          sel === "[data-act]" ? { dataset: { act: "toggleResolve" } } : null,
      },
    });
    await flushMicrotasks();

    const html = String(dkCase.innerHTML);
    // 1. Category select renders an explicit unsaved placeholder option selected & does NOT pre-select intake
    const placeholder = lang === "en" ? "Choose topic…" : "Kies onderwerp…";
    assert.ok(html.includes(`<option value="" selected disabled>${placeholder}</option>`), `[${lang}] Must render unsaved category placeholder`);
    assert.doesNotMatch(html, /<option value="intake"\s+selected>/, `[${lang}] Must NOT pre-select inferred intake when category_saved is false`);

    // 2. Close case modal lists Topic / Onderwerp as a missing required field
    const missingLabel = lang === "en" ? "Topic" : "Onderwerp";
    const closeModalHtml = String(ui.elements.get("#dkCloseModal")!.innerHTML);
    assert.match(closeModalHtml, new RegExp(`dk-privacy-note[^>]*>[^<]*<b>[^<]*${missingLabel}`, "i"), `[${lang}] Close modal must warn Topic/Onderwerp is missing`);

    // 3. Selecting "intake" triggers PATCH /api/cases/:id/triage with { category: "intake" }
    (dkCase.onchange as (e: unknown) => void)({
      target: {
        closest: (sel: string) =>
          sel === "[data-triage]" ? { dataset: { triage: "category" }, type: "select-one", value: "intake" } : null,
      },
    });
    await flushMicrotasks();
    const triagePatch = ui.calls.find((c) => c.url === `/api/cases/${fix.caseId}/triage` && c.method === "PATCH");
    assert.ok(triagePatch, `[${lang}] Choosing intake must fire PATCH /triage`);
    assert.deepEqual(triagePatch.body, { category: "intake" });
  }
});
