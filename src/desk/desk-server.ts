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
  listRoutingFaqCards,
  updateFaqCard,
  validateFaqGdpr,
} from "../core/cases/faq-store.ts";
import {
  AiQueueError,
  leaseNextAiClassificationJob,
  submitAiClassificationResult,
} from "../core/ai/ai-queue-store.ts";
import {
  AiWorkerNonceStore,
  loadAiWorkerCredentials,
  verifyAiWorkerRequest,
} from "../core/ai/ai-worker-auth.ts";
import { parseProposal } from "../core/ai/ollama-provider.ts";
import { HandbackError } from "../core/cases/handback.ts";
import { CaseLifecycleError, type CaseActorScope, type OutcomeCode } from "../core/cases/lifecycle.ts";
import type { CaseQueue, Environment, FaqStatus, PersistenceDatabase } from "../core/persistence/database.ts";
import type { MetaTemplateSender } from "../adapter/meta/meta-outbound.ts";
import type { OutboundSender } from "../integration/outbound-dispatch.ts";
import {
  collectAdminHealthSnapshot,
  type LocalServiceProbeResult,
  type TelegramWebhookProbeResult,
} from "./admin-health.ts";
import {
  FROZEN_OUTCOME_CODES,
  STAFF_DIRECTORY,
  TriageValidationError,
  addInternalNote,
  assignOrReassignCase,
  claimCaseWithTakeover,
  createCaseTask,
  createStaffReply,
  getAutomationControl,
  handbackConversationToAuto,
  heartbeatCasePresence,
  loadDeskAdminCredentials,
  loadScopedCaseDetail,
  loadScopedDeskState,
  reconcileUnknownReply,
  sendTemplateReplyGuarded,
  setAutomationEnabled,
  transitionCase,
  updateCaseTask,
  updateCaseTriageMeta,
  validateResolveGate,
  verifyDeskAdminLogin,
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

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = (await readRawBody(req)).toString("utf8").trim();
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

export function createDeskServer(config: DeskServerConfig): Server {
  const { db, environment, inboxId, staticDir } = config;
  const env = config.env ?? process.env;
  const appRoot = config.appRoot ?? process.cwd();
  const adminAssetsDir = staticDir ? join(staticDir, "admin") : join(appRoot, "desk", "admin");
  const adminCreds = loadDeskAdminCredentials(env);
  const aiWorkerCreds = loadAiWorkerCredentials(env);
  const aiWorkerNonces = new AiWorkerNonceStore();
  const now = config.now ?? (() => new Date());
  const startedAt = now();
  const sessions = new Map<string, StaffAccount>();
  const staffDuty = new Map<string, boolean>(Object.values(STAFF_DIRECTORY).map((s) => [s.actor, true]));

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

      // D7 Simple Login (Stage 1 staff: username === password) + env-only dedicated admin account
      if (req.method === "POST" && path === "/api/auth/login") {
        const body = await readJson(req);
        const rawUsername = typeof body.username === "string" ? body.username : "";
        const rawPassword = typeof body.password === "string" ? body.password : "";
        const username = rawUsername.trim().toLowerCase();
        const passwordLower = rawPassword.trim().toLowerCase();
        const staffEntry = STAFF_DIRECTORY[username];
        let account: StaffAccount | null = null;
        if (staffEntry && passwordLower && passwordLower === username) {
          account = staffEntry;
        } else {
          account = verifyDeskAdminLogin(rawUsername, rawPassword, adminCreds);
        }
        if (!account) {
          sendJson(res, 401, { error: "invalid_credentials" });
          return;
        }
        const token = randomBytes(24).toString("hex");
        sessions.set(token, account);
        sendJson(
          res,
          200,
          { ok: true, auth_mode: "stage1_simple_login_not_mfa", staff: account },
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

      // Isolated PC Ollama Outbound Worker API (Spec v3 Gap #5):
      // Authenticated strictly via per-device HMAC+timestamp+nonce; NEVER accepts staff/admin cookies.
      if (path === "/api/ai-worker" || path.startsWith("/api/ai-worker/")) {
        if (req.method !== "POST") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        const rawBody = await readRawBody(req);
        const auth = verifyAiWorkerRequest({
          creds: aiWorkerCreds,
          nonceStore: aiWorkerNonces,
          method: req.method,
          pathname: path,
          headers: req.headers,
          rawBody,
          now: now(),
        });
        if (!auth.ok) {
          sendJson(res, auth.status, { error: auth.error });
          return;
        }
        const cards = await listRoutingFaqCards(db, environment);
        if (path === "/api/ai-worker/lease") {
          const job = await leaseNextAiClassificationJob(db, {
            environment,
            workerId: auth.workerId,
            cards,
            now: now(),
          });
          if (!job) {
            res.writeHead(204, { "cache-control": "no-store" });
            res.end();
            return;
          }
          sendJson(res, 200, { job });
          return;
        }
        if (path === "/api/ai-worker/result") {
          let parsed: Record<string, unknown>;
          try {
            const text = rawBody.toString("utf8").trim();
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            sendJson(res, 400, { error: "invalid_json" });
            return;
          }
          const jobId = typeof parsed.job_id === "string" ? parsed.job_id.trim() : "";
          const leaseToken = typeof parsed.lease_token === "string" ? parsed.lease_token.trim() : "";
          const modelName = typeof parsed.model_name === "string" ? parsed.model_name.trim() : undefined;
          if (!jobId || !leaseToken) {
            sendJson(res, 400, { error: "missing_job_or_lease" });
            return;
          }
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) {
            sendJson(res, 400, { error: "invalid_job_id" });
            return;
          }
          const proposal = parsed.proposal === null || parsed.proposal === undefined ? null : parseProposal(parsed.proposal);
          try {
            const committed = await submitAiClassificationResult(db, {
              jobId,
              workerId: auth.workerId,
              leaseToken,
              proposal,
              modelName,
              cards,
              now: now(),
            });
            sendJson(res, 200, committed);
          } catch (err) {
            if (err instanceof AiQueueError) {
              sendJson(res, err.status, { error: err.code });
              return;
            }
            throw err;
          }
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
          });
          sendJson(res, 200, snapshot);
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
          const state = await loadScopedDeskState(db, staff, environment, inboxId, currentNow, staffDuty);
          sendJson(res, 200, { staff, ...state });
          return;
        }

        if (req.method === "POST" && path === "/api/staff/duty") {
          const body = await readJson(req);
          const onDuty = body.on_duty === true;
          staffDuty.set(staff.actor, onDuty);
          sendJson(res, 200, { ok: true, actor: staff.actor, on_duty: onDuty });
          return;
        }

        const detailMatch = path.match(/^\/api\/cases\/([^/]+)$/);
        if (req.method === "GET" && detailMatch) {
          const detail = await loadScopedCaseDetail(
            db,
            decodeURIComponent(detailMatch[1]!),
            staff,
            environment,
            inboxId,
            currentNow,
            staffDuty,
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
          const due =
            typeof body.next_update_due === "string" && body.next_update_due.trim()
              ? body.next_update_due
              : new Date(currentNow.getTime() + 2 * 3600_000).toISOString();
          const result = await transitionCase(db, {
            kind: "wait",
            case_id: decodeURIComponent(waitMatch[1]!),
            expected_version: Number(body.expected_version),
            next_update_due: due,
            scope,
            at: nowIso,
          });
          sendJson(res, 200, { ok: true, result });
          return;
        }

        const resumeMatch = path.match(/^\/api\/cases\/([^/]+)\/resume$/);
        if (req.method === "POST" && resumeMatch) {
          const body = await readJson(req);
          const result = await transitionCase(db, {
            kind: "resume",
            case_id: decodeURIComponent(resumeMatch[1]!),
            expected_version: Number(body.expected_version),
            scope,
            at: nowIso,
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
          const result = await listFaqCards(db, environment);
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
          const result = await getApprovedFaqAnswer(db, { environment, intent, locale });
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
          // Run GDPR guard on URL :cardId and :locale BEFORE body/DB card lookup.
          validateFaqGdpr({ card_id: urlCardId, sup_id: "", intent: "", locale: urlLocale, text: "" });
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
        const indexPath = join(staticDir, "index.html");
        if (existsSync(indexPath)) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(readFileSync(indexPath));
          return;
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
      const code = (err as Error & { code?: string })?.code;
      if (code === "window_expired") {
        sendJson(res, 409, { error: "window_expired" });
        return;
      }
      sendJson(res, 500, { error: "internal_error" });
    }
  });
}
