// ENG-03 Staff Desk HTTP Server (Stage 1, no AI, real PostgreSQL).
// D7 Simple Login (Stage 1 only): username === password, issued as HttpOnly session cookie.
//   NOTE: Explicitly NOT final invite-only + authenticator MFA + recovery (A8e-f).
// D10 Server-side RBAC: restricts payroll & restricted_welfare queues and text_ref transcripts.
// D5 Kill Switch: directly reuses src/core/cases/controls.ts (zero duplication).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { Kysely } from "kysely";
import { ControlError } from "../core/cases/controls.ts";
import { HandbackError } from "../core/cases/handback.ts";
import { CaseLifecycleError, type CaseActorScope, type OutcomeCode } from "../core/cases/lifecycle.ts";
import type { Environment, PersistenceDatabase } from "../core/persistence/database.ts";
import type { OutboundSender } from "../integration/outbound-dispatch.ts";
import {
  FROZEN_OUTCOME_CODES,
  STAFF_DIRECTORY,
  addInternalNote,
  claimCaseWithTakeover,
  createStaffReply,
  getAutomationControl,
  handbackConversationToAuto,
  loadScopedCaseDetail,
  loadScopedDeskState,
  reconcileUnknownReply,
  setAutomationEnabled,
  transitionCase,
  type StaffAccount,
} from "./desk-store.ts";

export interface DeskServerConfig {
  db: Kysely<PersistenceDatabase>;
  environment: Environment;
  inboxId: string;
  staticDir?: string;
  now?: () => Date;
  /** Optional real OutboundSender for provider-confirmed staff replies via shared outbox. */
  outboundSender?: OutboundSender;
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

export function createDeskServer(config: DeskServerConfig): Server {
  const { db, environment, inboxId, staticDir } = config;
  const now = config.now ?? (() => new Date());
  const sessions = new Map<string, StaffAccount>();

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

      // D7 Simple Login (Stage 1 only): username === password
      if (req.method === "POST" && path === "/api/auth/login") {
        const body = await readJson(req);
        const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
        const password = typeof body.password === "string" ? body.password.trim().toLowerCase() : "";
        const staff = STAFF_DIRECTORY[username];
        if (!staff || !password || password !== username) {
          sendJson(res, 401, { error: "invalid_credentials" });
          return;
        }
        const token = randomBytes(24).toString("hex");
        sessions.set(token, staff);
        sendJson(
          res,
          200,
          { ok: true, auth_mode: "stage1_simple_login_not_mfa", staff },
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

      // All /api/* endpoints below require an authenticated staff session
      if (path.startsWith("/api/")) {
        const staff = requireStaff(req);
        if (!staff) {
          sendJson(res, 401, { error: "unauthenticated" });
          return;
        }
        const scope = toScope(staff);
        const currentNow = now();
        const nowIso = currentNow.toISOString();

        if (req.method === "GET" && path === "/api/cases") {
          const state = await loadScopedDeskState(db, staff, environment, inboxId, currentNow);
          sendJson(res, 200, { staff, ...state });
          return;
        }

        const detailMatch = path.match(/^\/api\/cases\/([^/]+)$/);
        if (req.method === "GET" && detailMatch) {
          const detail = await loadScopedCaseDetail(db, decodeURIComponent(detailMatch[1]!), staff, environment, inboxId, currentNow);
          sendJson(res, 200, detail);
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
          const code = typeof body.outcome_code === "string" ? (body.outcome_code as OutcomeCode) : null;
          if (!code || !FROZEN_OUTCOME_CODES.includes(code)) {
            sendJson(res, 400, { error: "invalid_outcome_code", allowed: FROZEN_OUTCOME_CODES });
            return;
          }
          const result = await transitionCase(db, {
            kind: "resolve",
            case_id: decodeURIComponent(resolveMatch[1]!),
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

      // Serve built ENG-03 Staff Desk static UI from desk/dist
      if (staticDir) {
        const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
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
