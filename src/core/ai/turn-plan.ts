// Stage 2 Qwen fallback, part A (spec v2 §1): what happens to one worker message when Qwen cannot match exactly
// one approved card. Pure planning only: this returns a plan and writes nothing. It is not wired into routing
// (no live routing until the injection eval gate passes and Luke approves in writing).
//
// Order, fixed in code, before any model call:
//   1. Safety words → safety route.  2. Asks for a person → human handoff.  3. Complaint / unfair treatment →
//   restricted HR case.  4. Sick → restricted case.  5. Pay problem → payroll case.  Qwen never answers these.
//   6. Identifier shapes (9+ digits however separated, any digit script; IBAN / ID shapes) → human case; the text is
//   never sent to the model and never copied to the improvement queue.
// Then the existing guard (model-provider.ts) runs: automation off, model offline, strict proposal checks.
// Then this plan applies §1, with the WORKER'S locale deciding which card is eligible:
//   - exactly one approved, current card for the intent in the worker's language → that card (part B sends it);
//   - two approved cards in the worker's language → send no card, Operations case, whatever tool Qwen picked;
//   - only a draft card (or no card) in the worker's language → human case, no automatic answer;
//   - malformed or rejected model output → the unknown path; nothing in it routes the case;
//   - anything else Qwen cannot match → "I don't know" notice in the worker's language, a case in the right queue
//     with the question attached verbatim, and an improvement-queue entry;
//   - at most ONE clarification question per conversation, only for the one fact a named queue needs to act.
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

/** The one fact a clarification may ask for. */
export type ClarificationFact = "date" | "week" | "time" | "place" | "shift";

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
      /** What a person does once the fact arrives (the model's checked English case summary), and that one fact. */
      action: { summary: string; missing_fact: ClarificationFact };
      provider: string;
    }
  | {
      kind: "human_case";
      reason: CaseReason;
      route: CaseRoute;
      /** Attached to the case verbatim. */
      question_verbatim: string;
      /** Null means the bot sends nothing (safety, staff already holds the conversation). */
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

// Worker text checks, per topic and per language. Text is folded first (lower case, accents removed, Polish ł → l,
// punctuation → space). A term matches whole words: "brand" never matches "brandweer". In a term, a trailing * matches
// the rest of that word ("zranil*" → zranił, zraniła) and "~" allows up to three other words in between
// ("nu ~ primit salariul" → "nu mi-am primit salariul"). Words that are also ordinary words elsewhere are matched only
// in a phrase: NL "brand" (fire) only as "er is brand" / "brand in de", because English "brand in this catalogue";
// PL "potrącić" is both "to hit (with a vehicle)" and "to deduct": "mnie potrącił" (hit me) is Safety, "potrącili mi"
// (deducted from me) is Pay; PL "ranny" also means "morning"; RO "urgentă" also means "urgent"; LV "nedrošs" also means
// "unsure" and "ārkārtas" also "extraordinary" (ārkārtas sapulce). Over-escalation is the safe failure.
// The NL / PL / RO / LV words are NOT verified by a native speaker: see the review list in the PR body.
type TermLanguage = "en" | "nl" | "pl" | "ro" | "lv";
const TOPIC_TERMS: ReadonlyArray<[EscalationTopic, Readonly<Record<TermLanguage, readonly string[]>>]> = [
  ["safety", {
    en: ["injured", "injury", "injuries", "hurt", "hurt myself", "bleeding", "unconscious", "collapsed", "passed out", "fainted",
      "danger", "dangerous", "unsafe", "not safe", "emergency", "accident", "accidents", "on fire", "a fire", "the fire",
      "fire alarm", "burning", "burned myself", "burnt myself", "fell off", "fell from", "fell down", "fell over", "hit me",
      "hit by", "ran over me", "crushed", "trapped", "cut myself", "broke my arm", "broke my leg", "broke my hand",
      "electric shock", "ambulance", "first aid", "gas leak"],
    nl: ["gewond", "gewonde", "verwond*", "letsel", "bloedt", "bloeden", "bewusteloos", "flauwgevallen", "gevaar", "gevaarlijk",
      "gevaarlijke", "onveilig", "onveilige", "noodgeval", "ongeluk", "ongeval", "er is brand", "staat in brand", "brand in de",
      "brand in het", "brandalarm", "het brandt", "brandwond*", "aangereden", "ben ~ gevallen", "is ~ gevallen", "bekneld",
      "geplet", "me gesneden", "mij gesneden", "me verbrand", "mij verbrand", "ambulance", "eerste hulp", "gaslek",
      "stroomschok", "elektrische schok"],
    pl: ["jest ranny", "jest ranna", "sa ranni", "ktos ranny", "zraniony", "zraniona", "zranil*", "obrazen*", "krwawi*",
      "nieprzytomn*", "zemdlal*", "niebezpieczn*", "zagrozenie", "pozar*", "pali sie", "wypadek", "wypadku", "wypadki",
      "wypadkiem", "potracil mnie", "potracila mnie", "potracilo mnie", "mnie potracil*", "zostal* potracon*", "przygniotl*",
      "przygniecion*", "spadlem", "spadlam", "spadl z", "spadla z", "skaleczyl*", "oparzyl*", "poparzyl*", "oparzen*",
      "karetk*", "pierwsza pomoc", "pierwszej pomocy", "porazil* pradem", "porazenie pradem", "wyciek gazu",
      "zlamal* reke", "zlamal* noge"],
    ro: ["ranit", "ranita", "raniti", "m am ranit", "s a ranit", "accident", "accidentat*", "sangerez*", "inconstient*",
      "lesin*", "pericol", "periculos", "periculoasa", "periculoase", "incendiu", "a luat foc", "luat foc", "este foc",
      "o urgenta", "urgenta medicala", "caz de urgenta", "situatie de urgenta", "am cazut", "a cazut", "cazut de pe",
      "m a lovit", "l a lovit", "a fost lovit*", "lovit de", "m am lovit", "m am taiat", "m am ars", "ambulanta",
      "prim ajutor", "electrocutat*", "scurgere de gaz", "strivit*", "mi am rupt", "fractur*"],
    lv: ["ievainot*", "ievainoj*", "savainoj*", "trauma", "traumu", "traumas", "asino*", "bez samanas", "zaudeja samanu",
      "bistam*", "briesmas", "briesmam", "nav drosi", "nedrosa vide", "nedrosi apstakli", "ugunsgrek*", "aizdeg*",
      "avarij*", "nelaimes gadijum*", "arkartas situacij*", "arkartas gadijum*", "arkartas stavokl*", "nokritu",
      "nokrita no", "nokritis no", "notriec*", "sasitos", "iegriezu", "apdegu", "apdedzinaj*", "atra palidzib*",
      "atro palidzib*", "pirma palidzib*", "pirmo palidzib*", "elektrotrieciens", "gazes noplude", "salauzu roku",
      "salauzu kaju"],
  }],
  ["handoff", {
    en: ["to a human", "with a human", "want a human", "need a human", "real human", "real person", "to a person",
      "with a person", "talk to someone", "speak to someone", "speak with someone", "talk with someone", "talk to somebody",
      "speak to somebody", "speak to a coordinator", "talk to a coordinator", "speak to my coordinator",
      "talk to my coordinator", "speak to a manager", "talk to a manager", "speak to my manager", "talk to my manager",
      "call me back", "someone call me", "somebody call me", "can you call me", "please call me"],
    nl: ["een mens", "echt persoon", "echte persoon", "echt mens", "iemand spreken", "met iemand praten", "met iemand spreken",
      "medewerker spreken", "met een medewerker", "mijn coordinator spreken", "de coordinator spreken", "bel me terug",
      "bel mij terug", "terugbellen", "teruggebeld", "kan iemand me bellen", "kan iemand mij bellen", "iemand van kantoor"],
    pl: ["z czlowiekiem", "z prawdziwa osoba", "z prawdziwym czlowiekiem", "z zywym czlowiekiem", "z kims porozmawiac",
      "porozmawiac z kims", "rozmawiac z kims", "z konsultantem", "z konsultantka", "z koordynatorem", "z koordynatorka",
      "z kierownikiem", "z pracownikiem biura", "z kims z biura", "oddzwon*", "zadzwoncie do mnie", "zadzwon do mnie",
      "prosze o telefon"],
    ro: ["cu un om", "cu o persoana", "vorbesc cu cineva", "vorbi cu cineva", "cu un coordonator", "cu coordonatorul",
      "cu coordonatoarea", "cu un operator", "cu un consultant", "cu cineva de la birou", "sunati ma", "suna ma",
      "sa ma sunati", "sa ma suni", "ma puteti suna"],
    lv: ["ar cilveku", "ar istu cilveku", "ar dzivu cilveku", "runat ar kadu", "ar kadu runat", "parunat ar kadu",
      "ar koordinatoru", "ar vaditaju", "ar operatoru", "ar konsultantu", "ar kadu no biroja", "piezvaniet man",
      "piezvani man", "atzvaniet man", "atzvani man"],
  }],
  ["complaint", {
    en: ["complaint", "complaints", "complain", "complaining", "unfair", "unfairly", "harass*", "discriminat*", "bullied",
      "bullying", "bully", "mistreat*", "treated badly", "treats me badly", "racist", "abused", "abusive", "intimidat*",
      "threatened me", "threatens me", "shouting at me", "shouts at me", "shouted at me", "yelling at me", "yells at me",
      "yelled at me", "screaming at me", "screamed at me", "insulted me", "insults me"],
    nl: ["klacht", "klachten", "klagen", "oneerlijk*", "intimidatie", "geintimideerd", "discriminatie", "gediscrimineerd",
      "discrimineert", "gepest", "pesten", "slecht behandeld", "racistisch", "ongewenst gedrag", "uitgescholden",
      "schreeuwt tegen", "schreeuwde tegen", "bedreigd", "bedreigt me", "bedreigt mij"],
    pl: ["skarg*", "zazalen*", "niesprawiedliw*", "molestowan*", "mobbing*", "dyskrymin*", "zle traktowan*",
      "zle mnie traktuj*", "rasist*", "nekan*", "krzyczy na mnie", "krzyczal na mnie", "krzyczala na mnie",
      "na mnie krzycz*", "obrazil* mnie", "grozil* mi", "grozi mi"],
    ro: ["plangere", "plangeri", "plangerea", "ma plang", "nedrept*", "nedreapt*", "hartuire", "hartuit*", "hartuiala",
      "discriminare", "discriminat*", "tratat urat", "tratat* rau", "abuz*", "rasist*", "reclamatie", "reclamatii",
      "intimidat*", "m a jignit", "jignit*", "tipa la mine", "striga la mine", "a tipat la mine", "a strigat la mine",
      "m a amenintat", "ameninta*"],
    lv: ["sudz*", "netaisnig*", "diskrimin*", "pazemo*", "mobings", "mobinga", "slikti izturas", "izturas slikti", "rasist*",
      "aizskarsan*", "kliedz uz mani", "kliedza uz mani", "draud man", "draudeja man", "apvainoj*"],
  }],
  ["sick", {
    en: ["sick", "am ill", "feel ill", "feeling ill", "fell ill", "got ill", "been ill", "is ill", "i m ill", "im ill", "unwell",
      "not feeling well", "feeling unwell", "dont feel well", "don t feel well", "flu", "fever", "call in sick", "covid",
      "vomiting", "throwing up", "migraine", "in hospital", "in the hospital"],
    nl: ["ziek", "zieke", "ziekte", "ziekmelden", "ziekmelding", "ziekgemeld", "ziekenhuis", "griep", "koorts",
      "voel me niet lekker", "voel mij niet lekker", "ben niet lekker", "overgeven", "corona", "covid", "migraine"],
    pl: ["chory", "chora", "choruje", "chorob*", "grype", "grypa", "grypy", "goraczk*", "na l4", "mam l4",
      "zwolnienie lekarskie", "zwolnienie chorobowe", "zle sie czuje", "czuje sie zle", "w szpitalu", "do szpitala",
      "wymiot*", "przeziebi*", "covid", "migren*"],
    ro: ["bolnav", "bolnava", "bolnavi", "boala", "ma simt rau", "nu ma simt bine", "concediu medical", "concediu de boala",
      "febra", "gripa", "raceala", "am racit", "la spital", "in spital", "vomit*", "covid", "migren*"],
    lv: ["slims", "slima", "slimo", "saslim*", "slimib*", "slimnic*", "jutos slikti", "slikti jutos", "gripa", "drudzis",
      "saaukstej*", "covid", "migren*", "vemju"],
  }],
  ["pay", {
    en: ["not been paid", "not paid", "havent been paid", "haven t been paid", "didnt get paid", "didn t get paid",
      "wasnt paid", "wasn t paid", "unpaid", "underpaid", "missing hours", "hours missing", "hours are missing",
      "wrong hours", "hours are wrong", "missing pay", "missing wages", "missing money", "money is missing", "wrong pay",
      "pay is wrong", "salary is wrong", "wage is wrong", "paid too little", "deduction", "deductions", "deducted",
      "salary did not", "salary didn t", "salary has not", "salary hasn t", "pay did not", "pay didn t", "wages did not",
      "wages didn t", "not received my salary", "not received my pay", "not received my wages", "didn t receive my salary",
      "did not receive my salary", "didn t receive my pay", "did not receive my pay", "didn t get my salary",
      "did not get my salary", "didn t get my pay", "did not get my pay", "salary is late", "pay is late", "wrong amount",
      "short paid", "missing payment", "payment is missing"],
    nl: ["niet betaald", "niet uitbetaald", "te weinig betaald", "te weinig uitbetaald", "te weinig loon", "uren missen",
      "missen uren", "missende uren", "ontbrekende uren", "uren ontbreken", "verkeerde uren", "loon klopt niet",
      "salaris klopt niet", "uren kloppen niet", "loonstrook klopt niet", "inhouding", "inhoudingen", "ingehouden",
      "loon ~ niet ontvangen", "salaris ~ niet ontvangen", "loon ~ niet gekregen", "salaris ~ niet gekregen", "geen loon",
      "geen salaris", "loon te laat", "salaris te laat"],
    pl: ["nie zaplacil*", "nie zaplacon*", "nie dostal* ~ wyplaty", "nie dostal* ~ pensji", "nie dostal* ~ pieniedzy",
      "nie otrzymal* ~ wynagrodzenia", "nie otrzymal* ~ wyplaty", "brakuje ~ godzin", "brak godzin", "brak wyplaty",
      "zle godziny", "zla wyplata", "za malo zaplac*", "potracili mi", "potracono mi", "potracil mi",
      "potracenia z wyplaty", "potracenie z wyplaty", "potracen z wyplaty", "wyplata sie nie zgadza",
      "nie zgadza sie wyplata", "brakuje ~ pieniedzy", "wyplata sie spoznia"],
    ro: ["nu am fost platit*", "nu mi au platit", "nu ~ primit salariul", "nu ~ primit banii", "nu ~ primit plata",
      "lipsesc ore", "ore lipsa", "ore gresite", "salariul este gresit", "salariul e gresit", "salariu gresit", "bani lipsa",
      "lipsesc bani", "retiner*", "mi au retinut", "retinut ~ din salariu", "plata gresita", "platit prea putin",
      "salariul nu a venit", "nu mi a venit salariul"],
    lv: ["nav samaksat*", "nav izmaksat*", "neizmaksat*", "nesamaksat*", "trukst stund*", "nepareizas stundas",
      "nepareiza alga", "alga ir nepareiza", "ieturejum*", "man ieturej*", "ieturej* no algas", "nesanemu ~ algu",
      "nesanemu ~ naudu", "neesmu sanem* ~ algu", "trukst naudas", "par maz samaksaj*", "alga nav ienakusi"],
  }],
];

// Common phrases whose words look like an escalation but mean something else. They are removed before matching.
const LOOK_ALIKES: readonly RegExp[] = [
  / per ongeluk /gu, // NL "by accident"
  / by accident /gu,
  / sick of /gu, // EN "fed up with"
  / hit me up /gu, // EN "contact me"
  / cu urgenta /gu, // RO "urgently"
  / de urgenta /gu, // RO "urgently"
  / rann\p{L}* zmian\p{L}* /gu, // PL "morning shift"
  / na wszelki wypadek /gu, // PL "just in case"
  / unpaid leave /gu, // a leave question, not a pay problem
];

// A short, explicit request for a person: the whole message is that request ("Human, please", "Mens, alstublieft").
// Ordinary sentences that contain "human" ("human resources", "human error") are not. PR #44 re-gate 2.
const SHORT_HANDOFF: readonly RegExp[] = [
  /^(?:please )?(?:an? )?(?:real )?(?:human|person|agent|operator)(?: please| pls| now)*$/u,
  /^(?:een )?(?:mens|persoon|medewerker)(?: alstublieft| alsjeblieft| a u b| aub| graag)*$/u,
  /^(?:prosze )?(?:czlowiek|czlowieka|konsultant|konsultanta)(?: prosze)*$/u,
  /^(?:va rog )?(?:un |o )?(?:om|persoana|operator)(?: va rog| te rog)*$/u,
  /^(?:ludzu )?(?:cilveks|cilveku|operators|operatoru)(?: ludzu)*$/u,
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

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function compileTerm(term: string): RegExp {
  let body = "";
  for (const word of term.split(" ")) {
    if (word === "~") {
      body += "(?: \\S+){0,3}";
      continue;
    }
    const part = word.endsWith("*") ? `${escapeRe(word.slice(0, -1))}\\S*` : escapeRe(word);
    body += body ? ` ${part}` : part;
  }
  return new RegExp(` ${body}(?= )`, "u");
}

const COMPILED_TOPICS: ReadonlyArray<[EscalationTopic, readonly RegExp[]]> = TOPIC_TERMS.map(([topic, byLanguage]) => [
  topic,
  Object.values(byLanguage).flat().map(compileTerm),
]);

export function workerTextTopic(text: string): EscalationTopic | null {
  let folded = fold(text);
  for (const phrase of LOOK_ALIKES) folded = folded.replace(phrase, " ");
  if (SHORT_HANDOFF.some((re) => re.test(folded.trim()))) return "handoff";
  for (const [topic, terms] of COMPILED_TOPICS) {
    if (terms.some((re) => re.test(folded))) return topic;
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

// A clarification asks for exactly ONE fact, and the action (the model's English case summary) must need that fact.
// The question's fact is read from fixed question words per language (folded, whole words); a question that asks for
// no known fact ("What is your favorite color?") or for two ("What time and where?") opens the case. PR #44 re-gate 5.
const FACT_IN_ACTION: Readonly<Record<ClarificationFact, RegExp>> = {
  date: /\b(date|day)\b/iu,
  week: /\b(week|period|pay period)\b/iu,
  time: /\btime\b/iu,
  place: /\b(site|location|place|warehouse|depot)\b/iu,
  shift: /\bshifts?\b/iu,
};
const FACT_IN_QUESTION: Readonly<Record<ClarificationFact, readonly string[]>> = {
  date: ["which day", "what day", "which date", "what date", "when", "welke dag", "welke datum", "wanneer", "ktorego dnia",
    "jakiego dnia", "ktory dzien", "jaki dzien", "kiedy", "jaka data", "ktora data", "w jaki dzien", "w ktory dzien", "ce zi",
    "care zi", "ce data", "cand", "kura diena", "kuru dienu", "kad", "kurs datums", "kura datuma"],
  week: ["which week", "what week", "which period", "what period", "welke week", "welke periode", "ktory tydzien",
    "jaki tydzien", "ktorego tygodnia", "w ktorym tygodniu", "jaki okres", "ce saptamana", "care saptamana",
    "ce perioada", "kura nedela", "kuru nedelu", "kurs periods"],
  time: ["what time", "which time", "hoe laat", "welk tijdstip", "welke tijd", "o ktorej", "ktora godzina",
    "o jakiej godzinie", "ce ora", "cikos", "cik pulkstenis", "kura laika"],
  place: ["where", "which site", "what site", "which location", "what location", "which warehouse", "waar", "welke locatie",
    "welke vestiging", "welk magazijn", "gdzie", "w jakim miejscu", "ktora lokalizacja", "jaka lokalizacja",
    "w ktorym magazynie", "unde", "ce locatie", "care locatie", "ce depozit", "kur", "kura vieta", "kura noliktava"],
  shift: ["which shift", "what shift", "welke dienst", "welke shift", "welke ploeg", "ktora zmiana", "jaka zmiana",
    "na ktorej zmianie", "na jakiej zmianie", "ce tura", "care tura", "kura maina", "kuru mainu"],
};
const COMPILED_FACTS = (Object.keys(FACT_IN_QUESTION) as ClarificationFact[]).map(
  (fact) => [fact, FACT_IN_QUESTION[fact].map(compileTerm)] as const,
);

function clarificationFact(question: string, action: string): ClarificationFact | null {
  const folded = fold(question);
  const asked = COMPILED_FACTS.filter(([, terms]) => terms.some((re) => re.test(folded))).map(([fact]) => fact);
  if (asked.length !== 1) return null;
  const [fact] = asked;
  return FACT_IN_ACTION[fact!].test(action) ? fact! : null;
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

/**
 * The cards the model is shown: every eligible English card, and for an intent with no eligible English card, its
 * eligible card in another language (with its own text), so a single Dutch card can still be cited. The guard reads
 * this list as its canonical catalogue; the worker's locale still decides which card is sent. PR #44 re-gate 3.
 */
function modelCatalogue(eligibleCards: readonly PlannerCard[]): RoutingCard[] {
  const englishIntents = new Set(eligibleCards.filter((c) => c.locale === "en").map((c) => c.intent));
  const standIns = new Set<string>();
  const out: RoutingCard[] = [];
  for (const c of eligibleCards) {
    if (c.locale === "en") out.push(c);
    else if (!englishIntents.has(c.intent) && !standIns.has(c.card_id)) {
      standIns.add(c.card_id);
      out.push({ ...c, locale: "en" });
    }
  }
  return out;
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

  // 2. Identifier shapes, with the improvement queue's own matcher (9+ digits however separated, any digit script,
  //    IBAN / ID shapes): the text never reaches the model or the improvement queue. PR #44 re-gate 6.
  if (identifierShaped(question)) {
    return caseFor("sensitive_identifier", INTAKE, input.automation === "human" ? null : notice("handoff", knownLanguage ?? "en"),
      null, false);
  }

  // 3. The existing guard, shown the model catalogue (eligible cards only). The tap checks the model's raw output
  //    shape before the guard reads it: null means the model is unavailable; anything else that is not a valid
  //    proposal (wrong types, a missing key, extra keys) is malformed output.
  const eligibleCards = input.cards.filter((c) => eligible(c, input.environment, utcDay));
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
      approved_english_cards: modelCatalogue(eligibleCards),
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

  let p: ModelProposal;
  let sendText: string | null = null;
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
      // Two English catalogue cards for the cited intent: every check on the proposal itself passed before this one,
      // so the worker's locale decides below (it may hold exactly one card, or only a draft). PR #44 re-gate 3.
      if (decision.reason === "conflicting_faq_cards" && proposal) {
        p = proposal;
        break;
      }
      // Rejected output: the unknown path in Intake. Nothing in a rejected proposal (its topic, its SUP ID) routes the
      // case. A real catalogue card it cited is kept only as the near miss. PR #44 re-gate 7.
      const nearMiss = catalogCard(proposal?.cited_card_id)?.card_id ?? null;
      const rejected = decision.reason === "unsafe_reply_content" || decision.reason === "invalid_tool" ||
        decision.reason === "invalid_language";
      return unknownCase(rejected ? "rejected_model_output" : "no_card_match", INTAKE, nearMiss);
    }
    case "accepted_proposal":
      p = decision.proposal;
      sendText = decision.send_text;
      break;
  }

  const topic = proposalTopic(p);
  if (topic) return escalate(topic, language, true);

  // The cards Qwen matched: the cited card's intent, else the cards whose intent is Qwen's English intent. Eligibility
  // is decided in the WORKER'S language (re-gate 3).
  const cited = catalogCard(p.cited_card_id);
  const intentKey = String(p.canonical_english_intent ?? "").trim().toLowerCase().replace(/[\s-]+/gu, "_");
  const intent = cited?.intent ??
    input.cards.find((c) => c.environment === input.environment && c.intent === intentKey)?.intent;
  const inLanguage = intent === undefined ? [] : input.cards.filter(
    (c) => c.environment === input.environment && c.intent === intent && c.locale === language && c.is_current !== false,
  );
  const approved = inLanguage
    .filter((c) => eligible(c, input.environment, utcDay))
    .sort((a, b) => a.card_id.localeCompare(b.card_id));
  const nearMiss = cited?.card_id ?? approved[0]?.card_id ?? null;

  // Two approved cards in the worker's language: a conflict, whatever tool Qwen picked (re-gate 4).
  if (approved.length > 1) return conflictCase(nearMiss);

  if (p.proposed_tool === "answer_faq") {
    if (!cited) return unknownCase("no_card_match", INTAKE, null);
    // The card's own topic queue (faq_cards.fallback_queue), else the queue of its SUP ID.
    const topicRoute = supRoute(cited.sup_id) ?? INTAKE;
    const fallbackRoute = cited.fallback_queue
      ? route(topicRoute.sup_id, cited.fallback_queue, topicRoute.severity)
      : topicRoute;
    if (approved.length === 1) {
      const [card] = approved;
      const provider = decision.outcome === "accepted_proposal" ? decision.provider : tap?.name ?? "unknown";
      return { kind: "answer_card", card: { card_id: card!.card_id, version: card!.version, locale: card!.locale }, provider };
    }
    const draft = inLanguage.find((c) => c.status === "draft");
    if (draft) return unknownCase("draft_language", fallbackRoute, draft.card_id);
    return unknownCase("no_card_in_language", fallbackRoute, cited.card_id);
  }

  const modelRoute = supRoute(p.case_sup_id) ?? INTAKE;
  if (p.proposed_tool === "ask_follow_up") {
    if (!Number.isSafeInteger(input.follow_ups_asked) || input.follow_ups_asked !== 0) {
      return unknownCase("second_clarification", modelRoute, nearMiss);
    }
    // Ask only when ONE fact lets a person act: one question, a named actionable queue, an action for the person
    // (the model's case summary), and the question asks for exactly the fact that action needs (re-gate 5).
    const q = (sendText ?? "").trim();
    const oneQuestion = !/[\r\n]/u.test(q) && (q.match(/\?/gu) ?? []).length === 1 && q.endsWith("?");
    const action = typeof p.case_english_summary === "string" ? p.case_english_summary.trim() : "";
    const actionable = supRoute(p.case_sup_id) !== null && ACTIONABLE_QUEUES.has(modelRoute.queue) && action !== "" &&
      Array.from(action).length <= 280 && !identifierShaped(action);
    const fact = oneQuestion && actionable ? clarificationFact(q, action) : null;
    if (!fact) return unknownCase("no_card_match", modelRoute, nearMiss);
    return {
      kind: "ask_clarification",
      question: q,
      language,
      for_route: modelRoute,
      action: { summary: action, missing_fact: fact },
      provider: decision.outcome === "accepted_proposal" ? decision.provider : tap?.name ?? "unknown",
    };
  }

  // create_case: Qwen does not know. The model may pick the human queue; code checked its SUP ID.
  return unknownCase("no_card_match", modelRoute, nearMiss);
}
