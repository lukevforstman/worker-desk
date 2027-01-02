// WO-6 Classifier Runtime Config & Read-Only Telemetry (ADR-002, D5 local Ollama first).
// - Default mode is strictly "off": zero model calls unless CLASSIFIER_MODE is explicitly "shadow" or "on".
// - Local loopback Ollama ONLY: non-loopback URLs or credentials throw OllamaConfigError; hosted providers are refused.
// - Telemetry stores bounded enum/counter/latency metadata ONLY — NEVER worker text, prompts, card text, or secrets.
import type { ModelProvider } from "./model-provider.ts";
import {
  assertLoopbackUrl,
  createOllamaProvider,
  type OllamaLogEntry,
} from "./ollama-provider.ts";
import {
  createBridgeModelProvider,
  LlmBridgeHub,
  MIN_BRIDGE_TOKEN_LENGTH,
  parseBridgeHeartbeatTtlMs,
  parseBridgeJobTimeoutMs,
} from "./remote-bridge.ts";

export type ClassifierMode = "off" | "shadow" | "on";

export const DEFAULT_CLASSIFIER_FAQ_MIN_CONFIDENCE = 0.85;
export const MIN_CLASSIFIER_FAQ_CONFIDENCE = 0.5;
export const MAX_CLASSIFIER_FAQ_CONFIDENCE = 1.0;

/**
 * Parses fail-closed CLASSIFIER_FAQ_MIN_CONFIDENCE bounded strictly in [0.50, 1.00].
 * Missing, NaN, non-numeric, or out-of-range values fail closed to 0.85 (S06-DEC-01 / FR-003).
 */
export function parseClassifierFaqMinConfidence(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return DEFAULT_CLASSIFIER_FAQ_MIN_CONFIDENCE;
  const parsed = Number(trimmed);
  if (
    !Number.isFinite(parsed) ||
    parsed < MIN_CLASSIFIER_FAQ_CONFIDENCE ||
    parsed > MAX_CLASSIFIER_FAQ_CONFIDENCE
  ) {
    return DEFAULT_CLASSIFIER_FAQ_MIN_CONFIDENCE;
  }
  return Math.round(parsed * 1000) / 1000;
}

export type ClassifierErrorCode =
  | "timeout"
  | "redirect"
  | "http_error"
  | "network_error"
  | "bad_json"
  | "bad_shape"
  | "model_offline"
  | "invalid_classification"
  | "unknown_faq_card"
  | "conflicting_faq_cards"
  | "expired_faq_card"
  | "sick_procedure_required"
  | "unsupported_provider"
  | "provider_not_configured"
  | "takeover_or_killswitch";

export interface ClassifierHealthState {
  mode: ClassifierMode;
  provider: "ollama" | "local_bridge" | "none";
  model: string | null;
  timeout_ms: number;
  calls_total: number;
  shadow_calls_total: number;
  applied_faq_total: number;
  fallback_total: number;
  last_outcome: string | null;
  last_latency_ms: number | null;
  last_error: ClassifierErrorCode | null;
  last_called_at: string | null;
}

export interface ClassifierLogEvent {
  mode: ClassifierMode;
  provider: string;
  model: string | null;
  outcome: string;
  latency_ms: number;
  error_code: ClassifierErrorCode | null;
  card_id: string | null;
  applied: boolean;
  at: string;
}

export interface ClassifierRecordInput {
  mode: ClassifierMode;
  outcome: string;
  latencyMs: number;
  errorCode: ClassifierErrorCode | null;
  at: Date;
  appliedFaq: boolean;
  fallback: boolean;
}

const SAFE_MODEL_TAG = /^[A-Za-z0-9._:/-]{1,64}$/;

export function sanitizeModelName(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || !SAFE_MODEL_TAG.test(trimmed)) return null;
  return trimmed;
}

export function parseClassifierMode(raw: string | undefined): ClassifierMode {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "shadow") return "shadow";
  if (normalized === "on") return "on";
  return "off";
}

export function parseModelIdentity(providerName: string): { provider: string; name: string } {
  const idx = providerName.indexOf(":");
  if (idx > 0 && idx < providerName.length - 1) {
    return {
      provider: providerName.slice(0, idx),
      name: providerName.slice(idx + 1),
    };
  }
  return {
    provider: providerName.trim() || "ollama",
    name: providerName.trim() || "unknown",
  };
}

export class ClassifierTelemetry {
  private readonly mode: ClassifierMode;
  private readonly provider: "ollama" | "local_bridge" | "none";
  private readonly model: string | null;
  private readonly timeoutMs: number;
  private callsTotal = 0;
  private shadowCallsTotal = 0;
  private appliedFaqTotal = 0;
  private fallbackTotal = 0;
  private lastOutcome: string | null = null;
  private lastLatencyMs: number | null = null;
  private lastError: ClassifierErrorCode | null = null;
  private lastCalledAt: string | null = null;
  private lastProviderOutcome: ClassifierErrorCode | "ok" | null = null;

  constructor(init: {
    mode: ClassifierMode;
    provider: "ollama" | "local_bridge" | "none";
    model: string | null;
    timeoutMs: number;
    initialError?: ClassifierErrorCode | null;
  }) {
    this.mode = init.mode;
    this.provider = init.provider;
    this.model = sanitizeModelName(init.model);
    this.timeoutMs = init.timeoutMs;
    this.lastError = init.initialError ?? null;
  }

  recordProviderLog(entry: OllamaLogEntry): void {
    this.lastProviderOutcome = entry.outcome;
    this.lastLatencyMs = Math.max(0, Math.round(entry.latency_ms));
    if (entry.outcome !== "ok") {
      this.lastError = entry.outcome;
    }
  }

  recordBridgeOutcome(entry: { errorCode: ClassifierErrorCode | null; latencyMs: number }): void {
    this.lastProviderOutcome = entry.errorCode ?? "ok";
    this.lastLatencyMs = Math.max(0, Math.round(entry.latencyMs));
    if (entry.errorCode) {
      this.lastError = entry.errorCode;
    }
  }

  consumeLastProviderError(): ClassifierErrorCode | null {
    const out = this.lastProviderOutcome;
    this.lastProviderOutcome = null;
    if (!out || out === "ok") return null;
    return out;
  }

  record(input: ClassifierRecordInput): void {
    this.callsTotal += 1;
    if (input.mode === "shadow") this.shadowCallsTotal += 1;
    if (input.appliedFaq) this.appliedFaqTotal += 1;
    if (input.fallback) this.fallbackTotal += 1;
    this.lastOutcome = input.outcome.slice(0, 64);
    this.lastLatencyMs = Math.max(0, Math.round(input.latencyMs));
    this.lastError = input.errorCode;
    this.lastCalledAt = input.at.toISOString();
  }

  snapshot(): ClassifierHealthState {
    return {
      mode: this.mode,
      provider: this.provider,
      model: this.model,
      timeout_ms: this.timeoutMs,
      calls_total: this.callsTotal,
      shadow_calls_total: this.shadowCallsTotal,
      applied_faq_total: this.appliedFaqTotal,
      fallback_total: this.fallbackTotal,
      last_outcome: this.lastOutcome,
      last_latency_ms: this.lastLatencyMs,
      last_error: this.lastError,
      last_called_at: this.lastCalledAt,
    };
  }
}

export interface ResolvedClassifierRuntime {
  mode: ClassifierMode;
  provider: ModelProvider | null;
  telemetry: ClassifierTelemetry;
  bridgeHub: LlmBridgeHub | null;
  minConfidence: number;
}

/**
 * Resolves the WO-6 classifier runtime strictly from environment variables.
 * - Default mode is "off" (zero Ollama or bridge calls even if MODEL_PROVIDER is set).
 * - Permitted providers:
 *   1) "ollama": local loopback Ollama only.
 *   2) "local_bridge": outbound-polled PC Ollama bridge (shadow or on) with LLM_BRIDGE_TOKEN >= 16 chars.
 * - No hosted fallback is ever accepted.
 */
export function resolveClassifierRuntimeFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  opts: { fetchImpl?: typeof fetch; log?: (entry: OllamaLogEntry) => void; now?: () => Date } = {},
): ResolvedClassifierRuntime {
  const mode = parseClassifierMode(env.CLASSIFIER_MODE);
  const minConfidence = parseClassifierFaqMinConfidence(env.CLASSIFIER_FAQ_MIN_CONFIDENCE);
  const rawProvider = (env.MODEL_PROVIDER ?? "").trim().toLowerCase();
  const model = sanitizeModelName(env.OLLAMA_MODEL) ?? "qwen3:8b";
  const parsedTimeout = Number.parseInt(env.OLLAMA_TIMEOUT_MS ?? "", 10);
  const timeoutMs = Number.isSafeInteger(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 8000;
  const bridgeToken = (env.LLM_BRIDGE_TOKEN ?? "").trim();
  const hasValidBridgeToken = bridgeToken.length >= MIN_BRIDGE_TOKEN_LENGTH;
  const bridgeHeartbeatTtlMs = parseBridgeHeartbeatTtlMs(env.LLM_BRIDGE_HEARTBEAT_TTL_MS);
  const bridgeJobTimeoutMs = parseBridgeJobTimeoutMs(env.LLM_BRIDGE_JOB_TIMEOUT_MS, timeoutMs);

  // Validate loopback URL eagerly whenever MODEL_PROVIDER=ollama and OLLAMA_BASE_URL is supplied.
  const baseUrl = (env.OLLAMA_BASE_URL ?? "").trim() || "http://127.0.0.1:11434";
  if (rawProvider === "ollama" && (env.OLLAMA_BASE_URL ?? "").trim() !== "") {
    assertLoopbackUrl(baseUrl);
  }

  if (mode === "off") {
    const providerKind =
      rawProvider === "ollama" ? "ollama" : rawProvider === "local_bridge" ? "local_bridge" : "none";
    const telemetry = new ClassifierTelemetry({
      mode: "off",
      provider: providerKind,
      model: providerKind !== "none" ? model : null,
      timeoutMs: providerKind === "local_bridge" ? bridgeJobTimeoutMs : timeoutMs,
    });
    return { mode: "off", provider: null, telemetry, bridgeHub: null, minConfidence };
  }

  if (!rawProvider) {
    const telemetry = new ClassifierTelemetry({
      mode,
      provider: "none",
      model: null,
      timeoutMs,
      initialError: "provider_not_configured",
    });
    return { mode, provider: null, telemetry, bridgeHub: null, minConfidence };
  }

  if (rawProvider === "local_bridge") {
    if (!hasValidBridgeToken) {
      const telemetry = new ClassifierTelemetry({
        mode,
        provider: "local_bridge",
        model,
        timeoutMs: bridgeJobTimeoutMs,
        initialError: "provider_not_configured",
      });
      return { mode, provider: null, telemetry, bridgeHub: null, minConfidence };
    }
    const bridgeHub = new LlmBridgeHub({
      configured: true,
      configuredModel: model,
      heartbeatTtlMs: bridgeHeartbeatTtlMs,
      jobTimeoutMs: bridgeJobTimeoutMs,
      now: opts.now,
    });
    const telemetry = new ClassifierTelemetry({
      mode,
      provider: "local_bridge",
      model,
      timeoutMs: bridgeJobTimeoutMs,
    });
    const provider = createBridgeModelProvider({
      hub: bridgeHub,
      model,
      timeoutMs: bridgeJobTimeoutMs,
      onOutcome: (entry) => telemetry.recordBridgeOutcome(entry),
    });
    return { mode, provider, telemetry, bridgeHub, minConfidence };
  }

  if (rawProvider !== "ollama") {
    // No hosted fallback — only loopback Ollama or local_bridge is permitted (D5 / ADR-002).
    const telemetry = new ClassifierTelemetry({
      mode,
      provider: "none",
      model: null,
      timeoutMs,
      initialError: "unsupported_provider",
    });
    return { mode, provider: null, telemetry, bridgeHub: null, minConfidence };
  }

  // Strictly validate loopback URL before creating provider.
  assertLoopbackUrl(baseUrl);
  const telemetry = new ClassifierTelemetry({
    mode,
    provider: "ollama",
    model,
    timeoutMs,
  });
  const provider = createOllamaProvider({
    baseUrl,
    model,
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    log: (entry) => {
      telemetry.recordProviderLog(entry);
      opts.log?.(entry);
    },
  });
  return { mode, provider, telemetry, bridgeHub: null, minConfidence };
}

/** Read-only health derivation when no live ClassifierTelemetry instance was injected. */
export function resolveClassifierHealthFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ClassifierHealthState {
  const mode = parseClassifierMode(env.CLASSIFIER_MODE);
  const minConfidence = parseClassifierFaqMinConfidence(env.CLASSIFIER_FAQ_MIN_CONFIDENCE);
  const rawProvider = (env.MODEL_PROVIDER ?? "").trim().toLowerCase();
  const model = sanitizeModelName(env.OLLAMA_MODEL) ?? "qwen3:8b";
  const parsedTimeout = Number.parseInt(env.OLLAMA_TIMEOUT_MS ?? "", 10);
  const timeoutMs = Number.isSafeInteger(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 8000;
  const bridgeToken = (env.LLM_BRIDGE_TOKEN ?? "").trim();
  const bridgeJobTimeoutMs = parseBridgeJobTimeoutMs(env.LLM_BRIDGE_JOB_TIMEOUT_MS, timeoutMs);

  if (mode === "off") {
    const providerKind =
      rawProvider === "ollama" ? "ollama" : rawProvider === "local_bridge" ? "local_bridge" : "none";
    return new ClassifierTelemetry({
      mode: "off",
      provider: providerKind,
      model: providerKind !== "none" ? model : null,
      timeoutMs: providerKind === "local_bridge" ? bridgeJobTimeoutMs : timeoutMs,
    }).snapshot();
  }
  if (!rawProvider) {
    return new ClassifierTelemetry({
      mode,
      provider: "none",
      model: null,
      timeoutMs,
      initialError: "provider_not_configured",
    }).snapshot();
  }
  if (rawProvider === "local_bridge") {
    return new ClassifierTelemetry({
      mode,
      provider: "local_bridge",
      model,
      timeoutMs: bridgeJobTimeoutMs,
      initialError: bridgeToken.length >= MIN_BRIDGE_TOKEN_LENGTH ? null : "provider_not_configured",
    }).snapshot();
  }
  if (rawProvider !== "ollama") {
    return new ClassifierTelemetry({
      mode,
      provider: "none",
      model: null,
      timeoutMs,
      initialError: "unsupported_provider",
    }).snapshot();
  }
  return new ClassifierTelemetry({
    mode,
    provider: "ollama",
    model,
    timeoutMs,
  }).snapshot();
}
