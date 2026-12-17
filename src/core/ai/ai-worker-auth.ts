// Revocable per-device HMAC-SHA256 authentication for persistent outbound PC Ollama worker (Spec v3 Gap #5).
// Security invariants:
//   - Credentials come strictly from env (AI_WORKER_ID, AI_WORKER_SECRET) — ZERO defaults/fallbacks.
//   - Completely isolated from Staff Desk session cookies and Admin credentials.
//   - Constant-time HMAC-SHA256 over METHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256(RAW_BODY).
//   - Strict +-30s timestamp skew check + single-use nonce replay cache.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const AI_WORKER_MAX_SKEW_SECONDS = 30;
export const AI_WORKER_NONCE_TTL_MS = 60_000;

export interface AiWorkerCredentials {
  readonly workerId: string;
  readonly secret: string;
}

export type SignedAiWorkerHeaders = {
  "x-ai-worker-id": string;
  "x-ai-worker-timestamp": string;
  "x-ai-worker-nonce": string;
  "x-ai-worker-signature": string;
};

export function loadAiWorkerCredentials(env: Readonly<Record<string, string | undefined>>): AiWorkerCredentials | null {
  const workerId = (env.AI_WORKER_ID ?? "").trim();
  const secret = (env.AI_WORKER_SECRET ?? "").trim();
  if (!workerId || !secret || secret.length < 16) {
    return null;
  }
  return { workerId, secret };
}

function sha256Hex(rawBody: Buffer | string): string {
  return createHash("sha256").update(rawBody).digest("hex");
}

function canonicalPayload(method: string, pathname: string, timestampSec: string, nonce: string, rawBody: Buffer | string): string {
  return `${method.toUpperCase()}\n${pathname}\n${timestampSec}\n${nonce}\n${sha256Hex(rawBody)}`;
}

export function signAiWorkerRequest(params: {
  creds: AiWorkerCredentials;
  method: string;
  pathname: string;
  rawBody: Buffer | string;
  now?: Date;
  nonce?: string;
}): SignedAiWorkerHeaders {
  const ts = String(Math.floor((params.now ?? new Date()).getTime() / 1000));
  const nonce = params.nonce ?? randomBytes(16).toString("hex");
  const payload = canonicalPayload(params.method, params.pathname, ts, nonce, params.rawBody);
  const sig = createHmac("sha256", params.creds.secret).update(payload).digest("hex");
  return {
    "x-ai-worker-id": params.creds.workerId,
    "x-ai-worker-timestamp": ts,
    "x-ai-worker-nonce": nonce,
    "x-ai-worker-signature": sig,
  };
}

export class AiWorkerNonceStore {
  private readonly seen = new Map<string, number>();

  /** Returns true if nonce is fresh and recorded; false if already seen (replay). */
  consume(nonce: string, nowMs: number): boolean {
    for (const [key, exp] of this.seen) {
      if (exp <= nowMs) this.seen.delete(key);
    }
    if (this.seen.has(nonce)) return false;
    this.seen.set(nonce, nowMs + AI_WORKER_NONCE_TTL_MS);
    return true;
  }
}

export type AiWorkerAuthResult =
  | { ok: true; workerId: string }
  | { ok: false; status: 401 | 503; error: string };

function readHeader(headers: Record<string, string | string[] | undefined>, key: string): string {
  const raw = headers[key] ?? headers[key.toLowerCase()];
  if (Array.isArray(raw)) return (raw[0] ?? "").trim();
  return typeof raw === "string" ? raw.trim() : "";
}

export function verifyAiWorkerRequest(params: {
  creds: AiWorkerCredentials | null;
  nonceStore: AiWorkerNonceStore;
  method: string;
  pathname: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer | string;
  now?: Date;
}): AiWorkerAuthResult {
  if (!params.creds) {
    return { ok: false, status: 503, error: "ai_worker_disabled" };
  }

  const workerId = readHeader(params.headers, "x-ai-worker-id");
  const tsRaw = readHeader(params.headers, "x-ai-worker-timestamp");
  const nonce = readHeader(params.headers, "x-ai-worker-nonce");
  const sigHex = readHeader(params.headers, "x-ai-worker-signature");

  if (!workerId || !tsRaw || !nonce || !sigHex || nonce.length < 16 || nonce.length > 128) {
    return { ok: false, status: 401, error: "missing_worker_auth" };
  }
  if (!/^\d{10,12}$/.test(tsRaw) || !/^[0-9a-f]{64}$/i.test(sigHex)) {
    return { ok: false, status: 401, error: "malformed_worker_auth" };
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const nowSec = Math.floor(nowMs / 1000);
  const tsSec = Number.parseInt(tsRaw, 10);
  if (!Number.isSafeInteger(tsSec) || Math.abs(nowSec - tsSec) > AI_WORKER_MAX_SKEW_SECONDS) {
    return { ok: false, status: 401, error: "timestamp_out_of_window" };
  }

  const expectedIdBuf = Buffer.from(params.creds.workerId, "utf8");
  const actualIdBuf = Buffer.from(workerId, "utf8");
  if (expectedIdBuf.length !== actualIdBuf.length || !timingSafeEqual(expectedIdBuf, actualIdBuf)) {
    return { ok: false, status: 401, error: "invalid_worker_id" };
  }

  const payload = canonicalPayload(params.method, params.pathname, tsRaw, nonce, params.rawBody);
  const expectedSig = Buffer.from(createHmac("sha256", params.creds.secret).update(payload).digest("hex"), "hex");
  const actualSig = Buffer.from(sigHex.toLowerCase(), "hex");
  if (expectedSig.length !== actualSig.length || !timingSafeEqual(expectedSig, actualSig)) {
    return { ok: false, status: 401, error: "invalid_worker_signature" };
  }

  if (!params.nonceStore.consume(`${workerId}:${nonce}`, nowMs)) {
    return { ok: false, status: 401, error: "replayed_nonce" };
  }

  return { ok: true, workerId: params.creds.workerId };
}
