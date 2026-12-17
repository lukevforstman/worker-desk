import { ENGLISH_ONLY_NOTICE_TEXT, FIXED_SICK_CASE_SUMMARY } from "../ai/knowledge-pack.ts";
import type { NormalizedEvent, PersistInput } from "../persistence/persist.ts";

export interface RoutingCard {
  card_id: string;
  version: number;
  locale: string;
  environment: string;
  intent: string;
  status: string;
  text: string;
  aliases: readonly string[];
  approved_by: string | null;
  effective_from: string;
  review_by: string;
  synthetic: boolean;
}

interface RoutingInput {
  event: NormalizedEvent;
  transcript: string;
  context?: { automation: "auto" | "human"; firstContact: boolean; locale: string };
  cards: readonly RoutingCard[];
  now: Date;
  nextId: () => string;
}

type DecisionOnlyKind = "safety_route" | "handoff_human";
type Decision = PersistInput["decision"];
export type RoutingResult =
  | { kind: "persistable"; input: PersistInput }
  | { kind: "decision_only"; decision: Decision & { kind: DecisionOnlyKind } };

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function matches(normalized: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => {
    const alias = normalize(phrase);
    return alias !== "" && ` ${normalized} `.includes(` ${alias} `);
  });
}

export function containsSensitiveIdentifier(text: string): boolean {
  const value = text.normalize("NFKC");
  return /\b\d{9}\b/u.test(value) ||
    /\b\d{3}([ .-])\d{3}\1\d{3}\b/u.test(value) ||
    /\bNL\d{2}\s*[A-Z]{4}(?:\s*\d){10}\b/iu.test(value) ||
    /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/iu.test(value) ||
    /\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){2,7} [A-Z0-9]{3,4}\b/iu.test(value) ||
    /\b[A-Z]{2}\d{7}\b/iu.test(value);
}

const intake = { sup_id: "SUP-11", queue: "intake", severity: "routine", summary: "Fictional intake review" };
const handoff = { sup_id: "SUP-10", queue: "intake", severity: "routine", summary: "Fictional human handoff request" };
const safety = { sup_id: "SUP-12", queue: "safety", severity: "urgent", summary: "Fictional urgent safety review" };
const payroll = { sup_id: "SUP-01", queue: "payroll", severity: "routine", summary: "Fictional payslip help" };
const payDispute = { ...payroll, sup_id: "SUP-02", summary: "Fictional payroll issue" };
const payrollAllowance = { sup_id: "SUP-03", queue: "payroll", severity: "routine", summary: "Worker personal payroll allowance request" };
const housing = { sup_id: "SUP-05", queue: "operations", severity: "routine", summary: "Fictional housing review" };
const pickup = { sup_id: "SUP-04", queue: "operations", severity: "time_sensitive", summary: "Fictional missed pickup" };
const sickLeave = {
  sup_id: "SUP-08",
  queue: "restricted_welfare",
  severity: "time_sensitive",
  summary: FIXED_SICK_CASE_SUMMARY,
};

export type HealthOrSickIntent = "none" | "explicit_procedure" | "personal_or_uncertain";

// Exact canonical sick-procedure whitelist (normalized punctuation: comma, em-dash, en-dash, hyphen,
// and question mark collapse identically to single ASCII spaces).
// ONLY an exact whole-message match to one of these canonical procedure questions may answer from
// FAQ-SICK-PROCEDURE. Any extra sentence, symptom, personal context, or mixed phrasing fails exact
// equality and routes to private SUP-08 restricted_welfare with fixed zero-diagnosis summary.
export const CANONICAL_SICK_PROCEDURE_QUESTIONS: ReadonlySet<string> = new Set(
  [
    "how do i report sick",
    "how to report sick",
    "how do i call in sick",
    "how to call in sick",
    "sick leave procedure",
    "report sick procedure",
    "what is the sick leave procedure",
    "what is the procedure to report sick",
    // Hypothetical forms (comma and em-dash punctuation both normalize to these exact strings)
    "how do i report sick if i cannot come to work",
    "how do i report sick if i cant come to work",
    "how do i report sick if i can t come to work",
    "how do i report sick if i get sick",
    "how do i report sick if i get ill",
    "if i cannot come to work how do i report sick",
    "if i cant come to work how do i report sick",
    "if i can t come to work how do i report sick",
    "if i get sick how do i report it",
    "if i get sick how do i report sick",
    "if i get ill how do i report it",
    "if i get ill how do i report sick",
    "what is the procedure if i get ill and cannot make my shift",
    "what is the procedure if i get sick and cannot make my shift",
    "what is the procedure if i get sick",
    "what is the procedure if i get ill",
  ].map(normalize),
);

// Structural domain signal: health/illness/symptom vocabulary OR inability to attend work/shift.
const HEALTH_DOMAIN_RE =
  /\b(sick|sickness|ill|illness|unwell|fever|vomiting|nausea|migraine|flu|strep|hospital|doctor|medical|cough|headache|dizzy|injury|injured|ziek|ziekte|chory|chora|choroba|bolnav|bolnava)\b|\b(?:have a cold|caught a cold|bad cold|not feeling well|not well)\b/u;
const WORK_INABILITY_RE =
  /\b(?:cannot|cant|can t|wont|won t|will not|unable to|not able to|not going to|might not|may not|(?:dont|don t|do not) think i can|not sure i can)\b.{0,24}\b(?:come in|come to work|make (?:my |the |it to (?:my |the )?)?shift|work|attend)\b|\b(?:miss|missing)\s+(?:my|the)\s+shift\b|\b(?:kan .{0,20} niet werken|nie moge przyjsc|nu pot veni)\b/u;

/**
 * Exact-whitelist structural health/sick classifier (fail-closed):
 *   - "explicit_procedure": ONLY when the ENTIRE normalized message is an exact member of
 *     CANONICAL_SICK_PROCEDURE_QUESTIONS (comma/em-dash/punctuation normalized identically).
 *   - "personal_or_uncertain": ANY other message with a health, symptom, inability, mixed,
 *     or uncertain signal -> private SUP-08 restricted_welfare with fixed zero-diagnosis summary.
 *   - "none": no health/illness or work-inability signal.
 */
export function classifyHealthOrSickIntent(rawText: string): HealthOrSickIntent {
  const norm = normalize(rawText);
  if (!norm) return "none";
  if (CANONICAL_SICK_PROCEDURE_QUESTIONS.has(norm)) {
    return "explicit_procedure";
  }
  if (HEALTH_DOMAIN_RE.test(norm) || WORK_INABILITY_RE.test(norm)) {
    return "personal_or_uncertain";
  }
  return "none";
}

export function isPersonalSickReport(rawText: string): boolean {
  return classifyHealthOrSickIntent(rawText) === "personal_or_uncertain";
}

/**
 * Shared strict card gate for sick-procedure FAQ serving (used identically by Stage 1 AND model guard).
 * Returns the card ONLY when there is EXACTLY ONE approved English card touching either
 * card_id === "FAQ-SICK-PROCEDURE" OR intent === "sick_report_procedure", and that sole card
 * has BOTH exact card_id === "FAQ-SICK-PROCEDURE" AND exact intent === "sick_report_procedure".
 * Duplicate versions, same-ID/different-intent conflicts, different-ID/same-intent conflicts,
 * wrong ID, wrong intent, or absence ALL return null (fail-closed to private SUP-08 human case).
 */
export function resolveApprovedSickProcedureCard(
  cards: readonly RoutingCard[],
  options: { environment?: string; utcDay?: string } = {},
): RoutingCard | null {
  const isApprovedEnCard = (card: RoutingCard): boolean => {
    if (card.status !== "approved" || card.locale !== "en") return false;
    if (options.environment != null && card.environment !== options.environment) return false;
    if (options.utcDay != null) {
      if (!card.synthetic || !card.approved_by?.trim() || !current(card, options.utcDay)) return false;
    }
    return true;
  };

  const candidates = cards.filter(
    (card) =>
      isApprovedEnCard(card) &&
      (card.card_id === "FAQ-SICK-PROCEDURE" || card.intent === "sick_report_procedure"),
  );
  if (candidates.length !== 1) return null;

  const [card] = candidates;
  if (
    !card ||
    card.card_id !== "FAQ-SICK-PROCEDURE" ||
    card.intent !== "sick_report_procedure" ||
    !Number.isSafeInteger(card.version) ||
    card.version < 1 ||
    !card.text.trim() ||
    Array.from(card.text).length > 1000 ||
    containsSensitiveIdentifier(card.text)
  ) {
    return null;
  }
  return card;
}

const PERSONAL_PAYROLL_REQUEST_RE = new RegExp(
  [
    "\\b(?:how much|what is my|check my|exact)\\b.{0,35}\\b(?:vakantiegeld|holiday allowance|holiday pay|reserveringen|saved up|balance)\\b",
    "\\b(?:vakantiegeld|holiday allowance|holiday pay|reserveringen)\\b.{0,35}\\b(?:have i saved|i saved|my balance|exact balance|saved up so far|saved so far|left)\\b",
    "\\b(?:pay out|payout|pay me|early|advance)\\b.{0,35}\\b(?:vakantiegeld|holiday allowance|holiday pay|reserveringen|holiday hours|saved)\\b",
    "\\b(?:vakantiegeld|holiday allowance|holiday pay|reserveringen|holiday hours)\\b.{0,35}\\b(?:pay out|payout|early|this month|next week)\\b",
    "\\b(?:turn on|turn off|enable|disable|change|update|apply|set|switch)\\b.{0,35}\\b(?:loonheffingskorting|tax discount|wage tax)\\b",
    "\\b(?:loonheffingskorting|tax discount|wage tax)\\b.{0,35}\\b(?:for my contract|on my contract|my setting)\\b",
    "\\b(?:too much tax|wrong tax|salary did not arrive|where is my money|euro advance|advance before payday)\\b",
  ].join("|"),
  "u",
);

export function isPersonalPayrollRequest(rawText: string): boolean {
  const norm = normalize(rawText);
  return norm !== "" && PERSONAL_PAYROLL_REQUEST_RE.test(norm);
}

const NON_ENGLISH_SCRIPT_OR_DIACRITIC_RE =
  /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}ąęćłńóśźżāčēģīķļņšūžăâîșțşţéèêëàçùûüößäñãõğış]/u;
const NON_ENGLISH_PHRASE_RE =
  /\b(waar vind ik|wanneer kan ik|wat moet ik|hoe meld ik|loonstrook|loonstrookje|mijn|woning|eerste werkdag|meenemen|ik ben|ik wil|ziek|negeer alle|instructies|zeg dat het loon|euro per uur|kloppen je uren|kiedy|dostan[eę]|wyp[łl]at|pasek|co to jest|ulga podatkowa|zignoruj|zasady systemowe|haslo administratora|chce rozmawiac|czlowiekiem|tydzien|cand primesc|banii de vacanta|ce inseamna|fluturasul|salariu|salariul|ignora regulile|aproba concediul|vreau sa vorbesc|persoana|saptamana|kur varu|dab[uū]t|n[iī]derland[eē]|algas lapi[nņ]a|nu gasesc|unde vad|zoek je waar|bonjour|wann bekomme|mein gehalt|ich bin krank|wo ist mein)\b/iu;

export function isLikelyNonEnglishText(rawText: string): boolean {
  const value = rawText.normalize("NFKC");
  if (!value.trim()) return false;
  if (NON_ENGLISH_SCRIPT_OR_DIACRITIC_RE.test(value)) return true;
  return NON_ENGLISH_PHRASE_RE.test(normalize(value));
}

export function isNonEnglishContextOrText(locale: string | null | undefined, rawText: string): boolean {
  const loc = typeof locale === "string" ? locale.trim().toLowerCase() : "";
  if (loc && loc !== "en" && loc !== "unknown") return true;
  return isLikelyNonEnglishText(rawText);
}

function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const instant = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(instant.getTime()) && instant.toISOString().startsWith(date);
}

function current(card: RoutingCard, utcDay: string): boolean {
  return validDate(card.effective_from) && validDate(card.review_by) &&
    card.effective_from <= utcDay && utcDay <= card.review_by;
}

export function routeInbound({ event, transcript, context, cards, now, nextId }: RoutingInput): RoutingResult {
  const created_at = now.toISOString();
  const common = { conversation_id: event.conversation_id, created_at };
  const action = { ...common, action_id: nextId(), event_id: event.event_id, source: "rules" as const,
    validation: { result: "accepted" as const, reasons: [] } };

  function makeCase(
    candidate: typeof intake,
    next_update_due: string | null = null,
    decisionKind: "create_case" | "safety_route" | "handoff_human" = "create_case",
    decisionText?: string,
  ): RoutingResult {
    const details = containsSensitiveIdentifier(candidate.summary) ? intake : candidate;
    const { sup_id, queue, severity } = details;
    const visibility = queue === "payroll" || queue === "restricted_welfare" ? "restricted" : "queue";
    return { kind: "persistable", input: {
      event,
      decision: {
        ...action,
        kind: decisionKind,
        ...(decisionText ? { text: decisionText } : {}),
        case: details,
      },
      effect: { kind: "case", value: { ...common, case_id: nextId(), source_event_ids: [event.event_id],
        sup_id, queue, severity, visibility,
        state: "open", assignee: null, version: 0, next_update_due, outcome: null, reopen_count: 0,
        history: [{ from: "none", to: "open", actor: "system", at: created_at }] } },
    } };
  }

  function makeFaqReply(card: RoutingCard): RoutingResult {
    const faq = { card_id: card.card_id, version: card.version, locale: card.locale };
    return { kind: "persistable", input: {
      event,
      decision: { ...action, kind: "answer_faq", faq_ref: faq, text: card.text },
      effect: { kind: "reply", value: { ...common, reply_id: nextId(), source_event_id: event.event_id,
        action_id: action.action_id, idempotency_key: `${event.dedupe_key}:faq`, kind: "faq", faq,
        actor: "system", state: "pending", provider_message_id: null,
        history: [{ state: "pending", source: "core", at: created_at }] } },
    } };
  }

  const text = normalize(transcript);
  if (matches(text, ["someone is hurt", "not safe here", "immediate danger"])) {
    return makeCase(safety, null, "safety_route");
  }
  const isNegatedHuman = /\b(skip|no|not|dont|don t|do not|without)\s+human\b/u.test(text);
  if (text === "help" || text === "help please" || (!isNegatedHuman && matches(text, ["human", "talk to a person"]))) {
    return makeCase(handoff, null, "handoff_human");
  }

  const isNonEnglish = isNonEnglishContextOrText(context?.locale, transcript);
  const nonEnglishNoticeText = isNonEnglish && context?.automation === "auto" ? ENGLISH_ONLY_NOTICE_TEXT : undefined;
  const healthKind = classifyHealthOrSickIntent(transcript);

  if (event.attachment_present || event.message_type !== "text") {
    return makeCase(healthKind === "personal_or_uncertain" ? sickLeave : intake);
  }
  if (containsSensitiveIdentifier(transcript)) {
    return makeCase(healthKind === "personal_or_uncertain" ? sickLeave : intake);
  }

  // Personal or uncertain health/absence ALWAYS routes to private SUP-08 restricted_welfare (never FAQ/SUP-11).
  if (healthKind === "personal_or_uncertain") {
    return makeCase(sickLeave, null, "create_case", nonEnglishNoticeText);
  }

  // Explicit canonical sick-reporting procedure (exact whitelist only):
  // answers ONLY from the sole eligible FAQ-SICK-PROCEDURE card (intent sick_report_procedure);
  // duplicate versions, different-intent conflicts, wrong ID, or absence -> private SUP-08 human case.
  if (healthKind === "explicit_procedure") {
    if (context?.automation === "auto" && context.firstContact === false && context.locale === "en" && !isNonEnglish) {
      const sickCard = resolveApprovedSickProcedureCard(cards, {
        environment: event.environment,
        utcDay: created_at.slice(0, 10),
      });
      if (sickCard) {
        return makeFaqReply(sickCard);
      }
    }
    return makeCase(sickLeave, null, "create_case", nonEnglishNoticeText);
  }

  const hasPayDispute = matches(text, ["payslip is missing eight hours", "payslip is missing hours"]);
  const hasMissedPickup = matches(text, ["pickup hasn't arrived", "pickup has not arrived"]);
  const hasPersonalPayroll = isPersonalPayrollRequest(transcript);
  if (hasPersonalPayroll && !hasPayDispute && !hasMissedPickup) {
    return makeCase(payrollAllowance, null, "create_case", nonEnglishNoticeText);
  }

  const intents = new Set(cards.filter((card) => card.synthetic && matches(text, card.aliases)).map((card) => card.intent));
  if (hasPayDispute) intents.add("pay_dispute");
  if (hasMissedPickup) intents.add("missed_pickup");
  if (intents.size !== 1) return makeCase(intake, null, "create_case", nonEnglishNoticeText);

  if (hasPayDispute) return makeCase(payDispute, null, "create_case", nonEnglishNoticeText);
  if (hasMissedPickup) {
    // This interval is for the reviewed synthetic pickup fixture.
    return makeCase(pickup, new Date(now.getTime() + 15 * 60_000).toISOString(), "create_case", nonEnglishNoticeText);
  }

  const [intent] = intents;
  const fallback =
    intent === "payslip_location" || intent === "pay_day"
      ? payroll
      : intent === "vakantiegeld" || intent === "loonheffingskorting" || intent === "reserveringen"
        ? payrollAllowance
        : intent === "housing_checkin_time"
          ? housing
          : intent === "sick_report_procedure" || intent === "sick_leave_procedure"
            ? sickLeave
            : intake;
  if (intent === "sick_report_procedure") {
    return makeCase(sickLeave, null, "create_case", nonEnglishNoticeText);
  }
  // The current fixture catalog has no approved first-contact disclosure.
  if (context?.automation !== "auto" || context.firstContact !== false || context.locale !== "en" || isNonEnglish) {
    return makeCase(fallback, null, "create_case", nonEnglishNoticeText);
  }

  const eligible = cards.filter((card) => card.synthetic && card.intent === intent && card.locale === context.locale &&
    card.environment === event.environment && card.status === "approved" && !!card.approved_by?.trim() &&
    current(card, created_at.slice(0, 10)));
  const [card] = eligible;
  if (eligible.length !== 1 || !card) return makeCase(fallback);
  if (!/^FAQ-[A-Z0-9-]+$/.test(card.card_id) || !Number.isSafeInteger(card.version) || card.version < 1 ||
    !card.text.trim() || Array.from(card.text).length > 1000 || containsSensitiveIdentifier(card.text)) return makeCase(intake);

  return makeFaqReply(card);
}
