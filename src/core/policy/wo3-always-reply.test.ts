// WO-3 unit tests — Always reply, no silence (single canonical notice texts & selector).
// Verifies D1 approved Appendix C worker notice texts, FAQ-WELCOME automation disclosure,
// safety "Call 112" priority, non-English exact notice, sick zero-diagnosis privacy,
// attachment notice, and exact FAQ match without extra invented text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  FAQ_WELCOME_CARD_TEXT,
  NEW_CASE_NOTICE_TEXT,
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
  isLikelyNonEnglishMessage,
  sanitizeTranscriptForStorage,
  selectCaseWorkerNotice,
} from "./policy-engine.ts";

const CARDS = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

const NOW = new Date("2026-12-26T12:00:00.000Z");

function makeEvent(idSuffix: string, overrides: Record<string, unknown> = {}) {
  return {
    event_id: `00000000-0000-4000-8000-${idSuffix.padStart(12, "0")}`,
    dedupe_key: `local:900000000000002:wamid.WO3-${idSuffix}`,
    environment: "local" as const,
    inbox_id: "synthetic-inbox-one",
    provider: "meta_cloud_api" as const,
    provider_account_id: "900000000000001",
    provider_message_id: `wamid.WO3-${idSuffix}`,
    signature_verified: true as const,
    worker_ref: "worker:synth_wo3",
    conversation_id: "conv_synth_wo3",
    message_type: "text" as const,
    attachment_present: false,
    text_ref: `text_ref:wo3-${idSuffix}`,
    locale_hint: "en",
    provider_timestamp: NOW.toISOString(),
    received_at: NOW.toISOString(),
    ...overrides,
  };
}

test("WO-3 (1): unknown question selects D1 new-case notice (received, colleague handoff, honest with zero invented SLA)", () => {
  const routed = routeInbound({
    event: makeEvent("1"),
    transcript: "Is there parking at the warehouse?",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards: CARDS,
    now: NOW,
    nextId: () => "11111111-1111-4111-8111-111111111101",
  });
  assert.equal(routed.kind, "persistable");
  assert.equal(routed.input.effect.kind, "case");
  assert.equal(routed.input.effect.value.sup_id, "SUP-11");

  const notice = selectCaseWorkerNotice({
    supId: "SUP-11",
    attachmentPresent: false,
    localeHint: "en",
    contextLocale: "en",
    rawText: "Is there parking at the warehouse?",
  });
  assert.equal(notice.kind, "acknowledgment");
  assert.equal(notice.text, NEW_CASE_NOTICE_TEXT);
  assert.ok(notice.text.toLowerCase().includes("colleague"));
  // Honest wording: zero invented numeric SLA (no minutes/hours promise)
  assert.equal(/\b\d+\s*(?:min|minute|minutes|hour|hours|hr|hrs|day|days)\b/i.test(notice.text), false);
});

test("WO-3 (2): accident selects SUP-12 urgent safety reply starting with 'Call 112'", () => {
  const routed = routeInbound({
    event: makeEvent("2"),
    transcript: "Someone fell from the ladder and is bleeding",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards: CARDS,
    now: NOW,
    nextId: () => "11111111-1111-4111-8111-111111111102",
  });
  assert.equal(routed.kind, "persistable");
  assert.equal(routed.input.decision.kind, "safety_route");
  assert.equal(routed.input.effect.value.sup_id, "SUP-12");
  assert.equal(routed.input.effect.value.severity, "urgent");

  const notice = selectCaseWorkerNotice({
    supId: "SUP-12",
    attachmentPresent: false,
    localeHint: "en",
    contextLocale: "en",
    rawText: "Someone fell from the ladder and is bleeding",
  });
  assert.equal(notice.kind, "safety");
  assert.equal(notice.text, SAFETY_112_NOTICE_TEXT);
  assert.ok(notice.text.startsWith("Call 112"), `Safety reply must start with 'Call 112': ${notice.text}`);

  // Even when a worker writes an accident in Dutch, safety Call 112 wins over English-only notice
  const nlSafety = selectCaseWorkerNotice({
    supId: "SUP-12",
    attachmentPresent: false,
    localeHint: "nl",
    contextLocale: "nl",
    rawText: "man is van de trap gevallen",
  });
  assert.equal(nlSafety.kind, "safety");
  assert.ok(nlSafety.text.startsWith("Call 112"));
});

test("WO-3 (3): complaint, pay dispute, and housing problem get human case + notice with zero FAQ", () => {
  const payNotice = selectCaseWorkerNotice({
    supId: "SUP-02",
    attachmentPresent: false,
    localeHint: "en",
    contextLocale: "en",
    rawText: "My holiday pay is wrong, 200 euro missing",
  });
  assert.equal(payNotice.kind, "acknowledgment");
  assert.equal(payNotice.text, SYNTHETIC_PAYROLL_ACK_TEXT);
  assert.equal(/\[SYNTHETIC\]/i.test(payNotice.text), false, "SUP-02 worker notice must never contain [SYNTHETIC]");
  assert.equal(/\b\d+\s*(?:min|minute|minutes|hour|hours|hr|hrs|day|days)\b/i.test(payNotice.text), false, "SUP-02 worker notice must not invent SLA promises");

  // A02: No worker-facing notice from selectCaseWorkerNotice may ever leak [SYNTHETIC]
  for (const probe of [
    { supId: "SUP-02", rawText: "My pay is wrong" },
    { supId: "SUP-04", rawText: "Missed bus" },
    { supId: "SUP-05", rawText: "No heating" },
    { supId: "SUP-08", rawText: "I am sick" },
    { supId: "SUP-11", rawText: "Question" },
    { supId: "SUP-11", attachmentPresent: true, localeHint: "en", rawText: "" },
    { supId: "SUP-11", attachmentPresent: true, localeHint: "nl", rawText: "" },
    { supId: "SUP-11", localeHint: "nl", rawText: "Wanneer krijg ik salaris?" },
    { supId: "SUP-12", rawText: "Accident at work" },
  ]) {
    const sel = selectCaseWorkerNotice(probe);
    assert.equal(/\[SYNTHETIC\]/i.test(sel.text), false, `Worker notice for ${probe.supId} must not contain [SYNTHETIC]`);
  }

  const housingNotice = selectCaseWorkerNotice({
    supId: "SUP-05",
    attachmentPresent: false,
    localeHint: "en",
    contextLocale: "en",
    rawText: "Nobody gave me the house key and check-in time was 3 hours ago",
  });
  assert.equal(housingNotice.kind, "acknowledgment");
  assert.equal(housingNotice.text, NEW_CASE_NOTICE_TEXT);

  const complaintNotice = selectCaseWorkerNotice({
    supId: "SUP-11",
    attachmentPresent: false,
    localeHint: "en",
    contextLocale: "en",
    rawText: "I want to file a complaint about my supervisor",
  });
  assert.equal(complaintNotice.kind, "acknowledgment");
  assert.equal(complaintNotice.text, NEW_CASE_NOTICE_TEXT);
});

test("WO-3 (4): sick report selects SUP-08 restricted notice (no medical details) and redacts transcript", () => {
  const rawSick = "I am sick and cannot come tomorrow";
  const routed = routeInbound({
    event: makeEvent("4"),
    transcript: rawSick,
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards: CARDS,
    now: NOW,
    nextId: () => "11111111-1111-4111-8111-111111111104",
  });
  assert.equal(routed.kind, "persistable");
  assert.equal(routed.input.effect.value.sup_id, "SUP-08");
  assert.equal(routed.input.effect.value.queue, "restricted_welfare");
  assert.equal(routed.input.effect.value.visibility, "restricted");

  const notice = selectCaseWorkerNotice({
    supId: "SUP-08",
    attachmentPresent: false,
    localeHint: "en",
    contextLocale: "en",
    rawText: rawSick,
  });
  assert.equal(notice.kind, "acknowledgment");
  assert.equal(notice.text, SICK_CASE_NOTICE_TEXT);
  assert.ok(notice.text.toLowerCase().includes("medical details"));

  const redacted = sanitizeTranscriptForStorage(rawSick);
  assert.equal(redacted.redacted, true);
  assert.equal(redacted.body, REDACTED_HEALTH_TRANSCRIPT_TEXT);
});

test("WO-3 (5): non-English message selects exact approved English-only notice", () => {
  const nonEnglishCases = [
    { rawText: "Wanneer krijg ik mijn salaris?", localeHint: "en", contextLocale: "en" },
    { rawText: "Gdzie znajdę mój pasek wypłaty?", localeHint: "en", contextLocale: "en" },
    { rawText: "Când primesc salariul?", localeHint: "en", contextLocale: "en" },
    { rawText: "Kad es saņemšu algu?", localeHint: "en", contextLocale: "en" },
    { rawText: "Any question with non-en locale", localeHint: "pl", contextLocale: "en" },
    { rawText: "Any question with non-en context", localeHint: "en", contextLocale: "ro" },
  ];
  for (const tc of nonEnglishCases) {
    const notice = selectCaseWorkerNotice({
      supId: "SUP-11",
      attachmentPresent: false,
      localeHint: tc.localeHint,
      contextLocale: tc.contextLocale,
      rawText: tc.rawText,
    });
    assert.equal(notice.kind, "acknowledgment", tc.rawText);
    assert.equal(
      notice.text,
      "Automated answers are currently in English only. A coordinator will help you in your language.",
      tc.rawText,
    );
    assert.equal(notice.text, ENGLISH_ONLY_NOTICE_TEXT);
  }

  // Ordinary English questions must NOT trigger non-English detection
  for (const enText of [
    "Where can I get my payslip?",
    "Is there parking at the warehouse?",
    "My shift schedule changed unexpectedly",
    "I have a question about my shift tomorrow",
  ]) {
    assert.equal(isLikelyNonEnglishMessage(enText), false, `False-positive non-English on: ${enText}`);
  }
});

test("WO-3 (6): attachment selects SUP-11 attachment notice (EN & NL)", () => {
  const enNotice = selectCaseWorkerNotice({
    supId: "SUP-11",
    attachmentPresent: true,
    localeHint: "en",
    contextLocale: "en",
    rawText: "",
  });
  assert.equal(enNotice.kind, "acknowledgment");
  assert.equal(enNotice.text, ATTACHMENT_NOTICE_TEXT.en);

  const nlNotice = selectCaseWorkerNotice({
    supId: "SUP-11",
    attachmentPresent: true,
    localeHint: "nl",
    contextLocale: "en",
    rawText: "",
  });
  assert.equal(nlNotice.kind, "acknowledgment");
  assert.equal(nlNotice.text, ATTACHMENT_NOTICE_TEXT.nl);
});

test("WO-3 (7): FAQ exact match returns approved card text only with zero extra invented text", () => {
  const payslipCard = CARDS.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "en");
  assert.ok(payslipCard);
  const routed = routeInbound({
    event: makeEvent("7"),
    transcript: "Where can I get my payslip?",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards: CARDS,
    now: NOW,
    nextId: () => "11111111-1111-4111-8111-111111111107",
  });
  assert.equal(routed.kind, "persistable");
  assert.equal(routed.input.decision.kind, "answer_faq");
  assert.equal(routed.input.decision.text, payslipCard.text);
});

test("WO-3 (9): canonical first-contact disclosure and D1 FAQ-WELCOME text include automation disclosure and zero BSN keyword", () => {
  assert.ok(SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT.toLowerCase().includes("automated"));
  assert.equal(/\[SYNTHETIC\]/i.test(SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT), false, "First-contact disclosure must never contain [SYNTHETIC]");
  assert.ok(FAQ_WELCOME_CARD_TEXT.toLowerCase().includes("automated"));
  assert.ok(FAQ_WELCOME_CARD_TEXT.toLowerCase().includes("write: help"));
  assert.equal(/\bbsn\b/i.test(FAQ_WELCOME_CARD_TEXT), false, "FAQ-WELCOME must never contain the word BSN");
});
