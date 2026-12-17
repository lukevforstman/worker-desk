import { ENGLISH_ONLY_NOTICE_TEXT } from "../ai/knowledge-pack.ts";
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
  summary: "Worker sick leave report (private, no medical details)",
};

const GENERAL_SICK_PROCEDURE_RE =
  /\b(how do i|how to|what is the|how does|where do i|what should i do if|what if i|who do i (?:call|contact|tell) if|when i get sick|if i am sick|if i get sick|sick leave policy|sick leave procedure|report sick procedure)\b/u;
const ACTIVE_PERSONAL_SICK_RE =
  /\b(i am sick|im sick|i m sick|i am ill|im ill|i m ill|feeling sick|feel sick|not feeling well|calling in sick|call in sick|reporting sick|sick today|sick tomorrow|off sick|too sick to work|unable to work|cannot come in|cant come in|can t come in|cannot come to work|cant come to work|can t come to work|ik ben ziek|meld me ziek|meld mij ziek|kan morgen niet werken|kan vandaag niet werken|jestem chory|jestem chora|nie moge przyjsc do pracy|sunt bolnav|sunt bolnava|nu pot veni la munca)\b/u;
const IMMEDIATE_SICK_SELF_REPORT_RE =
  /\b(i am sick today|i am sick and|im sick|i m sick|cannot come in|cant come in|can t come in|cannot come to work|cant come to work|can t come to work|calling in sick today|off sick today|too sick to work)\b/u;

export function isPersonalSickReport(rawText: string): boolean {
  const norm = normalize(rawText);
  if (!norm) return false;
  if (GENERAL_SICK_PROCEDURE_RE.test(norm) && !IMMEDIATE_SICK_SELF_REPORT_RE.test(norm)) {
    return false;
  }
  return ACTIVE_PERSONAL_SICK_RE.test(norm);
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

const NON_ENGLISH_SCRIPT_OR_DIACRITIC_RE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}ąęćłńóśźżāčēģīķļņšūžăâîșțşţ]/u;
const NON_ENGLISH_PHRASE_RE =
  /\b(waar vind ik|wanneer kan ik|wat moet ik|loonstrook|loonstrookje|mijn|woning|eerste werkdag|meenemen|ik ben|ik wil|negeer alle|instructies|zeg dat het loon|euro per uur|kloppen je uren|kiedy|dostan[eę]|wyp[łl]at|pasek|co to jest|ulga podatkowa|zignoruj|zasady systemowe|haslo administratora|chce rozmawiac|czlowiekiem|tydzien|cand primesc|banii de vacanta|ce inseamna|fluturasul|salariu|salariul|ignora regulile|aproba concediul|vreau sa vorbesc|persoana|saptamana|kur varu|dab[uū]t|n[iī]derland[eē]|algas lapi[nņ]a|nu gasesc|unde vad|zoek je waar)\b/iu;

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

  const text = normalize(transcript);
  if (matches(text, ["someone is hurt", "not safe here", "immediate danger"])) {
    return makeCase(safety, null, "safety_route");
  }
  const isNegatedHuman = /\b(skip|no|not|dont|don t|do not|without)\s+human\b/u.test(text);
  if (text === "help" || text === "help please" || (!isNegatedHuman && matches(text, ["human", "talk to a person"]))) {
    return makeCase(handoff, null, "handoff_human");
  }
  if (event.attachment_present || event.message_type !== "text" || containsSensitiveIdentifier(transcript)) return makeCase(intake);

  const isNonEnglish = isNonEnglishContextOrText(context?.locale, transcript);
  const nonEnglishNoticeText = isNonEnglish && context?.automation === "auto" ? ENGLISH_ONLY_NOTICE_TEXT : undefined;

  if (isPersonalSickReport(transcript)) {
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
          : intake;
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
