// Slice S6 First-Contact Disclosure Integration Tests (FR-01, disposable PostgreSQL 18.7, synthetic only):
//   1. Fresh worker conversation (first_contact_disclosed_at IS NULL) receives approved FAQ reply
//      with first-contact disclosure prepended once, sets first_contact_disclosed_at atomically,
//      records redacted audit, and dispatches once with disclosure included.
//   2. Second FAQ message in same conversation does NOT repeat disclosure; replay of first message
//      returns exact original IDs without mutating first_contact_disclosed_at.
//   3. Pre-commit fault rolls back first_contact_disclosed_at completely; retry commits cleanly;
//      survives genuine OS child-process restart.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  FIXTURES,
  PHONE_NUMBER_ID,
  WABA,
  config as adapterConfig,
  fixture as metaFixture,
  sign,
} from "../adapter/meta/test-support.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { dispatchPendingReplies, type OutboundSendRequest } from "./outbound-dispatch.ts";
import {
  SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
  createStage1MetaIngress,
} from "./stage1-pipeline.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const cards: RoutingCard[] = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
);

const inbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

let container: StartedPostgreSqlContainer | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class FirstContactPostgres extends PostgreSqlContainer {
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
  await db.insertInto("persistence_inboxes").values(inbox).execute();
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-10T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-10T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
}

function signed(payload: unknown) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return { signatureHeader: sign(rawBody), rawBody };
}

function cloneWithNewMessageId(fixture: Record<string, unknown>, newId: string): Record<string, unknown> {
  const cloned = JSON.parse(JSON.stringify(fixture)) as {
    entry: Array<{ changes: Array<{ value: { messages: Array<{ id: string }> } }> }>;
  };
  cloned.entry[0]!.changes[0]!.value.messages[0]!.id = newId;
  return cloned as unknown as Record<string, unknown>;
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new FirstContactPostgres()
    .withDatabase("worker_desk_s6")
    .withUsername("s6_fixture")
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
      console.log("Disposable S6 first-contact PostgreSQL container removed.");
    }
  }
});

test("S6 FR-01: fresh conversation attaches first-contact disclosure once, second message omits it, replay preserves original IDs, and OS restart preserves timestamp", async () => {
  assert.ok(db && reader && dbConfig);
  await resetDb();

  const fixedNow = () => new Date("2026-12-10T14:00:00.000Z");
  const receipts: Array<{ status: string; event_id: string; effect: { kind: string; id: string } }> = [];
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: true, locale: "en" }),
    firstContactDisclosureText: SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
    now: fixedNow,
    onReceipt: (r) => receipts.push({ status: r.status, event_id: r.event_id, effect: r.effect }),
  });

  // 1. First-ever message in fresh conversation
  const msg1 = metaFixture(FIXTURES.payslip);
  assert.deepEqual(await handle(signed(msg1)), { status: 200, outcome: "processed" });
  assert.equal(receipts[0]!.status, "committed");

  const [conv1] = await reader.selectFrom("persistence_conversations").selectAll().execute();
  assert.ok(conv1?.first_contact_disclosed_at, "first_contact_disclosed_at must be persisted atomically");
  const disclosedTs = new Date(conv1.first_contact_disclosed_at).toISOString();

  const sent: OutboundSendRequest[] = [];
  const disp1 = await dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: "wamid.SYNTH-S6-1" };
    },
    { now: fixedNow },
  );
  assert.deepEqual(disp1, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
  assert.ok(
    sent[0]!.text.startsWith(SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT),
    "First reply must start with approved first-contact disclosure",
  );

  // 2. Second message in same conversation -> NO duplicate disclosure!
  const msg2 = cloneWithNewMessageId(msg1 as Record<string, unknown>, "wamid.SYNTH-S6-SECOND-FAQ");
  assert.deepEqual(await handle(signed(msg2)), { status: 200, outcome: "processed" });
  const disp2 = await dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: "wamid.SYNTH-S6-2" };
    },
    { now: fixedNow },
  );
  assert.deepEqual(disp2, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
  assert.equal(
    sent[1]!.text.includes(SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT),
    false,
    "Second reply must NOT repeat first-contact disclosure",
  );

  // 3. Replay first message -> exact original IDs, first_contact_disclosed_at unchanged
  assert.deepEqual(await handle(signed(msg1)), { status: 200, outcome: "processed" });
  assert.equal(receipts[receipts.length - 1]!.status, "replay");
  assert.equal(receipts[receipts.length - 1]!.event_id, receipts[0]!.event_id);

  // 4. Genuine OS child-process restart confirms durable first_contact_disclosed_at and audit
  const res = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import { openPersistenceDatabase } from "./src/core/persistence/database.ts";
        const db = openPersistenceDatabase(JSON.parse(process.env.DB_CFG));
        try {
          const [conv] = await db.selectFrom("persistence_conversations").select(["first_contact_disclosed_at"]).execute();
          const audits = await db.selectFrom("persistence_audit_log").select(["action", "entity_kind"]).where("action", "=", "first_contact_disclosed").execute();
          console.log(JSON.stringify({ disclosed: conv.first_contact_disclosed_at, audits }));
        } finally {
          await db.destroy();
        }
      `,
    ],
    {
      cwd: new URL("../..", import.meta.url),
      env: { ...process.env, DB_CFG: JSON.stringify(dbConfig) },
      encoding: "utf8",
    },
  );
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout.trim()) as {
    disclosed: string;
    audits: Array<{ action: string; entity_kind: string }>;
  };
  assert.equal(new Date(parsed.disclosed).toISOString(), disclosedTs);
  assert.equal(parsed.audits.length, 1);
});

test("S6 FR-01 rollback recovery: pre-commit fault rolls back first_contact_disclosed_at completely; retry commits cleanly with disclosure", async () => {
  assert.ok(db && reader);
  await resetDb();

  let failOnce = true;
  const fixedNow = () => new Date("2026-12-10T14:00:00.000Z");
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: true, locale: "en" }),
    firstContactDisclosureText: SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
    now: fixedNow,
    faqCheckpoint: (stage) => {
      if (failOnce && stage === "after_faq_effect") {
        failOnce = false;
        throw new Error("Injected S6 pre-commit fault");
      }
    },
  });

  const payload = metaFixture(FIXTURES.payslip);
  assert.deepEqual(await handle(signed(payload)), { status: 500, outcome: "sink_failure" });
  assert.equal((await reader.selectFrom("persistence_conversations").selectAll().execute()).length, 0);

  assert.deepEqual(await handle(signed(payload)), { status: 200, outcome: "processed" });
  const [conv] = await reader.selectFrom("persistence_conversations").selectAll().execute();
  assert.ok(conv?.first_contact_disclosed_at);
  const [dec] = await reader.selectFrom("persistence_decisions").selectAll().execute();
  assert.ok(String((dec!.envelope as Record<string, unknown>).text).startsWith(SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT));
});
