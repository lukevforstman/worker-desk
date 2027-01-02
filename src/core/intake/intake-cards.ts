// Spec Kit 001-worker-intake-conversation — Approved Synthetic Intake Question Cards (T-1).
// Locked by Luke decisions ID-1..ID-8 (2026-12-26):
//   - ID-1: Turn 1 is ONE combined acknowledgment (Ack + Q1 + "Write 'human' anytime to skip").
//   - ID-2: Sick (SUP-08) asks 0 intake questions (strict GDPR Art. 9 safety).
//   - ID-3: Inactivity timeout is 15 minutes, silent (no timeout nag message).
//   - ID-4: Unknown (SUP-11) asks 1 short routing question (INTAKE-GENERAL-V1).
//   - ID-5: Non-English asks 0 intake questions (D3 English-only automated replies).
//   - ID-7: Code-owned approved synthetic cards for v1; every card passes shared GDPR rules.
//   - ID-8: Feature flag INTAKE_CONVERSATION_ENABLED defaults strictly false (OFF).
import { createRequire } from "node:module";
import {
  FORBIDDEN_INVENTED_POLICY_PATTERN,
  FORBIDDEN_PII_REQUEST_PATTERN,
  findWorkerTemplateDriftIssues,
} from "../policy/policy-engine.ts";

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

export type IntakeTopic = "pay" | "housing" | "transport" | "schedule" | "ppe" | "contract" | "general";

export const INTAKE_HARD_MAX_QUESTIONS = 3;
export const CLARIFY_INTAKE_MAX_QUESTIONS = 1;
export const INTAKE_PROMPT_MAX_CHARS = 280;
export const INTAKE_TIMEOUT_MS = 15 * 60_000;
export const INTAKE_DOUBLE_TEXT_WINDOW_MS = 15_000;

export const INTAKE_SKIP_HANDOFF_TEXT =
  "Questions stopped. Your message has been sent straight to a colleague, who will reply to you here.";

export interface IntakeQuestionDef {
  readonly step: number;
  readonly key: string;
  readonly labelEn: string;
  readonly labelNl: string;
  readonly prompt: string;
}

export interface IntakeCardDef {
  readonly card_id: string;
  readonly sup_id: "SUP-02" | "SUP-04" | "SUP-05" | "SUP-06" | "SUP-11";
  readonly topic: IntakeTopic;
  readonly locale: "en";
  readonly synthetic: true;
  /**
   * Narrowly opts an approved non-welfare/non-medical operational post_case_triage card into
   * running alongside CLASSIFIER_MODE=on after a human case is already open (Spec 006 S06-DEC-03, FR-012).
   * All other post_case_triage cards remain parked while CLASSIFIER_MODE=on (OD-3).
   */
  readonly allowedWithClassifierOn?: boolean;
  readonly policy_owner: string;
  readonly approved_by: string;
  readonly source_ref: string;
  readonly questions: readonly IntakeQuestionDef[];
  readonly handoff_text: string;
}

export const APPROVED_INTAKE_CARDS: readonly IntakeCardDef[] = [
  {
    card_id: "INTAKE-PAY-V1",
    sup_id: "SUP-02",
    topic: "pay",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-PAYROLL",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot intake card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "pay_period",
        labelEn: "Pay period",
        labelNl: "Betaalperiode",
        prompt:
          "We received your pay issue and opened a case for our payroll team. To help them check faster, which week number or pay period is this about? (Write 'human' anytime to skip.)",
      },
      {
        step: 2,
        key: "issue_type",
        labelEn: "What looks wrong",
        labelNl: "Wat er niet klopt",
        prompt:
          "Recorded. Briefly, what looks wrong (for example: missing hours, holiday pay, or payment not received)? Please do not share personal numbers, bank details, or documents here.",
      },
    ],
    handoff_text:
      "Details added to your payroll case. A payroll colleague will review it and reply to you here.",
  },
  {
    card_id: "INTAKE-HOUSING-V1",
    sup_id: "SUP-05",
    topic: "housing",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot intake card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "housing_issue",
        labelEn: "Housing issue",
        labelNl: "Woonprobleem",
        prompt:
          "We received your housing issue and logged it for our operations team. What kind of issue is it (keys/access, heating/water, or a repair)? (Write 'human' anytime to skip.)",
      },
      {
        step: 2,
        key: "urgency_tonight",
        labelEn: "Urgent tonight",
        labelNl: "Spoed vanavond",
        prompt:
          "Recorded. Does this need attention tonight (for example no access or no heating), or can maintenance plan a visit? Please avoid sharing full street details.",
      },
    ],
    handoff_text:
      "Details added to your housing case. A coordinator will review it and reply to you here.",
  },
  {
    card_id: "INTAKE-TRANSPORT-V1",
    sup_id: "SUP-04",
    topic: "transport",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot intake card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "shift_time",
        labelEn: "Pickup or shift time",
        labelNl: "Ophaal- of diensttijd",
        prompt:
          "We received your transport issue and alerted our operations team. What time was your pickup or shift supposed to start? (Write 'human' anytime to skip.)",
      },
      {
        step: 2,
        key: "current_status",
        labelEn: "Current status",
        labelNl: "Huidige situatie",
        prompt:
          "Recorded. Are you still waiting at the pickup spot right now, or do you need a new pickup arranged?",
      },
    ],
    handoff_text:
      "Details added to your transport case. Operations will review it and reply to you here.",
  },
  {
    card_id: "INTAKE-PPE-V1",
    sup_id: "SUP-06",
    topic: "ppe",
    locale: "en",
    synthetic: true,
    allowedWithClassifierOn: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot intake card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "ppe_item",
        labelEn: "Item needed",
        labelNl: "Benodigd artikel",
        prompt:
          "We received your work gear request and opened a case for our operations team. Which item do you need (safety shoes, helmet, gloves, or high-vis vest)? (Write 'human' anytime to skip.)",
      },
      {
        step: 2,
        key: "ppe_size",
        labelEn: "Size",
        labelNl: "Maat",
        prompt:
          "Recorded. What size do you need (for example shoe size or clothing size S, M, L, or XL)?",
      },
      {
        step: 3,
        key: "ppe_needed_by",
        labelEn: "Needed by",
        labelNl: "Nodig op",
        prompt:
          "Recorded. When do you need it by (today, tomorrow, or next shift)?",
      },
    ],
    handoff_text:
      "Details added to your work gear case. Operations will review it and reply to you here.",
  },
  {
    card_id: "INTAKE-GENERAL-V1",
    sup_id: "SUP-11",
    topic: "general",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot intake card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "topic_clarification",
        labelEn: "Topic note",
        labelNl: "Onderwerp",
        prompt:
          "We received your message and passed it to our team. In one short sentence, is this about pay, housing, transport, your schedule, or something else? (Write 'human' anytime to skip.)",
      },
    ],
    handoff_text:
      "Note added to your case. A colleague will review it and reply to you here.",
  },
];

export const APPROVED_CLARIFYING_CARDS: readonly IntakeCardDef[] = [
  {
    card_id: "INTAKE-CLARIFY-GENERAL-V1",
    sup_id: "SUP-11",
    topic: "general",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot clarifying card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "clarify_topic",
        labelEn: "Clarified topic",
        labelNl: "Verduidelijkt onderwerp",
        prompt:
          "We received your message. To share the right approved answer, is your question about pay, housing, transport, your schedule, or something else? (Write 'human' anytime to skip.)",
      },
    ],
    handoff_text:
      "Details sent to our team. A colleague will review your question and reply to you here.",
  },
  {
    card_id: "INTAKE-CLARIFY-PAY-V1",
    sup_id: "SUP-11",
    topic: "pay",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-PAYROLL",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot clarifying card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "clarify_pay_question",
        labelEn: "Pay question type",
        labelNl: "Soort loonvraag",
        prompt:
          "We received your pay question. Is it about pay day, finding your payslip, holiday allowance, tax discount, or a personal pay issue? (Write 'human' anytime to skip.)",
      },
    ],
    handoff_text:
      "Details sent to our team. A colleague will review your pay question and reply to you here.",
  },
  {
    card_id: "INTAKE-CLARIFY-HOUSING-V1",
    sup_id: "SUP-11",
    topic: "housing",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot clarifying card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "clarify_housing_question",
        labelEn: "Housing question type",
        labelNl: "Soort woonvraag",
        prompt:
          "We received your housing question. Is it about check-in timing, keys or access, or a repair at your housing? (Write 'human' anytime to skip.)",
      },
    ],
    handoff_text:
      "Details sent to our team. A colleague will review your housing question and reply to you here.",
  },
  {
    card_id: "INTAKE-CLARIFY-TRANSPORT-V1",
    sup_id: "SUP-11",
    topic: "transport",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot clarifying card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "clarify_transport_question",
        labelEn: "Transport question type",
        labelNl: "Soort vervoersvraag",
        prompt:
          "We received your transport question. Is it about how to get to work, a missed pickup, or your shift transport plan? (Write 'human' anytime to skip.)",
      },
    ],
    handoff_text:
      "Details sent to our team. A colleague will review your transport question and reply to you here.",
  },
  {
    card_id: "INTAKE-CLARIFY-SCHEDULE-V1",
    sup_id: "SUP-11",
    topic: "schedule",
    locale: "en",
    synthetic: true,
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-APPROVER-PILOT",
    source_ref: "synthetic pilot clarifying card v1 — NOT client policy",
    questions: [
      {
        step: 1,
        key: "clarify_schedule_question",
        labelEn: "Schedule question type",
        labelNl: "Soort roostervraag",
        prompt:
          "We received your schedule question. Is it about what to bring on your first day, your upcoming shifts, or requesting time off? (Write 'human' anytime to skip.)",
      },
    ],
    handoff_text:
      "Details sent to our team. A colleague will review your schedule question and reply to you here.",
  },
];

const CARD_BY_SUP_ID = new Map<string, IntakeCardDef>(
  APPROVED_INTAKE_CARDS.map((card) => [card.sup_id, card]),
);

const CLARIFYING_CARD_BY_ID = new Map<string, IntakeCardDef>(
  APPROVED_CLARIFYING_CARDS.map((card) => [card.card_id, card]),
);

const CARD_BY_ID = new Map<string, IntakeCardDef>(
  [...APPROVED_INTAKE_CARDS, ...APPROVED_CLARIFYING_CARDS].map((card) => [card.card_id, card]),
);

/**
 * Strictly defaults to false (OFF) per Luke decision ID-8.
 * Only explicit "true", "1", or "yes" (case-insensitive) enables intake conversations.
 */
export function parseIntakeConversationEnabled(raw: string | undefined): boolean {
  const normalized = (raw ?? "").trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

/**
 * Maps a case SUP ID to its approved intake card, or null if zero intake questions apply
 * (SUP-08 sick, SUP-12 accident, SUP-10 human handoff, SUP-01, etc.).
 */
export function getIntakeCardForSupId(supId: string): IntakeCardDef | null {
  return CARD_BY_SUP_ID.get(supId) ?? null;
}

export function getIntakeCardById(cardId: string): IntakeCardDef | null {
  return CARD_BY_ID.get(cardId) ?? null;
}

export function getClarifyingCardById(cardId: string): IntakeCardDef | null {
  return CLARIFYING_CARD_BY_ID.get(cardId) ?? null;
}

export function getIntakeQuestionLabels(
  cardId: string,
  questionKey: string,
): { labelEn: string; labelNl: string } {
  const card = getIntakeCardById(cardId);
  const found = card?.questions.find((q) => q.key === questionKey);
  if (found) {
    return { labelEn: found.labelEn, labelNl: found.labelNl };
  }
  return { labelEn: questionKey, labelNl: questionKey };
}

export interface IntakeCardValidationIssue {
  card_id: string;
  field: string;
  reason: string;
}

export function validateAllApprovedIntakeCards(): IntakeCardValidationIssue[] {
  const issues: IntakeCardValidationIssue[] = [];
  const allCards = [...APPROVED_INTAKE_CARDS, ...APPROVED_CLARIFYING_CARDS];
  for (const card of allCards) {
    const isClarifying = CLARIFYING_CARD_BY_ID.has(card.card_id);
    const maxAllowed = isClarifying ? CLARIFY_INTAKE_MAX_QUESTIONS : INTAKE_HARD_MAX_QUESTIONS;
    if (!card.synthetic) {
      issues.push({ card_id: card.card_id, field: "synthetic", reason: "must be synthetic: true in v1" });
    }
    if (card.locale !== "en") {
      issues.push({ card_id: card.card_id, field: "locale", reason: "must be en per D3/ID-5" });
    }
    if (card.questions.length < 1 || card.questions.length > maxAllowed) {
      issues.push({
        card_id: card.card_id,
        field: "questions",
        reason: `question count must be between 1 and ${maxAllowed}`,
      });
    }
    const textEntries: Array<{ field: string; text: string }> = [
      ...card.questions.map((q) => ({ field: `questions[${q.step}]`, text: q.prompt })),
      { field: "handoff_text", text: card.handoff_text },
      { field: "skip_handoff_text", text: INTAKE_SKIP_HANDOFF_TEXT },
    ];
    for (const entry of textEntries) {
      if (/\[SYNTHETIC\]/i.test(entry.text)) {
        issues.push({
          card_id: card.card_id,
          field: entry.field,
          reason: "must not contain literal [SYNTHETIC] prefix in worker-facing text",
        });
      }
      if (Array.from(entry.text).length > INTAKE_PROMPT_MAX_CHARS) {
        issues.push({
          card_id: card.card_id,
          field: entry.field,
          reason: `exceeds ${INTAKE_PROMPT_MAX_CHARS} characters`,
        });
      }
      if (FORBIDDEN_PII_REQUEST_PATTERN.test(entry.text)) {
        issues.push({
          card_id: card.card_id,
          field: entry.field,
          reason: "matches forbidden PII request pattern",
        });
      }
      if (FORBIDDEN_INVENTED_POLICY_PATTERN.test(entry.text)) {
        issues.push({
          card_id: card.card_id,
          field: entry.field,
          reason: "matches forbidden invented policy/SLA/number pattern",
        });
      }
      for (const drift of findWorkerTemplateDriftIssues(entry.text)) {
        issues.push({
          card_id: card.card_id,
          field: entry.field,
          reason: `template_drift:${drift}`,
        });
      }
      const gdpr = sharedGdpr.findFaqGdprViolation({
        card_id: card.card_id,
        intent: `intake_${card.topic}`,
        locale: card.locale,
        text: entry.text,
        policy_owner: card.policy_owner,
        approved_by: card.approved_by,
        source_ref: card.source_ref,
      });
      if (gdpr) {
        issues.push({
          card_id: card.card_id,
          field: `${entry.field}.${gdpr.field}`,
          reason: `${gdpr.kind}: ${gdpr.reason}`,
        });
      }
    }
  }
  return issues;
}
