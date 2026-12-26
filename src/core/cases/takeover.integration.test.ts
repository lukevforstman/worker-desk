import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  config as adapterConfig,
  fixture as metaFixture,
  FIXTURES,
  PHONE_NUMBER_ID,
  signed,
  WABA,
} from "../../adapter/meta/test-support.ts";
import { createStage1MetaIngress } from "../../integration/stage1-pipeline.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import { secondInbox } from "../persistence/slice-1-fixtures.ts";
import type { RoutingCard } from "../routing/route.ts";
import { CaseLifecycleError, type CaseActorScope } from "./lifecycle.ts";
import { claimCaseWithTakeover, claimFaqReplyAtSendBoundary } from "./takeover.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const probePath = fileURLToPath(new URL("./takeover-probe.ts", import.meta.url));
const dataPath = "/var/lib/postgresql";
const cards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];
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
  allowedQueues: ["payroll", "operations", "intake"],
};

const intakeOnlyOperator: CaseActorScope = {
  environment: "local",
  inbox_id: integratedInbox.inbox_id,
  actor: "staff-elvijs",
  allowedQueues: ["intake"],
};

let container: StartedPostgreSqlContainer | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class TakeoverPostgres extends PostgreSqlContainer {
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
  await db.insertInto("persistence_inboxes").values([integratedInbox, secondInbox]).execute();
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-10T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-10T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
}

function readTakeoverFromFreshProcess(conversationId: string): Promise<{
  conv: { automation_state: string; automation_version: number };
  cases: Array<{ case_id: string; state: string; version: number; assignee: string }>;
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

  const disposable = new TakeoverPostgres()
    .withDatabase("worker_desk_s3")
    .withUsername("s3_fixture")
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
      console.log("Disposable S3 takeover PostgreSQL container removed.");
    }
  }
});

test("S3 A4: atomic claim switches auto->human, suppresses pending FAQ, preserves already-accepted FAQ and ack, and survives OS process restart", async () => {
  assert.ok(db && reader);
  await resetDb();

  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
  });

  // 1. Accepted FAQ (already left before claim -> must be preserved honestly)
  const acceptedFaqPayload = structuredClone(metaFixture(FIXTURES.payslip));
  acceptedFaqPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-S3-FAQ-ACCEPTED";
  assert.deepEqual(await handle(signed(acceptedFaqPayload)), { status: 200, outcome: "processed" });

  // Simulate provider acceptance of the first FAQ before claim
  const [firstFaqRow] = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  assert.ok(firstFaqRow);
  await db
    .updateTable("persistence_effects")
    .set({
      envelope: JSON.stringify({
        ...(firstFaqRow.envelope as Record<string, unknown>),
        state: "accepted",
        provider_message_id: "wamid.SYNTH-OUT-ALREADY-SENT",
      }),
    })
    .where("event_id", "=", firstFaqRow.event_id)
    .where("kind", "=", "reply")
    .execute();

  // 2. Pending FAQ (queued before claim -> MUST be suppressed)
  const pendingFaqPayload = structuredClone(metaFixture(FIXTURES.payslip));
  pendingFaqPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-S3-FAQ-PENDING";
  assert.deepEqual(await handle(signed(pendingFaqPayload)), { status: 200, outcome: "processed" });

  // 3. Restricted payroll dispute (creates open case + pending acknowledgment)
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });

  const [openCase] = await reader.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(openCase);

  // Execute atomic claim + takeover
  const result = await claimCaseWithTakeover(db, {
    case_id: openCase.case_id,
    expected_version: 0,
    scope: payrollOperator,
    at: "2026-12-10T12:05:00.000Z",
  });

  assert.equal(result.state, "claimed");
  assert.equal(result.version, 1);
  assert.equal(result.assignee, "staff-joost");
  assert.equal(result.automation_state, "human");
  assert.equal(result.automation_version, 1);
  assert.equal(result.suppressed_reply_ids.length, 1, "Pending FAQ must be suppressed");
  assert.equal(result.preserved_reply_ids.length, 2, "Already-accepted FAQ + pending ack must be preserved");

  // Verify persistence across a genuine separate OS process restart
  const restarted = await readTakeoverFromFreshProcess(openCase.conversation_id);
  assert.equal(restarted.conv.automation_state, "human");
  assert.equal(restarted.conv.automation_version, 1);
  assert.equal(restarted.cases[0]!.state, "claimed");
  assert.equal(restarted.cases[0]!.assignee, "staff-joost");

  const byState = new Map(restarted.replies.map((r) => [`${r.envelope.kind}:${r.envelope.state}`, r.effect_id]));
  assert.ok(byState.has("faq:suppressed"), "Pending FAQ must remain suppressed after restart");
  assert.ok(byState.has("faq:accepted"), "Already-accepted FAQ must remain accepted (never recalled)");
  assert.ok(byState.has("acknowledgment:pending"), "Non-FAQ acknowledgment must remain pending");

  assert.deepEqual(
    restarted.audits.map((a) => `${a.entity_kind}:${a.action}@v${a.revision}`),
    ["case:case_claim@v1", "conversation:conversation_takeover@v1"],
  );
});

test("S3 A4a + A8d: concurrent competing claims yield 1 winner & 1 conflict, and unauthorized queue / cross-inbox fail closed", async () => {
  assert.ok(db && reader && dbConfig);
  await resetDb();

  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  const [openCase] = await reader.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(openCase);

  // Intake-only operator cannot claim restricted payroll case -> forbidden
  await assert.rejects(
    claimCaseWithTakeover(db, {
      case_id: openCase.case_id,
      expected_version: 0,
      scope: intakeOnlyOperator,
      at: "2026-12-10T12:01:00.000Z",
    }),
    (err: unknown) => err instanceof CaseLifecycleError && err.reason === "forbidden",
  );

  // Cross-inbox operator -> not_found
  await assert.rejects(
    claimCaseWithTakeover(db, {
      case_id: openCase.case_id,
      expected_version: 0,
      scope: { ...payrollOperator, inbox_id: secondInbox.inbox_id },
      at: "2026-12-10T12:01:00.000Z",
    }),
    (err: unknown) => err instanceof CaseLifecycleError && err.reason === "not_found",
  );

  // Conversation still 'auto' after rejected attempts
  const [convBefore] = await reader
    .selectFrom("persistence_conversations")
    .selectAll()
    .where("conversation_id", "=", openCase.conversation_id)
    .execute();
  assert.equal(convBefore!.automation_state, "auto");

  // Competing concurrent claims at expected_version 0
  const poolA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const settled = await Promise.allSettled([
      claimCaseWithTakeover(poolA, {
        case_id: openCase.case_id,
        expected_version: 0,
        scope: payrollOperator,
        at: "2026-12-10T12:02:00.000Z",
      }),
      claimCaseWithTakeover(poolB, {
        case_id: openCase.case_id,
        expected_version: 0,
        scope: { ...payrollOperator, actor: "staff-dorine" },
        at: "2026-12-10T12:02:00.000Z",
      }),
    ]);

    const wins = settled.filter((s) => s.status === "fulfilled");
    const fails = settled.filter((s) => s.status === "rejected");
    assert.equal(wins.length, 1);
    assert.equal(fails.length, 1);
    assert.ok(fails[0]!.reason instanceof CaseLifecycleError && fails[0]!.reason.reason === "conflict");

    const audits = await reader.selectFrom("persistence_audit_log").selectAll().execute();
    assert.equal(audits.length, 2, "Exactly 1 case_claim + 1 conversation_takeover audit row");
  } finally {
    await Promise.all([poolA.destroy(), poolB.destroy()]);
  }
});

test("S3 A4 claim-vs-dispatch race: claim-first suppresses pending FAQ; dispatch-first protects in-flight sending FAQ", async () => {
  assert.ok(db && reader && dbConfig);

  // Race A: Claim commits BEFORE dispatch send boundary -> dispatcher is blocked, FAQ stays suppressed.
  await resetDb();
  const handleA = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  assert.deepEqual(await handleA(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handleA(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });

  const [caseA] = await reader.selectFrom("persistence_cases").selectAll().execute();
  const faqRowA = (await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute())
    .find((r) => (r.envelope as Record<string, unknown>).kind === "faq")!;

  const poolClaimA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolSendA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const claimRes = await claimCaseWithTakeover(poolClaimA, {
      case_id: caseA!.case_id,
      expected_version: 0,
      scope: payrollOperator,
      at: "2026-12-10T12:03:00.000Z",
    });
    assert.equal(claimRes.suppressed_reply_ids.length, 1);

    const dispatchRes = await claimFaqReplyAtSendBoundary(poolSendA, faqRowA.event_id, "2026-12-10T12:03:01.000Z");
    assert.equal(dispatchRes, "blocked_by_takeover", "Suppressed FAQ must never be dispatched");
  } finally {
    await Promise.all([poolClaimA.destroy(), poolSendA.destroy()]);
  }

  // Race B: Dispatch claims pending -> sending BEFORE claim commits -> claim succeeds & switches to human,
  // while the in-flight 'sending' FAQ is protected (never suppressed).
  await resetDb();
  const handleB = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  assert.deepEqual(await handleB(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handleB(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });

  const [caseB] = await reader.selectFrom("persistence_cases").selectAll().execute();
  const faqRowB = (await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute())
    .find((r) => (r.envelope as Record<string, unknown>).kind === "faq")!;

  const poolClaimB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolSendB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const sendStart = await claimFaqReplyAtSendBoundary(poolSendB, faqRowB.event_id, "2026-12-10T12:04:00.000Z");
    assert.equal(sendStart, "claimed_sending");

    const claimResB = await claimCaseWithTakeover(poolClaimB, {
      case_id: caseB!.case_id,
      expected_version: 0,
      scope: payrollOperator,
      at: "2026-12-10T12:04:01.000Z",
    });
    assert.equal(claimResB.automation_state, "human");
    assert.equal(claimResB.suppressed_reply_ids.length, 0, "In-flight sending FAQ must NOT be suppressed");
    assert.ok(claimResB.preserved_reply_ids.includes(faqRowB.effect_id));

    const [faqAfterB] = await reader
      .selectFrom("persistence_effects")
      .selectAll()
      .where("event_id", "=", faqRowB.event_id)
      .where("kind", "=", "reply")
      .execute();
    assert.equal((faqAfterB!.envelope as Record<string, unknown>).state, "sending");
  } finally {
    await Promise.all([poolClaimB.destroy(), poolSendB.destroy()]);
  }
});
