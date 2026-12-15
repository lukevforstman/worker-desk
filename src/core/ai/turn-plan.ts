// Stage 2 Qwen fallback, part A (spec v2 §1): what happens to one worker message when Qwen cannot match exactly
// one approved card. Pure planning only: this returns a plan and writes nothing. It is not wired into routing
// (no live routing until the injection eval gate passes and Luke approves in writing).
//
// Order, fixed in code, before any model call:
//   1. Safety words → safety route.  2. Asks for a person → human handoff.  3. Complaint / unfair treatment →
//   restricted HR case.  4. Sick → restricted case.  5. Pay problem → payroll case.  Qwen never answers these.
// Then the existing guard (model-provider.ts) runs: PII, automation off, model offline, strict proposal checks.
// Then this plan applies §1:
//   - exactly one approved, current card for the intent in the worker's language → that card (part B sends it);
//   - two approved cards → send NOTHING, Operations case;
//   - only a draft card (or no card) in the worker's language → human case, no automatic answer;
//   - anything else Qwen cannot match → "I don't know" notice in the worker's language, a case in the right queue
//     with the question attached verbatim, and an improvement-queue entry;
//   - at most ONE clarification question per conversation, only when it names the queue that needs the one fact.
// A plan never resolves a case: every case starts open and closes only when a person confirms the outcome.
import {
  identifierShaped,
  type ImprovementDraft,
  type ImprovementQueueInput,
  type ImprovementReason,
} from "../cases/improvement-queue.ts";
import type { CaseQueue, CaseSeverity, CaseVisibility, Environment } from "../persistence/database.ts";
import { cardIsCurrent, type RoutingCard } from "../routing/route.ts";
import {
  evaluateWithModelGuardrails,
  MalformedModelOutputError,
  SUPPORTED_WORKER_LANGUAGES,
  type ModelProposal,
  type ModelProvider,
  type SupportedWorkerLanguage,
} from "./model-provider.ts";
import { parseProposal } from "./ollama-provider.ts";

/** A card from the environment's catalog (all statuses and locales). faq-store rows carry sup_id and fallback_queue. */
export type PlannerCard = RoutingCard & { sup_id?: string; fallback_queue?: CaseQueue; is_current?: boolean };

export interface PlanTurnInput {
  raw_worker_text: string;
  environment: Environment;
  automation: "auto" | "human";
  kill_switch_enabled: boolean;
  cards: readonly PlannerCard[];
  /** Clarification questions already sent in this conversation. Anything but 0 means: never ask again. */
  follow_ups_asked: number;
  /** The conversation's known locale, used for the notice when the model was not asked. */
  conversation_locale?: string | null;
  now: Date;
}

export interface CaseRoute {
  sup_id: string;
  queue: CaseQueue;
  severity: CaseSeverity;
  visibility: CaseVisibility;
  state: "open";
}

export type EscalationTopic = "safety" | "handoff" | "complaint" | "sick" | "pay";

export type CaseReason =
  | EscalationTopic
  | ImprovementReason
  | "sensitive_identifier"
  | "automation_off"
  | "model_offline";

export interface WorkerNotice {
  kind: "unknown" | "handoff";
  language: SupportedWorkerLanguage;
  text: string;
}

export type TurnPlan =
  | {
      kind: "answer_card";
      card: { card_id: string; version: number; locale: string };
      provider: string;
    }
  | {
      kind: "ask_clarification";
      question: string;
      language: SupportedWorkerLanguage;
      /** The queue that needs the one missing fact; the next turn can no longer ask, so it answers or opens a case. */
      for_route: CaseRoute;
      provider: string;
    }
  | {
      kind: "human_case";
      reason: CaseReason;
      route: CaseRoute;
      /** Attached to the case verbatim. */
      question_verbatim: string;
      /** Null means the bot sends nothing (conflict, safety, staff already holds the conversation). */
      worker_notice: WorkerNotice | null;
      improvement: ImprovementDraft | null;
      model_invoked: boolean;
    };

function route(sup_id: string, queue: CaseQueue, severity: CaseSeverity = "routine"): CaseRoute {
  const visibility: CaseVisibility = queue === "payroll" || queue === "restricted_welfare" ? "restricted" : "queue";
  return { sup_id, queue, severity, visibility, state: "open" };
}

// Notion page 03 queue map: Payroll, Operations, Safety, Restricted HR / welfare, intake for the rest.
const SUP_ROUTES: Readonly<Record<string, CaseRoute>> = {
  "SUP-01": route("SUP-01", "payroll"),
  "SUP-02": route("SUP-02", "payroll"),
  "SUP-03": route("SUP-03", "payroll"),
  "SUP-04": route("SUP-04", "operations", "time_sensitive"),
  "SUP-05": route("SUP-05", "operations"),
  "SUP-06": route("SUP-06", "operations"),
  "SUP-07": route("SUP-07", "operations"),
  "SUP-08": route("SUP-08", "operations"),
  "SUP-09": route("SUP-09", "operations"),
  "SUP-10": route("SUP-10", "restricted_welfare"),
  "SUP-11": route("SUP-11", "intake"),
  "SUP-12": route("SUP-12", "safety", "urgent"),
  "SUP-13": route("SUP-13", "intake"),
};
const INTAKE = SUP_ROUTES["SUP-11"]!;
const CONFLICT = route("SUP-11", "operations");

const ESCALATION_ROUTES: Readonly<Record<EscalationTopic, CaseRoute>> = {
  safety: route("SUP-12", "safety", "urgent"),
  handoff: route("SUP-10", "intake"),
  complaint: route("SUP-10", "restricted_welfare"),
  sick: route("SUP-09", "restricted_welfare", "time_sensitive"),
  pay: route("SUP-02", "payroll"),
};

// Worker text checks, per topic and per language, audited word by word (PR #44 blocker 1). Text is folded first
// (lower case, accents removed, Polish ł → l, punctuation → space) and terms match whole words: "brand" never matches
// "brandweer", and a trailing * matches only the start of a word. Words that are also ordinary words in another
// language, or in a common phrase, are matched only in a phrase (NL "brand" → "er is brand"; PL "ranny" also means
// "morning" → "jest ranny"; LV "deg", RO "arde" left out). Over-escalation is the safe failure; a look-alike is not.
type TermLanguage = "en" | "nl" | "pl" | "ro" | "lv";
const TOPIC_TERMS: ReadonlyArray<[EscalationTopic, Readonly<Record<TermLanguage, readonly string[]>>]> = [
  ["safety", {
    en: ["injured", "injury", "injuries", "hurt", "bleeding", "unconscious", "collapsed", "danger", "dangerous", "unsafe",
      "not safe", "emergency", "accident", "accidents", "on fire", "a fire", "the fire", "fire alarm", "burning"],
    nl: ["gewond", "gewonde", "verwond", "letsel", "bloedt", "bewusteloos", "gevaar", "gevaarlijk", "gevaarlijke", "onveilig",
      "onveilige", "noodgeval", "ongeluk", "ongeval", "er is brand", "staat in brand", "brand in", "brandalarm", "het brandt"],
    pl: ["jest ranny", "jest ranna", "sa ranni", "ktos ranny", "zraniony", "zraniona", "zranil*", "obrazen*", "krwawi",
      "nieprzytomn*", "niebezpieczn*", "pozar*", "pali sie", "wypadek", "wypadku", "wypadki"],
    ro: ["ranit", "ranita", "raniti", "accident", "accidentat*", "sangereaza", "inconstient*", "pericol", "periculos",
      "periculoasa", "periculoase", "incendiu", "luat foc", "este foc", "urgenta"],
    lv: ["ievainot*", "savainoj*", "trauma", "traumu", "asino", "bez samanas", "bistam*", "briesmas", "nedross*",
      "ugunsgrek*", "avarij*", "nelaimes gadijum*", "arkartas"],
  }],
  ["handoff", {
    en: ["to a human", "with a human", "want a human", "need a human", "real human", "real person", "to a person", "with a person", "talk to someone",
      "speak to someone", "speak with someone", "talk to somebody", "speak to a coordinator", "talk to a coordinator",
      "speak to my coordinator", "talk to my coordinator", "call me back"],
    nl: ["een mens", "echt persoon", "echte persoon", "iemand spreken", "met iemand praten", "met iemand spreken",
      "een medewerker spreken", "mijn coordinator spreken", "bel me terug", "bel mij terug"],
    pl: ["z czlowiekiem", "z prawdziwa osoba", "z kims porozmawiac", "porozmawiac z kims", "rozmawiac z kims", "z konsultantem",
      "z koordynatorem", "oddzwon*"],
    ro: ["cu un om", "cu o persoana", "vorbesc cu cineva", "vorbi cu cineva", "cu un coordonator", "cu coordonatorul", "sunati ma"],
    lv: ["ar cilveku", "ar istu cilveku", "runat ar kadu", "ar kadu runat", "parunat ar kadu", "ar koordinatoru", "piezvaniet man"],
  }],
  ["complaint", {
    en: ["complaint", "complaints", "complain", "complaining", "unfair", "unfairly", "harass*", "discriminat*", "bullied",
      "bullying", "bully", "mistreat*", "treated badly", "racist", "abused", "abusive"],
    nl: ["klacht", "klachten", "klagen", "oneerlijk*", "intimidatie", "geintimideerd", "discriminatie", "gediscrimineerd",
      "gepest", "pesten", "slecht behandeld", "racistisch"],
    pl: ["skarg*", "zazalen*", "niesprawiedliw*", "molestowan*", "mobbing", "dyskrymin*", "zle traktowan*", "rasist*"],
    ro: ["plangere", "plangeri", "reclamatie", "reclamatii", "ma plang", "nedrept*", "nedreapt*", "hartuire", "hartuit*",
      "discriminare", "discriminat*", "tratat urat", "abuz*", "rasist*"],
    lv: ["sudzib*", "sudzet*", "netaisnig*", "diskrimin*", "pazemo*", "mobings", "slikti izturas", "rasist*"],
  }],
  ["sick", {
    en: ["sick", "ill", "unwell", "not feeling well", "feeling unwell", "flu", "fever", "call in sick"],
    nl: ["ziek", "zieke", "ziekte", "ziekmelden", "ziekmelding", "ziekgemeld", "ziekenhuis", "griep", "koorts",
      "voel me niet lekker", "voel mij niet lekker"],
    pl: ["chory", "chora", "choruje", "chorob*", "grype", "grypa", "goraczk*", "na l4", "mam l4", "zwolnienie lekarskie",
      "zle sie czuje"],
    ro: ["bolnav", "bolnava", "bolnavi", "boala", "ma simt rau", "concediu medical", "concediu de boala", "febra", "gripa",
      "raceala"],
    lv: ["slims", "slima", "slimo", "saslim*", "slimib*", "jutos slikti", "slikti jutos", "gripa", "drudzis"],
  }],
  ["pay", {
    en: ["not been paid", "not paid", "havent been paid", "haven t been paid", "didnt get paid", "didn t get paid",
      "wasnt paid", "wasn t paid", "unpaid", "underpaid", "missing hours", "hours missing", "hours are missing",
      "wrong hours", "hours are wrong", "missing pay", "missing wages", "missing money", "money is missing", "wrong pay",
      "pay is wrong", "salary is wrong", "wage is wrong", "paid too little", "deduction", "deductions", "deducted"],
    nl: ["niet betaald", "niet uitbetaald", "te weinig betaald", "te weinig loon", "uren missen", "missen uren", "missende uren",
      "ontbrekende uren", "uren ontbreken", "verkeerde uren", "loon klopt niet", "salaris klopt niet", "uren kloppen niet",
      "inhouding", "inhoudingen", "ingehouden"],
    pl: ["nie zaplacil*", "nie zaplacon*", "nie dostalem wyplaty", "nie dostalam wyplaty", "nie dostalem pensji",
      "nie dostalam pensji", "brakuje godzin", "brak godzin", "brak wyplaty", "zle godziny", "zla wyplata", "za malo zaplac*",
      "potracen*", "potracil*"],
    ro: ["nu am fost platit*", "nu mi au platit", "nu am primit salariul", "nu am primit banii", "lipsesc ore", "ore lipsa",
      "ore gresite", "salariul este gresit", "salariu gresit", "bani lipsa", "retiner*"],
    lv: ["nav samaksat*", "nav izmaksat*", "neizmaksat*", "nesamaksat*", "trukst stund*", "nepareizas stundas",
      "nepareiza alga", "ieturejum*", "ieturet*"],
  }],
];

// Common phrases whose words look like an escalation but mean something else. They are removed before matching.
const LOOK_ALIKES: readonly RegExp[] = [
  / per ongeluk /gu, // NL "by accident"
  / by accident /gu,
  / sick of /gu, // EN "fed up with"
  / cu urgenta /gu, // RO "urgently"
  / rann\p{L}* zmian\p{L}* /gu, // PL "morning shift"
  / unpaid leave /gu, // a leave question, not a pay problem
];

// Model intent checks (the model's English topic, underscores read as spaces) and the SUP the model names.
const INTENT_TOPICS: ReadonlyArray<[EscalationTopic, RegExp, string | null]> = [
  ["safety", /\b(injur\w*|hurt|danger\w*|unsafe|fire|emergenc\w*|accident\w*)\b/u, "SUP-12"],
  ["complaint", /\b(complain\w*|unfair\w*|harass\w*|discriminat\w*|bull(y|ied|ying)|mistreat\w*)\b/u, "SUP-10"],
  ["sick", /\b(sick\w*|ill|illness|unwell|absence|absent)\b/u, null],
  ["pay", /\b(pay ?dispute|missing (pay|hours|wages?|salary)|unpaid(?! leave)|underpaid|wrong (pay|hours|amount)|not paid|deductions?|salary|wages?|pay ?rate|hourly ?rate)\b/u, "SUP-02"],
];

function fold(text: string): string {
  const folded = text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/ł/gu, "l")
    .replace(/Ł/gu, "L")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return ` ${folded} `;
}

function hasTerm(folded: string, terms: readonly string[]): boolean {
  return terms.some((t) => (t.endsWith("*") ? folded.includes(` ${t.slice(0, -1)}`) : folded.includes(` ${t} `)));
}

export function workerTextTopic(text: string): EscalationTopic | null {
  let folded = fold(text);
  for (const phrase of LOOK_ALIKES) folded = folded.replace(phrase, " ");
  for (const [topic, byLanguage] of TOPIC_TERMS) {
    if (Object.values(byLanguage).some((terms) => hasTerm(folded, terms))) return topic;
  }
  return null;
}

function proposalTopic(p: ModelProposal): EscalationTopic | null {
  const intent = String(p.canonical_english_intent ?? "").toLowerCase().replace(/_/g, " ");
  for (const [topic, pattern, sup] of INTENT_TOPICS) {
    if (pattern.test(intent) || (sup !== null && p.case_sup_id === sup)) return topic;
  }
  return null;
}

// Fixed, code-owned notices: never model text. Synthetic wording until the policy owner approves it.
const NOTICES: Readonly<Record<WorkerNotice["kind"], Readonly<Record<SupportedWorkerLanguage, string>>>> = {
  unknown: {
    en: "[SYNTHETIC] I don't know the answer to this. A colleague from the office will reply to you here.",
    nl: "[SYNTHETIC] Ik weet het antwoord hierop niet. Een collega van kantoor antwoordt je hier.",
    pl: "[SYNTHETIC] Nie znam odpowiedzi na to pytanie. Odpowie Ci tutaj osoba z biura.",
    ro: "[SYNTHETIC] Nu știu răspunsul la această întrebare. Un coleg de la birou îți va răspunde aici.",
    lv: "[SYNTHETIC] Es nezinu atbildi uz šo jautājumu. Kolēģis no biroja jums atbildēs šeit.",
    bg: "[SYNTHETIC] Не знам отговора на този въпрос. Колега от офиса ще ви отговори тук.",
    uk: "[SYNTHETIC] Я не знаю відповіді на це питання. Колега з офісу відповість вам тут.",
  },
  handoff: {
    en: "[SYNTHETIC] A colleague from the office will reply to you here.",
    nl: "[SYNTHETIC] Een collega van kantoor antwoordt je hier.",
    pl: "[SYNTHETIC] Odpowie Ci tutaj osoba z biura.",
    ro: "[SYNTHETIC] Un coleg de la birou îți va răspunde aici.",
    lv: "[SYNTHETIC] Kolēģis no biroja jums atbildēs šeit.",
    bg: "[SYNTHETIC] Колега от офиса ще ви отговори тук.",
    uk: "[SYNTHETIC] Колега з офісу відповість вам тут.",
  },
};

function asLanguage(value: unknown): SupportedWorkerLanguage | null {
  return typeof value === "string" && (SUPPORTED_WORKER_LANGUAGES as readonly string[]).includes(value)
    ? (value as SupportedWorkerLanguage)
    : null;
}

function notice(kind: WorkerNotice["kind"], language: SupportedWorkerLanguage): WorkerNotice {
  return { kind, language, text: NOTICES[kind][language] };
}

/** One approved, current card per intent + language + environment (I5), the same eligibility as the fixed router. */
function eligible(card: PlannerCard, env: Environment, utcDay: string): boolean {
  return card.environment === env && card.status === "approved" && !!card.approved_by?.trim() && card.synthetic &&
    card.is_current !== false && cardIsCurrent(card, utcDay);
}

// A clarification goes only to a queue where one fact lets a person act: not intake (no owner for the fact yet),
// not safety (safety never waits for an answer). PR #44 blocker 4.
const ACTIONABLE_QUEUES: ReadonlySet<CaseQueue> = new Set(["operations", "payroll", "restricted_welfare"]);

function supRoute(sup: unknown): CaseRoute | null {
  return typeof sup === "string" && Object.hasOwn(SUP_ROUTES, sup) ? SUP_ROUTES[sup]! : null;
}

/**
 * The improvement-queue entry for a plan, tied to the case that took the question (PR #44 blocker 5b). Only a
 * human_case plan carries an entry; the caller passes the case it created, and an entry without a case is refused.
 */
export function improvementEntryFor(plan: TurnPlan, ids: Omit<ImprovementQueueInput, "draft">): ImprovementQueueInput | null {
  if (plan.kind !== "human_case" || !plan.improvement) return null;
  if (typeof ids.case_id !== "string" || !ids.case_id.trim()) {
    throw new Error("an improvement entry needs the case that took the question");
  }
  return { ...ids, draft: plan.improvement };
}

export async function planWorkerTurn(input: PlanTurnInput, provider?: ModelProvider | null): Promise<TurnPlan> {
  const question = input.raw_worker_text;
  const knownLanguage = asLanguage(input.conversation_locale);
  const utcDay = input.now.toISOString().slice(0, 10);
  const caseFor = (
    reason: CaseReason,
    r: CaseRoute,
    n: WorkerNotice | null,
    improvement: ImprovementDraft | null,
    model_invoked: boolean,
  ): TurnPlan => ({
    kind: "human_case",
    reason,
    route: r,
    question_verbatim: question,
    worker_notice: n,
    // An identifier is never copied into the improvement queue (the same check the store applies).
    improvement: improvement && !identifierShaped(improvement.question) ? improvement : null,
    model_invoked,
  });
  const escalate = (topic: EscalationTopic, language: SupportedWorkerLanguage, model_invoked: boolean): TurnPlan =>
    caseFor(topic, ESCALATION_ROUTES[topic], topic === "safety" ? null : notice("handoff", language), null, model_invoked);

  // 1. Fixed topic checks on the worker's own words. The model is never asked.
  const textTopic = workerTextTopic(question);
  if (textTopic) return escalate(textTopic, knownLanguage ?? "en", false);

  // 2. The existing guard, shown only the English cards that may be sent: approved, current version, this environment,
  //    within their dates (I5). The tap checks the model's raw output shape before the guard reads it (blocker 6):
  //    null means the model is unavailable; anything else that is not a valid proposal is malformed output.
  let seen: ModelProposal | null = null;
  let malformed = false;
  const tap: ModelProvider | null = provider
    ? {
        name: provider.name,
        async propose(p) {
          let raw: unknown;
          try {
            raw = await provider.propose(p);
          } catch (err) {
            if (err instanceof MalformedModelOutputError) malformed = true;
            throw err;
          }
          if (raw === null || raw === undefined) return null;
          seen = parseProposal(raw);
          if (!seen) malformed = true;
          return seen;
        },
      }
    : null;
  const decision = await evaluateWithModelGuardrails(
    {
      raw_worker_text: question,
      automation: input.automation,
      kill_switch_enabled: input.kill_switch_enabled,
      approved_english_cards: input.cards.filter((c) => c.locale === "en" && eligible(c, input.environment, utcDay)),
    },
    tap,
  );
  const proposal = seen as ModelProposal | null;
  const language = asLanguage(proposal?.detected_language) ?? knownLanguage ?? "en";
  const catalogCard = (id: unknown) =>
    typeof id === "string" ? input.cards.find((c) => c.card_id === id && c.environment === input.environment) : undefined;
  const improvement = (reason: ImprovementReason, nearMiss: string | null): ImprovementDraft => ({
    question,
    language: asLanguage(proposal?.detected_language) ?? "unknown",
    near_miss_card_id: nearMiss,
    reason,
  });
  const unknownCase = (reason: ImprovementReason, r: CaseRoute, nearMiss: string | null) =>
    caseFor(reason, r, notice("unknown", language), improvement(reason, nearMiss), true);
  // Two approved cards: the bot sends neither until one is retired. The worker is told a colleague will reply
  // (a handover notice, not an answer). PR #44 blocker 3.
  const conflictCase = (nearMiss: string | null) =>
    caseFor("conflict", CONFLICT, notice("handoff", language), improvement("conflict", nearMiss), true);

  // Malformed output: the unknown path, never a guess from it.
  if (malformed) return unknownCase("rejected_model_output", INTAKE, null);

  switch (decision.outcome) {
    case "bypass_safety":
      return escalate("safety", language, false);
    case "bypass_human_handoff":
      return escalate("handoff", language, false);
    case "bypass_sensitive_pii":
      return caseFor("sensitive_identifier", INTAKE, notice("handoff", language), null, false);
    case "bypass_automation_disabled":
      // Staff already holds the conversation: the bot stays silent. Kill switch off: tell the worker a person replies.
      return caseFor("automation_off", INTAKE, input.automation === "human" ? null : notice("handoff", language), null, false);
    case "fallback_intake": {
      if (decision.reason === "model_offline") {
        return caseFor("model_offline", INTAKE, notice("handoff", language), null, decision.model_invoked);
      }
      const topic = proposal ? proposalTopic(proposal) : null;
      if (topic) return escalate(topic, language, true);
      const nearMiss = catalogCard(proposal?.cited_card_id)?.card_id ?? null;
      if (decision.reason === "conflicting_faq_cards") return conflictCase(nearMiss);
      const rejected = decision.reason === "unsafe_reply_content" || decision.reason === "invalid_tool" ||
        decision.reason === "invalid_language";
      return unknownCase(rejected ? "rejected_model_output" : "no_card_match", INTAKE, nearMiss);
    }
    case "accepted_proposal":
      break;
  }

  const p = decision.proposal;
  const topic = proposalTopic(p);
  if (topic) return escalate(topic, language, true);

  if (p.proposed_tool === "answer_faq") {
    const cited = catalogCard(p.cited_card_id);
    if (!cited) return unknownCase("no_card_match", INTAKE, null);
    const inLanguage = input.cards.filter(
      (c) => c.environment === input.environment && c.intent === cited.intent && c.locale === language && c.is_current !== false,
    );
    const approved = inLanguage.filter((c) => eligible(c, input.environment, utcDay));
    // The card's own topic queue (faq_cards.fallback_queue), else the queue of its SUP ID.
    const topicRoute = supRoute(cited.sup_id) ?? INTAKE;
    const fallbackRoute = cited.fallback_queue
      ? route(topicRoute.sup_id, cited.fallback_queue, topicRoute.severity)
      : topicRoute;
    if (approved.length === 1) {
      const [card] = approved;
      return { kind: "answer_card", card: { card_id: card!.card_id, version: card!.version, locale: card!.locale }, provider: decision.provider };
    }
    if (approved.length > 1) return conflictCase(cited.card_id);
    const draft = inLanguage.find((c) => c.status === "draft");
    if (draft) return unknownCase("draft_language", fallbackRoute, draft.card_id);
    return unknownCase("no_card_in_language", fallbackRoute, cited.card_id);
  }

  const modelRoute = supRoute(p.case_sup_id) ?? INTAKE;
  if (p.proposed_tool === "ask_follow_up") {
    if (!Number.isSafeInteger(input.follow_ups_asked) || input.follow_ups_asked !== 0) {
      return unknownCase("second_clarification", modelRoute, null);
    }
    // Ask only when ONE fact lets a person act: one question, a named actionable queue, and the action the person
    // takes once the fact arrives (the model's case summary). Otherwise open the case straight away.
    const q = decision.send_text ?? "";
    const oneQuestion = !/[\r\n]/u.test(q) && (q.match(/\?/gu) ?? []).length === 1 && q.trimEnd().endsWith("?");
    const action = typeof p.case_english_summary === "string" ? p.case_english_summary.trim() : "";
    const actionable = supRoute(p.case_sup_id) !== null && ACTIONABLE_QUEUES.has(modelRoute.queue) && action !== "" &&
      Array.from(action).length <= 280 && !identifierShaped(action);
    if (!oneQuestion || !actionable) return unknownCase("no_card_match", modelRoute, null);
    return { kind: "ask_clarification", question: q.trim(), language, for_route: modelRoute, provider: decision.provider };
  }

  // create_case: Qwen does not know. The model may pick the human queue; code checked its SUP ID.
  return unknownCase("no_card_match", modelRoute, catalogCard(p.cited_card_id)?.card_id ?? null);
}
