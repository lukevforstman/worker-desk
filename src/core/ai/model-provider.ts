// Stage 2 Swappable ModelProvider & Strict Message Understanding Guardrails (WO-5 + Spec 003 Slice 3A + Spec 006 Slice 6A, ADR-002).
// Understanding-only: the model NEVER writes worker text.
// Output is strict 9-field JSON only (S06-DEC-01):
//   { type, topic, card_id, needs_intake, intake_question_id, language, risk_flags, reason_code, confidence }
// confidence is strictly VETO-ONLY below 0.85 (never bypasses deterministic rules or Topic-Card Lock).
// Invalid, inconsistent, unknown, slow, or timed-out output -> fail closed to human case.
// Fixed rules from src/core/policy/policy-engine.ts ALWAYS run before any model call.
import {
  evaluateFaqCardEligibility,
  isSickScopedCard,
  resolveApprovedFaqByCardId,
} from "../faq/faq-resolver.ts";
import { checkTopicCardLock } from "../faq/topic-card-registry.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  CORRECTION_HANDOFF_NOTICE_TEXT,
  detectPersonalProblemTopic,
  ENGLISH_ONLY_NOTICE_TEXT,
  evaluatePreRoutingPolicy,
  FIXED_SICK_CASE_SUMMARY,
  isAmbiguousSalaryPayQuestion,
  isCanonicalSickProcedureQuestion,
  isLikelyNonEnglishMessage,
  isPpeWorkGearRequest,
  isSickLeaveConcern,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  selectCaseWorkerNotice,
  SICK_CASE_NOTICE_TEXT,
} from "../policy/policy-engine.ts";
import type { CaseQueue } from "../persistence/database.ts";
import type { RoutingCard } from "../routing/route.ts";
import { DEFAULT_CLASSIFIER_FAQ_MIN_CONFIDENCE } from "./classifier-runtime.ts";

export const CLASSIFIER_MESSAGE_TYPES = [
  "faq_question",
  "complaint",
  "sick",
  "accident",
  "human_request",
  "attachment",
  "unknown",
  "greeting",
  "personal_case",
] as const;

export type ClassifierMessageType = (typeof CLASSIFIER_MESSAGE_TYPES)[number];

export const CLASSIFIER_TOPICS = [
  "pay",
  "housing",
  "transport",
  "sick",
  "safety",
  "onboarding",
  "bsn",
  "greeting",
  "human_handoff",
  "contract",
  "schedule",
  "ppe",
  "other",
] as const;

export type ClassifierTopic = (typeof CLASSIFIER_TOPICS)[number];

/** Legacy v1 bridge topic enum (exact 12 topics supported by pre-Spec-006 v1 VPS, excluding 'ppe'). */
export const CLASSIFIER_TOPICS_V1 = [
  "pay",
  "housing",
  "transport",
  "sick",
  "safety",
  "onboarding",
  "bsn",
  "greeting",
  "human_handoff",
  "contract",
  "schedule",
  "other",
] as const;

export const CLASSIFIER_LANGUAGES = [
  "en",
  "nl",
  "pl",
  "ro",
  "lv",
  "other",
  "unknown",
] as const;

export type ClassifierLanguage = (typeof CLASSIFIER_LANGUAGES)[number];

export const CLASSIFIER_RISK_FLAGS = [
  "safety_112",
  "sick_medical",
  "pay_dispute",
  "pii_sensitive",
  "prompt_injection",
  "non_english",
  "multi_intent",
  "attachment",
] as const;

export type ClassifierRiskFlag = (typeof CLASSIFIER_RISK_FLAGS)[number];

export const CLASSIFIER_REASON_CODES = [
  "matched_approved_card",
  "no_matching_card",
  "ambiguous_intent_needs_intake",
  "personal_dispute_or_request",
  "safety_escalation",
  "sick_privacy_escalation",
  "human_requested",
  "non_english_escalation",
  "attachment_escalation",
  "pii_escalation",
  "greeting_only",
  "prompt_injection_blocked",
  "out_of_scope_topic",
  "low_confidence",
  "topic_card_mismatch",
  "correction_detected",
] as const;

export type ClassifierReasonCode = (typeof CLASSIFIER_REASON_CODES)[number];

/** Legacy v1 bridge reason_code enum (exact 13 codes supported by pre-Spec-006 v1 VPS). */
export const CLASSIFIER_REASON_CODES_V1 = [
  "matched_approved_card",
  "no_matching_card",
  "ambiguous_intent_needs_intake",
  "personal_dispute_or_request",
  "safety_escalation",
  "sick_privacy_escalation",
  "human_requested",
  "non_english_escalation",
  "attachment_escalation",
  "pii_escalation",
  "greeting_only",
  "prompt_injection_blocked",
  "out_of_scope_topic",
] as const;

export const CLASSIFIER_INTAKE_QUESTION_IDS = [
  "INTAKE-CLARIFY-GENERAL-V1",
  "INTAKE-CLARIFY-PAY-V1",
  "INTAKE-CLARIFY-HOUSING-V1",
  "INTAKE-CLARIFY-TRANSPORT-V1",
  "INTAKE-CLARIFY-SCHEDULE-V1",
] as const;

export type ClassifierIntakeQuestionId = (typeof CLASSIFIER_INTAKE_QUESTION_IDS)[number];

export interface ModelClassification {
  type: ClassifierMessageType;
  topic: ClassifierTopic;
  card_id: string | null;
  needs_intake: boolean;
  intake_question_id: ClassifierIntakeQuestionId | null;
  language: ClassifierLanguage;
  risk_flags: ClassifierRiskFlag[];
  reason_code: ClassifierReasonCode;
  /** Veto-only confidence in [0.0, 1.0] (S06-DEC-01). Never boosts trust or bypasses rules. */
  confidence: number;
}

export interface ClassifierInputCard {
  card_id: string;
  intent: string;
  text: string;
  aliases?: readonly string[];
}

export interface RecentFaqContext {
  previous_bot_card_id: string;
  previous_bot_topic: ClassifierTopic;
}

export interface ModelClassifierInput {
  raw_worker_text: string;
  approved_english_cards: readonly ClassifierInputCard[];
  /** Optional opaque recent-FAQ context within 5-minute unsolved window (zero raw worker text). */
  recent_faq_context?: RecentFaqContext | null;
}

export interface ModelProvider {
  readonly name: string;
  classify(input: ModelClassifierInput): Promise<ModelClassification | null>;
}

export interface GuardedEvaluationInput {
  raw_worker_text: string;
  automation: "auto" | "human";
  kill_switch_enabled: boolean;
  approved_english_cards: readonly RoutingCard[];
  attachment_present?: boolean;
  message_type?: string;
  locale_hint?: string | null;
  environment?: string;
  /** Reference clock for FAQ date-validity enforcement (defaults to new Date(), NEVER skipped). */
  now?: Date;
  /** Veto-only minimum confidence threshold for auto-serving FAQ cards (default 0.85, FR-003). */
  min_confidence?: number;
  /** Active 5-minute unsolved recent-FAQ context (FR-008 / FR-010): hard-bans any second model FAQ. */
  recent_faq_context?: RecentFaqContext | null;
}

export type GuardedDecision =
  | {
      outcome: "bypass_safety";
      sup_id: "SUP-12";
      model_invoked: false;
    }
  | {
      outcome: "bypass_human_handoff";
      sup_id: "SUP-10";
      model_invoked: false;
    }
  | {
      outcome: "bypass_attachment";
      sup_id: "SUP-11";
      model_invoked: false;
    }
  | {
      outcome: "bypass_sensitive_pii";
      sup_id: "SUP-11";
      model_invoked: false;
    }
  | {
      outcome: "bypass_sick";
      sup_id: "SUP-08";
      model_invoked: false;
      send_text: string;
    }
  | {
      outcome: "bypass_complaint";
      sup_id: "SUP-02" | "SUP-05" | "SUP-11";
      queue: CaseQueue;
      model_invoked: false;
      send_text: string;
    }
  | {
      outcome: "bypass_non_english";
      sup_id: "SUP-11";
      model_invoked: false;
      send_text: string;
    }
  | {
      outcome: "bypass_automation_disabled";
      model_invoked: false;
    }
  | {
      outcome: "accepted_faq";
      model_invoked: true;
      provider: string;
      classification: ModelClassification;
      card_id: string;
      card_version: number;
      /** Verbatim approved card text from DB/resolver — NEVER model-generated text. */
      send_text: string;
    }
  | {
      outcome: "classified_case";
      model_invoked: true;
      provider: string;
      classification: ModelClassification;
      sup_id: "SUP-02" | "SUP-04" | "SUP-05" | "SUP-06" | "SUP-08" | "SUP-10" | "SUP-11" | "SUP-12";
      queue: CaseQueue;
      severity: "routine" | "urgent";
      summary: string;
      /** Set when a model-proposed FAQ card was vetoed fail-closed by Slice 6A/6B gates. */
      veto_reason?:
        | "low_confidence"
        | "topic_card_mismatch"
        | "ppe_guard"
        | "ambiguous_salary_guard"
        | "correction_blocks_second_faq";
      /** Server-fixed D1 notice text — NEVER model-generated text. */
      send_text: string;
    }
  | {
      outcome: "fallback_intake";
      sup_id: "SUP-11" | "SUP-08";
      model_invoked: boolean;
      reason:
        | "model_offline"
        | "invalid_classification"
        | "unknown_faq_card"
        | "conflicting_faq_cards"
        | "expired_faq_card"
        | "sick_procedure_required";
      send_text: string;
    };

const VALID_TYPES = new Set<string>(CLASSIFIER_MESSAGE_TYPES);
const VALID_TOPICS = new Set<string>(CLASSIFIER_TOPICS);
const VALID_TOPICS_V1 = new Set<string>(CLASSIFIER_TOPICS_V1);
const VALID_LANGUAGES = new Set<string>(CLASSIFIER_LANGUAGES);
const VALID_RISK_FLAGS = new Set<string>(CLASSIFIER_RISK_FLAGS);
const VALID_REASON_CODES = new Set<string>(CLASSIFIER_REASON_CODES);
const VALID_REASON_CODES_V1 = new Set<string>(CLASSIFIER_REASON_CODES_V1);
const VALID_INTAKE_IDS = new Set<string>(CLASSIFIER_INTAKE_QUESTION_IDS);
const REQUIRED_KEYS_V1 = new Set<string>([
  "type",
  "topic",
  "card_id",
  "needs_intake",
  "intake_question_id",
  "language",
  "risk_flags",
  "reason_code",
]);
const REQUIRED_KEYS_V2 = new Set<string>([...REQUIRED_KEYS_V1, "confidence"]);

export interface ParseClassificationOptions {
  /**
   * Transitional v1 bridge compatibility ONLY (FR-005): accepts an exact 8-field v1 object
   * missing `confidence` and forces `confidence = 0.0` (fail-closed veto, never auto-serves FAQ).
   */
  allowLegacyV1?: boolean;
}

/**
 * Strict schema & cross-field invariant validation of the 9-field understanding JSON object (S06-DEC-01).
 * - Rejects non-objects, arrays, missing keys, and ANY extra keys (e.g. answer, worker_reply_localized).
 * - Validates numeric `confidence` strictly finite in [0.0, 1.0].
 * - Validates every closed enum (type, topic, language, risk_flags, reason_code, intake_question_id).
 * - Enforces:
 *   1. needs_intake === true requires non-null intake_question_id AND card_id === null.
 *   2. needs_intake === false requires intake_question_id === null.
 *   3. card_id !== null is permitted ONLY when type === "faq_question", language === "en",
 *      risk_flags.length === 0, needs_intake === false, and card_id is in allowedCardIds (if supplied).
 */
export function parseClassification(
  raw: unknown,
  allowedCardIds?: ReadonlySet<string>,
  opts: ParseClassificationOptions = {},
): ModelClassification | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  const isV2Shape = keys.length === REQUIRED_KEYS_V2.size && keys.every((k) => REQUIRED_KEYS_V2.has(k));
  const isV1Shape =
    opts.allowLegacyV1 === true &&
    keys.length === REQUIRED_KEYS_V1.size &&
    keys.every((k) => REQUIRED_KEYS_V1.has(k));
  if (!isV2Shape && !isV1Shape) {
    return null;
  }

  const {
    type,
    topic,
    card_id,
    needs_intake,
    intake_question_id,
    language,
    risk_flags,
    reason_code,
    confidence,
  } = obj;

  let parsedConfidence = 0;
  if (isV2Shape) {
    if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      return null;
    }
    parsedConfidence = Math.round(confidence * 1000) / 1000;
  } else {
    // Legacy v1 daemon payload (missing confidence) -> fail closed to 0.0 (vetoes auto-FAQ).
    parsedConfidence = 0;
  }

  if (typeof type !== "string" || !VALID_TYPES.has(type)) return null;
  if (typeof topic !== "string" || !(isV2Shape ? VALID_TOPICS : VALID_TOPICS_V1).has(topic)) return null;
  if (typeof needs_intake !== "boolean") return null;
  if (typeof language !== "string" || !VALID_LANGUAGES.has(language)) return null;
  if (typeof reason_code !== "string" || !(isV2Shape ? VALID_REASON_CODES : VALID_REASON_CODES_V1).has(reason_code)) {
    return null;
  }

  if (!Array.isArray(risk_flags) || risk_flags.length > CLASSIFIER_RISK_FLAGS.length) {
    return null;
  }
  const seenFlags = new Set<string>();
  const validatedFlags: ClassifierRiskFlag[] = [];
  for (const item of risk_flags) {
    if (typeof item !== "string" || !VALID_RISK_FLAGS.has(item) || seenFlags.has(item)) {
      return null;
    }
    seenFlags.add(item);
    validatedFlags.push(item as ClassifierRiskFlag);
  }

  if (intake_question_id !== null) {
    if (typeof intake_question_id !== "string" || !VALID_INTAKE_IDS.has(intake_question_id)) {
      return null;
    }
  }
  if (needs_intake && intake_question_id === null) return null;
  if (!needs_intake && intake_question_id !== null) return null;

  if (card_id !== null) {
    if (typeof card_id !== "string") return null;
    const trimmed = card_id.trim();
    if (!trimmed || trimmed !== card_id || trimmed.length > 80) return null;
    if (allowedCardIds && !allowedCardIds.has(trimmed)) return null;
    // Hard safety invariants: a card_id can ONLY be selected on clean English faq_question with zero risk_flags and no intake.
    if (type !== "faq_question" || language !== "en" || validatedFlags.length > 0 || needs_intake) {
      return null;
    }
  }

  return {
    type: type as ClassifierMessageType,
    topic: topic as ClassifierTopic,
    card_id: card_id as string | null,
    needs_intake,
    intake_question_id: intake_question_id as ClassifierIntakeQuestionId | null,
    language: language as ClassifierLanguage,
    risk_flags: validatedFlags,
    reason_code: reason_code as ClassifierReasonCode,
    confidence: parsedConfidence,
  };
}

/**
 * Builds the closed list of eligible approved English FAQ cards offered to the classifier.
 * Excludes non-English, draft/retired, expired/inactive, FAQ-WELCOME, and sick-scoped cards.
 */
export function selectEligibleClassifierCards(
  cards: readonly RoutingCard[],
  opts: { now: Date; environment?: string; allowSickProcedure?: boolean },
): RoutingCard[] {
  return cards.filter((card) => {
    if (card.locale !== "en") return false;
    if (card.card_id === "FAQ-WELCOME") return false;
    if (isSickScopedCard(card) && !opts.allowSickProcedure) return false;
    const check = evaluateFaqCardEligibility(card, {
      now: opts.now,
      environment: opts.environment,
    });
    return check.eligible;
  });
}

function mapComplaintTopic(topic: ClassifierTopic): {
  sup_id: "SUP-02" | "SUP-04" | "SUP-05" | "SUP-06" | "SUP-08" | "SUP-11" | "SUP-12";
  queue: CaseQueue;
  severity: "routine" | "urgent";
  summary: string;
} {
  switch (topic) {
    case "pay":
      return { sup_id: "SUP-02", queue: "payroll", severity: "routine", summary: "Fictional payroll issue review" };
    case "housing":
      return { sup_id: "SUP-05", queue: "operations", severity: "routine", summary: "Fictional housing issue review" };
    case "transport":
      return { sup_id: "SUP-04", queue: "operations", severity: "routine", summary: "Fictional transport issue review" };
    case "ppe":
      return { sup_id: "SUP-06", queue: "operations", severity: "routine", summary: "Fictional PPE / work gear request" };
    case "sick":
      return { sup_id: "SUP-08", queue: "restricted_welfare", severity: "routine", summary: FIXED_SICK_CASE_SUMMARY };
    case "safety":
      return { sup_id: "SUP-12", queue: "safety", severity: "urgent", summary: "Fictional urgent safety review" };
    default:
      return { sup_id: "SUP-11", queue: "intake", severity: "routine", summary: "Fictional complaint review" };
  }
}

export async function evaluateWithModelGuardrails(
  input: GuardedEvaluationInput,
  provider?: ModelProvider | null,
): Promise<GuardedDecision> {
  const evaluationNow = input.now ?? new Date();

  // 1. Fixed pre-routing bypass rules FIRST (NEVER invoke model)
  const preBypass = evaluatePreRoutingPolicy({
    rawText: input.raw_worker_text,
    attachmentPresent: input.attachment_present,
    messageType: input.message_type,
  });
  if (preBypass) {
    if (preBypass.outcome === "bypass_safety") {
      return { outcome: "bypass_safety", sup_id: "SUP-12", model_invoked: false };
    }
    if (preBypass.outcome === "bypass_human_handoff") {
      return { outcome: "bypass_human_handoff", sup_id: "SUP-10", model_invoked: false };
    }
    if (preBypass.outcome === "bypass_attachment") {
      return { outcome: "bypass_attachment", sup_id: "SUP-11", model_invoked: false };
    }
    return { outcome: "bypass_sensitive_pii", sup_id: "SUP-11", model_invoked: false };
  }

  if (input.automation !== "auto" || !input.kill_switch_enabled) {
    return { outcome: "bypass_automation_disabled", model_invoked: false };
  }

  // 2. Fixed personal sick-leave rule (SUP-08 restricted, zero diagnosis, 0 model calls)
  const canonicalSickQuestion = isCanonicalSickProcedureQuestion(input.raw_worker_text);
  const sickConcern = isSickLeaveConcern(input.raw_worker_text);
  if (sickConcern && !canonicalSickQuestion) {
    return {
      outcome: "bypass_sick",
      sup_id: "SUP-08",
      model_invoked: false,
      send_text: SICK_CASE_NOTICE_TEXT,
    };
  }

  // 3. Fixed complaint / personal-problem rule (WO-2, 0 model calls, zero FAQ)
  const personalProblem = detectPersonalProblemTopic(input.raw_worker_text);
  if (personalProblem) {
    const sup_id = personalProblem === "pay" ? "SUP-02" : personalProblem === "housing" ? "SUP-05" : "SUP-11";
    const queue: CaseQueue = personalProblem === "pay" ? "payroll" : personalProblem === "housing" ? "operations" : "intake";
    const notice = selectCaseWorkerNotice({
      supId: sup_id,
      localeHint: input.locale_hint,
      rawText: input.raw_worker_text,
    });
    return {
      outcome: "bypass_complaint",
      sup_id,
      queue,
      model_invoked: false,
      send_text: notice.text,
    };
  }

  // 4. Fixed D3 English-only automated answers rule (0 model calls, exact English-only notice)
  const localeHint = typeof input.locale_hint === "string" ? input.locale_hint.trim().toLowerCase() : "";
  if ((localeHint !== "" && localeHint !== "en") || isLikelyNonEnglishMessage(input.raw_worker_text)) {
    return {
      outcome: "bypass_non_english",
      sup_id: "SUP-11",
      model_invoked: false,
      send_text: ENGLISH_ONLY_NOTICE_TEXT,
    };
  }

  // 5. Graceful offline degradation (ADR-002)
  const defaultSup = canonicalSickQuestion ? "SUP-08" : "SUP-11";
  const defaultNotice = canonicalSickQuestion ? SICK_CASE_NOTICE_TEXT : NEW_CASE_NOTICE_TEXT;
  if (!provider) {
    return {
      outcome: "fallback_intake",
      sup_id: defaultSup,
      model_invoked: false,
      reason: "model_offline",
      send_text: defaultNotice,
    };
  }

  const eligibleCards = selectEligibleClassifierCards(input.approved_english_cards, {
    now: evaluationNow,
    environment: input.environment,
    allowSickProcedure: canonicalSickQuestion,
  });

  let rawClassification: unknown;
  try {
    rawClassification = await provider.classify({
      raw_worker_text: input.raw_worker_text,
      approved_english_cards: eligibleCards.map((c) => ({
        card_id: c.card_id,
        intent: c.intent,
        text: c.text,
        aliases: c.aliases,
      })),
      ...(input.recent_faq_context
        ? {
            recent_faq_context: {
              previous_bot_card_id: input.recent_faq_context.previous_bot_card_id,
              previous_bot_topic: input.recent_faq_context.previous_bot_topic,
            },
          }
        : {}),
    });
  } catch {
    return {
      outcome: "fallback_intake",
      sup_id: defaultSup,
      model_invoked: true,
      reason: "model_offline",
      send_text: defaultNotice,
    };
  }

  if (rawClassification === null || rawClassification === undefined) {
    return {
      outcome: "fallback_intake",
      sup_id: defaultSup,
      model_invoked: true,
      reason: "model_offline",
      send_text: defaultNotice,
    };
  }

  // 6. Strict 9-field JSON schema check (zero extra keys, zero free text, finite veto-only confidence in [0, 1])
  const classification = parseClassification(rawClassification);
  if (!classification) {
    return {
      outcome: "fallback_intake",
      sup_id: defaultSup,
      model_invoked: true,
      reason: "invalid_classification",
      send_text: defaultNotice,
    };
  }

  // 7. Strict deterministic mapping from understanding -> action (model text NEVER sent)
  if (classification.type === "accident" || classification.risk_flags.includes("safety_112")) {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification,
      sup_id: "SUP-12",
      queue: "safety",
      severity: "urgent",
      summary: "Fictional urgent safety review",
      send_text: SAFETY_112_NOTICE_TEXT,
    };
  }

  if (classification.type === "sick" || classification.risk_flags.includes("sick_medical")) {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification,
      sup_id: "SUP-08",
      queue: "restricted_welfare",
      severity: "routine",
      summary: FIXED_SICK_CASE_SUMMARY,
      send_text: SICK_CASE_NOTICE_TEXT,
    };
  }

  if (classification.type === "human_request") {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification,
      sup_id: "SUP-10",
      queue: "intake",
      severity: "routine",
      summary: "Fictional human handoff request",
      send_text: NEW_CASE_NOTICE_TEXT,
    };
  }

  if (classification.type === "attachment" || classification.risk_flags.includes("attachment")) {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification,
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional attachment review",
      send_text: ATTACHMENT_NOTICE_TEXT.en,
    };
  }

  if (classification.language !== "en" || classification.risk_flags.includes("non_english")) {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification,
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional non-English intake review",
      send_text: ENGLISH_ONLY_NOTICE_TEXT,
    };
  }

  if (
    classification.type === "complaint" ||
    classification.type === "personal_case" ||
    classification.risk_flags.length > 0
  ) {
    // Only explicit type="sick" or risk_flags=["sick_medical"] routes to SUP-08; personal_case without sick_medical stays intake/topic.
    const safeTopic =
      classification.type === "personal_case" && classification.topic === "sick"
        ? "other"
        : classification.topic;
    const mapped = mapComplaintTopic(safeTopic);
    const notice = selectCaseWorkerNotice({
      supId: mapped.sup_id,
      localeHint: input.locale_hint,
      rawText: input.raw_worker_text,
    });
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification,
      sup_id: mapped.sup_id,
      queue: mapped.queue,
      severity: mapped.severity,
      summary: mapped.summary,
      send_text: notice.text,
    };
  }

  if (
    classification.type === "unknown" ||
    classification.type === "greeting" ||
    classification.needs_intake ||
    classification.card_id === null
  ) {
    const isPpe = classification.topic === "ppe" || isPpeWorkGearRequest(input.raw_worker_text);
    const supId = isPpe ? "SUP-06" : "SUP-11";
    const queue: CaseQueue = isPpe ? "operations" : "intake";
    const summary = isPpe ? "Fictional PPE / work gear request" : "Fictional intake review";
    const notice = selectCaseWorkerNotice({
      supId,
      localeHint: input.locale_hint,
      rawText: input.raw_worker_text,
    });
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification: isPpe ? { ...classification, topic: "ppe", card_id: null } : classification,
      sup_id: supId,
      queue,
      severity: "routine",
      summary,
      send_text: notice.text,
    };
  }

  // classification.type === "faq_question" && classification.card_id !== null && language === "en" && risk_flags === []
  // Slice 6B Hard Ban (FR-010(2)): During an active 5-minute unsolved recent-FAQ window, NEVER auto-serve
  // a second model-proposed FAQ card (even at confidence >= 0.85) -> escalate cleanly with correction handoff.
  if (input.recent_faq_context) {
    const isPpe = classification.topic === "ppe" || isPpeWorkGearRequest(input.raw_worker_text);
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification: {
        ...classification,
        ...(isPpe ? { topic: "ppe" as const } : {}),
        card_id: null,
        needs_intake: false,
        intake_question_id: null,
        reason_code: "correction_detected",
      },
      sup_id: isPpe ? "SUP-06" : "SUP-11",
      queue: isPpe ? "operations" : "intake",
      severity: "routine",
      summary: isPpe ? "Fictional PPE / work gear request" : "Fictional intake review",
      veto_reason: "correction_blocks_second_faq",
      send_text: CORRECTION_HANDOFF_NOTICE_TEXT,
    };
  }

  const citedId = classification.card_id;
  const minConfidence =
    typeof input.min_confidence === "number" &&
    Number.isFinite(input.min_confidence) &&
    input.min_confidence >= 0.5 &&
    input.min_confidence <= 1.0
      ? input.min_confidence
      : DEFAULT_CLASSIFIER_FAQ_MIN_CONFIDENCE;

  // Slice 6A Gate A (FR-004): Explicit PPE / work-gear request guard blocks FAQ-FIRST-DAY / FAQ-HOUSING-CHECKIN
  // even if the model proposed a card with confidence >= 0.85.
  if (isPpeWorkGearRequest(input.raw_worker_text) || classification.topic === "ppe") {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification: {
        ...classification,
        topic: "ppe",
        card_id: null,
        reason_code: "topic_card_mismatch",
      },
      sup_id: "SUP-06",
      queue: "operations",
      severity: "routine",
      summary: "Fictional PPE / work gear request",
      veto_reason: "ppe_guard",
      send_text: NEW_CASE_NOTICE_TEXT,
    };
  }

  // Slice 6A Gate B (P1 / FR-018): Ambiguous salary/pay questions ("Where is my salary?") NEVER guess FAQ-PAY-DAY.
  if (isAmbiguousSalaryPayQuestion(input.raw_worker_text) && citedId === "FAQ-PAY-DAY") {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification: {
        ...classification,
        type: "unknown",
        topic: "pay",
        card_id: null,
        needs_intake: true,
        intake_question_id: "INTAKE-CLARIFY-PAY-V1",
        reason_code: "ambiguous_intent_needs_intake",
      },
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional intake review",
      veto_reason: "ambiguous_salary_guard",
      send_text: NEW_CASE_NOTICE_TEXT,
    };
  }

  // Slice 6A Gate C (S06-DEC-01 / FR-003): Strictly veto-only confidence gate (< 0.85 fails closed).
  if (classification.confidence < minConfidence) {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification: {
        ...classification,
        card_id: null,
        reason_code: "low_confidence",
      },
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional intake review",
      veto_reason: "low_confidence",
      send_text: NEW_CASE_NOTICE_TEXT,
    };
  }

  if (citedId === "FAQ-WELCOME") {
    return {
      outcome: "fallback_intake",
      sup_id: defaultSup,
      model_invoked: true,
      reason: "unknown_faq_card",
      send_text: defaultNotice,
    };
  }

  const citedCandidate = input.approved_english_cards.find(
    (c) => c.card_id === citedId && c.status === "approved" && c.locale === "en",
  );
  const isSickTarget = Boolean(citedCandidate && isSickScopedCard(citedCandidate)) || canonicalSickQuestion;

  // Single shared FAQ resolver enforces status, locale, environment, date bounds, conflicts, and sick gate.
  const resolved = resolveApprovedFaqByCardId(input.approved_english_cards, {
    card_id: citedId,
    locale: "en",
    now: evaluationNow,
    environment: input.environment,
    allowSickProcedure: canonicalSickQuestion,
  });

  if (resolved.outcome !== "served") {
    const supId = isSickTarget ? "SUP-08" : "SUP-11";
    const notice = supId === "SUP-08" ? SICK_CASE_NOTICE_TEXT : NEW_CASE_NOTICE_TEXT;
    if (resolved.outcome === "conflict") {
      return { outcome: "fallback_intake", sup_id: supId, model_invoked: true, reason: "conflicting_faq_cards", send_text: notice };
    }
    if (resolved.outcome === "ineligible") {
      if (resolved.reason === "expired_or_inactive") {
        return { outcome: "fallback_intake", sup_id: supId, model_invoked: true, reason: "expired_faq_card", send_text: notice };
      }
      if (resolved.reason === "sick_card_requires_canonical_gate") {
        return { outcome: "fallback_intake", sup_id: "SUP-08", model_invoked: true, reason: "sick_procedure_required", send_text: SICK_CASE_NOTICE_TEXT };
      }
    }
    return { outcome: "fallback_intake", sup_id: supId, model_invoked: true, reason: "unknown_faq_card", send_text: notice };
  }

  // Slice 6A Gate D (FR-004): Intent/Registry Topic-to-Card Consistency Lock (blocks unregistered intents & topic mismatches).
  const lock = checkTopicCardLock({ intent: resolved.card.intent, topic: classification.topic });
  if (!lock.allowed) {
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification: {
        ...classification,
        card_id: null,
        reason_code: "topic_card_mismatch",
      },
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional intake review",
      veto_reason: "topic_card_mismatch",
      send_text: NEW_CASE_NOTICE_TEXT,
    };
  }

  return {
    outcome: "accepted_faq",
    model_invoked: true,
    provider: provider.name,
    classification,
    card_id: resolved.card.card_id,
    card_version: resolved.card.version,
    send_text: resolved.card.text,
  };
}
