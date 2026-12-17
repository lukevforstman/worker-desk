// Unit security tests for persistent outbound PC Ollama worker HMAC authentication (Spec v3 Gap #5).
import assert from "node:assert/strict";
import test from "node:test";
import {
  AiWorkerNonceStore,
  loadAiWorkerCredentials,
  signAiWorkerRequest,
  verifyAiWorkerRequest,
} from "./ai-worker-auth.ts";

test("loadAiWorkerCredentials requires explicit env vars with no default fallback secret", () => {
  assert.equal(loadAiWorkerCredentials({}), null);
  assert.equal(loadAiWorkerCredentials({ AI_WORKER_ID: "luke-pc-01" }), null);
  assert.equal(loadAiWorkerCredentials({ AI_WORKER_ID: "luke-pc-01", AI_WORKER_SECRET: "too-short" }), null);
  const ok = loadAiWorkerCredentials({
    AI_WORKER_ID: "luke-pc-01",
    AI_WORKER_SECRET: "synth_test_secret_32_bytes_minimum_ok",
  });
  assert.deepEqual(ok, {
    workerId: "luke-pc-01",
    secret: "synth_test_secret_32_bytes_minimum_ok",
  });
});

test("verifyAiWorkerRequest enforces disabled mode (503), valid HMAC, constant-time id/sig, +-30s skew, body tamper, and nonce replay rejection", () => {
  const creds = {
    workerId: "luke-pc-01",
    secret: "synth_test_secret_32_bytes_minimum_ok",
  };
  const now = new Date("2026-12-17T12:00:00.000Z");
  const body = JSON.stringify({ model: "qwen3:8b" });

  // 1. Unconfigured creds -> 503 ai_worker_disabled
  const disabled = verifyAiWorkerRequest({
    creds: null,
    nonceStore: new AiWorkerNonceStore(),
    method: "POST",
    pathname: "/api/ai-worker/lease",
    headers: {},
    rawBody: body,
    now,
  });
  assert.deepEqual(disabled, { ok: false, status: 503, error: "ai_worker_disabled" });

  // 2. Valid signed request succeeds once
  const nonceStore = new AiWorkerNonceStore();
  const signedHeaders = signAiWorkerRequest({
    creds,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    rawBody: body,
    now,
    nonce: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  });
  const ok = verifyAiWorkerRequest({
    creds,
    nonceStore,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    headers: signedHeaders,
    rawBody: body,
    now,
  });
  assert.deepEqual(ok, { ok: true, workerId: "luke-pc-01" });

  // 3. Replaying the exact same nonce -> 401 replayed_nonce
  const replay = verifyAiWorkerRequest({
    creds,
    nonceStore,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    headers: signedHeaders,
    rawBody: body,
    now,
  });
  assert.deepEqual(replay, { ok: false, status: 401, error: "replayed_nonce" });

  // 4. Tampered body -> 401 invalid_worker_signature
  const freshHeaders = signAiWorkerRequest({
    creds,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    rawBody: body,
    now,
  });
  const tampered = verifyAiWorkerRequest({
    creds,
    nonceStore,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    headers: freshHeaders,
    rawBody: JSON.stringify({ model: "evil-model" }),
    now,
  });
  assert.deepEqual(tampered, { ok: false, status: 401, error: "invalid_worker_signature" });

  // 5. Wrong path -> 401 invalid_worker_signature
  const wrongPath = verifyAiWorkerRequest({
    creds,
    nonceStore,
    method: "POST",
    pathname: "/api/ai-worker/result",
    headers: freshHeaders,
    rawBody: body,
    now,
  });
  assert.deepEqual(wrongPath, { ok: false, status: 401, error: "invalid_worker_signature" });

  // 6. Timestamp skew > 30s -> 401 timestamp_out_of_window
  const staleHeaders = signAiWorkerRequest({
    creds,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    rawBody: body,
    now: new Date(now.getTime() - 31_000),
  });
  const stale = verifyAiWorkerRequest({
    creds,
    nonceStore,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    headers: staleHeaders,
    rawBody: body,
    now,
  });
  assert.deepEqual(stale, { ok: false, status: 401, error: "timestamp_out_of_window" });

  // 7. Wrong worker ID -> 401 invalid_worker_id
  const wrongIdHeaders = signAiWorkerRequest({
    creds: { ...creds, workerId: "rogue-pc-99" },
    method: "POST",
    pathname: "/api/ai-worker/lease",
    rawBody: body,
    now,
  });
  const wrongId = verifyAiWorkerRequest({
    creds,
    nonceStore,
    method: "POST",
    pathname: "/api/ai-worker/lease",
    headers: wrongIdHeaders,
    rawBody: body,
    now,
  });
  assert.deepEqual(wrongId, { ok: false, status: 401, error: "invalid_worker_id" });
});
