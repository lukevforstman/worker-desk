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
const housing = { sup_id: "SUP-05", queue: "operations", severity: "routine", summary: "Fictional housing review" };
const pickup = { sup_id: "SUP-04", queue: "operations", severity: "time_sensitive", summary: "Fictional missed pickup" };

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
  ): RoutingResult {
    const details = containsSensitiveIdentifier(candidate.summary) ? intake : candidate;
    const { sup_id, queue, severity } = details;
    return { kind: "persistable", input: {
      event,
      decision: { ...action, kind: decisionKind, case: details },
      effect: { kind: "case", value: { ...common, case_id: nextId(), source_event_ids: [event.event_id],
        sup_id, queue, severity, visibility: queue === "payroll" ? "restricted" : "queue",
        state: "open", assignee: null, version: 0, next_update_due, outcome: null, reopen_count: 0,
        history: [{ from: "none", to: "open", actor: "system", at: created_at }] } },
    } };
  }

  const text = normalize(transcript);
  if (matches(text, ["someone is hurt", "not safe here", "immediate danger"])) {
    return makeCase(safety, null, "safety_route");
  }
  if (text === "help" || text === "help please" || matches(text, ["human", "talk to a person"])) {
    return makeCase(handoff, null, "handoff_human");
  }
  if (event.attachment_present || event.message_type !== "text" || containsSensitiveIdentifier(transcript)) return makeCase(intake);

  const hasPayDispute = matches(text, ["payslip is missing eight hours", "payslip is missing hours"]);
  const hasMissedPickup = matches(text, ["pickup hasn't arrived", "pickup has not arrived"]);
  const intents = new Set(cards.filter((card) => card.synthetic && matches(text, card.aliases)).map((card) => card.intent));
  if (hasPayDispute) intents.add("pay_dispute");
  if (hasMissedPickup) intents.add("missed_pickup");
  if (intents.size !== 1) return makeCase(intake);

  if (hasPayDispute) return makeCase(payDispute);
  if (hasMissedPickup) {
    // This interval is for the reviewed synthetic pickup fixture.
    return makeCase(pickup, new Date(now.getTime() + 15 * 60_000).toISOString());
  }

  const [intent] = intents;
  const fallback = intent === "payslip_location" ? payroll : intent === "housing_checkin_time" ? housing : intake;
  // The current fixture catalog has no approved first-contact disclosure.
  if (context?.automation !== "auto" || context.firstContact !== false || context.locale !== "en") return makeCase(fallback);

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
