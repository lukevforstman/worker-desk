import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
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
import { migrateSlice1, openPersistenceDatabase } from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createIntegratedMetaIngress } from "./inbound-pipeline.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const tables = ["persistence_events", "persistence_decisions", "persistence_effects"] as const;
const dataPath = "/var/lib/postgresql";
const cards = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];
const payslipCard = cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "en");
assert.ok(payslipCard, "Expected approved synthetic English payslip FAQ card in fixtures/faq-cards.json");

const integratedInbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

const fixedNow = () => new Date("2026-12-10T12:00:00Z");

let container: StartedPostgreSqlContainer | undefined;
let writer: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class IntegrationPostgres extends PostgreSqlContainer {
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

async function tableCounts(db: ReturnType<typeof openPersistenceDatabase>): Promise<number[]> {
  return Promise.all(
    tables.map(async (table) => {
      const row = await db
        .selectFrom(table)
        .select(({ fn }) => fn.countAll<number>().as("count"))
        .executeTakeFirstOrThrow();
      return Number(row.count);
    }),
  );
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new IntegrationPostgres()
    .withDatabase("worker_desk_integration")
    .withUsername("integration_fixture")
    .withPassword(randomBytes(32).toString("hex"));

  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }

  const id = container.getId();
  const mounts = JSON.parse(docker("inspect", "--format", "{{json .Mounts}}", id)) as Array<{
    Type: string;
    Destination: string;
  }> | null;
  assert.ok((mounts ?? []).every((m) => m.Type === "tmpfs" && m.Destination === dataPath));
  assert.ok(Object.hasOwn(JSON.parse(docker("inspect", "--format", "{{json .HostConfig.Tmpfs}}", id)), dataPath));
  const bindings = JSON.parse(docker("inspect", "--format", "{{json .NetworkSettings.Ports}}", id)) as Record<
    string,
    Array<{ HostIp: string }>
  >;
  const port = bindings["5432/tcp"];
  assert.ok(port?.length && port.every((b) => b.HostIp === "127.0.0.1"));

  const imageId = docker("inspect", "--format", "{{.Image}}", id);
  console.log(
    `Disposable integration PostgreSQL, loopback and tmpfs: ${docker("image", "inspect", "--format", "{{join .RepoDigests \",\"}}", imageId)}`,
  );

  const dbConfig = {
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 1,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  };
  writer = openPersistenceDatabase(dbConfig);
  reader = openPersistenceDatabase(dbConfig);
  await migrateSlice1(writer, "up");
  await writer.insertInto("persistence_inboxes").values(integratedInbox).execute();

  const backendPid = async (db: ReturnType<typeof openPersistenceDatabase>) =>
    (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db)).rows[0]?.pid;
  assert.notEqual(await backendPid(writer), await backendPid(reader));
});

after(async () => {
  try {
    await Promise.all([writer?.destroy(), reader?.destroy()]);
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable integration PostgreSQL container removed.");
    }
  }
});

test("Issue #15 outcome 1 + 3: signed payslip question waits for PG commit, saves 1 pending FAQ reply, and replays original IDs", async () => {
  assert.ok(writer && reader);
  const observer = reader;
  const beforeCounts = await tableCounts(observer);

  const reachedAfterEffect = deferred();
  const allowCommit = deferred();
  const receipts: DurableReceipt[] = [];
  let gateActive = true;

  const handle = createIntegratedMetaIngress(adapterConfig(), {
    db: writer,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    onReceipt: (r) => receipts.push(r),
    persistCheckpoint: async (stage) => {
      if (gateActive && stage === "after_effect") {
        reachedAfterEffect.resolve();
        await allowCommit.promise;
      }
    },
  });

  const payload = metaFixture(FIXTURES.payslip);
  let resolved = false;
  const inFlight = handle(signed(payload)).then((res) => {
    resolved = true;
    return res;
  });

  // Handler must NOT acknowledge HTTP 200 before PostgreSQL commits.
  await reachedAfterEffect.promise;
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(resolved, false, "HTTP 200 must wait for PostgreSQL COMMIT");
  assert.deepEqual(await tableCounts(observer), beforeCounts, "Uncommitted rows must not be visible");

  allowCommit.resolve();
  const firstRes = await inFlight;
  gateActive = false;

  assert.deepEqual(firstRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const firstReceipt = receipts[0]!;
  assert.equal(firstReceipt.status, "committed");
  assert.equal(firstReceipt.effect.kind, "reply");
  assert.equal(firstReceipt.dedupe_key, `local:${PHONE_NUMBER_ID}:wamid.SYNTH-IN-0001`);

  // Verify exact rows from independent reader connection.
  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
  const [eventRow] = await observer
    .selectFrom("persistence_events")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();
  const [decisionRow] = await observer
    .selectFrom("persistence_decisions")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();
  const [effectRow] = await observer
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();

  assert.ok(eventRow && decisionRow && effectRow);
  assert.ok(
    !JSON.stringify(eventRow.envelope).includes("Where can I get my payslip?"),
    "Raw transcript must stay outside persisted event envelope",
  );
  const decisionEnv = decisionRow.envelope as Record<string, unknown>;
  assert.equal(decisionEnv.kind, "answer_faq");
  assert.equal(decisionEnv.text, payslipCard.text);
  const effectEnv = effectRow.envelope as Record<string, unknown>;
  assert.equal(effectRow.kind, "reply");
  assert.equal(effectEnv.state, "pending");
  assert.equal(effectEnv.kind, "faq");
  assert.deepEqual(effectEnv.faq, { card_id: "FAQ-PAYSLIP-LOCATION", version: 1, locale: "en" });

  // Replay identical signed POST -> original IDs, status "replay", zero new rows.
  const replayRes = await handle(signed(payload));
  assert.deepEqual(replayRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1], { ...firstReceipt, status: "replay" });
  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
});

test("Issue #15 outcome 2 + 3: signed pay dispute waits for PG commit, saves 1 restricted payroll case, and replays original IDs", async () => {
  assert.ok(writer && reader);
  const observer = reader;
  const beforeCounts = await tableCounts(observer);

  const reachedAfterEffect = deferred();
  const allowCommit = deferred();
  const receipts: DurableReceipt[] = [];
  let gateActive = true;

  const handle = createIntegratedMetaIngress(adapterConfig(), {
    db: writer,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    onReceipt: (r) => receipts.push(r),
    persistCheckpoint: async (stage) => {
      if (gateActive && stage === "after_effect") {
        reachedAfterEffect.resolve();
        await allowCommit.promise;
      }
    },
  });

  const payload = metaFixture(FIXTURES.missingHours);
  let resolved = false;
  const inFlight = handle(signed(payload)).then((res) => {
    resolved = true;
    return res;
  });

  await reachedAfterEffect.promise;
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(resolved, false, "HTTP 200 must wait for PostgreSQL COMMIT");
  assert.deepEqual(await tableCounts(observer), beforeCounts, "Uncommitted rows must not be visible");

  allowCommit.resolve();
  const firstRes = await inFlight;
  gateActive = false;

  assert.deepEqual(firstRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const firstReceipt = receipts[0]!;
  assert.equal(firstReceipt.status, "committed");
  assert.equal(firstReceipt.effect.kind, "case");
  assert.equal(firstReceipt.dedupe_key, `local:${PHONE_NUMBER_ID}:wamid.SYNTH-IN-0002`);

  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
  const [decisionRow] = await observer
    .selectFrom("persistence_decisions")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();
  const [effectRow] = await observer
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();

  assert.ok(decisionRow && effectRow);
  const decisionEnv = decisionRow.envelope as Record<string, unknown>;
  assert.equal(decisionEnv.kind, "create_case");
  assert.equal(effectRow.kind, "case");
  const caseEnv = effectRow.envelope as Record<string, unknown>;
  assert.equal(caseEnv.sup_id, "SUP-02");
  assert.equal(caseEnv.queue, "payroll");
  assert.equal(caseEnv.visibility, "restricted");
  assert.equal(caseEnv.state, "open");

  // Replay identical signed POST -> original IDs, status "replay", zero new rows.
  const replayRes = await handle(signed(payload));
  assert.deepEqual(replayRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1], { ...firstReceipt, status: "replay" });
  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
});

test("Issue #17: signed safety_route waits for PG commit, saves 1 urgent safety case, and replays original IDs", async () => {
  assert.ok(writer && reader);
  const observer = reader;
  const beforeCounts = await tableCounts(observer);

  const reachedAfterEffect = deferred();
  const allowCommit = deferred();
  const receipts: DurableReceipt[] = [];
  let gateActive = true;

  const handle = createIntegratedMetaIngress(adapterConfig(), {
    db: writer,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    onReceipt: (r) => receipts.push(r),
    persistCheckpoint: async (stage) => {
      if (gateActive && stage === "after_effect") {
        reachedAfterEffect.resolve();
        await allowCommit.promise;
      }
    },
  });

  const payload = metaFixture(FIXTURES.safety);
  let resolved = false;
  const inFlight = handle(signed(payload)).then((res) => {
    resolved = true;
    return res;
  });

  await reachedAfterEffect.promise;
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(resolved, false, "HTTP 200 must wait for PostgreSQL COMMIT");
  assert.deepEqual(await tableCounts(observer), beforeCounts, "Uncommitted safety case must not be visible");

  allowCommit.resolve();
  const firstRes = await inFlight;
  gateActive = false;

  assert.deepEqual(firstRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const firstReceipt = receipts[0]!;
  assert.equal(firstReceipt.status, "committed");
  assert.equal(firstReceipt.effect.kind, "case");
  assert.equal(firstReceipt.dedupe_key, `local:${PHONE_NUMBER_ID}:wamid.SYNTH-IN-0008`);

  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
  const [eventRow] = await observer
    .selectFrom("persistence_events")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();
  const [decisionRow] = await observer
    .selectFrom("persistence_decisions")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();
  const [effectRow] = await observer
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();

  assert.ok(eventRow && decisionRow && effectRow);
  assert.ok(
    !JSON.stringify(eventRow.envelope).includes("Someone is hurt"),
    "Raw safety transcript must stay outside persisted event envelope",
  );
  const decisionEnv = decisionRow.envelope as Record<string, unknown>;
  assert.equal(decisionEnv.kind, "safety_route");
  assert.equal(effectRow.kind, "case");
  const caseEnv = effectRow.envelope as Record<string, unknown>;
  assert.equal(caseEnv.sup_id, "SUP-12");
  assert.equal(caseEnv.queue, "safety");
  assert.equal(caseEnv.severity, "urgent");
  assert.equal(caseEnv.state, "open");

  const replayRes = await handle(signed(payload));
  assert.deepEqual(replayRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1], { ...firstReceipt, status: "replay" });
  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
});

test("Issue #17: signed human-handoff waits for PG commit, saves 1 intake case, and replays original IDs", async () => {
  assert.ok(writer && reader);
  const observer = reader;
  const beforeCounts = await tableCounts(observer);

  const reachedAfterEffect = deferred();
  const allowCommit = deferred();
  const receipts: DurableReceipt[] = [];
  let gateActive = true;

  const handle = createIntegratedMetaIngress(adapterConfig(), {
    db: writer,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    newEventId: randomUUID,
    nextId: randomUUID,
    onReceipt: (r) => receipts.push(r),
    persistCheckpoint: async (stage) => {
      if (gateActive && stage === "after_effect") {
        reachedAfterEffect.resolve();
        await allowCommit.promise;
      }
    },
  });

  const payload = structuredClone(metaFixture(FIXTURES.payslip));
  const msg = payload.entry[0].changes[0].value.messages[0];
  msg.id = "wamid.SYNTH-IN-HANDOFF-17";
  msg.text.body = "I want to talk to a person about my payslip";

  let resolved = false;
  const inFlight = handle(signed(payload)).then((res) => {
    resolved = true;
    return res;
  });

  await reachedAfterEffect.promise;
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(resolved, false, "HTTP 200 must wait for PostgreSQL COMMIT");
  assert.deepEqual(await tableCounts(observer), beforeCounts, "Uncommitted handoff case must not be visible");

  allowCommit.resolve();
  const firstRes = await inFlight;
  gateActive = false;

  assert.deepEqual(firstRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 1);
  const firstReceipt = receipts[0]!;
  assert.equal(firstReceipt.status, "committed");
  assert.equal(firstReceipt.effect.kind, "case");
  assert.equal(firstReceipt.dedupe_key, `local:${PHONE_NUMBER_ID}:wamid.SYNTH-IN-HANDOFF-17`);

  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
  const [eventRow] = await observer
    .selectFrom("persistence_events")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();
  const [decisionRow] = await observer
    .selectFrom("persistence_decisions")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();
  const [effectRow] = await observer
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", firstReceipt.event_id)
    .execute();

  assert.ok(eventRow && decisionRow && effectRow);
  assert.ok(
    !JSON.stringify(eventRow.envelope).includes("talk to a person"),
    "Raw handoff transcript must stay outside persisted event envelope",
  );
  const decisionEnv = decisionRow.envelope as Record<string, unknown>;
  assert.equal(decisionEnv.kind, "handoff_human");
  assert.equal(effectRow.kind, "case");
  const caseEnv = effectRow.envelope as Record<string, unknown>;
  assert.equal(caseEnv.sup_id, "SUP-10");
  assert.equal(caseEnv.queue, "intake");
  assert.equal(caseEnv.severity, "routine");
  assert.equal(caseEnv.state, "open");

  const replayRes = await handle(signed(payload));
  assert.deepEqual(replayRes, { status: 200, outcome: "processed" });
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1], { ...firstReceipt, status: "replay" });
  assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
});

test("Issue #17 recovery: pre-commit fault on safety_route and handoff_human rolls back with no ack/receipt, then retry commits one case", async () => {
  assert.ok(writer && reader);
  const observer = reader;

  const scenarios = [
    {
      label: "safety_route",
      wamid: "wamid.SYNTH-IN-SAFETY-REC-18",
      body: "Someone is hurt at the site right now",
      decisionKind: "safety_route",
      sup: "SUP-12",
      queue: "safety",
      severity: "urgent",
    },
    {
      label: "handoff_human",
      wamid: "wamid.SYNTH-IN-HANDOFF-REC-18",
      body: "I want to talk to a person immediately",
      decisionKind: "handoff_human",
      sup: "SUP-10",
      queue: "intake",
      severity: "routine",
    },
  ] as const;

  for (const spec of scenarios) {
    const beforeCounts = await tableCounts(observer);
    const receipts: DurableReceipt[] = [];
    let injectFault = true;
    let faultTriggered = false;

    const handle = createIntegratedMetaIngress(adapterConfig(), {
      db: writer,
      cards,
      resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
      now: fixedNow,
      newEventId: randomUUID,
      nextId: randomUUID,
      onReceipt: (r) => receipts.push(r),
      persistCheckpoint: (stage) => {
        if (injectFault && stage === "after_effect") {
          faultTriggered = true;
          throw new Error(`Injected pre-commit fault for ${spec.label}`);
        }
      },
    });

    const payload = structuredClone(metaFixture(FIXTURES.payslip));
    const msg = payload.entry[0].changes[0].value.messages[0];
    msg.id = spec.wamid;
    msg.text.body = spec.body;

    // 1. Fault injected after case write, before commit -> non-200, zero receipts, zero committed rows.
    const failedRes = await handle(signed(payload));
    assert.equal(faultTriggered, true, `${spec.label} fault checkpoint must trigger`);
    assert.deepEqual(failedRes, { status: 500, outcome: "sink_failure" });
    assert.equal(receipts.length, 0, `${spec.label} must emit zero receipts on pre-commit fault`);
    assert.deepEqual(
      await tableCounts(observer),
      beforeCounts,
      `${spec.label} second connection must see zero new event, decision, or effect rows`,
    );

    // 2. Remove fault and retry identical signed POST -> HTTP 200, 1 receipt, exactly 1 classified case.
    injectFault = false;
    const retryRes = await handle(signed(payload));
    assert.deepEqual(retryRes, { status: 200, outcome: "processed" });
    assert.equal(receipts.length, 1);
    const committed = receipts[0]!;
    assert.equal(committed.status, "committed");
    assert.equal(committed.effect.kind, "case");
    assert.equal(committed.dedupe_key, `local:${PHONE_NUMBER_ID}:${spec.wamid}`);

    assert.deepEqual(await tableCounts(observer), beforeCounts.map((n) => n + 1));
    const [decisionRow] = await observer
      .selectFrom("persistence_decisions")
      .selectAll()
      .where("event_id", "=", committed.event_id)
      .execute();
    const [effectRow] = await observer
      .selectFrom("persistence_effects")
      .selectAll()
      .where("event_id", "=", committed.event_id)
      .execute();

    assert.ok(decisionRow && effectRow);
    const decisionEnv = decisionRow.envelope as Record<string, unknown>;
    assert.equal(decisionEnv.kind, spec.decisionKind);
    assert.equal(effectRow.kind, "case");
    const caseEnv = effectRow.envelope as Record<string, unknown>;
    assert.equal(caseEnv.sup_id, spec.sup);
    assert.equal(caseEnv.queue, spec.queue);
    assert.equal(caseEnv.severity, spec.severity);
    assert.equal(caseEnv.state, "open");
  }
});

test("Issue #15/#17 boundary: invalid signature fails (HTTP 401) with zero DB writes", async () => {
  assert.ok(writer && reader);
  const observer = reader;
  const beforeCounts = await tableCounts(observer);
  const receipts: DurableReceipt[] = [];

  const handle = createIntegratedMetaIngress(adapterConfig(), {
    db: writer,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    onReceipt: (r) => receipts.push(r),
  });

  const badSigRes = await handle({
    rawBody: Buffer.from(JSON.stringify(metaFixture(FIXTURES.payslip)), "utf8"),
    signatureHeader: "sha256=" + "0".repeat(64),
  });
  assert.deepEqual(badSigRes, { status: 401, outcome: "invalid_signature" });

  assert.equal(receipts.length, 0);
  assert.deepEqual(await tableCounts(observer), beforeCounts);
});
