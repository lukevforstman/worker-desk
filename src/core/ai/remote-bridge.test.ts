// Unit & VM tests for the Outbound-Polled Local PC Qwen Shadow Bridge.
// Covers:
//   1. Bearer token fail-closed auth (missing/short env, wrong token, valid token).
//   2. Shadow-only runtime guardrail (CLASSIFIER_MODE=off/on refused; shadow + token enabled).
//   3. Heartbeat online -> stale after TTL -> PC offline fail-closed (immediate model_offline).
//   4. Atomic single-claim + result idempotency (duplicate result, claim_mismatch, expired/unknown).
//   5. Fail-closed on timeout and bad JSON / extra keys / unlisted card_id.
//   6. Local PC daemon URL/loopback security, bounded result retry, and ZERO token/worker-text in logs.
//   7. LLM Status Panel online/offline states (metrics + Admin & Staff Desk VM, EN & NL).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import vm from "node:vm";
import {
  resolveClassifierHealthFromEnv,
  resolveClassifierRuntimeFromEnv,
} from "./classifier-runtime.ts";
import {
  assertBridgeServerUrl,
  BridgeDaemonConfigError,
  createLocalQwenDaemon,
  createPinnedHttpsFetch,
  createPinnedLookup,
  loadDaemonConfigFromEnv,
  parseBridgeResolveIp,
  type HttpsRequestFn,
} from "./local-qwen-daemon.ts";
import {
  createBridgeModelProvider,
  LlmBridgeHub,
  verifyBridgeBearerToken,
  type LlmBridgeLogEvent,
} from "./remote-bridge.ts";
import { computeLlmStatusMetrics } from "./understanding-trace-store.ts";

const VALID_TOKEN = "synth-bridge-token-0123456789abcdef";
const SECRET_WORKER_TEXT = "SYNTH_SECRET_WORKER_TEXT_BSN_999888777_NEVER_LOG_ME";

const SAMPLE_CARDS = [
  {
    card_id: "FAQ-PAY-DAY",
    intent: "pay_day",
    text: "Agencies usually pay weekly or every four weeks.",
    aliases: ["when do i get paid"],
  },
];

const VALID_CLASSIFICATION = {
  type: "faq_question" as const,
  topic: "pay" as const,
  card_id: "FAQ-PAY-DAY",
  needs_intake: false,
  intake_question_id: null,
  language: "en" as const,
  risk_flags: [],
  reason_code: "matched_approved_card" as const,
  confidence: 0.95,
};

test("Bridge auth: fails closed when LLM_BRIDGE_TOKEN unset/short, rejects invalid Bearer, accepts exact token", () => {
  assert.equal(verifyBridgeBearerToken(`Bearer ${VALID_TOKEN}`, undefined), "not_configured");
  assert.equal(verifyBridgeBearerToken(`Bearer ${VALID_TOKEN}`, "too-short"), "not_configured");
  assert.equal(verifyBridgeBearerToken(undefined, VALID_TOKEN), "unauthorized");
  assert.equal(verifyBridgeBearerToken("Basic abcdef", VALID_TOKEN), "unauthorized");
  assert.equal(verifyBridgeBearerToken("Bearer wrong-token-0123456789abcdef", VALID_TOKEN), "unauthorized");
  assert.equal(verifyBridgeBearerToken(`Bearer ${VALID_TOKEN}`, VALID_TOKEN), "ok");
});

test("Bridge runtime config: OFF stays null, shadow & on require valid token (fail-closed without token), hosted providers refused", () => {
  const offRt = resolveClassifierRuntimeFromEnv({
    CLASSIFIER_MODE: "off",
    MODEL_PROVIDER: "local_bridge",
    LLM_BRIDGE_TOKEN: VALID_TOKEN,
  });
  assert.equal(offRt.mode, "off");
  assert.equal(offRt.provider, null);
  assert.equal(offRt.bridgeHub, null);
  assert.equal(resolveClassifierHealthFromEnv({ CLASSIFIER_MODE: "off", MODEL_PROVIDER: "local_bridge" }).mode, "off");

  // shadow and on without valid token BOTH fail closed
  for (const mode of ["shadow", "on"] as const) {
    const noTokRt = resolveClassifierRuntimeFromEnv({
      CLASSIFIER_MODE: mode,
      MODEL_PROVIDER: "local_bridge",
    });
    assert.equal(noTokRt.mode, mode);
    assert.equal(noTokRt.provider, null);
    assert.equal(noTokRt.bridgeHub, null);
    assert.equal(noTokRt.telemetry.snapshot().last_error, "provider_not_configured");
    assert.equal(
      resolveClassifierHealthFromEnv({ CLASSIFIER_MODE: mode, MODEL_PROVIDER: "local_bridge", LLM_BRIDGE_TOKEN: "short" }).last_error,
      "provider_not_configured",
    );
  }

  // shadow with valid token creates hub + provider (unchanged)
  const shadowRt = resolveClassifierRuntimeFromEnv({
    CLASSIFIER_MODE: "shadow",
    MODEL_PROVIDER: "local_bridge",
    LLM_BRIDGE_TOKEN: VALID_TOKEN,
    OLLAMA_MODEL: "qwen3:8b",
  });
  assert.equal(shadowRt.mode, "shadow");
  assert.ok(shadowRt.provider !== null);
  assert.ok(shadowRt.bridgeHub !== null);
  assert.equal(shadowRt.provider.name, "local_bridge:qwen3:8b");
  assert.equal(shadowRt.bridgeHub.snapshot().status, "offline");
  shadowRt.bridgeHub.close();

  // on with valid token creates hub + provider with same security/token guardrails
  const onRt = resolveClassifierRuntimeFromEnv({
    CLASSIFIER_MODE: "on",
    MODEL_PROVIDER: "local_bridge",
    LLM_BRIDGE_TOKEN: VALID_TOKEN,
    OLLAMA_MODEL: "qwen3:8b",
  });
  assert.equal(onRt.mode, "on");
  assert.ok(onRt.provider !== null);
  assert.ok(onRt.bridgeHub !== null);
  assert.equal(onRt.provider.name, "local_bridge:qwen3:8b");
  assert.equal(onRt.telemetry.snapshot().mode, "on");
  assert.equal(onRt.telemetry.snapshot().provider, "local_bridge");
  assert.equal(onRt.telemetry.snapshot().last_error, null);
  assert.equal(
    resolveClassifierHealthFromEnv({ CLASSIFIER_MODE: "on", MODEL_PROVIDER: "local_bridge", LLM_BRIDGE_TOKEN: VALID_TOKEN }).mode,
    "on",
  );
  onRt.bridgeHub.close();

  // Hosted providers stay strictly rejected even in mode=on
  const hostedRt = resolveClassifierRuntimeFromEnv({
    CLASSIFIER_MODE: "on",
    MODEL_PROVIDER: "openai",
    LLM_BRIDGE_TOKEN: VALID_TOKEN,
  });
  assert.equal(hostedRt.provider, null);
  assert.equal(hostedRt.telemetry.snapshot().last_error, "unsupported_provider");
});

test("Bridge heartbeat stale -> PC offline fails closed immediately with model_offline", async () => {
  let nowMs = Date.parse("2026-12-28T03:00:00.000Z");
  const logs: LlmBridgeLogEvent[] = [];
  const hub = new LlmBridgeHub({
    configured: true,
    configuredModel: "qwen3:8b",
    heartbeatTtlMs: 30_000,
    jobTimeoutMs: 5_000,
    now: () => new Date(nowMs),
    log: (e) => logs.push(e),
  });

  // Before any heartbeat -> offline
  assert.equal(hub.isOnline(), false);
  assert.equal(hub.snapshot().status, "offline");
  const offlineRes = await hub.enqueueAndWait({
    raw_worker_text: SECRET_WORKER_TEXT,
    approved_english_cards: SAMPLE_CARDS,
  });
  assert.equal(offlineRes.classification, null);
  assert.equal(offlineRes.errorCode, "model_offline");

  // Fresh heartbeat with ollama_ok=true -> online
  hub.recordHeartbeat({ worker_id: "luke-pc", model: "qwen3:8b", ollama_ok: true });
  assert.equal(hub.isOnline(), true);
  assert.equal(hub.snapshot().status, "online");
  assert.equal(hub.snapshot().worker_id, "luke-pc");

  // Advance past TTL (30_001ms) -> stale -> offline again!
  nowMs += 30_001;
  assert.equal(hub.isOnline(), false);
  assert.equal(hub.snapshot().status, "offline");
  assert.equal(hub.snapshot().heartbeat_age_ms, 30_001);

  const staleRes = await hub.enqueueAndWait({
    raw_worker_text: SECRET_WORKER_TEXT,
    approved_english_cards: SAMPLE_CARDS,
  });
  assert.equal(staleRes.classification, null);
  assert.equal(staleRes.errorCode, "model_offline");

  // Zero PII in logs or snapshot
  assert.equal(JSON.stringify(logs).includes(SECRET_WORKER_TEXT), false);
  assert.equal(JSON.stringify(hub.snapshot()).includes(SECRET_WORKER_TEXT), false);
  hub.close();
});

test("Bridge job claim single-winner + result idempotency + fail-closed on bad JSON/shape & timeout", async () => {
  const logs: LlmBridgeLogEvent[] = [];
  const hub = new LlmBridgeHub({
    configured: true,
    configuredModel: "qwen3:8b",
    heartbeatTtlMs: 30_000,
    jobTimeoutMs: 5_000,
    log: (e) => logs.push(e),
  });
  hub.recordHeartbeat({ worker_id: "luke-pc", model: "qwen3:8b", ollama_ok: true });

  // 1) Happy path + single-winner claim + duplicate result idempotency + wrong claim_id 409
  const p1 = hub.enqueueAndWait({
    raw_worker_text: SECRET_WORKER_TEXT,
    approved_english_cards: SAMPLE_CARDS,
  });
  const claimed1 = hub.claimNextJob({ worker_id: "luke-pc", model: "qwen3:8b", ollama_ok: true });
  assert.ok(claimed1 !== null);
  // Second concurrent claim must NOT receive the same job
  assert.equal(hub.claimNextJob({ worker_id: "other-pc", model: "qwen3:8b", ollama_ok: true }), null);

  // Wrong claim_id rejected with claim_mismatch
  const wrongClaim = hub.submitResult({
    job_id: claimed1.job_id,
    claim_id: "wrong-claim-id",
    ok: true,
    classification: VALID_CLASSIFICATION,
  });
  assert.equal(wrongClaim.status, "claim_mismatch");

  // Valid result accepted
  const accepted = hub.submitResult({
    job_id: claimed1.job_id,
    claim_id: claimed1.claim_id,
    ok: true,
    classification: VALID_CLASSIFICATION,
    latency_ms: 312,
    model: "qwen3:8b",
  });
  assert.deepEqual(accepted, { status: "accepted", idempotent: false, outcome: "ok" });
  const r1 = await p1;
  assert.deepEqual(r1.classification, VALID_CLASSIFICATION);
  assert.equal(r1.errorCode, null);

  // Duplicate delivery with same claim_id is idempotent
  const dup = hub.submitResult({
    job_id: claimed1.job_id,
    claim_id: claimed1.claim_id,
    ok: true,
    classification: VALID_CLASSIFICATION,
  });
  assert.deepEqual(dup, { status: "already_completed", idempotent: true });

  // Unknown job_id is safe idempotent no-op
  const unk = hub.submitResult({
    job_id: "00000000-0000-4000-8000-000000000099",
    claim_id: "00000000-0000-4000-8000-000000000098",
    ok: false,
    error_code: "timeout",
  });
  assert.deepEqual(unk, { status: "expired_or_unknown", idempotent: true });

  // 2) Bad shape / unlisted card_id fails closed server-side
  const pBad = hub.enqueueAndWait({
    raw_worker_text: SECRET_WORKER_TEXT,
    approved_english_cards: SAMPLE_CARDS,
  });
  const claimedBad = hub.claimNextJob({ worker_id: "luke-pc", ollama_ok: true });
  assert.ok(claimedBad !== null);
  const badRes = hub.submitResult({
    job_id: claimedBad.job_id,
    claim_id: claimedBad.claim_id,
    ok: true,
    classification: { ...VALID_CLASSIFICATION, card_id: "FAQ-INVENTED-CARD", extra_key: "nope" },
  });
  assert.deepEqual(badRes, { status: "accepted", idempotent: false, outcome: "bad_shape" });
  const rBad = await pBad;
  assert.equal(rBad.classification, null);
  assert.equal(rBad.errorCode, "bad_shape");

  // 3) Timeout fails closed cleanly
  let recordedTimeout: string | null = null;
  const provider = createBridgeModelProvider({
    hub,
    model: "qwen3:8b",
    timeoutMs: 60,
    onOutcome: (o) => {
      recordedTimeout = o.errorCode;
    },
  });
  const timedOut = await provider.classify({
    raw_worker_text: SECRET_WORKER_TEXT,
    approved_english_cards: SAMPLE_CARDS,
  });
  assert.equal(timedOut, null);
  assert.equal(recordedTimeout, "timeout");
  assert.equal(hub.snapshot().pending_jobs, 0);

  // Zero worker text anywhere in logs
  assert.equal(JSON.stringify(logs).includes(SECRET_WORKER_TEXT), false);
  hub.close();
});

test("Local PC daemon: enforces HTTPS for remote VPS, polls outbound, bounded retry, zero token/PII in logs", async () => {
  // Refuse remote plain http:// and embedded credentials
  assert.throws(() => assertBridgeServerUrl("http://staging.example.invalid"), BridgeDaemonConfigError);
  assert.throws(() => assertBridgeServerUrl("https://user:pass@staging.example.invalid"), BridgeDaemonConfigError);
  assert.doesNotThrow(() => assertBridgeServerUrl("https://staging.example.invalid"));
  assert.doesNotThrow(() => assertBridgeServerUrl("http://127.0.0.1:8787"));

  assert.throws(
    () => loadDaemonConfigFromEnv({ LLM_BRIDGE_URL: "https://staging.example.invalid", LLM_BRIDGE_TOKEN: "short" }),
    BridgeDaemonConfigError,
  );

  // End-to-end tick with mocked VPS hub + transient 502 retry on /jobs/result
  const hub = new LlmBridgeHub({
    configured: true,
    configuredModel: "qwen3:8b",
    heartbeatTtlMs: 30_000,
    jobTimeoutMs: 5_000,
  });
  const daemonLogs: Array<Record<string, unknown>> = [];
  let resultAttempts = 0;

  const mockFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "qwen3:8b" }] }), { status: 200 });
    }
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
    assert.equal(auth, `Bearer ${VALID_TOKEN}`, "Daemon must send Bearer token");
    assert.equal(init?.redirect, "manual", "Daemon must never follow redirects");

    if (url.endsWith("/api/llm-bridge/heartbeat")) {
      const snap = hub.recordHeartbeat(body);
      return new Response(JSON.stringify({ ok: true, online: snap.online, protocol_version: snap.protocol_version }), { status: 200 });
    }
    if (url.endsWith("/api/llm-bridge/jobs/claim")) {
      const job = hub.claimNextJob(body);
      return new Response(JSON.stringify({ job, protocol_version: 2 }), { status: 200 });
    }
    if (url.endsWith("/api/llm-bridge/jobs/result")) {
      resultAttempts += 1;
      if (resultAttempts === 1) {
        return new Response(JSON.stringify({ error: "transient_502" }), { status: 502 });
      }
      const out = hub.submitResult(body);
      return new Response(JSON.stringify({ ok: true, ...out }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const daemon = createLocalQwenDaemon({
    bridgeBaseUrl: "https://staging.example.invalid",
    bridgeToken: VALID_TOKEN,
    workerId: "luke-pc",
    ollamaBaseUrl: "http://127.0.0.1:11434",
    ollamaModel: "qwen3:8b",
    ollamaTimeoutMs: 4000,
    pollIntervalMs: 1000,
    heartbeatIntervalMs: 10_000,
    maxResultRetries: 2,
    fetchImpl: mockFetch,
    ollamaProvider: {
      name: "ollama:qwen3:8b",
      async classify() {
        return VALID_CLASSIFICATION;
      },
    },
    log: (e) => daemonLogs.push(e),
  });

  const hb = await daemon.sendHeartbeat();
  assert.deepEqual(hb, { ok: true, ollamaOk: true });
  assert.equal(hub.isOnline(), true);

  const jobPromise = hub.enqueueAndWait({
    raw_worker_text: SECRET_WORKER_TEXT,
    approved_english_cards: SAMPLE_CARDS,
  });
  const tick = await daemon.pollOnce();
  assert.equal(tick.processed, true);
  assert.equal(tick.outcome, "ok");
  assert.equal(resultAttempts, 2, "Transient 502 must be retried within bounded retries");

  const final = await jobPromise;
  assert.deepEqual(final.classification, VALID_CLASSIFICATION);

  // Zero token and zero worker text in daemon logs
  const logBlob = JSON.stringify(daemonLogs);
  assert.equal(logBlob.includes(VALID_TOKEN), false, "Daemon logs must NEVER contain bridge token");
  assert.equal(logBlob.includes(SECRET_WORKER_TEXT), false, "Daemon logs must NEVER contain worker text");
  hub.close();
});

test("LLM Status Panel: renders PC Online and PC Offline states accurately in metrics and Admin VM (EN & NL)", async () => {
  const baseCls = {
    mode: "shadow" as const,
    provider: "local_bridge" as const,
    model: "qwen3:8b",
    timeout_ms: 8000,
    calls_total: 0,
    shadow_calls_total: 0,
    applied_faq_total: 0,
    fallback_total: 0,
    last_outcome: null,
    last_latency_ms: null,
    last_error: null,
    last_called_at: null,
  };

  const offlineSnap = computeLlmStatusMetrics([], baseCls, {
    bridge: {
      configured: true,
      online: false,
      status: "offline",
      worker_id: "luke-pc",
      model: "qwen3:8b",
      ollama_ok: false,
      last_heartbeat_at: "2026-12-28T02:00:00.000Z",
      heartbeat_age_ms: 120_000,
      heartbeat_ttl_ms: 30_000,
      pending_jobs: 0,
      protocol_version: 2,
    },
  });
  assert.equal(offlineSnap.health, "error");
  assert.equal(offlineSnap.empty_state_reason, "bridge_offline");

  const onlineSnap = computeLlmStatusMetrics([], baseCls, {
    bridge: {
      configured: true,
      online: true,
      status: "online",
      worker_id: "luke-pc",
      model: "qwen3:8b",
      ollama_ok: true,
      last_heartbeat_at: "2026-12-28T03:00:00.000Z",
      heartbeat_age_ms: 2_000,
      heartbeat_ttl_ms: 30_000,
      pending_jobs: 0,
      protocol_version: 2,
    },
  });
  assert.equal(onlineSnap.health, "ok");
  assert.equal(onlineSnap.empty_state_reason, "no_traces_yet");

  // Also verify CLASSIFIER_MODE=on + local_bridge panel metrics (PC Online + applied=true vs PC Offline -> health=error)
  const onModeOnlineSnap = computeLlmStatusMetrics(
    [
      {
        created_at: "2026-12-28T05:30:00.000Z",
        mode: "on",
        stage: "initial",
        msg_type: "faq_question",
        card_id: "FAQ-PAY-DAY",
        sup_id: null,
        needs_intake: false,
        applied: true,
        final_outcome: "accepted_faq",
        error_code: null,
        latency_ms: 680,
      },
    ],
    { ...baseCls, mode: "on" },
    { bridge: onlineSnap.bridge },
  );
  assert.equal(onModeOnlineSnap.mode, "on");
  assert.equal(onModeOnlineSnap.health, "ok");
  assert.equal(onModeOnlineSnap.card_hit_pct, 100);
  assert.equal(onModeOnlineSnap.recent_actions[0]?.applied, true);

  const onModeOfflineSnap = computeLlmStatusMetrics([], { ...baseCls, mode: "on" }, { bridge: offlineSnap.bridge });
  assert.equal(onModeOfflineSnap.mode, "on");
  assert.equal(onModeOfflineSnap.health, "error");
  assert.equal(onModeOfflineSnap.empty_state_reason, "bridge_offline");

  // Verify Admin VM renders both PC Offline (red banner + Offline tile) and PC Online (Online tile) in EN & NL
  const ADMIN_JS = readFileSync(new URL("../../../desk/admin/admin.js", import.meta.url), "utf8");
  const elements = new Map<string, Record<string, unknown>>();
  for (const id of [
    "admHeading", "admSubtitle", "admRoBadge", "admRefreshBtn", "admDeskLink", "admLogoutBtn",
    "admTabHealth", "admTabMirror", "admErrBanner", "admGrid", "admMirror", "admFooter",
    "admChecked", "admLlmBtn", "admLlmDrawer",
  ]) {
    elements.set(`#${id}`, {
      id,
      hidden: id.includes("Drawer") || id.includes("Banner") || id === "admMirror",
      innerHTML: "",
      textContent: "",
      className: "",
      dataset: {},
      onclick: null,
      setAttribute: () => {},
      getAttribute: () => null,
      closest: () => null,
    });
  }
  const langEn = { dataset: { lang: "en" }, onclick: null as (() => void) | null, setAttribute: () => {} };
  const langNl = { dataset: { lang: "nl" }, onclick: null as (() => void) | null, setAttribute: () => {} };

  let currentLlmStatus = offlineSnap;
  const makePayload = () => ({
    checked_at: "2026-12-28T03:00:00.000Z",
    read_only: true,
    deploy: { deployed_sha: "f0b10a61a5dd430a0e2d5bb12173bb372b839ef8", deployed_sha_short: "f0b10a6", environment: "staging", node_version: "v24.14.0", uptime_seconds: 120 },
    services: { desk: { status: "ok", port: 8787 }, postgres: { status: "ok", latency_ms: 2 }, telegram_webhook: { status: "ok", http_status: 200 }, waha_bridge: { status: "inactive", http_status: null } },
    telegram_webhook_info: { status: "ok", url_configured: true, url_host: "staging.example.invalid", url_path: "/webhooks/telegram", pending_update_count: 0, has_last_error: false, last_error_date: null, last_error_message: null },
    transports: { telegram_enabled: true, whatsapp_transport: "meta", meta_configured: false },
    migrations: { total: 13, applied_count: 13, pending_count: 0, applied: [], pending: [] },
    bot: { status: "on", automation_enabled: true, updated_at: "2026-12-28T01:00:00.000Z" },
    classifier: baseCls,
    llm_status: currentLlmStatus,
    intake: { enabled: false, table_present: true, active_sessions: 0, completed_total: 0, timed_out_total: 0, stopped_by_takeover_total: 0, stopped_by_worker_total: 0, preempted_total: 0 },
    dispatch: { status: "ok", timer_running: true, interval_ms: 30000, pending_queue_depth: 0, oldest_pending_lag_seconds: 0, dead_letter_failed_count: 0, dead_letter_by_channel: { telegram: 0, whatsapp: 0 }, unknown_count: 0, ticks_total: 2, skipped_overlaps_total: 0, last_tick_at: "2026-12-28T02:59:00.000Z", last_tick_duration_ms: 4, last_error: null },
    faq_sync: { table_present: true, environment: "staging", total_cards: 35, servable_cards: 35, approved_cards: 35, draft_cards: 0, retired_cards: 0, conflicts_count: 0, expiring_within_30d_count: 0, expired_cards_count: 0, synthetic_cards_count: 35, by_environment: { local: 4, staging: 35 } },
    recent_errors: { status: "ok", failed_outbox_count: 0, failed_by_channel: { telegram: 0, whatsapp: 0 }, unknown_outbox_count: 0, last_failed_at: null, telegram_last_error: null },
    conversations_overview: { status: "ok", total_conversations: 0, bot_only_conversations: 0, auto_conversations: 0, human_conversations: 0, failed_reply_conversations: 0, cases_total: 0, cases_by_state: { open: 0, claimed: 0, waiting: 0, resolved: 0 } },
    references: { repo_url: "https://example.invalid/repo", actions_url: "https://example.invalid/actions", pulls_url: "https://example.invalid/pulls", logs_url: null },
  });

  vm.runInNewContext(ADMIN_JS, {
    document: {
      documentElement: { lang: "en" },
      querySelector: (sel: string) => elements.get(sel) ?? null,
      querySelectorAll: (sel: string) => (sel === "[data-lang]" ? [langEn, langNl] : []),
      addEventListener: () => {},
    },
    window: { location: { reload: () => {} } },
    fetch: async () => ({ status: 200, ok: true, json: async () => makePayload() }),
    console, Intl, Date, Number, String, Array, Object, Math, JSON, encodeURIComponent,
  });
  await new Promise((r) => setTimeout(r, 15));

  // Open drawer in offline state
  (elements.get("#admLlmBtn")!.onclick as () => void)();
  const offHtml = String(elements.get("#admLlmDrawer")!.innerHTML);
  assert.match(offHtml, /data-llm-bridge-state="offline"/);
  assert.match(offHtml, /PC Offline/);
  assert.match(offHtml, /data-llm-empty="offline"/);

  // Switch to NL and check Dutch offline banner
  langNl.onclick?.();
  const offNl = String(elements.get("#admLlmDrawer")!.innerHTML);
  assert.match(offNl, /PC Offline/);
  assert.match(offNl, /heartbeat/i);

  // Switch to EN + Online state and click refresh
  langEn.onclick?.();
  currentLlmStatus = onlineSnap;
  (elements.get("#admRefreshBtn")!.onclick as () => void)();
  await new Promise((r) => setTimeout(r, 15));
  const onHtml = String(elements.get("#admLlmDrawer")!.innerHTML);
  assert.match(onHtml, /data-llm-bridge-state="online"/);
  assert.match(onHtml, /PC Online/);
  assert.match(onHtml, /luke-pc/);
  assert.doesNotMatch(onHtml, /data-llm-empty="offline"/);
});

test("Local PC daemon: LLM_BRIDGE_RESOLVE_IP validation fails closed and pinned HTTPS preserves TLS SNI & cert hostname verification with zero insecure flags", async () => {
  // Valid RFC 5737 / RFC 3849 documentation IPs accepted; empty/unset -> null
  assert.equal(parseBridgeResolveIp(undefined), null);
  assert.equal(parseBridgeResolveIp("   "), null);
  assert.equal(parseBridgeResolveIp("203.0.113.10"), "203.0.113.10");
  assert.equal(parseBridgeResolveIp("2001:db8::1"), "2001:db8::1");

  // Invalid IP inputs fail closed without echoing the invalid value
  for (const bad of ["not-an-ip", "203.0.113.999", "203.0.113.10:443", "staging.example.invalid", "203.0.113.10/24"]) {
    assert.throws(
      () => parseBridgeResolveIp(bad),
      (err: unknown) => err instanceof BridgeDaemonConfigError && !err.message.includes(bad),
      `Must fail closed on invalid IP: ${bad}`,
    );
  }

  // Pinning with non-https URL fails closed
  assert.throws(
    () =>
      loadDaemonConfigFromEnv({
        LLM_BRIDGE_URL: "http://127.0.0.1:8787",
        LLM_BRIDGE_TOKEN: VALID_TOKEN,
        LLM_BRIDGE_RESOLVE_IP: "203.0.113.10",
      }),
    BridgeDaemonConfigError,
  );

  // Valid env config loads pinned IP cleanly
  const cfg = loadDaemonConfigFromEnv({
    LLM_BRIDGE_URL: "https://staging.example.invalid",
    LLM_BRIDGE_TOKEN: VALID_TOKEN,
    LLM_BRIDGE_RESOLVE_IP: "203.0.113.10",
  });
  assert.equal(cfg.bridgeResolveIp, "203.0.113.10");

  // createPinnedLookup returns exact pinned IP + family for matching host (single & { all: true }) and fails closed on mismatch
  const lookupV4 = createPinnedLookup("staging.example.invalid", "203.0.113.10");
  const singleRes = await new Promise<{ addr: string; family: number }>((resolve, reject) => {
    lookupV4("STAGING.EXAMPLE.INVALID", {}, (err, addr, family) => {
      if (err) reject(err);
      else resolve({ addr: String(addr), family: Number(family) });
    });
  });
  assert.deepEqual(singleRes, { addr: "203.0.113.10", family: 4 });

  const allRes = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
    lookupV4("staging.example.invalid", { all: true }, (err, addrs) => {
      if (err) reject(err);
      else resolve(addrs as unknown as Array<{ address: string; family: number }>);
    });
  });
  assert.deepEqual(allRes, [{ address: "203.0.113.10", family: 4 }]);

  await assert.rejects(
    () =>
      new Promise<void>((resolve, reject) => {
        lookupV4("other.example.invalid", {}, (err) => (err ? reject(err) : resolve()));
      }),
    (err: unknown) => err instanceof Error && !err.message.includes("203.0.113.10") && !err.message.includes("other.example.invalid"),
  );

  // createPinnedHttpsFetch preserves TLS SNI (`servername`) & hostname cert verification with ZERO insecure flags
  let capturedOpts: Record<string, unknown> | null = null;
  const mockHttpsRequest = ((opts: Record<string, unknown>, cb: (res: EventEmitter & { statusCode?: number; headers: Record<string, string> }) => void) => {
    capturedOpts = opts;
    const req = Object.assign(new EventEmitter(), {
      write: () => true,
      end: () => {
        const res = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: { "content-type": "application/json" },
        });
        cb(res);
        res.emit("data", Buffer.from(JSON.stringify({ ok: true, online: true }), "utf8"));
        res.emit("end");
      },
      destroy: () => {},
    });
    return req;
  }) as unknown as HttpsRequestFn;

  const pinnedFetch = createPinnedHttpsFetch({
    bridgeBaseUrl: "https://staging.example.invalid",
    pinnedIp: "203.0.113.10",
    requestImpl: mockHttpsRequest,
  });
  const resp = await pinnedFetch("https://staging.example.invalid/api/llm-bridge/heartbeat", {
    method: "POST",
    headers: { authorization: `Bearer ${VALID_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ worker_id: "luke-pc", model: "qwen3:8b", ollama_ok: true }),
  });
  assert.equal(resp.status, 200);
  assert.ok(capturedOpts !== null);
  assert.equal(capturedOpts["protocol"], "https:");
  assert.equal(capturedOpts["hostname"], "staging.example.invalid");
  assert.equal(capturedOpts["servername"], "staging.example.invalid");
  assert.equal(typeof capturedOpts["lookup"], "function");
  assert.equal(capturedOpts["rejectUnauthorized"], undefined, "TLS cert verification must NEVER be disabled");
  assert.equal(capturedOpts["checkServerIdentity"], undefined, "Default TLS cert hostname verification must stay intact");

  // Error from HTTPS layer is strictly redacted (never leaks pinned IP, hostname, or token)
  const failingFetch = createPinnedHttpsFetch({
    bridgeBaseUrl: "https://staging.example.invalid",
    pinnedIp: "203.0.113.10",
    requestImpl: (() => {
      const req = Object.assign(new EventEmitter(), {
        write: () => true,
        end: () => {
          queueMicrotask(() => req.emit("error", new Error(`connect ETIMEDOUT 203.0.113.10 staging.example.invalid ${VALID_TOKEN}`)));
        },
        destroy: () => {},
      });
      return req;
    }) as unknown as HttpsRequestFn,
  });
  await assert.rejects(
    () => failingFetch("https://staging.example.invalid/api/llm-bridge/heartbeat", { method: "POST", body: "{}" }),
    (err: unknown) =>
      err instanceof Error &&
      !err.message.includes("203.0.113.10") &&
      !err.message.includes("staging.example.invalid") &&
      !err.message.includes(VALID_TOKEN),
  );

  // Source guard: zero insecure TLS bypasses in local-qwen-daemon.ts
  const daemonSrc = readFileSync(new URL("./local-qwen-daemon.ts", import.meta.url), "utf8");
  assert.equal(daemonSrc.includes("rejectUnauthorized"), false, "local-qwen-daemon.ts must never disable TLS verification");
  assert.equal(daemonSrc.includes("NODE_TLS_REJECT_UNAUTHORIZED"), false);
});

test("Local PC daemon CLI keep-alive: stays resident across multiple poll ticks, logs zero secrets, and exits cleanly", async () => {
  let heartbeats = 0;
  let claims = 0;
  const mockServer = createServer((req, res) => {
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "qwen3:8b" }] }));
      return;
    }
    if (req.url === "/api/llm-bridge/heartbeat") {
      heartbeats += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, online: true }));
      return;
    }
    if (req.url === "/api/llm-bridge/jobs/claim") {
      claims += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ job: null }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => mockServer.listen(0, "127.0.0.1", () => r()));
  const port = (mockServer.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const daemonPath = new URL("./local-qwen-daemon.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const child = spawn(process.execPath, [daemonPath], {
    env: {
      ...process.env,
      LLM_BRIDGE_URL: baseUrl,
      LLM_BRIDGE_TOKEN: VALID_TOKEN,
      OLLAMA_BASE_URL: baseUrl,
      OLLAMA_MODEL: "qwen3:8b",
      LLM_BRIDGE_POLL_MS: "250",
      LLM_BRIDGE_HEARTBEAT_MS: "2000",
      LLM_BRIDGE_WORKER_ID: "test-pc",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const chunks: string[] = [];
  child.stdout.on("data", (d) => chunks.push(String(d)));
  child.stderr.on("data", (d) => chunks.push(String(d)));

  let exitedEarly = false;
  child.once("exit", () => {
    exitedEarly = true;
  });

  try {
    // Wait up to 2.5s for at least 1 heartbeat + 2 claim polls (proves CLI stays resident, unlike old timer.unref() bug!)
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !(heartbeats >= 1 && claims >= 2)) {
      if (exitedEarly) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(exitedEarly, false, "CLI daemon must stay resident and NOT exit after first heartbeat");
    assert.ok(heartbeats >= 1, `Expected >=1 heartbeat, got ${heartbeats}`);
    assert.ok(claims >= 2, `Expected >=2 poll claims proving resident loop, got ${claims}`);

    // Clean shutdown
    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    child.kill("SIGTERM");
    const exitInfo = await exitPromise;
    if (process.platform !== "win32") {
      assert.equal(exitInfo.code, 0, "POSIX SIGTERM must exit cleanly with code 0");
    }

    const combinedOut = chunks.join("");
    assert.equal(combinedOut.includes(VALID_TOKEN), false, "CLI stdout/stderr must NEVER contain bridge token");
    assert.match(combinedOut, /event=heartbeat outcome=online/);
  } finally {
    if (!child.killed) child.kill("SIGKILL");
    await new Promise<void>((r) => mockServer.close(() => r()));
  }
});

test("Spec 006 Slice 6A (T009): PC bridge v1/v2 compatibility (old v1 daemon -> v2 VPS fail-closed zero bad_shape; new v2 daemon -> old v1 VPS strips confidence)", async () => {
  // 1. Old v1 daemon (8-field classification, no confidence, no protocol_version) -> new v2 VPS hub
  const hubLogs: LlmBridgeLogEvent[] = [];
  const hub = new LlmBridgeHub({
    configured: true,
    configuredModel: "qwen3:8b",
    heartbeatTtlMs: 30_000,
    jobTimeoutMs: 5_000,
    log: (ev) => hubLogs.push(ev),
  });
  const hbSnap = hub.recordHeartbeat({ worker_id: "legacy-pc", model: "qwen3:8b", ollama_ok: true });
  assert.equal(hbSnap.protocol_version, 2);

  const waitPromise = hub.enqueueAndWait({
    raw_worker_text: "when do i get paid?",
    approved_english_cards: SAMPLE_CARDS,
  });
  const claimed = hub.claimNextJob({ worker_id: "legacy-pc", model: "qwen3:8b", ollama_ok: true });
  assert.ok(claimed);

  const legacy8Field = {
    type: "faq_question",
    topic: "pay",
    card_id: "FAQ-PAY-DAY",
    needs_intake: false,
    intake_question_id: null,
    language: "en",
    risk_flags: [],
    reason_code: "matched_approved_card",
  };
  const submitRes = hub.submitResult({
    job_id: claimed.job_id,
    claim_id: claimed.claim_id,
    ok: true,
    classification: legacy8Field,
    latency_ms: 420,
    model: "qwen3:8b",
  });
  assert.equal(submitRes.status, "accepted");
  assert.equal(submitRes.outcome, "ok");

  const final = await waitPromise;
  assert.ok(final.classification !== null, "v1 payload must NOT fail as bad_shape");
  assert.equal(final.classification.confidence, 0, "v1 payload must force confidence=0.0 fail-closed");
  assert.ok(
    hubLogs.some((l) => l.outcome === "bridge_protocol_v1_upgrade_required"),
    "Must emit redacted bridge_protocol_v1_upgrade_required log",
  );
  hub.close();

  // 2. New v2 daemon talking to old v1 VPS (heartbeat & claim omit protocol_version) strips confidence from /jobs/result
  let postedClassification: Record<string, unknown> | null = null;
  const v1MockFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "qwen3:8b" }] }), { status: 200 });
    }
    if (url.endsWith("/api/llm-bridge/heartbeat")) {
      // Old v1 VPS omits protocol_version
      return new Response(JSON.stringify({ ok: true, online: true }), { status: 200 });
    }
    if (url.endsWith("/api/llm-bridge/jobs/claim")) {
      return new Response(
        JSON.stringify({
          job: {
            job_id: "job-v1-compat-1",
            claim_id: "claim-v1-compat-1",
            input: { raw_worker_text: "when do i get paid?", approved_english_cards: SAMPLE_CARDS },
            deadline_at: new Date(Date.now() + 10_000).toISOString(),
          },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/llm-bridge/jobs/result")) {
      postedClassification = body.classification as Record<string, unknown>;
      return new Response(JSON.stringify({ ok: true, status: "accepted", outcome: "ok" }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const daemon = createLocalQwenDaemon({
    bridgeBaseUrl: "https://staging.example.invalid",
    bridgeToken: VALID_TOKEN,
    workerId: "luke-pc",
    ollamaBaseUrl: "http://127.0.0.1:11434",
    ollamaModel: "qwen3:8b",
    ollamaTimeoutMs: 4000,
    pollIntervalMs: 1000,
    heartbeatIntervalMs: 10_000,
    fetchImpl: v1MockFetch,
    ollamaProvider: {
      name: "ollama:qwen3:8b",
      async classify() {
        return VALID_CLASSIFICATION;
      },
    },
  });
  await daemon.sendHeartbeat();
  const tick = await daemon.pollOnce();
  assert.equal(tick.processed, true);
  assert.ok(postedClassification !== null);
  assert.equal("confidence" in postedClassification!, false, "v2 daemon must strip confidence when talking to old v1 VPS");

  // B1: Also verify v2 daemon downgrades v2-only topic='ppe' -> 'other' and reason_code='low_confidence' -> 'no_matching_card' for old v1 VPS
  postedClassification = null;
  const ppeDaemon = createLocalQwenDaemon({
    bridgeBaseUrl: "https://staging.example.invalid",
    bridgeToken: VALID_TOKEN,
    workerId: "luke-pc",
    ollamaBaseUrl: "http://127.0.0.1:11434",
    ollamaModel: "qwen3:8b",
    ollamaTimeoutMs: 4000,
    pollIntervalMs: 1000,
    heartbeatIntervalMs: 10_000,
    fetchImpl: v1MockFetch,
    ollamaProvider: {
      name: "ollama:qwen3:8b",
      async classify() {
        return {
          type: "personal_case",
          topic: "ppe",
          card_id: null,
          needs_intake: false,
          intake_question_id: null,
          language: "en",
          risk_flags: [],
          reason_code: "low_confidence",
          confidence: 0.35,
        };
      },
    },
  });
  await ppeDaemon.sendHeartbeat();
  const ppeTick = await ppeDaemon.pollOnce();
  assert.equal(ppeTick.processed, true);
  const ppeWire = postedClassification as Record<string, unknown> | null;
  assert.ok(ppeWire !== null);
  assert.equal("confidence" in ppeWire, false);
  assert.equal(ppeWire.topic, "other", "v1 wire payload must downgrade topic='ppe' to 'other'");
  assert.equal(ppeWire.reason_code, "no_matching_card", "v1 wire payload must downgrade v2-only reason_code");
});
