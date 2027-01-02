// RED-first pure unit tests for Ponytail Central Decision Gate (SPEC-003-3C-B, OD-1..OD-3).
// Proves:
//   - OD-1: Pre-case clarifying session (case_id=null while active), FAQ match -> 0 cases, escalation -> 1 scoped case.
//   - OD-2: Max 1 clarifying question on ALL 5 INTAKE-CLARIFY-*-V1 cards (no Turn 3).
//   - OD-3: Spec 001 post_case_triage strictly parked when CLASSIFIER_MODE=on (one mode only).
//   - Exhaustive coverage of all 9 types, 8 risk_flags, 7 languages, 11 GuardedDecision outcomes,
//     3 classifier modes, Turn 1 & Turn 2, fixed-rule preemptions, double-text complaint, fallback SUP-08,
//     model sick/PII transcript redaction override, and takeover/kill-switch race handling.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import {
  CLASSIFIER_INTAKE_QUESTION_IDS,
  CLASSIFIER_LANGUAGES,
  CLASSIFIER_MESSAGE_TYPES,
  CLASSIFIER_RISK_FLAGS,
  type GuardedDecision,
  type ModelClassification,
} from "../ai/model-provider.ts";
import {
  APPROVED_CLARIFYING_CARDS,
  CLARIFY_INTAKE_MAX_QUESTIONS,
  getClarifyingCardById,
  validateAllApprovedIntakeCards,
} from "../intake/intake-cards.ts";
import {
  isClassificationEligibleForClarifyingIntake,
} from "../intake/intake-machine.ts";
import type { ActiveIntakeLookupResult } from "../intake/intake-store.ts";
import type { NormalizedEvent } from "../persistence/persist.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  FORBIDDEN_INVENTED_POLICY_PATTERN,
  FORBIDDEN_PII_REQUEST_PATTERN,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../policy/policy-engine.ts";
import { KNOWN_MIGRATION_IDS } from "../../desk/admin-health.ts";
import type { RoutingCard } from "./route.ts";
import {
  deriveCaseVisibility,
  evaluateDeterministicStage,
  evaluatePostModelStage,
  type DecisionGateInput,
} from "./decision-gate.ts";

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

const NOW = new Date("2026-12-27T12:00:00.000Z");
const MODEL_ID = { provider: "fixed-test", name: "ponytail-unit" };

const SAMPLE_CARDS: readonly RoutingCard[] = [
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "pay_day",
    status: "approved",
    text: "Pay is sent every week or every four weeks depending on your contract.",
    aliases: ["when is payday", "when do we get paid"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-05",
    synthetic: true,
  },
  {
    card_id: "FAQ-HOUSING-CHECKIN",
    sup_id: "SUP-05",
    version: 3,
    locale: "en",
    environment: "staging",
    intent: "housing_checkin_time",
    status: "approved",
    text: "Check-in timing for housing is listed in your arrival instructions.",
    aliases: ["housing check in time", "check in timing"],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-08",
    review_by: "2027-03-06",
    synthetic: true,
  },
  {
    card_id: "FAQ-SICK-PROCEDURE",
    sup_id: "SUP-08",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "sick_report_procedure",
    status: "approved",
    text: "Call your agency contact before your shift starts to report sick.",
    aliases: ["how do i report sick", "how do i call in sick"],
    approved_by: "SYNTH-OWNER-WELFARE",
    effective_from: "2026-12-08",
    review_by: "2027-02-20",
    synthetic: true,
  },
];

function makeEvent(overrides: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return {
    event_id: "11111111-1111-4111-8111-000000000001",
    environment: "staging",
    inbox_id: "inbox-ponytail",
    provider: "meta_cloud_api",
    provider_account_id: "900000000000001",
    provider_message_id: "wamid.SYNTH-PNY-1",
    dedupe_key: "staging:900000000000002:wamid.SYNTH-PNY-1",
    signature_verified: true,
    worker_ref: "worker:synth_pny_1",
    conversation_id: "conv_pny_1",
    message_type: "text",
    attachment_present: false,
    text_ref: "text_ref:11111111-1111-4111-8111-000000000001",
    locale_hint: "en",
    provider_timestamp: NOW.toISOString(),
    received_at: NOW.toISOString(),
    ...overrides,
  };
}

function makeCls(overrides: Partial<ModelClassification> = {}): ModelClassification {
  return {
    type: "unknown",
    topic: "pay",
    card_id: null,
    needs_intake: true,
    intake_question_id: "INTAKE-CLARIFY-PAY-V1",
    language: "en",
    risk_flags: [],
    reason_code: "ambiguous_intent_needs_intake",
    confidence: 0.92,
    ...overrides,
  };
}

function makeClarifyActiveSession(overrides: Partial<ActiveIntakeLookupResult> = {}): ActiveIntakeLookupResult {
  return {
    session: {
      session_id: "22222222-2222-4222-8222-000000000001",
      case_id: null,
      conversation_id: "conv_pny_1",
      topic: "pay",
      card_id: "INTAKE-CLARIFY-PAY-V1",
      mode: "clarify_for_faq",
      resolved_faq_card_id: null,
      initial_text_redacted: "question about my housing",
      status: "active",
      current_step: 1,
      max_steps: 1,
      last_prompt_at: "2026-12-27T11:58:00.000Z",
      expires_at: "2026-12-27T12:13:00.000Z",
    },
    caseSupId: null,
    caseQueue: null,
    caseSeverity: null,
    caseState: null,
    lastPromptStillPending: false,
    priorAnswers: [],
    ...overrides,
  };
}

function makeGateInput(overrides: Partial<DecisionGateInput> = {}): DecisionGateInput {
  return {
    event: makeEvent(),
    rawText: "question about pay stuff",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards: SAMPLE_CARDS,
    globalAutomationEnabled: true,
    conversationAutomationState: "auto",
    intakeEnabled: true,
    classifierMode: "on",
    hasClassifierProvider: true,
    activeSession: null,
    now: NOW,
    nextId: () => "33333333-3333-4333-8333-000000000001",
    ...overrides,
  };
}

test("OD-2 & migration 0013: all 5 INTAKE-CLARIFY-*-V1 cards have strictly max 1 question, GDPR-clean, 0 [SYNTHETIC], and 0013 is registered", () => {
  assert.equal(CLARIFY_INTAKE_MAX_QUESTIONS, 1, "OD-2: Ponytail clarifying intake MUST cap at strictly 1 question");
  assert.equal(APPROVED_CLARIFYING_CARDS.length, 5);
  assert.equal(KNOWN_MIGRATION_IDS.includes("0013_clarifying_intake_precase"), true);
  const upPath = new URL("../../../migrations/0013_clarifying_intake_precase.up.sql", import.meta.url);
  const downPath = new URL("../../../migrations/0013_clarifying_intake_precase.down.sql", import.meta.url);
  assert.equal(existsSync(upPath), true);
  assert.equal(existsSync(downPath), true);
  const upSql = readFileSync(upPath, "utf8");
  assert.ok(upSql.includes("DROP NOT NULL"), "0013 must allow nullable case_id for pre-case clarifying");
  assert.ok(upSql.includes("initial_text_redacted"));
  assert.ok(upSql.includes("resolved_faq_card_id"));

  for (const id of CLASSIFIER_INTAKE_QUESTION_IDS) {
    const card = getClarifyingCardById(id);
    assert.ok(card, `Missing clarifying card ${id}`);
    assert.equal(card.questions.length, 1, `OD-2: ${id} must have strictly 1 question (no Turn 3)`);
    assert.equal(card.locale, "en");
    assert.equal(card.synthetic, true);
    assert.ok(card.questions[0]!.prompt.toLowerCase().includes("human"));
    for (const txt of [card.questions[0]!.prompt, card.handoff_text]) {
      assert.equal(/\[SYNTHETIC\]/i.test(txt), false);
      assert.ok(Array.from(txt).length <= 280);
      assert.equal(FORBIDDEN_PII_REQUEST_PATTERN.test(txt), false);
      assert.equal(FORBIDDEN_INVENTED_POLICY_PATTERN.test(txt), false);
      assert.equal(
        sharedGdpr.findFaqGdprViolation({
          card_id: card.card_id,
          intent: `clarify_${card.topic}`,
          locale: card.locale,
          text: txt,
          policy_owner: card.policy_owner,
          approved_by: card.approved_by,
          source_ref: card.source_ref,
        }),
        null,
      );
    }
  }
  assert.deepEqual(validateAllApprovedIntakeCards(), []);
});

test("Fixed deterministic stage: safety, handoff, attachment, PII (0 intake!), sick, complaints (0 intake when mode=on), non-EN (incl. locale_hint), and exact FAQ", () => {
  // Visibility helper
  assert.equal(deriveCaseVisibility("payroll"), "restricted");
  assert.equal(deriveCaseVisibility("restricted_welfare"), "restricted");
  assert.equal(deriveCaseVisibility("intake"), "queue");
  assert.equal(deriveCaseVisibility("operations"), "queue");
  assert.equal(deriveCaseVisibility("safety"), "queue");

  // 1. Safety -> SUP-12 urgent, 0 intake
  const s12 = evaluateDeterministicStage(makeGateInput({ rawText: "forklift hit my leg bleeding" }));
  assert.equal(s12.stage, "decided");
  assert.equal(s12.plan.kind, "open_case");
  assert.equal(s12.plan.supId, "SUP-12");
  assert.equal(s12.plan.notice?.kind, "safety");
  assert.equal(s12.plan.notice?.text, SAFETY_112_NOTICE_TEXT);
  assert.equal(s12.plan.sessionOp.kind, "none");

  // 2. PII on Turn 1 -> 0 intake EVEN when classifierMode="off" (fixes D-02!)
  for (const mode of ["off", "shadow", "on"] as const) {
    const pii = evaluateDeterministicStage(
      makeGateInput({ rawText: "My BSN is 123456789", classifierMode: mode }),
    );
    assert.equal(pii.stage, "decided");
    assert.equal(pii.plan.kind, "open_case");
    assert.equal(pii.plan.supId, "SUP-11");
    assert.equal(pii.plan.sessionOp.kind, "none", `PII on Turn 1 must NEVER start intake (mode=${mode})`);
    assert.equal(pii.plan.notice?.text, NEW_CASE_NOTICE_TEXT);
    assert.equal(pii.plan.transcriptRedactionOverride, "sensitive_identifier");
  }

  // 3. General complaint on Turn 1 -> 0 intake EVEN when classifierMode="off" (fixes D-10!)
  for (const mode of ["off", "shadow", "on"] as const) {
    const cmp = evaluateDeterministicStage(
      makeGateInput({ rawText: "I was fired unfairly by my supervisor", classifierMode: mode }),
    );
    assert.equal(cmp.stage, "decided");
    assert.equal(cmp.plan.kind, "open_case");
    assert.equal(cmp.plan.supId, "SUP-11");
    assert.equal(cmp.plan.sessionOp.kind, "none", `Complaint on Turn 1 must NEVER start intake (mode=${mode})`);
    assert.equal(cmp.plan.notice?.text, NEW_CASE_NOTICE_TEXT);
  }

  // 4. OD-3: Fixed pay complaint parks Spec 001 post_case_triage when classifierMode="on" (0 intake!)
  const payOn = evaluateDeterministicStage(
    makeGateInput({ rawText: "My pay is wrong this week", classifierMode: "on" }),
  );
  assert.equal(payOn.stage, "decided");
  assert.equal(payOn.plan.kind, "open_case");
  assert.equal(payOn.plan.supId, "SUP-02");
  assert.equal(payOn.plan.queue, "payroll");
  assert.equal(payOn.plan.visibility, "restricted");
  assert.equal(payOn.plan.sessionOp.kind, "none", "OD-3: post_case_triage must be parked when classifierMode=on");
  assert.equal(payOn.plan.notice?.text, SYNTHETIC_PAYROLL_ACK_TEXT);

  // 5. Non-English via event.locale_hint='nl' caught deterministically BEFORE model (fixes route.ts gap!)
  const nlHint = evaluateDeterministicStage(
    makeGateInput({
      event: makeEvent({ locale_hint: "nl" }),
      rawText: "question about pay stuff",
    }),
  );
  assert.equal(nlHint.stage, "decided");
  assert.equal(nlHint.plan.kind, "open_case");
  assert.equal(nlHint.plan.notice?.text, ENGLISH_ONLY_NOTICE_TEXT);
  assert.equal(nlHint.plan.sessionOp.kind, "none");

  // 6. Exact EN FAQ -> serve_faq, 0 cases
  const faq = evaluateDeterministicStage(makeGateInput({ rawText: "when is payday?" }));
  assert.equal(faq.stage, "decided");
  assert.equal(faq.plan.kind, "serve_faq");
  assert.equal(faq.plan.card.card_id, "FAQ-PAY-DAY");
});

test("Exhaustive post-model matrix: all 9 types x 8 risk_flags x 7 languages x 11 GuardedDecision outcomes x Turn 1/2 x shadow/on x races", () => {
  const t1Det = evaluateDeterministicStage(makeGateInput({ rawText: "question about pay stuff" }));
  assert.equal(t1Det.stage, "need_model");

  // A. Only clean EN faq_question|unknown with card_id=null, needs_intake=true, risk_flags=[] triggers ask_clarify on Turn 1
  for (const type of CLASSIFIER_MESSAGE_TYPES) {
    const cls = makeCls({ type });
    const eligible = isClassificationEligibleForClarifyingIntake(cls);
    const expectedEligible = type === "faq_question" || type === "unknown";
    assert.equal(eligible, expectedEligible, `type=${type} eligibility mismatch`);

    const guarded: GuardedDecision = {
      outcome: "classified_case",
      model_invoked: true,
      provider: "fixed-test:ponytail-unit",
      classification: cls,
      sup_id: type === "accident" ? "SUP-12" : type === "sick" ? "SUP-08" : type === "human_request" ? "SUP-10" : type === "complaint" ? "SUP-02" : "SUP-11",
      queue: type === "accident" ? "safety" : type === "sick" ? "restricted_welfare" : type === "complaint" ? "payroll" : "intake",
      severity: type === "accident" ? "urgent" : "routine",
      summary: "test",
      send_text: type === "accident" ? SAFETY_112_NOTICE_TEXT : type === "sick" ? SICK_CASE_NOTICE_TEXT : NEW_CASE_NOTICE_TEXT,
    };
    const plan = evaluatePostModelStage({
      det: t1Det,
      mode: "on",
      modelId: MODEL_ID,
      guarded,
      errorCode: null,
      latencyMs: 50,
      freshGlobalAutomationEnabled: true,
      freshConversationAutomationState: "auto",
      intakeEnabled: true,
      activeSession: null,
      now: NOW,
    });
    if (expectedEligible) {
      assert.equal(plan.kind, "ask_clarify", `type=${type} should trigger ask_clarify`);
      assert.equal(plan.sessionOp.kind, "start_clarify");
      assert.equal(plan.card.card_id, "INTAKE-CLARIFY-PAY-V1");
    } else {
      assert.equal(plan.kind, "open_case", `type=${type} must open_case, NEVER ask_clarify`);
      assert.equal(plan.sessionOp.kind, "none");
      if (type === "sick") {
        assert.equal(plan.transcriptRedactionOverride, "health_details");
      }
    }
  }

  // B. All 8 risk_flags block ask_clarify; sick_medical & pii_sensitive set transcriptRedactionOverride
  for (const flag of CLASSIFIER_RISK_FLAGS) {
    const cls = makeCls({ type: "unknown", risk_flags: [flag] });
    assert.equal(isClassificationEligibleForClarifyingIntake(cls), false);
    const plan = evaluatePostModelStage({
      det: t1Det,
      mode: "on",
      modelId: MODEL_ID,
      guarded: {
        outcome: "classified_case",
        model_invoked: true,
        provider: "fixed-test:ponytail-unit",
        classification: cls,
        sup_id: flag === "safety_112" ? "SUP-12" : flag === "sick_medical" ? "SUP-08" : flag === "pay_dispute" ? "SUP-02" : "SUP-11",
        queue: flag === "safety_112" ? "safety" : flag === "sick_medical" ? "restricted_welfare" : flag === "pay_dispute" ? "payroll" : "intake",
        severity: flag === "safety_112" ? "urgent" : "routine",
        summary: "test",
        send_text: NEW_CASE_NOTICE_TEXT,
      },
      errorCode: null,
      latencyMs: 20,
      freshGlobalAutomationEnabled: true,
      freshConversationAutomationState: "auto",
      intakeEnabled: true,
      activeSession: null,
      now: NOW,
    });
    assert.equal(plan.kind, "open_case", `risk_flag=${flag} must NEVER ask_clarify`);
    if (flag === "sick_medical") assert.equal(plan.transcriptRedactionOverride, "health_details");
    if (flag === "pii_sensitive") assert.equal(plan.transcriptRedactionOverride, "sensitive_identifier");
  }

  // C. All non-English languages block ask_clarify
  for (const lang of CLASSIFIER_LANGUAGES.filter((l) => l !== "en")) {
    assert.equal(isClassificationEligibleForClarifyingIntake(makeCls({ language: lang })), false);
  }

  // D. Turn 1 & Turn 2 fallback_intake -> 0 intake & respects SUP-08 sick_procedure_required!
  const t2Session = makeClarifyActiveSession();
  const t2Det = evaluateDeterministicStage(
    makeGateInput({ rawText: "still unclear fragment", activeSession: t2Session }),
  );
  assert.equal(t2Det.stage, "need_model");
  assert.ok(
    t2Det.combinedText.includes("question about my housing") && t2Det.combinedText.includes("still unclear fragment"),
    "D-06: Turn 2 combinedText MUST include Turn 1 initial_text_redacted",
  );

  for (const [label, det, active] of [
    ["Turn 1", t1Det, null],
    ["Turn 2", t2Det, t2Session],
  ] as const) {
    const fbGeneric = evaluatePostModelStage({
      det,
      mode: "on",
      modelId: MODEL_ID,
      guarded: { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "model_offline", send_text: NEW_CASE_NOTICE_TEXT },
      errorCode: "timeout",
      latencyMs: 8000,
      freshGlobalAutomationEnabled: true,
      freshConversationAutomationState: "auto",
      intakeEnabled: true,
      activeSession: active,
      now: NOW,
    });
    assert.equal(fbGeneric.kind, "open_case", `${label} fallback_intake must open_case`);
    assert.equal(fbGeneric.supId, "SUP-11");
    assert.equal(fbGeneric.notice?.text, NEW_CASE_NOTICE_TEXT);
    assert.equal(fbGeneric.trace?.applied, false);
    assert.equal(fbGeneric.trace?.errorCode, "timeout");
    if (active) {
      assert.equal(fbGeneric.sessionOp.kind, "complete_case");
      assert.equal(fbGeneric.sessionOp.status, "completed");
    } else {
      assert.equal(fbGeneric.sessionOp.kind, "none", "Turn 1 fallback_intake must NEVER start post_case_triage");
    }

    const fbSick = evaluatePostModelStage({
      det,
      mode: "on",
      modelId: MODEL_ID,
      guarded: { outcome: "fallback_intake", sup_id: "SUP-08", model_invoked: true, reason: "sick_procedure_required", send_text: SICK_CASE_NOTICE_TEXT },
      errorCode: "sick_procedure_required",
      latencyMs: 120,
      freshGlobalAutomationEnabled: true,
      freshConversationAutomationState: "auto",
      intakeEnabled: true,
      activeSession: active,
      now: NOW,
    });
    assert.equal(fbSick.kind, "open_case");
    assert.equal(fbSick.supId, "SUP-08", `${label} fallback SUP-08 must be preserved`);
    assert.equal(fbSick.queue, "restricted_welfare");
    assert.equal(fbSick.visibility, "restricted");
    assert.equal(fbSick.notice?.text, SICK_CASE_NOTICE_TEXT);
    assert.equal(fbSick.transcriptRedactionOverride, "health_details");
  }

  // E. OD-2: Turn 2 classified_case STILL clarifiable MUST NOT ask Q2 (no Turn 3!) -> open_case + clean hold notice
  const t2StillUnclear = evaluatePostModelStage({
    det: t2Det,
    mode: "on",
    modelId: MODEL_ID,
    guarded: {
      outcome: "classified_case",
      model_invoked: true,
      provider: "fixed-test:ponytail-unit",
      classification: makeCls({ type: "unknown", needs_intake: true, intake_question_id: "INTAKE-CLARIFY-PAY-V1" }),
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional intake review",
      send_text: NEW_CASE_NOTICE_TEXT,
    },
    errorCode: null,
    latencyMs: 40,
    freshGlobalAutomationEnabled: true,
    freshConversationAutomationState: "auto",
    intakeEnabled: true,
    activeSession: t2Session,
    now: NOW,
  });
  assert.equal(t2StillUnclear.kind, "open_case", "OD-2: Turn 2 must NEVER ask Q2 (max 1 clarifying question)");
  assert.equal(t2StillUnclear.sessionOp.kind, "complete_case");
  assert.equal(t2StillUnclear.sessionOp.linkCase, true);

  // F. All 8 bypass_* GuardedDecision outcomes in mode='on' fail closed to open_case (NEVER Q2!)
  const bypassCases: GuardedDecision[] = [
    { outcome: "bypass_safety", sup_id: "SUP-12", model_invoked: false },
    { outcome: "bypass_human_handoff", sup_id: "SUP-10", model_invoked: false },
    { outcome: "bypass_attachment", sup_id: "SUP-11", model_invoked: false },
    { outcome: "bypass_sensitive_pii", sup_id: "SUP-11", model_invoked: false },
    { outcome: "bypass_sick", sup_id: "SUP-08", model_invoked: false, send_text: SICK_CASE_NOTICE_TEXT },
    { outcome: "bypass_complaint", sup_id: "SUP-02", queue: "payroll", model_invoked: false, send_text: SYNTHETIC_PAYROLL_ACK_TEXT },
    { outcome: "bypass_non_english", sup_id: "SUP-11", model_invoked: false, send_text: ENGLISH_ONLY_NOTICE_TEXT },
    { outcome: "bypass_automation_disabled", model_invoked: false },
  ];
  for (const guarded of bypassCases) {
    const plan = evaluatePostModelStage({
      det: t2Det,
      mode: "on",
      modelId: MODEL_ID,
      guarded,
      errorCode: null,
      latencyMs: 5,
      freshGlobalAutomationEnabled: true,
      freshConversationAutomationState: "auto",
      intakeEnabled: true,
      activeSession: t2Session,
      now: NOW,
    });
    assert.equal(plan.kind, "open_case", `Turn 2 ${guarded.outcome} must fail closed to open_case, NEVER Q2`);
    assert.equal(plan.trace, undefined, `Non-invoked ${guarded.outcome} must not write a fake model trace`);
  }

  // G. Shadow mode: zero behavioral change (keeps baseRulesPlan), records shadow trace applied=false
  const shadowPlan = evaluatePostModelStage({
    det: t1Det,
    mode: "shadow",
    modelId: MODEL_ID,
    guarded: {
      outcome: "accepted_faq",
      model_invoked: true,
      provider: "fixed-test:ponytail-unit",
      classification: makeCls({ type: "faq_question", card_id: "FAQ-PAY-DAY", needs_intake: false, intake_question_id: null, reason_code: "matched_approved_card" }),
      card_id: "FAQ-PAY-DAY",
      card_version: 2,
      send_text: SAMPLE_CARDS[0]!.text,
    },
    errorCode: null,
    latencyMs: 30,
    freshGlobalAutomationEnabled: true,
    freshConversationAutomationState: "auto",
    intakeEnabled: true,
    activeSession: null,
    now: NOW,
  });
  assert.equal(shadowPlan.kind, "open_case", "Shadow mode must NOT serve model FAQ");
  assert.equal(shadowPlan.trace?.mode, "shadow");
  assert.equal(shadowPlan.trace?.applied, false);

  // H. Takeover / kill-switch DURING model call blocks BOTH accepted_faq AND classified_case (fixes D-08b!)
  for (const race of [
    { freshGlobalAutomationEnabled: false, freshConversationAutomationState: "auto" as const },
    { freshGlobalAutomationEnabled: true, freshConversationAutomationState: "human" as const },
  ]) {
    const racedCase = evaluatePostModelStage({
      det: t1Det,
      mode: "on",
      modelId: MODEL_ID,
      guarded: {
        outcome: "classified_case",
        model_invoked: true,
        provider: "fixed-test:ponytail-unit",
        classification: makeCls({ type: "complaint", topic: "pay", needs_intake: false, intake_question_id: null }),
        sup_id: "SUP-02",
        queue: "payroll",
        severity: "routine",
        summary: "Fictional payroll issue review",
        send_text: SYNTHETIC_PAYROLL_ACK_TEXT,
      },
      errorCode: null,
      latencyMs: 90,
      ...race,
      intakeEnabled: true,
      activeSession: null,
      now: NOW,
    });
    assert.equal(racedCase.kind, "open_case");
    assert.equal(racedCase.source, "rules", "Post-model race must NOT apply model routing");
    assert.equal(racedCase.supId, "SUP-11");
    assert.equal(racedCase.notice, null);
    assert.equal(racedCase.trace?.applied, false);
    assert.equal(racedCase.trace?.errorCode, "takeover_or_killswitch");
  }
});

test("Turn 2 edge cases: double-text with complaint escalates to SUP-02 (never merges); benign double-text merges; PII mid-intake sends notice; rollback OFF stops cleanly", () => {
  const pendingSession = makeClarifyActiveSession({
    lastPromptStillPending: true,
    session: {
      ...makeClarifyActiveSession().session,
      last_prompt_at: new Date(NOW.getTime() - 4_000).toISOString(),
    },
  });

  // 1. Double-text containing pay complaint -> MUST escalate to SUP-02, NEVER merge into SUP-11!
  const dblComplaint = evaluateDeterministicStage(
    makeGateInput({ rawText: "my salary is wrong this week", activeSession: pendingSession }),
  );
  assert.equal(dblComplaint.stage, "decided");
  assert.equal(dblComplaint.plan.kind, "open_case");
  assert.equal(dblComplaint.plan.supId, "SUP-02");
  assert.equal(dblComplaint.plan.queue, "payroll");
  assert.equal(dblComplaint.plan.visibility, "restricted");
  assert.equal(dblComplaint.plan.sessionOp.kind, "complete_case");
  assert.equal(dblComplaint.plan.sessionOp.linkCase, true);

  // 2. Benign double-text within 15s while Q1 pending -> merges without re-sending Q1
  const dblBenign = evaluateDeterministicStage(
    makeGateInput({ rawText: "also about next month", activeSession: pendingSession }),
  );
  assert.equal(dblBenign.stage, "decided");
  assert.equal(dblBenign.plan.kind, "merge_double_text");
  assert.equal(dblBenign.plan.convergeCaseId, null);

  // 3. Turn 2 sensitive PII preemption -> notice is NEVER null (fixes D-09b!)
  const t2Pii = evaluateDeterministicStage(
    makeGateInput({ rawText: "my BSN is 123456789", activeSession: makeClarifyActiveSession() }),
  );
  assert.equal(t2Pii.stage, "decided");
  assert.equal(t2Pii.plan.kind, "open_case");
  assert.ok(t2Pii.plan.notice, "Turn 2 sensitive_pii preemption MUST send a notice (never silent)");
  assert.equal(t2Pii.plan.sessionOp.kind, "complete_case");
  assert.equal(t2Pii.plan.sessionOp.status, "preempted_by_policy");
  assert.equal(t2Pii.plan.transcriptRedactionOverride, "sensitive_identifier");

  // 4. Turn 2 with CLASSIFIER_MODE=off rolled back mid-session -> fails closed to SUP-11 + clean notice
  const t2Off = evaluateDeterministicStage(
    makeGateInput({ rawText: "still vague text", classifierMode: "off", activeSession: makeClarifyActiveSession() }),
  );
  assert.equal(t2Off.stage, "decided");
  assert.equal(t2Off.plan.kind, "open_case");
  assert.equal(t2Off.plan.notice?.text, NEW_CASE_NOTICE_TEXT);
  assert.equal(t2Off.plan.sessionOp.kind, "complete_case");

  // 5. Turn 2 with INTAKE_CONVERSATION_ENABLED=false rolled back mid-session -> stops session cleanly
  const t2FlagOff = evaluateDeterministicStage(
    makeGateInput({ rawText: "still vague text", intakeEnabled: false, activeSession: makeClarifyActiveSession() }),
  );
  assert.equal(t2FlagOff.stage, "need_model");
  assert.equal(t2FlagOff.baseRulesPlan.kind, "open_case");
  assert.equal(t2FlagOff.baseRulesPlan.sessionOp.kind, "complete_case");
  assert.equal(t2FlagOff.baseRulesPlan.sessionOp.status, "preempted_by_policy");
});

test("ENG-04 Blocker 1: expired/resolved active session carries priorClose into start_clarify, start_post_case, and serve_faq", () => {
  const expiredPrecase = makeClarifyActiveSession({
    session: {
      ...makeClarifyActiveSession().session,
      session_id: "22222222-2222-4222-8222-000000000099",
      expires_at: new Date(NOW.getTime() - 5_000).toISOString(),
    },
  });

  // 1. Pre-sweep expired pre-case session + new ambiguous message -> ask_clarify MUST carry priorClose (never drop S1!)
  const detExpClarify = evaluateDeterministicStage(
    makeGateInput({ rawText: "question about transport", activeSession: expiredPrecase }),
  );
  assert.equal(detExpClarify.stage, "need_model");
  assert.equal(detExpClarify.activeClarifySession, null);
  const planExpClarify = evaluatePostModelStage({
    det: detExpClarify,
    mode: "on",
    modelId: MODEL_ID,
    guarded: {
      outcome: "classified_case",
      model_invoked: true,
      provider: "fixed-test:ponytail-unit",
      classification: makeCls({
        type: "unknown",
        topic: "transport",
        needs_intake: true,
        intake_question_id: "INTAKE-CLARIFY-TRANSPORT-V1",
      }),
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional intake review",
      send_text: NEW_CASE_NOTICE_TEXT,
    },
    errorCode: null,
    latencyMs: 35,
    freshGlobalAutomationEnabled: true,
    freshConversationAutomationState: "auto",
    intakeEnabled: true,
    activeSession: null,
    now: NOW,
  });
  assert.equal(planExpClarify.kind, "ask_clarify");
  assert.equal(planExpClarify.sessionOp.kind, "start_clarify");
  assert.deepEqual(
    (planExpClarify.sessionOp as { priorClose?: unknown }).priorClose,
    {
      sessionId: "22222222-2222-4222-8222-000000000099",
      status: "timed_out",
      isPrecase: true,
    },
    "start_clarify MUST carry priorClose so expired S1 closes & opens SUP-11 before S2 inserts",
  );

  // 2. Pre-sweep expired pre-case session + exact FAQ -> serve_faq MUST flag prior pre-case expiry
  const detExpFaq = evaluateDeterministicStage(
    makeGateInput({ rawText: "when is payday?", activeSession: expiredPrecase }),
  );
  assert.equal(detExpFaq.stage, "decided");
  assert.equal(detExpFaq.plan.kind, "serve_faq");
  assert.equal(detExpFaq.plan.sessionOp.kind, "complete_case");
  assert.equal(detExpFaq.plan.sessionOp.status, "timed_out");
  assert.equal(
    (detExpFaq.plan.sessionOp as { isPrecase?: boolean }).isPrecase,
    true,
    "serve_faq after expired pre-case session must flag isPrecase=true so Turn 1 SUP-11 is not lost",
  );

  // 3. Resolved case with still-active post_case_triage session + new complaint in mode=off -> start_post_case carries priorClose
  const resolvedPostCase: ActiveIntakeLookupResult = {
    session: {
      session_id: "22222222-2222-4222-8222-000000000088",
      case_id: "case-old-resolved",
      conversation_id: "conv_pny_1",
      topic: "pay",
      card_id: "INTAKE-PAY-V1",
      mode: "post_case_triage",
      resolved_faq_card_id: null,
      initial_text_redacted: "",
      status: "active",
      current_step: 1,
      max_steps: 2,
      last_prompt_at: "2026-12-27T11:50:00.000Z",
      expires_at: "2026-12-27T12:05:00.000Z",
    },
    caseSupId: "SUP-02",
    caseQueue: "payroll",
    caseSeverity: "routine",
    caseState: "resolved",
    lastPromptStillPending: false,
    priorAnswers: [],
  };
  const detPostCase = evaluateDeterministicStage(
    makeGateInput({
      rawText: "My pay is wrong this week",
      classifierMode: "off",
      activeSession: resolvedPostCase,
    }),
  );
  assert.equal(detPostCase.stage, "decided");
  assert.equal(detPostCase.plan.kind, "open_case");
  assert.equal(detPostCase.plan.sessionOp.kind, "start_post_case");
  assert.deepEqual(
    (detPostCase.plan.sessionOp as { priorClose?: unknown }).priorClose,
    {
      sessionId: "22222222-2222-4222-8222-000000000088",
      status: "stopped_by_takeover",
      isPrecase: false,
    },
    "start_post_case MUST carry priorClose so stale active session closes before new session inserts",
  );
});

test("Spec 006 Slice 6A (T008): PPE deterministic SUP-06, P1 ambiguous salary clarify/fallback, and veto trace specs", () => {
  // 1. PPE request routes deterministically to SUP-06 operations (0 FAQ, 0 model call needed)
  const ppeDet = evaluateDeterministicStage(
    makeGateInput({ rawText: "I need safety shoes and a helmet for work", classifierMode: "on" }),
  );
  assert.equal(ppeDet.stage, "decided");
  assert.equal(ppeDet.plan.kind, "open_case");
  if (ppeDet.plan.kind === "open_case") {
    assert.equal(ppeDet.plan.supId, "SUP-06");
    assert.equal(ppeDet.plan.queue, "operations");
  }

  // 2. P1 ambiguous salary ("Where is my salary?") -> pre-case INTAKE-CLARIFY-PAY-V1 when intakeEnabled=true (OD-2 case_id=null)
  const salClarify = evaluateDeterministicStage(
    makeGateInput({ rawText: "Where is my salary?", intakeEnabled: true, classifierMode: "on" }),
  );
  assert.equal(salClarify.stage, "decided");
  assert.equal(salClarify.plan.kind, "ask_clarify");
  if (salClarify.plan.kind === "ask_clarify") {
    assert.equal(salClarify.plan.card.card_id, "INTAKE-CLARIFY-PAY-V1");
  }

  // 3. P1 ambiguous salary with intakeEnabled=false -> SUP-02 payroll human case (never FAQ-PAY-DAY)
  const salNoIntake = evaluateDeterministicStage(
    makeGateInput({ rawText: "Where is my salary?", intakeEnabled: false, classifierMode: "on" }),
  );
  assert.equal(salNoIntake.stage, "decided");
  assert.equal(salNoIntake.plan.kind, "open_case");
  if (salNoIntake.plan.kind === "open_case") {
    assert.equal(salNoIntake.plan.supId, "SUP-02");
    assert.equal(salNoIntake.plan.queue, "payroll");
  }

  // 4. Vetoed low-confidence model result records applied=false, fallback=true, veto:low_confidence trace and opens SUP-11 human case
  const detNeed = evaluateDeterministicStage(
    makeGateInput({ rawText: "something unclear about onboarding", classifierMode: "on", intakeEnabled: true }),
  );
  assert.equal(detNeed.stage, "need_model");
  const postVeto = evaluatePostModelStage({
    det: detNeed,
    mode: "on",
    modelId: { provider: "ollama", name: "qwen3:8b" },
    guarded: {
      outcome: "classified_case",
      model_invoked: true,
      provider: "ollama:qwen3:8b",
      classification: makeCls({
        type: "faq_question",
        topic: "onboarding",
        card_id: null,
        needs_intake: false,
        intake_question_id: null,
        reason_code: "low_confidence",
        confidence: 0.61,
      }),
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional intake review",
      veto_reason: "low_confidence",
      send_text: NEW_CASE_NOTICE_TEXT,
    },
    errorCode: null,
    latencyMs: 310,
    freshGlobalAutomationEnabled: true,
    freshConversationAutomationState: "auto",
    intakeEnabled: true,
    activeSession: null,
    now: NOW,
  });
  assert.equal(postVeto.kind, "open_case");
  assert.equal(postVeto.trace?.applied, false);
  assert.equal(postVeto.trace?.fallback, true);
  assert.equal(postVeto.trace?.finalOutcome, "veto:low_confidence");
  assert.equal(postVeto.trace?.classification?.reason_code, "low_confidence");
});

test("Spec 006 Slice 6B (T023): canonical correction detector, decision-gate precedence, hard ban on second model FAQ, and FR-011 off/shadow/on trace rules", async () => {
  const policyMod = (await import("../policy/policy-engine.ts")) as Record<string, unknown>;
  assert.equal(typeof policyMod.detectCorrectionPhrase, "function", "policy-engine must export detectCorrectionPhrase");
  assert.equal(typeof policyMod.CORRECTION_HANDOFF_NOTICE_TEXT, "string", "policy-engine must export CORRECTION_HANDOFF_NOTICE_TEXT");
  const detectCorrectionPhrase = policyMod.detectCorrectionPhrase as (raw: string) => boolean;
  const correctionNotice = policyMod.CORRECTION_HANDOFF_NOTICE_TEXT as string;
  const findDrift = policyMod.findWorkerTemplateDriftIssues as (raw: string) => string[];

  assert.deepEqual(findDrift(correctionNotice), [], "CORRECTION_HANDOFF_NOTICE_TEXT must pass no-drift/GDPR validation");
  assert.equal(detectCorrectionPhrase("No, I meant safety shoes, not housing"), true);
  assert.equal(detectCorrectionPhrase("wrong answer"), true);
  assert.equal(detectCorrectionPhrase("that's not what I asked"), true);
  assert.equal(detectCorrectionPhrase("that didn't help"), true);
  assert.equal(detectCorrectionPhrase("no about my boots"), true);
  assert.equal(detectCorrectionPhrase("when is payday"), false);

  const recentFaq = { previous_bot_card_id: "FAQ-HOUSING-CHECKIN", previous_bot_topic: "housing" as const };

  // 1. Precedence: safety / sick / complaint / exact EN FAQ alias / non-English run BEFORE correction!
  const safetyFirst = evaluateDeterministicStage(
    makeGateInput({ rawText: "wrong answer, I am bleeding after a forklift accident", recentFaqContext: recentFaq } as never),
  );
  assert.equal(safetyFirst.stage, "decided");
  if (safetyFirst.stage === "decided" && safetyFirst.plan.kind === "open_case") {
    assert.equal(safetyFirst.plan.supId, "SUP-12");
  }

  const exactAliasFirst = evaluateDeterministicStage(
    makeGateInput({ rawText: "when is payday", recentFaqContext: recentFaq } as never),
  );
  assert.equal(exactAliasFirst.stage, "decided");
  assert.equal(exactAliasFirst.plan.kind, "serve_faq");

  // 2. Deterministic correction under CLASSIFIER_MODE=off -> opens case + correction notice, ZERO trace
  const corrOff = evaluateDeterministicStage(
    makeGateInput({ rawText: "wrong answer, not housing", classifierMode: "off", recentFaqContext: recentFaq } as never),
  );
  assert.equal(corrOff.stage, "decided");
  assert.equal(corrOff.plan.kind, "open_case");
  if (corrOff.plan.kind === "open_case") {
    assert.equal(corrOff.plan.notice?.text, correctionNotice);
    assert.equal(corrOff.plan.trace, undefined, "FR-011(1): CLASSIFIER_MODE=off must write 0 traces");
  }

  // 3. Deterministic correction under CLASSIFIER_MODE=shadow -> identical worker reply, shadow trace applied=false
  const corrShadow = evaluateDeterministicStage(
    makeGateInput({ rawText: "wrong answer, not housing", classifierMode: "shadow", recentFaqContext: recentFaq } as never),
  );
  assert.equal(corrShadow.stage, "decided");
  assert.equal(corrShadow.plan.kind, "open_case");
  if (corrShadow.plan.kind === "open_case") {
    assert.equal(corrShadow.plan.notice?.text, correctionNotice, "FR-011(3): shadow must NEVER alter worker reply vs off");
    assert.equal(corrShadow.plan.trace?.mode, "shadow");
    assert.equal(corrShadow.plan.trace?.modelId.provider, "rules");
    assert.equal(corrShadow.plan.trace?.modelId.name, "deterministic_correction");
    assert.equal(corrShadow.plan.trace?.applied, false);
    assert.equal(corrShadow.plan.trace?.finalOutcome, "shadow:deterministic_correction");
    assert.equal((corrShadow.plan.trace as { correctionDetected?: boolean })?.correctionDetected, true);
    assert.equal((corrShadow.plan.trace as { reasonCodeOverride?: string | null })?.reasonCodeOverride, "correction_detected");
    assert.equal(corrShadow.plan.trace?.latencyMs, 0);
  }

  // 4. Deterministic correction under CLASSIFIER_MODE=on -> skips model, trace applied=true, correctionDetected=true
  const corrOn = evaluateDeterministicStage(
    makeGateInput({ rawText: "No, I meant safety shoes, not housing", classifierMode: "on", recentFaqContext: recentFaq } as never),
  );
  assert.equal(corrOn.stage, "decided");
  assert.equal(corrOn.plan.kind, "open_case");
  if (corrOn.plan.kind === "open_case") {
    assert.equal(corrOn.plan.supId, "SUP-06", "PPE correction should route to SUP-06 operations");
    assert.equal(corrOn.plan.queue, "operations");
    assert.equal(corrOn.plan.notice?.text, correctionNotice);
    assert.equal(corrOn.plan.trace?.mode, "on");
    assert.equal(corrOn.plan.trace?.modelId.provider, "rules");
    assert.equal(corrOn.plan.trace?.modelId.name, "deterministic_correction");
    assert.equal(corrOn.plan.trace?.applied, true);
    assert.equal(corrOn.plan.trace?.finalOutcome, "deterministic_correction");
    assert.equal((corrOn.plan.trace as { correctionDetected?: boolean })?.correctionDetected, true);
    assert.equal((corrOn.plan.trace as { reasonCodeOverride?: string | null })?.reasonCodeOverride, "correction_detected");
    assert.equal(corrOn.plan.trace?.latencyMs, 0);
  }

  // 5. Hard ban on second model FAQ when recentFaqContext is active (even if model returns confidence=0.99!)
  const { evaluateWithModelGuardrails } = await import("../ai/model-provider.ts");
  let seenInput: unknown = null;
  const guardedSecondFaq = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "I meant the other thing about getting paid",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: SAMPLE_CARDS,
      now: NOW,
      recent_faq_context: recentFaq,
    } as never,
    {
      name: "ollama:qwen3:8b",
      async classify(input) {
        seenInput = input;
        return makeCls({
          type: "faq_question",
          topic: "pay",
          card_id: "FAQ-PAY-DAY",
          needs_intake: false,
          intake_question_id: null,
          reason_code: "matched_approved_card",
          confidence: 0.99,
        });
      },
    },
  );
  assert.deepEqual(
    (seenInput as { recent_faq_context?: unknown })?.recent_faq_context,
    recentFaq,
    "Opaque recent_faq_context must be forwarded to provider",
  );
  assert.equal(guardedSecondFaq.outcome, "classified_case", "Second model FAQ must be hard-blocked during active 5m window");
  if (guardedSecondFaq.outcome === "classified_case") {
    assert.equal(guardedSecondFaq.classification.card_id, null);
    assert.equal(guardedSecondFaq.classification.reason_code, "correction_detected");
    assert.equal(guardedSecondFaq.send_text, correctionNotice);
  }
});

test("Spec 006 Slice 6C (T033 unit): INTAKE-PPE-V1 (SUP-06) OD-2/OD-3 coexistence, 3-step lifecycle, and all interrupts", async () => {
  const {
    APPROVED_INTAKE_CARDS,
    getIntakeCardById,
    getIntakeCardForSupId,
    validateAllApprovedIntakeCards,
  } = await import("../intake/intake-cards.ts");

  // 1. INTAKE-PPE-V1 exists, maps to SUP-06, opts into CLASSIFIER_MODE=on, and passes GDPR/drift validation
  const ppeCard = getIntakeCardById("INTAKE-PPE-V1");
  assert.ok(ppeCard, "INTAKE-PPE-V1 must exist in APPROVED_INTAKE_CARDS");
  assert.equal(ppeCard.sup_id, "SUP-06");
  assert.equal(ppeCard.topic, "ppe");
  assert.equal((ppeCard as { allowedWithClassifierOn?: boolean }).allowedWithClassifierOn, true);
  assert.equal(ppeCard.questions.length, 3);
  assert.equal(getIntakeCardForSupId("SUP-06")?.card_id, "INTAKE-PPE-V1");
  assert.ok(APPROVED_INTAKE_CARDS.some((c) => c.card_id === "INTAKE-PPE-V1"));
  assert.deepEqual(validateAllApprovedIntakeCards(), [], "All approved intake cards including INTAKE-PPE-V1 must pass validation");

  // 2. OD-3 narrowly amended: under CLASSIFIER_MODE=on + intakeEnabled=true, PPE starts INTAKE-PPE-V1 on SUP-06 case
  const ppeTurn1 = evaluateDeterministicStage(
    makeGateInput({ rawText: "I need safety shoes and a helmet for my shift", classifierMode: "on", intakeEnabled: true }),
  );
  assert.equal(ppeTurn1.stage, "decided");
  assert.equal(ppeTurn1.plan.kind, "open_case");
  if (ppeTurn1.plan.kind === "open_case") {
    assert.equal(ppeTurn1.plan.supId, "SUP-06");
    assert.equal(ppeTurn1.plan.queue, "operations");
    assert.equal(ppeTurn1.plan.sessionOp.kind, "start_post_case");
    if (ppeTurn1.plan.sessionOp.kind === "start_post_case") {
      assert.equal(ppeTurn1.plan.sessionOp.card.card_id, "INTAKE-PPE-V1");
      assert.equal(ppeTurn1.plan.sessionOp.maxSteps, 3);
    }
    assert.equal(ppeTurn1.plan.notice?.text, ppeCard.questions[0]!.prompt);
  }

  // 3. Legacy non-opted-in post_case_triage (SUP-02 pay) remains parked under CLASSIFIER_MODE=on
  const payTurn1 = evaluateDeterministicStage(
    makeGateInput({ rawText: "My pay is wrong this week", classifierMode: "on", intakeEnabled: true }),
  );
  assert.equal(payTurn1.stage, "decided");
  if (payTurn1.plan.kind === "open_case") {
    assert.equal(payTurn1.plan.supId, "SUP-02");
    assert.equal(payTurn1.plan.sessionOp.kind, "none", "Legacy SUP-02 post_case_triage must stay parked under CLASSIFIER_MODE=on");
  }

  // 4. OD-2 preserved: ambiguous salary still opens pre-case clarify_for_faq (case_id=null, max 1 Q)
  const ambigSalary = evaluateDeterministicStage(
    makeGateInput({ rawText: "Where is my salary?", classifierMode: "on", intakeEnabled: true }),
  );
  assert.equal(ambigSalary.stage, "decided");
  assert.equal(ambigSalary.plan.kind, "ask_clarify");
  if (ambigSalary.plan.kind === "ask_clarify") {
    assert.equal(ambigSalary.plan.card.card_id, "INTAKE-CLARIFY-PAY-V1");
    assert.equal(ambigSalary.plan.card.questions.length, 1);
  }

  // 5. Active INTAKE-PPE-V1 step progression (1 -> 2 -> 3 -> completed) + skip + takeover + kill switch + safety preemption
  const makeActivePpe = (step: number, opts?: { lastPromptStillPending?: boolean; expired?: boolean }) => ({
    session: {
      session_id: "sess-ppe-1",
      case_id: "case-ppe-1",
      conversation_id: "conv_1",
      topic: "ppe" as const,
      card_id: "INTAKE-PPE-V1",
      mode: "post_case_triage" as const,
      status: "active" as const,
      current_step: step,
      max_steps: 3,
      last_prompt_at: new Date(NOW.getTime() - 5_000).toISOString(),
      expires_at: new Date(NOW.getTime() + (opts?.expired ? -1_000 : 600_000)).toISOString(),
    },
    caseSupId: "SUP-06",
    caseQueue: "operations",
    caseSeverity: "routine",
    caseState: "open",
    lastPromptStillPending: opts?.lastPromptStillPending ?? false,
    priorAnswers: [],
  });

  const step2 = evaluateDeterministicStage(
    makeGateInput({ rawText: "🥾 Safety shoes", classifierMode: "on", intakeEnabled: true, activeSession: makeActivePpe(1) }),
  );
  assert.equal(step2.stage, "decided");
  assert.equal(step2.plan.kind, "open_case");
  if (step2.plan.kind === "open_case") {
    assert.equal(step2.plan.convergeCaseId, "case-ppe-1");
    assert.equal(step2.plan.sessionOp.kind, "advance_post_case");
    assert.equal(step2.plan.notice?.text, ppeCard.questions[1]!.prompt);
  }

  const step3 = evaluateDeterministicStage(
    makeGateInput({ rawText: "43", classifierMode: "on", intakeEnabled: true, activeSession: makeActivePpe(2) }),
  );
  assert.equal(step3.stage, "decided");
  if (step3.plan.kind === "open_case") {
    assert.equal(step3.plan.sessionOp.kind, "advance_post_case");
    assert.equal(step3.plan.notice?.text, ppeCard.questions[2]!.prompt);
  }

  const done = evaluateDeterministicStage(
    makeGateInput({ rawText: "📅 Tomorrow", classifierMode: "on", intakeEnabled: true, activeSession: makeActivePpe(3) }),
  );
  assert.equal(done.stage, "decided");
  if (done.plan.kind === "open_case") {
    assert.equal(done.plan.sessionOp.kind, "complete_case");
    assert.equal(done.plan.notice?.text, ppeCard.handoff_text);
  }

  // Interrupts: double-text merge, skip, I4 takeover, kill switch OFF, safety preemption
  const dbl = evaluateDeterministicStage(
    makeGateInput({
      rawText: "also gloves",
      classifierMode: "on",
      intakeEnabled: true,
      activeSession: makeActivePpe(1, { lastPromptStillPending: true }),
    }),
  );
  assert.equal(dbl.stage, "decided");
  assert.equal(dbl.plan.kind, "merge_double_text");

  const skip = evaluateDeterministicStage(
    makeGateInput({ rawText: "skip", classifierMode: "on", intakeEnabled: true, activeSession: makeActivePpe(2) }),
  );
  assert.equal(skip.stage, "decided");
  if (skip.plan.kind === "open_case") {
    assert.equal(skip.plan.sessionOp.kind, "complete_case");
    if (skip.plan.sessionOp.kind === "complete_case") assert.equal(skip.plan.sessionOp.status, "stopped_by_worker");
  }

  const safety = evaluateDeterministicStage(
    makeGateInput({ rawText: "I fell and am bleeding", classifierMode: "on", intakeEnabled: true, activeSession: makeActivePpe(2) }),
  );
  assert.equal(safety.stage, "decided");
  if (safety.plan.kind === "open_case") {
    assert.equal(safety.plan.supId, "SUP-12");
    assert.equal(safety.plan.sessionOp.kind, "complete_case");
    if (safety.plan.sessionOp.kind === "complete_case") assert.equal(safety.plan.sessionOp.status, "preempted_by_policy");
  }
});
