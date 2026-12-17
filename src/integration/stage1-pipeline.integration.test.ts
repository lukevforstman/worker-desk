import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import type { DurableReceipt } from "../adapter/meta/receipt.ts";
import {
  config as adapterConfig,
  fixture as metaFixture,
  FIXTURES,
  PHONE_NUMBER_ID,
  signed,
  WABA,
} from "../adapter/meta/test-support.ts";
import {
  transitionCase,
  type CaseEnvelopeRecord,
  type MultiEffectReceipt,
} from "../core/cases/lifecycle.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { ENGLISH_ONLY_NOTICE_TEXT } from "../core/ai/knowledge-pack.ts";
import { createStage1MetaIngress, SYNTHETIC_PAYROLL_ACK_TEXT } from "./stage1-pipeline.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const probePath = fileURLToPath(new URL("../core/cases/lifecycle-probe.ts", import.meta.url));
const dataPath = "/var/lib/postgresql";
const cards = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];
const fixedNow = () => new Date("2026-12-10T12:00:00Z");

const integratedInbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

let container: StartedPostgreSqlContainer | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class Stage1PipePostgres extends PostgreSqlContainer {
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
}

function readCaseFromFreshProcess(caseId: string): Promise<{
  caseRow: { case_id: string; state: string; version: number; reopen_count: number; envelope: CaseEnvelopeRecord };
  auditRows: Array<{ action: string; revision: number }>;
  linkRows: Array<{ event_id: string; case_id: string }>;
}> {
  assert.ok(dbConfig);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [probePath, caseId], {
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
      if (code !== 0) reject(new Error(`lifecycle-probe exited ${String(code)}: ${err}`));
      else resolve(JSON.parse(out.trim()));
    });
  });
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new Stage1PipePostgres()
    .withDatabase("worker_desk_s2_integ")
    .withUsername("s2_integ_fixture")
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
      console.log("Disposable S2 Stage1 pipeline PostgreSQL container removed.");
    }
  }
});

test("S2 integrated: signed payroll dispute creates 1 restricted case + 1 pending ack, replays exact IDs, and converges concurrent signed events with zero duplicate acks", async () => {
  assert.ok(db && reader && dbConfig);
  await resetDb();

  const receipts: Array<{ receipt: DurableReceipt; full?: MultiEffectReceipt }> = [];
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    onReceipt: (receipt, full) => receipts.push({ receipt, full }),
  });

  // 1. Signed payroll dispute (fixture 02)
  const payload1 = metaFixture(FIXTURES.missingHours);
  assert.deepEqual(await handle(signed(payload1)), { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const first = receipts[0]!;
  assert.equal(first.receipt.status, "committed");
  assert.equal(first.full?.effects.length, 2);
  assert.equal(first.full?.effects[0]?.kind, "case");
  assert.equal(first.full?.effects[1]?.kind, "reply");

  // Verify case + pending ack text in PostgreSQL
  const [caseRow] = await reader.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(caseRow);
  assert.equal(caseRow.sup_id, "SUP-02");
  assert.equal(caseRow.queue, "payroll");
  assert.equal(caseRow.visibility, "restricted");
  const [ackRow] = await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  assert.ok(ackRow);
  const ackEnv = ackRow.envelope as Record<string, unknown>;
  assert.equal(ackEnv.kind, "acknowledgment");
  assert.equal(ackEnv.state, "pending");
  assert.equal("text" in ackEnv, false, "Frozen reply.schema.json prohibits text on reply envelope");
  const [decisionRow] = await reader
    .selectFrom("persistence_decisions")
    .selectAll()
    .where("event_id", "=", first.receipt.event_id)
    .execute();
  assert.equal((decisionRow!.envelope as Record<string, unknown>).text, SYNTHETIC_PAYROLL_ACK_TEXT);

  // 2. Replay signed fixture 02 -> exact original case & reply IDs, zero duplicates
  assert.deepEqual(await handle(signed(payload1)), { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1]!.full, { ...first.full!, status: "replay" });

  // 3. Concurrent convergence: 2nd distinct signed payroll dispute for same worker -> same case, zero duplicate acks
  const payload2 = structuredClone(payload1);
  payload2.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-0002-CONV";
  const payload3 = structuredClone(payload1);
  payload3.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-0002-CONV2";

  const poolA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const hA = createStage1MetaIngress(adapterConfig(), {
      db: poolA,
      cards,
      resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
      now: fixedNow,
    });
    const hB = createStage1MetaIngress(adapterConfig(), {
      db: poolB,
      cards,
      resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
      now: fixedNow,
    });
    const [rA, rB] = await Promise.all([hA(signed(payload2)), hB(signed(payload3))]);
    assert.deepEqual(rA, { status: 200, outcome: "processed" });
    assert.deepEqual(rB, { status: 200, outcome: "processed" });
  } finally {
    await Promise.all([poolA.destroy(), poolB.destroy()]);
  }

  assert.equal((await reader.selectFrom("persistence_cases").selectAll().execute()).length, 1);
  assert.equal((await reader.selectFrom("persistence_case_events").selectAll().execute()).length, 3);
  assert.equal(
    (await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute()).length,
    1,
    "Zero duplicate acknowledgments across converged events",
  );
});

test("S2 integrated rollback & retry + all existing routes (FAQ, pickup, safety, human handoff) + OS process restart preserving prior confirmed outcome", async () => {
  assert.ok(db && reader);
  await resetDb();

  let failOnce = true;
  const receipts: DurableReceipt[] = [];
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    onReceipt: (r) => receipts.push(r),
    caseCheckpoint: (stage) => {
      if (failOnce && stage === "after_ack") {
        failOnce = false;
        throw new Error("Simulated pre-commit fault after ack");
      }
    },
  });

  // Rollback then clean retry through signed ingress
  const payrollPayload = metaFixture(FIXTURES.missingHours);
  assert.deepEqual(await handle(signed(payrollPayload)), { status: 500, outcome: "sink_failure" });
  assert.equal(receipts.length, 0);
  assert.equal((await reader.selectFrom("persistence_cases").selectAll().execute()).length, 0);

  assert.deepEqual(await handle(signed(payrollPayload)), { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const payrollCaseId = receipts[0]!.effect.id;

  // Verify existing routes through integrated entry point: FAQ, missed pickup, safety, human handoff
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.pickup))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.safety))), { status: 200, outcome: "processed" });

  const handoffPayload = structuredClone(metaFixture(FIXTURES.payslip));
  handoffPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-S2-HANDOFF";
  handoffPayload.entry[0].changes[0].value.messages[0].text.body = "I want to talk to a person";
  assert.deepEqual(await handle(signed(handoffPayload)), { status: 200, outcome: "processed" });

  const allCases = await reader.selectFrom("persistence_cases").selectAll().execute();
  assert.deepEqual(allCases.map((c) => c.sup_id).sort(), ["SUP-02", "SUP-04", "SUP-10", "SUP-12"]);
  const faqReplies = (await reader.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute())
    .filter((r) => (r.envelope as Record<string, unknown>).kind === "faq");
  assert.equal(faqReplies.length, 1);

  // Resolve and reopen payrollCaseId, then verify via a SEPARATE OS CHILD PROCESS that prior outcome is durably preserved.
  const staff = {
    environment: "local" as const,
    inbox_id: integratedInbox.inbox_id,
    actor: "staff-joost",
    allowedQueues: ["payroll"] as const,
  };
  await transitionCase(db, { kind: "claim", case_id: payrollCaseId, expected_version: 0, scope: staff, at: "2026-12-10T12:05:00.000Z" });
  await transitionCase(db, {
    kind: "resolve",
    case_id: payrollCaseId,
    expected_version: 1,
    outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T12:10:00.000Z" },
    scope: staff,
    at: "2026-12-10T12:10:00.000Z",
  });
  await transitionCase(db, {
    kind: "reopen",
    case_id: payrollCaseId,
    expected_version: 2,
    reason: "Worker still sees missing overtime",
    scope: staff,
    at: "2026-12-10T12:20:00.000Z",
  });

  // Genuine OS process restart verification (separate Node OS child process reading PostgreSQL).
  const restarted = await readCaseFromFreshProcess(payrollCaseId);
  assert.equal(restarted.caseRow.state, "open");
  assert.equal(restarted.caseRow.version, 3);
  assert.equal(restarted.caseRow.reopen_count, 1);
  const reopenEntry = restarted.caseRow.envelope.history.at(-1);
  assert.ok(reopenEntry?.reason?.includes("prior outcome: action_completed by staff-joost at 2026-12-10T12:10:00.000Z"));
  assert.deepEqual(
    restarted.auditRows.map((a) => `${a.action}@v${a.revision}`),
    ["case_claim@v1", "case_resolve@v2", "case_reopen@v3"],
  );
});

test("PR #47 Stage 1 PostgreSQL: Dutch L-01 commits human case + exact English-only notice ack; personal sick report commits private SUP-08 restricted_welfare", async () => {
  assert.ok(db && reader);
  await resetDb();

  const receipts: Array<{ receipt: DurableReceipt; full?: MultiEffectReceipt }> = [];
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    onReceipt: (receipt, full) => receipts.push({ receipt, full }),
  });

  // 1. Dutch L-01 through Stage 1 -> human case + pending English-only notice acknowledgment in PostgreSQL
  const dutchPayload = structuredClone(metaFixture(FIXTURES.payslip));
  dutchPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-PR47-L01";
  dutchPayload.entry[0].changes[0].value.messages[0].from_user_id = "SYNTH-NL-WORKER-01";
  dutchPayload.entry[0].changes[0].value.messages[0].text.body = "waar vind ik mijn loonstrook?";
  assert.deepEqual(await handle(signed(dutchPayload)), { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const dutchFirst = receipts[0]!;
  assert.equal(dutchFirst.receipt.status, "committed");
  assert.equal(dutchFirst.full?.effects.length, 2, "Dutch L-01 must commit both case and English-only notice reply");
  assert.equal(dutchFirst.full?.effects[0]?.kind, "case");
  assert.equal(dutchFirst.full?.effects[1]?.kind, "reply");

  const [dutchDecision] = await reader
    .selectFrom("persistence_decisions")
    .selectAll()
    .where("event_id", "=", dutchFirst.receipt.event_id)
    .execute();
  assert.equal((dutchDecision!.envelope as Record<string, unknown>).text, ENGLISH_ONLY_NOTICE_TEXT);

  // 2. Personal sick report through Stage 1 -> private SUP-08 restricted_welfare case in PostgreSQL
  const sickPayload = structuredClone(metaFixture(FIXTURES.payslip));
  sickPayload.entry[0].changes[0].value.messages[0].id = "wamid.SYNTH-IN-PR47-SICK01";
  sickPayload.entry[0].changes[0].value.messages[0].from_user_id = "SYNTH-SICK-WORKER-01";
  sickPayload.entry[0].changes[0].value.messages[0].text.body = "I am sick and cannot come in tomorrow";
  assert.deepEqual(await handle(signed(sickPayload)), { status: 200, outcome: "processed" });

  const sickCase = await reader
    .selectFrom("persistence_cases")
    .selectAll()
    .where("sup_id", "=", "SUP-08")
    .executeTakeFirst();
  assert.ok(sickCase, "Personal sick report must persist a SUP-08 case in PostgreSQL");
  assert.equal(sickCase.queue, "restricted_welfare");
  assert.equal(sickCase.visibility, "restricted");
});
