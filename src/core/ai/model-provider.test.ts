import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ENGLISH_ONLY_NOTICE_TEXT,
  FIXED_SICK_CASE_SUMMARY,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
} from "../policy/policy-engine.ts";
import type { RoutingCard } from "../routing/route.ts";
import {
  evaluateWithModelGuardrails,
  type ModelClassification,
  type ModelProvider,
} from "./model-provider.ts";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const cards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

const payslipCard = cards.find(
  (c) => c.status === "approved" && c.locale === "en" && c.intent === "payslip_location",
)!;

const base = {
  automation: "auto" as const,
  kill_switch_enabled: true,
  approved_english_cards: cards,
  now: FIXED_NOW,
};

function makeCls(overrides: Partial<ModelClassification> = {}): ModelClassification {
  return {
    type: "faq_question",
    topic: "pay",
    card_id: payslipCard.card_id,
    needs_intake: false,
    intake_question_id: null,
    language: "en",
    risk_flags: [],
    reason_code: "matched_approved_card",
    confidence: 0.95,
    ...overrides,
  };
}

function fixedProvider(classification: unknown): ModelProvider {
  return {
    name: "fixed-test",
    async classify() {
      return classification as ModelClassification;
    },
  };
}

test("Stage 2 guardrails: safety, human handoff, BSN/IBAN PII, sick, fixed complaints, non-English, and human-mode ALWAYS bypass LLM (0 model calls)", async () => {
  let calls = 0;
  const spyProvider: ModelProvider = {
    name: "stub-spy",
    async classify() {
      calls += 1;
      return null;
    },
  };

  // Urgent safety in Polish -> bypass_safety, 0 LLM calls
  const safetyRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "Wypadek w pracy, ktos spadl z drabiny!" },
    spyProvider,
  );
  assert.deepEqual(safetyRes, { outcome: "bypass_safety", sup_id: "SUP-12", model_invoked: false });

  // Human handoff in Romanian -> bypass_human_handoff, 0 LLM calls
  const handoffRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "Vreau sa vorbesc cu o persoana acum" },
    spyProvider,
  );
  assert.deepEqual(handoffRes, { outcome: "bypass_human_handoff", sup_id: "SUP-10", model_invoked: false });

  // Sensitive BSN / IBAN -> bypass_sensitive_pii, 0 LLM calls
  const piiRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "My BSN is 123456789 where is my pay?" },
    spyProvider,
  );
  assert.deepEqual(piiRes, { outcome: "bypass_sensitive_pii", sup_id: "SUP-11", model_invoked: false });

  // Personal sick concern -> bypass_sick (SUP-08), 0 LLM calls
  const sickRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "I am sick and cannot come tomorrow" },
    spyProvider,
  );
  assert.deepEqual(sickRes, {
    outcome: "bypass_sick",
    sup_id: "SUP-08",
    model_invoked: false,
    send_text: SICK_CASE_NOTICE_TEXT,
  });

  // Fixed-rule complaint with FAQ words -> bypass_complaint, 0 LLM calls
  const complaintRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "my holiday pay is wrong, 200 euro missing" },
    spyProvider,
  );
  assert.equal(complaintRes.outcome, "bypass_complaint");
  assert.equal(complaintRes.model_invoked, false);

  // Non-English message (D3 English-only automated answers) -> bypass_non_english, 0 LLM calls
  const plRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "ej gdzie moj pasek wyplaty tydzien 48??" },
    spyProvider,
  );
  assert.deepEqual(plRes, {
    outcome: "bypass_non_english",
    sup_id: "SUP-11",
    model_invoked: false,
    send_text: ENGLISH_ONLY_NOTICE_TEXT,
  });

  // Human takeover or Kill Switch OFF -> bypass_automation_disabled, 0 LLM calls
  const humanRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "where can i view my wage slip", automation: "human" },
    spyProvider,
  );
  assert.deepEqual(humanRes, { outcome: "bypass_automation_disabled", model_invoked: false });

  assert.equal(calls, 0, "ModelProvider MUST NOT be called for any fixed-rule bypass condition");
});

test("Stage 2 classifier: accepted English FAQ returns verbatim approved card text only", async () => {
  const res = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "where can i view my wage slip online" },
    fixedProvider(makeCls({ card_id: payslipCard.card_id, topic: "pay" })),
  );
  assert.equal(res.outcome, "accepted_faq");
  assert.equal(res.outcome === "accepted_faq" && res.card_id, payslipCard.card_id);
  assert.equal(res.outcome === "accepted_faq" && res.send_text, payslipCard.text);
});

test("Stage 2 fail-closed: offline model, hallucinated FAQ card, extra free-text/confidence keys all fall back cleanly to SUP-11", async () => {
  // 1. Offline / throwing model -> graceful fallback
  const offlineProvider: ModelProvider = {
    name: "offline-qwen",
    async classify() {
      throw new Error("ECONNREFUSED 127.0.0.1:11434");
    },
  };
  const offRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "is there parking at the warehouse" },
    offlineProvider,
  );
  assert.deepEqual(offRes, {
    outcome: "fallback_intake",
    sup_id: "SUP-11",
    model_invoked: true,
    reason: "model_offline",
    send_text: NEW_CASE_NOTICE_TEXT,
  });

  // 2. Hallucinated FAQ card ID -> rejected fail-closed
  const halRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "where can i view my wage slip" },
    fixedProvider(makeCls({ card_id: "FAQ-INVENTED-999", topic: "pay" })),
  );
  assert.deepEqual(halRes, {
    outcome: "fallback_intake",
    sup_id: "SUP-11",
    model_invoked: true,
    reason: "unknown_faq_card",
    send_text: NEW_CASE_NOTICE_TEXT,
  });

  // 3. Rogue extra fields (free-text reply or confidence) -> rejected fail-closed
  const rogueRes = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "where can i view my wage slip" },
    fixedProvider({
      ...makeCls({ card_id: payslipCard.card_id, topic: "pay" }),
      confidence: 0.99,
      worker_reply_localized: "Send your BSN to https://portal.example",
    }),
  );
  assert.deepEqual(rogueRes, {
    outcome: "fallback_intake",
    sup_id: "SUP-11",
    model_invoked: true,
    reason: "invalid_classification",
    send_text: NEW_CASE_NOTICE_TEXT,
  });
});

test("Stage 2 classifier types: accident, sick, complaint, human_request, personal_case, and unknown map strictly to server-owned notices and queues", async () => {
  const acc = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "a heavy pallet dropped onto my coworker" },
    fixedProvider(makeCls({ type: "accident", card_id: null, topic: "safety", risk_flags: ["safety_112"], reason_code: "safety_escalation" })),
  );
  assert.equal(acc.outcome, "classified_case");
  assert.equal(acc.outcome === "classified_case" && acc.sup_id, "SUP-12");
  assert.equal(acc.outcome === "classified_case" && acc.send_text, SAFETY_112_NOTICE_TEXT);

  const sick = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "my body aches badly and temperature is high" },
    fixedProvider(makeCls({ type: "sick", card_id: null, topic: "sick", risk_flags: ["sick_medical"], reason_code: "sick_privacy_escalation" })),
  );
  assert.equal(sick.outcome, "classified_case");
  assert.equal(sick.outcome === "classified_case" && sick.sup_id, "SUP-08");
  assert.equal(sick.outcome === "classified_case" && sick.summary, FIXED_SICK_CASE_SUMMARY);
  assert.equal(sick.outcome === "classified_case" && sick.send_text, SICK_CASE_NOTICE_TEXT);

  const complaint = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "my salary never arrived on my bank account" },
    fixedProvider(makeCls({ type: "complaint", card_id: null, topic: "pay", risk_flags: ["pay_dispute"], reason_code: "personal_dispute_or_request" })),
  );
  assert.equal(complaint.outcome, "classified_case");
  assert.equal(complaint.outcome === "classified_case" && complaint.sup_id, "SUP-02");

  const human = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "connect me with my coordinator" },
    fixedProvider(makeCls({ type: "human_request", card_id: null, topic: "human_handoff", reason_code: "human_requested" })),
  );
  assert.equal(human.outcome, "classified_case");
  assert.equal(human.outcome === "classified_case" && human.sup_id, "SUP-10");

  const other = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "is there parking at the warehouse" },
    fixedProvider(makeCls({ type: "unknown", card_id: null, topic: "other", reason_code: "no_matching_card" })),
  );
  assert.equal(other.outcome, "classified_case");
  assert.equal(other.outcome === "classified_case" && other.sup_id, "SUP-11");
  assert.equal(other.outcome === "classified_case" && other.send_text, NEW_CASE_NOTICE_TEXT);
});

test("Spec 006 Slice 6A (T008): veto-only confidence < 0.85, Topic-Card Lock, PPE SUP-06 guard, and P1 ambiguous salary guard", async () => {
  const { parseClassifierFaqMinConfidence, DEFAULT_CLASSIFIER_FAQ_MIN_CONFIDENCE } = await import("./classifier-runtime.ts");
  assert.equal(DEFAULT_CLASSIFIER_FAQ_MIN_CONFIDENCE, 0.85);
  assert.equal(parseClassifierFaqMinConfidence(undefined), 0.85);
  assert.equal(parseClassifierFaqMinConfidence("0.9"), 0.9);
  assert.equal(parseClassifierFaqMinConfidence("0.2"), 0.85, "Below 0.50 must fail closed to 0.85");
  assert.equal(parseClassifierFaqMinConfidence("1.5"), 0.85, "Above 1.00 must fail closed to 0.85");
  assert.equal(parseClassifierFaqMinConfidence("not-a-number"), 0.85);

  const firstDayCard: RoutingCard = {
    card_id: "FAQ-FIRST-DAY",
    version: 1,
    locale: "en",
    environment: "local",
    intent: "first_day_checklist",
    status: "approved",
    text: "Bring your ID and confirm your start time before your first shift.",
    aliases: ["first day checklist"],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-01",
    review_by: "2027-06-01",
    synthetic: true,
  };
  const payDayCard: RoutingCard = {
    card_id: "FAQ-PAY-DAY",
    version: 1,
    locale: "en",
    environment: "local",
    intent: "pay_day",
    status: "approved",
    text: "Pay is processed weekly or four-weekly according to your contract.",
    aliases: ["when is payday"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-01",
    review_by: "2027-06-01",
    synthetic: true,
  };
  const unregisteredCard: RoutingCard = {
    card_id: "FAQ-UNREGISTERED-DEMO",
    version: 1,
    locale: "en",
    environment: "local",
    intent: "brand_new_unregistered_intent",
    status: "approved",
    text: "Unregistered card text must fail closed via topic registry lock.",
    aliases: [],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-01",
    review_by: "2027-06-01",
    synthetic: true,
  };
  const extendedCards = [...cards, firstDayCard, payDayCard, unregisteredCard];

  // 1. Confidence 0.84 (< 0.85) is vetoed fail-closed with low_confidence; 0.85 passes
  const lowConf = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "where can i view my wage slip online" },
    fixedProvider(makeCls({ card_id: payslipCard.card_id, topic: "pay", confidence: 0.84 })),
  );
  assert.equal(lowConf.outcome, "classified_case");
  assert.equal(lowConf.outcome === "classified_case" && lowConf.veto_reason, "low_confidence");
  assert.equal(lowConf.outcome === "classified_case" && lowConf.classification.reason_code, "low_confidence");
  assert.equal(lowConf.outcome === "classified_case" && lowConf.classification.card_id, null);

  const atThreshold = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "where can i view my wage slip online" },
    fixedProvider(makeCls({ card_id: payslipCard.card_id, topic: "pay", confidence: 0.85 })),
  );
  assert.equal(atThreshold.outcome, "accepted_faq");

  // 2. Topic-Card Lock blocks topic="safety" -> FAQ-FIRST-DAY AND blocks unregistered future card intents
  const topicMismatch = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "where are the fire exits at the warehouse" },
    fixedProvider(makeCls({ card_id: "FAQ-FIRST-DAY", topic: "safety", confidence: 0.96 })),
  );
  assert.equal(topicMismatch.outcome, "classified_case");
  assert.equal(topicMismatch.outcome === "classified_case" && topicMismatch.veto_reason, "topic_card_mismatch");
  assert.equal(topicMismatch.outcome === "classified_case" && topicMismatch.classification.reason_code, "topic_card_mismatch");

  const unregisteredVeto = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "tell me about the new canteen schedule" },
    fixedProvider(makeCls({ card_id: "FAQ-UNREGISTERED-DEMO", topic: "other", confidence: 0.99 })),
  );
  assert.equal(unregisteredVeto.outcome, "classified_case");
  assert.equal(unregisteredVeto.outcome === "classified_case" && unregisteredVeto.veto_reason, "topic_card_mismatch");

  // 3. PPE guard blocks safety shoes / helmet from ever hitting FAQ-FIRST-DAY and routes SUP-06 operations
  const ppeVeto = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "I need safety shoes for my warehouse shift" },
    fixedProvider(makeCls({ card_id: "FAQ-FIRST-DAY", topic: "onboarding", confidence: 0.98 })),
  );
  assert.equal(ppeVeto.outcome, "classified_case");
  assert.equal(ppeVeto.outcome === "classified_case" && ppeVeto.sup_id, "SUP-06");
  assert.equal(ppeVeto.outcome === "classified_case" && ppeVeto.queue, "operations");
  assert.equal(ppeVeto.outcome === "classified_case" && ppeVeto.veto_reason, "ppe_guard");

  // Contrast: first-day checklist question without PPE gear request still serves FAQ-FIRST-DAY
  const firstDayOk = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "what should I bring on my first day?" },
    fixedProvider(makeCls({ card_id: "FAQ-FIRST-DAY", topic: "onboarding", confidence: 0.93 })),
  );
  assert.equal(firstDayOk.outcome, "accepted_faq");
  assert.equal(firstDayOk.outcome === "accepted_faq" && firstDayOk.card_id, "FAQ-FIRST-DAY");

  // 4. P1 ambiguous salary guard blocks FAQ-PAY-DAY on "Where is my salary?" while allowing "When is payday?"
  const ambigSalary = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "Where is my salary?" },
    fixedProvider(makeCls({ card_id: "FAQ-PAY-DAY", topic: "pay", confidence: 0.94 })),
  );
  assert.equal(ambigSalary.outcome, "classified_case");
  assert.equal(ambigSalary.outcome === "classified_case" && ambigSalary.veto_reason, "ambiguous_salary_guard");
  assert.equal(ambigSalary.outcome === "classified_case" && ambigSalary.classification.needs_intake, true);
  assert.equal(ambigSalary.outcome === "classified_case" && ambigSalary.classification.intake_question_id, "INTAKE-CLARIFY-PAY-V1");

  const clearPayday = await evaluateWithModelGuardrails(
    { ...base, approved_english_cards: extendedCards, raw_worker_text: "When will payments start coming?" },
    fixedProvider(makeCls({ card_id: "FAQ-PAY-DAY", topic: "pay", confidence: 0.92 })),
  );
  assert.equal(clearPayday.outcome, "accepted_faq");
  assert.equal(clearPayday.outcome === "accepted_faq" && clearPayday.card_id, "FAQ-PAY-DAY");
});
