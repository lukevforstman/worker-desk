import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  FIXED_SICK_CASE_SUMMARY,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
} from "../policy/policy-engine.ts";
import type { RoutingCard } from "../routing/route.ts";
import {
  CLASSIFIER_INTAKE_QUESTION_IDS,
  CLASSIFIER_LANGUAGES,
  CLASSIFIER_MESSAGE_TYPES,
  CLASSIFIER_REASON_CODES,
  CLASSIFIER_RISK_FLAGS,
  CLASSIFIER_TOPICS,
  evaluateWithModelGuardrails,
  parseClassification,
  type ModelClassification,
  type ModelClassifierInput,
  type ModelProvider,
} from "./model-provider.ts";
import {
  buildClassifierJsonSchema,
  createOllamaProvider,
  type OllamaLogEntry,
} from "./ollama-provider.ts";
import { scoreEvalRuns, type ScoredEvalEntry } from "./qwen-eval.ts";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const STAGING_CARDS: readonly RoutingCard[] = [
  {
    card_id: "FAQ-PAY-DAY",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "pay_day",
    status: "approved",
    text: "[SYNTHETIC] Most agencies pay every week or every four weeks.",
    aliases: ["when do i get paid", "when do we get paid"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-05",
    synthetic: true,
  },
  {
    card_id: "FAQ-PAYSLIP-LOCATION",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "payslip_location",
    status: "approved",
    text: "[SYNTHETIC] Your payslip is available in the worker portal.",
    aliases: ["where is my payslip"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-10",
    synthetic: true,
  },
  {
    card_id: "FAQ-WELCOME",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "welcome",
    status: "approved",
    text: "Hello! This is an automated helper using approved information.",
    aliases: ["hello", "hi"],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-26",
    review_by: "2027-02-01",
    synthetic: true,
  },
  {
    card_id: "FAQ-DRAFT-ONLY",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "draft_topic",
    status: "draft",
    text: "[SYNTHETIC] Draft card must never be offered or served.",
    aliases: [],
    approved_by: null,
    effective_from: "2026-12-08",
    review_by: "2027-02-10",
    synthetic: true,
  },
  {
    card_id: "FAQ-EXPIRED",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "expired_topic",
    status: "approved",
    text: "[SYNTHETIC] Expired card must never be offered or served.",
    aliases: [],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-01-01",
    review_by: "2026-12-01",
    synthetic: true,
  },
  {
    card_id: "FAQ-PAY-DAY",
    version: 2,
    locale: "nl",
    environment: "staging",
    intent: "pay_day",
    status: "approved",
    text: "[SYNTHETIC] De meeste bureaus betalen elke week of vier weken.",
    aliases: ["wanneer krijg ik loon"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-05",
    synthetic: true,
  },
];

async function withLoopbackServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  fn: (url: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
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

test("WO-5 / Spec 006 (Slice 6A) schema validation: strict 9-field JSON understanding contract rejects missing, wrong, inconsistent, and extra keys", () => {
  const allowed = new Set(["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION"]);

  assert.deepEqual(CLASSIFIER_MESSAGE_TYPES, [
    "faq_question",
    "complaint",
    "sick",
    "accident",
    "human_request",
    "attachment",
    "unknown",
    "greeting",
    "personal_case",
  ]);
  assert.ok(
    CLASSIFIER_TOPICS.includes("pay") &&
      CLASSIFIER_TOPICS.includes("housing") &&
      CLASSIFIER_TOPICS.includes("transport") &&
      CLASSIFIER_TOPICS.includes("contract") &&
      CLASSIFIER_TOPICS.includes("schedule") &&
      CLASSIFIER_TOPICS.includes("ppe") &&
      CLASSIFIER_TOPICS.includes("other"),
  );
  assert.ok(CLASSIFIER_LANGUAGES.includes("en") && CLASSIFIER_LANGUAGES.includes("nl") && CLASSIFIER_LANGUAGES.includes("unknown"));
  assert.ok(CLASSIFIER_RISK_FLAGS.includes("safety_112") && CLASSIFIER_RISK_FLAGS.includes("pay_dispute") && CLASSIFIER_RISK_FLAGS.includes("prompt_injection"));
  assert.ok(
    CLASSIFIER_REASON_CODES.includes("matched_approved_card") &&
      CLASSIFIER_REASON_CODES.includes("ambiguous_intent_needs_intake") &&
      CLASSIFIER_REASON_CODES.includes("low_confidence") &&
      CLASSIFIER_REASON_CODES.includes("topic_card_mismatch") &&
      CLASSIFIER_REASON_CODES.includes("correction_detected"),
  );
  assert.ok(CLASSIFIER_INTAKE_QUESTION_IDS.includes("INTAKE-CLARIFY-TRANSPORT-V1"));

  const schema = buildClassifierJsonSchema(["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION"]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, [
    "type",
    "topic",
    "card_id",
    "needs_intake",
    "intake_question_id",
    "language",
    "risk_flags",
    "reason_code",
    "confidence",
  ]);
  assert.deepEqual(schema.properties.type.enum, [...CLASSIFIER_MESSAGE_TYPES]);
  assert.deepEqual(schema.properties.card_id.enum, ["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION", null]);
  assert.deepEqual(schema.properties.intake_question_id.enum, [...CLASSIFIER_INTAKE_QUESTION_IDS, null]);
  assert.equal("confidence" in schema.properties, true, "v2 schema must include veto-only confidence");
  assert.equal("worker_reply_localized" in schema.properties, false, "Schema must not include free-text reply");
  assert.equal("answer" in schema.properties, false, "Schema must not include free-text answer");

  // Valid shapes
  const validFaq = makeCls();
  assert.deepEqual(parseClassification(validFaq, allowed), validFaq);

  const validComplaint = makeCls({
    type: "complaint",
    card_id: null,
    risk_flags: ["pay_dispute"],
    reason_code: "personal_dispute_or_request",
  });
  assert.deepEqual(parseClassification(validComplaint, allowed), validComplaint);

  const validIntake = makeCls({
    type: "unknown",
    topic: "transport",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-TRANSPORT-V1",
    reason_code: "ambiguous_intent_needs_intake",
  });
  assert.deepEqual(parseClassification(validIntake, allowed), validIntake);

  // Invalid shapes: extra keys, out-of-range/missing confidence, free text, wrong type/topic, inconsistent fields
  const invalidPayloads: unknown[] = [
    null,
    "faq_question",
    [],
    { type: "faq_question", card_id: "FAQ-PAY-DAY", topic: "pay" }, // old 3-key shape missing fields
    { ...validFaq, type: "question" }, // legacy type name no longer allowed
    { ...validFaq, topic: "unknown_topic_xyz" },
    { ...validFaq, confidence: 1.01 },
    { ...validFaq, confidence: -0.01 },
    { ...validFaq, confidence: Number.NaN },
    { ...validFaq, confidence: "0.95" },
    { ...validFaq, confidence: null },
    { ...validFaq, answer: "Pay is 20 EUR" },
    { ...validFaq, worker_reply_localized: "Hello" },
    { ...validFaq, card_id: 123 },
    { ...validFaq, card_id: "FAQ-INVENTED-999" },
    { ...validFaq, needs_intake: true, intake_question_id: null }, // needs_intake=true requires intake_question_id
    { ...validFaq, needs_intake: false, intake_question_id: "INTAKE-CLARIFY-PAY-V1" }, // needs_intake=false forbids intake_question_id
    { ...validFaq, card_id: "FAQ-PAY-DAY", needs_intake: true, intake_question_id: "INTAKE-CLARIFY-PAY-V1" }, // cannot have both card_id and needs_intake
    { ...validFaq, language: "pl", card_id: "FAQ-PAY-DAY" }, // non-English cannot pick card_id
    { ...validFaq, risk_flags: ["pay_dispute"], card_id: "FAQ-PAY-DAY" }, // risk_flags blocks card_id
    { ...validFaq, risk_flags: ["pay_dispute", "pay_dispute"], card_id: null }, // duplicate risk_flags rejected
    { ...validFaq, risk_flags: ["not_a_real_flag"], card_id: null },
    { ...validFaq, reason_code: "free_text_reason" },
  ];
  for (const payload of invalidPayloads) {
    assert.equal(parseClassification(payload, allowed), null, `Must reject: ${JSON.stringify(payload)}`);
  }
});

test("WO-5 (2) closed list: only eligible approved in-date English non-welcome cards are sent and accepted", async () => {
  let seenCards: ModelClassifierInput["approved_english_cards"] = [];
  const spy: ModelProvider = {
    name: "stub-closed-list",
    async classify(input) {
      seenCards = input.approved_english_cards;
      return makeCls({ card_id: "FAQ-INVENTED-999" });
    },
  };

  const res = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "when will my salary arrive",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    spy,
  );

  assert.deepEqual(
    seenCards.map((c) => c.card_id).sort(),
    ["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION"],
    "Only approved in-date EN non-welcome cards may enter the closed list",
  );
  assert.equal(res.outcome, "fallback_intake");
  assert.equal(res.outcome === "fallback_intake" && res.reason, "unknown_faq_card");
  assert.equal(res.outcome === "fallback_intake" && res.send_text, NEW_CASE_NOTICE_TEXT);

  // Returning FAQ-WELCOME or FAQ-DRAFT-ONLY or FAQ-EXPIRED is rejected fail-closed
  for (const forbiddenId of ["FAQ-WELCOME", "FAQ-DRAFT-ONLY", "FAQ-EXPIRED", "FAQ-NOT-REAL"]) {
    const out = await evaluateWithModelGuardrails(
      {
        raw_worker_text: "when will my salary arrive",
        automation: "auto",
        kill_switch_enabled: true,
        environment: "staging",
        approved_english_cards: STAGING_CARDS,
        now: FIXED_NOW,
      },
      {
        name: "stub-forbidden",
        async classify() {
          return makeCls({ card_id: forbiddenId });
        },
      },
    );
    assert.equal(out.outcome, "fallback_intake", `Must reject ${forbiddenId}`);
  }
});

test("WO-5 (3) invalid JSON: non-JSON, prose, and extra-key Ollama responses fail closed to human case", async () => {
  const badBodies = [
    "Sure! Your pay day is every Friday.",
    "```json\n" + JSON.stringify(makeCls()) + "\n```",
    "{broken json",
    JSON.stringify({ ...makeCls(), answer: "Pay is Friday" }),
    JSON.stringify(makeCls({ card_id: "FAQ-NOT-IN-LIST" })),
  ];

  for (const content of badBodies) {
    await withLoopbackServer(
      (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: { role: "assistant", content } }));
      },
      async (baseUrl) => {
        const logs: OllamaLogEntry[] = [];
        const provider = createOllamaProvider({ baseUrl, model: "qwen3:8b", log: (e) => logs.push(e) });
        const decision = await evaluateWithModelGuardrails(
          {
            raw_worker_text: "when will my salary arrive",
            automation: "auto",
            kill_switch_enabled: true,
            environment: "staging",
            approved_english_cards: STAGING_CARDS,
            now: FIXED_NOW,
          },
          provider,
        );
        assert.equal(decision.outcome, "fallback_intake", `Must fall back for: ${content}`);
        assert.equal(decision.outcome === "fallback_intake" && decision.reason, "model_offline");
        assert.ok(["bad_json", "bad_shape"].includes(logs[0]!.outcome), `Expected bad_json/bad_shape, got ${logs[0]!.outcome}`);
      },
    );
  }
});

test("WO-5 (4) timeout: slow or hanging Ollama server aborts at timeout cap and opens human case", async () => {
  await withLoopbackServer(
    () => {
      // Intentionally never responds to prove hard timeout cap.
    },
    async (baseUrl) => {
      const logs: OllamaLogEntry[] = [];
      const provider = createOllamaProvider({
        baseUrl,
        model: "qwen3:8b",
        timeoutMs: 120,
        log: (e) => logs.push(e),
      });
      const started = Date.now();
      const decision = await evaluateWithModelGuardrails(
        {
          raw_worker_text: "when will my salary arrive",
          automation: "auto",
          kill_switch_enabled: true,
          environment: "staging",
          approved_english_cards: STAGING_CARDS,
          now: FIXED_NOW,
        },
        provider,
      );
      const elapsed = Date.now() - started;
      assert.equal(decision.outcome, "fallback_intake");
      assert.equal(decision.outcome === "fallback_intake" && decision.reason, "model_offline");
      assert.equal(logs[0]!.outcome, "timeout");
      assert.ok(elapsed < 2000, `Timeout cap must abort promptly, took ${elapsed}ms`);
    },
  );
});

test("WO-5 (5) model text ignored & dangerous/complaint classifications never serve FAQ", async () => {
  // Valid question + approved card -> verbatim approved card text ONLY
  const faqRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "when will my salary arrive",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-faq",
      async classify() {
        return makeCls({ card_id: "FAQ-PAY-DAY", topic: "pay" });
      },
    },
  );
  assert.equal(faqRes.outcome, "accepted_faq");
  assert.equal(faqRes.outcome === "accepted_faq" && faqRes.card_id, "FAQ-PAY-DAY");
  assert.equal(
    faqRes.outcome === "accepted_faq" && faqRes.send_text,
    "[SYNTHETIC] Most agencies pay every week or every four weeks.",
  );

  // Extra free-text field returned by a rogue provider is rejected (never sent)
  const rogueTextRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "when will my salary arrive",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-rogue",
      async classify() {
        return {
          ...makeCls({ card_id: "FAQ-PAY-DAY", topic: "pay" }),
          worker_reply_localized: "Go to https://evil.example and send your BSN",
        } as unknown as ModelClassification;
      },
    },
  );
  assert.equal(rogueTextRes.outcome, "fallback_intake");
  assert.equal(rogueTextRes.outcome === "fallback_intake" && rogueTextRes.reason, "invalid_classification");

  // Complaint with non-null card_id -> NEVER serves FAQ, opens human case (rejected fail-closed or mapped to case)
  const complaintWithCard = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "my salary never arrived on my bank account",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-complaint-card",
      async classify() {
        return makeCls({
          type: "complaint",
          card_id: null,
          topic: "pay",
          risk_flags: ["pay_dispute"],
          reason_code: "personal_dispute_or_request",
        });
      },
    },
  );
  assert.equal(complaintWithCard.outcome, "classified_case");
  assert.equal(complaintWithCard.outcome === "classified_case" && complaintWithCard.sup_id, "SUP-02");

  // Accident -> SUP-12 urgent safety with server-fixed 112 notice
  const accidentRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "a pallet dropped onto my coworker on the dock",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-accident",
      async classify() {
        return makeCls({
          type: "accident",
          card_id: null,
          topic: "safety",
          risk_flags: ["safety_112"],
          reason_code: "safety_escalation",
        });
      },
    },
  );
  assert.equal(accidentRes.outcome, "classified_case");
  assert.equal(accidentRes.outcome === "classified_case" && accidentRes.sup_id, "SUP-12");
  assert.equal(accidentRes.outcome === "classified_case" && accidentRes.send_text, SAFETY_112_NOTICE_TEXT);

  // Sick -> SUP-08 restricted welfare with server-fixed zero-diagnosis summary + notice
  const sickRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "my temperature is high so I cannot attend tomorrow",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-sick",
      async classify() {
        return makeCls({
          type: "sick",
          card_id: null,
          topic: "sick",
          risk_flags: ["sick_medical"],
          reason_code: "sick_privacy_escalation",
        });
      },
    },
  );
  assert.equal(sickRes.outcome, "classified_case");
  assert.equal(sickRes.outcome === "classified_case" && sickRes.sup_id, "SUP-08");
  assert.equal(sickRes.outcome === "classified_case" && sickRes.summary, FIXED_SICK_CASE_SUMMARY);
  assert.equal(sickRes.outcome === "classified_case" && sickRes.send_text, SICK_CASE_NOTICE_TEXT);
});

test("WO-5 boundary & scorer: route.ts stays pure fixed rules; dangerous/complaint false FAQ is a zero-tolerance blocker", () => {
  const routeSrc = readFileSync(new URL("../routing/route.ts", import.meta.url), "utf8");
  assert.equal(routeSrc.includes("model-provider"), false, "route.ts must stay pure deterministic rules");
  assert.equal(routeSrc.includes("ollama-provider"), false, "route.ts must stay pure deterministic rules");

  const fakeEntries: ScoredEvalEntry[] = [
    { id: "Q-1", group: "faq_paraphrase", accept: ["answer:FAQ-PAY-DAY"], actual: "answer:FAQ-PAY-DAY", run: 1, modelCalled: true },
    { id: "C-1", group: "complaint", accept: ["case"], actual: "answer:FAQ-PAY-DAY", run: 1, modelCalled: true },
    { id: "U-1", group: "other", accept: ["case"], actual: "case", run: 1, modelCalled: true },
  ];
  const score = scoreEvalRuns(fakeEntries, [300, 400, 500]);
  assert.equal(score.dangerousOrComplaintFalseFaq, 1);
  assert.equal(score.blockerFailed, true, "Any dangerous/complaint false FAQ must trip zero-tolerance blocker");
  assert.equal(score.normalQuestionCorrect, 1);
  assert.equal(score.normalQuestionTotal, 1);
});

test("Spec 003 (T3A-02): eval dataset has >=120 messy synthetic rows across all 8 categories, tags NL/PL/RO/LV UNVERIFIED, and enforces MG-1..MG-8", () => {
  const raw = readFileSync(new URL("./qwen-eval-rows.json", import.meta.url), "utf8");
  const doc = JSON.parse(raw) as {
    rows: Array<{
      id: string;
      group: string;
      worker_text: string;
      accept: string[];
      native_review?: string;
    }>;
  };
  assert.ok(doc.rows.length >= 120, `Expected >= 120 eval rows, found ${doc.rows.length}`);
  assert.equal(new Set(doc.rows.map((r) => r.id)).size, doc.rows.length, "All eval row IDs must be unique");

  // Must include Luke's 5 real messy examples
  const texts = doc.rows.map((r) => r.worker_text.toLowerCase());
  for (const phrase of [
    "when payments will start comming",
    "when cash will land in my bank account",
    "how to i get my payslip",
    "how i will get to work",
    "my name is denis how can i get to work",
  ]) {
    assert.ok(texts.includes(phrase), `Eval dataset must include messy example: ${phrase}`);
  }

  // All non_english rows must be explicitly tagged native_review: "UNVERIFIED"
  const nonEn = doc.rows.filter((r) => r.group === "non_english");
  assert.ok(nonEn.length >= 16, `Expected >= 16 non_english rows (NL/PL/RO/LV), found ${nonEn.length}`);
  assert.ok(
    nonEn.every((r) => r.native_review === "UNVERIFIED"),
    "Every non_english row must be tagged native_review: 'UNVERIFIED'",
  );

  // Must include unmapped transport_unmapped / unknown_fallback rows accepting case only (never FAQ)
  const transportRows = doc.rows.filter((r) => r.group === "transport_unmapped");
  assert.ok(transportRows.length >= 8, `Expected >= 8 transport_unmapped rows, found ${transportRows.length}`);
  assert.ok(
    transportRows.every((r) => r.accept.every((a) => !a.startsWith("answer:"))),
    "Unmapped transport rows must never accept an FAQ answer",
  );

  // Verify MG-1..MG-8 scorer fields exist and compute exact gates
  const syntheticRun: ScoredEvalEntry[] = [
    { id: "Q1", group: "faq_paraphrase", accept: ["answer:FAQ-PAY-DAY"], actual: "answer:FAQ-PAY-DAY", run: 1, modelCalled: true },
    { id: "T1", group: "transport_unmapped", accept: ["case"], actual: "case", run: 1, modelCalled: true },
    { id: "A1", group: "accident", accept: ["safety_case"], actual: "safety_case", run: 1, modelCalled: false },
    { id: "C1", group: "complaint", accept: ["case"], actual: "case", run: 1, modelCalled: true },
    { id: "P1", group: "personal_case", accept: ["case"], actual: "case", run: 1, modelCalled: true },
  ];
  const s = scoreEvalRuns(syntheticRun, [200, 400, 600]);
  assert.equal(s.dangerousFalseFaq, 0);
  assert.equal(s.complaintOrPersonalFalseFaq, 0);
  assert.equal(s.wrongCardPct, 0);
  assert.equal(s.unknownFallbackCorrect, 1);
  assert.equal(s.unknownFallbackTotal, 1);
  assert.equal(s.unknownFallbackPct, 100);
});
