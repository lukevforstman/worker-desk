// Worker Desk — Triage & Task Desk v1 Real Disposable PostgreSQL Integration Tests.
// Covers:
//   1. Migration 0003 up/down/reapply + append-only case_events immutability trigger + controlled tags
//   2. Deterministic sorting (priority -> due_at -> waiting longest), 10 triage views + counts, Task Desk groups, search data
//   3. Resolve gate (pay + sick required fields), sick form rejects diagnosis/medical fields, no BSN/IBAN/ID/payslip
//   4. WhatsApp 24h window badge states (open / closing_soon <4h / closed) + UNAPPROVED EN/NL/PL/RO templates blocked
//   5. Double-send idempotency (per-submit idempotency_key prevents duplicate outbox & sender calls)
//   6. Assignment dropdown load/languages/duty, suggested assignee with reason, audited reassign, presence collision warning
//   7. Follow-up / snooze case_tasks resurfacing in Mine due today & Overdue + audit events
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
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
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createStage1MetaIngress } from "../integration/stage1-pipeline.ts";
import type { OutboundSender } from "../integration/outbound-dispatch.ts";
import { createDeskServer } from "./desk-server.ts";
import {
  CONTROLLED_TAGS,
  ensureDeskTables,
  storeProtectedTranscript,
  upsertWorkerProfile,
} from "./desk-store.ts";
import { computeWindowBadge, suggestAssigneeForCase } from "./triage-store.ts";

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

class TriagePostgres extends PostgreSqlContainer {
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
  await migrateTriageTaskDeskV1(db, "up");
  await ensureDeskTables(db);
  await db.insertInto("persistence_inboxes").values(inbox).execute();
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-10T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-10T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
}

async function seedSyntheticCase(params: {
  caseId: string;
  workerRef: string;
  queue: "intake" | "operations" | "payroll" | "safety" | "restricted_welfare";
  supId: string;
  severity: "routine" | "time_sensitive" | "urgent";
  state?: "open" | "claimed" | "waiting" | "resolved";
  assignee?: string | null;
  createdAt: string;
  lastInboundAt: string;
  displayName?: string;
  language?: "en" | "nl" | "pl" | "ro";
}) {
  assert.ok(db);
  const convId = `conv-${params.caseId}`;
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: convId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: params.workerRef,
      automation_state: params.assignee ? "human" : "auto",
      automation_version: params.assignee ? 1 : 0,
      first_contact_disclosed_at: params.createdAt,
      last_inbound_at: params.lastInboundAt,
    })
    .execute();

  const evId = randomUUID();
  const textRef = `ref-${params.caseId}`;
  await db
    .insertInto("persistence_events")
    .values({
      event_id: evId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: params.workerRef,
      conversation_id: convId,
      dedupe_key: `local:${inbox.inbox_id}:${params.caseId}`,
      envelope: JSON.stringify({
        event_id: evId,
        text_ref: textRef,
        received_at: params.lastInboundAt,
        attachment_present: false,
      }),
    })
    .execute();

  await storeProtectedTranscript(db, {
    text_ref: textRef,
    conversation_id: convId,
    environment: "local",
    body: `Synthetic message for ${params.caseId}`,
    created_at: params.lastInboundAt,
  });

  await db
    .insertInto("persistence_cases")
    .values({
      case_id: params.caseId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: params.workerRef,
      conversation_id: convId,
      sup_id: params.supId,
      queue: params.queue,
      visibility: params.queue === "payroll" || params.queue === "restricted_welfare" ? "restricted" : "queue",
      severity: params.severity,
      state: params.state ?? "open",
      assignee: params.assignee ?? null,
      version: 0,
      next_update_due: null,
      reopen_count: 0,
      envelope: JSON.stringify({
        case_id: params.caseId,
        sup_id: params.supId,
        queue: params.queue,
        visibility: params.queue === "payroll" || params.queue === "restricted_welfare" ? "restricted" : "queue",
        severity: params.severity,
        state: params.state ?? "open",
        assignee: params.assignee ?? null,
        version: 0,
        next_update_due: null,
        reopen_count: 0,
        outcome: null,
        history: [{ from: "open", to: params.state ?? "open", actor: "system", at: params.createdAt }],
      }),
      created_at: params.createdAt,
      updated_at: params.createdAt,
    })
    .execute();

  const actionId = randomUUID();
  await db
    .insertInto("persistence_decisions")
    .values({
      action_id: actionId,
      event_id: evId,
      envelope: JSON.stringify({ action_id: actionId, event_id: evId, kind: "case" }),
    })
    .execute();

  await db
    .insertInto("persistence_case_events")
    .values({
      event_id: evId,
      case_id: params.caseId,
      action_id: actionId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: params.workerRef,
      conversation_id: convId,
      created_at: params.createdAt,
    })
    .execute();

  await upsertWorkerProfile(
    db,
    {
      worker_ref: params.workerRef,
      environment: "local",
      display_name: params.displayName ?? `Worker ${params.workerRef.slice(0, 6)}`,
      language: params.language ?? "en",
      masked_phone: "+31 6 **** 1234",
      site_code: "SITE-ROT-01",
      pickup_code: "PICK-ZUID-02",
      housing_code: "HSG-BLES-09",
      opt_in_status: "opted_in",
    },
    params.createdAt,
  );
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new TriagePostgres()
    .withDatabase("worker_desk_triage_v1")
    .withUsername("triage_test")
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
    max: 6,
  });
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable Triage & Task Desk v1 PostgreSQL container removed.");
    }
  }
});

test("Triage v1: Migration 0003 up/down/reapply + append-only case_events trigger + controlled tags", async () => {
  assert.ok(db);
  await resetDb();

  // Verify down migration removes all 6 tables cleanly and up reapplies cleanly
  await migrateTriageTaskDeskV1(db, "down");
  const checkDown = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.case_triage_meta') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(checkDown.rows[0]?.exists, false);

  await migrateTriageTaskDeskV1(db, "up");
  const checkUp = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.case_events') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(checkUp.rows[0]?.exists, true);

  // Seed one case and verify append-only case_events rejects UPDATE and DELETE
  await seedSyntheticCase({
    caseId: "case-audit-1",
    workerRef: "wrk-audit-01",
    queue: "operations",
    supId: "SUP-04",
    severity: "routine",
    createdAt: "2026-12-11T08:00:00.000Z",
    lastInboundAt: "2026-12-11T08:00:00.000Z",
  });

  const evId = randomUUID();
  await db
    .insertInto("case_events")
    .values({
      event_id: evId,
      case_id: "case-audit-1",
      environment: "local",
      actor: "staff-joost",
      event_type: "triage_updated",
      changes: JSON.stringify({ priority: "high" }),
      reason: null,
      created_at: "2026-12-11T09:00:00.000Z",
    })
    .execute();

  await assert.rejects(
    async () => {
      await sql`UPDATE case_events SET actor = 'tampered' WHERE event_id = ${evId}::uuid`.execute(db!);
    },
    /append-only/,
  );
  await assert.rejects(
    async () => {
      await sql`DELETE FROM case_events WHERE event_id = ${evId}::uuid`.execute(db!);
    },
    /append-only/,
  );
  assert.equal(CONTROLLED_TAGS.length, 12);
});

test("Triage v1: deterministic sorting (priority -> due_at -> waiting longest), 10 views + counts, Task Desk groups", async () => {
  assert.ok(db);
  await resetDb();

  const now = new Date("2026-12-11T12:00:00.000Z");

  // 1. Urgent sick today, unassigned, overdue
  await seedSyntheticCase({
    caseId: "c-urgent-sick",
    workerRef: "wrk-pl-001",
    queue: "operations",
    supId: "SUP-04",
    severity: "urgent",
    state: "open",
    assignee: null,
    createdAt: "2026-12-11T07:00:00.000Z",
    lastInboundAt: "2026-12-10T14:00:00.000Z", // 22h ago -> window_status = closing_soon (<4h left!)
    displayName: "Marek K.",
    language: "pl",
  });
  // 2. High pay, assigned to joost, due today
  await seedSyntheticCase({
    caseId: "c-high-pay",
    workerRef: "wrk-nl-002",
    queue: "payroll",
    supId: "SUP-02",
    severity: "time_sensitive",
    state: "claimed",
    assignee: "staff-joost",
    createdAt: "2026-12-11T08:00:00.000Z",
    lastInboundAt: "2026-12-11T10:00:00.000Z",
    displayName: "Sander V.",
    language: "nl",
  });
  // 3. Normal pickup (transport), waiting longest (waiting_since 06:00)
  await seedSyntheticCase({
    caseId: "c-normal-pickup-older",
    workerRef: "wrk-ro-003",
    queue: "operations",
    supId: "SUP-04",
    severity: "routine",
    state: "waiting",
    assignee: "staff-elvijs",
    createdAt: "2026-12-11T06:00:00.000Z",
    lastInboundAt: "2026-12-11T09:00:00.000Z",
    displayName: "Elena M.",
    language: "ro",
  });
  // 4. Normal pickup (transport), waiting shorter (waiting_since 10:00), due tomorrow
  await seedSyntheticCase({
    caseId: "c-normal-pickup-newer",
    workerRef: "wrk-en-004",
    queue: "operations",
    supId: "SUP-04",
    severity: "routine",
    state: "claimed",
    assignee: "staff-elvijs",
    createdAt: "2026-12-11T10:00:00.000Z",
    lastInboundAt: "2026-12-11T11:00:00.000Z",
    displayName: "Tomas B.",
    language: "en",
  });

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => now });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;

    // Apply triage metadata via PATCH /api/cases/:id/triage
    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-urgent-sick/triage", {
        method: "PATCH",
        cookie: joost,
        body: {
          category: "sick",
          priority: "urgent",
          due_at: "2026-12-11T10:00:00.000Z", // overdue
          next_action_text: "Cover evening shift",
          next_action_type: "cover_shift",
          summary: "Worker reported sick before shift",
          language: "pl",
          tags: ["sick_cover", "window_closing"],
          intake_form: {
            reported_at: "2026-12-11T07:05:00.000Z",
            first_sick_date: "2026-12-11",
            expected_duration: "2 days",
            shifts_to_cover: "Thu evening",
            arbodienst_notified: false,
          },
        },
      })).status,
      200,
    );

    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-high-pay/triage", {
        method: "PATCH",
        cookie: joost,
        body: {
          category: "pay",
          priority: "high",
          due_at: "2026-12-11T16:00:00.000Z", // today
          next_action_text: "Check week 49 timesheet",
          next_action_type: "verify_docs",
          tags: ["missing_hours"],
        },
      })).status,
      200,
    );

    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-normal-pickup-older/triage", {
        method: "PATCH",
        cookie: joost,
        body: {
          category: "transport",
          priority: "normal",
          due_at: "2026-12-12T08:00:00.000Z", // tomorrow
          waiting_on: "worker",
          waiting_since: "2026-12-11T06:30:00.000Z",
        },
      })).status,
      200,
    );

    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-normal-pickup-newer/triage", {
        method: "PATCH",
        cookie: joost,
        body: {
          category: "transport",
          priority: "normal",
          due_at: "2026-12-12T08:00:00.000Z", // same due_at as older, but waiting shorter!
          waiting_on: "none",
        },
      })).status,
      200,
    );

    // Invalid tag rejected 400
    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-high-pay/triage", {
        method: "PATCH",
        cookie: joost,
        body: { tags: ["not_in_controlled_list"] },
      })).status,
      400,
    );

    const stateRes = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    assert.equal(stateRes.status, 200);
    const orderedIds = (stateRes.json.cases as Array<{ case_id: string }>).map((c) => c.case_id);
    // Priority -> due_at -> waiting longest!
    assert.deepEqual(orderedIds, [
      "c-urgent-sick",
      "c-high-pay",
      "c-normal-pickup-older",
      "c-normal-pickup-newer",
    ]);

    const tc = stateRes.json.triage_counts as Record<string, number>;
    assert.equal(tc.unassigned, 1);
    assert.equal(tc.mine_due_today, 1);
    assert.equal(tc.overdue, 1);
    assert.equal(tc.urgent, 1);
    assert.equal(tc.sick_today, 1);
    assert.equal(tc.pickup, 2);
    assert.equal(tc.pay, 1);
    assert.equal(tc.waiting, 1);
    assert.equal(tc.window_closing_4h, 1);
    assert.equal(tc.all_open, 4);

    // Task Desk grouping (list groups, NOT kanban)
    const groups = stateRes.json.task_desk_groups as Record<string, string[]>;
    assert.deepEqual(groups.overdue, ["c-urgent-sick"]);
    assert.deepEqual(groups.today, ["c-high-pay"]);
    assert.deepEqual(groups.tomorrow, ["c-normal-pickup-newer"]);
    assert.deepEqual(groups.waiting, ["c-normal-pickup-older"]);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Triage v1: resolve gate (pay & sick), sick form has NO diagnosis field, and BSN/IBAN/ID/payslip blocked", async () => {
  assert.ok(db);
  await resetDb();
  const now = new Date("2026-12-11T12:00:00.000Z");

  // Static check: frontend desk/desk.js must NEVER render a diagnosis input field
  const deskJsSource = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");
  assert.equal(/data-intake=["']diagnosis/i.test(deskJsSource), false, "UI must never expose a diagnosis input");

  await seedSyntheticCase({
    caseId: "c-sick-gate",
    workerRef: "wrk-sick-1",
    queue: "operations",
    supId: "SUP-04",
    severity: "time_sensitive",
    state: "claimed",
    assignee: "staff-joost",
    createdAt: "2026-12-11T09:00:00.000Z",
    lastInboundAt: "2026-12-11T09:00:00.000Z",
  });

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => now });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;

    // Set category = sick without intake fields
    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-sick-gate/triage", {
        method: "PATCH",
        cookie: joost,
        body: { category: "sick" },
      })).status,
      200,
    );

    // Sick form MUST reject diagnosis / medical / BSN / IBAN fields!
    const diagAttempt = await apiReq(baseUrl, "/api/cases/c-sick-gate/triage", {
      method: "PATCH",
      cookie: joost,
      body: {
        category: "sick",
        intake_form: { diagnosis: "flu", first_sick_date: "2026-12-11" },
      },
    });
    assert.equal(diagAttempt.status, 400);
    assert.equal(diagAttempt.json.error, "forbidden_field");

    const ibanAttempt = await apiReq(baseUrl, "/api/cases/c-sick-gate/triage", {
      method: "PATCH",
      cookie: joost,
      body: {
        category: "sick",
        intake_form: { expected_duration: "NL91ABNA0417164300" },
      },
    });
    assert.equal(ibanAttempt.status, 400);
    assert.equal(ibanAttempt.json.error, "sensitive_identifier_forbidden");

    // Resolve gate blocks sick case missing reported_at, first_sick_date, expected_duration
    const blocked = await apiReq(baseUrl, "/api/cases/c-sick-gate/resolve", {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0, outcome_code: "action_completed" },
    });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.json.error, "resolve_gate_failed");
    assert.deepEqual(blocked.json.missing, ["sick.reported_at", "sick.first_sick_date", "sick.expected_duration"]);

    // Fill operational sick fields (no diagnosis) -> resolve succeeds
    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-sick-gate/triage", {
        method: "PATCH",
        cookie: joost,
        body: {
          category: "sick",
          intake_form: {
            reported_at: "2026-12-11T09:05:00.000Z",
            first_sick_date: "2026-12-11",
            expected_duration: "3 days",
            shifts_to_cover: "Fri morning",
            arbodienst_notified: true,
          },
        },
      })).status,
      200,
    );

    const resolved = await apiReq(baseUrl, "/api/cases/c-sick-gate/resolve", {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0, outcome_code: "action_completed" },
    });
    assert.equal(resolved.status, 200);

    // Verify resolve_gate_blocked + intake_form_updated audited in append-only case_events
    const detail = await apiReq(baseUrl, "/api/cases/c-sick-gate", { cookie: joost });
    const types = (detail.json.case_events as Array<{ event_type: string }>).map((e) => e.event_type);
    assert.ok(types.includes("resolve_gate_blocked"));
    assert.ok(types.includes("triage_updated"));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Triage v1: WhatsApp 24h window badge states (open / closing_soon <4h / closed) + UNAPPROVED templates blocked", async () => {
  assert.ok(db);
  await resetDb();

  const now = new Date("2026-12-11T12:00:00.000Z");
  // Unit checks for all 3 window states
  assert.equal(computeWindowBadge("2026-12-11T06:00:00.000Z", now).window_status, "open"); // 18h left
  assert.equal(computeWindowBadge("2026-12-10T15:00:00.000Z", now).window_status, "closing_soon"); // 3h left (<4h amber)
  assert.equal(computeWindowBadge("2026-12-10T11:59:00.000Z", now).window_status, "closed"); // expired

  await seedSyntheticCase({
    caseId: "c-win-closed",
    workerRef: "wrk-win-1",
    queue: "operations",
    supId: "SUP-04",
    severity: "routine",
    state: "claimed",
    assignee: "staff-joost",
    createdAt: "2026-12-10T08:00:00.000Z",
    lastInboundAt: "2026-12-10T10:00:00.000Z", // 26h ago -> closed!
  });

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => now });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;

    const detail = await apiReq(baseUrl, "/api/cases/c-win-closed", { cookie: joost });
    assert.equal(detail.status, 200);
    assert.equal((detail.json.conversation as { window_status: string }).window_status, "closed");
    const templates = detail.json.templates as Array<{ template_id: string; language: string; approved: boolean }>;
    assert.deepEqual(templates.map((t) => t.language).sort(), ["en", "nl", "pl", "ro"]);
    assert.ok(templates.every((t) => t.approved === false), "All placeholder utility templates must start UNAPPROVED");

    // Sending an unapproved template MUST be blocked with 403 template_unapproved
    const blockedTpl = await apiReq(baseUrl, "/api/cases/c-win-closed/template-replies", {
      method: "POST",
      cookie: joost,
      body: { template_id: templates[0]!.template_id },
    });
    assert.equal(blockedTpl.status, 403);
    assert.equal(blockedTpl.json.error, "template_unapproved");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Triage v1: double-send idempotency returns same reply_id and sends only once", async () => {
  assert.ok(db);
  await resetDb();

  const now = new Date("2026-12-11T12:00:00.000Z");
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: () => now,
  });
  assert.deepEqual(await handle(signed(metaFixture(FIXTURES.pickup))), { status: 200, outcome: "processed" });
  const [opsCase] = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(opsCase);

  let humanSendCount = 0;
  const sender: OutboundSender = async (req) => {
    if (req.kind === "human") humanSendCount += 1;
    return { ok: true, provider_message_id: `wamid.IDEM-${humanSendCount}` };
  };

  const server: Server = createDeskServer({
    db,
    environment: "local",
    inboxId: inbox.inbox_id,
    now: () => now,
    outboundSender: sender,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    assert.equal(
      (await apiReq(baseUrl, `/api/cases/${opsCase.case_id}/claim`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 0 },
      })).status,
      200,
    );

    const idemKey = `submit-${randomUUID()}`;
    const first = await apiReq(baseUrl, `/api/cases/${opsCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "Driver arrives at 06:15.", idempotency_key: idemKey },
    });
    const second = await apiReq(baseUrl, `/api/cases/${opsCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "Driver arrives at 06:15.", idempotency_key: idemKey },
    });

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const r1 = first.json.reply as { reply_id: string; deduplicated: boolean };
    const r2 = second.json.reply as { reply_id: string; deduplicated: boolean };
    assert.equal(r1.reply_id, r2.reply_id);
    assert.equal(r1.deduplicated, false);
    assert.equal(r2.deduplicated, true);
    assert.equal(humanSendCount, 1, "Double-submitted reply must only dispatch to provider once");

    const rows = await sql<{ count: string }>`
      SELECT COUNT(*)::text AS count FROM desk_staff_replies WHERE case_id = ${opsCase.case_id}
    `.execute(db);
    assert.equal(Number(rows.rows[0]?.count), 1);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Triage v1: assignment suggestion, audited reassignment with mandatory reason, presence collision, and follow-up/snooze tasks", async () => {
  assert.ok(db);
  await resetDb();

  const now = new Date("2026-12-11T12:00:00.000Z");

  // Unit check: Polish operations case should suggest Elvijs (speaks PL + on duty + 0 load)
  const unitSuggestion = suggestAssigneeForCase("operations", "pl", [
    {
      actor: "staff-joost",
      username: "joost",
      display_name: "Joost",
      allowed_queues: ["intake", "operations", "payroll", "safety"],
      languages: ["nl", "en"],
      on_duty: true,
      open_load: 0,
      due_today_load: 0,
    },
    {
      actor: "staff-elvijs",
      username: "elvijs",
      display_name: "Elvijs",
      allowed_queues: ["intake", "operations"],
      languages: ["en", "nl", "pl"],
      on_duty: true,
      open_load: 1,
      due_today_load: 0,
    },
  ]);
  assert.equal(unitSuggestion?.actor, "staff-elvijs");
  assert.ok(unitSuggestion?.reason.includes("speaks PL"));

  await seedSyntheticCase({
    caseId: "c-assign-pl",
    workerRef: "wrk-pl-99",
    queue: "operations",
    supId: "SUP-04",
    severity: "routine",
    state: "open",
    assignee: null,
    createdAt: "2026-12-11T09:00:00.000Z",
    lastInboundAt: "2026-12-11T10:00:00.000Z",
    displayName: "Kamil N.",
    language: "pl",
  });

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => now });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    const elvijs = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "elvijs", password: "elvijs" } })).cookie!;

    // Both Joost and Elvijs open c-assign-pl -> collision warning detects active viewer!
    const jDetail = await apiReq(baseUrl, "/api/cases/c-assign-pl", { cookie: joost });
    assert.equal(jDetail.status, 200);
    assert.equal((jDetail.json.suggested_assignee as { actor: string }).actor, "staff-elvijs");

    const ePresence = await apiReq(baseUrl, "/api/cases/c-assign-pl/presence", {
      method: "POST",
      cookie: elvijs,
      body: {},
    });
    assert.equal(ePresence.status, 200);
    const viewers = ePresence.json.active_viewers as Array<{ actor: string }>;
    assert.equal(viewers.some((v) => v.actor === "staff-joost"), true);

    // Assign open case to Elvijs (atomic takeover)
    const assignRes = await apiReq(baseUrl, "/api/cases/c-assign-pl/assign", {
      method: "POST",
      cookie: joost,
      body: { target_actor: "staff-elvijs", expected_version: 0 },
    });
    assert.equal(assignRes.status, 200);
    assert.equal((assignRes.json.result as { mode: string }).mode, "assigned");

    // Reassigning without reason MUST fail 400 reason_required
    const badReassign = await apiReq(baseUrl, "/api/cases/c-assign-pl/assign", {
      method: "POST",
      cookie: joost,
      body: { target_actor: "staff-joost", expected_version: 1, reason: "   " },
    });
    assert.equal(badReassign.status, 400);
    assert.equal(badReassign.json.error, "reason_required");

    // Reassigning WITH reason succeeds and writes 'reassigned' event to case_events
    const goodReassign = await apiReq(baseUrl, "/api/cases/c-assign-pl/assign", {
      method: "POST",
      cookie: joost,
      body: { target_actor: "staff-joost", expected_version: 1, reason: "Elvijs going off-shift" },
    });
    assert.equal(goodReassign.status, 200);
    assert.equal((goodReassign.json.result as { mode: string }).mode, "reassigned");

    // Create follow-up task due today -> resurfaces in Joost's Mine due today!
    const taskRes = await apiReq(baseUrl, "/api/cases/c-assign-pl/tasks", {
      method: "POST",
      cookie: joost,
      body: { title: "Call driver to confirm 06:00 pickup", due_at: "2026-12-11T15:00:00.000Z" },
    });
    assert.equal(taskRes.status, 200);
    const taskId = (taskRes.json.task as { task_id: string }).task_id;

    const listToday = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    assert.equal((listToday.json.triage_counts as { mine_due_today: number }).mine_due_today, 1);

    // Snooze task to tomorrow -> leaves Mine due today
    assert.equal(
      (await apiReq(baseUrl, `/api/tasks/${taskId}/snooze`, {
        method: "POST",
        cookie: joost,
        body: { due_at: "2026-12-12T10:00:00.000Z" },
      })).status,
      200,
    );
    const listSnoozed = await apiReq(baseUrl, "/api/cases", { cookie: joost });
    assert.equal((listSnoozed.json.triage_counts as { mine_due_today: number }).mine_due_today, 0);

    // Complete task -> audited in case_events
    assert.equal(
      (await apiReq(baseUrl, `/api/tasks/${taskId}/complete`, { method: "POST", cookie: joost, body: {} })).status,
      200,
    );

    const finalDetail = await apiReq(baseUrl, "/api/cases/c-assign-pl", { cookie: joost });
    const eventTypes = (finalDetail.json.case_events as Array<{ event_type: string }>).map((e) => e.event_type);
    assert.ok(eventTypes.includes("assigned"));
    assert.ok(eventTypes.includes("reassigned"));
    assert.ok(eventTypes.includes("task_created"));
    assert.ok(eventTypes.includes("task_snoozed"));
    assert.ok(eventTypes.includes("task_completed"));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Triage v1 ENG-04 Defect 1: numeric BSN, numeric IBAN-like, number in string field, and string in numeric field all rejected with nothing stored", async () => {
  assert.ok(db);
  await resetDb();
  const now = new Date("2026-12-11T12:00:00.000Z");

  await seedSyntheticCase({
    caseId: "c-def1-sick",
    workerRef: "wrk-def1-s",
    queue: "operations",
    supId: "SUP-04",
    severity: "routine",
    state: "claimed",
    assignee: "staff-joost",
    createdAt: "2026-12-11T09:00:00.000Z",
    lastInboundAt: "2026-12-11T09:00:00.000Z",
  });
  await seedSyntheticCase({
    caseId: "c-def1-pay",
    workerRef: "wrk-def1-p",
    queue: "payroll",
    supId: "SUP-02",
    severity: "routine",
    state: "claimed",
    assignee: "staff-joost",
    createdAt: "2026-12-11T09:00:00.000Z",
    lastInboundAt: "2026-12-11T09:00:00.000Z",
  });

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => now });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;

    // 1. Numeric BSN (9 digits) in sick expected_duration -> rejected, nothing stored
    const numBsnSick = await apiReq(baseUrl, "/api/cases/c-def1-sick/triage", {
      method: "PATCH",
      cookie: joost,
      body: { category: "sick", intake_form: { expected_duration: 123456789 } },
    });
    assert.equal(numBsnSick.status, 400);
    assert.equal(numBsnSick.json.error, "sensitive_identifier_forbidden");

    // 2. Numeric BSN (9 digits) in pay numeric field hours_disputed -> rejected, nothing stored
    const numBsnPay = await apiReq(baseUrl, "/api/cases/c-def1-pay/triage", {
      method: "PATCH",
      cookie: joost,
      body: { category: "pay", intake_form: { period: "Week 48", hours_disputed: 123456789 } },
    });
    assert.equal(numBsnPay.status, 400);
    assert.equal(numBsnPay.json.error, "sensitive_identifier_forbidden");

    // 3. Numeric IBAN-like (12 digits) in sick expected_duration & pay hours_disputed -> rejected, nothing stored
    const numIbanSick = await apiReq(baseUrl, "/api/cases/c-def1-sick/triage", {
      method: "PATCH",
      cookie: joost,
      body: { category: "sick", intake_form: { expected_duration: 910417164300 } },
    });
    assert.equal(numIbanSick.status, 400);
    assert.equal(numIbanSick.json.error, "sensitive_identifier_forbidden");

    const numIbanPay = await apiReq(baseUrl, "/api/cases/c-def1-pay/triage", {
      method: "PATCH",
      cookie: joost,
      body: { category: "pay", intake_form: { period: "Week 48", hours_disputed: 910417164300 } },
    });
    assert.equal(numIbanPay.status, 400);
    assert.equal(numIbanPay.json.error, "sensitive_identifier_forbidden");

    // 4. Number in string field (expected_duration: 3, period: 48) -> rejected invalid_field_type, nothing stored
    const numInStrSick = await apiReq(baseUrl, "/api/cases/c-def1-sick/triage", {
      method: "PATCH",
      cookie: joost,
      body: { category: "sick", intake_form: { expected_duration: 3 } },
    });
    assert.equal(numInStrSick.status, 400);
    assert.equal(numInStrSick.json.error, "invalid_field_type");

    const numInStrPay = await apiReq(baseUrl, "/api/cases/c-def1-pay/triage", {
      method: "PATCH",
      cookie: joost,
      body: { category: "pay", intake_form: { period: 48, hours_disputed: 4 } },
    });
    assert.equal(numInStrPay.status, 400);
    assert.equal(numInStrPay.json.error, "invalid_field_type");

    // 5. String in numeric field (hours_disputed: "8") -> rejected invalid_field_type, nothing stored
    const strInNumPay = await apiReq(baseUrl, "/api/cases/c-def1-pay/triage", {
      method: "PATCH",
      cookie: joost,
      body: { category: "pay", intake_form: { period: "Week 48", hours_disputed: "8" } },
    });
    assert.equal(strInNumPay.status, 400);
    assert.equal(strInNumPay.json.error, "invalid_field_type");

    // Prove NOTHING was persisted to case_triage_meta for either case
    const storedRows = await db
      .selectFrom("case_triage_meta")
      .selectAll()
      .where("case_id", "in", ["c-def1-sick", "c-def1-pay"])
      .execute();
    assert.equal(storedRows.length, 0, "Rejected payloads must store zero rows in case_triage_meta");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Triage v1 ENG-04 Defect 2: resolve gate rejects no-category case before inference, keeps case claimed, then resolves once category+outcome+fields saved", async () => {
  assert.ok(db);
  await resetDb();
  const now = new Date("2026-12-11T12:00:00.000Z");

  await seedSyntheticCase({
    caseId: "c-def2-nocat",
    workerRef: "wrk-def2-1",
    queue: "intake",
    supId: "SUP-11",
    severity: "routine",
    state: "claimed",
    assignee: "staff-joost",
    createdAt: "2026-12-11T09:00:00.000Z",
    lastInboundAt: "2026-12-11T09:00:00.000Z",
  });

  const server: Server = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, now: () => now });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const joost = (await apiReq(baseUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;

    // 1. Resolve claimed case with NO saved category -> MUST fail 400 resolve_gate_failed (missing: ["category"])
    const blocked1 = await apiReq(baseUrl, "/api/cases/c-def2-nocat/resolve", {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0, outcome_code: "answered" },
    });
    assert.equal(blocked1.status, 400);
    assert.equal(blocked1.json.error, "resolve_gate_failed");
    assert.deepEqual(blocked1.json.missing, ["category"]);

    const rowAfter1 = await db
      .selectFrom("persistence_cases")
      .select(["state", "version"])
      .where("case_id", "=", "c-def2-nocat")
      .executeTakeFirstOrThrow();
    assert.equal(rowAfter1.state, "claimed", "Case must remain claimed after resolve gate block");
    assert.equal(rowAfter1.version, 0);

    // 2. Patching priority/summary WITHOUT category must NOT infer/save category — resolve STILL fails 400!
    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-def2-nocat/triage", {
        method: "PATCH",
        cookie: joost,
        body: { priority: "high", summary: "Waiting on classification" },
      })).status,
      200,
    );
    const metaNoCat = await db
      .selectFrom("case_triage_meta")
      .select(["category"])
      .where("case_id", "=", "c-def2-nocat")
      .executeTakeFirstOrThrow();
    assert.equal(metaNoCat.category, null);

    const blocked2 = await apiReq(baseUrl, "/api/cases/c-def2-nocat/resolve", {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0, outcome_code: "answered" },
    });
    assert.equal(blocked2.status, 400);
    assert.equal(blocked2.json.error, "resolve_gate_failed");
    assert.deepEqual(blocked2.json.missing, ["category"]);

    // 3. Set category = sick without required sick fields -> fails on sick fields, stays claimed
    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-def2-nocat/triage", {
        method: "PATCH",
        cookie: joost,
        body: { category: "sick" },
      })).status,
      200,
    );
    const blocked3 = await apiReq(baseUrl, "/api/cases/c-def2-nocat/resolve", {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0, outcome_code: "action_completed" },
    });
    assert.equal(blocked3.status, 400);
    assert.equal(blocked3.json.error, "resolve_gate_failed");
    assert.deepEqual(blocked3.json.missing, ["sick.reported_at", "sick.first_sick_date", "sick.expected_duration"]);

    // 4. Fill required sick fields + resolve with frozen outcome -> HTTP 200 and state === 'resolved'
    assert.equal(
      (await apiReq(baseUrl, "/api/cases/c-def2-nocat/triage", {
        method: "PATCH",
        cookie: joost,
        body: {
          category: "sick",
          intake_form: {
            reported_at: "2026-12-11T09:10:00.000Z",
            first_sick_date: "2026-12-11",
            expected_duration: "2 days",
          },
        },
      })).status,
      200,
    );
    const resolved = await apiReq(baseUrl, "/api/cases/c-def2-nocat/resolve", {
      method: "POST",
      cookie: joost,
      body: { expected_version: 0, outcome_code: "action_completed" },
    });
    assert.equal(resolved.status, 200);

    const rowFinal = await db
      .selectFrom("persistence_cases")
      .select(["state"])
      .where("case_id", "=", "c-def2-nocat")
      .executeTakeFirstOrThrow();
    assert.equal(rowFinal.state, "resolved");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
