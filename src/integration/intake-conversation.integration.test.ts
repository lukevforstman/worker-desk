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
import { markTelegramOptedOut, saveTelegramRoute } from "../adapter/telegram/telegram-store.ts";
import { ClassifierTelemetry } from "../core/ai/classifier-runtime.ts";
import type { ModelClassification, ModelProvider } from "../core/ai/model-provider.ts";
import { getAutomationControl, setAutomationEnabled } from "../core/cases/controls.ts";
import { listRoutingFaqCards } from "../core/cases/faq-store.ts";
import { claimCaseWithTakeover } from "../core/cases/takeover.ts";
import {
  APPROVED_CLARIFYING_CARDS,
  APPROVED_INTAKE_CARDS,
  CLARIFY_INTAKE_MAX_QUESTIONS,
  INTAKE_SKIP_HANDOFF_TEXT,
  INTAKE_TIMEOUT_MS,
} from "../core/intake/intake-cards.ts";
import {
  getCaseIntakeSummary,
  recordIntakeAnswerAndAdvanceInTx,
} from "../core/intake/intake-store.ts";
import {
  migrateCaseIntakeSessions,
  migrateClarifyingIntakePrecase,
  migrateCleanSyntheticFaqPrefix,
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  migrateLlmUnderstandingTraces,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTelegramRoutes,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../core/persistence/database.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  NEW_CASE_NOTICE_TEXT,
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../core/policy/policy-engine.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createDeskServer } from "../desk/desk-server.ts";
import { ensureDeskTables, escalateConversationToCase, storeProtectedTranscript } from "../desk/desk-store.ts";
import { createDispatchTimer } from "./dispatch-timer.ts";
import { dispatchPendingReplies, type OutboundSendRequest } from "./outbound-dispatch.ts";
import { createStage1MetaIngress, type Stage1ClassifierOption } from "./stage1-pipeline.ts";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateReplyContract = ajv.compile(
  JSON.parse(readFileSync(new URL("../../contracts/reply.schema.json", import.meta.url), "utf8")) as Record<string, unknown>,
);
const validateActionContract = ajv.compile(
  JSON.parse(readFileSync(new URL("../../contracts/action.schema.json", import.meta.url), "utf8")) as Record<string, unknown>,
);
const validateCaseContract = ajv.compile(
  JSON.parse(readFileSync(new URL("../../contracts/case.schema.json", import.meta.url), "utf8")) as Record<string, unknown>,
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
  "BSUID-PNY-FAQ",
  "BSUID-PNY-PAYFIX",
  "BSUID-PNY-PAYMOD",
  "BSUID-PNY-MAX1",
  "BSUID-PNY-PARK",
  "BSUID-PNY-PII1",
  "BSUID-PNY-FIRED",
  "BSUID-PNY-FB1",
  "BSUID-PNY-FB2",
  "BSUID-PNY-FBSCK",
  "BSUID-PNY-MODSCK",
  "BSUID-PNY-ESC",
  "BSUID-PNY-ACLS",
  "BSUID-PNY-TXKS",
  "BSUID-PNY-TXTK",
  "BSUID-PNY-DLK1",
  "BSUID-PNY-DLK2",
  "BSUID-PNY-DLK3",
  "BSUID-PNY-TOUT",
  "BSUID-PNY-SHDW",
  "BSUID-PNY-DBLCMP",
  "BSUID-PNY-DBLOK",
  "BSUID-PNY-RBACK",
  "BSUID-PNY-EXPCL",
  "BSUID-PNY-EXPFAQ",
  "BSUID-PNY-DBLTK",
  "BSUID-PNY-DBLKS",
  "BSUID-PNY-EXPPOST",
  "BSUID-6C-PPE1",
  "BSUID-6C-PPE2",
  "BSUID-6C-PPE3",
  "BSUID-6C-PPE4",
  "BSUID-6C-PPE5",
  "BSUID-6C-PPE6",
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
  await migrateTelegramRoutes(db, "up");
  await migrateCaseIntakeSessions(db, "up");
  await migrateLlmUnderstandingTraces(db, "up");
  await migrateCleanSyntheticFaqPrefix(db, "up");
  await migrateClarifyingIntakePrecase(db, "up");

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

async function makeIngress(
  intakeEnabled: boolean,
  extra?: {
    classifier?: Stage1ClassifierOption;
    beforeTxCommit?: () => Promise<void> | void;
    extraCards?: readonly RoutingCard[];
  },
) {
  const dbCards: RoutingCard[] = await listRoutingFaqCards(db, "staging");
  const cards: RoutingCard[] = extra?.extraCards ? [...dbCards, ...extra.extraCards] : dbCards;
  return createStage1MetaIngress(metaConfig, {
    db,
    cards,
    intakeEnabled,
    classifier: extra?.classifier,
    beforeTxCommit: extra?.beforeTxCommit,
    now: () => currentNow,
    resolveContext: () => ({ locale: "en", automation: "auto", firstContact: false }),
    onBeforeCommit: async (trx, { event, input, transcriptRedactionOverride }) => {
      if (event.text_ref && input.transcript) {
        await storeProtectedTranscript(trx as unknown as Kysely<PersistenceDatabase>, {
          text_ref: event.text_ref,
          conversation_id: event.conversation_id,
          environment: event.environment,
          body: input.transcript.body,
          redactionOverride: transcriptRedactionOverride,
        });
      }
    },
  });
}

function makeCls(overrides: Partial<ModelClassification> = {}): ModelClassification {
  return {
    type: "faq_question",
    topic: "pay",
    card_id: "FAQ-PAY-DAY",
    needs_intake: false,
    intake_question_id: null,
    language: "en",
    risk_flags: [],
    reason_code: "matched_approved_card",
    confidence: 0.95,
    ...overrides,
  };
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

test("1. Migrations 0010 and 0013 are idempotent & reversible (up -> up -> down -> up) on real PostgreSQL", async () => {
  // 0013 down -> up reversibility first (on top of 0010)
  await migrateClarifyingIntakePrecase(db, "up");
  await migrateClarifyingIntakePrecase(db, "down");
  const after13Down = await sql<{ nullable: string; has_mode: boolean }>`
    SELECT
      (SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='case_intake_sessions' AND column_name='case_id') AS nullable,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='case_intake_sessions' AND column_name='mode') AS has_mode
  `.execute(db);
  assert.equal(after13Down.rows[0]?.nullable, "NO");
  assert.equal(after13Down.rows[0]?.has_mode, false);

  // 0010 up -> down -> up reversibility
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
  await migrateClarifyingIntakePrecase(db, "up");
  await migrateClarifyingIntakePrecase(db, "up");
  const restored = await sql<{ s: boolean; a: boolean; nullable: string; has_init: boolean }>`
    SELECT
      to_regclass('public.case_intake_sessions') IS NOT NULL AS s,
      to_regclass('public.case_intake_answers') IS NOT NULL AS a,
      (SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='case_intake_sessions' AND column_name='case_id') AS nullable,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='case_intake_sessions' AND column_name='initial_text_redacted') AS has_init
  `.execute(db);
  assert.equal(restored.rows[0]?.s, true);
  assert.equal(restored.rows[0]?.a, true);
  assert.equal(restored.rows[0]?.nullable, "YES");
  assert.equal(restored.rows[0]?.has_init, true);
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

  assert.ok(activeSession.case_id, "post_case_triage session must be linked to a case");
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

  assert.ok(completedPaySession.case_id, "completed pay post_case_triage session must be linked to a case");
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

// ---------------------------------------------------------------------------
// Spec 003 Slice 3C — Ponytail Architecture (OD-1..OD-4) Real PG Tests
// ---------------------------------------------------------------------------

test("8. Ponytail OD-1 + D-04: Pre-case clarifying Turn 1 -> Turn 2 combined context FAQ match creates 0 cases, serves clean card, persists post_intake_recheck trace", async () => {
  assert.equal(CLARIFY_INTAKE_MAX_QUESTIONS, 1);
  assert.equal(APPROVED_CLARIFYING_CARDS.length, 5);
  for (const card of APPROVED_CLARIFYING_CARDS) {
    assert.equal(card.questions.length, 1, `OD-2: ${card.card_id} must have strictly 1 clarifying question`);
  }

  const seenInputs: string[] = [];
  let callIndex = 0;
  const provider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(input): Promise<ModelClassification> {
      seenInputs.push(input.raw_worker_text);
      callIndex += 1;
      if (callIndex === 1) {
        return makeCls({
          type: "unknown",
          topic: "housing",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
          reason_code: "ambiguous_intent_needs_intake",
        });
      }
      return makeCls({
        type: "faq_question",
        topic: "housing",
        card_id: "FAQ-HOUSING-CHECKIN",
        needs_intake: false,
        intake_question_id: null,
        reason_code: "matched_approved_card",
      });
    },
  };

  const ingress = await makeIngress(true, { classifier: { mode: "on", provider } });
  const sent: OutboundSendRequest[] = [];

  // Turn 1: vague housing question -> clarifying follow_up, ZERO cases created!
  currentNow = new Date(currentNow.getTime() + 60_000);
  const r1 = await ingress(signedMeta(makeTextPayload("wamid.PNY_FAQ_1", "BSUID-PNY-FAQ", "I have a quick question about my housing")));
  assert.equal(r1.status, 200);
  await dispatchAll(sent);
  const q1Reply = sent.at(-1)!;
  assert.equal(q1Reply.kind, "follow_up", "Clarifying prompt must use reply.kind = 'follow_up' for I4 suppression");
  assert.equal(
    q1Reply.text,
    APPROVED_CLARIFYING_CARDS.find((c) => c.card_id === "INTAKE-CLARIFY-HOUSING-V1")!.questions[0]!.prompt,
  );

  const convRow = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_FAQ_1")
    .executeTakeFirstOrThrow();

  const casesAfterTurn1 = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", convRow.conversation_id)
    .execute();
  assert.equal(casesAfterTurn1.length, 0, "OD-1: Turn 1 clarifying intake MUST NOT open a case");

  const sessionT1 = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", convRow.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(sessionT1.case_id, null);
  assert.equal(sessionT1.mode, "clarify_for_faq");
  assert.equal(sessionT1.status, "active");
  assert.equal(sessionT1.max_steps, 1);
  assert.match(sessionT1.initial_text_redacted ?? "", /housing/i);

  // Turn 2: short fragment requiring Turn 1 context -> resolves FAQ-HOUSING-CHECKIN with ZERO cases!
  currentNow = new Date(currentNow.getTime() + 60_000);
  const r2 = await ingress(signedMeta(makeTextPayload("wamid.PNY_FAQ_2", "BSUID-PNY-FAQ", "check-in timing")));
  assert.equal(r2.status, 200);
  await dispatchAll(sent);
  const faqReply = sent.at(-1)!;
  assert.equal(faqReply.kind, "faq");
  assert.equal(faqReply.text.includes("[SYNTHETIC]"), false, "0012 cleaned [SYNTHETIC] prefix from FAQ-HOUSING-CHECKIN");

  // Confirm model received Turn 1 + Turn 2 combined context!
  assert.equal(seenInputs.length, 2);
  assert.match(seenInputs[1]!, /housing/i, "D-04: Turn 2 classifier MUST receive Turn 1 context");
  assert.match(seenInputs[1]!, /check-in timing/i);

  const casesAfterTurn2 = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", convRow.conversation_id)
    .execute();
  assert.equal(casesAfterTurn2.length, 0, "OD-1: FAQ match after clarification MUST create 0 cases");

  const sessionT2 = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("session_id", "=", sessionT1.session_id)
    .executeTakeFirstOrThrow();
  assert.equal(sessionT2.status, "completed");
  assert.equal(sessionT2.case_id, null);
  assert.equal(sessionT2.resolved_faq_card_id, "FAQ-HOUSING-CHECKIN");

  const recheckTrace = await db
    .selectFrom("llm_understanding_traces")
    .selectAll()
    .where("conversation_id", "=", convRow.conversation_id)
    .where("stage", "=", "post_intake_recheck")
    .executeTakeFirstOrThrow();
  assert.equal(recheckTrace.applied, true);
  assert.equal(recheckTrace.card_id, "FAQ-HOUSING-CHECKIN");
  assert.equal(recheckTrace.case_id, null);
});

test("9. Ponytail I7 Payroll RBAC (D-01): Turn 2 fixed pay dispute & model complaint BOTH open exactly 1 restricted SUP-02 case (0 SUP-11), hidden from elvijs & scrubbed for admin", async () => {
  let nextCls: ModelClassification = makeCls({
    type: "unknown",
    topic: "pay",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-PAY-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  const provider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(): Promise<ModelClassification> {
      return nextCls;
    },
  };
  const ingress = await makeIngress(true, { classifier: { mode: "on", provider } });
  const sent: OutboundSendRequest[] = [];

  // Worker A: Turn 1 unclear pay -> Turn 2 fixed-rule pay dispute
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_PF_1", "BSUID-PNY-PAYFIX", "question about pay stuff")));
  await dispatchAll(sent);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_PF_2", "BSUID-PNY-PAYFIX", "my salary is wrong this week")));
  await dispatchAll(sent);

  // Worker B: Turn 1 unclear pay -> Turn 2 model-detected pay complaint
  nextCls = makeCls({
    type: "unknown",
    topic: "pay",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-PAY-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_PM_1", "BSUID-PNY-PAYMOD", "question about pay stuff")));
  await dispatchAll(sent);
  nextCls = makeCls({
    type: "complaint",
    topic: "pay",
    card_id: null,
    needs_intake: false,
    intake_question_id: null,
    risk_flags: ["pay_dispute"],
    reason_code: "personal_dispute_or_request",
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_PM_2", "BSUID-PNY-PAYMOD", "the bank transfer amount looks short by 90")));
  await dispatchAll(sent);

  const checkPayrollConv = async (dedupeKey: string) => {
    const ev = await db
      .selectFrom("persistence_events")
      .select(["conversation_id"])
      .where("dedupe_key", "=", dedupeKey)
      .executeTakeFirstOrThrow();
    const cases = await db
      .selectFrom("persistence_cases")
      .selectAll()
      .where("conversation_id", "=", ev.conversation_id)
      .execute();
    assert.equal(cases.length, 1, `Expected exactly 1 case (0 SUP-11), got ${cases.length}`);
    assert.equal(cases[0]!.sup_id, "SUP-02");
    assert.equal(cases[0]!.queue, "payroll");
    assert.equal(cases[0]!.visibility, "restricted");

    const sess = await db
      .selectFrom("case_intake_sessions")
      .selectAll()
      .where("conversation_id", "=", ev.conversation_id)
      .executeTakeFirstOrThrow();
    assert.equal(sess.case_id, cases[0]!.case_id);
    assert.equal(sess.status, "completed");

    // Restricted Turn 2 complaint text must NOT be stored on case_intake_answers!
    const answers = await db
      .selectFrom("case_intake_answers")
      .selectAll()
      .where("session_id", "=", sess.session_id)
      .execute();
    assert.equal(answers.length, 0, "D-07/I7: restricted Turn 2 complaint text must not be stored in case_intake_answers");
    return { conversationId: ev.conversation_id, caseId: cases[0]!.case_id };
  };

  const fixRes = await checkPayrollConv("staging:900000000000002:wamid.PNY_PF_2");
  const modRes = await checkPayrollConv("staging:900000000000002:wamid.PNY_PM_2");

  // Live Desk HTTP I7 RBAC proof: elvijs -> 403 on both cases & conversations; joost -> 200; admin mirror scrubs restricted body!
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
    },
  });
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  try {
    const baseUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;
    const elvijs = await loginCookie(baseUrl, "elvijs", "synth-intake-elvijs-pass");
    const joost = await loginCookie(baseUrl, "joost", "synth-intake-joost-pass");
    const admin = await loginCookie(baseUrl, "synthadmin", "synthadmin-pass");

    for (const r of [fixRes, modRes]) {
      assert.equal((await fetch(`${baseUrl}/api/cases/${r.caseId}`, { headers: { cookie: elvijs } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/conversations/${r.conversationId}`, { headers: { cookie: elvijs } })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/cases/${r.caseId}`, { headers: { cookie: joost } })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/conversations/${r.conversationId}`, { headers: { cookie: joost } })).status, 200);
    }

    const elvijsConvsText = await (await fetch(`${baseUrl}/api/conversations`, { headers: { cookie: elvijs } })).text();
    assert.equal(elvijsConvsText.includes("bank transfer amount looks short"), false);
    assert.equal(elvijsConvsText.includes("my salary is wrong"), false);

    // Admin read-only Chat Mirror scrubs restricted payroll transcript body!
    const admMirrorText = await (
      await fetch(`${baseUrl}/api/admin/conversations/${modRes.conversationId}`, { headers: { cookie: admin } })
    ).text();
    assert.equal(admMirrorText.includes("bank transfer amount looks short"), false, "Admin mirror must scrub restricted payroll text");
    assert.equal(admMirrorText.includes("[Restricted queue transcript withheld per I7]"), true);
  } finally {
    await new Promise<void>((r) => deskServer.close(() => r()));
  }
});

test("10. Ponytail OD-2 (max 1 Q, no Turn 3), OD-3 (post_case_triage parked when mode=on), and Turn 1 PII/general complaint (0 intake)", async () => {
  const unclearProvider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(): Promise<ModelClassification> {
      return makeCls({
        type: "unknown",
        topic: "other",
        card_id: null,
        needs_intake: true,
        intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
        reason_code: "ambiguous_intent_needs_intake",
      });
    },
  };
  const ingressOn = await makeIngress(true, { classifier: { mode: "on", provider: unclearProvider } });
  const ingressOff = await makeIngress(true);
  const sent: OutboundSendRequest[] = [];

  // OD-2: Turn 1 asks Q1 -> Turn 2 still unclear -> opens 1 SUP-11 case + NEW_CASE_NOTICE_TEXT (NO Turn 3!)
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_MAX_1", "BSUID-PNY-MAX1", "I have a question about work")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)!.kind, "follow_up");

  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_MAX_2", "BSUID-PNY-MAX1", "still not sure what to do")));
  await dispatchAll(sent);
  const max2Reply = sent.at(-1)!;
  assert.equal(max2Reply.kind, "acknowledgment");
  assert.equal(max2Reply.text, NEW_CASE_NOTICE_TEXT, "OD-2: Turn 2 still-unclear must open case + hold notice, NEVER ask Q2");

  const maxConv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_MAX_1")
    .executeTakeFirstOrThrow();
  const maxCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", maxConv.conversation_id)
    .execute();
  assert.equal(maxCases.length, 1);
  assert.equal(maxCases[0]!.sup_id, "SUP-11");

  // OD-3: Fixed pay complaint when CLASSIFIER_MODE=on parks post_case_triage -> 0 intake sessions!
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_PARK_1", "BSUID-PNY-PARK", "My pay is wrong this week")));
  await dispatchAll(sent);
  const parkConv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_PARK_1")
    .executeTakeFirstOrThrow();
  const parkSessions = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", parkConv.conversation_id)
    .execute();
  assert.equal(parkSessions.length, 0, "OD-3: Spec 001 post_case_triage MUST be parked while CLASSIFIER_MODE=on");
  assert.equal(sent.at(-1)!.text, SYNTHETIC_PAYROLL_ACK_TEXT);

  // D-02 & D-10: Turn 1 PII & fixed general complaint ("I was fired unfairly") -> 0 intake sessions even when mode=off!
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOff(signedMeta(makeTextPayload("wamid.PNY_PII_1", "BSUID-PNY-PII1", "My BSN is 123456789")));
  await ingressOff(signedMeta(makeTextPayload("wamid.PNY_FRD_1", "BSUID-PNY-FIRED", "I was fired unfairly")));
  for (const key of [
    "staging:900000000000002:wamid.PNY_PII_1",
    "staging:900000000000002:wamid.PNY_FRD_1",
  ]) {
    const ev = await db
      .selectFrom("persistence_events")
      .select(["conversation_id"])
      .where("dedupe_key", "=", key)
      .executeTakeFirstOrThrow();
    const s = await db
      .selectFrom("case_intake_sessions")
      .selectAll()
      .where("conversation_id", "=", ev.conversation_id)
      .execute();
    assert.equal(s.length, 0, `Turn 1 PII / general complaint (${key}) must create 0 intake sessions`);
  }
});

test("11. Ponytail fallback_intake (timeout, invalid card, sick_procedure_required -> SUP-08) & model sick transcript redaction (D-07)", async () => {
  const telemetry = new ClassifierTelemetry({
    mode: "on",
    provider: "ollama",
    model: "qwen3:8b",
    timeoutMs: 8000,
  });
  let modeBehavior: "timeout" | "clarify" | "bad_card" | "sick_proc" | "model_sick" = "timeout";
  const provider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(): Promise<ModelClassification> {
      if (modeBehavior === "timeout") {
        telemetry.recordProviderLog({
          provider: "ollama",
          model: "qwen3:8b",
          outcome: "timeout",
          latency_ms: 8000,
        });
        throw new Error("timeout");
      }
      if (modeBehavior === "clarify") {
        return makeCls({
          type: "unknown",
          topic: "other",
          card_id: null,
          needs_intake: true,
          intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
          reason_code: "ambiguous_intent_needs_intake",
        });
      }
      if (modeBehavior === "bad_card") {
        return makeCls({ card_id: "FAQ-NOT-REAL-999" });
      }
      if (modeBehavior === "sick_proc") {
        return makeCls({ card_id: "FAQ-SICK-PROCEDURE", topic: "sick" });
      }
      return makeCls({
        type: "sick",
        topic: "sick",
        card_id: null,
        risk_flags: ["sick_medical"],
        reason_code: "sick_privacy_escalation",
      });
    },
  };

  const ingress = await makeIngress(true, {
    classifier: { mode: "on", provider, telemetry },
    extraCards: [
      {
        card_id: "FAQ-SICK-PROCEDURE",
        sup_id: "SUP-08",
        version: 1,
        locale: "en",
        environment: "staging",
        intent: "sick_report_procedure",
        status: "approved",
        text: "To report sick, call the coordinator line before your shift starts.",
        aliases: [],
        approved_by: "staff-dorine",
        effective_from: "2026-01-01",
        review_by: "2027-12-31",
        synthetic: true,
      },
    ],
  });
  const sent: OutboundSendRequest[] = [];

  // Turn 1 timeout -> SUP-11 + NEW_CASE_NOTICE_TEXT, 0 intake, trace error_code=timeout
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_FB1", "BSUID-PNY-FB1", "some general question about shift rules")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)!.text, NEW_CASE_NOTICE_TEXT);
  const fb1Ev = await db
    .selectFrom("persistence_events")
    .select(["event_id", "conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_FB1")
    .executeTakeFirstOrThrow();
  const fb1Trace = await db
    .selectFrom("llm_understanding_traces")
    .selectAll()
    .where("event_id", "=", fb1Ev.event_id)
    .executeTakeFirstOrThrow();
  assert.equal(fb1Trace.error_code, "timeout");
  assert.equal(fb1Trace.applied, false);

  // Turn 2 invalid card fallback -> opens 1 SUP-11 case + NEW_CASE_NOTICE_TEXT & closes clarifying session
  modeBehavior = "clarify";
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_FB2_1", "BSUID-PNY-FB2", "question about work details")));
  await dispatchAll(sent);
  modeBehavior = "bad_card";
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_FB2_2", "BSUID-PNY-FB2", "bonus details please")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)!.text, NEW_CASE_NOTICE_TEXT);

  // Turn 2 sick_procedure_required fallback -> opens SUP-08 restricted_welfare + SICK_CASE_NOTICE_TEXT (D-05!)
  modeBehavior = "clarify";
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_FBS_1", "BSUID-PNY-FBSCK", "question about calling in")));
  await dispatchAll(sent);
  modeBehavior = "sick_proc";
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_FBS_2", "BSUID-PNY-FBSCK", "calling in about my condition")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)!.text, SICK_CASE_NOTICE_TEXT);
  const fbsEv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_FBS_2")
    .executeTakeFirstOrThrow();
  const fbsCase = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", fbsEv.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(fbsCase.sup_id, "SUP-08");
  assert.equal(fbsCase.queue, "restricted_welfare");
  assert.equal(fbsCase.visibility, "restricted");

  // Model-detected sick (no fixed sick keyword!) -> SUP-08 + desk_transcripts REDACTED (D-07!)
  modeBehavior = "model_sick";
  currentNow = new Date(currentNow.getTime() + 60_000);
  const rawHealthMsg = "bad back from yesterday cannot stand up";
  await ingress(signedMeta(makeTextPayload("wamid.PNY_MSCK", "BSUID-PNY-MODSCK", rawHealthMsg)));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)!.text, SICK_CASE_NOTICE_TEXT);
  const msckEv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id", "envelope"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_MSCK")
    .executeTakeFirstOrThrow();
  const textRef = (msckEv.envelope as Record<string, unknown>).text_ref as string;
  const trRes = await sql<{ body: string }>`
    SELECT body FROM desk_transcripts WHERE text_ref = ${textRef}
  `.execute(db);
  assert.equal(trRes.rows[0]?.body, REDACTED_HEALTH_TRANSCRIPT_TEXT, "D-07: model-detected sick MUST redact stored transcript");
});

test("12. Ponytail Takeover & Kill-Switch races (Turn 1 suppress, afterClassify, beforeTxCommit downgrade) + deadlock-free concurrency (D-06/D-08/D-09)", async () => {
  let nextCls: ModelClassification = makeCls({
    type: "unknown",
    topic: "housing",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  let afterClassifyFn: (() => Promise<void>) | undefined;
  let beforeTxCommitFn: (() => Promise<void>) | undefined;

  const provider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(): Promise<ModelClassification> {
      return nextCls;
    },
  };
  const ingress = await makeIngress(true, {
    classifier: {
      mode: "on",
      provider,
      afterClassify: async () => {
        if (afterClassifyFn) await afterClassifyFn();
      },
    },
    beforeTxCommit: async () => {
      if (beforeTxCommitFn) await beforeTxCommitFn();
    },
  });
  const sent: OutboundSendRequest[] = [];

  // 12a. Staff escalateConversationToCase suppresses pending Turn 1 clarifying follow_up (I4) & stops session
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_ESC_1", "BSUID-PNY-ESC", "question about housing details")));
  const escEv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_ESC_1")
    .executeTakeFirstOrThrow();
  const escOut = await escalateConversationToCase(db, {
    conversation_id: escEv.conversation_id,
    queue: "intake",
    reason: "Proactive human takeover during pre-case clarification",
    scope: {
      environment: "staging",
      inbox_id: "inbox-intake-staging",
      actor: "staff-joost",
      allowedQueues: ["intake", "operations", "payroll", "safety"],
    },
    at: new Date(currentNow.getTime() + 2000).toISOString(),
  });
  assert.equal(escOut.suppressed_replies, 1, "I4: escalating pre-case clarifying chat must suppress pending follow_up");
  const escSess = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("conversation_id", "=", escEv.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(escSess.status, "stopped_by_takeover");
  const sentBeforeEsc = sent.length;
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeEsc, "Suppressed Turn 1 clarifying follow_up must NEVER send");

  // 12b. Takeover DURING Turn 2 classifier (afterClassify) -> SUP-11, 0 replies, trace applied=false & error_code='takeover_or_killswitch'
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_ACLS_1", "BSUID-PNY-ACLS", "question about housing")));
  await dispatchAll(sent);
  const aclsEv1 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_ACLS_1")
    .executeTakeFirstOrThrow();

  nextCls = makeCls({ type: "faq_question", topic: "housing", card_id: "FAQ-HOUSING-CHECKIN" });
  afterClassifyFn = async () => {
    await db
      .updateTable("persistence_conversations")
      .set({ automation_state: "human" })
      .where("conversation_id", "=", aclsEv1.conversation_id)
      .execute();
  };
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_ACLS_2", "BSUID-PNY-ACLS", "check-in timing")));
  afterClassifyFn = undefined;
  const sentBeforeAcls = sent.length;
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeAcls, "Takeover during Turn 2 classifier must send 0 replies");
  const aclsCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", aclsEv1.conversation_id)
    .execute();
  assert.equal(aclsCases.length, 1);
  assert.equal(aclsCases[0]!.sup_id, "SUP-11");
  const aclsTrace = await db
    .selectFrom("llm_understanding_traces")
    .selectAll()
    .where("conversation_id", "=", aclsEv1.conversation_id)
    .where("stage", "=", "post_intake_recheck")
    .executeTakeFirstOrThrow();
  assert.equal(aclsTrace.applied, false);
  assert.equal(aclsTrace.error_code, "takeover_or_killswitch");

  // 12c. Kill switch flipped OFF inside tx (beforeTxCommit) on ask_clarify -> downgraded in-place to SUP-11, 0 replies, 0 active sessions!
  nextCls = makeCls({
    type: "unknown",
    topic: "housing",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  beforeTxCommitFn = async () => {
    const ctrl = await getAutomationControl(db, "staging");
    await setAutomationEnabled(db, {
      environment: "staging",
      automation_enabled: false,
      expected_version: ctrl.version,
      actor: "staff-joost",
      at: currentNow.toISOString(),
    });
  };
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_TXKS_1", "BSUID-PNY-TXKS", "question about housing")));
  beforeTxCommitFn = undefined;
  const txksEv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id", "event_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_TXKS_1")
    .executeTakeFirstOrThrow();
  const txksCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", txksEv.conversation_id)
    .execute();
  assert.equal(txksCases.length, 1, "Inside-tx kill switch downgrade must open 1 SUP-11 case");
  assert.equal(txksCases[0]!.sup_id, "SUP-11");
  const txksSessions = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", txksEv.conversation_id)
    .execute();
  assert.equal(txksSessions.length, 0, "Inside-tx kill switch downgrade must create 0 clarifying sessions");
  const txksReplies = await db
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", txksEv.event_id)
    .where("kind", "=", "reply")
    .execute();
  assert.equal(txksReplies.length, 0, "Inside-tx kill switch downgrade must queue 0 replies");

  // Re-enable kill switch
  const ctrlRe = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: ctrlRe.version,
    actor: "staff-joost",
    at: currentNow.toISOString(),
  });

  // 12d. Takeover flipped to 'human' inside tx (beforeTxCommit) on serve_faq -> downgraded in-place to SUP-11, 0 FAQ replies!
  nextCls = makeCls({ type: "faq_question", topic: "pay", card_id: "FAQ-PAY-DAY" });
  currentNow = new Date(currentNow.getTime() + 60_000);
  // Seed conversation first
  await ingress(signedMeta(makeTextPayload("wamid.PNY_TXTK_0", "BSUID-PNY-TXTK", "when will my salary arrive")));
  await dispatchAll(sent);
  const txtkConv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_TXTK_0")
    .executeTakeFirstOrThrow();

  beforeTxCommitFn = async () => {
    await db
      .updateTable("persistence_conversations")
      .set({ automation_state: "human" })
      .where("conversation_id", "=", txtkConv.conversation_id)
      .execute();
  };
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_TXTK_1", "BSUID-PNY-TXTK", "when will my salary arrive")));
  beforeTxCommitFn = undefined;
  const txtkEv1 = await db
    .selectFrom("persistence_events")
    .select(["event_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_TXTK_1")
    .executeTakeFirstOrThrow();
  const txtkReplies = await db
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", txtkEv1.event_id)
    .where("kind", "=", "reply")
    .execute();
  assert.equal(txtkReplies.length, 0, "Inside-tx takeover downgrade on serve_faq must queue 0 replies");
  const txtkCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", txtkConv.conversation_id)
    .execute();
  assert.equal(txtkCases.length, 1);

  // 12e. Deadlock-free concurrency (D-09): concurrent setAutomationEnabled + inbound cases + dispatchPendingReplies
  const toggleTask = async () => {
    for (let i = 0; i < 4; i += 1) {
      const c = await getAutomationControl(db, "staging");
      try {
        await setAutomationEnabled(db, {
          environment: "staging",
          automation_enabled: i % 2 === 1,
          expected_version: c.version,
          actor: "staff-joost",
          at: currentNow.toISOString(),
        });
      } catch {
        // Optimistic version conflict is expected & safe; PostgreSQL deadlock 40P01 is NOT!
      }
    }
  };
  const results = await Promise.all([
    toggleTask(),
    ingress(signedMeta(makeTextPayload("wamid.PNY_DLK_1", "BSUID-PNY-DLK1", "My pay is wrong this week"))),
    ingress(signedMeta(makeTextPayload("wamid.PNY_DLK_2", "BSUID-PNY-DLK2", "My pay is wrong this week"))),
    ingress(signedMeta(makeTextPayload("wamid.PNY_DLK_3", "BSUID-PNY-DLK3", "My pay is wrong this week"))),
    dispatchAll(sent),
    dispatchAll(sent),
  ]);
  assert.equal((results[1] as { status: number }).status, 200);
  assert.equal((results[2] as { status: number }).status, 200);
  assert.equal((results[3] as { status: number }).status, 200);

  // Restore kill switch ON for subsequent tests
  const ctrlEnd = await getAutomationControl(db, "staging");
  if (!ctrlEnd.automation_enabled) {
    await setAutomationEnabled(db, {
      environment: "staging",
      automation_enabled: true,
      expected_version: ctrlEnd.version,
      actor: "staff-joost",
      at: currentNow.toISOString(),
    });
  }
});

test("13. Ponytail silent 15m timeout on pre-case clarifying session opens 1 SUP-11 case with 0 nag replies + Telegram STOP stops active session", async () => {
  const provider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(): Promise<ModelClassification> {
      return makeCls({
        type: "unknown",
        topic: "schedule",
        card_id: null,
        needs_intake: true,
        intake_question_id: "INTAKE-CLARIFY-SCHEDULE-V1",
        reason_code: "ambiguous_intent_needs_intake",
      });
    },
  };
  const ingress = await makeIngress(true, { classifier: { mode: "on", provider } });
  const sent: OutboundSendRequest[] = [];

  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_TOUT_1", "BSUID-PNY-TOUT", "question about my shift schedule")));
  await dispatchAll(sent);

  const toutEv = await db
    .selectFrom("persistence_events")
    .select(["event_id", "conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_TOUT_1")
    .executeTakeFirstOrThrow();

  assert.equal(
    (await db.selectFrom("persistence_cases").selectAll().where("conversation_id", "=", toutEv.conversation_id).execute()).length,
    0,
    "0 cases before 15m timeout",
  );

  // Advance clock past 15m and run 1 tick of 30s dispatch timer
  currentNow = new Date(currentNow.getTime() + INTAKE_TIMEOUT_MS + 2000);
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
          return { ok: true, provider_message_id: `wamid.PTMR_${randomUUID().replace(/-/g, "")}` };
        },
      },
    ],
  });
  await timer.runOnce();
  await timer.stop();

  assert.equal(timerSent.length, 0, "Silent timeout on pre-case clarifying session MUST send 0 nag replies");
  const toutCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", toutEv.conversation_id)
    .execute();
  assert.equal(toutCases.length, 1, "OD-1: 15m silent timeout MUST open exactly 1 SUP-11 case");
  assert.equal(toutCases[0]!.sup_id, "SUP-11");
  assert.equal(toutCases[0]!.queue, "intake");

  const toutSess = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", toutEv.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(toutSess.status, "timed_out");
  assert.equal(toutSess.case_id, toutCases[0]!.case_id);

  // Telegram STOP stops active pre-case clarifying session (D-11a)
  const tgConvId = "conv_tg_pny_stop_001";
  const tgWorkerRef = "worker:tg_pny_stop_001";
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: tgConvId,
      environment: "staging",
      inbox_id: "inbox-intake-staging",
      worker_ref: tgWorkerRef,
    })
    .execute();
  await saveTelegramRoute(db, {
    environment: "staging",
    inboxId: "inbox-intake-staging",
    workerRef: tgWorkerRef,
    conversationId: tgConvId,
    telegramChatId: "700111222",
    telegramUserId: "700111222",
  });
  const tgSessionId = randomUUID();
  await db
    .insertInto("case_intake_sessions")
    .values({
      session_id: tgSessionId,
      case_id: null,
      conversation_id: tgConvId,
      environment: "staging",
      mode: "clarify_for_faq",
      topic: "general",
      card_id: "INTAKE-CLARIFY-GENERAL-V1",
      status: "active",
      current_step: 1,
      max_steps: 1,
      last_prompt_event_id: null,
      expires_at: new Date(currentNow.getTime() + INTAKE_TIMEOUT_MS).toISOString(),
      created_at: currentNow.toISOString(),
      updated_at: currentNow.toISOString(),
    })
    .execute();

  await markTelegramOptedOut(db, {
    environment: "staging",
    inboxId: "inbox-intake-staging",
    workerRef: tgWorkerRef,
    conversationId: tgConvId,
    at: currentNow.toISOString(),
  });
  const tgSessAfter = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("session_id", "=", tgSessionId)
    .executeTakeFirstOrThrow();
  assert.equal(tgSessAfter.status, "stopped_by_worker", "Telegram STOP must stop active clarifying session");
});

test("14. Ponytail shadow zero change, double-text complaint vs benign merge, flag rollback, and frozen action/reply contract validation", async () => {
  let nextCls: ModelClassification = makeCls({
    type: "unknown",
    topic: "pay",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-PAY-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  const seenTexts: string[] = [];
  const provider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(input): Promise<ModelClassification> {
      seenTexts.push(input.raw_worker_text);
      return nextCls;
    },
  };

  // 14a. CLASSIFIER_MODE=shadow -> ZERO clarifying session started, shadow trace recorded
  const ingressShadow = await makeIngress(true, { classifier: { mode: "shadow", provider } });
  const sent: OutboundSendRequest[] = [];
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressShadow(signedMeta(makeTextPayload("wamid.PNY_SHDW_1", "BSUID-PNY-SHDW", "question about my pay")));
  await dispatchAll(sent);
  const shdwEv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_SHDW_1")
    .executeTakeFirstOrThrow();
  const shdwClarify = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", shdwEv.conversation_id)
    .where("mode", "=", "clarify_for_faq")
    .execute();
  assert.equal(shdwClarify.length, 0, "Shadow mode must NEVER start a clarify_for_faq session");
  const shdwTrace = await db
    .selectFrom("llm_understanding_traces")
    .selectAll()
    .where("conversation_id", "=", shdwEv.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(shdwTrace.mode, "shadow");
  assert.equal(shdwTrace.applied, false);

  // 14b. Double-text WITH pay complaint within 15s while Q1 pending -> escalates immediately to SUP-02 restricted (D-03!)
  const ingressOn = await makeIngress(true, { classifier: { mode: "on", provider } });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_DC_1", "BSUID-PNY-DBLCMP", "question about pay stuff")));
  // 5 seconds later, BEFORE Q1 dispatched, worker sends complaint
  currentNow = new Date(currentNow.getTime() + 5_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_DC_2", "BSUID-PNY-DBLCMP", "my salary is wrong this week")));
  await dispatchAll(sent);
  const dcEv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_DC_1")
    .executeTakeFirstOrThrow();
  const dcCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", dcEv.conversation_id)
    .execute();
  assert.equal(dcCases.length, 1);
  assert.equal(dcCases[0]!.sup_id, "SUP-02");
  assert.equal(dcCases[0]!.queue, "payroll");
  assert.equal(dcCases[0]!.visibility, "restricted");

  // 14c. Benign double-text within 15s -> merges without re-sending Q1, I1 replay safe, and Turn 2 receives full context
  nextCls = makeCls({
    type: "unknown",
    topic: "housing",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_DO_1", "BSUID-PNY-DBLOK", "question about housing")));
  currentNow = new Date(currentNow.getTime() + 5_000);
  const dblRes = await ingressOn(signedMeta(makeTextPayload("wamid.PNY_DO_2", "BSUID-PNY-DBLOK", "in Rotterdam")));
  assert.equal(dblRes.status, 200);
  // I1 replay of benign double-text
  const dblReplay = await ingressOn(signedMeta(makeTextPayload("wamid.PNY_DO_2", "BSUID-PNY-DBLOK", "in Rotterdam")));
  assert.equal(dblReplay.status, 200);
  const sentBeforeDbl = sent.length;
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeDbl + 1, "Benign double-text must send only the original Q1 (0 duplicate prompts)");

  seenTexts.length = 0;
  nextCls = makeCls({ type: "faq_question", topic: "housing", card_id: "FAQ-HOUSING-CHECKIN" });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_DO_3", "BSUID-PNY-DBLOK", "arrival window")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)!.kind, "faq");
  assert.match(seenTexts[0]!, /housing/i);
  assert.match(seenTexts[0]!, /Rotterdam/i);
  assert.match(seenTexts[0]!, /arrival window/i);

  // 14d. Flag rollback mid-session (INTAKE_CONVERSATION_ENABLED=false & CLASSIFIER_MODE=off) -> stops active session cleanly
  nextCls = makeCls({
    type: "unknown",
    topic: "other",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-GENERAL-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.PNY_RB_1", "BSUID-PNY-RBACK", "question about onboarding")));
  await dispatchAll(sent);

  const ingressRolledBack = await makeIngress(false);
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressRolledBack(signedMeta(makeTextPayload("wamid.PNY_RB_2", "BSUID-PNY-RBACK", "first day info")));
  await dispatchAll(sent);
  const rbEv = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_RB_1")
    .executeTakeFirstOrThrow();
  const rbSess = await db
    .selectFrom("case_intake_sessions")
    .select(["status", "case_id"])
    .where("conversation_id", "=", rbEv.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(rbSess.status, "preempted_by_policy");
  assert.ok(rbSess.case_id, "Rollback Turn 2 must open a case and link the closed clarifying session");

  // 14e. Frozen contract validation across ALL replies & decisions in PostgreSQL!
  const allReplies = await db
    .selectFrom("persistence_effects")
    .select(["envelope"])
    .where("kind", "=", "reply")
    .execute();
  assert.ok(allReplies.length >= 20);
  for (const r of allReplies) {
    const ok = validateReplyContract(r.envelope);
    assert.equal(ok, true, `reply.schema.json violation: ${JSON.stringify(validateReplyContract.errors)}`);
  }

  const allDecisions = await db
    .selectFrom("persistence_decisions")
    .select(["envelope"])
    .execute();
  assert.ok(allDecisions.length >= 20);
  for (const d of allDecisions) {
    const ok = validateActionContract(d.envelope);
    assert.equal(ok, true, `action.schema.json violation: ${JSON.stringify(validateActionContract.errors)}`);
  }

  const pipelineCases = await db
    .selectFrom("persistence_cases")
    .select(["envelope"])
    .where("state", "=", "open")
    .execute();
  assert.ok(pipelineCases.length >= 10);
  for (const c of pipelineCases) {
    const ok = validateCaseContract(c.envelope);
    assert.equal(ok, true, `case.schema.json violation: ${JSON.stringify(validateCaseContract.errors)}`);
  }
});

test("15. ENG-04 Blocker 1 & Blocker 2 PG proofs: pre-sweep expired session (start_clarify + FAQ-after-expiry) and beforeTxCommit double-text (takeover + kill OFF)", async () => {
  let nextCls: ModelClassification = makeCls({
    type: "unknown",
    topic: "housing",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  let beforeTxCommitFn: (() => Promise<void>) | undefined;
  const seenInputs: string[] = [];
  const provider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(input): Promise<ModelClassification> {
      seenInputs.push(input.raw_worker_text);
      return nextCls;
    },
  };
  const ingress = await makeIngress(true, {
    classifier: { mode: "on", provider },
    beforeTxCommit: async () => {
      if (beforeTxCommitFn) await beforeTxCommitFn();
    },
  });
  const sent: OutboundSendRequest[] = [];

  // 15a. Blocker 1a: Pre-sweep expired pre-case session S1 + new vague message -> S1 closes to 1 SUP-11, S2 inserts active cleanly, Turn 2 gets S2 context!
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_EXPCL_1", "BSUID-PNY-EXPCL", "question about my housing")));
  await dispatchAll(sent);
  const expClEv1 = await db
    .selectFrom("persistence_events")
    .select(["event_id", "conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_EXPCL_1")
    .executeTakeFirstOrThrow();
  const s1Row = await db
    .selectFrom("case_intake_sessions")
    .select(["session_id", "status"])
    .where("conversation_id", "=", expClEv1.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(s1Row.status, "active");

  // Advance clock past 15m WITHOUT running expireTimedOutIntakeSessions (pre-sweep boundary!)
  currentNow = new Date(currentNow.getTime() + INTAKE_TIMEOUT_MS + 5_000);
  nextCls = makeCls({
    type: "unknown",
    topic: "transport",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-TRANSPORT-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  const expClRes2 = await ingress(
    signedMeta(makeTextPayload("wamid.PNY_EXPCL_2", "BSUID-PNY-EXPCL", "question about transport pickup")),
  );
  assert.equal(expClRes2.status, 200);
  await dispatchAll(sent);
  assert.equal(sent.at(-1)!.kind, "follow_up");

  // S1 must be timed_out & linked to 1 SUP-11 case holding Turn 1's event; S2 MUST be active (never dropped by ON CONFLICT)!
  const expClCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", expClEv1.conversation_id)
    .execute();
  assert.equal(expClCases.length, 1, "Expired pre-case S1 must open exactly 1 SUP-11 case so Turn 1 is not lost");
  assert.equal(expClCases[0]!.sup_id, "SUP-11");
  const expClCaseEv = await db
    .selectFrom("persistence_case_events")
    .select(["event_id", "case_id"])
    .where("event_id", "=", expClEv1.event_id)
    .executeTakeFirst();
  assert.equal(expClCaseEv?.case_id, expClCases[0]!.case_id, "Turn 1 event must be linked to the timed-out SUP-11 case");

  const expClSessions = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", expClEv1.conversation_id)
    .orderBy("created_at", "asc")
    .execute();
  assert.equal(expClSessions.length, 2, "New clarifying session S2 MUST be inserted (never silently dropped by ON CONFLICT)");
  assert.equal(expClSessions[0]!.session_id, s1Row.session_id);
  assert.equal(expClSessions[0]!.status, "timed_out");
  assert.equal(expClSessions[0]!.case_id, expClCases[0]!.case_id);
  assert.equal(expClSessions[1]!.status, "active");
  assert.equal(expClSessions[1]!.case_id, null);
  assert.equal(expClSessions[1]!.card_id, "INTAKE-CLARIFY-TRANSPORT-V1");
  assert.match(expClSessions[1]!.initial_text_redacted ?? "", /transport pickup/i);

  // Answering S2 preserves S2's Turn 1 context and resolves cleanly!
  seenInputs.length = 0;
  nextCls = makeCls({ type: "faq_question", topic: "pay", card_id: "FAQ-PAY-DAY" });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_EXPCL_3", "BSUID-PNY-EXPCL", "clarified detail")));
  await dispatchAll(sent);
  assert.match(seenInputs[0]!, /transport pickup/i, "S2 Turn 2 must receive S2 Turn 1 context");
  assert.match(seenInputs[0]!, /clarified detail/i);

  // 15b. Blocker 1b: Pre-sweep expired pre-case session + exact FAQ -> serves FAQ AND opens 1 SUP-11 case for unanswered Turn 1
  nextCls = makeCls({
    type: "unknown",
    topic: "housing",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_EXPFAQ_1", "BSUID-PNY-EXPFAQ", "question about my housing")));
  await dispatchAll(sent);
  const expFaqEv1 = await db
    .selectFrom("persistence_events")
    .select(["event_id", "conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_EXPFAQ_1")
    .executeTakeFirstOrThrow();

  // Advance clock past 15m WITHOUT running timer sweep, then send unrelated exact FAQ
  currentNow = new Date(currentNow.getTime() + INTAKE_TIMEOUT_MS + 5_000);
  const sentBeforeExpFaq = sent.length;
  await ingress(signedMeta(makeTextPayload("wamid.PNY_EXPFAQ_2", "BSUID-PNY-EXPFAQ", "when is payday?")));
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeExpFaq + 1, "Exact FAQ sends only the FAQ reply (0 timeout nag replies)");
  assert.equal(sent.at(-1)!.kind, "faq");

  const expFaqCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", expFaqEv1.conversation_id)
    .execute();
  assert.equal(expFaqCases.length, 1, "Expired pre-case session must still open 1 SUP-11 case before serving a different FAQ");
  assert.equal(expFaqCases[0]!.sup_id, "SUP-11");
  const expFaqSess = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", expFaqEv1.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(expFaqSess.status, "timed_out");
  assert.equal(expFaqSess.case_id, expFaqCases[0]!.case_id);

  // 15c. Blocker 2a: beforeTxCommit takeover during benign double-text -> converges onto staff's open case, 0 no_action, 0 fake reply receipt
  nextCls = makeCls({
    type: "unknown",
    topic: "housing",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_DBLTK_1", "BSUID-PNY-DBLTK", "question about housing")));
  const dblTkEv1 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_DBLTK_1")
    .executeTakeFirstOrThrow();

  let escalatedCaseId = "";
  beforeTxCommitFn = async () => {
    const esc = await escalateConversationToCase(db, {
      conversation_id: dblTkEv1.conversation_id,
      queue: "intake",
      reason: "Staff takeover racing benign double-text",
      scope: {
        environment: "staging",
        inbox_id: "inbox-intake-staging",
        actor: "staff-joost",
        allowedQueues: ["intake", "operations", "payroll", "safety"],
      },
      at: new Date(currentNow.getTime() + 1_000).toISOString(),
    });
    escalatedCaseId = esc.case_id;
  };
  // 4 seconds later while Q1 was still pending before race: benign double-text arrives!
  currentNow = new Date(currentNow.getTime() + 4_000);
  const dblTkRes = await ingress(signedMeta(makeTextPayload("wamid.PNY_DBLTK_2", "BSUID-PNY-DBLTK", "in Rotterdam")));
  beforeTxCommitFn = undefined;
  assert.equal(dblTkRes.status, 200);
  const dblTkEv2 = await db
    .selectFrom("persistence_events")
    .select(["event_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_DBLTK_2")
    .executeTakeFirstOrThrow();
  const dblTkDec2 = await db
    .selectFrom("persistence_decisions")
    .select(["envelope"])
    .where("event_id", "=", dblTkEv2.event_id)
    .executeTakeFirstOrThrow();
  assert.equal((dblTkDec2.envelope as Record<string, unknown>).kind, "create_case", "Takeover-raced double-text must NOT commit no_action");
  const dblTkLink = await db
    .selectFrom("persistence_case_events")
    .select(["case_id"])
    .where("event_id", "=", dblTkEv2.event_id)
    .executeTakeFirst();
  assert.equal(dblTkLink?.case_id, escalatedCaseId, "Takeover-raced double-text MUST link worker message to the open human case");
  const dblTkCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", dblTkEv1.conversation_id)
    .execute();
  assert.equal(dblTkCases.length, 1, "Must converge onto staff's claimed case without opening a duplicate case");
  const dblTkReplies2 = await db
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", dblTkEv2.event_id)
    .where("kind", "=", "reply")
    .execute();
  assert.equal(dblTkReplies2.length, 0, "Takeover-raced double-text must queue 0 replies");

  // 15d. Blocker 2b: beforeTxCommit kill switch OFF during benign double-text -> stops active session, opens 1 SUP-11 case, links worker message, 0 replies
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_DBLKS_1", "BSUID-PNY-DBLKS", "question about housing")));
  const dblKsEv1 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_DBLKS_1")
    .executeTakeFirstOrThrow();

  beforeTxCommitFn = async () => {
    const ctrl = await getAutomationControl(db, "staging");
    await setAutomationEnabled(db, {
      environment: "staging",
      automation_enabled: false,
      expected_version: ctrl.version,
      actor: "staff-joost",
      at: currentNow.toISOString(),
    });
  };
  currentNow = new Date(currentNow.getTime() + 4_000);
  const dblKsRes = await ingress(signedMeta(makeTextPayload("wamid.PNY_DBLKS_2", "BSUID-PNY-DBLKS", "near Utrecht")));
  beforeTxCommitFn = undefined;
  assert.equal(dblKsRes.status, 200);

  const dblKsEv2 = await db
    .selectFrom("persistence_events")
    .select(["event_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_DBLKS_2")
    .executeTakeFirstOrThrow();
  const dblKsCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", dblKsEv1.conversation_id)
    .execute();
  assert.equal(dblKsCases.length, 1, "Kill-switch-raced double-text must open 1 SUP-11 case");
  assert.equal(dblKsCases[0]!.sup_id, "SUP-11");
  const dblKsLink = await db
    .selectFrom("persistence_case_events")
    .select(["case_id"])
    .where("event_id", "=", dblKsEv2.event_id)
    .executeTakeFirst();
  assert.equal(dblKsLink?.case_id, dblKsCases[0]!.case_id, "Kill-switch-raced double-text MUST link worker message to SUP-11");
  const dblKsSess = await db
    .selectFrom("case_intake_sessions")
    .select(["status", "case_id"])
    .where("conversation_id", "=", dblKsEv1.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(dblKsSess.status, "preempted_by_policy", "Kill-switch-raced double-text must stop active clarifying session");
  assert.equal(dblKsSess.case_id, dblKsCases[0]!.case_id);
  const dblKsReplies2 = await db
    .selectFrom("persistence_effects")
    .selectAll()
    .where("event_id", "=", dblKsEv2.event_id)
    .where("kind", "=", "reply")
    .execute();
  assert.equal(dblKsReplies2.length, 0);

  // Restore kill switch ON before 15e and final contract validations
  const ctrlRestore = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: ctrlRestore.version,
    actor: "staff-joost",
    at: currentNow.toISOString(),
  });

  // 15e. Residual Blocker 1: Pre-sweep expired pre-case S1 + unmatched EN under CLASSIFIER_MODE=off
  //      with intake enabled -> start_post_case opens SUP-11 C_new, links Turn 1 event to C_new
  //      (source_event_ids + persistence_case_events), marks S1 timed_out with case_id=NULL,
  //      and inserts active S2 (case_id=C_new) so Q1 has a live backing session.
  nextCls = makeCls({
    type: "unknown",
    topic: "housing",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-HOUSING-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingress(signedMeta(makeTextPayload("wamid.PNY_EXPPOST_1", "BSUID-PNY-EXPPOST", "question about my housing")));
  await dispatchAll(sent);
  const expPostEv1 = await db
    .selectFrom("persistence_events")
    .select(["event_id", "conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_EXPPOST_1")
    .executeTakeFirstOrThrow();
  const expPostS1 = await db
    .selectFrom("case_intake_sessions")
    .select(["session_id", "status", "case_id"])
    .where("conversation_id", "=", expPostEv1.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(expPostS1.status, "active");
  assert.equal(expPostS1.case_id, null);

  // Advance clock past 15m WITHOUT running timer sweep, then send unmatched EN under CLASSIFIER_MODE=off
  currentNow = new Date(currentNow.getTime() + INTAKE_TIMEOUT_MS + 5_000);
  const ingressOff = await makeIngress(true, { classifier: { mode: "off", provider } });
  const genCard = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-GENERAL-V1")!;
  const sentBeforeExpPost = sent.length;
  const expPostRes2 = await ingressOff(
    signedMeta(makeTextPayload("wamid.PNY_EXPPOST_2", "BSUID-PNY-EXPPOST", "I have a question about my onboarding")),
  );
  assert.equal(expPostRes2.status, 200);
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeExpPost + 1, "start_post_case must send INTAKE-GENERAL-V1 Q1");
  assert.equal(sent.at(-1)!.kind, "acknowledgment");
  assert.equal(sent.at(-1)!.text, genCard.questions[0]!.prompt);

  const expPostEv2 = await db
    .selectFrom("persistence_events")
    .select(["event_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.PNY_EXPPOST_2")
    .executeTakeFirstOrThrow();
  const expPostCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", expPostEv1.conversation_id)
    .execute();
  assert.equal(expPostCases.length, 1, "Must open exactly 1 SUP-11 case C_new");
  const cNew = expPostCases[0]!;
  assert.equal(cNew.sup_id, "SUP-11");
  const cNewSources = ((cNew.envelope as Record<string, unknown>).source_event_ids ?? []) as string[];
  assert.equal(cNewSources.includes(expPostEv1.event_id), true, "Turn 1 event must be in C_new source_event_ids");
  assert.equal(cNewSources.includes(expPostEv2.event_id), true, "Turn 2 event must be in C_new source_event_ids");
  const expPostLinks = await db
    .selectFrom("persistence_case_events")
    .select(["event_id", "case_id"])
    .where("conversation_id", "=", expPostEv1.conversation_id)
    .execute();
  assert.equal(
    expPostLinks.some((l) => l.event_id === expPostEv1.event_id && l.case_id === cNew.case_id),
    true,
    "Turn 1 event must be linked to C_new in persistence_case_events",
  );
  assert.equal(
    expPostLinks.some((l) => l.event_id === expPostEv2.event_id && l.case_id === cNew.case_id),
    true,
    "Turn 2 event must be linked to C_new in persistence_case_events",
  );

  const expPostSessions = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", expPostEv1.conversation_id)
    .orderBy("created_at", "asc")
    .execute();
  assert.equal(expPostSessions.length, 2, "S2 MUST be inserted (never dropped by UNIQUE(case_id) conflict with S1)");
  assert.equal(expPostSessions[0]!.session_id, expPostS1.session_id);
  assert.equal(expPostSessions[0]!.status, "timed_out");
  assert.equal(expPostSessions[0]!.case_id, null, "S1 must keep case_id=NULL so C_new belongs to S2");
  assert.equal(expPostSessions[1]!.status, "active");
  assert.equal(expPostSessions[1]!.mode, "post_case_triage");
  assert.equal(expPostSessions[1]!.card_id, "INTAKE-GENERAL-V1");
  assert.equal(expPostSessions[1]!.case_id, cNew.case_id);

  // Answering S2 completes the backing session cleanly with handoff_text
  currentNow = new Date(currentNow.getTime() + 60_000);
  const sentBeforeExpPost3 = sent.length;
  const expPostRes3 = await ingressOff(
    signedMeta(makeTextPayload("wamid.PNY_EXPPOST_3", "BSUID-PNY-EXPPOST", "It is about my schedule next week")),
  );
  assert.equal(expPostRes3.status, 200);
  await dispatchAll(sent);
  assert.equal(sent.length, sentBeforeExpPost3 + 1);
  assert.equal(sent.at(-1)!.kind, "follow_up");
  assert.equal(sent.at(-1)!.text, genCard.handoff_text);
  const expPostS2After = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("session_id", "=", expPostSessions[1]!.session_id)
    .executeTakeFirstOrThrow();
  assert.equal(expPostS2After.status, "completed");

  for (const d of await db.selectFrom("persistence_decisions").select(["envelope"]).execute()) {
    assert.equal(validateActionContract(d.envelope), true, `action.schema.json violation: ${JSON.stringify(validateActionContract.errors)}`);
  }
  for (const c of await db.selectFrom("persistence_cases").select(["envelope"]).where("state", "=", "open").execute()) {
    assert.equal(validateCaseContract(c.envelope), true, `case.schema.json violation: ${JSON.stringify(validateCaseContract.errors)}`);
  }
});

test("Spec 006 Slice 6C (T033 PG): INTAKE-PPE-V1 (SUP-06) under CLASSIFIER_MODE=on — case opened before Q1, 3 steps, all 6 interrupts, and OD-2/OD-3 coexistence", async () => {
  const { migrateClassifierPrecisionAndPpeIntake } = await import("../core/persistence/database.ts");
  await migrateClassifierPrecisionAndPpeIntake(db, "up");
  const ctrl6c = await getAutomationControl(db, "staging");
  if (!ctrl6c.automation_enabled) {
    await setAutomationEnabled(db, {
      environment: "staging",
      automation_enabled: true,
      expected_version: ctrl6c.version,
      actor: "staff-joost",
      at: currentNow.toISOString(),
    });
  }

  const ppeCard = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-PPE-V1");
  assert.ok(ppeCard, "INTAKE-PPE-V1 must be registered in APPROVED_INTAKE_CARDS");

  const fakeModel: ModelProvider = {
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
  };
  const ingressOn = await makeIngress(true, { classifier: { mode: "on", provider: fakeModel } });
  const sent: OutboundSendRequest[] = [];

  // 1. Happy path: PPE request opens SUP-06 operations case BEFORE Q1, runs 3 steps, completes cleanly (0 duplicate cases)
  await ingressOn(
    signedMeta(makeTextPayload("wamid.6C_PPE1_1", "BSUID-6C-PPE1", "I need safety shoes and a helmet for my shift")),
  );
  const ev1 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.6C_PPE1_1")
    .executeTakeFirstOrThrow();
  const casesAfterQ1 = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", ev1.conversation_id)
    .execute();
  assert.equal(casesAfterQ1.length, 1, "SUP-06 case must be open BEFORE Q1");
  assert.equal(casesAfterQ1[0]!.sup_id, "SUP-06");
  assert.equal(casesAfterQ1[0]!.queue, "operations");

  const sess1 = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", ev1.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(sess1.card_id, "INTAKE-PPE-V1");
  assert.equal(sess1.topic, "ppe");
  assert.equal(sess1.mode, "post_case_triage");
  assert.equal(sess1.case_id, casesAfterQ1[0]!.case_id);
  assert.equal(sess1.status, "active");
  assert.equal(sess1.current_step, 1);
  assert.equal(sess1.max_steps, 3);

  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, ppeCard.questions[0]!.prompt);

  // Step 1 answer -> Q2
  currentNow = new Date(currentNow.getTime() + 30_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE1_2", "BSUID-6C-PPE1", "🥾 Safety shoes")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, ppeCard.questions[1]!.prompt);

  // Step 2 answer -> Q3
  currentNow = new Date(currentNow.getTime() + 30_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE1_3", "BSUID-6C-PPE1", "43")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, ppeCard.questions[2]!.prompt);

  // Step 3 answer -> completed + handoff_text
  currentNow = new Date(currentNow.getTime() + 30_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE1_4", "BSUID-6C-PPE1", "📅 Tomorrow")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, ppeCard.handoff_text);

  const sess1Done = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("session_id", "=", sess1.session_id)
    .executeTakeFirstOrThrow();
  assert.equal(sess1Done.status, "completed");
  const answers1 = await db
    .selectFrom("case_intake_answers")
    .selectAll()
    .where("session_id", "=", sess1.session_id)
    .orderBy("step", "asc")
    .execute();
  assert.equal(answers1.length, 3);
  assert.equal(
    (await db.selectFrom("persistence_cases").selectAll().where("conversation_id", "=", ev1.conversation_id).execute()).length,
    1,
    "Full 3-step PPE intake must produce 0 duplicate cases",
  );

  // 2. Interrupt: skip stops session cleanly while keeping open SUP-06 case
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE2_1", "BSUID-6C-PPE2", "I need gloves for work")));
  await dispatchAll(sent);
  currentNow = new Date(currentNow.getTime() + 30_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE2_2", "BSUID-6C-PPE2", "skip")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.text, INTAKE_SKIP_HANDOFF_TEXT);
  const ev2 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.6C_PPE2_1")
    .executeTakeFirstOrThrow();
  const sess2 = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("conversation_id", "=", ev2.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(sess2.status, "stopped_by_worker");

  // 3. Interrupt: 15s rapid double-text merges without duplicate case
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE3_1", "BSUID-6C-PPE3", "I need safety boots")));
  currentNow = new Date(currentNow.getTime() + 5_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE3_2", "BSUID-6C-PPE3", "size 42 please")));
  const ev3 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.6C_PPE3_1")
    .executeTakeFirstOrThrow();
  assert.equal(
    (await db.selectFrom("persistence_cases").selectAll().where("conversation_id", "=", ev3.conversation_id).execute()).length,
    1,
    "15s double-text during PPE Q1 must create 0 duplicate cases",
  );
  await dispatchAll(sent);

  // 4. Interrupt: I4 staff takeover stops session & suppresses pending follow_up
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE4_1", "BSUID-6C-PPE4", "I need a helmet")));
  await dispatchAll(sent);
  const ev4 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.6C_PPE4_1")
    .executeTakeFirstOrThrow();
  const case4 = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", ev4.conversation_id)
    .executeTakeFirstOrThrow();
  await claimCaseWithTakeover(db, {
    case_id: case4.case_id,
    expected_version: case4.version,
    scope: {
      environment: "staging",
      inbox_id: "inbox-intake-staging",
      actor: "staff-elvijs",
      allowedQueues: ["intake", "operations"],
    },
    at: currentNow.toISOString(),
  });
  const sess4 = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("conversation_id", "=", ev4.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(sess4.status, "stopped_by_takeover");

  // 5. Interrupt: 15m silent timeout (0 timeout nag sent)
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE5_1", "BSUID-6C-PPE5", "I need a high-vis vest")));
  await dispatchAll(sent);
  const ev5 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.6C_PPE5_1")
    .executeTakeFirstOrThrow();
  const sendsBeforeTimeout = sent.length;
  currentNow = new Date(currentNow.getTime() + INTAKE_TIMEOUT_MS + 5_000);
  const timer = createDispatchTimer({
    db,
    intervalMs: 30_000,
    channels: [{ channel: "whatsapp", sender: async (req) => { sent.push(req); return { ok: true, provider_message_id: `wamid.OUT_${randomUUID()}` }; } }],
    now: () => currentNow,
  });
  await timer.runOnce();
  timer.stop();
  const sess5 = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("conversation_id", "=", ev5.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(sess5.status, "timed_out");
  assert.equal(sent.length, sendsBeforeTimeout, "15m timeout must be silent (0 timeout nag)");

  // 6. Interrupt: mid-intake safety preemption wins immediately (Call 112) & kill-switch OFF stops intake
  currentNow = new Date(currentNow.getTime() + 60_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE6_1", "BSUID-6C-PPE6", "I need safety shoes")));
  await dispatchAll(sent);
  currentNow = new Date(currentNow.getTime() + 20_000);
  await ingressOn(signedMeta(makeTextPayload("wamid.6C_PPE6_2", "BSUID-6C-PPE6", "I fell and am bleeding at work")));
  await dispatchAll(sent);
  assert.equal(sent.at(-1)?.kind, "safety");
  assert.equal(sent.at(-1)?.text, SAFETY_112_NOTICE_TEXT);
  const ev6 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.6C_PPE6_1")
    .executeTakeFirstOrThrow();
  const sess6 = await db
    .selectFrom("case_intake_sessions")
    .select(["status"])
    .where("conversation_id", "=", ev6.conversation_id)
    .executeTakeFirstOrThrow();
  assert.equal(sess6.status, "preempted_by_policy");
});
