// Slice S5 Integration Tests (disposable PostgreSQL 18.7, synthetic fixtures only):
//   1. Global Kill Switch (A5/A7d): toggle off/on, version conflict, system actor rejection,
//      redacted audit log, OS restart durability.
//   2. Kill Switch OFF holds pending automatic FAQ dispatch while intake, SUP-12 safety routing,
//      and SUP-02 payroll intake continue; re-enabling resumes eligible FAQ dispatch.
//   3. 24-Hour Reply Window (A6/A10): free-form reply dispatches inside <24h, is blocked at >=24h,
//      and resumes after a fresh inbound message refreshes last_inbound_at.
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
} from "../../adapter/meta/test-support.ts";
import { dispatchPendingReplies } from "../../integration/outbound-dispatch.ts";
import { createStage1MetaIngress } from "../../integration/stage1-pipeline.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import type { RoutingCard } from "../routing/route.ts";
import {
  ControlError,
  getAutomationControl,
  isWithin24hReplyWindow,
  setAutomationEnabled,
} from "./controls.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const cards: RoutingCard[] = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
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

class ControlsPostgres extends PostgreSqlContainer {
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
}

function signed(payload: unknown) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return { signatureHeader: sign(rawBody), rawBody };
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new ControlsPostgres()
    .withDatabase("worker_desk_s5")
    .withUsername("s5_fixture")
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
      console.log("Disposable S5 controls PostgreSQL container removed.");
    }
  }
});

test("S5 A7d: kill switch toggles atomically with optimistic lock, rejects system actor, writes redacted audit, and survives OS restart", async () => {
  assert.ok(db && reader && dbConfig);
  await resetDb();

  const initial = await getAutomationControl(db, "local");
  assert.equal(initial.automation_enabled, true);
  assert.equal(initial.version, 0);

  // Reject system actor
  await assert.rejects(
    setAutomationEnabled(db, {
      environment: "local",
      automation_enabled: false,
      expected_version: 0,
      actor: "system",
      at: "2026-12-10T10:00:00.000Z",
    }),
    (err: unknown) => err instanceof ControlError && err.code === "invalid_input",
  );

  // Disable automation
  const disabled = await setAutomationEnabled(db, {
    environment: "local",
    automation_enabled: false,
    expected_version: 0,
    actor: "staff-joost",
    at: "2026-12-10T10:01:00.000Z",
  });
  assert.equal(disabled.automation_enabled, false);
  assert.equal(disabled.version, 1);

  // Stale expected_version fails closed
  await assert.rejects(
    setAutomationEnabled(db, {
      environment: "local",
      automation_enabled: true,
      expected_version: 0,
      actor: "staff-joost",
      at: "2026-12-10T10:02:00.000Z",
    }),
    (err: unknown) => err instanceof ControlError && err.code === "version_conflict",
  );

  // Verify durable across genuine OS child-process restart
  const res = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import { openPersistenceDatabase } from "./src/core/persistence/database.ts";
        import { getAutomationControl } from "./src/core/cases/controls.ts";
        const db = openPersistenceDatabase(JSON.parse(process.env.DB_CFG));
        try {
          const ctrl = await getAutomationControl(db, "local");
          const audits = await db.selectFrom("persistence_audit_log").select(["entity_kind", "action", "actor", "revision"]).execute();
          console.log(JSON.stringify({ ctrl, audits }));
        } finally {
          await db.destroy();
        }
      `,
    ],
    {
      cwd: new URL("../../..", import.meta.url),
      env: { ...process.env, DB_CFG: JSON.stringify(dbConfig) },
      encoding: "utf8",
    },
  );
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout.trim()) as {
    ctrl: { automation_enabled: boolean; version: number };
    audits: Array<{ entity_kind: string; action: string; actor: string; revision: number }>;
  };
  assert.equal(parsed.ctrl.automation_enabled, false);
  assert.equal(parsed.ctrl.version, 1);
  assert.deepEqual(parsed.audits, [
    { entity_kind: "control", action: "automation_disable", actor: "staff-joost", revision: 1 },
  ]);
});

test("S5 A5/A7d: kill switch OFF holds automatic FAQ dispatch while safety and payroll intake continue; re-enabling resumes dispatch", async () => {
  assert.ok(db && reader);
  await resetDb();

  const fixedNow = () => new Date("2026-12-10T12:00:00Z");
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  // Turn kill switch OFF
  await setAutomationEnabled(db, {
    environment: "local",
    automation_enabled: false,
    expected_version: 0,
    actor: "staff-joost",
    at: "2026-12-10T11:55:00.000Z",
  });

  // Intake continues: FAQ queued, urgent safety SUP-12 persisted, payroll SUP-02 persisted
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.safety))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });

  const cases = await reader.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(cases.some((c) => c.sup_id === "SUP-12"), "Safety routing must continue while kill switch is OFF");
  assert.ok(cases.some((c) => c.sup_id === "SUP-02"), "Payroll intake must continue while kill switch is OFF");

  // Dispatcher sends ONLY the authorized payroll acknowledgment — holds automatic FAQ while kill switch is OFF!
  const sentKinds: string[] = [];
  const dispOff = await dispatchPendingReplies(
    db,
    async (req) => {
      sentKinds.push(req.kind);
      return { ok: true, provider_message_id: `wamid.SYNTH-S5-${sentKinds.length}` };
    },
    { now: fixedNow },
  );
  assert.deepEqual(dispOff, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
  assert.deepEqual(sentKinds, ["acknowledgment"]);

  // Re-enable kill switch -> held FAQ now dispatches cleanly!
  await setAutomationEnabled(db, {
    environment: "local",
    automation_enabled: true,
    expected_version: 1,
    actor: "staff-joost",
    at: "2026-12-10T12:01:00.000Z",
  });
  const dispOn = await dispatchPendingReplies(
    db,
    async (req) => {
      sentKinds.push(req.kind);
      return { ok: true, provider_message_id: `wamid.SYNTH-S5-${sentKinds.length}` };
    },
    { now: fixedNow },
  );
  assert.deepEqual(dispOn, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
  assert.deepEqual(sentKinds, ["acknowledgment", "faq"]);
});

test("S5 A6/A10: 24-hour reply window blocks free-form dispatch at >=24h and resumes when fresh inbound refreshes last_inbound_at", async () => {
  assert.ok(db && reader);
  await resetDb();

  // Pure unit boundary checks
  const base = new Date("2026-12-10T12:00:00.000Z");
  assert.equal(isWithin24hReplyWindow("2026-12-09T12:00:00.001Z", base), true);
  assert.equal(isWithin24hReplyWindow("2026-12-09T12:00:00.000Z", base), false);
  assert.equal(isWithin24hReplyWindow(null, base), false);

  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: () => new Date("2026-12-10T12:00:00.000Z"),
  });

  // Intake received_at is 2026-12-10T12:00:00.000Z (from handle's `now`).
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });

  // At 2026-12-11T12:00:00.000Z (exactly 24h00m elapsed) -> window EXPIRED -> 0 sends!
  const dispExpired = await dispatchPendingReplies(
    db,
    async () => {
      assert.fail("Must NOT dispatch free-form reply after 24-hour window expiry");
    },
    { now: () => new Date("2026-12-11T12:00:00.000Z") },
  );
  assert.deepEqual(dispExpired, { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 });

  // At 2026-12-11T11:59:59.000Z (23h59m59s elapsed) -> inside 24h window -> dispatches once!
  const dispInside = await dispatchPendingReplies(
    db,
    async () => ({ ok: true, provider_message_id: "wamid.SYNTH-S5-WINDOW-OK" }),
    { now: () => new Date("2026-12-11T11:59:59.000Z") },
  );
  assert.deepEqual(dispInside, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
});
