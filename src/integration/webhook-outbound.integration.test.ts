import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  APP_SECRET,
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
  recoverInterruptedSends,
  type DispatchReport,
  type OutboundSendRequest,
} from "./outbound-dispatch.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const probePath = fileURLToPath(new URL("./dispatch-worker-probe.ts", import.meta.url));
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

function probeEnv(): NodeJS.ProcessEnv {
  assert.ok(dbConfig);
  return {
    ...process.env,
    PROBE_PG_HOST: dbConfig.host,
    PROBE_PG_PORT: String(dbConfig.port),
    PROBE_PG_USER: dbConfig.user,
    PROBE_PG_PASSWORD: String(dbConfig.password ?? ""),
    PROBE_PG_DATABASE: dbConfig.database,
    PROBE_APP_SECRET: APP_SECRET,
    PROBE_VERIFY_TOKEN: VERIFY_TOKEN,
  };
}

function runProbe(mode: "dispatch" | "recover-only", providerMsgId?: string): Promise<DispatchReport> {
  return new Promise((resolve, reject) => {
    const args = providerMsgId ? [probePath, mode, providerMsgId] : [probePath, mode];
    const child = spawn(process.execPath, args, { env: probeEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr += String(d); });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`Probe ${mode} exited ${String(code)}: ${stderr}`));
        return;
      }
      resolve(JSON.parse(stdout.trim()) as DispatchReport);
    });
  });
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

function statusPayload(providerMsgId: string, status: string, errorCode?: number) {
  const base = structuredClone(metaFixture(FIXTURES.sent));
  const st = base.entry[0].changes[0].value.statuses[0];
  st.id = providerMsgId;
  st.status = status;
  if (errorCode !== undefined) {
    st.errors = [{ code: errorCode, title: "Synthetic delivery failure" }];
  } else {
    delete st.errors;
  }
  return base;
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
    max: 4,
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

test("A1 + A7a (intake process killed after receipt, restarted worker dispatches once) + A5d forward-only statuses: duplicate, out-of-order, and late failed never downgrade delivered or read", async () => {
  assert.ok(reader);

  // Spawn an actual separate OS intake server process, send signed fixture 01, then SIGKILL it.
  const intakeProc = spawn(process.execPath, [probePath, "serve-webhook"], {
    env: probeEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const intakeUrl = await new Promise<string>((resolve, reject) => {
      let out = "";
      let err = "";
      const timer = setTimeout(() => reject(new Error(`Intake probe did not listen: ${err}`)), 15000);
      intakeProc.stdout.on("data", (d) => {
        out += String(d);
        const m = out.match(/LISTENING (http:\/\/127\.0\.0\.1:\d+)/);
        if (m?.[1]) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      intakeProc.stderr.on("data", (d) => { err += String(d); });
      intakeProc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Intake probe exited early (${String(code)}): ${err}`));
      });
    });

    const rawBody = Buffer.from(JSON.stringify(metaFixture(FIXTURES.payslip)), "utf8");
    const intakeRes = await fetch(`${intakeUrl}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(rawBody) },
      body: rawBody,
    });
    assert.equal(intakeRes.status, 200);
    assert.deepEqual(await intakeRes.json(), { outcome: "processed" });

    // Kill the actual intake OS process before any outbound dispatch runs.
    const killed = new Promise<void>((resolve) => intakeProc.once("exit", () => resolve()));
    intakeProc.kill("SIGKILL");
    await killed;
  } finally {
    if (intakeProc.exitCode === null && intakeProc.signalCode === null) {
      intakeProc.kill("SIGKILL");
    }
  }

  // A7a: fresh restarted OS process using the same DB dispatches the pending reply exactly once.
  const firstRun = await runProbe("dispatch", "wamid.SYNTH-OUT-0001");
  assert.deepEqual(firstRun, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });

  // Second separate OS process finds zero pending replies (no double send).
  const secondRun = await runProbe("dispatch", "wamid.SYNTH-OUT-0001");
  assert.deepEqual(secondRun, { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 });

  // Forward progression + duplicate + out-of-order + late failed after delivered & after read.
  assert.equal((await postWebhook(metaFixture(FIXTURES.sent))).status, 200);
  assert.equal((await postWebhook(metaFixture(FIXTURES.sent))).status, 200); // duplicate sent
  assert.equal((await postWebhook(metaFixture(FIXTURES.delivered))).status, 200);
  assert.equal((await postWebhook(metaFixture(FIXTURES.delivered))).status, 200); // duplicate delivered
  assert.equal((await postWebhook(metaFixture(FIXTURES.sent))).status, 200); // out-of-order sent after delivered
  assert.equal((await postWebhook(statusPayload("wamid.SYNTH-OUT-0001", "failed", 131047))).status, 200); // late failed after delivered

  const getReply = async () => {
    const rows = await reader!.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    const row = rows.find((r) => (r.envelope as Record<string, unknown>).provider_message_id === "wamid.SYNTH-OUT-0001");
    assert.ok(row);
    return row.envelope as { state: string; error_code?: number | null; history: Array<{ state: string }> };
  };

  const afterDelivered = await getReply();
  assert.equal(afterDelivered.state, "delivered", "Late failed must never downgrade delivered");
  assert.equal(afterDelivered.error_code ?? null, null);
  assert.deepEqual(
    afterDelivered.history.map((h) => h.state),
    ["pending", "sending", "accepted", "sent", "delivered"],
  );

  // Advance to read, then verify duplicate read, out-of-order delivered, and late failed cannot downgrade read.
  assert.equal((await postWebhook(statusPayload("wamid.SYNTH-OUT-0001", "read"))).status, 200);
  assert.equal((await postWebhook(statusPayload("wamid.SYNTH-OUT-0001", "read"))).status, 200);
  assert.equal((await postWebhook(statusPayload("wamid.SYNTH-OUT-0001", "delivered"))).status, 200);
  assert.equal((await postWebhook(statusPayload("wamid.SYNTH-OUT-0001", "failed", 131047))).status, 200);

  const afterRead = await getReply();
  assert.equal(afterRead.state, "read", "Late failed must never downgrade read");
  assert.equal(afterRead.error_code ?? null, null);
  assert.deepEqual(
    afterRead.history.map((h) => h.state),
    ["pending", "sending", "accepted", "sent", "delivered", "read"],
  );
});

test("A7a interruption during sending: active concurrent dispatcher is protected, killed sender recovers to unknown with zero auto-resend", async () => {
  assert.ok(writer && reader);
  const payload = structuredClone(metaFixture(FIXTURES.payslip));
  payload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-KILL-SEND-1";
  assert.equal((await postWebhook(payload)).status, 200);

  // Spawn separate OS process that commits 'sending' and hangs while holding its PG advisory lock.
  const child = spawn(process.execPath, [probePath, "hang-sending", "wamid.SYNTH-OUT-KILLED"], {
    env: probeEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await new Promise<void>((resolve, reject) => {
      let out = "";
      let err = "";
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for SENDING_STARTED: ${err}`)), 15000);
      child.stdout.on("data", (d) => {
        out += String(d);
        if (out.includes("SENDING_STARTED")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on("data", (d) => { err += String(d); });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`hang-sending exited early (${String(code)}): ${err}`));
      });
    });

    // While child is actively sending, concurrent recovery MUST NOT touch or clobber its 'sending' row.
    const whileAlive = await recoverInterruptedSends(writer, { now: fixedNow });
    assert.equal(whileAlive, 0, "Active concurrent sender must be protected from recovery");

    // Terminate the sending OS process abruptly and wait for OS exit.
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGKILL");
    await exited;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }

  // Fresh restarted OS process recovers the orphaned 'sending' row to 'unknown' without resending.
  const recoveryReport = await runProbe("recover-only");
  assert.deepEqual(recoveryReport, { recovered: 1, attempted: 0, accepted: 0, failed: 0, unknown: 0 });

  // Second restarted process confirms zero further recovery and zero auto-resend.
  const repeatRecovery = await runProbe("recover-only");
  assert.deepEqual(repeatRecovery, { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 });

  const rows = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  const row = rows.find(
    (r) => (r.envelope as Record<string, unknown>).idempotency_key === `local:${PHONE_NUMBER_ID}:wamid.SYNTH-IN-KILL-SEND-1:faq`,
  );
  assert.ok(row);
  const env = row.envelope as { state: string; history: Array<{ state: string; source: string }> };
  assert.equal(env.state, "unknown");
  assert.deepEqual(
    env.history.map((h) => `${h.state}:${h.source}`),
    ["pending:core", "sending:core", "unknown:reconciliation"],
  );
});

test("Concurrent active dispatchers race on multiple pending replies with zero double sends and zero leaked advisory locks", async () => {
  assert.ok(dbConfig && reader);
  const poolA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolB = openPersistenceDatabase({ ...dbConfig, max: 2 });

  try {
    for (const id of [
      "wamid.SYNTH-IN-RACE-1",
      "wamid.SYNTH-IN-RACE-2",
      "wamid.SYNTH-IN-RACE-3",
      "wamid.SYNTH-IN-RACE-4",
    ]) {
      const p = structuredClone(metaFixture(FIXTURES.payslip));
      p.entry[0].changes[0].value.messages[0].id = id;
      assert.equal((await postWebhook(p)).status, 200);
    }

    const dispatchedKeys: string[] = [];
    let seq = 100;
    const slowSender = async (req: OutboundSendRequest) => {
      dispatchedKeys.push(req.idempotency_key);
      await new Promise((r) => setTimeout(r, 30));
      if (req.idempotency_key.endsWith("wamid.SYNTH-IN-RACE-4:faq")) {
        throw new Error("Simulated transient exception on 4th reply");
      }
      return { ok: true as const, provider_message_id: `wamid.SYNTH-OUT-RACE-${++seq}` };
    };

    const [repA, repB] = await Promise.all([
      dispatchPendingReplies(poolA, slowSender, { now: fixedNow }),
      dispatchPendingReplies(poolB, slowSender, { now: fixedNow }),
    ]);

    assert.equal(repA.recovered + repB.recovered, 0, "Neither concurrent dispatcher may recover the other's live send");
    assert.equal(repA.accepted + repB.accepted, 3, "Three replies accepted across both dispatchers");
    assert.equal(repA.unknown + repB.unknown, 1, "Fourth reply transitioned to unknown on exception");
    assert.equal(dispatchedKeys.length, 4, "Zero double sends");
    assert.equal(new Set(dispatchedKeys).size, 4, "Each pending reply attempted exactly once");

    // Verify ZERO leaked advisory locks remain in PostgreSQL while pools stay open (connection reuse proof).
    const locks = await sql<{ held: number }>`
      SELECT count(*)::int AS held FROM pg_locks WHERE locktype = 'advisory'
    `.execute(reader);
    assert.equal(locks.rows[0]?.held, 0, "Expected zero leaked session advisory locks");
  } finally {
    await Promise.all([poolA.destroy(), poolB.destroy()]);
  }
});

test("A7b (partial) + A7c (partial): send timeout becomes unknown (no auto-resend) and accepted -> failed status transitions to failed", async () => {
  assert.ok(writer && reader);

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
  assert.deepEqual(timeoutReport, { recovered: 0, attempted: 1, accepted: 0, failed: 0, unknown: 1 });

  const retryUnknown = await dispatchPendingReplies(writer, async () => {
    assert.fail("Unknown reply must never auto-resend");
  });
  assert.deepEqual(retryUnknown, { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 });

  const failPayload = structuredClone(metaFixture(FIXTURES.payslip));
  failPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-FAIL-1";
  assert.equal((await postWebhook(failPayload)).status, 200);

  const acceptReport = await dispatchPendingReplies(
    writer,
    async () => ({ ok: true, provider_message_id: "wamid.SYNTH-OUT-0002" }),
    { now: fixedNow },
  );
  assert.deepEqual(acceptReport, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });

  assert.equal((await postWebhook(metaFixture(FIXTURES.failed))).status, 200);

  const rows = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  const failedRow = rows.find((r) => (r.envelope as Record<string, unknown>).provider_message_id === "wamid.SYNTH-OUT-0002");
  assert.ok(failedRow);
  const failedEnv = failedRow.envelope as { state: string; error_code: number };
  assert.equal(failedEnv.state, "failed");
  assert.equal(failedEnv.error_code, 131047);
});

test("A8c + HTTP worker journey: bad signature returns 401, pay dispute + safety + replay commit cleanly over HTTP", async () => {
  assert.ok(reader);
  const bad = await postWebhook(metaFixture(FIXTURES.missingHours), "sha256=" + "0".repeat(64));
  assert.equal(bad.status, 401);
  assert.deepEqual(bad.json, { outcome: "invalid_signature" });

  assert.equal((await postWebhook(metaFixture(FIXTURES.missingHours))).status, 200);
  assert.equal((await postWebhook(metaFixture(FIXTURES.missingHours))).status, 200);
  assert.equal((await postWebhook(metaFixture(FIXTURES.safety))).status, 200);

  const caseRows = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "case").execute();
  assert.equal(caseRows.length, 2, "Expected exactly 1 payroll case + 1 safety case (replay created 0 duplicates)");
  const sups = caseRows.map((r) => (r.envelope as Record<string, unknown>).sup_id).sort();
  assert.deepEqual(sups, ["SUP-02", "SUP-12"]);
});
