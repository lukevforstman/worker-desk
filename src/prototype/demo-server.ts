// Local Visual Prototype Server (SYNTHETIC DATA ONLY — disposable PostgreSQL 18.7).
// Reuses the actual Stage 1 components:
//   - createWebhookHttpServer + createStage1MetaIngress (signed Meta webhook HTTP)
//   - dispatchPendingReplies + simulated OutboundSender
//   - claimCaseWithTakeover (S3), transitionCase (S2), handbackConversationToAuto (S4)
//   - Real PostgreSQL 18.7 persistence (Migrations 0001 + 0002)
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  FIXTURES,
  PHONE_NUMBER_ID,
  WABA,
  config as adapterConfig,
  fixture as metaFixture,
  sign,
} from "../adapter/meta/test-support.ts";
import { HandbackError, handbackConversationToAuto } from "../core/cases/handback.ts";
import { CaseLifecycleError, transitionCase, type CaseActorScope } from "../core/cases/lifecycle.ts";
import { claimCaseWithTakeover } from "../core/cases/takeover.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createWebhookHttpServer } from "../integration/http-webhook.ts";
import {
  applyDeliveryStatus,
  dispatchPendingReplies,
  type OutboundSendRequest,
} from "../integration/outbound-dispatch.ts";
import { createStage1MetaIngress } from "../integration/stage1-pipeline.ts";

const PORT = Number(process.env.PORT ?? "8790");
const VERIFY_TOKEN = `synth-demo-${randomBytes(8).toString("hex")}`;
const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();

const cards = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];
const uiHtml = readFileSync(new URL("./demo-ui.html", import.meta.url), "utf8");

const inbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

const defaultOperator: CaseActorScope = {
  environment: "local",
  inbox_id: inbox.inbox_id,
  actor: "staff-joost",
  allowedQueues: ["payroll", "operations", "intake", "safety"],
};

class PrototypePostgres extends PostgreSqlContainer {
  createdId?: string;
  constructor() {
    super("postgres:18.7-alpine");
    this.hostConfig.PortBindings = {
      ...this.hostConfig.PortBindings,
      "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }],
    };
    this.withTmpFs({ [dataPath]: "rw,noexec,nosuid,size=256m" }).withAutoCleanup(false).withStartupTimeout(50000);
  }
  protected async containerCreated(id: string) {
    this.createdId = id;
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function buildPresetPayload(preset: string, seq: number): { label: string; payload: Record<string, unknown> } {
  const map: Record<string, { file: string; label: string; overrideBody?: string }> = {
    payslip: { file: FIXTURES.payslip, label: "FAQ: Where can I get my payslip?" },
    missing_hours: { file: FIXTURES.missingHours, label: "Payroll Dispute (SUP-02): Missing 8 hours" },
    safety: { file: FIXTURES.safety, label: "Urgent Safety (SUP-12): Scaffolding hazard" },
    human: {
      file: FIXTURES.payslip,
      label: "Human Handoff (SUP-10): Speak to a coordinator",
      overrideBody: "I want to speak to a human coordinator please.",
    },
  };
  const chosen = map[preset] ?? map.payslip!;
  const cloned = JSON.parse(JSON.stringify(metaFixture(chosen.file))) as {
    entry: Array<{ changes: Array<{ value: { messages: Array<{ id: string; timestamp: string; text?: { body: string } }> } }> }>;
  };
  const msg = cloned.entry[0]!.changes[0]!.value.messages[0]!;
  msg.id = `wamid.SYNTH-DEMO-${preset.toUpperCase()}-${seq}`;
  msg.timestamp = String(Math.floor(Date.now() / 1000));
  if (chosen.overrideBody && msg.text) {
    msg.text.body = chosen.overrideBody;
  }
  return { label: chosen.label, payload: cloned as unknown as Record<string, unknown> };
}

async function main() {
  const disposable = new PrototypePostgres()
    .withDatabase("worker_desk_demo")
    .withUsername("demo_user")
    .withPassword(randomBytes(24).toString("hex"));

  let container: StartedPostgreSqlContainer | undefined;
  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }

  const db = openPersistenceDatabase({
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 6,
  });

  async function resetSchema() {
    await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
    await migrateSlice1(db, "up");
    await migrateStage1Lifecycle(db, "up");
    await db.insertInto("persistence_inboxes").values(inbox).execute();
  }

  await resetSchema();

  const activityLog: Array<{ at: string; kind: string; summary: string; detail?: unknown }> = [];
  let messageSeq = 1;
  let lastSignedPayload: { label: string; payload: Record<string, unknown> } | null = null;
  let outboundSeq = 1;

  const ingress = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    statusSink: async (obs) => {
      await applyDeliveryStatus(db, obs);
    },
    onReceipt: (receipt) => {
      activityLog.unshift({
        at: new Date().toISOString(),
        kind: receipt.status === "replay" ? "replay" : "inbound",
        summary: `Webhook ${receipt.status.toUpperCase()} -> ${receipt.effect.kind} (${receipt.effect.id.slice(0, 8)})`,
        detail: { event_id: receipt.event_id, action_id: receipt.action_id, effect: receipt.effect },
      });
    },
  });

  const webhookServer: Server = createWebhookHttpServer({ verifyToken: VERIFY_TOKEN, ingress });
  await new Promise<void>((resolve) => webhookServer.listen(0, "127.0.0.1", resolve));
  const webhookUrl = `http://127.0.0.1:${(webhookServer.address() as AddressInfo).port}/webhook`;

  async function postSignedToWebhook(payload: Record<string, unknown>) {
    const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(rawBody) },
      body: rawBody,
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  const uiServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
      const path = url.pathname;

      if (req.method === "GET" && path === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(uiHtml);
        return;
      }

      if (req.method === "GET" && path === "/api/state") {
        const conversations = await db.selectFrom("persistence_conversations").selectAll().execute();
        const cases = await db.selectFrom("persistence_cases").selectAll().orderBy("created_at", "desc").execute();
        const replies = await sql<{
          effect_id: string;
          event_id: string;
          conversation_id: string;
          envelope: Record<string, unknown>;
          decision_text: string | null;
        }>`
          SELECT e.effect_id, e.event_id, ev.conversation_id, e.envelope,
                 (d.envelope->>'text') AS decision_text
          FROM persistence_effects e
          JOIN persistence_events ev ON ev.event_id = e.event_id
          JOIN persistence_decisions d ON d.event_id = e.event_id
          WHERE e.kind = 'reply'
          ORDER BY e.event_id DESC
        `.execute(db);
        const audits = await db
          .selectFrom("persistence_audit_log")
          .selectAll()
          .orderBy("at", "desc")
          .limit(30)
          .execute();
        const eventCount = await db
          .selectFrom("persistence_events")
          .select(sql<number>`count(*)::int`.as("total"))
          .executeTakeFirstOrThrow();

        sendJson(res, 200, {
          environment: "local-synthetic-postgres-18.7",
          webhook_endpoint: webhookUrl,
          events_total: eventCount.total,
          has_last_payload: Boolean(lastSignedPayload),
          last_payload_label: lastSignedPayload?.label ?? null,
          conversations,
          cases,
          replies: replies.rows,
          audits,
          activity: activityLog.slice(0, 20),
        });
        return;
      }

      if (req.method === "POST" && path === "/api/simulate-inbound") {
        const body = await readJsonBody(req);
        const replay = body.replay === true;
        let target: { label: string; payload: Record<string, unknown> };
        if (replay) {
          if (!lastSignedPayload) {
            sendJson(res, 400, { error: "No previous message to replay yet" });
            return;
          }
          target = lastSignedPayload;
        } else {
          const preset = typeof body.preset === "string" ? body.preset : "payslip";
          target = buildPresetPayload(preset, messageSeq++);
          lastSignedPayload = target;
        }
        const result = await postSignedToWebhook(target.payload);
        sendJson(res, 200, { ok: true, replay, label: target.label, webhook: result });
        return;
      }

      if (req.method === "POST" && path === "/api/dispatch") {
        const sent: Array<{ kind: string; text: string; provider_message_id: string }> = [];
        const summary = await dispatchPendingReplies(db, async (reqOut: OutboundSendRequest) => {
          const pmid = `wamid.SYNTH-OUT-${outboundSeq++}`;
          sent.push({ kind: reqOut.kind, text: reqOut.text, provider_message_id: pmid });
          return { ok: true, provider_message_id: pmid };
        });
        activityLog.unshift({
          at: new Date().toISOString(),
          kind: "dispatch",
          summary: `Dispatched ${summary.accepted} reply(s) (attempted=${summary.attempted}, failed=${summary.failed})`,
          detail: sent,
        });
        sendJson(res, 200, { ok: true, summary, sent });
        return;
      }

      const caseClaimMatch = path.match(/^\/api\/cases\/([^/]+)\/claim$/);
      if (req.method === "POST" && caseClaimMatch) {
        const body = await readJsonBody(req);
        const result = await claimCaseWithTakeover(db, {
          case_id: caseClaimMatch[1]!,
          expected_version: Number(body.expected_version),
          scope: defaultOperator,
          at: new Date().toISOString(),
        });
        activityLog.unshift({
          at: new Date().toISOString(),
          kind: "takeover",
          summary: `Claimed case ${result.case_id.slice(0, 8)} -> automation=${result.automation_state} (v${result.automation_version}), suppressed ${result.suppressed_reply_ids.length} pending FAQ`,
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      const caseActionMatch = path.match(/^\/api\/cases\/([^/]+)\/(wait|resolve|reopen)$/);
      if (req.method === "POST" && caseActionMatch) {
        const body = await readJsonBody(req);
        const caseId = caseActionMatch[1]!;
        const action = caseActionMatch[2] as "wait" | "resolve" | "reopen";
        const nowIso = new Date().toISOString();
        const expectedVersion = Number(body.expected_version);
        const result =
          action === "wait"
            ? await transitionCase(db, {
                kind: "wait",
                case_id: caseId,
                expected_version: expectedVersion,
                next_update_due: new Date(Date.now() + 2 * 3600_000).toISOString(),
                scope: defaultOperator,
                at: nowIso,
              })
            : action === "resolve"
              ? await transitionCase(db, {
                  kind: "resolve",
                  case_id: caseId,
                  expected_version: expectedVersion,
                  outcome: { code: "action_completed", confirmed_by: defaultOperator.actor, confirmed_at: nowIso },
                  scope: defaultOperator,
                  at: nowIso,
                })
              : await transitionCase(db, {
                  kind: "reopen",
                  case_id: caseId,
                  expected_version: expectedVersion,
                  reason: "Operator reopened case for follow-up",
                  scope: defaultOperator,
                  at: nowIso,
                });
        activityLog.unshift({
          at: nowIso,
          kind: "case",
          summary: `Case ${caseId.slice(0, 8)} -> ${result.state} (v${result.version})`,
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      const handbackMatch = path.match(/^\/api\/conversations\/([^/]+)\/handback$/);
      if (req.method === "POST" && handbackMatch) {
        const body = await readJsonBody(req);
        const result = await handbackConversationToAuto(db, {
          conversation_id: decodeURIComponent(handbackMatch[1]!),
          expected_automation_version: Number(body.expected_automation_version),
          scope: { environment: "local", inbox_id: inbox.inbox_id, actor: defaultOperator.actor },
          at: new Date().toISOString(),
        });
        activityLog.unshift({
          at: result.at,
          kind: "handback",
          summary: `Explicit handback -> automation=${result.automation_state} (v${result.automation_version}) by ${result.actor}`,
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      if (req.method === "POST" && path === "/api/reset") {
        await resetSchema();
        activityLog.length = 0;
        lastSignedPayload = null;
        messageSeq = 1;
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof HandbackError) {
        sendJson(res, 409, { error: err.code, message: err.message });
        return;
      }
      if (err instanceof CaseLifecycleError) {
        sendJson(res, 409, { error: err.reason, message: err.message });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal error" });
    }
  });

  await new Promise<void>((resolve) => uiServer.listen(PORT, "127.0.0.1", resolve));
  console.log(`WORKER_DESK_PROTOTYPE_READY http://127.0.0.1:${PORT} (PostgreSQL 18.7 disposable, synthetic only)`);

  const shutdown = async () => {
    uiServer.close();
    webhookServer.close();
    await db.destroy();
    if (container) {
      await container.stop({ remove: true, removeVolumes: true });
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
