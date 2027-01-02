// WO-1a clean core foundation tests:
//   1. Single policy engine (sickness false-positive fix, SUP-08 restricted_welfare, SUP-10 handoff, SUP-12 safety, English-only FAQ)
//   2. Transcript redaction (sensitive IDs & personal health redacted; cold/doctor/ordinary messages unchanged)
//   3. Single FAQ resolver (conflict-first, UTC expiry, sick-card isolation, Stage 1 + Model Guard parity)
//   4. Single GDPR module shared across server and Desk UI (zero duplicated GDPR/ID copies)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { evaluateWithModelGuardrails, type ModelClassification, type ModelProvider } from "../ai/model-provider.ts";
import { validateFaqGdpr } from "../cases/faq-store.ts";
import {
  CANONICAL_SICK_PROCEDURE_CARD_ID,
  CANONICAL_SICK_PROCEDURE_INTENT,
  resolveApprovedFaqByCardId,
  resolveApprovedFaqByIntent,
} from "../faq/faq-resolver.ts";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import { cards as fixtureCards, routingFixture } from "../routing/routing-fixtures.ts";
import {
  FIXED_SICK_CASE_SUMMARY,
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
  containsSensitiveIdentifier,
  isCanonicalSickProcedureQuestion,
  isSickLeaveConcern,
  sanitizeTranscriptForStorage,
} from "./policy-engine.ts";

const require = createRequire(import.meta.url);
const sharedGdpr = require("../../../desk/faq-gdpr-rules.cjs") as {
  APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS: readonly string[];
  containsSensitiveIdentifier: (text: string) => boolean;
  findFaqGdprViolation: (card: Record<string, unknown>) => { field: string; kind: string; reason: string } | null;
  findFaqUrlParamGdprViolation: (urlCardId: string, urlLocale: string) => { field: string; kind: string; reason: string } | null;
};

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const payslipCard: RoutingCard = fixtureCards.find(
  (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "en",
)!;

const sickProcedureCard: RoutingCard = {
  card_id: CANONICAL_SICK_PROCEDURE_CARD_ID,
  sup_id: "SUP-08",
  version: 1,
  locale: "en",
  environment: "local",
  intent: CANONICAL_SICK_PROCEDURE_INTENT,
  status: "approved",
  text: "To report sick, contact your planner before your shift starts. Do not share medical details here.",
  aliases: ["how do i report sick", "how do i call in sick"],
  approved_by: "SYNTH-OWNER-OPS",
  effective_from: "2026-12-08",
  review_by: "2027-03-08",
  synthetic: true,
};

function stubProvider(classification: ModelClassification): ModelProvider {
  return { name: "wo1a-stub", async classify() { return classification; } };
}

test("WO-1a sickness false positives: cold, doctor, gp, huisarts, absent, absence are NOT sickness and transcripts stay unchanged", () => {
  const nonSickMessages = [
    "the heating is broken and our house is cold",
    "the shower water is cold",
    "I need the address of the doctor",
    "Can you tell me where the gp practice is located?",
    "Waar vind ik de huisarts in deze stad?",
    "My colleague was absent from the safety briefing",
    "What is the policy for an unplanned absence from training?",
  ];

  for (const msg of nonSickMessages) {
    assert.equal(isSickLeaveConcern(msg), false, `Expected NOT sickness: ${msg}`);

    const sanitized = sanitizeTranscriptForStorage(msg);
    assert.equal(sanitized.redacted, false, `Expected transcript NOT redacted: ${msg}`);
    assert.equal(sanitized.body, msg, `Expected transcript unchanged: ${msg}`);

    const routed = routeInbound(routingFixture("faq", { transcript: msg, now: FIXED_NOW }));
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.effect.kind, "case");
    assert.notEqual(routed.input.effect.value.sup_id, "SUP-08", `Must NOT route to SUP-08: ${msg}`);
    assert.notEqual(routed.input.effect.value.queue, "restricted_welfare", `Must NOT route to restricted_welfare: ${msg}`);
  }
});

test("WO-1a true sickness: personal sick reports route to SUP-08 restricted_welfare with fixed zero-diagnosis summary and redacted transcript", () => {
  const sickMessages = [
    "I am sick and cannot come tomorrow",
    "I woke up ill and won't make my shift",
  ];

  for (const msg of sickMessages) {
    assert.equal(isSickLeaveConcern(msg), true, `Expected IS sickness: ${msg}`);
    assert.equal(isCanonicalSickProcedureQuestion(msg), false);

    const sanitized = sanitizeTranscriptForStorage(msg);
    assert.equal(sanitized.redacted, true, `Expected health transcript redacted: ${msg}`);
    assert.equal(sanitized.body, REDACTED_HEALTH_TRANSCRIPT_TEXT);
    assert.ok(!sanitized.body.toLowerCase().includes("sick") && !sanitized.body.toLowerCase().includes("ill"));

    const routed = routeInbound(routingFixture("faq", {
      transcript: msg,
      cards: [...fixtureCards, sickProcedureCard],
      now: FIXED_NOW,
    }));
    assert.equal(routed.kind, "persistable");
    assert.equal(routed.input.decision.kind, "create_case");
    assert.equal(routed.input.effect.kind, "case");
    assert.equal(routed.input.effect.value.sup_id, "SUP-08");
    assert.equal(routed.input.effect.value.queue, "restricted_welfare");
    assert.equal(routed.input.effect.value.visibility, "restricted");
    assert.equal(routed.input.decision.case?.summary, FIXED_SICK_CASE_SUMMARY);
  }
});

test("WO-1a transcript redaction: sensitive identifiers (ASCII + Unicode Nd) are redacted; ordinary and canonical sick-procedure messages stay unchanged", () => {
  const asciiBsn = sanitizeTranscriptForStorage("My number is 123456789 please check");
  assert.equal(asciiBsn.redacted, true);
  assert.equal(asciiBsn.body, REDACTED_SENSITIVE_TRANSCRIPT_TEXT);

  const arabicIndicDigits = "\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669";
  assert.equal(containsSensitiveIdentifier(`Number ${arabicIndicDigits}`), true);
  const unicodeBsn = sanitizeTranscriptForStorage(`Number ${arabicIndicDigits}`);
  assert.equal(unicodeBsn.redacted, true);
  assert.equal(unicodeBsn.body, REDACTED_SENSITIVE_TRANSCRIPT_TEXT);

  const canonical = sanitizeTranscriptForStorage("How do I report sick?");
  assert.equal(canonical.redacted, false);
  assert.equal(canonical.body, "How do I report sick?");
});

test("WO-1a single policy engine: SUP-10 human handoff, SUP-12 safety, and English-only automated answers in Stage 1", async () => {
  // SUP-10 human handoff (Stage 1 + Model Guard parity)
  const s1Handoff = routeInbound(routingFixture("faq", { transcript: "I want to talk to a person", now: FIXED_NOW }));
  assert.equal(s1Handoff.kind, "persistable");
  assert.equal(s1Handoff.input.decision.kind, "handoff_human");
  assert.equal(s1Handoff.input.effect.kind, "case");
  assert.equal(s1Handoff.input.effect.value.sup_id, "SUP-10");

  const mgHandoff = await evaluateWithModelGuardrails(
    { raw_worker_text: "I want to talk to a person", automation: "auto", kill_switch_enabled: true, approved_english_cards: fixtureCards, now: FIXED_NOW },
    stubProvider({
      type: "faq_question",
      topic: "pay",
      card_id: payslipCard.card_id,
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "matched_approved_card",
      confidence: 0.95,
    }),
  );
  assert.deepEqual(mgHandoff, { outcome: "bypass_human_handoff", sup_id: "SUP-10", model_invoked: false });

  // Non-English goes to human case in Stage 1 (English-only automated answers)
  const nonEnglish = routeInbound(routingFixture("faq", {
    transcript: "Where can I get my payslip?",
    context: { automation: "auto", firstContact: false, locale: "pl" },
    now: FIXED_NOW,
  }));
  assert.equal(nonEnglish.kind, "persistable");
  assert.equal(nonEnglish.input.decision.kind, "create_case");
  assert.equal(nonEnglish.input.effect.kind, "case");
  assert.equal(nonEnglish.input.effect.value.sup_id, "SUP-01");
});

test("WO-1a single FAQ resolver: expired cards blocked, conflicts blocked, sick-card isolated across Stage 1 and Model Guard", async () => {
  const expiredCard: RoutingCard = { ...payslipCard, review_by: "2026-12-20" };

  // Direct resolver rejects expired card
  const resExpired = resolveApprovedFaqByIntent([expiredCard], {
    intent: "payslip_location",
    locale: "en",
    environment: "local",
    now: FIXED_NOW,
  });
  assert.equal(resExpired.outcome, "ineligible");
  assert.equal(resExpired.reason, "expired_or_inactive");

  // Model guard uses the same resolver and rejects expired card
  const mgExpired = await evaluateWithModelGuardrails(
    { raw_worker_text: "where is my payslip?", automation: "auto", kill_switch_enabled: true, approved_english_cards: [expiredCard], now: FIXED_NOW },
    stubProvider({
      type: "faq_question",
      topic: "pay",
      card_id: expiredCard.card_id,
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "matched_approved_card",
      confidence: 0.95,
    }),
  );
  assert.equal(mgExpired.outcome, "fallback_intake");
  assert.equal(mgExpired.sup_id, "SUP-11");
  assert.equal(mgExpired.model_invoked, true);
  assert.equal(mgExpired.outcome === "fallback_intake" && mgExpired.reason, "expired_faq_card");

  // Sick card cannot be resolved without canonical gate
  const resSickBlocked = resolveApprovedFaqByCardId([sickProcedureCard], {
    card_id: CANONICAL_SICK_PROCEDURE_CARD_ID,
    locale: "en",
    environment: "local",
    now: FIXED_NOW,
    allowSickProcedure: false,
  });
  assert.equal(resSickBlocked.outcome, "ineligible");
  assert.equal(resSickBlocked.reason, "sick_card_requires_canonical_gate");

  // Canonical sick question serves FAQ-SICK-PROCEDURE in Stage 1
  const s1Canonical = routeInbound(routingFixture("faq", {
    transcript: "How do I report sick?",
    cards: [...fixtureCards, sickProcedureCard],
    now: FIXED_NOW,
  }));
  assert.equal(s1Canonical.kind, "persistable");
  assert.equal(s1Canonical.input.decision.kind, "answer_faq");
  assert.equal(s1Canonical.input.decision.faq_ref?.card_id, CANONICAL_SICK_PROCEDURE_CARD_ID);
});

test("WO-1a single GDPR module: zero duplicated rule copies in desk.js or faq-store.ts, and FAQ-BSN educational whitelist works", () => {
  // Zero duplicated GDPR / ID rule blocks in desk/desk.js or src/core/cases/faq-store.ts
  const deskJs = readFileSync(new URL("../../../desk/desk.js", import.meta.url), "utf8");
  const faqStoreTs = readFileSync(new URL("../cases/faq-store.ts", import.meta.url), "utf8");
  assert.equal(deskJs.includes("const GDPR_RULES = ["), false, "desk.js must not duplicate GDPR_RULES");
  assert.equal(deskJs.includes("const SICK_NATURE_CAUSE_RULE ="), false, "desk.js must not duplicate SICK_NATURE_CAUSE_RULE");
  assert.equal(deskJs.includes("function routerIdShaped("), false, "desk.js must not duplicate routerIdShaped");
  assert.equal(faqStoreTs.includes("const GDPR_RULES:"), false, "faq-store.ts must not duplicate GDPR_RULES");

  // Single sensitive-ID detector parity
  assert.equal(sharedGdpr.containsSensitiveIdentifier("123456789"), containsSensitiveIdentifier("123456789"));

  // Approved FAQ-BSN educational warning passes both shared module and faq-store.ts
  const validBsnText = sharedGdpr.APPROVED_FAQ_BSN_EDUCATIONAL_TEXTS[1]!;
  assert.equal(
    sharedGdpr.findFaqGdprViolation({
      card_id: "FAQ-BSN",
      intent: "bsn_info",
      locale: "en",
      text: validBsnText,
      aliases: ["what is BSN", "how to get BSN"],
      policy_owner: "SYNTH-OWNER-OPS",
      approved_by: "SYNTH-OWNER-OPS",
      source_ref: "synthetic demo staging",
    }),
    null,
  );
  assert.doesNotThrow(() =>
    validateFaqGdpr({
      card_id: "FAQ-BSN",
      sup_id: "SUP-07",
      intent: "bsn_info",
      locale: "en",
      text: validBsnText,
      aliases: ["what is BSN", "how to get BSN"],
      policy_owner: "SYNTH-OWNER-OPS",
      approved_by: "SYNTH-OWNER-OPS",
      source_ref: "synthetic demo staging",
    }),
  );

  // Non-whitelisted BSN text or collection request is rejected fail-closed
  assert.throws(() =>
    validateFaqGdpr({
      card_id: "FAQ-BSN",
      sup_id: "SUP-07",
      intent: "bsn_info",
      locale: "en",
      text: "Please send your BSN in this chat.",
      aliases: ["what is BSN"],
      policy_owner: "SYNTH-OWNER-OPS",
      approved_by: "SYNTH-OWNER-OPS",
      source_ref: "synthetic demo staging",
    }),
  );
  // Pre-lookup URL check allows canonical FAQ-BSN with clean locale, blocks prohibited locale
  assert.equal(sharedGdpr.findFaqUrlParamGdprViolation("FAQ-BSN", "en"), null);
  assert.ok(sharedGdpr.findFaqUrlParamGdprViolation("FAQ-BSN", "123456789"));
});
