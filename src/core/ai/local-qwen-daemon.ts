// Outbound-Only Local PC Qwen Shadow Daemon.
// - Runs on Luke's PC alongside loopback Ollama (http://127.0.0.1:11434, model qwen3:8b).
// - Polls Worker Desk VPS over outbound HTTPS ONLY (no inbound PC port, no public Ollama).
// - Reuses the exact existing createOllamaProvider() (dynamic v1 8-field / v2 9-field JSON schema + loopback guard + hard timeout).
// - NEVER logs LLM_BRIDGE_TOKEN, Authorization headers, or raw worker message text.
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { hostname } from "node:os";
import { pathToFileURL } from "node:url";
import {
  assertLoopbackUrl,
  createOllamaProvider,
  type BridgeProtocolVersion,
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

export function parseBridgeResolveIp(raw: string | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  if (isIP(trimmed) === 0) {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_RESOLVE_IP must be a valid IPv4 or IPv6 address.");
  }
  return trimmed;
}

export function createPinnedLookup(expectedHostname: string, pinnedIp: string): LookupFunction {
  const family = isIP(pinnedIp);
  if (family !== 4 && family !== 6) {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_RESOLVE_IP must be a valid IPv4 or IPv6 address.");
  }
  const wantHost = expectedHostname.trim().toLowerCase();
  return ((
    lookupHost: string,
    optionsOrCb: unknown,
    maybeCb?: unknown,
  ) => {
    const cb = (typeof optionsOrCb === "function" ? optionsOrCb : maybeCb) as (
      err: NodeJS.ErrnoException | null,
      address?: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void;
    const opts = typeof optionsOrCb === "object" && optionsOrCb !== null ? (optionsOrCb as { all?: boolean }) : {};
    if (String(lookupHost).trim().toLowerCase() !== wantHost) {
      cb(new Error("Pinned DNS lookup rejected unexpected hostname."));
      return;
    }
    if (opts.all) {
      cb(null, [{ address: pinnedIp, family }]);
      return;
    }
    cb(null, pinnedIp, family);
  }) as LookupFunction;
}

export type HttpsRequestFn = typeof httpsRequest;

/**
 * Builds an HTTPS-only fetch implementation that pins DNS lookup to a validated IP
 * while keeping TLS SNI (`servername`) and strict default certificate hostname verification
 * completely unchanged (zero insecure TLS flags, zero redirect following, zero secret leaks).
 */
export function createPinnedHttpsFetch(opts: {
  bridgeBaseUrl: string;
  pinnedIp: string;
  requestImpl?: HttpsRequestFn;
}): typeof fetch {
  const baseUrl = assertBridgeServerUrl(opts.bridgeBaseUrl);
  if (baseUrl.protocol !== "https:") {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_RESOLVE_IP requires an https:// LLM_BRIDGE_URL.");
  }
  const pinnedIp = parseBridgeResolveIp(opts.pinnedIp);
  if (!pinnedIp) {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_RESOLVE_IP must be a valid IPv4 or IPv6 address.");
  }
  const lookup = createPinnedLookup(baseUrl.hostname, pinnedIp);
  const doRequest = opts.requestImpl ?? httpsRequest;

  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const targetUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    if (targetUrl.protocol !== "https:" || targetUrl.hostname.toLowerCase() !== baseUrl.hostname.toLowerCase()) {
      throw new Error("bridge_https_origin_mismatch");
    }
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k] = v;
      });
    }
    const bodyStr = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    if (bodyStr && !headers["content-length"]) {
      headers["content-length"] = String(Buffer.byteLength(bodyStr, "utf8"));
    }

    return new Promise<Response>((resolve, reject) => {
      const reqOpts: RequestOptions & { servername: string; lookup: LookupFunction } = {
        protocol: "https:",
        hostname: targetUrl.hostname,
        port: targetUrl.port ? Number(targetUrl.port) : 443,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: init?.method ?? "POST",
        headers,
        servername: targetUrl.hostname,
        lookup,
        agent: false,
      };
      const req = doRequest(reqOpts, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        });
        res.on("end", () => {
          const respHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") respHeaders.set(k, v);
            else if (Array.isArray(v)) respHeaders.set(k, v.join(", "));
          }
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 500, headers: respHeaders }));
        });
        res.on("error", () => reject(new Error("bridge_https_error")));
      });

      const signal = init?.signal;
      const onAbort = () => {
        req.destroy();
        reject(new Error("bridge_https_aborted"));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        req.on("close", () => signal.removeEventListener("abort", onAbort));
      }
      req.on("error", () => reject(new Error("bridge_https_error")));
      if (bodyStr) req.write(bodyStr, "utf8");
      req.end();
    });
  }) as typeof fetch;
}

export interface LocalQwenDaemonConfig {
  bridgeBaseUrl: string;
  bridgeToken: string;
  bridgeResolveIp?: string | null;
  workerId: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaTimeoutMs: number;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  httpTimeoutMs?: number;
  maxResultRetries?: number;
  /** Keep Node event loop resident when running as a standalone CLI daemon (default false for unit tests). */
  keepAlive?: boolean;
  fetchImpl?: typeof fetch;
  bridgeFetchImpl?: typeof fetch;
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
  const parsedBridgeUrl = assertBridgeServerUrl(rawUrl);

  const bridgeResolveIp = parseBridgeResolveIp(env.LLM_BRIDGE_RESOLVE_IP);
  if (bridgeResolveIp && parsedBridgeUrl.protocol !== "https:") {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_RESOLVE_IP requires an https:// LLM_BRIDGE_URL.");
  }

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
    bridgeResolveIp,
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
  const parsedBridgeUrl = assertBridgeServerUrl(config.bridgeBaseUrl);
  assertLoopbackUrl(config.ollamaBaseUrl);
  const validatedResolveIp = parseBridgeResolveIp(config.bridgeResolveIp ?? undefined);
  if (validatedResolveIp && parsedBridgeUrl.protocol !== "https:") {
    throw new BridgeDaemonConfigError("LLM_BRIDGE_RESOLVE_IP requires an https:// LLM_BRIDGE_URL.");
  }
  if (config.bridgeToken.trim().length < MIN_BRIDGE_TOKEN_LENGTH) {
    throw new BridgeDaemonConfigError(
      `LLM_BRIDGE_TOKEN must be at least ${MIN_BRIDGE_TOKEN_LENGTH} characters.`,
    );
  }

  const ollamaFetch = config.fetchImpl ?? fetch;
  const bridgeFetch =
    config.bridgeFetchImpl ??
    config.fetchImpl ??
    (validatedResolveIp
      ? createPinnedHttpsFetch({ bridgeBaseUrl: config.bridgeBaseUrl, pinnedIp: validatedResolveIp })
      : fetch);
  const keepAlive = config.keepAlive === true;
  const httpTimeoutMs = config.httpTimeoutMs ?? 6000;
  const maxResultRetries = Math.max(0, Math.min(3, config.maxResultRetries ?? 2));
  const log = config.log ?? (() => {});

  let lastOllamaOutcome: OllamaLogEntry["outcome"] | null = null;
  // Negotiated dynamically from VPS heartbeat / claim responses (FR-005):
  // defaults to v1 (8-field) for old VPS compatibility and upgrades to v2 (9-field) once VPS advertises protocol_version >= 2.
  let negotiatedProtocolVersion: BridgeProtocolVersion = 1;
  const provider: ModelProvider =
    config.ollamaProvider ??
    createOllamaProvider({
      baseUrl: config.ollamaBaseUrl,
      model: config.ollamaModel,
      timeoutMs: config.ollamaTimeoutMs,
      getProtocolVersion: () => negotiatedProtocolVersion,
      fetchImpl: ollamaFetch,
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
        fetchImpl: ollamaFetch,
      }));

  let lastOllamaOk = false;
  let lastHeartbeatAtMs = 0;

  async function postBridge(path: string, body: Record<string, unknown>): Promise<Response> {
    const url = `${config.bridgeBaseUrl.replace(/\/+$/, "")}${path}`;
    return bridgeFetch(url, {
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
        protocol_version: 2,
      });
      const ok = res.ok;
      if (ok) {
        try {
          const body = (await res.json()) as { protocol_version?: unknown };
          negotiatedProtocolVersion = typeof body?.protocol_version === "number" && body.protocol_version >= 2 ? 2 : 1;
        } catch {
          // Non-JSON or empty response from old VPS -> keep v1 safely.
        }
      }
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
        protocol_version: negotiatedProtocolVersion,
      });
      if (!res.ok) {
        log({ event: "claim", outcome: `http_${res.status}`, model: config.ollamaModel });
        return { processed: false, jobId: null, outcome: `http_${res.status}` };
      }
      const data = (await res.json()) as { job?: ClaimedBridgeJob | null; protocol_version?: unknown };
      if (typeof data?.protocol_version === "number" && data.protocol_version >= 2) {
        negotiatedProtocolVersion = 2;
      }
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

    const wireClassification =
      classification && negotiatedProtocolVersion === 1
        ? (() => {
            const { confidence: _omit, ...v1Payload } = classification;
            const v1Topic = v1Payload.topic === "ppe" ? "other" : v1Payload.topic;
            const v1ReasonCode =
              v1Payload.reason_code === "low_confidence" ||
              v1Payload.reason_code === "topic_card_mismatch" ||
              v1Payload.reason_code === "correction_detected"
                ? "no_matching_card"
                : v1Payload.reason_code;
            return { ...v1Payload, topic: v1Topic, reason_code: v1ReasonCode };
          })()
        : classification;

    const delivered = await submitResultWithBoundedRetry({
      job_id: claimed.job_id,
      claim_id: claimed.claim_id,
      protocol_version: negotiatedProtocolVersion,
      ok: classification !== null,
      classification: wireClassification,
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
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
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
    if (!keepAlive && typeof timer.unref === "function") timer.unref();
  };

  return {
    sendHeartbeat,
    pollOnce,
    start() {
      if (running) return;
      running = true;
      if (keepAlive && !keepAliveTimer) {
        keepAliveTimer = setInterval(() => {}, 30_000);
      }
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
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const cfg = loadDaemonConfigFromEnv(process.env);
    const daemon = createLocalQwenDaemon({
      ...cfg,
      keepAlive: true,
      log: (entry) => {
        console.log(
          `[qwen-daemon] event=${entry.event} outcome=${entry.outcome} model=${entry.model ?? cfg.ollamaModel}${entry.job_id ? ` job_id=${entry.job_id}` : ""}${entry.latency_ms != null ? ` latency_ms=${entry.latency_ms}` : ""}`,
        );
      },
    });
    console.log(
      `[qwen-daemon] starting outbound shadow bridge worker=${cfg.workerId} model=${cfg.ollamaModel} poll_ms=${cfg.pollIntervalMs} heartbeat_ms=${cfg.heartbeatIntervalMs} dns_pin=${cfg.bridgeResolveIp ? "enabled" : "default"}`,
    );
    daemon.start();
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log("[qwen-daemon] stopping");
      daemon.stop();
      process.exitCode = 0;
      const forceExit = setTimeout(() => process.exit(0), 1500);
      if (typeof forceExit.unref === "function") forceExit.unref();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (err) {
    console.error("[qwen-daemon] config error:", err instanceof Error ? err.message : "unknown");
    process.exit(1);
  }
}
