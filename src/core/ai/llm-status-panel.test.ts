// RED-first unit + UI tests for the LLM Status Panel (Spec 003 read-only observability):
//   - Pure metrics computation (avg/p95 latency, errors/timeouts, card hit %, human fallback %).
//   - Honest empty state when CLASSIFIER_MODE=off (no fake local PC health, Qwen not connected to VPS).
//   - Strict zero-PII recent redacted actions feed shape (closed enums/IDs/timings only).
//   - Staff Desk & Read-Only Admin nav badge (LLM OFF/SHADOW/ON + health dot) and click panel (EN & NL).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {
  computeLlmStatusMetrics,
  type LlmStatusTraceRow,
} from "./understanding-trace-store.ts";

const DESK_HTML = readFileSync(new URL("../../../desk/index.html", import.meta.url), "utf8");
const DESK_JS = readFileSync(new URL("../../../desk/desk.js", import.meta.url), "utf8");
const ADMIN_HTML = readFileSync(new URL("../../../desk/admin/index.html", import.meta.url), "utf8");
const ADMIN_JS = readFileSync(new URL("../../../desk/admin/admin.js", import.meta.url), "utf8");

test("LLM Status Panel [RED]: honest empty state when CLASSIFIER_MODE=off and 0 traces (never fakes local PC health)", () => {
  const snap = computeLlmStatusMetrics([], {
    mode: "off",
    provider: "none",
    model: null,
    timeout_ms: 8000,
    calls_total: 0,
    shadow_calls_total: 0,
    applied_faq_total: 0,
    fallback_total: 0,
    last_outcome: null,
    last_latency_ms: null,
    last_error: null,
    last_called_at: null,
  });

  assert.equal(snap.mode, "off");
  assert.equal(snap.health, "off");
  assert.equal(snap.provider, "none");
  assert.equal(snap.model, null);
  assert.equal(snap.traces_total, 0);
  assert.equal(snap.last_trace_at, null);
  assert.equal(snap.latency_avg_ms, null);
  assert.equal(snap.latency_p95_ms, null);
  assert.equal(snap.errors_total, 0);
  assert.equal(snap.timeouts_total, 0);
  assert.equal(snap.card_hit_count, 0);
  assert.equal(snap.card_hit_pct, null);
  assert.equal(snap.human_fallback_count, 0);
  assert.equal(snap.human_fallback_pct, null);
  assert.deepEqual(snap.recent_actions, []);
  assert.equal(snap.empty_state_reason, "classifier_off_no_vps_model");
});

test("LLM Status Panel [RED]: computes avg/p95 latency, errors/timeouts, card hit %, human fallback %, and redacted recent feed", () => {
  const rows: LlmStatusTraceRow[] = [
    {
      created_at: "2026-12-28T01:05:00.000Z",
      mode: "on",
      stage: "initial",
      msg_type: "faq_question",
      card_id: "FAQ-PAY-DAY",
      sup_id: null,
      needs_intake: false,
      applied: true,
      final_outcome: "accepted_faq",
      error_code: null,
      latency_ms: 420,
    },
    {
      created_at: "2026-12-28T01:04:00.000Z",
      mode: "on",
      stage: "initial",
      msg_type: "complaint",
      card_id: null,
      sup_id: "SUP-02",
      needs_intake: false,
      applied: true,
      final_outcome: "classified_case:complaint",
      error_code: null,
      latency_ms: 600,
    },
    {
      created_at: "2026-12-28T01:03:00.000Z",
      mode: "on",
      stage: "initial",
      msg_type: null,
      card_id: null,
      sup_id: "SUP-11",
      needs_intake: false,
      applied: false,
      final_outcome: "fallback_intake:timeout",
      error_code: "timeout",
      latency_ms: 8000,
    },
    {
      created_at: "2026-12-28T01:02:00.000Z",
      mode: "shadow",
      stage: "initial",
      msg_type: "faq_question",
      card_id: "FAQ-PAYSLIP-LOCATION",
      sup_id: null,
      needs_intake: false,
      applied: false,
      final_outcome: "shadow:accepted_faq",
      error_code: null,
      latency_ms: 580,
    },
  ];

  const snap = computeLlmStatusMetrics(rows, {
    mode: "on",
    provider: "ollama",
    model: "qwen3:8b",
    timeout_ms: 8000,
    calls_total: 4,
    shadow_calls_total: 1,
    applied_faq_total: 1,
    fallback_total: 1,
    last_outcome: "accepted_faq",
    last_latency_ms: 420,
    last_error: null,
    last_called_at: "2026-12-28T01:05:00.000Z",
  });

  assert.equal(snap.mode, "on");
  assert.equal(snap.health, "warn", "Historical timeout with healthy latest trace must report warn");
  assert.equal(snap.provider, "ollama");
  assert.equal(snap.model, "qwen3:8b");
  assert.equal(snap.traces_total, 4);
  assert.equal(snap.last_trace_at, "2026-12-28T01:05:00.000Z");
  assert.equal(snap.latency_avg_ms, Math.round((420 + 600 + 8000 + 580) / 4));
  assert.equal(snap.latency_p95_ms, 8000);
  assert.equal(snap.errors_total, 1);
  assert.equal(snap.timeouts_total, 1);
  assert.equal(snap.card_hit_count, 2);
  assert.equal(snap.card_hit_pct, 50);
  assert.equal(snap.human_fallback_count, 2);
  assert.equal(snap.human_fallback_pct, 50);
  assert.equal(snap.empty_state_reason, null);
  assert.equal(snap.recent_actions.length, 4);

  // Verify strict closed-field redacted feed (zero raw worker text / PII keys)
  for (const item of snap.recent_actions) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ["applied", "card_id", "created_at", "error_code", "latency_ms", "mode", "msg_type", "stage", "sup_id"],
    );
  }
  assert.equal(snap.recent_actions[0]!.card_id, "FAQ-PAY-DAY");
  assert.equal(snap.recent_actions[1]!.sup_id, "SUP-02");
  assert.equal(snap.recent_actions[2]!.error_code, "timeout");

  // If latest trace itself errored, health must be "error"
  const errSnap = computeLlmStatusMetrics([rows[2]!], {
    mode: "on",
    provider: "ollama",
    model: "qwen3:8b",
    timeout_ms: 8000,
    calls_total: 1,
    shadow_calls_total: 0,
    applied_faq_total: 0,
    fallback_total: 1,
    last_outcome: "fallback_intake:timeout",
    last_latency_ms: 8000,
    last_error: "timeout",
    last_called_at: "2026-12-28T01:03:00.000Z",
  });
  assert.equal(errSnap.health, "error");
});

test("LLM Status Panel [RED]: Desk & Admin HTML/JS wire nav badge (LLM OFF/SHADOW/ON + health dot) and read-only click panel (EN & NL)", async () => {
  assert.match(DESK_HTML, /id="dkLlmBtn"/, "Staff Desk header must include #dkLlmBtn nav badge");
  assert.match(DESK_HTML, /id="dkLlmDrawer"/, "Staff Desk must include #dkLlmDrawer click panel");
  assert.match(ADMIN_HTML, /id="admLlmBtn"/, "Admin header must include #admLlmBtn nav badge");
  assert.match(ADMIN_HTML, /id="admLlmDrawer"/, "Admin must include #admLlmDrawer click panel");
  assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(ADMIN_JS), false, "admin.js must stay strictly GET-only");

  // Execute Admin UI in VM and verify nav badge + empty honest panel + populated panel + NL toggle
  const elements = new Map<string, Record<string, unknown>>();
  const makeEl = (id: string) => {
    const attrs = new Map<string, string>();
    const el: Record<string, unknown> = {
      id,
      hidden: id.includes("Drawer") || id.includes("Banner") || id === "admMirror",
      innerHTML: "",
      textContent: "",
      className: "",
      dataset: {} as Record<string, string>,
      onclick: null as ((e?: unknown) => void) | null,
      setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      closest: () => null,
    };
    elements.set(`#${id}`, el);
    return el;
  };
  for (const id of [
    "admHeading", "admSubtitle", "admRoBadge", "admRefreshBtn", "admDeskLink", "admLogoutBtn",
    "admTabHealth", "admTabMirror", "admErrBanner", "admGrid", "admMirror", "admFooter",
    "admChecked", "admLlmBtn", "admLlmDrawer",
  ]) {
    makeEl(id);
  }
  const langEn = { dataset: { lang: "en" }, onclick: null as (() => void) | null, setAttribute: () => {} };
  const langNl = { dataset: { lang: "nl" }, onclick: null as (() => void) | null, setAttribute: () => {} };

  let healthPayload: Record<string, unknown> = {
    checked_at: "2026-12-28T01:20:00.000Z",
    read_only: true,
    deploy: { deployed_sha: "2c0b0cfd9d8415836f1b841ce404233e9731013a", deployed_sha_short: "2c0b0cf", environment: "staging", node_version: "v24.23.0", uptime_seconds: 120 },
    services: { desk: { status: "ok", port: 8787 }, postgres: { status: "ok", latency_ms: 2 }, telegram_webhook: { status: "ok", http_status: 200 }, waha_bridge: { status: "ok", http_status: 200 } },
    telegram_webhook_info: { status: "ok", url_configured: true, url_host: "staging.example.invalid", url_path: "/webhooks/telegram", pending_update_count: 0, has_last_error: false, last_error_date: null, last_error_message: null },
    transports: { telegram_enabled: true, whatsapp_transport: "waha", meta_configured: false },
    migrations: { total: 13, applied_count: 13, pending_count: 0, applied: [], pending: [] },
    bot: { status: "on", automation_enabled: true, updated_at: "2026-12-28T01:00:00.000Z" },
    classifier: { mode: "off", provider: "none", model: null, timeout_ms: 8000, calls_total: 0, shadow_calls_total: 0, applied_faq_total: 0, fallback_total: 0, last_outcome: null, last_latency_ms: null, last_error: null, last_called_at: null },
    llm_status: {
      mode: "off",
      health: "off",
      provider: "none",
      model: null,
      timeout_ms: 8000,
      table_present: true,
      traces_total: 0,
      last_trace_at: null,
      latency_avg_ms: null,
      latency_p95_ms: null,
      errors_total: 0,
      timeouts_total: 0,
      card_hit_count: 0,
      card_hit_pct: null,
      human_fallback_count: 0,
      human_fallback_pct: null,
      recent_actions: [],
      empty_state_reason: "classifier_off_no_vps_model",
    },
    intake: { enabled: false, table_present: true, active_sessions: 0, completed_total: 0, timed_out_total: 0, stopped_by_takeover_total: 0, stopped_by_worker_total: 0, preempted_total: 0 },
    dispatch: { status: "ok", timer_running: true, interval_ms: 30000, pending_queue_depth: 0, oldest_pending_lag_seconds: 0, dead_letter_failed_count: 0, dead_letter_by_channel: { telegram: 0, whatsapp: 0 }, unknown_count: 0, ticks_total: 2, skipped_overlaps_total: 0, last_tick_at: "2026-12-28T01:19:00.000Z", last_tick_duration_ms: 4, last_error: null },
    faq_sync: { table_present: true, environment: "staging", total_cards: 35, servable_cards: 35, approved_cards: 35, draft_cards: 0, retired_cards: 0, conflicts_count: 0, expiring_within_30d_count: 0, expired_cards_count: 0, synthetic_cards_count: 35, by_environment: { local: 4, staging: 35 } },
    recent_errors: { status: "ok", failed_outbox_count: 0, failed_by_channel: { telegram: 0, whatsapp: 0 }, unknown_outbox_count: 0, last_failed_at: null, telegram_last_error: null },
    conversations_overview: { status: "ok", total_conversations: 0, bot_only_conversations: 0, auto_conversations: 0, human_conversations: 0, failed_reply_conversations: 0, cases_total: 0, cases_by_state: { open: 0, claimed: 0, waiting: 0, resolved: 0 } },
    references: { repo_url: "https://example.invalid/repo", actions_url: "https://example.invalid/actions", pulls_url: "https://example.invalid/pulls", logs_url: null },
  };

  const sandbox = {
    document: {
      documentElement: { lang: "en" },
      querySelector: (sel: string) => elements.get(sel) ?? null,
      querySelectorAll: (sel: string) => (sel === "[data-lang]" ? [langEn, langNl] : []),
      addEventListener: () => {},
    },
    window: { location: { reload: () => {} } },
    fetch: async () => ({ status: 200, ok: true, json: async () => healthPayload }),
    console,
    Intl,
    Date,
    Number,
    String,
    Array,
    Object,
    Math,
    JSON,
    encodeURIComponent,
  };
  vm.runInNewContext(ADMIN_JS, sandbox);
  await new Promise((r) => setTimeout(r, 10));

  const badgeHtml = String(elements.get("#admLlmBtn")!.innerHTML);
  assert.match(badgeHtml, /LLM\s+OFF/i, "Admin nav badge must render LLM OFF");
  assert.match(badgeHtml, /adm-llm-dot/, "Admin nav badge must render health dot");

  // Click nav badge -> opens honest OFF empty state panel
  (elements.get("#admLlmBtn")!.onclick as () => void)();
  assert.equal(elements.get("#admLlmDrawer")!.hidden, false, "Clicking #admLlmBtn must open #admLlmDrawer");
  const drawerEn = String(elements.get("#admLlmDrawer")!.innerHTML);
  assert.match(drawerEn, /Qwen/i, "Empty state must honestly note Qwen is not connected to VPS");
  assert.match(drawerEn, /no traces/i, "Empty state must honestly note no traces yet");

  // Toggle NL and verify localized copy
  langNl.onclick?.();
  const drawerNl = String(elements.get("#admLlmDrawer")!.innerHTML);
  assert.match(drawerNl, /LLM\s+UIT|Qwen/i, "NL panel must render Dutch localized honest empty state");
});

test("LLM Status Panel: Staff Desk VM renders nav badge, honest OFF empty state, and populated traces without runtime error", async () => {
  const elements = new Map<string, Record<string, unknown>>();
  const makeEl = (id: string) => {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const el: Record<string, unknown> = {
      id,
      hidden: id.includes("Drawer") || id.includes("Modal") || id.includes("Banner") || id === "dkApp" || id === "dkPal" || id === "dkMenu" || id === "dkToday",
      innerHTML: "",
      textContent: "",
      value: "",
      placeholder: "",
      className: "",
      dataset: {} as Record<string, string>,
      onclick: null as ((e?: unknown) => void) | null,
      onsubmit: null as ((e?: unknown) => void) | null,
      oninput: null as ((e?: unknown) => void) | null,
      onkeydown: null as ((e?: unknown) => void) | null,
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        toggle: (c: string, force?: boolean) => (force ?? !classes.has(c) ? classes.add(c) : classes.delete(c)),
        contains: (c: string) => classes.has(c),
      },
      setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: () => {},
      closest: () => null,
      contains: () => false,
      focus: () => {},
    };
    elements.set(`#${id}`, el);
    return el;
  };
  for (const id of [
    "dkLogin", "dkApp", "dkLoginForm", "dkAdminGuard", "dkUser", "dkPass", "dkLoginErr",
    "dkCmdBtn", "dkControlsBtn", "dkLlmBtn", "dkMenuBtn", "dkMenu", "dkDuty", "dkDutyLbl",
    "dkMe", "dkLogout", "dkThemeBtn", "dkToday", "dkSide", "dkList", "dkCase", "dkBanner",
    "dkPal", "dkPalIn", "dkPalList", "dkControlsDrawer", "dkLlmDrawer", "dkCloseModal", "dkReasonModal",
    "dkPhoneTabs",
  ]) {
    makeEl(id);
  }

  let llmStatusPayload: Record<string, unknown> = {
    mode: "off",
    health: "off",
    provider: "none",
    model: null,
    timeout_ms: 8000,
    table_present: true,
    traces_total: 0,
    last_trace_at: null,
    latency_avg_ms: null,
    latency_p95_ms: null,
    errors_total: 0,
    timeouts_total: 0,
    card_hit_count: 0,
    card_hit_pct: null,
    human_fallback_count: 0,
    human_fallback_pct: null,
    recent_actions: [],
    empty_state_reason: "classifier_off_no_vps_model",
  };

  const casesPayload = {
    cases: [],
    counts: { open: 0, claimed: 0, waiting: 0, resolved: 0, unknown_outbox: 0 },
    unknown_replies: [],
    automation_control: { automation_enabled: true, updated_at: "2026-12-28T01:00:00.000Z", updated_by: "system" },
    runtime_status: {
      classifier_mode: "off",
      llm_health: "off",
      intake_enabled: false,
      webhook: { status: "ok", pending_update_count: 0, has_error: false },
      dispatch: { status: "ok", timer_running: true, pending_count: 0, dead_letter_telegram: 0, dead_letter_whatsapp: 0 },
    },
    staff_on_duty: true,
  };

  const sandbox = {
    document: {
      documentElement: { lang: "en", dataset: {} as Record<string, string> },
      title: "Worker Desk",
      activeElement: null,
      querySelector: (sel: string) => elements.get(sel) ?? null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    window: {
      innerWidth: 1440,
      location: { pathname: "/board", hash: "", assign: () => {} },
      history: { pushState: () => {}, replaceState: () => {} },
      addEventListener: () => {},
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async (url: string) => {
      if (url === "/api/auth/me") {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            staff: {
              actor: "elvijs",
              displayName: "Elvijs",
              roleEn: "Lead",
              roleNl: "Teamleider",
              role: "lead",
              allowedQueues: ["intake", "ops_general"],
              canManageKillSwitch: true,
            },
          }),
        };
      }
      if (url === "/api/cases") return { status: 200, ok: true, json: async () => casesPayload };
      if (url === "/api/faqs") return { status: 200, ok: true, json: async () => ({ cards: [], conflicts: [] }) };
      if (url === "/api/llm-status") return { status: 200, ok: true, json: async () => llmStatusPayload };
      return { status: 200, ok: true, json: async () => ({ ok: true }) };
    },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    console,
    Intl,
    Date,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Math,
    JSON,
    URLSearchParams,
    encodeURIComponent,
  };
  vm.runInNewContext(DESK_JS, sandbox);
  await new Promise((r) => setTimeout(r, 30));

  const badgeHtml = String(elements.get("#dkLlmBtn")!.innerHTML);
  assert.match(badgeHtml, /LLM\s+OFF/i, "Desk nav badge must render LLM OFF");
  assert.match(badgeHtml, /dk-llm-dot is-off/, "Desk nav badge must render off health dot");

  // Click #dkLlmBtn -> honest OFF empty state
  (elements.get("#dkLlmBtn")!.onclick as () => void)();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(elements.get("#dkLlmDrawer")!.hidden, false, "Clicking #dkLlmBtn must open #dkLlmDrawer");
  const offHtml = String(elements.get("#dkLlmDrawer")!.innerHTML);
  assert.match(offHtml, /Qwen/i, "Desk OFF empty state must note Qwen is not connected to VPS");

  // Switch payload to populated traces (non-null timestamps + card/sup/error) and click refresh
  llmStatusPayload = {
    mode: "shadow",
    health: "warn",
    provider: "ollama",
    model: "qwen3:8b",
    timeout_ms: 8000,
    table_present: true,
    traces_total: 2,
    last_trace_at: "2026-12-28T01:45:00.000Z",
    latency_avg_ms: 4210,
    latency_p95_ms: 8000,
    errors_total: 1,
    timeouts_total: 1,
    card_hit_count: 1,
    card_hit_pct: 50,
    human_fallback_count: 1,
    human_fallback_pct: 50,
    empty_state_reason: null,
    recent_actions: [
      {
        created_at: "2026-12-28T01:45:00.000Z",
        mode: "shadow",
        stage: "initial",
        msg_type: "faq_question",
        card_id: "FAQ-PAY-DAY",
        sup_id: null,
        applied: false,
        latency_ms: 420,
        error_code: null,
      },
      {
        created_at: "2026-12-28T01:40:00.000Z",
        mode: "shadow",
        stage: "initial",
        msg_type: null,
        card_id: null,
        sup_id: "SUP-11",
        applied: false,
        latency_ms: 8000,
        error_code: "timeout",
      },
    ],
  };
  // Close then re-open to trigger fresh GET /api/llm-status
  (elements.get("#dkLlmBtn")!.onclick as () => void)();
  (elements.get("#dkLlmBtn")!.onclick as () => void)();
  await new Promise((r) => setTimeout(r, 20));
  const popHtml = String(elements.get("#dkLlmDrawer")!.innerHTML);
  assert.match(popHtml, /ollama \/ qwen3:8b/, "Desk panel must display provider/model");
  assert.match(popHtml, /4210 ms \/ 8000 ms/, "Desk panel must display avg/p95 latency");
  assert.match(popHtml, /FAQ-PAY-DAY/, "Desk panel must display card hit target");
  assert.match(popHtml, /SUP-11/, "Desk panel must display SUP fallback target");
  assert.match(popHtml, /timeout/, "Desk panel must display error code");
});
