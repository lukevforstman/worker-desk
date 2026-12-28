// Outbound-Only Local PC Qwen Shadow Daemon.
// - Runs on Luke's PC alongside loopback Ollama (http://127.0.0.1:11434, model qwen3:8b).
// - Polls Worker Desk VPS over outbound HTTPS ONLY (no inbound PC port, no public Ollama).
// - Reuses the exact existing createOllamaProvider() (strict 8-field JSON schema + loopback guard + hard timeout).
// - NEVER logs LLM_BRIDGE_TOKEN, Authorization headers, or raw worker message text.
import { hostname } from "node:os";
import { pathToFileURL } from "node:url";
import {
  assertLoopbackUrl,
  createOllamaProvider,
  type OllamaLogEntry,
} from "./ollama-provider.ts";
import type { ModelProvider } from "./model-provider.ts";
import {
  MIN_BRIDGE_TOKEN_LENGTH,
  type ClaimedBridgeJob,
} from "./remote-bridge.ts";
import { sanitizeModelName } from "./classifier-runtime.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export class BridgeDaemonConfigError extends Error {}

export function assertBridgeServerUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_URL is not a valid URL.");
  }
  if (url.username || url.password) {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_URL must not contain embedded credentials.");
  }
  if (url.protocol === "https:") {
    return url;
  }
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    return url;
  }
  throw new BridgeDaemonConfigError(
    "LLM_BRIDGE_URL must use https:// for remote VPS hosts (plain http:// is allowed for loopback tests only).",
  );
}

export interface LocalQwenDaemonConfig {
  bridgeBaseUrl: string;
  bridgeToken: string;
  workerId: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaTimeoutMs: number;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  httpTimeoutMs?: number;
  maxResultRetries?: number;
  fetchImpl?: typeof fetch;
  ollamaProvider?: ModelProvider;
  probeOllama?: () => Promise<boolean>;
  log?: (entry: { event: string; outcome: string; job_id?: string; latency_ms?: number; model?: string }) => void;
}

export function loadDaemonConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): LocalQwenDaemonConfig {
  const rawUrl = (env.LLM_BRIDGE_URL ?? "").trim();
  if (!rawUrl) {
    throw new BridgeDaemonConfigError("Missing required env var: LLM_BRIDGE_URL");
  }
  assertBridgeServerUrl(rawUrl);

  const token = (env.LLM_BRIDGE_TOKEN ?? "").trim();
  if (token.length < MIN_BRIDGE_TOKEN_LENGTH) {
    throw new BridgeDaemonConfigError(
      `LLM_BRIDGE_TOKEN must be set via environment and at least ${MIN_BRIDGE_TOKEN_LENGTH} characters.`,
    );
  }

  const ollamaBaseUrl = (env.OLLAMA_BASE_URL ?? "").trim() || "http://127.0.0.1:11434";
  assertLoopbackUrl(ollamaBaseUrl);

  const ollamaModel = sanitizeModelName(env.OLLAMA_MODEL) ?? "qwen3:8b";
  const parsedTimeout = Number.parseInt(env.OLLAMA_TIMEOUT_MS ?? "", 10);
  const ollamaTimeoutMs =
    Number.isSafeInteger(parsedTimeout) && parsedTimeout >= 1000 && parsedTimeout <= 30000
      ? parsedTimeout
      : 8000;

  const parsedPoll = Number.parseInt(env.LLM_BRIDGE_POLL_MS ?? "", 10);
  const pollIntervalMs =
    Number.isSafeInteger(parsedPoll) && parsedPoll >= 250 && parsedPoll <= 10000
      ? parsedPoll
      : 1000;

  const parsedHb = Number.parseInt(env.LLM_BRIDGE_HEARTBEAT_MS ?? "", 10);
  const heartbeatIntervalMs =
    Number.isSafeInteger(parsedHb) && parsedHb >= 2000 && parsedHb <= 60000
      ? parsedHb
      : 10000;

  const rawWorkerId = (env.LLM_BRIDGE_WORKER_ID ?? "").trim() || hostname().replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32) || "local-pc";
  return {
    bridgeBaseUrl: rawUrl.replace(/\/+$/, ""),
    bridgeToken: token,
    workerId: rawWorkerId,
    ollamaBaseUrl,
    ollamaModel,
    ollamaTimeoutMs,
    pollIntervalMs,
    heartbeatIntervalMs,
  };
}

export async function probeLocalOllamaModel(opts: {
  ollamaBaseUrl: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const base = assertLoopbackUrl(opts.ollamaBaseUrl);
  const endpoint = new URL("/api/tags", base).toString();
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(endpoint, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 2500),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const list = Array.isArray(data.models) ? data.models : [];
    const target = opts.model.toLowerCase();
    return list.some((m) => {
      const n = String(m.name ?? m.model ?? "").toLowerCase();
      return n === target || n.startsWith(`${target}:`);
    });
  } catch {
    return false;
  }
}

export interface LocalQwenDaemon {
  sendHeartbeat(): Promise<{ ok: boolean; ollamaOk: boolean }>;
  pollOnce(): Promise<{ processed: boolean; jobId: string | null; outcome: string }>;
  start(): void;
  stop(): void;
}

export function createLocalQwenDaemon(config: LocalQwenDaemonConfig): LocalQwenDaemon {
  assertBridgeServerUrl(config.bridgeBaseUrl);
  assertLoopbackUrl(config.ollamaBaseUrl);
  if (config.bridgeToken.trim().length < MIN_BRIDGE_TOKEN_LENGTH) {
    throw new BridgeDaemonConfigError(
      `LLM_BRIDGE_TOKEN must be at least ${MIN_BRIDGE_TOKEN_LENGTH} characters.`,
    );
  }

  const doFetch = config.fetchImpl ?? fetch;
  const httpTimeoutMs = config.httpTimeoutMs ?? 6000;
  const maxResultRetries = Math.max(0, Math.min(3, config.maxResultRetries ?? 2));
  const log = config.log ?? (() => {});

  let lastOllamaOutcome: OllamaLogEntry["outcome"] | null = null;
  const provider: ModelProvider =
    config.ollamaProvider ??
    createOllamaProvider({
      baseUrl: config.ollamaBaseUrl,
      model: config.ollamaModel,
      timeoutMs: config.ollamaTimeoutMs,
      fetchImpl: doFetch,
      log: (entry) => {
        lastOllamaOutcome = entry.outcome;
      },
    });

  const probeOllama =
    config.probeOllama ??
    (() =>
      probeLocalOllamaModel({
        ollamaBaseUrl: config.ollamaBaseUrl,
        model: config.ollamaModel,
        fetchImpl: doFetch,
      }));

  let lastOllamaOk = false;
  let lastHeartbeatAtMs = 0;

  async function postBridge(path: string, body: Record<string, unknown>): Promise<Response> {
    const url = `${config.bridgeBaseUrl.replace(/\/+$/, "")}${path}`;
    return doFetch(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.bridgeToken}`,
      },
      signal: AbortSignal.timeout(httpTimeoutMs),
      body: JSON.stringify(body),
    });
  }

  async function sendHeartbeat(): Promise<{ ok: boolean; ollamaOk: boolean }> {
    const ollamaOk = await probeOllama();
    lastOllamaOk = ollamaOk;
    lastHeartbeatAtMs = Date.now();
    try {
      const res = await postBridge("/api/llm-bridge/heartbeat", {
        worker_id: config.workerId,
        model: config.ollamaModel,
        ollama_ok: ollamaOk,
      });
      const ok = res.ok;
      log({
        event: "heartbeat",
        outcome: ok ? (ollamaOk ? "online" : "ollama_not_ready") : `http_${res.status}`,
        model: config.ollamaModel,
      });
      return { ok, ollamaOk };
    } catch {
      log({ event: "heartbeat", outcome: "network_error", model: config.ollamaModel });
      return { ok: false, ollamaOk };
    }
  }

  async function submitResultWithBoundedRetry(payload: Record<string, unknown>): Promise<boolean> {
    for (let attempt = 0; attempt <= maxResultRetries; attempt++) {
      try {
        const res = await postBridge("/api/llm-bridge/jobs/result", payload);
        if (res.ok || res.status === 401 || res.status === 409) {
          return res.ok;
        }
      } catch {
        // Bounded retry on transient network error only.
      }
      if (attempt < maxResultRetries) {
        await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
      }
    }
    return false;
  }

  async function pollOnce(): Promise<{ processed: boolean; jobId: string | null; outcome: string }> {
    const nowMs = Date.now();
    if (lastHeartbeatAtMs === 0 || nowMs - lastHeartbeatAtMs >= config.heartbeatIntervalMs) {
      await sendHeartbeat();
    }
    if (!lastOllamaOk) {
      return { processed: false, jobId: null, outcome: "ollama_not_ready" };
    }

    let claimed: ClaimedBridgeJob | null = null;
    try {
      const res = await postBridge("/api/llm-bridge/jobs/claim", {
        worker_id: config.workerId,
        model: config.ollamaModel,
        ollama_ok: lastOllamaOk,
      });
      if (!res.ok) {
        log({ event: "claim", outcome: `http_${res.status}`, model: config.ollamaModel });
        return { processed: false, jobId: null, outcome: `http_${res.status}` };
      }
      const data = (await res.json()) as { job?: ClaimedBridgeJob | null };
      claimed = data.job ?? null;
    } catch {
      log({ event: "claim", outcome: "network_error", model: config.ollamaModel });
      return { processed: false, jobId: null, outcome: "network_error" };
    }

    if (!claimed) {
      return { processed: false, jobId: null, outcome: "idle" };
    }

    const started = Date.now();
    lastOllamaOutcome = null;
    let classification = null;
    try {
      classification = await provider.classify(claimed.input);
    } catch {
      lastOllamaOutcome = "network_error";
      classification = null;
    }
    const latencyMs = Math.max(0, Date.now() - started);
    const loggedOutcome = lastOllamaOutcome as OllamaLogEntry["outcome"] | null;
    const errorCode = classification
      ? null
      : loggedOutcome && loggedOutcome !== "ok"
        ? loggedOutcome
        : "bad_shape";

    const delivered = await submitResultWithBoundedRetry({
      job_id: claimed.job_id,
      claim_id: claimed.claim_id,
      ok: classification !== null,
      classification,
      error_code: errorCode,
      latency_ms: latencyMs,
      model: config.ollamaModel,
    });

    const outcome = classification ? "ok" : errorCode ?? "bad_shape";
    log({
      event: "job_done",
      job_id: claimed.job_id,
      outcome: delivered ? outcome : `${outcome}:result_delivery_failed`,
      latency_ms: latencyMs,
      model: config.ollamaModel,
    });
    return { processed: true, jobId: claimed.job_id, outcome };
  }

  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight = false;

  const scheduleNext = () => {
    if (!running) return;
    timer = setTimeout(() => {
      if (!running || inflight) {
        scheduleNext();
        return;
      }
      inflight = true;
      void pollOnce()
        .catch(() => {})
        .finally(() => {
          inflight = false;
          scheduleNext();
        });
    }, config.pollIntervalMs);
    if (typeof timer.unref === "function") timer.unref();
  };

  return {
    sendHeartbeat,
    pollOnce,
    start() {
      if (running) return;
      running = true;
      void sendHeartbeat()
        .catch(() => {})
        .finally(() => scheduleNext());
    },
    stop() {
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const cfg = loadDaemonConfigFromEnv(process.env);
    const daemon = createLocalQwenDaemon({
      ...cfg,
      log: (entry) => {
        console.log(
          `[qwen-daemon] event=${entry.event} outcome=${entry.outcome} model=${entry.model ?? cfg.ollamaModel}${entry.job_id ? ` job_id=${entry.job_id}` : ""}${entry.latency_ms != null ? ` latency_ms=${entry.latency_ms}` : ""}`,
        );
      },
    });
    console.log(
      `[qwen-daemon] starting outbound shadow bridge worker=${cfg.workerId} model=${cfg.ollamaModel} poll_ms=${cfg.pollIntervalMs} heartbeat_ms=${cfg.heartbeatIntervalMs}`,
    );
    daemon.start();
    const shutdown = () => {
      console.log("[qwen-daemon] stopping");
      daemon.stop();
      process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (err) {
    console.error("[qwen-daemon] config error:", err instanceof Error ? err.message : "unknown");
    process.exit(1);
  }
}
