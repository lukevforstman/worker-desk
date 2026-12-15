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
  assert.equal(low.reason, "no_card_match");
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

test("§1 conflict: two approved cards → the bot sends NOTHING, Operations case, improvement entry names the card", async () => {
  const q = "What time can I check in at the house?";
  const m = provider(proposal({
    proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-HOUSING-CHECKIN-A", canonical_english_intent: "housing_checkin_time",
  }));
  const plan = humanCase(await planWorkerTurn(input(q), m));
  assert.equal(plan.reason, "conflict");
  assert.equal(plan.route.queue, "operations");
  assert.equal(plan.worker_notice, null);
  assert.deepEqual(plan.improvement, { question: q, language: "en", near_miss_card_id: "FAQ-HOUSING-CHECKIN-A", reason: "conflict" });

  // Conflict in the worker's language only (two approved Dutch cards for one intent): still nothing sent.
  const nl = humanCase(await planWorkerTurn(input("Waar krijg ik werkschoenen?"), provider(proposal({
    detected_language: "nl", proposed_tool: "answer_faq", confidence: 0.95, cited_card_id: "FAQ-PPE-BOOTS", canonical_english_intent: "ppe_boots",
  }))));
  assert.equal(nl.reason, "conflict");
  assert.equal(nl.route.queue, "operations");
  assert.equal(nl.worker_notice, null);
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
    worker_reply_localized: "What time was your pickup planned?",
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
