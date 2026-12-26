import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  computeRetryBackoffMs,
  createDispatchTimer,
  DispatchTimerConfigError,
  isTransientChannelError,
  parseDispatchIntervalMs,
  validateDispatchIntervalMs,
} from "./dispatch-timer.ts";

test("WO-7 (6) config interval validation: defaults to 30000ms and rejects invalid/out-of-range values", () => {
  assert.equal(parseDispatchIntervalMs(undefined), 30_000);
  assert.equal(parseDispatchIntervalMs(""), 30_000);
  assert.equal(parseDispatchIntervalMs("30000"), 30_000);
  assert.equal(parseDispatchIntervalMs("15000"), 15_000);

  for (const bad of ["0", "-500", "abc", "500", "300001", "12.5"]) {
    assert.throws(() => parseDispatchIntervalMs(bad), DispatchTimerConfigError, `Must reject ${bad}`);
  }
  assert.throws(() => validateDispatchIntervalMs(0), DispatchTimerConfigError);
  assert.throws(() => validateDispatchIntervalMs(999), DispatchTimerConfigError);
  assert.throws(() => validateDispatchIntervalMs(300_001), DispatchTimerConfigError);

  const envEx = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
  assert.ok(envEx.includes("DISPATCH_INTERVAL_MS=30000"), ".env.example must document DISPATCH_INTERVAL_MS=30000");
  assert.ok(envEx.includes("CLASSIFIER_MODE=off"), ".env.example must keep CLASSIFIER_MODE=off default");
});

test("WO-7 (1, 2, 6) injected clock timer: dispatches every 30s without inbound message, skips overlapping ticks, and shuts down cleanly with zero leaked intervals", async () => {
  let scheduledCallback: (() => void) | null = null;
  let scheduledMs = 0;
  let activeIntervals = 0;
  const fakeHandle = { id: 1 } as unknown as ReturnType<typeof setInterval>;

  let releaseFirstTick!: () => void;
  const firstTickGate = new Promise<void>((r) => {
    releaseFirstTick = r;
  });
  let runCount = 0;

  let clockMs = Date.parse("2026-12-26T12:00:00.000Z");
  const timer = createDispatchTimer({
    intervalMs: 30_000,
    now: () => new Date(clockMs),
    setIntervalImpl: (fn, ms) => {
      scheduledCallback = fn;
      scheduledMs = ms;
      activeIntervals += 1;
      return fakeHandle;
    },
    clearIntervalImpl: () => {
      activeIntervals -= 1;
      scheduledCallback = null;
    },
    runTick: async () => {
      runCount += 1;
      if (runCount === 1) {
        await firstTickGate;
      }
      return {
        recovered: 0,
        attempted: 1,
        accepted: 1,
        retried: 0,
        failed: 0,
        unknown: 0,
        disclosuresDelivered: 0,
      };
    },
  });

  timer.start();
  assert.equal(scheduledMs, 30_000);
  assert.equal(activeIntervals, 1);
  assert.equal(timer.telemetry.snapshot().timer_running, true);

  // Tick 1 starts and blocks inside firstTickGate
  clockMs += 30_000;
  scheduledCallback!();
  // Tick 2 fires while Tick 1 is still running -> MUST be skipped (zero overlap!)
  clockMs += 30_000;
  scheduledCallback!();
  assert.equal(runCount, 1, "Overlapping tick must be skipped while previous tick is in flight");
  assert.equal(timer.telemetry.snapshot().skipped_overlaps_total, 1);

  // Release Tick 1 and let it finish cleanly
  releaseFirstTick();
  await timer.waitForIdle();
  assert.equal(timer.telemetry.snapshot().ticks_total, 1);
  assert.equal(timer.telemetry.snapshot().dispatched_accepted_total, 1);
  assert.equal(timer.telemetry.snapshot().last_error, null);

  // Tick 3 runs cleanly now that Tick 1 finished
  clockMs += 30_000;
  scheduledCallback!();
  await timer.waitForIdle();
  assert.equal(runCount, 2);
  assert.equal(timer.telemetry.snapshot().ticks_total, 2);

  // Clean shutdown clears interval and leaves zero active handles
  await timer.stop();
  assert.equal(activeIntervals, 0, "stop() must clear interval with zero leaked handles");
  assert.equal(timer.telemetry.snapshot().timer_running, false);
});

test("WO-7 (4 & 7) bounded exponential backoff helper & redacted error telemetry (no worker text or secrets)", async () => {
  assert.equal(isTransientChannelError(429), true);
  assert.equal(isTransientChannelError(500), true);
  assert.equal(isTransientChannelError(502), true);
  assert.equal(isTransientChannelError(503), true);
  assert.equal(isTransientChannelError(400), false);
  assert.equal(isTransientChannelError(403), false);
  assert.equal(isTransientChannelError(131047), false);

  assert.equal(computeRetryBackoffMs(1, 30_000, 120_000), 30_000);
  assert.equal(computeRetryBackoffMs(2, 30_000, 120_000), 60_000);
  assert.equal(computeRetryBackoffMs(3, 30_000, 120_000), 120_000);
  assert.equal(computeRetryBackoffMs(4, 30_000, 120_000), 120_000);

  // Tick exception is caught cleanly and redacted (never leaks secret text into telemetry)
  const timer = createDispatchTimer({
    intervalMs: 30_000,
    now: () => new Date("2026-12-26T12:00:00.000Z"),
    runTick: async () => {
      throw new Error("Bearer SECRET_TOKEN_12345 worker said private stuff");
    },
  });
  await timer.runOnce();
  const snap = timer.telemetry.snapshot();
  assert.equal(snap.last_error, "dispatch_tick_error");
  assert.equal(JSON.stringify(snap).includes("SECRET_TOKEN_12345"), false);
  assert.equal(JSON.stringify(snap).includes("private stuff"), false);

  // Idle ticks (attempted=0) must NOT erase last_error; a real accepted send clears it
  let tickMode: "fail" | "idle" | "accept" = "fail";
  const stickyTimer = createDispatchTimer({
    intervalMs: 30_000,
    now: () => new Date("2026-12-26T12:00:00.000Z"),
    runTick: async () =>
      tickMode === "fail"
        ? { recovered: 0, attempted: 1, accepted: 0, retried: 0, failed: 1, unknown: 0, disclosuresDelivered: 0 }
        : tickMode === "idle"
          ? { recovered: 0, attempted: 0, accepted: 0, retried: 0, failed: 0, unknown: 0, disclosuresDelivered: 0 }
          : { recovered: 0, attempted: 1, accepted: 1, retried: 0, failed: 0, unknown: 0, disclosuresDelivered: 0 },
  });
  await stickyTimer.runOnce();
  assert.equal(stickyTimer.telemetry.snapshot().last_error, "channel_dead_letter");
  tickMode = "idle";
  await stickyTimer.runOnce();
  assert.equal(stickyTimer.telemetry.snapshot().last_error, "channel_dead_letter", "Idle tick must preserve last_error");
  tickMode = "accept";
  await stickyTimer.runOnce();
  assert.equal(stickyTimer.telemetry.snapshot().last_error, null, "Successful send clears last_error");
});
