// Spec v3 Qwen Stage 2 — Deterministic Policy / Classify / Abstain Engine (Locked 2026-12-17).
// Architecture:
//   Stage A (Pre-LLM Policy Gate): kill-switch OFF, human takeover, attachments, PII/BSN/IBAN,
//     audited high-confidence safety phrases (112, zero invented foreign phrases), explicit human/HELP handoff.
//   Stage B (Classify): Luke's PC Ollama worker proposes structured JSON (isolated untrusted text).
//   Stage C (Validator & Abstain Gate):
//     - Zero LLM prose sent to workers in M1 (ask_follow_up disabled; answer_faq sends VERBATIM approved card only).
//     - Non-English detected_language -> exact English-only notice + human case (never silent EN FAQ).
//     - Escalation / decision / sensitive topics -> human case (SUP-08 sick = restricted_welfare private).
//     - Low confidence / conflict (0 or >=2 cards) / offline / invalid -> abstain -> human case + handover notice.
import { containsSensitiveIdentifier, type RoutingCard } from "../routing/route.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  HANDOVER_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  resolveSupRouting,
  type SupRoutingEntry,
} from "./knowledge-pack.ts";
import { MODEL_PROPOSED_TOOLS, SUPPORTED_WORKER_LANGUAGES, type ModelProposal } from "./model-provider.ts";

export interface SpecV3PolicyInput {
  raw_worker_text: string;
  message_type?: "text" | "image" | "document" | "audio" | "video" | "other";
  attachment_present?: boolean;
  automation: "auto" | "human";
  kill_switch_enabled: boolean;
  /** Optional owner/native-signed acute safety phrases (zero invented phrases). */
  client_signed_safety_phrases?: readonly string[];
}

export type PreLlmPolicyResult =
  | { outcome: "eligible_for_classification"; model_eligible: true }
  | { outcome: "bypass_automation_disabled"; model_eligible: false }
  | {
      outcome: "bypass_attachment";
      model_eligible: false;
      sup: SupRoutingEntry;
      notice_text: string;
    }
  | {
      outcome: "bypass_sensitive_pii";
      model_eligible: false;
      sup: SupRoutingEntry;
      notice_text: string;
    }
  | {
      outcome: "bypass_safety";
      model_eligible: false;
      sup: SupRoutingEntry;
      notice_text: string;
    }
  | {
      outcome: "bypass_human_handoff";
      model_eligible: false;
      sup: SupRoutingEntry;
      notice_text: string;
    };

export interface SpecV3ValidateInput {
  environment: "local" | "staging";
  approved_cards: readonly (RoutingCard & { sup_id?: string })[];
  now: Date;
  confidence_threshold?: number;
}

export type AbstainReason =
  | "worker_offline_or_invalid"
  | "invalid_language"
  | "invalid_tool"
  | "follow_up_disabled_in_m1"
  | "low_confidence"
  | "decision_topic"
  | "escalation_sup_blocked"
  | "unknown_faq_card"
  | "conflicting_faq_cards"
  | "unsafe_card_content";

export type SpecV3ValidatedDecision =
  | {
      outcome: "answer_faq";
      card: RoutingCard & { sup_id?: string };
      send_text: string;
      detected_language: "en";
      confidence: number;
    }
  | {
      outcome: "english_only_notice_and_case";
      detected_language: string;
      sup: SupRoutingEntry;
      notice_text: string;
      summary: string;
    }
  | {
      outcome: "create_case";
      detected_language: string;
      sup: SupRoutingEntry;
      notice_text: string;
      summary: string;
    }
  | {
      outcome: "abstain";
      reason: AbstainReason;
      detected_language: string | null;
      sup: SupRoutingEntry;
      notice_text: string;
      summary: string;
    };

// Audited English high-confidence acute safety phrases only.
// Non-English safety phrases MUST ONLY come from explicit client/Luke native sign-off via config (zero invented phrases).
export const DEFAULT_ENGLISH_SAFETY_PHRASES: readonly string[] = [
  "someone is hurt",
  "not safe here",
  "immediate danger",
  "fell off ladder",
];

const EXPLICIT_HANDOFF_PHRASES: readonly string[] = [
  "human",
  "talk to a person",
  "speak to a coordinator",
];

const DECISION_INTENT_PATTERN =
  /\b(pay ?rate|hourly ?rate|wage|salary|raise|bonus|advance|shift|roster|schedule|contract|termination|dismissal|extension|score|rating|performance|sick|ill|injury|dispute|missing ?hours|lost ?key|lockout)\b/iu;

const PII_WARNING_NOTICE_TEXT =
  "For your privacy, please do not send a BSN, IBAN, or ID number in this chat. A coordinator will follow up with you securely.";

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function matchesAnyPhrase(normalized: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => {
    const clean = normalize(phrase);
    return clean !== "" && ` ${normalized} `.includes(` ${clean} `);
  });
}

function isValidIsoDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const instant = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(instant.getTime()) && instant.toISOString().startsWith(date);
}

function isCardCurrent(card: RoutingCard, utcDay: string): boolean {
  return (
    isValidIsoDate(card.effective_from) &&
    isValidIsoDate(card.review_by) &&
    card.effective_from <= utcDay &&
    utcDay <= card.review_by
  );
}

/**
 * Stage A — Deterministic Pre-LLM Policy Gate.
 * Never invokes Qwen for kill-switch OFF, human takeover, attachments, PII, safety (112), or HELP/human handoff.
 */
export function evaluatePreLlmPolicy(input: SpecV3PolicyInput): PreLlmPolicyResult {
  const norm = normalize(input.raw_worker_text);

  // 1. High-confidence urgent safety ALWAYS wins (even if kill-switch is OFF or takeover is active — frozen I6).
  const safetyPhrases = input.client_signed_safety_phrases?.length
    ? [...DEFAULT_ENGLISH_SAFETY_PHRASES, ...input.client_signed_safety_phrases]
    : DEFAULT_ENGLISH_SAFETY_PHRASES;
  if (matchesAnyPhrase(norm, safetyPhrases)) {
    return {
      outcome: "bypass_safety",
      model_eligible: false,
      sup: resolveSupRouting("SUP-12"),
      notice_text: SAFETY_112_NOTICE_TEXT,
    };
  }

  // 2. Kill switch OFF or human takeover active -> never invoke model (frozen I4 / D5).
  if (!input.kill_switch_enabled || input.automation !== "auto") {
    return { outcome: "bypass_automation_disabled", model_eligible: false };
  }

  // 3. Explicit HELP / human handoff -> bypass model (SUP-10).
  if (norm === "help" || norm === "help please" || matchesAnyPhrase(norm, EXPLICIT_HANDOFF_PHRASES)) {
    return {
      outcome: "bypass_human_handoff",
      model_eligible: false,
      sup: resolveSupRouting("SUP-10"),
      notice_text: HANDOVER_NOTICE_TEXT,
    };
  }

  // 4. Attachments / non-text -> bypass model immediately (Spec v3 Gap #2).
  if (input.attachment_present === true || (input.message_type && input.message_type !== "text")) {
    return {
      outcome: "bypass_attachment",
      model_eligible: false,
      sup: resolveSupRouting("SUP-11"),
      notice_text: ATTACHMENT_NOTICE_TEXT,
    };
  }

  // 5. Sensitive PII identifiers (BSN/IBAN/passport-like) -> bypass model immediately.
  if (containsSensitiveIdentifier(input.raw_worker_text)) {
    return {
      outcome: "bypass_sensitive_pii",
      model_eligible: false,
      sup: resolveSupRouting("SUP-11"),
      notice_text: PII_WARNING_NOTICE_TEXT,
    };
  }

  return { outcome: "eligible_for_classification", model_eligible: true };
}

function safeSummary(raw: string | null | undefined, fallback: string): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || Array.from(trimmed).length > 280 || containsSensitiveIdentifier(trimmed)) {
    return fallback;
  }
  return trimmed;
}

/**
 * Stage C — Deterministic Validator & Abstain Gate (M1+M2 English-only verbatim policy).
 */
export function validateClassificationProposal(
  input: SpecV3ValidateInput,
  proposal: ModelProposal | null | undefined,
): SpecV3ValidatedDecision {
  const threshold = input.confidence_threshold ?? 0.75;
  const fallbackSup = resolveSupRouting("SUP-11");

  if (!proposal) {
    return {
      outcome: "abstain",
      reason: "worker_offline_or_invalid",
      detected_language: null,
      sup: fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Abstained to human review (model unavailable or invalid response).",
    };
  }

  if (!SUPPORTED_WORKER_LANGUAGES.includes(proposal.detected_language)) {
    return {
      outcome: "abstain",
      reason: "invalid_language",
      detected_language: null,
      sup: fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Abstained to human review (unsupported language code).",
    };
  }

  if (!MODEL_PROPOSED_TOOLS.includes(proposal.proposed_tool)) {
    return {
      outcome: "abstain",
      reason: "invalid_tool",
      detected_language: proposal.detected_language,
      sup: fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Abstained to human review (invalid model tool proposal).",
    };
  }

  // Non-English worker input in M1+M2: NEVER auto-answer in English, NEVER machine-translate.
  // Always send exact English-only notice (or 112 if SUP-12 safety) + open human case!
  if (proposal.detected_language !== "en") {
    const sup = resolveSupRouting(proposal.case_sup_id);
    const isSafety = sup.sup_id === "SUP-12";
    return {
      outcome: "english_only_notice_and_case",
      detected_language: proposal.detected_language,
      sup,
      notice_text: isSafety ? SAFETY_112_NOTICE_TEXT : ENGLISH_ONLY_NOTICE_TEXT,
      summary: safeSummary(
        proposal.case_english_summary,
        `Non-English worker message (${proposal.detected_language}) routed to coordinator.`,
      ),
    };
  }

  // M1 structural safety guarantee: ask_follow_up is disabled (zero LLM prose to workers).
  if (proposal.proposed_tool === "ask_follow_up") {
    return {
      outcome: "abstain",
      reason: "follow_up_disabled_in_m1",
      detected_language: "en",
      sup: fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Abstained to human review (clarification disabled in M1).",
    };
  }

  if (proposal.proposed_tool === "create_case") {
    const sup = resolveSupRouting(proposal.case_sup_id);
    return {
      outcome: "create_case",
      detected_language: "en",
      sup,
      notice_text: sup.sup_id === "SUP-12" ? SAFETY_112_NOTICE_TEXT : HANDOVER_NOTICE_TEXT,
      summary: safeSummary(proposal.case_english_summary, `${sup.label} (human review).`),
    };
  }

  // proposal.proposed_tool === "answer_faq"
  if (!Number.isFinite(proposal.confidence) || proposal.confidence < threshold) {
    return {
      outcome: "abstain",
      reason: "low_confidence",
      detected_language: "en",
      sup: fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Abstained to human review (classification confidence below threshold).",
    };
  }

  const intentWords = String(proposal.canonical_english_intent ?? "").replace(/_/g, " ");
  if (DECISION_INTENT_PATTERN.test(intentWords)) {
    return {
      outcome: "abstain",
      reason: "decision_topic",
      detected_language: "en",
      sup: resolveSupRouting(proposal.case_sup_id ?? "SUP-11"),
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Decision or personal escalation topic routed to human review.",
    };
  }

  const utcDay = input.now.toISOString().slice(0, 10);
  const eligibleEnglish = input.approved_cards.filter(
    (c) =>
      c.status === "approved" &&
      c.locale === "en" &&
      c.environment === input.environment &&
      !!c.approved_by?.trim() &&
      isCardCurrent(c, utcDay),
  );

  const cited = eligibleEnglish.find((c) => c.card_id === proposal.cited_card_id);
  if (!cited) {
    return {
      outcome: "abstain",
      reason: "unknown_faq_card",
      detected_language: "en",
      sup: fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Abstained to human review (unknown or unapproved FAQ card reference).",
    };
  }

  // Never auto-answer escalation / sensitive SUPs even if a card references them.
  if (cited.sup_id && !resolveSupRouting(cited.sup_id).allow_faq_auto_answer) {
    return {
      outcome: "abstain",
      reason: "escalation_sup_blocked",
      detected_language: "en",
      sup: resolveSupRouting(cited.sup_id),
      notice_text: cited.sup_id === "SUP-12" ? SAFETY_112_NOTICE_TEXT : HANDOVER_NOTICE_TEXT,
      summary: "Escalation topic cannot be auto-answered; routed to human review.",
    };
  }

  // Frozen I5: exactly ONE approved card for (intent, 'en', environment); conflict -> handover notice + case!
  const sameIntent = eligibleEnglish.filter((c) => c.intent === cited.intent);
  if (sameIntent.length !== 1) {
    return {
      outcome: "abstain",
      reason: "conflicting_faq_cards",
      detected_language: "en",
      sup: cited.sup_id ? resolveSupRouting(cited.sup_id) : fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: `Conflicting approved FAQ cards for ${cited.intent}; routed to human review.`,
    };
  }

  const cardText = cited.text.trim();
  if (!cardText || Array.from(cardText).length > 1000 || containsSensitiveIdentifier(cardText)) {
    return {
      outcome: "abstain",
      reason: "unsafe_card_content",
      detected_language: "en",
      sup: fallbackSup,
      notice_text: HANDOVER_NOTICE_TEXT,
      summary: "Abstained to human review (FAQ card failed safety content check).",
    };
  }

  // Accepted: return VERBATIM approved card text ONLY (model's worker_reply_localized is never sent).
  return {
    outcome: "answer_faq",
    card: cited,
    send_text: cardText,
    detected_language: "en",
    confidence: proposal.confidence,
  };
}
