// Secure Outbound-Polled Local PC Qwen Shadow Bridge (VPS Hub + ModelProvider).
// - Zero inbound PC port, zero public Ollama exposure: Luke's PC polls VPS over outbound HTTPS only.
// - Bearer token strictly from env (LLM_BRIDGE_TOKEN >= 16 chars), verified via timingSafeEqual(sha256).
// - Ephemeral in-memory job queue ONLY (no new DB table, no worker text persisted to disk/DB/logs).
// - Raw worker text is purged immediately on result submission, timeout, or expiry.
// - Server re-validates every daemon result through strict 9-field parseClassification() + closed card list (with fail-closed v1 8-field compatibility).
// - Fail-closed: PC offline/stale, timeout, queue full, or bad JSON/shape -> null (existing fallback, zero reply change).
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  parseClassification,
  type ModelClassification,
  type ModelClassifierInput,
  type ModelProvider,
  type RecentFaqContext,
} from "./model-provider.ts";
import {
  sanitizeModelName,
  type ClassifierErrorCode,
} from "./classifier-runtime.ts";

export const BRIDGE_PROTOCOL_VERSION = 2 as const;
export const MIN_BRIDGE_TOKEN_LENGTH = 16;
export const DEFAULT_BRIDGE_HEARTBEAT_TTL_MS = 30_000;
export const DEFAULT_BRIDGE_JOB_TIMEOUT_MS = 8_000;
export const MAX_BRIDGE_PENDING_JOBS = 16;
const COMPLETED_RECEIPT_TTL_MS = 60_000;
const MAX_COMPLETED_RECEIPTS = 100;
const SAFE_WORKER_ID_RE = /^[A-Za-z0-9._-]{1,48}$/;

export interface LlmBridgeStatusSnapshot {
  configured: boolean;
  online: boolean;
  status: "online" | "offline" | "unconfigured";
  worker_id: string | null;
  model: string | null;
  ollama_ok: boolean;
  last_heartbeat_at: string | null;
  heartbeat_age_ms: number | null;
  heartbeat_ttl_ms: number;
  pending_jobs: number;
  protocol_version: 1 | 2;
}

export interface LlmBridgeLogEvent {
  event: "heartbeat" | "claim" | "result" | "enqueue_rejected" | "timeout";
  job_id: string | null;
  outcome: string;
  latency_ms: number | null;
  model: string | null;
  online: boolean;
}

export interface ClaimedBridgeJob {
  job_id: string;
  claim_id: string;
  expires_at: string;
  input: {
    raw_worker_text: string;
    approved_english_cards: Array<{
      card_id: string;
      intent: string;
      text: string;
      aliases?: string[];
    }>;
    recent_faq_context?: RecentFaqContext;
  };
}

export interface BridgeResultInput {
  job_id: string;
  claim_id: string;
  ok: boolean;
  protocol_version?: unknown;
  classification?: unknown;
  error_code?: string | null;
  latency_ms?: number | null;
  model?: string | null;
}

export type BridgeResultOutcome =
  | { status: "accepted"; idempotent: false; outcome: "ok" | ClassifierErrorCode }
  | { status: "already_completed"; idempotent: true }
  | { status: "expired_or_unknown"; idempotent: true }
  | { status: "claim_mismatch"; idempotent: false };

interface ActiveBridgeJob {
  jobId: string;
  status: "queued" | "claimed";
  claimId: string | null;
  claimedBy: string | null;
  createdAtMs: number;
  expiresAtMs: number;
  allowedCardIds: Set<string>;
  input: ClaimedBridgeJob["input"] | null;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (result: { classification: ModelClassification | null; errorCode: ClassifierErrorCode | null; latencyMs: number }) => void;
}

interface CompletedReceipt {
  claimId: string;
  completedAtMs: number;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function verifyBridgeBearerToken(
  authHeader: string | undefined,
  expectedToken: string | null | undefined,
): "ok" | "not_configured" | "unauthorized" {
  const expected = (expectedToken ?? "").trim();
  if (expected.length < MIN_BRIDGE_TOKEN_LENGTH) {
    return "not_configured";
  }
  const raw = (authHeader ?? "").trim();
  if (!raw.toLowerCase().startsWith("bearer ")) {
    return "unauthorized";
  }
  const presented = raw.slice(7).trim();
  if (presented.length === 0) {
    return "unauthorized";
  }
  return timingSafeEqual(sha256(presented), sha256(expected)) ? "ok" : "unauthorized";
}

export function parseBridgeHeartbeatTtlMs(raw: string | undefined): number {
  const n = Number.parseInt((raw ?? "").trim(), 10);
  if (Number.isSafeInteger(n) && n >= 5_000 && n <= 300_000) return n;
  return DEFAULT_BRIDGE_HEARTBEAT_TTL_MS;
}

export function parseBridgeJobTimeoutMs(raw: string | undefined, fallback = DEFAULT_BRIDGE_JOB_TIMEOUT_MS): number {
  const n = Number.parseInt((raw ?? "").trim(), 10);
  if (Number.isSafeInteger(n) && n >= 1_000 && n <= 30_000) return n;
  return fallback;
}

function sanitizeWorkerId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_WORKER_ID_RE.test(trimmed)) return null;
  return trimmed;
}

function mapDaemonErrorCode(raw: unknown): ClassifierErrorCode {
  switch (raw) {
    case "timeout":
    case "redirect":
    case "http_error":
    case "network_error":
    case "bad_json":
    case "bad_shape":
    case "model_offline":
      return raw;
    default:
      return "network_error";
  }
}

export interface LlmBridgeHubConfig {
  configured: boolean;
  configuredModel: string | null;
  heartbeatTtlMs?: number;
  jobTimeoutMs?: number;
  maxPendingJobs?: number;
  now?: () => Date;
  log?: (entry: LlmBridgeLogEvent) => void;
}

export class LlmBridgeHub {
  private readonly configured: boolean;
  private readonly configuredModel: string | null;
  private readonly heartbeatTtlMs: number;
  private readonly jobTimeoutMs: number;
  private readonly maxPendingJobs: number;
  private readonly now: () => Date;
  private readonly log: (entry: LlmBridgeLogEvent) => void;

  private lastHeartbeatMs: number | null = null;
  private workerId: string | null = null;
  private reportedModel: string | null = null;
  private ollamaOk = false;
  private workerProtocolVersion: 1 | 2 = 2;

  private readonly jobs = new Map<string, ActiveBridgeJob>();
  private readonly completed = new Map<string, CompletedReceipt>();

  constructor(config: LlmBridgeHubConfig) {
    this.configured = config.configured;
    this.configuredModel = sanitizeModelName(config.configuredModel);
    this.heartbeatTtlMs = config.heartbeatTtlMs ?? DEFAULT_BRIDGE_HEARTBEAT_TTL_MS;
    this.jobTimeoutMs = config.jobTimeoutMs ?? DEFAULT_BRIDGE_JOB_TIMEOUT_MS;
    this.maxPendingJobs = config.maxPendingJobs ?? MAX_BRIDGE_PENDING_JOBS;
    this.now = config.now ?? (() => new Date());
    this.log = config.log ?? (() => {});
  }

  private pruneExpired(nowMs: number): void {
    for (const [id, job] of this.jobs.entries()) {
      if (job.expiresAtMs <= nowMs) {
        this.finishJob(id, job, null, "timeout", nowMs - job.createdAtMs);
      }
    }
    for (const [id, rec] of this.completed.entries()) {
      if (nowMs - rec.completedAtMs > COMPLETED_RECEIPT_TTL_MS) {
        this.completed.delete(id);
      }
    }
    while (this.completed.size > MAX_COMPLETED_RECEIPTS) {
      const oldest = this.completed.keys().next().value;
      if (oldest === undefined) break;
      this.completed.delete(oldest);
    }
  }

  private finishJob(
    jobId: string,
    job: ActiveBridgeJob,
    classification: ModelClassification | null,
    errorCode: ClassifierErrorCode | null,
    latencyMs: number,
  ): void {
    if (!this.jobs.has(jobId)) return;
    this.jobs.delete(jobId);
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    // Immediately purge raw worker text from memory.
    job.input = null;
    if (job.claimId) {
      this.completed.set(jobId, { claimId: job.claimId, completedAtMs: this.now().getTime() });
    }
    job.resolve({
      classification,
      errorCode,
      latencyMs: Math.max(0, Math.round(Number.isFinite(latencyMs) ? latencyMs : 0)),
    });
  }

  isOnline(at: Date = this.now()): boolean {
    if (!this.configured || this.lastHeartbeatMs === null || !this.ollamaOk) return false;
    const age = at.getTime() - this.lastHeartbeatMs;
    return age >= 0 && age <= this.heartbeatTtlMs;
  }

  recordHeartbeat(input: { worker_id?: unknown; model?: unknown; ollama_ok?: unknown; protocol_version?: unknown }): LlmBridgeStatusSnapshot {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    this.pruneExpired(nowMs);

    this.lastHeartbeatMs = nowMs;
    const wid = sanitizeWorkerId(input.worker_id);
    if (wid) this.workerId = wid;
    const mdl = sanitizeModelName(typeof input.model === "string" ? input.model : null);
    if (mdl) this.reportedModel = mdl;
    this.ollamaOk = input.ollama_ok === true;
    this.workerProtocolVersion = input.protocol_version === 2 ? 2 : 1;

    const snap = this.snapshot(nowDate);
    this.log({
      event: "heartbeat",
      job_id: null,
      outcome: snap.online ? "online" : "ollama_offline",
      latency_ms: null,
      model: snap.model,
      online: snap.online,
    });
    return snap;
  }

  snapshot(at: Date = this.now()): LlmBridgeStatusSnapshot {
    const nowMs = at.getTime();
    this.pruneExpired(nowMs);
    const ageMs = this.lastHeartbeatMs === null ? null : Math.max(0, nowMs - this.lastHeartbeatMs);
    const online = this.configured && this.ollamaOk && ageMs !== null && ageMs <= this.heartbeatTtlMs;
    const status: LlmBridgeStatusSnapshot["status"] = !this.configured
      ? "unconfigured"
      : online
        ? "online"
        : "offline";
    return {
      configured: this.configured,
      online,
      status,
      worker_id: this.workerId,
      model: this.reportedModel ?? this.configuredModel,
      ollama_ok: this.ollamaOk,
      last_heartbeat_at: this.lastHeartbeatMs === null ? null : new Date(this.lastHeartbeatMs).toISOString(),
      heartbeat_age_ms: ageMs,
      heartbeat_ttl_ms: this.heartbeatTtlMs,
      pending_jobs: this.jobs.size,
      protocol_version: BRIDGE_PROTOCOL_VERSION,
    };
  }

  enqueueAndWait(
    input: ModelClassifierInput,
    timeoutMs: number = this.jobTimeoutMs,
  ): Promise<{ classification: ModelClassification | null; errorCode: ClassifierErrorCode | null; latencyMs: number }> {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    this.pruneExpired(nowMs);

    if (!this.isOnline(nowDate)) {
      this.log({
        event: "enqueue_rejected",
        job_id: null,
        outcome: "model_offline",
        latency_ms: 0,
        model: this.reportedModel ?? this.configuredModel,
        online: false,
      });
      return Promise.resolve({ classification: null, errorCode: "model_offline", latencyMs: 0 });
    }

    if (this.jobs.size >= this.maxPendingJobs) {
      this.log({
        event: "enqueue_rejected",
        job_id: null,
        outcome: "queue_full",
        latency_ms: 0,
        model: this.reportedModel ?? this.configuredModel,
        online: true,
      });
      return Promise.resolve({ classification: null, errorCode: "model_offline", latencyMs: 0 });
    }

    const jobId = randomUUID();
    const effectiveTimeout = Math.max(50, Math.min(30_000, timeoutMs));
    const expiresAtMs = nowMs + effectiveTimeout;
    const allowedCardIds = new Set(input.approved_english_cards.map((c) => c.card_id));
    const copiedInput: ClaimedBridgeJob["input"] = {
      raw_worker_text: input.raw_worker_text,
      approved_english_cards: input.approved_english_cards.map((c) => ({
        card_id: c.card_id,
        intent: c.intent,
        text: c.text,
        ...(c.aliases ? { aliases: [...c.aliases] } : {}),
      })),
      ...(input.recent_faq_context
        ? {
            recent_faq_context: {
              previous_bot_card_id: input.recent_faq_context.previous_bot_card_id,
              previous_bot_topic: input.recent_faq_context.previous_bot_topic,
            },
          }
        : {}),
    };

    return new Promise((resolve) => {
      const job: ActiveBridgeJob = {
        jobId,
        status: "queued",
        claimId: null,
        claimedBy: null,
        createdAtMs: nowMs,
        expiresAtMs,
        allowedCardIds,
        input: copiedInput,
        timer: null,
        resolve,
      };
      job.timer = setTimeout(() => {
        const elapsed = this.now().getTime() - job.createdAtMs;
        this.log({
          event: "timeout",
          job_id: jobId,
          outcome: "timeout",
          latency_ms: elapsed,
          model: this.reportedModel ?? this.configuredModel,
          online: this.isOnline(),
        });
        this.finishJob(jobId, job, null, "timeout", elapsed);
      }, effectiveTimeout);
      if (typeof job.timer.unref === "function") {
        job.timer.unref();
      }
      this.jobs.set(jobId, job);
    });
  }

  claimNextJob(meta: { worker_id?: unknown; model?: unknown; ollama_ok?: unknown; protocol_version?: unknown } = {}): ClaimedBridgeJob | null {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    this.pruneExpired(nowMs);

    // Refresh heartbeat when the daemon actively polls (unless it explicitly reports ollama_ok=false).
    if (meta.ollama_ok !== undefined) {
      this.lastHeartbeatMs = nowMs;
      this.ollamaOk = meta.ollama_ok === true;
    } else if (this.lastHeartbeatMs !== null) {
      this.lastHeartbeatMs = nowMs;
    }
    const wid = sanitizeWorkerId(meta.worker_id);
    if (wid) this.workerId = wid;
    const mdl = sanitizeModelName(typeof meta.model === "string" ? meta.model : null);
    if (mdl) this.reportedModel = mdl;
    if (meta.protocol_version === 1 || meta.protocol_version === 2) {
      this.workerProtocolVersion = meta.protocol_version;
    }

    if (!this.ollamaOk) return null;

    for (const job of this.jobs.values()) {
      if (job.status !== "queued" || !job.input) continue;
      const claimId = randomUUID();
      job.status = "claimed";
      job.claimId = claimId;
      job.claimedBy = this.workerId;
      const payload = job.input;
      // Purge raw worker text from hub memory immediately upon handoff to daemon.
      job.input = null;
      this.log({
        event: "claim",
        job_id: job.jobId,
        outcome: "claimed",
        latency_ms: nowMs - job.createdAtMs,
        model: this.reportedModel ?? this.configuredModel,
        online: this.isOnline(nowDate),
      });
      return {
        job_id: job.jobId,
        claim_id: claimId,
        expires_at: new Date(job.expiresAtMs).toISOString(),
        input: payload,
      };
    }
    return null;
  }

  submitResult(input: BridgeResultInput): BridgeResultOutcome {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    this.pruneExpired(nowMs);

    const jobId = typeof input.job_id === "string" ? input.job_id.trim() : "";
    const claimId = typeof input.claim_id === "string" ? input.claim_id.trim() : "";
    if (!jobId || !claimId) {
      return { status: "expired_or_unknown", idempotent: true };
    }

    const doneRec = this.completed.get(jobId);
    if (doneRec) {
      if (doneRec.claimId === claimId) {
        return { status: "already_completed", idempotent: true };
      }
      return { status: "claim_mismatch", idempotent: false };
    }

    const job = this.jobs.get(jobId);
    if (!job) {
      return { status: "expired_or_unknown", idempotent: true };
    }
    if (job.status !== "claimed" || job.claimId !== claimId) {
      return { status: "claim_mismatch", idempotent: false };
    }

    const mdl = sanitizeModelName(typeof input.model === "string" ? input.model : null);
    if (mdl) this.reportedModel = mdl;
    const elapsed = Math.max(0, nowMs - job.createdAtMs);
    const reportedLatency =
      typeof input.latency_ms === "number" && Number.isFinite(input.latency_ms) && input.latency_ms >= 0
        ? Math.round(input.latency_ms)
        : elapsed;

    if (!input.ok) {
      const errCode = mapDaemonErrorCode(input.error_code);
      this.log({
        event: "result",
        job_id: jobId,
        outcome: errCode,
        latency_ms: reportedLatency,
        model: this.reportedModel ?? this.configuredModel,
        online: this.isOnline(nowDate),
      });
      this.finishJob(jobId, job, null, errCode, reportedLatency);
      return { status: "accepted", idempotent: false, outcome: errCode };
    }

    // Strict server-side 9-field JSON + closed card-list validation (FR-005).
    // Transitional v1 daemon compatibility: if an older v1 daemon submits an exact 8-field payload
    // (missing confidence) without protocol_version === 2, accept fail-closed with confidence = 0.0
    // (never auto-serves FAQ, never 100% bad_shape lockout) and log redacted upgrade warning.
    const parsedV2 = parseClassification(input.classification, job.allowedCardIds);
    if (parsedV2) {
      this.log({
        event: "result",
        job_id: jobId,
        outcome: "ok",
        latency_ms: reportedLatency,
        model: this.reportedModel ?? this.configuredModel,
        online: this.isOnline(nowDate),
      });
      this.finishJob(jobId, job, parsedV2, null, reportedLatency);
      return { status: "accepted", idempotent: false, outcome: "ok" };
    }

    const parsedLegacyV1 =
      input.protocol_version !== 2
        ? parseClassification(input.classification, job.allowedCardIds, { allowLegacyV1: true })
        : null;
    if (parsedLegacyV1) {
      this.log({
        event: "result",
        job_id: jobId,
        outcome: "bridge_protocol_v1_upgrade_required",
        latency_ms: reportedLatency,
        model: this.reportedModel ?? this.configuredModel,
        online: this.isOnline(nowDate),
      });
      this.finishJob(jobId, job, parsedLegacyV1, null, reportedLatency);
      return { status: "accepted", idempotent: false, outcome: "ok" };
    }

    this.log({
      event: "result",
      job_id: jobId,
      outcome: "bad_shape",
      latency_ms: reportedLatency,
      model: this.reportedModel ?? this.configuredModel,
      online: this.isOnline(nowDate),
    });
    this.finishJob(jobId, job, null, "bad_shape", reportedLatency);
    return { status: "accepted", idempotent: false, outcome: "bad_shape" };
  }

  /** Cancels any pending timers (useful on graceful shutdown / test teardown). */
  close(): void {
    for (const [id, job] of this.jobs.entries()) {
      this.finishJob(id, job, null, "model_offline", 0);
    }
  }
}

export function createBridgeModelProvider(opts: {
  hub: LlmBridgeHub;
  model: string;
  timeoutMs: number;
  onOutcome?: (outcome: { errorCode: ClassifierErrorCode | null; latencyMs: number }) => void;
}): ModelProvider {
  const modelName = sanitizeModelName(opts.model) ?? "qwen3:8b";
  return {
    name: `local_bridge:${modelName}`,
    async classify(input: ModelClassifierInput): Promise<ModelClassification | null> {
      const res = await opts.hub.enqueueAndWait(input, opts.timeoutMs);
      opts.onOutcome?.({ errorCode: res.errorCode, latencyMs: res.latencyMs });
      return res.classification;
    },
  };
}
