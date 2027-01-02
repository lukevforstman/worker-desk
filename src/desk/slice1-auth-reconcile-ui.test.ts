// Bug fix regression tests for slug=admin-chat-mirror-ui-backend (Slice 1):
//   - P0-4: Admin session on Staff Desk (/) never renders blank shell or calls /api/cases;
//           shows EN/NL admin guard with /admin link + logout-to-staff action; admin login redirects to /admin.
//   - P0-4: 401 unauthenticated on any API action clears stale session and returns cleanly to login (EN & NL).
//   - P0-4: /admin header exposes Worker Desk link + POST /admin/logout form; admin.js remains strictly GET-only
//           and reloads /admin on 401.
//   - P0-5: Unconfirmed-reply reconciliation ("Mark as sent") requires non-empty provider_message_id input
//           before POST /api/replies/:id/reconcile (never omits it -> never hits 400 invalid_input).
//   - P2-1: EN/NL friendlyError mappings for unauthenticated, invalid_credentials, invalid_input,
//           invalid_transition, invalid_assignee, invalid_outcome_code, template_unapproved, channel_not_supported.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

interface MockCall {
  url: string;
  method: string;
  body?: unknown;
}

function loadDeskHarness(opts: {
  lang?: "en" | "nl";
  meResponse?: { status: number; body: Record<string, unknown> };
  loginResponse?: { status: number; body: Record<string, unknown> };
  casesResponse?: { status: number; body: Record<string, unknown> };
  reconcileResponse?: { status: number; body: Record<string, unknown> };
  actionResponse?: { status: number; body: Record<string, unknown> };
  pmidInputValue?: string;
}) {
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  const gdprJs = readFileSync(new URL("../../desk/faq-gdpr-rules.cjs", import.meta.url), "utf8");

  const calls: MockCall[] = [];
  const navigations: string[] = [];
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
    "dkBanner", "dkBannerClose", "dkKillSwitch", "dkControlsBtn", "dkControlsDrawer",
    "dkCloseModal", "dkReasonModal", "dkDuty", "dkDutyLbl",
    "dkMe", "dkToday", "dkSide", "dkList", "dkCase", "dkMenuBtn",
    "dkThemeBtn", "dkLogout", "dkPal", "dkPalIn", "dkPalList", "dkCmdBtn",
    "dkPhoneTabs", "dkAutosaveLbl", "dkAdminGuard",
  ]) {
    makeEl(id);
  }
  const reconPmidInput = { value: opts.pmidInputValue ?? "", focus() {} };

  const langButtons = [
    { dataset: { lang: "en" }, setAttribute() {}, onclick: null as (() => void) | null },
    { dataset: { lang: "nl" }, setAttribute() {}, onclick: null as (() => void) | null },
  ];

  const documentObj = {
    documentElement: { lang: opts.lang ?? "en", dataset: {} as Record<string, string> },
    activeElement: null,
    body: { addEventListener() {} },
    querySelector(sel: string) {
      if (sel === "#dkBoardWrap") return null;
      if (sel.startsWith("[data-recon-pmid=")) return reconPmidInput;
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

  let loggedOut = false;

  const fetchMock = async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body: parsedBody });

    if (url === "/api/auth/logout" && method === "POST") {
      loggedOut = true;
      return jsonResp({ ok: true }, 200);
    }
    if (url === "/api/auth/me") {
      if (loggedOut) return jsonResp({ error: "unauthenticated" }, 401);
      const r = opts.meResponse ?? {
        status: 200,
        body: {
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
        },
      };
      return jsonResp(r.body, r.status);
    }
    if (url === "/api/auth/login" && method === "POST") {
      const r = opts.loginResponse ?? { status: 401, body: { error: "invalid_credentials" } };
      return jsonResp(r.body, r.status);
    }
    if (url === "/api/cases") {
      const r = opts.casesResponse ?? {
        status: 200,
        body: {
          automation_control: { automation_enabled: true, version: 1 },
          counts: { open: 0, claimed: 0, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 0 },
          cases: [],
          tasks: [],
          staff_directory: [],
          controlled_tags: [],
          templates: [],
          unknown_replies: [],
        },
      };
      return jsonResp(r.body, r.status);
    }
    if (url === "/api/faqs") {
      return jsonResp({ cards: [], conflicts: [], servable_count: 0, total_count: 0 }, 200);
    }
    if (url.includes("/reconcile") && method === "POST") {
      const r = opts.reconcileResponse ?? { status: 200, body: { ok: true } };
      return jsonResp(r.body, r.status);
    }
    if (url === "/api/controls/automation" && method === "POST") {
      const r = opts.actionResponse ?? { status: 200, body: { ok: true } };
      return jsonResp(r.body, r.status);
    }
    return jsonResp({}, 200);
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
    location: {
      hash: "",
      pathname: "/",
      search: "",
      assign(target: string) { navigations.push(target); },
      reload() { navigations.push("RELOAD"); },
    },
    addEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(gdprJs, ctx);
  vm.runInContext(deskJs, ctx);

  return { elements, calls, langButtons, navigations, reconPmidInput };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

const ADMIN_ACCOUNT = {
  username: "synth-admin",
  actor: "desk-admin",
  displayName: "Admin",
  role: "admin",
  roleEn: "System Administrator",
  roleNl: "Systeembeheerder",
  allowedQueues: [],
  languages: ["en", "nl"],
  canManageKillSwitch: false,
};

test("P0-4: Admin cookie on / never calls /api/cases or shows blank #dkApp; displays EN/NL guard with /admin link & logout", async () => {
  const ui = loadDeskHarness({
    meResponse: { status: 200, body: { staff: ADMIN_ACCOUNT } },
    casesResponse: { status: 403, body: { error: "forbidden" } },
  });
  await flush();

  assert.equal(ui.calls.filter((c) => c.url === "/api/cases").length, 0, "Admin session on / must NOT request /api/cases");
  assert.equal(ui.elements.get("#dkApp")!.hidden, true, "Blank #dkApp must stay hidden for admin role");
  assert.equal(ui.elements.get("#dkLogin")!.hidden, false, "#dkLogin shell must stay visible for admin guard");

  const guard = ui.elements.get("#dkAdminGuard")!;
  assert.equal(guard.hidden, false, "Admin guard panel must be visible");
  assert.match(String(guard.innerHTML), /href="\/admin"/, "Admin guard must link to /admin");
  assert.match(String(guard.innerHTML), /data-admin-logout="1"/, "Admin guard must offer logout-to-staff button");

  // Switch to NL and verify localized admin guard copy
  ui.langButtons[1]!.onclick?.();
  await flush();
  assert.match(String(guard.innerHTML), /Beheerder|Systeemstatus/i, "Admin guard must localize in NL");
});

test("P0-4: Logging in with admin credentials on / redirects to /admin without hitting 403 /api/cases", async () => {
  const ui = loadDeskHarness({
    meResponse: { status: 401, body: { error: "unauthenticated" } },
    loginResponse: { status: 200, body: { ok: true, staff: ADMIN_ACCOUNT } },
    casesResponse: { status: 403, body: { error: "forbidden" } },
  });
  await flush();

  ui.elements.get("#dkUser")!.value = "synth-admin";
  ui.elements.get("#dkPass")!.value = "synth-pass";
  await (ui.elements.get("#dkLoginForm")!.onsubmit as (e: unknown) => Promise<void>)({ preventDefault() {} });
  await flush();

  assert.equal(ui.calls.filter((c) => c.url === "/api/cases").length, 0, "Admin login on / must NOT call /api/cases");
  assert.ok(ui.navigations.includes("/admin"), "Admin login on / must redirect to /admin");
  assert.equal(ui.elements.get("#dkApp")!.hidden, true, "#dkApp must remain hidden during redirect");
});

test("P0-4: 401 unauthenticated after server restart clears session, returns to login, and shows localized session-expired message", async () => {
  for (const lang of ["en", "nl"] as const) {
    const ui = loadDeskHarness({
      actionResponse: { status: 401, body: { error: "unauthenticated" } },
    });
    await flush();
    if (lang === "nl") {
      ui.langButtons[1]!.onclick?.();
      await flush();
    }

    assert.equal(ui.elements.get("#dkApp")!.hidden, false, `[${lang}] Staff should start logged in`);

    // Trigger an action via the 2-step Controls drawer flow that gets 401 unauthenticated (e.g., server restarted)
    (ui.elements.get("#dkControlsBtn")!.onclick as () => void)();
    await flush();
    const drawer = ui.elements.get("#dkControlsDrawer")!;
    (drawer.onclick as (e: unknown) => void)({ target: { closest: (sel: string) => (sel === "[data-ctrl-act]" ? { dataset: { ctrlAct: "ks-step1" } } : null) } });
    await flush();
    (drawer.onclick as (e: unknown) => void)({ target: { closest: (sel: string) => (sel === "[data-ctrl-act]" ? { dataset: { ctrlAct: "ks-confirm" } } : null) } });
    await flush();

    assert.equal(ui.elements.get("#dkApp")!.hidden, true, `[${lang}] 401 must hide #dkApp`);
    assert.equal(ui.elements.get("#dkLogin")!.hidden, false, `[${lang}] 401 must return to #dkLogin`);
    const loginErr = ui.elements.get("#dkLoginErr")!;
    assert.equal(loginErr.hidden, false, `[${lang}] Login error banner must explain expired session`);
    if (lang === "en") {
      assert.match(String(loginErr.textContent), /session.*expired|log in again/i);
    } else {
      assert.match(String(loginErr.textContent), /sessie.*verlopen|opnieuw in/i);
    }
  }
});

test("P0-5: Unconfirmed-reply Mark as sent requires provider_message_id input and sends it to /reconcile (EN & NL)", async () => {
  const replyId = "11111111-1111-4111-8111-111111111111";
  const casesWithUnknown = {
    status: 200,
    body: {
      automation_control: { automation_enabled: true, version: 1 },
      counts: { open: 0, claimed: 0, waiting: 0, resolved: 0, overdue: 0, unknown_outbox: 1 },
      cases: [],
      tasks: [],
      staff_directory: [],
      controlled_tags: [],
      templates: [],
      unknown_replies: [
        {
          reply_id: replyId,
          case_id: "case-1",
          conversation_id: "conv_tg_synth01",
          actor: "staff-joost",
          body: "Synthetic unconfirmed reply",
          state: "unknown",
        },
      ],
    },
  };

  for (const lang of ["en", "nl"] as const) {
    const ui = loadDeskHarness({ casesResponse: casesWithUnknown, pmidInputValue: "" });
    await flush();
    if (lang === "nl") {
      ui.langButtons[1]!.onclick?.();
      await flush();
    }

    // Open reconcile view (even with no case selected, #dkApp must get has-case so #dkCase is visible)
    (ui.elements.get("#dkReconBtn")!.onclick as () => void)();
    await flush();
    const appCls = ui.elements.get("#dkApp")!.classList as { contains(c: string): boolean };
    assert.equal(appCls.contains("has-case"), true, `[${lang}] Opening Unconfirmed messages with no case selected must reveal #dkCase`);

    const html = String(ui.elements.get("#dkCase")!.innerHTML);
    assert.match(html, new RegExp(`data-recon-pmid="${replyId}"`), `[${lang}] Reconcile view must render provider_message_id input`);

    // 1. Clicking Mark as sent with EMPTY provider_message_id must NOT call server and must show localized message
    (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
      target: {
        closest: (sel: string) =>
          sel === "[data-recon]" ? { dataset: { recon: replyId, res: "accepted" } } : null,
      },
    });
    await flush();
    assert.equal(ui.calls.filter((c) => c.url.includes("/reconcile")).length, 0, `[${lang}] Must block Mark as sent when provider_message_id is blank`);
    const bannerEmpty = String(ui.elements.get("#dkBanner")!.innerHTML);
    assert.doesNotMatch(bannerEmpty, /Something went wrong|Er ging iets mis/i);
    assert.match(bannerEmpty, lang === "en" ? /message ID/i : /bericht-ID/i);

    // 2. Entering a provider_message_id and clicking Mark as sent posts exact provider_message_id
    ui.reconPmidInput.value = "  tg:98765  ";
    (ui.elements.get("#dkCase")!.onclick as (e: unknown) => void)({
      target: {
        closest: (sel: string) =>
          sel === "[data-recon]" ? { dataset: { recon: replyId, res: "accepted" } } : null,
      },
    });
    await flush();
    const recCall = ui.calls.find((c) => c.url === `/api/replies/${replyId}/reconcile` && c.method === "POST");
    assert.ok(recCall, `[${lang}] Must call POST /api/replies/:id/reconcile when provider_message_id is entered`);
    assert.deepEqual(recCall.body, { resolution: "accepted", provider_message_id: "tg:98765" });
  }
});

test("P2-1: friendlyError maps all backend error codes cleanly in EN and NL (never generic)", async () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    ["invalid_credentials", /username or password/i, /gebruikersnaam of wachtwoord/i],
    ["invalid_input", /check the details|invalid/i, /controleer de velden|ongeldig/i],
    ["invalid_transition", /cannot be done in this case/i, /kan nu niet/i],
    ["invalid_assignee", /team member/i, /collega/i],
    ["invalid_outcome_code", /outcome/i, /uitkomst/i],
    ["template_unapproved", /template.*not approved/i, /sjabloon.*niet goedgekeurd/i],
    ["channel_not_supported", /not supported on this channel/i, /niet ondersteund/i],
  ];

  for (const [code, enRe, nlRe] of cases) {
    for (const lang of ["en", "nl"] as const) {
      const ui = loadDeskHarness({
        actionResponse: { status: 400, body: { error: code } },
      });
      await flush();
      if (lang === "nl") {
        ui.langButtons[1]!.onclick?.();
        await flush();
      }
      (ui.elements.get("#dkControlsBtn")!.onclick as () => void)();
      await flush();
      const drawer = ui.elements.get("#dkControlsDrawer")!;
      (drawer.onclick as (e: unknown) => void)({ target: { closest: (sel: string) => (sel === "[data-ctrl-act]" ? { dataset: { ctrlAct: "ks-step1" } } : null) } });
      await flush();
      (drawer.onclick as (e: unknown) => void)({ target: { closest: (sel: string) => (sel === "[data-ctrl-act]" ? { dataset: { ctrlAct: "ks-confirm" } } : null) } });
      await flush();
      const bannerHtml = String(ui.elements.get("#dkBanner")!.innerHTML);
      assert.doesNotMatch(bannerHtml, /Something went wrong|Er ging iets mis/i, `[${lang}/${code}] Must not fall back to generic error`);
      assert.match(bannerHtml, lang === "en" ? enRe : nlRe, `[${lang}/${code}] Must render specific localized error`);
    }
  }
});

test("P0-4: /admin HTML includes Worker Desk link & POST /admin/logout form; admin.js stays GET-only and reloads on 401", async () => {
  const adminHtml = readFileSync(new URL("../../desk/admin/index.html", import.meta.url), "utf8");
  const adminJs = readFileSync(new URL("../../desk/admin/admin.js", import.meta.url), "utf8");

  assert.match(adminHtml, /id="admDeskLink"[^>]*href="\/"/, "Admin header must link to Worker Desk (/)");
  assert.match(adminHtml, /action="\/admin\/logout"/, "Admin header must include /admin/logout form");
  assert.match(adminHtml, /id="admLogoutBtn"/, "Admin header must include logout button");
  assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(adminJs), false, "admin.js must stay strictly GET-only");

  // Also verify P3 status labels, bot-only unknown badge, and /faqs unregistered-intent warning (Spec 006 Slice 6A T011)
  const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  assert.match(deskJs, /resolveConversationStatusLabel/, "desk.js must define resolveConversationStatusLabel helper");
  assert.match(deskJs, /needs_staff:\s*"Needs staff"/, "EN must define Needs staff");
  assert.match(deskJs, /needs_staff:\s*"Team nodig"/, "NL must define Team nodig");
  assert.match(deskJs, /bot_paused:\s*"Bot paused"/, "EN must define Bot paused");
  assert.match(deskJs, /bot_paused:\s*"Bot gepauzeerd"/, "NL must define Bot gepauzeerd");
  assert.match(deskJs, /dkFaqRegistryWarn/, "/faqs editor must render unregistered-intent warning");
  assert.match(deskJs, /data-recon-source=/, "reconcile list must distinguish bot_effect vs staff_reply");

  // Simulate 401 from GET /api/admin/health -> reloads /admin cleanly
  let reloaded = false;
  const elements = new Map<string, { textContent: string; innerHTML: string; hidden: boolean; dataset: Record<string, string>; setAttribute: () => void }>();
  const getEl = (s: string) => {
    if (!elements.has(s)) elements.set(s, { textContent: "", innerHTML: "", hidden: false, dataset: {}, setAttribute() {} });
    return elements.get(s)!;
  };
  const langEn = { textContent: "", innerHTML: "", hidden: false, dataset: { lang: "en" }, setAttribute() {} };
  const langNl = { textContent: "", innerHTML: "", hidden: false, dataset: { lang: "nl" }, setAttribute() {}, onclick: undefined as (() => void) | undefined };

  const sandbox: Record<string, unknown> = {
    document: {
      documentElement: { lang: "en" },
      querySelector: (s: string) => getEl(s),
      querySelectorAll: (s: string) => (s === "[data-lang]" ? [langEn, langNl] : []),
    },
    fetch: async () => ({ ok: false, status: 401, json: async () => ({ error: "unauthenticated" }) }),
    location: { reload() { reloaded = true; } },
    Date,
    Promise,
    Number,
    String,
    Boolean,
    Math,
    Error,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(adminJs, sandbox, { filename: "desk/admin/admin.js" });
  await flush();

  assert.equal(reloaded, true, "admin.js must reload /admin on 401 unauthenticated");
  langNl.onclick?.();
  assert.equal(getEl("#admLogoutBtn").textContent, "Uitloggen", "Admin logout button must localize in NL");
});
