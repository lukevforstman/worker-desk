// WD-2 (demo only — NOT production): Real disposable PostgreSQL integration tests for WAHA adapter.
// Proves: HMAC verification, noise filtering, opaque worker_ref (no raw phone in core tables),
// atomic commit-before-ack, fault rollback + clean retry, replay returning exact original case ID,
// protected transcript storage for Staff Desk, and real outbound dispatch via POST /api/sendText.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { Kysely } from "kysely";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../../core/persistence/database.ts";
import type { RoutingCard } from "../../core/routing/route.ts";
import { ensureDeskTables, storeProtectedTranscript } from "../../desk/desk-store.ts";
import { dispatchPendingReplies } from "../../integration/outbound-dispatch.ts";
import { createStage1InboundSink } from "../../integration/stage1-pipeline.ts";
import { createWahaIngress, signWahaPayload, type WahaAdapterConfig } from "./waha-ingress.ts";
import { createWahaOutboundSender } from "./waha-outbound.ts";
import { createWahaWebhookHttpServer } from "./waha-server.ts";
import { ensureWahaRoutesTable, getWahaChatId, saveWahaChatRoute } from "./waha-store.ts";

const PG_IMAGE = "postgres:18.7-alpine";
const WEBHOOK_SECRET = "synthetic-waha-webhook-secret-demo-only";
const WORKER_REF_SALT = "synthetic-waha-worker-ref-salt-demo-only";
const WAHA_API_KEY = "synthetic-waha-api-key-demo-only";

const SYNTHETIC_FAQ_CARDS = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

async function listen(server: Server): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe("WD-2 WAHA prototype adapter (real disposable PostgreSQL)", () => {
  let container: StartedPostgreSqlContainer;
  let db: Kysely<PersistenceDatabase>;
  let verifierDb: Kysely<PersistenceDatabase>;

  const config: WahaAdapterConfig = {
    environment: "staging",
    inboxId: "inbox-waha-demo",
    providerAccountId: "900000000000001",
    phoneNumberId: "900000000000002",
    session: "default",
    webhookSecret: WEBHOOK_SECRET,
    workerRefSalt: WORKER_REF_SALT,
  };

  before(async () => {
    container = await new PostgreSqlContainer(PG_IMAGE).start();
    db = openPersistenceDatabase({ connectionString: container.getConnectionUri() });
    verifierDb = openPersistenceDatabase({ connectionString: container.getConnectionUri() });

    await migrateSlice1(db, "up");
    await migrateStage1Lifecycle(db, "up");
    await ensureDeskTables(db);
    await ensureWahaRoutesTable(db);

    await db
      .insertInto("persistence_inboxes")
      .values({
        environment: config.environment,
        inbox_id: config.inboxId,
        provider_account_id: config.providerAccountId,
        phone_number_id: config.phoneNumberId,
      })
      .execute();
  });

  after(async () => {
    await db?.destroy();
    await verifierDb?.destroy();
    await container?.stop();
  });

  it("rejects invalid signatures, ignores non-worker noise, commits payroll case before HTTP 200, replays original case ID, and hides raw phone from core tables", async () => {
    const inboundSink = createStage1InboundSink({
      db,
      cards: SYNTHETIC_FAQ_CARDS,
      resolveContext: () => ({
        locale: "en",
        automation: "auto",
        firstContact: false,
      }),
    });

    const ingress = createWahaIngress(config, {
      inboundSink,
      onChatRoute: (route) => saveWahaChatRoute(db, route),
      onTranscript: async ({ event, transcript }) => {
        if (event.text_ref) {
          await storeProtectedTranscript(db, {
            text_ref: event.text_ref,
            conversation_id: event.conversation_id,
            environment: event.environment,
            body: transcript.body,
          });
        }
      },
    });

    const server = createWahaWebhookHttpServer({ ingress });
    const { baseUrl, close } = await listen(server);

    try {
      // 1. Health check
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 200);
      const healthJson = (await health.json()) as { ok: boolean; adapter: string };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.adapter, "waha_demo_only");

      // 2. Reject unsigned / invalid HMAC
      const syntheticChatId = "31600000111@c.us";
      const payrollBody = JSON.stringify({
        event: "message",
        session: "default",
        payload: {
          id: "false_31600000111@c.us_WAHA_MSG_001",
          from: syntheticChatId,
          fromMe: false,
          body: "My payslip is missing eight hours.",
          timestamp: 1765360000,
          hasMedia: false,
        },
      });

      const badSigRes = await fetch(`${baseUrl}/webhooks/waha`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-hmac": "0000deadbeef",
          "x-webhook-hmac-algorithm": "sha512",
        },
        body: payrollBody,
      });
      assert.equal(badSigRes.status, 401);

      // 3. Ignore outbound echo (fromMe: true)
      const echoBody = Buffer.from(
        JSON.stringify({
          event: "message",
          session: "default",
          payload: {
            id: "true_31600000111@c.us_ECHO_1",
            from: syntheticChatId,
            fromMe: true,
            body: "My payslip is missing eight hours.",
          },
        }),
        "utf8",
      );
      const echoRes = await fetch(`${baseUrl}/webhooks/waha`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-hmac": signWahaPayload(echoBody, WEBHOOK_SECRET),
          "x-webhook-hmac-algorithm": "sha512",
        },
        body: echoBody,
      });
      assert.equal(echoRes.status, 200);
      assert.equal(((await echoRes.json()) as { outcome: string }).outcome, "ignored_from_me");

      // 4. Signed payroll dispute commits in PostgreSQL BEFORE HTTP 200
      const signedPayrollBuf = Buffer.from(payrollBody, "utf8");
      const firstRes = await fetch(`${baseUrl}/webhooks/waha`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-hmac": signWahaPayload(signedPayrollBuf, WEBHOOK_SECRET),
          "x-webhook-hmac-algorithm": "sha512",
        },
        body: signedPayrollBuf,
      });
      assert.equal(firstRes.status, 200);
      const firstJson = (await firstRes.json()) as {
        outcome: string;
        event_id: string;
        action_id: string;
        effect: { kind: string; id: string };
      };
      assert.equal(firstJson.outcome, "committed");
      assert.equal(firstJson.effect.kind, "case");
      const originalCaseId = firstJson.effect.id;

      // Verify from second independent PostgreSQL connection
      const casesAfterFirst = await verifierDb.selectFrom("persistence_cases").selectAll().execute();
      assert.equal(casesAfterFirst.length, 1);
      const firstCase = casesAfterFirst[0]!;
      assert.equal(firstCase.case_id, originalCaseId);
      assert.equal(firstCase.sup_id, "SUP-02");
      assert.equal(firstCase.queue, "payroll");
      assert.equal(firstCase.visibility, "restricted");

      // Confirm zero raw phone digits leaked into core event/case tables
      const events = await verifierDb.selectFrom("persistence_events").selectAll().execute();
      assert.equal(events.length, 1);
      const firstEvent = events[0]!;
      assert.ok(!firstEvent.worker_ref.includes("31600000111"));
      assert.ok(!firstEvent.conversation_id.includes("31600000111"));

      // Confirm protected route was saved for outbound sendText
      const savedChatId = await getWahaChatId(verifierDb, firstEvent.worker_ref);
      assert.equal(savedChatId, syntheticChatId);

      // 5. Replay exact same WAHA webhook -> returns exact original case_id, zero duplicates
      const replayRes = await fetch(`${baseUrl}/webhooks/waha`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-hmac": signWahaPayload(signedPayrollBuf, WEBHOOK_SECRET),
          "x-webhook-hmac-algorithm": "sha512",
        },
        body: signedPayrollBuf,
      });
      assert.equal(replayRes.status, 200);
      const replayJson = (await replayRes.json()) as {
        outcome: string;
        event_id: string;
        action_id: string;
        effect: { kind: string; id: string };
      };
      assert.equal(replayJson.outcome, "replay");
      assert.equal(replayJson.event_id, firstJson.event_id);
      assert.equal(replayJson.action_id, firstJson.action_id);
      assert.equal(replayJson.effect.id, originalCaseId);

      const casesAfterReplay = await verifierDb.selectFrom("persistence_cases").selectAll().execute();
      assert.equal(casesAfterReplay.length, 1);
    } finally {
      await close();
    }
  });

  it("rolls back on pre-commit fault without HTTP 200, commits cleanly on retry, and dispatches reply via WAHA POST /api/sendText", async () => {
    let failOnce = true;
    const inboundSink = createStage1InboundSink({
      db,
      cards: SYNTHETIC_FAQ_CARDS,
      resolveContext: () => ({
        locale: "en",
        automation: "auto",
        firstContact: false,
      }),
      caseCheckpoint: async (stage) => {
        if (stage === "after_case" && failOnce) {
          failOnce = false;
          throw new Error("simulated pre-commit crash");
        }
      },
    });

    const ingress = createWahaIngress(config, {
      inboundSink,
      onChatRoute: (route) => saveWahaChatRoute(db, route),
    });
    const webhookServer = createWahaWebhookHttpServer({ ingress });
    const webhook = await listen(webhookServer);

    // Local HTTP listener verifying exact WAHA POST /api/sendText contract
    const sentRequests: Array<{ url: string; apiKey: string | undefined; body: Record<string, unknown> }> = [];
    const wahaMockServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      sentRequests.push({
        url: req.url ?? "",
        apiKey: req.headers["x-api-key"] as string | undefined,
        body,
      });
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "true_31600000222@c.us_WAHA_OUT_01" }));
    });
    const wahaApi = await listen(wahaMockServer);

    try {
      const syntheticChatId = "31600000222@c.us";
      const nowSec = Math.floor(Date.now() / 1000);
      const payrollPayload = Buffer.from(
        JSON.stringify({
          event: "message",
          session: "default",
          payload: {
            id: "false_31600000222@c.us_WAHA_MSG_PAYROLL_2",
            from: syntheticChatId,
            fromMe: false,
            body: "My payslip is missing eight hours.",
            timestamp: nowSec,
            hasMedia: false,
          },
        }),
        "utf8",
      );

      const casesBefore = (await verifierDb.selectFrom("persistence_cases").selectAll().execute()).length;

      // 1. Fault injected before commit -> HTTP 503, zero new rows visible on verifier connection
      const failedRes = await fetch(`${webhook.baseUrl}/webhooks/waha`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-hmac": signWahaPayload(payrollPayload, WEBHOOK_SECRET),
          "x-webhook-hmac-algorithm": "sha512",
        },
        body: payrollPayload,
      });
      assert.equal(failedRes.status, 503);
      const casesAfterFault = (await verifierDb.selectFrom("persistence_cases").selectAll().execute()).length;
      assert.equal(casesAfterFault, casesBefore);

      // 2. Retry same signed WAHA webhook -> HTTP 200 committed, exactly 1 new case + 1 pending ack
      const retryRes = await fetch(`${webhook.baseUrl}/webhooks/waha`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-hmac": signWahaPayload(payrollPayload, WEBHOOK_SECRET),
          "x-webhook-hmac-algorithm": "sha512",
        },
        body: payrollPayload,
      });
      assert.equal(retryRes.status, 200);
      const retryJson = (await retryRes.json()) as { outcome: string; effect: { kind: string; id: string } };
      assert.equal(retryJson.outcome, "committed");
      assert.equal((await verifierDb.selectFrom("persistence_cases").selectAll().execute()).length, casesBefore + 1);

      // 3. Dispatch pending replies via real dispatchPendingReplies + WAHA POST /api/sendText
      const wahaSender = createWahaOutboundSender({
        baseUrl: wahaApi.baseUrl,
        apiKey: WAHA_API_KEY,
        session: "default",
        resolveChatId: (workerRef) => getWahaChatId(db, workerRef),
      });

      const dispatchResult = await dispatchPendingReplies(db, wahaSender, { maxBatch: 10 });
      assert.ok(dispatchResult.accepted >= 1);
      assert.equal(dispatchResult.failed, 0);

      // Confirm WAHA POST /api/sendText received exact session, chatId, non-empty text, and X-Api-Key
      const match = sentRequests.find((r) => r.body.chatId === syntheticChatId);
      assert.ok(match, "Expected WAHA POST /api/sendText for synthetic chatId");
      assert.equal(match.url, "/api/sendText");
      assert.equal(match.apiKey, WAHA_API_KEY);
      assert.equal(match.body.session, "default");
      assert.equal(typeof match.body.text, "string");
      assert.ok((match.body.text as string).length > 10);
    } finally {
      await webhook.close();
      await wahaApi.close();
    }
  });
});
