// FAQ improvement queue (migration 0009) against a real disposable PostgreSQL 18.7. Fictional data only.
//   (a) up / down / reapply: down removes only the new table; existing tables are untouched
//   (b) one entry per inbound event: a replay returns the first entry and adds no row
//   (c) identifier-shaped questions are refused, by the store and by the database never receiving them
//   (d) erasing a case erases its improvement entries (ON DELETE CASCADE)
//   (e) a planner draft (turn-plan.ts) round-trips: question verbatim, language, date, near-miss card, reason
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import type { ImprovementDraft } from "../ai/turn-plan.ts";
import {
  migrateFaqImprovementQueue,
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import { ImprovementQueueRejected, listImprovements, recordImprovement } from "./improvement-queue.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class ImprovementQueuePostgres extends PostgreSqlContainer {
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

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new ImprovementQueuePostgres()
    .withDatabase("worker_desk_improvement_queue")
    .withUsername("iq_test")
    .withPassword(randomBytes(24).toString("hex"));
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
    max: 4,
  });
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable improvement-queue PostgreSQL container removed.");
    }
  }
});

async function tables(): Promise<string[]> {
  assert.ok(db);
  const rows = await sql<{ table_name: string }>`
    SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`.execute(db);
  return rows.rows.map((r) => r.table_name);
}

async function seedCase(caseId: string): Promise<void> {
  assert.ok(db);
  const now = "2026-12-16T10:00:00Z";
  await sql`INSERT INTO persistence_inboxes VALUES ('staging', 'inbox-synthetic', '100000001', 'acct-synthetic') ON CONFLICT DO NOTHING`.execute(db);
  await sql`INSERT INTO persistence_conversations (conversation_id, environment, inbox_id, worker_ref)
    VALUES ('conv-synthetic-1', 'staging', 'inbox-synthetic', 'worker-synthetic-1') ON CONFLICT DO NOTHING`.execute(db);
  await sql`INSERT INTO persistence_cases (case_id, conversation_id, environment, inbox_id, worker_ref, sup_id, queue, visibility,
      severity, state, envelope, created_at, updated_at)
    VALUES (${caseId}, 'conv-synthetic-1', 'staging', 'inbox-synthetic', 'worker-synthetic-1', 'SUP-06', 'operations', 'queue',
      'routine', 'open', '{"outcome": null}'::jsonb, ${now}::timestamptz, ${now}::timestamptz)`.execute(db);
}

const draft = (over: Partial<ImprovementDraft> = {}): ImprovementDraft => ({
  question: "Can I bring my dog to the fictional warehouse on Sunday?",
  language: "en",
  near_miss_card_id: null,
  reason: "no_card_match",
  ...over,
});

test("(a) migration 0009 up / down / reapply touches only faq_improvement_queue", async () => {
  assert.ok(db);
  const before = await tables();
  assert.ok(!before.includes("faq_improvement_queue"));
  await migrateFaqImprovementQueue(db, "up");
  assert.deepEqual(await tables(), [...before, "faq_improvement_queue"].sort());
  await migrateFaqImprovementQueue(db, "down");
  assert.deepEqual(await tables(), before);
  await migrateFaqImprovementQueue(db, "up");
  await migrateFaqImprovementQueue(db, "up"); // idempotent
  assert.ok((await tables()).includes("faq_improvement_queue"));
});

test("(b)+(e) one entry per event; replay adds nothing; question, language, date, near-miss card, reason round-trip", async () => {
  assert.ok(db);
  const event = randomUUID();
  const lv = draft({ question: "Kur es varu atrast savu algas lapiņu?", language: "lv", near_miss_card_id: "FAQ-PAYSLIP-LOCATION", reason: "draft_language" });
  const first = await recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: event, case_id: null, draft: lv });
  const replay = await recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: event, case_id: null, draft: lv });
  assert.equal(first.status, "recorded");
  assert.deepEqual(replay, { status: "replay", entry_id: first.entry_id });

  const listed = (await listImprovements(db, "staging")).filter((e) => e.source_event_id === event);
  assert.equal(listed.length, 1);
  const [entry] = listed;
  assert.equal(entry!.question, "Kur es varu atrast savu algas lapiņu?");
  assert.equal(entry!.language, "lv");
  assert.equal(entry!.near_miss_card_id, "FAQ-PAYSLIP-LOCATION");
  assert.equal(entry!.reason, "draft_language");
  assert.ok(Number.isFinite(Date.parse(entry!.created_at)));
  assert.deepEqual(await listImprovements(db, "local"), []);
});

test("(c) identifier-shaped or malformed entries are refused and nothing is written", async () => {
  assert.ok(db);
  const count = async () => Number((await sql<{ n: string }>`SELECT count(*)::text AS n FROM faq_improvement_queue`.execute(db!)).rows[0]!.n);
  const start = await count();
  const bad: ImprovementDraft[] = [
    draft({ question: "my number is 123456789 where is my payslip" }),
    draft({ question: "NL91 ABNA 0417 1643 00 pay me there" }),
    draft({ question: "   " }),
    draft({ near_miss_card_id: "not-a-card" }),
    draft({ language: "english" as "en" }),
    draft({ reason: "resolved" as "conflict" }),
  ];
  for (const d of bad) {
    await assert.rejects(
      recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: randomUUID(), case_id: null, draft: d }),
      ImprovementQueueRejected,
      d.question,
    );
  }
  // The database enforces the same reason list even if the store is bypassed.
  await assert.rejects(sql`INSERT INTO faq_improvement_queue (entry_id, environment, conversation_id, source_event_id, question, language, reason)
    VALUES (${randomUUID()}::uuid, 'staging', 'c', 'e', 'q', 'en', 'answered')`.execute(db));
  assert.equal(await count(), start);
});

test("(d) erasing a case erases its improvement entries", async () => {
  assert.ok(db);
  const caseId = `case-synthetic-${randomUUID()}`;
  await seedCase(caseId);
  const event = randomUUID();
  await recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: event, case_id: caseId, draft: draft() });
  assert.equal((await listImprovements(db, "staging")).filter((e) => e.case_id === caseId).length, 1);
  await sql`DELETE FROM persistence_cases WHERE case_id = ${caseId}`.execute(db);
  assert.equal((await listImprovements(db, "staging")).filter((e) => e.source_event_id === event).length, 0);
});
