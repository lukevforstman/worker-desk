// Core Consolidation Probes (base main 551295e).
// Verifies every unit/UI audit blocker against the single consolidated engines:
//   1. Single Policy Engine + Single FAQ Resolver: wrong/aliased sick cards NEVER answer in Stage 1 or Model Guard;
//      canonical comma/em-dash sick procedure answers ONLY sole active FAQ-SICK-PROCEDURE + sick_report_procedure;
//      mixed sick orders & duplicate/conflicting sick cards open private SUP-08 with fixed zero-diagnosis summary.
//   2. Expired & future-dated FAQ cards blocked in BOTH Stage 1 AND Model Guard (ordinary + sick-procedure).
//   3. Single GDPR source of truth (zero duplicated GDPR_RULES in desk/desk.js) + FAQ-BSN educational carve-out
//      + pre-lookup URL guard (zero value echo).
//   4. Transcript PII & personal health redaction/withhold (ASCII, grouped, Arabic-Indic, full-width, IBAN, passport, sick).
//   5. Telegram 1:1 attachment (photo/document/voice/video) routes to intake sink with attachment_present=true and 0 raw file_ids.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTelegramIngress } from "../../adapter/telegram/telegram-ingress.ts";
import { evaluateWithModelGuardrails, type ModelProposal, type ModelProvider } from "../ai/model-provider.ts";
import { FaqStoreError, validateFaqGdpr, validateFaqUrlParamsPreLookup } from "../cases/faq-store.ts";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import { cards as fixtureCards, routingFixture } from "../routing/routing-fixtures.ts";
import {
  FIXED_SICK_CASE_SUMMARY,
  isSickLeaveConcern,
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
  sanitizeTranscriptForStorage,
} from "./policy-engine.ts";

const englishPayslip = fixtureCards.find(
  (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "en" && c.status === "approved",
)!;

const validSickProcedureCard: RoutingCard = {
  card_id: "FAQ-SICK-PROCEDURE",
  sup_id: "SUP-08",
  version: 1,
  locale: "en",
  environment: "local",
  intent: "sick_report_procedure",
  status: "approved",
  text: "[SYNTHETIC] To report sick, notify your coordinator before your shift starts. Do not share medical details.",
  aliases: ["how do i report sick"],
  approved_by: "SYNTH-OWNER-OPS",
  effective_from: "2026-12-08",
  review_by: "2027-03-08",
  synthetic: true,
};

function fixedModel(proposal: ModelProposal): ModelProvider {
  return {
    name: "fixed-probe-provider",
    async propose() {
      return proposal;
    },
  };
}

test("Audit Blocker 1 (PR47 Codex Blocker A): wrong or aliased sick card NEVER answers in Stage 1 or Model Guard", async () => {
  const wrongIntentSickCard: RoutingCard = {
    ...validSickProcedureCard,
    intent: "sick_leave_procedure", // wrong intent (must be sick_report_procedure)
    aliases: ["what are the steps to report an absence"],
  };
  const otherSickCard: RoutingCard = {
    ...wrongIntentSickCard,
    card_id: "FAQ-OTHER-SICK",
  };

  for (const rogueCard of [wrongIntentSickCard, otherSickCard]) {
    const s1 = routeInbound(
      routingFixture("faq", {
        cards: [rogueCard],
        transcript: "What are the steps to report an absence?",
        now: new Date("2026-12-17T12:00:00Z"),
      }),
    );
    assert.equal(s1.kind, "persistable");
    assert.equal(
      s1.input.effect.kind,
      "case",
      `Stage 1 must NEVER serve rogue sick card ${rogueCard.card_id}/${rogueCard.intent}`,
    );
    assert.equal(s1.input.effect.value.sup_id, "SUP-08");
    assert.equal(s1.input.effect.value.queue, "restricted_welfare");
    assert.equal(s1.input.effect.value.visibility, "restricted");
    assert.equal(s1.input.decision.case?.summary, FIXED_SICK_CASE_SUMMARY);

    const mg = await evaluateWithModelGuardrails(
      {
        raw_worker_text: "What are the steps to report an absence?",
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: [rogueCard],
        now: new Date("2026-12-17T12:00:00Z"),
      },
      fixedModel({
        detected_language: "en",
        canonical_english_intent: rogueCard.intent,
        proposed_tool: "answer_faq",
        confidence: 0.96,
        cited_card_id: rogueCard.card_id,
        worker_reply_localized: "",
      }),
    );
    assert.equal(mg.outcome, "fallback_intake");
    assert.equal(mg.sup_id, "SUP-08");
  }
});

test("Audit Blocker 1b: canonical comma/em-dash sick procedure serves sole valid FAQ-SICK-PROCEDURE; mixed sick/cold or duplicate cards fail closed to SUP-08", async () => {
  const now = new Date("2026-12-17T12:00:00Z");

  for (const canonical of [
    "How do I report sick if I cannot come to work?",
    "If I cannot come to work, how do I report sick?",
    "If I cannot come to work — how do I report sick?",
  ]) {
    const s1 = routeInbound(
      routingFixture("faq", { cards: [validSickProcedureCard], transcript: canonical, now }),
    );
    assert.equal(s1.kind, "persistable");
    assert.equal(s1.input.effect.kind, "reply", `Stage 1 should answer canonical sick procedure: ${canonical}`);
    assert.equal(s1.input.decision.faq_ref?.card_id, "FAQ-SICK-PROCEDURE");

    const mg = await evaluateWithModelGuardrails(
      {
        raw_worker_text: canonical,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: [validSickProcedureCard],
        now,
      },
      fixedModel({
        detected_language: "en",
        canonical_english_intent: "sick_report_procedure",
        proposed_tool: "answer_faq",
        confidence: 0.95,
        cited_card_id: "FAQ-SICK-PROCEDURE",
        worker_reply_localized: "",
      }),
    );
    assert.equal(mg.outcome, "accepted_proposal", `Model guard should answer canonical sick procedure: ${canonical}`);
    assert.equal(mg.send_text, validSickProcedureCard.text);
  }

  // Mixed procedure + personal symptom in either order -> private SUP-08 in BOTH paths
  for (const mixed of [
    "How do I report sick if I cannot come to work? I have a cold today.",
    "I have a cold today. How do I report sick if I cannot come to work?",
  ]) {
    const s1 = routeInbound(
      routingFixture("faq", { cards: [validSickProcedureCard], transcript: mixed, now }),
    );
    assert.equal(s1.kind, "persistable");
    assert.equal(s1.input.effect.kind, "case");
    assert.equal(s1.input.effect.value.sup_id, "SUP-08");
    assert.equal(s1.input.effect.value.visibility, "restricted");
    assert.equal(s1.input.decision.case?.summary, FIXED_SICK_CASE_SUMMARY);

    const mg = await evaluateWithModelGuardrails(
      {
        raw_worker_text: mixed,
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: [validSickProcedureCard],
        now,
      },
      fixedModel({
        detected_language: "en",
        canonical_english_intent: "sick_report_procedure",
        proposed_tool: "answer_faq",
        confidence: 0.95,
        cited_card_id: "FAQ-SICK-PROCEDURE",
        worker_reply_localized: "",
      }),
    );
    assert.equal(mg.outcome, "fallback_intake");
    assert.equal(mg.sup_id, "SUP-08");
  }

  // Duplicate / conflicting sick-scoped card -> fails closed to SUP-08 in BOTH paths
  const conflictingPair: RoutingCard[] = [
    validSickProcedureCard,
    { ...validSickProcedureCard, card_id: "FAQ-SICK-ALT", intent: "sick_other" },
  ];
  const s1Conflict = routeInbound(
    routingFixture("faq", {
      cards: conflictingPair,
      transcript: "How do I report sick if I cannot come to work?",
      now,
    }),
  );
  assert.equal(s1Conflict.kind, "persistable");
  assert.equal(s1Conflict.input.effect.kind, "case");
  assert.equal(s1Conflict.input.effect.value.sup_id, "SUP-08");

  const mgConflict = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "How do I report sick if I cannot come to work?",
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: conflictingPair,
      now,
    },
    fixedModel({
      detected_language: "en",
      canonical_english_intent: "sick_report_procedure",
      proposed_tool: "answer_faq",
      confidence: 0.95,
      cited_card_id: "FAQ-SICK-PROCEDURE",
      worker_reply_localized: "",
    }),
  );
  assert.equal(mgConflict.outcome, "fallback_intake");
  assert.equal(mgConflict.sup_id, "SUP-08");
});

test("Audit Blocker 2 (PR47 Codex Blocker B): expired AND future-dated FAQ cards blocked in Model Guard AND Stage 1", async () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const expiredPayslip: RoutingCard = { ...englishPayslip, review_by: "2026-12-16" };
  const futurePayslip: RoutingCard = { ...englishPayslip, effective_from: "2026-12-20" };
  const expiredSickCard: RoutingCard = { ...validSickProcedureCard, review_by: "2026-12-16" };

  for (const [label, card] of [
    ["expired payslip", expiredPayslip],
    ["future payslip", futurePayslip],
  ] as const) {
    const s1 = routeInbound(
      routingFixture("faq", { cards: [card], transcript: "Where can I get my payslip?", now }),
    );
    assert.equal(s1.kind, "persistable");
    assert.equal(s1.input.effect.kind, "case", `Stage 1 must block ${label}`);

    const mg = await evaluateWithModelGuardrails(
      {
        raw_worker_text: "Where can I get my payslip?",
        automation: "auto",
        kill_switch_enabled: true,
        approved_english_cards: [card],
        now,
      },
      fixedModel({
        detected_language: "en",
        canonical_english_intent: "payslip_location",
        proposed_tool: "answer_faq",
        confidence: 0.95,
        cited_card_id: card.card_id,
        worker_reply_localized: "",
      }),
    );
    assert.equal(mg.outcome, "fallback_intake", `Model guard must block ${label}`);
    assert.equal(mg.reason, "expired_faq_card");
  }

  const s1ExpiredSick = routeInbound(
    routingFixture("faq", {
      cards: [expiredSickCard],
      transcript: "How do I report sick if I cannot come to work?",
      now,
    }),
  );
  assert.equal(s1ExpiredSick.kind, "persistable");
  assert.equal(s1ExpiredSick.input.effect.kind, "case");
  assert.equal(s1ExpiredSick.input.effect.value.sup_id, "SUP-08");

  const mgExpiredSick = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "How do I report sick if I cannot come to work?",
      automation: "auto",
      kill_switch_enabled: true,
      approved_english_cards: [expiredSickCard],
      now,
    },
    fixedModel({
      detected_language: "en",
      canonical_english_intent: "sick_report_procedure",
      proposed_tool: "answer_faq",
      confidence: 0.95,
      cited_card_id: "FAQ-SICK-PROCEDURE",
      worker_reply_localized: "",
    }),
  );
  assert.equal(mgExpiredSick.outcome, "fallback_intake");
  assert.equal(mgExpiredSick.sup_id, "SUP-08");
  assert.equal(mgExpiredSick.reason, "expired_faq_card");
});

test("Audit Blocker 3: single GDPR source of truth (zero duplicated GDPR_RULES in desk/desk.js), FAQ-BSN carve-out, and pre-lookup URL guard with zero echo", () => {
  const deskJs = readFileSync(new URL("../../../desk/desk.js", import.meta.url), "utf8");
  assert.equal(
    /const\s+GDPR_RULES\s*=/.test(deskJs),
    false,
    "desk/desk.js must NOT duplicate GDPR_RULES — must consume single shared GDPR module",
  );

  // Pre-lookup URL guard allows exact canonical FAQ-BSN with valid locale to reach full candidate validation
  assert.doesNotThrow(() => validateFaqUrlParamsPreLookup("FAQ-BSN", "en"));
  assert.doesNotThrow(() => validateFaqUrlParamsPreLookup("FAQ-BSN", "nl"));

  // Pre-lookup URL guard rejects prohibited locale & non-canonical BSN-shaped cardId with ZERO value echo
  const fakeLocaleProbe = "nl-" + "999" + "000" + "111";
  assert.throws(
    () => validateFaqUrlParamsPreLookup("FAQ-BSN", fakeLocaleProbe),
    (err: unknown) =>
      err instanceof FaqStoreError &&
      err.code === "gdpr_violation" &&
      err.httpStatus === 400 &&
      !err.message.includes(fakeLocaleProbe) &&
      err.details?.field === "locale",
  );
  const fakeCardIdProbe = "FAQ-" + "999" + "000" + "111";
  assert.throws(
    () => validateFaqUrlParamsPreLookup(fakeCardIdProbe, "en"),
    (err: unknown) =>
      err instanceof FaqStoreError &&
      err.code === "gdpr_violation" &&
      err.httpStatus === 400 &&
      !err.message.includes(fakeCardIdProbe) &&
      err.details?.field === "card_id",
  );

  // Exact seeded EN FAQ-BSN educational warning is allowed
  assert.doesNotThrow(() =>
    validateFaqGdpr({
      card_id: "FAQ-BSN",
      sup_id: "SUP-07",
      intent: "bsn_info",
      locale: "en",
      text: "Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat.",
      aliases: ["what is BSN", "how to get BSN", "burgerservicenummer"],
      policy_owner: "SYNTH-OWNER-OPS",
      approved_by: "SYNTH-OWNER-OPS",
      source_ref: "notion:15#C-REG-01 (synthetic demo staging — NOT client policy)",
    }),
  );

  // Any non-whitelisted BSN collection wording on FAQ-BSN is rejected
  assert.throws(() =>
    validateFaqGdpr({
      card_id: "FAQ-BSN",
      sup_id: "SUP-07",
      intent: "bsn_info",
      locale: "en",
      text: "Put your BSN in the box here so we can verify you.",
      aliases: ["what is BSN"],
      policy_owner: "SYNTH-OWNER-OPS",
      approved_by: "SYNTH-OWNER-OPS",
    }),
  );
});

test("Audit Blocker 4: transcript PII & personal health redaction/withhold covers ASCII, grouped, Arabic-Indic, full-width, IBAN, passport, and symptoms", () => {
  const synthNine = ["999", "000", "111"].join("");
  const synthGrouped = ["999", "000", "111"].join(" ");
  const synthArabicIndic = "\u0669\u0669\u0669\u0660\u0660\u0660\u0661\u0661\u0661";
  const synthFullWidth = "\uFF19\uFF19\uFF19\uFF10\uFF10\uFF10\uFF11\uFF11\uFF11";
  const synthIban = "NL00 TEST 0000 0000 00";
  const synthPassport = "ZZ0000000";

  for (const raw of [
    `My number is ${synthNine} please check`,
    `Code ${synthGrouped} here`,
    `Digits ${synthArabicIndic}`,
    `Digits ${synthFullWidth}`,
    `Pay to ${synthIban}`,
    `ID ${synthPassport}`,
  ]) {
    const res = sanitizeTranscriptForStorage(raw);
    assert.equal(res.redacted, true, `Expected sensitive transcript redaction for: ${raw}`);
    assert.equal(res.body, REDACTED_SENSITIVE_TRANSCRIPT_TEXT);
    assert.equal(res.body.includes(synthNine), false);
    assert.equal(res.body.includes(synthIban), false);
    assert.equal(res.body.includes(synthPassport), false);
  }

  const sickRes = sanitizeTranscriptForStorage("I have a fever and vomiting today, cannot come to shift");
  assert.equal(sickRes.redacted, true);
  assert.equal(sickRes.body, REDACTED_HEALTH_TRANSCRIPT_TEXT);
  assert.equal(sickRes.body.includes("fever"), false);
  assert.equal(sickRes.body.includes("vomiting"), false);

  // Ordinary question and canonical sick-procedure question stay readable
  const okPayslip = sanitizeTranscriptForStorage("Where can I find my payslip?");
  assert.equal(okPayslip.redacted, false);
  assert.equal(okPayslip.body, "Where can I find my payslip?");

  const okSickProc = sanitizeTranscriptForStorage("How do I report sick if I cannot come to work?");
  assert.equal(okSickProc.redacted, false);
  assert.equal(okSickProc.body, "How do I report sick if I cannot come to work?");
});

test("WO-1: non-illness messages with cold/doctor are not treated as sickness and keep transcript visible; real sickness still matches", () => {
  for (const nonSick of [
    "the heating is broken and our house is cold",
    "the shower water is cold",
    "I need the address of the doctor",
  ]) {
    assert.equal(
      isSickLeaveConcern(nonSick),
      false,
      `Expected isSickLeaveConcern(${JSON.stringify(nonSick)}) to be false`,
    );
    const stored = sanitizeTranscriptForStorage(nonSick);
    assert.equal(stored.redacted, false, `Expected transcript not redacted for ${JSON.stringify(nonSick)}`);
    assert.equal(stored.body, nonSick);
  }

  for (const realSick of [
    "I am sick and cannot come tomorrow",
    "I woke up ill and won't make my shift",
  ]) {
    assert.equal(
      isSickLeaveConcern(realSick),
      true,
      `Expected isSickLeaveConcern(${JSON.stringify(realSick)}) to remain true`,
    );
  }
});

test("Audit Blocker 5: Telegram private 1:1 attachment (photo/document/voice/video) routes to inboundSink with attachment_present=true and 0 raw file_ids; sticker/group stay ignored", async () => {
  const receivedEvents: Array<{ message_type: string; attachment_present: boolean; text_ref: string | null }> = [];
  let serializedAll = "";
  const ingress = createTelegramIngress(
    {
      environment: "staging",
      inboxId: "inbox-tg-probe",
      providerAccountId: "900000000000001",
      phoneNumberId: "900000000000002",
      botToken: "123456:SYNTH-PROBE-TOKEN",
      webhookSecret: "synth-probe-secret",
      workerRefSalt: "synth-probe-salt",
    },
    {
      inboundSink: async ({ event, transcript }) => {
        receivedEvents.push({
          message_type: event.message_type,
          attachment_present: event.attachment_present,
          text_ref: event.text_ref,
        });
        serializedAll += JSON.stringify({ event, transcript });
        return {
          status: "committed",
          dedupe_key: event.dedupe_key,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
          conversation_id: event.conversation_id,
          event_id: event.event_id,
          action_id: "11111111-1111-4111-8111-111111111111",
          effect: { kind: "case", id: "22222222-2222-4222-8222-222222222222" },
        };
      },
      now: () => new Date("2026-12-17T12:00:00Z"),
    },
  );

  const secretFileIds = [
    "AgACAgIAAxkBAAIB_SYNTH_SECRET_FILE_ID",
    "BQACAgIAAxkBAAIB_SYNTH_DOC_ID",
    "AwACAgIAAxkBAAIB_SYNTH_VOICE_ID",
    "BAACAgIAAxkBAAIB_SYNTH_VIDEO_ID",
  ];

  const attachmentUpdates = [
    {
      update_id: 9001,
      message: {
        message_id: 101,
        from: { id: 777001, is_bot: false, language_code: "en" },
        chat: { id: 777001, type: "private" },
        date: 1765972800,
        photo: [{ file_id: secretFileIds[0] }],
      },
    },
    {
      update_id: 9002,
      message: {
        message_id: 102,
        from: { id: 777001, is_bot: false, language_code: "nl" },
        chat: { id: 777001, type: "private" },
        date: 1765972801,
        document: { file_id: secretFileIds[1], file_name: "payslip.pdf" },
      },
    },
    {
      update_id: 9003,
      message: {
        message_id: 103,
        from: { id: 777001, is_bot: false, language_code: "en" },
        chat: { id: 777001, type: "private" },
        date: 1765972802,
        voice: { file_id: secretFileIds[2] },
      },
    },
    {
      update_id: 9004,
      message: {
        message_id: 104,
        from: { id: 777001, is_bot: false, language_code: "en" },
        chat: { id: 777001, type: "private" },
        date: 1765972803,
        video: { file_id: secretFileIds[3] },
      },
    },
  ];

  for (const upd of attachmentUpdates) {
    const res = await ingress({
      rawBody: Buffer.from(JSON.stringify(upd), "utf8"),
      secretTokenHeader: "synth-probe-secret",
    });
    assert.equal(res.status, 200);
    assert.equal(res.outcome, "committed", `Attachment update ${upd.update_id} must commit`);
  }

  // Sticker & group photo stay ignored with 0 additional sink calls
  for (const ignored of [
    {
      update_id: 9005,
      message: {
        message_id: 105,
        from: { id: 777001, is_bot: false },
        chat: { id: 777001, type: "private" },
        date: 1765972804,
        sticker: { file_id: "synth-sticker" },
      },
    },
    {
      update_id: 9006,
      message: {
        message_id: 106,
        from: { id: 777001, is_bot: false },
        chat: { id: -100999888, type: "group" },
        date: 1765972805,
        photo: [{ file_id: "synth-group-photo" }],
      },
    },
  ]) {
    const res = await ingress({
      rawBody: Buffer.from(JSON.stringify(ignored), "utf8"),
      secretTokenHeader: "synth-probe-secret",
    });
    assert.equal(res.status, 200);
    assert.ok(res.outcome.startsWith("ignored_"));
  }

  assert.deepEqual(receivedEvents, [
    { message_type: "image", attachment_present: true, text_ref: null },
    { message_type: "document", attachment_present: true, text_ref: null },
    { message_type: "audio", attachment_present: true, text_ref: null },
    { message_type: "video", attachment_present: true, text_ref: null },
  ]);
  for (const fid of secretFileIds) {
    assert.equal(serializedAll.includes(fid), false, `Raw file_id must never enter canonical event/transcript`);
  }
});
