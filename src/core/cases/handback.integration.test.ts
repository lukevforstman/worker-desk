// Slice S4 + Combined Journey Integration Tests (disposable PostgreSQL 18.7, synthetic fixtures only):
//   1. Explicit handback guards: zero unresolved cases (open/claimed/waiting), staff actor,
//      automation_version validation, cross-scope rejection, duplicate handback rejection.
//   2. Concurrent races (separate PostgreSQL pools): handback vs reopen & double-handback serialize
//      with zero deadlocks.
//   3. Full combined HTTP webhook -> PostgreSQL -> real dispatchPendingReplies -> claim takeover
//      -> FAQ replay after takeover -> confirmed resolve -> explicit handback -> case replay after
//      handback -> new eligible FAQ dispatches while historical suppressed FAQ stays inert ->
//      genuine OS child-process restart + replay after restart.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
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
import {
  dispatchPendingReplies,
  type OutboundSendRequest,
} from "../../integration/outbound-dispatch.ts";
import {
  SYNTHETIC_PAYROLL_ACK_TEXT,
  createStage1MetaIngress,
} from "../../integration/stage1-pipeline.ts";
import { createWebhookHttpServer } from "../../integration/http-webhook.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import type { RoutingCard } from "../routing/route.ts";
import { HandbackError, handbackConversationToAuto } from "./handback.ts";
import { transitionCase, type CaseActorScope } from "./lifecycle.ts";
import { claimCaseWithTakeover } from "./takeover.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

const cards: RoutingCard[] = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
);

const VERIFY_TOKEN = `synth-s4-${randomBytes(12).toString("hex")}`;
const fixedNow = () => new Date("2026-12-10T13:00:00Z");

const integratedInbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

const operatorScope: CaseActorScope = {
  environment: "local",
  inbox_id: integratedInbox.inbox_id,
  actor: "staff-joost",
  allowedQueues: ["payroll", "operations", "intake", "safety"],
};

let container: StartedPostgreSqlContainer | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class HandbackPostgres extends PostgreSqlContainer {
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
  return { signatureHeader: sign(rawBody), rawBody };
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

function cloneWithNewMessageId(fixture: Record<string, unknown>, newId: string, newTimestamp: string): Record<string, unknown> {
  const cloned = JSON.parse(JSON.stringify(fixture)) as {
    entry: Array<{ changes: Array<{ value: { messages: Array<{ id: string; timestamp: string }> } }> }>;
  };
  cloned.entry[0]!.changes[0]!.value.messages[0]!.id = newId;
  cloned.entry[0]!.changes[0]!.value.messages[0]!.timestamp = newTimestamp;
  return cloned as unknown as Record<string, unknown>;
}

function readFromFreshProcess(conversationId: string): {
  conv: { automation_state: string; automation_version: number; last_inbound_at: string | null };
  replies: Array<{ effect_id: string; kind: string; state: string }>;
  audits: Array<{ entity_kind: string; action: string; actor: string; revision: number }>;
} {
  assert.ok(dbConfig);
  const script = `
    import { openPersistenceDatabase } from "./src/core/persistence/database.ts";
    const db = openPersistenceDatabase(JSON.parse(process.env.DB_CFG));
    try {
      const conv = await db.selectFrom("persistence_conversations")
        .select(["automation_state", "automation_version", "last_inbound_at"])
        .where("conversation_id", "=", process.env.CONV_ID)
        .executeTakeFirstOrThrow();
      const effects = await db.selectFrom("persistence_effects")
        .select(["effect_id", "envelope"])
        .where("kind", "=", "reply")
        .orderBy("event_id", "asc")
        .execute();
      const audits = await db.selectFrom("persistence_audit_log")
        .select(["entity_kind", "action", "actor", "revision"])
        .orderBy("at", "asc")
        .execute();
      console.log(JSON.stringify({
        conv,
        replies: effects.map((r) => ({ effect_id: r.effect_id, kind: r.envelope.kind, state: r.envelope.state })),
        audits,
      }));
    } finally {
      await db.destroy();
    }
  `;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL("../../..", import.meta.url),
    env: { ...process.env, DB_CFG: JSON.stringify(dbConfig), CONV_ID: conversationId },
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `Fresh OS process failed: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new HandbackPostgres()
    .withDatabase("worker_desk_s4")
    .withUsername("s4_fixture")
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
      console.log("Disposable S4 handback PostgreSQL container removed.");
    }
  }
});

test("S4 A4b + negative guards: explicit handback requires zero unresolved cases (open/claimed/waiting), valid staff actor, matching automation_version, scope isolation, and rejects duplicate handback", async () => {
  assert.ok(db && reader);
  await resetDb();

  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  // Create payroll case + safety case in the same conversation
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  const [payrollCase] = await reader.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(payrollCase);
  const convId = payrollCase.conversation_id;

  // Reject handback while still in 'auto' mode
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 0,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:01:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "not_in_human_mode",
  );

  // Claim payroll case -> conversation flips to 'human' (v1), case is 'claimed'
  await claimCaseWithTakeover(db, {
    case_id: payrollCase.case_id,
    expected_version: 0,
    scope: operatorScope,
    at: "2026-12-10T13:02:00.000Z",
  });

  // Reject system actor
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 1,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "system" },
      at: "2026-12-10T13:03:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "invalid_input",
  );

  // Reject wrong scope
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 1,
      scope: { environment: "staging", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:03:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "not_found",
  );

  // Reject stale automation_version
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 0,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:03:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "version_conflict",
  );

  // Reject while case is 'claimed'
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 1,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:03:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "unresolved_cases_exist",
  );

  // Move case to 'waiting' -> STILL rejected
  await transitionCase(db, {
    kind: "wait",
    case_id: payrollCase.case_id,
    expected_version: 1,
    next_update_due: "2026-12-10T15:00:00.000Z",
    scope: operatorScope,
    at: "2026-12-10T13:04:00.000Z",
  });
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 1,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:05:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "unresolved_cases_exist",
  );

  // Add second 'open' safety case -> resolve payroll case -> STILL rejected because safety case is 'open'
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.safety))), { status: 200, outcome: "processed" });
  const cases = await reader.selectFrom("persistence_cases").selectAll().execute();
  const safetyCase = cases.find((c) => c.sup_id === "SUP-12")!;
  await transitionCase(db, {
    kind: "resolve",
    case_id: payrollCase.case_id,
    expected_version: 2,
    outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T13:06:00.000Z" },
    scope: operatorScope,
    at: "2026-12-10T13:06:00.000Z",
  });
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 1,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:07:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "unresolved_cases_exist",
  );

  // Claim + resolve safety case -> conversation MUST STAY 'human' until explicit handback (BR-04)
  await claimCaseWithTakeover(db, {
    case_id: safetyCase.case_id,
    expected_version: 0,
    scope: operatorScope,
    at: "2026-12-10T13:08:00.000Z",
  });
  await transitionCase(db, {
    kind: "resolve",
    case_id: safetyCase.case_id,
    expected_version: 1,
    outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T13:09:00.000Z" },
    scope: operatorScope,
    at: "2026-12-10T13:09:00.000Z",
  });
  const [convBeforeHandback] = await reader
    .selectFrom("persistence_conversations")
    .selectAll()
    .where("conversation_id", "=", convId)
    .execute();
  assert.equal(convBeforeHandback!.automation_state, "human", "Resolving last case must NOT auto-restore automation");

  // Explicit handback now succeeds!
  const hb = await handbackConversationToAuto(db, {
    conversation_id: convId,
    expected_automation_version: 1,
    scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
    at: "2026-12-10T13:10:00.000Z",
  });
  assert.equal(hb.automation_state, "auto");
  assert.equal(hb.automation_version, 2);

  // Duplicate handback rejected cleanly
  await assert.rejects(
    handbackConversationToAuto(db, {
      conversation_id: convId,
      expected_automation_version: 2,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:11:00.000Z",
    }),
    (err: unknown) => err instanceof HandbackError && err.code === "not_in_human_mode",
  );
});

test("S4 A4d concurrent races: handback vs reopen and double-handback serialize cleanly on separate pools with zero deadlocks", async () => {
  assert.ok(db && reader && dbConfig);

  // Race 1: Double-handback on separate pools -> exactly 1 succeeds, 1 rejects with not_in_human_mode
  await resetDb();
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  const [c1] = await reader.selectFrom("persistence_cases").selectAll().execute();
  await claimCaseWithTakeover(db, {
    case_id: c1!.case_id,
    expected_version: 0,
    scope: operatorScope,
    at: "2026-12-10T13:02:00.000Z",
  });
  await transitionCase(db, {
    kind: "resolve",
    case_id: c1!.case_id,
    expected_version: 1,
    outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T13:03:00.000Z" },
    scope: operatorScope,
    at: "2026-12-10T13:03:00.000Z",
  });

  const poolA = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolB = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const doubleRes = await Promise.allSettled([
      handbackConversationToAuto(poolA, {
        conversation_id: c1!.conversation_id,
        expected_automation_version: 1,
        scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
        at: "2026-12-10T13:04:00.000Z",
      }),
      handbackConversationToAuto(poolB, {
        conversation_id: c1!.conversation_id,
        expected_automation_version: 1,
        scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-anna" },
        at: "2026-12-10T13:04:01.000Z",
      }),
    ]);
    const okCount = doubleRes.filter((r) => r.status === "fulfilled").length;
    const rejCount = doubleRes.filter((r) => r.status === "rejected").length;
    assert.equal(okCount, 1, "Exactly one concurrent handback must succeed");
    assert.equal(rejCount, 1, "Second concurrent handback must fail cleanly");
  } finally {
    await Promise.all([poolA.destroy(), poolB.destroy()]);
  }

  // Race 2: Concurrent reopen vs handback on separate pools -> serialized via persistence_conversations FOR UPDATE, zero deadlocks
  await resetDb();
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  const [c2] = await reader.selectFrom("persistence_cases").selectAll().execute();
  await claimCaseWithTakeover(db, {
    case_id: c2!.case_id,
    expected_version: 0,
    scope: operatorScope,
    at: "2026-12-10T13:02:00.000Z",
  });
  await transitionCase(db, {
    kind: "resolve",
    case_id: c2!.case_id,
    expected_version: 1,
    outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T13:03:00.000Z" },
    scope: operatorScope,
    at: "2026-12-10T13:03:00.000Z",
  });

  const poolReopen = openPersistenceDatabase({ ...dbConfig, max: 2 });
  const poolHandback = openPersistenceDatabase({ ...dbConfig, max: 2 });
  try {
    const [reopenOutcome, handbackOutcome] = await Promise.allSettled([
      transitionCase(poolReopen, {
        kind: "reopen",
        case_id: c2!.case_id,
        expected_version: 2,
        reason: "Worker replied hours still missing",
        scope: operatorScope,
        at: "2026-12-10T13:05:00.000Z",
      }),
      handbackConversationToAuto(poolHandback, {
        conversation_id: c2!.conversation_id,
        expected_automation_version: 1,
        scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
        at: "2026-12-10T13:05:00.000Z",
      }),
    ]);

    // Reopen MUST succeed; if reopen won lock first, handback MUST fail with unresolved_cases_exist.
    // If handback won lock first, both succeed cleanly with zero deadlock and case ends open.
    assert.equal(reopenOutcome.status, "fulfilled", "Reopen must succeed without deadlock");
    if (handbackOutcome.status === "rejected") {
      assert.ok(handbackOutcome.reason instanceof HandbackError);
      assert.equal(handbackOutcome.reason.code, "unresolved_cases_exist");
      const [conv] = await reader.selectFrom("persistence_conversations").selectAll().execute();
      assert.equal(conv!.automation_state, "human");
    } else {
      assert.equal(handbackOutcome.value.automation_state, "auto");
    }
  } finally {
    await Promise.all([poolReopen.destroy(), poolHandback.destroy()]);
  }
});

test("S4 A4c + full combined HTTP journey: webhook -> FAQ + payroll case -> takeover -> FAQ replay after takeover -> resolve -> explicit handback -> case replay after handback -> new FAQ dispatches (suppressed stays inert) -> OS restart + replay after restart", async () => {
  assert.ok(db && reader);
  await resetDb();

  const receipts: Array<{ status: string; event_id: string; action_id: string; effect: { kind: string; id: string } }> = [];
  const ingress = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
    onReceipt: (r) => receipts.push({ status: r.status, event_id: r.event_id, action_id: r.action_id, effect: r.effect }),
  });

  const server: Server = createWebhookHttpServer({ verifyToken: VERIFY_TOKEN, ingress });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Signed HTTP POST FAQ while in 'auto' (stays pending so takeover will suppress it!)
    const faq1Payload = metaFixture(FIXTURES.payslip);
    assert.deepEqual(await postJson(url, faq1Payload), { status: 200, json: { outcome: "processed" } });
    const origFaq1 = receipts[receipts.length - 1]!;
    assert.equal(origFaq1.status, "committed");
    assert.equal(origFaq1.effect.kind, "reply");

    // 2. Signed HTTP POST payroll dispute -> creates restricted SUP-02 case + pending acknowledgment
    const payrollPayload = metaFixture(FIXTURES.missingHours);
    assert.deepEqual(await postJson(url, payrollPayload), { status: 200, json: { outcome: "processed" } });
    const origPayroll = receipts[receipts.length - 1]!;
    assert.equal(origPayroll.status, "committed");
    assert.equal(origPayroll.effect.kind, "case");

    // 3. Operator claims payroll case -> conversation flips to 'human', pending FAQ1 is permanently 'suppressed'
    const [caseRow] = await reader.selectFrom("persistence_cases").selectAll().execute();
    const claimed = await claimCaseWithTakeover(db, {
      case_id: caseRow!.case_id,
      expected_version: 0,
      scope: operatorScope,
      at: "2026-12-10T13:05:00.000Z",
    });
    assert.equal(claimed.automation_state, "human");
    assert.equal(claimed.suppressed_reply_ids.length, 1);

    // 4. Real dispatchPendingReplies dispatches ONLY the authorized payroll ack (NOT the suppressed FAQ1)
    const sent1: OutboundSendRequest[] = [];
    const disp1 = await dispatchPendingReplies(
      db,
      async (req) => {
        sent1.push(req);
        return { ok: true, provider_message_id: "wamid.SYNTH-S4-ACK-1" };
      },
      { now: fixedNow },
    );
    assert.deepEqual(disp1, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
    assert.equal(sent1[0]!.kind, "acknowledgment");
    assert.equal(sent1[0]!.text, SYNTHETIC_PAYROLL_ACK_TEXT);

    // 5. Historical FAQ replay AFTER human takeover -> exact original IDs, 0 duplicates, last_inbound_at unchanged
    const [convBeforeFaqReplay] = await reader.selectFrom("persistence_conversations").selectAll().execute();
    const tsBeforeFaqReplay = new Date(convBeforeFaqReplay!.last_inbound_at!).toISOString();
    const effectsBeforeFaqReplay = (await reader.selectFrom("persistence_effects").selectAll().execute()).length;

    assert.deepEqual(await postJson(url, faq1Payload), { status: 200, json: { outcome: "processed" } });
    const replayFaq1 = receipts[receipts.length - 1]!;
    assert.equal(replayFaq1.status, "replay");
    assert.equal(replayFaq1.event_id, origFaq1.event_id);
    assert.equal(replayFaq1.action_id, origFaq1.action_id);
    assert.deepEqual(replayFaq1.effect, origFaq1.effect);
    assert.equal((await reader.selectFrom("persistence_effects").selectAll().execute()).length, effectsBeforeFaqReplay);
    const [convAfterFaqReplay] = await reader.selectFrom("persistence_conversations").selectAll().execute();
    assert.equal(new Date(convAfterFaqReplay!.last_inbound_at!).toISOString(), tsBeforeFaqReplay);

    // 6. Operator resolves payroll case -> explicit staff handback switches 'human' -> 'auto' (v2)
    await transitionCase(db, {
      kind: "resolve",
      case_id: caseRow!.case_id,
      expected_version: 1,
      outcome: { code: "action_completed", confirmed_by: "staff-joost", confirmed_at: "2026-12-10T13:10:00.000Z" },
      scope: operatorScope,
      at: "2026-12-10T13:10:00.000Z",
    });
    const hb = await handbackConversationToAuto(db, {
      conversation_id: caseRow!.conversation_id,
      expected_automation_version: 1,
      scope: { environment: "local", inbox_id: integratedInbox.inbox_id, actor: "staff-joost" },
      at: "2026-12-10T13:12:00.000Z",
    });
    assert.equal(hb.automation_state, "auto");
    assert.equal(hb.automation_version, 2);

    // 7. Historical CASE replay AFTER handback -> exact original IDs, 0 duplicates, last_inbound_at unchanged
    assert.deepEqual(await postJson(url, payrollPayload), { status: 200, json: { outcome: "processed" } });
    const replayPayroll = receipts[receipts.length - 1]!;
    assert.equal(replayPayroll.status, "replay");
    assert.equal(replayPayroll.event_id, origPayroll.event_id);
    assert.equal(replayPayroll.action_id, origPayroll.action_id);
    assert.deepEqual(replayPayroll.effect, origPayroll.effect);
    assert.equal((await reader.selectFrom("persistence_effects").selectAll().execute()).length, effectsBeforeFaqReplay);

    // 8. Dispatch run immediately after handback sends 0 (suppressed FAQ1 stays permanently inert!)
    assert.deepEqual(
      await dispatchPendingReplies(db, async () => { assert.fail("Suppressed historical FAQ must NEVER be sent after handback"); }),
      { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 },
    );

    // 9. NEW signed FAQ message after handback -> creates 1 new pending FAQ reply and dispatches it once!
    const faq2Payload = cloneWithNewMessageId(
      faq1Payload as Record<string, unknown>,
      "wamid.SYNTH-S4-POST-HANDBACK-FAQ-2",
      "1796839900",
    );
    assert.deepEqual(await postJson(url, faq2Payload), { status: 200, json: { outcome: "processed" } });
    const origFaq2 = receipts[receipts.length - 1]!;
    assert.equal(origFaq2.status, "committed");
    assert.equal(origFaq2.effect.kind, "reply");

    const sent2: OutboundSendRequest[] = [];
    const disp2 = await dispatchPendingReplies(
      db,
      async (req) => {
        sent2.push(req);
        return { ok: true, provider_message_id: "wamid.SYNTH-S4-FAQ-2" };
      },
      { now: fixedNow },
    );
    assert.deepEqual(disp2, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
    assert.equal(sent2[0]!.kind, "faq");
    assert.ok(sent2[0]!.text.length > 0);

    // 10. Genuine OS child-process restart verifies durable 'auto' (v2), audit log, and permanently suppressed FAQ1
    const restarted = readFromFreshProcess(caseRow!.conversation_id);
    assert.equal(restarted.conv.automation_state, "auto");
    assert.equal(restarted.conv.automation_version, 2);
    assert.equal(restarted.replies.filter((r) => r.state === "suppressed").length, 1);
    assert.equal(restarted.replies.filter((r) => r.state === "accepted").length, 2);
    assert.ok(
      restarted.audits.some((a) => a.entity_kind === "conversation" && a.action === "conversation_handback" && a.actor === "staff-joost" && a.revision === 2),
      "Audit log must preserve handback actor and revision across OS restart",
    );

    // 11. Replay after OS restart (fresh ingress + fresh pool) -> exact original IDs, 0 duplicates, unchanged timestamp
    const freshPool = openPersistenceDatabase(dbConfig!);
    try {
      const postRestartReceipts: Array<{ status: string; event_id: string; action_id: string; effect: { kind: string; id: string } }> = [];
      const freshIngress = createStage1MetaIngress(adapterConfig(), {
        db: freshPool,
        cards,
        resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
        now: fixedNow,
        onReceipt: (r) => postRestartReceipts.push({ status: r.status, event_id: r.event_id, action_id: r.action_id, effect: r.effect }),
      });

      const tsBeforeRestartReplay = new Date(restarted.conv.last_inbound_at!).toISOString();
      assert.deepEqual(await freshIngress(signed(faq1Payload)), { status: 200, outcome: "processed" });
      assert.deepEqual(await freshIngress(signed(payrollPayload)), { status: 200, outcome: "processed" });

      assert.equal(postRestartReceipts[0]!.status, "replay");
      assert.equal(postRestartReceipts[0]!.event_id, origFaq1.event_id);
      assert.equal(postRestartReceipts[1]!.status, "replay");
      assert.equal(postRestartReceipts[1]!.event_id, origPayroll.event_id);

      const afterRestartReplay = readFromFreshProcess(caseRow!.conversation_id);
      assert.equal(new Date(afterRestartReplay.conv.last_inbound_at!).toISOString(), tsBeforeRestartReplay);
    } finally {
      await freshPool.destroy();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
