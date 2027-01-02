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
  "We received your message. This automated helper cannot answer this question, so it has been sent to a colleague. A colleague will review it and reply to you here.";

export const CORRECTION_HANDOFF_NOTICE_TEXT =
  "Understood — that answer did not match your question. I have sent your message to a colleague, who will review it and reply to you here.";

export const HUMAN_HANDOFF_NOTICE_TEXT =
  "We received your request to speak with a colleague. Your message has been sent to our team, and a colleague will reply to you here.";

export const SICK_CASE_NOTICE_TEXT =
  "Thank you for telling us. A colleague will contact you. Please don't send medical details here.";

export const ENGLISH_ONLY_NOTICE_TEXT =
  "Automated answers are currently in English only. A coordinator will help you in your language.";

export const SYNTHETIC_PAYROLL_ACK_TEXT =
  "We received your pay question and sent it to our payroll team. A payroll colleague will review it and reply to you here. Please do not share documents, BSN, or bank details here.";

export const SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT =
  "Welcome to Flextalent4U Worker Desk. This is an automated support assistant using approved information; reply 'human' anytime to speak with a coordinator.";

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

export const FORBIDDEN_FAKE_EMPATHY_PATTERN =
  /\b(i['’]?m\s+sorry|sorry\s+to\s+hear|i\s+apologize|i\s+apologise|i\s+understand\s+how\s+you\s+feel|i\s+feel\s+(?:bad|sorry|for\s+you)|i\s+personally|as\s+a\s+human|i\s+am\s+a\s+real\s+person|my\s+heart|i\s+really\s+care)\b/iu;

export const FORBIDDEN_INVENTED_SLA_PATTERN =
  /\b(\d+\s*(?:min|minute|minutes|hour|hours|hr|hrs|day|days)|same\s+day|within\s+an?\s+hour|by\s+tomorrow|guaranteed\s+reply)\b/iu;

export const FORBIDDEN_POLICY_PROMISE_PATTERN =
  /\b(you\s+are\s+entitled\s+to|we\s+will\s+pay\s+you|your\s+contract\s+(?:guarantees|allows|requires)|guaranteed\s+(?:pay|sick\s+pay|housing|refund)|100%\s+paid|70%\s+of\s+your\s+wage)\b/iu;

// Rejects any prompt asking a worker to send/share/upload sensitive data (warnings saying "do not share" remain allowed).
export const FORBIDDEN_SENSITIVE_DATA_REQUEST_PATTERN =
  /(?<!\b(?:do\s+not|don't|don’t|never|avoid)\s+)(?:\b(?:send|share|provide|upload|give(?:\s+us)?|reply\s+with|enter)\b.{0,24}\b(?:bsn|iban|bank\s+(?:details|account)|passport|id\s+(?:photo|card|copy)|payslip|medical\s+(?:details|diagnosis)|diagnosis|date\s+of\s+birth)\b)/iu;

export const WORKER_TEMPLATE_MAX_CHARS = 280;

export const APPROVED_WORKER_TEMPLATES = {
  safety_112: SAFETY_112_NOTICE_TEXT,
  sick_private: SICK_CASE_NOTICE_TEXT,
  human_handoff: HUMAN_HANDOFF_NOTICE_TEXT,
  payroll_ack: SYNTHETIC_PAYROLL_ACK_TEXT,
  new_case: NEW_CASE_NOTICE_TEXT,
  correction_handoff: CORRECTION_HANDOFF_NOTICE_TEXT,
  english_only: ENGLISH_ONLY_NOTICE_TEXT,
  attachment_en: ATTACHMENT_NOTICE_TEXT.en,
  attachment_nl: ATTACHMENT_NOTICE_TEXT.nl,
  first_contact_disclosure: SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
  welcome_card: FAQ_WELCOME_CARD_TEXT,
} as const;

export interface ApprovedExpectedTimeSpec {
  readonly approved: true;
  readonly text: string;
}

/**
 * Validates any worker-facing template text against conversation-quality and no-policy-drift guards:
 * short plain English, no literal [SYNTHETIC], no fake human/empathy claims, no invented policy/money/contact/SLA,
 * and no sensitive data collection requests.
 */
export function findWorkerTemplateDriftIssues(
  rawText: string,
  options: { allowApprovedExpectedTime?: boolean; maxChars?: number } = {},
): string[] {
  const text = String(rawText ?? "").trim();
  const issues: string[] = [];
  if (!text) {
    issues.push("empty_template");
    return issues;
  }
  const maxChars = options.maxChars ?? WORKER_TEMPLATE_MAX_CHARS;
  if (Array.from(text).length > maxChars) {
    issues.push(`exceeds_${maxChars}_chars`);
  }
  if (/\[SYNTHETIC\]/i.test(text)) {
    issues.push("contains_synthetic_prefix");
  }
  if (FORBIDDEN_FAKE_EMPATHY_PATTERN.test(text)) {
    issues.push("fake_empathy_or_human_claim");
  }
  if (FORBIDDEN_INVENTED_POLICY_PATTERN.test(text)) {
    issues.push("invented_policy_money_url_or_phone");
  }
  if (FORBIDDEN_POLICY_PROMISE_PATTERN.test(text)) {
    issues.push("invented_policy_promise");
  }
  if (!options.allowApprovedExpectedTime && FORBIDDEN_INVENTED_SLA_PATTERN.test(text)) {
    issues.push("unapproved_sla_promise");
  }
  if (FORBIDDEN_SENSITIVE_DATA_REQUEST_PATTERN.test(text)) {
    issues.push("sensitive_data_request");
  }
  return issues;
}

/**
 * Formats an approved worker notice template and appends an expected response time ONLY when an
 * explicitly approved time spec is supplied (omitted by default — never invents an SLA).
 */
export function formatApprovedWorkerNotice(
  baseTemplate: string,
  options: { approvedExpectedTime?: ApprovedExpectedTimeSpec | null } = {},
): string {
  const base = baseTemplate.trim();
  const baseIssues = findWorkerTemplateDriftIssues(base);
  if (baseIssues.length > 0) {
    throw new Error(`unapproved_worker_template:${baseIssues[0]}`);
  }
  const expected = options.approvedExpectedTime;
  if (!expected) {
    return base;
  }
  const expectedText = expected.text.trim();
  if (!expectedText) {
    return base;
  }
  const expectedIssues = findWorkerTemplateDriftIssues(expectedText, { allowApprovedExpectedTime: true });
  if (expectedIssues.length > 0) {
    throw new Error(`unapproved_expected_time:${expectedIssues[0]}`);
  }
  const combined = `${base} ${expectedText}`;
  if (Array.from(combined).length > WORKER_TEMPLATE_MAX_CHARS + 80) {
    throw new Error("unapproved_expected_time:too_long");
  }
  return combined;
}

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

const FIRST_DAY_CHECKLIST_CONTEXT_RE =
  /\b(?:first\s+(?:working\s+)?day|1st\s+(?:working\s+)?day|first\s+shift|day\s+one|day\s+1|bring\s+on\s+(?:my|the)\s+first|bring\s+on\s+(?:my|the)\s+1st)\b/iu;

const PPE_WORK_GEAR_ITEM_RE =
  /\b(?:safety\s+shoes?|work\s+shoes?|safety\s+boots?|work\s+boots?|steel[\s-]?toe(?:d)?(?:\s+(?:shoes?|boots?))?|hard\s+hat|helmet|work\s+gloves?|safety\s+gloves?|gloves|high[\s-]?vis(?:ibility)?(?:\s+(?:vest|jacket))?|hi[\s-]?vis(?:\s+(?:vest|jacket))?|safety\s+vest|reflective\s+vest|ppe|protective\s+(?:gear|equipment|clothing)|work\s+gear|workwear|safety\s+glasses|goggles|ear\s+protection)\b/iu;

/**
 * Deterministic PPE / Work-Gear request guard (Spec 006 Slice 6A, FR-004).
 * Routes requests to obtain/order/replace safety shoes, helmets, gloves, high-vis vests,
 * or work gear as topic="ppe" (SUP-06 operations) — NEVER eligible for FAQ-FIRST-DAY or
 * FAQ-HOUSING-CHECKIN — while preserving genuine first-day checklist questions.
 */
export function isPpeWorkGearRequest(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  if (!norm) return false;
  if (FIRST_DAY_CHECKLIST_CONTEXT_RE.test(norm)) return false;
  return PPE_WORK_GEAR_ITEM_RE.test(norm);
}

const PAYSLIP_DOCUMENT_WORD_RE = /\b(?:payslip|pay\s+slip|statement|pdf|download|loonstrook)\b/iu;
const AMBIGUOUS_SALARY_PAY_RE =
  /^(?:where(?:\s+is|\s*s)\s+(?:my\s+)?(?:salary|pay|money|wage|wages|paycheck)|still\s+(?:no|waiting\s+for)\s+(?:my\s+)?(?:salary|pay|money|wage)|no\s+(?:salary|pay)\s+yet|(?:my\s+)?(?:salary|pay|money)\s*$)/iu;

/**
 * Deterministic ambiguous salary/pay disambiguation guard (Spec 006 Slice 6A, P1 / FR-018).
 * Catches short ambiguous phrasing ("Where is my salary?", "where is my pay?", "still no salary?")
 * that could mean either payday schedule OR a missing personal payment, so the assistant clarifies
 * via INTAKE-CLARIFY-PAY-V1 (or escalates to human) instead of guessing FAQ-PAY-DAY.
 * Preserves unambiguous payday timing ("When is payday?") and payslip questions.
 */
export function isAmbiguousSalaryPayQuestion(rawText: string): boolean {
  const norm = stripPoliteWords(normalizePolicyText(rawText));
  if (!norm) return false;
  if (PAYSLIP_DOCUMENT_WORD_RE.test(norm)) return false;
  return AMBIGUOUS_SALARY_PAY_RE.test(norm);
}

const CORRECTION_PHRASE_PATTERNS: readonly RegExp[] = [
  /\b(?:wrong\s+(?:answer|card|info|information|topic|reply|faq))\b/iu,
  /\b(?:not\s+what\s+i\s+(?:asked|meant|mean|wanted|need|needed))\b/iu,
  /\b(?:(?:that|this|it)\s+(?:is\s+not|isnt|was\s+not|wasnt)\s+(?:what\s+i|helpful|right|correct))\b/iu,
  /\b(?:(?:that|this|it)\s+(?:did\s+not|didnt|does\s+not|doesnt)\s+(?:help|answer|match))\b/iu,
  /\b(?:did\s+not|didnt)\s+help\b/iu,
  /\b(?:no\s+(?:i\s+(?:meant|mean|asked|need|wanted)|about|not\s+(?:that|this|housing|pay|payday|payslip|onboarding|first\s+day|bsn)))\b/iu,
  /\b(?:i\s+meant\b.{1,40}\bnot\b)/iu,
  /\b(?:not\s+(?:about\s+)?(?:housing|check\s*in|payday|pay\s+day|payslip|first\s+day|bsn))\b/iu,
  /\b(?:you\s+misunderstood|different\s+question|unrelated\s+answer)\b/iu,
];

/**
 * Single canonical deterministic post-FAQ correction phrase detector (Spec 006 Slice 6B, FR-009).
 * Active ONLY when the pipeline confirms a recent unsolved FAQ reply within the 5-minute window.
 */
export function detectCorrectionPhrase(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  if (!norm) return false;
  return CORRECTION_PHRASE_PATTERNS.some((re) => re.test(norm));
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
  if (input.supId === "SUP-10") {
    return { kind: "acknowledgment", text: HUMAN_HANDOFF_NOTICE_TEXT };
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
