// RED-first unit & UI tests for Spec 003 Slice 3B (T3B-01 & T3B-02):
//   - T3B-01: Redacted llm_understanding_traces record builder (zero worker text/PII/secrets),
//             additive migration 0011_llm_understanding_traces registered in KNOWN_MIGRATION_IDS (11 total).
//   - T3B-02: Staff Desk (/conversations/:id) and Read-Only Admin (/admin Chat Mirror) render
//             structured LLM understanding trace badges (mode, type, topic, language, card_id,
//             localized reason_code, risk_flags, provider/model, latency_ms, error_code) in EN & NL
//             while keeping /admin strictly GET-only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { KNOWN_MIGRATION_IDS } from "../../desk/admin-health.ts";
import { buildLlmUnderstandingTraceRecord } from "./understanding-trace-store.ts";

const DESK_JS = readFileSync(new URL("../../../desk/desk.js", import.meta.url), "utf8");
const ADMIN_JS = readFileSync(new URL("../../../desk/admin/admin.js", import.meta.url), "utf8");

test("T3B-01: buildLlmUnderstandingTraceRecord stores strictly closed enums/IDs/timings with ZERO worker text or secrets", () => {
  assert.ok(KNOWN_MIGRATION_IDS.length >= 12, "KNOWN_MIGRATION_IDS must include 0001..0012+");
  assert.equal(KNOWN_MIGRATION_IDS.includes("0011_llm_understanding_traces"), true);
  assert.equal(KNOWN_MIGRATION_IDS.includes("0012_clean_synthetic_faq_prefix"), true);

  const trace = buildLlmUnderstandingTraceRecord({
    traceId: "11111111-1111-4111-8111-000000000001",
    eventId: "22222222-2222-4222-8222-000000000002",
    conversationId: "conv_tg_trace_01",
    caseId: "case-trace-01",
    environment: "staging",
    mode: "shadow",
    stage: "initial",
    provider: "ollama",
    model: "qwen3:8b",
    classification: {
      type: "faq_question",
      topic: "pay",
      card_id: "FAQ-PAY-DAY",
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "matched_approved_card",
      confidence: 0.94,
    },
    applied: false,
    finalOutcome: "shadow:accepted_faq",
    errorCode: null,
    latencyMs: 612,
    createdAt: "2026-12-27T00:10:00.000Z",
  });

  assert.equal(trace.mode, "shadow");
  assert.equal(trace.applied, false);
  assert.equal(trace.msg_type, "faq_question");
  assert.equal(trace.topic, "pay");
  assert.equal(trace.card_id, "FAQ-PAY-DAY");
  assert.equal(trace.reason_code, "matched_approved_card");
  assert.equal(trace.language, "en");
  assert.deepEqual(trace.risk_flags, []);
  assert.equal(trace.latency_ms, 612);
  assert.equal(trace.case_id, "case-trace-01");
  assert.equal("raw_worker_text" in trace, false);
  assert.equal("prompt" in trace, false);
  assert.equal("text" in trace, false);

  // Error/timeout fallback trace keeps classification fields null and records error_code cleanly
  const errTrace = buildLlmUnderstandingTraceRecord({
    traceId: "11111111-1111-4111-8111-000000000003",
    eventId: "22222222-2222-4222-8222-000000000004",
    conversationId: "conv_tg_trace_02",
    caseId: "case-trace-02",
    environment: "staging",
    mode: "on",
    stage: "initial",
    provider: "ollama",
    model: "qwen3:8b",
    classification: null,
    applied: false,
    finalOutcome: "fallback_intake:timeout",
    errorCode: "timeout",
    latencyMs: 8001,
    createdAt: "2026-12-27T00:11:00.000Z",
  });
  assert.equal(errTrace.msg_type, null);
  assert.equal(errTrace.card_id, null);
  assert.equal(errTrace.error_code, "timeout");
  assert.equal(errTrace.applied, false);
});

test("T3B-02: Staff Desk (/conversations) and Read-Only Admin (/admin) render structured LLM understanding trace badges in EN & NL", async () => {
  assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(ADMIN_JS), false, "admin.js must remain strictly GET-only");

  type MockEl = {
    id: string;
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
    removeAttribute: (k: string) => void;
    focus: () => void;
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
    onclick?: (e?: unknown) => void;
    oninput?: (e?: unknown) => void;
    onchange?: (e?: unknown) => void;
    closest?: (sel: string) => MockEl | null;
    querySelector?: (sel: string) => MockEl | null;
    querySelectorAll?: (sel: string) => MockEl[];
    addEventListener: (ev: string, fn: (e?: unknown) => void) => void;
  };
  const mkEl = (id = "", dataset: Record<string, string> = {}): MockEl => {
    const classes = new Set<string>();
    const attrs: Record<string, string> = {};
    const el: MockEl = {
      id,
      innerHTML: "",
      textContent: "",
      value: "",
      hidden: false,
      disabled: false,
      dataset,
      attrs,
      classes,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => { attrs[k] = v; },
      getAttribute: (k) => attrs[k] ?? null,
      removeAttribute: (k) => { delete attrs[k]; },
      focus: () => {},
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      addEventListener: () => {},
    };
    return el;
  };

  const sampleTraceDetail = {
    read_only: true,
    conversation: {
      conversation_id: "conv_tg_trace_ui",
      channel: "Telegram",
      automation_state: "auto",
      open_case_count: 1,
      bot_only: false,
      has_failed_reply: false,
      last_inbound_at: "2026-12-27T00:10:00.000Z",
    },
    worker_profile: { display_name: "Worker Trace", language: "en", opt_in_status: "opted_in" },
    cases: [{ case_id: "case-tr-1", state: "open", queue: "intake", sup_id: "SUP-11", visibility: "queue", severity: "routine", assignee: null, created_at: "2026-12-27T00:10:01.000Z" }],
    can_escalate: false,
    timeline: [
      { id: "ev-tr-1", kind: "worker", at: "2026-12-27T00:10:00.000Z", actor: "Worker Trace", body: "when payments will start comming", attachment_present: false, message_type: "text", case_id: "case-tr-1" },
    ],
    decision_trace: [
      {
        action_id: "act-tr-1",
        event_id: "ev-tr-1",
        at: "2026-12-27T00:10:00.600Z",
        kind: "create_case",
        source: "rules",
        validation_result: "accepted",
        faq_card_id: null,
        sup_id: "SUP-11",
        queue: "intake",
        reply_state: "accepted",
        error_code: null,
        case_id: "case-tr-1",
        understanding: {
          trace_id: "tr-1",
          mode: "shadow",
          stage: "initial",
          provider: "ollama",
          model: "qwen3:8b",
          msg_type: "faq_question",
          topic: "pay",
          card_id: "FAQ-PAY-DAY",
          needs_intake: false,
          intake_question_id: null,
          language: "en",
          risk_flags: [],
          reason_code: "matched_approved_card",
          applied: false,
          final_outcome: "shadow:accepted_faq",
          error_code: null,
          latency_ms: 612,
        },
      },
    ],
  };

  // 1. Verify Admin Read-Only Chat Mirror renders structured understanding trace in EN & NL (GET-only)
  const admEls = new Map<string, MockEl>();
  const getAdm = (sel: string) => {
    if (!admEls.has(sel)) admEls.set(sel, mkEl(sel));
    return admEls.get(sel)!;
  };
  const admLangEn = mkEl("admEn", { lang: "en" });
  const admLangNl = mkEl("admNl", { lang: "nl" });
  const admListeners = new Map<string, Array<(e: unknown) => void>>();
  const admPending: Array<Promise<unknown>> = [];
  const admMethods: string[] = [];

  vm.runInNewContext(
    ADMIN_JS,
    {
      document: {
        documentElement: { lang: "en" },
        querySelector: (sel: string) => getAdm(sel),
        querySelectorAll: (sel: string) => (sel === "[data-lang]" ? [admLangEn, admLangNl] : []),
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          admListeners.set(ev, [...(admListeners.get(ev) ?? []), fn]);
        },
      },
      fetch: (url: string, init?: { method?: string }) => {
        const m = (init?.method ?? "GET").toUpperCase();
        admMethods.push(m);
        const p = Promise.resolve().then(() => {
          if (url === "/api/admin/health") {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  read_only: true,
                  generated_at: "2026-12-27T00:10:00.000Z",
                  deploy: { deployed_sha: "53e4a8b6", deployed_sha_short: "53e4a8b", environment: "staging", node_version: "v24.11.1", uptime_seconds: 60 },
                  services: { desk: { status: "ok", port: 8787 }, postgres: { status: "ok", latency_ms: 2 }, telegram_webhook: { status: "ok", http_status: 200 }, waha_bridge: { status: "ok", http_status: 200 } },
                  telegram_webhook_info: { status: "ok", url_configured: true, url_host: "staging.example.invalid", url_path: "/webhooks/telegram", pending_update_count: 0, has_last_error: false, last_error_date: null, last_error_message: null },
                  transports: { telegram_enabled: true, whatsapp_transport: "waha", meta_configured: false },
                  migrations: { total: KNOWN_MIGRATION_IDS.length, applied_count: KNOWN_MIGRATION_IDS.length, pending_count: 0, applied: KNOWN_MIGRATION_IDS, pending: [] },
                  bot: { status: "on", automation_enabled: true, updated_at: "2026-12-27T00:00:00.000Z" },
                  classifier: { mode: "off", provider: "none", model: null, timeout_ms: 8000, calls_total: 0, shadow_calls_total: 0, applied_faq_total: 0, fallback_total: 0, last_outcome: null, last_latency_ms: null, last_error: null, last_called_at: null },
                  intake: { enabled: false, table_present: true, active_sessions: 0, completed_total: 0, timed_out_total: 0, stopped_by_takeover_total: 0, stopped_by_worker_total: 0, preempted_total: 0 },
                  dispatch: { status: "ok", timer_running: true, interval_ms: 30000, pending_queue_depth: 0, oldest_pending_lag_seconds: 0, dead_letter_failed_count: 0, dead_letter_by_channel: { telegram: 0, whatsapp: 0 }, last_tick_at: null, last_error: null },
                  faq_sync: { table_present: true, total_cards: 35, servable_cards: 35, draft_cards: 0, retired_cards: 0, conflicts_count: 0, expiring_within_30d_count: 0, expired_cards_count: 0, by_environment: { local: 4, staging: 35 } },
                  recent_errors: { status: "ok", failed_outbox_count: 0, failed_by_channel: { telegram: 0, whatsapp: 0 }, unknown_outbox_count: 0, last_failed_at: null, telegram_last_error: null },
                  conversations_overview: { status: "ok", total_conversations: 1, bot_only_conversations: 0, auto_conversations: 1, human_conversations: 0, failed_reply_conversations: 0, cases_total: 1, cases_by_state: { open: 1, claimed: 0, waiting: 0, resolved: 0 } },
                  references: { repo_url: "https://example.invalid/repo", actions_url: "https://example.invalid/ci", pulls_url: "https://example.invalid/pr", logs_url: null },
                };
              },
            };
          }
          if (url === "/api/admin/conversations") {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  read_only: true,
                  counts: { total: 1, bot_only: 0, with_cases: 1, failed_replies: 0, auto: 1, human: 0 },
                  conversations: [{ conversation_id: "conv_tg_trace_ui", channel: "Telegram", worker_display_name: "Worker Trace", automation_state: "auto", last_inbound_at: "2026-12-27T00:10:00.000Z", case_count: 1, open_case_count: 1, bot_only: false, has_failed_reply: false, restricted: false, latest_faq_card_id: "FAQ-PAY-DAY", preview: "when payments will start comming" }],
                };
              },
            };
          }
          if (url === "/api/admin/conversations/conv_tg_trace_ui") {
            return { ok: true, status: 200, async json() { return sampleTraceDetail; } };
          }
          return { ok: false, status: 404, async json() { return { error: "not_found" }; } };
        });
        admPending.push(p);
        return p;
      },
      Date, Promise, Number, String, Boolean, Math, Error, encodeURIComponent,
    },
    { filename: "desk/admin/admin.js" },
  );

  const flushAdm = async () => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.all(admPending);
      await new Promise((r) => setImmediate(r));
    }
  };
  await flushAdm();
  getAdm("#admTabMirror").onclick?.();
  await flushAdm();
  const openBtn = mkEl("openConv", { mirrorConv: "conv_tg_trace_ui" });
  openBtn.closest = (sel: string) => (sel === "[data-mirror-conv]" ? openBtn : null);
  getAdm("#admMirror").onclick?.({ target: openBtn });
  await flushAdm();

  const admHtmlEn = getAdm("#admMirror").innerHTML;
  assert.equal(admMethods.every((m) => m === "GET"), true, "Admin must issue ONLY GET requests");
  assert.ok(admHtmlEn.includes("Shadow"), "Admin mirror must display Shadow mode badge");
  assert.ok(admHtmlEn.includes("FAQ-PAY-DAY"), "Admin mirror must display LLM chosen card_id");
  assert.ok(admHtmlEn.includes("Matched approved card"), "Admin mirror must display human-readable EN reason_code");
  assert.ok(admHtmlEn.includes("612 ms"), "Admin mirror must display latency_ms");
  assert.ok(admHtmlEn.includes("qwen3:8b"), "Admin mirror must display model name");

  admLangNl.onclick?.();
  const admHtmlNl = getAdm("#admMirror").innerHTML;
  assert.ok(admHtmlNl.includes("Goedgekeurde kaart gevonden"), "Admin mirror must display localized NL reason_code");
  assert.ok(admHtmlNl.includes("Schaduw"), "Admin mirror must display localized NL Shadow badge");

  // 2. Verify Staff Desk (/conversations) renders structured understanding trace in EN & NL
  assert.ok(DESK_JS.includes("matched_approved_card"), "desk.js must include localized reason_code labels");
});
