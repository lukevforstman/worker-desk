// WO-7 Periodic Outbound Dispatch Timer (default 30s).
// - Dispatches pending replies for every active channel without waiting for a new inbound message.
// - Retries pending Telegram first-contact disclosures when configured.
// - Skips overlapping ticks while a prior tick is still in flight (zero concurrent timer storms).
// - Clean shutdown via stop(): clears interval and awaits any in-flight tick (zero leaked handles).
// - Bounded retry backoff & dead-letter visibility via DispatchTimerTelemetry (zero worker text/secrets).
import type { Kysely } from "kysely";
import { expireTimedOutIntakeSessions } from "../core/intake/intake-store.ts";
import type { PersistenceDatabase } from "../core/persistence/database.ts";
import {
  computeRetryBackoffMs,
  dispatchPendingReplies,
  isTransientChannelError,
  type OutboundDispatchChannel,
  type OutboundRetryPolicy,
  type OutboundSender,
} from "./outbound-dispatch.ts";

export { computeRetryBackoffMs, isTransientChannelError };

export const DEFAULT_DISPATCH_INTERVAL_MS = 30_000;
export const MIN_DISPATCH_INTERVAL_MS = 1_000;
export const MAX_DISPATCH_INTERVAL_MS = 300_000;

export const DEFAULT_DISPATCH_RETRY_POLICY: Required<OutboundRetryPolicy> = {
  maxAttempts: 3,
  baseBackoffMs: 30_000,
  maxBackoffMs: 120_000,
};

export class DispatchTimerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DispatchTimerConfigError";
  }
}

export function validateDispatchIntervalMs(ms: number): number {
  if (!Number.isSafeInteger(ms) || ms < MIN_DISPATCH_INTERVAL_MS || ms > MAX_DISPATCH_INTERVAL_MS) {
    throw new DispatchTimerConfigError(
      `DISPATCH_INTERVAL_MS must be an integer between ${MIN_DISPATCH_INTERVAL_MS} and ${MAX_DISPATCH_INTERVAL_MS} ms.`,
    );
  }
  return ms;
}

export function parseDispatchIntervalMs(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return DEFAULT_DISPATCH_INTERVAL_MS;
  if (!/^\d+$/.test(trimmed)) {
    throw new DispatchTimerConfigError("DISPATCH_INTERVAL_MS must be a positive integer in milliseconds.");
  }
  return validateDispatchIntervalMs(Number.parseInt(trimmed, 10));
}

export interface DispatchTickResult {
  recovered: number;
  attempted: number;
  accepted: number;
  retried: number;
  failed: number;
  unknown: number;
  disclosuresDelivered: number;
}

export type DispatchTimerErrorCode = "dispatch_tick_error" | "channel_dead_letter";

export interface DispatchTimerState {
  timer_running: boolean;
  interval_ms: number;
  max_attempts: number;
  base_backoff_ms: number;
  ticks_total: number;
  skipped_overlaps_total: number;
  dispatched_accepted_total: number;
  dispatched_retried_total: number;
  dispatched_failed_total: number;
  last_tick_at: string | null;
  last_tick_duration_ms: number | null;
  last_error: DispatchTimerErrorCode | null;
}

export class DispatchTimerTelemetry {
  private running = false;
  private readonly intervalMs: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private ticksTotal = 0;
  private skippedOverlapsTotal = 0;
  private acceptedTotal = 0;
  private retriedTotal = 0;
  private failedTotal = 0;
  private lastTickAt: string | null = null;
  private lastTickDurationMs: number | null = null;
  private lastError: DispatchTimerErrorCode | null = null;

  constructor(init: { intervalMs: number; maxAttempts?: number; baseBackoffMs?: number }) {
    this.intervalMs = init.intervalMs;
    this.maxAttempts = init.maxAttempts ?? DEFAULT_DISPATCH_RETRY_POLICY.maxAttempts;
    this.baseBackoffMs = init.baseBackoffMs ?? DEFAULT_DISPATCH_RETRY_POLICY.baseBackoffMs;
  }

  setRunning(running: boolean): void {
    this.running = running;
  }

  recordSkippedOverlap(): void {
    this.skippedOverlapsTotal += 1;
  }

  recordTickSuccess(result: DispatchTickResult, durationMs: number, at: Date): void {
    this.ticksTotal += 1;
    this.acceptedTotal += result.accepted;
    this.retriedTotal += result.retried;
    this.failedTotal += result.failed;
    this.lastTickAt = at.toISOString();
    this.lastTickDurationMs = Math.max(0, Math.round(durationMs));
    if (result.failed > 0) {
      this.lastError = "channel_dead_letter";
    } else if (result.accepted > 0) {
      this.lastError = null;
    }
  }

  recordTickError(durationMs: number, at: Date): void {
    this.ticksTotal += 1;
    this.lastTickAt = at.toISOString();
    this.lastTickDurationMs = Math.max(0, Math.round(durationMs));
    // Strictly bounded error code — never stores raw Error.message, worker text, or secrets.
    this.lastError = "dispatch_tick_error";
  }

  snapshot(): DispatchTimerState {
    return {
      timer_running: this.running,
      interval_ms: this.intervalMs,
      max_attempts: this.maxAttempts,
      base_backoff_ms: this.baseBackoffMs,
      ticks_total: this.ticksTotal,
      skipped_overlaps_total: this.skippedOverlapsTotal,
      dispatched_accepted_total: this.acceptedTotal,
      dispatched_retried_total: this.retriedTotal,
      dispatched_failed_total: this.failedTotal,
      last_tick_at: this.lastTickAt,
      last_tick_duration_ms: this.lastTickDurationMs,
      last_error: this.lastError,
    };
  }
}

export interface DispatchChannelTarget {
  channel: OutboundDispatchChannel;
  sender: OutboundSender;
}

export interface DispatchTimerOptions {
  intervalMs?: number;
  now?: () => Date;
  retryPolicy?: OutboundRetryPolicy;
  db?: Kysely<PersistenceDatabase>;
  channels?: readonly DispatchChannelTarget[];
  retryPendingDisclosures?: () => Promise<{ attempted: number; delivered: number; failed: number }>;
  /** Optional custom tick implementation (used in pure unit tests). */
  runTick?: () => Promise<DispatchTickResult>;
  setIntervalImpl?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalImpl?: (handle: ReturnType<typeof setInterval>) => void;
}

export interface DispatchTimerController {
  readonly telemetry: DispatchTimerTelemetry;
  start(): void;
  stop(): Promise<void>;
  runOnce(): Promise<DispatchTickResult | { skipped: true }>;
  waitForIdle(): Promise<void>;
}

export function createDispatchTimer(options: DispatchTimerOptions): DispatchTimerController {
  const intervalMs = validateDispatchIntervalMs(options.intervalMs ?? DEFAULT_DISPATCH_INTERVAL_MS);
  const now = options.now ?? (() => new Date());
  const retryPolicy: Required<OutboundRetryPolicy> = {
    maxAttempts: Math.max(1, options.retryPolicy?.maxAttempts ?? DEFAULT_DISPATCH_RETRY_POLICY.maxAttempts),
    baseBackoffMs: Math.max(0, options.retryPolicy?.baseBackoffMs ?? DEFAULT_DISPATCH_RETRY_POLICY.baseBackoffMs),
    maxBackoffMs: Math.max(
      options.retryPolicy?.baseBackoffMs ?? DEFAULT_DISPATCH_RETRY_POLICY.baseBackoffMs,
      options.retryPolicy?.maxBackoffMs ?? DEFAULT_DISPATCH_RETRY_POLICY.maxBackoffMs,
    ),
  };
  const setInt = options.setIntervalImpl ?? ((fn, ms) => setInterval(fn, ms));
  const clearInt = options.clearIntervalImpl ?? ((h) => clearInterval(h));
  const telemetry = new DispatchTimerTelemetry({
    intervalMs,
    maxAttempts: retryPolicy.maxAttempts,
    baseBackoffMs: retryPolicy.baseBackoffMs,
  });

  const executeTick = async (): Promise<DispatchTickResult> => {
    if (options.runTick) {
      return options.runTick();
    }
    const db = options.db;
    const channels = options.channels ?? [];
    const totals: DispatchTickResult = {
      recovered: 0,
      attempted: 0,
      accepted: 0,
      retried: 0,
      failed: 0,
      unknown: 0,
      disclosuresDelivered: 0,
    };
    if (db) {
      // Spec Kit 001 (ID-3): silent 15-minute intake inactivity timeout sweep (zero timeout nag messages).
      await expireTimedOutIntakeSessions(db, now());
      for (const target of channels) {
        const rep = await dispatchPendingReplies(db, target.sender, {
          now,
          channel: target.channel,
          retryPolicy,
          onRetryScheduled: () => {
            totals.retried += 1;
          },
        });
        totals.recovered += rep.recovered;
        totals.attempted += rep.attempted;
        totals.accepted += rep.accepted;
        totals.failed += rep.failed;
        totals.unknown += rep.unknown;
      }
    }
    if (options.retryPendingDisclosures) {
      const disc = await options.retryPendingDisclosures();
      totals.disclosuresDelivered += disc.delivered;
    }
    return totals;
  };

  let handle: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<DispatchTickResult> | null = null;

  const runOnce = async (): Promise<DispatchTickResult | { skipped: true }> => {
    if (inFlight) {
      telemetry.recordSkippedOverlap();
      return { skipped: true };
    }
    const startedMs = Date.now();
    const task = (async () => {
      try {
        const res = await executeTick();
        telemetry.recordTickSuccess(res, Date.now() - startedMs, now());
        return res;
      } catch {
        telemetry.recordTickError(Date.now() - startedMs, now());
        return {
          recovered: 0,
          attempted: 0,
          accepted: 0,
          retried: 0,
          failed: 0,
          unknown: 0,
          disclosuresDelivered: 0,
        };
      } finally {
        inFlight = null;
      }
    })();
    inFlight = task;
    return task;
  };

  return {
    telemetry,
    start() {
      if (handle !== null) return;
      telemetry.setRunning(true);
      handle = setInt(() => {
        void runOnce();
      }, intervalMs);
    },
    async stop() {
      if (handle !== null) {
        clearInt(handle);
        handle = null;
      }
      telemetry.setRunning(false);
      if (inFlight) {
        await inFlight;
      }
    },
    runOnce,
    async waitForIdle() {
      if (inFlight) {
        await inFlight;
      }
    },
  };
}
