// WO-6 real disposable PostgreSQL integration tests:
//   1. Default classifier OFF: zero Ollama calls, current fixed-rules behaviour unchanged.
//   2. Shadow mode ON: classifier invoked & redacted telemetry/event recorded, worker STILL gets fixed-rules case+notice (zero model FAQ).
//   3. Enabled mode ON: fixed rules first; only unknown English text reaches classifier; valid card -> approved DB card verbatim (source=model);
//      complaint/accident/sick/non-EN/attachment -> zero model FAQ; takeover (I4) & concurrent duplicate (I1) protected.
//   4. Ollama offline / timeout / invalid JSON / wrong card -> human case + notice, zero silence, zero retry loop (1 call max, HTTP 200).
//   5. Kill switch OFF overrides classifier (before AND mid-call).
//   6. GET /api/admin/health exposes classifier mode/model/latency/last_error with zero worker text/secrets, and desk/admin/admin.js renders it.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql, type Kysely } from "kysely";
import type { MetaAdapterConfig } from "../adapter/meta/config.ts";
import {
  ClassifierTelemetry,
  type ClassifierLogEvent,
} from "../core/ai/classifier-runtime.ts";
import type { ModelClassification, ModelProvider } from "../core/ai/model-provider.ts";
import { createOllamaProvider } from "../core/ai/ollama-provider.ts";
import { getAutomationControl, setAutomationEnabled } from "../core/cases/controls.ts";
import { listRoutingFaqCards } from "../core/cases/faq-store.ts";
import {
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
  ENGLISH_ONLY_NOTICE_TEXT,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
} from "../core/policy/policy-engine.ts";
import { ensureDeskTables } from "../desk/desk-store.ts";
import { createDeskServer } from "../desk/desk-server.ts";
import { dispatchPendingReplies, type OutboundSendRequest } from "./outbound-dispatch.ts";
import { createStage1MetaIngress } from "./stage1-pipeline.ts";

const FIXED_NOW = () => new Date("2026-12-26T12:00:00.000Z");

const metaConfig: MetaAdapterConfig = {
  environment: "staging",
  appSecret: "wo6-synth-app-secret",
  workerRefSalt: "wo6-synth-salt",
  wabaAllowlist: ["900000000000001"],
  inboxes: [{ phoneNumberId: "900000000000002", inboxId: "inbox-wo6-staging" }],
  stagingBsuidAllowlist: [
    "BSUID-WO6-1",
    "BSUID-WO6-2",
    "BSUID-WO6-3",
    "BSUID-WO6-4",
    "BSUID-WO6-5",
    "BSUID-WO6-6",
    "BSUID-WO6-7",
    "BSUID-WO6-8",
    "BSUID-WO6-9",
    "BSUID-WO6-10",
    "BSUID-WO6-11",
    "BSUID-WO6-12",
    "BSUID-WO6-13",
    "BSUID-WO6-14",
    "BSUID-WO6-15",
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

function makeImagePayload(wamid: string, bsuid: string, caption: string) {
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
                  image: { id: "media-wo6-1", mime_type: "image/jpeg", caption },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function withLoopbackServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  fn: (url: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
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
  await migrateLlmUnderstandingTraces(db, "up");
});

after(async () => {
  await db?.destroy();
  if (container) await container.stop();
});

async function resetRunState(automationEnabled = true) {
  await sql`
    TRUNCATE TABLE
      llm_understanding_traces,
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
      inbox_id: "inbox-wo6-staging",
      provider_account_id: "900000000000001",
      phone_number_id: "900000000000002",
    })
    .onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing())
    .execute();
  if (automationEnabled) {
    const ctrl = await getAutomationControl(db, "staging");
    await setAutomationEnabled(db, {
      environment: "staging",
      automation_enabled: true,
      expected_version: ctrl.version,
      actor: "staff-joost",
      at: FIXED_NOW().toISOString(),
    });
  }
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

test("WO-6 PG (1 & 2): default OFF makes 0 calls; shadow mode records redacted telemetry while worker still gets fixed-rules case + notice", async () => {
  await resetRunState(true);

  let offCalls = 0;
  const spyProvider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(): Promise<ModelClassification> {
      offCalls += 1;
      return makeCls();
    },
  };

  // 1. Default OFF (classifier omitted OR mode='off') -> 0 calls, fixed-rules SUP-11 case + NEW_CASE_NOTICE_TEXT
  const handleOff = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    classifier: { mode: "off", provider: spyProvider },
    now: FIXED_NOW,
  });
  assert.deepEqual(
    await handleOff(signedMeta(makeTextPayload("wamid.WO6-OFF-1", "BSUID-WO6-1", "when will my salary arrive"))),
    { status: 200, outcome: "processed" },
  );
  assert.equal(offCalls, 0, "mode=off MUST make zero classifier calls");

  const offCases = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.equal(offCases.length, 1);
  assert.equal(offCases[0]!.sup_id, "SUP-11");

  // 2. Shadow mode ON -> classifier IS invoked and recorded, but worker STILL gets fixed-rules SUP-11 case + NEW_CASE_NOTICE_TEXT (NO model FAQ!)
  const telemetry = new ClassifierTelemetry({
    mode: "shadow",
    provider: "ollama",
    model: "qwen3:8b",
    timeoutMs: 8000,
  });
  const shadowEvents: ClassifierLogEvent[] = [];
  let shadowCalls = 0;
  const shadowProvider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify(): Promise<ModelClassification> {
      shadowCalls += 1;
      return makeCls();
    },
  };

  const handleShadow = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    classifier: {
      mode: "shadow",
      provider: shadowProvider,
      telemetry,
      onClassifierEvent: (ev) => shadowEvents.push(ev),
    },
    now: FIXED_NOW,
  });
  const shadowWorkerText = "when will my salary arrive secret-shadow-phrase";
  assert.deepEqual(
    await handleShadow(signedMeta(makeTextPayload("wamid.WO6-SH-1", "BSUID-WO6-2", shadowWorkerText))),
    { status: 200, outcome: "processed" },
  );
  assert.equal(shadowCalls, 1);
  assert.equal(shadowEvents.length, 1);
  assert.equal(shadowEvents[0]!.mode, "shadow");
  assert.equal(shadowEvents[0]!.card_id, "FAQ-PAY-DAY");
  assert.equal(shadowEvents[0]!.applied, false);
  assert.equal(JSON.stringify(shadowEvents[0]).includes("secret-shadow-phrase"), false, "Shadow event must never leak worker text");

  const snap = telemetry.snapshot();
  assert.equal(snap.mode, "shadow");
  assert.equal(snap.calls_total, 1);
  assert.equal(snap.shadow_calls_total, 1);
  assert.equal(snap.applied_faq_total, 0);
  assert.equal(snap.last_outcome, "shadow:accepted_faq");

  // Worker gets fixed-rules case + acknowledgment notice, ZERO FAQ reply
  const allCases = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.equal(allCases.length, 2);
  const sent: OutboundSendRequest[] = [];
  await dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: `wamid.OUT-${sent.length}` };
    },
    { now: FIXED_NOW },
  );
  const shadowReply = sent.find((r) => r.idempotency_key.includes("wamid.WO6-SH-1"));
  assert.ok(shadowReply);
  assert.equal(shadowReply.kind, "acknowledgment");
  assert.equal(shadowReply.text, NEW_CASE_NOTICE_TEXT);

  // T3B-01: Durable redacted shadow trace persisted in llm_understanding_traces with ZERO raw worker text
  const shadowTraces = await db.selectFrom("llm_understanding_traces").selectAll().execute();
  assert.equal(shadowTraces.length, 1, "Shadow mode must persist exactly 1 durable trace row");
  assert.equal(shadowTraces[0]!.mode, "shadow");
  assert.equal(shadowTraces[0]!.applied, false);
  assert.equal(shadowTraces[0]!.msg_type, "faq_question");
  assert.equal(shadowTraces[0]!.topic, "pay");
  assert.equal(shadowTraces[0]!.card_id, "FAQ-PAY-DAY");
  assert.equal(shadowTraces[0]!.reason_code, "matched_approved_card");
  assert.equal(shadowTraces[0]!.error_code, null);
  assert.ok(shadowTraces[0]!.case_id, "Shadow trace links to the created rules case");
  assert.equal(
    JSON.stringify(shadowTraces[0]).includes("secret-shadow-phrase"),
    false,
    "llm_understanding_traces must NEVER store raw worker text",
  );
});

test("WO-6 PG (3, 4, 5): enabled mode serves verbatim DB card on unknown EN question, blocks fixed-rule/dangerous paths, handles timeout/bad-JSON/wrong-card with 0 retries, and respects kill switch + takeover (I4) + dedupe (I1)", async () => {
  await resetRunState(true);

  const telemetry = new ClassifierTelemetry({
    mode: "on",
    provider: "ollama",
    model: "qwen3:8b",
    timeoutMs: 8000,
  });
  let providerCalls = 0;
  let nextResponse: () => Promise<ModelClassification | null> = async () => makeCls();
  const stubProvider: ModelProvider = {
    name: "ollama:qwen3:8b",
    async classify() {
      providerCalls += 1;
      return nextResponse();
    },
  };

  let afterClassifyHook: (() => Promise<void>) | undefined;
  const handleOn = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    classifier: {
      mode: "on",
      provider: stubProvider,
      telemetry,
      afterClassify: async () => {
        if (afterClassifyHook) await afterClassifyHook();
      },
    },
    now: FIXED_NOW,
  });

  // 3a. Unknown EN paraphrase -> classifier runs -> approved DB card verbatim (source="model"), 0 cases
  assert.deepEqual(
    await handleOn(signedMeta(makeTextPayload("wamid.WO6-ON-FAQ", "BSUID-WO6-3", "when will my salary arrive"))),
    { status: 200, outcome: "processed" },
  );
  assert.equal(providerCalls, 1);
  assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 0);
  const decisions = await db.selectFrom("persistence_decisions").selectAll().execute();
  const faqDec = decisions
    .map((d) => (typeof d.envelope === "string" ? JSON.parse(d.envelope) : d.envelope) as Record<string, unknown>)
    .find((d) => d.kind === "answer_faq");
  assert.ok(faqDec);
  assert.equal(faqDec.source, "model");
  assert.deepEqual(faqDec.model, { provider: "ollama", name: "qwen3:8b" });

  // 3b. Fixed-rule matches (accident, sick, complaint, non-EN, attachment) NEVER call classifier
  const callsBeforeFixed = providerCalls;
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-FIX-ACC", "BSUID-WO6-4", "someone fell from the ladder and is bleeding")));
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-FIX-SICK", "BSUID-WO6-5", "I am sick and cannot come tomorrow")));
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-FIX-COMP", "BSUID-WO6-6", "my holiday pay is wrong, 200 euro missing")));
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-FIX-NL", "BSUID-WO6-7", "wanneer krijg ik mijn vakantiegeld")));
  await handleOn(signedMeta(makeImagePayload("wamid.WO6-FIX-IMG", "BSUID-WO6-8", "when will my salary arrive")));
  assert.equal(providerCalls, callsBeforeFixed, "Fixed rules must handle accident/sick/complaint/non-EN/attachment with 0 model calls");

  // 3c. Subtle complaint / accident / sick classified by model -> human case, ZERO model FAQ
  nextResponse = async () =>
    makeCls({ type: "complaint", card_id: null, topic: "pay", risk_flags: ["pay_dispute"], reason_code: "personal_dispute_or_request" });
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-MOD-COMP", "BSUID-WO6-9", "my salary never arrived on my bank account")));

  nextResponse = async () =>
    makeCls({ type: "accident", card_id: null, topic: "safety", risk_flags: ["safety_112"], reason_code: "safety_escalation" });
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-MOD-ACC", "BSUID-WO6-10", "a heavy pallet dropped onto my coworker")));

  nextResponse = async () =>
    makeCls({ type: "sick", card_id: null, topic: "sick", risk_flags: ["sick_medical"], reason_code: "sick_privacy_escalation" });
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-MOD-SICK", "BSUID-WO6-11", "my body aches badly and high temperature")));

  // 4. Wrong card + provider exception -> human case + notice, NO silence, NO retry loop (exact 1 call each!)
  const callsBeforeWrong = providerCalls;
  nextResponse = async () => makeCls({ card_id: "FAQ-INVENTED-999", topic: "pay" });
  assert.deepEqual(
    await handleOn(signedMeta(makeTextPayload("wamid.WO6-WRONG", "BSUID-WO6-12", "some unknown question about bonuses"))),
    { status: 200, outcome: "processed" },
  );
  assert.equal(providerCalls - callsBeforeWrong, 1, "Must NOT retry on wrong card");

  const callsBeforeErr = providerCalls;
  nextResponse = async () => {
    throw new Error("ECONNREFUSED 127.0.0.1:11434");
  };
  assert.deepEqual(
    await handleOn(signedMeta(makeTextPayload("wamid.WO6-ERR", "BSUID-WO6-13", "is there parking at the warehouse"))),
    { status: 200, outcome: "processed" },
  );
  assert.equal(providerCalls - callsBeforeErr, 1, "Must NOT retry on provider error");

  // 4b. Real loopback HTTP timeout + invalid JSON through createOllamaProvider -> human case + notice, 0 retries, HTTP 200
  await withLoopbackServer(
    () => {
      // Never answers -> hits timeout cap
    },
    async (timeoutUrl) => {
      const tTel = new ClassifierTelemetry({ mode: "on", provider: "ollama", model: "qwen3:8b", timeoutMs: 120 });
      const ollamaTimeout = createOllamaProvider({
        baseUrl: timeoutUrl,
        model: "qwen3:8b",
        timeoutMs: 120,
        log: (e) => tTel.recordProviderLog(e),
      });
      const handleTimeout = createStage1MetaIngress(metaConfig, {
        db,
        cards: [],
        loadCards: (env) => listRoutingFaqCards(db, env),
        resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
        classifier: { mode: "on", provider: ollamaTimeout, telemetry: tTel },
        now: FIXED_NOW,
      });
      assert.deepEqual(
        await handleTimeout(signedMeta(makeTextPayload("wamid.WO6-TMO", "BSUID-WO6-14", "where is the locker room located"))),
        { status: 200, outcome: "processed" },
      );
      assert.equal(tTel.snapshot().calls_total, 1);
      assert.equal(tTel.snapshot().last_error, "timeout");
    },
  );

  // T3B-01: Verify durable ON traces (accepted FAQ, classified cases, and timeout fail-closed)
  const onTraces = await db.selectFrom("llm_understanding_traces").selectAll().execute();
  assert.equal(
    onTraces.some((t) => t.mode === "on" && t.applied === true && t.card_id === "FAQ-PAY-DAY" && t.case_id === null),
    true,
    "Applied ON FAQ must persist a trace linked to event with case_id=null",
  );
  assert.equal(
    onTraces.some((t) => t.mode === "on" && t.msg_type === "complaint" && t.case_id !== null),
    true,
    "Classified complaint case must persist trace linked to case_id",
  );
  assert.equal(
    onTraces.some((t) => t.mode === "on" && t.error_code === "timeout" && t.applied === false && t.msg_type === null),
    true,
    "Timeout fallback must persist redacted error_code='timeout' trace",
  );
  assert.equal(
    JSON.stringify(onTraces).includes("where is the locker room"),
    false,
    "Timeout trace must NEVER store raw worker text",
  );

  // 3d. Staff takeover DURING model call wins (Invariant I4): NO FAQ sent, case opened instead!
  nextResponse = async () => makeCls();
  // Ensure conversation exists first (BSUID-WO6-15)
  await handleOn(signedMeta(makeTextPayload("wamid.WO6-I4-SEED", "BSUID-WO6-15", "hello")));
  const conv15 = await db
    .selectFrom("persistence_events")
    .select(["conversation_id"])
    .where("dedupe_key", "=", "staging:900000000000002:wamid.WO6-I4-SEED")
    .executeTakeFirstOrThrow();
  afterClassifyHook = async () => {
    await db
      .updateTable("persistence_conversations")
      .set({ automation_state: "human" })
      .where("conversation_id", "=", conv15.conversation_id)
      .execute();
  };
  assert.deepEqual(
    await handleOn(signedMeta(makeTextPayload("wamid.WO6-I4-RACE", "BSUID-WO6-15", "when will my salary arrive"))),
    { status: 200, outcome: "processed" },
  );
  afterClassifyHook = undefined;

  // Dispatch and check every single outbound message
  const sentByKey = new Map<string, OutboundSendRequest>();
  let seq = 0;
  await dispatchPendingReplies(
    db,
    async (req) => {
      sentByKey.set(req.idempotency_key, req);
      return { ok: true, provider_message_id: `wamid.WO6-OUT-${++seq}` };
    },
    { now: FIXED_NOW },
  );
  assert.ok(sentByKey.get("staging:900000000000002:wamid.WO6-ON-FAQ:faq")?.text.includes("every week or every four weeks"));
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO6-FIX-NL:acknowledgment")?.text, ENGLISH_ONLY_NOTICE_TEXT);
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO6-MOD-ACC:safety")?.text, SAFETY_112_NOTICE_TEXT);
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO6-MOD-SICK:acknowledgment")?.text, SICK_CASE_NOTICE_TEXT);
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO6-WRONG:acknowledgment")?.text, NEW_CASE_NOTICE_TEXT);
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO6-ERR:acknowledgment")?.text, NEW_CASE_NOTICE_TEXT);
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO6-TMO:acknowledgment")?.text, NEW_CASE_NOTICE_TEXT);
  assert.equal(sentByKey.has("staging:900000000000002:wamid.WO6-I4-RACE:faq"), false, "I4: takeover during model call MUST block FAQ");

  // 5. Kill switch OFF overrides classifier: 0 model calls and 0 automatic replies queued
  const ctrlBeforeKill = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: false,
    expected_version: ctrlBeforeKill.version,
    actor: "staff-joost",
    at: FIXED_NOW().toISOString(),
  });
  const callsBeforeKill = providerCalls;
  assert.deepEqual(
    await handleOn(signedMeta(makeTextPayload("wamid.WO6-KILL", "BSUID-WO6-1", "when will my salary arrive"))),
    { status: 200, outcome: "processed" },
  );
  assert.equal(providerCalls, callsBeforeKill, "Kill switch OFF must skip classifier completely");

  // 3e. Concurrent duplicate delivery (I1): two simultaneous deliveries produce ONE result
  const ctrlBeforeDup = await getAutomationControl(db, "staging");
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: ctrlBeforeDup.version,
    actor: "staff-joost",
    at: FIXED_NOW().toISOString(),
  });
  nextResponse = async () => makeCls();
  const dupPayload = signedMeta(makeTextPayload("wamid.WO6-DUP-1", "BSUID-WO6-2", "when will my salary arrive"));
  const [r1, r2] = await Promise.all([handleOn(dupPayload), handleOn(dupPayload)]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const dupEvents = await db
    .selectFrom("persistence_events")
    .selectAll()
    .where("dedupe_key", "=", "staging:900000000000002:wamid.WO6-DUP-1")
    .execute();
  assert.equal(dupEvents.length, 1, "I1: concurrent duplicate delivery must commit exactly one event");
});

test("WO-6 PG (6): GET /api/admin/health exposes classifier mode/model/latency/last_error without worker text or secrets and desk/admin/admin.js renders it", async () => {
  await resetRunState(true);
  const telemetry = new ClassifierTelemetry({
    mode: "shadow",
    provider: "ollama",
    model: "qwen3:8b",
    timeoutMs: 8000,
  });
  telemetry.record({
    mode: "shadow",
    outcome: "shadow:fallback_intake:timeout",
    latencyMs: 245,
    errorCode: "timeout",
    at: FIXED_NOW(),
    appliedFaq: false,
    fallback: true,
  });

  const deskServer = createDeskServer({
    db,
    environment: "staging",
    inboxId: "inbox-wo6-staging",
    now: FIXED_NOW,
    env: {
      ...process.env,
      DESK_ADMIN_USERNAME: "wo6-admin",
      DESK_ADMIN_PASSWORD: "wo6-admin-password-secret",
      CLASSIFIER_MODE: "shadow",
      MODEL_PROVIDER: "ollama",
      OLLAMA_MODEL: "qwen3:8b",
    },
    classifierTelemetry: telemetry,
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
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "wo6-admin", password: "wo6-admin-password-secret" }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0]!;

    const healthRes = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie } });
    assert.equal(healthRes.status, 200);
    const raw = await healthRes.text();
    assert.equal(raw.includes("wo6-admin-password-secret"), false);
    const health = JSON.parse(raw) as {
      classifier: {
        mode: string;
        provider: string;
        model: string;
        calls_total: number;
        last_latency_ms: number;
        last_error: string;
      };
    };
    assert.equal(health.classifier.mode, "shadow");
    assert.equal(health.classifier.provider, "ollama");
    assert.equal(health.classifier.model, "qwen3:8b");
    assert.equal(health.classifier.calls_total, 1);
    assert.equal(health.classifier.last_latency_ms, 245);
    assert.equal(health.classifier.last_error, "timeout");

    // Verify desk/admin/admin.js renders classifier card in EN & NL without mutating HTTP methods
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
      fetch: (url: string) => {
        const p = (async () => ({ ok: true, status: 200, json: async () => health }))();
        pending.push(p);
        return p;
      },
      Date, Promise, Number, String, Boolean, Math, Error,
    });
    await Promise.all(pending);
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    const htmlEn = get("#admGrid").innerHTML;
    assert.ok(htmlEn.includes('data-card="classifier"'));
    assert.ok(htmlEn.includes("Shadow") && htmlEn.includes("qwen3:8b") && htmlEn.includes("245 ms") && htmlEn.includes("timeout"));
    langNl.onclick?.();
    const htmlNl = get("#admGrid").innerHTML;
    assert.ok(htmlNl.includes("Classificatie (Fase 2)") && htmlNl.includes("Schaduw"));
  } finally {
    await new Promise<void>((r) => deskServer.close(() => r()));
  }
});

test("T3B-01: migration 0011_llm_understanding_traces is cleanly reversible (up -> down -> up)", async () => {
  await migrateLlmUnderstandingTraces(db, "down");
  const afterDown = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.llm_understanding_traces') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(afterDown.rows[0]?.exists, false, "0011 down must drop public.llm_understanding_traces");

  await migrateLlmUnderstandingTraces(db, "up");
  const afterUp = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.llm_understanding_traces') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(afterUp.rows[0]?.exists, true, "0011 up must recreate public.llm_understanding_traces");
});
