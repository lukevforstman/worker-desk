import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import {
  config as adapterConfig,
  fixture as metaFixture,
  FIXTURES,
  PHONE_NUMBER_ID,
  sign,
  WABA,
} from "../adapter/meta/test-support.ts";
import { migrateSlice1, openPersistenceDatabase } from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createWebhookHttpServer } from "./http-webhook.ts";
import { createIntegratedMetaIngress } from "./inbound-pipeline.ts";
import {
  applyDeliveryStatus,
  dispatchPendingReplies,
  type OutboundSendRequest,
} from "./outbound-dispatch.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const dataPath = "/var/lib/postgresql";
const cards = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];
const VERIFY_TOKEN = `synth-verify-${randomBytes(12).toString("hex")}`;
const fixedNow = () => new Date("2026-12-10T12:00:00Z");

const integratedInbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

let container: StartedPostgreSqlContainer | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;
let writer: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;
let server: Server | undefined;
let baseUrl = "";

class WebhookPostgres extends PostgreSqlContainer {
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

async function postWebhook(payload: unknown, signatureOverride?: string) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  const signature = signatureOverride ?? sign(rawBody);
  const res = await fetch(`${baseUrl}/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": signature,
    },
    body: rawBody,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new WebhookPostgres()
    .withDatabase("worker_desk_webhook")
    .withUsername("webhook_fixture")
    .withPassword(randomBytes(32).toString("hex"));

  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }

  dbConfig = {
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  };
  writer = openPersistenceDatabase(dbConfig);
  reader = openPersistenceDatabase(dbConfig);
  await migrateSlice1(writer, "up");
  await writer.insertInto("persistence_inboxes").values(integratedInbox).execute();

  const db = writer;
  const ingress = createIntegratedMetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    statusSink: async (observation) => {
      await applyDeliveryStatus(db, observation, { now: fixedNow });
    },
  });

  server = createWebhookHttpServer({
    verifyToken: VERIFY_TOKEN,
    ingress,
    maxBodyBytes: 64 * 1024,
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  try {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await Promise.all([writer?.destroy(), reader?.destroy()]);
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable webhook PostgreSQL container removed.");
    }
  }
});

test("HTTP GET /health and GET /webhook verification challenge enforce verify token", async () => {
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });

  const ok = await fetch(
    `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VERIFY_TOKEN)}&hub.challenge=challenge-12345`,
  );
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "challenge-12345");

  const denied = await fetch(
    `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=challenge-12345`,
  );
  assert.equal(denied.status, 403);
});

test("A1 + A7a + A5d: HTTP POST /webhook -> PG restart survival -> outbound dispatch -> sent/delivered status webhooks", async () => {
  assert.ok(dbConfig && reader);
  const res = await postWebhook(metaFixture(FIXTURES.payslip));
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { outcome: "processed" });

  // A7a: reopen a brand-new DB pool (simulated restart between receipt and dispatch).
  const restartedPool = openPersistenceDatabase(dbConfig);
  try {
    const sentRequests: OutboundSendRequest[] = [];
    const dispatch1 = await dispatchPendingReplies(
      restartedPool,
      async (req) => {
        sentRequests.push(req);
        return { ok: true, provider_message_id: "wamid.SYNTH-OUT-0001" };
      },
      { now: fixedNow },
    );
    assert.deepEqual(dispatch1, { attempted: 1, accepted: 1, failed: 0, unknown: 0 });
    assert.equal(sentRequests.length, 1);
    assert.ok(sentRequests[0]!.text.includes("worker portal"));

    // Second dispatch run must send nothing (idempotent, no double send).
    const dispatch2 = await dispatchPendingReplies(restartedPool, async () => {
      assert.fail("Accepted reply must not be dispatched twice");
    });
    assert.deepEqual(dispatch2, { attempted: 0, accepted: 0, failed: 0, unknown: 0 });
  } finally {
    await restartedPool.destroy();
  }

  // A5d: deliver 'sent' then 'delivered' status webhooks over HTTP, then an out-of-order 'sent'.
  const sentRes = await postWebhook(metaFixture(FIXTURES.sent));
  assert.equal(sentRes.status, 200);
  const deliveredRes = await postWebhook(metaFixture(FIXTURES.delivered));
  assert.equal(deliveredRes.status, 200);
  const regressiveSent = await postWebhook(metaFixture(FIXTURES.sent));
  assert.equal(regressiveSent.status, 200);

  const [effectRow] = await reader
    .selectFrom("persistence_effects")
    .selectAll()
    .where("kind", "=", "reply")
    .execute();
  assert.ok(effectRow);
  const env = effectRow.envelope as {
    state: string;
    provider_message_id: string;
    history: Array<{ state: string; source: string }>;
  };
  assert.equal(env.provider_message_id, "wamid.SYNTH-OUT-0001");
  assert.equal(env.state, "delivered");
  assert.deepEqual(
    env.history.map((h) => h.state),
    ["pending", "sending", "accepted", "sent", "delivered"],
  );
});

test("A7b + A7c: send timeout becomes unknown (never auto-resent) and failed webhook transitions reply to failed", async () => {
  assert.ok(writer && reader);

  // Queue a second synthetic payslip FAQ for timeout (A7b)
  const timeoutPayload = structuredClone(metaFixture(FIXTURES.payslip));
  timeoutPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-TIMEOUT-1";
  assert.equal((await postWebhook(timeoutPayload)).status, 200);

  const timeoutReport = await dispatchPendingReplies(
    writer,
    async () => {
      throw new Error("Simulated provider timeout");
    },
    { now: fixedNow },
  );
  assert.deepEqual(timeoutReport, { attempted: 1, accepted: 0, failed: 0, unknown: 1 });

  // Verify unknown reply is NEVER auto-resent on subsequent dispatch runs.
  const retryUnknown = await dispatchPendingReplies(writer, async () => {
    assert.fail("Unknown reply must never auto-resend");
  });
  assert.deepEqual(retryUnknown, { attempted: 0, accepted: 0, failed: 0, unknown: 0 });

  // Queue a third synthetic payslip FAQ for accepted -> failed status webhook (A7c)
  const failPayload = structuredClone(metaFixture(FIXTURES.payslip));
  failPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-FAIL-1";
  assert.equal((await postWebhook(failPayload)).status, 200);

  const acceptReport = await dispatchPendingReplies(
    writer,
    async () => ({ ok: true, provider_message_id: "wamid.SYNTH-OUT-0002" }),
    { now: fixedNow },
  );
  assert.deepEqual(acceptReport, { attempted: 1, accepted: 1, failed: 0, unknown: 0 });

  const failStatusRes = await postWebhook(metaFixture(FIXTURES.failed));
  assert.equal(failStatusRes.status, 200);

  const rows = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  const failedRow = rows.find((r) => (r.envelope as Record<string, unknown>).provider_message_id === "wamid.SYNTH-OUT-0002");
  assert.ok(failedRow);
  const failedEnv = failedRow.envelope as { state: string; error_code: number };
  assert.equal(failedEnv.state, "failed");
  assert.equal(failedEnv.error_code, 131047);
});

test("A8c + full HTTP worker journey: bad signature returns 401, pay dispute + safety + replay commit cleanly over HTTP", async () => {
  assert.ok(reader);
  const bad = await postWebhook(metaFixture(FIXTURES.missingHours), "sha256=" + "0".repeat(64));
  assert.equal(bad.status, 401);
  assert.deepEqual(bad.json, { outcome: "invalid_signature" });

  // Pay dispute (SUP-02 restricted) + replay
  const dispute1 = await postWebhook(metaFixture(FIXTURES.missingHours));
  assert.equal(dispute1.status, 200);
  const dispute2 = await postWebhook(metaFixture(FIXTURES.missingHours));
  assert.equal(dispute2.status, 200);

  // Urgent safety (SUP-12)
  const safety = await postWebhook(metaFixture(FIXTURES.safety));
  assert.equal(safety.status, 200);

  const caseRows = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "case").execute();
  assert.equal(caseRows.length, 2, "Expected exactly 1 payroll case + 1 safety case (replay created 0 duplicates)");
  const sups = caseRows.map((r) => (r.envelope as Record<string, unknown>).sup_id).sort();
  assert.deepEqual(sups, ["SUP-02", "SUP-12"]);
});
