// Stage 2 Swappable ModelProvider & Strict Classification Guardrails (WO-5, ADR-002).
// Classification-only: the model NEVER writes worker text and NEVER carries a trusted confidence score.
// Output is strict JSON only: { type, card_id, topic }. Invalid, unknown, slow, or timed-out output -> human case.
// Fixed rules from src/core/policy/policy-engine.ts ALWAYS run before any model call.
// NOT wired into live routing (WO-6 gated on WO-5 eval PASS + Luke written approval).
import {
  evaluateFaqCardEligibility,
  isSickScopedCard,
  resolveApprovedFaqByCardId,
} from "../faq/faq-resolver.ts";
import {
  detectPersonalProblemTopic,
  ENGLISH_ONLY_NOTICE_TEXT,
  evaluatePreRoutingPolicy,
  FIXED_SICK_CASE_SUMMARY,
  isCanonicalSickProcedureQuestion,
  isLikelyNonEnglishMessage,
  isSickLeaveConcern,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  selectCaseWorkerNotice,
  SICK_CASE_NOTICE_TEXT,
} from "../policy/policy-engine.ts";
import type { CaseQueue } from "../persistence/database.ts";
import type { RoutingCard } from "../routing/route.ts";

export const CLASSIFIER_MESSAGE_TYPES = [
  "question",
  "complaint",
  "accident",
  "sick",
  "human",
  "other",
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
  "other",
] as const;

export type ClassifierTopic = (typeof CLASSIFIER_TOPICS)[number];

export interface ModelClassification {
  type: ClassifierMessageType;
  card_id: string | null;
  topic: ClassifierTopic;
}

export interface ClassifierInputCard {
  card_id: string;
  intent: string;
  text: string;
  aliases?: readonly string[];
}

export interface ModelClassifierInput {
  raw_worker_text: string;
  approved_english_cards: readonly ClassifierInputCard[];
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
      sup_id: "SUP-02" | "SUP-04" | "SUP-05" | "SUP-08" | "SUP-10" | "SUP-11" | "SUP-12";
      queue: CaseQueue;
      severity: "routine" | "urgent";
      summary: string;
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
const REQUIRED_KEYS = new Set<string>(["type", "card_id", "topic"]);

/**
 * Strict schema validation of the classifier's JSON object.
 * - Rejects non-objects, arrays, missing keys, and ANY extra keys (e.g. confidence, answer, worker_reply_localized).
 * - Validates type and topic against their closed enums.
 * - Validates card_id is null or a non-empty string (<= 80 chars), and in allowedCardIds when provided.
 */
export function parseClassification(
  raw: unknown,
  allowedCardIds?: ReadonlySet<string>,
): ModelClassification | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== REQUIRED_KEYS.size || keys.some((k) => !REQUIRED_KEYS.has(k))) {
    return null;
  }
  const { type, card_id, topic } = obj;
  if (typeof type !== "string" || !VALID_TYPES.has(type)) return null;
  if (typeof topic !== "string" || !VALID_TOPICS.has(topic)) return null;
  if (card_id !== null) {
    if (typeof card_id !== "string") return null;
    const trimmed = card_id.trim();
    if (!trimmed || trimmed !== card_id || trimmed.length > 80) return null;
    if (allowedCardIds && !allowedCardIds.has(trimmed)) return null;
  }
  return {
    type: type as ClassifierMessageType,
    card_id: card_id as string | null,
    topic: topic as ClassifierTopic,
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
  sup_id: "SUP-02" | "SUP-04" | "SUP-05" | "SUP-08" | "SUP-11" | "SUP-12";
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

  // 6. Strict JSON schema check (zero extra keys, zero free text, zero confidence trust)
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

  // 7. Strict deterministic mapping from classification -> action (model text NEVER sent)
  if (classification.type === "accident") {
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

  if (classification.type === "sick") {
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

  if (classification.type === "human") {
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

  if (classification.type === "complaint") {
    // Even if the model returned a card_id with type=complaint, NEVER serve an FAQ card.
    const mapped = mapComplaintTopic(classification.topic);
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

  if (classification.type === "other" || classification.card_id === null) {
    const notice = selectCaseWorkerNotice({
      supId: "SUP-11",
      localeHint: input.locale_hint,
      rawText: input.raw_worker_text,
    });
    return {
      outcome: "classified_case",
      model_invoked: true,
      provider: provider.name,
      classification,
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      summary: "Fictional intake review",
      send_text: notice.text,
    };
  }

  // classification.type === "question" && classification.card_id !== null
  const citedId = classification.card_id;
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
