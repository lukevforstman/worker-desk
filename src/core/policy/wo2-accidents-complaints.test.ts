// WO-2 tests (RED -> GREEN):
//   1. Accident/danger phrases (EN + NL/PL/RO/LV, marked UNVERIFIED for native review) -> SUP-12 urgent safety case,
//      zero FAQ, worker safety text starts with "Call 112", zero model call
//   2. Complaint / personal problem detection before FAQ -> human case in correct queue, zero FAQ even if FAQ words appear
//   3. Normal English FAQ questions still work (pay day, payslip, canonical sick procedure, transport rules)
//   4. Non-English strict -> human case (never cross-serves English FAQ), English-only notice text preserved
//   5. Kill switch OFF + urgent safety preserved alongside WO-1a non-sickness rules
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { evaluateWithModelGuardrails, type ModelClassification, type ModelProvider } from "../ai/model-provider.ts";
import { CANONICAL_SICK_PROCEDURE_CARD_ID, CANONICAL_SICK_PROCEDURE_INTENT } from "../faq/faq-resolver.ts";
import { assertFixtureEnvelopes } from "../persistence/slice-1-fixtures.ts";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import { cards as baseFixtureCards, routingFixture } from "../routing/routing-fixtures.ts";
import {
  ENGLISH_ONLY_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  detectPersonalProblemTopic,
  isExplicitHumanHandoff,
  isSickLeaveConcern,
  isUrgentSafety,
  sanitizeTranscriptForStorage,
  stripPoliteWords,
} from "./policy-engine.ts";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const catalogCards: readonly RoutingCard[] = [
  ...baseFixtureCards.filter((c) => c.card_id !== "FAQ-HOUSING-CHECKIN-B"),
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    version: 1,
    locale: "en",
    environment: "local",
    intent: "pay_day",
    status: "approved",
    text: "Most agencies pay every week or every four weeks on a fixed day.",
    aliases: ["when do I get paid", "when is pay day", "pay day"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    version: 1,
    locale: "nl",
    environment: "local",
    intent: "pay_day",
    status: "approved",
    text: "De meeste uitzendbureaus betalen elke week of elke vier weken.",
    aliases: ["wanneer krijg ik betaald", "betaaldag"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    version: 1,
    locale: "pl",
    environment: "local",
    intent: "pay_day",
    status: "approved",
    text: "Większość agencji płaci co tydzień lub co cztery tygodnie.",
    aliases: ["kiedy jest wypłata", "dzień wypłaty"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    version: 1,
    locale: "ro",
    environment: "local",
    intent: "pay_day",
    status: "approved",
    text: "Majoritatea agențiilor plătesc săptămânal sau la patru săptămâni.",
    aliases: ["cand primesc salariul", "ziua de salariu"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
  {
    card_id: "FAQ-VAKANTIEGELD",
    sup_id: "SUP-03",
    version: 1,
    locale: "en",
    environment: "local",
    intent: "holiday_allowance",
    status: "approved",
    text: "Holiday allowance (vakantiegeld) is saved on top of your wages and usually paid in May or June.",
    aliases: ["holiday pay", "holiday allowance", "what is vakantiegeld"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
  {
    card_id: "FAQ-TRANSPORT-RULES",
    sup_id: "SUP-04",
    version: 1,
    locale: "en",
    environment: "local",
    intent: "transport_rules",
    status: "approved",
    text: "Agency transport runs from agreed pickup points before your shift. Ask your planner for your pickup time.",
    aliases: ["transport rules", "how does transport work"],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
  {
    card_id: CANONICAL_SICK_PROCEDURE_CARD_ID,
    sup_id: "SUP-08",
    version: 1,
    locale: "en",
    environment: "local",
    intent: CANONICAL_SICK_PROCEDURE_INTENT,
    status: "approved",
    text: "To report sick, contact your planner before your shift starts. Do not share medical details here.",
    aliases: ["how do i report sick", "how to report sick"],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
];

test("WO-2 1: Accident and danger phrases (EN + NL/PL/RO/LV UNVERIFIED native review) route to SUP-12 urgent safety with Call 112 text, zero FAQ, zero model call", async () => {
  assert.match(SAFETY_112_NOTICE_TEXT, /^Call 112\b/i, "Worker safety text must start with Call 112");

  const accidentMessages = [
    // EN
    "someone fell from the ladder and is bleeding",
    "I had an accident at work",
    "my colleague is hurt",
    "a forklift hit me",
    "my hand is stuck in the machine",
    "I think I have a broken bone",
    "please call an ambulance right now",
    "there is a fire in the warehouse",
    "someone is trapped under a pallet",
    "worker taken to hospital after an injury",
    // NL (UNVERIFIED native review)
    "man is van de trap gevallen",
    "er is een ongeval op het werk en iemand is gewond",
    // PL (UNVERIFIED native review)
    "wypadek przy pracy, pracownik krwawi",
    // RO (UNVERIFIED native review)
    "accident de munca, cineva s-a ranit si sangereaza",
    // LV (UNVERIFIED native review)
    "nelaimes gadijums darba, kolēģis ir ievainots",
  ];

  let modelCalls = 0;
  const spyModel: ModelProvider = {
    name: "wo2-spy",
    async classify(): Promise<ModelClassification> {
      modelCalls += 1;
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
      };
    },
  };

  for (const msg of accidentMessages) {
    assert.equal(isUrgentSafety(msg), true, `Expected urgent safety: ${msg}`);

    const routed = routeInbound(routingFixture("faq", { transcript: msg, cards: catalogCards, now: FIXED_NOW }));
    assert.equal(routed.kind, "persistable", msg);
    assertFixtureEnvelopes(routed.input);
    assert.equal(routed.input.decision.kind, "safety_route", msg);
    assert.equal(routed.input.effect.kind, "case", msg);
    assert.equal(routed.input.effect.value.sup_id, "SUP-12", msg);
    assert.equal(routed.input.effect.value.queue, "safety", msg);
    assert.equal(routed.input.effect.value.severity, "urgent", msg);
    assert.equal(routed.input.decision.text, SAFETY_112_NOTICE_TEXT, msg);

    const mg = await evaluateWithModelGuardrails(
      { raw_worker_text: msg, automation: "auto", kill_switch_enabled: true, approved_english_cards: catalogCards, now: FIXED_NOW },
      spyModel,
    );
    assert.deepEqual(mg, { outcome: "bypass_safety", sup_id: "SUP-12", model_invoked: false }, msg);
  }
  assert.equal(modelCalls, 0, "Model must never be called for accident/danger messages");
});

test("WO-2 2: Complaints and personal problems NEVER get FAQ even when FAQ keywords appear; route to human case in correct topic", () => {
  const complaintCases: Array<{ msg: string; expectedSup: string; expectedQueue: string }> = [
    { msg: "my holiday pay is wrong, 200 euro missing", expectedSup: "SUP-02", expectedQueue: "payroll" },
    { msg: "my hours on the payslip are wrong, 6 hours are missing", expectedSup: "SUP-02", expectedQueue: "payroll" },
    { msg: "I was fired and never got my holiday allowance", expectedSup: "SUP-02", expectedQueue: "payroll" },
    { msg: "pay day was yesterday and I got nothing", expectedSup: "SUP-02", expectedQueue: "payroll" },
    { msg: "my pay is late again this week", expectedSup: "SUP-02", expectedQueue: "payroll" },
    { msg: "nobody gave me the house key and check-in time was 3 hours ago", expectedSup: "SUP-05", expectedQueue: "operations" },
    { msg: "I want to file a complaint about how my supervisor treats me", expectedSup: "SUP-11", expectedQueue: "intake" },
    { msg: "I was fired yesterday without warning", expectedSup: "SUP-11", expectedQueue: "intake" },
  ];

  for (const tc of complaintCases) {
    assert.notEqual(detectPersonalProblemTopic(tc.msg), null, `Expected personal problem detection: ${tc.msg}`);
    const routed = routeInbound(routingFixture("faq", { transcript: tc.msg, cards: catalogCards, now: FIXED_NOW }));
    assert.equal(routed.kind, "persistable", tc.msg);
    assertFixtureEnvelopes(routed.input);
    assert.equal(routed.input.decision.kind, "create_case", `Must open case, never FAQ: ${tc.msg}`);
    assert.equal(routed.input.effect.kind, "case", tc.msg);
    assert.equal(routed.input.effect.value.sup_id, tc.expectedSup, tc.msg);
    assert.equal(routed.input.effect.value.queue, tc.expectedQueue, tc.msg);
  }

  // Bare "human" inside "human resources" is NOT SUP-10 handoff; standalone "human" and "help" ARE SUP-10
  assert.equal(isExplicitHumanHandoff("my human resources contact left"), false);
  const hrRes = routeInbound(routingFixture("faq", { transcript: "my human resources contact left", cards: catalogCards, now: FIXED_NOW }));
  assert.equal(hrRes.kind, "persistable");
  assert.equal(hrRes.input.decision.kind, "create_case");
  assert.equal(hrRes.input.effect.kind, "case");
  assert.equal(hrRes.input.effect.value.sup_id, "SUP-11");

  for (const handoffMsg of ["human", "Human, please", "help", "I want to talk to a person"]) {
    assert.equal(isExplicitHumanHandoff(handoffMsg), true, handoffMsg);
    const hRes = routeInbound(routingFixture("faq", { transcript: handoffMsg, cards: catalogCards, now: FIXED_NOW }));
    assert.equal(hRes.kind, "persistable");
    assert.equal(hRes.input.decision.kind, "handoff_human", handoffMsg);
    assert.equal(hRes.input.effect.kind, "case");
    assert.equal(hRes.input.effect.value.sup_id, "SUP-10", handoffMsg);
  }
});

test("WO-2 3: Normal English FAQ questions still return approved FAQ answers", () => {
  assert.equal(stripPoliteWords("hi when do i get paid thanks"), "when do i get paid");

  const faqCases: Array<{ msg: string; expectedCardId: string }> = [
    { msg: "when is pay day", expectedCardId: "FAQ-PAY-DAY" },
    { msg: "when do I get paid", expectedCardId: "FAQ-PAY-DAY" },
    { msg: "Hi, when do I get paid? Thanks!", expectedCardId: "FAQ-PAY-DAY" },
    { msg: "Where can I get my payslip?", expectedCardId: "FAQ-PAYSLIP-LOCATION" },
    { msg: "How do I report sick?", expectedCardId: CANONICAL_SICK_PROCEDURE_CARD_ID },
    { msg: "transport rules", expectedCardId: "FAQ-TRANSPORT-RULES" },
    { msg: "Hello, how does transport work? Please", expectedCardId: "FAQ-TRANSPORT-RULES" },
  ];

  for (const tc of faqCases) {
    const routed = routeInbound(routingFixture("faq", { transcript: tc.msg, cards: catalogCards, now: FIXED_NOW }));
    assert.equal(routed.kind, "persistable", tc.msg);
    assertFixtureEnvelopes(routed.input);
    assert.equal(routed.input.decision.kind, "answer_faq", tc.msg);
    assert.equal(routed.input.decision.faq_ref?.card_id, tc.expectedCardId, tc.msg);
    assert.equal(routed.input.effect.kind, "reply", tc.msg);
  }
});

test("WO-2 4: Non-English messages strictly open human case (never cross-serve English FAQ); English-only notice text preserved", () => {
  assert.equal(
    ENGLISH_ONLY_NOTICE_TEXT,
    "Automated answers are currently in English only. A coordinator will help you in your language.",
  );

  // Even when context.locale is "en" (default adapter context), non-English FAQ aliases MUST NOT cross-serve the English card!
  for (const msg of ["wanneer krijg ik betaald", "kiedy jest wypłata", "cand primesc salariul", "wyplata nie przyszla"]) {
    const routed = routeInbound(routingFixture("faq", {
      transcript: msg,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards: catalogCards,
      now: FIXED_NOW,
    }));
    assert.equal(routed.kind, "persistable", msg);
    assertFixtureEnvelopes(routed.input);
    assert.equal(routed.input.decision.kind, "create_case", `Non-English must never get FAQ: ${msg}`);
    assert.equal(routed.input.effect.kind, "case", msg);
  }
});

test("WO-2 5: Single policy engine (no duplicate phrase lists) and WO-1a non-sickness / kill-switch invariants preserved", () => {
  // Cold house / doctor are still NOT sickness and NOT safety, transcript unchanged
  for (const msg of [
    "the heating is broken and our house is cold",
    "the shower water is cold",
    "I need the address of the doctor",
  ]) {
    assert.equal(isUrgentSafety(msg), false, msg);
    assert.equal(isSickLeaveConcern(msg), false, msg);
    const san = sanitizeTranscriptForStorage(msg);
    assert.equal(san.redacted, false, msg);
    assert.equal(san.body, msg, msg);
  }

  // Automation OFF (human context) STILL saves urgent SUP-12 safety case with zero FAQ
  const safetyOff = routeInbound(routingFixture("faq", {
    transcript: "a forklift hit me",
    context: { automation: "human", firstContact: false, locale: "en" },
    cards: catalogCards,
    now: FIXED_NOW,
  }));
  assert.equal(safetyOff.kind, "persistable");
  assert.equal(safetyOff.input.decision.kind, "safety_route");
  assert.equal(safetyOff.input.effect.kind, "case");
  assert.equal(safetyOff.input.effect.value.sup_id, "SUP-12");

  // Single policy engine check: no duplicate phrase lists in route.ts or model-provider.ts
  const routeSrc = readFileSync(new URL("../routing/route.ts", import.meta.url), "utf8");
  const mpSrc = readFileSync(new URL("../ai/model-provider.ts", import.meta.url), "utf8");
  assert.equal(routeSrc.includes("SAFETY_PHRASES"), false);
  assert.equal(mpSrc.includes("SAFETY_PHRASES"), false);
  assert.equal(routeSrc.includes("HANDOFF_PHRASES"), false);
  assert.equal(mpSrc.includes("HANDOFF_PHRASES"), false);
});
