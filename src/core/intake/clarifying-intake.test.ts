// RED-first unit tests for Spec 003 Slice 3C (T3C-01 & T3C-02):
//   - T3C-01: 5 approved static clarifying cards (INTAKE-CLARIFY-*-V1), max 2 questions,
//             mode="clarify_for_faq" turn-1/turn-2 state machine + hard-stop preemption.
//   - T3C-02: Zero literal "[SYNTHETIC]" prefix in any active approved English FAQ card
//             (cleaning FAQ-PAYSLIP-LOCATION en/lv & FAQ-HOUSING-CHECKIN en/nl via additive
//             migration 0012 while keeping synthetic=true and preserving v2 history) and
//             shared GDPR validation on all clarifying cards.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import {
  CLASSIFIER_INTAKE_QUESTION_IDS,
  CLASSIFIER_LANGUAGES,
  CLASSIFIER_RISK_FLAGS,
  type ModelClassification,
} from "../ai/model-provider.ts";
import {
  FORBIDDEN_INVENTED_POLICY_PATTERN,
  FORBIDDEN_PII_REQUEST_PATTERN,
} from "../policy/policy-engine.ts";
import { KNOWN_MIGRATION_IDS } from "../../desk/admin-health.ts";
import {
  APPROVED_CLARIFYING_CARDS,
  CLARIFY_INTAKE_MAX_QUESTIONS,
  getClarifyingCardById,
  getIntakeCardById,
  validateAllApprovedIntakeCards,
} from "./intake-cards.ts";
import {
  evaluateActiveIntakeTurn,
  evaluateTurn1ClarifyingIntake,
  isClassificationEligibleForClarifyingIntake,
  type ActiveIntakeSessionSnapshot,
} from "./intake-machine.ts";

const require = createRequire(import.meta.url);
const sharedGdpr = require("../../../desk/faq-gdpr-rules.cjs") as {
  findFaqGdprViolation: (card: {
    card_id: string;
    intent: string;
    locale: string;
    text: string;
    policy_owner?: string;
    approved_by?: string;
    source_ref?: string;
  }) => { field: string; kind: string; reason: string } | null;
};

const NOW = new Date("2026-12-27T01:00:00.000Z");

test("T3C-02 [RED]: all 5 INTAKE-CLARIFY-*-V1 cards are GDPR-clean, <=280 chars, max 2 questions, zero [SYNTHETIC], zero SLA", () => {
  assert.equal(CLARIFY_INTAKE_MAX_QUESTIONS, 2);
  assert.equal(APPROVED_CLARIFYING_CARDS.length, 5);
  for (const id of CLASSIFIER_INTAKE_QUESTION_IDS) {
    const card = getClarifyingCardById(id);
    assert.ok(card, `Missing approved clarifying card for ${id}`);
    assert.equal(getIntakeCardById(id)?.card_id, id);
    assert.equal(card.locale, "en");
    assert.equal(card.synthetic, true);
    if (card.card_id === "INTAKE-CLARIFY-GENERAL-V1") {
      assert.equal(card.questions.length, 1, "DEC-03/FR-007: INTAKE-CLARIFY-GENERAL-V1 must have exactly 1 question");
    } else {
      assert.ok(card.questions.length >= 1 && card.questions.length <= 2, `${id} must have 1-2 questions`);
    }
    assert.ok(card.questions[0]!.prompt.toLowerCase().includes("human"), `${id} Turn 1 must include 'human' skip hint`);
    for (const txt of [...card.questions.map((q) => q.prompt), card.handoff_text]) {
      assert.equal(/\[SYNTHETIC\]/i.test(txt), false, `${id} must not contain literal [SYNTHETIC]`);
      assert.ok(Array.from(txt).length <= 280, `${id} exceeds 280 chars: ${txt}`);
      assert.equal(FORBIDDEN_PII_REQUEST_PATTERN.test(txt), false, `${id} matched PII pattern: ${txt}`);
      assert.equal(FORBIDDEN_INVENTED_POLICY_PATTERN.test(txt), false, `${id} matched invented policy: ${txt}`);
      const gdpr = sharedGdpr.findFaqGdprViolation({
        card_id: card.card_id,
        intent: `clarify_${card.topic}`,
        locale: card.locale,
        text: txt,
        policy_owner: card.policy_owner,
        approved_by: card.approved_by,
        source_ref: card.source_ref,
      });
      assert.equal(gdpr, null, `${id} failed GDPR guard: ${JSON.stringify(gdpr)}`);
    }
  }
  assert.deepEqual(validateAllApprovedIntakeCards(), []);
});

test("T3C-02 [RED]: additive migration 0012 exists, is registered (12 total), and cleans [SYNTHETIC] prefix from FAQ-PAYSLIP-LOCATION (en/lv) & FAQ-HOUSING-CHECKIN (en/nl)", () => {
  assert.equal(KNOWN_MIGRATION_IDS.length, 12, "KNOWN_MIGRATION_IDS must include 0001..0012");
  assert.equal(KNOWN_MIGRATION_IDS.includes("0012_clarifying_intake_and_clean_synthetic_prefix"), true);

  const upPath = new URL("../../../migrations/0012_clarifying_intake_and_clean_synthetic_prefix.up.sql", import.meta.url);
  const downPath = new URL("../../../migrations/0012_clarifying_intake_and_clean_synthetic_prefix.down.sql", import.meta.url);
  assert.equal(existsSync(upPath), true, "0012 up migration must exist");
  assert.equal(existsSync(downPath), true, "0012 down migration must exist");

  const upSql = readFileSync(upPath, "utf8");
  assert.equal(upSql.includes("[SYNTHETIC]"), false, "0012 up SQL v3 card texts must NOT contain literal [SYNTHETIC]");
  assert.ok(upSql.includes("FAQ-PAYSLIP-LOCATION"));
  assert.ok(upSql.includes("FAQ-HOUSING-CHECKIN"));
  assert.ok(upSql.includes("clarify_for_faq"));
  assert.ok(upSql.includes("resolved_faq_card_id"));
});

function makeClassification(overrides: Partial<ModelClassification> = {}): ModelClassification {
  return {
    type: "unknown",
    topic: "pay",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-PAY-V1",
    language: "en",
    risk_flags: [],
    reason_code: "ambiguous_intent_needs_intake",
    ...overrides,
  };
}

test("T3C-01 [RED]: central clarifying-intake eligibility gate allows ONLY safe English FAQ/topic clarification and rejects every hard-stop class even with needs_intake=true", () => {
  // Allowed: clean English unknown or faq_question with card_id=null, needs_intake=true, 0 risk_flags
  assert.equal(isClassificationEligibleForClarifyingIntake(makeClassification({ type: "unknown" })), true);
  assert.equal(isClassificationEligibleForClarifyingIntake(makeClassification({ type: "faq_question" })), true);

  // Blocked: every hard-stop / non-clarifiable message type even when needs_intake=true + valid intake_question_id
  for (const blockedType of [
    "accident",
    "sick",
    "human_request",
    "attachment",
    "greeting",
    "complaint",
    "personal_case",
  ] as const) {
    const cls = makeClassification({ type: blockedType });
    assert.equal(
      isClassificationEligibleForClarifyingIntake(cls),
      false,
      `Gate must reject type=${blockedType} even when needs_intake=true`,
    );
    assert.equal(
      evaluateTurn1ClarifyingIntake({
        intakeEnabled: true,
        globalAutomationEnabled: true,
        conversationAutomationState: "auto",
        supId: "SUP-11",
        classification: cls,
        rawText: "ambiguous text",
        now: NOW,
      }),
      null,
      `evaluateTurn1ClarifyingIntake must reject type=${blockedType}`,
    );
  }

  // Blocked: every non-English language (D3 / DEC-02)
  for (const lang of CLASSIFIER_LANGUAGES.filter((l) => l !== "en")) {
    assert.equal(
      isClassificationEligibleForClarifyingIntake(makeClassification({ language: lang })),
      false,
      `Gate must reject non-English language=${lang}`,
    );
  }

  // Blocked: every risk flag (safety_112, sick_medical, pay_dispute, pii_sensitive, prompt_injection, non_english, multi_intent, attachment)
  for (const flag of CLASSIFIER_RISK_FLAGS) {
    assert.equal(
      isClassificationEligibleForClarifyingIntake(makeClassification({ risk_flags: [flag] })),
      false,
      `Gate must reject blocking risk_flag=${flag}`,
    );
  }

  // Blocked: card_id !== null, needs_intake=false, intake_question_id=null, or non-SUP-11 supId
  assert.equal(isClassificationEligibleForClarifyingIntake(makeClassification({ card_id: "FAQ-PAY-DAY" })), false);
  assert.equal(
    isClassificationEligibleForClarifyingIntake(makeClassification({ needs_intake: false, intake_question_id: null })),
    false,
  );
  assert.equal(isClassificationEligibleForClarifyingIntake(null), false);

  // Generic unknown caps strictly at 1 question; topic cards cap at max 2
  const generalPlan = evaluateTurn1ClarifyingIntake({
    intakeEnabled: true,
    globalAutomationEnabled: true,
    conversationAutomationState: "auto",
    supId: "SUP-11",
    classification: makeClassification({ topic: "other", intake_question_id: "INTAKE-CLARIFY-GENERAL-V1" }),
    rawText: "something unclear",
    now: NOW,
  });
  assert.ok(generalPlan);
  assert.equal(generalPlan.mode, "clarify_for_faq");
  assert.equal(generalPlan.card.card_id, "INTAKE-CLARIFY-GENERAL-V1");
  assert.equal(generalPlan.maxSteps, 1, "DEC-03/FR-007: generic unknown must cap at 1 question");

  const payPlan = evaluateTurn1ClarifyingIntake({
    intakeEnabled: true,
    globalAutomationEnabled: true,
    conversationAutomationState: "auto",
    supId: "SUP-11",
    classification: makeClassification({ topic: "pay", intake_question_id: "INTAKE-CLARIFY-PAY-V1" }),
    rawText: "money question",
    now: NOW,
  });
  assert.ok(payPlan);
  assert.equal(payPlan.mode, "clarify_for_faq");
  assert.equal(payPlan.card.card_id, "INTAKE-CLARIFY-PAY-V1");
  assert.equal(payPlan.maxSteps, 2);

  // Blocked when supId is not SUP-11 (e.g. SUP-12, SUP-08, SUP-10, SUP-02)
  for (const supId of ["SUP-12", "SUP-08", "SUP-10", "SUP-02", "SUP-04", "SUP-05"]) {
    assert.equal(
      evaluateTurn1ClarifyingIntake({
        intakeEnabled: true,
        globalAutomationEnabled: true,
        conversationAutomationState: "auto",
        supId,
        classification: makeClassification(),
        rawText: "money question",
        now: NOW,
      }),
      null,
      `evaluateTurn1ClarifyingIntake must reject non-SUP-11 supId=${supId}`,
    );
  }

  // Blocked when intake OFF, kill switch OFF, human takeover, attachment, non-EN
  assert.equal(
    evaluateTurn1ClarifyingIntake({
      intakeEnabled: false,
      globalAutomationEnabled: true,
      conversationAutomationState: "auto",
      supId: "SUP-11",
      classification: makeClassification(),
      rawText: "money question",
      now: NOW,
    }),
    null,
  );
  assert.equal(
    evaluateTurn1ClarifyingIntake({
      intakeEnabled: true,
      globalAutomationEnabled: false,
      conversationAutomationState: "auto",
      supId: "SUP-11",
      classification: makeClassification(),
      rawText: "money question",
      now: NOW,
    }),
    null,
  );
  assert.equal(
    evaluateTurn1ClarifyingIntake({
      intakeEnabled: true,
      globalAutomationEnabled: true,
      conversationAutomationState: "human",
      supId: "SUP-11",
      classification: makeClassification(),
      rawText: "money question",
      now: NOW,
    }),
    null,
  );
  assert.equal(
    evaluateTurn1ClarifyingIntake({
      intakeEnabled: true,
      globalAutomationEnabled: true,
      conversationAutomationState: "auto",
      supId: "SUP-11",
      classification: makeClassification(),
      attachmentPresent: true,
      rawText: "money question",
      now: NOW,
    }),
    null,
  );
  assert.equal(
    evaluateTurn1ClarifyingIntake({
      intakeEnabled: true,
      globalAutomationEnabled: true,
      conversationAutomationState: "auto",
      supId: "SUP-11",
      classification: makeClassification(),
      rawText: "wanneer krijg ik mijn salaris",
      now: NOW,
    }),
    null,
  );

  // Turn 2 hard-stop preemption during clarify_for_faq (safety, sick, handoff, PII, attachment, non-EN, skip, stop, expired)
  const activeSession: ActiveIntakeSessionSnapshot = {
    session_id: "11111111-1111-4111-8111-000000000099",
    case_id: "case-clarify-1",
    conversation_id: "conv_tg_clarify_1",
    topic: "pay",
    card_id: "INTAKE-CLARIFY-PAY-V1",
    mode: "clarify_for_faq",
    status: "active",
    current_step: 1,
    max_steps: 2,
    last_prompt_at: "2026-12-27T01:00:00.000Z",
    expires_at: "2026-12-27T01:15:00.000Z",
  };
  assert.deepEqual(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "someone fell and is bleeding",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }),
    { action: "preempt", reason: "safety" },
  );
  assert.deepEqual(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "I am sick today",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }),
    { action: "preempt", reason: "sick" },
  );
  assert.deepEqual(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "human",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }),
    { action: "preempt", reason: "handoff" },
  );
  assert.deepEqual(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "help",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }),
    { action: "preempt", reason: "handoff" },
  );
  assert.deepEqual(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "my BSN is 123456789",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }),
    { action: "preempt", reason: "sensitive_pii" },
  );
  assert.deepEqual(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "see attachment",
      attachmentPresent: true,
      messageType: "image",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }),
    { action: "preempt", reason: "attachment" },
  );
  assert.deepEqual(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "wanneer krijg ik mijn salaris",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }),
    { action: "preempt", reason: "non_english" },
  );
  assert.equal(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "skip",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }).action,
    "stop_by_worker",
  );
  assert.equal(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "stop",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }).action,
    "stop_by_worker",
  );
  assert.equal(
    evaluateActiveIntakeTurn({
      session: activeSession,
      rawText: "when is payday?",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:20:00.000Z"),
    }).action,
    "expired",
  );

  // Generic unknown session (max_steps=1) completes immediately on Turn 2 without asking Q2
  const generalSession: ActiveIntakeSessionSnapshot = {
    ...activeSession,
    topic: "general",
    card_id: "INTAKE-CLARIFY-GENERAL-V1",
    current_step: 1,
    max_steps: 1,
  };
  assert.equal(
    evaluateActiveIntakeTurn({
      session: generalSession,
      rawText: "still not sure what topic",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:02:00.000Z"),
    }).action,
    "complete",
  );
});
