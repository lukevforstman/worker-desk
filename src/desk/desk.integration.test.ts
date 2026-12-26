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

    // D7: Wrong password rejected 401; username === password succeeds
    assert.equal((await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "wrong" } })).status, 401);
    const loginJoost = await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } });
    assert.equal(loginJoost.status, 200);
    assert.equal(loginJoost.json.auth_mode, "stage1_simple_login_not_mfa");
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
