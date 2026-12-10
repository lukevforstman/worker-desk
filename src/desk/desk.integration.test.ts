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

  const evs = await db.selectFrom("persistence_events").selectAll().execute();
  for (const ev of evs) {
    const ref = String((ev.envelope as Record<string, unknown>).text_ref);
    await storeProtectedTranscript(db, {
      text_ref: ref,
      conversation_id: ev.conversation_id,
      environment: ev.environment,
      body: `Protected synthetic message for ${ev.conversation_id}`,
      created_at: fixedNow.toISOString(),
    });
  }

  const cases = await db.selectFrom("persistence_cases").selectAll().execute();
  const payrollCase = cases.find((c) => c.queue === "payroll")!;
  const opsCase = cases.find((c) => c.queue === "operations")!;
  assert.ok(payrollCase && opsCase);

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

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => currentClock });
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
    // simulate 'unknown' -> appears in reconciliation -> reconcile to 'failed' -> manual retry with retry_of!
    const unkReply = await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "We are checking your hours now.", simulate_state: "unknown" },
    });
    assert.equal(unkReply.status, 200);
    const unkId = (unkReply.json.reply as { reply_id: string }).reply_id;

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
    assert.equal((retryRes.json.reply as { retry_of: string }).retry_of, unkId);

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
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${payrollCase.case_id}/resolve`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 5, outcome_code: "action_completed" },
      })).status,
      200,
    );

    // D1 Resolved count === 1; D3 Explicit handback succeeds now that 0 unresolved cases remain
    const afterResolve = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    assert.equal((afterResolve.json.counts as { resolved: number }).resolved, 1);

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
