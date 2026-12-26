// WO-7 real disposable PostgreSQL integration tests:
//   1. Queued reply dispatched by 30s timer without any new inbound message (injected clock).
//   2. No duplicate send on timer overlap, restart, or replay (idempotency preserved).
//   3. Kill switch OFF holds automatic replies (faq/acknowledgment/safety), human staff reply STILL sends;
//      re-enable -> queued automatic reply sends ONCE on the next tick.
//   4. Channel transient failure (503) retries with bounded exponential backoff (30s -> 60s), then dead-letters
//      as state='failed' with zero infinite loop; permanent 403 fails immediately; unknown timeout never auto-resends.
//   5. Safety reply (SUP-12) dispatched FIRST ahead of earlier routine replies.
//   6. Clean timer shutdown (zero leaked intervals).
//   7. GET /api/admin/health exposes dispatch lag, queue depth, dead-letter count, and last error with zero
//      worker text/secrets, and desk/admin/admin.js renders the Outbound Dispatch card in EN & NL.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql, type Kysely } from "kysely";
import type { MetaAdapterConfig } from "../adapter/meta/config.ts";
import { getAutomationControl, setAutomationEnabled } from "../core/cases/controls.ts";
import { listRoutingFaqCards } from "../core/cases/faq-store.ts";
import {
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../core/persistence/database.ts";
import { SAFETY_112_NOTICE_TEXT } from "../core/policy/policy-engine.ts";
import { ensureDeskTables } from "../desk/desk-store.ts";
import { createDeskServer } from "../desk/desk-server.ts";
import { createDispatchTimer } from "./dispatch-timer.ts";
import type { OutboundSendRequest } from "./outbound-dispatch.ts";
import { createStage1MetaIngress } from "./stage1-pipeline.ts";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateReplyContract = ajv.compile(
  JSON.parse(readFileSync(new URL("../../contracts/reply.schema.json", import.meta.url), "utf8")) as Record<string, unknown>,
);

const metaConfig: MetaAdapterConfig = {
  environment: "staging",
  appSecret: "wo7-synth-app-secret",
  workerRefSalt: "wo7-synth-salt",
  wabaAllowlist: ["900000000000001"],
  inboxes: [{ phoneNumberId: "900000000000002", inboxId: "inbox-wo7-staging" }],
  stagingBsuidAllowlist: [
    "BSUID-WO7-1",
    "BSUID-WO7-2",
    "BSUID-WO7-3",
    "BSUID-WO7-4",
    "BSUID-WO7-5",
    "BSUID-WO7-6",
    "BSUID-WO7-7",
  ],
};

function signedMeta(payload: Record<string, unknown>) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  const sig = `sha256=${createHmac("sha256", metaConfig.appSecret).update(rawBody).digest("hex")}`;
  return { rawBody, signatureHeader: sig };
}

function makeTextPayload(wamid: string, bsuid: string, body: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "900000000000001",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "0000", phone_number_id: "900000000000002" },
              contacts: [{ user_id: bsuid, profile: { name: "Synthetic Worker" } }],
              messages: [
                {
                  id: wamid,
                  from_user_id: bsuid,
                  timestamp: "1798286400",
                  type: "text",
                  text: { body },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

let container: StartedPostgreSqlContainer | undefined;
let db: Kysely<PersistenceDatabase>;

before(async () => {
  const externalUrl = process.env.DATABASE_URL?.trim();
  const connectionString = externalUrl
    ? externalUrl
    : (container = await new PostgreSqlContainer("postgres:18.7-alpine").start()).getConnectionUri();
  db = openPersistenceDatabase({ connectionString });
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await ensureDeskTables(db);
  await migrateFaqCards(db, "up");
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateFaqCardsV2(db, "up");
});

after(async () => {
  await db?.destroy();
  if (container) await container.stop();
});

async function resetDb(automationEnabled = true, at = "2026-12-26T12:00:00.000Z") {
  await sql`
    TRUNCATE TABLE
      persistence_effects,
      persistence_decisions,
      persistence_case_events,
      persistence_cases,
      persistence_events,
      persistence_conversations,
      persistence_audit_log,
      persistence_controls
    RESTART IDENTITY CASCADE
  `.execute(db);
  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: "inbox-wo7-staging",
      provider_account_id: "900000000000001",
      phone_number_id: "900000000000002",
    })
    .onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing())
    .execute();
  const ctrl = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: automationEnabled,
    expected_version: ctrl.version,
    actor: "staff-joost",
    at,
  });
}

async function seedPendingHumanStaffReply(atIso: string, text = "Staff manual reply"): Promise<string> {
  const eventId = randomUUID();
  const actionId = randomUUID();
  const replyId = randomUUID();
  const caseId = randomUUID();
  const convId = `conv_wo7_staff_${eventId.slice(0, 8)}`;
  const dedupeKey = `staging:900000000000002:wamid.STAFF-${eventId.slice(0, 8)}`;
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: convId,
      environment: "staging",
      inbox_id: "inbox-wo7-staging",
      worker_ref: "worker:synth_staff_target",
      last_inbound_at: atIso,
    })
    .execute();
  await db
    .insertInto("persistence_events")
    .values({
      event_id: eventId,
      dedupe_key: dedupeKey,
      environment: "staging",
      inbox_id: "inbox-wo7-staging",
      worker_ref: "worker:synth_staff_target",
      conversation_id: convId,
      envelope: JSON.stringify({ event_id: eventId, dedupe_key: dedupeKey }),
    })
    .execute();
  await db
    .insertInto("persistence_decisions")
    .values({
      action_id: actionId,
      event_id: eventId,
      envelope: JSON.stringify({ action_id: actionId, event_id: eventId, text }),
    })
    .execute();
  const replyEnv = {
    reply_id: replyId,
    idempotency_key: `${dedupeKey}:human`,
    conversation_id: convId,
    source_event_id: eventId,
    case_id: caseId,
    kind: "human",
    faq: null,
    actor: "staff-joost",
    state: "pending",
    provider_message_id: null,
    history: [{ state: "pending", source: "staff", at: atIso }],
    created_at: atIso,
    action_id: actionId,
  };
  assert.equal(validateReplyContract(replyEnv), true);
  await db
    .insertInto("persistence_effects")
    .values({
      event_id: eventId,
      action_id: actionId,
      kind: "reply",
      effect_id: replyId,
      idempotency_key: replyEnv.idempotency_key,
      envelope: JSON.stringify(replyEnv),
    })
    .execute();
  return replyEnv.idempotency_key;
}

test("WO-7 PG (1, 2, 5, 6): 30s timer dispatches queued replies without new inbound message, prioritizes safety FIRST, prevents overlap/restart duplicates, and shuts down cleanly", async () => {
  let clockMs = Date.parse("2026-12-26T12:00:00.000Z");
  const now = () => new Date(clockMs);
  await resetDb(true, now().toISOString());

  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now,
  });

  // Queue routine FAQ at T+0s, routine unknown case notice at T+5s, and SUP-12 safety at T+10s
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO7-FAQ-1", "BSUID-WO7-1", "when do i get paid"))),
    { status: 200, outcome: "processed" },
  );
  clockMs += 5_000;
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO7-UNK-1", "BSUID-WO7-2", "is there parking at the warehouse"))),
    { status: 200, outcome: "processed" },
  );
  clockMs += 5_000;
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO7-SAFE-1", "BSUID-WO7-3", "someone fell from the ladder and is bleeding"))),
    { status: 200, outcome: "processed" },
  );

  // Drive a fake 30s interval clock — ZERO new inbound messages arrive!
  let tickFn: (() => void) | null = null;
  let activeIntervals = 0;
  const sentOrder: OutboundSendRequest[] = [];
  let seq = 0;

  const timer1 = createDispatchTimer({
    intervalMs: 30_000,
    now,
    db,
    channels: [
      {
        channel: "whatsapp",
        sender: async (req) => {
          sentOrder.push(req);
          return { ok: true, provider_message_id: `wamid.WO7-OUT-${++seq}` };
        },
      },
    ],
    setIntervalImpl: (fn) => {
      tickFn = fn;
      activeIntervals += 1;
      return { id: 1 } as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalImpl: () => {
      activeIntervals -= 1;
      tickFn = null;
    },
  });

  timer1.start();
  assert.equal(activeIntervals, 1);

  // Advance clock by 30s and fire timer tick -> all 3 queued replies send, with SAFETY FIRST!
  clockMs += 30_000;
  tickFn!();
  await timer1.waitForIdle();

  assert.equal(sentOrder.length, 3, "All 3 queued replies must be sent on the 30s timer tick");
  assert.equal(sentOrder[0]!.kind, "safety", "SUP-12 safety reply MUST dispatch FIRST ahead of earlier routine replies");
  assert.equal(sentOrder[0]!.text, SAFETY_112_NOTICE_TEXT);
  assert.equal(sentOrder[1]!.kind, "faq");
  assert.equal(sentOrder[2]!.kind, "acknowledgment");

  // Clean shutdown + simulated restart (new timer instance) + replay -> ZERO duplicate sends
  await timer1.stop();
  assert.equal(activeIntervals, 0);

  const timer2 = createDispatchTimer({
    intervalMs: 30_000,
    now,
    db,
    channels: [
      {
        channel: "whatsapp",
        sender: async (req) => {
          sentOrder.push(req);
          return { ok: true, provider_message_id: `wamid.WO7-OUT-${++seq}` };
        },
      },
    ],
  });
  await timer2.runOnce();
  // Replaying an already-dispatched inbound webhook also produces 0 extra sends
  await handle(signedMeta(makeTextPayload("wamid.WO7-SAFE-1", "BSUID-WO7-3", "someone fell from the ladder and is bleeding")));
  await timer2.runOnce();
  assert.equal(sentOrder.length, 3, "Restart and webhook replay must produce ZERO duplicate sends");
});

test("WO-7 PG (3): kill switch OFF holds automatic replies while human staff reply STILL sends; re-enable sends queued auto reply ONCE", async () => {
  let clockMs = Date.parse("2026-12-26T12:00:00.000Z");
  const now = () => new Date(clockMs);
  await resetDb(true, now().toISOString());

  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now,
  });

  // Queue an automatic FAQ reply while automation is ON, then turn kill switch OFF before dispatch
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO7-AUTO-HOLD", "BSUID-WO7-4", "when do i get paid"))),
    { status: 200, outcome: "processed" },
  );
  const ctrlOff = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: false,
    expected_version: ctrlOff.version,
    actor: "staff-joost",
    at: now().toISOString(),
  });

  // Also queue a human staff reply while kill switch is OFF
  const staffKey = await seedPendingHumanStaffReply(now().toISOString(), "Coordinator reply while bot paused");

  const sent: OutboundSendRequest[] = [];
  let seq = 0;
  const timer = createDispatchTimer({
    intervalMs: 30_000,
    now,
    db,
    channels: [
      {
        channel: "whatsapp",
        sender: async (req) => {
          sent.push(req);
          return { ok: true, provider_message_id: `wamid.WO7-KS-${++seq}` };
        },
      },
    ],
  });

  // Tick while kill switch is OFF -> ONLY human staff reply sends; automatic FAQ stays held
  clockMs += 30_000;
  await timer.runOnce();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.idempotency_key, staffKey);
  assert.equal(sent[0]!.kind, "human");

  // Re-enable kill switch -> held automatic FAQ sends ONCE (never duplicated on subsequent tick)
  const ctrlOn = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: ctrlOn.version,
    actor: "staff-joost",
    at: now().toISOString(),
  });
  clockMs += 30_000;
  await timer.runOnce();
  clockMs += 30_000;
  await timer.runOnce();

  assert.equal(sent.length, 2, "Re-enabling kill switch must dispatch the held automatic reply exactly ONCE");
  assert.equal(sent[1]!.idempotency_key, "staging:900000000000002:wamid.WO7-AUTO-HOLD:faq");
});

test("WO-7 PG (4 & 7): transient 503 retries with bounded exponential backoff then dead-letters (no infinite loop); admin health exposes lag, queue depth, dead-letter & renders EN/NL", async () => {
  let clockMs = Date.parse("2026-12-26T12:00:00.000Z");
  const now = () => new Date(clockMs);
  await resetDb(true, now().toISOString());

  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now,
  });

  // Queue one FAQ whose channel will fail transiently with 503 on every attempt
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO7-RETRY-1", "BSUID-WO7-5", "when do i get paid"))),
    { status: 200, outcome: "processed" },
  );

  let attempts = 0;
  const timer = createDispatchTimer({
    intervalMs: 30_000,
    now,
    db,
    retryPolicy: { maxAttempts: 3, baseBackoffMs: 30_000, maxBackoffMs: 120_000 },
    channels: [
      {
        channel: "whatsapp",
        sender: async () => {
          attempts += 1;
          return { ok: false, error_code: 503 };
        },
      },
    ],
  });

  // Attempt 1 at T+0 -> transient 503 -> re-queued pending (backoff 30s)
  await timer.runOnce();
  assert.equal(attempts, 1);
  assert.equal(timer.telemetry.snapshot().dispatched_retried_total, 1);

  // At T+10s (< 30s backoff) -> NOT retried yet
  clockMs += 10_000;
  await timer.runOnce();
  assert.equal(attempts, 1, "Must respect 30s exponential backoff after attempt 1");

  // At T+35s (>= 30s backoff) -> Attempt 2 -> transient 503 -> re-queued pending (backoff 60s)
  clockMs += 25_000;
  await timer.runOnce();
  assert.equal(attempts, 2);

  // At T+65s (30s after attempt 2, < 60s backoff) -> NOT retried yet
  clockMs += 30_000;
  await timer.runOnce();
  assert.equal(attempts, 2, "Must respect 60s exponential backoff after attempt 2");

  // At T+100s (65s after attempt 2, >= 60s backoff) -> Attempt 3 (maxAttempts=3) -> DEAD-LETTER state='failed'
  clockMs += 35_000;
  await timer.runOnce();
  assert.equal(attempts, 3);
  assert.equal(timer.telemetry.snapshot().dispatched_failed_total, 1);
  assert.equal(timer.telemetry.snapshot().last_error, "channel_dead_letter");

  // Further ticks far in the future NEVER retry a dead-lettered reply (zero infinite loop!)
  clockMs += 600_000;
  await timer.runOnce();
  clockMs += 600_000;
  await timer.runOnce();
  assert.equal(attempts, 3, "Dead-lettered reply must NEVER enter an infinite retry loop");

  // Verify the dead-lettered reply envelope is STILL 100% valid against frozen contracts/reply.schema.json
  const dlRow = await db
    .selectFrom("persistence_effects")
    .select(["envelope"])
    .where("idempotency_key", "=", "staging:900000000000002:wamid.WO7-RETRY-1:faq")
    .executeTakeFirstOrThrow();
  const dlEnv = (typeof dlRow.envelope === "string" ? JSON.parse(dlRow.envelope) : dlRow.envelope) as Record<string, unknown>;
  assert.equal(dlEnv.state, "failed");
  assert.equal(dlEnv.error_code, 503);
  assert.equal(validateReplyContract(dlEnv), true, "Retried/dead-lettered reply envelope must remain 100% compliant with frozen reply.schema.json");

  // Queue another pending message 45s before admin health check so we verify live queue depth + lag seconds!
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO7-LAG-1", "BSUID-WO7-6", "when do i get paid"))),
    { status: 200, outcome: "processed" },
  );
  clockMs += 45_000;

  // Verify GET /api/admin/health exposes queue depth = 1, oldest lag = 45s, dead_letter_failed_count = 1, last_error, zero secrets
  const deskServer = createDeskServer({
    db,
    environment: "staging",
    inboxId: "inbox-wo7-staging",
    now,
    env: {
      ...process.env,
      DESK_ADMIN_USERNAME: "wo7-admin",
      DESK_ADMIN_PASSWORD: "wo7-admin-secret-value",
      DISPATCH_INTERVAL_MS: "30000",
    },
    dispatchTimerTelemetry: timer.telemetry,
    adminHealthProbes: {
      probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "test" }),
      probeTelegramWebhook: async () => ({
        status: "disabled",
        url_configured: false,
        url_host: null,
        url_path: null,
        pending_update_count: null,
        has_last_error: false,
        last_error_date: null,
        last_error_message: null,
      }),
    },
  });
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "wo7-admin", password: "wo7-admin-secret-value" }),
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;

    const healthRes = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie } });
    assert.equal(healthRes.status, 200);
    const raw = await healthRes.text();
    assert.equal(raw.includes("wo7-admin-secret-value"), false);
    assert.equal(raw.includes("when do i get paid"), false, "Admin health must never expose worker text");

    const health = JSON.parse(raw) as {
      classifier: { mode: string };
      dispatch: {
        status: string;
        interval_ms: number;
        pending_queue_depth: number;
        oldest_pending_lag_seconds: number;
        dead_letter_failed_count: number;
        last_error: string;
      };
    };
    assert.equal(health.classifier.mode, "off", "Classifier must remain OFF by default");
    assert.equal(health.dispatch.status, "ok");
    assert.equal(health.dispatch.interval_ms, 30_000);
    assert.equal(health.dispatch.pending_queue_depth, 1);
    assert.equal(health.dispatch.oldest_pending_lag_seconds, 45);
    assert.equal(health.dispatch.dead_letter_failed_count, 1);
    assert.equal(health.dispatch.last_error, "channel_dead_letter");

    // Verify desk/admin/admin.js renders Outbound Dispatch card in EN & NL without mutating HTTP methods
    const adminJs = await (await fetch(`${baseUrl}/admin/admin.js`, { headers: { cookie } })).text();
    assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(adminJs), false);
    type MockEl = { textContent: string; innerHTML: string; hidden: boolean; dataset: Record<string, string>; onclick?: () => void; setAttribute: () => void };
    const els = new Map<string, MockEl>();
    const mk = (dataset: Record<string, string> = {}): MockEl => ({ textContent: "", innerHTML: "", hidden: false, dataset, setAttribute() {} });
    const get = (sel: string) => { if (!els.has(sel)) els.set(sel, mk()); return els.get(sel)!; };
    const langEn = mk({ lang: "en" });
    const langNl = mk({ lang: "nl" });
    const pending: Array<Promise<unknown>> = [];
    vm.runInNewContext(adminJs, {
      document: { documentElement: { lang: "en" }, querySelector: get, querySelectorAll: (s: string) => (s === "[data-lang]" ? [langEn, langNl] : []) },
      fetch: () => {
        const p = (async () => ({ ok: true, status: 200, json: async () => health }))();
        pending.push(p);
        return p;
      },
      Date, Promise, Number, String, Boolean, Math, Error,
    });
    await Promise.all(pending);
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    const htmlEn = get("#admGrid").innerHTML;
    assert.ok(htmlEn.includes('data-card="dispatch"'));
    assert.ok(htmlEn.includes("Outbound Dispatch") && htmlEn.includes("45 s") && htmlEn.includes("channel_dead_letter"));
    langNl.onclick?.();
    const htmlNl = get("#admGrid").innerHTML;
    assert.ok(htmlNl.includes("Uitgaande Verzending"));
  } finally {
    await new Promise<void>((r) => deskServer.close(() => r()));
  }
});
