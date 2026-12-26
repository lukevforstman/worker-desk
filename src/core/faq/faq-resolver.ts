// Single canonical FAQ eligibility and resolution engine for Worker Desk.
// Consumed by Stage 1 routing (route.ts), Model Guard / Qwen eval (model-provider.ts),
// and FAQ store / HTTP serving (faq-store.ts -> GET /api/faqs, GET /api/faqs/serve).
// Eliminates all divergent eligibility checks; date validity is NEVER skipped.
import { containsSensitiveIdentifier } from "../policy/policy-engine.ts";

export interface ResolvableFaqCard {
  card_id: string;
  sup_id?: string;
  version: number;
  locale: string;
  environment: string;
  intent: string;
  status: string;
  text: string;
  aliases?: readonly string[];
  approved_by: string | null;
  effective_from: string;
  review_by: string;
  synthetic: boolean;
  is_current?: boolean;
}

export type FaqIneligibilityReason =
  | "not_approved"
  | "missing_approver"
  | "environment_mismatch"
  | "locale_mismatch"
  | "not_synthetic"
  | "expired_or_inactive"
  | "invalid_card_id"
  | "invalid_version"
  | "invalid_text"
  | "sensitive_identifier_in_text"
  | "sick_card_requires_canonical_gate";

export type FaqResolutionResult<T extends ResolvableFaqCard> =
  | { outcome: "served"; card: T }
  | { outcome: "none"; card: null; reason: "not_found" }
  | { outcome: "conflict"; card: null; conflicting_card_ids: string[]; reason: "conflicting_faq_cards" }
  | { outcome: "ineligible"; card: null; reason: FaqIneligibilityReason };

export const CANONICAL_SICK_PROCEDURE_CARD_ID = "FAQ-SICK-PROCEDURE";
export const CANONICAL_SICK_PROCEDURE_INTENT = "sick_report_procedure";

export function isValidIsoDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const instant = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(instant.getTime()) && instant.toISOString().startsWith(date);
}

export function isCardCurrentOnDate(
  card: Pick<ResolvableFaqCard, "effective_from" | "review_by">,
  utcDay: string,
): boolean {
  return (
    isValidIsoDate(card.effective_from) &&
    isValidIsoDate(card.review_by) &&
    card.effective_from <= utcDay &&
    utcDay <= card.review_by
  );
}

export type FaqExpiryState = "active" | "expiring_soon" | "expired" | "not_yet_active";

export function getFaqExpiryStatus(
  card: Pick<ResolvableFaqCard, "effective_from" | "review_by">,
  now: Date,
  warnWithinDays = 30,
): { status: FaqExpiryState; days_until_review: number | null } {
  if (!isValidIsoDate(card.effective_from) || !isValidIsoDate(card.review_by)) {
    return { status: "expired", days_until_review: null };
  }
  const utcDay = now.toISOString().slice(0, 10);
  const dayMs = 86_400_000;
  const todayUtc = Date.parse(`${utcDay}T00:00:00Z`);
  const reviewUtc = Date.parse(`${card.review_by}T00:00:00Z`);
  const days = Math.round((reviewUtc - todayUtc) / dayMs);
  if (utcDay < card.effective_from) {
    return { status: "not_yet_active", days_until_review: days };
  }
  if (days < 0) {
    return { status: "expired", days_until_review: days };
  }
  if (days <= warnWithinDays) {
    return { status: "expiring_soon", days_until_review: days };
  }
  return { status: "active", days_until_review: days };
}

/**
 * Identifies ANY card touching sick-leave / sick-report scope by card_id, intent, or sup_id.
 * Ordinary FAQ branches MUST NEVER serve a sick-scoped card — only the canonical sick-procedure
 * gate (exact FAQ-SICK-PROCEDURE + intent sick_report_procedure + active date bounds) may serve it.
 */
export function isSickScopedCard(card: Pick<ResolvableFaqCard, "card_id" | "intent" | "sup_id">): boolean {
  if (card.card_id === CANONICAL_SICK_PROCEDURE_CARD_ID) return true;
  if (card.intent === CANONICAL_SICK_PROCEDURE_INTENT) return true;
  if (card.sup_id === "SUP-08") return true;
  return /\bsick\b/i.test(card.card_id.replace(/[-_]+/g, " ")) || /\bsick\b/i.test(card.intent.replace(/[-_]+/g, " "));
}

export interface EligibilityOptions {
  now: Date;
  environment?: string;
  locale?: string;
  requireSynthetic?: boolean;
}

export function evaluateFaqCardEligibility(
  card: ResolvableFaqCard,
  options: EligibilityOptions,
): { eligible: boolean; reason: FaqIneligibilityReason | null } {
  const utcDay = options.now.toISOString().slice(0, 10);
  if (card.is_current === false || card.status !== "approved") {
    return { eligible: false, reason: "not_approved" };
  }
  if (!card.approved_by || !card.approved_by.trim()) {
    return { eligible: false, reason: "missing_approver" };
  }
  if (options.environment !== undefined && card.environment !== options.environment) {
    return { eligible: false, reason: "environment_mismatch" };
  }
  if (options.locale !== undefined && card.locale !== options.locale) {
    return { eligible: false, reason: "locale_mismatch" };
  }
  if (options.requireSynthetic && !card.synthetic) {
    return { eligible: false, reason: "not_synthetic" };
  }
  if (!isCardCurrentOnDate(card, utcDay)) {
    return { eligible: false, reason: "expired_or_inactive" };
  }
  if (!/^FAQ-[A-Z0-9-]+$/.test(card.card_id)) {
    return { eligible: false, reason: "invalid_card_id" };
  }
  if (!Number.isSafeInteger(card.version) || card.version < 1) {
    return { eligible: false, reason: "invalid_version" };
  }
  if (!card.text.trim() || Array.from(card.text).length > 1000) {
    return { eligible: false, reason: "invalid_text" };
  }
  if (containsSensitiveIdentifier(card.text)) {
    return { eligible: false, reason: "sensitive_identifier_in_text" };
  }
  return { eligible: true, reason: null };
}

/**
 * Strict single resolver for the canonical sick-procedure FAQ card.
 * Requires EXACTLY ONE approved English card touching sick scope (same environment if supplied),
 * and that sole card MUST have card_id === 'FAQ-SICK-PROCEDURE', intent === 'sick_report_procedure',
 * and pass full eligibility including active effective_from <= utcDay <= review_by date bounds.
 */
export function resolveApprovedSickProcedureCard<T extends ResolvableFaqCard>(
  cards: readonly T[],
  options: { now: Date; environment?: string; requireSynthetic?: boolean },
): FaqResolutionResult<T> {
  const sickCandidates = cards.filter(
    (c) =>
      c.is_current !== false &&
      c.status === "approved" &&
      c.locale === "en" &&
      (options.environment === undefined || c.environment === options.environment) &&
      isSickScopedCard(c),
  );
  if (sickCandidates.length === 0) {
    return { outcome: "none", card: null, reason: "not_found" };
  }
  if (sickCandidates.length > 1) {
    return {
      outcome: "conflict",
      card: null,
      conflicting_card_ids: sickCandidates.map((c) => c.card_id).sort(),
      reason: "conflicting_faq_cards",
    };
  }
  const sole = sickCandidates[0]!;
  if (sole.card_id !== CANONICAL_SICK_PROCEDURE_CARD_ID || sole.intent !== CANONICAL_SICK_PROCEDURE_INTENT) {
    return { outcome: "ineligible", card: null, reason: "sick_card_requires_canonical_gate" };
  }
  const check = evaluateFaqCardEligibility(sole, {
    now: options.now,
    environment: options.environment,
    locale: "en",
    requireSynthetic: options.requireSynthetic,
  });
  if (!check.eligible) {
    return { outcome: "ineligible", card: null, reason: check.reason! };
  }
  return { outcome: "served", card: sole };
}

/**
 * Single intent-based FAQ resolver (used by Stage 1 routing and /api/faqs/serve).
 * Enforces conflict detection BEFORE expiry/eligibility (never silently picks a survivor from a conflict),
 * enforces sick-card isolation, and ALWAYS checks date bounds against `options.now`.
 */
export function resolveApprovedFaqByIntent<T extends ResolvableFaqCard>(
  cards: readonly T[],
  options: {
    intent: string;
    locale: string;
    now: Date;
    environment?: string;
    requireSynthetic?: boolean;
    allowSickProcedure?: boolean;
  },
): FaqResolutionResult<T> {
  const approvedGroup = cards.filter(
    (c) =>
      c.is_current !== false &&
      c.status === "approved" &&
      c.intent === options.intent &&
      c.locale === options.locale &&
      (options.environment === undefined || c.environment === options.environment),
  );
  if (approvedGroup.length === 0) {
    return { outcome: "none", card: null, reason: "not_found" };
  }
  if (approvedGroup.length > 1) {
    return {
      outcome: "conflict",
      card: null,
      conflicting_card_ids: approvedGroup.map((c) => c.card_id).sort(),
      reason: "conflicting_faq_cards",
    };
  }
  const sole = approvedGroup[0]!;
  if (isSickScopedCard(sole)) {
    if (!options.allowSickProcedure) {
      return { outcome: "ineligible", card: null, reason: "sick_card_requires_canonical_gate" };
    }
    return resolveApprovedSickProcedureCard(cards, {
      now: options.now,
      environment: options.environment,
      requireSynthetic: options.requireSynthetic,
    });
  }
  const check = evaluateFaqCardEligibility(sole, {
    now: options.now,
    environment: options.environment,
    locale: options.locale,
    requireSynthetic: options.requireSynthetic,
  });
  if (!check.eligible) {
    return { outcome: "ineligible", card: null, reason: check.reason! };
  }
  return { outcome: "served", card: sole };
}

/**
 * Single card_id-based FAQ resolver (used by Model Guard / Qwen eval when validating cited_card_id).
 * Enforces exact conflict check, sick-card isolation, and active date bounds against `options.now`.
 */
export function resolveApprovedFaqByCardId<T extends ResolvableFaqCard>(
  cards: readonly T[],
  options: {
    card_id: string;
    locale: string;
    now: Date;
    environment?: string;
    requireSynthetic?: boolean;
    allowSickProcedure?: boolean;
  },
): FaqResolutionResult<T> {
  const matched = cards.filter(
    (c) =>
      c.is_current !== false &&
      c.status === "approved" &&
      c.card_id === options.card_id &&
      c.locale === options.locale &&
      (options.environment === undefined || c.environment === options.environment),
  );
  if (matched.length === 0) {
    return { outcome: "none", card: null, reason: "not_found" };
  }
  if (matched.length > 1) {
    return {
      outcome: "conflict",
      card: null,
      conflicting_card_ids: matched.map((c) => c.card_id).sort(),
      reason: "conflicting_faq_cards",
    };
  }
  const card = matched[0]!;
  if (isSickScopedCard(card)) {
    if (!options.allowSickProcedure) {
      return { outcome: "ineligible", card: null, reason: "sick_card_requires_canonical_gate" };
    }
    return resolveApprovedSickProcedureCard(cards, {
      now: options.now,
      environment: options.environment,
      requireSynthetic: options.requireSynthetic,
    });
  }
  return resolveApprovedFaqByIntent(cards, {
    intent: card.intent,
    locale: options.locale,
    now: options.now,
    environment: options.environment,
    requireSynthetic: options.requireSynthetic,
    allowSickProcedure: options.allowSickProcedure,
  });
}
