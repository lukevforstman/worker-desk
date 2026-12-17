// Stage 2 Swappable ModelProvider & Deterministic English-Core / Multilingual-Edge Guardrails (ADR-002).
// Consolidated onto the single shared policy engine (src/core/policy/policy-engine.ts)
// and single shared FAQ resolver (src/core/faq/faq-resolver.ts).
// Zero duplicate bypass lists, zero skipped date checks, zero rogue sick-card bypasses.
import {
  isSickScopedCard,
  resolveApprovedFaqByCardId,
} from "../faq/faq-resolver.ts";
import {
  containsSensitiveIdentifier,
  evaluatePreRoutingPolicy,
  FIXED_SICK_CASE_SUMMARY,
  isCanonicalSickProcedureQuestion,
  isSickLeaveConcern,
} from "../policy/policy-engine.ts";
import type { RoutingCard } from "../routing/route.ts";

export type SupportedWorkerLanguage = "en" | "nl" | "pl" | "ro" | "bg" | "uk";
export const SUPPORTED_WORKER_LANGUAGES: readonly SupportedWorkerLanguage[] = ["en", "nl", "pl", "ro", "bg", "uk"];

// The only tools a model may propose (contracts/states.md section 6). handoff_human and safety_route are fixed rules.
export type ModelProposedTool = "answer_faq" | "ask_follow_up" | "create_case";
export const MODEL_PROPOSED_TOOLS: readonly ModelProposedTool[] = ["answer_faq", "ask_follow_up", "create_case"];

export interface ModelProposalInput {
  raw_worker_text: string;
  approved_english_cards: ReadonlyArray<{
    card_id: string;
    version: number;
    intent: string;
    canonical_english_text: string;
  }>;
  supported_languages: readonly SupportedWorkerLanguage[];
}

export interface ModelProposal {
  detected_language: SupportedWorkerLanguage;
  canonical_english_intent: string;
  proposed_tool: ModelProposedTool;
  confidence: number;
  cited_card_id?: string | null;
  case_sup_id?: string | null;
  case_english_summary?: string | null;
  worker_reply_localized: string;
}

export interface ModelProvider {
  readonly name: string;
  propose(input: ModelProposalInput): Promise<ModelProposal | null>;
}

export interface GuardedEvaluationInput {
  raw_worker_text: string;
  automation: "auto" | "human";
  kill_switch_enabled: boolean;
  approved_english_cards: readonly RoutingCard[];
  attachment_present?: boolean;
  message_type?: string;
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
      outcome: "bypass_automation_disabled";
      model_invoked: false;
    }
  | {
      outcome: "accepted_proposal";
      model_invoked: true;
      provider: string;
      proposal: ModelProposal;
      // The worker-facing text code allows: the approved card text for answer_faq (owner decision 2026-12-15),
      // the checked question for ask_follow_up, and null for create_case (the contract has no case text).
      send_text: string | null;
    }
  | {
      outcome: "fallback_intake";
      sup_id: "SUP-11" | "SUP-08";
      model_invoked: boolean;
      reason:
        | "model_offline"
        | "invalid_language"
        | "low_confidence"
        | "unknown_faq_card"
        | "conflicting_faq_cards"
        | "expired_faq_card"
        | "sick_procedure_required"
        | "unsafe_reply_content"
        | "invalid_clarification"
        | "invalid_case_proposal"
        | "invalid_tool"
        | "decision_topic";
    };

const FORBIDDEN_PII_REQUEST_PATTERN = /\b(bsn|iban|bank account|passport|id photo|medical diagnosis)\b/iu;
// A model never handles decisions about pay, shifts, contracts or worker scores (ADR-002): a follow-up on such a
// topic becomes a case for a person. Matched on the model's English intent (underscores read as spaces).
const DECISION_INTENT_PATTERN =
  /\b(pay ?rate|hourly ?rate|wage|salary|raise|bonus|shift|roster|schedule|contract|termination|dismissal|extension|score|rating|performance)s?\b/iu;
// Blocks invented pay/CAO amounts, unverified URLs, or unverified phone numbers in model output (L2 no-invention rule).
const FORBIDDEN_INVENTED_POLICY_PATTERN = /(€\s*\d+|https?:\/\/|\+31\s*\d{2}|\b06[-\s]?\d{8}\b)/iu;

export async function evaluateWithModelGuardrails(
  input: GuardedEvaluationInput,
  provider?: ModelProvider | null,
): Promise<GuardedDecision> {
  const evaluationNow = input.now ?? new Date();

  // 1. Single Shared Pre-LLM Deterministic Bypass Gate (NEVER invoke model)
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

  const canonicalSickQuestion = isCanonicalSickProcedureQuestion(input.raw_worker_text);
  const sickConcern = isSickLeaveConcern(input.raw_worker_text);

  // 2. Graceful Offline Degradation (ADR-002: desk keeps working if Qwen/LLM is offline)
  if (!provider) {
    return {
      outcome: "fallback_intake",
      sup_id: sickConcern || canonicalSickQuestion ? "SUP-08" : "SUP-11",
      model_invoked: false,
      reason: "model_offline",
    };
  }

  let proposal: ModelProposal | null;
  try {
    proposal = await provider.propose({
      raw_worker_text: input.raw_worker_text,
      approved_english_cards: input.approved_english_cards
        .filter((c) => c.status === "approved" && c.locale === "en")
        .map((c) => ({
          card_id: c.card_id,
          version: c.version,
          intent: c.intent,
          canonical_english_text: c.text,
        })),
      supported_languages: SUPPORTED_WORKER_LANGUAGES,
    });
  } catch {
    return {
      outcome: "fallback_intake",
      sup_id: sickConcern || canonicalSickQuestion ? "SUP-08" : "SUP-11",
      model_invoked: true,
      reason: "model_offline",
    };
  }

  if (!proposal) {
    return {
      outcome: "fallback_intake",
      sup_id: sickConcern || canonicalSickQuestion ? "SUP-08" : "SUP-11",
      model_invoked: true,
      reason: "model_offline",
    };
  }

  // 3. Strict Post-LLM Deterministic Validation (English-Core / Multilingual-Edge)
  if (!SUPPORTED_WORKER_LANGUAGES.includes(proposal.detected_language)) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_language" };
  }

  const replyText = proposal.worker_reply_localized?.trim() ?? "";
  if (
    Array.from(replyText).length > 1000 ||
    containsSensitiveIdentifier(replyText) ||
    FORBIDDEN_PII_REQUEST_PATTERN.test(replyText) ||
    FORBIDDEN_INVENTED_POLICY_PATTERN.test(replyText)
  ) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "unsafe_reply_content" };
  }

  if (!MODEL_PROPOSED_TOOLS.includes(proposal.proposed_tool)) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_tool" };
  }

  if (proposal.proposed_tool === "answer_faq") {
    if (!Number.isFinite(proposal.confidence) || proposal.confidence < 0.75) {
      return {
        outcome: "fallback_intake",
        sup_id: sickConcern || canonicalSickQuestion ? "SUP-08" : "SUP-11",
        model_invoked: true,
        reason: "low_confidence",
      };
    }

    // Personal/mixed/non-canonical sick messages NEVER answer an FAQ card.
    if (sickConcern && !canonicalSickQuestion) {
      return {
        outcome: "fallback_intake",
        sup_id: "SUP-08",
        model_invoked: true,
        reason: "sick_procedure_required",
      };
    }

    const citedId = typeof proposal.cited_card_id === "string" ? proposal.cited_card_id.trim() : "";
    if (!citedId) {
      return {
        outcome: "fallback_intake",
        sup_id: canonicalSickQuestion ? "SUP-08" : "SUP-11",
        model_invoked: true,
        reason: "unknown_faq_card",
      };
    }

    const citedCandidate = input.approved_english_cards.find(
      (c) => c.card_id === citedId && c.status === "approved" && c.locale === "en",
    );
    const isSickTarget = Boolean(citedCandidate && isSickScopedCard(citedCandidate)) || canonicalSickQuestion;

    // Single shared FAQ resolver: enforces sick-card isolation, conflict check, AND active date bounds against evaluationNow.
    const resolved = resolveApprovedFaqByCardId(input.approved_english_cards, {
      card_id: citedId,
      locale: "en",
      now: evaluationNow,
      environment: input.environment,
      allowSickProcedure: canonicalSickQuestion,
    });

    if (resolved.outcome !== "served") {
      const supId = isSickTarget ? "SUP-08" : "SUP-11";
      if (resolved.outcome === "conflict") {
        return { outcome: "fallback_intake", sup_id: supId, model_invoked: true, reason: "conflicting_faq_cards" };
      }
      if (resolved.outcome === "ineligible") {
        if (resolved.reason === "expired_or_inactive") {
          return { outcome: "fallback_intake", sup_id: supId, model_invoked: true, reason: "expired_faq_card" };
        }
        if (resolved.reason === "sick_card_requires_canonical_gate") {
          return { outcome: "fallback_intake", sup_id: "SUP-08", model_invoked: true, reason: "sick_procedure_required" };
        }
      }
      return { outcome: "fallback_intake", sup_id: supId, model_invoked: true, reason: "unknown_faq_card" };
    }

    return {
      outcome: "accepted_proposal",
      model_invoked: true,
      provider: provider.name,
      proposal,
      send_text: resolved.card.text,
    };
  }

  if (proposal.proposed_tool === "ask_follow_up") {
    if (sickConcern && !canonicalSickQuestion) {
      return { outcome: "fallback_intake", sup_id: "SUP-08", model_invoked: true, reason: "sick_procedure_required" };
    }
    if (DECISION_INTENT_PATTERN.test(String(proposal.canonical_english_intent ?? "").replace(/_/g, " "))) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "decision_topic" };
    }
    if (!replyText || Array.from(replyText).length > 280) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_clarification" };
    }
    return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal, send_text: replyText };
  }

  if (proposal.proposed_tool === "create_case") {
    const validSup = typeof proposal.case_sup_id === "string" && /^SUP-(0[1-9]|1[0-3])$/.test(proposal.case_sup_id);
    const summary = proposal.case_english_summary?.trim() ?? "";
    if (!validSup || !summary || Array.from(summary).length > 280 || containsSensitiveIdentifier(summary)) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_case_proposal" };
    }
    // Enforce server-fixed zero-diagnosis summary & SUP-08 on personal sick-leave cases.
    if (sickConcern && !canonicalSickQuestion) {
      return {
        outcome: "accepted_proposal",
        model_invoked: true,
        provider: provider.name,
        proposal: {
          ...proposal,
          case_sup_id: "SUP-08",
          case_english_summary: FIXED_SICK_CASE_SUMMARY,
        },
        send_text: null,
      };
    }
    return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal, send_text: null };
  }

  return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_tool" };
}
