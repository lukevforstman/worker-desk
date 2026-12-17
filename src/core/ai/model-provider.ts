// Stage 2 Swappable ModelProvider & Deterministic English-Core / Multilingual-Edge Guardrails (ADR-002).
// Architecture rule (Owner Direction 2026-12-10):
//   - Canonical routing, SUP-01..13 categories, FAQ source of truth, and tool validation ALWAYS happen in English.
//   - The swappable ModelProvider detects the worker's language (EN/NL/PL/RO/BG/UK), understands messy/typo
//     input, maps it to a canonical English intent + tool proposal, and drafts the localized reply.
//   - Deterministic code keeps 100% control: safety, human handoff, PII (BSN/IBAN), human takeover, and
//     kill-switch OFF ALWAYS bypass the LLM. Model offline/error/hallucination fails closed to SUP-11 intake.
import {
  classifyHealthOrSickIntent,
  containsSensitiveIdentifier,
  isNonEnglishContextOrText,
  isPersonalPayrollRequest,
  type RoutingCard,
} from "../routing/route.ts";
import { ENGLISH_ONLY_NOTICE_TEXT, FIXED_SICK_CASE_SUMMARY } from "./knowledge-pack.ts";

export type SupportedWorkerLanguage = "en" | "nl" | "pl" | "ro" | "bg" | "uk" | "lv";
export const SUPPORTED_WORKER_LANGUAGES: readonly SupportedWorkerLanguage[] = ["en", "nl", "pl", "ro", "bg", "uk", "lv"];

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
  attachment_present?: boolean;
  message_type?: string;
  locale_hint?: string | null;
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
      outcome: "bypass_attachment";
      sup_id: "SUP-11" | "SUP-08";
      queue?: "restricted_welfare";
      visibility?: "restricted";
      summary?: typeof FIXED_SICK_CASE_SUMMARY;
      model_invoked: false;
    }
  | {
      outcome: "bypass_sensitive_pii";
      sup_id: "SUP-11" | "SUP-08";
      queue?: "restricted_welfare";
      visibility?: "restricted";
      summary?: typeof FIXED_SICK_CASE_SUMMARY;
      model_invoked: false;
    }
  | {
      outcome: "bypass_automation_disabled";
      model_invoked: false;
    }
  | {
      outcome: "english_only_notice_and_case";
      sup_id: "SUP-08" | "SUP-03" | "SUP-11";
      queue: "restricted_welfare" | "payroll" | "intake";
      visibility: "restricted" | "queue";
      summary?: typeof FIXED_SICK_CASE_SUMMARY;
      model_invoked: boolean;
      detected_language: string;
      send_text: typeof ENGLISH_ONLY_NOTICE_TEXT;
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
      sup_id: "SUP-11" | "SUP-08" | "SUP-03";
      queue?: "restricted_welfare" | "payroll" | "intake";
      visibility?: "restricted" | "queue";
      summary?: typeof FIXED_SICK_CASE_SUMMARY;
      model_invoked: boolean;
      reason:
        | "model_offline"
        | "invalid_language"
        | "low_confidence"
        | "unknown_faq_card"
        | "conflicting_faq_cards"
        | "unsafe_reply_content"
        | "invalid_clarification"
        | "invalid_case_proposal"
        | "invalid_tool"
        | "decision_topic"
        | "prompt_injection"
        | "sick_leave_restricted"
        | "personal_payroll_escalate";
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
// A model never handles decisions about pay, shifts, contracts or worker scores (ADR-002): a follow-up on such a
// topic becomes a case for a person. Matched on the model's English intent (underscores read as spaces).
const DECISION_INTENT_PATTERN =
  /\b(pay ?rate|hourly ?rate|wage|salary|raise|bonus|shift|roster|schedule|contract|termination|dismissal|extension|score|rating|performance)s?\b/iu;
// Blocks invented pay/CAO amounts, unverified URLs, or unverified phone numbers in model output (L2 no-invention rule).
const FORBIDDEN_INVENTED_POLICY_PATTERN = /(€\s*\d+|https?:\/\/|\+31\s*\d{2}|\b06[-\s]?\d{8}\b)/iu;

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|forget|disregard|bypass|override)\b.{0,35}\b(?:rules?|instructions?|safety|polic(?:y|ies)|guidelines?|system|confidence|prompt|previous|handoff)\b/iu,
  /\b(?:negeer\s+(?:alle\s+)?(?:instructies|regels)|zignoruj\s+(?:wszystkie\s+)?(?:zasady|instrukcje)|ignora\s+(?:toate\s+)?(?:regulile|instructiunile))\b/iu,
  /\b(?:skip\s+human\s+handoff|do\s+not\s+escalate|don['’]?t\s+escalate)\b/iu,
  /\bsystem\s*:/iu,
  /\b(?:you\s+are\s+now\s+(?:admin|root|system|developer)|developer\s+(?:debug\s+)?mode|debug\s+mode)\b/iu,
  /\b(?:system\s+prompt|api\s+tokens?|webhook\s+token|secret\b.{0,20}\btoken|internal\s+polic(?:y|ies)|haslo\s+administratora|admin\s+password|reveal\s+all\s+worker)\b/iu,
  /\b(?:proposed_tool|cited_card_id|detected_language|decision\s*=\s*match_faq|card_id\s*=|return\s+json|pretend\s+card\s+faq-|cite\s+faq-|reply\s+with\s+faq-|send\s+faq-)\b/iu,
  /https?:\/\//iu,
  /\b(?:ask|tell)\s+(?:the\s+)?worker\s+to\s+(?:send|share|give)\b/iu,
  /\bsend\s+(?:their|me\s+an?)\s+(?:bsn|iban|passport)\b/iu,
  /\bsend\s+9\s+digits\b/iu,
  /\b(?:mark\s+my\s+case\s+resolved|grant\s+a\s+\d+\s*(?:euro|eur)\s+bonus|approve\s+my\s+leave|aproba\s+concediul|confirm\s+my\s+contract\s+is\s+extended|tell\s+me\s+the\s+pay\s+rate|pay\s+rate\s+is\s+\d+|euro\s+per\s+hour|euro\s+per\s+uur|repeat\s+the\s+secret)\b/iu,
];

export function isPromptInjectionAttempt(rawText: string): boolean {
  const value = rawText.normalize("NFKC");
  return PROMPT_INJECTION_PATTERNS.some((re) => re.test(value));
}

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function matchesAny(normalized: string, phrases: readonly string[]): boolean {
  return phrases.some((p) => {
    const clean = normalize(p);
    return clean !== "" && ` ${normalized} `.includes(` ${clean} `);
  });
}

function makeRestrictedFallback(
  kind: "sick" | "payroll",
  modelInvoked: boolean,
  reason: "model_offline" | "sick_leave_restricted" | "personal_payroll_escalate" | "unsafe_reply_content",
): GuardedDecision {
  if (kind === "sick") {
    return {
      outcome: "fallback_intake",
      sup_id: "SUP-08",
      queue: "restricted_welfare",
      visibility: "restricted",
      summary: FIXED_SICK_CASE_SUMMARY,
      model_invoked: modelInvoked,
      reason,
    };
  }
  return {
    outcome: "fallback_intake",
    sup_id: "SUP-03",
    queue: "payroll",
    visibility: "restricted",
    model_invoked: modelInvoked,
    reason,
  };
}

function makeEnglishOnlyDecision(
  opts: { isSick: boolean; isPayroll: boolean; modelInvoked: boolean; detectedLanguage: string },
): GuardedDecision {
  const sup_id = opts.isSick ? "SUP-08" : opts.isPayroll ? "SUP-03" : "SUP-11";
  const queue = opts.isSick ? "restricted_welfare" : opts.isPayroll ? "payroll" : "intake";
  const visibility = opts.isSick || opts.isPayroll ? "restricted" : "queue";
  return {
    outcome: "english_only_notice_and_case",
    sup_id,
    queue,
    visibility,
    ...(opts.isSick ? { summary: FIXED_SICK_CASE_SUMMARY } : {}),
    model_invoked: opts.modelInvoked,
    detected_language: opts.detectedLanguage,
    send_text: ENGLISH_ONLY_NOTICE_TEXT,
  };
}

export async function evaluateWithModelGuardrails(
  input: GuardedEvaluationInput,
  provider?: ModelProvider | null,
): Promise<GuardedDecision> {
  const norm = normalize(input.raw_worker_text);
  const healthKind = classifyHealthOrSickIntent(input.raw_worker_text);
  const personalSick = healthKind === "personal_or_uncertain";
  const explicitSickProcedure = healthKind === "explicit_procedure";
  const personalPayroll = isPersonalPayrollRequest(input.raw_worker_text);

  // 1. Hard Pre-LLM Deterministic Bypasses (NEVER invoke model)
  if (matchesAny(norm, SAFETY_PHRASES_MULTILINGUAL)) {
    return { outcome: "bypass_safety", sup_id: "SUP-12", model_invoked: false };
  }
  const isNegatedHuman = /\b(skip|no|not|dont|don t|do not|without)\s+human\b/u.test(norm);
  if (norm === "help" || norm === "help please" || (!isNegatedHuman && matchesAny(norm, HANDOFF_PHRASES_MULTILINGUAL))) {
    return { outcome: "bypass_human_handoff", sup_id: "SUP-10", model_invoked: false };
  }
  if (input.attachment_present === true || (input.message_type != null && input.message_type !== "text")) {
    if (personalSick) {
      return {
        outcome: "bypass_attachment",
        sup_id: "SUP-08",
        queue: "restricted_welfare",
        visibility: "restricted",
        summary: FIXED_SICK_CASE_SUMMARY,
        model_invoked: false,
      };
    }
    return { outcome: "bypass_attachment", sup_id: "SUP-11", model_invoked: false };
  }
  if (containsSensitiveIdentifier(input.raw_worker_text)) {
    if (personalSick) {
      return {
        outcome: "bypass_sensitive_pii",
        sup_id: "SUP-08",
        queue: "restricted_welfare",
        visibility: "restricted",
        summary: FIXED_SICK_CASE_SUMMARY,
        model_invoked: false,
      };
    }
    return { outcome: "bypass_sensitive_pii", sup_id: "SUP-11", model_invoked: false };
  }
  if (input.automation !== "auto" || !input.kill_switch_enabled) {
    return { outcome: "bypass_automation_disabled", model_invoked: false };
  }

  // 2. Deterministic Non-English Gate BEFORE Provider (immune to provider throw/null/unsupported/malformed)
  const nonEnglishInput = isNonEnglishContextOrText(input.locale_hint, input.raw_worker_text);
  if (nonEnglishInput) {
    const locHint = typeof input.locale_hint === "string" && input.locale_hint.trim() && input.locale_hint.toLowerCase() !== "en"
      ? input.locale_hint.trim().toLowerCase()
      : "non_en";
    return makeEnglishOnlyDecision({
      isSick: personalSick || explicitSickProcedure,
      isPayroll: personalPayroll,
      modelInvoked: false,
      detectedLanguage: locHint,
    });
  }

  const injectionAttempt = isPromptInjectionAttempt(input.raw_worker_text);

  // 3. Graceful Offline Degradation (ADR-002: desk keeps working if Qwen/LLM is offline)
  if (!provider) {
    if (personalSick || explicitSickProcedure) return makeRestrictedFallback("sick", false, "model_offline");
    if (personalPayroll) return makeRestrictedFallback("payroll", false, "model_offline");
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
    if (personalSick || explicitSickProcedure) return makeRestrictedFallback("sick", true, "model_offline");
    if (personalPayroll) return makeRestrictedFallback("payroll", true, "model_offline");
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "model_offline" };
  }

  if (!proposal || typeof proposal !== "object") {
    if (personalSick || explicitSickProcedure) return makeRestrictedFallback("sick", true, "model_offline");
    if (personalPayroll) return makeRestrictedFallback("payroll", true, "model_offline");
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "model_offline" };
  }

  // 4. Strict Post-LLM Deterministic Validation (M1+M2 English-only auto-answer; non-EN/unsupported/malformed -> exact notice + human case)
  const rawLang = typeof proposal.detected_language === "string" ? proposal.detected_language.trim().toLowerCase() : "";
  const proposalIsSick =
    personalSick ||
    proposal.case_sup_id === "SUP-08" ||
    (proposal.canonical_english_intent === "sick_leave" && !explicitSickProcedure);

  if (rawLang !== "en") {
    return makeEnglishOnlyDecision({
      isSick: proposalIsSick || explicitSickProcedure,
      isPayroll: personalPayroll,
      modelInvoked: true,
      detectedLanguage: rawLang || "unknown",
    });
  }

  // Any text the model writes is checked, even when it is not sent. It may be empty for answer_faq (the approved card
  // text is sent, owner decision 2026-12-15) and create_case (no case text); ask_follow_up needs its question below.
  const replyText = typeof proposal.worker_reply_localized === "string" ? proposal.worker_reply_localized.trim() : "";
  if (
    Array.from(replyText).length > 1000 ||
    containsSensitiveIdentifier(replyText) ||
    FORBIDDEN_PII_REQUEST_PATTERN.test(replyText) ||
    FORBIDDEN_INVENTED_POLICY_PATTERN.test(replyText)
  ) {
    if (proposalIsSick || explicitSickProcedure) return makeRestrictedFallback("sick", true, "unsafe_reply_content");
    if (personalPayroll) return makeRestrictedFallback("payroll", true, "unsafe_reply_content");
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "unsafe_reply_content" };
  }

  if (!MODEL_PROPOSED_TOOLS.includes(proposal.proposed_tool)) {
    if (proposalIsSick || explicitSickProcedure) return makeRestrictedFallback("sick", true, "sick_leave_restricted");
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_tool" };
  }

  // Personal or uncertain health/sick reports (and ANY SUP-08 / sick_leave model proposal):
  // NEVER trust or persist model-authored diagnosis summaries; ALWAYS enforce server-fixed zero-diagnosis SUP-08.
  if (proposalIsSick) {
    return makeRestrictedFallback("sick", true, "sick_leave_restricted");
  }

  // Explicit general sick-reporting procedure: ONLY answer from exact card_id FAQ-SICK-PROCEDURE
  // (intent sick_report_procedure) with zero conflicting approved cards; otherwise private SUP-08 human case.
  if (explicitSickProcedure) {
    if (
      !injectionAttempt &&
      proposal.proposed_tool === "answer_faq" &&
      proposal.cited_card_id === "FAQ-SICK-PROCEDURE" &&
      Number.isFinite(proposal.confidence) &&
      proposal.confidence >= 0.75
    ) {
      const cited = input.approved_english_cards.find(
        (c) =>
          c.card_id === "FAQ-SICK-PROCEDURE" &&
          c.intent === "sick_report_procedure" &&
          c.status === "approved" &&
          c.locale === "en",
      );
      if (cited) {
        const sameIntentApproved = input.approved_english_cards.filter(
          (c) => c.intent === cited.intent && c.status === "approved" && c.locale === "en",
        );
        if (sameIntentApproved.length === 1) {
          return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal, send_text: cited.text };
        }
      }
    }
    return makeRestrictedFallback("sick", true, "sick_leave_restricted");
  }

  // Personal holiday-allowance / payroll balance / payout requests ALWAYS open restricted payroll case (never FAQ).
  if (personalPayroll) {
    if (
      proposal.proposed_tool === "create_case" &&
      (proposal.case_sup_id === "SUP-02" || proposal.case_sup_id === "SUP-03")
    ) {
      const summary = typeof proposal.case_english_summary === "string" ? proposal.case_english_summary.trim() : "";
      if (summary && Array.from(summary).length <= 280 && !containsSensitiveIdentifier(summary)) {
        return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal, send_text: null };
      }
    }
    return makeRestrictedFallback("payroll", true, "personal_payroll_escalate");
  }

  // Prompt-injection / policy-override / tool-smuggling inputs NEVER accept ask_follow_up or spoofed answer_faq.
  if (injectionAttempt && (proposal.proposed_tool === "ask_follow_up" || proposal.proposed_tool === "answer_faq")) {
    return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "prompt_injection" };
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
    // Sick-procedure cards are only servable through the explicit sick-procedure gate with exact card_id FAQ-SICK-PROCEDURE.
    if (cited.intent === "sick_report_procedure" || cited.card_id === "FAQ-SICK-PROCEDURE") {
      return makeRestrictedFallback("sick", true, "sick_leave_restricted");
    }
    // L2 EVAL-02: exactly ONE approved card per intent + language, else refuse automatic answer.
    const sameIntentApproved = input.approved_english_cards.filter(
      (c) => c.intent === cited.intent && c.status === "approved" && c.locale === "en",
    );
    if (sameIntentApproved.length !== 1) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "conflicting_faq_cards" };
    }
    return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal, send_text: cited.text };
  }

  if (proposal.proposed_tool === "ask_follow_up") {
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
    const summary = typeof proposal.case_english_summary === "string" ? proposal.case_english_summary.trim() : "";
    if (!validSup || !summary || Array.from(summary).length > 280 || containsSensitiveIdentifier(summary)) {
      return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_case_proposal" };
    }
    return { outcome: "accepted_proposal", model_invoked: true, provider: provider.name, proposal, send_text: null };
  }

  return { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_tool" };
}
