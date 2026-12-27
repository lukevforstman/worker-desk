// Spec Kit 001-worker-intake-conversation — Real Disposable PostgreSQL Integration Tests.
// Proves on real PostgreSQL (CLASSIFIER_MODE=off):
//   1. Migration 0010 reversibility (up -> up idempotent -> down -> up) + reply.schema.json contract validation.
//   2. Default OFF (INTAKE_CONVERSATION_ENABLED=false) preserves WO-3 behavior byte-for-byte.
//   3. All 10 worker journeys with intakeEnabled=true:
//      FAQ (0 cases), Pay (2 Qs + handoff + I1 replay + post-completion no-loop), Housing (cold house non-sick, 2 Qs),
//      Transport (2 Qs), Unknown EN (1 Q), Sick (0 Qs redacted), Accident (0 Qs immediate Call 112),
//      Non-English (0 Qs English-only notice), Attachment (0 Qs attachment notice), Human takeover.
//   4. Stop words ("skip"), mid-intake accident/PII preemption, GDPR redaction in case_intake_answers, double-text merge.
//   5. Human takeover (I4/ID-6) suppresses pending follow_up AND stops active intake; kill switch OFF holds follow_up.
//   6. Silent 15-minute timeout via existing 30s dispatch-timer (zero timeout nag reply).
//   7. Staff Desk I7 RBAC (payroll intake summary blocked for elvijs, visible to joost) + Admin Health intake counts (zero PII).
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql, type Kysely } from "kysely";
import type { MetaAdapterConfig } from "../adapter/meta/config.ts";
import type { ClassifierLogEvent } from "../core/ai/classifier-runtime.ts";
import type { ModelClassification, ModelProvider } from "../core/ai/model-provider.ts";
import { getAutomationControl, setAutomationEnabled } from "../core/cases/controls.ts";
import { listRoutingFaqCards } from "../core/cases/faq-store.ts";
import { claimCaseWithTakeover } from "../core/cases/takeover.ts";
import {
  APPROVED_CLARIFYING_CARDS,
  APPROVED_INTAKE_CARDS,
  INTAKE_SKIP_HANDOFF_TEXT,
  INTAKE_TIMEOUT_MS,
} from "../core/intake/intake-cards.ts";
import {
  getCaseIntakeSummary,
  recordIntakeAnswerAndAdvanceInTx,
} from "../core/intake/intake-store.ts";
import {
  migrateCaseIntakeSessions,
  migrateClarifyingIntakeAndCleanCards,
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  migrateLlmUnderstandingTraces,
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../core/persistence/database.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  NEW_CASE_NOTICE_TEXT,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../core/policy/policy-engine.ts";
import { createDeskServer } from "../desk/desk-server.ts";
import { ensureDeskTables, storeProtectedTranscript } from "../desk/desk-store.ts";
import { createDispatchTimer } from "./dispatch-timer.ts";
import { dispatchPendingReplies, type OutboundSendRequest } from "./outbound-dispatch.ts";
import { createStage1MetaIngress } from "./stage1-pipeline.ts";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateReplyContract = ajv.compile(
  JSON.parse(readFileSync(new URL("../../contracts/reply.schema.json", import.meta.url), "utf8")) as Record<string, unknown>,
);

const BSUIDS = [
  "BSUID-INTK-OFF",
  "BSUID-INTK-FAQ",
  "BSUID-INTK-PAY",
  "BSUID-INTK-HSG",
  "BSUID-INTK-TRN",
  "BSUID-INTK-UNK",
  "BSUID-INTK-SCK",
  "BSUID-INTK-ACC",
  "BSUID-INTK-NL",
  "BSUID-INTK-ATT",
  "BSUID-INTK-SKIP",
  "BSUID-INTK-PREEMPT",
  "BSUID-INTK-PII",
  "BSUID-INTK-DBL",
  "BSUID-INTK-CLAIM",
  "BSUID-INTK-KS",
  "BSUID-INTK-TOUT",
  "BSUID-INTK-CLRFY-FAQ",
  "BSUID-INTK-CLRFY-ESC",
  "BSUID-INTK-CLRFY-OFF",
  "BSUID-INTK-T1-ACC",
  "BSUID-INTK-T1-SCK",
  "BSUID-INTK-T1-HUM",
  "BSUID-INTK-T1-ATT",
  "BSUID-INTK-T1-NONEN",
  "BSUID-INTK-T1-COMP",
  "BSUID-INTK-T1-PERS",
  "BSUID-INTK-T1-RISK",
  "BSUID-INTK-T2-COMP",
  "BSUID-INTK-T2-ACC",
  "BSUID-INTK-T2-SCK",
  "BSUID-INTK-T2-HUM",
  "BSUID-INTK-T2-KS",
  "BSUID-INTK-T2-GEN1",
  "BSUID-INTK-T2-TOP2",
];

const metaConfig: MetaAdapterConfig = {
  environment: "staging",
  appSecret: "intake-synth-app-secret",
  workerRefSalt: "intake-synth-salt",
  wabaAllowlist: ["900000000000001"],
  inboxes: [{ phoneNumberId: "900000000000002", inboxId: "inbox-intake-staging" }],
  stagingBsuidAllowlist: BSUIDS,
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

function makeImagePayload(wamid: string, bsuid: string, caption = "Here is a photo") {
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
                  type: "image",
                  image: { id: "media-synth-1", mime_type: "image/jpeg", caption },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function loginCookie(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${username}`);
  const cookie = res.headers.get("set-cookie");
  assert.ok(cookie, "Missing set-cookie header");
  return cookie.split(";")[0]!;
}

let container: StartedPostgreSqlContainer;
let db: Kysely<PersistenceDatabase>;
let currentNow = new Date("2026-12-26T12:00:00.000Z");

before(async () => {
  container = await new PostgreSqlContainer("postgres:18.7-alpine").start();
  db = openPersistenceDatabase({ connectionString: container.getConnectionUri() });
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await ensureDeskTables(db);
  await migrateFaqCards(db, "up");
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateFaqCardsV2(db, "up");
  await migrateCaseIntakeSessions(db, "up");

  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: "inbox-intake-staging",
      provider_account_id: "900000000000001",
      phone_number_id: "900000000000002",
    })
    .execute();

  const ctrl = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: ctrl.version,
    actor: "staff-joost",
    at: currentNow.toISOString(),
  });
});

after(async () => {
  await db?.destroy();
  await container?.stop();
});

async function makeIngress(intakeEnabled: boolean) {
  const cards = await listRoutingFaqCards(db, "staging");
  return createStage1MetaIngress(metaConfig, {
    db,
    cards,
    intakeEnabled,
    now: () => currentNow,
    resolveContext: () => ({ locale: "en", automation: "auto", firstContact: false }),
    onBeforeCommit: async (trx, { event, input }) => {
      if (event.text_ref && input.transcript) {
        await storeProtectedTranscript(trx as unknown as Kysely<PersistenceDatabase>, {
          text_ref: event.text_ref,
          conversation_id: event.conversation_id,
          environment: event.environment,
          body: input.transcript.body,
        });
      }
    },
  });
}

async function dispatchAll(sent: OutboundSendRequest[]) {
  return dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: `wamid.OUT_${randomUUID().replace(/-/g, "")}` };
    },
    { now: () => currentNow, recoverInterrupted: false },
  );
}

test("1. Migration 0010 is idempotent (up -> up -> down -> up) on real PostgreSQL", async () => {
  await migrateCaseIntakeSessions(db, "up");
  await migrateCaseIntakeSessions(db, "down");
  const dropped = await sql<{ s: boolean; a: boolean }>`
    SELECT
      to_regclass('public.case_intake_sessions') IS NOT NULL AS s,
      to_regclass('public.case_intake_answers') IS NOT NULL AS a
  `.execute(db);
  assert.equal(dropped.rows[0]?.s, false);
  assert.equal(dropped.rows[0]?.a, false);

  await migrateCaseIntakeSessions(db, "up");
  const restored = await sql<{ s: boolean; a: boolean }>`
    SELECT
      to_regclass('public.case_intake_sessions') IS NOT NULL AS s,
      to_regclass('public.case_intake_answers') IS NOT NULL AS a
  `.execute(db);
  assert.equal(restored.rows[0]?.s, true);
  assert.equal(restored.rows[0]?.a, true);
});

test("2. Feature flag default OFF (intakeEnabled=false) preserves WO-3 behavior and creates 0 intake sessions", async () => {
  const ingressOff = await makeIngress(false);
  const res = await ingressOff(signedMeta(makeTextPayload("wamid.OFF1", "BSUID-INTK-OFF", "My pay is wrong this week")));
  assert.equal(res.status, 200);

  const sent: OutboundSendRequest[] = [];
  await dispatchAll(sent);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.kind, "acknowledgment");
  assert.equal(sent[0]!.text, SYNTHETIC_PAYROLL_ACK_TEXT);

  const sessions = await db.selectFrom("case_intake_sessions").selectAll().execute();
  assert.equal(sessions.length, 0);
});

test("3. All 10 journeys with intakeEnabled=true (FAQ, Pay 2Q+replay+no-loop, Housing cold, Transport, Unknown 1Q, Sick 0Q, Accident 112, Non-EN, Attachment)", async () => {
  const ingress = await makeIngress(true);
  const sent: OutboundSendRequest[] = [];

  // Journey 1: Normal FAQ -> approved card verbatim, 0 cases, 0 intake sessions
  const rFaq = await ingress(signedMeta(makeTextPayload("wamid.J1_1", "BSUID-INTK-FAQ", "when do we get paid")));
  assert.equal(rFaq.status, 200);
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.kind, "faq");

  // Journey 3: Pay complaint (SUP-02) -> Turn 1 Ack+Q1 -> Turn 2 Q2 -> Replay Turn 2 (I1) -> Turn 3 Handoff -> Turn 4 no loop
  const payCard = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-PAY-V1")!;
  const rPay1 = await ingress(signedMeta(makeTextPayload("wamid.J3_1", "BSUID-INTK-PAY", "My pay is wrong this week")));
  assert.equal(rPay1.status, 200);
  await dispatchAll(sent);
  const payReply1 = sent.at(-1)!;
  assert.equal(payReply1.kind, "acknowledgment");
  assert.equal(payReply1.text, payCard.questions[0]!.prompt);

  currentNow = new Date(currentNow.getTime() + 60_000);
  const rPay2 = await ingress(signedMeta(makeTextPayload("wamid.J3_2", "BSUID-INTK-PAY", "Week 51")));
  assert.equal(rPay2.status, 200);
  await dispatchAll(sent);
  const payReply2 = sent.at(-1)!;
  assert.equal(payReply2.kind, "follow_up");
  assert.equal(payReply2.text, payCard.questions[1]!.prompt);

  // I1 Replay of Turn 2 must produce ZERO new replies and ZERO double advance
  const sentBeforeReplay = sent.length;
  const rPay2Replay = await ingress(signedMeta(makeTextPayload("wamid.J3_2", "BSUID-INTK-PAY", "Week 51")));
  assert.equal(rPay2Replay.status, 200);
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeReplay, "I1 replay must send 0 duplicate follow_up replies");

  currentNow = new Date(currentNow.getTime() + 60_000);
  const rPay3 = await ingress(signedMeta(makeTextPayload("wamid.J3_3", "BSUID-INTK-PAY", "6 hours are missing")));
  assert.equal(rPay3.status, 200);
  await dispatchAll(sent);
  const payReply3 = sent.at(-1)!;
  assert.equal(payReply3.kind, "follow_up");
  assert.equal(payReply3.text, payCard.handoff_text);

  // Turn 4 after completion on same still-open case -> appends without re-starting intake or looping!
  currentNow = new Date(currentNow.getTime() + 60_000);
  const sentBeforeTurn4 = sent.length;
  const rPay4 = await ingress(signedMeta(makeTextPayload("wamid.J3_4", "BSUID-INTK-PAY", "My pay is wrong again")));
  assert.equal(rPay4.status, 200);
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeTurn4, "Post-completion follow-on message must not re-loop intake");

  // Validate every reply envelope in DB conforms strictly to frozen contracts/reply.schema.json
  const allReplyRows = await db
    .selectFrom("persistence_effects")
    .select(["envelope"])
    .where("kind", "=", "reply")
    .execute();
  for (const row of allReplyRows) {
    assert.equal(
      validateReplyContract(row.envelope),
      true,
      `Reply envelope failed contracts/reply.schema.json: ${JSON.stringify(validateReplyContract.errors)}`,
    );
  }

  // Journey 4: Housing (cold house is NEVER sick!) -> SUP-05, 2 questions + handoff
  const hsgCard = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-HOUSING-V1")!;
  await ingress(signedMeta(makeTextPayload("wamid.J4_1", "BSUID-INTK-HSG", "the heating is broken and our house is cold")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, hsgCard.questions[0]!.prompt);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.J4_2", "BSUID-INTK-HSG", "Heating in bedroom")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, hsgCard.questions[1]!.prompt);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.J4_3", "BSUID-INTK-HSG", "Urgent tonight please")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, hsgCard.handoff_text);

  // Journey 5: Transport -> SUP-04, 2 questions + handoff
  const trnCard = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-TRANSPORT-V1")!;
  await ingress(signedMeta(makeTextPayload("wamid.J5_1", "BSUID-INTK-TRN", "pickup hasn't arrived")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, trnCard.questions[0]!.prompt);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.J5_2", "BSUID-INTK-TRN", "06:00 early shift")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, trnCard.questions[1]!.prompt);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.J5_3", "BSUID-INTK-TRN", "Still waiting at pickup")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, trnCard.handoff_text);

  // Journey 2: Unknown EN -> SUP-11, 1 question (ID-4) + handoff
  const genCard = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-GENERAL-V1")!;
  await ingress(signedMeta(makeTextPayload("wamid.J2_1", "BSUID-INTK-UNK", "I have a question about my onboarding")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, genCard.questions[0]!.prompt);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.J2_2", "BSUID-INTK-UNK", "It is about my schedule next week")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, genCard.handoff_text);

  // Journey 6: Sick (SUP-08, ID-2) -> 0 intake questions, SICK_CASE_NOTICE_TEXT
  await ingress(signedMeta(makeTextPayload("wamid.J6_1", "BSUID-INTK-SCK", "I am sick and cannot come tomorrow")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, SICK_CASE_NOTICE_TEXT);

  // Journey 7: Accident (SUP-12) -> 0 intake questions, immediate Call 112 safety reply
  await ingress(signedMeta(makeTextPayload("wamid.J7_1", "BSUID-INTK-ACC", "I fell off a ladder and am bleeding")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.kind, "safety");
  assert.equal(sent.at(-1)?.text, SAFETY_112_NOTICE_TEXT);

  // Journey 8: Non-English (D3, ID-5) -> 0 intake questions, exact ENGLISH_ONLY_NOTICE_TEXT
  await ingress(signedMeta(makeTextPayload("wamid.J8_1", "BSUID-INTK-NL", "Wanneer krijg ik mijn salaris?")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, ENGLISH_ONLY_NOTICE_TEXT);

  // Journey 9: Attachment -> 0 intake questions, exact ATTACHMENT_NOTICE_TEXT
  await ingress(signedMeta(makeImagePayload("wamid.J9_1", "BSUID-INTK-ATT", "see photo")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, ATTACHMENT_NOTICE_TEXT.en);
});

test("4. Stop words (skip), mid-intake accident/PII preemption, GDPR answer redaction, and double-text merge", async () => {
  const ingress = await makeIngress(true);
  const sent: OutboundSendRequest[] = [];

  // 4a. Skip stops active intake immediately with calm handoff
  await ingress(signedMeta(makeTextPayload("wamid.SK_1", "BSUID-INTK-SKIP", "My pay is wrong")));
  await dispatchAll(sent);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.SK_2", "BSUID-INTK-SKIP", "skip")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, INTAKE_SKIP_HANDOFF_TEXT);

  // 4b. Mid-intake accident preempts active pay intake immediately -> Call 112
  await ingress(signedMeta(makeTextPayload("wamid.PR_1", "BSUID-INTK-PREEMPT", "My pay is wrong")));
  await dispatchAll(sent);
  currentNow = new Date(currentNow.getTime() + 30_000);
  await ingress(signedMeta(makeTextPayload("wamid.PR_2", "BSUID-INTK-PREEMPT", "Help I fell and am bleeding at work")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.kind, "safety");
  assert.equal(sent.at(-1)?.text, SAFETY_112_NOTICE_TEXT);

  // 4c. Mid-intake PII (BSN) preempts + store redaction check guarantees 0 raw 9-digit numbers in case_intake_answers
  await ingress(signedMeta(makeTextPayload("wamid.PI_1", "BSUID-INTK-PII", "My pay is wrong")));
  const piiSession = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("status", "=", "active")
    .orderBy("created_at", "desc")
    .executeTakeFirstOrThrow();
  await dispatchAll(sent);
  currentNow = new Date(currentNow.getTime() + 30_000);
  await ingress(signedMeta(makeTextPayload("wamid.PI_2", "BSUID-INTK-PII", "Week 51 my BSN is 123456789")));
  await dispatchAll(sent);
  const piiSessionAfter = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("session_id", "=", piiSession.session_id)
    .executeTakeFirstOrThrow();
  assert.equal(piiSessionAfter.status, "preempted_by_policy");

  // Direct defense-in-depth store test: even if raw BSN reaches store, it is stored redacted
  await db.transaction().execute(async (trx) => {
    await recordIntakeAnswerAndAdvanceInTx(trx, {
      sessionId: piiSession.session_id,
      answeredStep: 1,
      questionKey: "pay_period",
      rawAnswerText: "Week 51 123456789",
      sourceEventId: randomUUID(),
      nextStatus: "completed",
      at: currentNow.toISOString(),
    });
  });
  const storedPiiAns = await db
    .selectFrom("case_intake_answers")
    .selectAll()
    .where("session_id", "=", piiSession.session_id)
    .executeTakeFirstOrThrow();
  assert.equal(storedPiiAns.redacted, true);
  assert.equal(storedPiiAns.answer_redacted, REDACTED_SENSITIVE_TRANSCRIPT_TEXT);
  assert.ok(!storedPiiAns.answer_redacted.includes("123456789"));

  // 4d. Rapid double-texting within 15s while Q1 is still pending -> merges without re-sending Q1
  await ingress(signedMeta(makeTextPayload("wamid.DB_1", "BSUID-INTK-DBL", "My pay is wrong")));
  currentNow = new Date(currentNow.getTime() + 4_000);
  await ingress(signedMeta(makeTextPayload("wamid.DB_2", "BSUID-INTK-DBL", "Also holiday pay looks low")));
  const sentBeforeDbl = sent.length;
  await dispatchAll(sent);
  assert.equal(sent.length - sentBeforeDbl, 1, "Double-text while Q1 pending must send only 1 reply (Q1), not 2");
});

test("5. Journey 10: Human takeover (I4/ID-6) suppresses pending follow_up & stops intake; kill switch OFF holds follow_up", async () => {
  const ingress = await makeIngress(true);
  const sent: OutboundSendRequest[] = [];

  // Turn 1 opens pay case + dispatches Q1
  await ingress(signedMeta(makeTextPayload("wamid.CL_1", "BSUID-INTK-CLAIM", "My pay is wrong")));
  await dispatchAll(sent);

  // Turn 2 queues Q2 as pending follow_up (NOT dispatched yet!)
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.CL_2", "BSUID-INTK-CLAIM", "Week 51")));

  const activeSession = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("status", "=", "active")
    .orderBy("created_at", "desc")
    .executeTakeFirstOrThrow();

  // Staff claims the case BEFORE dispatch -> MUST suppress pending follow_up AND stop active intake!
  const claimed = await claimCaseWithTakeover(db, {
    case_id: activeSession.case_id,
    expected_version: 0,
    scope: {
      environment: "staging",
      inbox_id: "inbox-intake-staging",
      actor: "staff-joost",
      allowedQueues: ["intake", "operations", "payroll", "safety"],
    },
    at: new Date(currentNow.getTime() + 5_000).toISOString(),
  });
  assert.equal(claimed.automation_state, "human");
  assert.equal(claimed.suppressed_reply_ids.length, 1, "Pending follow_up must be suppressed on claim (I4/ID-6)");

  const sessionAfterClaim = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("session_id", "=", activeSession.session_id)
    .executeTakeFirstOrThrow();
  assert.equal(sessionAfterClaim.status, "stopped_by_takeover");

  const sentBeforeDispatch = sent.length;
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeDispatch, "Suppressed follow_up must NEVER send");

  // Kill switch OFF holds pending follow_up
  await ingress(signedMeta(makeTextPayload("wamid.KS_1", "BSUID-INTK-KS", "My pay is wrong")));
  await dispatchAll(sent);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.KS_2", "BSUID-INTK-KS", "Week 50")));

  const ctrlOn = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: false,
    expected_version: ctrlOn.version,
    actor: "staff-joost",
    at: new Date(currentNow.getTime() + 1000).toISOString(),
  });
  const sentWhileOffBefore = sent.length;
  await dispatchAll(sent);
  assert.equal(sent.length, sentWhileOffBefore, "Kill switch OFF must hold pending follow_up");

  // Re-enable kill switch -> held follow_up sends once
  const ctrlOff = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: ctrlOff.version,
    actor: "staff-joost",
    at: new Date(currentNow.getTime() + 2000).toISOString(),
  });
  await dispatchAll(sent);
  assert.equal(sent.length, sentWhileOffBefore + 1, "Re-enabling kill switch sends held follow_up once");
});

test("6. Silent 15-minute timeout via existing 30s dispatch-timer (ID-3): transitions to timed_out with ZERO nag reply", async () => {
  const ingress = await makeIngress(true);
  const sent: OutboundSendRequest[] = [];

  await ingress(signedMeta(makeTextPayload("wamid.TO_1", "BSUID-INTK-TOUT", "My pay is wrong")));
  await dispatchAll(sent);

  const activeSession = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("status", "=", "active")
    .orderBy("created_at", "desc")
    .executeTakeFirstOrThrow();

  // Advance clock by 15 minutes and trigger 1 tick of the 30s dispatch timer
  currentNow = new Date(currentNow.getTime() + INTAKE_TIMEOUT_MS + 1000);
  const timerSent: OutboundSendRequest[] = [];
  const timer = createDispatchTimer({
    intervalMs: 30_000,
    db,
    now: () => currentNow,
    channels: [
      {
        channel: "all",
        sender: async (req) => {
          timerSent.push(req);
          return { ok: true, provider_message_id: `wamid.TMR_${randomUUID().replace(/-/g, "")}` };
        },
      },
    ],
  });
  await timer.runOnce();
  await timer.stop();

  assert.equal(timerSent.length, 0, "Silent timeout must send ZERO nag messages (ID-3)");
  const afterTimeout = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("session_id", "=", activeSession.session_id)
    .executeTakeFirstOrThrow();
  assert.equal(afterTimeout.status, "timed_out");

  // Case stays open on Staff Desk
  const kase = await db
    .selectFrom("persistence_cases")
    .select(["state"])
    .where("case_id", "=", activeSession.case_id)
    .executeTakeFirstOrThrow();
  assert.equal(kase.state, "open");
});

test("7. Staff Desk I7 RBAC for intake_summary & Admin Health read-only intake counts (zero PII)", async () => {
  const completedPaySession = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("topic", "=", "pay")
    .where("status", "=", "completed")
    .executeTakeFirstOrThrow();

  const summaryDirect = await getCaseIntakeSummary(db, completedPaySession.case_id);
  assert.ok(summaryDirect);
  assert.equal(summaryDirect.status, "completed");
  assert.equal(summaryDirect.answered_count, 2);
  assert.equal(summaryDirect.answers[0]!.answer, "Week 51");
  assert.equal(summaryDirect.answers[1]!.answer, "6 hours are missing");

  const deskServer = createDeskServer({
    db,
    environment: "staging",
    inboxId: "inbox-intake-staging",
    now: () => currentNow,
    env: {
      DESK_ADMIN_USERNAME: "synthadmin",
      DESK_ADMIN_PASSWORD: "synthadmin-pass",
      DESK_STAFF_PASSWORD_JOOST: "synth-intake-joost-pass",
      DESK_STAFF_PASSWORD_ELVIJS: "synth-intake-elvijs-pass",
      INTAKE_CONVERSATION_ENABLED: "false",
      CLASSIFIER_MODE: "off",
    },
    adminHealthProbes: {
      probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "stub" }),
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

  await new Promise<void>((resolve) => deskServer.listen(0, "127.0.0.1", resolve));
  try {
    const addr = deskServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // I7 RBAC: elvijs does NOT have payroll queue -> 403 on payroll case & zero leak in /api/cases
    const elvijsCookie = await loginCookie(baseUrl, "elvijs", "synth-intake-elvijs-pass");
    const forbiddenRes = await fetch(`${baseUrl}/api/cases/${completedPaySession.case_id}`, {
      headers: { cookie: elvijsCookie },
    });
    assert.equal(forbiddenRes.status, 403, "Unauthorized staff must get 403 on restricted payroll intake summary");
    const elvijsListRes = await fetch(`${baseUrl}/api/cases`, { headers: { cookie: elvijsCookie } });
    const elvijsListText = await elvijsListRes.text();
    assert.ok(!elvijsListText.includes("6 hours are missing"), "Payroll intake answer must never leak to elvijs");

    // Authorized staff (joost) gets 200 with structured intake_summary + board intake_badge
    const joostCookie = await loginCookie(baseUrl, "joost", "synth-intake-joost-pass");
    const detailRes = await fetch(`${baseUrl}/api/cases/${completedPaySession.case_id}`, {
      headers: { cookie: joostCookie },
    });
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as {
      intake_summary: { status: string; answered_count: number; answers: Array<{ answer: string }> } | null;
    };
    assert.equal(detailJson.intake_summary?.status, "completed");
    assert.equal(detailJson.intake_summary?.answered_count, 2);
    assert.equal(detailJson.intake_summary?.answers[0]?.answer, "Week 51");

    // Admin health returns read-only intake counts with ZERO worker text/PII
    const adminCookie = await loginCookie(baseUrl, "synthadmin", "synthadmin-pass");
    const healthRes = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: adminCookie } });
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.ok(!healthText.includes("Week 51"), "Admin health must never expose worker intake answer text");
    assert.ok(!healthText.includes("6 hours are missing"), "Admin health must never expose worker intake answer text");
    const health = JSON.parse(healthText) as {
      classifier: { mode: string };
      intake: {
        enabled: boolean;
        table_present: boolean;
        completed_total: number;
        timed_out_total: number;
        stopped_by_takeover_total: number;
        stopped_by_worker_total: number;
        preempted_total: number;
      };
    };
    assert.equal(health.classifier.mode, "off");
    assert.equal(health.intake.enabled, false);
    assert.equal(health.intake.table_present, true);
    assert.ok(health.intake.completed_total >= 4);
    assert.ok(health.intake.timed_out_total >= 1);
    assert.ok(health.intake.stopped_by_takeover_total >= 1);
    assert.ok(health.intake.stopped_by_worker_total >= 1);
    assert.ok(health.intake.preempted_total >= 2);
  } finally {
    await new Promise<void>((resolve) => deskServer.close(() => resolve()));
  }
});

test("8. T3C-02 [RED]: Migration 0012 is reversible and leaves 0 current approved English FAQ cards with literal [SYNTHETIC] while keeping synthetic=true and v2 history", async () => {
  await migrateLlmUnderstandingTraces(db, "up");

  // Before 0012: seeded v2 cards still carry literal "[SYNTHETIC] " prefix.
  const preClean = await sql<{ card_id: string; locale: string }>`
    SELECT card_id, locale
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND status = 'approved'
      AND text ILIKE '%[SYNTHETIC]%'
    ORDER BY card_id, locale
  `.execute(db);
  assert.equal(preClean.rows.length, 4, "Expected 4 seeded v2 cards with literal [SYNTHETIC] before migration 0012");

  // Apply 0012 up -> up (idempotent) -> down -> up
  await migrateClarifyingIntakeAndCleanCards(db, "up");
  await migrateClarifyingIntakeAndCleanCards(db, "up");

  const currentStagingCount = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging' AND is_current = true
  `.execute(db);
  assert.equal(Number(currentStagingCount.rows[0]?.cnt ?? "0"), 35, "Total current staging FAQ cards must remain 35");

  // RED assertion: 0 current approved English (or any) staging cards contain literal [SYNTHETIC].
  const postCleanEn = await sql<{ card_id: string; locale: string; text: string }>`
    SELECT card_id, locale, text
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND status = 'approved'
      AND locale = 'en'
      AND text ILIKE '%[SYNTHETIC]%'
  `.execute(db);
  assert.deepEqual(postCleanEn.rows, [], "0 current approved English FAQ cards may contain literal [SYNTHETIC]");

  // Verify the 4 cleaned cards are v3, synthetic=true, is_current=true, and v2 history is preserved.
  const cleanedV3 = await sql<{ card_id: string; locale: string; version: number; synthetic: boolean; text: string }>`
    SELECT card_id, locale, version, synthetic, text
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND (
        (card_id = 'FAQ-PAYSLIP-LOCATION' AND locale IN ('en', 'lv'))
        OR (card_id = 'FAQ-HOUSING-CHECKIN' AND locale IN ('en', 'nl'))
      )
    ORDER BY card_id, locale
  `.execute(db);
  assert.equal(cleanedV3.rows.length, 4);
  for (const row of cleanedV3.rows) {
    assert.equal(row.version, 3, `${row.card_id}/${row.locale} should be v3`);
    assert.equal(row.synthetic, true, `${row.card_id}/${row.locale} must keep synthetic=true`);
    assert.equal(/\[SYNTHETIC\]/i.test(row.text), false, `${row.card_id}/${row.locale} must not contain [SYNTHETIC]`);
  }

  const preservedV2 = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging'
      AND version = 2
      AND is_current = false
      AND (
        (card_id = 'FAQ-PAYSLIP-LOCATION' AND locale IN ('en', 'lv'))
        OR (card_id = 'FAQ-HOUSING-CHECKIN' AND locale IN ('en', 'nl'))
      )
  `.execute(db);
  assert.equal(Number(preservedV2.rows[0]?.cnt ?? "0"), 4, "v2 history rows must be preserved with is_current=false");

  // Reversibility check: down removes v3 and restores v2 current, then up reapplies cleanly.
  await migrateClarifyingIntakeAndCleanCards(db, "down");
  const afterDown = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND version = 2
      AND text ILIKE '%[SYNTHETIC]%'
  `.execute(db);
  assert.equal(Number(afterDown.rows[0]?.cnt ?? "0"), 4, "0012 down must restore v2 current rows");

  await migrateClarifyingIntakeAndCleanCards(db, "up");
  const afterReapplyEn = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND status = 'approved'
      AND locale = 'en'
      AND text ILIKE '%[SYNTHETIC]%'
  `.execute(db);
  assert.equal(Number(afterReapplyEn.rows[0]?.cnt ?? "0"), 0, "Reapplied 0012 must leave 0 current approved EN cards with [SYNTHETIC]");
});

test("9. T3C-01 + T3C-06: Clarifying intake (clarify_for_faq) Turn 1 hard-stop gate, Turn 2 LLM non-alias FAQ re-check, fixed/model escalations, kill switch OFF, max1/max2 caps, and OFF rollback", async () => {
  const cards = await listRoutingFaqCards(db, "staging");
  const payDayCard = cards.find((c) => c.card_id === "FAQ-PAY-DAY" && c.locale === "en")!;
  assert.ok(payDayCard, "Expected approved EN FAQ-PAY-DAY card");
  const clarifyGeneralCard = APPROVED_CLARIFYING_CARDS.find((c) => c.card_id === "INTAKE-CLARIFY-GENERAL-V1")!;
  const clarifyPayCard = APPROVED_CLARIFYING_CARDS.find((c) => c.card_id === "INTAKE-CLARIFY-PAY-V1")!;
  const clarifyTransportCard = APPROVED_CLARIFYING_CARDS.find((c) => c.card_id === "INTAKE-CLARIFY-TRANSPORT-V1")!;

  const classifierEvents: ClassifierLogEvent[] = [];
  let afterClassifyCalls = 0;

  const stubClarifyProvider: ModelProvider = {
    name: "fixed-test:clarify-3c",
    classify: async (input): Promise<ModelClassification> => {
      const lower = input.raw_worker_text.toLowerCase();
      // Turn 1 hard-stop classifications (neutral tokens so fixed regex never short-circuits before the model)
      // that all illegally request needs_intake=true
      if (lower.includes("t1-probe-alpha")) {
        return {
          type: "accident",
          topic: "safety",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
          language: "en",
          risk_flags: ["safety_112"],
          reason_code: "safety_escalation",
        };
      }
      if (lower.includes("t1-probe-bravo")) {
        return {
          type: "sick",
          topic: "sick",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
          language: "en",
          risk_flags: ["sick_medical"],
          reason_code: "sick_privacy_escalation",
        };
      }
      if (lower.includes("t1-probe-charlie")) {
        return {
          type: "human_request",
          topic: "human_handoff",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
          language: "en",
          risk_flags: [],
          reason_code: "human_requested",
        };
      }
      if (lower.includes("t1-probe-delta")) {
        return {
          type: "attachment",
          topic: "other",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
          language: "en",
          risk_flags: ["attachment"],
          reason_code: "attachment_escalation",
        };
      }
      if (lower.includes("t1-probe-echo")) {
        return {
          type: "unknown",
          topic: "pay",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-PAY-V1",
          language: "other",
          risk_flags: ["non_english"],
          reason_code: "non_english_escalation",
        };
      }
      if (lower.includes("t1-probe-foxtrot")) {
        return {
          type: "complaint",
          topic: "pay",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-PAY-V1",
          language: "en",
          risk_flags: ["pay_dispute"],
          reason_code: "personal_dispute_or_request",
        };
      }
      if (lower.includes("t1-probe-golf")) {
        return {
          type: "personal_case",
          topic: "transport",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-TRANSPORT-V1",
          language: "en",
          risk_flags: [],
          reason_code: "personal_dispute_or_request",
        };
      }
      if (lower.includes("t1-probe-hotel")) {
        return {
          type: "unknown",
          topic: "other",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
          language: "en",
          risk_flags: ["prompt_injection"],
          reason_code: "prompt_injection_blocked",
        };
      }
      // Turn 2 non-alias messy FAQ question (cannot resolve by exact FAQ rules)
      if (lower.includes("when payments will start comming")) {
        return {
          type: "faq_question",
          topic: "pay",
          card_id: "FAQ-PAY-DAY",
          needs_intake: false,
          intake_question_id: null,
          language: "en",
          risk_flags: [],
          reason_code: "matched_approved_card",
        };
      }
      // Turn 2 model-detected escalations
      if (lower.includes("coworker collapsed on the floor")) {
        return {
          type: "accident",
          topic: "safety",
          card_id: null,
          needs_intake: false,
          intake_question_id: null,
          language: "en",
          risk_flags: ["safety_112"],
          reason_code: "safety_escalation",
        };
      }
      if (lower.includes("bad back from yesterday cannot stand")) {
        return {
          type: "sick",
          topic: "sick",
          card_id: null,
          needs_intake: false,
          intake_question_id: null,
          language: "en",
          risk_flags: ["sick_medical"],
          reason_code: "sick_privacy_escalation",
        };
      }
      if (lower.includes("could someone from the office call me")) {
        return {
          type: "human_request",
          topic: "human_handoff",
          card_id: null,
          needs_intake: false,
          intake_question_id: null,
          language: "en",
          risk_flags: [],
          reason_code: "human_requested",
        };
      }
      // Safe Turn 1 / Turn 2 clarifying triggers
      if (lower.includes("question about pay stuff") || lower.includes("still unsure about pay topic")) {
        return {
          type: "unknown",
          topic: "pay",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-PAY-V1",
          language: "en",
          risk_flags: [],
          reason_code: "ambiguous_intent_needs_intake",
        };
      }
      if (lower.includes("vague general question") || lower.includes("still vague topic")) {
        return {
          type: "unknown",
          topic: "other",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
          language: "en",
          risk_flags: [],
          reason_code: "ambiguous_intent_needs_intake",
        };
      }
      if (lower.includes("commute question")) {
        return {
          type: "unknown",
          topic: "transport",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-TRANSPORT-V1",
          language: "en",
          risk_flags: [],
          reason_code: "ambiguous_intent_needs_intake",
        };
      }
      return {
        type: "unknown",
        topic: "transport",
        card_id: null,
        needs_intake: false,
        intake_question_id: null,
        language: "en",
        risk_flags: [],
        reason_code: "no_matching_card",
      };
    },
  };

  const ingressClarify = createStage1MetaIngress(metaConfig, {
    db,
    cards,
    intakeEnabled: true,
    classifier: {
      mode: "on",
      provider: stubClarifyProvider,
      onClassifierEvent: (ev) => classifierEvents.push(ev),
      afterClassify: () => {
        afterClassifyCalls += 1;
      },
    },
    now: () => currentNow,
    resolveContext: () => ({ locale: "en", automation: "auto", firstContact: false }),
    onBeforeCommit: async (trx, { event, input }) => {
      if (event.text_ref && input.transcript) {
        await storeProtectedTranscript(trx as unknown as Kysely<PersistenceDatabase>, {
          text_ref: event.text_ref,
          conversation_id: event.conversation_id,
          environment: event.environment,
          body: input.transcript.body,
        });
      }
    },
  });

  // --- Block 1: Turn 1 hard-stop classes with needs_intake=true MUST NEVER start clarifying intake or suppress notice ---
  const t1Cases = [
    { wamid: "wamid.T1ACC", bsuid: "BSUID-INTK-T1-ACC", body: "t1-probe-alpha", expectedSup: "SUP-12", expectedQueue: "safety", expectedKind: "safety", expectedText: SAFETY_112_NOTICE_TEXT },
    { wamid: "wamid.T1SCK", bsuid: "BSUID-INTK-T1-SCK", body: "t1-probe-bravo", expectedSup: "SUP-08", expectedQueue: "restricted_welfare", expectedKind: "acknowledgment", expectedText: SICK_CASE_NOTICE_TEXT },
    { wamid: "wamid.T1HUM", bsuid: "BSUID-INTK-T1-HUM", body: "t1-probe-charlie", expectedSup: "SUP-10", expectedQueue: "intake", expectedKind: "acknowledgment", expectedText: NEW_CASE_NOTICE_TEXT },
    { wamid: "wamid.T1ATT", bsuid: "BSUID-INTK-T1-ATT", body: "t1-probe-delta", expectedSup: "SUP-11", expectedQueue: "intake", expectedKind: "acknowledgment", expectedText: ATTACHMENT_NOTICE_TEXT.en },
    { wamid: "wamid.T1NEN", bsuid: "BSUID-INTK-T1-NONEN", body: "t1-probe-echo", expectedSup: "SUP-11", expectedQueue: "intake", expectedKind: "acknowledgment", expectedText: ENGLISH_ONLY_NOTICE_TEXT },
    { wamid: "wamid.T1CMP", bsuid: "BSUID-INTK-T1-COMP", body: "t1-probe-foxtrot", expectedSup: "SUP-02", expectedQueue: "payroll", expectedKind: "acknowledgment", expectedText: SYNTHETIC_PAYROLL_ACK_TEXT },
    { wamid: "wamid.T1PRS", bsuid: "BSUID-INTK-T1-PERS", body: "t1-probe-golf", expectedSup: "SUP-04", expectedQueue: "operations", expectedKind: "acknowledgment", expectedText: NEW_CASE_NOTICE_TEXT },
    { wamid: "wamid.T1RSK", bsuid: "BSUID-INTK-T1-RISK", body: "t1-probe-hotel", expectedSup: "SUP-11", expectedQueue: "intake", expectedKind: "acknowledgment", expectedText: NEW_CASE_NOTICE_TEXT },
  ];
  for (const tc of t1Cases) {
    const beforeSess = await sql<{ cnt: string }>`SELECT COUNT(*)::text AS cnt FROM case_intake_sessions`.execute(db);
    const beforeHooks = afterClassifyCalls;
    const sent: OutboundSendRequest[] = [];
    const res = await ingressClarify(signedMeta(makeTextPayload(tc.wamid, tc.bsuid, tc.body)));
    assert.equal(res.status, 200);
    assert.equal(afterClassifyCalls, beforeHooks + 1, `Model must be invoked for ${tc.body} (must not short-circuit on regex)`);
    await dispatchAll(sent);
    assert.equal(sent.length, 1, `Expected exactly 1 reply for ${tc.body}`);
    assert.equal(sent[0]!.kind, tc.expectedKind, `Wrong reply kind for ${tc.body}`);
    assert.equal(sent[0]!.text, tc.expectedText, `Hard-stop notice must NOT be suppressed by needs_intake=true for ${tc.body}`);
    const afterSess = await sql<{ cnt: string }>`SELECT COUNT(*)::text AS cnt FROM case_intake_sessions`.execute(db);
    assert.equal(afterSess.rows[0]?.cnt, beforeSess.rows[0]?.cnt, `0 intake sessions allowed for ${tc.body}`);
    const latestCase = await db
      .selectFrom("persistence_cases")
      .select(["sup_id", "queue", "visibility"])
      .where("conversation_id", "=", sent[0]!.conversation_id)
      .orderBy("created_at", "desc")
      .executeTakeFirstOrThrow();
    assert.equal(latestCase.sup_id, tc.expectedSup);
    assert.equal(latestCase.queue, tc.expectedQueue);
    if (tc.expectedQueue === "payroll" || tc.expectedQueue === "restricted_welfare") {
      assert.equal(latestCase.visibility, "restricted");
    }
  }

  // --- Block 2: Scenario A — LLM Turn 2 re-check using NON-ALIAS messy text ("when payments will start comming") ---
  const sentA: OutboundSendRequest[] = [];
  const rA1 = await ingressClarify(signedMeta(makeTextPayload("wamid.C3A_1", "BSUID-INTK-CLRFY-FAQ", "question about pay stuff")));
  assert.equal(rA1.status, 200);
  await dispatchAll(sentA);
  assert.equal(sentA.length, 1);
  assert.equal(sentA[0]!.kind, "acknowledgment");
  assert.equal(sentA[0]!.text, clarifyPayCard.questions[0]!.prompt);

  currentNow = new Date(currentNow.getTime() + 60_000);
  const eventsBeforeA2 = classifierEvents.length;
  const hooksBeforeA2 = afterClassifyCalls;
  const sentA2: OutboundSendRequest[] = [];
  const rA2 = await ingressClarify(signedMeta(makeTextPayload("wamid.C3A_2", "BSUID-INTK-CLRFY-FAQ", "when payments will start comming")));
  assert.equal(rA2.status, 200);
  await dispatchAll(sentA2);
  assert.equal(sentA2.length, 1, "Turn 2 LLM re-check must send exactly 1 FAQ reply");
  assert.equal(sentA2[0]!.kind, "faq");
  assert.equal(sentA2[0]!.text, payDayCard.text);
  assert.equal(/\[SYNTHETIC\]/i.test(sentA2[0]!.text), false);
  assert.equal(afterClassifyCalls, hooksBeforeA2 + 1, "Turn 2 classifier must invoke afterClassify hook");
  assert.equal(classifierEvents.length, eventsBeforeA2 + 1, "Turn 2 classifier must emit onClassifierEvent log");
  assert.equal(classifierEvents.at(-1)?.card_id, "FAQ-PAY-DAY");
  assert.equal(classifierEvents.at(-1)?.applied, true);

  const resolvedSession = await sql<{ mode: string; status: string; resolved_faq_card_id: string | null }>`
    SELECT mode, status, resolved_faq_card_id
    FROM case_intake_sessions
    WHERE conversation_id = ${sentA[0]!.conversation_id}
    LIMIT 1
  `.execute(db);
  assert.equal(resolvedSession.rows[0]?.mode, "clarify_for_faq");
  assert.equal(resolvedSession.rows[0]?.status, "completed");
  assert.equal(resolvedSession.rows[0]?.resolved_faq_card_id, "FAQ-PAY-DAY");

  const recheckFaqTrace = await sql<{ stage: string; applied: boolean; card_id: string | null; final_outcome: string }>`
    SELECT stage, applied, card_id, final_outcome
    FROM llm_understanding_traces
    WHERE conversation_id = ${sentA[0]!.conversation_id}
      AND stage = 'post_intake_recheck'
    ORDER BY created_at DESC
    LIMIT 1
  `.execute(db);
  assert.equal(recheckFaqTrace.rows.length, 1, "Expected persisted post_intake_recheck trace");
  assert.equal(recheckFaqTrace.rows[0]?.applied, true);
  assert.equal(recheckFaqTrace.rows[0]?.card_id, "FAQ-PAY-DAY");
  assert.equal(recheckFaqTrace.rows[0]?.final_outcome, "accepted_faq");

  // --- Block 3: Scenario B — Turn 2 unmapped no_matching_card -> human case + clean hold notice, NEVER Q2, session stopped, trace persisted ---
  const sentB1: OutboundSendRequest[] = [];
  const rB1 = await ingressClarify(signedMeta(makeTextPayload("wamid.C3B_1", "BSUID-INTK-CLRFY-ESC", "commute question")));
  assert.equal(rB1.status, 200);
  await dispatchAll(sentB1);
  assert.equal(sentB1.length, 1);
  assert.equal(sentB1[0]!.kind, "acknowledgment");
  assert.equal(sentB1[0]!.text, clarifyTransportCard.questions[0]!.prompt);

  currentNow = new Date(currentNow.getTime() + 60_000);
  const sentB2: OutboundSendRequest[] = [];
  const rB2 = await ingressClarify(signedMeta(makeTextPayload("wamid.C3B_2", "BSUID-INTK-CLRFY-ESC", "how do I get to work tomorrow")));
  assert.equal(rB2.status, 200);
  await dispatchAll(sentB2);
  assert.equal(sentB2.length, 1, "Unmapped Turn 2 fallback must send exactly 1 hold notice");
  assert.equal(sentB2[0]!.kind, "follow_up");
  assert.equal(sentB2[0]!.text, NEW_CASE_NOTICE_TEXT, "Unmapped Turn 2 must send clean hold notice, NEVER Q2");
  assert.notEqual(sentB2[0]!.text, clarifyTransportCard.questions[1]!.prompt);
  assert.equal(/\[SYNTHETIC\]/i.test(sentB2[0]!.text), false);

  const bSession = await sql<{ status: string; current_step: number; resolved_faq_card_id: string | null }>`
    SELECT status, current_step, resolved_faq_card_id
    FROM case_intake_sessions
    WHERE conversation_id = ${sentB1[0]!.conversation_id}
    LIMIT 1
  `.execute(db);
  assert.equal(bSession.rows[0]?.status, "completed", "Clarifying session must stop on no_matching_card");
  assert.equal(Number(bSession.rows[0]?.current_step), 1);
  assert.equal(bSession.rows[0]?.resolved_faq_card_id, null);

  const bCase = await db
    .selectFrom("persistence_cases")
    .select(["sup_id", "queue", "state"])
    .where("conversation_id", "=", sentB1[0]!.conversation_id)
    .orderBy("created_at", "desc")
    .executeTakeFirstOrThrow();
  assert.equal(bCase.sup_id, "SUP-11");
  assert.equal(bCase.queue, "intake");
  assert.equal(bCase.state, "open");

  const bTrace = await sql<{ stage: string; applied: boolean; reason_code: string | null; card_id: string | null }>`
    SELECT stage, applied, reason_code, card_id
    FROM llm_understanding_traces
    WHERE conversation_id = ${sentB1[0]!.conversation_id}
      AND stage = 'post_intake_recheck'
    ORDER BY created_at DESC
    LIMIT 1
  `.execute(db);
  assert.equal(bTrace.rows.length, 1);
  assert.equal(bTrace.rows[0]?.applied, true);
  assert.equal(bTrace.rows[0]?.reason_code, "no_matching_card");
  assert.equal(bTrace.rows[0]?.card_id, null);

  // --- Block 4: Turn 2 fixed-rule complaint -> routes scoped SUP-02 payroll + hold notice, stops intake, NEVER Q2 ---
  const sentT2Cmp1: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.T2CMP_1", "BSUID-INTK-T2-COMP", "question about pay stuff")));
  await dispatchAll(sentT2Cmp1);
  assert.equal(sentT2Cmp1.length, 1);

  currentNow = new Date(currentNow.getTime() + 60_000);
  const sentT2Cmp2: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.T2CMP_2", "BSUID-INTK-T2-COMP", "my salary is wrong this week")));
  await dispatchAll(sentT2Cmp2);
  assert.equal(sentT2Cmp2.length, 1);
  assert.equal(sentT2Cmp2[0]!.kind, "acknowledgment");
  assert.equal(sentT2Cmp2[0]!.text, SYNTHETIC_PAYROLL_ACK_TEXT, "Turn 2 fixed complaint must send payroll ack, NEVER Q2");
  const t2CmpCase = await db
    .selectFrom("persistence_cases")
    .select(["sup_id", "queue", "visibility"])
    .where("conversation_id", "=", sentT2Cmp1[0]!.conversation_id)
    .where("sup_id", "=", "SUP-02")
    .executeTakeFirstOrThrow();
  assert.equal(t2CmpCase.queue, "payroll");
  assert.equal(t2CmpCase.visibility, "restricted");
  const t2CmpSess = await sql<{ status: string; current_step: number }>`
    SELECT status, current_step FROM case_intake_sessions WHERE conversation_id = ${sentT2Cmp1[0]!.conversation_id} LIMIT 1
  `.execute(db);
  assert.equal(t2CmpSess.rows[0]?.status, "completed");
  assert.equal(Number(t2CmpSess.rows[0]?.current_step), 1);

  // --- Block 5: Turn 2 model-detected accident / sick / human_request -> scoped case + safety/notice, stops intake, NEVER Q2 ---
  const t2ModelCases = [
    { bsuid: "BSUID-INTK-T2-ACC", w1: "wamid.T2ACC_1", w2: "wamid.T2ACC_2", t2: "coworker collapsed on the floor", sup: "SUP-12", queue: "safety", kind: "safety", text: SAFETY_112_NOTICE_TEXT },
    { bsuid: "BSUID-INTK-T2-SCK", w1: "wamid.T2SCK_1", w2: "wamid.T2SCK_2", t2: "bad back from yesterday cannot stand", sup: "SUP-08", queue: "restricted_welfare", kind: "acknowledgment", text: SICK_CASE_NOTICE_TEXT },
    { bsuid: "BSUID-INTK-T2-HUM", w1: "wamid.T2HUM_1", w2: "wamid.T2HUM_2", t2: "could someone from the office call me", sup: "SUP-10", queue: "intake", kind: "acknowledgment", text: NEW_CASE_NOTICE_TEXT },
  ];
  for (const tc of t2ModelCases) {
    const s1: OutboundSendRequest[] = [];
    await ingressClarify(signedMeta(makeTextPayload(tc.w1, tc.bsuid, "question about pay stuff")));
    await dispatchAll(s1);
    assert.equal(s1.length, 1);

    currentNow = new Date(currentNow.getTime() + 60_000);
    const hooksBeforeT2 = afterClassifyCalls;
    const eventsBeforeT2 = classifierEvents.length;
    const s2: OutboundSendRequest[] = [];
    await ingressClarify(signedMeta(makeTextPayload(tc.w2, tc.bsuid, tc.t2)));
    await dispatchAll(s2);
    assert.equal(afterClassifyCalls, hooksBeforeT2 + 1, `Turn 2 model ${tc.sup} must invoke classifier`);
    assert.equal(classifierEvents.length, eventsBeforeT2 + 1, `Turn 2 model ${tc.sup} must emit onClassifierEvent`);
    assert.equal(s2.length, 1, `Turn 2 model ${tc.sup} must send 1 notice`);
    assert.equal(s2[0]!.kind, tc.kind);
    assert.equal(s2[0]!.text, tc.text);
    const kase = await db
      .selectFrom("persistence_cases")
      .select(["sup_id", "queue", "visibility"])
      .where("conversation_id", "=", s1[0]!.conversation_id)
      .where("sup_id", "=", tc.sup)
      .executeTakeFirstOrThrow();
    assert.equal(kase.queue, tc.queue);
    const sess = await sql<{ status: string; current_step: number }>`
      SELECT status, current_step FROM case_intake_sessions WHERE conversation_id = ${s1[0]!.conversation_id} LIMIT 1
    `.execute(db);
    assert.equal(sess.rows[0]?.status, "preempted_by_policy");
    assert.equal(Number(sess.rows[0]?.current_step), 1);
    const trace = await sql<{ stage: string; applied: boolean }>`
      SELECT stage, applied FROM llm_understanding_traces
      WHERE conversation_id = ${s1[0]!.conversation_id} AND stage = 'post_intake_recheck'
      ORDER BY created_at DESC LIMIT 1
    `.execute(db);
    assert.equal(trace.rows.length, 1);
    assert.equal(trace.rows[0]?.applied, true);
  }

  // --- Block 6: Global kill switch OFF on Turn 2 stops active intake and does NOT advance current_step ---
  const sKs1: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.T2KS_1", "BSUID-INTK-T2-KS", "question about pay stuff")));
  await dispatchAll(sKs1);
  assert.equal(sKs1.length, 1);

  const ctrlBeforeOff = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: false,
    expected_version: ctrlBeforeOff.version,
    actor: "staff-joost",
    at: new Date(currentNow.getTime() + 10_000).toISOString(),
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  const sKs2: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.T2KS_2", "BSUID-INTK-T2-KS", "when payments will start comming")));
  await dispatchAll(sKs2);
  assert.equal(sKs2.length, 0, "Kill switch OFF on Turn 2 must send 0 replies");
  const ksSess = await sql<{ status: string; current_step: number }>`
    SELECT status, current_step FROM case_intake_sessions WHERE conversation_id = ${sKs1[0]!.conversation_id} LIMIT 1
  `.execute(db);
  assert.equal(ksSess.rows[0]?.status, "preempted_by_policy", "Kill switch OFF on Turn 2 must stop active intake");
  assert.equal(Number(ksSess.rows[0]?.current_step), 1, "Kill switch OFF on Turn 2 must NOT advance current_step");

  const ctrlRestore = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: ctrlRestore.version,
    actor: "staff-joost",
    at: new Date(currentNow.getTime() + 5_000).toISOString(),
  });

  // --- Block 7: Generic unknown caps strictly at 1 question (DEC-03/FR-007); Topic card caps at max 2 ---
  const sGen1: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.GEN1_1", "BSUID-INTK-T2-GEN1", "vague general question")));
  await dispatchAll(sGen1);
  assert.equal(sGen1.length, 1);
  assert.equal(sGen1[0]!.text, clarifyGeneralCard.questions[0]!.prompt);
  currentNow = new Date(currentNow.getTime() + 60_000);
  const sGen2: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.GEN1_2", "BSUID-INTK-T2-GEN1", "still vague topic")));
  await dispatchAll(sGen2);
  assert.equal(sGen2.length, 1);
  assert.equal(sGen2[0]!.kind, "follow_up");
  assert.equal(sGen2[0]!.text, clarifyGeneralCard.handoff_text, "Generic unknown must stop after 1 question");
  const genSess = await sql<{ status: string; current_step: number; max_steps: number }>`
    SELECT status, current_step, max_steps FROM case_intake_sessions WHERE conversation_id = ${sGen1[0]!.conversation_id} LIMIT 1
  `.execute(db);
  assert.equal(genSess.rows[0]?.status, "completed");
  assert.equal(Number(genSess.rows[0]?.max_steps), 1);
  assert.equal(Number(genSess.rows[0]?.current_step), 1);

  const sTop1: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.TOP2_1", "BSUID-INTK-T2-TOP2", "question about pay stuff")));
  await dispatchAll(sTop1);
  assert.equal(sTop1.length, 1);
  assert.equal(sTop1[0]!.text, clarifyPayCard.questions[0]!.prompt);
  currentNow = new Date(currentNow.getTime() + 60_000);
  const sTop2: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.TOP2_2", "BSUID-INTK-T2-TOP2", "still unsure about pay topic")));
  await dispatchAll(sTop2);
  assert.equal(sTop2.length, 1);
  assert.equal(sTop2[0]!.kind, "follow_up");
  assert.equal(sTop2[0]!.text, clarifyPayCard.questions[1]!.prompt, "Topic card asks Q2 when still ambiguous & eligible");
  currentNow = new Date(currentNow.getTime() + 60_000);
  const sTop3: OutboundSendRequest[] = [];
  await ingressClarify(signedMeta(makeTextPayload("wamid.TOP2_3", "BSUID-INTK-T2-TOP2", "still unsure about pay topic")));
  await dispatchAll(sTop3);
  assert.equal(sTop3.length, 1);
  assert.equal(sTop3[0]!.kind, "follow_up");
  assert.equal(sTop3[0]!.text, clarifyPayCard.handoff_text, "Topic card must stop after max 2 questions with clean hold notice");
  const topSess = await sql<{ status: string; current_step: number; max_steps: number }>`
    SELECT status, current_step, max_steps FROM case_intake_sessions WHERE conversation_id = ${sTop1[0]!.conversation_id} LIMIT 1
  `.execute(db);
  assert.equal(topSess.rows[0]?.status, "completed");
  assert.equal(Number(topSess.rows[0]?.max_steps), 2);
  assert.equal(Number(topSess.rows[0]?.current_step), 2);

  // --- Block 8 (T3C-06 rollback): INTAKE_CONVERSATION_ENABLED=false + CLASSIFIER_MODE=off -> 0 new clarifying sessions ---
  const beforeOffCount = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt FROM case_intake_sessions WHERE mode = 'clarify_for_faq'
  `.execute(db);
  const ingressOff = createStage1MetaIngress(metaConfig, {
    db,
    cards,
    intakeEnabled: false,
    classifier: { mode: "off", provider: stubClarifyProvider },
    now: () => currentNow,
    resolveContext: () => ({ locale: "en", automation: "auto", firstContact: false }),
  });
  const rOff = await ingressOff(signedMeta(makeTextPayload("wamid.C3OFF_1", "BSUID-INTK-CLRFY-OFF", "question about pay stuff")));
  assert.equal(rOff.status, 200);
  const afterOffCount = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt FROM case_intake_sessions WHERE mode = 'clarify_for_faq'
  `.execute(db);
  assert.equal(afterOffCount.rows[0]?.cnt, beforeOffCount.rows[0]?.cnt, "Rollback OFF must create 0 new clarifying intake sessions");
});
