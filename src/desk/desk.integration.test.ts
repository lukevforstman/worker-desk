// ENG-03 Staff Desk PostgreSQL Integration & Acceptance Tests (Stage 1, no AI, real PostgreSQL 18.7).
// Verifies D1–D10 and K02 desk requirements end-to-end over HTTP against disposable PostgreSQL:
//   - D7: Simple login (username === password, HttpOnly cookie, logout invalidates session)
//   - D10 / A8d / A8g / I7 / I8: Server-side RBAC on payroll & restricted_welfare + text_ref transcripts
//   - D1: Scoped Unassigned / Mine / Waiting / Resolved lists
//   - D2: Durable PostgreSQL internal notes strictly separate from worker replies
//   - D3 / A4 / A4a-d: Claim + takeover, competing claim conflict (409), explicit handback
//   - D4 / A7b-c: Per-reply outbox states, unknown reconciliation (no auto-resend), retry_of manual retry
//   - D5 / A7d: Kill Switch reusing src/core/cases/controls.ts (admin RBAC + restart durability)
//   - D6 / A10: 24-hour reply window blocks free-form reply at expiry while internal notes remain allowed
//   - D8 & D9: Release (reason required), wait, resume, resolve (frozen outcome.code enum only), reopen
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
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
  migrateTelegramRoutes,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createStage1MetaIngress } from "../integration/stage1-pipeline.ts";
import type { OutboundSender } from "../integration/outbound-dispatch.ts";
import { createDeskServer } from "./desk-server.ts";
import { ensureDeskTables, storeProtectedTranscript } from "./desk-store.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const cards = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

const inbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;
let dbConfig: Parameters<typeof openPersistenceDatabase>[0] | undefined;

class Eng03Postgres extends PostgreSqlContainer {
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

function signed(payload: unknown) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return { signatureHeader: sign(rawBody), rawBody };
}

async function apiReq(
  baseUrl: string,
  path: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json, cookie: setCookie ? setCookie.split(";")[0] : undefined };
}

async function resetDb() {
  assert.ok(db);
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await ensureDeskTables(db);
  await db.insertInto("persistence_inboxes").values(inbox).execute();
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-10T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-10T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new Eng03Postgres()
    .withDatabase("worker_desk_eng03")
    .withUsername("eng03_test")
    .withPassword(randomBytes(24).toString("hex"));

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
    max: 6,
  };
  db = openPersistenceDatabase(dbConfig);
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable ENG-03 PostgreSQL container removed.");
    }
  }
});

test("ENG-03 D7 simple login + D10/A8d/A8g server-side RBAC + protected text_ref transcript isolation", async () => {
  assert.ok(db);
  await resetDb();

  const fixedNow = new Date("2026-12-10T12:00:00.000Z");
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: () => fixedNow,
  });

  // Seed 1 restricted payroll case (SUP-02) + 1 operations case (SUP-04) + protected transcripts
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.pickup))), { status: 200, outcome: "processed" });

  const cases = await db.selectFrom("persistence_cases").selectAll().execute();
  const payrollCase = cases.find((c) => c.queue === "payroll")!;
  const opsCase = cases.find((c) => c.queue === "operations")!;
  assert.ok(payrollCase && opsCase);

  const evs = await db.selectFrom("persistence_events").selectAll().execute();
  for (const ev of evs) {
    const ref = String((ev.envelope as Record<string, unknown>).text_ref);
    const label = ev.conversation_id === payrollCase.conversation_id ? "payroll" : "operations";
    await storeProtectedTranscript(db, {
      text_ref: ref,
      conversation_id: ev.conversation_id,
      environment: ev.environment,
      body: `Protected synthetic message for ${label} case`,
      created_at: fixedNow.toISOString(),
    });
  }

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => fixedNow });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // Unauthenticated rejected 401
    assert.equal((await apiReq(baseUrl, "/api/cases")).status, 401);

    // D7 / A01: Wrong password rejected 401; local-only fallback clearly labelled as non-staging
    assert.equal((await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "wrong" } })).status, 401);
    const loginJoost = await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } });
    assert.equal(loginJoost.status, 200);
    assert.equal(loginJoost.json.auth_mode, "local_dev_fallback_not_for_staging");
    assert.ok(loginJoost.cookie);

    const loginElvijs = await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } });
    assert.equal(loginElvijs.status, 200);
    assert.ok(loginElvijs.cookie);

    // D10 / A8d / A8g: Elvijs (intake + operations only) MUST NOT list, read, or claim restricted payroll case!
    const elvijsList = await apiReq(baseUrl, "/api/cases", { cookie: loginElvijs.cookie });
    assert.equal(elvijsList.status, 200);
    const elvijsCases = elvijsList.json.cases as Array<{ case_id: string }>;
    assert.equal(elvijsCases.some((c) => c.case_id === payrollCase.case_id), false, "Payroll must be hidden from Elvijs");
    assert.equal(elvijsCases.some((c) => c.case_id === opsCase.case_id), true);

    assert.equal((await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}`, { cookie: loginElvijs.cookie })).status, 403);
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/claim`, {
        method: "POST",
        cookie: loginElvijs.cookie,
        body: { expected_version: 0 },
      })).status,
      403,
    );

    // Joost (payroll access) CAN read case detail + protected text_ref transcript
    const joostDetail = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}`, { cookie: loginJoost.cookie });
    assert.equal(joostDetail.status, 200);
    const timeline = joostDetail.json.timeline as Array<{ kind: string; body: string; text_ref?: string }>;
    const workerMsg = timeline.find((m) => m.kind === "worker");
    assert.ok(workerMsg?.text_ref && workerMsg.body.includes("Protected synthetic message"));

    // Logout revokes session
    await apiReq(baseUrl, "/api/auth/logout", { method: "POST", cookie: loginElvijs.cookie });
    assert.equal((await apiReq(baseUrl, "/api/cases", { cookie: loginElvijs.cookie })).status, 401);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("ENG-03 D1–D6, D8–D9 full PostgreSQL lifecycle: claim/takeover, conflict, release, notes, outbox unknown/retry_of, Kill Switch, 24h window, resolve (frozen enum), reopen, handback", async () => {
  assert.ok(db && dbConfig);
  await resetDb();

  let currentClock = new Date("2026-12-10T12:00:00.000Z");
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: () => currentClock,
  });

  // Seed FAQ + Payroll dispute in same conversation
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });
  const [payrollCase] = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(payrollCase);

  let staffSendAttempts = 0;
  const testSender: OutboundSender = async (req) => {
    if (req.kind === "human") {
      staffSendAttempts += 1;
      if (staffSendAttempts === 1) {
        // Simulate network/transport uncertainty on first staff reply -> shared outbox marks 'unknown' (A7b)
        throw new Error("simulated provider timeout");
      }
      return { ok: true, provider_message_id: `wamid.PROVIDER-CONFIRMED-${staffSendAttempts}` };
    }
    return { ok: true, provider_message_id: `wamid.PROVIDER-ACK-${req.reply_id.slice(0, 8)}` };
  };

  const server: Server = createDeskServer({
    db,
    environment: "local",
    inboxId: inbox.inbox_id,
    now: () => currentClock,
    outboundSender: testSender,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const elvijs = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } })).cookie!;

    // D5 Kill Switch: non-admin rejected 403; admin toggles OFF -> persisted in persistence_controls
    assert.equal(
      (await apiReq(baseUrl, "/api/controls/automation", {
        method: "POST",
        cookie: elvijs,
        body: { automation_enabled: false, expected_version: 0 },
      })).status,
      403,
    );
    const ksOff = await apiReq(baseUrl, "/api/controls/automation", {
      method: "POST",
      cookie: joost,
      body: { automation_enabled: false, expected_version: 0 },
    });
    assert.equal(ksOff.status, 200);
    assert.equal((ksOff.json.result as { automation_enabled: boolean }).automation_enabled, false);

    // D3 Claim + Takeover -> flips auto -> human, suppresses pending FAQ; stale second claim fails 409
    const claimRes = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/claim`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0 },
    });
    assert.equal(claimRes.status, 200);
    assert.equal((claimRes.json.result as { automation_state: string }).automation_state, "human");
    assert.equal((claimRes.json.result as { suppressed_reply_ids: string[] }).suppressed_reply_ids.length, 1);

    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/claim`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 0 },
      })).status,
      409,
    );

    // D8 Release (requires reason) -> open (v2), then re-claim -> claimed (v3)
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/release`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 1, reason: "" },
      })).status,
      400,
    );
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/release`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 1, reason: "Reassigning shift" },
      })).status,
      200,
    );
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/claim`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 2 },
      })).status,
      200,
    );

    // D2 Internal note persisted separately from replies
    const noteRes = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/notes`, {
      method: "POST",
      cookie: joost,
      body: { body: "Checked week 48 hours in payroll sheet." },
    });
    assert.equal(noteRes.status, 200);

    // D4 Outbox: manual staff reply allowed even while Kill Switch is OFF (A7d),
    // queued in shared outbox (persistence_effects); transport error marks 'unknown' ->
    // appears in reconciliation -> reconcile to 'failed' -> manual retry with retry_of confirmed by provider!
    const unkReply = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "We are checking your hours now." },
    });
    assert.equal(unkReply.status, 200);
    const unkObj = unkReply.json.reply as { reply_id: string; state: string; provider_message_id: string | null };
    assert.equal(unkObj.state, "unknown");
    assert.equal(unkObj.provider_message_id, null);
    const unkId = unkObj.reply_id;

    // Verify shared outbox (persistence_effects) actually holds this reply in 'unknown' state
    const outboxUnk = await db
      .selectFrom("persistence_effects")
      .selectAll()
      .where("effect_id", "=", unkId)
      .where("kind", "=", "reply")
      .executeTakeFirst();
    assert.ok(outboxUnk, "Staff reply must exist in shared persistence_effects outbox");
    assert.equal((outboxUnk.envelope as Record<string, unknown>).state, "unknown");

    const listWithUnk = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    assert.equal((listWithUnk.json.counts as { unknown_outbox: number }).unknown_outbox, 1);

    assert.equal(
      (await apiReq(baseUrl, `/api/replies/${unkId}/reconcile`, {
        method: "POST",
        cookie: joost,
        body: { resolution: "failed" },
      })).status,
      200,
    );

    const retryRes = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "We are checking your hours now.", retry_of: unkId },
    });
    assert.equal(retryRes.status, 200);
    const retryObj = retryRes.json.reply as { reply_id: string; retry_of: string; state: string; provider_message_id: string | null };
    assert.equal(retryObj.retry_of, unkId);
    assert.equal(retryObj.state, "accepted");
    assert.equal(retryObj.provider_message_id, "wamid.PROVIDER-CONFIRMED-2");

    // D6 24-hour window expiry blocks free-form staff reply (409 window_expired) while internal notes stay allowed!
    currentClock = new Date("2026-12-11T12:05:00.000Z"); // >24h after 12:00:00Z
    const expiredReply = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "Too late free-form reply" },
    });
    assert.equal(expiredReply.status, 409);
    assert.equal(expiredReply.json.error, "window_expired");
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/notes`, {
        method: "POST",
        cookie: joost,
        body: { body: "Internal note still works after 24h expiry." },
      })).status,
      200,
    );

    // D8 Wait -> Resume -> D9 Resolve (rejects free-text outcome, accepts frozen enum 'action_completed')
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/wait`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 3, next_update_due: "2026-12-11T15:00:00.000Z" },
      })).status,
      200,
    );
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/resume`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 4 },
      })).status,
      200,
    );
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/resolve`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 5, outcome_code: "free_text_not_allowed" },
      })).status,
      400,
    );
    // Before saving triage category: detail payload MUST report open_case_count=1 and category_saved=false
    const detailBeforeCat = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}`, { cookie: joost });
    assert.equal(detailBeforeCat.status, 200);
    assert.equal((detailBeforeCat.json.conversation as { open_case_count: number }).open_case_count, 1);
    assert.equal((detailBeforeCat.json.triage as { category_saved: boolean; saved_category: string | null }).category_saved, false);
    assert.equal((detailBeforeCat.json.triage as { category_saved: boolean; saved_category: string | null }).saved_category, null);

    // Resolve gate: no saved category must fail before any inference
    const noCatBlocked = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/resolve`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 5, outcome_code: "action_completed" },
    });
    assert.equal(noCatBlocked.status, 400);
    assert.equal(noCatBlocked.json.error, "resolve_gate_failed");
    assert.deepEqual(noCatBlocked.json.missing, ["category"]);

    // Save category = pay without required pay fields -> blocked on pay.period + pay.hours_disputed
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/triage`, {
        method: "PATCH",
        cookie: joost,
        body: { category: "pay" },
      })).status,
      200,
    );
    const detailAfterCat = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}`, { cookie: joost });
    assert.equal(detailAfterCat.status, 200);
    assert.equal((detailAfterCat.json.conversation as { open_case_count: number }).open_case_count, 1);
    assert.equal((detailAfterCat.json.triage as { category_saved: boolean; saved_category: string | null }).category_saved, true);
    assert.equal((detailAfterCat.json.triage as { category_saved: boolean; saved_category: string | null }).saved_category, "pay");
    const gateBlocked = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/resolve`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 5, outcome_code: "action_completed" },
    });
    assert.equal(gateBlocked.status, 400);
    assert.equal(gateBlocked.json.error, "resolve_gate_failed");
    assert.deepEqual(gateBlocked.json.missing, ["pay.period", "pay.hours_disputed"]);

    // Fill required pay intake fields -> resolve succeeds
    const payPatch = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/triage`, {
      method: "PATCH",
      cookie: joost,
      body: {
        category: "pay",
        intake_form: { period: "Week 48", hours_disputed: 4, docs_status: "received_verified" },
      },
    });
    assert.equal(payPatch.status, 200);

    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/resolve`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 5, outcome_code: "action_completed" },
      })).status,
      200,
    );

    // D1 Resolved count === 1; detail reports open_case_count === 0; D3 Explicit handback succeeds now that 0 unresolved cases remain
    const afterResolve = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    assert.equal((afterResolve.json.counts as { resolved: number }).resolved, 1);
    const detailAfterResolve = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}`, { cookie: joost });
    assert.equal(detailAfterResolve.status, 200);
    assert.equal((detailAfterResolve.json.conversation as { open_case_count: number }).open_case_count, 0);

    const hbRes = await apiReq(baseUrl, `/api/conversations/${encodeURIComponent(payrollCase.conversation_id)}/handback`, {
      method: "POST",
      cookie: joost,
      body: { expected_automation_version: 1 },
    });
    assert.equal(hbRes.status, 200);
    assert.equal((hbRes.json.result as { automation_state: string }).automation_state, "auto");

    // D8 Desktop Reopen increments reopen_count
    const reopenRes = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/reopen`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 6, reason: "Worker asked follow-up question" },
    });
    assert.equal(reopenRes.status, 200);
    assert.equal((reopenRes.json.result as { reopen_count: number }).reopen_count, 1);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("ENG-04 FAIL corrections: D10 same-conversation transcript isolation, D4 shared outbox pending without provider, D2 owner-only internal notes, and credential-free launcher logs", async () => {
  assert.ok(db && dbConfig);
  await resetDb();

  const currentClock = new Date("2026-12-10T12:00:00.000Z");
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: () => currentClock,
  });

  // 1. Create BOTH a restricted payroll case AND a permitted intake case on the EXACT SAME conversation
  const payrollFx = metaFixture(FIXTURES.missingHours);
  assert.deepEqual(await handle(signed(payrollFx)), { status: 200, outcome: "processed" });

  // Build a second message from the exact same worker/conversation that routes to intake (SUP-11)
  const intakeRaw = structuredClone(payrollFx) as {
    entry: Array<{ changes: Array<{ value: { messages: Array<{ id: string; text: { body: string } }> } }> }>;
  };
  intakeRaw.entry[0]!.changes[0]!.value.messages[0]!.id = "wamid.SYNTH-SAME-CONV-INTAKE-001";
  intakeRaw.entry[0]!.changes[0]!.value.messages[0]!.text.body = "Can someone call me about my schedule next week?";
  assert.deepEqual(await handle(signed(intakeRaw as unknown as typeof payrollFx)), { status: 200, outcome: "processed" });

  const allCases = await db.selectFrom("persistence_cases").selectAll().execute();
  const payrollCase = allCases.find((c) => c.queue === "payroll");
  const intakeCase = allCases.find((c) => c.queue === "intake");
  assert.ok(payrollCase && intakeCase, "Expected both payroll and intake cases");
  assert.equal(payrollCase.conversation_id, intakeCase.conversation_id, "Both cases must share one conversation");

  // Store distinct protected transcripts for each event
  const links = await db.selectFrom("persistence_case_events").selectAll().execute();
  const events = await db.selectFrom("persistence_events").selectAll().execute();
  const RESTRICTED_SECRET_MARKER = "RESTRICTED-PAYROLL-TRANSCRIPT-MARKER-9981";
  const INTAKE_PUBLIC_MARKER = "INTAKE-SCHEDULE-TRANSCRIPT-MARKER-1122";

  for (const ev of events) {
    const link = links.find((l) => l.event_id === ev.event_id);
    const ref = String((ev.envelope as Record<string, unknown>).text_ref);
    await storeProtectedTranscript(db, {
      text_ref: ref,
      conversation_id: ev.conversation_id,
      environment: ev.environment,
      body: link?.case_id === payrollCase.case_id ? RESTRICTED_SECRET_MARKER : INTAKE_PUBLIC_MARKER,
    });
  }

  // Start server WITHOUT outboundSender to verify D4 never fabricates 'accepted' or local provider_message_id
  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => currentClock });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const elvijs = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } })).cookie!;
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;

    // D10: Intake-only operator (elvijs) MUST NOT see restricted transcript in /api/cases preview OR /api/cases/:id detail
    const elvijsList = await apiReq(baseUrl, "/api/cases", { cookie: elvijs });
    assert.equal(elvijsList.status, 200);
    assert.equal(JSON.stringify(elvijsList.json).includes(RESTRICTED_SECRET_MARKER), false, "Restricted transcript leaked into /api/cases list");

    const elvijsIntakeDetail = await apiReq(baseUrl, `/api/cases/${intakeCase.case_id}`, { cookie: elvijs });
    assert.equal(elvijsIntakeDetail.status, 200);
    const elvijsDetailText = JSON.stringify(elvijsIntakeDetail.json);
    assert.equal(elvijsDetailText.includes(RESTRICTED_SECRET_MARKER), false, "Restricted transcript leaked via intake case on same conversation");
    assert.equal(elvijsDetailText.includes(INTAKE_PUBLIC_MARKER), true, "Permitted intake transcript should still be visible");

    // Authorized payroll operator (joost) CAN see the restricted transcript
    const joostPayrollDetail = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}`, { cookie: joost });
    assert.equal(joostPayrollDetail.status, 200);
    assert.equal(JSON.stringify(joostPayrollDetail.json).includes(RESTRICTED_SECRET_MARKER), true);

    // D2: Unclaimed case MUST reject internal note (403) with zero rows written
    const unclaimedNote = await apiReq(baseUrl, `/api/cases/${intakeCase.case_id}/notes`, {
      method: "POST",
      cookie: elvijs,
      body: { body: "Should fail because case is unclaimed" },
    });
    assert.equal(unclaimedNote.status, 403);
    const notesAfterReject = await sql<{ count: string }>`SELECT count(*) FROM desk_internal_notes WHERE case_id = ${intakeCase.case_id}`.execute(db);
    assert.equal(Number(notesAfterReject.rows[0]?.count ?? 0), 0);

    // Claim first, THEN internal note succeeds (200)
    const claimIntake = await apiReq(baseUrl, `/api/cases/${intakeCase.case_id}/claim`, {
      method: "POST",
      cookie: elvijs,
      body: { expected_version: 0 },
    });
    assert.equal(claimIntake.status, 200);

    // Non-owner (joost) cannot add internal note to case claimed by elvijs
    const nonOwnerNote = await apiReq(baseUrl, `/api/cases/${intakeCase.case_id}/notes`, {
      method: "POST",
      cookie: joost,
      body: { body: "Should fail because elvijs owns this case" },
    });
    assert.equal(nonOwnerNote.status, 403);

    const claimedNote = await apiReq(baseUrl, `/api/cases/${intakeCase.case_id}/notes`, {
      method: "POST",
      cookie: elvijs,
      body: { body: "Owner note after claim succeeds" },
    });
    assert.equal(claimedNote.status, 200);

    // D4: Without provider confirmation, staff reply MUST stay 'pending' with provider_message_id === null
    // AND MUST write a real shared outbox row in persistence_effects!
    const effectsBefore = await db.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    const staffReplyRes = await apiReq(baseUrl, `/api/cases/${intakeCase.case_id}/replies`, {
      method: "POST",
      cookie: elvijs,
      body: { body: "We will call you about next week's schedule." },
    });
    assert.equal(staffReplyRes.status, 200);
    const queuedReply = staffReplyRes.json.reply as { reply_id: string; state: string; provider_message_id: string | null };
    assert.equal(queuedReply.state, "pending", "Staff reply must NOT be recorded as accepted without provider confirmation");
    assert.equal(queuedReply.provider_message_id, null, "Staff reply must NOT invent a local provider_message_id");

    const effectsAfter = await db.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
    assert.equal(effectsAfter.length, effectsBefore.length + 1, "Staff reply must create a real row in shared persistence_effects outbox");
    const outboxRow = effectsAfter.find((e) => e.effect_id === queuedReply.reply_id);
    assert.ok(outboxRow);
    const outboxEnv = outboxRow.envelope as Record<string, unknown>;
    assert.equal(outboxEnv.kind, "human", "Staff outbox reply must use frozen reply.schema.json kind='human'");
    assert.equal(outboxEnv.case_id, intakeCase.case_id, "Human outbox reply must include case_id per reply.schema.json");
    assert.equal(outboxEnv.state, "pending");
    assert.equal(outboxEnv.provider_message_id, null);

    // 4. Redaction check: start-desk.ts must not log fixture usernames or passwords
    const launcherSrc = readFileSync(new URL("./start-desk.ts", import.meta.url), "utf8");
    const logLines = launcherSrc.split("\n").filter((l) => l.includes("console.log"));
    for (const line of logLines) {
      assert.equal(/joost|elvijs|dorine/i.test(line), false, `Launcher log line leaked credentials: ${line}`);
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Slice 2 PostgreSQL: exact chat mirror returns disclosure/start/STOP notices, safety/follow_up/faq_card/source/error, attachment metadata, deterministic order, and I7-filtered sibling_cases", async () => {
  assert.ok(db);
  await resetDb();
  await migrateTelegramRoutes(db, "up");

  const convId = "conv_tg_slice2_mirror_01";
  const workerRef = "worker:tg_slice2_mirror_01";
  const caseIntakeId = "c-s2-intake";
  const casePayrollId = "c-s2-payroll";

  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: convId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      automation_state: "auto",
      automation_version: 0,
      first_contact_disclosed_at: "2026-12-14T20:31:18.550Z",
      last_inbound_at: "2026-12-26T16:32:41.137Z",
    })
    .execute();

  // Protected Telegram route (disclosure + STOP opt-out) & /start update — raw IDs must never leak into API!
  await sql`
    INSERT INTO desk_telegram_routes
      (environment, inbox_id, worker_ref, conversation_id, telegram_chat_id, telegram_user_id,
       disclosed_at, disclosure_delivered_at, disclosure_locale, disclosure_state, opted_out_at, updated_at)
    VALUES
      ('local', ${inbox.inbox_id}, ${workerRef}, ${convId}, '999000111', '999000111',
       '2026-12-14T20:31:18.550Z', '2026-12-14T20:31:18.550Z', 'en', 'delivered', '2026-12-26T16:35:00.000Z', NOW())
  `.execute(db);
  await sql`
    INSERT INTO desk_telegram_updates
      (environment, inbox_id, update_id, dedupe_key, worker_ref, conversation_id, event_id, action_id, effect_kind, effect_id, received_at)
    VALUES
      ('local', ${inbox.inbox_id}, 42001, 'local:start:42001', ${workerRef}, ${convId}, 'start', 'start', 'start', 'start', '2026-12-14T20:31:10.000Z')
  `.execute(db);

  // Two sibling cases on the same conversation: intake (visible to elvijs & joost) + payroll (visible to joost ONLY — I7)
  await db
    .insertInto("persistence_cases")
    .values([
      {
        case_id: caseIntakeId,
        environment: "local",
        inbox_id: inbox.inbox_id,
        conversation_id: convId,
        worker_ref: workerRef,
        sup_id: "SUP-11",
        queue: "intake",
        visibility: "queue",
        severity: "routine",
        state: "open",
        assignee: null,
        version: 0,
        next_update_due: null,
        reopen_count: 0,
        created_at: "2026-12-14T20:31:18.530Z",
        updated_at: "2026-12-14T20:31:18.530Z",
        envelope: JSON.stringify({ case_id: caseIntakeId, outcome: null, history: [] }),
      },
      {
        case_id: casePayrollId,
        environment: "local",
        inbox_id: inbox.inbox_id,
        conversation_id: convId,
        worker_ref: workerRef,
        sup_id: "SUP-02",
        queue: "payroll",
        visibility: "restricted",
        severity: "time_sensitive",
        state: "open",
        assignee: null,
        version: 0,
        next_update_due: null,
        reopen_count: 0,
        created_at: "2026-12-26T16:32:41.144Z",
        updated_at: "2026-12-26T16:32:41.144Z",
        envelope: JSON.stringify({ case_id: casePayrollId, outcome: null, history: [] }),
      },
    ])
    .execute();

  // Seed attachment inbound event + safety reply + failed FAQ reply + follow_up reply
  const evAtt = "10000000-0000-4000-8000-000000000001";
  const evFaq = "10000000-0000-4000-8000-000000000002";
  const evFu = "10000000-0000-4000-8000-000000000003";
  const actAtt = "20000000-0000-4000-8000-000000000001";
  const actFaq = "20000000-0000-4000-8000-000000000002";
  const actFu = "20000000-0000-4000-8000-000000000003";

  await db
    .insertInto("persistence_events")
    .values([
      {
        event_id: evAtt,
        environment: "local",
        inbox_id: inbox.inbox_id,
        worker_ref: workerRef,
        conversation_id: convId,
        dedupe_key: "local:s2:att",
        envelope: JSON.stringify({
          event_id: evAtt,
          message_type: "image",
          attachment_present: true,
          text_ref: null,
          provider_timestamp: "2026-12-17T00:01:39.000Z",
          received_at: "2026-12-17T00:01:39.500Z",
        }),
      },
      {
        event_id: evFaq,
        environment: "local",
        inbox_id: inbox.inbox_id,
        worker_ref: workerRef,
        conversation_id: convId,
        dedupe_key: "local:s2:faq",
        envelope: JSON.stringify({
          event_id: evFaq,
          message_type: "text",
          attachment_present: false,
          text_ref: "text_ref:s2-faq",
          provider_timestamp: "2026-12-26T15:26:49.000Z",
          received_at: "2026-12-26T15:26:49.100Z",
        }),
      },
      {
        event_id: evFu,
        environment: "local",
        inbox_id: inbox.inbox_id,
        worker_ref: workerRef,
        conversation_id: convId,
        dedupe_key: "local:s2:fu",
        envelope: JSON.stringify({
          event_id: evFu,
          message_type: "text",
          attachment_present: false,
          text_ref: "text_ref:s2-fu",
          provider_timestamp: "2026-12-26T16:32:41.000Z",
          received_at: "2026-12-26T16:32:41.100Z",
        }),
      },
    ])
    .execute();

  await storeProtectedTranscript(db, { text_ref: "text_ref:s2-faq", conversation_id: convId, environment: "local", body: "Where is my payslip?" });
  await storeProtectedTranscript(db, { text_ref: "text_ref:s2-fu", conversation_id: convId, environment: "local", body: "Need help with housing." });

  await db
    .insertInto("persistence_decisions")
    .values([
      { action_id: actAtt, event_id: evAtt, envelope: JSON.stringify({ action_id: actAtt, event_id: evAtt, source: "rules", kind: "safety_route", text: "Call 112 immediately." }) },
      { action_id: actFaq, event_id: evFaq, envelope: JSON.stringify({ action_id: actFaq, event_id: evFaq, source: "rules", kind: "answer_faq", text: "Payslips are in Flexportal." }) },
      { action_id: actFu, event_id: evFu, envelope: JSON.stringify({ action_id: actFu, event_id: evFu, source: "rules", kind: "create_case", text: "Which housing location?" }) },
    ])
    .execute();

  await db
    .insertInto("persistence_case_events")
    .values([
      { case_id: caseIntakeId, event_id: evAtt, action_id: actAtt, environment: "local", inbox_id: inbox.inbox_id, worker_ref: workerRef, conversation_id: convId, created_at: "2026-12-17T00:01:39.500Z" },
      { case_id: caseIntakeId, event_id: evFu, action_id: actFu, environment: "local", inbox_id: inbox.inbox_id, worker_ref: workerRef, conversation_id: convId, created_at: "2026-12-26T16:32:41.100Z" },
    ])
    .execute();

  await db
    .insertInto("persistence_effects")
    .values([
      {
        event_id: evAtt,
        action_id: actAtt,
        kind: "reply",
        effect_id: "30000000-0000-4000-8000-000000000001",
        idempotency_key: "s2:safety",
        envelope: JSON.stringify({ reply_id: "30000000-0000-4000-8000-000000000001", kind: "safety", state: "accepted", created_at: "2026-12-17T00:01:39.000Z", case_id: caseIntakeId }),
      },
      {
        event_id: evFaq,
        action_id: actFaq,
        kind: "reply",
        effect_id: "30000000-0000-4000-8000-000000000002",
        idempotency_key: "s2:faq",
        envelope: JSON.stringify({ reply_id: "30000000-0000-4000-8000-000000000002", kind: "faq", state: "failed", error_code: "400", faq: { card_id: "FAQ-PAYSLIP-LOCATION" }, created_at: "2026-12-26T15:26:49.200Z" }),
      },
      {
        event_id: evFu,
        action_id: actFu,
        kind: "reply",
        effect_id: "30000000-0000-4000-8000-000000000003",
        idempotency_key: "s2:fu",
        envelope: JSON.stringify({ reply_id: "30000000-0000-4000-8000-000000000003", kind: "follow_up", state: "accepted", created_at: "2026-12-26T16:32:41.200Z", case_id: caseIntakeId }),
      },
    ])
    .execute();

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const elvijs = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } })).cookie!;

    const joostRes = await apiReq(baseUrl, `/api/cases/${caseIntakeId}`, { cookie: joost });
    assert.equal(joostRes.status, 200);
    const rawJoost = JSON.stringify(joostRes.json);
    assert.equal(rawJoost.includes("999000111"), false, "Raw Telegram chat/user ID must NEVER leak in case detail");

    const sibsJoost = joostRes.json.sibling_cases as Array<{ case_id: string; queue: string }>;
    assert.deepEqual(sibsJoost.map((s) => s.case_id), [caseIntakeId, casePayrollId], "Joost sees both intake and payroll sibling cases");

    // I7 RBAC: Elvijs must NOT see restricted payroll sibling case in sibling_cases!
    const elvijsRes = await apiReq(baseUrl, `/api/cases/${caseIntakeId}`, { cookie: elvijs });
    assert.equal(elvijsRes.status, 200);
    const sibsElvijs = elvijsRes.json.sibling_cases as Array<{ case_id: string }>;
    assert.deepEqual(sibsElvijs.map((s) => s.case_id), [caseIntakeId], "Elvijs must NOT see restricted payroll sibling case (I7)");

    const tl = joostRes.json.timeline as Array<Record<string, unknown>>;
    assert.ok(tl.some((m) => m.kind === "start_command" && m.body === "/start"));
    assert.ok(tl.some((m) => m.kind === "disclosure" && String(m.body).includes("Flextalent4U Worker Help")));
    assert.ok(tl.some((m) => m.kind === "worker_command" && m.body === "STOP"));
    assert.ok(tl.some((m) => m.kind === "optout" && String(m.body).includes("no longer receive")));
    assert.ok(tl.some((m) => m.kind === "worker" && m.attachment_present === true && m.message_type === "image" && m.body === ""));
    assert.ok(tl.some((m) => m.kind === "safety" && m.decision_source === "rules" && m.case_id === caseIntakeId));
    assert.ok(tl.some((m) => m.kind === "faq" && m.faq_card_id === "FAQ-PAYSLIP-LOCATION" && m.error_code === "400" && m.decision_source === "rules"));
    assert.ok(tl.some((m) => m.kind === "follow_up" && m.decision_source === "rules" && m.case_id === caseIntakeId));

    // Equal-timestamp attachment worker message MUST come strictly before its safety reply
    const attIdx = tl.findIndex((m) => m.id === `ev-${evAtt}`);
    const safetyIdx = tl.findIndex((m) => m.kind === "safety");
    assert.ok(attIdx >= 0 && safetyIdx > attIdx, "Worker event must precede same-timestamp safety reply deterministically");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Spec 002 Slice 1 (T007/T021/T025): Desk SPA routes vs 404 assets & /admin isolation, unified wait+waiting_on, and persistent desk_staff_duty across restart", async () => {
  assert.ok(db);
  await resetDb();
  const convId = "conv_tg_slice1_pg_01";
  const workerRef = "worker:tg_slice1_pg_01";
  const caseId = "40000000-0000-4000-8000-000000000001";
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: convId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      automation_state: "auto",
      automation_version: 0,
      last_inbound_at: "2026-12-26T10:00:00.000Z",
    })
    .execute();
  await db
    .insertInto("persistence_cases")
    .values({
      case_id: caseId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      conversation_id: convId,
      sup_id: "SUP-04",
      queue: "operations",
      visibility: "queue",
      severity: "routine",
      state: "open",
      assignee: null,
      version: 0,
      created_at: "2026-12-26T10:00:00.000Z",
      updated_at: "2026-12-26T10:00:00.000Z",
      next_update_due: null,
      reopen_count: 0,
      envelope: JSON.stringify({ case_id: caseId, outcome: null, history: [] }),
    })
    .execute();

  const staticDir = join(process.cwd(), "desk");
  const server1: Server = createDeskServer({
    db,
    environment: "local",
    inboxId: inbox.inbox_id,
    staticDir,
    env: { ...process.env, DESK_ADMIN_USERNAME: "synth-admin", DESK_ADMIN_PASSWORD: "synth-password-99" },
  });
  await new Promise<void>((r) => server1.listen(0, "127.0.0.1", r));
  const base1 = `http://127.0.0.1:${(server1.address() as AddressInfo).port}`;

  try {
    // T007: Explicit Desk SPA routes return 200 HTML; missing assets return 404; /admin* never falls through
    for (const spaPath of ["/", "/board", `/cases/${caseId}`, "/conversations", `/conversations/${convId}`, "/faqs", "/faqs/FAQ-PAY-DAY/en"]) {
      const r = await fetch(`${base1}${spaPath}`);
      assert.equal(r.status, 200, `SPA route ${spaPath} must return 200`);
      assert.match(r.headers.get("content-type") ?? "", /text\/html/i, `SPA route ${spaPath} must serve HTML`);
      const html = await r.text();
      assert.match(html, /id="dkApp"/, `SPA route ${spaPath} must serve desk/index.html`);
    }
    for (const missingAsset of ["/does-not-exist.js", "/missing.css", "/nope.png", "/unknown-spa-route"]) {
      const r = await fetch(`${base1}${missingAsset}`);
      assert.equal(r.status, 404, `Missing asset or unknown path ${missingAsset} must return 404`);
    }
    const adminApi = await fetch(`${base1}/api/admin/health`);
    assert.equal(adminApi.status, 401, "/api/admin/health must remain 401 unauthenticated");

    const joost = (await apiReq(base1, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const adminAsStaff = await fetch(`${base1}/admin`, { headers: { cookie: joost } });
    assert.equal(adminAsStaff.status, 403, "Staff session on /admin must remain strictly 403");

    // T021: Unified POST /api/cases/:id/wait persists waiting_on + due_at, defaults worker, rejects invalid
    const claimRes = await apiReq(base1, `/api/cases/${caseId}/claim`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0 },
    });
    assert.equal(claimRes.status, 200);
    const badWait = await apiReq(base1, `/api/cases/${caseId}/wait`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 1, waiting_on: "invalid_party" },
    });
    assert.equal(badWait.status, 400);
    assert.equal(badWait.json.error, "invalid_input");

    const targetDue = "2026-12-27T08:00:00.000Z";
    const okWait = await apiReq(base1, `/api/cases/${caseId}/wait`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 1, waiting_on: "internal", next_update_due: targetDue },
    });
    assert.equal(okWait.status, 200);
    assert.equal(okWait.json.waiting_on, "internal");
    const detailAfterWait = await apiReq(base1, `/api/cases/${caseId}`, { cookie: joost });
    assert.equal(detailAfterWait.status, 200);
    assert.equal((detailAfterWait.json.case as Record<string, unknown>).state, "waiting");
    assert.equal((detailAfterWait.json.triage as Record<string, unknown>).waiting_on, "internal");

    // T033 (Phase 9 Convergence F1): POST /api/cases/:id/resume clears waiting_on="none" and waiting_since=null
    // so resumed case leaves Waiting column and returns to Mine on the Board.
    const okResume = await apiReq(base1, `/api/cases/${caseId}/resume`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 2 },
    });
    assert.equal(okResume.status, 200);
    const detailAfterResume = await apiReq(base1, `/api/cases/${caseId}`, { cookie: joost });
    assert.equal(detailAfterResume.status, 200);
    assert.equal((detailAfterResume.json.case as Record<string, unknown>).state, "claimed");
    assert.equal((detailAfterResume.json.triage as Record<string, unknown>).waiting_on, "none");
    assert.equal((detailAfterResume.json.triage as Record<string, unknown>).waiting_since, null);
    const casesAfterResume = await apiReq(base1, "/api/cases", { cookie: joost });
    const resumedRow = (casesAfterResume.json.cases as Array<Record<string, unknown>>).find((c) => c.case_id === caseId);
    assert.equal(resumedRow?.state, "claimed");
    assert.equal(resumedRow?.waiting_on, "none");
    assert.equal(resumedRow?.waiting_since, null);

    // T025: Persistent desk_staff_duty survives fresh createDeskServer restart
    const dutyOff = await apiReq(base1, "/api/staff/duty", {
      method: "POST",
      cookie: joost,
      body: { on_duty: false },
    });
    assert.equal(dutyOff.status, 200);
    assert.equal(dutyOff.json.on_duty, false);
  } finally {
    await new Promise<void>((r) => server1.close(() => r()));
  }

  // Simulate service restart: fresh createDeskServer instance against the same PostgreSQL DB
  const server2: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, staticDir });
  await new Promise<void>((r) => server2.listen(0, "127.0.0.1", r));
  const base2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}`;
  try {
    const joost2 = (await apiReq(base2, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const casesRes = await apiReq(base2, "/api/cases", { cookie: joost2 });
    assert.equal(casesRes.status, 200);
    assert.equal(casesRes.json.staff_on_duty, false, "staff_on_duty must persist across server restart");
    const dir = casesRes.json.staff_directory as Array<{ actor: string; on_duty: boolean }>;
    const joostDir = dir.find((s) => s.actor === "staff-joost");
    assert.equal(joostDir?.on_duty, false, "staff_directory on_duty must reflect persisted PostgreSQL row");
  } finally {
    await new Promise<void>((r) => server2.close(() => r()));
  }
});

test("Audit blockers A01 & A18: staging staff auth fails closed without env secrets, accepts env passwords only, and rate-limits repeated failed logins (429)", async () => {
  assert.ok(db);
  await resetDb();
  let clockMs = Date.parse("2026-12-26T22:00:00.000Z");

  // 1. Staging with missing staff env passwords -> ALL staff logins fail closed (401)
  const srvNoSecrets: Server = createDeskServer({
    db,
    environment: "staging",
    inboxId: inbox.inbox_id,
    env: { WORKER_DESK_ENV: "staging" },
    now: () => new Date(clockMs),
  });
  await new Promise<void>((r) => srvNoSecrets.listen(0, "127.0.0.1", r));
  const baseNoSecrets = `http://127.0.0.1:${(srvNoSecrets.address() as AddressInfo).port}`;
  try {
    for (const u of ["joost", "elvijs", "dorine"]) {
      const res = await apiReq(baseNoSecrets, "/api/auth/login", {
        method: "POST",
        body: { username: u, password: u },
      });
      assert.equal(res.status, 401, `Staging must fail closed for ${u}/${u} when env password is missing`);
    }
  } finally {
    await new Promise<void>((r) => srvNoSecrets.close(() => r()));
  }

  // 2. Staging with configured staff env passwords -> rejects username===password, accepts exact env password, and applies 429 backoff
  const srvStaging: Server = createDeskServer({
    db,
    environment: "staging",
    inboxId: inbox.inbox_id,
    env: {
      WORKER_DESK_ENV: "staging",
      DESK_STAFF_PASSWORD_JOOST: "Synth-Joost-Staging-Pass-01!",
      DESK_STAFF_PASSWORD_ELVIJS: "Synth-Elvijs-Staging-Pass-02!",
      DESK_STAFF_PASSWORD_DORINE: "Synth-Dorine-Staging-Pass-03!",
    },
    now: () => new Date(clockMs),
  });
  await new Promise<void>((r) => srvStaging.listen(0, "127.0.0.1", r));
  const baseStaging = `http://127.0.0.1:${(srvStaging.address() as AddressInfo).port}`;
  try {
    // username === password MUST be rejected for every staff member
    for (const u of ["joost", "elvijs", "dorine"]) {
      const bad = await apiReq(baseStaging, "/api/auth/login", {
        method: "POST",
        body: { username: u, password: u },
      });
      assert.equal(bad.status, 401, `Staging must reject ${u}/${u}`);
    }
    // 2 more failures (total 5 from 127.0.0.1) trigger 429 rate_limited on the 6th attempt
    assert.equal((await apiReq(baseStaging, "/api/auth/login", { method: "POST", body: { username: "joost", password: "wrong-4" } })).status, 401);
    assert.equal((await apiReq(baseStaging, "/api/auth/login", { method: "POST", body: { username: "joost", password: "wrong-5" } })).status, 401);

    const rateRes = await fetch(`${baseStaging}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "Synth-Joost-Staging-Pass-01!" }),
    });
    assert.equal(rateRes.status, 429, "Must return 429 while IP is in login backoff");
    assert.ok(Number(rateRes.headers.get("retry-after")) >= 30, "429 must include Retry-After header");
    const rateJson = (await rateRes.json()) as Record<string, unknown>;
    assert.equal(rateJson.error, "rate_limited");

    // Advance injected clock past 30s backoff -> exact env passwords succeed for all 3 staff accounts
    clockMs += 31_000;
    for (const [u, p] of [
      ["joost", "Synth-Joost-Staging-Pass-01!"],
      ["elvijs", "Synth-Elvijs-Staging-Pass-02!"],
      ["dorine", "Synth-Dorine-Staging-Pass-03!"],
    ] as const) {
      const ok = await apiReq(baseStaging, "/api/auth/login", {
        method: "POST",
        body: { username: u, password: p },
      });
      assert.equal(ok.status, 200, `Staging must accept exact env password for ${u}`);
      assert.ok(ok.cookie, `Login for ${u} must issue session cookie`);
    }
  } finally {
    await new Promise<void>((r) => srvStaging.close(() => r()));
  }
});

test("Spec 006 Slice 6A (T010): bot-only & case-linked bot unknown replies, I7 RBAC, UUID guard, ^wamid. check, /api/faqs registry, /api/conversations automation_enabled", async () => {
  assert.ok(db, "Database must be initialized");
  const server: Server = createDeskServer({
    db,
    environment: "local",
    inboxId: inbox.inbox_id,
    now: () => new Date("2027-01-01T21:00:00.000Z"),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const elvijs = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } })).cookie!;

    // Seed bot-only unknown reply (pce.case_id IS NULL) AND case-linked payroll bot unknown reply
    const botOnlyConvId = "conv_tg_botonly_unk_6a";
    const botOnlyEvId = "aaaaaaaa-1111-4111-8111-000000000001";
    const botOnlyActId = "aaaaaaaa-1111-4111-8111-000000000002";
    const botOnlyEffId = "aaaaaaaa-1111-4111-8111-000000000003";

    await db.insertInto("persistence_conversations").values({
      conversation_id: botOnlyConvId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "worker:tg_botonly_unk_6a",
      automation_state: "auto",
      automation_version: 0,
      last_inbound_at: "2027-01-01T20:55:00.000Z",
    }).onConflict((oc) => oc.column("conversation_id").doNothing()).execute();

    await db.insertInto("persistence_events").values({
      event_id: botOnlyEvId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "worker:tg_botonly_unk_6a",
      conversation_id: botOnlyConvId,
      dedupe_key: `local:${inbox.inbox_id}:botonly-unk-6a`,
      envelope: JSON.stringify({ event_id: botOnlyEvId, received_at: "2027-01-01T20:55:00.000Z" }),
    }).execute();

    await db.insertInto("persistence_decisions").values({
      action_id: botOnlyActId,
      event_id: botOnlyEvId,
      envelope: JSON.stringify({
        action_id: botOnlyActId,
        event_id: botOnlyEvId,
        conversation_id: botOnlyConvId,
        source: "rules",
        kind: "answer_faq",
        text: "Approved bot FAQ reply text that timed out at Telegram.",
      }),
    }).execute();

    await db.insertInto("persistence_effects").values({
      event_id: botOnlyEvId,
      action_id: botOnlyActId,
      kind: "reply",
      effect_id: botOnlyEffId,
      idempotency_key: `bot_reply:${botOnlyEffId}`,
      envelope: JSON.stringify({
        reply_id: botOnlyEffId,
        conversation_id: botOnlyConvId,
        source_event_id: botOnlyEvId,
        action_id: botOnlyActId,
        idempotency_key: `bot_reply:${botOnlyEffId}`,
        kind: "faq",
        state: "unknown",
        provider_message_id: null,
        history: [{ state: "pending", at: "2027-01-01T20:55:00.000Z" }, { state: "unknown", at: "2027-01-01T20:55:15.000Z" }],
        created_at: "2027-01-01T20:55:00.000Z",
      }),
    }).execute();

    // Case-linked payroll bot unknown reply (visible to joost, forbidden to elvijs)
    const payConvId = "conv_tg_pay_unk_6a";
    const payCaseId = "case-pay-unk-6a";
    const payEvId = "bbbbbbbb-1111-4111-8111-000000000001";
    const payActId = "bbbbbbbb-1111-4111-8111-000000000002";
    const payEffId = "bbbbbbbb-1111-4111-8111-000000000003";

    await db.insertInto("persistence_conversations").values({
      conversation_id: payConvId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "worker:tg_pay_unk_6a",
      automation_state: "auto",
      automation_version: 0,
      last_inbound_at: "2027-01-01T20:56:00.000Z",
    }).onConflict((oc) => oc.column("conversation_id").doNothing()).execute();

    await db.insertInto("persistence_cases").values({
      case_id: payCaseId,
      conversation_id: payConvId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "worker:tg_pay_unk_6a",
      sup_id: "SUP-02",
      queue: "payroll",
      visibility: "queue",
      severity: "routine",
      state: "open",
      assignee: null,
      version: 1,
      reopen_count: 0,
      created_at: "2027-01-01T20:56:00.000Z",
      updated_at: "2027-01-01T20:56:00.000Z",
      next_update_due: null,
      envelope: JSON.stringify({ case_id: payCaseId, history: [] }),
    }).execute();

    await db.insertInto("persistence_events").values({
      event_id: payEvId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "worker:tg_pay_unk_6a",
      conversation_id: payConvId,
      dedupe_key: `local:${inbox.inbox_id}:pay-unk-6a`,
      envelope: JSON.stringify({ event_id: payEvId, received_at: "2027-01-01T20:56:00.000Z" }),
    }).execute();

    await db.insertInto("persistence_decisions").values({
      action_id: payActId,
      event_id: payEvId,
      envelope: JSON.stringify({
        action_id: payActId,
        event_id: payEvId,
        conversation_id: payConvId,
        source: "rules",
        kind: "create_case",
        text: "Payroll case notice that went unknown.",
      }),
    }).execute();

    await db.insertInto("persistence_case_events").values({
      case_id: payCaseId,
      event_id: payEvId,
      action_id: payActId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "worker:tg_pay_unk_6a",
      conversation_id: payConvId,
      created_at: "2027-01-01T20:56:00.000Z",
    }).execute();

    await db.insertInto("persistence_effects").values({
      event_id: payEvId,
      action_id: payActId,
      kind: "reply",
      effect_id: payEffId,
      idempotency_key: `bot_reply:${payEffId}`,
      envelope: JSON.stringify({
        reply_id: payEffId,
        conversation_id: payConvId,
        source_event_id: payEvId,
        action_id: payActId,
        idempotency_key: `bot_reply:${payEffId}`,
        kind: "acknowledgment",
        state: "unknown",
        provider_message_id: null,
        history: [{ state: "pending", at: "2027-01-01T20:56:00.000Z" }, { state: "unknown", at: "2027-01-01T20:56:15.000Z" }],
        created_at: "2027-01-01T20:56:00.000Z",
      }),
    }).execute();

    // 1. Joost (intake + payroll) sees BOTH bot-only AND payroll bot unknown replies + bot_only_unknown_count=1
    const joostState = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    assert.equal(joostState.status, 200);
    const jUnknown = joostState.json.unknown_replies as Array<{ reply_id: string; body: string; source: string; case_id: string | null }>;
    const botOnlyEntry = jUnknown.find((u) => u.reply_id === botOnlyEffId);
    const payEntry = jUnknown.find((u) => u.reply_id === payEffId);
    assert.ok(botOnlyEntry, "Joost must see bot-only unknown reply");
    assert.equal(botOnlyEntry.source, "bot_effect");
    assert.equal(botOnlyEntry.case_id, null);
    assert.equal(botOnlyEntry.body, "Approved bot FAQ reply text that timed out at Telegram.");
    assert.ok(payEntry, "Joost must see case-linked payroll bot unknown reply");
    const jDispatch = (joostState.json.runtime_status as { dispatch: { unknown_count: number; bot_only_unknown_count: number } }).dispatch;
    assert.ok(jDispatch.unknown_count >= 2);
    assert.equal(jDispatch.bot_only_unknown_count, 1);

    // 2. Elvijs (intake + operations, NO payroll) sees bot-only unknown, does NOT see payroll bot unknown, and gets 403 on payroll reconcile
    const elvijsState = await apiReq(baseUrl, "/api/cases", { cookie: elvijs });
    const eUnknown = elvijsState.json.unknown_replies as Array<{ reply_id: string }>;
    assert.ok(eUnknown.some((u) => u.reply_id === botOnlyEffId), "Elvijs (intake) sees bot-only unknown reply");
    assert.equal(eUnknown.some((u) => u.reply_id === payEffId), false, "Elvijs must NOT see payroll case-linked unknown reply");
    const elvijsForb = await apiReq(baseUrl, `/api/replies/${payEffId}/reconcile`, {
      method: "POST",
      cookie: elvijs,
      body: { resolution: "failed" },
    });
    assert.equal(elvijsForb.status, 403, "Elvijs must get 403 reconciling payroll-linked bot unknown reply");

    // 3. Non-UUID reply_id returns 404 (never PG 22P02 500)
    const nonUuidRes = await apiReq(baseUrl, "/api/replies/not-a-valid-uuid/reconcile", {
      method: "POST",
      cookie: joost,
      body: { resolution: "failed" },
    });
    assert.equal(nonUuidRes.status, 404, "Non-UUID reply_id must return 404, never 500");

    // 4. ^wamid\. enforcement on resolution="accepted"
    const badPmid = await apiReq(baseUrl, `/api/replies/${botOnlyEffId}/reconcile`, {
      method: "POST",
      cookie: joost,
      body: { resolution: "accepted", provider_message_id: "tg:999" },
    });
    assert.equal(badPmid.status, 400, "Non-wamid provider_message_id must return 400 invalid_input");
    assert.equal(badPmid.json.error, "invalid_input");

    // 5. Valid ^wamid\. reconciles bot-only unknown reply and clears bot_only_unknown_count to 0
    const goodRecon = await apiReq(baseUrl, `/api/replies/${botOnlyEffId}/reconcile`, {
      method: "POST",
      cookie: joost,
      body: { resolution: "accepted", provider_message_id: "wamid.tg_out_60001" },
    });
    assert.equal(goodRecon.status, 200);
    const afterRecon = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    const afterDispatch = (afterRecon.json.runtime_status as { dispatch: { bot_only_unknown_count: number } }).dispatch;
    assert.equal(afterDispatch.bot_only_unknown_count, 0, "Reconciling bot-only unknown must clear bot_only_unknown_count to 0");

    // Clean up payroll bot unknown reply too
    assert.equal(
      (await apiReq(baseUrl, `/api/replies/${payEffId}/reconcile`, { method: "POST", cookie: joost, body: { resolution: "failed" } })).status,
      200,
    );

    // B2 real PG regression: staff unknown reply (kind='human', staff_reply_trigger NOT in persistence_case_events)
    // MUST count toward unknown_count but MUST NEVER inflate bot_only_unknown_count in Desk runtime OR Admin health!
    const { collectAdminHealthSnapshot } = await import("./admin-health.ts");
    const staffUnkEvId = "cccccccc-1111-4111-8111-000000000001";
    const staffUnkActId = "cccccccc-1111-4111-8111-000000000002";
    const staffUnkEffId = "cccccccc-1111-4111-8111-000000000003";
    await db.insertInto("persistence_events").values({
      event_id: staffUnkEvId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "worker:tg_pay_unk_6a",
      conversation_id: payConvId,
      dedupe_key: `local:${inbox.inbox_id}:staff-reply-unk-b2`,
      envelope: JSON.stringify({ event_id: staffUnkEvId, kind: "staff_reply_trigger", case_id: payCaseId, received_at: "2027-01-01T20:57:00.000Z" }),
    }).execute();
    await db.insertInto("persistence_decisions").values({
      action_id: staffUnkActId,
      event_id: staffUnkEvId,
      envelope: JSON.stringify({
        action_id: staffUnkActId,
        event_id: staffUnkEvId,
        conversation_id: payConvId,
        source: "staff",
        kind: "staff_reply",
        text: "Staff human reply whose delivery went unknown.",
      }),
    }).execute();
    await db.insertInto("persistence_effects").values({
      event_id: staffUnkEvId,
      action_id: staffUnkActId,
      kind: "reply",
      effect_id: staffUnkEffId,
      idempotency_key: `staff_reply:${staffUnkEffId}`,
      envelope: JSON.stringify({
        reply_id: staffUnkEffId,
        conversation_id: payConvId,
        source_event_id: staffUnkEvId,
        case_id: payCaseId,
        action_id: staffUnkActId,
        idempotency_key: `staff_reply:${staffUnkEffId}`,
        kind: "human",
        faq: null,
        actor: "staff-joost",
        state: "unknown",
        provider_message_id: null,
        history: [{ state: "pending", source: "staff", at: "2027-01-01T20:57:00.000Z" }, { state: "unknown", source: "dispatch", at: "2027-01-01T20:57:15.000Z" }],
        created_at: "2027-01-01T20:57:00.000Z",
      }),
    }).execute();

    const b2DeskState = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    const b2DeskDispatch = (b2DeskState.json.runtime_status as { dispatch: { unknown_count: number; bot_only_unknown_count: number } }).dispatch;
    assert.ok(b2DeskDispatch.unknown_count >= 1, "Staff human unknown reply must be counted in unknown_count");
    assert.equal(b2DeskDispatch.bot_only_unknown_count, 0, "Staff human unknown reply (kind='human') must NEVER inflate Desk bot_only_unknown_count");

    const b2AdminSnap = await collectAdminHealthSnapshot({
      db,
      environment: "local",
      appRoot: process.cwd(),
      env: { WORKER_DESK_ENV: "local" },
    });
    assert.ok((b2AdminSnap.dispatch.unknown_count ?? 0) >= 1, "Staff human unknown reply must be counted in Admin unknown_count");
    assert.equal(b2AdminSnap.dispatch.bot_only_unknown_count, 0, "Staff human unknown reply (kind='human') must NEVER inflate Admin bot_only_unknown_count");

    // 6. GET /api/conversations exposes automation_enabled boolean
    const convsRes = await apiReq(baseUrl, "/api/conversations", { cookie: joost });
    assert.equal(convsRes.status, 200);
    assert.equal(typeof convsRes.json.automation_enabled, "boolean", "/api/conversations must include automation_enabled");

    // 7. GET /api/faqs exposes topic_registry_registered + allowed_topics per card
    const faqsRes = await apiReq(baseUrl, "/api/faqs", { cookie: joost });
    assert.equal(faqsRes.status, 200);
    const faqCards = faqsRes.json.cards as Array<{ intent: string; topic_registry_registered: boolean; allowed_topics: string[] }>;
    for (const fc of faqCards) {
      assert.equal(typeof fc.topic_registry_registered, "boolean");
      assert.ok(Array.isArray(fc.allowed_topics));
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Spec 006 Slice 6B (T025 PG): P4 Solved feedback surfaces cb_solved:<update_id> in timeline + Solved filter count with strict I7 RBAC and non-Telegram DB safety", async () => {
  assert.ok(db);
  await resetDb();
  const { migrateTelegramRoutes } = await import("../core/persistence/database.ts");

  const server = createDeskServer({
    db,
    environment: "local",
    inboxId: inbox.inbox_id,
    now: () => new Date("2027-01-02T11:00:00.000Z"),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const elvijs = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } })).cookie!;
    const dorine = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "dorine", password: "dorine" } })).cookie!;

    // 1. Safe non-Telegram DB without desk_telegram_updates (must still return counts.solved = 0 cleanly)
    const botConvId = "conv_tg_solved_6b_1";
    const payConvId = "conv_tg_solved_6b_pay";
    await db
      .insertInto("persistence_conversations")
      .values([
        { conversation_id: botConvId, environment: "local", inbox_id: inbox.inbox_id, worker_ref: "worker:tg_sol_1" },
        { conversation_id: payConvId, environment: "local", inbox_id: inbox.inbox_id, worker_ref: "worker:tg_sol_pay" },
      ])
      .execute();

    // Seed a payroll-only case on payConvId so only Joost sees payConvId (not Elvijs/Dorine -> I7 check!)
    const payCaseId = "dddddddd-1111-4111-8111-000000000001";
    await db
      .insertInto("persistence_cases")
      .values({
        case_id: payCaseId,
        conversation_id: payConvId,
        environment: "local",
        inbox_id: inbox.inbox_id,
        worker_ref: "worker:tg_sol_pay",
        sup_id: "SUP-02",
        queue: "payroll",
        visibility: "restricted",
        severity: "routine",
        state: "open",
        assignee: null,
        version: 0,
        next_update_due: null,
        reopen_count: 0,
        envelope: JSON.stringify({ case_id: payCaseId, state: "open" }),
        created_at: "2027-01-02T10:00:00.000Z",
        updated_at: "2027-01-02T10:05:00.000Z",
      })
      .execute();

    // Ensure non-Telegram table absence doesn't crash (drop if present from previous tests, test, then restore)
    await sql`DROP TABLE IF EXISTS desk_telegram_updates CASCADE`.execute(db);
    const noTgRes = await apiReq(baseUrl, "/api/conversations", { cookie: joost });
    assert.equal(noTgRes.status, 200);
    assert.equal((noTgRes.json.counts as { solved?: number }).solved, 0, "Missing desk_telegram_updates must return counts.solved=0");

    // 2. Restore desk_telegram_updates and seed callback_solved rows on both bot-only and payroll conversations
    await migrateTelegramRoutes(db, "up");
    await sql`
      INSERT INTO desk_telegram_updates
        (environment, inbox_id, update_id, dedupe_key, worker_ref, conversation_id, event_id, action_id, effect_kind, effect_id, received_at)
      VALUES
        ('local', ${inbox.inbox_id}, 91001, 'local:999:wamid.tgcb_sol_1', 'worker:tg_sol_1', ${botConvId},
         'callback', 'callback', 'callback_solved', 'cb_solved:91001', '2027-01-02T10:30:00.000Z'::timestamptz),
        ('local', ${inbox.inbox_id}, 91002, 'local:999:wamid.tgcb_sol_pay', 'worker:tg_sol_pay', ${payConvId},
         'callback', 'callback', 'callback_solved', 'cb_solved:91002', '2027-01-02T10:35:00.000Z'::timestamptz)
    `.execute(db);

    // Joost sees BOTH botConvId and payConvId -> counts.solved = 2
    const joostConvs = await apiReq(baseUrl, "/api/conversations", { cookie: joost });
    assert.equal(joostConvs.status, 200);
    assert.equal((joostConvs.json.counts as { solved?: number }).solved, 2);
    const joostBotItem = (joostConvs.json.conversations as Array<Record<string, unknown>>).find(
      (c) => c.conversation_id === botConvId,
    );
    assert.equal(joostBotItem?.has_solved_feedback, true);
    assert.equal(joostBotItem?.solved_at, "2027-01-02T10:30:00.000Z");

    // Elvijs & Dorine do NOT have payroll access -> I7 must scope counts.solved = 1 (never leak payConvId!)
    for (const cookie of [elvijs, dorine]) {
      const scoped = await apiReq(baseUrl, "/api/conversations", { cookie });
      assert.equal(scoped.status, 200);
      assert.equal((scoped.json.counts as { solved?: number }).solved, 1, "I7: counts.solved must exclude unauthorized payroll conversations");
      const ids = (scoped.json.conversations as Array<{ conversation_id: string }>).map((c) => c.conversation_id);
      assert.equal(ids.includes(payConvId), false);
    }

    // Detail endpoint includes redacted timeline item { id: "cb_solved:91001", kind: "callback_solved", outcome: "solved" }
    const detail = await apiReq(baseUrl, `/api/conversations/${botConvId}`, { cookie: joost });
    assert.equal(detail.status, 200);
    const tl = detail.json.timeline as Array<Record<string, unknown>>;
    const solvedEntry = tl.find((m) => m.id === "cb_solved:91001");
    assert.ok(solvedEntry, "Conversation detail timeline must include cb_solved:<update_id>");
    assert.equal(solvedEntry.kind, "callback_solved");
    assert.equal(solvedEntry.outcome, "solved");
    assert.equal(solvedEntry.at, "2027-01-02T10:30:00.000Z");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Spec 006 Slice 6C (T034 PG): GET /api/faqs/gaps enforces COALESCE(t.case_id, pce.case_id) I7 RBAC across joost/elvijs/dorine, excludes sick/restricted_welfare, and leaks 0 PII", async () => {
  assert.ok(db);
  const database = db;
  await resetDb();
  const {
    migrateCaseIntakeSessions,
    migrateClarifyingIntakePrecase,
    migrateLlmUnderstandingTraces,
    migrateClassifierPrecisionAndPpeIntake,
  } = await import("../core/persistence/database.ts");
  await migrateCaseIntakeSessions(database, "up");
  await migrateClarifyingIntakePrecase(database, "up");
  await migrateLlmUnderstandingTraces(database, "up");
  await migrateClassifierPrecisionAndPpeIntake(database, "up");

  const server = createDeskServer({
    db: database,
    environment: "local",
    inboxId: inbox.inbox_id,
    env: {
      DESK_ADMIN_USERNAME: "deskadmin",
      DESK_ADMIN_PASSWORD: "test-admin-password-6c",
    },
    now: () => new Date("2027-01-02T12:00:00.000Z"),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const elvijs = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } })).cookie!;
    const dorine = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "dorine", password: "dorine" } })).cookie!;
    const admin = (
      await apiReq(baseUrl, "/api/auth/login", {
        method: "POST",
        body: { username: "deskadmin", password: "test-admin-password-6c" },
      })
    ).cookie!;

    // Auth & method boundaries
    assert.equal((await apiReq(baseUrl, "/api/faqs/gaps")).status, 401);
    assert.equal((await apiReq(baseUrl, "/api/faqs/gaps", { cookie: admin })).status, 403);
    assert.equal((await apiReq(baseUrl, "/api/faqs/gaps", { method: "POST", cookie: joost, body: {} })).status, 404);

    // Seed conversations, events, decisions, cases, case_events, and redacted llm_understanding_traces
    const seedCaseAndTrace = async (opts: {
      tag: string;
      topic: string;
      reasonCode: string;
      riskFlags?: string[];
      correctionDetected?: boolean;
      queue: "intake" | "operations" | "payroll" | "safety" | "restricted_welfare" | null;
      linkViaCaseEventOnly?: boolean;
      at: string;
    }) => {
      const convId = `conv_gap_${opts.tag}`;
      const evId = `eeeeeeee-0000-4000-8000-${opts.tag.padStart(12, "0")}`;
      const actId = `dddddddd-0000-4000-8000-${opts.tag.padStart(12, "0")}`;
      const traceId = `ffffffff-0000-4000-8000-${opts.tag.padStart(12, "0")}`;
      const caseId = opts.queue ? `cccccccc-0000-4000-8000-${opts.tag.padStart(12, "0")}` : null;
      await database
        .insertInto("persistence_conversations")
        .values({ conversation_id: convId, environment: "local", inbox_id: inbox.inbox_id, worker_ref: `worker:gap_${opts.tag}` })
        .onConflict((oc) => oc.doNothing())
        .execute();
      await database
        .insertInto("persistence_events")
        .values({
          event_id: evId,
          environment: "local",
          inbox_id: inbox.inbox_id,
          worker_ref: `worker:gap_${opts.tag}`,
          conversation_id: convId,
          dedupe_key: `local:999:wamid.GAP_${opts.tag}`,
          envelope: JSON.stringify({ event_id: evId, received_at: opts.at }),
        })
        .execute();
      if (caseId && opts.queue) {
        await database
          .insertInto("persistence_decisions")
          .values({
            action_id: actId,
            event_id: evId,
            envelope: JSON.stringify({ action_id: actId, event_id: evId, conversation_id: convId, kind: "create_case" }),
          })
          .execute();
        await database
          .insertInto("persistence_cases")
          .values({
            case_id: caseId,
            conversation_id: convId,
            environment: "local",
            inbox_id: inbox.inbox_id,
            worker_ref: `worker:gap_${opts.tag}`,
            sup_id: opts.queue === "payroll" ? "SUP-02" : opts.queue === "safety" ? "SUP-12" : opts.queue === "restricted_welfare" ? "SUP-08" : "SUP-06",
            queue: opts.queue,
            visibility: opts.queue === "payroll" || opts.queue === "restricted_welfare" ? "restricted" : "queue",
            severity: opts.queue === "safety" ? "urgent" : "routine",
            state: "open",
            assignee: null,
            version: 0,
            next_update_due: null,
            reopen_count: 0,
            envelope: JSON.stringify({ case_id: caseId, state: "open" }),
            created_at: opts.at,
            updated_at: opts.at,
          })
          .execute();
        await database
          .insertInto("persistence_case_events")
          .values({
            environment: "local",
            inbox_id: inbox.inbox_id,
            worker_ref: `worker:gap_${opts.tag}`,
            conversation_id: convId,
            case_id: caseId,
            event_id: evId,
            action_id: actId,
            created_at: opts.at,
          })
          .execute();
      }
      await sql`
        INSERT INTO llm_understanding_traces
          (trace_id, event_id, conversation_id, case_id, environment, mode, stage, provider, model,
           msg_type, topic, card_id, needs_intake, intake_question_id, language, risk_flags,
           reason_code, confidence, correction_detected, applied, final_outcome, error_code, latency_ms, created_at)
        VALUES (
          ${traceId}::uuid, ${evId}::uuid, ${convId}, ${opts.linkViaCaseEventOnly ? null : caseId},
          'local', 'on', 'initial', 'ollama', 'qwen3:8b',
          'unknown', ${opts.topic}, NULL, false, NULL, 'en', ${sql.val(opts.riskFlags ?? [])}::text[],
          ${opts.reasonCode}, 0.450, ${opts.correctionDetected === true}, false, 'fallback', NULL, 250, ${opts.at}::timestamptz
        )
      `.execute(database);
    };

    // 1. PPE linked via t.case_id (operations) — 2 occurrences, 1 with correction_detected
    await seedCaseAndTrace({ tag: "1", topic: "ppe", reasonCode: "no_matching_card", queue: "operations", at: "2027-01-02T11:00:00.000Z" });
    await seedCaseAndTrace({ tag: "2", topic: "ppe", reasonCode: "no_matching_card", queue: "operations", correctionDetected: true, at: "2027-01-02T11:05:00.000Z" });
    // 2. Pay linked ONLY via persistence_case_events (t.case_id = NULL, pce.case_id = payroll)
    await seedCaseAndTrace({ tag: "3", topic: "pay", reasonCode: "low_confidence", queue: "payroll", linkViaCaseEventOnly: true, at: "2027-01-02T11:10:00.000Z" });
    // 3. Safety linked to safety queue
    await seedCaseAndTrace({ tag: "4", topic: "safety", reasonCode: "topic_card_mismatch", queue: "safety", at: "2027-01-02T11:15:00.000Z" });
    // 4. Restricted / sick — MUST ALWAYS BE EXCLUDED even for Dorine!
    await seedCaseAndTrace({ tag: "5", topic: "sick", reasonCode: "no_matching_card", queue: "restricted_welfare", at: "2027-01-02T11:20:00.000Z" });
    await seedCaseAndTrace({ tag: "6", topic: "other", reasonCode: "no_matching_card", riskFlags: ["sick_medical"], queue: "intake", at: "2027-01-02T11:25:00.000Z" });
    await seedCaseAndTrace({ tag: "7", topic: "housing", reasonCode: "no_matching_card", queue: "restricted_welfare", at: "2027-01-02T11:30:00.000Z" });
    // 5. Unlinked (COALESCE(t.case_id, pce.case_id) IS NULL) -> intake-gated
    await seedCaseAndTrace({ tag: "8", topic: "other", reasonCode: "out_of_scope_topic", queue: null, at: "2027-01-02T11:35:00.000Z" });

    // Joost (intake, operations, payroll, safety): sees ppe (2, corr 1), pay (1), safety (1), unlinked other (1); ZERO sick/restricted_welfare!
    const jRes = await apiReq(baseUrl, "/api/faqs/gaps", { cookie: joost });
    assert.equal(jRes.status, 200);
    assert.equal(jRes.json.excluded_restricted, true);
    const jGaps = jRes.json.gaps as Array<{ topic: string; reason_code: string; occurrence_count: number; correction_count: number; last_seen_at: string }>;
    const jPpe = jGaps.find((g) => g.topic === "ppe" && g.reason_code === "no_matching_card");
    assert.ok(jPpe);
    assert.equal(jPpe.occurrence_count, 2);
    assert.equal(jPpe.correction_count, 1);
    assert.ok(jGaps.some((g) => g.topic === "pay" && g.reason_code === "low_confidence"), "Joost must see payroll gap resolved via pce.case_id");
    assert.ok(jGaps.some((g) => g.topic === "safety" && g.reason_code === "topic_card_mismatch"), "Joost must see safety gap");
    assert.ok(jGaps.some((g) => g.topic === "other" && g.reason_code === "out_of_scope_topic"), "Joost must see unlinked intake gap");
    assert.equal(jGaps.some((g) => g.topic === "sick" || g.topic === "housing"), false, "Sick/sick_medical/restricted_welfare must NEVER appear");
    const jDump = JSON.stringify(jRes.json);
    assert.equal(jDump.includes("worker:gap_"), false, "Zero worker_ref in FAQ gaps payload");
    assert.equal(jDump.includes("conv_gap_"), false, "Zero conversation_id in FAQ gaps payload");
    assert.equal(jDump.includes("cccccccc-"), false, "Zero case_id in FAQ gaps payload");

    // Elvijs & Dorine: see ONLY ppe + unlinked other; ZERO pay, ZERO safety, ZERO sick/restricted_welfare!
    for (const [label, cookie] of [["elvijs", elvijs], ["dorine", dorine]] as const) {
      const r = await apiReq(baseUrl, "/api/faqs/gaps", { cookie });
      assert.equal(r.status, 200);
      assert.equal(r.json.excluded_restricted, true);
      const gaps = r.json.gaps as Array<{ topic: string; reason_code: string }>;
      assert.ok(gaps.some((g) => g.topic === "ppe"), `${label} must see operations ppe gap`);
      assert.ok(gaps.some((g) => g.topic === "other" && g.reason_code === "out_of_scope_topic"), `${label} must see unlinked intake gap`);
      assert.equal(gaps.some((g) => g.topic === "pay"), false, `${label} must NEVER see payroll gap`);
      assert.equal(gaps.some((g) => g.topic === "safety"), false, `${label} must NEVER see safety gap`);
      assert.equal(gaps.some((g) => g.topic === "sick" || g.topic === "housing"), false, `${label} must NEVER see sick/restricted_welfare gap`);
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Slice 6C live blocker PG regression: hidden restricted open case truth across all endpoints, last-case close -> explicit handback -> Bot answering -> PPE starts INTAKE-PPE-V1", async () => {
  assert.ok(db);
  const database = db;
  await resetDb();
  const {
    migrateCaseIntakeSessions,
    migrateClarifyingIntakePrecase,
    migrateLlmUnderstandingTraces,
    migrateClassifierPrecisionAndPpeIntake,
  } = await import("../core/persistence/database.ts");
  const { createStage1InboundSink } = await import("../integration/stage1-pipeline.ts");
  const { APPROVED_INTAKE_CARDS } = await import("../core/intake/intake-cards.ts");
  await migrateCaseIntakeSessions(database, "up");
  await migrateClarifyingIntakePrecase(database, "up");
  await migrateLlmUnderstandingTraces(database, "up");
  await migrateClassifierPrecisionAndPpeIntake(database, "up");

  let nowRef = new Date("2027-01-02T14:30:00.000Z");
  const server = createDeskServer({
    db: database,
    environment: "local",
    inboxId: inbox.inbox_id,
    now: () => nowRef,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const dorine = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "dorine", password: "dorine" } })).cookie!;

    const convId = "conv_tg_live_blocker_6c";
    const workerRef = "worker:tg_live_blocker_6c";
    const sickCaseId = "11111111-1111-4111-8111-000000000001";
    const opsCaseId = "22222222-2222-4222-8222-000000000002";

    await database
      .insertInto("persistence_conversations")
      .values({
        conversation_id: convId,
        environment: "local",
        inbox_id: inbox.inbox_id,
        worker_ref: workerRef,
        automation_state: "human",
        automation_version: 5,
      })
      .execute();

    for (const [caseId, supId, queue, visibility] of [
      [sickCaseId, "SUP-08", "restricted_welfare", "restricted"],
      [opsCaseId, "SUP-06", "operations", "queue"],
    ] as const) {
      const assignee = queue === "restricted_welfare" ? "staff-dorine" : "staff-joost";
      await database
        .insertInto("persistence_cases")
        .values({
          case_id: caseId,
          conversation_id: convId,
          environment: "local",
          inbox_id: inbox.inbox_id,
          worker_ref: workerRef,
          sup_id: supId,
          queue,
          visibility,
          severity: "routine",
          state: "claimed",
          assignee,
          version: 1,
          next_update_due: null,
          reopen_count: 0,
          envelope: JSON.stringify({
            case_id: caseId,
            conversation_id: convId,
            environment: "local",
            inbox_id: inbox.inbox_id,
            worker_ref: workerRef,
            sup_id: supId,
            queue,
            visibility,
            severity: "routine",
            state: "claimed",
            assignee,
            version: 1,
            next_update_due: null,
            reopen_count: 0,
            outcome: null,
            source_event_ids: [],
            history: [{ from: "open", to: "claimed", actor: assignee, at: "2027-01-02T14:25:00.000Z" }],
            created_at: "2027-01-02T14:18:00.000Z",
            updated_at: "2027-01-02T14:25:00.000Z",
          }),
          created_at: "2027-01-02T14:18:00.000Z",
          updated_at: "2027-01-02T14:25:00.000Z",
        })
        .execute();
    }

    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${opsCaseId}/triage`, { method: "PATCH", cookie: joost, body: { category: "intake" } })).status,
      200,
    );
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${sickCaseId}/triage`, { method: "PATCH", cookie: dorine, body: { category: "intake" } })).status,
      200,
    );

    // 1. Joost (no restricted_welfare) MUST get consistent open_case_count=2, visible=1, hidden=1 across ALL 3 endpoints!
    const jCaseDetail = await apiReq(baseUrl, `/api/cases/${opsCaseId}`, { cookie: joost });
    assert.equal(jCaseDetail.status, 200);
    const jCaseConv = jCaseDetail.json.conversation as Record<string, unknown>;
    assert.equal(jCaseConv.open_case_count, 2);
    assert.equal(jCaseConv.visible_open_case_count, 1);
    assert.equal(jCaseConv.hidden_open_case_count, 1);

    const jConvList = await apiReq(baseUrl, "/api/conversations", { cookie: joost });
    const jListItem = (jConvList.json.conversations as Array<Record<string, unknown>>).find((c) => c.conversation_id === convId);
    assert.ok(jListItem);
    assert.equal(jListItem.open_case_count, 2, "GET /api/conversations list open_case_count must match detail/handback truth");
    assert.equal(jListItem.visible_open_case_count, 1);
    assert.equal(jListItem.hidden_open_case_count, 1);

    const jConvDetail = await apiReq(baseUrl, `/api/conversations/${convId}`, { cookie: joost });
    const jDetailConv = jConvDetail.json.conversation as Record<string, unknown>;
    assert.equal(jDetailConv.open_case_count, 2);
    assert.equal(jDetailConv.visible_open_case_count, 1);
    assert.equal(jDetailConv.hidden_open_case_count, 1);

    // 2. Joost closes SUP-06 -> open_case_count=1, visible=0, hidden=1; handback MUST remain blocked (409, I4/I7!)
    const resOps = await apiReq(baseUrl, `/api/cases/${opsCaseId}/resolve`, {
      method: "POST",
      cookie: joost,
      body: { expected_version: 1, outcome_code: "action_completed" },
    });
    assert.equal(resOps.status, 200);
    const hbBlocked = await apiReq(baseUrl, `/api/conversations/${convId}/handback`, {
      method: "POST",
      cookie: joost,
      body: { expected_automation_version: 5 },
    });
    assert.equal(hbBlocked.status, 409);

    // 3. Dorine closes last open case (SUP-08) -> open_case_count=0 everywhere, automation_state still 'human'
    const resSick = await apiReq(baseUrl, `/api/cases/${sickCaseId}/resolve`, {
      method: "POST",
      cookie: dorine,
      body: { expected_version: 1, outcome_code: "action_completed" },
    });
    assert.equal(resSick.status, 200);

    const afterAllClosed = await apiReq(baseUrl, `/api/conversations/${convId}`, { cookie: joost });
    const convReady = afterAllClosed.json.conversation as Record<string, unknown>;
    assert.equal(convReady.open_case_count, 0);
    assert.equal(convReady.visible_open_case_count, 0);
    assert.equal(convReady.hidden_open_case_count, 0);
    assert.equal(convReady.automation_state, "human");

    // 4. Explicit handback now succeeds -> automation_state='auto' (Bot answering!)
    const hbOk = await apiReq(baseUrl, `/api/conversations/${convId}/handback`, {
      method: "POST",
      cookie: joost,
      body: { expected_automation_version: 5 },
    });
    assert.equal(hbOk.status, 200);

    const afterHandback = await apiReq(baseUrl, `/api/conversations/${convId}`, { cookie: joost });
    const convAuto = afterHandback.json.conversation as Record<string, unknown>;
    assert.equal(convAuto.automation_state, "auto");
    assert.equal(convAuto.open_case_count, 0);

    // 5. Next PPE message now opens SUP-06 AND starts INTAKE-PPE-V1 Q1 reply cleanly!
    nowRef = new Date("2027-01-02T14:35:00.000Z");
    const sink = createStage1InboundSink({
      db: database,
      cards: [],
      intakeEnabled: true,
      classifier: {
        mode: "on",
        provider: {
          name: "ollama:qwen3:8b",
          async classify() {
            return {
              type: "unknown",
              topic: "other",
              card_id: null,
              needs_intake: false,
              intake_question_id: null,
              language: "en",
              risk_flags: [],
              reason_code: "no_matching_card",
              confidence: 0.4,
            };
          },
        },
      },
      resolveContext: () => ({ locale: "en", automation: "auto", firstContact: false }),
      now: () => nowRef,
    });
    const evId = "33333333-3333-4333-8333-000000000003";
    const receipt = await sink({
      event: {
        event_id: evId,
        environment: "local",
        inbox_id: inbox.inbox_id,
        provider: "meta_cloud_api",
        provider_account_id: inbox.provider_account_id,
        provider_message_id: "wamid.PPE_AFTER_HB_1",
        dedupe_key: `local:${inbox.phone_number_id}:wamid.PPE_AFTER_HB_1`,
        signature_verified: true,
        worker_ref: workerRef,
        conversation_id: convId,
        message_type: "text",
        attachment_present: false,
        text_ref: "text_ref:ppe_after_hb_1",
        locale_hint: "en",
        provider_timestamp: nowRef.toISOString(),
        received_at: nowRef.toISOString(),
      },
      transcript: { text_ref: "text_ref:ppe_after_hb_1", body: "I need safety shoes and a helmet for my shift" },
    });
    assert.equal(receipt?.effect.kind, "case");
    const ppeSession = await database
      .selectFrom("case_intake_sessions")
      .selectAll()
      .where("conversation_id", "=", convId)
      .where("status", "=", "active")
      .executeTakeFirst();
    assert.ok(ppeSession, "After handback to Bot answering, PPE message MUST start active INTAKE-PPE-V1 session");
    assert.equal(ppeSession.card_id, "INTAKE-PPE-V1");
    assert.equal(ppeSession.topic, "ppe");
    const ppeReplyDecision = await database
      .selectFrom("persistence_decisions")
      .select(["envelope"])
      .where("event_id", "=", evId)
      .executeTakeFirstOrThrow();
    const ppeCard = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-PPE-V1")!;
    assert.equal((ppeReplyDecision.envelope as { text?: string }).text, ppeCard.questions[0]!.prompt);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
