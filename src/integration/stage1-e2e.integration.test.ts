import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql } from "kysely";
import {
  config as adapterConfig,
  fixture as metaFixture,
  FIXTURES,
  PHONE_NUMBER_ID,
  sign,
  WABA,
} from "../adapter/meta/test-support.ts";
import { transitionCase, type CaseActorScope } from "../core/cases/lifecycle.ts";
import { claimCaseWithTakeover } from "../core/cases/takeover.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createWebhookHttpServer } from "./http-webhook.ts";
import {
  applyDeliveryStatus,
  dispatchPendingReplies,
  type OutboundSendRequest,
} from "./outbound-dispatch.ts";
import { createStage1MetaIngress, SYNTHETIC_PAYROLL_ACK_TEXT } from "./stage1-pipeline.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const probePath = fileURLToPath(new URL("../core/cases/takeover-probe.ts", import.meta.url));
const dataPath = "/var/lib/postgresql";
const cards = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

// Strict Ajv2020 validators compiled directly from frozen v1.0 contracts.
const ajv = new Ajv2020({ strict: true, allErrors: true });
const addFormats = addFormatsModule as unknown as (a: Ajv2020) => void;
addFormats(ajv);
const loadValidator = (name: string) =>
  ajv.compile(JSON.parse(readFileSync(new URL(`../../contracts/${name}.schema.json`, import.meta.url), "utf8")));
const validateEvent = loadValidator("inbound-event");
const validateAction = loadValidator("action");
const validateCase = loadValidator("case");
const validateReply = loadValidator("reply");

const VERIFY_TOKEN = `synth-e2e-${randomBytes(12).toString("hex")}`;
const fixedNow = () => new Date("2026-12-10T12:00:00Z");

const integratedInbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

const payrollOperator: CaseActorScope = {
  environment: "local",
  inbox_id: integratedInbox.inbox_id,
  actor: "staff-joost",
  allowedQueues: ["payroll", "operations", "intake", "safety"],
};

let container: StartedPostgreSqlContainer | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class CombinedE2EPostgres extends PostgreSqlContainer {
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

async function resetDb() {
  assert.ok(db);
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await db.insertInto("persistence_inboxes").values(integratedInbox).execute();
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-10T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-10T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
}

function signed(payload: unknown) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return {
    signatureHeader: sign(rawBody),
    rawBody,
  };
}

async function postJson(url: string, payload: unknown) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  const res = await fetch(`${url}/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": sign(rawBody) },
    body: rawBody,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function readFromFreshProcess(conversationId: string): Promise<{
  conv: { automation_state: string; automation_version: number; last_inbound_at: string | null };
  cases: Array<{ case_id: string; sup_id: string; state: string; version: number }>;
  replies: Array<{ effect_id: string; envelope: { kind: string; state: string } }>;
  audits: Array<{ entity_kind: string; action: string; actor: string; revision: number }>;
}> {
  assert.ok(dbConfig);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [probePath, conversationId], {
      env: {
        ...process.env,
        PROBE_PG_HOST: dbConfig!.host,
        PROBE_PG_PORT: String(dbConfig!.port),
        PROBE_PG_USER: dbConfig!.user,
        PROBE_PG_PASSWORD: String(dbConfig!.password ?? ""),
        PROBE_PG_DATABASE: dbConfig!.database,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += String(d); });
    child.stderr.on("data", (d) => { err += String(d); });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) reject(new Error(`takeover-probe exited ${String(code)}: ${err}`));
      else resolve(JSON.parse(out.trim()));
    });
  });
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new CombinedE2EPostgres()
    .withDatabase("worker_desk_e2e")
    .withUsername("e2e_fixture")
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
  db = openPersistenceDatabase(dbConfig);
  reader = openPersistenceDatabase(dbConfig);
});

after(async () => {
  try {
    await Promise.all([db?.destroy(), reader?.destroy()]);
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable combined E2E PostgreSQL container removed.");
    }
  }
});

test("E2E synthetic flow: signed HTTP webhook -> schema-valid payroll case + ack -> real dispatch once -> claim takeover -> stale-auto FAQ suppressed -> resolve -> OS restart", async () => {
  assert.ok(db && reader);
  await resetDb();

  const ingress = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    // Deliberately always returns stale external automation: 'auto' to prove durable DB takeover wins.
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    statusSink: async (obs) => {
      await applyDeliveryStatus(db!, obs, { now: fixedNow });
    },
  });

  const server: Server = createWebhookHttpServer({ verifyToken: VERIFY_TOKEN, ingress });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Signed HTTP POST payroll dispute -> 1 restricted SUP-02 case + 1 schema-valid pending ack
    assert.deepEqual(await postJson(url, metaFixture(FIXTURES.missingHours)), { status: 200, json: { outcome: "processed" } });

    const [evRow] = await reader.selectFrom("persistence_events").selectAll().execute();
    const [decRow] = await reader.selectFrom("persistence_decisions").selectAll().execute();
    const [caseRow] = await reader.selectFrom("persistence_cases").selectAll().execute();
    const [ackRow] = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    assert.ok(evRow && decRow && caseRow && ackRow);

    assert.equal(validateEvent(evRow.envelope), true, `event schema: ${JSON.stringify(validateEvent.errors)}`);
    assert.equal(validateAction(decRow.envelope), true, `action schema: ${JSON.stringify(validateAction.errors)}`);
    assert.equal(validateCase(caseRow.envelope), true, `case schema: ${JSON.stringify(validateCase.errors)}`);
    assert.equal(validateReply(ackRow.envelope), true, `reply schema: ${JSON.stringify(validateReply.errors)}`);

    // 2. Real dispatchPendingReplies delivers payroll acknowledgment with exact non-empty content ONCE
    const sent: OutboundSendRequest[] = [];
    const disp1 = await dispatchPendingReplies(
      db,
      async (req) => {
        sent.push(req);
        return { ok: true, provider_message_id: "wamid.SYNTH-OUT-0001" };
      },
      { now: fixedNow },
    );
    assert.deepEqual(disp1, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.kind, "acknowledgment");
    assert.equal(sent[0]!.text, SYNTHETIC_PAYROLL_ACK_TEXT);

    // Second dispatch run sends 0 duplicates
    assert.deepEqual(await dispatchPendingReplies(db, async () => { assert.fail("duplicate send"); }), {
      recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0,
    });

    // Status webhook advances ack -> delivered
    assert.equal((await postJson(url, metaFixture(FIXTURES.delivered))).status, 200);

    // 3. Operator claims the payroll case -> durable automation_state = 'human'
    const claimed = await claimCaseWithTakeover(db, {
      case_id: caseRow.case_id,
      expected_version: 0,
      scope: payrollOperator,
      at: "2026-12-10T12:05:00.000Z",
    });
    assert.equal(claimed.automation_state, "human");

    // 4. Subsequent NEW signed FAQ message (with stale external context automation='auto')
    //    -> MUST create ZERO automatic FAQ replies; urgent SUP-12 safety routing still works
    //    and queues its Call 112 safety reply (WO-3).
    assert.deepEqual(await postJson(url, metaFixture(FIXTURES.payslip)), { status: 200, json: { outcome: "processed" } });
    assert.deepEqual(await postJson(url, metaFixture(FIXTURES.safety)), { status: 200, json: { outcome: "processed" } });

    const sentAfterTakeover: OutboundSendRequest[] = [];
    const dispAfterTakeover = await dispatchPendingReplies(
      db,
      async (req) => {
        if (req.kind === "faq") {
          assert.fail("No automatic FAQ reply may be dispatched after durable human takeover");
        }
        sentAfterTakeover.push(req);
        return { ok: true, provider_message_id: `wamid.SYNTH-OUT-SAFE-${sentAfterTakeover.length}` };
      },
      { now: fixedNow },
    );
    assert.deepEqual(dispAfterTakeover, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
    assert.equal(sentAfterTakeover[0]!.kind, "safety");
    assert.ok(sentAfterTakeover[0]!.text.startsWith("Call 112"));

    const allReplies = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    assert.equal(
      allReplies.filter((r) => (r.envelope as Record<string, unknown>).kind === "faq").length,
      0,
      "0 automatic FAQ replies may exist after durable human takeover",
    );
    assert.deepEqual(
      allReplies.map((r) => (r.envelope as Record<string, unknown>).kind).sort(),
      ["acknowledgment", "safety"],
    );

    // 5. Operator resolves the payroll case with confirmed human outcome
    const resolved = await transitionCase(db, {
      kind: "resolve",
      case_id: caseRow.case_id,
      expected_version: 1,
      outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T12:15:00.000Z" },
      scope: payrollOperator,
      at: "2026-12-10T12:15:00.000Z",
    });
    assert.equal(resolved.state, "resolved");

    // 6. Genuine OS child-process restart verifies durable human takeover, resolved case, and audit trail
    const restarted = await readFromFreshProcess(caseRow.conversation_id);
    assert.equal(restarted.conv.automation_state, "human");
    assert.equal(restarted.conv.automation_version, 1);
    const payrollCaseAfter = restarted.cases.find((c) => c.case_id === caseRow.case_id);
    assert.equal(payrollCaseAfter?.state, "resolved");
    assert.ok(restarted.cases.some((c) => c.sup_id === "SUP-12"), "Urgent safety case persisted during human mode");
    assert.deepEqual(
      restarted.audits.map((a) => `${a.entity_kind}:${a.action}@v${a.revision}`),
      ["case:case_claim@v1", "conversation:conversation_takeover@v1", "case:case_resolve@v2"],
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Real dispatchPendingReplies vs claimCaseWithTakeover concurrent races: claim-first suppresses, dispatch-first protects in-flight, zero deadlocks, zero leaked advisory locks", async () => {
  assert.ok(db && reader && dbConfig);

  // Race A: Claim commits BEFORE dispatchPendingReplies -> pending FAQ suppressed,
  // already-accepted reply remains unchanged, dispatcher sends 0.
  await resetDb();
  const handleA = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  assert.deepEqual(await handleA(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  const dispAckA = await dispatchPendingReplies(
    db,
    async () => ({ ok: true, provider_message_id: "wamid.SYNTH-OUT-ACK-A" }),
    { now: fixedNow },
  );
  assert.deepEqual(dispAckA, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
  assert.deepEqual(await handleA(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });

  const [caseA] = await reader.selectFrom("persistence_cases").selectAll().execute();
  const poolClaimA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolDispA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const claimA = await claimCaseWithTakeover(poolClaimA, {
      case_id: caseA!.case_id,
      expected_version: 0,
      scope: payrollOperator,
      at: "2026-12-10T12:05:00.000Z",
    });
    assert.equal(claimA.suppressed_reply_ids.length, 1);

    const dispA = await dispatchPendingReplies(poolDispA, async () => {
      assert.fail("Suppressed FAQ must never be sent by dispatchPendingReplies");
    });
    assert.deepEqual(dispA, { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 });

    const repliesA = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    const ackA = repliesA.find((r) => (r.envelope as Record<string, unknown>).kind === "acknowledgment");
    const faqA = repliesA.find((r) => (r.envelope as Record<string, unknown>).kind === "faq");
    assert.equal((ackA!.envelope as Record<string, unknown>).state, "accepted", "Accepted reply must remain unchanged");
    assert.equal((faqA!.envelope as Record<string, unknown>).state, "suppressed", "Pending FAQ must be suppressed");
  } finally {
    await Promise.all([poolClaimA.destroy(), poolDispA.destroy()]);
  }

  // Race B: dispatchPendingReplies claims pending -> sending FIRST, holds advisory lock while in-flight;
  // claimCaseWithTakeover runs concurrently on a second pool -> zero deadlock, in-flight FAQ stays protected
  // and completes as 'accepted', automation flips to 'human', zero leaked advisory locks.
  await resetDb();
  const handleB = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  assert.deepEqual(await handleB(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handleB(signed(metaFixture(FIXTURES.safety))), { status: 200, outcome: "processed" });

  const [caseB] = await reader.selectFrom("persistence_cases").selectAll().execute();
  const poolClaimB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolDispB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    let signalSending!: () => void;
    const sendingStarted = new Promise<void>((r) => { signalSending = r; });
    let releaseSend!: () => void;
    const allowSendFinish = new Promise<void>((r) => { releaseSend = r; });

    let raceOutSeq = 0;
    const dispatchPromise = dispatchPendingReplies(
      poolDispB,
      async (req) => {
        if (req.kind === "faq") {
          await allowSendFinish;
        }
        return { ok: true, provider_message_id: `wamid.SYNTH-OUT-RACE-WIN-${++raceOutSeq}` };
      },
      {
        now: fixedNow,
        onClaimedSending: async (eventId) => {
          const eff = await reader!
            .selectFrom("persistence_effects")
            .select(["envelope"])
            .where("event_id", "=", eventId)
            .where("kind", "=", "reply")
            .executeTakeFirst();
          if ((eff?.envelope as Record<string, unknown> | undefined)?.kind === "faq") {
            signalSending();
          }
        },
      },
    );

    await sendingStarted;
    // Run real claimCaseWithTakeover concurrently while dispatcher holds advisory lock on sending FAQ.
    const claimB = await claimCaseWithTakeover(poolClaimB, {
      case_id: caseB!.case_id,
      expected_version: 0,
      scope: payrollOperator,
      at: "2026-12-10T12:06:00.000Z",
    });
    assert.equal(claimB.automation_state, "human");
    assert.equal(claimB.suppressed_reply_ids.length, 0, "In-flight sending FAQ must NOT be suppressed");

    releaseSend();
    const dispB = await dispatchPromise;
    assert.deepEqual(dispB, { recovered: 0, attempted: 2, accepted: 2, failed: 0, unknown: 0 });

    const repliesB = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    const faqRow = repliesB.find((r) => (r.envelope as Record<string, unknown>).kind === "faq");
    const safetyRow = repliesB.find((r) => (r.envelope as Record<string, unknown>).kind === "safety");
    assert.equal((faqRow!.envelope as Record<string, unknown>).state, "accepted");
    assert.equal((safetyRow!.envelope as Record<string, unknown>).state, "accepted");

    // Verify ZERO leaked advisory locks while both pools remain open.
    const locks = await sql<{ held: number }>`
      SELECT count(*)::int AS held FROM pg_locks WHERE locktype = 'advisory'
    `.execute(reader);
    assert.equal(locks.rows[0]?.held, 0, "Expected zero leaked advisory locks");
  } finally {
    await Promise.all([poolClaimB.destroy(), poolDispB.destroy()]);
  }
});

test("Atomic FAQ persistence + last_inbound_at: pre-commit fault rolls back both, retry commits both, replay returns original IDs without advancing timestamp", async () => {
  assert.ok(db && reader);
  await resetDb();

  let failOnce = true;
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    faqCheckpoint: (stage) => {
      if (failOnce && stage === "after_faq_effect") {
        failOnce = false;
        throw new Error("Injected pre-commit FAQ fault");
      }
    },
  });

  const payload = metaFixture(FIXTURES.payslip);
  assert.deepEqual(await handle(signed(payload)), { status: 500, outcome: "sink_failure" });
  assert.equal((await reader.selectFrom("persistence_effects").selectAll().execute()).length, 0);
  const convAfterFault = await reader.selectFrom("persistence_conversations").selectAll().execute();
  assert.equal(convAfterFault.length, 0, "Rolled-back FAQ intake must not persist last_inbound_at");

  assert.deepEqual(await handle(signed(payload)), { status: 200, outcome: "processed" });
  const [convAfterCommit] = await reader.selectFrom("persistence_conversations").selectAll().execute();
  assert.ok(convAfterCommit?.last_inbound_at);
  const originalTs = new Date(convAfterCommit.last_inbound_at).toISOString();

  // Replay identical signed POST -> 200, 0 new rows, last_inbound_at unchanged
  assert.deepEqual(await handle(signed(payload)), { status: 200, outcome: "processed" });
  assert.equal((await reader.selectFrom("persistence_effects").selectAll().execute()).length, 1);
  const [convAfterReplay] = await reader.selectFrom("persistence_conversations").selectAll().execute();
  assert.equal(new Date(convAfterReplay!.last_inbound_at!).toISOString(), originalTs);
});

test("Historical replay across human takeover: replaying committed FAQ after takeover returns exact original IDs with zero duplicates and unchanged last_inbound_at", async () => {
  assert.ok(db && reader);
  await resetDb();

  const receipts: Array<{ status: string; event_id: string; action_id: string; effect: { kind: string; id: string } }> = [];
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    onReceipt: (r) => receipts.push({ status: r.status, event_id: r.event_id, action_id: r.action_id, effect: r.effect }),
  });

  // 1. Commit FAQ while in auto mode
  const faqPayload = metaFixture(FIXTURES.payslip);
  assert.deepEqual(await handle(signed(faqPayload)), { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const origFaq = receipts[0]!;
  assert.equal(origFaq.status, "committed");
  assert.equal(origFaq.effect.kind, "reply");

  // 2. Commit payroll case and claim it -> conversation flips to 'human'
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  const [caseRow] = await reader.selectFrom("persistence_cases").selectAll().execute();
  await claimCaseWithTakeover(db, {
    case_id: caseRow!.case_id,
    expected_version: 0,
    scope: payrollOperator,
    at: "2026-12-10T12:05:00.000Z",
  });

  const [convBeforeReplay] = await reader.selectFrom("persistence_conversations").selectAll().execute();
  const tsBeforeReplay = new Date(convBeforeReplay!.last_inbound_at!).toISOString();
  const effectsBefore = (await reader.selectFrom("persistence_effects").selectAll().execute()).length;

  // 3. Replay historical FAQ AFTER takeover -> must resolve from stored receipt (NOT routeInbound -> none)
  assert.deepEqual(await handle(signed(faqPayload)), { status: 200, outcome: "processed" });
  const replayFaq = receipts[receipts.length - 1]!;
  assert.equal(replayFaq.status, "replay");
  assert.equal(replayFaq.event_id, origFaq.event_id);
  assert.equal(replayFaq.action_id, origFaq.action_id);
  assert.deepEqual(replayFaq.effect, origFaq.effect);

  const effectsAfter = (await reader.selectFrom("persistence_effects").selectAll().execute()).length;
  assert.equal(effectsAfter, effectsBefore, "Historical FAQ replay after takeover must create zero duplicate effects");
  const [convAfterReplay] = await reader.selectFrom("persistence_conversations").selectAll().execute();
  assert.equal(new Date(convAfterReplay!.last_inbound_at!).toISOString(), tsBeforeReplay);
});
