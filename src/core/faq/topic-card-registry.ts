// Canonical Intent-to-Topics Registry for Spec 006 Slice 6A (FR-004).
// Single deterministic source of truth for the Topic-to-Card Consistency Lock,
// keyed by faq_cards.intent (NOT a brittle hardcoded 9-card-ID switch).
// Any future staff-authored card's intent MUST be explicitly registered here
// before model-originated auto-serve can use it; unregistered intents fail closed
// (reason_code = "topic_card_mismatch") and surface a warning in Staff Desk /faqs.
import type { ClassifierTopic } from "../ai/model-provider.ts";

export const CANONICAL_INTENT_ALLOWED_TOPICS: Readonly<Record<string, readonly ClassifierTopic[]>> = {
  welcome: ["greeting"],
  pay_day: ["pay"],
  payslip_location: ["pay"],
  payslip_access: ["pay"],
  vakantiegeld: ["pay"],
  loonheffingskorting: ["pay"],
  reserveringen: ["pay"],
  housing_checkin_time: ["housing"],
  // Explicitly excludes "safety" and "ppe" so work-gear/PPE or safety messages can NEVER resolve to FAQ-FIRST-DAY.
  first_day_checklist: ["onboarding", "schedule"],
  bsn_info: ["bsn", "onboarding"],
  sick_report_procedure: ["sick"],
};

export function normalizeRegistryIntent(intent: string | null | undefined): string {
  return typeof intent === "string" ? intent.trim().toLowerCase() : "";
}

export function getAllowedTopicsForIntent(intent: string | null | undefined): readonly ClassifierTopic[] | null {
  const key = normalizeRegistryIntent(intent);
  if (!key) return null;
  const entry = CANONICAL_INTENT_ALLOWED_TOPICS[key];
  return entry ? entry : null;
}

export function isIntentRegisteredInTopicRegistry(intent: string | null | undefined): boolean {
  return getAllowedTopicsForIntent(intent) !== null;
}

/**
 * Evaluates the Topic-to-Card Consistency Lock for a proposed model classification.
 * Returns { allowed: true } ONLY when:
 *   1. The card's intent is explicitly registered in CANONICAL_INTENT_ALLOWED_TOPICS, AND
 *   2. The emitted classifier topic is in that intent's allowed topic list.
 * Otherwise fails closed with reason "unregistered_intent" or "topic_mismatch".
 */
export function checkTopicCardLock(input: {
  intent: string | null | undefined;
  topic: ClassifierTopic;
}): { allowed: true; allowedTopics: readonly ClassifierTopic[] } | { allowed: false; reason: "unregistered_intent" | "topic_mismatch"; allowedTopics: readonly ClassifierTopic[] } {
  const allowedTopics = getAllowedTopicsForIntent(input.intent);
  if (!allowedTopics) {
    return { allowed: false, reason: "unregistered_intent", allowedTopics: [] };
  }
  if (!allowedTopics.includes(input.topic)) {
    return { allowed: false, reason: "topic_mismatch", allowedTopics };
  }
  return { allowed: true, allowedTopics };
}
