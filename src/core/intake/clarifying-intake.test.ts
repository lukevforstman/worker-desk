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
import { CLASSIFIER_INTAKE_QUESTION_IDS } from "../ai/model-provider.ts";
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
    assert.ok(card.questions.length >= 1 && card.questions.length <= 2, `${id} must have 1-2 questions`);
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

test("T3C-01 [RED]: evaluateTurn1ClarifyingIntake starts clarify_for_faq (max 2) only when enabled/auto/English and respects all hard stops", () => {
  const plan = evaluateTurn1ClarifyingIntake({
    intakeEnabled: true,
    globalAutomationEnabled: true,
    conversationAutomationState: "auto",
    intakeQuestionId: "INTAKE-CLARIFY-PAY-V1",
    rawText: "money question",
    now: NOW,
  });
  assert.ok(plan);
  assert.equal(plan.mode, "clarify_for_faq");
  assert.equal(plan.card.card_id, "INTAKE-CLARIFY-PAY-V1");
  assert.ok(plan.maxSteps <= 2);

  // Blocked when intake OFF, kill switch OFF, human takeover, attachment, non-EN, or invalid ID
  assert.equal(
    evaluateTurn1ClarifyingIntake({
      intakeEnabled: false,
      globalAutomationEnabled: true,
      conversationAutomationState: "auto",
      intakeQuestionId: "INTAKE-CLARIFY-PAY-V1",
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
      intakeQuestionId: "INTAKE-CLARIFY-PAY-V1",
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
      intakeQuestionId: "INTAKE-CLARIFY-PAY-V1",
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
      intakeQuestionId: "INTAKE-CLARIFY-PAY-V1",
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
      intakeQuestionId: "INTAKE-CLARIFY-PAY-V1",
      rawText: "wanneer krijg ik mijn salaris",
      now: NOW,
    }),
    null,
  );

  // Turn 2 hard-stop preemption during clarify_for_faq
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
      rawText: "when is payday?",
      lastPromptStillPending: false,
      now: new Date("2026-12-27T01:20:00.000Z"),
    }).action,
    "expired",
  );
});
