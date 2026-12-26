// Spec Kit 001-worker-intake-conversation — Unit Tests (T-1).
// Proves:
//   - INTAKE_CONVERSATION_ENABLED defaults strictly false (ID-8).
//   - All 4 approved intake cards pass shared GDPR guard (desk/faq-gdpr-rules.cjs),
//     <= 280 chars per prompt, synthetic: true, zero invented policy/SLA/promises (ID-1, ID-7).
//   - Pure deterministic state machine covers all 10 journeys, stop words (skip/stop/human/help),
//     mid-intake preemption (accident/sick/attachment/PII/non-EN), double-text merge,
//     answer redaction, and silent 15-minute timeout (ID-2..ID-5).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import {
  FORBIDDEN_INVENTED_POLICY_PATTERN,
  FORBIDDEN_PII_REQUEST_PATTERN,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
} from "../policy/policy-engine.ts";
import {
  APPROVED_INTAKE_CARDS,
  INTAKE_HARD_MAX_QUESTIONS,
  INTAKE_SKIP_HANDOFF_TEXT,
  INTAKE_TIMEOUT_MS,
  getIntakeCardById,
  getIntakeCardForSupId,
  parseIntakeConversationEnabled,
  validateAllApprovedIntakeCards,
} from "./intake-cards.ts";
import {
  evaluateActiveIntakeTurn,
  evaluateTurn1Intake,
  isIntakeSessionExpired,
  redactIntakeAnswer,
  type ActiveIntakeSessionSnapshot,
} from "./intake-machine.ts";

const require = createRequire(import.meta.url);
const sharedGdpr = require("../../../desk/faq-gdpr-rules.cjs") as {
  findFaqGdprViolation: (card: {
    card_id: string;
    intent: string;
    locale: string;
    text: string;
    aliases?: string[];
    policy_owner?: string;
    approved_by?: string;
    source_ref?: string;
  }) => { field: string; kind: string; reason: string } | null;
};

test("ID-8: parseIntakeConversationEnabled defaults strictly false", () => {
  assert.equal(parseIntakeConversationEnabled(undefined), false);
  assert.equal(parseIntakeConversationEnabled(""), false);
  assert.equal(parseIntakeConversationEnabled("false"), false);
  assert.equal(parseIntakeConversationEnabled("0"), false);
  assert.equal(parseIntakeConversationEnabled("no"), false);
  assert.equal(parseIntakeConversationEnabled("off"), false);
  assert.equal(parseIntakeConversationEnabled("random"), false);
  assert.equal(parseIntakeConversationEnabled("true"), true);
  assert.equal(parseIntakeConversationEnabled("TRUE"), true);
  assert.equal(parseIntakeConversationEnabled("1"), true);
  assert.equal(parseIntakeConversationEnabled("yes"), true);
});

test("ID-1 & ID-7: all approved intake cards are synthetic, GDPR-clean, <= 280 chars, and have zero invented policy", () => {
  assert.equal(INTAKE_HARD_MAX_QUESTIONS, 3);
  assert.equal(INTAKE_TIMEOUT_MS, 15 * 60_000);
  assert.equal(APPROVED_INTAKE_CARDS.length, 4);

  const violations = validateAllApprovedIntakeCards();
  assert.deepEqual(violations, [], `Expected 0 GDPR/policy violations, got: ${JSON.stringify(violations)}`);

  for (const card of APPROVED_INTAKE_CARDS) {
    assert.equal(card.synthetic, true, `${card.card_id} must be synthetic: true`);
    assert.equal(card.locale, "en", `${card.card_id} must be English-only (D3/ID-5)`);
    assert.ok(card.questions.length >= 1 && card.questions.length <= INTAKE_HARD_MAX_QUESTIONS);

    const turn1 = card.questions[0]!;
    assert.ok(turn1.prompt.toLowerCase().includes("human"), `${card.card_id} Turn 1 must include 'human' skip hint`);

    const allTexts = [...card.questions.map((q) => q.prompt), card.handoff_text, INTAKE_SKIP_HANDOFF_TEXT];
    for (const txt of allTexts) {
      assert.ok(Array.from(txt).length <= 280, `${card.card_id} prompt exceeds 280 chars: ${txt}`);
      assert.equal(FORBIDDEN_PII_REQUEST_PATTERN.test(txt), false, `${card.card_id} matched PII pattern: ${txt}`);
      assert.equal(
        FORBIDDEN_INVENTED_POLICY_PATTERN.test(txt),
        false,
        `${card.card_id} matched invented policy pattern: ${txt}`,
      );
      const gdpr = sharedGdpr.findFaqGdprViolation({
        card_id: card.card_id,
        intent: `intake_${card.topic}`,
        locale: card.locale,
        text: txt,
        policy_owner: card.policy_owner,
        approved_by: card.approved_by,
        source_ref: card.source_ref,
      });
      assert.equal(gdpr, null, `${card.card_id} failed shared GDPR guard: ${JSON.stringify(gdpr)}`);
    }
  }
});

test("ID-2, ID-4, ID-5: SUP-to-card mapping enforces exact question counts (2 for pay/housing/transport, 1 for general, 0 for sick/accident/handoff)", () => {
  assert.equal(getIntakeCardForSupId("SUP-02")?.card_id, "INTAKE-PAY-V1");
  assert.equal(getIntakeCardForSupId("SUP-02")?.questions.length, 2);

  assert.equal(getIntakeCardForSupId("SUP-05")?.card_id, "INTAKE-HOUSING-V1");
  assert.equal(getIntakeCardForSupId("SUP-05")?.questions.length, 2);

  assert.equal(getIntakeCardForSupId("SUP-04")?.card_id, "INTAKE-TRANSPORT-V1");
  assert.equal(getIntakeCardForSupId("SUP-04")?.questions.length, 2);

  assert.equal(getIntakeCardForSupId("SUP-11")?.card_id, "INTAKE-GENERAL-V1");
  assert.equal(getIntakeCardForSupId("SUP-11")?.questions.length, 1);

  assert.equal(getIntakeCardForSupId("SUP-08"), null, "Sick SUP-08 must have 0 intake questions (ID-2)");
  assert.equal(getIntakeCardForSupId("SUP-12"), null, "Accident SUP-12 must have 0 intake questions");
  assert.equal(getIntakeCardForSupId("SUP-10"), null, "Human handoff SUP-10 must have 0 intake questions");
  assert.equal(getIntakeCardById("INTAKE-PAY-V1")?.topic, "pay");
});

test("Turn 1 eligibility covers feature flag OFF, kill switch OFF, takeover, sick, accident, non-EN, attachment, and eligible topics", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const base = {
    intakeEnabled: true,
    globalAutomationEnabled: true,
    conversationAutomationState: "auto" as const,
    supId: "SUP-02",
    attachmentPresent: false,
    localeHint: "en",
    contextLocale: "en",
    rawText: "My pay is wrong this week",
    now,
  };

  // Feature flag OFF -> null (preserves WO-3 exactly)
  assert.equal(evaluateTurn1Intake({ ...base, intakeEnabled: false }), null);
  // Kill switch OFF -> null
  assert.equal(evaluateTurn1Intake({ ...base, globalAutomationEnabled: false }), null);
  // Conversation already taken over by human -> null
  assert.equal(evaluateTurn1Intake({ ...base, conversationAutomationState: "human" }), null);
  // Sick (ID-2) -> null
  assert.equal(evaluateTurn1Intake({ ...base, supId: "SUP-08", rawText: "I am sick today" }), null);
  // Accident -> null
  assert.equal(evaluateTurn1Intake({ ...base, supId: "SUP-12", rawText: "I fell and am bleeding" }), null);
  // Attachment -> null
  assert.equal(evaluateTurn1Intake({ ...base, supId: "SUP-11", attachmentPresent: true }), null);
  // Non-English text or locale (ID-5) -> null
  assert.equal(evaluateTurn1Intake({ ...base, rawText: "Wanneer krijg ik mijn salaris?" }), null);
  assert.equal(evaluateTurn1Intake({ ...base, localeHint: "pl" }), null);
  assert.equal(evaluateTurn1Intake({ ...base, contextLocale: "nl" }), null);

  // Eligible Pay Turn 1 -> combined Ack + Q1, step 1/2, expires +15m
  const payStart = evaluateTurn1Intake(base);
  assert.ok(payStart);
  assert.equal(payStart.card.card_id, "INTAKE-PAY-V1");
  assert.equal(payStart.step, 1);
  assert.equal(payStart.maxSteps, 2);
  assert.equal(payStart.replyKind, "acknowledgment");
  assert.equal(payStart.expiresAt.toISOString(), "2026-12-26T12:15:00.000Z");

  // Eligible Housing Turn 1 (including cold house non-sick!)
  const housingStart = evaluateTurn1Intake({
    ...base,
    supId: "SUP-05",
    rawText: "the heating is broken and our house is cold",
  });
  assert.ok(housingStart);
  assert.equal(housingStart.card.card_id, "INTAKE-HOUSING-V1");

  // Eligible Unknown Turn 1 (ID-4: 1 question)
  const generalStart = evaluateTurn1Intake({
    ...base,
    supId: "SUP-11",
    rawText: "I need help with something",
  });
  assert.ok(generalStart);
  assert.equal(generalStart.card.card_id, "INTAKE-GENERAL-V1");
  assert.equal(generalStart.maxSteps, 1);
});

test("Active intake turn reducer: Q1 -> Q2 -> handoff, skip/stop, preemption (accident/sick/human/attachment/PII/non-EN), double-text, and 15m timeout", () => {
  const t0 = new Date("2026-12-26T12:00:00.000Z");
  const sessionQ1: ActiveIntakeSessionSnapshot = {
    session_id: "sess-1",
    case_id: "case-1",
    conversation_id: "conv_tg_1",
    topic: "pay",
    card_id: "INTAKE-PAY-V1",
    status: "active",
    current_step: 1,
    max_steps: 2,
    last_prompt_at: t0.toISOString(),
    expires_at: new Date(t0.getTime() + INTAKE_TIMEOUT_MS).toISOString(),
  };

  // Timeout check: 14m59s not expired; 15m00s expired
  assert.equal(isIntakeSessionExpired(sessionQ1, new Date(t0.getTime() + 15 * 60_000 - 1000)), false);
  assert.equal(isIntakeSessionExpired(sessionQ1, new Date(t0.getTime() + 15 * 60_000)), true);

  // Rapid double-text within 15s while Q1 is still pending -> merge without re-asking Q1
  const doubleText = evaluateActiveIntakeTurn({
    session: sessionQ1,
    rawText: "actually also last week",
    attachmentPresent: false,
    messageType: "text",
    localeHint: "en",
    lastPromptStillPending: true,
    now: new Date(t0.getTime() + 5_000),
  });
  assert.equal(doubleText.action, "merge_double_text");

  // Turn 2 answer to Q1 -> advances to step 2 and queues Q2 as follow_up
  const afterQ1 = evaluateActiveIntakeTurn({
    session: sessionQ1,
    rawText: "Week 51",
    attachmentPresent: false,
    messageType: "text",
    localeHint: "en",
    lastPromptStillPending: false,
    now: new Date(t0.getTime() + 30_000),
  });
  assert.equal(afterQ1.action, "ask_next");
  assert.equal(afterQ1.answeredStep, 1);
  assert.equal(afterQ1.questionKey, "pay_period");
  assert.equal(afterQ1.answerRedacted, "Week 51");
  assert.equal(afterQ1.redacted, false);
  assert.equal(afterQ1.nextStep, 2);
  assert.equal(afterQ1.replyKind, "follow_up");
  assert.equal(afterQ1.replyText, getIntakeCardById("INTAKE-PAY-V1")!.questions[1]!.prompt);

  // Turn 3 answer to Q2 -> completes session + sends calm handoff follow_up
  const sessionQ2: ActiveIntakeSessionSnapshot = {
    ...sessionQ1,
    current_step: 2,
    last_prompt_at: new Date(t0.getTime() + 30_000).toISOString(),
    expires_at: new Date(t0.getTime() + 30_000 + INTAKE_TIMEOUT_MS).toISOString(),
  };
  const afterQ2 = evaluateActiveIntakeTurn({
    session: sessionQ2,
    rawText: "6 overtime hours are missing",
    attachmentPresent: false,
    messageType: "text",
    localeHint: "en",
    lastPromptStillPending: false,
    now: new Date(t0.getTime() + 60_000),
  });
  assert.equal(afterQ2.action, "complete");
  assert.equal(afterQ2.answeredStep, 2);
  assert.equal(afterQ2.questionKey, "issue_type");
  assert.equal(afterQ2.replyKind, "follow_up");
  assert.equal(afterQ2.replyText, getIntakeCardById("INTAKE-PAY-V1")!.handoff_text);

  // Worker writes "skip" or "stop" -> stopped_by_worker + calm handoff follow_up
  for (const word of ["skip", "Skip please", "stop"]) {
    const skipped = evaluateActiveIntakeTurn({
      session: sessionQ1,
      rawText: word,
      attachmentPresent: false,
      messageType: "text",
      localeHint: "en",
      lastPromptStillPending: false,
      now: new Date(t0.getTime() + 30_000),
    });
    assert.equal(skipped.action, "stop_by_worker", `Expected stop_by_worker for "${word}"`);
    assert.equal(skipped.replyKind, "follow_up");
    assert.equal(skipped.replyText, INTAKE_SKIP_HANDOFF_TEXT);
  }

  // Mid-intake preemptions: human/help, accident, sick, attachment, PII, non-EN
  const preemptCases = [
    { label: "human", rawText: "human", attachmentPresent: false, localeHint: "en" },
    { label: "help", rawText: "help", attachmentPresent: false, localeHint: "en" },
    { label: "accident", rawText: "I fell off a ladder and bleeding", attachmentPresent: false, localeHint: "en" },
    { label: "sick", rawText: "I am sick and cannot come tomorrow", attachmentPresent: false, localeHint: "en" },
    { label: "attachment", rawText: "here is a photo", attachmentPresent: true, localeHint: "en" },
    { label: "pii_bsn", rawText: "Week 51 my number is 123456789", attachmentPresent: false, localeHint: "en" },
    { label: "pii_iban", rawText: "NL91ABNA0417164300", attachmentPresent: false, localeHint: "en" },
    { label: "non_english", rawText: "Wanneer krijg ik mijn salaris?", attachmentPresent: false, localeHint: "nl" },
  ];
  for (const pc of preemptCases) {
    const res = evaluateActiveIntakeTurn({
      session: sessionQ1,
      rawText: pc.rawText,
      attachmentPresent: pc.attachmentPresent,
      messageType: pc.attachmentPresent ? "image" : "text",
      localeHint: pc.localeHint,
      lastPromptStillPending: false,
      now: new Date(t0.getTime() + 30_000),
    });
    assert.equal(res.action, "preempt", `Expected preempt for ${pc.label}`);
  }

  // Redaction helper defense-in-depth (ASCII + Unicode Nd digits)
  const r1 = redactIntakeAnswer("Week 51 123456789");
  assert.equal(r1.redacted, true);
  assert.equal(r1.answerRedacted, REDACTED_SENSITIVE_TRANSCRIPT_TEXT);
  const r2 = redactIntakeAnswer("Week 51 ١٢٣٤٥٦٧٨٩");
  assert.equal(r2.redacted, true);
  assert.equal(r2.answerRedacted, REDACTED_SENSITIVE_TRANSCRIPT_TEXT);
  const r3 = redactIntakeAnswer("Week 51");
  assert.equal(r3.redacted, false);
  assert.equal(r3.answerRedacted, "Week 51");
});
