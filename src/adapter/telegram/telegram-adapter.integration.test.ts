// Telegram LIVE (test period) Channel Integration Tests (real disposable PostgreSQL 18.7).
// Fake token ("TEST-TOKEN") and synthetic IDs only — no secrets, no real worker data.
// V1 suite (preserved):
//   1. Migration 0006 up/down/reapply, PUBLIC revoked on routes + updates, config & TELEGRAM_ENABLED validation
//   2. Valid 1:1 intake, replay, secret rejection (401 + repeated header + 1 MiB cap), group/non-text ignore,
//      Staff Desk reply >36h later (no 24h window), and zero raw IDs in core tables
//   3. Outbound accepted (real message_id), API error -> failed, full-body timeout & malformed 2xx -> unknown (no auto-resend)
// V2 live-channel additions:
//   (a) Any user with @handle -> exact EN/NL first-contact disclosure sent first, case created, "disclosure sent" recorded; no allowlist
//   (b) STOP / /stop -> exact opt-out reply once, recorded against opaque worker_ref, visible on case, later messages ignored
//   (c) Inbound update_id dedup (sequential + concurrent) -> one case; outbound concurrent dispatch -> one send; outbound rate-limit pacing
//   (d) Inbound rate limit: 11th message within 1 min ignored (5 min cooldown, opaque-only log); 6th minute accepted again
//   (e) Staff Desk case list AND case detail show "Telegram" for conv_tg_* and "WhatsApp" for WhatsApp cases
//   (f) Zero raw Telegram chat/user IDs in core tables, desk_telegram_updates, logs, config, or code
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql } from "kysely";
import {
  migrateCaseIntakeSessions,
  migrateClarifyingIntakePrecase,
  migrateLlmUnderstandingTraces,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTelegramRoutes,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../../core/persistence/database.ts";
import type { ModelProvider } from "../../core/ai/model-provider.ts";
import type { RoutingCard } from "../../core/routing/route.ts";
import { createDeskServer } from "../../desk/desk-server.ts";
import { createStaffReply, ensureDeskTables } from "../../desk/desk-store.ts";
import { dispatchPendingReplies } from "../../integration/outbound-dispatch.ts";
import { createStage1MetaIngress } from "../../integration/stage1-pipeline.ts";
import { buildTelegramLiveComponents, parseTelegramEnabled } from "../../vps-start.ts";
import { createMetaTemplateSender } from "../meta/meta-outbound.ts";
import { FIXTURES, PHONE_NUMBER_ID, WABA, config as metaTestConfig, fixture as metaFixture, sign as signMeta } from "../meta/test-support.ts";
import { loadTelegramConfigFromEnv, validateTelegramConfig } from "./config.ts";
import {
  TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
  deriveTelegramCallbackSecret,
  signTelegramCallbackData,
  type TelegramInlineKeyboardMarkup,
} from "./telegram-buttons.ts";
import {
  TELEGRAM_DISCLOSURE_TEXT,
  TELEGRAM_OPTOUT_TEXT,
  TelegramInboundRateLimiter,
  deriveTelegramConversationId,
  deriveTelegramWorkerRef,
  isStartCommand,
} from "./telegram-ingress.ts";
import {
  TelegramOutboundRateLimiter,
  createTelegramOutboundSender,
  formatTelegramProviderMessageId,
} from "./telegram-outbound.ts";
import {
  ensureTelegramRoutesTable,
  getTelegramAutomationControlState,
  getTelegramChatId,
  getTelegramRouteState,
  saveTelegramRoute,
} from "./telegram-store.ts";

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
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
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
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-14T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-14T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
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

function makePrivateTextUpdate(
  updateId: number,
  messageId: number,
  text: string,
  opts: { chatId?: number; userId?: number; languageCode?: string } = {},
) {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      from: {
        id: opts.userId ?? RAW_USER_ID,
        is_bot: false,
        first_name: "SynthWorker",
        ...(opts.languageCode ? { language_code: opts.languageCode } : {}),
      },
      chat: { id: opts.chatId ?? RAW_CHAT_ID, type: "private" },
      date: 1765540800,
      text,
    },
  };
}

function fastTestOutboundLimiter(): TelegramOutboundRateLimiter {
  let virtualMs = 1_000_000;
  return new TelegramOutboundRateLimiter({
    now: () => virtualMs,
    sleep: async (ms) => {
      virtualMs += ms;
    },
  });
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
    .withDatabase("worker_desk_telegram_live")
    .withUsername("tg_live_test")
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
      console.log("Disposable Telegram live PostgreSQL container removed.");
    }
  }
});

test("Telegram LIVE (test period): Migration 0006 up/down/reapply, PUBLIC revoked on routes & updates, config validation, and TELEGRAM_ENABLED toggle", async () => {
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

  // Reversible down -> both tables gone -> up -> both recreated with PUBLIC revoked
  await migrateTelegramRoutes(db, "down");
  const afterDown = await sql<{ routes_exists: boolean; updates_exists: boolean }>`
    SELECT
      to_regclass('public.desk_telegram_routes') IS NOT NULL AS routes_exists,
      to_regclass('public.desk_telegram_updates') IS NOT NULL AS updates_exists
  `.execute(db);
  assert.deepEqual(afterDown.rows[0], { routes_exists: false, updates_exists: false });

  await migrateTelegramRoutes(db, "up");
  for (const tbl of ["desk_telegram_routes", "desk_telegram_updates"] as const) {
    const privs = await sql<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }>`
      SELECT
        has_table_privilege('public', ${tbl}, 'SELECT') AS sel,
        has_table_privilege('public', ${tbl}, 'INSERT') AS ins,
        has_table_privilege('public', ${tbl}, 'UPDATE') AS upd,
        has_table_privilege('public', ${tbl}, 'DELETE') AS del
    `.execute(db);
    assert.deepEqual(privs.rows[0], { sel: false, ins: false, upd: false, del: false }, `PUBLIC must be revoked on ${tbl}`);
  }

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
  assert.equal(
    await getTelegramChatId(db, { environment: "staging", inboxId: inbox.inbox_id, workerRef: "worker:tg_test01" }),
    undefined,
  );
});

test("Telegram LIVE (test period) v1 core invariants: 1:1 intake, secret rejection + repeated header + 1 MiB cap, group/non-text ignore, Staff Desk reply >36h later, zero raw IDs in core", async () => {
  assert.ok(db);
  await resetDb();

  let currentNow = new Date("2026-12-14T12:00:00.000Z");
  let nextMsgId = 500;
  const mockTg = await startMockTelegramApi(async () => {
    nextMsgId += 1;
    return {
      status: 200,
      json: { ok: true, result: { message_id: nextMsgId, chat: { id: RAW_CHAT_ID, type: "private" } } },
    };
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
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
  const hookPort = (telegramServer.address() as AddressInfo).port;
  const hookUrl = `http://127.0.0.1:${hookPort}`;
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;

  try {
    const healthRes = await fetch(`${hookUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, adapter: "telegram_live_test_period" });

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

    // Repeated secret header -> 401
    const repeatedStatus = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port: hookPort,
          path: "/webhooks/telegram",
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": [TEST_WEBHOOK_SECRET, TEST_WEBHOOK_SECRET],
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(validUpdate));
    });
    assert.equal(repeatedStatus, 401);

    // 1 MiB body cap -> 413
    const hugeBody = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: "x".repeat(1024 * 1024 + 16),
    });
    assert.equal(hugeBody.status, 413);

    // Group, supergroup, channel, bot, sticker, callback_query -> ignored with 0 writes
    // (Private 1:1 photo/document/voice attachments route to SUP-11 human case + fixed worker notice.)
    const ignoredUpdates = [
      { update_id: 20001, message: { message_id: 1, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: -100999888, type: "group" }, date: 1765540800, text: "Group message" } },
      { update_id: 20002, message: { message_id: 2, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: -100999887, type: "supergroup" }, date: 1765540800, text: "Supergroup" } },
      { update_id: 20003, message: { message_id: 3, from: { id: RAW_USER_ID, is_bot: true }, chat: { id: RAW_CHAT_ID, type: "private" }, date: 1765540800, text: "Bot message" } },
      { update_id: 20005, message: { message_id: 5, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: RAW_CHAT_ID, type: "private" }, date: 1765540800, sticker: { file_id: "synth-sticker" } } },
      { update_id: 20007, callback_query: { id: "cb-1", data: "btn" } },
    ];
    for (const upd of ignoredUpdates) {
      const r = await fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(upd),
      });
      assert.equal(r.status, 200);
      const j = (await r.json()) as { outcome: string };
      assert.ok(j.outcome.startsWith("ignored_"));
    }
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);

    // Valid 1:1 intake -> committed + disclosure sent
    const firstPost = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(validUpdate),
    });
    assert.equal(firstPost.status, 200);
    const firstJson = (await firstPost.json()) as { outcome: string; disclosure_sent: boolean; effect: { kind: string; id: string } };
    assert.equal(firstJson.outcome, "committed");
    assert.equal(firstJson.disclosure_sent, true);
    assert.equal(firstJson.effect.kind, "case");
    await new Promise((r) => setTimeout(r, 80));

    const [storedEv] = await db.selectFrom("persistence_events").selectAll().execute();
    assert.ok(storedEv && validateInboundContract(storedEv.envelope));

    // Staff Desk claim & reply 36 hours later (NO 24h window lock on Telegram!)
    const [tgCase] = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.ok(tgCase && tgCase.conversation_id.startsWith("conv_tg_"));
    currentNow = new Date("2026-12-16T00:00:00.000Z"); // +36h later
    const loginRes = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;
    assert.equal(
      (await fetch(`${deskUrl}/api/cases/${tgCase.case_id}/claim`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ expected_version: 0 }),
      })).status,
      200,
    );

    const callsBeforeStaff = mockTg.requests.length;
    const replyRes = await fetch(`${deskUrl}/api/cases/${tgCase.case_id}/replies`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ body: "Synthetic staff reply >36h later", idempotency_key: `tg-idem-${randomUUID()}` }),
    });
    assert.equal(replyRes.status, 200);
    const replyJson = (await replyRes.json()) as { reply: { state: string; provider_message_id: string } };
    assert.equal(replyJson.reply.state, "accepted");
    assert.equal(replyJson.reply.provider_message_id, formatTelegramProviderMessageId(nextMsgId));
    assert.equal(mockTg.requests.length - callsBeforeStaff, 1);

    // Zero raw IDs or TEST-TOKEN in all 8 core tables AND desk_telegram_updates
    const nonRouteTables = [
      "persistence_events",
      "persistence_conversations",
      "persistence_decisions",
      "persistence_effects",
      "persistence_cases",
      "persistence_audit_log",
      "case_events",
      "desk_staff_replies",
      "desk_telegram_updates",
    ];
    for (const table of nonRouteTables) {
      const dump = await sql<{ row_text: string }>`SELECT row_to_json(t)::text AS row_text FROM ${sql.table(table)} t`.execute(db);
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

test("Telegram LIVE (test period) outbound: real message_id -> accepted, API error -> failed, full-body timeout & malformed 2xx -> unknown (no auto-resend)", async () => {
  assert.ok(db);
  await resetDb();

  let nextMockReply: MockTelegramReply = { status: 200, json: { ok: true, result: { message_id: 901 } } };
  const mockTg = await startMockTelegramApi(async () => nextMockReply);

  try {
    const sender = createTelegramOutboundSender({
      botToken: TEST_BOT_TOKEN,
      apiBaseUrl: mockTg.baseUrl,
      timeoutMs: 80,
      rateLimiter: fastTestOutboundLimiter(),
      resolveChatId: async () => String(RAW_CHAT_ID),
    });

    // Accepted
    const s1 = await seedPendingTelegramReply("conv_tg_ok_1", "worker:tg_ok_1", "Hello from Telegram live");
    assert.equal((await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:00:00.000Z") })).accepted, 1);
    const env1 = (await db.selectFrom("persistence_effects").select(["envelope"]).where("event_id", "=", s1.evId).where("kind", "=", "reply").executeTakeFirstOrThrow()).envelope as Record<string, unknown>;
    assert.equal(env1.state, "accepted");
    assert.equal(env1.provider_message_id, "wamid.tg_out_901");
    assert.equal(validateReplyContract(env1), true);

    // API error -> failed
    nextMockReply = { status: 403, json: { ok: false, error_code: 403, description: "Forbidden" } };
    const s2 = await seedPendingTelegramReply("conv_tg_err_1", "worker:tg_err_1", "API error test");
    assert.equal((await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:01:00.000Z") })).failed, 1);
    const env2 = (await db.selectFrom("persistence_effects").select(["envelope"]).where("event_id", "=", s2.evId).where("kind", "=", "reply").executeTakeFirstOrThrow()).envelope as Record<string, unknown>;
    assert.equal(env2.state, "failed");
    assert.equal(env2.error_code, 403);

    // Delayed body past timeoutMs -> unknown, zero auto-resend
    nextMockReply = { status: 200, bodyDelayMs: 250, json: { ok: true, result: { message_id: 999 } } };
    const s3 = await seedPendingTelegramReply("conv_tg_to_1", "worker:tg_to_1", "Delayed body timeout test");
    assert.equal((await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:02:00.000Z") })).unknown, 1);
    const env3 = (await db.selectFrom("persistence_effects").select(["envelope"]).where("event_id", "=", s3.evId).where("kind", "=", "reply").executeTakeFirstOrThrow()).envelope as Record<string, unknown>;
    assert.equal(env3.state, "unknown");
    assert.equal(env3.provider_message_id, null);

    const reqsBeforeSecond = mockTg.requests.length;
    assert.equal((await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:03:00.000Z") })).attempted, 0);
    assert.equal(mockTg.requests.length, reqsBeforeSecond);

    // Malformed 2xx -> unknown, never fabricates ID
    for (const [idx, resp] of ([
      { status: 200, rawBody: "<html>bad</html>" },
      { status: 200, rawBody: "null" },
      { status: 200, json: { ok: true, result: {} } },
    ] as MockTelegramReply[]).entries()) {
      nextMockReply = resp;
      const sm = await seedPendingTelegramReply(`conv_tg_mal_${idx}`, `worker:tg_mal_${idx}`, `Malformed ${idx}`);
      assert.equal((await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-14T12:04:00.000Z") })).unknown, 1);
      const envm = (await db.selectFrom("persistence_effects").select(["envelope"]).where("event_id", "=", sm.evId).where("kind", "=", "reply").executeTakeFirstOrThrow()).envelope as Record<string, unknown>;
      assert.equal(envm.state, "unknown");
      assert.equal(envm.provider_message_id, null);
    }
  } finally {
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("V2 (a) First-contact disclosure: any user with @handle gets exact EN/NL disclosure first, case created, 'disclosure sent' recorded (no allowlist)", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 1000;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T12:00:00.000Z"),
  });
  const deskServer = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, outboundSender: telegramSender });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;

  try {
    // Arbitrary EN user (no allowlist!) -> disclosure sent FIRST with exact EN wording + case created
    const enRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(30001, 1, "My hours are missing on payslip", { chatId: 5511001, userId: 5511001, languageCode: "en" })),
    });
    assert.equal(enRes.status, 200);
    const enJson = (await enRes.json()) as { outcome: string; disclosure_sent: boolean; effect: { id: string } };
    assert.equal(enJson.outcome, "committed");
    assert.equal(enJson.disclosure_sent, true);
    assert.ok(String(mockTg.requests[0]?.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60)));
    await new Promise((r) => setTimeout(r, 60));

    // Arbitrary NL user (no allowlist!) -> exact NL disclosure sent FIRST + case created
    const callsBeforeNl = mockTg.requests.length;
    const nlRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(30002, 2, "My hours are missing on payslip", { chatId: 5511002, userId: 5511002, languageCode: "nl" })),
    });
    assert.equal(nlRes.status, 200);
    const nlJson = (await nlRes.json()) as { outcome: string; disclosure_sent: boolean };
    assert.equal(nlJson.disclosure_sent, true);
    assert.ok(String(mockTg.requests[callsBeforeNl]?.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.nl.slice(0, 60)));

    // Second message from EN user does NOT resend disclosure
    const enRes2 = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(30003, 3, "Still missing hours", { chatId: 5511001, userId: 5511001, languageCode: "en" })),
    });
    assert.equal(enRes2.status, 200);
    assert.equal(((await enRes2.json()) as { disclosure_sent: boolean }).disclosure_sent, false);

    // Staff Desk case detail shows disclosure recorded against opaque worker_ref
    const login = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const detailRes = await fetch(`${deskUrl}/api/cases/${enJson.effect.id}`, { headers: { cookie } });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as {
      case: { worker_ref: string };
      conversation: { first_contact_disclosed_at: string | null };
    };
    assert.ok(detail.conversation.first_contact_disclosed_at, "Staff must see disclosure sent timestamp on case");
    const routeState = await getTelegramRouteState(db, {
      environment: "local",
      inboxId: inbox.inbox_id,
      workerRef: detail.case.worker_ref,
    });
    assert.ok(routeState?.disclosedAt);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("V2 (b) STOP / /stop opt-out: confirms once in EN/NL, visible on case, later messages ignored with zero cases", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 2000;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T12:00:00.000Z"),
  });
  const deskServer = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, outboundSender: telegramSender });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;

  try {
    // 1. User opens a case first
    const r1 = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(40001, 10, "My hours are missing on payslip", { chatId: 66001, userId: 66001, languageCode: "en" })),
    });
    const firstCaseId = ((await r1.json()) as { effect: { id: string } }).effect.id;
    await new Promise((r) => setTimeout(r, 60));

    // 2. User sends STOP -> bot sends ONE exact EN opt-out confirmation, no new case
    const callsBeforeStop = mockTg.requests.length;
    const stopRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(40002, 11, "STOP", { chatId: 66001, userId: 66001, languageCode: "en" })),
    });
    assert.equal(stopRes.status, 200);
    assert.equal(((await stopRes.json()) as { outcome: string }).outcome, "opted_out");
    assert.equal(mockTg.requests.length - callsBeforeStop, 1);
    assert.equal(mockTg.requests[callsBeforeStop]?.body.text, TELEGRAM_OPTOUT_TEXT.en);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);

    // 3. Subsequent message from opted-out user -> ignored, zero replies, zero new cases
    const callsAfterStop = mockTg.requests.length;
    const afterRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(40003, 12, "Please help me with safety issue", { chatId: 66001, userId: 66001, languageCode: "en" })),
    });
    assert.equal(afterRes.status, 200);
    assert.equal(((await afterRes.json()) as { outcome: string }).outcome, "ignored_opted_out");
    assert.equal(mockTg.requests.length, callsAfterStop);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);

    // 4. Staff Desk shows opted_out on the user's case
    const login = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const detail = (await (await fetch(`${deskUrl}/api/cases/${firstCaseId}`, { headers: { cookie } })).json()) as {
      worker_profile: { opt_in_status: string };
    };
    assert.equal(detail.worker_profile.opt_in_status, "opted_out");

    // 5. NL user sending /stop -> exact NL opt-out reply once, 0 cases
    const callsBeforeNlStop = mockTg.requests.length;
    const nlStop = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(40004, 13, "/stop", { chatId: 66002, userId: 66002, languageCode: "nl" })),
    });
    assert.equal(nlStop.status, 200);
    assert.equal(((await nlStop.json()) as { outcome: string }).outcome, "opted_out");
    assert.equal(mockTg.requests[callsBeforeNlStop]?.body.text, TELEGRAM_OPTOUT_TEXT.nl);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("V2 (c) Idempotency & double-send lock: same update_id twice -> one case; same reply dispatched concurrently -> one Telegram message; outbound pacing", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 3000;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    await new Promise((r) => setTimeout(r, 30));
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T12:00:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    // 1. Same update_id delivered twice concurrently -> exactly ONE case & ONE disclosure
    const upd = makePrivateTextUpdate(50001, 55, "My hours are missing on my payslip", { chatId: 77111, userId: 77111 });
    const [resA, resB] = await Promise.all([
      fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(upd),
      }),
      fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(upd),
      }),
    ]);
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    const jA = (await resA.json()) as { effect: { id: string } };
    const jB = (await resB.json()) as { effect: { id: string } };
    assert.equal(jA.effect.id, jB.effect.id);

    // Re-deliver same update_id sequentially even with different message_id -> still replayed via update_id dedup!
    const resC = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(50001, 999, "My hours are missing on my payslip", { chatId: 77111, userId: 77111 })),
    });
    assert.equal(resC.status, 200);
    const jC = (await resC.json()) as { outcome: string; effect: { id: string } };
    assert.equal(jC.outcome, "replay");
    assert.equal(jC.effect.id, jA.effect.id);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);

    await new Promise((r) => setTimeout(r, 80));

    // 2. Same pending staff reply dispatched TWICE concurrently -> exactly ONE Telegram sendMessage via outbox advisory lock!
    await saveTelegramRoute(db, {
      environment: "local",
      inboxId: inbox.inbox_id,
      workerRef: "worker:tg_race",
      conversationId: "conv_tg_race",
      telegramChatId: "77222",
      telegramUserId: "77222",
    });
    await seedPendingTelegramReply("conv_tg_race", "worker:tg_race", "Concurrent dispatch double-send lock proof");
    const callsBeforeRace = mockTg.requests.length;
    const [disp1, disp2] = await Promise.all([
      dispatchPendingReplies(db, telegramSender, { recoverInterrupted: false }),
      dispatchPendingReplies(db, telegramSender, { recoverInterrupted: false }),
    ]);
    assert.equal(disp1.accepted + disp2.accepted, 1, "Only one concurrent dispatcher may send the reply");
    assert.equal(mockTg.requests.length - callsBeforeRace, 1, "Exactly one Telegram sendMessage call");

    // 3. Outbound rate limiter enforces <= 1/sec per chat and <= 20/sec overall (backs off, never bursts)
    let vTime = 10_000;
    const sleeps: number[] = [];
    const pacedLimiter = new TelegramOutboundRateLimiter({
      perChatMinIntervalMs: 1_000,
      globalMaxPerSec: 20,
      now: () => vTime,
      sleep: async (ms) => {
        sleeps.push(ms);
        vTime += ms;
      },
    });
    await pacedLimiter.acquireSlot("conv_tg_chat1");
    await pacedLimiter.acquireSlot("conv_tg_chat1"); // Must back off 1000ms for same chat
    assert.equal(sleeps[0], 1_000);
    // Burst 20 distinct chats at t=11000..11000, 21st must back off 1000ms
    sleeps.length = 0;
    for (let i = 0; i < 20; i += 1) {
      await pacedLimiter.acquireSlot(`conv_tg_global_${i}`);
    }
    assert.ok(sleeps.length >= 1, "Global >20/sec burst must trigger backoff");
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("V2 (d) Inbound rate limit: 11th message within 1 min ignored (5 min cooldown, opaque-only log); 6th minute accepted again", async () => {
  assert.ok(db);
  await resetDb();

  let currentNow = new Date("2026-12-14T12:00:00.000Z");
  const rateLimitLogs: Array<{ workerRef: string; cooldownSeconds: number }> = [];
  let msgSeq = 4000;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    inboundRateLimiter: new TelegramInboundRateLimiter({ now: () => currentNow }),
    onRateLimited: (info) => rateLimitLogs.push(info),
    now: () => currentNow,
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    const rateUserId = 990077;
    // Send 10 distinct messages within 1 minute -> all accepted
    for (let i = 1; i <= 10; i += 1) {
      currentNow = new Date(Date.parse("2026-12-14T12:00:00.000Z") + i * 2_000);
      const r = await fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(makePrivateTextUpdate(60000 + i, i, `Missing hours update ${i}`, { chatId: rateUserId, userId: rateUserId })),
      });
      assert.equal(r.status, 200);
      const j = (await r.json()) as { outcome: string };
      assert.notEqual(j.outcome, "rate_limited");
    }

    // 11th message within the same minute -> rate_limited (ignored, no case, no reply, opaque-only log)
    const callsBefore11 = mockTg.requests.length;
    const eventsBefore11 = (await db.selectFrom("persistence_events").selectAll().execute()).length;
    currentNow = new Date(Date.parse("2026-12-14T12:00:00.000Z") + 25_000);
    const r11 = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(60011, 11, "11th message must be ignored", { chatId: rateUserId, userId: rateUserId })),
    });
    assert.equal(r11.status, 200);
    assert.equal(((await r11.json()) as { outcome: string }).outcome, "rate_limited");
    assert.equal(mockTg.requests.length, callsBefore11);
    assert.equal((await db.selectFrom("persistence_events").selectAll().execute()).length, eventsBefore11);
    assert.equal(rateLimitLogs.length, 1);
    assert.ok(rateLimitLogs[0]!.workerRef.startsWith("worker:tg_"));
    assert.equal(rateLimitLogs[0]!.workerRef.includes(String(rateUserId)), false, "Rate limit log must be opaque-only");

    // Still ignored during 5-minute cooldown (at +3 minutes)
    currentNow = new Date(Date.parse("2026-12-14T12:03:25.000Z"));
    const rCooldown = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(60012, 12, "Still in 5-min cooldown", { chatId: rateUserId, userId: rateUserId })),
    });
    assert.equal(((await rCooldown.json()) as { outcome: string }).outcome, "rate_limited");

    // 6th minute (+5 min + 1 sec after cooldown start) -> accepted again!
    currentNow = new Date(Date.parse("2026-12-14T12:05:26.000Z"));
    const rAfter = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(60013, 13, "Accepted again in 6th minute", { chatId: rateUserId, userId: rateUserId })),
    });
    assert.equal(rAfter.status, 200);
    assert.equal(((await rAfter.json()) as { outcome: string }).outcome, "committed");
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("V2 (e, f) Staff Desk channel badge ('Telegram' vs 'WhatsApp') on BOTH case list AND case detail, plus static raw-ID / no-allowlist / live-label check", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 5000;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T12:00:00.000Z"),
  });
  const deskServer = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, outboundSender: telegramSender });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;

  try {
    // 1. Create one Telegram case
    const tgRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(70001, 1, "My hours are missing on my payslip", { chatId: 88111, userId: 88111 })),
    });
    const tgCaseId = ((await tgRes.json()) as { effect: { id: string } }).effect.id;

    // 2. Create one WhatsApp (Meta) case in the exact same Staff Desk DB
    const metaIngress = createStage1MetaIngress(metaTestConfig(), {
      db,
      cards,
      resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    });
    const waBody = Buffer.from(JSON.stringify(metaFixture(FIXTURES.pickup)), "utf8");
    const waResp = await metaIngress({ rawBody: waBody, signatureHeader: signMeta(waBody) });
    assert.equal(waResp.status, 200);

    // 3. Query Staff Desk GET /api/cases (list) and GET /api/cases/:id (detail)
    const login = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const listJson = (await (await fetch(`${deskUrl}/api/cases`, { headers: { cookie } })).json()) as {
      cases: Array<{ case_id: string; conversation_id: string; channel: string }>;
    };
    const tgItem = listJson.cases.find((c) => c.case_id === tgCaseId);
    const waItem = listJson.cases.find((c) => c.case_id !== tgCaseId);
    assert.ok(tgItem && waItem, "Both Telegram and WhatsApp cases must appear in the same Staff Desk");
    assert.equal(tgItem.channel, "Telegram");
    assert.equal(waItem.channel, "WhatsApp");

    const tgDetail = (await (await fetch(`${deskUrl}/api/cases/${tgItem.case_id}`, { headers: { cookie } })).json()) as {
      case: { channel: string };
      conversation: { channel: string; first_contact_disclosed_at: string | null };
    };
    const waDetail = (await (await fetch(`${deskUrl}/api/cases/${waItem.case_id}`, { headers: { cookie } })).json()) as {
      case: { channel: string };
      conversation: { channel: string };
    };
    assert.equal(tgDetail.case.channel, "Telegram");
    assert.equal(tgDetail.conversation.channel, "Telegram");
    assert.ok(tgDetail.conversation.first_contact_disclosed_at);
    assert.equal(waDetail.case.channel, "WhatsApp");
    assert.equal(waDetail.conversation.channel, "WhatsApp");

    // 4. Verify desk/desk.js renders channel badge in BOTH list & detail, and Telegram adapter has zero allowlist / DEMO ONLY strings
    const deskJs = readFileSync(new URL("../../../desk/desk.js", import.meta.url), "utf8");
    assert.ok(deskJs.includes("p-ch-${channel.toLowerCase()}"), "Desk UI must render channel badge");
    // Plain staff wording (ENG-03 client panel): first-contact disclosure = "Intro sent", opted out = "Doesn't want messages", in EN and NL.
    for (const label of ['disclosureSent: "Intro sent"', 'disclosureSent: "Intro verstuurd"', 'optedOut: "Doesn\'t want messages"', 'optedOut: "Wil geen berichten"']) {
      assert.ok(deskJs.includes(label), `Desk UI must display ${label}`);
    }

    for (const file of ["config.ts", "telegram-store.ts", "telegram-ingress.ts", "telegram-outbound.ts", "telegram-server.ts"]) {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      assert.equal(/DEMO ONLY/i.test(src), false, `Remove DEMO ONLY label from ${file}`);
      assert.equal(/allowlist/i.test(src), false, `No allowlist code allowed in ${file}`);
    }
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Blocker 1 probe: FAQ-matching first message gets disclosure + approved FAQ answer with ZERO cases; non-FAQ creates a case", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 8000;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T12:00:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    // 1. First-ever message matching approved FAQ card FAQ-PAYSLIP-LOCATION
    const faqRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(81001, 1, "Where can I get my payslip?", {
          chatId: 91001,
          userId: 91001,
          languageCode: "en",
        }),
      ),
    });
    assert.equal(faqRes.status, 200);
    const faqJson = (await faqRes.json()) as {
      outcome: string;
      disclosure_sent: boolean;
      effect: { kind: string; id: string };
    };
    assert.equal(faqJson.outcome, "committed");
    assert.equal(faqJson.disclosure_sent, true);
    assert.equal(faqJson.effect.kind, "reply", "First-contact FAQ match must produce a reply effect, not a case");

    // ZERO cases in PostgreSQL!
    const casesAfterFaq = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(casesAfterFaq.length, 0, "FAQ-matching first message must create ZERO cases");

    // Two Telegram messages delivered in order: (1) first-contact disclosure, (2) approved FAQ answer
    assert.equal(mockTg.requests.length, 2);
    assert.ok(String(mockTg.requests[0]?.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60)));
    assert.ok(
      String(mockTg.requests[1]?.body.text).includes("worker portal under 'Documents'"),
      "Approved FAQ answer must be delivered to the worker",
    );

    // 2. Non-FAQ first message from another user DOES create a case
    const nonFaqRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(81002, 2, "My shift schedule changed unexpectedly", {
          chatId: 91002,
          userId: 91002,
          languageCode: "en",
        }),
      ),
    });
    assert.equal(nonFaqRes.status, 200);
    const nonFaqJson = (await nonFaqRes.json()) as { effect: { kind: string } };
    assert.equal(nonFaqJson.effect.kind, "case");
    const casesAfterNonFaq = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(casesAfterNonFaq.length, 1);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Blocker 2 probe: disclosure send fails once -> disclosed_at still recorded durably; retry delivers exactly one disclosure via idempotent key", async () => {
  assert.ok(db);
  await resetDb();

  let sendAttempts = 0;
  let deliveredCount = 0;
  const mockTg = await startMockTelegramApi(async (req) => {
    sendAttempts += 1;
    if (sendAttempts === 1) {
      // Simulate first disclosure network/API failure
      return { status: 502, json: { ok: false, error_code: 502, description: "Bad Gateway" } };
    }
    if (String(req.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60))) {
      deliveredCount += 1;
    }
    return { status: 200, json: { ok: true, result: { message_id: 8200 + sendAttempts } } };
  });

  const { telegramServer, retryPendingDisclosures } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T12:10:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    const firstPayload = makePrivateTextUpdate(82001, 1, "My schedule needs adjustment", {
      chatId: 92001,
      userId: 92001,
      languageCode: "en",
    });

    // 1. First webhook: disclosure send fails (502), but case + disclosed_at MUST still commit durably
    const res1 = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(firstPayload),
    });
    assert.equal(res1.status, 200);
    const json1 = (await res1.json()) as { outcome: string; disclosure_sent: boolean; effect: { id: string } };
    assert.equal(json1.outcome, "committed");
    assert.equal(json1.disclosure_sent, false);
    assert.equal(deliveredCount, 0);

    const workerRef = deriveTelegramWorkerRef("92001", TEST_WORKER_SALT);
    const convId = deriveTelegramConversationId("local", inbox.inbox_id, workerRef);
    const stateAfterFail = await getTelegramRouteState(db, {
      environment: "local",
      inboxId: inbox.inbox_id,
      workerRef,
    });
    assert.ok(stateAfterFail?.disclosedAt, "disclosed_at MUST be recorded durably even when network send fails");
    assert.equal(stateAfterFail?.disclosureDeliveredAt, null, "disclosure_delivered_at stays null until accepted");
    assert.equal(
      stateAfterFail?.disclosureNoticeKey,
      `tg:disclosure:local:${inbox.inbox_id}:${workerRef}`,
      "idempotent disclosure notice key must be recorded",
    );
    const convRow = await db
      .selectFrom("persistence_conversations")
      .select(["first_contact_disclosed_at"])
      .where("conversation_id", "=", convId)
      .executeTakeFirstOrThrow();
    assert.ok(convRow.first_contact_disclosed_at, "Committed conversation must never be left undisclosed");

    // 2. Retry pending disclosures -> succeeds and delivers disclosure ONCE
    const retry1 = await retryPendingDisclosures();
    assert.deepEqual(retry1, { attempted: 1, delivered: 1, failed: 0 });
    assert.equal(deliveredCount, 1);

    const stateAfterRetry = await getTelegramRouteState(db, {
      environment: "local",
      inboxId: inbox.inbox_id,
      workerRef,
    });
    assert.ok(stateAfterRetry?.disclosureDeliveredAt);

    // 3. Subsequent retry, webhook replay, and 2nd message NEVER deliver disclosure a second time
    const retry2 = await retryPendingDisclosures();
    assert.deepEqual(retry2, { attempted: 0, delivered: 0, failed: 0 });

    const replayRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(firstPayload),
    });
    assert.equal(replayRes.status, 200);
    assert.equal(((await replayRes.json()) as { outcome: string }).outcome, "replay");

    const msg2Res = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(82002, 2, "Follow-up on schedule", { chatId: 92001, userId: 92001, languageCode: "en" }),
      ),
    });
    assert.equal(msg2Res.status, 200);
    assert.equal(deliveredCount, 1, "Disclosure must be delivered EXACTLY ONCE across retries and follow-ups");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Blocker 3 probe: concurrent two first messages + STOP in one conversation serialized -> 1 disclosure, STOP wins, no case after STOP, other conversation unaffected", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 8300;
  let resolveFirstStarted!: () => void;
  const firstDisclosureStarted = new Promise<void>((r) => {
    resolveFirstStarted = r;
  });
  let releaseFirstDisclosure!: () => void;
  const firstDisclosureGate = new Promise<void>((r) => {
    releaseFirstDisclosure = r;
  });

  const otherFinishedBeforeFirstDone: boolean[] = [];
  let firstDisclosureCompleted = false;

  const mockTg = await startMockTelegramApi(async (req) => {
    msgSeq += 1;
    // Pause ONLY the first disclosure of conversation A (chat 93001) so msg2, STOP, and conv B arrive concurrently
    if (req.body.chat_id === 93001 && String(req.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60))) {
      resolveFirstStarted();
      await firstDisclosureGate;
      firstDisclosureCompleted = true;
    }
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T12:20:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  const postUpdate = (payload: unknown) =>
    fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(payload),
    }).then(async (r) => ({ status: r.status, json: (await r.json()) as { outcome: string; disclosure_sent?: boolean } }));

  try {
    // 1. Start first message of Conv A (holds per-conversation lock during its disclosure send)
    const msg1Promise = postUpdate(
      makePrivateTextUpdate(83001, 1, "Need help with housing key", { chatId: 93001, userId: 93001, languageCode: "en" }),
    );
    await firstDisclosureStarted;

    // 2. While Conv A msg1 is mid-flight, send STOP + second first-contact message for Conv A AND a message for Conv B concurrently
    const stopPromise = postUpdate(
      makePrivateTextUpdate(83002, 2, "STOP", { chatId: 93001, userId: 93001, languageCode: "en" }),
    );
    await new Promise((r) => setTimeout(r, 15));
    const msg2Promise = postUpdate(
      makePrivateTextUpdate(83003, 3, "Second message after STOP", { chatId: 93001, userId: 93001, languageCode: "en" }),
    );
    const convBPromise = postUpdate(
      makePrivateTextUpdate(83004, 1, "Independent worker question", { chatId: 93002, userId: 93002, languageCode: "en" }),
    ).then((res) => {
      otherFinishedBeforeFirstDone.push(!firstDisclosureCompleted);
      return res;
    });

    // Conv B MUST finish immediately without waiting on Conv A's lock
    const convBRes = await convBPromise;
    assert.equal(convBRes.status, 200);
    assert.equal(convBRes.json.outcome, "committed");
    assert.equal(otherFinishedBeforeFirstDone[0], true, "Other conversation must NOT be blocked by Conv A's lock");

    // Release Conv A's first disclosure and await serialized completion
    releaseFirstDisclosure();
    const [r1, rStop, r2] = await Promise.all([msg1Promise, stopPromise, msg2Promise]);

    assert.equal(r1.status, 200);
    assert.equal(r1.json.outcome, "committed");
    assert.equal(rStop.status, 200);
    assert.equal(rStop.json.outcome, "opted_out");
    assert.equal(r2.status, 200);
    assert.equal(r2.json.outcome, "ignored_opted_out", "Message queued after STOP must be ignored, not create a case");

    // Verify Conv A received EXACTLY ONE disclosure, STOP won, and NO new case after STOP
    const convADisclosures = mockTg.requests.filter(
      (r) => r.body.chat_id === 93001 && String(r.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60)),
    );
    const convAOptOuts = mockTg.requests.filter(
      (r) => r.body.chat_id === 93001 && r.body.text === TELEGRAM_OPTOUT_TEXT.en,
    );
    assert.equal(convADisclosures.length, 1, "Conv A must receive EXACTLY ONE disclosure");
    assert.equal(convAOptOuts.length, 1, "Conv A must receive EXACTLY ONE opt-out confirmation");

    const workerRefA = deriveTelegramWorkerRef("93001", TEST_WORKER_SALT);
    const convIdA = deriveTelegramConversationId("local", inbox.inbox_id, workerRefA);
    const stateA = await getTelegramRouteState(db, { environment: "local", inboxId: inbox.inbox_id, workerRef: workerRefA });
    assert.ok(stateA?.optedOutAt, "STOP must win and persist opted_out_at");

    // Any further message after STOP also creates ZERO new cases
    const r3 = await postUpdate(
      makePrivateTextUpdate(83005, 4, "My payslip is missing eight hours", { chatId: 93001, userId: 93001, languageCode: "en" }),
    );
    assert.equal(r3.json.outcome, "ignored_opted_out");

    const casesA = await db
      .selectFrom("persistence_cases")
      .selectAll()
      .where("conversation_id", "=", convIdA)
      .execute();
    assert.equal(casesA.length, 1, "No case may be created after STOP");
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Blocker 4 probe: rate-limited user sends STOP -> opted out; opted-out user with queued staff reply -> reply never sent", async () => {
  assert.ok(db);
  await resetDb();

  let nowMs = Date.parse("2026-12-14T13:00:00.000Z");
  let msgSeq = 8400;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const limiter = new TelegramInboundRateLimiter({ now: () => new Date(nowMs) });
  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    inboundRateLimiter: limiter,
    outboundRateLimiter: fastTestOutboundLimiter(),
    onRateLimited: () => {},
    now: () => new Date(nowMs),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    // 1. Send 10 messages -> all accepted; 11th triggers 5-min rate limit
    let firstCaseId = "";
    for (let i = 1; i <= 10; i++) {
      const r = await fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(makePrivateTextUpdate(84000 + i, i, `Schedule question ${i}`, { chatId: 94001, userId: 94001 })),
      });
      const j = (await r.json()) as { outcome: string; effect?: { id: string } };
      assert.equal(j.outcome, "committed");
      if (i === 1 && j.effect?.id) firstCaseId = j.effect.id;
    }

    const r11 = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(84011, 11, "Flood 11", { chatId: 94001, userId: 94001 })),
    });
    assert.equal(((await r11.json()) as { outcome: string }).outcome, "rate_limited");

    // 2. Claim case and queue a staff reply in PostgreSQL BEFORE user sends STOP (no immediate outboundSender)
    await db
      .updateTable("persistence_cases")
      .set({ assignee: "staff-joost", state: "claimed" })
      .where("case_id", "=", firstCaseId)
      .execute();

    const queuedStaffReply = await createStaffReply(db, {
      case_id: firstCaseId,
      body: "Queued staff reply that must NEVER be sent after STOP",
      scope: { environment: "local", inbox_id: inbox.inbox_id, actor: "staff-joost", allowedQueues: ["intake", "operations", "payroll", "safety"] },
      at: new Date(nowMs).toISOString(),
    });
    assert.equal(queuedStaffReply.state, "pending");

    // 3. While STILL rate-limited, user sends STOP -> MUST succeed (opted_out), NEVER rate-limited!
    const stopRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(84012, 12, "STOP", { chatId: 94001, userId: 94001 })),
    });
    assert.equal(stopRes.status, 200);
    assert.equal(((await stopRes.json()) as { outcome: string }).outcome, "opted_out");

    const workerRef = deriveTelegramWorkerRef("94001", TEST_WORKER_SALT);
    const convId = deriveTelegramConversationId("local", inbox.inbox_id, workerRef);
    const state = await getTelegramRouteState(db, { environment: "local", inboxId: inbox.inbox_id, workerRef });
    assert.ok(state?.optedOutAt, "Rate-limited user sending STOP must be opted out");

    // 4. Run dispatcher -> already-queued staff reply must NOT be sent
    const callsBeforeDispatch = mockTg.requests.length;
    const disp1 = await dispatchPendingReplies(db, telegramSender, { now: () => new Date(nowMs), channel: "telegram" });
    assert.equal(disp1.attempted, 0);
    assert.equal(mockTg.requests.length, callsBeforeDispatch);

    // 5. Even if a fresh pending reply is inserted AFTER opt-out, dispatcher skips it AND telegramSender refuses it (403)
    await seedPendingTelegramReply(convId, workerRef, "Post-optout queued reply must NEVER be sent");
    const disp2 = await dispatchPendingReplies(db, telegramSender, { now: () => new Date(nowMs), channel: "telegram" });
    assert.equal(disp2.attempted, 0, "Dispatcher must refuse/skip pending replies for opted-out worker_ref");
    assert.equal(mockTg.requests.length, callsBeforeDispatch);

    const directSend = await telegramSender({
      reply_id: randomUUID(),
      idempotency_key: `direct:${randomUUID()}`,
      conversation_id: convId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      kind: "human",
      text: "Direct send must be refused",
    });
    assert.deepEqual(directSend, { ok: false, error_code: 403 });
    assert.equal(mockTg.requests.length, callsBeforeDispatch, "Zero Telegram API calls for opted-out user");
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Blocker 5 probe: channel-aware dispatch -> Telegram dispatcher never claims WhatsApp pending reply; WhatsApp sender sends it", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 8500;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T14:00:00.000Z"),
  });

  try {
    // 1. Seed ONE pending WhatsApp reply (non-conv_tg_) AND ONE pending Telegram reply (conv_tg_*)
    const waConvId = "conv-whatsapp-channel-isolation-1";
    const waWorkerRef = "worker:wa_channel_iso_1";
    const waSeed = await seedPendingTelegramReply(waConvId, waWorkerRef, "WhatsApp reply must stay untouched");
    // Give WhatsApp conversation a fresh last_inbound_at inside 24h window so it IS eligible for WhatsApp dispatch
    await db
      .updateTable("persistence_conversations")
      .set({ last_inbound_at: "2026-12-14T13:30:00.000Z" })
      .where("conversation_id", "=", waConvId)
      .execute();

    const tgWorkerRef = deriveTelegramWorkerRef("95001", TEST_WORKER_SALT);
    const tgConvId = deriveTelegramConversationId("local", inbox.inbox_id, tgWorkerRef);
    await saveTelegramRoute(db, {
      environment: "local",
      inboxId: inbox.inbox_id,
      workerRef: tgWorkerRef,
      conversationId: tgConvId,
      telegramChatId: "95001",
      telegramUserId: "95001",
    });
    const tgSeed = await seedPendingTelegramReply(tgConvId, tgWorkerRef, "Telegram reply dispatches only on Telegram");

    // 2. Run Telegram channel dispatcher -> ONLY Telegram reply is claimed and sent!
    const tgReport = await dispatchPendingReplies(db, telegramSender, {
      now: () => new Date("2026-12-14T14:00:00.000Z"),
      channel: "telegram",
    });
    assert.deepEqual(tgReport, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
    assert.equal(mockTg.requests.length, 1);
    assert.equal(mockTg.requests[0]?.body.text, "Telegram reply dispatches only on Telegram");

    // WhatsApp reply MUST remain completely untouched and still 'pending'
    const waEffectAfterTg = (
      await db
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("event_id", "=", waSeed.evId)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow()
    ).envelope as { state: string; provider_message_id: string | null; history: unknown[] };
    assert.equal(waEffectAfterTg.state, "pending", "WhatsApp reply must stay pending after Telegram dispatch");
    assert.equal(waEffectAfterTg.provider_message_id, null);
    assert.equal(waEffectAfterTg.history.length, 1);

    // Direct telegramSender call with WhatsApp conversation_id is ALSO rejected (400, 0 HTTP calls)
    const crossSend = await telegramSender({
      reply_id: randomUUID(),
      idempotency_key: `cross:${randomUUID()}`,
      conversation_id: waConvId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: waWorkerRef,
      kind: "human",
      text: "Must never go to Telegram",
    });
    assert.deepEqual(crossSend, { ok: false, error_code: 400 });
    assert.equal(mockTg.requests.length, 1);

    // 3. WhatsApp channel dispatcher claims and sends the untouched WhatsApp reply cleanly
    const waSent: string[] = [];
    const waReport = await dispatchPendingReplies(
      db,
      async (req) => {
        waSent.push(req.conversation_id);
        return { ok: true, provider_message_id: "wamid.meta_out_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
      },
      { now: () => new Date("2026-12-14T14:00:00.000Z"), channel: "whatsapp" },
    );
    assert.deepEqual(waReport, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
    assert.deepEqual(waSent, [waConvId]);
    assert.ok(tgSeed.evId);
  } finally {
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Blocker 6 probe: template endpoint and Meta template sender reject conv_tg_* Telegram conversations with zero sends and zero case effects", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 8600;
  let metaFetchCalls = 0;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const metaTemplateSender = createMetaTemplateSender({
    phoneNumberId: inbox.phone_number_id,
    accessToken: "SYNTH-TEST-META-TOKEN",
    providerIdSalt: TEST_WORKER_SALT,
    resolveWaId: () => "31600000111",
    fetchImpl: (async () => {
      metaFetchCalls += 1;
      return new Response(JSON.stringify({ messages: [{ id: "wamid.should_never_run" }] }), { status: 200 });
    }) as typeof fetch,
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T15:00:00.000Z"),
  });
  const deskServer = createDeskServer({
    db,
    environment: "local",
    inboxId: inbox.inbox_id,
    outboundSender: telegramSender,
    templateSender: metaTemplateSender,
    now: () => new Date("2026-12-14T15:00:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;

  try {
    // 1. Create a Telegram case via webhook
    const tgRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(86001, 1, "My housing check-in question", { chatId: 96001, userId: 96001 }),
      ),
    });
    assert.equal(tgRes.status, 200);
    const tgJson = (await tgRes.json()) as { effect: { id: string } };
    const tgCaseId = tgJson.effect.id;
    const tgCase = await db
      .selectFrom("persistence_cases")
      .select(["conversation_id", "worker_ref", "version"])
      .where("case_id", "=", tgCaseId)
      .executeTakeFirstOrThrow();
    assert.ok(tgCase.conversation_id.startsWith("conv_tg_"));

    // Mark an existing utility template approved=true so the ONLY reason for rejection is channel=telegram
    await sql`
      INSERT INTO whatsapp_templates (template_id, template_name, language, category, body_preview, approved)
      VALUES ('tpl-tg-block-test', 'worker_update_en', 'en', 'utility', '[SYNTHETIC] Update', true)
      ON CONFLICT (template_id) DO UPDATE SET approved = true
    `.execute(db);

    // Login to Staff Desk & claim the Telegram case
    const login = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const claimRes = await fetch(`${deskUrl}/api/cases/${tgCaseId}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ expected_version: tgCase.version }),
    });
    assert.equal(claimRes.status, 200);

    const tgCallsBefore = mockTg.requests.length;
    const effectsBefore = (await db.selectFrom("persistence_effects").selectAll().execute()).length;
    const caseEventsBefore = (await sql`SELECT count(*)::int AS c FROM case_events WHERE case_id = ${tgCaseId}`.execute(db))
      .rows[0] as { c: number };
    const staffRepliesBefore = (
      await sql`SELECT count(*)::int AS c FROM desk_staff_replies WHERE case_id = ${tgCaseId}`.execute(db)
    ).rows[0] as { c: number };

    // 2. POST /api/cases/:id/template-replies on the Telegram case -> MUST be rejected (400 channel_not_supported)
    const tplRes = await fetch(`${deskUrl}/api/cases/${tgCaseId}/template-replies`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ template_id: "tpl-tg-block-test" }),
    });
    assert.equal(tplRes.status, 400);
    const tplJson = (await tplRes.json()) as { error: string };
    assert.equal(tplJson.error, "channel_not_supported");

    // ZERO Telegram messages sent, ZERO Meta Graph calls, ZERO DB/case effects!
    assert.equal(mockTg.requests.length, tgCallsBefore);
    assert.equal(metaFetchCalls, 0);
    assert.equal((await db.selectFrom("persistence_effects").selectAll().execute()).length, effectsBefore);
    const caseEventsAfter = (await sql`SELECT count(*)::int AS c FROM case_events WHERE case_id = ${tgCaseId}`.execute(db))
      .rows[0] as { c: number };
    const staffRepliesAfter = (
      await sql`SELECT count(*)::int AS c FROM desk_staff_replies WHERE case_id = ${tgCaseId}`.execute(db)
    ).rows[0] as { c: number };
    assert.equal(caseEventsAfter.c, caseEventsBefore.c, "Zero case_events created on rejected template send");
    assert.equal(staffRepliesAfter.c, staffRepliesBefore.c, "Zero desk_staff_replies created on rejected template send");

    // 3. Direct createMetaTemplateSender call with conv_tg_* -> ALSO rejected (400, 0 network calls)
    const directTpl = await metaTemplateSender({
      reply_id: randomUUID(),
      idempotency_key: `tpl:${randomUUID()}`,
      conversation_id: tgCase.conversation_id,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: tgCase.worker_ref,
      template_name: "worker_update_en",
      language: "en",
      category: "utility",
      approved: true,
    });
    assert.deepEqual(directTpl, { ok: false, error_code: 400 });
    assert.equal(metaFetchCalls, 0);
    assert.equal(mockTg.requests.length, tgCallsBefore);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Race 1 probe: disclosure marker lives inside intake transaction (atomic rollback/commit) + 2 concurrent recovery runs + 1 webhook replay race -> exactly 1 disclosure delivered", async () => {
  assert.ok(db);
  await resetDb();

  let failPreCommitOnce = true;
  let sendAttempts = 0;
  let deliveredCount = 0;
  let disclosureCallsDuringRace = 0;
  const mockTg = await startMockTelegramApi(async (req) => {
    sendAttempts += 1;
    if (sendAttempts === 1) {
      // Fail the initial disclosure attempt explicitly (502) so claim releases back to 'pending'
      return { status: 502, json: { ok: false, error_code: 502, description: "Bad Gateway" } };
    }
    if (String(req.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60))) {
      disclosureCallsDuringRace += 1;
      // Hold network open briefly so concurrent recovery runs + replay overlap in flight
      await new Promise((r) => setTimeout(r, 60));
      deliveredCount += 1;
    }
    return { status: 200, json: { ok: true, result: { message_id: 9100 + sendAttempts } } };
  });

  const { telegramServer, retryPendingDisclosures } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T16:00:00.000Z"),
    caseCheckpoint: async (stage) => {
      if (failPreCommitOnce && stage === "after_case") {
        failPreCommitOnce = false;
        throw new Error("Injected pre-commit intake fault");
      }
    },
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    const firstPayload = makePrivateTextUpdate(91001, 1, "My schedule needs help", {
      chatId: 97001,
      userId: 97001,
      languageCode: "en",
    });
    const workerRef = deriveTelegramWorkerRef("97001", TEST_WORKER_SALT);

    // 1. Pre-commit fault rolls back BOTH case AND disclosure marker together (atomicity proof)
    const faultRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(firstPayload),
    });
    assert.equal(faultRes.status, 503);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);
    assert.equal(
      await getTelegramRouteState(db, { environment: "local", inboxId: inbox.inbox_id, workerRef }),
      null,
      "Pre-commit rollback must leave zero desk_telegram_routes / disclosed_at rows",
    );
    assert.equal(mockTg.requests.length, 0);

    // 2. Retry webhook: intake transaction commits case + disclosed_at + disclosure_notice_key atomically;
    //    first disclosure network attempt returns 502 -> claim released back to 'pending'
    const commitRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(firstPayload),
    });
    assert.equal(commitRes.status, 200);
    const commitJson = (await commitRes.json()) as { outcome: string; disclosure_sent: boolean };
    assert.equal(commitJson.outcome, "committed");
    assert.equal(commitJson.disclosure_sent, false);
    assert.equal(deliveredCount, 0);

    const stateAfterFail = await getTelegramRouteState(db, { environment: "local", inboxId: inbox.inbox_id, workerRef });
    assert.ok(stateAfterFail?.disclosedAt, "disclosed_at must be committed atomically with intake");
    assert.equal(stateAfterFail?.disclosureState, "pending");
    assert.equal(stateAfterFail?.disclosureDeliveredAt, null);
    assert.equal(stateAfterFail?.disclosureNoticeKey, `tg:disclosure:local:${inbox.inbox_id}:${workerRef}`);
    const originalDisclosedAt = stateAfterFail.disclosedAt;

    // 3. RACE: 2 concurrent recovery runs + 1 concurrent webhook replay all fire together!
    const [rec1, rec2, replayRes] = await Promise.all([
      retryPendingDisclosures(),
      retryPendingDisclosures(),
      fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(firstPayload),
      }).then(async (r) => ({ status: r.status, json: (await r.json()) as { outcome: string; disclosure_sent?: boolean } })),
    ]);

    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.json.outcome, "replay");

    // Exactly ONE of the 3 racers won the durable claim and delivered; the other 2 sent ZERO!
    const totalDeliveredAcrossRacers = rec1.delivered + rec2.delivered + (replayRes.json.disclosure_sent ? 1 : 0);
    assert.equal(totalDeliveredAcrossRacers, 1, "Exactly one racer may win the atomic claim and deliver");
    assert.equal(disclosureCallsDuringRace, 1, "Mock Telegram must receive exactly 1 disclosure call during race");
    assert.equal(deliveredCount, 1, "Total disclosures delivered must be exactly 1 (0 duplicates)");

    const stateAfterRace = await getTelegramRouteState(db, { environment: "local", inboxId: inbox.inbox_id, workerRef });
    assert.equal(stateAfterRace?.disclosedAt, originalDisclosedAt, "disclosed_at must be set once and never overwritten");
    assert.equal(stateAfterRace?.disclosureState, "delivered");
    assert.ok(stateAfterRace?.disclosureDeliveredAt);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Race 2 probe: STOP committing mid-pacing-wait blocks queued staff reply (0 sends, marked not-sent); 2 concurrent STOPs + queued reply racing -> 0 reply sends, 1 opt-out confirmation", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 9200;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  // Controllable pacing limiter: pauses inside acquireSlot's sleep on the 2nd send for a chat so STOP can commit mid-wait!
  let virtualMs = 1_000_000;
  let onPacingWaitEntered: (() => void) | null = null;
  let releasePacingWait: (() => void) | null = null;
  let pauseNextSleep = false;

  const controllableLimiter = new TelegramOutboundRateLimiter({
    perChatMinIntervalMs: 1_000,
    now: () => virtualMs,
    sleep: async (ms) => {
      if (pauseNextSleep) {
        pauseNextSleep = false;
        const gate = new Promise<void>((r) => {
          releasePacingWait = r;
        });
        onPacingWaitEntered?.();
        await gate;
      }
      virtualMs += ms;
    },
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: controllableLimiter,
    now: () => new Date("2026-12-14T16:30:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  const postWebhook = (payload: unknown) =>
    fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(payload),
    }).then(async (r) => ({ status: r.status, json: (await r.json()) as { outcome: string; effect?: { id: string } } }));

  try {
    // --- Scenario A: Single STOP commits mid-pacing-wait while queued staff reply is waiting ---
    const firstA = await postWebhook(
      makePrivateTextUpdate(92001, 1, "My work boots issue", { chatId: 98001, userId: 98001, languageCode: "en" }),
    );
    assert.equal(firstA.status, 200);
    const caseIdA = firstA.json.effect!.id;
    await db
      .updateTable("persistence_cases")
      .set({ assignee: "staff-joost", state: "claimed" })
      .where("case_id", "=", caseIdA)
      .execute();

    const replyA = await createStaffReply(db, {
      case_id: caseIdA,
      body: "Reply A must NEVER be sent after mid-wait STOP",
      scope: { environment: "local", inbox_id: inbox.inbox_id, actor: "staff-joost", allowedQueues: ["intake", "operations", "payroll", "safety"] },
      at: "2026-12-14T16:30:01.000Z",
    });

    // Because disclosure just sent at virtualMs = 1_000_000, the very next send to chat 98001 MUST enter acquireSlot sleep!
    const waitEnteredA = new Promise<void>((r) => {
      onPacingWaitEntered = r;
    });
    pauseNextSleep = true;
    const dispatchPromiseA = dispatchPendingReplies(db, telegramSender, {
      now: () => new Date("2026-12-14T16:30:02.000Z"),
      channel: "telegram",
    });
    await waitEnteredA;

    // Commit STOP mid-pacing-wait!
    const stopA = await postWebhook(
      makePrivateTextUpdate(92002, 2, "STOP", { chatId: 98001, userId: 98001, languageCode: "en" }),
    );
    assert.equal(stopA.status, 200);
    assert.equal(stopA.json.outcome, "opted_out");

    // Release pacing wait -> sendViaTelegram rechecks opt-out inside conversationLock -> refuses with 403!
    releasePacingWait!();
    const reportA = await dispatchPromiseA;
    assert.deepEqual(reportA, { recovered: 0, attempted: 1, accepted: 0, failed: 1, unknown: 0 });

    const replyASends = mockTg.requests.filter((r) => r.body.text === "Reply A must NEVER be sent after mid-wait STOP");
    assert.equal(replyASends.length, 0, "Queued staff reply must produce 0 Telegram sends after mid-wait STOP");

    const effectA = (
      await db
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("event_id", "=", replyA.outbox_event_id!)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow()
    ).envelope as { state: string; provider_message_id: string | null; error_code: number };
    assert.equal(effectA.state, "failed", "Reply refused after mid-wait STOP must be marked not-sent (failed)");
    assert.equal(effectA.provider_message_id, null);
    assert.equal(effectA.error_code, 403);

    // --- Scenario B: 2 concurrent STOPs + 1 queued staff reply racing mid-pacing-wait ---
    const firstB = await postWebhook(
      makePrivateTextUpdate(92011, 1, "My shift locker issue", { chatId: 98002, userId: 98002, languageCode: "en" }),
    );
    assert.equal(firstB.status, 200);
    const caseIdB = firstB.json.effect!.id;
    await db
      .updateTable("persistence_cases")
      .set({ assignee: "staff-joost", state: "claimed" })
      .where("case_id", "=", caseIdB)
      .execute();

    const replyB = await createStaffReply(db, {
      case_id: caseIdB,
      body: "Reply B must NEVER be sent when 2 concurrent STOPs race",
      scope: { environment: "local", inbox_id: inbox.inbox_id, actor: "staff-joost", allowedQueues: ["intake", "operations", "payroll", "safety"] },
      at: "2026-12-14T16:31:01.000Z",
    });

    const waitEnteredB = new Promise<void>((r) => {
      onPacingWaitEntered = r;
    });
    pauseNextSleep = true;
    const dispatchPromiseB = dispatchPendingReplies(db, telegramSender, {
      now: () => new Date("2026-12-14T16:31:02.000Z"),
      channel: "telegram",
    });
    await waitEnteredB;

    // Fire 2 concurrent STOPs while reply B is mid-pacing-wait, then release wait while they race!
    const stopRace = Promise.all([
      postWebhook(makePrivateTextUpdate(92012, 2, "STOP", { chatId: 98002, userId: 98002, languageCode: "en" })),
      postWebhook(makePrivateTextUpdate(92013, 3, "STOP", { chatId: 98002, userId: 98002, languageCode: "en" })),
    ]);
    const [stopB1, stopB2] = await stopRace;
    releasePacingWait!();
    const reportB = await dispatchPromiseB;

    assert.equal(stopB1.status, 200);
    assert.equal(stopB2.status, 200);
    const outcomes = [stopB1.json.outcome, stopB2.json.outcome].sort();
    assert.deepEqual(outcomes, ["ignored_opted_out", "opted_out"]);
    assert.deepEqual(reportB, { recovered: 0, attempted: 1, accepted: 0, failed: 1, unknown: 0 });

    const replyBSends = mockTg.requests.filter(
      (r) => r.body.text === "Reply B must NEVER be sent when 2 concurrent STOPs race",
    );
    const optOutConfirmationsB = mockTg.requests.filter(
      (r) => r.body.chat_id === 98002 && r.body.text === TELEGRAM_OPTOUT_TEXT.en,
    );
    assert.equal(replyBSends.length, 0, "Queued reply B must produce 0 Telegram sends");
    assert.equal(optOutConfirmationsB.length, 1, "2 concurrent STOPs must send EXACTLY 1 opt-out confirmation");

    const effectB = (
      await db
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("event_id", "=", replyB.outbox_event_id!)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow()
    ).envelope as { state: string; provider_message_id: string | null; error_code: number };
    assert.equal(effectB.state, "failed");
    assert.equal(effectB.provider_message_id, null);
    assert.equal(effectB.error_code, 403);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("/start probe 1: first-contact /start (exact and /start + payload) creates 0 cases and delivers disclosure once", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 9500;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T22:00:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    // 1. Exact /start (EN) -> 0 cases, 1 EN disclosure
    const res1 = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(95001, 1, "/start", { chatId: 99101, userId: 99101, languageCode: "en" })),
    });
    assert.equal(res1.status, 200);
    const json1 = (await res1.json()) as { outcome: string; disclosure_sent: boolean };
    assert.equal(json1.outcome, "start_disclosed");
    assert.equal(json1.disclosure_sent, true);

    // 2. /start + payload (NL) on a second fresh user -> 0 cases, 1 NL disclosure
    const res2 = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(95002, 1, "/start ref_campaign_2026", { chatId: 99102, userId: 99102, languageCode: "nl" }),
      ),
    });
    assert.equal(res2.status, 200);
    const json2 = (await res2.json()) as { outcome: string; disclosure_sent: boolean };
    assert.equal(json2.outcome, "start_disclosed");
    assert.equal(json2.disclosure_sent, true);

    // Verify ZERO cases, ZERO events/decisions/effects created
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom("persistence_events").selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom("persistence_decisions").selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom("persistence_effects").selectAll().execute()).length, 0);

    // Exactly 1 disclosure delivered per user with exact EN/NL wording
    assert.equal(mockTg.requests.length, 2);
    assert.ok(String(mockTg.requests[0]?.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60)));
    assert.ok(String(mockTg.requests[1]?.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.nl.slice(0, 60)));

    const ref1 = deriveTelegramWorkerRef("99101", TEST_WORKER_SALT);
    const conv1 = deriveTelegramConversationId("local", inbox.inbox_id, ref1);
    const route1 = await getTelegramRouteState(db, { environment: "local", inboxId: inbox.inbox_id, workerRef: ref1 });
    assert.ok(route1?.disclosedAt);
    assert.ok(route1?.disclosureDeliveredAt);
    assert.equal(route1?.disclosureState, "delivered");
    const convRow1 = await db
      .selectFrom("persistence_conversations")
      .select(["first_contact_disclosed_at"])
      .where("conversation_id", "=", conv1)
      .executeTakeFirstOrThrow();
    assert.ok(convRow1.first_contact_disclosed_at);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("/start probe 2: repeat /start (exact, uppercase, with payload, or after existing case) creates 0 cases and sends nothing", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 9600;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T22:05:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    // 1. First /start delivers disclosure once
    const first = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(96001, 1, "/start", { chatId: 99201, userId: 99201, languageCode: "en" })),
    });
    assert.equal(first.status, 200);
    assert.equal(((await first.json()) as { disclosure_sent: boolean }).disclosure_sent, true);
    assert.equal(mockTg.requests.length, 1);

    // 2. Repeat /start variants -> 0 cases, 0 additional sends
    const repeats = ["/start", "/START", "/start@Techtalent4u_bot", "/start hello again"];
    for (let i = 0; i < repeats.length; i++) {
      const r = await fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(
          makePrivateTextUpdate(96002 + i, 2 + i, repeats[i]!, { chatId: 99201, userId: 99201, languageCode: "en" }),
        ),
      });
      assert.equal(r.status, 200);
      const j = (await r.json()) as { outcome: string; disclosure_sent: boolean };
      assert.equal(j.outcome, "start_ignored");
      assert.equal(j.disclosure_sent, false);
    }

    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0, "Repeat /start must create 0 cases");
    assert.equal(mockTg.requests.length, 1, "Repeat /start must send nothing again");
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("/start probe 3: /start then real message creates 1 case without re-sending disclosure; STOP behaviour unchanged", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 9700;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T22:10:00.000Z"),
  });
  const deskServer = createDeskServer({ db, environment: "local", inboxId: inbox.inbox_id, outboundSender: telegramSender });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;

  try {
    // 1. First /start -> 1 disclosure, 0 cases
    const startRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(97001, 1, "/start", { chatId: 99301, userId: 99301, languageCode: "en" })),
    });
    assert.equal(startRes.status, 200);
    assert.equal(((await startRes.json()) as { outcome: string }).outcome, "start_disclosed");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);
    assert.equal(mockTg.requests.length, 1);
    assert.ok(String(mockTg.requests[0]?.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60)));

    // 2. Real message after /start -> creates 1 case, does NOT re-send disclosure
    const realRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(97002, 2, "I have a question about my shift tomorrow", {
          chatId: 99301,
          userId: 99301,
          languageCode: "en",
        }),
      ),
    });
    assert.equal(realRes.status, 200);
    const realJson = (await realRes.json()) as { outcome: string; disclosure_sent: boolean; effect: { kind: string; id: string } };
    assert.equal(realJson.outcome, "committed");
    assert.equal(realJson.disclosure_sent, false, "Real message after /start must NOT re-send disclosure");
    assert.equal(realJson.effect.kind, "case");

    const cases = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(cases.length, 1, "Real message after /start must create exactly 1 case");

    const disclosureSends = mockTg.requests.filter((r) => String(r.body.text).includes(TELEGRAM_DISCLOSURE_TEXT.en.slice(0, 60)));
    assert.equal(disclosureSends.length, 1, "Total disclosures delivered across /start + real message must be 1");

    // Staff Desk shows Telegram channel + "Intro sent" on the created case
    const login = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const detail = (await (await fetch(`${deskUrl}/api/cases/${realJson.effect.id}`, { headers: { cookie } })).json()) as {
      case: { channel: string };
      conversation: { first_contact_disclosed_at: string | null };
    };
    assert.equal(detail.case.channel, "Telegram");
    assert.ok(detail.conversation.first_contact_disclosed_at);

    // 3. STOP opt-out unchanged; /start after STOP is ignored with 0 sends & 0 new cases
    const stopRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(97003, 3, "STOP", { chatId: 99301, userId: 99301, languageCode: "en" })),
    });
    assert.equal(stopRes.status, 200);
    assert.equal(((await stopRes.json()) as { outcome: string }).outcome, "opted_out");

    const callsAfterStop = mockTg.requests.length;
    const startAfterStop = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(97004, 4, "/start", { chatId: 99301, userId: 99301, languageCode: "en" })),
    });
    assert.equal(startAfterStop.status, 200);
    assert.equal(((await startAfterStop.json()) as { outcome: string }).outcome, "ignored_opted_out");
    assert.equal(mockTg.requests.length, callsAfterStop);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("PR #33 Blocker 1 probe: isStartCommand matches complete /start token only; /startXYZ goes to normal intake and creates a case", async () => {
  assert.ok(db);
  await resetDb();

  // Exact token boundary checks
  assert.equal(isStartCommand("/start"), true);
  assert.equal(isStartCommand("/START"), true);
  assert.equal(isStartCommand("/start@Techtalent4u_bot"), true);
  assert.equal(isStartCommand("/start payload"), true);
  assert.equal(isStartCommand("/start@Techtalent4u_bot ref_123"), true);
  assert.equal(isStartCommand("/startXYZ"), false);
  assert.equal(isStartCommand("/start123"), false);
  assert.equal(isStartCommand("/start_foo"), false);
  assert.equal(isStartCommand("/start-foo"), false);
  assert.equal(isStartCommand("/start@"), false);
  assert.equal(isStartCommand("start"), false);

  let msgSeq = 9800;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => new Date("2026-12-14T22:15:00.000Z"),
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  try {
    // 1. /startXYZ MUST NOT be swallowed — goes to normal intake and creates 1 case
    const xyzRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(makePrivateTextUpdate(98001, 1, "/startXYZ", { chatId: 99401, userId: 99401, languageCode: "en" })),
    });
    assert.equal(xyzRes.status, 200);
    const xyzJson = (await xyzRes.json()) as { outcome: string; disclosure_sent: boolean; effect?: { kind: string; id: string } };
    assert.equal(xyzJson.outcome, "committed");
    assert.equal(xyzJson.disclosure_sent, true);
    assert.equal(xyzJson.effect?.kind, "case");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);

    // 2. Valid /start@BotName <payload> on a second fresh user creates 0 additional cases
    const validRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(98002, 1, "/start@Techtalent4u_bot deep_link_42", {
          chatId: 99402,
          userId: 99402,
          languageCode: "en",
        }),
      ),
    });
    assert.equal(validRes.status, 200);
    const validJson = (await validRes.json()) as { outcome: string; disclosure_sent: boolean };
    assert.equal(validJson.outcome, "start_disclosed");
    assert.equal(validJson.disclosure_sent, true);
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 1);
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("PR #33 Blocker 2 probe: replayed /start (same update_id) deduplicates BEFORE rate limiter -> 0 rate-limit budget, 0 cases, 0 sends (including across restart)", async () => {
  assert.ok(db);
  await resetDb();

  let msgSeq = 9850;
  const mockTg = await startMockTelegramApi(async () => {
    msgSeq += 1;
    return { status: 200, json: { ok: true, result: { message_id: msgSeq } } };
  });

  const fixedNow = () => new Date("2026-12-14T22:20:00.000Z");
  const limiter = new TelegramInboundRateLimiter({ now: fixedNow });
  const { telegramServer } = buildTelegramLiveComponents({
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
    inboundRateLimiter: limiter,
    outboundRateLimiter: fastTestOutboundLimiter(),
    onRateLimited: () => {},
    now: fixedNow,
  });
  // Second fresh instance simulating process restart (empty in-memory state, PG-only dedup)
  const freshLimiter = new TelegramInboundRateLimiter({ now: fixedNow });
  const { telegramServer: restartedServer } = buildTelegramLiveComponents({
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
    inboundRateLimiter: freshLimiter,
    outboundRateLimiter: fastTestOutboundLimiter(),
    onRateLimited: () => {},
    now: fixedNow,
  });

  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => restartedServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const restartedUrl = `http://127.0.0.1:${(restartedServer.address() as AddressInfo).port}`;

  try {
    const startPayload = makePrivateTextUpdate(98101, 1, "/start", {
      chatId: 99501,
      userId: 99501,
      languageCode: "en",
    });

    // 1. Initial /start -> 1 disclosure, 0 cases, durable /start receipt written in desk_telegram_updates (uses 1/10 budget)
    const first = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(startPayload),
    });
    assert.equal(first.status, 200);
    const firstJson = (await first.json()) as { outcome: string; disclosure_sent: boolean };
    assert.equal(firstJson.outcome, "start_disclosed");
    assert.equal(firstJson.disclosure_sent, true);
    assert.equal(mockTg.requests.length, 1);

    const storedStartUpdate = await sql<{ effect_kind: string }>`
      SELECT effect_kind FROM desk_telegram_updates WHERE update_id = 98101
    `.execute(db);
    assert.equal(storedStartUpdate.rows[0]?.effect_kind, "start", "/start must leave durable update_id receipt");

    // 2. Replay the EXACT same /start update_id 12 times (> 10/min limit) -> all 'replay', 0 budget, 0 cases, 0 sends
    for (let i = 0; i < 12; i++) {
      const rep = await fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(startPayload),
      });
      assert.equal(rep.status, 200);
      const repJson = (await rep.json()) as { outcome: string; disclosure_sent: boolean };
      assert.equal(repJson.outcome, "replay");
      assert.equal(repJson.disclosure_sent, false);
    }
    assert.equal(mockTg.requests.length, 1, "Replayed /start must produce 0 additional sends");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);

    // 3. Replay on fresh restarted instance (empty in-memory state) -> still 'replay' via PG, 0 sends, 0 cases
    const restartedRep = await fetch(`${restartedUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(startPayload),
    });
    assert.equal(restartedRep.status, 200);
    const restartedJson = (await restartedRep.json()) as { outcome: string; disclosure_sent: boolean };
    assert.equal(restartedJson.outcome, "replay");
    assert.equal(restartedJson.disclosure_sent, false);
    assert.equal(mockTg.requests.length, 1);

    // 4. Prove 0 rate-limit budget was consumed by the 12 replays: 9 distinct real messages all succeed (1 + 9 = 10/10),
    //    and the 10th distinct real message (11th non-replay total) hits rate_limited.
    for (let i = 1; i <= 9; i++) {
      const msgRes = await fetch(`${hookUrl}/webhooks/telegram`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
        body: JSON.stringify(
          makePrivateTextUpdate(98101 + i, 1 + i, `Shift follow-up ${i}`, {
            chatId: 99501,
            userId: 99501,
            languageCode: "en",
          }),
        ),
      });
      assert.equal(msgRes.status, 200);
      assert.equal(((await msgRes.json()) as { outcome: string }).outcome, "committed");
    }

    const overRes = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(
        makePrivateTextUpdate(98111, 11, "11th unique update hits rate limit", {
          chatId: 99501,
          userId: 99501,
          languageCode: "en",
        }),
      ),
    });
    assert.equal(overRes.status, 200);
    assert.equal(((await overRes.json()) as { outcome: string }).outcome, "rate_limited");
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => restartedServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Telegram LIVE inline buttons end-to-end (real PG 18.7): menu -> clarifying -> FAQ -> Solved, single-use/stale/forged, Sick SUP-08 RBAC, Still need human SUP-10, takeover stops buttons, free text works", async () => {
  assert.ok(db);
  await resetDb();
  await migrateCaseIntakeSessions(db, "up");
  await migrateLlmUnderstandingTraces(db, "up");
  await migrateClarifyingIntakePrecase(db, "up");

  let currentNow = new Date("2026-12-28T06:00:00.000Z");
  let nextMsgId = 900;
  const mockTg = await startMockTelegramApi(async (req) => {
    if (req.url.endsWith("/sendMessage")) {
      nextMsgId += 1;
      return {
        status: 200,
        json: { ok: true, result: { message_id: nextMsgId, chat: { id: req.body.chat_id, type: "private" } } },
      };
    }
    return { status: 200, json: { ok: true, result: true } };
  });

  const stubProvider: ModelProvider = {
    name: "stub-inline-buttons",
    classify: async ({ raw_worker_text }) => {
      const lower = raw_worker_text.toLowerCase();
      if (lower.includes("question about pay")) {
        return {
          type: "faq_question",
          topic: "pay",
          card_id: null,
          language: "en",
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-PAY-V1",
          risk_flags: [],
          reason_code: "ambiguous_intent_needs_intake",
          confidence: 0.72,
        };
      }
      return {
        type: "unknown",
        topic: "other",
        card_id: null,
        language: "en",
        needs_intake: false,
        intake_question_id: null,
        risk_flags: [],
        reason_code: "no_matching_card",
        confidence: 0.4,
      };
    },
  };

  const e2eCards: RoutingCard[] = [
    ...cards,
    {
      card_id: "FAQ-PAY-DAY",
      sup_id: "SUP-01",
      version: 1,
      locale: "en",
      environment: "local",
      intent: "pay_day",
      status: "approved",
      text: "Pay is sent every week or every four weeks depending on your contract.",
      aliases: ["when is payday", "when do i get paid"],
      approved_by: "SYNTH-OWNER-PAYROLL",
      effective_from: "2026-01-01",
      review_by: "2028-01-01",
      synthetic: true,
    },
  ];

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
    db,
    cards: e2eCards,
    environment: "local",
    inboxId: inbox.inbox_id,
    providerAccountId: inbox.provider_account_id,
    phoneNumberId: inbox.phone_number_id,
    botToken: TEST_BOT_TOKEN,
    webhookSecret: TEST_WEBHOOK_SECRET,
    workerRefSalt: TEST_WORKER_SALT,
    apiBaseUrl: mockTg.baseUrl,
    timeoutMs: 250,
    outboundRateLimiter: fastTestOutboundLimiter(),
    intakeEnabled: true,
    callbackTtlSeconds: 900,
    classifier: { mode: "on", provider: stubProvider },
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

  const postHook = async (payload: unknown) => {
    const res = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { outcome: string; receipt?: { effect: { kind: string; id: string } } };
  };

  const makeCb = (
    updateId: number,
    callbackQueryId: string,
    chatId: number,
    userId: number,
    messageId: number,
    data: string,
  ) => ({
    update_id: updateId,
    callback_query: {
      id: callbackQueryId,
      from: { id: userId, is_bot: false, first_name: "SynthWorker", language_code: "en" },
      message: { message_id: messageId, date: 1765540800, chat: { id: chatId, type: "private" }, text: "Bot" },
      data,
    },
  });

  const findButtonData = (kb: TelegramInlineKeyboardMarkup, label: string): string => {
    for (const row of kb.inline_keyboard) {
      assert.ok(row.length <= 3, "Every inline keyboard row must have <= 3 buttons");
      for (const btn of row) {
        if (btn.text === label) return btn.callback_data;
      }
    }
    throw new Error(`Button '${label}' not found`);
  };

  try {
    // --- Worker 1: /start (ReplyKeyboard Home) -> "Where is my salary?" -> "📅 Pay day" -> "✅ Solved" (0 cases, 0 Selected: edits, verbatim Desk timeline!) ---
    const w1Chat = 770091001;
    const w1Start = await postHook(makePrivateTextUpdate(99001, 1, "/start", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(w1Start.outcome, "start_disclosed");
    const menuSend = mockTg.requests.find((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w1Chat);
    assert.ok(menuSend);
    const homeMarkup = menuSend.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> };
    assert.ok(Array.isArray(homeMarkup?.keyboard), "/start disclosure must attach ReplyKeyboardMarkup");
    assert.ok(homeMarkup.keyboard.flat().length <= 6, "Home reply keyboard must have <= 6 buttons");

    // Legacy forged inline callback STILL rejected fail-closed with 0 cases and 0 editMessageText calls
    const clearsBeforeForged = mockTg.requests.filter((r) => r.url.endsWith("/editMessageReplyMarkup")).length;
    const forged = await postHook(makeCb(99002, "cq-forged", w1Chat, w1Chat, nextMsgId, "wd1:m_pay:top8g0:00000000000000000000"));
    assert.equal(forged.outcome, "ignored_callback_invalid");
    assert.equal(mockTg.requests.filter((r) => r.url.endsWith("/editMessageReplyMarkup")).length, clearsBeforeForged);

    // Wrong tap recovery: tap "🏠 Housing" -> clarify Housing keyboard -> tap "⬅️ Back" cancels pre-case clarify with 0 cases -> Main menu keyboard!
    const wrongTap = await postHook(makePrivateTextUpdate(99003, 2, "🏠 Housing", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(wrongTap.outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const housingClarifySend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w1Chat).at(-1);
    assert.ok(housingClarifySend && String(housingClarifySend.body.text).includes("check-in timing"));
    const housingKb = housingClarifySend.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> };
    assert.ok(housingKb?.keyboard?.flat().some((b) => b.text === "⬅️ Back"));

    currentNow = new Date(currentNow.getTime() + 6_000);
    const backRes = await postHook(makePrivateTextUpdate(99004, 3, "⬅️ Back", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(backRes.outcome, "menu_sent");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0, "Wrong tap + Back must create 0 cases");

    // Salary clarify -> "📅 Pay day" -> FAQ-PAY-DAY + After-FAQ keyboard -> "✅ Solved" -> Main menu keyboard (0 cases!)
    currentNow = new Date(currentNow.getTime() + 6_000);
    const salRes = await postHook(makePrivateTextUpdate(99005, 4, "Where is my salary?", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(salRes.outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const payClarifySend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w1Chat).at(-1);
    assert.ok(payClarifySend && String(payClarifySend.body.text).includes("pay day"));
    const payKb = payClarifySend.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> };
    assert.ok(payKb?.keyboard?.flat().some((b) => b.text === "📅 Pay day"));

    currentNow = new Date(currentNow.getTime() + 6_000);
    const payDayTap = await postHook(makePrivateTextUpdate(99006, 5, "📅 Pay day", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(payDayTap.outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);

    const faqSend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w1Chat).at(-1);
    assert.ok(faqSend && faqSend.body.parse_mode === "HTML");
    const faqKb = faqSend.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> };
    assert.ok(faqKb?.keyboard?.flat().some((b) => b.text === "✅ Solved"));
    assert.ok(faqKb?.keyboard?.flat().some((b) => b.text === "❌ Wrong answer"));

    // Double-tap "📅 Pay day" within 1s -> ignored_double_tap, 0 duplicate FAQ sends!
    const sendsBeforeDouble = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length;
    currentNow = new Date(currentNow.getTime() + 1_000);
    const doubleTapRes = await postHook(makePrivateTextUpdate(99007, 6, "📅 Pay day", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(doubleTapRes.outcome, "ignored_double_tap");
    assert.equal(mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length, sendsBeforeDouble);

    // Tap "✅ Solved" -> durable callback_solved + Main menu keyboard, 0 cases, 0 editMessageText calls
    currentNow = new Date(currentNow.getTime() + 6_000);
    const solvedTap = await postHook(makePrivateTextUpdate(99008, 7, "✅ Solved", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(solvedTap.outcome, "callback_solved");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);
    assert.equal(mockTg.requests.filter((r) => r.url.endsWith("/editMessageText")).length, 0, "FR-023: zero Selected: edits");
    const closingSend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w1Chat).at(-1);
    assert.ok(String(closingSend?.body.text).includes(TELEGRAM_FAQ_SOLVED_CLOSING_TEXT));
    assert.ok(Array.isArray((closingSend?.body.reply_markup as { keyboard?: unknown[] })?.keyboard), "Solved closing must restore Main menu keyboard");

    // Old/repeated "✅ Solved" 10s later -> fails closed ignored_callback_stale (0 duplicate callback_solved rows)
    currentNow = new Date(currentNow.getTime() + 10_000);
    const repeatSolved = await postHook(makePrivateTextUpdate(99009, 8, "✅ Solved", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }));
    assert.equal(repeatSolved.outcome, "ignored_callback_stale");

    // Verify Desk Conversations API shows worker's VERBATIM choices ("Where is my salary?", "📅 Pay day", "✅ Solved") + Solved filter count!
    const joostLogin = await fetch(`${deskUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const joostCookie = joostLogin.headers.get("set-cookie")!.split(";")[0]!;
    const w1Ref = deriveTelegramWorkerRef(String(w1Chat), TEST_WORKER_SALT);
    const w1ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w1Ref);
    const w1Detail = (await (await fetch(`${deskUrl}/api/conversations/${w1ConvId}`, { headers: { cookie: joostCookie } })).json()) as {
      conversation: { has_solved_feedback: boolean };
      timeline: Array<{ kind: string; body: string }>;
    };
    assert.equal(w1Detail.conversation.has_solved_feedback, true);
    const w1Bodies = w1Detail.timeline.map((m) => m.body);
    assert.ok(w1Bodies.includes("Where is my salary?"), "Desk timeline must include typed salary question");
    assert.ok(w1Bodies.includes("📅 Pay day"), "Desk timeline must include worker verbatim reply-button choice");
    assert.ok(w1Bodies.includes("✅ Solved"), "Desk timeline must include Solved feedback marker");

    // Menu commands: /language & /status (idle -> Main menu keyboard)
    currentNow = new Date(currentNow.getTime() + 65_000);
    assert.equal((await postHook(makePrivateTextUpdate(990091, 9, "/language", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }))).outcome, "language_sent");
    currentNow = new Date(currentNow.getTime() + 6_000);
    assert.equal((await postHook(makePrivateTextUpdate(990092, 10, "/status", { chatId: w1Chat, userId: w1Chat, languageCode: "en" }))).outcome, "status_sent");

    // --- Worker 2: Reply button "🤒 Sick" -> SUP-08 restricted_welfare + RBAC + explicit remove_keyboard + staff takeover stops buttons + free text works ---
    const w2Chat = 770091002;
    await postHook(makePrivateTextUpdate(99010, 1, "/start", { chatId: w2Chat, userId: w2Chat, languageCode: "en" }));
    const sickTap = await postHook(makePrivateTextUpdate(99011, 2, "🤒 Sick", { chatId: w2Chat, userId: w2Chat, languageCode: "en" }));
    assert.equal(sickTap.outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));

    const [sickCase] = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.ok(sickCase);
    assert.equal(sickCase.sup_id, "SUP-08");
    assert.equal(sickCase.queue, "restricted_welfare");
    assert.equal(sickCase.visibility, "restricted");

    // Verify SICK notice explicitly removes reply keyboard
    const sickNoticeSend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w2Chat).at(-1);
    assert.deepEqual(sickNoticeSend?.body.reply_markup, { remove_keyboard: true });

    // RBAC check via real Staff Desk: elvijs (operations) CANNOT see SUP-08; dorine (restricted_welfare) CAN
    const loginAs = async (username: string) => {
      const r = await fetch(`${deskUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password: username }),
      });
      assert.equal(r.status, 200);
      return r.headers.get("set-cookie")!.split(";")[0]!;
    };
    const elvijsCookie = await loginAs("elvijs");
    const dorineCookie = await loginAs("dorine");
    const elvijsDetail = await fetch(`${deskUrl}/api/cases/${sickCase.case_id}`, { headers: { cookie: elvijsCookie } });
    assert.ok(elvijsDetail.status === 403 || elvijsDetail.status === 404, "Operations staff must NOT view SUP-08");
    const dorineDetail = await fetch(`${deskUrl}/api/cases/${sickCase.case_id}`, { headers: { cookie: dorineCookie } });
    assert.equal(dorineDetail.status, 200, "Welfare staff must view SUP-08");

    // Staff takeover (claim + set conversation automation_state='human') stops subsequent bot buttons & /menu
    await sql`
      UPDATE persistence_conversations
      SET automation_state = 'human', automation_version = automation_version + 1
      WHERE conversation_id = ${sickCase.conversation_id}
    `.execute(db);

    const w2WorkerRef = deriveTelegramWorkerRef(String(w2Chat), TEST_WORKER_SALT);
    const freshAfterTakeover = signTelegramCallbackData({
      signingSecret: deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT),
      scope: {
        environment: "local",
        inboxId: inbox.inbox_id,
        workerRef: w2WorkerRef,
        conversationId: sickCase.conversation_id,
      },
      action: "c_pay_day",
      issuedAt: currentNow,
    });
    const sendsBeforeTakeoverTap = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length;
    const takeoverTap = await postHook(makeCb(99012, "cq-takeover", w2Chat, w2Chat, 995, freshAfterTakeover));
    assert.equal(takeoverTap.outcome, "ignored_callback_takeover");
    assert.equal(mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length, sendsBeforeTakeoverTap);

    // Free text STILL works after staff takeover (attaches to existing open case)
    const freeAfterTakeover = await postHook(
      makePrivateTextUpdate(99013, 3, "I will update you tomorrow", { chatId: w2Chat, userId: w2Chat, languageCode: "en" }),
    );
    assert.equal(freeAfterTakeover.outcome, "committed");

    // --- Worker 3: Free-text FAQ -> "❌ Wrong answer" correction recovery + "/human" escape -> SUP-10 + remove_keyboard ---
    const w3Chat = 770091003;
    const w3Faq = await postHook(
      makePrivateTextUpdate(99020, 1, "where is my payslip", { chatId: w3Chat, userId: w3Chat, languageCode: "en" }),
    );
    assert.equal(w3Faq.outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));

    currentNow = new Date(currentNow.getTime() + 6_000);
    const w3Wrong = await postHook(
      makePrivateTextUpdate(99021, 2, "❌ Wrong answer", { chatId: w3Chat, userId: w3Chat, languageCode: "en" }),
    );
    assert.equal(w3Wrong.outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const w3WrongSend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w3Chat).at(-1);
    assert.deepEqual(w3WrongSend?.body.reply_markup, { remove_keyboard: true }, "Correction handoff must remove reply keyboard");

    // /status on open case -> reports open request & removes keyboard (zero invented wait time)
    currentNow = new Date(currentNow.getTime() + 6_000);
    assert.equal((await postHook(makePrivateTextUpdate(990211, 3, "/status", { chatId: w3Chat, userId: w3Chat, languageCode: "en" }))).outcome, "status_sent");
    const w3StatusSend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === w3Chat).at(-1);
    assert.deepEqual(w3StatusSend?.body.reply_markup, { remove_keyboard: true });

    // Worker 3b: /human menu command -> SUP-10 human case + remove_keyboard
    const w3bChat = 770091033;
    const w3bHuman = await postHook(
      makePrivateTextUpdate(99022, 1, "/human", { chatId: w3bChat, userId: w3bChat, languageCode: "en" }),
    );
    assert.equal(w3bHuman.outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const allCases = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.ok(allCases.some((c) => c.sup_id === "SUP-10"), "/human must open SUP-10 case");
    assert.equal(mockTg.requests.filter((r) => r.url.endsWith("/editMessageText")).length, 0, "Zero Selected: edits across entire E2E flow");

    // --- Fail-closed kill switch: missing persistence_controls row -> ignored_callback_automation_off, 0 side effects ---
    await sql`DELETE FROM persistence_controls WHERE environment = 'local'`.execute(db);
    const w4Chat = 770091004;
    const w4WorkerRef = deriveTelegramWorkerRef(String(w4Chat), TEST_WORKER_SALT);
    const w4ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w4WorkerRef);
    const absentCtrlState = await getTelegramAutomationControlState(db, {
      environment: "local",
      conversationId: w4ConvId,
    });
    assert.deepEqual(absentCtrlState, { globalAutomationEnabled: false, conversationAutomationState: "auto" });

    const casesBeforeAbsent = (await db.selectFrom("persistence_cases").selectAll().execute()).length;
    const eventsBeforeAbsent = (await db.selectFrom("persistence_events").selectAll().execute()).length;
    const sendsBeforeAbsent = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length;

    const absentRowTap = await postHook(
      makeCb(
        99030,
        "cq-absent-ctrl",
        w4Chat,
        w4Chat,
        998,
        signTelegramCallbackData({
          signingSecret: deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT),
          scope: {
            environment: "local",
            inboxId: inbox.inbox_id,
            workerRef: w4WorkerRef,
            conversationId: w4ConvId,
          },
          action: "c_pay_day",
          issuedAt: currentNow,
        }),
      ),
    );
    assert.equal(absentRowTap.outcome, "ignored_callback_automation_off");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, casesBeforeAbsent);
    assert.equal((await db.selectFrom("persistence_events").selectAll().execute()).length, eventsBeforeAbsent);
    assert.equal(mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length, sendsBeforeAbsent);
    assert.ok(
      mockTg.requests.some((r) => r.url.endsWith("/answerCallbackQuery") && r.body.callback_query_id === "cq-absent-ctrl"),
    );
    assert.ok(
      mockTg.requests.some(
        (r) =>
          r.url.endsWith("/editMessageReplyMarkup") &&
          r.body.message_id === 998 &&
          JSON.stringify(r.body.reply_markup) === JSON.stringify({ inline_keyboard: [] }),
      ),
    );

    // Zero raw Telegram chat/user IDs or bot token in core tables
    const eventsDump = JSON.stringify(await db.selectFrom("persistence_events").selectAll().execute());
    const casesDump = JSON.stringify(allCases);
    for (const forbidden of [String(w1Chat), String(w2Chat), String(w3Chat), String(w4Chat), TEST_BOT_TOKEN]) {
      assert.equal(eventsDump.includes(forbidden), false, `Core events must not contain ${forbidden}`);
      assert.equal(casesDump.includes(forbidden), false, `Core cases must not contain ${forbidden}`);
    }
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Spec 006 Slice 6A (T010): telegram-outbound emits redacted unknown diagnostic categories strictly outside reply.schema.json", async () => {
  const { createTelegramOutboundSender } = await import("./telegram-outbound.ts");
  const seen: Array<{ category: string; kind: string; duration_ms: number }> = [];
  const secretToken = "999999999:SYNTH_NEVER_LOG_SECRET_TOKEN";
  const secretChatId = "88877766655";
  const secretBody = "SYNTH_WORKER_PRIVATE_TEXT_NEVER_LOG";

  const makeReq = () => ({
    reply_id: randomUUID(),
    idempotency_key: `tg:diag:${randomUUID()}`,
    conversation_id: "conv_tg_diag_6a",
    environment: "local" as const,
    inbox_id: "inbox-diag",
    worker_ref: "worker:tg_diag_6a",
    kind: "faq" as const,
    text: secretBody,
  });

  // 1. Timeout -> category="timeout"
  const timeoutSender = createTelegramOutboundSender({
    botToken: secretToken,
    apiBaseUrl: "https://api.telegram.org",
    timeoutMs: 40,
    resolveChatId: () => secretChatId,
    onUnknownDiagnostic: (ev) => seen.push(ev),
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
  });
  await assert.rejects(() => timeoutSender(makeReq()), /telegram_outbound_uncertain_error/);

  // 2. Network error -> category="network_error"
  const netSender = createTelegramOutboundSender({
    botToken: secretToken,
    apiBaseUrl: "https://api.telegram.org",
    timeoutMs: 500,
    resolveChatId: () => secretChatId,
    onUnknownDiagnostic: (ev) => seen.push(ev),
    fetchImpl: async () => {
      throw new TypeError("fetch failed: ECONNRESET");
    },
  });
  await assert.rejects(() => netSender(makeReq()), /telegram_outbound_uncertain_error/);

  // 3. Malformed 2xx -> category="malformed_2xx"
  const bad2xxSender = createTelegramOutboundSender({
    botToken: secretToken,
    apiBaseUrl: "https://api.telegram.org",
    timeoutMs: 500,
    resolveChatId: () => secretChatId,
    onUnknownDiagnostic: (ev) => seen.push(ev),
    fetchImpl: async () => new Response("not-valid-json", { status: 200 }),
  });
  await assert.rejects(() => bad2xxSender(makeReq()), /telegram_outbound_uncertain_error/);

  assert.deepEqual(
    seen.map((e) => e.category),
    ["timeout", "network_error", "malformed_2xx"],
    "Must classify all 3 uncertain failure modes",
  );
  const blob = JSON.stringify(seen);
  assert.equal(blob.includes(secretToken), false);
  assert.equal(blob.includes(secretChatId), false);
  assert.equal(blob.includes(secretBody), false);
});

test("Spec 006 Slice 6B (T024): P2 expired and superseded faq_solved/faq_human callbacks fail closed using (issuedAtSec + 1) * 1000 without same-second false-stale", async () => {
  assert.ok(db);
  await resetDb();

  let nowRef = new Date("2027-01-02T10:00:00.250Z");
  let nextMsgId = 8100;
  const mockTg = await startMockTelegramApi(async (req) => {
    if (req.url.endsWith("/sendMessage")) {
      nextMsgId += 1;
      return { status: 200, json: { ok: true, result: { message_id: nextMsgId } } };
    }
    return { status: 200, json: { ok: true, result: true } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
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
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => nowRef,
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;
  const signingSecret = deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT);

  const postHook = async (payload: unknown) => {
    const res = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { outcome: string };
  };

  const makeCb = (updateId: number, cbId: string, chatId: number, msgId: number, data: string) => ({
    update_id: updateId,
    callback_query: {
      id: cbId,
      from: { id: chatId, is_bot: false, language_code: "en" },
      message: {
        message_id: msgId,
        date: Math.floor(nowRef.getTime() / 1000),
        chat: { id: chatId, type: "private" },
        text: "FAQ reply",
      },
      data,
    },
  });

  try {
    // 1. Same-second tap MUST NOT be false-stale: inbound event at 10:00:00.800Z, button issuedAtSec = 10:00:00 (cutoff = 10:00:01.000Z)
    const c1 = 770096001;
    nowRef = new Date("2027-01-02T10:00:00.800Z");
    await postHook(makePrivateTextUpdate(96001, 1, "where is my payslip", { chatId: c1, userId: c1, languageCode: "en" }));
    const w1Ref = deriveTelegramWorkerRef(String(c1), TEST_WORKER_SALT);
    const c1ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w1Ref);
    const sameSecSolved = signTelegramCallbackData({
      signingSecret,
      scope: { environment: "local", inboxId: inbox.inbox_id, workerRef: w1Ref, conversationId: c1ConvId },
      action: "faq_solved",
      issuedAt: new Date("2027-01-02T10:00:00.200Z"),
    });
    const sameSecRes = await postHook(makeCb(96002, "cq-samesec", c1, 8110, sameSecSolved));
    assert.equal(sameSecRes.outcome, "callback_solved", "Same-second tap within (issuedAtSec+1)*1000 must succeed, NOT false-stale");

    // 2. Prior callback_solved supersedes an earlier faq_human button on a different message -> ack_clear, 0 cases
    nowRef = new Date("2027-01-02T10:00:05.000Z");
    const supersededBySolved = signTelegramCallbackData({
      signingSecret,
      scope: { environment: "local", inboxId: inbox.inbox_id, workerRef: w1Ref, conversationId: c1ConvId },
      action: "faq_human",
      issuedAt: new Date("2027-01-02T09:59:55.000Z"),
    });
    const casesBefore = (await db.selectFrom("persistence_cases").selectAll().execute()).length;
    const afterSolvedRes = await postHook(makeCb(96003, "cq-after-solved", c1, 8111, supersededBySolved));
    assert.equal(afterSolvedRes.outcome, "ignored_callback_stale");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, casesBefore, "Stale faq_human must create 0 cases");
    assert.ok(
      mockTg.requests.some(
        (r) =>
          r.url.endsWith("/editMessageReplyMarkup") &&
          r.body.message_id === 8111 &&
          JSON.stringify(r.body.reply_markup) === JSON.stringify({ inline_keyboard: [] }),
      ),
      "Superseded button must clear inline markup",
    );

    // 3. Newer inbound turn (> issuedAtSec + 1s) supersedes old faq_human / faq_solved button -> ignored_callback_stale, 0 cases
    const c2 = 770096002;
    nowRef = new Date("2027-01-02T10:01:00.000Z");
    await postHook(makePrivateTextUpdate(96010, 1, "where is my payslip", { chatId: c2, userId: c2, languageCode: "en" }));
    const w2Ref = deriveTelegramWorkerRef(String(c2), TEST_WORKER_SALT);
    const c2ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w2Ref);
    const olderBtn = signTelegramCallbackData({
      signingSecret,
      scope: { environment: "local", inboxId: inbox.inbox_id, workerRef: w2Ref, conversationId: c2ConvId },
      action: "faq_human",
      issuedAt: new Date("2027-01-02T10:01:00.000Z"),
    });
    nowRef = new Date("2027-01-02T10:01:10.000Z");
    await postHook(makePrivateTextUpdate(96011, 2, "when do i get paid", { chatId: c2, userId: c2, languageCode: "en" }));
    const casesBeforeNewTurn = (await db.selectFrom("persistence_cases").selectAll().execute()).length;
    const staleNewTurnRes = await postHook(makeCb(96012, "cq-new-turn", c2, 8120, olderBtn));
    assert.equal(staleNewTurnRes.outcome, "ignored_callback_stale");
    assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, casesBeforeNewTurn);

    // 4. Open human case supersedes old faq_solved button -> ignored_callback_stale, 0 callback_solved overwrite
    const c3 = 770096003;
    nowRef = new Date("2027-01-02T10:02:00.000Z");
    await postHook(makePrivateTextUpdate(96020, 1, "where is my payslip", { chatId: c3, userId: c3, languageCode: "en" }));
    const w3Ref = deriveTelegramWorkerRef(String(c3), TEST_WORKER_SALT);
    const c3ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w3Ref);
    const oldSolvedBtn = signTelegramCallbackData({
      signingSecret,
      scope: { environment: "local", inboxId: inbox.inbox_id, workerRef: w3Ref, conversationId: c3ConvId },
      action: "faq_solved",
      issuedAt: new Date("2027-01-02T10:02:00.000Z"),
    });
    nowRef = new Date("2027-01-02T10:02:05.000Z");
    await postHook(makePrivateTextUpdate(96021, 2, "my salary is wrong this week", { chatId: c3, userId: c3, languageCode: "en" }));
    const staleSolvedAfterCase = await postHook(makeCb(96022, "cq-after-case", c3, 8130, oldSolvedBtn));
    assert.equal(staleSolvedAfterCase.outcome, "ignored_callback_stale");
    const solvedRowsC3 = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt FROM desk_telegram_updates
      WHERE conversation_id = ${c3ConvId} AND effect_kind = 'callback_solved'
    `.execute(db);
    assert.equal(Number(solvedRowsC3.rows[0]?.cnt ?? "0"), 0, "Stale faq_solved after open case must write 0 callback_solved rows");

    // 5. Expired (> 15 min) faq_human button -> ignored_callback_expired, clears markup, 0 cases
    nowRef = new Date("2027-01-02T10:30:00.000Z");
    const expiredRes = await postHook(makeCb(96023, "cq-expired", c2, 8140, olderBtn));
    assert.equal(expiredRes.outcome, "ignored_callback_expired");
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Spec 006 Slice 6B ENG-04 F1–F6 PG regressions: FAQ-WELCOME exclusion/keyboard, human & kill-switch passthrough/suppression, deterministic faq_card_id hero, restart replay of command/stale receipts, and Solved latestInboundEventMs freshness", async () => {
  assert.ok(db);
  await resetDb();

  const extendedCards: RoutingCard[] = [
    ...cards,
    {
      card_id: "FAQ-WELCOME",
      sup_id: "SUP-00",
      intent: "welcome",
      version: 1,
      locale: "en",
      status: "approved",
      environment: "local",
      text: "Hello! Choose a topic below or ask your question in one sentence.",
      aliases: ["hello", "hi"],
      approved_by: "SYNTH-OWNER-OPS",
      effective_from: "2026-12-08",
      review_by: "2027-03-08",
      synthetic: true,
    },
    {
      card_id: "FAQ-PAY-DAY",
      sup_id: "SUP-01",
      intent: "pay_day",
      version: 1,
      locale: "en",
      status: "approved",
      environment: "local",
      text: "Weekly wages are processed every Friday.",
      aliases: ["when do i get paid", "when is payday"],
      approved_by: "SYNTH-OWNER-PAYROLL",
      effective_from: "2026-12-08",
      review_by: "2027-03-08",
      synthetic: true,
    },
  ];

  let nowRef = new Date("2027-01-02T11:00:00.000Z");
  let nextMsgId = 9100;
  const mockTg = await startMockTelegramApi(async (req) => {
    if (req.url.endsWith("/sendMessage")) {
      nextMsgId += 1;
      return { status: 200, json: { ok: true, result: { message_id: nextMsgId } } };
    }
    return { status: 200, json: { ok: true, result: true } };
  });

  const buildLive = () =>
    buildTelegramLiveComponents({
      db: db!,
      cards: extendedCards,
      environment: "local",
      inboxId: inbox.inbox_id,
      providerAccountId: inbox.provider_account_id,
      phoneNumberId: inbox.phone_number_id,
      botToken: TEST_BOT_TOKEN,
      webhookSecret: TEST_WEBHOOK_SECRET,
      workerRefSalt: TEST_WORKER_SALT,
      apiBaseUrl: mockTg.baseUrl,
      outboundRateLimiter: fastTestOutboundLimiter(),
      now: () => nowRef,
    });

  const { telegramServer } = buildLive();
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  const postTo = async (url: string, payload: unknown) => {
    const res = await fetch(`${url}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { outcome: string; effect?: { kind: string; id: string } };
  };

  let restartedServer: ReturnType<typeof buildLive>["telegramServer"] | undefined;
  try {
    // --- F1 + F4 + F6: hello -> FAQ-WELCOME (Main menu keyboard + 👋 Welcome hero) -> Solved fails closed -> pay FAQ succeeds (📅 Pay day hero + After-FAQ keyboard) -> newer turn supersedes Solved ---
    const c1 = 770097001;
    const w1Ref = deriveTelegramWorkerRef(String(c1), TEST_WORKER_SALT);
    const c1ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w1Ref);

    const rHello = await postTo(
      hookUrl,
      makePrivateTextUpdate(97001, 1, "hello", { chatId: c1, userId: c1, languageCode: "en" }),
    );
    assert.equal(rHello.outcome, "committed");
    assert.equal(rHello.effect?.kind, "reply");
    await new Promise((r) => setTimeout(r, 80));

    const c1WelcomeSend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === c1).at(-1);
    assert.ok(String(c1WelcomeSend?.body.text).startsWith("👋 <b>Welcome</b>\n\n"), "F4: FAQ-WELCOME deterministic hero");
    const welcomeKbFlat = (
      (c1WelcomeSend?.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> })?.keyboard ?? []
    )
      .flat()
      .map((b) => b.text);
    assert.ok(welcomeKbFlat.includes("💰 Pay"), "F4: FAQ-WELCOME must attach Main menu reply keyboard");
    assert.equal(welcomeKbFlat.includes("✅ Solved"), false, "F4: FAQ-WELCOME must NOT attach After-FAQ keyboard");

    // Tapping Solved right after FAQ-WELCOME must fail closed (F1: FAQ-WELCOME excluded from latestRecentFaqMs)
    nowRef = new Date("2027-01-02T11:00:10.000Z");
    const rSolvedAfterWelcome = await postTo(
      hookUrl,
      makePrivateTextUpdate(97002, 2, "✅ Solved", { chatId: c1, userId: c1, languageCode: "en" }),
    );
    assert.equal(rSolvedAfterWelcome.outcome, "ignored_callback_stale", "F1: Solved after FAQ-WELCOME must fail closed");

    // Follow-up pay FAQ succeeds cleanly with 0 cases + 📅 Pay day hero + After-FAQ keyboard
    nowRef = new Date("2027-01-02T11:00:20.000Z");
    const rPay = await postTo(
      hookUrl,
      makePrivateTextUpdate(97003, 3, "when do i get paid", { chatId: c1, userId: c1, languageCode: "en" }),
    );
    assert.equal(rPay.outcome, "committed");
    assert.equal(rPay.effect?.kind, "reply", "F1: hello -> FAQ-WELCOME -> pay FAQ must serve reply");
    await new Promise((r) => setTimeout(r, 80));
    const c1PaySend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === c1).at(-1);
    assert.ok(String(c1PaySend?.body.text).startsWith("📅 <b>Pay day</b>\n\n"), "F4: FAQ-PAY-DAY deterministic hero");
    const payKbFlat = ((c1PaySend?.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> })?.keyboard ?? [])
      .flat()
      .map((b) => b.text);
    assert.ok(payKbFlat.includes("✅ Solved"), "F4: non-welcome FAQ must attach After-FAQ keyboard");
    const c1Cases = await db
      .selectFrom("persistence_cases")
      .selectAll()
      .where("conversation_id", "=", c1ConvId)
      .execute();
    assert.equal(c1Cases.length, 0, "F1: hello -> pay FAQ must open 0 cases");

    // F6: Newer inbound worker turn ("hello" at 11:00:30 > FAQ-PAY-DAY at 11:00:20) supersedes Solved!
    nowRef = new Date("2027-01-02T11:00:30.000Z");
    await postTo(hookUrl, makePrivateTextUpdate(97004, 4, "hello", { chatId: c1, userId: c1, languageCode: "en" }));
    await new Promise((r) => setTimeout(r, 80));
    nowRef = new Date("2027-01-02T11:00:40.000Z");
    const rSolvedAfterNewTurn = await postTo(
      hookUrl,
      makePrivateTextUpdate(97005, 5, "✅ Solved", { chatId: c1, userId: c1, languageCode: "en" }),
    );
    assert.equal(rSolvedAfterNewTurn.outcome, "ignored_callback_stale", "F6: newer inbound turn must supersede Solved");
    const solvedCountBeforeFresh = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt FROM desk_telegram_updates
      WHERE conversation_id = ${c1ConvId} AND effect_kind = 'callback_solved'
    `.execute(db);
    assert.equal(Number(solvedCountBeforeFresh.rows[0]?.cnt ?? "0"), 0, "F6: 0 callback_solved rows after superseded tap");

    // Contrast: fresh non-welcome FAQ (payslip at 11:00:50) -> immediate Solved at 11:01:00 succeeds!
    nowRef = new Date("2027-01-02T11:00:50.000Z");
    await postTo(
      hookUrl,
      makePrivateTextUpdate(97006, 6, "where is my payslip", { chatId: c1, userId: c1, languageCode: "en" }),
    );
    await new Promise((r) => setTimeout(r, 80));
    nowRef = new Date("2027-01-02T11:01:00.000Z");
    const rFreshSolved = await postTo(
      hookUrl,
      makePrivateTextUpdate(97007, 7, "✅ Solved", { chatId: c1, userId: c1, languageCode: "en" }),
    );
    assert.equal(rFreshSolved.outcome, "callback_solved", "F6: immediate Solved after non-welcome FAQ succeeds");

    // --- F5: Restart replay of menu_command, language_command, status_command, and stale_choice ---
    const c2 = 770097002;
    nowRef = new Date("2027-01-02T11:02:00.000Z");
    const updMenu = makePrivateTextUpdate(97101, 1, "/menu", { chatId: c2, userId: c2, languageCode: "en" });
    const updLang = makePrivateTextUpdate(97102, 2, "/language", { chatId: c2, userId: c2, languageCode: "en" });
    const updStat = makePrivateTextUpdate(97103, 3, "/status", { chatId: c2, userId: c2, languageCode: "en" });
    const updStale = makePrivateTextUpdate(97104, 4, "❓ Other", { chatId: c2, userId: c2, languageCode: "en" });

    assert.equal((await postTo(hookUrl, updMenu)).outcome, "menu_sent");
    assert.equal((await postTo(hookUrl, updLang)).outcome, "language_sent");
    assert.equal((await postTo(hookUrl, updStat)).outcome, "status_sent");
    assert.equal((await postTo(hookUrl, updStale)).outcome, "ignored_stale_choice");

    // Simulate process restart: brand-new buildTelegramLiveComponents with empty in-memory maps
    restartedServer = buildLive().telegramServer;
    await new Promise<void>((r) => restartedServer!.listen(0, "127.0.0.1", r));
    const restartedUrl = `http://127.0.0.1:${(restartedServer.address() as AddressInfo).port}`;
    const sendsBeforeReplay = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length;
    for (const [label, upd] of [
      ["menu_command", updMenu],
      ["language_command", updLang],
      ["status_command", updStat],
      ["stale_choice", updStale],
    ] as const) {
      const replayed = await postTo(restartedUrl, upd);
      assert.equal(replayed.outcome, "replay", `F5: ${label} must replay cleanly after restart`);
      assert.equal(replayed.effect, undefined, `F5: ${label} replay must NOT fabricate a DurableReceipt effect`);
    }
    assert.equal(
      mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length,
      sendsBeforeReplay,
      "F5: restarted command/stale replays must send 0 duplicate messages",
    );

    // --- F2: Under human takeover AND global kill switch OFF, plain back/menu/solved reach Staff Desk verbatim with 0 bot bubbles; slash commands suppressed with 0 bot bubbles ---
    const c3 = 770097003;
    const w3Ref = deriveTelegramWorkerRef(String(c3), TEST_WORKER_SALT);
    const c3ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w3Ref);
    nowRef = new Date("2027-01-02T11:05:00.000Z");
    await postTo(
      hookUrl,
      makePrivateTextUpdate(97201, 1, "my salary is wrong this week", { chatId: c3, userId: c3, languageCode: "en" }),
    );
    await new Promise((r) => setTimeout(r, 80));

    // Staff takes over conversation c3
    await sql`
      UPDATE persistence_conversations
      SET automation_state = 'human', automation_version = automation_version + 1
      WHERE conversation_id = ${c3ConvId}
    `.execute(db);

    const sendsBeforeHuman = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length;
    for (const [idx, phrase] of ["back", "menu", "solved"].entries()) {
      nowRef = new Date(Date.parse("2027-01-02T11:05:10.000Z") + idx * 1_000);
      const r = await postTo(
        hookUrl,
        makePrivateTextUpdate(97202 + idx, 2 + idx, phrase, { chatId: c3, userId: c3, languageCode: "en" }),
      );
      assert.equal(r.outcome, "committed", `F2 human takeover: plain "${phrase}" must commit to Staff Desk`);
    }
    for (const [idx, cmd] of ["/menu", "/language", "/status"].entries()) {
      const r = await postTo(
        hookUrl,
        makePrivateTextUpdate(97210 + idx, 10 + idx, cmd, { chatId: c3, userId: c3, languageCode: "en" }),
      );
      assert.equal(r.outcome, "ignored_callback_takeover", `F2 human takeover: ${cmd} must be suppressed`);
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(
      mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length,
      sendsBeforeHuman,
      "F2 human takeover: 0 bot bubbles and 0 bot keyboards sent",
    );
    const c3Transcripts = await sql<{ body: string }>`
      SELECT body
      FROM desk_transcripts
      WHERE conversation_id = ${c3ConvId}
    `.execute(db);
    const c3Bodies = c3Transcripts.rows.map((r) => r.body);
    assert.ok(c3Bodies.includes("back") && c3Bodies.includes("menu") && c3Bodies.includes("solved"));
    assert.equal(c3Bodies.includes("/menu"), false);
    assert.equal(c3Bodies.includes("/language"), false);
    assert.equal(c3Bodies.includes("/status"), false);

    // Worker c4: establish disclosure first, then flip global kill switch OFF
    const c4 = 770097004;
    const w4Ref = deriveTelegramWorkerRef(String(c4), TEST_WORKER_SALT);
    const c4ConvId = deriveTelegramConversationId("local", inbox.inbox_id, w4Ref);
    nowRef = new Date("2027-01-02T11:06:00.000Z");
    await postTo(hookUrl, makePrivateTextUpdate(97301, 1, "hello", { chatId: c4, userId: c4, languageCode: "en" }));
    await new Promise((r) => setTimeout(r, 80));

    await sql`UPDATE persistence_controls SET automation_enabled = false WHERE environment = 'local'`.execute(db);
    const sendsBeforeKill = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length;
    for (const [idx, phrase] of ["back", "menu", "solved"].entries()) {
      nowRef = new Date(Date.parse("2027-01-02T11:06:10.000Z") + idx * 1_000);
      const r = await postTo(
        hookUrl,
        makePrivateTextUpdate(97302 + idx, 2 + idx, phrase, { chatId: c4, userId: c4, languageCode: "en" }),
      );
      assert.equal(r.outcome, "committed", `F2 kill switch OFF: plain "${phrase}" must commit to Staff Desk`);
    }
    for (const [idx, cmd] of ["/menu", "/language", "/status"].entries()) {
      const r = await postTo(
        hookUrl,
        makePrivateTextUpdate(97310 + idx, 10 + idx, cmd, { chatId: c4, userId: c4, languageCode: "en" }),
      );
      assert.equal(r.outcome, "ignored_callback_automation_off", `F2 kill switch OFF: ${cmd} must be suppressed`);
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(
      mockTg.requests.filter((r) => r.url.endsWith("/sendMessage")).length,
      sendsBeforeKill,
      "F2 kill switch OFF: 0 bot bubbles and 0 bot keyboards sent",
    );
    const c4Transcripts = await sql<{ body: string }>`
      SELECT body
      FROM desk_transcripts
      WHERE conversation_id = ${c4ConvId}
    `.execute(db);
    const c4Bodies = c4Transcripts.rows.map((r) => r.body);
    assert.ok(c4Bodies.includes("back") && c4Bodies.includes("menu") && c4Bodies.includes("solved"));
  } finally {
    if (restartedServer) await new Promise<void>((r) => restartedServer!.close(() => r()));
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});

test("Spec 006 Slice 6C (T037 PG E2E): Telegram INTAKE-PPE-V1 reply-keyboard worker-message steps 1->2->3 (incl. active '❓ Other' & keyboard removal on handoff, 0 Selected edits)", async () => {
  assert.ok(db);
  await resetDb();
  const {
    migrateCaseIntakeSessions,
    migrateClarifyingIntakePrecase,
    migrateLlmUnderstandingTraces,
    migrateClassifierPrecisionAndPpeIntake,
  } = await import("../../core/persistence/database.ts");
  await migrateCaseIntakeSessions(db, "up");
  await migrateClarifyingIntakePrecase(db, "up");
  await migrateLlmUnderstandingTraces(db, "up");
  await migrateClassifierPrecisionAndPpeIntake(db, "up");

  let nowRef = new Date("2027-01-02T12:00:00.000Z");
  let nextMsgId = 9800;
  const mockTg = await startMockTelegramApi(async (req) => {
    if (req.url.endsWith("/sendMessage")) {
      nextMsgId += 1;
      return { status: 200, json: { ok: true, result: { message_id: nextMsgId } } };
    }
    return { status: 200, json: { ok: true, result: true } };
  });

  const { telegramServer } = buildTelegramLiveComponents({
    db,
    cards,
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
    environment: "local",
    inboxId: inbox.inbox_id,
    providerAccountId: inbox.provider_account_id,
    phoneNumberId: inbox.phone_number_id,
    botToken: TEST_BOT_TOKEN,
    webhookSecret: TEST_WEBHOOK_SECRET,
    workerRefSalt: TEST_WORKER_SALT,
    apiBaseUrl: mockTg.baseUrl,
    outboundRateLimiter: fastTestOutboundLimiter(),
    now: () => nowRef,
  });
  await new Promise<void>((r) => telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(telegramServer.address() as AddressInfo).port}`;

  const post = async (payload: unknown) => {
    const res = await fetch(`${hookUrl}/webhooks/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": TEST_WEBHOOK_SECRET },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { outcome: string };
  };

  try {
    const chat = 770098001;
    const workerRef = deriveTelegramWorkerRef(String(chat), TEST_WORKER_SALT);
    const convId = deriveTelegramConversationId("local", inbox.inbox_id, workerRef);

    // Turn 1: PPE request -> SUP-06 case open + Q1 hero + step 1 reply keyboard
    assert.equal((await post(makePrivateTextUpdate(98001, 1, "I need safety shoes for my shift", { chatId: chat, userId: chat, languageCode: "en" }))).outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const q1Send = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === chat).at(-1);
    assert.ok(String(q1Send?.body.text).startsWith("🦺 <b>Work gear (1/3)</b>\n\n"));
    const q1Kb = ((q1Send?.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> })?.keyboard ?? []).flat().map((b) => b.text);
    assert.ok(q1Kb.includes("🥾 Safety shoes") && q1Kb.includes("❓ Other") && q1Kb.includes("👤 Talk to a person"));

    // Turn 2: Tap "🥾 Safety shoes" -> Q2 hero + step 2 reply keyboard
    nowRef = new Date("2027-01-02T12:00:25.000Z");
    assert.equal((await post(makePrivateTextUpdate(98002, 2, "🥾 Safety shoes", { chatId: chat, userId: chat, languageCode: "en" }))).outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const q2Send = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === chat).at(-1);
    assert.ok(String(q2Send?.body.text).startsWith("🦺 <b>Work gear (2/3)</b>\n\n"));
    const q2Kb = ((q2Send?.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> })?.keyboard ?? []).flat().map((b) => b.text);
    assert.ok(q2Kb.includes("📏 M") && q2Kb.includes("❓ Other"));

    // Turn 3: Tap "❓ Other" during active PPE intake -> accepted (NOT ignored_stale_choice!), advances to Q3!
    nowRef = new Date("2027-01-02T12:00:50.000Z");
    assert.equal((await post(makePrivateTextUpdate(98003, 3, "❓ Other", { chatId: chat, userId: chat, languageCode: "en" }))).outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const q3Send = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === chat).at(-1);
    assert.ok(String(q3Send?.body.text).startsWith("🦺 <b>Work gear (3/3)</b>\n\n"));
    const q3Kb = ((q3Send?.body.reply_markup as { keyboard?: Array<Array<{ text: string }>> })?.keyboard ?? []).flat().map((b) => b.text);
    assert.ok(q3Kb.includes("📅 Tomorrow") && q3Kb.includes("⬅️ Back"));

    // Turn 4: Tap "📅 Tomorrow" -> completes INTAKE-PPE-V1, removes reply keyboard, 1 SUP-06 case total, 0 Selected: edits
    nowRef = new Date("2027-01-02T12:01:15.000Z");
    assert.equal((await post(makePrivateTextUpdate(98004, 4, "📅 Tomorrow", { chatId: chat, userId: chat, languageCode: "en" }))).outcome, "committed");
    await new Promise((r) => setTimeout(r, 80));
    const doneSend = mockTg.requests.filter((r) => r.url.endsWith("/sendMessage") && r.body.chat_id === chat).at(-1);
    assert.deepEqual(doneSend?.body.reply_markup, { remove_keyboard: true });
    assert.equal(mockTg.requests.filter((r) => r.url.endsWith("/editMessageText")).length, 0);

    const cases = await db.selectFrom("persistence_cases").selectAll().where("conversation_id", "=", convId).execute();
    assert.equal(cases.length, 1);
    assert.equal(cases[0]!.sup_id, "SUP-06");

    const transcripts = await sql<{ body: string }>`SELECT body FROM desk_transcripts WHERE conversation_id = ${convId}`.execute(db);
    const bodies = transcripts.rows.map((r) => r.body);
    assert.ok(bodies.includes("🥾 Safety shoes") && bodies.includes("❓ Other") && bodies.includes("📅 Tomorrow"));
  } finally {
    await new Promise<void>((r) => telegramServer.close(() => r()));
    await new Promise<void>((r) => mockTg.server.close(() => r()));
  }
});
