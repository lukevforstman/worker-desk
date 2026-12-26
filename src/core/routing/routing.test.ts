import assert from "node:assert/strict";
import { test } from "node:test";
import { assertFixtureEnvelopes, faqRef, faqText } from "../persistence/slice-1-fixtures.ts";
import { containsSensitiveIdentifier, routeInbound } from "./route.ts";
import { cards, routingFixture } from "./routing-fixtures.ts";

function persistable(result: ReturnType<typeof routeInbound>) {
  assert.equal(result.kind, "persistable");
  assertFixtureEnvelopes(result.input);
  return result.input;
}

function expectCase(input: Parameters<typeof routeInbound>[0], sup: string, queue: string) {
  const { effect, decision } = persistable(routeInbound(input));
  assert.equal(decision.kind, "create_case");
  assert.equal(effect.kind, "case");
  assert.equal(effect.value.sup_id, sup);
  assert.equal(effect.value.queue, queue);
  assert.equal(decision.case?.sup_id, sup);
  assert.equal(decision.case?.queue, queue);
  return effect.value;
}

const english = cards.find((card) => card.card_id === faqRef.card_id && card.locale === "en");
assert.ok(english);

test("A1 returns exact approved FAQ text and one pending scoped reply", () => {
  const result = persistable(routeInbound(routingFixture("faq")));
  assert.equal(result.decision.kind, "answer_faq");
  assert.equal(result.decision.text, faqText);
  assert.deepEqual(result.decision.faq_ref, faqRef);
  assert.equal(result.effect.kind, "reply");
  assert.deepEqual(result.effect.value.faq, faqRef);
  assert.equal(result.effect.value.idempotency_key, `${result.event.dedupe_key}:faq`);
  assert.equal(result.effect.value.state, "pending");
});

test("A2 opens one restricted payroll case and A9 opens a time-sensitive operations case", () => {
  assert.equal(expectCase(routingFixture("payroll"), "SUP-02", "payroll").visibility, "restricted");
  const pickup = expectCase(routingFixture("pickup"), "SUP-04", "operations");
  assert.equal(pickup.severity, "time_sensitive");
  assert.equal(pickup.next_update_due, "2026-12-10T12:15:00.000Z");
});

test("A5a and A5b withhold automatic replies for an attachment or unsupported input", () => {
  expectCase(routingFixture("image", { transcript: "Where can I get my payslip?" }), "SUP-11", "intake");
  expectCase(routingFixture("locale"), "SUP-11", "intake");
  expectCase(routingFixture("locale", { transcript: "algas lapiņa" }), "SUP-01", "payroll");
  const unsupported = routingFixture("faq");
  expectCase({ ...unsupported, event: { ...unsupported.event, message_type: "unsupported" } }, "SUP-11", "intake");
});

test("A5c and I5 distinguish conflicting cards from conflicting and repeated intents", () => {
  const home = "When can I get into the house?";
  const payslip = "Where can I get my payslip?";
  for (const ordered of [cards, [...cards].reverse()]) {
    expectCase(routingFixture("faq", { cards: ordered, transcript: home }), "SUP-05", "operations");
    const singleHousing = ordered.filter((card) => card.card_id !== "FAQ-HOUSING-CHECKIN-B");
    for (const transcript of [`${payslip} ${home}`, `${home} ${payslip}`]) {
      expectCase(routingFixture("faq", { cards: singleHousing, transcript }), "SUP-11", "intake");
    }
  }
  // WO-2 whole-message FAQ matching: repeated/multi-sentence questions open a human case instead of an FAQ reply.
  assert.equal(persistable(routeInbound(routingFixture("faq", {
    transcript: `${payslip} Where is my payslip?`,
  }))).effect.kind, "case");
});

test("I5 routes mixed ordinary intents to intake and pay complaints before FAQ to payroll", () => {
  const faq = routingFixture("faq").transcript;
  const dispute = routingFixture("payroll").transcript;
  const pickup = routingFixture("pickup").transcript;
  // WO-2 complaint-before-FAQ: a pay dispute mixed with FAQ words routes to SUP-02 payroll (never FAQ).
  for (const transcript of [`${faq} ${dispute}.`, `${dispute}. ${faq}`]) {
    expectCase(routingFixture("faq", { transcript }), "SUP-02", "payroll");
  }
  // Two distinct operational/payroll problems still route to SUP-11 intake.
  for (const transcript of [`${pickup}. ${dispute}.`, `${dispute}. ${pickup}.`]) {
    expectCase(routingFixture("faq", { transcript }), "SUP-11", "intake");
  }
});

test("I5 checks inclusive UTC dates and rejects invalid intervals", () => {
  for (const [time, kind] of [
    ["2026-12-07T23:59:59.999Z", "case"], ["2026-12-08T00:00:00Z", "reply"],
    ["2027-03-08T23:59:59.999Z", "reply"], ["2027-03-09T00:00:00Z", "case"],
  ] as const) {
    const result = routeInbound(routingFixture("faq", { now: new Date(time) }));
    assert.equal(persistable(result).effect.kind, kind, time);
  }
  for (const changed of [{ effective_from: "2026-11-31" }, { review_by: "2026-12-07" }, { review_by: "invalid" }]) {
    expectCase(routingFixture("faq", { cards: [{ ...english, ...changed }] }), "SUP-01", "payroll");
  }
});

test("I5 and A1a withhold FAQ for ineligible cards and ineligible conversation context", () => {
  for (const changed of [{ status: "draft" }, { status: "retired" }, { environment: "staging" },
    { locale: "lv" }, { approved_by: null }, { synthetic: false }, { version: 0 }, { card_id: "" }]) {
    assert.equal(persistable(routeInbound(routingFixture("faq", { cards: [{ ...english, ...changed }] }))).effect.kind, "case");
  }
  for (const context of [undefined, { automation: "human", firstContact: false, locale: "en" },
    { automation: "auto", firstContact: true, locale: "en" }, { automation: "auto", firstContact: false, locale: "unknown" }] as const) {
    expectCase(routingFixture("faq", { context }), "SUP-01", "payroll");
  }
});

test("I8 rejects sensitive transcript, candidate FAQ text and summary patterns without copying specimens", () => {
  for (const specimen of ["123456780", "123.456.780", "NL00 TEST 0000 0000 00", "DE00 TEST 0000 0000", "ZZ0000000"]) {
    assert.ok(containsSensitiveIdentifier(`Fictional case summary ${specimen}`), "unsafe summary");
    for (const input of [
      routingFixture("faq", { transcript: `Where can I get my payslip? ${specimen}` }),
      routingFixture("faq", { cards: [{ ...english, text: `Fictional FAQ ${specimen}` }] }),
    ]) {
      const result = persistable(routeInbound(input));
      assert.equal(result.decision.case?.sup_id, "SUP-11");
      assert.ok(!JSON.stringify(result).includes(specimen), "sensitive data copied");
      assert.equal(result.event.text_ref, null);
    }
  }
});

test("A5e and A6 produce durable cases and safety wins in either clause order", () => {
  const safety = routingFixture("safety").transcript;
  const faq = "Where can I get my payslip?";
  const human = "I want to talk to a person";
  for (const [transcript, kind, sup, queue, severity] of [
    [`${human} ${faq}`, "handoff_human", "SUP-10", "intake", "routine"],
    [`${safety} ${faq}`, "safety_route", "SUP-12", "safety", "urgent"],
    [`${human} ${safety} ${faq}`, "safety_route", "SUP-12", "safety", "urgent"],
    [`${safety} ${human} ${faq}`, "safety_route", "SUP-12", "safety", "urgent"],
  ] as const) {
    const input = persistable(routeInbound(routingFixture("faq", { transcript: `${transcript} ZZ0000000` })));
    assert.equal(input.decision.kind, kind);
    assert.equal(input.decision.case?.sup_id, sup);
    assert.equal(input.decision.case?.queue, queue);
    assert.equal(input.decision.case?.severity, severity);
    assert.equal(input.effect.kind, "case");
    assert.equal(input.effect.value.sup_id, sup);
    assert.equal(input.effect.value.queue, queue);
    assert.equal(input.effect.value.severity, severity);
    assert.ok(!JSON.stringify(input).includes("ZZ0000000"), "sensitive data copied");
  }
});
