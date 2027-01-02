// Stage 1 deterministic inbound router.
// Delegates pre-routing bypasses, personal-problem detection, & sick-leave policy
// to src/core/policy/policy-engine.ts and FAQ eligibility/resolution to
// src/core/faq/faq-resolver.ts (single sources of truth).
import {
  isSickScopedCard,
  resolveApprovedFaqByIntent,
  resolveApprovedSickProcedureCard,
} from "../faq/faq-resolver.ts";
import type { NormalizedEvent, PersistInput } from "../persistence/persist.ts";
import {
  containsSensitiveIdentifier,
  detectPersonalProblemTopic,
  evaluatePreRoutingPolicy,
  FIXED_SICK_CASE_SUMMARY,
  isCanonicalSickProcedureQuestion,
  isLikelyNonEnglishMessage,
  isPpeWorkGearRequest,
  isSickLeaveConcern,
  matchesPolicyPhrases,
  normalizePolicyText,
  stripPoliteWords,
} from "../policy/policy-engine.ts";

export { containsSensitiveIdentifier };

export interface RoutingCard {
  card_id: string;
  sup_id?: string;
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
  | { kind: "persistable"; input: PersistInput; unmatchedGenericIntake?: boolean }
  | { kind: "decision_only"; decision: Decision & { kind: DecisionOnlyKind } };

interface CaseCandidate {
  sup_id: string;
  queue: "intake" | "operations" | "payroll" | "safety" | "restricted_welfare";
  severity: "routine" | "time_sensitive" | "urgent";
  summary: string;
}

const intake: CaseCandidate = { sup_id: "SUP-11", queue: "intake", severity: "routine", summary: "Fictional intake review" };
const payroll: CaseCandidate = { sup_id: "SUP-01", queue: "payroll", severity: "routine", summary: "Fictional payslip help" };
const payDispute: CaseCandidate = { ...payroll, sup_id: "SUP-02", summary: "Fictional payroll issue" };
const housing: CaseCandidate = { sup_id: "SUP-05", queue: "operations", severity: "routine", summary: "Fictional housing review" };
const ppeWorkGear: CaseCandidate = { sup_id: "SUP-06", queue: "operations", severity: "routine", summary: "Fictional PPE / work gear request" };
const pickup: CaseCandidate = { sup_id: "SUP-04", queue: "operations", severity: "time_sensitive", summary: "Fictional missed pickup" };
const sickPrivate: CaseCandidate = {
  sup_id: "SUP-08",
  queue: "restricted_welfare",
  severity: "routine",
  summary: FIXED_SICK_CASE_SUMMARY,
};

export function routeInbound({ event, transcript, context, cards, now, nextId }: RoutingInput): RoutingResult {
  const created_at = now.toISOString();
  const common = { conversation_id: event.conversation_id, created_at };
  const action = {
    ...common,
    action_id: nextId(),
    event_id: event.event_id,
    source: "rules" as const,
    validation: { result: "accepted" as const, reasons: [] },
  };

  function makeCase(
    candidate: CaseCandidate,
    next_update_due: string | null = null,
    decisionKind: "create_case" | "safety_route" | "handoff_human" = "create_case",
    decisionText?: string,
  ): RoutingResult {
    const details = containsSensitiveIdentifier(candidate.summary) ? intake : candidate;
    const { sup_id, queue, severity } = details;
    const visibility = queue === "payroll" || queue === "restricted_welfare" ? "restricted" : "queue";
    return {
      kind: "persistable",
      input: {
        event,
        decision: {
          ...action,
          kind: decisionKind,
          ...(decisionText ? { text: decisionText } : {}),
          case: details,
        },
        effect: {
          kind: "case",
          value: {
            ...common,
            case_id: nextId(),
            source_event_ids: [event.event_id],
            sup_id,
            queue,
            severity,
            visibility,
            state: "open",
            assignee: null,
            version: 0,
            next_update_due,
            outcome: null,
            reopen_count: 0,
            history: [{ from: "none", to: "open", actor: "system", at: created_at }],
          },
        },
      },
    };
  }

  function makeFaqReply(card: RoutingCard): RoutingResult {
    const faq = { card_id: card.card_id, version: card.version, locale: card.locale };
    return {
      kind: "persistable",
      input: {
        event,
        decision: { ...action, kind: "answer_faq", faq_ref: faq, text: card.text },
        effect: {
          kind: "reply",
          value: {
            ...common,
            reply_id: nextId(),
            source_event_id: event.event_id,
            action_id: action.action_id,
            idempotency_key: `${event.dedupe_key}:faq`,
            kind: "faq",
            faq,
            actor: "system",
            state: "pending",
            provider_message_id: null,
            history: [{ state: "pending", source: "core", at: created_at }],
          },
        },
      },
    };
  }

  // 1. Single shared pre-routing deterministic policy gate: safety > handoff > attachment > sensitive PII.
  const preBypass = evaluatePreRoutingPolicy({
    rawText: transcript,
    attachmentPresent: event.attachment_present === true,
    messageType: typeof event.message_type === "string" ? event.message_type : undefined,
  });
  if (preBypass) {
    return makeCase(
      {
        sup_id: preBypass.sup_id,
        queue: preBypass.queue,
        severity: preBypass.severity,
        summary: preBypass.summary,
      },
      null,
      preBypass.decisionKind,
      preBypass.outcome === "bypass_safety" ? preBypass.text : undefined,
    );
  }

  // 2. Structural sick-leave / sick-procedure gate (exact canonical whitelist ONLY; zero regex fallback).
  if (isCanonicalSickProcedureQuestion(transcript)) {
    if (context?.automation === "auto" && context.firstContact === false && context.locale === "en") {
      const resolvedSick = resolveApprovedSickProcedureCard(cards, {
        now,
        environment: event.environment,
        requireSynthetic: true,
      });
      if (resolvedSick.outcome === "served") {
        return makeFaqReply(resolvedSick.card);
      }
    }
    return makeCase(sickPrivate);
  }
  if (isSickLeaveConcern(transcript)) {
    return makeCase(sickPrivate);
  }

  const text = normalizePolicyText(transcript);
  const problemTopic = detectPersonalProblemTopic(transcript);
  const hasPayDispute =
    problemTopic === "pay" ||
    matchesPolicyPhrases(text, ["payslip is missing eight hours", "payslip is missing hours"]);
  const hasMissedPickup = matchesPolicyPhrases(text, ["pickup hasnt arrived", "pickup has not arrived"]);

  // 3. Personal problems & complaints ALWAYS run BEFORE FAQ matching — zero FAQ answer even if FAQ words appear.
  if (hasPayDispute && hasMissedPickup) {
    return makeCase(intake);
  }
  if (hasPayDispute) {
    return makeCase(payDispute);
  }
  if (hasMissedPickup) {
    // This interval is for the reviewed synthetic pickup fixture.
    return makeCase(pickup, new Date(now.getTime() + 15 * 60_000).toISOString());
  }
  if (problemTopic === "housing") {
    return makeCase(housing);
  }
  if (problemTopic === "complaint") {
    return makeCase(intake);
  }
  if (!isLikelyNonEnglishMessage(transcript) && isPpeWorkGearRequest(transcript)) {
    return makeCase(ppeWorkGear);
  }

  // 4. Whole-message FAQ alias match after stripping polite greetings/closings.
  const question = stripPoliteWords(text);
  const matchedCards = cards.filter(
    (card) =>
      card.synthetic &&
      card.aliases.some((alias) => {
        const normalized = normalizePolicyText(alias);
        return normalized !== "" && normalized === question;
      }),
  );

  // Structural sick-card isolation: if any matched card is sick-scoped, ordinary FAQ branches NEVER answer it.
  if (matchedCards.some((card) => isSickScopedCard(card))) {
    return makeCase(sickPrivate);
  }

  const intents = new Set(matchedCards.map((card) => card.intent));
  if (intents.size !== 1) {
    const res = makeCase(intake);
    const isGenericUnmatchedEnglishText =
      intents.size === 0 &&
      event.message_type === "text" &&
      event.attachment_present !== true &&
      context?.automation === "auto" &&
      context.locale === "en" &&
      !isLikelyNonEnglishMessage(transcript);
    if (res.kind === "persistable" && isGenericUnmatchedEnglishText) {
      return { ...res, unmatchedGenericIntake: true };
    }
    return res;
  }

  const [intent] = intents;
  const fallback =
    intent === "payslip_location" || intent === "pay_day" || intent === "holiday_allowance"
      ? payroll
      : intent === "housing_checkin_time"
        ? housing
        : intake;

  // Strict English-only automated answers: non-English locale context OR non-English alias match
  // ALWAYS opens a human case (never cross-serves an English FAQ card).
  const matchedEnglishCard = matchedCards.some((card) => card.locale === "en");
  if (
    context?.automation !== "auto" ||
    context.firstContact !== false ||
    context.locale !== "en" ||
    !matchedEnglishCard
  ) {
    return makeCase(fallback);
  }

  // 5. Single shared FAQ resolver (conflict + sick isolation + date bounds + integrity).
  const resolved = resolveApprovedFaqByIntent(cards, {
    intent: intent!,
    locale: context.locale,
    now,
    environment: event.environment,
    requireSynthetic: true,
    allowSickProcedure: false,
  });
  if (resolved.outcome !== "served") {
    if (
      resolved.outcome === "ineligible" &&
      (resolved.reason === "invalid_card_id" ||
        resolved.reason === "invalid_version" ||
        resolved.reason === "invalid_text" ||
        resolved.reason === "sensitive_identifier_in_text")
    ) {
      return makeCase(intake);
    }
    return makeCase(fallback);
  }

  return makeFaqReply(resolved.card);
}
