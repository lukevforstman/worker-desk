// WO-1b real PostgreSQL integration gate:
// Runs directly against DATABASE_URL when set (e.g. GitHub Actions Postgres service container)
// OR launches a disposable postgres:18.7-alpine container via Testcontainers when DATABASE_URL is unset.
// Proves on real PostgreSQL:
//   1. Fail-closed kill switch: empty/missing persistence_controls row = automation OFF;
//      inbound routing respects it (FAQ/payroll/safety save cases with 0 automatic replies);
//      outbound dispatcher holds pending faq, acknowledgment, safety, and follow_up replies while OFF
//      while allowing manual human staff replies; re-enabling resumes automatic dispatch.
//   2. Telegram attachment gate: 1:1 photo/document commits SUP-11 human case, 0 FAQ replies,
//      0 raw file_id/caption in desk_transcripts, preserves worker notice dispatch when automation ON,
//      and suppresses worker notice while still saving the case when automation OFF.
//   3. WO-1a foundation on real PostgreSQL: transcript redaction (cold/doctor unchanged, sick redacted),
//      expired FAQ blocked on /api/faqs/serve, and FAQ-BSN educational save + bad BSN rejection.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql, type Kysely } from "kysely";
import type { MetaAdapterConfig } from "../adapter/meta/config.ts";
import { ensureTelegramRoutesTable } from "../adapter/telegram/telegram-store.ts";
import {
  getAutomationControl,
  isAutomationEnabled,
  setAutomationEnabled,
} from "../core/cases/controls.ts";
import { ensureFaqCardsTable, listRoutingFaqCards } from "../core/cases/faq-store.ts";
import {
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../core/persistence/database.ts";
import {
  ATTACHMENT_CASE_SUMMARY,
  ATTACHMENT_NOTICE_TEXT,
  FIXED_SICK_CASE_SUMMARY,
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
} from "../core/policy/policy-engine.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { collectAdminHealthSnapshot } from "../desk/admin-health.ts";
import { createDeskServer } from "../desk/desk-server.ts";
import { ensureDeskTables, storeProtectedTranscript } from "../desk/desk-store.ts";
import { buildTelegramLiveComponents } from "../vps-start.ts";
import { dispatchPendingReplies } from "./outbound-dispatch.ts";
import { createStage1MetaIngress } from "./stage1-pipeline.ts";

const PG_IMAGE = "postgres:18.7-alpine";
const FIXTURE_CARDS = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

const metaConfig: MetaAdapterConfig = {
  environment: "local",
  appSecret: "synth-wo1b-meta-secret",
  workerRefSalt: "synth-wo1b-meta-salt",
  wabaAllowlist: ["900000000000001"],
  inboxes: [{ phoneNumberId: "900000000000002", inboxId: "inbox-wo1b-local" }],
};

let container: StartedPostgreSqlContainer | undefined;
let db: Kysely<PersistenceDatabase>;

function signedMeta(payload: unknown): { rawBody: Buffer; signatureHeader: string } {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  const digest = createHmac("sha256", metaConfig.appSecret).update(rawBody).digest("hex");
  return { rawBody, signatureHeader: `sha256=${digest}` };
}

function makeMetaTextPayload(wamid: string, bsuid: string, body: string) {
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
              metadata: {
                display_phone_number: "31600000000",
                phone_number_id: "900000000000002",
              },
              contacts: [{ user_id: bsuid, profile: { name: "Synthetic Worker" } }],
              messages: [
                {
                  id: wamid,
                  from: "31600000099",
                  from_user_id: bsuid,
                  timestamp: "1766750400",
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

async function resetSchema(): Promise<void> {
  await sql`DROP SCHEMA public CASCADE`.execute(db);
  await sql`CREATE SCHEMA public`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await ensureDeskTables(db);
  await ensureFaqCardsTable(db);
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await ensureTelegramRoutesTable(db);
  await db
    .insertInto("persistence_inboxes")
    .values([
      {
        environment: "local",
        inbox_id: "inbox-wo1b-local",
        provider_account_id: "900000000000001",
        phone_number_id: "900000000000002",
      },
      {
        environment: "staging",
        inbox_id: "inbox-wo1b-staging",
        provider_account_id: "900000000000001",
        phone_number_id: "900000000000002",
      },
    ])
    .execute();
}

before(async () => {
  const externalUrl = process.env.DATABASE_URL?.trim();
  if (externalUrl) {
    db = openPersistenceDatabase({ connectionString: externalUrl });
  } else {
    container = await new PostgreSqlContainer(PG_IMAGE).start();
    db = openPersistenceDatabase({ connectionString: container.getConnectionUri() });
  }
});

after(async () => {
  if (db) await db.destroy();
  if (container) await container.stop();
});

test("WO-1b PG 1: missing control row fails closed OFF; inbound saves cases with 0 automatic replies; outbound holds faq/ack/safety/follow_up while allowing human reply", async () => {
  await resetSchema();
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");

  // 1. Empty persistence_controls -> automation OFF fail-closed
  const ctrl = await getAutomationControl(db, "local");
  assert.equal(ctrl.automation_enabled, false);
  assert.equal(ctrl.version, 0);
  assert.equal(await isAutomationEnabled(db, "local"), false);

  const health = await collectAdminHealthSnapshot({
    db,
    environment: "local",
    now: fixedNow,
  });
  assert.equal(health.bot.status, "paused");
  assert.equal(health.bot.automation_enabled, false);

  // 2. Inbound FAQ, payroll dispute, and urgent safety while kill switch row is missing
  const ingress = createStage1MetaIngress(metaConfig, {
    db,
    cards: FIXTURE_CARDS,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  const rFaq = await ingress(signedMeta(makeMetaTextPayload("wamid.WO1B-FAQ-1", "BSUID-WO1B-1", "Where can I get my payslip?")));
  const rPay = await ingress(signedMeta(makeMetaTextPayload("wamid.WO1B-PAY-1", "BSUID-WO1B-2", "My payslip is missing hours")));
  const rSafe = await ingress(signedMeta(makeMetaTextPayload("wamid.WO1B-SAFE-1", "BSUID-WO1B-3", "Someone is hurt in the warehouse")));
  assert.equal(rFaq.status, 200);
  assert.equal(rPay.status, 200);
  assert.equal(rSafe.status, 200);

  const cases = await db.selectFrom("persistence_cases").select(["sup_id", "queue", "severity"]).execute();
  assert.equal(cases.length, 3, "All 3 inbound messages must save cases while automation is OFF");
  assert.ok(cases.some((c) => c.sup_id === "SUP-01" && c.queue === "payroll"));
  assert.ok(cases.some((c) => c.sup_id === "SUP-02" && c.queue === "payroll"));
  assert.ok(cases.some((c) => c.sup_id === "SUP-12" && c.queue === "safety" && c.severity === "urgent"));

  const autoReplies = await db.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  assert.equal(autoReplies.length, 0, "Zero automatic FAQ/ack/safety replies created while automation is OFF");

  // 3. Seed already-pending faq, acknowledgment, safety, follow_up, and human replies ->
  //    while automation is OFF, ONLY human dispatches; faq/acknowledgment/safety/follow_up are ALL held!
  const convId = (await db.selectFrom("persistence_conversations").select(["conversation_id"]).executeTakeFirstOrThrow()).conversation_id;
  const workerRef = (await db.selectFrom("persistence_conversations").select(["worker_ref"]).where("conversation_id", "=", convId).executeTakeFirstOrThrow()).worker_ref;

  for (const replyKind of ["faq", "acknowledgment", "safety", "follow_up", "human"] as const) {
    const evId = randomUUID();
    const actId = randomUUID();
    const repId = randomUUID();
    const dedupeKey = `local:900000000000002:wamid.WO1B-SEED-${replyKind}`;
    await db
      .insertInto("persistence_events")
      .values({
        event_id: evId,
        dedupe_key: dedupeKey,
        environment: "local",
        inbox_id: "inbox-wo1b-local",
        worker_ref: workerRef,
        conversation_id: convId,
        envelope: JSON.stringify({ event_id: evId, dedupe_key: dedupeKey }),
      })
      .execute();
    await db
      .insertInto("persistence_decisions")
      .values({
        event_id: evId,
        action_id: actId,
        envelope: JSON.stringify({ action_id: actId, event_id: evId, text: `Synthetic ${replyKind} text` }),
      })
      .execute();
    await db
      .insertInto("persistence_effects")
      .values({
        event_id: evId,
        action_id: actId,
        kind: "reply",
        effect_id: repId,
        idempotency_key: `${dedupeKey}:${replyKind}`,
        envelope: JSON.stringify({
          reply_id: repId,
          idempotency_key: `${dedupeKey}:${replyKind}`,
          conversation_id: convId,
          kind: replyKind,
          actor: replyKind === "human" ? "staff-joost" : "system",
          state: "pending",
          provider_message_id: null,
          history: [{ state: "pending", source: "core", at: fixedNow().toISOString() }],
          created_at: fixedNow().toISOString(),
        }),
      })
      .execute();
  }

  const sentWhileOff: string[] = [];
  const offReport = await dispatchPendingReplies(
    db,
    async (req) => {
      sentWhileOff.push(req.kind);
      return { ok: true, provider_message_id: `wamid.WO1B-SENT-OFF-${sentWhileOff.length}` };
    },
    { now: fixedNow },
  );
  assert.deepEqual(sentWhileOff, ["human"], "While OFF, only human staff reply may send; faq/ack/safety/follow_up must be held");
  assert.equal(offReport.accepted, 1);

  // 4. Enable kill switch explicitly -> all 4 held automatic replies dispatch cleanly
  await setAutomationEnabled(db, {
    environment: "local",
    automation_enabled: true,
    expected_version: 0,
    actor: "staff-joost",
    at: fixedNow().toISOString(),
  });
  const sentWhileOn: string[] = [];
  const onReport = await dispatchPendingReplies(
    db,
    async (req) => {
      sentWhileOn.push(req.kind);
      return { ok: true, provider_message_id: `wamid.WO1B-SENT-ON-${sentWhileOn.length}` };
    },
    { now: fixedNow },
  );
  assert.deepEqual(sentWhileOn.sort(), ["acknowledgment", "faq", "follow_up", "safety"]);
  assert.equal(onReport.accepted, 4);
});

test("WO-1b PG 2: Telegram attachment creates SUP-11 human case + preserves worker notice when ON, suppresses notice when OFF", async () => {
  await resetSchema();
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");
  const sentTelegramTexts: string[] = [];
  let msgSeq = 500;

  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
    sentTelegramTexts.push(parsed.text ?? "");
    return new Response(
      JSON.stringify({ ok: true, result: { message_id: ++msgSeq } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const { telegramServer, telegramSender } = buildTelegramLiveComponents({
    db,
    cards: FIXTURE_CARDS,
    environment: "local",
    inboxId: "inbox-wo1b-local",
    providerAccountId: "900000000000001",
    phoneNumberId: "900000000000002",
    botToken: "123456:SYNTH-TG-TOKEN",
    webhookSecret: "synth-tg-secret",
    workerRefSalt: "synth-tg-salt",
    apiBaseUrl: "http://127.0.0.1:9",
    fetchImpl: mockFetch,
    now: fixedNow,
  });

  await new Promise<void>((resolve) => telegramServer.listen(0, "127.0.0.1", () => resolve()));
  const tgPort = (telegramServer.address() as AddressInfo).port;

  try {
    // A. Automation OFF (default missing row): photo attachment STILL creates SUP-11 human case, 0 attachment notice sent!
    const offRes = await fetch(`http://127.0.0.1:${tgPort}/webhooks/telegram`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": "synth-tg-secret",
      },
      body: JSON.stringify({
        update_id: 80001,
        message: {
          message_id: 1,
          from: { id: 88001, is_bot: false, language_code: "en" },
          chat: { id: 88001, type: "private" },
          date: 1766750400,
          photo: [{ file_id: "synth-secret-photo-id" }],
          caption: "Here is my payslip photo",
        },
      }),
    });
    assert.equal(offRes.status, 200);
    await dispatchPendingReplies(db, telegramSender, { now: fixedNow, channel: "telegram" });

    const casesOff = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(casesOff.length, 1);
    assert.equal(casesOff[0]!.sup_id, "SUP-11");
    assert.equal(sentTelegramTexts.includes(ATTACHMENT_NOTICE_TEXT.en), false, "Attachment notice must NOT send while automation is OFF");

    // B. Automation ON: document attachment creates SUP-11 human case + dispatches worker notice, 0 FAQ, 0 raw transcript
    await setAutomationEnabled(db, {
      environment: "local",
      automation_enabled: true,
      expected_version: 0,
      actor: "staff-joost",
      at: fixedNow().toISOString(),
    });
    const onRes = await fetch(`http://127.0.0.1:${tgPort}/webhooks/telegram`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": "synth-tg-secret",
      },
      body: JSON.stringify({
        update_id: 80002,
        message: {
          message_id: 2,
          from: { id: 88002, is_bot: false, language_code: "en" },
          chat: { id: 88002, type: "private" },
          date: 1766750401,
          document: { file_id: "synth-secret-doc-id", file_name: "id.pdf" },
        },
      }),
    });
    assert.equal(onRes.status, 200);
    await dispatchPendingReplies(db, telegramSender, { now: fixedNow, channel: "telegram" });

    const casesAll = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.equal(casesAll.length, 2);
    const decisions = await db.selectFrom("persistence_decisions").select(["envelope"]).execute();
    assert.ok(decisions.some((d) => JSON.stringify(d.envelope).includes(ATTACHMENT_CASE_SUMMARY)));
    assert.equal(decisions.some((d) => JSON.stringify(d.envelope).includes("answer_faq")), false);
    assert.equal(
      sentTelegramTexts.some((t) => t.includes(ATTACHMENT_NOTICE_TEXT.en)),
      true,
      "Worker attachment notice must dispatch when automation is ON",
    );

    const transcripts = await sql<{ body: string }>`SELECT body FROM desk_transcripts`.execute(db);
    assert.equal(transcripts.rows.length, 0, "Attachment file_id/caption must not be stored in desk_transcripts");
  } finally {
    await new Promise<void>((resolve) => telegramServer.close(() => resolve()));
  }
});

test("WO-1b PG 3: WO-1a foundation proven on real PostgreSQL (transcript redaction, SUP-08 sick, expired FAQ blocked, FAQ-BSN HTTP save)", async () => {
  await resetSchema();
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");

  // Seed parent persistence_conversations row required by desk_transcripts FK.
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: "conv_wo1b_tr",
      environment: "local",
      inbox_id: "inbox-wo1b-local",
      worker_ref: "worker:wo1b_tr",
    })
    .execute();

  // 1. Transcript redaction in desk_transcripts
  const samples: Array<{ ref: string; raw: string; expected: string }> = [
    { ref: "tr-cold-1", raw: "the heating is broken and our house is cold", expected: "the heating is broken and our house is cold" },
    { ref: "tr-cold-2", raw: "the shower water is cold", expected: "the shower water is cold" },
    { ref: "tr-doc-1", raw: "I need the address of the doctor", expected: "I need the address of the doctor" },
    { ref: "tr-sick-1", raw: "I am sick and cannot come tomorrow", expected: REDACTED_HEALTH_TRANSCRIPT_TEXT },
    { ref: "tr-sick-2", raw: "I woke up ill and won't make my shift", expected: REDACTED_HEALTH_TRANSCRIPT_TEXT },
    { ref: "tr-bsn-1", raw: "My number is 123456789", expected: REDACTED_SENSITIVE_TRANSCRIPT_TEXT },
  ];
  for (const s of samples) {
    await storeProtectedTranscript(db, {
      text_ref: s.ref,
      conversation_id: "conv_wo1b_tr",
      environment: "local",
      body: s.raw,
      created_at: fixedNow().toISOString(),
    });
  }
  const stored = await sql<{ text_ref: string; body: string }>`
    SELECT text_ref, body FROM desk_transcripts ORDER BY text_ref
  `.execute(db);
  const byRef = new Map(stored.rows.map((r) => [r.text_ref, r.body]));
  for (const s of samples) {
    assert.equal(byRef.get(s.ref), s.expected, s.ref);
  }

  // 2. Inbound personal sick report routes to SUP-08 restricted_welfare with fixed zero-diagnosis summary
  const ingress = createStage1MetaIngress(metaConfig, {
    db,
    cards: FIXTURE_CARDS,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  const sickRes = await ingress(signedMeta(makeMetaTextPayload("wamid.WO1B-SICK-1", "BSUID-WO1B-SICK", "I woke up ill and won't make my shift")));
  assert.equal(sickRes.status, 200);
  const sickCase = await db.selectFrom("persistence_cases").selectAll().where("sup_id", "=", "SUP-08").executeTakeFirst();
  assert.ok(sickCase);
  assert.equal(sickCase.queue, "restricted_welfare");
  const sickDecision = await db.selectFrom("persistence_decisions").select(["envelope"]).executeTakeFirstOrThrow();
  assert.ok(JSON.stringify(sickDecision.envelope).includes(FIXED_SICK_CASE_SUMMARY));

  // 3. Staging Desk HTTP: expired FAQ blocked on /api/faqs/serve AND FAQ-BSN educational save works while bad BSN returns 400
  const deskServer = createDeskServer({
    db,
    environment: "staging",
    inboxId: "inbox-wo1b-staging",
    now: fixedNow,
    env: { DESK_STAFF_PASSWORD_JOOST: "synth-wo1b-joost-pass" },
  });
  await new Promise<void>((resolve) => deskServer.listen(0, "127.0.0.1", () => resolve()));
  const port = (deskServer.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "synth-wo1b-joost-pass" }),
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;

    // Verify 34 staging cards seeded
    const stagingCards = await listRoutingFaqCards(db, "staging");
    assert.equal(stagingCards.length, 34);

    // Expire FAQ-PAY-DAY en -> /api/faqs/serve MUST return outcome: "none", reason: "expired_or_inactive"
    await sql`
      UPDATE faq_cards
      SET review_by = '2026-12-20'::date
      WHERE environment = 'staging' AND card_id = 'FAQ-PAY-DAY' AND locale = 'en' AND is_current = true
    `.execute(db);
    const expiredServe = await fetch(`${baseUrl}/api/faqs/serve?intent=pay_day&locale=en`, {
      headers: { cookie },
    });
    assert.equal(expiredServe.status, 200);
    const expiredJson = (await expiredServe.json()) as { outcome: string; reason?: string };
    assert.equal(expiredJson.outcome, "none");
    assert.equal(expiredJson.reason, "expired_or_inactive");

    // Seeded FAQ-BSN educational save succeeds via HTTP PUT; bad BSN collection text returns 400
    const bsnCard = stagingCards.find((c) => c.card_id === "FAQ-BSN" && c.locale === "en")!;
    const okPut = await fetch(`${baseUrl}/api/faqs/FAQ-BSN/en`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        text: bsnCard.text,
        status: "approved",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
        review_by: "2027-03-08",
        fallback_queue: "operations",
        aliases: bsnCard.aliases,
      }),
    });
    assert.equal(okPut.status, 200);

    const badPut = await fetch(`${baseUrl}/api/faqs/FAQ-BSN/en`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        text: "Please send your BSN in this chat.",
        status: "approved",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
        review_by: "2027-03-08",
        fallback_queue: "operations",
      }),
    });
    assert.equal(badPut.status, 400);
  } finally {
    await new Promise<void>((resolve) => deskServer.close(() => resolve()));
  }
});
