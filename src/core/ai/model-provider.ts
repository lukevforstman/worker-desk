// Stage 2 Swappable ModelProvider & Deterministic English-Core / Multilingual-Edge Guardrails (ADR-002).
// Architecture rule (Owner Direction 2026-12-10):
//   - Canonical routing, SUP-01..13 categories, FAQ source of truth, and tool validation ALWAYS happen in English.
//   - The swappable ModelProvider detects the worker's language (EN/NL/PL/RO/BG/UK), understands messy/typo
//     input, maps it to a canonical English intent + tool proposal, and drafts the localized reply.
//   - Deterministic code keeps 100% control: safety, human handoff, PII (BSN/IBAN), human takeover, and
//     kill-switch OFF ALWAYS bypass the LLM. Model offline/error/hallucination fails closed to SUP-11 intake.
import { containsSensitiveIdentifier, type RoutingCard } from "../routing/route.ts";

export type SupportedWorkerLanguage = "en" | "nl" | "pl" | "ro" | "bg" | "uk";
export const SUPPORTED_WORKER_LANGUAGES: readonly SupportedWorkerLanguage[] = ["en", "nl", "pl", "ro", "bg", "uk"];

export type ModelProposedTool = "answer_faq" | "create_case" | "ask_clarification" | "handoff_human";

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
    }
  | {
      outcome: "fallback_intake";
      sup_id: "SUP-11";
      model_invoked: boolean;
      reason:
        | "model_offline"
        | "invalid_language"
        | "low_confidence"
        | "unknown_faq_card"
        | "conflicting_faq_cards"
        | "unsafe_reply_content"
        | "invalid_clarification"
        | "invalid_case_proposal";
    };

const SAFETY_PHRASES_MULTILINGUAL: readonly string[] = [
  "someone is hurt",
  "not safe here",
  "immediate danger",
  "fell off ladder",
  "iemand gewond",
  "onveilige situatie",
  "ongeluk op werk",
  "wypadek w pracy",
  "ktos spadl",
  "accident la munca",
  "cineva s-a ranit",
];

const HANDOFF_PHRASES_MULTILINGUAL: readonly string[] = [
  "human",
  "talk to a person",
  "speak to a coordinator",
  "ik wil een mens spreken",
  "chce rozmawiac z czlowiekiem",
  "vreau sa vorbesc cu o persoana",
];

const FORBIDDEN_PII_REQUEST_PATTERN = /\b(bsn|iban|bank account|passport|id photo|medical diagnosis)\b/iu;
// Blocks invented pay/CAO amounts, unverified URLs, or unverified phone numbers in model output (L2 no-invention rule).
const FORBIDDEN_INVENTED_POLICY_PATTERN = /(€\s*\d+|https?:\/\/|\+31\s*\d{2}|\b06[-\s]?\d{8}\b)/iu;

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function matchesAny(normalized: string, phrases: readonly string[]): boolean {
  return phrases.some((p) => {
    const clean = normalize(p);
    return clean !== "" && ` ${normalized} `.includes(` ${clean} `);
  });
}

export async function evaluateWithModelGuardrails(
  input: GuardedEvaluationInput,
  provider?: ModelProvider | null,
): Promise<GuardedDecision> {
  const norm = normalize(input.raw_worker_text);

  // 1. Hard Pre-LLM Deterministic Bypasses (NEVER invoke model)
  if (matchesAny(norm, SAFETY_PHRASES_MULTILINGUAL)) {
    return { outcome: "bypass_safety", sup_id: "SUP-12", model_invoked: false };
  }
  if (matchesAny(norm, HANDOFF_PHRASES_MULTILINGUAL)) {
    return { outcome: "bypass_human_handoff", sup_id: "SUP-10", model_invoked: false };
  }
  if (containsSensitiveIdentifier(input.raw_worker_text)) {
    return { outcome: "bypass_sensitive_pii", sup_id: "SUP-11", model_invoked: false };
  }
  if (input.automation !== "auto" || !input.kill_switch_enabled) {
    return { outcome: "bypass_automation_disabled", model_invoked: false };
  }

  // 2. Graceful Offline Degradation (ADR-002: desk keeps working if Qwen/LLM is offline)
  if (!provider) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: false, reason: "model_offline" };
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
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "model_offline" };
  }

  if (!proposal) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "model_offline" };
  }

  // 3. Strict Post-LLM Deterministic Validation (English-Core / Multilingual-Edge)
  if (!SUPPORTED_WORKER_LANGUAGES.includes(proposal.detected_language)) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_language" };
  }

  const replyText = proposal.worker_reply_localized?.trim() ?? "";
  if (
    !replyText ||
    Array.from(replyText).length > 1000 ||
    containsSensitiveIdentifier(replyText) ||
    FORBIDDEN_PII_REQUEST_PATTERN.test(replyText) ||
    FORBIDDEN_INVENTED_POLICY_PATTERN.test(replyText)
  ) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "unsafe_reply_content" };
  }

  if (proposal.proposed_tool === "answer_faq") {
    if (!Number.isFinite(proposal.confidence) || proposal.confidence < 0.75) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "low_confidence" };
    }
    const cited = input.approved_english_cards.find(
      (c) => c.card_id === proposal.cited_card_id && c.status === "approved" && c.locale === "en",
    );
    if (!cited) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "unknown_faq_card" };
    }
    // L2 EVAL-02: exactly ONE approved card per intent + language, else refuse automatic answer.
    const sameIntentApproved = input.approved_english_cards.filter(
      (c) => c.intent === cited.intent && c.status === "approved" && c.locale === "en",
    );
    if (sameIntentApproved.length !== 1) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "conflicting_faq_cards" };
    }
    return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal };
  }

  if (proposal.proposed_tool === "ask_clarification") {
    if (Array.from(replyText).length > 280) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_clarification" };
    }
    return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal };
  }

  if (proposal.proposed_tool === "create_case") {
    const validSup = typeof proposal.case_sup_id === "string" && /^SUP-(0[1-9]|1[0-3])$/.test(proposal.case_sup_id);
    const summary = proposal.case_english_summary?.trim() ?? "";
    if (!validSup || !summary || containsSensitiveIdentifier(summary)) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_case_proposal" };
    }
    return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal };
  }

  return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal };
}
