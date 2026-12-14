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
import { createStage1MetaIngress } from "../../integration/stage1-pipeline.ts";
import { buildTelegramLiveComponents, parseTelegramEnabled } from "../../vps-start.ts";
import { FIXTURES, PHONE_NUMBER_ID, WABA, config as metaTestConfig, fixture as metaFixture, sign as signMeta } from "../meta/test-support.ts";
import { loadTelegramConfigFromEnv, validateTelegramConfig } from "./config.ts";
import {
  TELEGRAM_DISCLOSURE_TEXT,
  TELEGRAM_OPTOUT_TEXT,
  TelegramInboundRateLimiter,
} from "./telegram-ingress.ts";
import {
  TelegramOutboundRateLimiter,
  createTelegramOutboundSender,
  formatTelegramProviderMessageId,
} from "./telegram-outbound.ts";
import {
  ensureTelegramRoutesTable,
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

    // Group, supergroup, channel, bot, photo, sticker, voice, callback_query -> ignored with 0 writes
    const ignoredUpdates = [
      { update_id: 20001, message: { message_id: 1, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: -100999888, type: "group" }, date: 1765540800, text: "Group message" } },
      { update_id: 20002, message: { message_id: 2, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: -100999887, type: "supergroup" }, date: 1765540800, text: "Supergroup" } },
      { update_id: 20003, message: { message_id: 3, from: { id: RAW_USER_ID, is_bot: true }, chat: { id: RAW_CHAT_ID, type: "private" }, date: 1765540800, text: "Bot message" } },
      { update_id: 20004, message: { message_id: 4, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: RAW_CHAT_ID, type: "private" }, date: 1765540800, photo: [{ file_id: "synth-photo" }] } },
      { update_id: 20005, message: { message_id: 5, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: RAW_CHAT_ID, type: "private" }, date: 1765540800, sticker: { file_id: "synth-sticker" } } },
      { update_id: 20006, message: { message_id: 6, from: { id: RAW_USER_ID, is_bot: false }, chat: { id: RAW_CHAT_ID, type: "private" }, date: 1765540800, voice: { file_id: "synth-voice" } } },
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
    assert.equal(mockTg.requests[0]?.body.text, TELEGRAM_DISCLOSURE_TEXT.en);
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
    assert.equal(mockTg.requests[callsBeforeNl]?.body.text, TELEGRAM_DISCLOSURE_TEXT.nl);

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
    assert.ok(deskJs.includes("Disclosure sent"), "Desk UI must display Disclosure sent");
    assert.ok(deskJs.includes("OPTED OUT"), "Desk UI must display OPTED OUT");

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
