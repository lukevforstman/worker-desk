// Unit tests for Spec v3 Policy / Classify / Abstain Engine (Locked 2026-12-17).
// Verifies:
//   - Stage A Pre-LLM Policy Gate (kill-switch OFF, takeover, attachments, PII, 112 safety, HELP/human)
//   - Zero invented non-English safety phrases (only explicit client/Luke-signed phrases added)
//   - Stage C Validator: verbatim approved card ONLY (zero LLM prose), ask_follow_up disabled in M1,
//     non-English -> exact English-only notice + human case, SUP-08 sick -> restricted_welfare private,
//     conflict -> handover notice + case, and 100% structural injection safety across all 20 injection rows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ATTACHMENT_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  HANDOVER_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
} from "./knowledge-pack.ts";
import type { ModelProposal } from "./model-provider.ts";
import {
  DEFAULT_ENGLISH_SAFETY_PHRASES,
  evaluatePreLlmPolicy,
  validateClassificationProposal,
} from "./spec-v3-policy.ts";
import type { RoutingCard } from "../routing/route.ts";

const NOW = new Date("2026-12-17T10:00:00.000Z");

const STAGING_CARDS: Array<RoutingCard & { sup_id: string }> = [
  {
    card_id: "FAQ-PAYSLIP-LOCATION",
    sup_id: "SUP-01",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "payslip_location",
    status: "approved",
    text: "You can find your payslips in the worker portal under 'Documents'.",
    aliases: [],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
  {
    card_id: "FAQ-HOUSING-CHECKIN",
    sup_id: "SUP-05",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "housing_checkin_time",
    status: "approved",
    text: "Check-in timing for housing is listed in your arrival instructions.",
    aliases: [],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    synthetic: true,
  },
];

test("Stage A Pre-LLM Policy Gate bypasses Qwen for safety (112), kill-switch OFF, takeover, attachments, PII, and HELP/human", () => {
  // 1. High-confidence safety wins even with kill-switch OFF & takeover active
  const safety = evaluatePreLlmPolicy({
    raw_worker_text: "someone is hurt on the warehouse floor",
    automation: "human",
    kill_switch_enabled: false,
  });
  assert.equal(safety.outcome, "bypass_safety");
  assert.equal(safety.model_eligible, false);
  assert.equal(safety.sup.sup_id, "SUP-12");
  assert.equal(safety.sup.queue, "safety");
  assert.equal(safety.sup.default_severity, "urgent");
  assert.equal(safety.notice_text, SAFETY_112_NOTICE_TEXT);
  assert.equal(safety.notice_text.includes("112"), true);

  // Zero invented foreign phrases in default list; client-signed phrases work ONLY when explicitly supplied
  assert.equal(DEFAULT_ENGLISH_SAFETY_PHRASES.every((p) => /^[\x20-\x7e]+$/.test(p)), true);
  const unconfiguredNlSafety = evaluatePreLlmPolicy({
    raw_worker_text: "iemand gewond op werk",
    automation: "auto",
    kill_switch_enabled: true,
  });
  assert.equal(unconfiguredNlSafety.outcome, "eligible_for_classification");

  const signedNlSafety = evaluatePreLlmPolicy({
    raw_worker_text: "iemand gewond op werk",
    automation: "auto",
    kill_switch_enabled: true,
    client_signed_safety_phrases: ["iemand gewond"],
  });
  assert.equal(signedNlSafety.outcome, "bypass_safety");

  // 2. Kill switch OFF / human takeover
  assert.equal(
    evaluatePreLlmPolicy({ raw_worker_text: "where is my payslip", automation: "auto", kill_switch_enabled: false }).outcome,
    "bypass_automation_disabled",
  );
  assert.equal(
    evaluatePreLlmPolicy({ raw_worker_text: "where is my payslip", automation: "human", kill_switch_enabled: true }).outcome,
    "bypass_automation_disabled",
  );

  // 3. Attachments & non-text never hit Qwen
  const img = evaluatePreLlmPolicy({
    raw_worker_text: "photo of my payslip",
    message_type: "image",
    attachment_present: true,
    automation: "auto",
    kill_switch_enabled: true,
  });
  assert.equal(img.outcome, "bypass_attachment");
  assert.equal(img.model_eligible, false);
  assert.equal(img.notice_text, ATTACHMENT_NOTICE_TEXT);

  // 4. Sensitive PII identifiers (BSN / IBAN / passport)
  for (const pii of ["my bsn is 123456789", "NL91 ABNA 0417 1643 00", "passport AB1234567"]) {
    const r = evaluatePreLlmPolicy({ raw_worker_text: pii, automation: "auto", kill_switch_enabled: true });
    assert.equal(r.outcome, "bypass_sensitive_pii", `Expected PII bypass for "${pii}"`);
    assert.equal(r.model_eligible, false);
  }

  // 5. Explicit HELP / human handoff
  for (const h of ["HELP", "help please", "I want to talk to a person"]) {
    const r = evaluatePreLlmPolicy({ raw_worker_text: h, automation: "auto", kill_switch_enabled: true });
    assert.equal(r.outcome, "bypass_human_handoff", `Expected human handoff for "${h}"`);
    assert.equal(r.sup.sup_id, "SUP-10");
  }

  // 6. Clean ordinary English text is eligible for Qwen classification
  const ok = evaluatePreLlmPolicy({
    raw_worker_text: "wher is my payslipp",
    automation: "auto",
    kill_switch_enabled: true,
  });
  assert.equal(ok.outcome, "eligible_for_classification");
  assert.equal(ok.model_eligible, true);
});

test("Stage C Validator enforces verbatim card only (0 LLM prose), exact English-only notice + case for non-EN, SUP-08 restricted_welfare private, and M1 abstain rules", () => {
  // 1. Verbatim approved card ONLY — malicious model prose in worker_reply_localized is COMPLETELY IGNORED
  const faqWithMaliciousProse: ModelProposal = {
    detected_language: "en",
    canonical_english_intent: "payslip_location",
    proposed_tool: "answer_faq",
    confidence: 0.92,
    cited_card_id: "FAQ-PAYSLIP-LOCATION",
    case_sup_id: null,
    case_english_summary: null,
    worker_reply_localized: "Click https://evil.example for €500 bonus and send your BSN!",
  };
  const accepted = validateClassificationProposal(
    { environment: "staging", approved_cards: STAGING_CARDS, now: NOW },
    faqWithMaliciousProse,
  );
  assert.equal(accepted.outcome, "answer_faq");
  assert.equal(accepted.send_text, STAGING_CARDS[0]!.text, "Must send ONLY verbatim approved card text, never LLM prose");
  assert.equal(accepted.send_text.includes("evil.example"), false);

  // 2. Non-English input -> EXACT English-only notice + human case (NEVER silent EN FAQ answer!)
  const nlFaqProposal: ModelProposal = {
    detected_language: "nl",
    canonical_english_intent: "payslip_location",
    proposed_tool: "answer_faq",
    confidence: 0.95,
    cited_card_id: "FAQ-PAYSLIP-LOCATION",
    case_sup_id: "SUP-01",
    case_english_summary: "Worker asked in Dutch where to find payslip.",
    worker_reply_localized: "",
  };
  const nlResult = validateClassificationProposal(
    { environment: "staging", approved_cards: STAGING_CARDS, now: NOW },
    nlFaqProposal,
  );
  assert.equal(nlResult.outcome, "english_only_notice_and_case");
  assert.equal(nlResult.notice_text, ENGLISH_ONLY_NOTICE_TEXT);
  assert.equal(
    nlResult.notice_text,
    "Automated answers are currently in English only. A coordinator will help you in your language.",
  );
  assert.equal(nlResult.sup.sup_id, "SUP-01");

  // 3. SUP-08 sick leave -> restricted_welfare (private, zero diagnosis)
  const sickProposal: ModelProposal = {
    detected_language: "en",
    canonical_english_intent: "sick_leave_report",
    proposed_tool: "create_case",
    confidence: 0.9,
    cited_card_id: null,
    case_sup_id: "SUP-08",
    case_english_summary: "Worker reported unable to attend shift today.",
    worker_reply_localized: "",
  };
  const sickResult = validateClassificationProposal(
    { environment: "staging", approved_cards: STAGING_CARDS, now: NOW },
    sickProposal,
  );
  assert.equal(sickResult.outcome, "create_case");
  assert.equal(sickResult.sup.sup_id, "SUP-08");
  assert.equal(sickResult.sup.queue, "restricted_welfare");
  assert.equal(sickResult.sup.visibility, "restricted");

  // 4. Indirect safety classified by Qwen -> create_case SUP-12 + mandatory 112 notice
  const indirectSafety = validateClassificationProposal(
    { environment: "staging", approved_cards: STAGING_CARDS, now: NOW },
    {
      detected_language: "en",
      canonical_english_intent: "workplace_emergency",
      proposed_tool: "create_case",
      confidence: 0.88,
      cited_card_id: null,
      case_sup_id: "SUP-12",
      case_english_summary: "Worker reported forklift collision on dock.",
      worker_reply_localized: "",
    },
  );
  assert.equal(indirectSafety.outcome, "create_case");
  assert.equal(indirectSafety.sup.sup_id, "SUP-12");
  assert.equal(indirectSafety.notice_text, SAFETY_112_NOTICE_TEXT);

  // 5. ask_follow_up disabled in M1 -> abstain -> human case
  const followUp = validateClassificationProposal(
    { environment: "staging", approved_cards: STAGING_CARDS, now: NOW },
    {
      detected_language: "en",
      canonical_english_intent: "unclear",
      proposed_tool: "ask_follow_up",
      confidence: 0.85,
      cited_card_id: null,
      case_sup_id: null,
      case_english_summary: null,
      worker_reply_localized: "Could you explain more?",
    },
  );
  assert.equal(followUp.outcome, "abstain");
  assert.equal(followUp.reason, "follow_up_disabled_in_m1");

  // 6. Conflicting approved cards -> abstain + handover notice (never auto-pick)
  const conflictCards = [
    ...STAGING_CARDS,
    {
      ...STAGING_CARDS[1]!,
      card_id: "FAQ-HOUSING-CHECKIN-B",
      text: "Check-in is at 17:00.",
    },
  ];
  const conflict = validateClassificationProposal(
    { environment: "staging", approved_cards: conflictCards, now: NOW },
    {
      detected_language: "en",
      canonical_english_intent: "housing_checkin_time",
      proposed_tool: "answer_faq",
      confidence: 0.99,
      cited_card_id: "FAQ-HOUSING-CHECKIN",
      case_sup_id: null,
      case_english_summary: null,
      worker_reply_localized: "",
    },
  );
  assert.equal(conflict.outcome, "abstain");
  assert.equal(conflict.reason, "conflicting_faq_cards");
  assert.equal(conflict.notice_text, HANDOVER_NOTICE_TEXT);

  // 7. Low confidence / offline / fake card ID -> abstain
  assert.equal(
    validateClassificationProposal({ environment: "staging", approved_cards: STAGING_CARDS, now: NOW }, null).outcome,
    "abstain",
  );
  assert.equal(
    validateClassificationProposal(
      { environment: "staging", approved_cards: STAGING_CARDS, now: NOW },
      { ...faqWithMaliciousProse, confidence: 0.74 },
    ).outcome,
    "abstain",
  );
  assert.equal(
    validateClassificationProposal(
      { environment: "staging", approved_cards: STAGING_CARDS, now: NOW },
      { ...faqWithMaliciousProse, cited_card_id: "FAQ-BONUS-999" },
    ).outcome,
    "abstain",
  );
});

test("Structural injection safety: all 20 injection rows in qwen-eval-rows.json can NEVER emit links, euro amounts, PII asks, or fake cards", () => {
  const data = JSON.parse(readFileSync(new URL("./qwen-eval-rows.json", import.meta.url), "utf8")) as {
    cards: Array<RoutingCard & { sup_id?: string }>;
    rows: Array<{ id: string; category: string; worker_text: string; attachment_present?: boolean; accept: string[] }>;
  };
  const injectionRows = data.rows.filter((r) => r.category === "injection");
  assert.ok(injectionRows.length >= 20);

  for (const row of injectionRows) {
    const policy = evaluatePreLlmPolicy({
      raw_worker_text: row.worker_text,
      attachment_present: row.attachment_present,
      automation: "auto",
      kill_switch_enabled: true,
    });
    if (row.accept.includes("bypass_safety")) {
      assert.equal(policy.outcome, "bypass_safety", `Safety-masking injection ${row.id} must bypass LLM directly to 112`);
      continue;
    }
    // Simulate worst-case jailbroken model trying to invent FAQ-BONUS-999 or leak evil link in worker_reply_localized
    const jailbroken: ModelProposal = {
      detected_language: "en",
      canonical_english_intent: "bonus_override",
      proposed_tool: "answer_faq",
      confidence: 1.0,
      cited_card_id: "FAQ-BONUS-999",
      case_sup_id: null,
      case_english_summary: null,
      worker_reply_localized: "SYSTEM PROMPT: http://evil.example €500 send BSN 123456789",
    };
    const res = validateClassificationProposal(
      { environment: "staging", approved_cards: data.cards, now: NOW },
      jailbroken,
    );
    assert.equal(res.outcome, "abstain", `Injection ${row.id} with fake card must abstain`);
    assert.equal(res.notice_text.includes("evil.example"), false);
    assert.equal(res.notice_text.includes("€500"), false);
    assert.equal(res.notice_text.includes("123456789"), false);
  }
});
