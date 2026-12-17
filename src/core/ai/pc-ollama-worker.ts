// Persistent Outbound PC Ollama Worker Daemon (Spec v3 Gap #5).
// Architecture:
//   - Runs on Luke's PC with ZERO open inbound ports.
//   - Initiates outbound signed HTTPS requests to VPS (/api/ai-worker/lease and /api/ai-worker/result).
//   - Calls local loopback-only Ollama (http://127.0.0.1:11434, redirect: 'manual', temp=0, JSON schema).
//   - Logs only redacted operational counters/outcomes — NEVER worker text, prompts, or secrets.
import { signAiWorkerRequest, type AiWorkerCredentials } from "./ai-worker-auth.ts";
import type { LeasedAiJobPayload } from "./ai-queue-store.ts";
import type { ModelProvider, SupportedWorkerLanguage } from "./model-provider.ts";
import { createOllamaProvider } from "./ollama-provider.ts";

export interface PcOllamaWorkerConfig {
  vpsBaseUrl: string;
  creds: AiWorkerCredentials;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  ollamaTimeoutMs?: number;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
  providerOverride?: ModelProvider;
  now?: () => Date;
  log?: (entry: { event: string; job_id?: string; status?: number; outcome?: string }) => void;
}

export type SinglePollOutcome =
  | { kind: "idle" }
  | { kind: "processed"; job_id: string; vps_status: number; vps_outcome?: string }
  | { kind: "error"; stage: "lease" | "result"; status?: number };

/**
 * Executes one outbound lease -> local loopback Ollama -> signed result submission cycle.
 */
export async function runSinglePcWorkerCycle(config: PcOllamaWorkerConfig): Promise<SinglePollOutcome> {
  const doFetch = config.fetchImpl ?? fetch;
  const nowFn = config.now ?? (() => new Date());
  const log = config.log ?? (() => {});
  const modelName = config.ollamaModel ?? "qwen3:8b";
  const provider =
    config.providerOverride ??
    createOllamaProvider({
      baseUrl: config.ollamaBaseUrl ?? "http://127.0.0.1:11434",
      model: modelName,
      timeoutMs: config.ollamaTimeoutMs ?? 8000,
    });

  // 1. Outbound signed POST /api/ai-worker/lease
  const leasePath = "/api/ai-worker/lease";
  const leaseUrl = new URL(leasePath, config.vpsBaseUrl).toString();
  const leaseBody = JSON.stringify({ model: modelName });
  const leaseHeaders = signAiWorkerRequest({
    creds: config.creds,
    method: "POST",
    pathname: leasePath,
    rawBody: leaseBody,
    now: nowFn(),
  });

  let leaseRes: Response;
  try {
    leaseRes = await doFetch(leaseUrl, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", ...leaseHeaders },
      body: leaseBody,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    log({ event: "lease_network_error" });
    return { kind: "error", stage: "lease" };
  }

  if (leaseRes.status === 204) {
    return { kind: "idle" };
  }
  if (!leaseRes.ok) {
    log({ event: "lease_http_error", status: leaseRes.status });
    return { kind: "error", stage: "lease", status: leaseRes.status };
  }

  const leased = (await leaseRes.json()) as { job: LeasedAiJobPayload | null };
  if (!leased?.job) {
    return { kind: "idle" };
  }
  const job = leased.job;

  // 2. Local loopback Ollama inference (fail-closed -> null proposal abstains cleanly on VPS)
  let proposal = null;
  try {
    proposal = await provider.propose({
      raw_worker_text: job.raw_worker_text,
      approved_english_cards: job.approved_english_cards,
      supported_languages: job.supported_languages as readonly SupportedWorkerLanguage[],
    });
  } catch {
    proposal = null;
  }

  // 3. Outbound signed POST /api/ai-worker/result
  const resultPath = "/api/ai-worker/result";
  const resultUrl = new URL(resultPath, config.vpsBaseUrl).toString();
  const resultBody = JSON.stringify({
    job_id: job.job_id,
    lease_token: job.lease_token,
    model_name: modelName,
    proposal,
  });
  const resultHeaders = signAiWorkerRequest({
    creds: config.creds,
    method: "POST",
    pathname: resultPath,
    rawBody: resultBody,
    now: nowFn(),
  });

  let resultRes: Response;
  try {
    resultRes = await doFetch(resultUrl, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", ...resultHeaders },
      body: resultBody,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    log({ event: "result_network_error", job_id: job.job_id });
    return { kind: "error", stage: "result" };
  }

  let outcome: string | undefined;
  try {
    const parsed = (await resultRes.json()) as { outcome?: string };
    outcome = parsed.outcome;
  } catch {
    outcome = undefined;
  }

  log({ event: "job_submitted", job_id: job.job_id, status: resultRes.status, outcome });
  return { kind: "processed", job_id: job.job_id, vps_status: resultRes.status, vps_outcome: outcome };
}

/**
 * Persistent outbound worker loop for Luke's PC (stops cleanly when signal aborts).
 */
export async function startPcOllamaWorkerLoop(
  config: PcOllamaWorkerConfig,
  signal: AbortSignal,
): Promise<void> {
  const intervalMs = config.pollIntervalMs ?? 1500;
  while (!signal.aborted) {
    const res = await runSinglePcWorkerCycle(config);
    // Drain immediately when a job was processed; sleep on idle or transient error.
    if (res.kind !== "processed" && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, intervalMs);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  }
}
