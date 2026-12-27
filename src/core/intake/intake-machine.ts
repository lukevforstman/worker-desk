// Spec Kit 001-worker-intake-conversation — Pure Deterministic Intake State Machine (T-1).
// Zero DB or network calls; reuses src/core/policy/policy-engine.ts for every safety,
// sick, handoff, attachment, PII, non-English, and GDPR transcript redaction check.
import type { ModelClassification } from "../ai/model-provider.ts";
import {
  evaluatePreRoutingPolicy,
  isLikelyNonEnglishMessage,
  isSickLeaveConcern,
  normalizePolicyText,
  sanitizeTranscriptForStorage,
} from "../policy/policy-engine.ts";
import {
  CLARIFY_INTAKE_MAX_QUESTIONS,
  INTAKE_DOUBLE_TEXT_WINDOW_MS,
  INTAKE_HARD_MAX_QUESTIONS,
  INTAKE_SKIP_HANDOFF_TEXT,
  INTAKE_TIMEOUT_MS,
  getClarifyingCardById,
  getIntakeCardById,
  getIntakeCardForSupId,
  type IntakeCardDef,
  type IntakeTopic,
} from "./intake-cards.ts";

export type IntakeSessionMode = "post_case_triage" | "clarify_for_faq";

export type IntakeSessionStatus =
  | "active"
  | "completed"
  | "timed_out"
  | "stopped_by_takeover"
  | "stopped_by_worker"
  | "preempted_by_policy";

export interface ActiveIntakeSessionSnapshot {
  session_id: string;
  case_id: string;
  conversation_id: string;
  topic: IntakeTopic;
  card_id: string;
  mode?: IntakeSessionMode;
  resolved_faq_card_id?: string | null;
  status: IntakeSessionStatus;
  current_step: number;
  max_steps: number;
  last_prompt_at: string;
  expires_at: string;
}

export interface Turn1IntakeInput {
  intakeEnabled: boolean;
  globalAutomationEnabled: boolean;
  conversationAutomationState: "auto" | "human";
  supId: string;
  attachmentPresent?: boolean;
  localeHint?: string | null;
  contextLocale?: string | null;
  rawText: string;
  now: Date;
}

export interface Turn1ClarifyingIntakeInput {
  intakeEnabled: boolean;
  globalAutomationEnabled: boolean;
  conversationAutomationState: "auto" | "human";
  supId?: string;
  classification: ModelClassification | null | undefined;
  attachmentPresent?: boolean;
  localeHint?: string | null;
  contextLocale?: string | null;
  rawText: string;
  now: Date;
}

export interface Turn1IntakePlan {
  card: IntakeCardDef;
  mode: IntakeSessionMode;
  step: 1;
  maxSteps: number;
  replyKind: "acknowledgment";
  replyText: string;
  expiresAt: Date;
}

const SKIP_PHRASES = new Set([
  "skip",
  "skip please",
  "skip questions",
  "stop",
  "stop questions",
  "no thanks",
  "no thank you",
  "no more questions",
]);

function isNonEnglishInput(input: {
  rawText: string;
  localeHint?: string | null;
  contextLocale?: string | null;
}): boolean {
  const hint = typeof input.localeHint === "string" ? input.localeHint.trim().toLowerCase() : "";
  const ctx = typeof input.contextLocale === "string" ? input.contextLocale.trim().toLowerCase() : "";
  if (ctx !== "" && ctx !== "en") return true;
  if (hint !== "" && hint !== "en") return true;
  return isLikelyNonEnglishMessage(input.rawText);
}

/**
 * Redacts a worker intake answer using the single canonical GDPR sanitizer BEFORE DB storage.
 */
export function redactIntakeAnswer(rawText: string): {
  answerRedacted: string;
  redacted: boolean;
  reasons: string[];
} {
  const sanitized = sanitizeTranscriptForStorage(rawText);
  const trimmed = sanitized.body.trim();
  const bounded = trimmed.length > 500 ? `${trimmed.slice(0, 497)}...` : trimmed;
  return {
    answerRedacted: bounded || "[empty reply]",
    redacted: sanitized.redacted,
    reasons: sanitized.reasons,
  };
}

export function isIntakeSessionExpired(
  session: Pick<ActiveIntakeSessionSnapshot, "status" | "expires_at">,
  now: Date,
): boolean {
  if (session.status !== "active") return false;
  const expiresMs = Date.parse(session.expires_at);
  if (!Number.isFinite(expiresMs)) return true;
  return now.getTime() >= expiresMs;
}

/**
 * Evaluates whether a newly created Turn 1 case should start an intake session and use
 * the approved combined Turn 1 Ack+Q1 message (ID-1).
 * Returns null whenever intake is OFF, automation is paused/human, or the case is
 * ineligible (SUP-08 sick, SUP-12 accident, SUP-10 handoff, attachment, non-English).
 */
export function evaluateTurn1Intake(input: Turn1IntakeInput): Turn1IntakePlan | null {
  if (!input.intakeEnabled) return null;
  if (!input.globalAutomationEnabled) return null;
  if (input.conversationAutomationState === "human") return null;
  if (input.attachmentPresent) return null;
  if (isNonEnglishInput(input)) return null;

  const card = getIntakeCardForSupId(input.supId);
  if (!card) return null;

  const firstQuestion = card.questions[0];
  if (!firstQuestion) return null;

  const maxSteps = Math.min(card.questions.length, INTAKE_HARD_MAX_QUESTIONS);
  return {
    card,
    mode: "post_case_triage",
    step: 1,
    maxSteps,
    replyKind: "acknowledgment",
    replyText: firstQuestion.prompt,
    expiresAt: new Date(input.now.getTime() + INTAKE_TIMEOUT_MS),
  };
}

/**
 * Single central clarifying-intake eligibility gate (Spec 003 Slice 3C, DEC-02/DEC-03, FR-007).
 * Allows clarifying intake ONLY when ALL are true:
 *   - needs_intake === true with an approved intake_question_id
 *   - card_id === null (no direct FAQ match)
 *   - language === "en" (D3 / DEC-02)
 *   - zero risk_flags (no safety_112, sick_medical, pay_dispute, pii_sensitive, prompt_injection, non_english, multi_intent, attachment)
 *   - type is strictly "faq_question" or "unknown" (NEVER accident, sick, human_request, attachment, greeting, complaint, or personal_case)
 */
export function isClassificationEligibleForClarifyingIntake(
  classification: ModelClassification | null | undefined,
): boolean {
  if (!classification) return false;
  if (classification.needs_intake !== true) return false;
  if (!classification.intake_question_id) return false;
  if (classification.card_id !== null) return false;
  if (classification.language !== "en") return false;
  if (classification.risk_flags.length > 0) return false;
  return classification.type === "faq_question" || classification.type === "unknown";
}

/**
 * Evaluates whether an ambiguous English message should start a clarify_for_faq session
 * (max 1 question for generic unknown, max 2 for topic clarification — DEC-03 / FR-007).
 * Enforces the single central clarifying-intake eligibility gate plus all runtime hard stops.
 */
export function evaluateTurn1ClarifyingIntake(input: Turn1ClarifyingIntakeInput): Turn1IntakePlan | null {
  if (!input.intakeEnabled) return null;
  if (!input.globalAutomationEnabled) return null;
  if (input.conversationAutomationState === "human") return null;
  if (input.attachmentPresent) return null;
  if (input.supId !== undefined && input.supId !== "SUP-11") return null;
  if (isNonEnglishInput(input)) return null;
  if (!isClassificationEligibleForClarifyingIntake(input.classification)) return null;

  const intakeQuestionId = input.classification!.intake_question_id;
  if (!intakeQuestionId) return null;

  const card = getClarifyingCardById(intakeQuestionId);
  if (!card) return null;
  const firstQuestion = card.questions[0];
  if (!firstQuestion) return null;

  const topicCap = card.topic === "general" ? 1 : CLARIFY_INTAKE_MAX_QUESTIONS;
  const maxSteps = Math.min(card.questions.length, topicCap);
  return {
    card,
    mode: "clarify_for_faq",
    step: 1,
    maxSteps,
    replyKind: "acknowledgment",
    replyText: firstQuestion.prompt,
    expiresAt: new Date(input.now.getTime() + INTAKE_TIMEOUT_MS),
  };
}

export interface ActiveIntakeTurnInput {
  session: ActiveIntakeSessionSnapshot;
  rawText: string;
  attachmentPresent?: boolean;
  messageType?: string;
  localeHint?: string | null;
  contextLocale?: string | null;
  lastPromptStillPending: boolean;
  now: Date;
}

export type ActiveIntakeTurnDecision =
  | { action: "expired" }
  | { action: "preempt"; reason: "safety" | "handoff" | "attachment" | "sensitive_pii" | "sick" | "non_english" }
  | { action: "stop_by_worker"; replyKind: "follow_up"; replyText: string }
  | {
      action: "merge_double_text";
      answeredStep: number;
      questionKey: string;
      answerRedacted: string;
      redacted: boolean;
    }
  | {
      action: "ask_next";
      answeredStep: number;
      questionKey: string;
      answerRedacted: string;
      redacted: boolean;
      nextStep: number;
      nextExpiresAt: Date;
      replyKind: "follow_up";
      replyText: string;
    }
  | {
      action: "complete";
      answeredStep: number;
      questionKey: string;
      answerRedacted: string;
      redacted: boolean;
      replyKind: "follow_up";
      replyText: string;
    };

/**
 * Pure deterministic reducer for an inbound worker message arriving while an intake session is active.
 * Always enforces fixed pre-routing policy (safety, handoff, attachment, PII, sick, non-EN) FIRST!
 */
export function evaluateActiveIntakeTurn(input: ActiveIntakeTurnInput): ActiveIntakeTurnDecision {
  const { session, now } = input;
  if (isIntakeSessionExpired(session, now)) {
    return { action: "expired" };
  }

  // 1. Hard policy preemption ALWAYS beats active intake (I6 safety, SUP-10 human, attachment, PII, SUP-08 sick, D3 non-EN).
  const preBypass = evaluatePreRoutingPolicy({
    rawText: input.rawText,
    attachmentPresent: input.attachmentPresent,
    messageType: input.messageType,
  });
  if (preBypass) {
    const reasonMap = {
      bypass_safety: "safety",
      bypass_human_handoff: "handoff",
      bypass_attachment: "attachment",
      bypass_sensitive_pii: "sensitive_pii",
    } as const;
    return { action: "preempt", reason: reasonMap[preBypass.outcome] };
  }
  if (isSickLeaveConcern(input.rawText)) {
    return { action: "preempt", reason: "sick" };
  }
  if (isNonEnglishInput({ rawText: input.rawText, localeHint: input.localeHint, contextLocale: input.contextLocale })) {
    return { action: "preempt", reason: "non_english" };
  }

  // 2. Explicit skip/stop words end intake immediately with calm handoff notice.
  const norm = normalizePolicyText(input.rawText);
  if (norm && SKIP_PHRASES.has(norm)) {
    return {
      action: "stop_by_worker",
      replyKind: "follow_up",
      replyText: INTAKE_SKIP_HANDOFF_TEXT,
    };
  }

  const card = getIntakeCardById(session.card_id);
  if (!card) {
    return { action: "expired" };
  }
  const currentQ = card.questions.find((q) => q.step === session.current_step) ?? card.questions[0];
  if (!currentQ) {
    return { action: "expired" };
  }

  const { answerRedacted, redacted } = redactIntakeAnswer(input.rawText);

  // 3. Rapid double-texting while the current prompt has not even left the outbox yet:
  //    merge into the current case/answer slot without re-sending Q1 or jumping ahead.
  const promptAtMs = Date.parse(session.last_prompt_at);
  const elapsedMs = Number.isFinite(promptAtMs) ? now.getTime() - promptAtMs : Number.POSITIVE_INFINITY;
  if (input.lastPromptStillPending && elapsedMs >= 0 && elapsedMs < INTAKE_DOUBLE_TEXT_WINDOW_MS) {
    return {
      action: "merge_double_text",
      answeredStep: currentQ.step,
      questionKey: currentQ.key,
      answerRedacted,
      redacted,
    };
  }

  // 4. Advance to next question if one remains within max_steps, else complete with calm handoff.
  const effectiveMax = Math.min(session.max_steps, card.questions.length, INTAKE_HARD_MAX_QUESTIONS);
  const nextStep = session.current_step + 1;
  const nextQ = nextStep <= effectiveMax ? card.questions.find((q) => q.step === nextStep) : undefined;

  if (nextQ) {
    return {
      action: "ask_next",
      answeredStep: currentQ.step,
      questionKey: currentQ.key,
      answerRedacted,
      redacted,
      nextStep: nextQ.step,
      nextExpiresAt: new Date(now.getTime() + INTAKE_TIMEOUT_MS),
      replyKind: "follow_up",
      replyText: nextQ.prompt,
    };
  }

  return {
    action: "complete",
    answeredStep: currentQ.step,
    questionKey: currentQ.key,
    answerRedacted,
    redacted,
    replyKind: "follow_up",
    replyText: card.handoff_text,
  };
}
