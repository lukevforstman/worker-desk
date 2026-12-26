import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import {
  ClassifierTelemetry,
  parseClassifierMode,
  resolveClassifierRuntimeFromEnv,
} from "./classifier-runtime.ts";
import { OllamaConfigError } from "./ollama-provider.ts";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const STAGING_CARDS: readonly RoutingCard[] = [
  {
    card_id: "FAQ-PAY-DAY",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "pay_day",
    status: "approved",
    text: "[SYNTHETIC] Most agencies pay every week or every four weeks.",
    aliases: ["when do i get paid", "when do we get paid"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-05",
    synthetic: true,
  },
];

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "1.0",
    event_id: "00000000-0000-4000-8000-000000000601",
    dedupe_key: "staging:900000000000002:wamid.WO6-1",
    environment: "staging" as const,
    inbox_id: "inbox-wo6",
    provider: "meta_cloud_api" as const,
    provider_account_id: "900000000000001",
    provider_message_id: "wamid.WO6-1",
    signature_verified: true as const,
    worker_ref: "worker:synth_wo6",
    conversation_id: "conv_wo6_1",
    message_type: "text",
    attachment_present: false,
    text_ref: "text_ref:wo6-1",
    locale_hint: "en",
    provider_timestamp: FIXED_NOW.toISOString(),
    received_at: FIXED_NOW.toISOString(),
    ...overrides,
  };
}

test("WO-6 (1) default config classifier OFF: unset/off env yields mode=off, provider=null, zero Ollama calls", () => {
  assert.equal(parseClassifierMode(undefined), "off");
  assert.equal(parseClassifierMode(""), "off");
  assert.equal(parseClassifierMode("off"), "off");
  assert.equal(parseClassifierMode("invalid-mode"), "off");
  assert.equal(parseClassifierMode("shadow"), "shadow");
  assert.equal(parseClassifierMode("on"), "on");

  const def = resolveClassifierRuntimeFromEnv({});
  assert.equal(def.mode, "off");
  assert.equal(def.provider, null);

  // Even if MODEL_PROVIDER=ollama is set, unset CLASSIFIER_MODE stays strictly OFF
  const unsetMode = resolveClassifierRuntimeFromEnv({
    MODEL_PROVIDER: "ollama",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OLLAMA_MODEL: "qwen3:8b",
  });
  assert.equal(unsetMode.mode, "off");
  assert.equal(unsetMode.provider, null);
  assert.equal(unsetMode.telemetry.snapshot().mode, "off");
});

test("WO-6 (3) fixed rules first: routeInbound marks unmatchedGenericIntake ONLY for unknown English text messages", () => {
  const mk = (transcript: string, extra: Record<string, unknown> = {}, automation: "auto" | "human" = "auto") =>
    routeInbound({
      event: makeEvent(extra),
      transcript,
      context: { automation, firstContact: false, locale: (extra.locale_hint as string) ?? "en" },
      cards: STAGING_CARDS,
      now: FIXED_NOW,
      nextId: () => "11111111-1111-4111-8111-111111111601",
    });

  // Generic unknown English question -> eligible for classifier
  const paraphrase = mk("when will my salary arrive");
  assert.equal(paraphrase.kind, "persistable");
  assert.equal(paraphrase.unmatchedGenericIntake, true);

  // Fixed-rule matches must NEVER set unmatchedGenericIntake
  for (const [label, res] of [
    ["exact FAQ alias", mk("when do i get paid")],
    ["accident", mk("someone fell from the ladder and is bleeding")],
    ["sick", mk("I am sick and cannot come tomorrow")],
    ["complaint", mk("my holiday pay is wrong, 200 euro missing")],
    ["human handoff", mk("help")],
    ["PII", mk("my bsn is 123456789 where is my pay")],
    ["non-English text", mk("wanneer krijg ik mijn vakantiegeld")],
    ["non-English locale", mk("when will my salary arrive", { locale_hint: "pl" })],
    ["attachment", mk("here is my payslip", { attachment_present: true, message_type: "image" })],
    ["automation human", mk("when will my salary arrive", {}, "human")],
  ] as const) {
    assert.equal(res.kind, "persistable", label);
    assert.equal(res.unmatchedGenericIntake ?? false, false, `Fixed-rule path (${label}) must NOT reach classifier`);
  }
});

test("WO-6 (6) classifier telemetry records mode, model, latency, and bounded error codes with ZERO worker text or secrets", () => {
  const telemetry = new ClassifierTelemetry({
    mode: "shadow",
    provider: "ollama",
    model: "qwen3:8b",
    timeoutMs: 8000,
  });

  telemetry.record({
    mode: "shadow",
    outcome: "shadow:accepted_faq",
    latencyMs: 184,
    errorCode: null,
    at: FIXED_NOW,
    appliedFaq: false,
    fallback: false,
  });

  telemetry.record({
    mode: "shadow",
    outcome: "shadow:fallback_intake",
    latencyMs: 8001,
    errorCode: "timeout",
    at: FIXED_NOW,
    appliedFaq: false,
    fallback: true,
  });

  const snap = telemetry.snapshot();
  assert.equal(snap.mode, "shadow");
  assert.equal(snap.provider, "ollama");
  assert.equal(snap.model, "qwen3:8b");
  assert.equal(snap.calls_total, 2);
  assert.equal(snap.shadow_calls_total, 2);
  assert.equal(snap.applied_faq_total, 0);
  assert.equal(snap.fallback_total, 1);
  assert.equal(snap.last_latency_ms, 8001);
  assert.equal(snap.last_error, "timeout");
  assert.equal(snap.last_outcome, "shadow:fallback_intake");
  assert.equal(snap.last_called_at, FIXED_NOW.toISOString());
});

test("WO-6 (7) loopback-only Ollama URL validation: refuses remote hosts, credentials, and hosted providers", () => {
  for (const badUrl of [
    "http://203.0.113.10:11434",
    "http://192.168.1.50:11434",
    "https://api.openai.com/v1",
    "http://user:secret@127.0.0.1:11434",
  ]) {
    assert.throws(
      () =>
        resolveClassifierRuntimeFromEnv({
          CLASSIFIER_MODE: "shadow",
          MODEL_PROVIDER: "ollama",
          OLLAMA_BASE_URL: badUrl,
          OLLAMA_MODEL: "qwen3:8b",
        }),
      OllamaConfigError,
      `Must refuse non-loopback / credentialed URL: ${badUrl}`,
    );
  }

  // Hosted providers are never accepted — no hosted fallback
  for (const hosted of ["openai", "anthropic", "gemini", "vertex", "bedrock"]) {
    const rt = resolveClassifierRuntimeFromEnv({
      CLASSIFIER_MODE: "on",
      MODEL_PROVIDER: hosted,
    });
    assert.equal(rt.provider, null, `Hosted provider ${hosted} must never be enabled`);
    assert.equal(rt.telemetry.snapshot().provider, "none");
    assert.equal(rt.telemetry.snapshot().last_error, "unsupported_provider");
  }

  // Valid loopback shadow config succeeds
  const okShadow = resolveClassifierRuntimeFromEnv({
    CLASSIFIER_MODE: "shadow",
    MODEL_PROVIDER: "ollama",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OLLAMA_MODEL: "qwen3:8b",
    OLLAMA_TIMEOUT_MS: "6000",
  });
  assert.equal(okShadow.mode, "shadow");
  assert.ok(okShadow.provider !== null);
  assert.equal(okShadow.telemetry.snapshot().mode, "shadow");
  assert.equal(okShadow.telemetry.snapshot().model, "qwen3:8b");
  assert.equal(okShadow.telemetry.snapshot().timeout_ms, 6000);

  // .env.example documents CLASSIFIER_MODE defaulting to off
  const envEx = readFileSync(new URL("../../../.env.example", import.meta.url), "utf8");
  assert.ok(envEx.includes("CLASSIFIER_MODE=off"), ".env.example must document CLASSIFIER_MODE=off");
});
