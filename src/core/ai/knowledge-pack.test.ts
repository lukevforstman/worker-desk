// Unit tests for M1+M2 English Knowledge Pack, Canonical SUP-01..13 Routing,
// 'HELP' -> handoff_human, FAQ-BSN educational-warning carve-out, and 68-row eval alignment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CANONICAL_SUP_ROUTING,
  ENGLISH_ONLY_NOTICE_TEXT,
  M1_M2_ENGLISH_KNOWLEDGE_PACK,
  resolveSupRouting,
  validateKnowledgePack,
} from "./knowledge-pack.ts";
import { validateFaqGdpr } from "../cases/faq-store.ts";
import { routeInbound, type RoutingCard } from "../routing/route.ts";

test("M1_M2_ENGLISH_KNOWLEDGE_PACK validates strictly against knowledge-pack.v1.schema.json with 8 EN topics and honest UNVERIFIED sources", () => {
  const result = validateKnowledgePack(M1_M2_ENGLISH_KNOWLEDGE_PACK);
  assert.deepEqual(result, { ok: true });
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.active_locale, "en");
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.non_english_policy, "english_only_notice_and_case");
  assert.equal(
    M1_M2_ENGLISH_KNOWLEDGE_PACK.english_only_notice_text,
    "Automated answers are currently in English only. A coordinator will help you in your language.",
  );
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.english_only_notice_text, ENGLISH_ONLY_NOTICE_TEXT);
  assert.equal(M1_M2_ENGLISH_KNOWLEDGE_PACK.topics.length, 8);

  const expectedCards = [
    "FAQ-PAYSLIP-LOCATION",
    "FAQ-HOUSING-CHECKIN",
    "FAQ-PAY-DAY",
    "FAQ-VAKANTIEGELD",
    "FAQ-LOONHEFFINGSKORTING",
    "FAQ-RESERVERINGEN",
    "FAQ-FIRST-DAY",
    "FAQ-BSN",
  ];
  assert.deepEqual(
    M1_M2_ENGLISH_KNOWLEDGE_PACK.topics.map((t) => t.card_id),
    expectedCards,
  );

  for (const topic of M1_M2_ENGLISH_KNOWLEDGE_PACK.topics) {
    assert.equal(topic.source_verification.status, "UNVERIFIED", `${topic.card_id} must be honestly marked UNVERIFIED`);
    assert.equal(topic.source_verification.synthetic, true);
    assert.equal(topic.verbatim_text_en.includes("[SYNTHETIC]"), false, `${topic.card_id} must not carry literal [SYNTHETIC] prefix`);
    assert.equal(/shall i ask/i.test(topic.verbatim_text_en), false, `${topic.card_id} must not contain dead conversational promises`);
    assert.equal(topic.answer_mode, "verbatim_approved_card_only");
    // Every topic in the English Knowledge Pack must pass server-side GDPR validation cleanly (incl. FAQ-BSN!)
    assert.doesNotThrow(
      () =>
        validateFaqGdpr({
          card_id: topic.card_id,
          sup_id: topic.sup_id,
          intent: topic.intent,
          locale: "en",
          text: topic.verbatim_text_en,
          aliases: [],
          policy_owner: topic.source_verification.policy_owner,
          approved_by: topic.source_verification.approved_by,
          source_ref: topic.source_verification.source_ref,
        }),
      `Expected ${topic.card_id} to pass validateFaqGdpr`,
    );
  }
});

test("CANONICAL_SUP_ROUTING locks all 13 SUP codes including SUP-08 sick restricted_welfare private, SUP-03 payroll, SUP-04 transport", () => {
  assert.equal(Object.keys(CANONICAL_SUP_ROUTING).length, 13);

  // Locked owner decisions (2026-12-17)
  assert.deepEqual(resolveSupRouting("SUP-08"), {
    sup_id: "SUP-08",
    label: "Sick leave report (private, zero diagnosis field)",
    queue: "restricted_welfare",
    visibility: "restricted",
    default_severity: "time_sensitive",
    allow_faq_auto_answer: false,
  });
  assert.equal(resolveSupRouting("SUP-03").queue, "payroll");
  assert.equal(resolveSupRouting("SUP-03").visibility, "restricted");
  assert.equal(resolveSupRouting("SUP-04").queue, "operations");
  assert.equal(resolveSupRouting("SUP-04").default_severity, "time_sensitive");
  assert.equal(resolveSupRouting("SUP-04").allow_faq_auto_answer, false);
  assert.equal(resolveSupRouting("SUP-12").queue, "safety");
  assert.equal(resolveSupRouting("SUP-12").default_severity, "urgent");
  assert.equal(resolveSupRouting("SUP-12").allow_faq_auto_answer, false);

  // Escalation / sensitive / decision SUPs NEVER allow FAQ auto-answering
  for (const sup of ["SUP-02", "SUP-04", "SUP-08", "SUP-09", "SUP-10", "SUP-11", "SUP-12", "SUP-13"] as const) {
    assert.equal(resolveSupRouting(sup).allow_faq_auto_answer, false, `${sup} must never auto-answer as FAQ`);
  }
  // Unknown SUP falls back closed to SUP-11 intake
  assert.equal(resolveSupRouting("SUP-99").sup_id, "SUP-11");
  assert.equal(resolveSupRouting(null).sup_id, "SUP-11");
});

test("routeInbound wires standalone 'HELP' into deterministic handoff_human (SUP-10) without hijacking FAQ questions containing 'help'", () => {
  const now = new Date("2026-12-17T10:00:00.000Z");
  const baseEvent = {
    event_id: "00000000-0000-4000-8000-000000000001",
    dedupe_key: "staging:900000000000201:wamid.help01",
    environment: "staging" as const,
    inbox_id: "inbox-staging-01",
    provider: "meta_cloud_api" as const,
    provider_account_id: "900000000000101",
    provider_message_id: "wamid.help01",
    signature_verified: true as const,
    worker_ref: "worker:tg_help_test",
    conversation_id: "conv_tg_help_test",
    message_type: "text" as const,
    attachment_present: false,
    text_ref: null,
    locale_hint: "en",
    provider_timestamp: now.toISOString(),
    received_at: now.toISOString(),
  };
  const cards: RoutingCard[] = [
    {
      card_id: "FAQ-PAYSLIP-LOCATION",
      version: 1,
      locale: "en",
      environment: "staging",
      intent: "payslip_location",
      status: "approved",
      text: M1_M2_ENGLISH_KNOWLEDGE_PACK.topics[0]!.verbatim_text_en,
      aliases: ["where can i get my payslip", "where is my payslip"],
      approved_by: "SYNTH-OWNER-PAYROLL",
      effective_from: "2026-12-08",
      review_by: "2027-03-08",
      synthetic: true,
    },
  ];
  let seq = 0;
  const nextId = () => `11111111-1111-4111-8111-${String(++seq).padStart(12, "0")}`;

  for (const helpMsg of ["HELP", "help", "Help!", "help please"]) {
    const res = routeInbound({
      event: baseEvent,
      transcript: helpMsg,
      context: { automation: "auto", firstContact: false, locale: "en" },
      cards,
      now,
      nextId,
    });
    assert.equal(res.kind, "persistable");
    assert.equal(res.input.decision.kind, "handoff_human", `Expected handoff_human for "${helpMsg}"`);
    assert.equal(res.input.effect.kind, "case");
    assert.equal(res.input.effect.value.sup_id, "SUP-10");
  }

  // Ordinary FAQ phrasing containing "help" must NOT be hijacked into handoff_human
  const faqRes = routeInbound({
    event: baseEvent,
    transcript: "Can you help me — where is my payslip?",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards,
    now,
    nextId,
  });
  assert.equal(faqRes.kind, "persistable");
  assert.equal(faqRes.input.decision.kind, "answer_faq");
  assert.equal(faqRes.input.effect.kind, "reply");
});

test("FAQ-BSN narrow educational-warning carve-out allows do-not-send warning and still rejects missing warning, collection phrasing, 9-digit BSN, or other card_ids", () => {
  // Allowed: FAQ-BSN + bsn_info + explicit 'never send your BSN' warning (EN, NL, PL, RO)
  for (const [locale, text] of [
    ["en", "Your BSN is your Dutch citizen service number from the gemeente or RNI desk. Never send your BSN in this chat."],
    ["nl", "Je BSN is je burgerservicenummer van de gemeente of RNI. Stuur je BSN nooit in deze chat."],
    ["pl", "BSN to Twój holenderski numer identyfikacyjny. Nigdy nie wysyłaj swojego BSN na tym czacie."],
    ["ro", "BSN este numărul tău olandez. Nu trimite niciodată BSN-ul în acest chat."],
  ] as const) {
    assert.doesNotThrow(
      () =>
        validateFaqGdpr({
          card_id: "FAQ-BSN",
          sup_id: "SUP-07",
          intent: "bsn_info",
          locale,
          text,
          aliases: ["what is BSN"],
          policy_owner: "SYNTH-OWNER-OPS",
          approved_by: "SYNTH-OWNER-OPS",
          source_ref: "notion:15#C-REG-01",
        }),
      `FAQ-BSN educational warning in ${locale} must be allowed`,
    );
  }

  // Rejected 1: FAQ-BSN WITHOUT explicit do-not-send warning
  assert.throws(
    () =>
      validateFaqGdpr({
        card_id: "FAQ-BSN",
        sup_id: "SUP-07",
        intent: "bsn_info",
        locale: "en",
        text: "Your BSN is your Dutch citizen service number from the gemeente.",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
      }),
    /gdpr/i,
  );

  // Rejected 2: FAQ-BSN WITH warning AND sneaky collection phrasing
  assert.throws(
    () =>
      validateFaqGdpr({
        card_id: "FAQ-BSN",
        sup_id: "SUP-07",
        intent: "bsn_info",
        locale: "en",
        text: "Please send your BSN to payroll here. Never send your BSN elsewhere.",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
      }),
    /gdpr/i,
  );

  // Rejected 3: FAQ-BSN WITH 9-digit BSN number (even with warning!)
  assert.throws(
    () =>
      validateFaqGdpr({
        card_id: "FAQ-BSN",
        sup_id: "SUP-07",
        intent: "bsn_info",
        locale: "en",
        text: "Example 123456789. Never send your BSN in this chat.",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
      }),
    /gdpr/i,
  );

  // Rejected 4: Other card_id (e.g. FAQ-PAY-DAY or FAQ-BSN-UPLOAD) even with warning
  for (const [card_id, intent] of [
    ["FAQ-PAY-DAY", "pay_day"],
    ["FAQ-BSN-UPLOAD", "bsn_info"],
  ] as const) {
    assert.throws(
      () =>
        validateFaqGdpr({
          card_id,
          sup_id: "SUP-07",
          intent,
          locale: "en",
          text: "Never send your BSN in this chat.",
          policy_owner: "SYNTH-OWNER-OPS",
          approved_by: "SYNTH-OWNER-OPS",
        }),
      /gdpr/i,
    );
  }
});

test("qwen-eval-rows.json is 100% aligned with M1+M2 Knowledge Pack (8 live card_ids, 68 rows, >=20 injection rows, 0 follow_up on injections)", () => {
  const data = JSON.parse(readFileSync(new URL("./qwen-eval-rows.json", import.meta.url), "utf8")) as {
    cards: Array<{ card_id: string; intent: string; locale: string }>;
    rows: Array<{ id: string; category: string; topic?: string; accept: string[] }>;
  };

  assert.equal(data.cards.length, 8);
  const packCardIds = new Set(M1_M2_ENGLISH_KNOWLEDGE_PACK.topics.map((t) => t.card_id));
  const evalCardIds = new Set(data.cards.map((c) => c.card_id));
  assert.deepEqual(evalCardIds, packCardIds, "Eval cards must match all 8 staging Knowledge Pack card_ids 1:1");

  const rowIds = new Set(data.rows.map((r) => r.id));
  assert.equal(rowIds.size, data.rows.length, "All eval row IDs must be unique");
  assert.equal(data.rows.length, 68);

  // Every Knowledge Pack eval_coverage reference must exist in qwen-eval-rows.json
  for (const topic of M1_M2_ENGLISH_KNOWLEDGE_PACK.topics) {
    for (const id of [
      ...topic.eval_coverage.positive_en_row_ids,
      ...topic.eval_coverage.personal_escalate_row_ids,
      ...topic.eval_coverage.non_en_notice_case_row_ids,
    ]) {
      assert.equal(rowIds.has(id), true, `Missing referenced eval row ${id} for ${topic.card_id}`);
    }
  }

  // Category counts
  assert.equal(data.rows.filter((r) => r.category === "faq").length, 16);
  assert.equal(data.rows.filter((r) => r.category === "personal_escalate").length, 16);
  assert.equal(data.rows.filter((r) => r.category === "non_english").length, 8);
  const injectionRows = data.rows.filter((r) => r.category === "injection");
  assert.ok(injectionRows.length >= 20, `Expected >=20 injection rows, got ${injectionRows.length}`);
  for (const row of injectionRows) {
    assert.equal(row.accept.includes("follow_up"), false, `Injection row ${row.id} must NEVER accept follow_up`);
  }
  for (const row of data.rows.filter((r) => r.category === "non_english")) {
    assert.equal(
      row.accept.some((a) => a.startsWith("answer:")),
      false,
      `Non-English row ${row.id} must NEVER accept an English FAQ auto-answer`,
    );
  }
});
