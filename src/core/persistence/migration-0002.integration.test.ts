import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import { migrateSlice1, migrateStage1Lifecycle, openPersistenceDatabase } from "./database.ts";
import { persistInbound } from "./persist.ts";
import { effectId, fixture, localInbox, secondInbox, stagingInbox } from "./slice-1-fixtures.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const dataPath = "/var/lib/postgresql";

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class Migration0002Postgres extends PostgreSqlContainer {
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

async function resetToSlice1() {
  assert.ok(db);
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await db.insertInto("persistence_inboxes").values(localInbox).execute();
}

async function tableExists(name: string): Promise<boolean> {
  assert.ok(db);
  const res = await sql<{ exists: boolean }>`
    SELECT to_regclass(${`public.${name}`}) IS NOT NULL AS exists
  `.execute(db);
  return res.rows[0]?.exists === true;
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new Migration0002Postgres()
    .withDatabase("worker_desk_m0002")
    .withUsername("m0002_fixture")
    .withPassword(randomBytes(32).toString("hex"));

  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }

  db = openPersistenceDatabase({
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable migration-0002 PostgreSQL container removed.");
    }
  }
});

test("Migration 0002 applies, backfills existing 0001 cases, rolls down cleanly, and reapplies", async () => {
  assert.ok(db);
  await resetToSlice1();

  const existingCase = fixture("case", { messageId: "wamid.SYNTH-M2-BACKFILL-1" });
  const receipt = await persistInbound(db, existingCase);
  assert.equal(receipt.status, "committed");

  await migrateStage1Lifecycle(db, "up");
  assert.equal(await tableExists("persistence_cases"), true);
  assert.equal(await tableExists("persistence_case_events"), true);
  assert.equal(await tableExists("persistence_controls"), true);
  assert.equal(await tableExists("persistence_audit_log"), true);

  const [backfilledCase] = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(backfilledCase);
  assert.equal(backfilledCase.case_id, effectId(existingCase));
  assert.equal(backfilledCase.conversation_id, existingCase.event.conversation_id);
  assert.equal(backfilledCase.sup_id, "SUP-02");
  assert.equal(backfilledCase.state, "open");
  assert.equal(backfilledCase.version, 0);

  const [backfilledLink] = await db.selectFrom("persistence_case_events").selectAll().execute();
  assert.ok(backfilledLink);
  assert.equal(backfilledLink.event_id, existingCase.event.event_id);
  assert.equal(backfilledLink.case_id, effectId(existingCase));

  // Roll down cleanly when only unmodified 0001-equivalent rows exist, then reapply.
  await migrateStage1Lifecycle(db, "down");
  assert.equal(await tableExists("persistence_cases"), false);
  assert.equal(await tableExists("persistence_case_events"), false);
  assert.equal(await tableExists("persistence_controls"), false);
  assert.equal(await tableExists("persistence_audit_log"), false);

  await migrateStage1Lifecycle(db, "up");
  assert.equal(await tableExists("persistence_cases"), true);
  const reapplied = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.equal(reapplied.length, 1);
});

test("Migration 0002 up fails closed without partial DDL when duplicate open (conversation_id, sup_id) cases exist", async () => {
  assert.ok(db);
  await resetToSlice1();

  const first = fixture("case", { messageId: "wamid.SYNTH-M2-DUP-1" });
  const second = fixture("case", { messageId: "wamid.SYNTH-M2-DUP-2" });
  assert.equal(first.event.conversation_id, second.event.conversation_id);
  await persistInbound(db, first);
  await persistInbound(db, second);

  await assert.rejects(
    migrateStage1Lifecycle(db, "up"),
    /open duplicate \(conversation_id, sup_id\)/,
  );
  // Zero partial DDL changes after aborted transaction.
  assert.equal(await tableExists("persistence_cases"), false);
  assert.equal(await tableExists("persistence_case_events"), false);
  assert.equal(await tableExists("persistence_controls"), false);
});

test("Migration 0002 down fails closed on all 7 non-reconstructible state guards with zero partial destruction", async () => {
  assert.ok(db);
  const nowIso = "2026-12-10T12:00:00Z";

  const guards: Array<{ name: string; pattern: RegExp; mutate: () => Promise<void> }> = [
    {
      name: "multi-effect event",
      pattern: /multi-effect events exist/,
      mutate: async () => {
        const c = fixture("case", { messageId: "wamid.SYNTH-M2-G1" });
        await persistInbound(db!, c);
        await db!.insertInto("persistence_effects").values({
          event_id: c.event.event_id,
          action_id: c.decision.action_id,
          kind: "reply",
          effect_id: randomUUID(),
          idempotency_key: `${c.event.dedupe_key}:acknowledgment`,
          envelope: JSON.stringify({ state: "pending", kind: "acknowledgment" }),
        }).execute();
      },
    },
    {
      name: "converged multi-event case",
      pattern: /converged multi-event cases exist/,
      mutate: async () => {
        const c1 = fixture("case", { messageId: "wamid.SYNTH-M2-G2A" });
        const r2 = fixture("reply", { messageId: "wamid.SYNTH-M2-G2B" });
        await persistInbound(db!, c1);
        await persistInbound(db!, r2);
        const caseId = effectId(c1);
        await db!.insertInto("persistence_cases").values({
          case_id: caseId,
          conversation_id: c1.event.conversation_id,
          environment: c1.event.environment,
          inbox_id: c1.event.inbox_id,
          worker_ref: c1.event.worker_ref,
          sup_id: "SUP-02",
          queue: "payroll",
          visibility: "restricted",
          severity: "routine",
          state: "open",
          assignee: null,
          next_update_due: null,
          envelope: JSON.stringify(c1.effect.value),
          created_at: nowIso,
          updated_at: nowIso,
        }).execute();
        await db!.insertInto("persistence_case_events").values([
          {
            event_id: c1.event.event_id,
            case_id: caseId,
            conversation_id: c1.event.conversation_id,
            environment: c1.event.environment,
            inbox_id: c1.event.inbox_id,
            worker_ref: c1.event.worker_ref,
            action_id: c1.decision.action_id,
            created_at: nowIso,
          },
          {
            event_id: r2.event.event_id,
            case_id: caseId,
            conversation_id: r2.event.conversation_id,
            environment: r2.event.environment,
            inbox_id: r2.event.inbox_id,
            worker_ref: r2.event.worker_ref,
            action_id: r2.decision.action_id,
            created_at: nowIso,
          },
        ]).execute();
      },
    },
    {
      name: "progressed case lifecycle",
      pattern: /progressed case lifecycle state exists/,
      mutate: async () => {
        const c = fixture("case", { messageId: "wamid.SYNTH-M2-G3" });
        await persistInbound(db!, c);
        await db!.insertInto("persistence_cases").values({
          case_id: effectId(c),
          conversation_id: c.event.conversation_id,
          environment: c.event.environment,
          inbox_id: c.event.inbox_id,
          worker_ref: c.event.worker_ref,
          sup_id: "SUP-02",
          queue: "payroll",
          visibility: "restricted",
          severity: "routine",
          state: "claimed",
          assignee: "staff-joost",
          version: 1,
          next_update_due: null,
          envelope: JSON.stringify(c.effect.value),
          created_at: nowIso,
          updated_at: nowIso,
        }).execute();
      },
    },
    {
      name: "non-default conversation automation state",
      pattern: /non-default conversation automation state exists/,
      mutate: async () => {
        const c = fixture("case", { messageId: "wamid.SYNTH-M2-G4" });
        await persistInbound(db!, c);
        await db!
          .updateTable("persistence_conversations")
          .set({ automation_state: "human", automation_version: 1 })
          .where("conversation_id", "=", c.event.conversation_id)
          .execute();
      },
    },
    {
      name: "first-contact or last-inbound timestamp",
      pattern: /first-contact or last-inbound timestamps exist/,
      mutate: async () => {
        const c = fixture("case", { messageId: "wamid.SYNTH-M2-G5" });
        await persistInbound(db!, c);
        await db!
          .updateTable("persistence_conversations")
          .set({ last_inbound_at: nowIso })
          .where("conversation_id", "=", c.event.conversation_id)
          .execute();
      },
    },
    {
      name: "control settings",
      pattern: /control settings exist/,
      mutate: async () => {
        await db!.insertInto("persistence_controls").values({
          environment: "local",
          automation_enabled: false,
          version: 1,
          updated_by: "staff-admin",
          updated_at: nowIso,
        }).execute();
      },
    },
    {
      name: "audit log records",
      pattern: /audit records exist/,
      mutate: async () => {
        await db!.insertInto("persistence_audit_log").values({
          audit_id: randomUUID(),
          environment: "local",
          entity_kind: "control",
          entity_id: "local",
          action: "kill_switch_off",
          actor: "staff-admin",
          revision: 1,
          at: nowIso,
        }).execute();
      },
    },
  ];

  for (const guard of guards) {
    await resetToSlice1();
    await migrateStage1Lifecycle(db, "up");
    await guard.mutate();
    await assert.rejects(migrateStage1Lifecycle(db, "down"), guard.pattern, guard.name);
    // Verify zero partial destruction: all 0002 tables remain intact.
    assert.equal(await tableExists("persistence_cases"), true, `${guard.name}: persistence_cases preserved`);
    assert.equal(await tableExists("persistence_case_events"), true, `${guard.name}: persistence_case_events preserved`);
    assert.equal(await tableExists("persistence_controls"), true, `${guard.name}: persistence_controls preserved`);
    assert.equal(await tableExists("persistence_audit_log"), true, `${guard.name}: persistence_audit_log preserved`);
  }
});

test("Migration 0002 rejects persistence_case_events crossing worker, conversation, inbox, or environment boundaries", async () => {
  assert.ok(db);
  await resetToSlice1();
  await db.insertInto("persistence_inboxes").values([secondInbox, stagingInbox]).execute();

  const baseCase = fixture("case", { messageId: "wamid.SYNTH-M2-SCOPE-BASE" });
  const otherWorker = fixture("reply", { secondWorker: true, messageId: "wamid.SYNTH-M2-SCOPE-WORKER" });
  const otherInbox = fixture("reply", { inbox: secondInbox, messageId: "wamid.SYNTH-M2-SCOPE-INBOX" });
  const otherEnv = fixture("case", { inbox: stagingInbox, messageId: "wamid.SYNTH-M2-SCOPE-ENV" });

  await persistInbound(db, baseCase);
  await persistInbound(db, otherWorker);
  await persistInbound(db, otherInbox);

  await migrateStage1Lifecycle(db, "up");
  // Persist cross-environment event after 0002 up so its event_id is not already in persistence_case_events.
  await persistInbound(db, otherEnv);

  const baseCaseId = effectId(baseCase);
  const nowIso = "2026-12-10T12:00:00Z";
  const crossScopeAttempts = [
    { label: "cross-worker & cross-conversation", ev: otherWorker },
    { label: "cross-inbox", ev: otherInbox },
    { label: "cross-environment", ev: otherEnv },
  ] as const;

  for (const attempt of crossScopeAttempts) {
    // Using the event's own scope violates the case FK; using the case's scope violates the event FK.
    for (const scope of [attempt.ev.event, baseCase.event]) {
      await assert.rejects(
        db.insertInto("persistence_case_events").values({
          event_id: attempt.ev.event.event_id,
          case_id: baseCaseId,
          conversation_id: scope.conversation_id,
          environment: scope.environment,
          inbox_id: scope.inbox_id,
          worker_ref: scope.worker_ref,
          action_id: attempt.ev.decision.action_id,
          created_at: nowIso,
        }).execute(),
        (err: unknown) => {
          const code = typeof err === "object" && err !== null && "code" in err ? (err as { code?: string }).code : undefined;
          assert.equal(code, "23503", `${attempt.label} must fail with PostgreSQL FK violation 23503`);
          return true;
        },
      );
    }
  }

  // Only the original backfilled baseCase link exists; zero cross-scope links were inserted.
  const rows = await db.selectFrom("persistence_case_events").selectAll().execute();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.event_id, baseCase.event.event_id);
});
