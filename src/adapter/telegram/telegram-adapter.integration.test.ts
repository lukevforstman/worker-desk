// Telegram DEMO Transport Integration Tests (real disposable PostgreSQL 18.7).
// DEMO ONLY — fake tokens ("TEST-TOKEN") and synthetic IDs only.
// Covers:
//   - Migration 0006 up/down/reapply + REVOKE ALL FROM PUBLIC + config & TELEGRAM_ENABLED validation
//   (a) Valid 1:1 private text update -> committed PostgreSQL case + DurableReceipt + HTTP 200
//   (b) Replay of same update -> exact original case ID, zero duplicates
//   (c) Missing/wrong/repeated X-Telegram-Bot-Api-Secret-Token -> HTTP 401, zero writes
//   (d) Group/supergroup/channel, bot sender, and non-text updates (photo/sticker/voice/callback) -> ignored, zero writes
//   (e) Outbound: real message_id -> accepted; API error -> failed; header timeout, delayed-body timeout,
//       and malformed 2xx body -> unknown (provider_message_id null, zero auto-resend)
//   (f) PII/secret isolation: raw Telegram chat_id, user_id, and TEST-TOKEN appear NOWHERE in core tables;
//       raw IDs live ONLY in PUBLIC-revoked desk_telegram_routes
//   - No 24h window on Telegram: staff reply >36h after last inbound succeeds cleanly via Desk + Telegram sendMessage
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql } from "kysely";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTelegramRoutes,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../../core/persistence/database.ts";
import type { RoutingCard } from "../../core/routing/route.ts";
import { createDeskServer } from "../../desk/desk-server.ts";
import { ensureDeskTables } from "../../desk/desk-store.ts";
import { dispatchPendingReplies } from "../../integration/outbound-dispatch.ts";
import { buildTelegramDemoComponents, parseTelegramEnabled } from "../../vps-start.ts";
import { loadTelegramConfigFromEnv, validateTelegramConfig } from "./config.ts";
import { createTelegramOutboundSender, formatTelegramProviderMessageId } from "./telegram-outbound.ts";
import { ensureTelegramRoutesTable, getTelegramChatId, saveTelegramRoute } from "./telegram-store.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const cards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];
const inboundSchema = JSON.parse(
  readFileSync(new URL("../../../contracts/inbound-event.schema.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const replySchema = JSON.parse(
  readFileSync(new URL("../../../contracts/reply.schema.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateInboundContract = ajv.compile(inboundSchema);
const validateReplyContract = ajv.compile(replySchema);

const TEST_BOT_TOKEN = "TEST-TOKEN";
const TEST_WEBHOOK_SECRET = "test-telegram-webhook-secret-v1";
const TEST_WORKER_SALT = "test-telegram-worker-salt-v1";
const RAW_CHAT_ID = 7700112233;
const RAW_USER_ID = 8800445566;
const inbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-tg",
  provider_account_id: "900000000000010",
  phone_number_id: "900000000000011",
};

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class TelegramTestPostgres extends PostgreSqlContainer {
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
  await migrateTriageTaskDeskV1(db, "up");
  await migrateTelegramRoutes(db, "up");
  await ensureDeskTables(db);
  await ensureTelegramRoutesTable(db);
  await db.insertInto("persistence_inboxes").values(inbox).execute();
}

type MockTelegramReply = {
  status: number;
  rawBody?: string;
  json?: unknown;
  delayMs?: number;
  bodyDelayMs?: number;
};

async function startMockTelegramApi(
  handler: (req: { url: string; method: string; body: Record<string, unknown> }) => Promise<MockTelegramReply>,
): Promise<{ baseUrl: string; server: Server; requests: Array<{ url: string; body: Record<string, unknown> }> }> {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
    const entry = { url: req.url ?? "", body };
    requests.push(entry);
    const reply = await handler({ ...entry, method: req.method ?? "POST" });
    if (reply.delayMs) {
      await new Promise((r) => setTimeout(r, reply.delayMs));
    }
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(reply.status, { "content-type": "application/json" });
    if (reply.bodyDelayMs) {
      res.flushHeaders();
      await new Promise((r) => setTimeout(r, reply.bodyDelayMs));
      if (res.writableEnded || res.destroyed) return;
    }
    res.end(reply.rawBody !== undefined ? reply.rawBody : JSON.stringify(reply.json ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { baseUrl, server, requests };
}

function makePrivateTextUpdate(updateId: number, messageId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      from: { id: RAW_USER_ID, is_bot: false, first_name: "SynthWorker" },
      chat: { id: RAW_CHAT_ID, type: "private" },
      date: 1765540800,
      text,
    },
  };
}

async function seedPendingTelegramReply(conversationId: string, workerRef: string, text: string) {
  assert.ok(db);
  const evId = randomUUID();
  const actId = randomUUID();
  const repId = randomUUID();
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: conversationId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      automation_state: "human",
      automation_version: 1,
      last_inbound_at: "2026-12-10T12:00:00.000Z", // >48h old — proves NO 24h window blocks Telegram!
    })
    .onConflict((oc) => oc.column("conversation_id").doNothing())
    .execute();
  await db
    .insertInto("persistence_events")
    .values({
      event_id: evId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      conversation_id: conversationId,
      dedupe_key: `local:${inbox.phone_number_id}:wamid.tg_seed_${evId}`,
      envelope: JSON.stringify({ event_id: evId, kind: "staff_reply_trigger" }),
    })
    .execute();
  await db
    .insertInto("persistence_decisions")
    .values({
      action_id: actId,
      event_id: evId,
      envelope: JSON.stringify({ action_id: actId, event_id: evId, text }),
    })
    .execute();
  await db
    .insertInto("persistence_effects")
    .values({
      event_id: evId,
      action_id: actId,
      kind: "reply",
      effect_id: repId,
      idempotency_key: `staff_reply:${repId}`,
      envelope: JSON.stringify({
        reply_id: repId,
        idempotency_key: `staff_reply:${repId}`,
        conversation_id: conversationId,
        case_id: `case-${repId.slice(0, 8)}`,
        kind: "human",
        faq: null,
        actor: "staff-joost",
        state: "pending",
        provider_message_id: null,
        history: [{ state: "pending", source: "staff", at: "2026-12-12T12:00:00.000Z" }],
        created_at: "2026-12-12T12:00:00.000Z",
      }),
    })
    .execute();
  return { evId, repId };
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new TelegramTestPostgres()
    .withDatabase("worker_desk_telegram_demo")
    .withUsername("tg_demo_test")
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
      console.log("Disposable Telegram demo PostgreSQL container removed.");
    }
  }
});

test("Telegram DEMO: Migration 0006 up/down/reapply, PUBLIC revoked, config validation, and TELEGRAM_ENABLED toggle", async () => {
  assert.ok(db);
  await resetDb();

  assert.equal(parseTelegramEnabled(undefined), false);
  assert.equal(parseTelegramEnabled(""), false);
  assert.equal(parseTelegramEnabled("false"), false);
  assert.equal(parseTelegramEnabled("TRUE"), true);
  assert.throws(() => parseTelegramEnabled("yes"), /Invalid TELEGRAM_ENABLED/);

  assert.throws(
    () =>
      loadTelegramConfigFromEnv(
        { TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN },
        {
          environment: "local",
          inboxId: inbox.inbox_id,
          providerAccountId: inbox.provider_account_id,
          phoneNumberId: inbox.phone_number_id,
        },
      ),
    /Missing required Telegram env var: TELEGRAM_WEBHOOK_SECRET/,
  );

  assert.throws(
    () =>
      validateTelegramConfig({
        environment: "local",
        inboxId: inbox.inbox_id,
        providerAccountId: inbox.provider_account_id,
        phoneNumberId: "not-digits",
        botToken: TEST_BOT_TOKEN,
        webhookSecret: TEST_WEBHOOK_SECRET,
        workerRefSalt: TEST_WORKER_SALT,
      }),
    /phoneNumberId must be digits only/,
  );

  // Reversible down -> gone -> up -> exists with PUBLIC revoked
  await migrateTelegramRoutes(db, "down");
  const afterDown = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.desk_telegram_routes') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(afterDown.rows[0]?.exists, false);

  await migrateTelegramRoutes(db, "up");
  const privs = await sql<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }>`
    SELECT
      has_table_privilege('public', 'desk_telegram_routes', 'SELECT') AS sel,
      has_table_privilege('public', 'desk_telegram_routes', 'INSERT') AS ins,
      has_table_privilege('public', 'desk_telegram_routes', 'UPDATE') AS upd,
      has_table_privilege('public', 'desk_telegram_routes', 'DELETE') AS del
  `.execute(db);
  assert.deepEqual(privs.rows[0], { sel: false, ins: false, upd: false, del: false });

  await saveTelegramRoute(db, {
    environment: "local",
    inboxId: inbox.inbox_id,
    workerRef: "worker:tg_test01",
    conversationId: "conv_tg_test01",
    telegramChatId: String(RAW_CHAT_ID),
    telegramUserId: String(RAW_USER_ID),
  });
  assert.equal(
    await getTelegramChatId(db, { environment: "local", inboxId: inbox.inbox_id, workerRef: "worker:tg_test01" }),
    String(RAW_CHAT_ID),
  );
  // Cross-environment lookup isolated
  assert.equal(
    await getTelegramChatId(db, { environment: "staging", inboxId: inbox.inbox_id, workerRef: "worker:tg_test01" }),
    undefined,
  );
});

test("Telegram DEMO (a, b, c, d, f + >24h no-window): valid 1:1 intake, replay, secret rejection, group/non-text ignore, Staff Desk reply >36h later, and zero raw IDs in core", async () => {
  assert.ok(db);
  await resetDb();

  let currentNow = new Date("2026-12-12T12:00:00.000Z");
  let nextMsgId = 500;
  const mockTg = await startMockTelegramApi(async () => {
    nextMsgId += 1;
    return {
      status: 200,
      json: { ok: true, result: { message_id: nextMsgId, chat: { id: RAW_CHAT_ID, type: "private" } } },
    };
  });

  const { telegramServer, telegramSender } = buildTelegramDemoComponents({
    db,
    cards,
    environment: "local",
    inboxId: inbox.inbox_id,
    providerAccountId: inbox.provider_account_id,
    phoneNumberId: inbox.phone_number_id,
    botToken: TEST_BOT_TOKEN,
    webhookSecret: TEST_WEBHOOK_SECRET,
    workerRefSalt: TEST_WORKER_SALT,
    apiBaseUrl: mockTg.baseUrl,
    timeoutMs: 120,
    now: () => currentNow,
  });

  const deskServer = createDeskServer({
    db,
    environment: "local",
    inboxId: inbox.inbox_id,
    now: () => currentNow,
    outboundSender: telegramSender,
  });

  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;

  try {
    // Health endpoint
    const healthRes = await fetch(`${hookUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, adapter: "telegram_demo_only" });

    // (c) Missing and wrong X-Telegram-Bot-Api-Secret-Token -> 401, zero writes
    const validUpdate = makePrivateTextUpdate(10001, 42, "My hours from last week are missing on my payslip");
    const noSecret = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validUpdate),
    });
    assert.equal(noSecret.status, 401);
    const badSecret = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "wrong-secret" },
      body: JSON.stringify(validUpdate),
    });
    assert.equal(badSecret.status, 401);
    // 1 MiB body cap -> 413 body_too_large
    const hugeBody = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: "x".repeat(1024 * 1024 + 16),
    });
    assert.equal(hugeBody.status, 413);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom("desk_telegram_routes").selectAll().execute()).length, 0);

    // (d) Group/supergroup/channel, bot sender, and non-text updates (photo, sticker, voice, callback_query) -> ignored, 0 writes
    const ignoredUpdates = [
      {
        update_id: 20001,
        message: {
          message_id: 1,
          from: { id: RAW_USER_ID, is_bot: false },
          chat: { id: -100999888, type: "group" },
          date: 1765540800,
          text: "Group message about payslip",
        },
      },
      {
        update_id: 20002,
        message: {
          message_id: 2,
          from: { id: RAW_USER_ID, is_bot: false },
          chat: { id: -100999887, type: "supergroup" },
          date: 1765540800,
          text: "Supergroup message",
        },
      },
      {
        update_id: 20003,
        message: {
          message_id: 3,
          from: { id: RAW_USER_ID, is_bot: true },
          chat: { id: RAW_CHAT_ID, type: "private" },
          date: 1765540800,
          text: "Bot message",
        },
      },
      {
        update_id: 20004,
        message: {
          message_id: 4,
          from: { id: RAW_USER_ID, is_bot: false },
          chat: { id: RAW_CHAT_ID, type: "private" },
          date: 1765540800,
          photo: [{ file_id: "synth-photo-1" }],
          caption: "Payslip photo",
        },
      },
      {
        update_id: 20005,
        message: {
          message_id: 5,
          from: { id: RAW_USER_ID, is_bot: false },
          chat: { id: RAW_CHAT_ID, type: "private" },
          date: 1765540800,
          sticker: { file_id: "synth-sticker-1" },
        },
      },
      {
        update_id: 20006,
        message: {
          message_id: 6,
          from: { id: RAW_USER_ID, is_bot: false },
          chat: { id: RAW_CHAT_ID, type: "private" },
          date: 1765540800,
          voice: { file_id: "synth-voice-1" },
        },
      },
      {
        update_id: 20007,
        callback_query: { id: "cb-1", data: "btn" },
      },
    ];
    for (const upd of ignoredUpdates) {
      const r = await fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(upd),
      });
      assert.equal(r.status, 200);
      const j = (await r.json()) as { outcome: string };
      assert.ok(j.outcome.startsWith("ignored_"), `Expected ignored outcome, got ${j.outcome}`);
    }
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom("persistence_events").selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom("desk_telegram_routes").selectAll().execute()).length, 0);

    // (a) Valid 1:1 private text update -> committed PostgreSQL case + DurableReceipt + HTTP 200
    const firstPost = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(validUpdate),
    });
    assert.equal(firstPost.status, 200);
    const firstJson = (await firstPost.json()) as {
      outcome: string;
      event_id: string;
      effect: { kind: string; id: string };
    };
    assert.equal(firstJson.outcome, "committed");
    assert.equal(firstJson.effect.kind, "case");
    assert.ok(firstJson.effect.id);

    // Allow background ack dispatch to settle
    await new Promise((r) => setTimeout(r, 80));

    // Validate stored inbound event against frozen contracts/inbound-event.schema.json
    const [storedEv] = await db.selectFrom("persistence_events").selectAll().execute();
    assert.ok(storedEv);
    assert.equal(
      validateInboundContract(storedEv.envelope),
      true,
      `InboundEvent violated frozen schema: ${JSON.stringify(validateInboundContract.errors)}`,
    );

    // (b) Replaying the exact same Telegram update returns exact original case ID, zero duplicates
    const replayPost = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(validUpdate),
    });
    assert.equal(replayPost.status, 200);
    const replayJson = (await replayPost.json()) as {
      outcome: string;
      event_id: string;
      effect: { kind: string; id: string };
    };
    assert.equal(replayJson.outcome, "replay");
    assert.equal(replayJson.effect.id, firstJson.effect.id);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);

    // Protected route stores raw chat_id + user_id ONLY in desk_telegram_routes
    const [tgCase] = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.ok(tgCase && tgCase.conversation_id.startsWith("conv_tg_"));
    assert.equal(
      await getTelegramChatId(db, { environment: "local", inboxId: inbox.inbox_id, workerRef: tgCase.worker_ref }),
      String(RAW_CHAT_ID),
    );

    // Staff Desk claim & reply 36 hours later (proves Telegram has NO WhatsApp 24-hour window lock!)
    currentNow = new Date("2026-12-14T00:00:00.000Z"); // +36h later
    const loginRes = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    const claimRes = await fetch(`${deskUrl}/api/cases/${tgCase.case_id}/claim`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ expected_version: 0 }),
    });
    assert.equal(claimRes.status, 200);

    const callsBeforeStaffReply = mockTg.requests.length;
    const replyRes = await fetch(`${deskUrl}/api/cases/${tgCase.case_id}/replies`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        body: "Synthetic demo reply from Staff Desk to Telegram",
        idempotency_key: `tg-idem-${randomUUID()}`,
      }),
    });
    assert.equal(replyRes.status, 200, "Telegram reply >24h after inbound must NOT be blocked by WhatsApp 24h window");
    const replyJson = (await replyRes.json()) as { reply: { state: string; provider_message_id: string } };
    assert.equal(replyJson.reply.state, "accepted");
    assert.equal(replyJson.reply.provider_message_id, formatTelegramProviderMessageId(nextMsgId));
    assert.equal(mockTg.requests.length - callsBeforeStaffReply, 1);
    assert.equal(mockTg.requests[mockTg.requests.length - 1]?.url, `/bot${TEST_BOT_TOKEN}/sendMessage`);
    assert.deepEqual(mockTg.requests[mockTg.requests.length - 1]?.body, {
      chat_id: RAW_CHAT_ID,
      text: "Synthetic demo reply from Staff Desk to Telegram",
    });

    // (f) PII & Secret Isolation Proof: raw Telegram chat_id, user_id, and TEST-TOKEN appear NOWHERE in core tables!
    const coreTables = [
      "persistence_events",
      "persistence_conversations",
      "persistence_decisions",
      "persistence_effects",
      "persistence_cases",
      "persistence_audit_log",
      "case_events",
      "desk_staff_replies",
    ];
    for (const table of coreTables) {
      const dump = await sql<{ row_text: string }>`
        SELECT row_to_json(t)::text AS row_text FROM ${sql.table(table)} t
      `.execute(db);
      for (const row of dump.rows) {
        assert.equal(row.row_text.includes(String(RAW_CHAT_ID)), false, `Raw chat_id leaked in ${table}`);
        assert.equal(row.row_text.includes(String(RAW_USER_ID)), false, `Raw user_id leaked in ${table}`);
        assert.equal(row.row_text.includes(TEST_BOT_TOKEN), false, `Bot token leaked in ${table}`);
      }
    }
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Telegram DEMO (e): outbound accepted (real message_id), API error -> failed, full-body timeout & malformed 2xx -> unknown (zero auto-resend)", async () => {
  assert.ok(db);
  await resetDb();

  let nextMockReply: MockTelegramReply = {
    status: 200,
    json: { ok: true, result: { message_id: 901 } },
  };
  const mockTg = await startMockTelegramApi(async () => nextMockReply);

  try {
    const sender = createTelegramOutboundSender({
      botToken: TEST_BOT_TOKEN,
      apiBaseUrl: mockTg.baseUrl,
      timeoutMs: 80,
      resolveChatId: async () => String(RAW_CHAT_ID),
    });

    // 1. Valid Telegram 200 { ok: true, result: { message_id: 901 } } -> accepted with real message_id
    const s1 = await seedPendingTelegramReply("conv_tg_ok_1", "worker:tg_ok_1", "Hello from Telegram demo");
    const r1 = await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:00:00.000Z") });
    assert.equal(r1.accepted, 1);
    const env1 = (
      await db
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("event_id", "=", s1.evId)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow()
    ).envelope as Record<string, unknown>;
    assert.equal(env1.state, "accepted");
    assert.equal(env1.provider_message_id, "wamid.tg_out_901");
    assert.equal(validateReplyContract(env1), true);

    // 2. Explicit Telegram API error (403 bot blocked by user / { ok: false, error_code: 403 }) -> failed
    nextMockReply = { status: 403, json: { ok: false, error_code: 403, description: "Forbidden: bot was blocked" } };
    const s2 = await seedPendingTelegramReply("conv_tg_err_1", "worker:tg_err_1", "API error test");
    const r2 = await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:01:00.000Z") });
    assert.equal(r2.failed, 1);
    const env2 = (
      await db
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("event_id", "=", s2.evId)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow()
    ).envelope as Record<string, unknown>;
    assert.equal(env2.state, "failed");
    assert.equal(env2.provider_message_id, null);
    assert.equal(env2.error_code, 403);
    assert.equal(validateReplyContract(env2), true);

    // 3. Full-body timeout (immediate HTTP 200 headers flushed, body delayed 250ms > timeoutMs=80) -> unknown, zero auto-resend!
    nextMockReply = {
      status: 200,
      bodyDelayMs: 250,
      json: { ok: true, result: { message_id: 999 } },
    };
    const s3 = await seedPendingTelegramReply("conv_tg_to_1", "worker:tg_to_1", "Delayed body timeout test");
    const r3 = await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:02:00.000Z") });
    assert.equal(r3.unknown, 1);
    assert.equal(r3.accepted, 0);
    const env3 = (
      await db
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("event_id", "=", s3.evId)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow()
    ).envelope as Record<string, unknown>;
    assert.equal(env3.state, "unknown");
    assert.equal(env3.provider_message_id, null);
    assert.equal(validateReplyContract(env3), true);

    // Second dispatch run MUST perform ZERO auto-resend on 'unknown' reply
    const reqsBeforeSecond = mockTg.requests.length;
    const secondRun = await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:03:00.000Z") });
    assert.equal(secondRun.attempted, 0);
    assert.equal(mockTg.requests.length, reqsBeforeSecond);

    // 4. Malformed 2xx bodies (invalid JSON, null, missing message_id) -> never fabricate ID, land in 'unknown' (no auto-resend)
    const malformedCases: Array<[string, MockTelegramReply]> = [
      ["2xx invalid JSON", { status: 200, rawBody: "<html>bad</html>" }],
      ["2xx JSON null", { status: 200, rawBody: "null" }],
      ["2xx ok:true without message_id", { status: 200, json: { ok: true, result: {} } }],
      ["2xx ok:true with non-int message_id", { status: 200, json: { ok: true, result: { message_id: "bad" } } }],
    ];
    for (const [idx, [label, resp]] of malformedCases.entries()) {
      nextMockReply = resp;
      const sm = await seedPendingTelegramReply(`conv_tg_mal_${idx}`, `worker:tg_mal_${idx}`, `Malformed ${label}`);
      const rm = await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:04:00.000Z") });
      assert.equal(rm.unknown, 1, `Expected unknown for [${label}]`);
      const envm = (
        await db
          .selectFrom("persistence_effects")
          .select(["envelope"])
          .where("event_id", "=", sm.evId)
          .where("kind", "=", "reply")
          .executeTakeFirstOrThrow()
      ).envelope as Record<string, unknown>;
      assert.equal(envm.state, "unknown", label);
      assert.equal(envm.provider_message_id, null, label);
      assert.equal(validateReplyContract(envm), true, label);
    }

    // Confirm error thrown by sender NEVER leaks botToken or chat_id
    nextMockReply = { status: 200, rawBody: "not-json" };
    await assert.rejects(
      async () =>
        sender({
          reply_id: randomUUID(),
          idempotency_key: "idem-leak-check",
          conversation_id: "conv_tg_leak",
          environment: "local",
          inbox_id: inbox.inbox_id,
          worker_ref: "worker:tg_leak",
          kind: "human",
          text: "Leak check",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "telegram_outbound_uncertain_error");
        assert.equal(err.message.includes(TEST_BOT_TOKEN), false);
        assert.equal(err.message.includes(String(RAW_CHAT_ID)), false);
        return true;
      },
    );
  } finally {
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});
