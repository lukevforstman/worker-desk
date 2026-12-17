// Single canonical deterministic policy engine for Worker Desk.
// Used by BOTH Stage 1 routing (src/core/routing/route.ts), Model Guard / Qwen eval
// (src/core/ai/model-provider.ts), and protected transcript storage (src/desk/desk-store.ts).
// Zero duplicate policy engines; zero spec-v3 copies.

export const FIXED_SICK_CASE_SUMMARY = "Worker sick leave report (private, no medical details)";
export const ATTACHMENT_CASE_SUMMARY = "Worker sent an attachment (cannot be read automatically)";

export const ATTACHMENT_NOTICE_TEXT = {
  en: "We cannot read attachments or files here. Please do not send photos of IDs, payslips, or BSN numbers. A coordinator has been notified and will help you.",
  nl: "We kunnen hier geen bijlagen of bestanden lezen. Stuur geen foto's van je ID, loonstrook of BSN. Een coördinator heeft je bericht ontvangen en helpt je verder.",
} as const;

export const REDACTED_SENSITIVE_TRANSCRIPT_TEXT =
  "[REDACTED: sensitive identifier withheld per GDPR minimisation]";
export const REDACTED_HEALTH_TRANSCRIPT_TEXT =
  "[REDACTED: health details withheld per GDPR minimisation]";

export const SAFETY_PHRASES_MULTILINGUAL: readonly string[] = [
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

export const HANDOFF_PHRASES_MULTILINGUAL: readonly string[] = [
  "human",
  "talk to a person",
  "speak to a coordinator",
  "ik wil een mens spreken",
  "chce rozmawiac z czlowiekiem",
  "vreau sa vorbesc cu o persoana",
];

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

const UNICODE_ND_RE = /\p{Nd}/gu;
const UNICODE_ND_SINGLE = /^\p{Nd}$/u;

function unicodeNdToAscii(ch: string): string {
  let cp = ch.codePointAt(0)!;
  let n = 0;
  while (cp > 0 && UNICODE_ND_SINGLE.test(String.fromCodePoint(cp - 1))) {
    cp -= 1;
    n += 1;
  }
  return String(n % 10);
}

export function normalizeDigitsForPolicy(text: string): string {
  return text.normalize("NFKC").replace(UNICODE_ND_RE, unicodeNdToAscii);
}

export function normalizePolicyText(text: string): string {
  return normalizeDigitsForPolicy(text)
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const CANONICAL_SICK_SET = new Set(CANONICAL_SICK_PROCEDURE_QUESTIONS.map(normalizePolicyText));

export function matchesPolicyPhrases(normalized: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => {
    const clean = normalizePolicyText(phrase);
    return clean !== "" && ` ${normalized} `.includes(` ${clean} `);
  });
}

export function isExplicitHumanHandoff(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  if (!norm) return false;
  if (norm === "help") return true;
  return matchesPolicyPhrases(norm, HANDOFF_PHRASES_MULTILINGUAL);
}

export function isUrgentSafety(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  if (!norm) return false;
  return matchesPolicyPhrases(norm, SAFETY_PHRASES_MULTILINGUAL);
}

export function containsSensitiveIdentifier(text: string): boolean {
  const value = normalizeDigitsForPolicy(text);
  return (
    /\b\d{9}\b/u.test(value) ||
    /\b\d{3}([ .-])\d{3}\1\d{3}\b/u.test(value) ||
    /\bNL\d{2}\s*[A-Z]{4}(?:\s*\d){10}\b/iu.test(value) ||
    /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/iu.test(value) ||
    /\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){2,7} [A-Z0-9]{3,4}\b/iu.test(value) ||
    /\b[A-Z]{2}\d{7}\b/iu.test(value)
  );
}

export function isCanonicalSickProcedureQuestion(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  return norm !== "" && CANONICAL_SICK_SET.has(norm);
}

const SICK_CONCERN_PATTERN =
  /\b(sick|ill|illness|unwell|fever|vomit(?:ing)?|nausea|cough(?:ing)?|flu|influenza|covid|migraine|headache|stomachache|diarrhea|cold|doctor|hospital|gp|huisarts|ziek|ziekmelden|ziekte|koorts|misselijk|griep|verkouden|chory|chora|choroba|goraczka|bolnav|bolnava|febra|absent|absence|cant\s+come|cannot\s+come|wont\s+make\s+(?:my\s+)?shift|cannot\s+make\s+(?:my\s+)?shift|unable\s+to\s+work|not\s+feeling\s+well|feeling\s+unwell)\b/i;

export function isSickLeaveConcern(rawText: string): boolean {
  const norm = normalizePolicyText(rawText);
  if (!norm) return false;
  return SICK_CONCERN_PATTERN.test(norm);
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
