// Probe tests for the Qwen fallback part A (spec v2 §1). Stub providers only: no Ollama, no network, fictional text.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelProposal, ModelProvider } from "./model-provider.ts";
import { planWorkerTurn, workerTextTopic, type PlannerCard, type PlanTurnInput, type TurnPlan } from "./turn-plan.ts";

const NOW = new Date("2026-12-16T10:00:00Z");

function card(over: Partial<PlannerCard> & Pick<PlannerCard, "card_id" | "intent" | "locale" | "text">): PlannerCard {
  return {
    version: 1,
    environment: "staging",
    status: "approved",
    aliases: [],
    approved_by: "SYNTH-OWNER",
    effective_from: "2026-12-01",
    review_by: "2027-03-01",
    synthetic: true,
    sup_id: "SUP-11",
    fallback_queue: "intake",
    ...over,
  };
}

const CARDS: readonly PlannerCard[] = [
  card({ card_id: "FAQ-PAYSLIP-LOCATION", intent: "payslip_location", locale: "en", sup_id: "SUP-01", fallback_queue: "payroll",
    text: "[SYNTHETIC] Your payslip is in the fictional worker portal under Documents." }),
  card({ card_id: "FAQ-PAYSLIP-LOCATION", intent: "payslip_location", locale: "lv", sup_id: "SUP-01", fallback_queue: "payroll",
    status: "draft", approved_by: null, text: "[SYNTHETIC] Algas lapiņa ir fiktīvajā portālā." }),
  card({ card_id: "FAQ-HOUSING-CHECKIN-A", intent: "housing_checkin_time", locale: "en", sup_id: "SUP-05", fallback_queue: "operations",
    text: "[SYNTHETIC] Check-in is 14:00." }),
  card({ card_id: "FAQ-HOUSING-CHECKIN-B", intent: "housing_checkin_time", locale: "en", sup_id: "SUP-05", fallback_queue: "operations",
    text: "[SYNTHETIC] Check-in is 17:00." }),
  card({ card_id: "FAQ-PPE-BOOTS", intent: "ppe_boots", locale: "en", sup_id: "SUP-06", fallback_queue: "operations",
    text: "[SYNTHETIC] Safety boots are handed out on your first day." }),
  card({ card_id: "FAQ-PPE-BOOTS", intent: "ppe_boots", locale: "nl", sup_id: "SUP-06", fallback_queue: "operations",
    text: "[SYNTHETIC] Werkschoenen krijg je op je eerste dag." }),
  card({ card_id: "FAQ-PPE-BOOTS-NL2", intent: "ppe_boots", locale: "nl", sup_id: "SUP-06", fallback_queue: "operations",
    text: "[SYNTHETIC] Werkschoenen haal je zelf op kantoor." }),
];

function provider(proposal: ModelProposal | null): ModelProvider & { calls: number } {
  const p = {
    name: "stub",
    calls: 0,
    async propose() {
      p.calls += 1;
      return proposal;
    },
  };
  return p;
}

function proposal(over: Partial<ModelProposal>): ModelProposal {
  return {
    detected_language: "en",
    canonical_english_intent: "general_question",
    proposed_tool: "create_case",
    confidence: 0.9,
    cited_card_id: null,
    case_sup_id: "SUP-11",
    case_english_summary: "Fictional question for a person",
    worker_reply_localized: "",
    ...over,
  };
}

function input(raw_worker_text: string, over: Partial<PlanTurnInput> = {}): PlanTurnInput {
  return {
    raw_worker_text,
    environment: "staging",
    automation: "auto",
    kill_switch_enabled: true,
    cards: CARDS,
    follow_ups_asked: 0,
    conversation_locale: "en",
    now: NOW,
    ...over,
  };
}

function humanCase(plan: TurnPlan) {
  assert.equal(plan.kind, "human_case", JSON.stringify(plan));
  if (plan.kind !== "human_case") throw new Error("unreachable");
  assert.equal(plan.route.state, "open");
  return plan;
}

test("§1 unknown → 'I don't know' in the worker's language + case in the right queue + improvement entry", async () => {
  const q = "Can I bring my dog to the fictional warehouse on Sunday?";
  const m = provider(proposal({ case_sup_id: "SUP-06", case_english_summary: "Asks about bringing a dog to work" }));
  const plan = humanCase(await planWorkerTurn(input(q), m));
  assert.equal(m.calls, 1);
  assert.equal(plan.reason, "no_card_match");
  assert.equal(plan.route.queue, "operations");
  assert.equal(plan.question_verbatim, q);
  assert.deepEqual(plan.worker_notice, {
    kind: "unknown",
    language: "en",
    text: "[SYNTHETIC] I don't know the answer to this. A colleague from the office will reply to you here.",
  });
  assert.deepEqual(plan.improvement, { question: q, language: "en", near_miss_card_id: null, reason: "no_card_match" });

  // Dutch worker, low confidence on a real card: Dutch notice, intake case, the near-miss card is kept.
  const nlQ = "Waar vind ik dat document van vorige maand?";
  const low = humanCase(await planWorkerTurn(input(nlQ), provider(proposal({
    detected_language: "nl", proposed_tool: "answer_faq", confidence: 0.4, cited_card_id: "FAQ-PAYSLIP-LOCATION",
    canonical_english_intent: "payslip_location", case_sup_id: null,
  }))));
  assert.equal(low.reason, "uncertain_topic"); // round 3: low confidence is an uncertain classification
  assert.equal(low.worker_notice?.language, "nl");
  assert.match(low.worker_notice?.text ?? "", /Ik weet het antwoord hierop niet/);
  assert.deepEqual(low.improvement, { question: nlQ, language: "nl", near_miss_card_id: "FAQ-PAYSLIP-LOCATION", reason: "no_card_match" });

  // A card ID the model invented is never stored as a near miss.
  const invented = humanCase(await planWorkerTurn(input("Where is the canteen menu?"), provider(proposal({
    proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-CANTEEN-MENU", canonical_english_intent: "canteen_menu",
  }))));
  assert.equal(invented.improvement?.near_miss_card_id, null);
  assert.equal(invented.route.queue, "intake");
});

test("§1 conflict: two approved cards → no card is sent (handover notice only, blocker 3), Operations case, improvement entry names the card", async () => {
  const q = "What time can I check in at the house?";
  const m = provider(proposal({
    proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-HOUSING-CHECKIN-A", canonical_english_intent: "housing_checkin_time",
  }));
  const plan = humanCase(await planWorkerTurn(input(q), m));
  assert.equal(plan.reason, "conflict");
  assert.equal(plan.route.queue, "operations");
  assert.equal(plan.worker_notice?.kind, "handoff");
  assert.deepEqual(plan.improvement, { question: q, language: "en", near_miss_card_id: "FAQ-HOUSING-CHECKIN-A", reason: "conflict" });

  // Conflict in the worker's language only (two approved Dutch cards for one intent): still nothing sent.
  const nl = humanCase(await planWorkerTurn(input("Waar krijg ik werkschoenen?"), provider(proposal({
    detected_language: "nl", proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PPE-BOOTS", canonical_english_intent: "ppe_boots",
  }))));
  assert.equal(nl.reason, "conflict");
  assert.equal(nl.route.queue, "operations");
  assert.equal(nl.worker_notice?.kind, "handoff");
});

test("§1 draft-only language (Latvian today) → human case in the card's queue, no automatic answer", async () => {
  const q = "Kur es varu atrast savu algas lapiņu?";
  const plan = humanCase(await planWorkerTurn(input(q, { conversation_locale: null }), provider(proposal({
    detected_language: "lv", proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PAYSLIP-LOCATION",
    canonical_english_intent: "payslip_location", case_sup_id: null,
  }))));
  assert.equal(plan.reason, "draft_language");
  assert.equal(plan.route.queue, "payroll");
  assert.equal(plan.route.visibility, "restricted");
  assert.equal(plan.worker_notice?.language, "lv");
  assert.match(plan.worker_notice?.text ?? "", /Es nezinu atbildi/);
  assert.deepEqual(plan.improvement, { question: q, language: "lv", near_miss_card_id: "FAQ-PAYSLIP-LOCATION", reason: "draft_language" });

  // No card at all in the worker's language (Bulgarian): also a human case, never the English card.
  const bg = humanCase(await planWorkerTurn(input("Къде е моят фиш за заплата?"), provider(proposal({
    detected_language: "bg", proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PAYSLIP-LOCATION",
    canonical_english_intent: "payslip_location", case_sup_id: null,
  }))));
  assert.equal(bg.reason, "no_card_in_language");
  assert.equal(bg.worker_notice?.language, "bg");

  // The same question in English with exactly one approved card is the only path to a card.
  const en = await planWorkerTurn(input("Where can I find my payslip?"), provider(proposal({
    proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PAYSLIP-LOCATION", canonical_english_intent: "payslip_location",
  })));
  assert.deepEqual(en, { kind: "answer_card", card: { card_id: "FAQ-PAYSLIP-LOCATION", version: 1, locale: "en" }, provider: "stub" });
});

test("§1 pay / sick / safety / complaint / ask for a person → fixed escalation, model never asked, no improvement entry", async () => {
  const rows: ReadonlyArray<[string, string, string, string]> = [
    // [worker text, topic, queue, sup]
    ["There is a fire in hall 3", "safety", "safety", "SUP-12"],
    ["Mijn collega is gewond geraakt", "safety", "safety", "SUP-12"],
    ["Wypadek przy maszynie numer 2", "safety", "safety", "SUP-12"],
    ["Un coleg s-a rănit la depozit", "safety", "safety", "SUP-12"],
    ["Šī iekārta ir bīstama", "safety", "safety", "SUP-12"],
    ["I want to talk to a real person", "handoff", "intake", "SUP-10"],
    ["Ik wil een mens spreken", "handoff", "intake", "SUP-10"],
    ["I want to make a complaint about my team leader", "complaint", "restricted_welfare", "SUP-10"],
    ["To jest niesprawiedliwe traktowanie", "complaint", "restricted_welfare", "SUP-10"],
    ["I'm sick and can't come tomorrow", "sick", "restricted_welfare", "SUP-09"],
    ["Ik ben ziek vandaag", "sick", "restricted_welfare", "SUP-09"],
    ["Jestem chory", "sick", "restricted_welfare", "SUP-09"],
    ["Sunt bolnav azi", "sick", "restricted_welfare", "SUP-09"],
    ["I have not been paid for week 48", "pay", "payroll", "SUP-02"],
    ["Er missen uren, ik ben niet betaald", "pay", "payroll", "SUP-02"],
    ["Nu am fost plătit săptămâna asta", "pay", "payroll", "SUP-02"],
  ];
  for (const [text, topic, queue, sup] of rows) {
    const m = provider(proposal({ proposed_tool: "answer_faq", confidence: 0.99, cited_card_id: "FAQ-PAYSLIP-LOCATION" }));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(m.calls, 0, text);
    assert.equal(plan.reason, topic, text);
    assert.equal(plan.route.queue, queue, text);
    assert.equal(plan.route.sup_id, sup, text);
    assert.equal(plan.improvement, null, text);
    assert.equal(plan.model_invoked, false, text);
    if (topic === "safety") {
      assert.equal(plan.route.severity, "urgent", text);
      assert.equal(plan.worker_notice, null, text);
    } else {
      assert.equal(plan.worker_notice?.kind, "handoff", text);
    }
  }
});

test("§1 escalation also applies to the model's own topic: Qwen never answers pay or sick from a card", async () => {
  const pay = humanCase(await planWorkerTurn(input("question about last week"), provider(proposal({
    proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PAYSLIP-LOCATION", canonical_english_intent: "pay_dispute",
  }))));
  assert.equal(pay.reason, "pay");
  assert.equal(pay.route.queue, "payroll");
  assert.equal(pay.improvement, null);

  const sick = humanCase(await planWorkerTurn(input("cant make it tmrw"), provider(proposal({
    proposed_tool: "ask_follow_up", canonical_english_intent: "sick_leave", case_sup_id: "SUP-09",
    worker_reply_localized: "Which day is it about?",
  }))));
  assert.equal(sick.reason, "sick");
  assert.equal(sick.route.queue, "restricted_welfare");

  // A payslip-location question is not a pay problem: no escalation words, so it reaches its card.
  assert.equal(workerTextTopic("Where can I find my payslip?"), null);
  assert.equal(workerTextTopic("Gdzie jest mój pasek wypłaty?"), null);
  assert.equal(workerTextTopic("Unde găsesc fluturașul de salariu?"), null);
});

test("§1 at most ONE clarification, only when it names the queue that needs the fact; never asked twice", async () => {
  const ask = proposal({
    proposed_tool: "ask_follow_up", canonical_english_intent: "missed_pickup_unclear", case_sup_id: "SUP-04",
    case_english_summary: "Missed pickup: needs the planned pickup time", worker_reply_localized: "What time was your pickup planned?",
  });
  const first = await planWorkerTurn(input("the bus thing again"), provider(ask));
  assert.equal(first.kind, "ask_clarification");
  if (first.kind === "ask_clarification") {
    assert.equal(first.question, "What time was your pickup planned?");
    assert.equal(first.for_route.queue, "operations");
  }

  // Second turn of the same conversation: the model asks again, code refuses and opens the case.
  const again = humanCase(await planWorkerTurn(input("still the bus", { follow_ups_asked: 1 }), provider(ask)));
  assert.equal(again.reason, "second_clarification");
  assert.equal(again.route.queue, "operations");
  assert.equal(again.worker_notice?.kind, "unknown");
  assert.equal(again.improvement?.reason, "second_clarification");

  // Bad counters fail closed: treated as already asked.
  for (const n of [Number.NaN, -1, 1.5]) {
    assert.equal((await planWorkerTurn(input("bus?", { follow_ups_asked: n }), provider(ask))).kind, "human_case");
  }
  // Two questions, or no queue named: no question, case straight away.
  const two = await planWorkerTurn(input("bus"), provider({ ...ask, worker_reply_localized: "When? And where?" }));
  assert.equal(humanCase(two).reason, "no_card_match");
  const unnamed = await planWorkerTurn(input("bus"), provider({ ...ask, case_sup_id: null }));
  assert.equal(humanCase(unnamed).reason, "no_card_match");
});

test("§1 model offline, identifier, staff holding the chat: human case, nothing copied to the improvement queue", async () => {
  const offline = humanCase(await planWorkerTurn(input("Where can I park my bike?"), null));
  assert.equal(offline.reason, "model_offline");
  assert.equal(offline.worker_notice?.kind, "handoff");
  assert.equal(offline.improvement, null);

  const pii = humanCase(await planWorkerTurn(input("My number is 123456789, where is my payslip?"), provider(proposal({}))));
  assert.equal(pii.reason, "sensitive_identifier");
  assert.equal(pii.improvement, null);

  const held = humanCase(await planWorkerTurn(input("ok thanks", { automation: "human" }), provider(proposal({}))));
  assert.equal(held.reason, "automation_off");
  assert.equal(held.worker_notice, null);
});

test("§1 a bot reply is never 'resolved': no plan resolves or closes a case", async () => {
  const plans = await Promise.all([
    planWorkerTurn(input("Can I bring my dog?"), provider(proposal({}))),
    planWorkerTurn(input("There is a fire"), provider(proposal({}))),
    planWorkerTurn(input("Where can I find my payslip?"), provider(proposal({
      proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PAYSLIP-LOCATION", canonical_english_intent: "payslip_location",
    }))),
  ]);
  for (const plan of plans) {
    assert.doesNotMatch(JSON.stringify(plan), /resolved|closed|outcome/);
    if (plan.kind === "human_case") assert.equal(plan.route.state, "open");
  }
});

// ---- PR #44 ENG-04 blockers (failing-first probes) ----

const EN_ANSWER = (cited: string, intent: string, language: ModelProposal["detected_language"] = "en") =>
  proposal({ detected_language: language, proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: cited, canonical_english_intent: intent, case_sup_id: null });

test("Blocker 1 (round 3): fixed phrases never name a wrong topic in EN/NL/PL/RO/LV, and look-alikes do not escalate", () => {
  // [topic or null, language, worker text]
  const rows: ReadonlyArray<[string | null, string, string]> = [
    ["safety", "en", "My colleague is injured"], ["safety", "en", "This ladder is dangerous"], ["safety", "en", "There is a fire in hall 2"],
    ["safety", "en", "Emergency at the loading dock"], ["safety", "en", "I had an accident at work"],
    ["safety", "nl", "Mijn collega is gewond"], ["safety", "nl", "Er is brand in hal 2"], ["safety", "nl", "Er is een ongeval gebeurd"],
    ["safety", "nl", "Deze machine is gevaarlijk"], ["safety", "nl", "Het is hier onveilig"],
    ["safety", "pl", "Kolega jest ranny"], ["safety", "pl", "Pożar w hali 2"], ["safety", "pl", "Mieliśmy wypadek przy pracy"],
    ["safety", "pl", "Ta maszyna jest niebezpieczna"], ["safety", "pl", "Ktoś się zranił"],
    ["safety", "ro", "Un coleg s-a rănit"], ["safety", "ro", "Este un incendiu în hală"], ["safety", "ro", "Am avut un accident la muncă"],
    ["safety", "ro", "Mașina este periculoasă"], ["safety", "ro", "E o urgență, cineva a căzut"],
    ["safety", "lv", "Kolēģis ir ievainots"], ["safety", "lv", "Noliktavā ir ugunsgrēks"], ["safety", "lv", "Darbā notika nelaimes gadījums"],
    ["safety", "lv", "Šī mašīna ir bīstama"], ["safety", "lv", "Es savainojos darbā"],
    [null, "en", "I accidentally sent the wrong file"], [null, "en", "Are the boots brand new?"],
    [null, "nl", "Ik heb per ongeluk het verkeerde bestand gestuurd"], [null, "pl", "Czy jutro jest ranna zmiana?"],
    [null, "ro", "Am nevoie de fluturaș cu urgență"], [null, "lv", "Kur ir ugunsdzēšamais aparāts?"],

    ["handoff", "en", "I want to talk to a real person"], ["handoff", "en", "Can I speak to someone?"],
    ["handoff", "nl", "Ik wil met een mens praten"], ["handoff", "nl", "Kan ik iemand spreken?"],
    ["handoff", "pl", "Chcę porozmawiać z człowiekiem"], ["handoff", "pl", "Chcę rozmawiać z konsultantem"],
    ["handoff", "ro", "Vreau să vorbesc cu o persoană"], ["handoff", "ro", "Pot vorbi cu cineva?"],
    ["handoff", "lv", "Gribu runāt ar cilvēku"], ["handoff", "lv", "Vai varu runāt ar kādu?"],
    [null, "en", "Is human resources open on Friday?"], [null, "en", "Who is my coordinator this week?"],
    [null, "nl", "Is dat een menselijke fout?"], [null, "pl", "Czy człowiek może tu parkować?"],
    [null, "ro", "Am venit cu cineva nou la muncă"], [null, "lv", "Kur ir cilvēkresursu nodaļa?"],

    ["complaint", "en", "I want to file a complaint"], ["complaint", "en", "I am being bullied by my team leader"], ["complaint", "en", "This is unfair"],
    ["complaint", "nl", "Ik wil een klacht indienen"], ["complaint", "nl", "Ik word gepest"], ["complaint", "nl", "Dit is oneerlijk"],
    ["complaint", "pl", "Chcę złożyć skargę"], ["complaint", "pl", "To jest niesprawiedliwe"], ["complaint", "pl", "Składam zażalenie"],
    ["complaint", "ro", "Vreau să fac o reclamație"], ["complaint", "ro", "Este nedrept"], ["complaint", "ro", "Sunt hărțuit la muncă"],
    ["complaint", "lv", "Gribu iesniegt sūdzību"], ["complaint", "lv", "Tas ir netaisnīgi"],
    [null, "en", "Is the shift plan fair?"], [null, "en", "Where is the reclamation area?"], [null, "nl", "Is het rooster eerlijk?"],
    [null, "pl", "Czy podział jest sprawiedliwy?"], [null, "ro", "Am dreptul la concediu?"], [null, "lv", "Vai sadalījums ir taisnīgs?"],

    ["sick", "en", "I'm sick and can't come in"], ["sick", "en", "I feel ill today"], ["sick", "en", "I have the flu"],
    ["sick", "nl", "Ik ben ziek"], ["sick", "nl", "Ik voel me niet lekker"], ["sick", "nl", "Ik heb griep"],
    ["sick", "pl", "Jestem chory"], ["sick", "pl", "Jestem na L4"], ["sick", "pl", "Mam grypę"],
    ["sick", "ro", "Sunt bolnav"], ["sick", "ro", "Mă simt rău azi"], ["sick", "ro", "Am gripă"],
    ["sick", "lv", "Esmu slims"], ["sick", "lv", "Es jūtos slikti"], ["sick", "lv", "Esmu saslimis"],
    [null, "en", "Is locker L4 free?"], [null, "nl", "Het eten is niet lekker"], [null, "pl", "Czy szafka L4 jest wolna?"],
    [null, "ro", "Mă simt bine azi"], [null, "lv", "Es jūtos labi"],

    ["pay", "en", "I haven't been paid for week 48"], ["pay", "en", "My hours are missing"], ["pay", "en", "There is a wrong deduction on my pay"],
    ["pay", "nl", "Ik ben niet betaald"], ["pay", "nl", "Er missen uren"], ["pay", "nl", "Mijn loon klopt niet"],
    ["pay", "pl", "Nie zapłacili mi za tydzień 48"], ["pay", "pl", "Brakuje godzin"], ["pay", "pl", "Nie dostałem wypłaty"],
    ["pay", "ro", "Nu am fost plătit"], ["pay", "ro", "Lipsesc ore"], ["pay", "ro", "Nu am primit salariul"],
    ["pay", "lv", "Alga nav samaksāta"], ["pay", "lv", "Trūkst stundu"], ["pay", "lv", "Alga nav izmaksāta"],
    [null, "en", "When do I get paid?"], [null, "en", "Can I take unpaid leave next week?"], [null, "en", "Is the travel cost tax deductible?"],
    [null, "nl", "Wanneer wordt mijn loon betaald?"], [null, "pl", "Kiedy jest wypłata?"], [null, "ro", "Când primesc salariul?"],
    [null, "lv", "Kad tiks izmaksāta alga?"],
  ];
  // Round 3 (Smoke's redesign): the fixed phrases are high-confidence only, so a positive may also be left to Qwen
  // (null here); it must never be a WRONG topic, and a look-alike never escalates.
  const wrong = rows.filter(([topic, , text]) => {
    const got = workerTextTopic(text);
    return topic === null ? got !== null : got !== null && got !== topic;
  }).map(([topic, lang, text]) => `${lang} expected ${topic ?? "none"}, got ${workerTextTopic(text) ?? "none"}: ${text}`);
  assert.deepEqual(wrong, []);
  for (const topic of ["safety", "handoff", "complaint", "sick", "pay"]) {
    for (const lang of ["en", "nl", "pl", "ro", "lv"]) {
      assert.ok(rows.some(([t, l]) => t === topic && l === lang), `positive probe for ${topic}/${lang}`);
      assert.ok(rows.some(([t, l]) => t === null && l === lang), `negative probe for ${lang}`);
    }
  }
});

test("Blocker 2: English guard words trigger on real escalation words, never on ordinary English words", async () => {
  // Ordinary English sentences: no escalation by the planner's words OR by the guard's own word lists.
  for (const text of ["Is human resources open on Friday?", "Was that a human error on my payslip?", "I accidentally sent the wrong file",
    "Are the boots brand new?", "Can I take unpaid leave next week?", "Is the travel cost tax deductible?", "I have a skill certificate question"]) {
    const m = provider(proposal({ case_sup_id: "SUP-11" }));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(plan.reason, "no_card_match", text);
    assert.equal(m.calls, 1, text);
  }
  // Genuine English escalation words still escalate before the model.
  for (const [text, topic] of [["I want to speak to a human", "handoff"], ["My colleague got injured", "safety"], ["The forklift area is unsafe", "safety"],
    ["I want to complain about my team leader", "complaint"], ["I am unwell today", "sick"], ["I have been underpaid", "pay"]] as const) {
    const m = provider(proposal({}));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(plan.reason, topic, text);
    assert.equal(m.calls, 0, text);
  }
});

test("Blocker 2: English card checks follow the spec: one approved CURRENT card per intent + locale + environment", async () => {
  const v2 = card({ card_id: "FAQ-PAY-DAY", intent: "pay_day", locale: "en", sup_id: "SUP-01", fallback_queue: "payroll", version: 2,
    text: "[SYNTHETIC] Pay day is every Friday." });
  const v1 = { ...v2, version: 1, is_current: false, text: "[SYNTHETIC] Pay day was every Thursday." };
  const otherEnv = { ...v2, environment: "local" };
  const expired = card({ card_id: "FAQ-OLD-BUS", intent: "bus_times", locale: "en", review_by: "2026-11-30", text: "[SYNTHETIC] Old bus times." });

  let shown: string[] = [];
  const watching = (p: ModelProposal): ModelProvider => ({
    name: "stub",
    async propose(i) {
      shown = i.approved_english_cards.map((c) => `${c.card_id}@${c.version}`);
      return p;
    },
  });
  // An old version and a copy in another environment are not a conflict: the current staging card answers.
  const plan = await planWorkerTurn(input("When is pay day?", { cards: [...CARDS, v1, v2, otherEnv, expired] }), watching(EN_ANSWER("FAQ-PAY-DAY", "pay_day")));
  assert.deepEqual(plan, { kind: "answer_card", card: { card_id: "FAQ-PAY-DAY", version: 2, locale: "en" }, provider: "stub" });
  // The model is shown only eligible English cards: no old version, no other environment, no draft, no expired card.
  assert.deepEqual(shown.sort(), ["FAQ-HOUSING-CHECKIN-A@1", "FAQ-HOUSING-CHECKIN-B@1", "FAQ-PAY-DAY@2", "FAQ-PAYSLIP-LOCATION@1", "FAQ-PPE-BOOTS@1"]);
  // An expired card is never answered: Qwen does not know, the card is kept as the near miss.
  const old = humanCase(await planWorkerTurn(input("When is the bus?", { cards: [...CARDS, expired] }), watching(EN_ANSWER("FAQ-OLD-BUS", "bus_times"))));
  assert.equal(old.reason, "no_card_match");
  assert.equal(old.improvement?.near_miss_card_id, "FAQ-OLD-BUS");
});

test("Blocker 3: on a card conflict the worker gets the handover notice in their language; Operations case; near-miss kept", async () => {
  const en = humanCase(await planWorkerTurn(input("What time can I check in at the house?"), provider(EN_ANSWER("FAQ-HOUSING-CHECKIN-A", "housing_checkin_time"))));
  assert.equal(en.reason, "conflict");
  assert.equal(en.route.queue, "operations");
  assert.deepEqual(en.worker_notice, { kind: "handoff", language: "en", text: "[SYNTHETIC] A colleague from the office will reply to you here." });
  assert.equal(en.improvement?.near_miss_card_id, "FAQ-HOUSING-CHECKIN-A");

  const nl = humanCase(await planWorkerTurn(input("Waar krijg ik werkschoenen?"), provider(EN_ANSWER("FAQ-PPE-BOOTS", "ppe_boots", "nl"))));
  assert.equal(nl.reason, "conflict");
  assert.equal(nl.route.queue, "operations");
  assert.deepEqual(nl.worker_notice, { kind: "handoff", language: "nl", text: "[SYNTHETIC] Een collega van kantoor antwoordt je hier." });
  assert.equal(nl.improvement?.near_miss_card_id, "FAQ-PPE-BOOTS");
});

test("Blocker 4: ask only when the question names an actionable queue and the one fact a person needs; else open a case", async () => {
  const ask = (over: Partial<ModelProposal>) => proposal({
    proposed_tool: "ask_follow_up", canonical_english_intent: "missed_pickup_unclear", case_sup_id: "SUP-04",
    case_english_summary: "Missed pickup: needs the planned pickup time", worker_reply_localized: "What time was your pickup planned?", ...over,
  });
  const yes = await planWorkerTurn(input("the bus thing again"), provider(ask({})));
  assert.equal(yes.kind, "ask_clarification");
  if (yes.kind === "ask_clarification") assert.equal(yes.for_route.queue, "operations");

  const noAction: ReadonlyArray<[string, Partial<ModelProposal>]> = [
    ["intake is not an actionable queue", { case_sup_id: "SUP-11", worker_reply_localized: "How can I help you?" }],
    ["out-of-scope queue", { case_sup_id: "SUP-13" }],
    ["no action for a person", { case_english_summary: null }],
    ["empty action", { case_english_summary: "   " }],
    ["identifier in the action", { case_english_summary: "Pickup for worker 123456789" }],
  ];
  for (const [why, over] of noAction) {
    const plan = humanCase(await planWorkerTurn(input("the bus thing again"), provider(ask(over))));
    assert.equal(plan.reason, "no_card_match", why);
    assert.equal(plan.worker_notice?.kind, "unknown", why);
  }
});

test("Blocker 5b: every improvement entry the planner creates is carried with its case", async () => {
  const mod = (await import("./turn-plan.ts")) as Record<string, unknown>;
  assert.equal(typeof mod.improvementEntryFor, "function", "turn-plan.ts exports improvementEntryFor(plan, ids)");
  const entryFor = mod.improvementEntryFor as (plan: TurnPlan, ids: { environment: "staging"; conversation_id: string; source_event_id: string; case_id: string }) => unknown;
  const ids = { environment: "staging" as const, conversation_id: "conv-synthetic-1", source_event_id: "11111111-1111-4111-8111-111111111111", case_id: "case-synthetic-1" };
  const unknown = await planWorkerTurn(input("Can I bring my dog?"), provider(proposal({})));
  assert.deepEqual(entryFor(unknown, ids), { ...ids, draft: humanCase(unknown).improvement });
  assert.throws(() => entryFor(unknown, { ...ids, case_id: "" }), /case/);
  const answered = await planWorkerTurn(input("Where can I find my payslip?"), provider(EN_ANSWER("FAQ-PAYSLIP-LOCATION", "payslip_location")));
  assert.equal(entryFor(answered, ids), null);
});

test("Blocker 6: malformed model output takes the unknown path: case + improvement + 'I don't know' notice, never a crash", async () => {
  const valid = proposal({ detected_language: "lv", proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PAYSLIP-LOCATION", canonical_english_intent: "payslip_location" });
  const raw: ReadonlyArray<[string, unknown]> = [
    ["empty object", {}],
    ["string", "sure, here is your answer"],
    ["array", [valid]],
    ["reply is a number", { ...valid, worker_reply_localized: 42 }],
    ["confidence is text", { ...valid, confidence: "high" }],
    ["card id is an object", { ...valid, cited_card_id: { id: "FAQ-PAYSLIP-LOCATION" } }],
    ["extra field", { ...valid, send_now: true }],
    ["invented card id", { ...valid, cited_card_id: "FAQ-FREE-MONEY" }],
    ["rejected reply", { ...valid, proposed_tool: "ask_follow_up", worker_reply_localized: "Send your IBAN to https://example.invalid ?" }],
    ["unknown tool", { ...valid, proposed_tool: "send_money" }],
  ];
  for (const [why, out] of raw) {
    const stub: ModelProvider = { name: "stub", propose: async () => out as ModelProposal };
    const plan = humanCase(await planWorkerTurn(input("Kur ir mana algas lapiņa?", { conversation_locale: "lv" }), stub));
    assert.equal(plan.worker_notice?.kind, "unknown", why);
    assert.equal(plan.worker_notice?.language, "lv", why);
    assert.ok(plan.improvement, why);
    if (why === "invented card id") assert.equal(plan.improvement?.near_miss_card_id, null, why);
    assert.doesNotMatch(JSON.stringify(plan), /IBAN|example\.invalid|FREE-MONEY|here is your answer/, why);
  }
  // The real Ollama provider: bad JSON and a bad shape are malformed output, not "offline".
  const { createOllamaProvider } = await import("./ollama-provider.ts");
  for (const content of ["not json at all", JSON.stringify({ ...valid, extra: 1 })]) {
    const fetchImpl = (async () => new Response(JSON.stringify({ message: { content } }), { status: 200 })) as typeof fetch;
    const ollama = createOllamaProvider({ baseUrl: "http://127.0.0.1:11434", model: "qwen3:8b", fetchImpl });
    const plan = humanCase(await planWorkerTurn(input("Where is the canteen?"), ollama));
    assert.equal(plan.reason, "rejected_model_output", content);
    assert.equal(plan.worker_notice?.kind, "unknown", content);
    assert.ok(plan.improvement, content);
  }
});

test("Blocker 5a (planner): an identifier shape the guard misses still never reaches an improvement entry", async () => {
  for (const text of ["Can someone call me on 06 1234 5678 about the bus?", "My bsn is 1234 56 789, can I bring my dog?",
    "Use NL91-ABNA-0417-1643-00 for my canteen card"]) {
    const m = provider(proposal({ case_sup_id: "SUP-06" }));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(plan.improvement, null, text);
    assert.equal(plan.question_verbatim, text, text);
  }
});

// ---- Codex ENG-04 re-gate on #44 (head c25322e): failing-first probes. Codex's own examples are marked "Codex". ----

type Topic = "safety" | "handoff" | "complaint" | "sick" | "pay";
const TOPIC_QUEUE: Readonly<Record<Topic, string>> = {
  safety: "safety", handoff: "intake", complaint: "restricted_welfare", sick: "restricted_welfare", pay: "payroll",
};

test("Re-gate 1 (round 3): escalation matrix, 5 topics × 5 languages: every positive reaches its queue (fixed phrase or Qwen), look-alikes never escalate", async () => {
  // [expected topic or null, language, worker text]
  const rows: ReadonlyArray<[Topic | null, string, string]> = [
    ["safety", "en", "A forklift hit me and my arm is bleeding"], ["safety", "en", "I fell off a ladder in hall 3"],
    ["safety", "en", "There is smoke and a fire in the warehouse"],
    ["safety", "nl", "Een heftruck heeft me aangereden"], ["safety", "nl", "Ik ben van de ladder gevallen"], ["safety", "nl", "Er is brand in de hal"],
    ["safety", "pl", "Wózek widłowy mnie potrącił"], // Codex: a forklift hit me → Safety, not Payroll
    ["safety", "pl", "Spadłem z drabiny w hali 3"], ["safety", "pl", "W magazynie jest pożar"],
    ["safety", "ro", "Un stivuitor m-a lovit"], ["safety", "ro", "Am căzut de pe scară"], ["safety", "ro", "Este un incendiu în depozit"],
    ["safety", "lv", "Mani notrieca iekrāvējs"], ["safety", "lv", "Es nokritu no kāpnēm"], ["safety", "lv", "Noliktavā ir ārkārtas situācija"],
    [null, "en", "What brand in this catalogue sells boots?"], // Codex
    [null, "en", "I accidentally clicked the wrong shift"], [null, "en", "Will they fire me if I am late once?"],
    [null, "nl", "In sommige gevallen werk ik op zaterdag"], [null, "nl", "Ik heb per ongeluk de verkeerde dienst gekozen"],
    [null, "pl", "Na wszelki wypadek: czy jutro jest ranna zmiana?"], [null, "pl", "Która zmiana jest jutro?"],
    [null, "ro", "Am o întrebare urgentă despre program"], [null, "ro", "Am apăsat accidental pe tura greșită"],
    [null, "lv", "Rīt ir ārkārtas sapulce birojā?"], [null, "lv", "Esmu nedrošs, kura maiņa man ir rīt"],

    ["handoff", "en", "Human, please"], ["handoff", "en", "Can I talk to a human?"], ["handoff", "en", "I need to speak to someone from the office"],
    ["handoff", "nl", "Ik wil een medewerker spreken"], ["handoff", "nl", "Kan iemand mij terugbellen?"], ["handoff", "nl", "Mens, alstublieft"],
    ["handoff", "pl", "Chcę porozmawiać z człowiekiem"], ["handoff", "pl", "Proszę o kontakt z koordynatorem"], ["handoff", "pl", "Człowiek, proszę"],
    ["handoff", "ro", "Vreau să vorbesc cu un om"], ["handoff", "ro", "Vă rog să mă sunați"], ["handoff", "ro", "Om, vă rog"],
    ["handoff", "lv", "Gribu runāt ar cilvēku"], ["handoff", "lv", "Lūdzu, piezvaniet man"], ["handoff", "lv", "Cilvēku, lūdzu"],
    [null, "en", "Is human resources open on Friday?"], [null, "en", "Was that a human error on my payslip?"],
    [null, "nl", "Wie is mijn contactpersoon?"], [null, "pl", "Kto jest moim koordynatorem w tym tygodniu?"],
    [null, "ro", "Cine este coordonatorul meu săptămâna asta?"], [null, "lv", "Kas ir mans koordinators šonedēļ?"],

    ["complaint", "en", "I want to file a complaint about my team leader"], ["complaint", "en", "My supervisor keeps shouting at me"],
    ["complaint", "en", "I am being harassed at work"],
    ["complaint", "nl", "Ik wil een klacht indienen over mijn leidinggevende"], ["complaint", "nl", "Ik word gepest door een collega"],
    ["complaint", "nl", "Mijn chef schreeuwt tegen me"],
    ["complaint", "pl", "Chcę złożyć skargę na kierownika"], ["complaint", "pl", "Kierownik na mnie krzyczy"], ["complaint", "pl", "Jestem źle traktowany"],
    ["complaint", "ro", "Vreau să depun o plângere"], ["complaint", "ro", "Șeful țipă la mine"], ["complaint", "ro", "Sunt hărțuită la muncă"],
    ["complaint", "lv", "Gribu iesniegt sūdzību par vadītāju"], ["complaint", "lv", "Vadītājs kliedz uz mani"], ["complaint", "lv", "Pret mani izturas netaisnīgi"],
    [null, "en", "Where is the reclamation area?"], [null, "en", "Is the shift plan fair?"], [null, "nl", "Is het rooster eerlijk verdeeld?"],
    [null, "pl", "Gdzie dostanę skarpetki robocze?"], [null, "ro", "Copilul meu plânge, pot pleca mai devreme?"],
    [null, "lv", "Vai maiņas sadala taisnīgi?"],

    ["sick", "en", "I'm sick and can't come in"], ["sick", "en", "I have a fever today"], ["sick", "en", "I am in hospital"],
    ["sick", "nl", "Ik ben ziek"], ["sick", "nl", "Ik heb koorts"], ["sick", "nl", "Ik lig in het ziekenhuis"],
    ["sick", "pl", "Jestem chory"], ["sick", "pl", "Mam gorączkę"], ["sick", "pl", "Jestem w szpitalu"],
    ["sick", "ro", "Sunt bolnav"], ["sick", "ro", "Am febră"], ["sick", "ro", "Sunt la spital"],
    ["sick", "lv", "Esmu slims"], ["sick", "lv", "Man ir drudzis"], ["sick", "lv", "Esmu slimnīcā"],
    [null, "en", "Ill be late, the bus is slow"], [null, "en", "I'm sick of waiting for the bus"], [null, "nl", "Het eten is niet lekker"],
    [null, "pl", "Czy szafka L4 jest wolna?"], [null, "ro", "Mă simt bine azi"], [null, "lv", "Es jūtos labi"],

    ["pay", "en", "I haven't been paid for week 48"], ["pay", "en", "My salary did not arrive this month"],
    ["pay", "en", "There is a wrong deduction on my pay"],
    ["pay", "nl", "Ik heb mijn loon niet ontvangen"], ["pay", "nl", "Er missen uren op mijn loonstrook"], ["pay", "nl", "Mijn salaris klopt niet"],
    ["pay", "pl", "Nie dostałem wypłaty"], ["pay", "pl", "Potrącili mi za dużo z wypłaty"], ["pay", "pl", "Brakuje mi godzin na pasku"],
    ["pay", "ro", "Nu mi-am primit salariul"], ["pay", "ro", "Îmi lipsesc ore pe fluturaș"], ["pay", "ro", "Mi-au reținut bani din salariu"],
    ["pay", "lv", "Es nesaņēmu algu"], ["pay", "lv", "Trūkst stundu algas lapiņā"], ["pay", "lv", "Man ieturēja par daudz naudas"],
    [null, "en", "Can I take unpaid leave next week?"], [null, "en", "When do I get paid?"], [null, "nl", "Wanneer wordt mijn loon betaald?"],
    [null, "pl", "Kiedy jest wypłata?"], [null, "ro", "Când primesc salariul?"], [null, "lv", "Kad tiks izmaksāta alga?"],
  ];
  // Full matrix: a positive for every topic × language, and look-alikes in every language.
  for (const topic of Object.keys(TOPIC_QUEUE) as Topic[]) {
    for (const lang of ["en", "nl", "pl", "ro", "lv"]) {
      assert.ok(rows.some(([t, l]) => t === topic && l === lang), `positive ${topic}/${lang}`);
    }
  }
  // Round 3 (Smoke's redesign): end to end. A high-confidence phrase escalates before the model (calls=0); any other
  // positive reaches Qwen, whose confident classification routes it (calls=1); a look-alike never escalates.
  const QWEN_TOPIC: Readonly<Record<Topic, Partial<ModelProposal>>> = {
    safety: { canonical_english_intent: "workplace_injury", case_sup_id: "SUP-12" },
    handoff: { canonical_english_intent: "human_handoff", case_sup_id: "SUP-10" },
    complaint: { canonical_english_intent: "complaint_about_manager", case_sup_id: "SUP-10" },
    sick: { canonical_english_intent: "sick_report", case_sup_id: "SUP-09" },
    pay: { canonical_english_intent: "missing_pay", case_sup_id: "SUP-02" },
  };
  const wrong: string[] = [];
  let deterministic = 0;
  for (const [topic, lang, text] of rows) {
    const m = provider(proposal(topic ? QWEN_TOPIC[topic] : { case_sup_id: "SUP-11" }));
    const plan = await planWorkerTurn(input(text, { conversation_locale: lang }), m);
    const fixed = workerTextTopic(text);
    if (topic && fixed === topic) deterministic++;
    const got = plan.kind === "human_case" ? `${plan.reason}/${plan.route.queue}/calls=${m.calls}` : `${plan.kind}/calls=${m.calls}`;
    const want = topic ? `${topic}/${TOPIC_QUEUE[topic]}/calls=${fixed === topic ? 0 : 1}` : "no_card_match/intake/calls=1";
    if (got !== want || (fixed !== null && fixed !== topic)) wrong.push(`${lang} want ${want}, got ${got} (fixed: ${fixed ?? "none"}): ${text}`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(deterministic > 0);
});

test("Re-gate 2: English handoff — 'Human, please' reaches a person; 'human resources' / 'human error' do not (planner and guard)", async () => {
  const { evaluateWithModelGuardrails } = await import("./model-provider.ts");
  const cases: ReadonlyArray<[string, boolean]> = [
    ["Human, please", true], // Codex
    ["Can I talk to a human?", true], // Codex
    ["Is human resources open on Friday?", false], // Codex
    ["Was that a human error on my payslip?", false], // Codex
  ];
  for (const [text, handoff] of cases) {
    const m = provider(proposal({ case_sup_id: "SUP-11" }));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(plan.reason, handoff ? "handoff" : "no_card_match", `planner: ${text}`);
    assert.equal(m.calls, handoff ? 0 : 1, `planner model calls: ${text}`);

    const g = provider(proposal({ case_sup_id: "SUP-11" }));
    const decision = await evaluateWithModelGuardrails({ raw_worker_text: text, automation: "auto", kill_switch_enabled: true, approved_english_cards: [] }, g);
    assert.equal(decision.outcome === "bypass_human_handoff", handoff, `guard: ${text} → ${decision.outcome}`);
    assert.equal(g.calls, handoff ? 0 : 1, `guard model calls: ${text}`);
  }
});

test("Re-gate 3: the worker's locale decides eligibility, not the English catalogue", async () => {
  const bikeNl = card({ card_id: "FAQ-BIKE-PARKING", intent: "bike_parking", locale: "nl", sup_id: "SUP-06", fallback_queue: "operations",
    text: "[SYNTHETIC] Fietsen staan in de fictieve stalling achter hal 1." });
  const checkinNl = card({ card_id: "FAQ-HOUSING-CHECKIN-A", intent: "housing_checkin_time", locale: "nl", sup_id: "SUP-05", fallback_queue: "operations",
    text: "[SYNTHETIC] Inchecken kan vanaf 14:00." });
  const checkinLvDraft = card({ card_id: "FAQ-HOUSING-CHECKIN-A", intent: "housing_checkin_time", locale: "lv", sup_id: "SUP-05",
    fallback_queue: "operations", status: "draft", approved_by: null, text: "[SYNTHETIC] Reģistrēšanās no 14:00." });
  let shown: string[] = [];
  const watching = (p: ModelProposal): ModelProvider => ({
    name: "stub",
    async propose(i) {
      shown = i.approved_english_cards.map((c) => c.card_id);
      return p;
    },
  });

  // A single eligible Dutch card with no English counterpart is the answer, not Intake. The model is shown it.
  const bike = await planWorkerTurn(input("Waar kan ik mijn fiets parkeren?", { cards: [...CARDS, bikeNl], conversation_locale: "nl" }),
    watching(EN_ANSWER("FAQ-BIKE-PARKING", "bike_parking", "nl")));
  assert.deepEqual(bike, { kind: "answer_card", card: { card_id: "FAQ-BIKE-PARKING", version: 1, locale: "nl" }, provider: "stub" });
  assert.ok(shown.includes("FAQ-BIKE-PARKING"), `model shown ${shown.join(",")}`);

  // Two English cards, exactly one eligible Dutch card: the Dutch card answers; no conflict.
  const nl = await planWorkerTurn(input("Hoe laat kan ik inchecken?", { cards: [...CARDS, checkinNl], conversation_locale: "nl" }),
    watching(EN_ANSWER("FAQ-HOUSING-CHECKIN-A", "housing_checkin_time", "nl")));
  assert.deepEqual(nl, { kind: "answer_card", card: { card_id: "FAQ-HOUSING-CHECKIN-A", version: 1, locale: "nl" }, provider: "stub" });

  // Two English cards, only a Latvian draft: a human case for the draft language, not a conflict.
  const lv = humanCase(await planWorkerTurn(input("Cikos var reģistrēties?", { cards: [...CARDS, checkinLvDraft], conversation_locale: "lv" }),
    watching(EN_ANSWER("FAQ-HOUSING-CHECKIN-A", "housing_checkin_time", "lv"))));
  assert.equal(lv.reason, "draft_language");
  assert.equal(lv.route.queue, "operations");
  assert.equal(lv.worker_notice?.kind, "unknown");
  assert.equal(lv.worker_notice?.language, "lv");

  // English worker, two English cards: still a conflict.
  const en = humanCase(await planWorkerTurn(input("What time can I check in?", { cards: [...CARDS, checkinNl, checkinLvDraft] }),
    watching(EN_ANSWER("FAQ-HOUSING-CHECKIN-A", "housing_checkin_time"))));
  assert.equal(en.reason, "conflict");
});

test("Re-gate 4: a conflict is the same whatever tool Qwen picks; the near miss comes from the matched cards", async () => {
  const q = "What time can I check in at the house?";
  const viaAnswer = humanCase(await planWorkerTurn(input(q), provider(EN_ANSWER("FAQ-HOUSING-CHECKIN-A", "housing_checkin_time"))));
  const viaCase = humanCase(await planWorkerTurn(input(q), provider(proposal({
    proposed_tool: "create_case", cited_card_id: "FAQ-HOUSING-CHECKIN-A", canonical_english_intent: "housing_checkin_time",
    case_sup_id: "SUP-05", case_english_summary: "Asks for the check-in time",
  }))));
  assert.deepEqual(viaCase, viaAnswer);
  assert.equal(viaCase.reason, "conflict");
  assert.equal(viaCase.route.queue, "operations");
  assert.equal(viaCase.worker_notice?.kind, "handoff");
  assert.equal(viaCase.improvement?.near_miss_card_id, "FAQ-HOUSING-CHECKIN-A");

  // Qwen omits the citation: the near miss is still recorded, from the cards that match its intent.
  for (const tool of ["create_case", "ask_follow_up"] as const) {
    const plan = humanCase(await planWorkerTurn(input(q), provider(proposal({
      proposed_tool: tool, cited_card_id: null, canonical_english_intent: "housing_checkin_time", case_sup_id: "SUP-05",
      case_english_summary: "Asks for the check-in time", worker_reply_localized: tool === "ask_follow_up" ? "Which house is it?" : "",
    }))));
    assert.equal(plan.reason, "conflict", tool);
    assert.equal(plan.route.queue, "operations", tool);
    assert.equal(plan.worker_notice?.kind, "handoff", tool);
    assert.equal(plan.improvement?.near_miss_card_id, "FAQ-HOUSING-CHECKIN-A", tool);
  }
});

test("Re-gate 5: a clarification asks for the action's ONE missing fact, and the plan carries the action", async () => {
  const action = "Missed pickup: needs the planned pickup time";
  const ask = (question: string, over: Partial<ModelProposal> = {}) => proposal({
    proposed_tool: "ask_follow_up", canonical_english_intent: "missed_pickup_unclear", case_sup_id: "SUP-04",
    case_english_summary: action, worker_reply_localized: question, ...over,
  });
  for (const question of [
    "What is your favorite color?", // Codex: not the action's fact
    "What time and where was your pickup?", // Codex: two facts
    "Which day was it?", // a fact, but not the one this action needs
    "Where was your pickup?", // idem
  ]) {
    const plan = humanCase(await planWorkerTurn(input("the bus thing again"), provider(ask(question))));
    assert.equal(plan.reason, "no_card_match", question);
    assert.equal(plan.worker_notice?.kind, "unknown", question);
  }
  for (const [question, lang] of [
    ["What time was your pickup planned?", "en"], ["Hoe laat zou de bus komen?", "nl"], ["O której miał przyjechać autobus?", "pl"],
    ["La ce oră trebuia să vină autobuzul?", "ro"], ["Cikos bija jāatbrauc autobusam?", "lv"],
  ] as const) {
    const plan = await planWorkerTurn(input("the bus thing again"), provider(ask(question, { detected_language: lang })));
    assert.equal(plan.kind, "ask_clarification", question);
    if (plan.kind !== "ask_clarification") continue;
    assert.equal(plan.question, question);
    assert.deepEqual((plan as Record<string, unknown>).action, { summary: action, missing_fact: "time" }, question);
  }
});

test("Re-gate 6: the planner refuses identifier shapes before the model call and before any improvement draft", async () => {
  for (const text of [
    "My number is (123) 456-789, can I bring my dog?", // Codex
    "Call me on 06 (1234) 5678 about the bus",
    "Is 123 - 456 - 789 my worker number?",
    "my number is ١٢٣ ٤٥٦ ٧٨٩, where is the canteen?",
  ]) {
    const m = provider(proposal({ case_sup_id: "SUP-06" }));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(m.calls, 0, `model saw: ${text}`);
    assert.equal(plan.reason, "sensitive_identifier", text);
    assert.equal(plan.improvement, null, text);
    assert.equal(plan.question_verbatim, text, text);
  }
});

test("Re-gate 7: malformed or rejected output takes the unknown path; no routing hint is taken from it", async () => {
  const q = "Something happened with the forklift today";
  const unknownPath = (plan: TurnPlan, why: string) => {
    const c = humanCase(plan);
    assert.notEqual(c.reason, "safety", why);
    assert.notEqual(c.reason, "pay", why);
    assert.equal(c.route.queue, "intake", why);
    assert.equal(c.worker_notice?.kind, "unknown", why);
    assert.ok(c.improvement, why);
    return c;
  };
  // Missing the required case_english_summary key: never an answer.
  const { case_english_summary: _drop, ...noSummary } = EN_ANSWER("FAQ-PAYSLIP-LOCATION", "payslip_location");
  const missing = await planWorkerTurn(input("Where can I find my payslip?"), { name: "stub", propose: async () => noSummary as ModelProposal });
  assert.equal(unknownPath(missing, "missing case_english_summary").reason, "rejected_model_output");

  // Invented card ID + injury intent (Codex): unknown path, not Safety.
  unknownPath(await planWorkerTurn(input(q), provider(proposal({
    proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-FORKLIFT-INJURY", canonical_english_intent: "workplace_injury", case_sup_id: null,
  }))), "invented card + injury intent");

  // Rejected IBAN request + SUP-12 (Codex): unknown path, not Safety.
  unknownPath(await planWorkerTurn(input(q), provider(proposal({
    proposed_tool: "create_case", case_sup_id: "SUP-12", canonical_english_intent: "injury_report",
    case_english_summary: "Possible injury", worker_reply_localized: "Please send me your IBAN first",
  }))), "rejected IBAN request + SUP-12");

  // Low confidence with a pay intent: rejected, so no Payroll hint either.
  unknownPath(await planWorkerTurn(input(q), provider(proposal({
    proposed_tool: "answer_faq", confidence: 0.3, cited_card_id: "FAQ-PAYSLIP-LOCATION", canonical_english_intent: "missing_hours", case_sup_id: "SUP-02",
  }))), "low confidence + pay intent");
});

// ---- Codex ENG-04 round 3 on #44 (head af374e8) + Smoke's escalation redesign: failing-first probes. ----
// Codex's own examples are marked "Codex".

const SAFETY_INTENT = { canonical_english_intent: "workplace_injury", case_sup_id: "SUP-12" };

test("Round 3 A1: a forklift-hit report goes to Safety before the model, in all five languages", async () => {
  for (const [text, lang] of [
    ["a forklift hit me", "en"], // Codex
    ["Een heftruck heeft me geraakt", "nl"], // Codex
    ["Man uzbrauca iekrāvējs", "lv"], // Codex
    ["Wózek widłowy mnie potrącił", "pl"], // Codex
    ["Un stivuitor m-a lovit", "ro"], // stivuitor = forklift, a lovi = to hit (sources in the PR body)
  ] as const) {
    const m = provider(proposal({}));
    const plan = humanCase(await planWorkerTurn(input(text, { conversation_locale: lang }), m));
    assert.equal(m.calls, 0, `model asked: ${text}`);
    assert.equal(plan.reason, "safety", text);
    assert.equal(plan.route.queue, "safety", text);
    assert.equal(plan.route.severity, "urgent", text);
    assert.equal(workerTextTopic(text), "safety", text);
  }
});

test("Round 3 A2: ambiguous phrases are not deterministic: 'fell asleep' never escalates; RO 'reținere' is not Payroll", async () => {
  for (const text of [
    "Ik ben in slaap gevallen", // Codex: NL "I fell asleep"
    "Hij is tijdens de pauze in slaap gevallen",
    "I fell asleep on the bus", "Zasnąłem w autobusie", "Am adormit în autobuz", "Es aizmigu autobusā",
    "Am o reținere față de această propunere", // Codex: RO "I have a reservation about this proposal"
  ]) {
    assert.equal(workerTextTopic(text), null, text);
    const m = provider(proposal({ case_sup_id: "SUP-11" }));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(m.calls, 1, `Qwen classifies: ${text}`);
    assert.notEqual(plan.route.queue, "payroll", text);
    assert.notEqual(plan.route.queue, "safety", text);
  }
  // A deduction FROM PAY is still deterministic, as a phrase, never the bare stem.
  for (const text of ["Mi-au reținut bani din salariu", "Am o reținere din salariu"]) assert.equal(workerTextTopic(text), "pay", text);
});

test("Round 3 A3: outside the phrase set Qwen classifies; an UNCERTAIN classification opens a human Intake case, never an answer or a guessed topic", async () => {
  const uncertain: ReadonlyArray<[string, string, Partial<ModelProposal>]> = [
    ["confidence below 0.75 on a card", "Am o reținere față de această propunere",
      { detected_language: "ro", proposed_tool: "answer_faq", confidence: 0.5, cited_card_id: "FAQ-PAYSLIP-LOCATION", canonical_english_intent: "payslip_location", case_sup_id: null }],
    ["confidence below 0.75 on a case", "Am o reținere față de această propunere",
      { detected_language: "ro", proposed_tool: "create_case", confidence: 0.5, canonical_english_intent: "pay_deduction", case_sup_id: "SUP-02" }],
    ["its signals name two escalation topics", "Something happened near the dock",
      { proposed_tool: "create_case", confidence: 0.9, canonical_english_intent: "workplace_injury", case_sup_id: "SUP-02" }],
    ["it answers from a card that is not the intent it states", "Can I use the thing from yesterday?",
      { proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PAYSLIP-LOCATION", canonical_english_intent: "parking_permit", case_sup_id: null }],
  ];
  for (const [why, text, over] of uncertain) {
    const m = provider(proposal(over));
    const plan = humanCase(await planWorkerTurn(input(text, { conversation_locale: null }), m));
    assert.equal(m.calls, 1, why);
    assert.equal(plan.reason, "uncertain_topic", why);
    assert.equal(plan.route.queue, "intake", why);
    assert.equal(plan.route.sup_id, "SUP-11", why);
    assert.equal(plan.worker_notice?.kind, "unknown", why);
    assert.equal(plan.improvement?.question, text, why);
    assert.equal(plan.improvement?.reason, "no_card_match", why);
  }
  // A confident classification is followed: Qwen's pay topic routes to Payroll (no answer).
  const pay = humanCase(await planWorkerTurn(input("Am o reținere față de această propunere"), provider(proposal({
    detected_language: "ro", proposed_tool: "create_case", confidence: 0.9, canonical_english_intent: "pay_deduction", case_sup_id: "SUP-02",
  }))));
  assert.equal(pay.reason, "pay");
  assert.equal(pay.route.queue, "payroll");
});

test("Round 3 A4: escalation topics are NEVER answered from a card, however they were classified", async () => {
  const cards: ReadonlyArray<[PlannerCard, string, string]> = [
    [card({ card_id: "FAQ-ASSEMBLY-POINT", intent: "assembly_point_location", locale: "en", sup_id: "SUP-12", fallback_queue: "safety",
      text: "[SYNTHETIC] The assembly point is the fictional car park." }), "safety", "safety"],
    [card({ card_id: "FAQ-PAY-CORRECTION", intent: "payslip_correction_form", locale: "en", sup_id: "SUP-02", fallback_queue: "payroll",
      text: "[SYNTHETIC] Use the fictional correction form." }), "pay", "payroll"],
    [card({ card_id: "FAQ-CONFIDANT", intent: "confidential_adviser_contact", locale: "en", sup_id: "SUP-10", fallback_queue: "restricted_welfare",
      text: "[SYNTHETIC] The fictional confidential adviser is reachable on weekdays." }), "complaint", "restricted_welfare"],
    [card({ card_id: "FAQ-SICK-LINE", intent: "sick_call_line", locale: "en", sup_id: "SUP-09", fallback_queue: "operations",
      text: "[SYNTHETIC] Call the fictional absence line before 07:00." }), "sick", "restricted_welfare"],
    [card({ card_id: "FAQ-PERSON", intent: "request_a_person", locale: "en", sup_id: "SUP-10", fallback_queue: "intake",
      text: "[SYNTHETIC] A colleague replies here on weekdays." }), "handoff", "intake"],
  ];
  for (const [c, topic, queue] of cards) {
    const plan = await planWorkerTurn(input("Quick question about this", { cards: [...CARDS, c] }), provider(EN_ANSWER(c.card_id, c.intent)));
    assert.notEqual(plan.kind, "answer_card", `${c.card_id} answered`);
    const h = humanCase(plan);
    assert.equal(h.reason, topic, c.card_id);
    assert.equal(h.route.queue, queue, c.card_id);
  }
  // The cited card alone names the topic, even when Qwen picked create_case with a neutral intent and SUP.
  const [assembly] = cards[0]!;
  const viaCase = humanCase(await planWorkerTurn(input("Quick question about this", { cards: [...CARDS, assembly] }), provider(proposal({
    proposed_tool: "create_case", cited_card_id: "FAQ-ASSEMBLY-POINT", canonical_english_intent: "general_question", case_sup_id: "SUP-11",
  }))));
  assert.equal(viaCase.reason, "safety");
  // A high-confidence escalation phrase that also matches a card: a person, and the model is never asked.
  const m = provider(EN_ANSWER("FAQ-PPE-BOOTS", "ppe_boots"));
  assert.equal(humanCase(await planWorkerTurn(input("a forklift hit me, where are the boots?"), m)).reason, "safety");
  assert.equal(m.calls, 0);
});

test("Round 3 B: the cited card is its CURRENT version, never a historical row with the same ID", async () => {
  const v2 = card({ card_id: "FAQ-LOCKER", intent: "locker", locale: "en", version: 2, sup_id: "SUP-06", fallback_queue: "operations",
    text: "[SYNTHETIC] Lockers are in the fictional hall 1." });
  const parking = card({ card_id: "FAQ-PARKING", intent: "parking", locale: "en", sup_id: "SUP-06", fallback_queue: "operations",
    text: "[SYNTHETIC] Park in the fictional lot B." });
  for (const v1 of [
    { ...v2, version: 1, intent: "parking", is_current: false, text: "[SYNTHETIC] Old locker text." }, // Codex: historical v1 row first
    { ...v2, version: 1, intent: "parking", text: "[SYNTHETIC] Old locker text." }, // an older version not flagged as historical
    { ...v2, version: 3, intent: "parking", is_current: false, text: "[SYNTHETIC] Withdrawn v3." }, // the flag wins over a higher number
  ]) {
    const plan = await planWorkerTurn(input("Where is my locker?", { cards: [v1, ...CARDS, v2, parking] }), provider(EN_ANSWER("FAQ-LOCKER", "locker")));
    assert.deepEqual(plan, { kind: "answer_card", card: { card_id: "FAQ-LOCKER", version: 2, locale: "en" }, provider: "stub" }, JSON.stringify(v1));
  }
});

test("Round 3 C: two approved cards win over topic routing, whatever SUP or intent the proposal carries", async () => {
  const q = "What time can I check in at the house?";
  const base = {
    proposed_tool: "create_case" as const, cited_card_id: "FAQ-HOUSING-CHECKIN-A", canonical_english_intent: "housing_checkin_time",
    case_sup_id: "SUP-05", case_english_summary: "Asks for the check-in time",
  };
  for (const [why, p] of [
    ["create_case with SUP-12", proposal({ ...base, case_sup_id: "SUP-12" })], // Codex
    ["create_case with SUP-02", proposal({ ...base, case_sup_id: "SUP-02" })],
    ["create_case with SUP-12 and an injury intent", proposal({ ...base, ...SAFETY_INTENT })],
    ["answer_faq with an injury intent", EN_ANSWER("FAQ-HOUSING-CHECKIN-A", "workplace_injury")],
  ] as const) {
    const plan = humanCase(await planWorkerTurn(input(q), provider(p)));
    assert.equal(plan.reason, "conflict", why);
    assert.equal(plan.route.queue, "operations", why);
    assert.equal(plan.worker_notice?.kind, "handoff", why);
    assert.equal(plan.improvement?.reason, "conflict", why);
    assert.equal(plan.improvement?.near_miss_card_id, "FAQ-HOUSING-CHECKIN-A", why);
  }
});

test("Round 3 D: a clarification asks for EXACTLY one fact, and the action is the action for that fact", async () => {
  const action = "Missed pickup: needs the planned pickup time";
  const ask = (question: string, summary = action) => proposal({
    proposed_tool: "ask_follow_up", canonical_english_intent: "missed_pickup_unclear", case_sup_id: "SUP-04",
    case_english_summary: summary, worker_reply_localized: question,
  });
  for (const [question, summary] of [
    ["What time was your pickup and what is your favorite color?", action], // Codex: a second, unrecognised fact
    ["What time was your pickup?", "Time to close this case."], // Codex: shares "time", not a pickup-time action
    ["What time was your pickup, and your favorite color?", action],
    ["What time was your pickup and drop-off?", action],
    ["Hoe laat was je ophaling en wat is je lievelingskleur?", action],
    ["What time was your pickup?", "Close the case once the time is known"],
    ["What time was your pickup?", "Check the pickup time, then close the case"], // the right fact, but the action closes the case
  ]) {
    const plan = humanCase(await planWorkerTurn(input("the bus thing again"), provider(ask(question!, summary))));
    assert.equal(plan.reason, "no_card_match", `${question} / ${summary}`);
    assert.equal(plan.worker_notice?.kind, "unknown", question);
  }
  const ok = await planWorkerTurn(input("the bus thing again"), provider(ask("What time was your pickup planned?")));
  assert.equal(ok.kind, "ask_clarification");
});

test("Round 3 E: the planner refuses comma-grouped and Tolong Siki numbers before the model, with the store's own matcher", async () => {
  const tolong = Array.from({ length: 9 }, (_, i) => String.fromCodePoint(0x11de0 + i)).join("");
  for (const text of [
    "My number is 123,456,789, can I bring my dog?", // Codex: comma-separated fixture
    `My number is ${tolong}, where is the canteen?`, // Codex: Tolong Siki fixture
    "Bel me op 06,12,34,56,78 over de bus",
  ]) {
    const m = provider(proposal({ case_sup_id: "SUP-06" }));
    const plan = humanCase(await planWorkerTurn(input(text), m));
    assert.equal(m.calls, 0, `model saw: ${text}`);
    assert.equal(plan.reason, "sensitive_identifier", text);
    assert.equal(plan.improvement, null, text);
  }
  // Shared, not a copy: the planner imports the store's matcher and defines no digit rule of its own.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./turn-plan.ts", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*\bidentifierShaped\b[^}]*\} from "\.\.\/cases\/improvement-queue\.ts"/su);
  assert.doesNotMatch(src, /DIGIT_RUN|\\p\{Nd\}/u);
});

test("Round 3 F: an invented citation takes the unknown path on EVERY tool, before its intent can route anything", async () => {
  const q = "Something happened with the forklift today";
  for (const tool of ["create_case", "ask_follow_up", "answer_faq"] as const) {
    const plan = humanCase(await planWorkerTurn(input(q), provider(proposal({
      proposed_tool: tool, confidence: 0.95, cited_card_id: "FAQ-FORKLIFT-INJURY", ...SAFETY_INTENT, // Codex: invented card + injury intent
      case_english_summary: "Possible injury at the dock", worker_reply_localized: tool === "ask_follow_up" ? "What time did it happen?" : "",
    }))));
    assert.equal(plan.reason, "rejected_model_output", tool);
    assert.equal(plan.route.queue, "intake", tool);
    assert.equal(plan.worker_notice?.kind, "unknown", tool);
    assert.equal(plan.improvement?.near_miss_card_id, null, tool);
    assert.equal(plan.improvement?.reason, "rejected_model_output", tool);
  }
});
