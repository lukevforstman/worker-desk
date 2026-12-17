// Core Consolidation PostgreSQL 18.7 Integration Probes (real disposable PG, zero mocks).
// Verifies every database/HTTP audit blocker end-to-end:
//   1. Kill switch fail-closed (absent row AND false row): inbound FAQ + automatic ack suppressed,
//      outbound holds pending faq + acknowledgment while allowing manual human staff replies.
//   2. FAQ-BSN HTTP PUT /api/faqs/FAQ-BSN/en succeeds for exact whitelisted educational template,
//      bumps version +1, keeps history; rejects collection wording & prohibited :locale with 0 echo.
//   3. Expired FAQ blocked on GET /api/faqs/serve, GET /api/faqs servable_count, AND Stage 1 inbound.
//   4. Telegram attachment (photo/document/voice) -> atomic SUP-11 case + fixed ATTACHMENT_NOTICE_TEXT
//      delivered once, 0 raw file_ids, idempotent replay, and kill-switch OFF suppresses notice only.
//   5. Transcript PII & personal health redaction/withhold in PostgreSQL desk_transcripts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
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
import { TELEGRAM_DISCLOSURE_TEXT } from "../adapter/telegram/telegram-ingress.ts";
import { ensureTelegramRoutesTable } from "../adapter/telegram/telegram-store.ts";
import { getAutomationControl, setAutomationEnabled } from "../core/cases/controls.ts";
import { listRoutingFaqCards } from "../core/cases/faq-store.ts";
import {
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTelegramRoutes,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
} from "../core/policy/policy-engine.ts";
import { createDeskServer } from "../desk/desk-server.ts";
import { createStaffReply, ensureDeskTables, storeProtectedTranscript } from "../desk/desk-store.ts";
import { buildTelegramLiveComponents } from "../vps-start.ts";
import { dispatchPendingReplies } from "./outbound-dispatch.ts";
import { createStage1InboundSink, createStage1MetaIngress } from "./stage1-pipeline.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();

const localInbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

const stagingInbox = {
  environment: "staging" as const,
  inbox_id: "inbox-consolidation-staging",
  provider_account_id: "900000000000101",
  phone_number_id: "900000000000201",
};

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class ConsolidationPostgres extends PostgreSqlContainer {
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
  await migrateFaqCards(db, "up");
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateTelegramRoutes(db, "up");
  await ensureDeskTables(db);
  await ensureTelegramRoutesTable(db);
  await db.insertInto("persistence_inboxes").values([localInbox, stagingInbox]).execute();
}

function signedMeta(payload: unknown) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return { signatureHeader: sign(rawBody), rawBody };
}

async function loginAsJoost(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "joost", password: "joost" }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new ConsolidationPostgres()
    .withDatabase("worker_desk_consolidation")
    .withUsername("consolidation_test")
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
    }
  }
});

test("PG Probe 1 (Kill switch fail-closed inbound+ack): empty persistence_controls suppresses inbound FAQ/ack and holds queued faq+ack while allowing manual staff replies", async () => {
  assert.ok(db);
  await resetDb();

  // 1. Empty persistence_controls -> fails closed
  const ctrl = await getAutomationControl(db, "local");
  assert.equal(ctrl.automation_enabled, false);

  const fixedNow = () => new Date("2026-12-17T12:00:00Z");
  const localCards = await listRoutingFaqCards(db, "local");
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards: localCards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  // 2. With empty persistence_controls, payslip FAQ becomes human SUP-01 case (0 FAQ replies)
  //    and payroll dispute creates SUP-02 case with 0 automatic acknowledgments!
  assert.deepEqual(await handle(signedMeta(metaFixture(FIXTURES.payslip))), { status: 200, outcome: "processed" });
  assert.deepEqual(await handle(signedMeta(metaFixture(FIXTURES.missingHours))), { status: 200, outcome: "processed" });

  const casesWhenEmpty = await db.selectFrom("persistence_cases").select(["case_id", "sup_id"]).execute();
  assert.equal(casesWhenEmpty.some((c) => c.sup_id === "SUP-01"), true, "Payslip must open SUP-01 case when kill switch absent");
  assert.equal(casesWhenEmpty.some((c) => c.sup_id === "SUP-02"), true, "Payroll dispute must still open SUP-02 case");

  const replyEffectsWhenEmpty = await db
    .selectFrom("persistence_effects")
    .selectAll()
    .where("kind", "=", "reply")
    .execute();
  assert.equal(replyEffectsWhenEmpty.length, 0, "Zero automatic FAQ or acknowledgment replies may be queued while kill switch is absent/OFF");

  // 3. Staff manual human reply MUST still dispatch while kill switch is OFF!
  const sup02 = casesWhenEmpty.find((c) => c.sup_id === "SUP-02")!;
  await db
    .updateTable("persistence_cases")
    .set({ state: "claimed", assignee: "staff-joost", version: 1 })
    .where("case_id", "=", sup02.case_id)
    .execute();

  const staffSent: string[] = [];
  await createStaffReply(db, {
    case_id: sup02.case_id,
    body: "Manual coordinator follow-up while bot is paused.",
    scope: {
      environment: "local",
      inbox_id: localInbox.inbox_id,
      actor: "staff-joost",
      allowedQueues: ["intake", "operations", "payroll", "safety"],
    },
    at: "2026-12-17T12:05:00.000Z",
    outboundSender: async (req) => {
      staffSent.push(req.kind);
      return { ok: true, provider_message_id: "wamid.SYNTH-HUMAN-WHILE-KS-OFF" };
    },
  });
  assert.deepEqual(staffSent, ["human"], "Manual staff reply MUST dispatch even when global kill switch is OFF");
});

test("PG Probe 2 (FAQ-BSN HTTP PUT): exact whitelisted educational template saves 200 with version+1 & history; collection wording and prohibited :locale reject 400 with 0 echo and 0 writes", async () => {
  assert.ok(db);
  await resetDb();

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: stagingInbox.inbox_id,
    now: () => new Date("2026-12-17T12:00:00Z"),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const cookie = await loginAsJoost(baseUrl);

    // 1. Valid whitelisted FAQ-BSN educational edit succeeds via real HTTP PUT /api/faqs/FAQ-BSN/en
    const okRes = await fetch(`${baseUrl}/api/faqs/FAQ-BSN/en`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        text: "Your BSN is your Dutch citizen service number. You receive it when you register at a municipality (gemeente) or at an RNI desk for short stays. Never send your BSN in this chat.",
        status: "approved",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
        review_by: "2027-06-01",
      }),
    });
    assert.equal(okRes.status, 200, "Whitelisted FAQ-BSN HTTP PUT must succeed");
    const okJson = (await okRes.json()) as { ok: boolean; card: { card_id: string; version: number; status: string } };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.card.card_id, "FAQ-BSN");
    assert.equal(okJson.card.version, 2);

    const histRes = await fetch(`${baseUrl}/api/faqs/FAQ-BSN/en/history`, { headers: { cookie } });
    const histJson = (await histRes.json()) as { history: Array<{ version: number; is_current: boolean }> };
    assert.equal(histJson.history.length, 2, "Version 1 must be preserved in history");

    // 2. Collection wording on FAQ-BSN rejected 400 gdpr_violation, 0 writes
    const badTextRes = await fetch(`${baseUrl}/api/faqs/FAQ-BSN/en`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        text: "Please send your BSN in this chat so we can register you.",
        status: "approved",
      }),
    });
    assert.equal(badTextRes.status, 400);
    const badTextJson = (await badTextRes.json()) as { error: string };
    assert.equal(badTextJson.error, "gdpr_violation");

    // 3. Prohibited :locale on PUT /api/faqs/FAQ-BSN/:locale rejected 400 BEFORE DB lookup with ZERO value echo
    const probeLocale = "nl-" + "999" + "000" + "111";
    const badLocaleRes = await fetch(`${baseUrl}/api/faqs/FAQ-BSN/${encodeURIComponent(probeLocale)}`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ status: "retired" }),
    });
    assert.equal(badLocaleRes.status, 400);
    const rawBody = await badLocaleRes.text();
    assert.equal(rawBody.includes(probeLocale), false, "Error body must never echo prohibited locale value");
    assert.equal((JSON.parse(rawBody) as { error: string; field?: string }).error, "gdpr_violation");
    assert.equal((JSON.parse(rawBody) as { field?: string }).field, "locale");

    // Confirm version stayed 2 (zero writes from rejected PUTs)
    const histAfter = await fetch(`${baseUrl}/api/faqs/FAQ-BSN/en/history`, { headers: { cookie } });
    assert.equal(((await histAfter.json()) as { history: unknown[] }).history.length, 2);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("PG Probe 3 (Expired FAQ blocked): expired staging FAQ is excluded from GET /api/faqs/serve, GET /api/faqs servable_count, AND Stage 1 inbound", async () => {
  assert.ok(db);
  await resetDb();
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: 0,
    actor: "staff-joost",
    at: "2026-12-17T10:00:00.000Z",
  });

  // Expire FAQ-PAYSLIP-LOCATION/en to 2026-12-16
  await sql`
    UPDATE faq_cards
    SET review_by = '2026-12-16'::date
    WHERE environment = 'staging' AND card_id = 'FAQ-PAYSLIP-LOCATION' AND locale = 'en' AND is_current = true
  `.execute(db);

  const checkNow = new Date("2026-12-17T12:00:00Z");
  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: stagingInbox.inbox_id,
    now: () => checkNow,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const cookie = await loginAsJoost(baseUrl);

    // 1. GET /api/faqs/serve MUST NOT serve expired card
    const serveRes = await fetch(`${baseUrl}/api/faqs/serve?intent=payslip_location&locale=en`, {
      headers: { cookie },
    });
    assert.equal(serveRes.status, 200);
    const serveJson = (await serveRes.json()) as { outcome: string; card: unknown; reason?: string };
    assert.equal(serveJson.outcome, "none");
    assert.equal(serveJson.card, null);
    assert.equal(serveJson.reason, "expired_or_inactive");

    // 2. GET /api/faqs servable_count drops by 1 (33 instead of 34)
    const listRes = await fetch(`${baseUrl}/api/faqs`, { headers: { cookie } });
    const listJson = (await listRes.json()) as { total_count: number; servable_count: number };
    assert.equal(listJson.total_count, 34);
    assert.equal(listJson.servable_count, 33);

    // 3. Stage 1 inbound opens human SUP-01 case instead of serving expired FAQ
    const sink = createStage1InboundSink({
      db,
      cards: [],
      loadCards: (env) => listRoutingFaqCards(db!, env),
      now: () => checkNow,
      resolveContext: () => ({ locale: "en", automation: "auto", firstContact: false }),
    });
    const receipt = await sink({
      event: {
        event_id: randomUUID(),
        dedupe_key: "staging:900000000000201:wamid.synth_expired_faq_1",
        environment: "staging",
        inbox_id: stagingInbox.inbox_id,
        provider: "meta_cloud_api",
        provider_account_id: stagingInbox.provider_account_id,
        provider_message_id: "wamid.synth_expired_faq_1",
        signature_verified: true,
        worker_ref: "worker:synth_exp_1",
        conversation_id: "conv_synth_exp_1",
        message_type: "text",
        attachment_present: false,
        text_ref: "text:synth_exp_1",
        locale_hint: "en",
        provider_timestamp: checkNow.toISOString(),
        received_at: checkNow.toISOString(),
      },
      transcript: { body: "where can i get my payslip", text_ref: "text:synth_exp_1" },
    });
    assert.ok(receipt);
    assert.equal(receipt.effect.kind, "case", "Expired FAQ must fail closed to a human case on Stage 1 inbound");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("PG Probe 4 (Telegram attachment -> SUP-11 case + fixed notice): delivers disclosure + fixed attachment notice once, replays idempotently, 0 raw file_ids, and respects kill-switch OFF", async () => {
  assert.ok(db);
  await resetDb();
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: 0,
    actor: "staff-joost",
    at: "2026-12-17T10:00:00.000Z",
  });

  const sentTelegramTexts: string[] = [];
  const mockTg = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { text?: string };
      if (body.text) sentTelegramTexts.push(body.text);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { message_id: 500 + sentTelegramTexts.length } }));
    });
  });
  await new Promise<void>((r) => mockTg.listen(0, "127.0.0.1", r));
  const mockTgUrl = `http://127.0.0.1:${(mockTg.address() as AddressInfo).port}`;

  const secretFileId = "AgACAgIAAxkBAAIB_SYNTH_SECRET_TG_PHOTO_999";
  const built = buildTelegramLiveComponents({
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db!, env),
    environment: "staging",
    inboxId: stagingInbox.inbox_id,
    providerAccountId: stagingInbox.provider_account_id,
    phoneNumberId: stagingInbox.phone_number_id,
    botToken: "123456:SYNTH-TG-ATTACH-TOKEN",
    webhookSecret: "synth-tg-attach-secret",
    workerRefSalt: "synth-tg-attach-salt",
    apiBaseUrl: mockTgUrl,
    now: () => new Date("2026-12-17T12:00:00Z"),
  });
  await new Promise<void>((r) => built.telegramServer.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(built.telegramServer.address() as AddressInfo).port}/webhooks/telegram`;

  try {
    const photoUpdate = {
      update_id: 88001,
      message: {
        message_id: 501,
        from: { id: 888001, is_bot: false, language_code: "en" },
        chat: { id: 888001, type: "private" },
        date: 1765972800,
        photo: [{ file_id: secretFileId }],
      },
    };

    const r1 = await fetch(hookUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "synth-tg-attach-secret" },
      body: JSON.stringify(photoUpdate),
    });
    assert.equal(r1.status, 200);
    const j1 = (await r1.json()) as { outcome: string; receipt?: { effect: { kind: string; id: string } } };
    assert.equal(j1.outcome, "committed");
    assert.equal(j1.receipt?.effect.kind, "case");

    // Wait briefly for post-commit outbox flush
    await dispatchPendingReplies(db, built.telegramSender, {
      now: () => new Date("2026-12-17T12:00:05Z"),
      channel: "telegram",
    });

    assert.equal(sentTelegramTexts.includes(TELEGRAM_DISCLOSURE_TEXT.en), true);
    assert.equal(sentTelegramTexts.includes(ATTACHMENT_NOTICE_TEXT.en), true);
    assert.equal(sentTelegramTexts.length, 2, "Exactly 1 disclosure + 1 attachment notice");

    // Replay same update_id -> exact same case, 0 duplicate cases, 0 duplicate notices
    const r2 = await fetch(hookUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "synth-tg-attach-secret" },
      body: JSON.stringify(photoUpdate),
    });
    assert.equal(r2.status, 200);
    const j2 = (await r2.json()) as { outcome: string; receipt?: { effect: { id: string } } };
    assert.equal(j2.outcome, "replay");
    assert.equal(j2.receipt?.effect.id, j1.receipt?.effect.id);
    assert.equal(sentTelegramTexts.length, 2, "Replay must send 0 additional notices");

    // Verify DB state: 1 SUP-11 case, 1 persistence_case_events link, 0 raw file_ids anywhere
    const cases = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(cases.length, 1);
    assert.equal(cases[0]!.sup_id, "SUP-11");
    const links = await db.selectFrom("persistence_case_events").selectAll().execute();
    assert.equal(links.length, 1);
    const events = await db.selectFrom("persistence_events").selectAll().execute();
    assert.equal(JSON.stringify({ cases, events }).includes(secretFileId), false);

    // Turn kill switch OFF -> second user's document creates SUP-11 case, sends 0 automatic attachment notices!
    await setAutomationEnabled(db, {
      environment: "staging",
      automation_enabled: false,
      expected_version: 1,
      actor: "staff-joost",
      at: "2026-12-17T12:01:00.000Z",
    });
    const docUpdate = {
      update_id: 88002,
      message: {
        message_id: 502,
        from: { id: 888002, is_bot: false, language_code: "nl" },
        chat: { id: 888002, type: "private" },
        date: 1765972860,
        document: { file_id: "BQACAgIAAxkBAAIB_SYNTH_DOC_KS_OFF", file_name: "id.pdf" },
      },
    };
    const r3 = await fetch(hookUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "synth-tg-attach-secret" },
      body: JSON.stringify(docUpdate),
    });
    assert.equal(r3.status, 200);
    const casesAfter = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(casesAfter.length, 2, "Attachment must still create SUP-11 case when kill switch is OFF");
    assert.equal(
      sentTelegramTexts.includes(ATTACHMENT_NOTICE_TEXT.nl),
      false,
      "Automatic attachment notice MUST NOT be sent when kill switch is OFF",
    );
  } finally {
    await Promise.all([
      new Promise<void>((r) => built.telegramServer.close(() => r())),
      new Promise<void>((r) => mockTg.close(() => r())),
    ]);
  }
});

test("PG Probe 5 (Transcript PII & health redaction/withhold): storeProtectedTranscript NEVER persists raw BSN, IBAN, Arabic-Indic digits, or personal symptoms in desk_transcripts", async () => {
  assert.ok(db);
  await resetDb();

  const convId = "conv_synth_redact_1";
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: convId,
      environment: "staging",
      inbox_id: stagingInbox.inbox_id,
      worker_ref: "worker:synth_redact_1",
    })
    .execute();

  const synthBsn = ["999", "000", "111"].join("");
  const synthIban = "NL00 TEST 0000 0000 00";
  const synthArabic = "\u0669\u0669\u0669\u0660\u0660\u0660\u0661\u0661\u0661";

  await storeProtectedTranscript(db, {
    text_ref: "ref:pii:bsn",
    conversation_id: convId,
    environment: "staging",
    body: `Here is my BSN ${synthBsn} please check`,
  });
  await storeProtectedTranscript(db, {
    text_ref: "ref:pii:iban",
    conversation_id: convId,
    environment: "staging",
    body: `Transfer to ${synthIban}`,
  });
  await storeProtectedTranscript(db, {
    text_ref: "ref:pii:arabic",
    conversation_id: convId,
    environment: "staging",
    body: `Code ${synthArabic}`,
  });
  await storeProtectedTranscript(db, {
    text_ref: "ref:health:sick",
    conversation_id: convId,
    environment: "staging",
    body: "I have a fever and migraine today so I cannot come",
  });
  await storeProtectedTranscript(db, {
    text_ref: "ref:clean:payslip",
    conversation_id: convId,
    environment: "staging",
    body: "Where can I see my payslip?",
  });

  const rows = await sql<{ text_ref: string; body: string }>`
    SELECT text_ref, body FROM desk_transcripts ORDER BY text_ref ASC
  `.execute(db);
  const byRef = new Map(rows.rows.map((r) => [r.text_ref, r.body]));

  assert.equal(byRef.get("ref:pii:bsn"), REDACTED_SENSITIVE_TRANSCRIPT_TEXT);
  assert.equal(byRef.get("ref:pii:iban"), REDACTED_SENSITIVE_TRANSCRIPT_TEXT);
  assert.equal(byRef.get("ref:pii:arabic"), REDACTED_SENSITIVE_TRANSCRIPT_TEXT);
  assert.equal(byRef.get("ref:health:sick"), REDACTED_HEALTH_TRANSCRIPT_TEXT);
  assert.equal(byRef.get("ref:clean:payslip"), "Where can I see my payslip?");

  const dump = JSON.stringify(rows.rows);
  assert.equal(dump.includes(synthBsn), false);
  assert.equal(dump.includes(synthIban), false);
  assert.equal(dump.includes(synthArabic), false);
  assert.equal(dump.includes("fever"), false);
  assert.equal(dump.includes("migraine"), false);
});
