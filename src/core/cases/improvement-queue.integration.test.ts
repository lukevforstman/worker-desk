// FAQ improvement queue (migration 0009) against a real disposable PostgreSQL 18.7. Fictional data only.
//   (a) up / down / reapply: down removes only the new table; existing tables are untouched
//   (b) one entry per inbound event: a replay returns the first entry and adds no row
//   (c) identifier-shaped questions are refused, by the store and by the database never receiving them
//   (d) erasing a case erases its improvement entries (ON DELETE CASCADE)
//   (e) an improvement draft round-trips: question verbatim, language, date, near-miss card, reason
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  migrateFaqImprovementQueue,
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import { ImprovementQueueRejected, listImprovements, recordImprovement, type ImprovementDraft } from "./improvement-queue.ts";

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
  // One open case per conversation + SUP (idx_cases_open_convergence), so each case gets its own conversation.
  const conversationId = `conv-${caseId}`;
  await sql`INSERT INTO persistence_conversations (conversation_id, environment, inbox_id, worker_ref)
    VALUES (${conversationId}, 'staging', 'inbox-synthetic', 'worker-synthetic-1')`.execute(db);
  await sql`INSERT INTO persistence_cases (case_id, conversation_id, environment, inbox_id, worker_ref, sup_id, queue, visibility,
      severity, state, envelope, created_at, updated_at)
    VALUES (${caseId}, ${conversationId}, 'staging', 'inbox-synthetic', 'worker-synthetic-1', 'SUP-06', 'operations', 'queue',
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

async function count(): Promise<number> {
  assert.ok(db);
  return Number((await sql<{ n: string }>`SELECT count(*)::text AS n FROM faq_improvement_queue`.execute(db)).rows[0]!.n);
}

async function newCase(): Promise<string> {
  const caseId = `case-synthetic-${randomUUID()}`;
  await seedCase(caseId);
  return caseId;
}

test("(b)+(e) one entry per event; replay adds nothing; question, language, date, near-miss card, reason round-trip", async () => {
  assert.ok(db);
  const event = randomUUID();
  const caseId = await newCase();
  const lv = draft({ question: "Kur es varu atrast savu algas lapiņu?", language: "lv", near_miss_card_id: "FAQ-PAYSLIP-LOCATION", reason: "draft_language" });
  const first = await recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: event, case_id: caseId, draft: lv });
  const replay = await recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: event, case_id: caseId, draft: lv });
  assert.equal(first.status, "recorded");
  assert.deepEqual(replay, { status: "replay", entry_id: first.entry_id });

  const listed = (await listImprovements(db, "staging")).filter((e) => e.source_event_id === event);
  assert.equal(listed.length, 1);
  const [entry] = listed;
  assert.equal(entry!.question, "Kur es varu atrast savu algas lapiņu?");
  assert.equal(entry!.language, "lv");
  assert.equal(entry!.near_miss_card_id, "FAQ-PAYSLIP-LOCATION");
  assert.equal(entry!.reason, "draft_language");
  assert.equal(entry!.case_id, caseId);
  assert.ok(Number.isFinite(Date.parse(entry!.created_at)));
  assert.deepEqual(await listImprovements(db, "local"), []);
});

test("(c) malformed entries are refused and nothing is written", async () => {
  assert.ok(db);
  const caseId = await newCase();
  const start = await count();
  const bad: ImprovementDraft[] = [
    draft({ question: "my number is 123456789 where is my payslip" }),
    draft({ question: "NL91 ABNA 0417 1643 00 pay me there" }),
    draft({ question: "   " }),
    draft({ near_miss_card_id: "not-a-card" }),
    draft({ language: "english" }),
    draft({ reason: "resolved" as "conflict" }),
  ];
  for (const d of bad) {
    await assert.rejects(
      recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: randomUUID(), case_id: caseId, draft: d }),
      ImprovementQueueRejected,
      d.question,
    );
  }
  // The database enforces the same reason list even if the store is bypassed.
  await assert.rejects(sql`INSERT INTO faq_improvement_queue (entry_id, environment, conversation_id, source_event_id, case_id, question, language, reason)
    VALUES (${randomUUID()}::uuid, 'staging', 'c', 'e', ${caseId}, 'q', 'en', 'answered')`.execute(db));
  assert.equal(await count(), start);
});

test("(d) erasing a case erases its improvement entries", async () => {
  assert.ok(db);
  const caseId = await newCase();
  const event = randomUUID();
  await recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: event, case_id: caseId, draft: draft() });
  assert.equal((await listImprovements(db, "staging")).filter((e) => e.case_id === caseId).length, 1);
  await sql`DELETE FROM persistence_cases WHERE case_id = ${caseId}`.execute(db);
  assert.equal((await listImprovements(db, "staging")).filter((e) => e.source_event_id === event).length, 0);
});

test("Blocker 5a: identifier-shaped values are refused BEFORE any write, in every field", async () => {
  assert.ok(db);
  const caseId = await newCase();
  const start = await count();
  const ok = { environment: "staging" as const, conversation_id: "conv-synthetic-1", case_id: caseId };
  // Shapes that got through the question check on db1fec9.
  const questions = [
    "my bsn is 1234 56 789, where is my payslip",
    "bsn 12-34-56-789",
    "my bsn is \u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669",
    "1 2 3 4 5 6 7 8 9 is my number",
    "pay me on NL91-ABNA-0417-1643-00",
    "pay me on nl91.abna.0417.1643.00",
    "passport AB 1234567",
    "id card XR1001R58 is expired",
    "call me on 06 1234 5678",
    "call me on +31 6 12345678",
  ];
  for (const question of questions) {
    await assert.rejects(
      recordImprovement(db, { ...ok, source_event_id: randomUUID(), draft: draft({ question }) }),
      ImprovementQueueRejected,
      question,
    );
  }
  // Every other field too.
  const fields: Array<[string, Parameters<typeof recordImprovement>[1]]> = [
    ["near_miss_card_id", { ...ok, source_event_id: randomUUID(), draft: draft({ near_miss_card_id: "FAQ-123456789" }) }],
    ["conversation_id", { ...ok, conversation_id: "conv-0612345678", source_event_id: randomUUID(), draft: draft() }],
    ["source_event_id", { ...ok, source_event_id: "event-123-456-789", draft: draft() }],
    ["case_id", { ...ok, case_id: "case-NL91ABNA0417164300", source_event_id: randomUUID(), draft: draft() }],
  ];
  for (const [field, entry] of fields) {
    await assert.rejects(recordImprovement(db, entry), ImprovementQueueRejected, field);
  }
  assert.equal(await count(), start);

  // Ordinary questions and system IDs still pass: dates, times, week numbers, hashed conversation IDs, UUIDs.
  const fine = await recordImprovement(db, {
    ...ok,
    conversation_id: "conv-0123456789abcdef0123456789abcdef",
    source_event_id: randomUUID(),
    draft: draft({ question: "Week 48: shift 14:00-22:00 on 15-12-2026, are 3 hours missing on card A4?" }),
  });
  assert.equal(fine.status, "recorded");
});

test("Blocker 5b: every entry is tied to a case (store and database)", async () => {
  assert.ok(db);
  const start = await count();
  for (const missing of [null, "", "   "]) {
    await assert.rejects(
      recordImprovement(db, {
        environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: randomUUID(),
        case_id: missing as unknown as string, draft: draft(),
      }),
      ImprovementQueueRejected,
      String(missing),
    );
  }
  await assert.rejects(sql`INSERT INTO faq_improvement_queue (entry_id, environment, conversation_id, source_event_id, case_id, question, language, reason)
    VALUES (${randomUUID()}::uuid, 'staging', 'c', ${randomUUID()}, NULL, 'q', 'en', 'no_card_match')`.execute(db));
  // The database also refuses a bare identifier-shaped question if the store is bypassed.
  await assert.rejects(sql`INSERT INTO faq_improvement_queue (entry_id, environment, conversation_id, source_event_id, case_id, question, language, reason)
    VALUES (${randomUUID()}::uuid, 'staging', 'c', ${randomUUID()}, ${await newCase()}, 'bsn 1234 56 789', 'en', 'no_card_match')`.execute(db));
  assert.equal(await count(), start);
});

// ---- Codex ENG-04 re-gate on #45 (head 1ad3fd0). Each probe names its blocker; examples are Codex's where given.

const rawInsert = async (question: string, caseId: string) => {
  assert.ok(db);
  return sql`INSERT INTO faq_improvement_queue (entry_id, environment, conversation_id, source_event_id, case_id, question, language, reason)
    VALUES (${randomUUID()}::uuid, 'staging', 'conv-synthetic-1', ${randomUUID()}, ${caseId}, ${question}, 'en', 'no_card_match')`.execute(db);
};

test("#45 re-gate 1 (separators): 9+ digits are refused however they are separated, by the store and the database", async () => {
  assert.ok(db);
  const caseId = await newCase();
  const start = await count();
  const shapes = [
    "123 - 456 - 789", // Codex
    "06 (1234) 5678", // Codex
    "my bsn is 12 / 34 / 56 / 789",
    "call +31 (0)6 - 1234 - 5678",
    "1. 2. 3. 4. 5. 6. 7. 8. 9",
    "account 1234 -- 5678 -- 9",
  ];
  for (const question of shapes) {
    await assert.rejects(
      recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: randomUUID(), case_id: caseId, draft: draft({ question }) }),
      ImprovementQueueRejected,
      `store accepted ${question}`,
    );
    await assert.rejects(rawInsert(question, caseId), /check constraint/u, `database accepted ${question}`);
  }
  assert.equal(await count(), start);
});

test("#45 re-gate 2 (Unicode digits): 9+ digits in any digit script are refused, by the store and the database", async () => {
  assert.ok(db);
  const caseId = await newCase();
  const start = await count();
  const shapes = [
    "١٢٣٤٥٦٧٨٩", // Codex: nine Arabic-Indic digits, direct SQL
    "bsn ۱۲۳ ۴۵۶ ۷۸۹", // Extended Arabic-Indic, spaced
    "१२३-४५६-७८९", // Devanagari, dashed
    "１２３４５６７８９", // full-width
    "\u{1D7CF}\u{1D7D0}\u{1D7D1}\u{1D7D2}\u{1D7D3}\u{1D7D4}\u{1D7D5}\u{1D7D6}\u{1D7D7}", // mathematical bold (outside the BMP)
    "12٣٤ 5६7 8๙", // mixed scripts
    "123 456 789", // Unicode spaces as separators
    "123–456−789", // Unicode dashes as separators
  ];
  for (const question of shapes) {
    await assert.rejects(
      recordImprovement(db, { environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: randomUUID(), case_id: caseId, draft: draft({ question }) }),
      ImprovementQueueRejected,
      `store accepted ${JSON.stringify(question)}`,
    );
    await assert.rejects(rawInsert(question, caseId), /check constraint/u, `database accepted ${JSON.stringify(question)}`);
  }
  assert.equal(await count(), start);
});

test("#45 re-gate 3 (system IDs): only genuine UUIDs and hex digests are set aside; a digit run behind hex letters is refused", async () => {
  assert.ok(db);
  const caseId = await newCase();
  const start = await count();
  const ok = { environment: "staging" as const, conversation_id: "conv-synthetic-1", case_id: caseId };
  const refused: Array<[string, Parameters<typeof recordImprovement>[1]]> = [
    ["source_event_id", { ...ok, source_event_id: "event-abcdefabcdefabc123456789", draft: draft() }],
    ["source_event_id", { ...ok, source_event_id: "abcdef0123456789012345678", draft: draft() }],
    ["conversation_id", { ...ok, conversation_id: "conv-abcdefabcdefabcdefab0612345678", source_event_id: randomUUID(), draft: draft() }],
    ["conversation_id", { ...ok, conversation_id: "conv_waha_abcdefabcdefabc123456789", source_event_id: randomUUID(), draft: draft() }],
    ["conversation_id", { ...ok, conversation_id: "conv-ab1234567890123456789012345", source_event_id: randomUUID(), draft: draft() }],
    ["case_id", { ...ok, case_id: "case-deadbeefdeadbeefdea612345678", source_event_id: randomUUID(), draft: draft() }],
  ];
  for (const [field, entry] of refused) {
    await assert.rejects(recordImprovement(db, entry), ImprovementQueueRejected, `${field} ${JSON.stringify(entry)}`);
  }
  assert.equal(await count(), start);

  // Genuine shapes from the adapters still pass: UUID event IDs, conv-<32 hex>, conv_waha_<24 hex>, conv_tg_<24 hex>.
  const { createHash } = await import("node:crypto");
  for (let i = 0; i < 60; i++) {
    const hex = createHash("sha256").update(`fictional-${i}`).digest("hex");
    for (const conversation_id of [`conv-${hex.slice(0, 32)}`, `conv_waha_${hex.slice(0, 24)}`, `conv_tg_${hex.slice(0, 24)}`]) {
      const r = await recordImprovement(db, { ...ok, conversation_id, source_event_id: randomUUID(), draft: draft() });
      assert.equal(r.status, "recorded", conversation_id);
    }
  }
});

test("#45 re-gate 4 (keep): case FK, NOT NULL, replay, cascade, rollback scope and dormant startup all still hold", async () => {
  assert.ok(db);
  // A case that does not exist fails the foreign key, at the store and in SQL.
  await assert.rejects(recordImprovement(db, {
    environment: "staging", conversation_id: "conv-synthetic-1", source_event_id: randomUUID(), case_id: `case-missing-${randomUUID()}`, draft: draft(),
  }));
  await assert.rejects(rawInsert("Can I park at the fictional site?", `case-missing-${randomUUID()}`), /foreign key/u);

  // Rollback removes only the table and its index: every other table, index and constraint is unchanged.
  const shape = async () => {
    assert.ok(db);
    const idx = await sql<{ n: string }>`SELECT indexname AS n FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`.execute(db);
    const con = await sql<{ n: string }>`SELECT conrelid::regclass::text || '.' || conname AS n FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace ORDER BY 1`.execute(db);
    return { tables: await tables(), idx: idx.rows.map((r) => r.n), con: con.rows.map((r) => r.n) };
  };
  const withQueue = await shape();
  await migrateFaqImprovementQueue(db, "down");
  const without = await shape();
  assert.deepEqual(without.tables, withQueue.tables.filter((t) => t !== "faq_improvement_queue"));
  assert.deepEqual(without.idx, withQueue.idx.filter((i) => !i.startsWith("faq_improvement_queue") && i !== "idx_faq_improvement_queue_review"));
  assert.deepEqual(without.con, withQueue.con.filter((c) => !c.startsWith("faq_improvement_queue.")));
  await migrateFaqImprovementQueue(db, "up");

  // Startup never applies 0009: only database.ts names it, and no runtime file calls its migrate function.
  const { readdirSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = new URL("../../", import.meta.url);
  const files = (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => f.replaceAll("\\", "/"));
  const callers = files.filter((f) => /migrateFaqImprovementQueue|0009_faq_improvement_queue/u.test(readFileSync(join(root.pathname.replace(/^\/(\w:)/u, "$1"), f), "utf8")));
  assert.deepEqual(callers, ["core/persistence/database.ts"]);
});
