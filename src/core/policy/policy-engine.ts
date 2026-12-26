// Single canonical deterministic policy engine for Worker Desk.
// Used by Stage 1 routing (src/core/routing/route.ts), Stage 2 Model Guard & eval
// (src/core/ai/model-provider.ts, src/core/ai/qwen-eval.ts), FAQ resolver
// (src/core/faq/faq-resolver.ts), triage store (src/desk/triage-store.ts),
// and protected transcript storage (src/desk/desk-store.ts).
// Zero duplicate policy engines or phrase lists; multilingual phrases live in ./topic-phrases.ts
// and sensitive-ID detection is delegated to the single shared GDPR module (desk/faq-gdpr-rules.cjs).
import { createRequire } from "node:module";
import { workerTextTopic } from "./topic-phrases.ts";

const require = createRequire(import.meta.url);
const sharedGdpr = require("../../../desk/faq-gdpr-rules.cjs") as {
  normalizeDigitsForPolicy: (raw: string) => string;
  containsSensitiveIdentifier: (raw: string) => boolean;
};

export const normalizeDigitsForPolicy = sharedGdpr.normalizeDigitsForPolicy;
export const containsSensitiveIdentifier = sharedGdpr.containsSensitiveIdentifier;

export const FIXED_SICK_CASE_SUMMARY = "Worker sick leave report (private, no medical details)";
export const ATTACHMENT_CASE_SUMMARY = "Worker sent an attachment (cannot be read automatically)";

export const SAFETY_112_NOTICE_TEXT =
  "Call 112 now if someone is hurt or in danger. I also sent your message to a colleague as urgent.";

export const NEW_CASE_NOTICE_TEXT =
  "Thank you. I can't answer this myself, so I passed your message to a colleague. They will reply to you here.";

export const SICK_CASE_NOTICE_TEXT =
  "Thank you for telling us. A colleague will contact you. Please don't send medical details here.";

export const ENGLISH_ONLY_NOTICE_TEXT =
  "Automated answers are currently in English only. A coordinator will help you in your language.";

export const SYNTHETIC_PAYROLL_ACK_TEXT =
  "Thank you for letting us know about your pay question. Please do not share documents, BSN, or bank details here. A payroll colleague will review it and reply to you here.";

export const SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT =
  "[SYNTHETIC] Welcome to Flextalent4U Worker Desk. This is an automated support assistant using approved information; reply 'human' anytime to speak with a coordinator.";

// D1 approved Appendix C welcome card text + short automation disclosure phrase (zero BSN keyword).
// Consumed by WO-4 when seeding FAQ-WELCOME.
export const FAQ_WELCOME_CARD_TEXT =
  "Hello! This is an automated helper using approved information. I can answer questions about pay day, payslips, holiday allowance, tax discount, saved-up pay, your first day, and housing check-in. Write your question in one sentence. To reach a colleague, write: help.";

export const ATTACHMENT_NOTICE_TEXT = {
  en: "We cannot read attachments or files here. Please do not send photos of IDs, payslips, or BSN numbers. A coordinator has been notified and will help you.",
  nl: "We kunnen hier geen bijlagen of bestanden lezen. Stuur geen foto's van je ID, loonstrook of BSN. Een coördinator heeft je bericht ontvangen en helpt je verder.",
} as const;

export const REDACTED_SENSITIVE_TRANSCRIPT_TEXT =
  "[REDACTED: sensitive identifier withheld per GDPR minimisation]";
export const REDACTED_HEALTH_TRANSCRIPT_TEXT =
  "[REDACTED: health details withheld per GDPR minimisation]";

export const FORBIDDEN_PII_REQUEST_PATTERN =
  /\b(bsn|iban|bank account|passport|id photo|medical diagnosis)\b/iu;

export const FORBIDDEN_INVENTED_POLICY_PATTERN =
  /(€\s*\d+|https?:\/\/|\+31\s*\d{2}|\b06[-\s]?\d{8}\b)/iu;

// Exact canonical sick-procedure questions allowed to answer FAQ-SICK-PROCEDURE.
// Punctuation (commas, em/en-dashes, hyphens, question marks) normalizes identically to single spaces.
// Any extra sentence, personal symptom, mixed phrasing, or unlisted wording NEVER matches this whitelist
// and defaults fail-closed to private SUP-08 (restricted_welfare).
export const CANONICAL_SICK_PROCEDURE_QUESTIONS: readonly string[] = [
  "how do i report sick",
  "how do i call in sick",
  "how to report sick",
  "how to call in sick",
  "what is the procedure to report sick",
  "what is the sick leave procedure",
  "who do i contact if i am sick",
  "who do i call if i am sick",
  "how do i report sick if i cannot come to work",
  "if i cannot come to work how do i report sick",
  "how do i report sick if i cant come to work",
  "if i cant come to work how do i report sick",
  "how do i report sick if i am ill",
  "if i am ill how do i report sick",
  "how do i call in sick if i cannot come to work",
  "if i cannot come to work how do i call in sick",
];

export function normalizePolicyText(text: string): string {
  return normalizeDigitsForPolicy(text)
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const POLITE_WORDS =
  /^(?:hi|hello|hey|good morning|good afternoon|good evening|please|thanks|thank you)\s+|\s+(?:please|thanks|thank you)$/u;

export function stripPoliteWords(normalized: string): string {
  let current = normalized.trim();
  for (;;) {
    const next = current.replace(POLITE_WORDS, "").trim();
    if (next === current) return current;
    current = next;
  }
}

const CANONICAL_SICK_SET = new Set(CANONICAL_SICK_PROCEDURE_QUESTIONS.map(normalizePolicyText));

export function matchesPolicyPhrases(normalized: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => {
    const clean = normalizePolicyText(phrase);
    return clean !== "" && ` ${normalized} `.includes(` ${clean} `);
  });
}

export function isUrgentSafety(rawText: string): boolean {
  return workerTextTopic(rawText) === "safety";
}

export function isExplicitHumanHandoff(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  if (!norm) return false;
  if (norm === "help") return true;
  return workerTextTopic(rawText) === "handoff";
}

export function isCanonicalSickProcedureQuestion(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  return norm !== "" && CANONICAL_SICK_SET.has(norm);
}

export function isSickLeaveConcern(rawText: string): boolean {
  return workerTextTopic(rawText) === "sick";
}

export type PersonalProblemTopic = "pay" | "housing" | "complaint";

export function detectPersonalProblemTopic(rawText: string): PersonalProblemTopic | null {
  const topic = workerTextTopic(rawText);
  if (topic === "pay" || topic === "housing" || topic === "complaint") {
    return topic;
  }
  return null;
}

const NON_LATIN_SCRIPT_PATTERN = /[\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Greek}]/u;
const NON_ENGLISH_DIACRITIC_PATTERN = /[ąćęłńóśźżăâîșțşţāčēģīķļņšūž]/iu;
const NON_ENGLISH_WORD_PATTERN =
  /\b(?:wanneer|loonstrook|vakantiegeld|ziekmelden|salaris|krijg|goedemorgen|alstublieft|alsjeblieft|ik heb|ik ben|waar kan ik|hoe laat|hoe werkt|hoe meld|gdzie|kiedy|pasek|wyplaty|urlop|pracy|dzien dobry|czesc|cand|salariul|unde|concediu|munca|buna ziua|salut|kad|alga|darba|sveiki|labdien)\b/iu;

export function isLikelyNonEnglishMessage(rawText: string): boolean {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) return false;
  if (NON_LATIN_SCRIPT_PATTERN.test(trimmed)) return true;
  if (NON_ENGLISH_DIACRITIC_PATTERN.test(trimmed)) return true;
  const norm = normalizePolicyText(trimmed);
  return norm !== "" && NON_ENGLISH_WORD_PATTERN.test(norm);
}

export interface CaseWorkerNoticeSelection {
  kind: "acknowledgment" | "safety";
  text: string;
}

/**
 * Single canonical worker notice selector for new cases (WO-3: always reply, no silence).
 * Precedence: SUP-12 safety ("Call 112...") > attachment > SUP-08 sick > SUP-02 payroll
 * > non-English (exact D1 notice) > default new-case notice (honest, zero invented SLA).
 */
export function selectCaseWorkerNotice(input: {
  supId: string;
  attachmentPresent?: boolean;
  localeHint?: string | null;
  contextLocale?: string | null;
  rawText?: string;
}): CaseWorkerNoticeSelection {
  if (input.supId === "SUP-12") {
    return { kind: "safety", text: SAFETY_112_NOTICE_TEXT };
  }
  const localeHint = typeof input.localeHint === "string" ? input.localeHint.trim().toLowerCase() : "";
  const contextLocale = typeof input.contextLocale === "string" ? input.contextLocale.trim().toLowerCase() : "";
  if (input.attachmentPresent && input.supId === "SUP-11") {
    return { kind: "acknowledgment", text: ATTACHMENT_NOTICE_TEXT[localeHint === "nl" ? "nl" : "en"] };
  }
  if (input.supId === "SUP-08") {
    return { kind: "acknowledgment", text: SICK_CASE_NOTICE_TEXT };
  }
  if (input.supId === "SUP-02") {
    return { kind: "acknowledgment", text: SYNTHETIC_PAYROLL_ACK_TEXT };
  }
  const nonEnglishLocale =
    (contextLocale !== "" && contextLocale !== "en") || (localeHint !== "" && localeHint !== "en");
  if (nonEnglishLocale || isLikelyNonEnglishMessage(input.rawText ?? "")) {
    return { kind: "acknowledgment", text: ENGLISH_ONLY_NOTICE_TEXT };
  }
  return { kind: "acknowledgment", text: NEW_CASE_NOTICE_TEXT };
}

export type PreRoutingDecision =
  | {
      outcome: "bypass_safety";
      decisionKind: "safety_route";
      sup_id: "SUP-12";
      queue: "safety";
      severity: "urgent";
      visibility: "queue";
      summary: string;
      text: string;
    }
  | {
      outcome: "bypass_human_handoff";
      decisionKind: "handoff_human";
      sup_id: "SUP-10";
      queue: "intake";
      severity: "routine";
      visibility: "queue";
      summary: string;
    }
  | {
      outcome: "bypass_attachment";
      decisionKind: "create_case";
      sup_id: "SUP-11";
      queue: "intake";
      severity: "routine";
      visibility: "queue";
      summary: string;
    }
  | {
      outcome: "bypass_sensitive_pii";
      decisionKind: "create_case";
      sup_id: "SUP-11";
      queue: "intake";
      severity: "routine";
      visibility: "queue";
      summary: string;
    };

/**
 * Single deterministic pre-FAQ / pre-LLM bypass gate shared by Stage 1 and Model Guard.
 * Order: safety (SUP-12) -> human handoff (SUP-10) -> attachment/non-text (SUP-11) -> sensitive PII (SUP-11).
 */
export function evaluatePreRoutingPolicy(input: {
  rawText: string;
  attachmentPresent?: boolean;
  messageType?: string;
}): PreRoutingDecision | null {
  if (isUrgentSafety(input.rawText)) {
    return {
      outcome: "bypass_safety",
      decisionKind: "safety_route",
      sup_id: "SUP-12",
      queue: "safety",
      severity: "urgent",
      visibility: "queue",
      summary: "Fictional urgent safety review",
      text: SAFETY_112_NOTICE_TEXT,
    };
  }
  if (isExplicitHumanHandoff(input.rawText)) {
    return {
      outcome: "bypass_human_handoff",
      decisionKind: "handoff_human",
      sup_id: "SUP-10",
      queue: "intake",
      severity: "routine",
      visibility: "queue",
      summary: "Fictional human handoff request",
    };
  }
  if (input.attachmentPresent || (input.messageType !== undefined && input.messageType !== "text")) {
    return {
      outcome: "bypass_attachment",
      decisionKind: "create_case",
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      visibility: "queue",
      summary: ATTACHMENT_CASE_SUMMARY,
    };
  }
  if (containsSensitiveIdentifier(input.rawText)) {
    return {
      outcome: "bypass_sensitive_pii",
      decisionKind: "create_case",
      sup_id: "SUP-11",
      queue: "intake",
      severity: "routine",
      visibility: "queue",
      summary: "Fictional intake review",
    };
  }
  return null;
}

/**
 * Single GDPR transcript redaction/withhold gate enforced before storing any worker message in desk_transcripts.
 * Never persists raw BSN, IBAN, passport numbers (including Unicode Nd digits) or personal health/symptom details.
 */
export function sanitizeTranscriptForStorage(rawBody: string): {
  body: string;
  redacted: boolean;
  reasons: string[];
} {
  const body = String(rawBody ?? "");
  if (containsSensitiveIdentifier(body)) {
    return {
      body: REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
      redacted: true,
      reasons: ["sensitive_identifier"],
    };
  }
  if (isSickLeaveConcern(body) && !isCanonicalSickProcedureQuestion(body)) {
    return {
      body: REDACTED_HEALTH_TRANSCRIPT_TEXT,
      redacted: true,
      reasons: ["health_details"],
    };
  }
  return { body, redacted: false, reasons: [] };
}
