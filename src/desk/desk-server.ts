// ENG-03 Staff Desk HTTP Server (Stage 1, no AI, real PostgreSQL).
// D7 Simple Login (Stage 1 only): username === password, issued as HttpOnly session cookie.
//   NOTE: Explicitly NOT final invite-only + authenticator MFA + recovery (A8e-f).
// D10 Server-side RBAC: restricts payroll & restricted_welfare queues and text_ref transcripts.
// D5 Kill Switch: directly reuses src/core/cases/controls.ts (zero duplication).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, posix } from "node:path";
import type { Kysely } from "kysely";
import { ControlError } from "../core/cases/controls.ts";
import {
  FaqStoreError,
  getApprovedFaqAnswer,
  getFaqCardHistory,
  importFaqCardsJson,
  listFaqCards,
  updateFaqCard,
  validateFaqUrlParamsPreLookup,
} from "../core/cases/faq-store.ts";
import { HandbackError } from "../core/cases/handback.ts";
import { CaseLifecycleError, type CaseActorScope, type OutcomeCode } from "../core/cases/lifecycle.ts";
import type { CaseQueue, Environment, FaqStatus, PersistenceDatabase } from "../core/persistence/database.ts";
import type { MetaTemplateSender } from "../adapter/meta/meta-outbound.ts";
import type { OutboundSender } from "../integration/outbound-dispatch.ts";
import {
  collectAdminHealthSnapshot,
  collectDeskRuntimeStatus,
  type LocalServiceProbeResult,
  type TelegramWebhookProbeResult,
} from "./admin-health.ts";
import { resolveClassifierHealthFromEnv, type ClassifierTelemetry } from "../core/ai/classifier-runtime.ts";
import { BRIDGE_PROTOCOL_VERSION, verifyBridgeBearerToken, type LlmBridgeHub } from "../core/ai/remote-bridge.ts";
import { loadLlmStatusPanelSnapshot } from "../core/ai/understanding-trace-store.ts";
import type { DispatchTimerTelemetry } from "../integration/dispatch-timer.ts";
import {
  FROZEN_OUTCOME_CODES,
  STAFF_DIRECTORY,
  TriageValidationError,
  addInternalNote,
  assignOrReassignCase,
  claimCaseWithTakeover,
  createCaseTask,
  createStaffReply,
  escalateConversationToCase,
  getAutomationControl,
  handbackConversationToAuto,
  heartbeatCasePresence,
  loadAdminReadOnlyConversationDetail,
  loadAdminReadOnlyConversations,
  loadDeskAdminCredentials,
  loadDeskStaffPasswords,
  loadScopedCaseDetail,
  loadScopedConversationDetail,
  loadScopedConversations,
  loadScopedDeskState,
  loadScopedFaqGaps,
  loadStaffDutyMap,
  reconcileUnknownReply,
  sendTemplateReplyGuarded,
  setAutomationEnabled,
  setStaffDuty,
  transitionCase,
  updateCaseTask,
  updateCaseTriageMeta,
  validateResolveGate,
  verifyDeskAdminLogin,
  verifyDeskStaffLogin,
  type StaffAccount,
} from "./desk-store.ts";

export interface DeskServerConfig {
  db: Kysely<PersistenceDatabase>;
  environment: Environment;
  inboxId: string;
  staticDir?: string;
  appRoot?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  /** Optional real OutboundSender for provider-confirmed staff replies via shared outbox. */
  outboundSender?: OutboundSender;
  /** Optional MetaTemplateSender for APPROVED utility templates (unapproved templates stay hard-blocked 403). */
  templateSender?: MetaTemplateSender;
  /** Optional read-only Stage 2 classifier telemetry for GET /api/admin/health (WO-6). */
  classifierTelemetry?: ClassifierTelemetry;
  /** Optional outbound-polled local PC Qwen shadow bridge hub. */
  llmBridge?: LlmBridgeHub | null;
  /** Optional read-only outbound dispatch timer telemetry for GET /api/admin/health (WO-7). */
  dispatchTimerTelemetry?: DispatchTimerTelemetry;
  /** Optional probe overrides for deterministic tests of GET /api/admin/health. */
  adminHealthProbes?: {
    probeLocalHealth?: (url: string) => Promise<LocalServiceProbeResult>;
    probeTelegramWebhook?: (botToken: string) => Promise<TelegramWebhookProbeResult>;
  };
}

const SESSION_COOKIE = "wd_desk_session";
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
};

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(html);
}

const ADMIN_DENIED_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Access denied</title></head><body><main><h1>Access denied</h1><p>Admin access only. This page is not available to staff accounts.</p><p><a href="/">Back to Worker Desk</a></p></main></body></html>`;
const ADMIN_DISABLED_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Admin disabled</title></head><body><main><h1>Admin access disabled</h1><p>Admin credentials are not configured on this server.</p></main></body></html>`;

export interface LoginRateLimiter {
  check(clientKey: string, nowMs: number): { allowed: true } | { allowed: false; retryAfterSeconds: number };
  recordFailure(clientKey: string, nowMs: number): void;
  recordSuccess(clientKey: string): void;
}

export function createLoginRateLimiter(options: {
  maxFailures?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
} = {}): LoginRateLimiter {
  const maxFailures = Math.max(1, options.maxFailures ?? 5);
  const baseBackoffMs = Math.max(1_000, options.baseBackoffMs ?? 30_000);
  const maxBackoffMs = Math.max(baseBackoffMs, options.maxBackoffMs ?? 300_000);
  const stateByIp = new Map<string, { fails: number; blockedUntilMs: number }>();

  return {
    check(clientKey: string, nowMs: number) {
      const entry = stateByIp.get(clientKey);
      if (entry && entry.blockedUntilMs > nowMs) {
        return {
          allowed: false as const,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntilMs - nowMs) / 1000)),
        };
      }
      return { allowed: true as const };
    },
    recordFailure(clientKey: string, nowMs: number) {
      const entry = stateByIp.get(clientKey) ?? { fails: 0, blockedUntilMs: 0 };
      entry.fails += 1;
      if (entry.fails >= maxFailures) {
        const exponent = Math.min(entry.fails - maxFailures, 8);
        const backoffMs = Math.min(maxBackoffMs, baseBackoffMs * 2 ** exponent);
        entry.blockedUntilMs = nowMs + backoffMs;
      }
      stateByIp.set(clientKey, entry);
    },
    recordSuccess(clientKey: string) {
      stateByIp.delete(clientKey);
    },
  };
}

function resolveClientIp(req: IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || "unknown";
}

export function createDeskServer(config: DeskServerConfig): Server {
  const { db, environment, inboxId, staticDir } = config;
  const env = config.env ?? process.env;
  const appRoot = config.appRoot ?? process.cwd();
  const adminAssetsDir = staticDir ? join(staticDir, "admin") : join(appRoot, "desk", "admin");
  const adminCreds = loadDeskAdminCredentials(env);
  const staffPasswords = loadDeskStaffPasswords(env);
  const loginRateLimiter = createLoginRateLimiter();
  const now = config.now ?? (() => new Date());
  const startedAt = now();
  const sessions = new Map<string, StaffAccount>();
  const staffDuty = new Map<string, boolean>(Object.values(STAFF_DIRECTORY).map((s) => [s.actor, true]));
  let cachedWebhookProbe: { at: number; value: TelegramWebhookProbeResult } | null = null;
  const cachedProbeTelegramWebhook = async (botToken: string): Promise<TelegramWebhookProbeResult> => {
    const nowMs = now().getTime();
    if (cachedWebhookProbe && nowMs - cachedWebhookProbe.at < 30_000) {
      return cachedWebhookProbe.value;
    }
    const probeFn = config.adminHealthProbes?.probeTelegramWebhook;
    const value = probeFn
      ? await probeFn(botToken)
      : await (await import("./admin-health.ts")).defaultProbeTelegramWebhook(
          botToken,
          (env.TELEGRAM_API_BASE_URL ?? "").trim() || "https://api.telegram.org",
        );
    cachedWebhookProbe = { at: nowMs, value };
    return value;
  };

  function requireStaff(req: IncomingMessage): StaffAccount | null {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    return sessions.get(token) ?? null;
  }

  function toScope(staff: StaffAccount): CaseActorScope {
    return {
      environment,
      inbox_id: inboxId,
      actor: staff.actor,
      allowedQueues: staff.allowedQueues,
    };
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = url.pathname;

      // Env-backed fail-closed staff login in staging (local-only dev fallback when env secret unset)
      // + env-only dedicated admin account, protected by per-IP exponential backoff rate limit.
      if (req.method === "POST" && path === "/api/auth/login") {
        const clientIp = resolveClientIp(req);
        const nowMs = now().getTime();
        const limit = loginRateLimiter.check(clientIp, nowMs);
        if (!limit.allowed) {
          sendJson(
            res,
            429,
            { error: "rate_limited", retry_after_seconds: limit.retryAfterSeconds },
            { "retry-after": String(limit.retryAfterSeconds) },
          );
          return;
        }
        const body = await readJson(req);
        const rawUsername = typeof body.username === "string" ? body.username : "";
        const rawPassword = typeof body.password === "string" ? body.password : "";
        let account: StaffAccount | null = verifyDeskStaffLogin(rawUsername, rawPassword, environment, staffPasswords);
        if (!account) {
          account = verifyDeskAdminLogin(rawUsername, rawPassword, adminCreds);
        }
        if (!account) {
          loginRateLimiter.recordFailure(clientIp, nowMs);
          sendJson(res, 401, { error: "invalid_credentials" });
          return;
        }
        loginRateLimiter.recordSuccess(clientIp);
        const token = randomBytes(24).toString("hex");
        sessions.set(token, account);
        const authMode =
          account.role === "staff" && environment === "local" && !staffPasswords.has(account.username)
            ? "local_dev_fallback_not_for_staging"
            : "env_secret_password_not_mfa";
        sendJson(
          res,
          200,
          { ok: true, auth_mode: authMode, staff: account },
          { "set-cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax` },
        );
        return;
      }

      if (req.method === "POST" && path === "/api/auth/logout") {
        const cookies = parseCookies(req.headers.cookie);
        if (cookies[SESSION_COOKIE]) sessions.delete(cookies[SESSION_COOKIE]);
        sendJson(
          res,
          200,
          { ok: true },
          { "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` },
        );
        return;
      }

      if (req.method === "GET" && path === "/api/auth/me") {
        const staff = requireStaff(req);
        if (!staff) {
          sendJson(res, 401, { error: "unauthenticated" });
          return;
        }
        sendJson(res, 200, { auth_mode: "stage1_simple_login_not_mfa", staff });
        return;
      }

      // Authenticated outbound-polled local PC Qwen shadow bridge API (Bearer LLM_BRIDGE_TOKEN ONLY; never cookie auth).
      if (path === "/api/llm-bridge" || path.startsWith("/api/llm-bridge/")) {
        const authStatus = verifyBridgeBearerToken(req.headers.authorization, env.LLM_BRIDGE_TOKEN);
        if (authStatus === "not_configured" || !config.llmBridge) {
          sendJson(res, 503, { error: "bridge_not_configured" });
          return;
        }
        if (authStatus === "unauthorized") {
          sendJson(res, 401, { error: "unauthorized" });
          return;
        }
        if (req.method !== "POST") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        const body = await readJson(req);
        if (path === "/api/llm-bridge/heartbeat") {
          const snap = config.llmBridge.recordHeartbeat({
            worker_id: body.worker_id,
            model: body.model,
            ollama_ok: body.ollama_ok,
            protocol_version: body.protocol_version,
          });
          sendJson(res, 200, {
            ok: true,
            server_time: now().toISOString(),
            online: snap.online,
            heartbeat_ttl_ms: snap.heartbeat_ttl_ms,
            protocol_version: snap.protocol_version,
          });
          return;
        }
        if (path === "/api/llm-bridge/jobs/claim") {
          const job = config.llmBridge.claimNextJob({
            worker_id: body.worker_id,
            model: body.model,
            ollama_ok: body.ollama_ok,
            protocol_version: body.protocol_version,
          });
          sendJson(res, 200, { job, protocol_version: BRIDGE_PROTOCOL_VERSION });
          return;
        }
        if (path === "/api/llm-bridge/jobs/result") {
          const result = config.llmBridge.submitResult({
            job_id: typeof body.job_id === "string" ? body.job_id : "",
            claim_id: typeof body.claim_id === "string" ? body.claim_id : "",
            ok: body.ok === true,
            classification: body.classification,
            error_code: typeof body.error_code === "string" ? body.error_code : null,
            latency_ms: typeof body.latency_ms === "number" ? body.latency_ms : null,
            model: typeof body.model === "string" ? body.model : null,
            protocol_version: body.protocol_version,
          });
          if (result.status === "claim_mismatch") {
            sendJson(res, 409, { error: "claim_mismatch" });
            return;
          }
          sendJson(res, 200, { ok: true, ...result });
          return;
        }
        sendJson(res, 404, { error: "not_found" });
        return;
      }

      // Admin read-only API: role === "admin" ONLY; disabled completely when admin env creds are unset.
      if (path === "/api/admin" || path.startsWith("/api/admin/")) {
        if (!adminCreds) {
          sendJson(res, 403, { error: "admin_disabled" });
          return;
        }
        const account = requireStaff(req);
        if (!account) {
          sendJson(res, 401, { error: "unauthenticated" });
          return;
        }
        if (account.role !== "admin") {
          sendJson(res, 403, { error: "forbidden" });
          return;
        }
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        if (path === "/api/admin/health") {
          const snapshot = await collectAdminHealthSnapshot({
            db,
            environment,
            appRoot,
            env,
            now,
            startedAt,
            probeLocalHealth: config.adminHealthProbes?.probeLocalHealth,
            probeTelegramWebhook: config.adminHealthProbes?.probeTelegramWebhook,
            classifierTelemetry: config.classifierTelemetry,
            dispatchTimerTelemetry: config.dispatchTimerTelemetry,
            llmBridge: config.llmBridge,
          });
          sendJson(res, 200, snapshot);
          return;
        }
        if (path === "/api/admin/conversations") {
          const result = await loadAdminReadOnlyConversations(db, environment, inboxId);
          sendJson(res, 200, result);
          return;
        }
        const adminConvMatch = path.match(/^\/api\/admin\/conversations\/([^/]+)$/);
        if (adminConvMatch) {
          const detail = await loadAdminReadOnlyConversationDetail(
            db,
            decodeURIComponent(adminConvMatch[1]!),
            environment,
            inboxId,
            now(),
          );
          sendJson(res, 200, detail);
          return;
        }
        sendJson(res, 404, { error: "not_found" });
        return;
      }

      // All /api/* endpoints below require an authenticated staff session (role === "staff")
      if (path.startsWith("/api/")) {
        const staff = requireStaff(req);
        if (!staff) {
          sendJson(res, 401, { error: "unauthenticated" });
          return;
        }
        if (staff.role !== "staff") {
          sendJson(res, 403, { error: "forbidden" });
          return;
        }
        const scope = toScope(staff);
        const currentNow = now();
        const nowIso = currentNow.toISOString();

        if (req.method === "GET" && path === "/api/cases") {
          const dutyMap = await loadStaffDutyMap(db, environment);
          for (const [actor, onDuty] of dutyMap.entries()) staffDuty.set(actor, onDuty);
          const [state, runtime_status] = await Promise.all([
            loadScopedDeskState(db, staff, environment, inboxId, currentNow, dutyMap),
            collectDeskRuntimeStatus({
              db,
              environment,
              env,
              now,
              classifierTelemetry: config.classifierTelemetry,
              dispatchTimerTelemetry: config.dispatchTimerTelemetry,
              llmBridge: config.llmBridge,
              probeTelegramWebhook: cachedProbeTelegramWebhook,
            }),
          ]);
          sendJson(res, 200, {
            staff,
            staff_on_duty: dutyMap.get(staff.actor) ?? true,
            runtime_status,
            ...state,
          });
          return;
        }

        if (req.method === "GET" && path === "/api/llm-status") {
          const clsSnap = config.classifierTelemetry
            ? config.classifierTelemetry.snapshot()
            : resolveClassifierHealthFromEnv(env);
          const llmStatus = await loadLlmStatusPanelSnapshot(db, {
            environment,
            classifier: clsSnap,
            allowedQueues: staff.allowedQueues,
            bridge: config.llmBridge ? config.llmBridge.snapshot(currentNow) : null,
          });
          sendJson(res, 200, llmStatus);
          return;
        }

        if (req.method === "GET" && path === "/api/conversations") {
          const [result, automationControl] = await Promise.all([
            loadScopedConversations(db, staff, environment, inboxId),
            getAutomationControl(db, environment),
          ]);
          sendJson(res, 200, {
            ...result,
            automation_enabled: automationControl.automation_enabled,
          });
          return;
        }

        const convDetailMatch = path.match(/^\/api\/conversations\/([^/]+)$/);
        if (req.method === "GET" && convDetailMatch) {
          const detail = await loadScopedConversationDetail(
            db,
            decodeURIComponent(convDetailMatch[1]!),
            staff,
            environment,
            inboxId,
            currentNow,
          );
          sendJson(res, 200, detail);
          return;
        }

        const convEscalateMatch = path.match(/^\/api\/conversations\/([^/]+)\/escalate$/);
        if (req.method === "POST" && convEscalateMatch) {
          const body = await readJson(req);
          const rawQueue = typeof body.queue === "string" && body.queue.trim() ? body.queue.trim() : undefined;
          const validQueues: readonly CaseQueue[] = ["intake", "operations", "payroll", "safety", "restricted_welfare"];
          if (rawQueue && !validQueues.includes(rawQueue as CaseQueue)) {
            sendJson(res, 400, { error: "invalid_input" });
            return;
          }
          const result = await escalateConversationToCase(db, {
            conversation_id: decodeURIComponent(convEscalateMatch[1]!),
            queue: rawQueue as CaseQueue | undefined,
            reason: typeof body.reason === "string" ? body.reason : undefined,
            scope,
            at: nowIso,
          });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "POST" && path === "/api/staff/duty") {
          const body = await readJson(req);
          const onDuty = body.on_duty === true;
          await setStaffDuty(db, environment, staff.actor, onDuty, nowIso);
          staffDuty.set(staff.actor, onDuty);
          sendJson(res, 200, { ok: true, actor: staff.actor, on_duty: onDuty });
          return;
        }

        const detailMatch = path.match(/^\/api\/cases\/([^/]+)$/);
        if (req.method === "GET" && detailMatch) {
          const dutyMap = await loadStaffDutyMap(db, environment);
          for (const [actor, onDuty] of dutyMap.entries()) staffDuty.set(actor, onDuty);
          const detail = await loadScopedCaseDetail(
            db,
            decodeURIComponent(detailMatch[1]!),
            staff,
            environment,
            inboxId,
            currentNow,
            dutyMap,
          );
          sendJson(res, 200, detail);
          return;
        }

        const triageMatch = path.match(/^\/api\/cases\/([^/]+)\/triage$/);
        if (req.method === "PATCH" && triageMatch) {
          const body = await readJson(req);
          const triage = await updateCaseTriageMeta(db, {
            case_id: decodeURIComponent(triageMatch[1]!),
            scope,
            at: nowIso,
            patch: body as Parameters<typeof updateCaseTriageMeta>[1]["patch"],
          });
          sendJson(res, 200, { ok: true, triage });
          return;
        }

        const assignMatch = path.match(/^\/api\/cases\/([^/]+)\/assign$/);
        if (req.method === "POST" && assignMatch) {
          const body = await readJson(req);
          const rawTarget = typeof body.target_actor === "string" ? body.target_actor.trim() : "";
          const targetStaff = Object.values(STAFF_DIRECTORY).find(
            (s) => s.actor === rawTarget || s.username === rawTarget,
          );
          if (!targetStaff) {
            sendJson(res, 400, { error: "invalid_assignee" });
            return;
          }
          const result = await assignOrReassignCase(db, {
            case_id: decodeURIComponent(assignMatch[1]!),
            target_actor: targetStaff.actor,
            target_allowed_queues: targetStaff.allowedQueues,
            expected_version: Number(body.expected_version),
            reason: typeof body.reason === "string" ? body.reason : undefined,
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const presenceMatch = path.match(/^\/api\/cases\/([^/]+)\/presence$/);
        if (req.method === "POST" && presenceMatch) {
          const cid = decodeURIComponent(presenceMatch[1]!);
          const kase = await db
            .selectFrom("persistence_cases")
            .select(["case_id", "queue"])
            .where("case_id", "=", cid)
            .where("environment", "=", environment)
            .where("inbox_id", "=", inboxId)
            .executeTakeFirst();
          if (!kase) throw new CaseLifecycleError("not_found");
          if (!staff.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");
          const active_viewers = await heartbeatCasePresence(db, {
            case_id: cid,
            actor: staff.actor,
            display_name: staff.displayName,
            now: currentNow,
          });
          sendJson(res, 200, { ok: true, active_viewers });
          return;
        }

        const createTaskMatch = path.match(/^\/api\/cases\/([^/]+)\/tasks$/);
        if (req.method === "POST" && createTaskMatch) {
          const body = await readJson(req);
          const task = await createCaseTask(db, {
            case_id: decodeURIComponent(createTaskMatch[1]!),
            title: typeof body.title === "string" ? body.title : "",
            due_at: typeof body.due_at === "string" ? body.due_at : "",
            assignee: typeof body.assignee === "string" ? body.assignee : undefined,
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, task });
          return;
        }

        const completeTaskMatch = path.match(/^\/api\/tasks\/([^/]+)\/complete$/);
        if (req.method === "POST" && completeTaskMatch) {
          const task = await updateCaseTask(db, {
            task_id: decodeURIComponent(completeTaskMatch[1]!),
            status: "done",
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, task });
          return;
        }

        const snoozeTaskMatch = path.match(/^\/api\/tasks\/([^/]+)\/snooze$/);
        if (req.method === "POST" && snoozeTaskMatch) {
          const body = await readJson(req);
          const task = await updateCaseTask(db, {
            task_id: decodeURIComponent(snoozeTaskMatch[1]!),
            status: "snoozed",
            due_at: typeof body.due_at === "string" ? body.due_at : "",
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, task });
          return;
        }

        const tplReplyMatch = path.match(/^\/api\/cases\/([^/]+)\/template-replies$/);
        if (req.method === "POST" && tplReplyMatch) {
          const body = await readJson(req);
          const result = await sendTemplateReplyGuarded(db, {
            case_id: decodeURIComponent(tplReplyMatch[1]!),
            template_id: typeof body.template_id === "string" ? body.template_id : "",
            scope,
            at: nowIso,
            idempotency_key: typeof body.idempotency_key === "string" ? body.idempotency_key : null,
            templateSender: config.templateSender,
          });
          sendJson(res, 200, result);
          return;
        }

        const claimMatch = path.match(/^\/api\/cases\/([^/]+)\/claim$/);
        if (req.method === "POST" && claimMatch) {
          const body = await readJson(req);
          const result = await claimCaseWithTakeover(db, {
            case_id: decodeURIComponent(claimMatch[1]!),
            expected_version: Number(body.expected_version),
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const releaseMatch = path.match(/^\/api\/cases\/([^/]+)\/release$/);
        if (req.method === "POST" && releaseMatch) {
          const body = await readJson(req);
          const result = await transitionCase(db, {
            kind: "release",
            case_id: decodeURIComponent(releaseMatch[1]!),
            expected_version: Number(body.expected_version),
            reason: typeof body.reason === "string" ? body.reason : "",
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const waitMatch = path.match(/^\/api\/cases\/([^/]+)\/wait$/);
        if (req.method === "POST" && waitMatch) {
          const body = await readJson(req);
          const caseId = decodeURIComponent(waitMatch[1]!);
          let waitingOn: "worker" | "internal" = "worker";
          if (body.waiting_on !== undefined) {
            if (body.waiting_on !== "worker" && body.waiting_on !== "internal") {
              sendJson(res, 400, { error: "invalid_input" });
              return;
            }
            waitingOn = body.waiting_on;
          }
          const due =
            typeof body.next_update_due === "string" && body.next_update_due.trim()
              ? body.next_update_due
              : new Date(currentNow.getTime() + 2 * 3600_000).toISOString();
          const result = await transitionCase(db, {
            kind: "wait",
            case_id: caseId,
            expected_version: Number(body.expected_version),
            next_update_due: due,
            scope,
            at: nowIso,
          });
          await updateCaseTriageMeta(db, {
            case_id: caseId,
            scope,
            at: nowIso,
            patch: { waiting_on: waitingOn, due_at: due },
          });
          sendJson(res, 200, { ok: true, result, waiting_on: waitingOn });
          return;
        }

        const resumeMatch = path.match(/^\/api\/cases\/([^/]+)\/resume$/);
        if (req.method === "POST" && resumeMatch) {
          const body = await readJson(req);
          const caseId = decodeURIComponent(resumeMatch[1]!);
          const result = await transitionCase(db, {
            kind: "resume",
            case_id: caseId,
            expected_version: Number(body.expected_version),
            scope,
            at: nowIso,
          });
          await updateCaseTriageMeta(db, {
            case_id: caseId,
            scope,
            at: nowIso,
            patch: { waiting_on: "none", waiting_since: null },
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const resolveMatch = path.match(/^\/api\/cases\/([^/]+)\/resolve$/);
        if (req.method === "POST" && resolveMatch) {
          const body = await readJson(req);
          const caseId = decodeURIComponent(resolveMatch[1]!);
          const code = typeof body.outcome_code === "string" ? (body.outcome_code as OutcomeCode) : null;
          if (!code || !FROZEN_OUTCOME_CODES.includes(code)) {
            sendJson(res, 400, { error: "invalid_outcome_code", allowed: FROZEN_OUTCOME_CODES });
            return;
          }
          const gate = await validateResolveGate(db, {
            case_id: caseId,
            outcome_code: code,
            scope,
            at: nowIso,
          });
          if (!gate.ok) {
            sendJson(res, 400, { error: "resolve_gate_failed", missing: gate.missing });
            return;
          }
          const result = await transitionCase(db, {
            kind: "resolve",
            case_id: caseId,
            expected_version: Number(body.expected_version),
            outcome: { code, confirmed_by: staff.actor, confirmed_at: nowIso },
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const reopenMatch = path.match(/^\/api\/cases\/([^/]+)\/reopen$/);
        if (req.method === "POST" && reopenMatch) {
          const body = await readJson(req);
          const result = await transitionCase(db, {
            kind: "reopen",
            case_id: decodeURIComponent(reopenMatch[1]!),
            expected_version: Number(body.expected_version),
            reason: typeof body.reason === "string" ? body.reason : "",
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const noteMatch = path.match(/^\/api\/cases\/([^/]+)\/notes$/);
        if (req.method === "POST" && noteMatch) {
          const body = await readJson(req);
          const note = await addInternalNote(db, {
            case_id: decodeURIComponent(noteMatch[1]!),
            body: typeof body.body === "string" ? body.body : "",
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, note });
          return;
        }

        const replyMatch = path.match(/^\/api\/cases\/([^/]+)\/replies$/);
        if (req.method === "POST" && replyMatch) {
          const body = await readJson(req);
          const reply = await createStaffReply(db, {
            case_id: decodeURIComponent(replyMatch[1]!),
            body: typeof body.body === "string" ? body.body : "",
            scope,
            at: nowIso,
            now: currentNow,
            retry_of: typeof body.retry_of === "string" ? body.retry_of : null,
            idempotency_key: typeof body.idempotency_key === "string" ? body.idempotency_key : null,
            outboundSender: config.outboundSender,
          });
          sendJson(res, 200, { ok: true, reply });
          return;
        }

        const reconMatch = path.match(/^\/api\/replies\/([^/]+)\/reconcile$/);
        if (req.method === "POST" && reconMatch) {
          const body = await readJson(req);
          const resolution = body.resolution === "accepted" || body.resolution === "failed" ? body.resolution : null;
          if (!resolution) {
            sendJson(res, 400, { error: "invalid_resolution" });
            return;
          }
          const result = await reconcileUnknownReply(db, {
            reply_id: decodeURIComponent(reconMatch[1]!),
            resolution,
            provider_message_id:
              typeof body.provider_message_id === "string" ? body.provider_message_id : null,
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const handbackMatch = path.match(/^\/api\/conversations\/([^/]+)\/handback$/);
        if (req.method === "POST" && handbackMatch) {
          const body = await readJson(req);
          const result = await handbackConversationToAuto(db, {
            conversation_id: decodeURIComponent(handbackMatch[1]!),
            expected_automation_version: Number(body.expected_automation_version),
            scope: { environment, inbox_id: inboxId, actor: staff.actor },
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        if (req.method === "GET" && path === "/api/faqs") {
          const result = await listFaqCards(db, environment, { now: now() });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "GET" && path === "/api/faqs/gaps") {
          const result = await loadScopedFaqGaps(db, {
            environment,
            allowedQueues: staff.allowedQueues,
          });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "GET" && path === "/api/faqs/serve") {
          const intent = (url.searchParams.get("intent") ?? "").trim();
          const locale = (url.searchParams.get("locale") ?? "").trim();
          if (!intent || !locale) {
            sendJson(res, 400, { error: "invalid_query", message: "intent and locale are required." });
            return;
          }
          const result = await getApprovedFaqAnswer(db, { environment, intent, locale, now: now() });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "POST" && path === "/api/faqs/import") {
          const body = await readJson(req);
          const payload = body.raw_json !== undefined ? body.raw_json : body.cards;
          const result = await importFaqCardsJson(db, {
            rawJson: payload,
            environment,
            actor: staff.actor,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        const faqHistMatch = path.match(/^\/api\/faqs\/([^/]+)\/([^/]+)\/history$/);
        if (req.method === "GET" && faqHistMatch) {
          const history = await getFaqCardHistory(db, {
            environment,
            card_id: decodeURIComponent(faqHistMatch[1]!),
            locale: decodeURIComponent(faqHistMatch[2]!),
          });
          sendJson(res, 200, { history });
          return;
        }

        const faqCardMatch = path.match(/^\/api\/faqs\/([^/]+)\/([^/]+)$/);
        if (req.method === "PUT" && faqCardMatch) {
          const urlCardId = decodeURIComponent(faqCardMatch[1]!);
          const urlLocale = decodeURIComponent(faqCardMatch[2]!);
          // Pre-lookup GDPR guard on URL :cardId and :locale BEFORE body/DB read.
          // Always rejects prohibited :locale / non-canonical :cardId with zero echo;
          // allows exact canonical "FAQ-BSN" to proceed to full educational-template validation.
          validateFaqUrlParamsPreLookup(urlCardId, urlLocale);
          const body = await readJson(req);
          if (body.text !== undefined && typeof body.text !== "string") {
            sendJson(res, 400, { error: "invalid_text", message: "text must be a string." });
            return;
          }
          if (body.status !== undefined && typeof body.status !== "string") {
            sendJson(res, 400, { error: "invalid_status", message: "status must be a string." });
            return;
          }
          if (body.review_by !== undefined && typeof body.review_by !== "string") {
            sendJson(res, 400, { error: "invalid_date", message: "review_by must be a string." });
            return;
          }
          if (body.fallback_queue !== undefined && typeof body.fallback_queue !== "string") {
            sendJson(res, 400, { error: "invalid_queue", message: "fallback_queue must be a string." });
            return;
          }
          if (body.aliases !== undefined && (!Array.isArray(body.aliases) || body.aliases.some((a) => typeof a !== "string"))) {
            sendJson(res, 400, { error: "invalid_aliases", message: "aliases must be an array of strings." });
            return;
          }
          const updated = await updateFaqCard(db, {
            environment,
            card_id: urlCardId,
            locale: urlLocale,
            actor: staff.actor,
            requested_card_id: "card_id" in body ? body.card_id : undefined,
            requested_locale: "locale" in body ? body.locale : undefined,
            intent: "intent" in body ? body.intent : undefined,
            source_ref: "source_ref" in body ? body.source_ref : undefined,
            text: body.text as string | undefined,
            status: body.status as FaqStatus | undefined,
            policy_owner: body.policy_owner !== undefined ? (body.policy_owner as string | null) : undefined,
            approved_by: body.approved_by !== undefined ? (body.approved_by as string | null) : undefined,
            review_by: body.review_by as string | undefined,
            fallback_queue: body.fallback_queue as CaseQueue | undefined,
            aliases: body.aliases as string[] | undefined,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, card: updated });
          return;
        }

        if (req.method === "GET" && path === "/api/controls/automation") {
          const ctrl = await getAutomationControl(db, environment);
          sendJson(res, 200, ctrl);
          return;
        }

        if (req.method === "POST" && path === "/api/controls/automation") {
          if (!staff.canManageKillSwitch) {
            sendJson(res, 403, { error: "forbidden" });
            return;
          }
          const body = await readJson(req);
          const result = await setAutomationEnabled(db, {
            environment,
            automation_enabled: body.automation_enabled === true,
            expected_version: Number(body.expected_version),
            actor: staff.actor,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        sendJson(res, 404, { error: "not_found" });
        return;
      }

      // Separate Admin Health route (/admin, /admin/*, /admin.*): server-side role === "admin" gate.
      // Staff accounts (e.g. joost) are hard-blocked 403 with zero admin content or assets.
      let normalizedAdminPath = path;
      try {
        normalizedAdminPath = posix.normalize(decodeURIComponent(path));
      } catch {
        normalizedAdminPath = path;
      }
      if (/^\/admin(?:\/|$|\.)/i.test(normalizedAdminPath)) {
        if (!adminCreds) {
          sendHtml(res, 403, ADMIN_DISABLED_HTML);
          return;
        }
        const account = requireStaff(req);
        if (normalizedAdminPath === "/admin" || normalizedAdminPath === "/admin/") {
          if (req.method !== "GET") {
            sendJson(res, 405, { error: "method_not_allowed" });
            return;
          }
          if (account && account.role !== "admin") {
            sendHtml(res, 403, ADMIN_DENIED_HTML);
            return;
          }
          if (!account) {
            const loginFile = join(adminAssetsDir, "login.html");
            if (existsSync(loginFile)) {
              sendHtml(res, 200, readFileSync(loginFile, "utf8"));
              return;
            }
            sendJson(res, 401, { error: "unauthenticated" });
            return;
          }
          const adminIndex = join(adminAssetsDir, "index.html");
          if (existsSync(adminIndex)) {
            sendHtml(res, 200, readFileSync(adminIndex, "utf8"));
            return;
          }
          sendJson(res, 404, { error: "not_found" });
          return;
        }

        if (normalizedAdminPath === "/admin/logout") {
          if (req.method !== "POST") {
            sendJson(res, 405, { error: "method_not_allowed" });
            return;
          }
          if (account && account.role !== "admin") {
            sendJson(res, 403, { error: "forbidden" });
            return;
          }
          const cookies = parseCookies(req.headers.cookie);
          if (cookies[SESSION_COOKIE]) sessions.delete(cookies[SESSION_COOKIE]);
          res.writeHead(303, {
            location: "/admin",
            "cache-control": "no-store",
            "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
          });
          res.end();
          return;
        }

        if (!account) {
          sendJson(res, 401, { error: "unauthenticated" });
          return;
        }
        if (account.role !== "admin") {
          sendJson(res, 403, { error: "forbidden" });
          return;
        }
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        if (normalizedAdminPath === "/admin/admin.js" || normalizedAdminPath === "/admin/admin.css") {
          const assetFile = join(adminAssetsDir, normalizedAdminPath.slice("/admin/".length));
          if (existsSync(assetFile)) {
            const ext = extname(assetFile);
            res.writeHead(200, {
              "content-type": MIME[ext] ?? "application/octet-stream",
              "cache-control": "no-store",
            });
            res.end(readFileSync(assetFile));
            return;
          }
        }
        sendJson(res, 404, { error: "not_found" });
        return;
      }

      // Serve built ENG-03 Staff Desk static UI from desk/dist (never exposes desk/admin/*)
      if (staticDir) {
        if (req.method === "GET" && path === "/faq-gdpr-rules.js") {
          const sharedRulesPath = normalize(join(staticDir, "faq-gdpr-rules.cjs"));
          if (sharedRulesPath.startsWith(staticDir) && existsSync(sharedRulesPath)) {
            res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
            res.end(readFileSync(sharedRulesPath));
            return;
          }
        }
        const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
        const normalizedRel = normalize(rel).replace(/\\/g, "/").toLowerCase();
        if (
          normalizedRel === "admin" ||
          normalizedRel.startsWith("admin/") ||
          normalizedRel.startsWith("admin.")
        ) {
          sendJson(res, 403, { error: "forbidden" });
          return;
        }
        const safePath = normalize(join(staticDir, rel));
        if (safePath.startsWith(staticDir) && existsSync(safePath)) {
          const ext = extname(safePath);
          res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream" });
          res.end(readFileSync(safePath));
          return;
        }
        // Explicit Staff Desk SPA route allowlist (contracts/desk-slice1-routes-and-api.md).
        // Missing static assets (.js/.css/.png/.map) and unknown paths return 404; /admin* is handled above.
        const isDeskSpaRoute =
          req.method === "GET" &&
          (path === "/" ||
            path === "/board" ||
            /^\/cases\/[^/]+\/?$/.test(path) ||
            path === "/conversations" ||
            /^\/conversations\/[^/]+\/?$/.test(path) ||
            path === "/faqs" ||
            /^\/faqs\/[^/]+\/[^/]+\/?$/.test(path));
        if (isDeskSpaRoute) {
          const indexPath = join(staticDir, "index.html");
          if (existsSync(indexPath)) {
            sendHtml(res, 200, readFileSync(indexPath, "utf8"));
            return;
          }
        }
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      if (err instanceof FaqStoreError) {
        sendJson(res, err.httpStatus, { error: err.code, message: err.message, ...(err.details ?? {}) });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { error: "invalid_json", message: "Request body is not valid JSON." });
        return;
      }
      if (err instanceof TriageValidationError) {
        const status = err.code === "template_unapproved" ? 403 : 400;
        sendJson(res, status, { error: err.code, message: err.message, ...(err.details ?? {}) });
        return;
      }
      if (err instanceof CaseLifecycleError) {
        const status =
          err.reason === "forbidden" ? 403 : err.reason === "not_found" ? 404 : err.reason === "invalid_input" ? 400 : 409;
        sendJson(res, status, { error: err.reason });
        return;
      }
      if (err instanceof HandbackError || err instanceof ControlError) {
        const status = err.code === "invalid_input" ? 400 : err.code === "not_found" ? 404 : 409;
        sendJson(res, status, { error: err.code });
        return;
      }
      const errWithCode = err as Error & { code?: string; existing_case_id?: string };
      if (errWithCode?.code === "window_expired") {
        sendJson(res, 409, { error: "window_expired" });
        return;
      }
      if (errWithCode?.code === "open_case_exists") {
        sendJson(res, 409, { error: "open_case_exists", existing_case_id: errWithCode.existing_case_id ?? null });
        return;
      }
      sendJson(res, 500, { error: "internal_error" });
    }
  });
}
