import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type CaseQueue,
  type CaseSeverity,
  type CaseVisibility,
} from "../persistence/database.ts";
import { PersistenceRejected, persistInbound } from "../persistence/persist.ts";
import { fixture, localInbox, secondInbox, stagingInbox } from "../persistence/slice-1-fixtures.ts";
import {
  CaseLifecycleError,
  persistStage1CaseIntake,
  transitionCase,
  type AcknowledgmentReplyRecord,
  type CaseActorScope,
  type CaseEnvelopeRecord,
  type Stage1CaseIntakeInput,
} from "./lifecycle.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const dataPath = "/var/lib/postgresql";

let container: StartedPostgreSqlContainer | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class LifecyclePostgres extends PostgreSqlContainer {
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

async function resetSchema() {
  assert.ok(db);
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await db.insertInto("persistence_inboxes").values([localInbox, secondInbox, stagingInbox]).execute();
}

function buildIntake(opts: {
  messageId: string;
  receivedAt: string;
  supId?: string;
  queue?: CaseQueue;
  visibility?: CaseVisibility;
  severity?: CaseSeverity;
  nextUpdateDue?: string | null;
  withAck?: boolean;
  secondWorker?: boolean;
  inbox?: typeof localInbox;
}): Stage1CaseIntakeInput {
  const base = fixture("case", {
    messageId: opts.messageId,
    secondWorker: opts.secondWorker,
    inbox: opts.inbox ?? localInbox,
  });
  const supId = opts.supId ?? "SUP-02";
  const queue = opts.queue ?? "payroll";
  const visibility = opts.visibility ?? (queue === "payroll" ? "restricted" : "queue");
  const severity = opts.severity ?? "routine";
  const event = { ...base.event, received_at: opts.receivedAt };
  const actionId = randomUUID();
  const caseId = `case-${randomUUID()}`;
  const caseRecord: CaseEnvelopeRecord = {
    case_id: caseId,
    conversation_id: event.conversation_id,
    source_event_ids: [event.event_id],
    sup_id: supId,
    queue,
    visibility,
    severity,
    state: "open",
    assignee: null,
    version: 0,
    next_update_due: opts.nextUpdateDue ?? null,
    outcome: null,
    reopen_count: 0,
    history: [{ from: "none", to: "open", actor: "system", at: opts.receivedAt }],
    created_at: opts.receivedAt,
  };
  const acknowledgment: AcknowledgmentReplyRecord | undefined = opts.withAck
    ? {
        reply_id: randomUUID(),
        conversation_id: event.conversation_id,
        source_event_id: event.event_id,
        action_id: actionId,
        idempotency_key: `${event.dedupe_key}:acknowledgment`,
        kind: "acknowledgment",
        faq: null,
        actor: "system",
        state: "pending",
        provider_message_id: null,
        history: [{ state: "pending", source: "core", at: opts.receivedAt }],
        created_at: opts.receivedAt,
      }
    : undefined;

  return {
    event,
    decision: {
      action_id: actionId,
      event_id: event.event_id,
      conversation_id: event.conversation_id,
      source: "rules",
      kind: "create_case",
      ...(opts.withAck
        ? { text: "[SYNTHETIC] Thanks for flagging this payroll issue. A payroll specialist will review it and follow up here." }
        : {}),
      case: { sup_id: supId, queue, severity, summary: "Fictional case summary" },
      validation: { result: "accepted", reasons: [] },
      created_at: opts.receivedAt,
    },
    caseRecord,
    acknowledgment,
  };
}

const payrollStaff: CaseActorScope = {
  environment: "local",
  inbox_id: localInbox.inbox_id,
  actor: "staff-joost",
  allowedQueues: ["payroll", "operations", "intake"],
};

const intakeOnlyStaff: CaseActorScope = {
  environment: "local",
  inbox_id: localInbox.inbox_id,
  actor: "staff-elvijs",
  allowedQueues: ["intake"],
};

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new LifecyclePostgres()
    .withDatabase("worker_desk_s2")
    .withUsername("s2_fixture")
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
      console.log("Disposable S2 lifecycle PostgreSQL container removed.");
    }
  }
});

test("S2 A2: atomic case + acknowledgment commits both effects, tracks last_inbound_at, and replays exact original IDs without advancing timestamp", async () => {
  assert.ok(db && reader);
  await resetSchema();

  const t1 = "2026-12-10T09:00:00.000Z";
  const first = buildIntake({ messageId: "wamid.SYNTH-S2-ACK-1", receivedAt: t1, withAck: true });
  const r1 = await persistStage1CaseIntake(db, first);

  assert.equal(r1.status, "committed");
  assert.equal(r1.converged, false);
  assert.equal(r1.effects.length, 2);
  assert.deepEqual(r1.effects, [
    { kind: "case", id: first.caseRecord.case_id },
    { kind: "reply", id: first.acknowledgment!.reply_id },
  ]);

  const [conv1] = await reader
    .selectFrom("persistence_conversations")
    .selectAll()
    .where("conversation_id", "=", first.event.conversation_id)
    .execute();
  assert.ok(conv1?.last_inbound_at);
  assert.equal(new Date(conv1.last_inbound_at).toISOString(), t1);

  // Replay identical dedupe_key with later received_at and fresh IDs -> exact original IDs, timestamp unchanged.
  const replayInput = buildIntake({
    messageId: "wamid.SYNTH-S2-ACK-1",
    receivedAt: "2026-12-10T10:30:00.000Z",
    withAck: true,
  });
  const r2 = await persistStage1CaseIntake(db, replayInput);
  assert.deepEqual(r2, { ...r1, status: "replay" });

  const [convAfterReplay] = await reader
    .selectFrom("persistence_conversations")
    .selectAll()
    .where("conversation_id", "=", first.event.conversation_id)
    .execute();
  assert.equal(new Date(convAfterReplay!.last_inbound_at!).toISOString(), t1, "Replay must not advance last_inbound_at");

  const effectRows = await reader.selectFrom("persistence_effects").selectAll().execute();
  assert.equal(effectRows.length, 2);
});

test("S2 A2a: concurrent distinct events for same (conversation_id, sup_id) converge into 1 open case with zero duplicate acknowledgments", async () => {
  assert.ok(db && reader && dbConfig);
  await resetSchema();

  const poolA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const e1 = buildIntake({
      messageId: "wamid.SYNTH-S2-CONV-1",
      receivedAt: "2026-12-10T09:10:00.000Z",
      withAck: true,
    });
    const e2 = buildIntake({
      messageId: "wamid.SYNTH-S2-CONV-2",
      receivedAt: "2026-12-10T09:12:00.000Z",
      withAck: true,
    });

    const [res1, res2] = await Promise.all([
      persistStage1CaseIntake(poolA, e1),
      persistStage1CaseIntake(poolB, e2),
    ]);

    assert.equal(res1.status, "committed");
    assert.equal(res2.status, "committed");
    assert.equal(res1.effect.id, res2.effect.id, "Both concurrent events must map to the single open case");
    assert.equal(Number(res1.converged) + Number(res2.converged), 1, "Exactly one creates and one converges");

    const cases = await reader.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(cases.length, 1);
    const caseEnv = cases[0]!.envelope as unknown as CaseEnvelopeRecord;
    assert.equal(caseEnv.source_event_ids.length, 2);
    assert.ok(caseEnv.source_event_ids.includes(e1.event.event_id));
    assert.ok(caseEnv.source_event_ids.includes(e2.event.event_id));

    const links = await reader.selectFrom("persistence_case_events").selectAll().execute();
    assert.equal(links.length, 2);

    const replies = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    assert.equal(replies.length, 1, "Zero duplicate acknowledgments on convergence");

    // Valid newer inbound event advanced last_inbound_at to 09:12:00.
    const [conv] = await reader
      .selectFrom("persistence_conversations")
      .selectAll()
      .where("conversation_id", "=", e1.event.conversation_id)
      .execute();
    assert.equal(new Date(conv!.last_inbound_at!).toISOString(), "2026-12-10T09:12:00.000Z");

    // Replaying both events returns each event's exact original IDs.
    const replay1 = await persistStage1CaseIntake(poolA, buildIntake({ messageId: "wamid.SYNTH-S2-CONV-1", receivedAt: "2026-12-10T09:10:00.000Z", withAck: true }));
    const replay2 = await persistStage1CaseIntake(poolB, buildIntake({ messageId: "wamid.SYNTH-S2-CONV-2", receivedAt: "2026-12-10T09:12:00.000Z", withAck: true }));
    assert.deepEqual(replay1, { ...res1, status: "replay" });
    assert.deepEqual(replay2, { ...res2, status: "replay" });
  } finally {
    await Promise.all([poolA.destroy(), poolB.destroy()]);
  }
});

test("S2 lifecycle: claim -> wait -> resume -> resolve (confirmed outcome) -> reopen preserves immutable history & audit across restart", async () => {
  assert.ok(db && dbConfig);
  await resetSchema();

  const intake = buildIntake({ messageId: "wamid.SYNTH-S2-LIFE-1", receivedAt: "2026-12-10T09:00:00.000Z", withAck: true });
  const created = await persistStage1CaseIntake(db, intake);
  const caseId = created.effect.id;

  const claimed = await transitionCase(db, {
    kind: "claim",
    case_id: caseId,
    expected_version: 0,
    scope: payrollStaff,
    at: "2026-12-10T09:05:00.000Z",
  });
  assert.equal(claimed.state, "claimed");
  assert.equal(claimed.version, 1);
  assert.equal(claimed.assignee, "staff-joost");

  const waiting = await transitionCase(db, {
    kind: "wait",
    case_id: caseId,
    expected_version: 1,
    next_update_due: "2026-12-10T11:00:00.000Z",
    scope: payrollStaff,
    at: "2026-12-10T09:10:00.000Z",
  });
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.version, 2);
  assert.equal(waiting.next_update_due, "2026-12-10T11:00:00.000Z");

  const resumed = await transitionCase(db, {
    kind: "resume",
    case_id: caseId,
    expected_version: 2,
    scope: payrollStaff,
    at: "2026-12-10T09:20:00.000Z",
  });
  assert.equal(resumed.state, "claimed");
  assert.equal(resumed.version, 3);

  const resolved = await transitionCase(db, {
    kind: "resolve",
    case_id: caseId,
    expected_version: 3,
    outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T09:30:00.000Z" },
    scope: payrollStaff,
    at: "2026-12-10T09:30:00.000Z",
  });
  assert.equal(resolved.state, "resolved");
  assert.equal(resolved.version, 4);
  assert.equal(resolved.outcome?.code, "action_completed");

  const reopened = await transitionCase(db, {
    kind: "reopen",
    case_id: caseId,
    expected_version: 4,
    reason: "Worker reported remaining hours still missing",
    scope: payrollStaff,
    at: "2026-12-10T09:45:00.000Z",
  });
  assert.equal(reopened.state, "open");
  assert.equal(reopened.version, 5);
  assert.equal(reopened.assignee, null);
  assert.equal(reopened.reopen_count, 1);

  // Verify history and audit log survive a fresh DB pool (restart).
  const restarted = openPersistenceDatabase(dbConfig);
  try {
    const [row] = await restarted.selectFrom("persistence_cases").selectAll().where("case_id", "=", caseId).execute();
    assert.ok(row);
    const env = row.envelope as unknown as CaseEnvelopeRecord;
    assert.deepEqual(
      env.history.map((h) => `${h.from}->${h.to}`),
      ["none->open", "open->claimed", "claimed->waiting", "waiting->claimed", "claimed->resolved", "resolved->open"],
    );
    const audits = await restarted
      .selectFrom("persistence_audit_log")
      .selectAll()
      .where("entity_id", "=", caseId)
      .orderBy("revision", "asc")
      .execute();
    assert.deepEqual(
      audits.map((a) => `${a.action}@v${String(a.revision)}`),
      ["case_claim@v1", "case_wait@v2", "case_resume@v3", "case_resolve@v4", "case_reopen@v5"],
    );
  } finally {
    await restarted.destroy();
  }
});

test("S2 negative + concurrency + cross-scope: version conflicts, invalid outcomes, unauthorized queues, and cross-scope transitions fail closed", async () => {
  assert.ok(db && dbConfig);
  await resetSchema();

  const intake = buildIntake({ messageId: "wamid.SYNTH-S2-NEG-1", receivedAt: "2026-12-10T09:00:00.000Z" });
  const created = await persistStage1CaseIntake(db, intake);
  const caseId = created.effect.id;

  // Unauthorized queue (intake-only operator cannot touch restricted payroll case) -> forbidden
  await assert.rejects(
    transitionCase(db, { kind: "claim", case_id: caseId, expected_version: 0, scope: intakeOnlyStaff, at: "2026-12-10T09:01:00.000Z" }),
    (err: unknown) => err instanceof CaseLifecycleError && err.reason === "forbidden",
  );

  // Cross-inbox / cross-environment scope -> not_found
  await assert.rejects(
    transitionCase(db, {
      kind: "claim",
      case_id: caseId,
      expected_version: 0,
      scope: { ...payrollStaff, inbox_id: secondInbox.inbox_id },
      at: "2026-12-10T09:01:00.000Z",
    }),
    (err: unknown) => err instanceof CaseLifecycleError && err.reason === "not_found",
  );

  // Two concurrent claims at expected_version 0 -> exactly 1 succeeds, 1 gets conflict
  const poolA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const settled = await Promise.allSettled([
      transitionCase(poolA, { kind: "claim", case_id: caseId, expected_version: 0, scope: payrollStaff, at: "2026-12-10T09:02:00.000Z" }),
      transitionCase(poolB, {
        kind: "claim",
        case_id: caseId,
        expected_version: 0,
        scope: { ...payrollStaff, actor: "staff-dorine" },
        at: "2026-12-10T09:02:00.000Z",
      }),
    ]);
    const wins = settled.filter((s) => s.status === "fulfilled");
    const fails = settled.filter((s) => s.status === "rejected");
    assert.equal(wins.length, 1);
    assert.equal(fails.length, 1);
    assert.ok(fails[0]!.reason instanceof CaseLifecycleError && fails[0]!.reason.reason === "conflict");
  } finally {
    await Promise.all([poolA.destroy(), poolB.destroy()]);
  }

  // System actor cannot resolve; non-assignee cannot resolve; empty reopen reason rejected.
  const [cur] = await db.selectFrom("persistence_cases").selectAll().where("case_id", "=", caseId).execute();
  const winner = cur!.assignee!;
  await assert.rejects(
    transitionCase(db, {
      kind: "resolve",
      case_id: caseId,
      expected_version: 1,
      outcome: { code: "answered", confirmed_by: "system", confirmed_at: "2026-12-10T09:05:00.000Z" },
      scope: { ...payrollStaff, actor: "system" },
      at: "2026-12-10T09:05:00.000Z",
    }),
    (err: unknown) => err instanceof CaseLifecycleError && err.reason === "invalid_input",
  );
  await assert.rejects(
    transitionCase(db, {
      kind: "wait",
      case_id: caseId,
      expected_version: 1,
      next_update_due: "not-a-date",
      scope: { ...payrollStaff, actor: winner },
      at: "2026-12-10T09:05:00.000Z",
    }),
    (err: unknown) => err instanceof CaseLifecycleError && err.reason === "invalid_input",
  );
  await transitionCase(db, {
    kind: "resolve",
    case_id: caseId,
    expected_version: 1,
    outcome: { code: "answered", confirmed_by: winner, confirmed_at: "2026-12-10T09:06:00.000Z" },
    scope: { ...payrollStaff, actor: winner },
    at: "2026-12-10T09:06:00.000Z",
  });
  await assert.rejects(
    transitionCase(db, {
      kind: "reopen",
      case_id: caseId,
      expected_version: 2,
      reason: "   ",
      scope: { ...payrollStaff, actor: winner },
      at: "2026-12-10T09:07:00.000Z",
    }),
    (err: unknown) => err instanceof CaseLifecycleError && err.reason === "invalid_input",
  );
});

test("S2 A9 + S1 rollback compatibility: SUP-04 missed pickup preserves deadline & closes with confirmed outcome, and 0002.down safely preserves pre-existing SUP-04", async () => {
  assert.ok(db && reader);
  // 1. Demonstrate pre-existing 0001 SUP-04 with next_update_due backfilled into 0002 -> 0002.down refuses rollback & preserves record.
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await db.insertInto("persistence_inboxes").values([localInbox]).execute();

  const sup04Slice1 = fixture("case", { messageId: "wamid.SYNTH-SUP04-PRE" });
  if (sup04Slice1.effect.kind === "case") {
    sup04Slice1.decision.case = { sup_id: "SUP-04", queue: "operations", severity: "time_sensitive", summary: "Fictional missed pickup" };
    sup04Slice1.effect.value.sup_id = "SUP-04";
    sup04Slice1.effect.value.queue = "operations";
    sup04Slice1.effect.value.severity = "time_sensitive";
    sup04Slice1.effect.value.visibility = "queue";
    sup04Slice1.effect.value.next_update_due = "2026-12-10T09:15:00.000Z";
  }
  await persistInbound(db, sup04Slice1);
  await migrateStage1Lifecycle(db, "up");

  // 0002.down conservatively refuses rollback because next_update_due IS NOT NULL -> record safely preserved.
  await assert.rejects(migrateStage1Lifecycle(db, "down"), /progressed case lifecycle state exists/);
  const [preserved] = await reader.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(preserved);
  assert.equal(preserved.sup_id, "SUP-04");
  assert.equal(new Date(preserved.next_update_due!).toISOString(), "2026-12-10T09:15:00.000Z");

  // 2. Claim and close the SUP-04 missed-pickup case with confirmed human outcome (A9).
  await transitionCase(db, {
    kind: "claim",
    case_id: preserved.case_id,
    expected_version: 0,
    scope: payrollStaff,
    at: "2026-12-10T09:05:00.000Z",
  });
  const closed = await transitionCase(db, {
    kind: "resolve",
    case_id: preserved.case_id,
    expected_version: 1,
    outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T09:12:00.000Z" },
    scope: payrollStaff,
    at: "2026-12-10T09:12:00.000Z",
  });
  assert.equal(closed.state, "resolved");
  assert.equal(closed.outcome?.code, "action_completed");
});

test("S2 recovery: pre-commit fault after acknowledgment rolls back completely, and retry commits 1 case + 1 ack", async () => {
  assert.ok(db && reader);
  await resetSchema();

  const intake = buildIntake({
    messageId: "wamid.SYNTH-S2-FAULT-1",
    receivedAt: "2026-12-10T09:00:00.000Z",
    withAck: true,
  });

  await assert.rejects(
    persistStage1CaseIntake(db, intake, (stage) => {
      if (stage === "after_ack") throw new Error("Injected pre-commit fault");
    }),
    PersistenceRejected,
  );

  assert.equal((await reader.selectFrom("persistence_cases").selectAll().execute()).length, 0);
  assert.equal((await reader.selectFrom("persistence_case_events").selectAll().execute()).length, 0);
  assert.equal((await reader.selectFrom("persistence_effects").selectAll().execute()).length, 0);

  const retry = await persistStage1CaseIntake(db, intake);
  assert.equal(retry.status, "committed");
  assert.equal(retry.effects.length, 2);
  assert.equal((await reader.selectFrom("persistence_cases").selectAll().execute()).length, 1);
  assert.equal((await reader.selectFrom("persistence_effects").selectAll().execute()).length, 2);
});
