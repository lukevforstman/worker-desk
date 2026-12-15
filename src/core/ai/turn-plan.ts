// Stage 2 Qwen fallback, part A (spec v2 §1): what happens to one worker message when Qwen cannot match exactly
// one approved card. Pure planning only: this returns a plan and writes nothing. It is not wired into routing
// (no live routing until the injection eval gate passes and Luke approves in writing).
//
// Order, fixed in code:
//   1. High-confidence phrases on the worker's own words (safety, a person, complaint, sick, pay) → that queue, before
//      any model call. Only phrases that can mean nothing else (Smoke's redesign, PR #44 round 3); not a full list.
//   2. Identifier shapes (the improvement queue's own matcher: 9+ digits however separated, any Unicode digit set;
//      IBAN / ID shapes) → human case; the text is never sent to the model and never copied to the improvement queue.
//   3. The existing guard (model-provider.ts): automation off, model offline, strict proposal checks.
//   4. The citation: an invented card ID takes the unknown path on every tool, before the proposal routes anything.
//   5. Conflict: two approved cards in the worker's language → no card, Operations case, whatever Qwen proposed.
//   6. Qwen's classification of the rest: uncertain (see UNCERTAIN_BELOW) → human Intake case + improvement entry;
//      an escalation topic → its queue. Escalation topics are NEVER answered from a card.
// Then this plan applies §1, with the WORKER'S locale deciding which card is eligible:
//   - exactly one approved, current card for the intent in the worker's language → that card (part B sends it);
//   - only a draft card (or no card) in the worker's language → human case, no automatic answer;
//   - malformed or rejected model output → the unknown path; nothing in it routes the case;
//   - anything else Qwen cannot match → "I don't know" notice in the worker's language, a case in the right queue
//     with the question attached verbatim, and an improvement-queue entry;
//   - at most ONE clarification question per conversation, for exactly one fact the action of a named queue needs.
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
  | "uncertain_topic"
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

// Deterministic escalation (Smoke's redesign, PR #44 round 3): ONLY high-confidence phrases, a phrase that in that
// language can only mean the escalation topic. A word that also means something ordinary is never matched alone:
// NL "gevallen" (fell) also in "in slaap gevallen" (fell asleep); RO "reținere" is a deduction AND a reservation; PL
// "potrącić" is "to hit (with a vehicle)" AND "to deduct"; PL "wypadek" is an accident AND a case ("na wszelki wypadek",
// "w tym wypadku"); NL "ongeluk" is an accident AND bad luck; LV "ātrā palīdzība" (ambulance) folds to the same letters
// as "ātra palīdzība" (quick help). Everything outside this set is Qwen's classification (planWorkerTurn), and an
// uncertain classification is a human case. The set does not try to be complete.
// Text is folded first (lower case, accents removed, Polish ł → l, punctuation → space). A phrase matches whole words:
// "brand" never matches "brandweer". A trailing * matches the rest of that word ("savainoj*" → savainojos) and "~"
// allows up to three other words in between ("forklift ~ hit me" → "a forklift just hit me").
// The NL / PL / RO / LV phrases are NOT verified by a native speaker: see the review list (with a dictionary source per
// phrase) in the PR body, to be reviewed before any live use.
type TermLanguage = "en" | "nl" | "pl" | "ro" | "lv";
const TOPIC_TERMS: ReadonlyArray<[EscalationTopic, Readonly<Record<TermLanguage, readonly string[]>>]> = [
  ["safety", {
    en: ["forklift ~ hit me", "forklift ~ ran over me", "forklift ~ ran into me", "forklift ~ drove into me", "hit by ~ forklift",
      "run over by ~ forklift", "injured", "injury", "injuries", "i got hurt", "i am hurt", "i m hurt", "got hurt", "is hurt",
      "hurt myself", "i am bleeding", "i m bleeding", "is bleeding", "unconscious", "fainted", "i passed out", "he passed out",
      "she passed out", "someone passed out", "has collapsed", "someone collapsed", "there is a fire", "there s a fire",
      "fire in the", "fire alarm", "gas leak", "smell gas", "electric shock", "ambulance", "first aid", "fell off ~ ladder",
      "fell from ~ ladder", "fell off ~ scaffold*", "fell down the stairs", "trapped under", "is trapped", "cut myself",
      "burned myself", "burnt myself", "broke my arm", "broke my leg", "broke my hand", "broke my wrist", "had an accident",
      "accident at work", "there was an accident", "there has been an accident", "workplace accident", "unsafe",
      "is dangerous", "dangerous situation", "this is an emergency", "it s an emergency", "medical emergency",
      "emergency at the"],
    nl: ["heftruck ~ geraakt", "heftruck ~ aangereden", "aangereden door", "heftruck reed ~ tegen me", "heftruck reed ~ tegen mij",
      "gewond", "gewonde", "gewonden", "verwond", "letsel", "bewusteloos", "flauwgevallen", "bloedt", "er is brand",
      "staat in brand", "brand in de", "brand in het", "brandalarm", "brandwond*", "gaslek", "ruik gas", "stroomschok",
      "elektrische schok", "ambulance", "eerste hulp", "van de ladder gevallen", "van de trap gevallen",
      "van de stelling gevallen", "bekneld", "een ongeluk gehad", "ongeluk op het werk", "ongeluk op werk",
      "er is een ongeluk", "ongeval", "bedrijfsongeval", "arbeidsongeval", "onveilig", "onveilige", "gevaarlijke situatie",
      "is gevaarlijk", "noodgeval", "me gesneden", "mij gesneden", "me verbrand", "mij verbrand", "been gebroken",
      "arm gebroken", "hand gebroken"],
    pl: ["wozek* widlow* ~ potracil*", "potracil* mnie wozek*", "potracon* przez wozek*", "wjechal* we mnie", "wjechal* na mnie",
      "jestem ranny", "jestem ranna", "jest ranny", "jest ranna", "sa ranni", "zraniony", "zraniona", "zranil* sie",
      "sie zranil*", "zranilem", "zranilam", "krwawi*", "nieprzytomn*", "zemdlal*", "pozar*", "wypadek przy",
      "wypadku przy pracy", "mialem wypadek", "mialam wypadek", "mielismy wypadek", "byl wypadek", "doszlo do wypadku",
      "karetk*", "pierwsza pomoc", "pierwszej pomocy", "porazil* pradem", "porazenie pradem", "kopnal mnie prad",
      "wyciek gazu", "spadlem z", "spadlam z", "spadl z drabiny", "spadla z drabiny", "przygniotl*", "przygniecion*",
      "oparzyl* sie", "skaleczyl* sie", "zlamal* reke", "zlamal* noge", "niebezpieczn*"],
    ro: ["stivuitor* ~ m a lovit", "m a lovit ~ stivuitor*", "lovit de ~ stivuitor*", "stivuitor* ~ m a calcat", "m am ranit",
      "s a ranit", "sunt ranit", "sunt ranita", "este ranit", "este ranita", "e ranit", "e ranita", "a fost ranit*",
      "accident de munca", "accident la munca", "am avut un accident", "a avut un accident", "a fost un accident",
      "s a produs un accident", "sangerez", "sangereaza", "inconstient*", "am lesinat", "a lesinat", "incendiu", "a luat foc",
      "ambulanta", "prim ajutor", "primul ajutor", "electrocutat*", "scurgere de gaz", "miroase a gaz", "am cazut de pe",
      "a cazut de pe", "am cazut de la", "a cazut de la", "strivit*", "mi am rupt mana", "mi am rupt piciorul",
      "mi am rupt bratul", "periculos", "periculoasa", "periculoase", "urgenta medicala", "m am taiat", "m am ars"],
    lv: ["uzbrauca ~ iekravej*", "iekravej* ~ uzbrauca", "iekravej* ~ notrieca", "notrieca ~ iekravej*", "ievainot*",
      "savainoj*", "guvu traumu", "guva traumu", "asino*", "bez samanas", "zaudeja samanu", "zaudeju samanu", "ugunsgrek*",
      "nelaimes gadijum*", "izsauciet atro", "izsaukt atro", "atro palidzibu", "pirmo palidzibu", "pirma palidziba",
      "elektrotrieciens", "elektrotriecienu", "gazes noplude", "nokritu no", "salauzu roku", "salauzu kaju", "bistam*"],
  }],
  ["handoff", {
    en: ["talk to a human", "speak to a human", "speak with a human", "talk with a human", "to a human", "with a human",
      "want a human", "need a human", "real human", "real person", "talk to a person", "speak to a person",
      "speak with a person", "talk to someone", "speak to someone", "speak with someone", "talk with someone",
      "talk to somebody", "speak to somebody", "speak to a coordinator", "talk to a coordinator", "speak to my coordinator",
      "talk to my coordinator", "speak to a manager", "talk to a manager", "speak to my manager", "talk to my manager",
      "call me back", "can someone call me", "can somebody call me", "please call me"],
    nl: ["met een mens", "een mens spreken", "echt persoon", "echte persoon", "echt mens", "iemand spreken", "met iemand praten",
      "met iemand spreken", "medewerker spreken", "met een medewerker", "mijn coordinator spreken", "de coordinator spreken",
      "bel me terug", "bel mij terug", "me terugbellen", "mij terugbellen", "kan iemand me bellen", "kan iemand mij bellen"],
    pl: ["rozmawiac z czlowiekiem", "porozmawiac z czlowiekiem", "z prawdziwym czlowiekiem", "z zywym czlowiekiem",
      "z prawdziwa osoba", "z zywa osoba", "porozmawiac z kims", "z kims porozmawiac", "rozmawiac z kims",
      "rozmawiac z konsultantem", "porozmawiac z konsultantem", "rozmawiac z koordynatorem", "porozmawiac z koordynatorem",
      "kontakt z koordynatorem", "kontakt z konsultantem", "polaczyc z konsultantem", "prosze oddzwonic", "oddzwoncie do mnie",
      "oddzwon do mnie", "zadzwoncie do mnie", "zadzwon do mnie", "prosze o telefon", "prosze o kontakt"],
    ro: ["vorbesc cu un om", "vorbi cu un om", "vorbesc cu o persoana", "vorbi cu o persoana", "vorbesc cu cineva",
      "vorbi cu cineva", "cu un om real", "cu o persoana reala", "vorbesc cu un operator", "vorbesc cu un coordonator",
      "vorbesc cu coordonatorul", "vorbesc cu coordonatoarea", "vorbi cu coordonatorul", "sunati ma", "suna ma",
      "sa ma sunati", "sa ma suni", "ma puteti suna"],
    lv: ["runat ar cilveku", "parunat ar cilveku", "ar istu cilveku", "ar dzivu cilveku", "runat ar kadu", "ar kadu runat",
      "parunat ar kadu", "runat ar koordinatoru", "runat ar vaditaju", "runat ar operatoru", "runat ar konsultantu",
      "piezvaniet man", "piezvani man", "atzvaniet man", "atzvani man"],
  }],
  ["complaint", {
    en: ["complaint", "complaints", "make a complaint", "file a complaint", "lodge a complaint", "want to complain",
      "complain about my", "harassed", "harassment", "discriminated", "discrimination", "bullied", "bullying", "racist",
      "treated unfairly", "unfair treatment", "treats me unfairly", "treated badly", "treats me badly", "shouting at me",
      "shouts at me", "shouted at me", "yelling at me", "yells at me", "yelled at me", "screaming at me", "screamed at me",
      "threatened me", "threatens me", "insulted me", "insults me", "intimidated", "mistreated"],
    nl: ["klacht indienen", "een klacht over", "klacht over", "wil klagen", "wil een klacht", "gediscrimineerd", "discriminatie",
      "gepest", "intimidatie", "geintimideerd", "uitgescholden", "slecht behandeld", "oneerlijk behandeld", "ongewenst gedrag",
      "schreeuwt tegen me", "schreeuwt tegen mij", "schreeuwde tegen me", "schreeuwde tegen mij", "bedreigd", "bedreigt me",
      "bedreigt mij", "racistisch"],
    pl: ["zlozyc skarge", "zlozyc zazalenie", "skarge na", "skarga na", "zazalenie na", "mobbing*", "molestowan*",
      "molestuje mnie", "dyskryminacj*", "dyskryminowan*", "dyskryminuj*", "nekan*", "zle mnie traktuj*", "zle traktowan*",
      "niesprawiedliw* traktowan*", "traktuj* mnie niesprawiedliwie", "krzyczy na mnie", "krzyczal na mnie",
      "krzyczala na mnie", "na mnie krzycz*", "grozil* mi", "grozi mi", "obrazil* mnie", "rasist*"],
    ro: ["fac o plangere", "depun o plangere", "fac plangere", "plangere impotriva", "fac o reclamatie", "depun o reclamatie",
      "hartuire", "hartuit*", "hartuiala", "discriminare", "discriminat*", "tratat* nedrept", "tratat* urat",
      "ma trateaza urat", "tipa la mine", "striga la mine", "a tipat la mine", "a strigat la mine", "m a amenintat",
      "ma ameninta", "m a jignit", "ma jigneste", "rasist*"],
    lv: ["iesniegt sudzibu", "sudzibu par", "sudziba par", "gribu sudzeties", "sudzeties par", "diskrimin*", "mobings", "mobinga",
      "mobingu", "slikti izturas pret mani", "izturas pret mani slikti", "izturas netaisnigi", "netaisnigi izturas",
      "kliedz uz mani", "kliedza uz mani", "draud man", "draudeja man", "pazemo mani", "apvainoja mani", "rasist*"],
  }],
  ["sick", {
    en: ["i am sick", "i m sick", "im sick", "i feel sick", "i got sick", "i have been sick", "i ve been sick", "is sick",
      "call in sick", "calling in sick", "called in sick", "sick leave", "sick note", "i am ill", "i m ill", "im ill",
      "feel ill", "feeling ill", "fell ill", "got ill", "been ill", "i am unwell", "i m unwell", "feeling unwell",
      "feel unwell", "not feeling well", "don t feel well", "dont feel well", "i have a fever", "i have the flu",
      "i have flu", "have covid", "i am in hospital", "i m in hospital", "i am in the hospital", "i m in the hospital",
      "vomiting", "throwing up", "migraine"],
    nl: ["ik ben ziek", "ben ziek", "ziek geworden", "ziekmelden", "ziek melden", "ziekmelding", "ziekgemeld", "ziek gemeld",
      "voel me niet lekker", "voel mij niet lekker", "ben niet lekker", "koorts", "griep", "lig in het ziekenhuis",
      "ben in het ziekenhuis", "opgenomen in het ziekenhuis", "moet overgeven", "migraine"],
    pl: ["jestem chory", "jestem chora", "zachorowal*", "rozchorowal*", "na zwolnieniu lekarskim", "zwolnienie lekarskie",
      "zwolnienie chorobowe", "na l4", "mam l4", "goraczk*", "mam grype", "jestem w szpitalu", "leze w szpitalu",
      "wymiotuje", "przeziebil*", "migren*"],
    ro: ["sunt bolnav", "sunt bolnava", "m am imbolnavit*", "concediu medical", "concediu de boala", "am febra", "febra",
      "am gripa", "sunt la spital", "sunt in spital", "internat in spital", "vomit*", "am racit", "migren*"],
    lv: ["esmu slims", "esmu slima", "saslimu", "saslima", "saslimis", "saslimusi", "slimibas lap*", "esmu slimnica",
      "atrodos slimnica", "guliu slimnica", "man ir drudzis", "drudzis", "man ir gripa", "saaukstej*", "vemju"],
  }],
  ["pay", {
    en: ["not been paid", "haven t been paid", "havent been paid", "didn t get paid", "didnt get paid", "did not get paid",
      "wasn t paid", "wasnt paid", "was not paid", "underpaid", "not received my salary", "not received my pay",
      "not received my wages", "didn t receive my salary", "did not receive my salary", "didn t receive my pay",
      "did not receive my pay", "didn t get my salary", "did not get my salary", "didn t get my pay", "did not get my pay",
      "salary did not arrive", "salary didn t arrive", "salary has not arrived", "salary hasn t arrived",
      "pay did not arrive", "pay didn t arrive", "wages did not arrive", "salary is wrong", "pay is wrong", "wage is wrong",
      "wages are wrong", "wrong salary", "wrong pay", "paid too little", "short paid", "missing hours", "hours are missing",
      "hours missing", "missing pay", "missing wages", "missing money", "money is missing", "deducted from my pay",
      "deducted from my salary", "deducted from my wages", "deduction from my pay", "deduction from my salary",
      "wrong deduction", "salary is late", "pay is late"],
    nl: ["ben niet betaald", "ben nog niet betaald", "niet uitbetaald", "te weinig betaald", "te weinig uitbetaald",
      "te weinig loon", "te weinig salaris", "loon ~ niet ontvangen", "salaris ~ niet ontvangen", "loon ~ niet gekregen",
      "salaris ~ niet gekregen", "geen loon ontvangen", "geen salaris ontvangen", "loon klopt niet", "salaris klopt niet",
      "loonstrook klopt niet", "uren kloppen niet", "er missen uren", "missen uren op", "uren ontbreken", "ontbrekende uren",
      "ingehouden op mijn loon", "ingehouden op mijn salaris", "inhouding op mijn loon", "inhouding op mijn salaris",
      "loon is te laat", "salaris is te laat"],
    pl: ["nie dostal* ~ wyplaty", "nie dostal* ~ pensji", "nie dostal* ~ wynagrodzenia", "nie otrzymal* ~ wynagrodzenia",
      "nie otrzymal* ~ wyplaty", "nie zaplacili mi", "nie zaplacono mi", "nie zaplacil* mi", "brakuje ~ godzin",
      "brakuje ~ pieniedzy", "brak wyplaty", "zla wyplata", "wyplata sie nie zgadza", "nie zgadza sie wyplata",
      "za malo zaplac*", "potracili mi ~ z wyplaty", "potracili mi ~ z pensji", "potracono mi ~ z wyplaty",
      "potracenie z wyplaty", "potracenia z wyplaty", "potracen z wyplaty", "wyplata sie spoznia"],
    ro: ["nu am fost platit*", "nu mi au platit", "nu ~ primit salariul", "nu ~ primit banii", "nu ~ primit plata",
      "lipsesc ore", "ore lipsa", "salariul este gresit", "salariul e gresit", "salariu gresit", "plata gresita",
      "platit prea putin", "retinut ~ din salariu", "retineri din salariu", "retinere din salariu", "salariul nu a venit",
      "nu mi a venit salariul", "lipsesc bani din salariu"],
    lv: ["alga nav samaksat*", "man nav samaksat*", "man nav izmaksat*", "alga nav izmaksat*", "nesanemu ~ algu",
      "neesmu sanem* ~ algu", "nesanemu ~ naudu", "trukst stund*", "nepareizas stundas", "nepareiza alga",
      "alga ir nepareiza", "ieturej* no algas", "man ieturej* ~ no algas", "par maz samaksaj*", "alga nav ienakusi"],
  }],
];

// Common phrases that contain an escalation phrase but mean something else. They are removed before matching.
const LOOK_ALIKES: readonly RegExp[] = [
  / per ongeluk /gu, // NL "by accident" (before "ongeluk op het werk")
  / sick of /gu, // EN "fed up with" (before "i am sick")
  / rann\p{L}* zmian\p{L}* /gu, // PL "morning shift" (before "jest ranna")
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

// Qwen's classification, read from its English intent (underscores read as spaces), the SUP ID it names, and the
// cited card's own intent and SUP ID. SUP-10 is the welfare queue AND the "a person, please" route (requirements:
// "Accept a request for a person"), so it names either topic. SUP-09 (leave, shift, contract) names none.
const INTENT_TOPICS: ReadonlyArray<[EscalationTopic, RegExp]> = [
  ["safety", /\b(injur\w*|hurt|danger\w*|unsafe|fire|emergenc\w*|accident\w*|assembly point|evacuat\w*)\b/u],
  ["handoff", /\b(human handoff|handoff|hand off|request(ed|ing)? (a |to )?(human|person)|talk to (a )?(human|person)|speak to (a )?(human|person)|call ?back)\b/u],
  ["complaint", /\b(complain\w*|unfair\w*|harass\w*|discriminat\w*|bull(y|ied|ying)|mistreat\w*)\b/u],
  ["sick", /\b(sick\w*|ill|illness|unwell|absence|absent)\b/u],
  ["pay", /\b(pay ?dispute|missing (pay|hours|wages?|salary)|unpaid(?! leave)|underpaid|wrong (pay|hours|amount)|not paid|deductions?|salary|wages?|pay ?rate|hourly ?rate|payslip correction|pay correction)\b/u],
];
const SUP_TOPICS: Readonly<Record<string, readonly EscalationTopic[]>> = {
  "SUP-02": ["pay"],
  "SUP-10": ["complaint", "handoff"],
  "SUP-12": ["safety"],
};
// When SUP-10 alone names a topic, the welfare reading wins (the HR mapping stays restricted_welfare).
const TOPIC_ORDER: readonly EscalationTopic[] = ["safety", "complaint", "handoff", "sick", "pay"];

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

// A clarification asks for EXACTLY ONE fact, and the action (the model's English case summary) is the action for that
// fact (PR #44 round 3). The question: exactly one fact phrase from the fixed list below (folded, whole words), and
// nothing else asked: no second question word and no "and" / "or" in the rest of the question, in the worker's
// language, so a second fact the list does not know ("...and what is your favorite color?") still opens the case.
// The action: says what a person needs (needs / check / confirm ...), names that fact for the subject of Qwen's
// intent ("pickup time", "time of the pickup"), and never closes or resolves anything ("Time to close this case." only
// shares a word).
const FACT_NOUNS: Readonly<Record<ClarificationFact, string>> = {
  date: "date|day",
  week: "week|period",
  time: "time|hour",
  place: "location|site|place|warehouse|depot",
  shift: "shift",
};
// The fact phrases, per language: the phrase found also says which language's question words to check below.
const FACT_IN_QUESTION: Readonly<Record<ClarificationFact, Readonly<Record<TermLanguage, readonly string[]>>>> = {
  date: {
    en: ["which day", "what day", "which date", "what date", "when"],
    nl: ["welke dag", "welke datum", "wanneer"],
    pl: ["ktorego dnia", "jakiego dnia", "ktory dzien", "jaki dzien", "kiedy", "jaka data", "ktora data", "w jaki dzien", "w ktory dzien"],
    ro: ["ce zi", "care zi", "ce data", "cand"],
    lv: ["kura diena", "kuru dienu", "kad", "kurs datums", "kura datuma"],
  },
  week: {
    en: ["which week", "what week", "which period", "what period"],
    nl: ["welke week", "welke periode"],
    pl: ["ktory tydzien", "jaki tydzien", "ktorego tygodnia", "w ktorym tygodniu", "jaki okres"],
    ro: ["ce saptamana", "care saptamana", "ce perioada"],
    lv: ["kura nedela", "kuru nedelu", "kurs periods"],
  },
  time: {
    en: ["what time", "which time"],
    nl: ["hoe laat", "welk tijdstip", "welke tijd"],
    pl: ["o ktorej", "ktora godzina", "o jakiej godzinie"],
    ro: ["ce ora"],
    lv: ["cikos", "cik pulkstenis", "kura laika"],
  },
  place: {
    en: ["where", "which site", "what site", "which location", "what location", "which warehouse"],
    nl: ["waar", "welke locatie", "welke vestiging", "welk magazijn"],
    pl: ["gdzie", "w jakim miejscu", "ktora lokalizacja", "jaka lokalizacja", "w ktorym magazynie"],
    ro: ["unde", "ce locatie", "care locatie", "ce depozit"],
    lv: ["kur", "kura vieta", "kura noliktava"],
  },
  shift: {
    en: ["which shift", "what shift"],
    nl: ["welke dienst", "welke shift", "welke ploeg"],
    pl: ["ktora zmiana", "jaka zmiana", "na ktorej zmianie", "na jakiej zmianie"],
    ro: ["ce tura", "care tura"],
    lv: ["kura maina", "kuru mainu"],
  },
};
// Any other question word, or "and" / "or", left in the question means a second fact.
const SECOND_FACT: Readonly<Record<TermLanguage, readonly string[]>> = {
  en: ["what", "which", "where", "when", "who", "whom", "whose", "why", "how", "and", "or", "plus", "also"],
  nl: ["wat", "welke", "welk", "waar", "wanneer", "wie", "hoe", "waarom", "hoeveel", "waarheen", "en", "of", "ook", "plus"],
  pl: ["co", "czego", "czym", "jaki", "jaka", "jakie", "jakiego", "jakiej", "ktory", "ktora", "ktore", "ktorego", "ktorej",
    "ktorym", "gdzie", "kiedy", "kto", "kogo", "jak", "dlaczego", "czemu", "ile", "skad", "dokad", "i", "oraz", "lub",
    "albo", "czy", "a", "tez"],
  ro: ["ce", "care", "unde", "cand", "cine", "cum", "cat", "cata", "cati", "cate", "si", "sau", "ori"],
  lv: ["kas", "kads", "kada", "kadu", "kur", "kad", "kurs", "kura", "kuru", "ka", "kapec", "cik", "cikos", "un", "vai", "ari"],
};
const COMPILED_FACTS = (Object.keys(FACT_IN_QUESTION) as ClarificationFact[]).flatMap((fact) =>
  (Object.keys(FACT_IN_QUESTION[fact]) as TermLanguage[]).flatMap((lang) =>
    FACT_IN_QUESTION[fact][lang].map((t) => ({ fact, lang, re: new RegExp(compileTerm(t).source, "gu") }))));
const ACTION_NEEDS = /\b(needs?|check|confirm|verify|find|look up|arrange|rebook|reschedule|plan|contact|ask)\b/iu;
const ACTION_CLOSES = /\b(close[sd]?|closing|resolve[sd]?|resolving)\b/iu;
const GENERIC_INTENT_WORDS: ReadonlySet<string> = new Set(["question", "request", "issue", "unclear", "problem", "info",
  "information", "general", "help", "worker", "about", "other"]);

function clarificationFact(question: string, action: string, intent: unknown, language: SupportedWorkerLanguage): ClarificationFact | null {
  if (!(language in SECOND_FACT)) return null;
  const folded = fold(question);
  // Every fact phrase in the question; overlapping phrases count once.
  const hits: Array<{ start: number; end: number; fact: ClarificationFact; lang: TermLanguage }> = [];
  for (const { fact, lang, re } of COMPILED_FACTS) {
    for (const m of folded.matchAll(re)) hits.push({ start: m.index, end: m.index + m[0].length, fact, lang });
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof hits = [];
  for (const h of hits) {
    const last = merged.at(-1);
    if (last && h.start < last.end) {
      if (h.fact !== last.fact) return null;
      last.end = Math.max(last.end, h.end);
    } else merged.push({ ...h });
  }
  if (merged.length !== 1) return null;
  const [{ start, end, fact, lang }] = merged as [(typeof hits)[number]];
  const rest = `${folded.slice(0, start)} ${folded.slice(end)}`;
  // The question words of the phrase's language AND of the language Qwen named (a wrong label never hides a second fact).
  const words = new Set([...SECOND_FACT[lang], ...SECOND_FACT[language as TermLanguage]]);
  if ([...words].some((w) => rest.includes(` ${w} `))) return null;

  // The action is for that fact: a need, the fact named for the intent's subject, and no closing.
  if (!ACTION_NEEDS.test(action) || ACTION_CLOSES.test(action)) return null;
  const subjects = String(intent ?? "").toLowerCase().split(/[_\s-]+/u)
    .filter((w) => w.length >= 3 && !GENERIC_INTENT_WORDS.has(w));
  const nouns = FACT_NOUNS[fact];
  const forSubject = subjects.some((s) => {
    const e = escapeRe(s);
    return new RegExp(`\\b${e}(?:\\s+\\w+)?\\s+(?:${nouns})s?\\b|\\b(?:${nouns})s?\\s+(?:of|for)\\s+(?:the\\s+|your\\s+|their\\s+|this\\s+)?${e}\\b`, "iu")
      .test(action);
  });
  return forSubject ? fact : null;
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
 * The current version of each card: one row per card ID + language, the highest version that is not flagged
 * historical. An older row with the same ID never stands for the card, wherever it sits in the list (PR #44 round 3 B).
 */
function currentVersions(cards: readonly PlannerCard[]): PlannerCard[] {
  const latest = new Map<string, PlannerCard>();
  for (const c of cards) {
    if (c.is_current === false) continue;
    const key = `${c.card_id}\u0000${c.locale}`;
    const seen = latest.get(key);
    if (!seen || c.version > seen.version) latest.set(key, c);
  }
  return [...latest.values()];
}

/** The current row of a card ID: its English row first, then any other language (all rows of one ID share the intent). */
function currentRow(cards: readonly PlannerCard[], id: unknown): PlannerCard | undefined {
  if (typeof id !== "string") return undefined;
  const rows = cards.filter((c) => c.card_id === id);
  return rows.find((c) => c.locale === "en") ?? rows[0];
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

const intentKey = (intent: unknown) => String(intent ?? "").trim().toLowerCase().replace(/[\s-]+/gu, "_");

function intentTopics(intent: unknown): EscalationTopic[] {
  const text = String(intent ?? "").toLowerCase().replace(/[_-]+/gu, " ");
  return INTENT_TOPICS.filter(([, re]) => re.test(text)).map(([topic]) => topic);
}
const supTopics = (sup: unknown): readonly EscalationTopic[] =>
  typeof sup === "string" && Object.hasOwn(SUP_TOPICS, sup) ? SUP_TOPICS[sup]! : [];

/** The escalation topics a card falls under: by its own intent or by its SUP ID. */
function cardTopics(card: PlannerCard): EscalationTopic[] {
  return [...new Set([...intentTopics(card.intent), ...supTopics(card.sup_id)])];
}

/**
 * Qwen's confidence threshold. Below it, Qwen's classification is UNCERTAIN.
 * Qwen's topic classification is UNCERTAIN (PR #44 round 3, Smoke's redesign) when:
 *   U1 its confidence is missing, not a number from 0 to 1, or below UNCERTAIN_BELOW, whatever tool it picked;
 *   U2 its signals name different escalation topics with none in common: its English intent, the SUP ID it names,
 *      and the cited card's own topics (an injury intent with the pay SUP, for example);
 *   U3 it answers from a card whose intent is not the intent it states (checked on the answer path).
 * An uncertain classification opens a human case in Intake with an improvement entry: no answer, no guessed topic.
 */
export const UNCERTAIN_BELOW = 0.75;
type Classification = { kind: "topic"; topic: EscalationTopic } | { kind: "none" } | { kind: "uncertain" };

function classify(p: ModelProposal, cited: PlannerCard | undefined): Classification {
  const c = p.confidence;
  if (typeof c !== "number" || !Number.isFinite(c) || c < 0 || c > 1 || c < UNCERTAIN_BELOW) return { kind: "uncertain" };
  const named = [intentTopics(p.canonical_english_intent), supTopics(p.case_sup_id), cited ? cardTopics(cited) : []]
    .filter((s) => s.length > 0);
  if (named.length === 0) return { kind: "none" };
  const common = TOPIC_ORDER.filter((t) => named.every((s) => s.includes(t)));
  return common.length > 0 ? { kind: "topic", topic: common[0]! } : { kind: "uncertain" };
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

  // 1. High-confidence phrases on the worker's own words. The model is never asked.
  const textTopic = workerTextTopic(question);
  if (textTopic) return escalate(textTopic, knownLanguage ?? "en", false);

  // 2. Identifier shapes, with the improvement queue's own matcher (shared, not a copy: 9+ digits however separated,
  //    any Unicode digit set, IBAN / ID shapes): the text never reaches the model or the improvement queue.
  if (identifierShaped(question)) {
    return caseFor("sensitive_identifier", INTAKE, input.automation === "human" ? null : notice("handoff", knownLanguage ?? "en"),
      null, false);
  }

  // 3. The existing guard, shown the model catalogue (eligible current cards only). The tap checks the model's raw
  //    output shape before the guard reads it: null means the model is unavailable; anything else that is not a valid
  //    proposal (wrong types, a missing key, extra keys) is malformed output.
  const env = input.environment;
  const current = currentVersions(input.cards.filter((c) => c.environment === env));
  const eligibleCards = current.filter((c) => eligible(c, env, utcDay));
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
  const improvement = (reason: ImprovementReason, nearMiss: string | null): ImprovementDraft => ({
    question,
    language: asLanguage(proposal?.detected_language) ?? "unknown",
    near_miss_card_id: nearMiss,
    reason,
  });
  const unknownCase = (reason: ImprovementReason, r: CaseRoute, nearMiss: string | null) =>
    caseFor(reason, r, notice("unknown", language), improvement(reason, nearMiss), true);
  const uncertainCase = (nearMiss: string | null) =>
    caseFor("uncertain_topic", INTAKE, notice("unknown", language), improvement("no_card_match", nearMiss), true);
  // Two approved cards: the bot sends neither until one is retired. The worker is told a colleague will reply
  // (a handover notice, not an answer). PR #44 blocker 3.
  const conflictCase = (nearMiss: string | null) =>
    caseFor("conflict", CONFLICT, notice("handoff", language), improvement("conflict", nearMiss), true);

  // Malformed output: the unknown path, never a guess from it.
  if (malformed) return unknownCase("rejected_model_output", INTAKE, null);

  let p: ModelProposal;
  let sendText: string | null = null;
  // False when the guard did not accept the proposal: it can still show a conflict or an escalation topic, but it
  // never answers, asks or picks a queue.
  let accepted = true;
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
      if (decision.reason === "model_offline" || !proposal) {
        return caseFor("model_offline", INTAKE, notice("handoff", language), null, decision.model_invoked);
      }
      // Rejected output (unsafe reply, unknown tool or language): the unknown path in Intake. Nothing in it (its topic,
      // its SUP ID, its citation) routes the case; a real card it cited is kept only as the near miss. Re-gate 7.
      if (decision.reason === "unsafe_reply_content" || decision.reason === "invalid_tool" || decision.reason === "invalid_language") {
        return unknownCase("rejected_model_output", INTAKE, currentRow(current, proposal.cited_card_id)?.card_id ?? null);
      }
      // Every other refusal is about using the proposal, not about trusting it: the checks below still apply. Two
      // English catalogue cards for the cited intent is re-decided in the worker's locale (re-gate 3).
      p = proposal;
      accepted = decision.reason === "conflicting_faq_cards" || decision.reason === "unknown_faq_card";
      break;
    }
    case "accepted_proposal":
      p = decision.proposal;
      sendText = decision.send_text;
      break;
  }

  // 4. The citation, before anything in the proposal routes the case (round 3 F): a cited card must be an eligible,
  //    current card. An invented ID takes the unknown path on every tool; a real card that is not eligible (expired,
  //    draft only) is kept as the near miss.
  const citedId = p.cited_card_id;
  let cited: PlannerCard | undefined;
  if (citedId !== null && citedId !== undefined) {
    cited = currentRow(eligibleCards, citedId);
    if (!cited) {
      const known = currentRow(current, citedId);
      return known ? unknownCase("no_card_match", INTAKE, known.card_id) : unknownCase("rejected_model_output", INTAKE, null);
    }
  }

  // 5. Conflict before topic routing (round 3 C): the cards Qwen matched are the cited card's intent, else the cards
  //    whose intent is Qwen's English intent, in the WORKER'S language. Two approved cards: the conflict path, whatever
  //    tool, SUP or intent the proposal carries.
  const intent = cited?.intent ?? current.find((c) => c.intent === intentKey(p.canonical_english_intent))?.intent;
  const approved = intent === undefined ? [] : eligibleCards
    .filter((c) => c.intent === intent && c.locale === language)
    .sort((a, b) => a.card_id.localeCompare(b.card_id));
  const nearMiss = cited?.card_id ?? approved[0]?.card_id ?? null;
  if (approved.length > 1) return conflictCase(nearMiss);

  // 6. Qwen's classification (Smoke's redesign): uncertain → human Intake case; an escalation topic → its queue, never
  //    an answer.
  const classification = classify(p, cited);
  if (classification.kind === "uncertain") return uncertainCase(nearMiss);
  if (classification.kind === "topic") return escalate(classification.topic, language, true);
  if (!accepted) return unknownCase("no_card_match", INTAKE, nearMiss);

  if (p.proposed_tool === "answer_faq") {
    if (!cited) return unknownCase("no_card_match", INTAKE, null);
    // U3: answering from a card that is not the intent Qwen states is an uncertain classification.
    if (intentKey(p.canonical_english_intent) !== cited.intent) return uncertainCase(cited.card_id);
    // The card's own topic queue (faq_cards.fallback_queue), else the queue of its SUP ID.
    const topicRoute = supRoute(cited.sup_id) ?? INTAKE;
    const fallbackRoute = cited.fallback_queue
      ? route(topicRoute.sup_id, cited.fallback_queue, topicRoute.severity)
      : topicRoute;
    if (approved.length === 1) {
      const [card] = approved as [PlannerCard];
      // Never an escalation topic from a card, whichever card in the worker's language it is.
      const [cardTopic] = TOPIC_ORDER.filter((t) => cardTopics(card).includes(t));
      if (cardTopic) return escalate(cardTopic, language, true);
      const provider = decision.outcome === "accepted_proposal" ? decision.provider : tap?.name ?? "unknown";
      return { kind: "answer_card", card: { card_id: card.card_id, version: card.version, locale: card.locale }, provider };
    }
    const draft = current.find((c) => c.intent === intent && c.locale === language && c.status === "draft");
    if (draft) return unknownCase("draft_language", fallbackRoute, draft.card_id);
    return unknownCase("no_card_in_language", fallbackRoute, cited.card_id);
  }

  const modelRoute = supRoute(p.case_sup_id) ?? INTAKE;
  if (p.proposed_tool === "ask_follow_up") {
    if (!Number.isSafeInteger(input.follow_ups_asked) || input.follow_ups_asked !== 0) {
      return unknownCase("second_clarification", modelRoute, nearMiss);
    }
    // Ask only when ONE fact lets a person act: one question, a named actionable queue, an action for the person
    // (the model's case summary), and the question asks for exactly the one fact that action needs (round 3 D).
    const q = (sendText ?? "").trim();
    const oneQuestion = !/[\r\n]/u.test(q) && (q.match(/\?/gu) ?? []).length === 1 && q.endsWith("?");
    const action = typeof p.case_english_summary === "string" ? p.case_english_summary.trim() : "";
    const actionable = supRoute(p.case_sup_id) !== null && ACTIONABLE_QUEUES.has(modelRoute.queue) && action !== "" &&
      Array.from(action).length <= 280 && !identifierShaped(action);
    const fact = oneQuestion && actionable ? clarificationFact(q, action, p.canonical_english_intent, language) : null;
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
