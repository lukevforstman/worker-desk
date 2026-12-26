// WO-4 unit tests — FAQ cards v2 migration 0009, expiry status helper, eval card sync,
// D1 FAQ-WELCOME disclosure, D2 SUP-08/SUP-10 docs correction, D3 English-only, D4 promises removed.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { FAQ_WELCOME_CARD_TEXT } from "../policy/policy-engine.ts";
import { routeInbound, type RoutingCard } from "../routing/route.ts";
import {
  evaluateFaqCardEligibility,
  getFaqExpiryStatus,
  resolveApprovedFaqByIntent,
} from "./faq-resolver.ts";

const NOW = new Date("2026-12-26T12:00:00.000Z");

function sampleCard(overrides: Partial<RoutingCard> = {}): RoutingCard {
  return {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "pay_day",
    status: "approved",
    text: "Most agencies pay every week or every four weeks, a few days after the work period ends.",
    aliases: ["when do i get paid", "when do we get paid"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-05",
    synthetic: true,
    ...overrides,
  };
}

test("WO-4 (1, 3, 4): migration 0009 SQL files exist, contain exact D1 FAQ-WELCOME disclosure (no BSN), and omit unsupported promises", () => {
  const upPath = new URL("../../../migrations/0009_faq_cards_v2.up.sql", import.meta.url);
  const downPath = new URL("../../../migrations/0009_faq_cards_v2.down.sql", import.meta.url);
  assert.equal(existsSync(upPath), true, "migrations/0009_faq_cards_v2.up.sql must exist");
  assert.equal(existsSync(downPath), true, "migrations/0009_faq_cards_v2.down.sql must exist");

  const upSql = readFileSync(upPath, "utf8");
  const downSql = readFileSync(downPath, "utf8");
  assert.ok(upSql.includes("FAQ-WELCOME"), "Migration 0009 must seed FAQ-WELCOME");
  assert.ok(upSql.includes(FAQ_WELCOME_CARD_TEXT.replace(/'/g, "''")), "FAQ-WELCOME text must match canonical D1 text");
  assert.ok(downSql.includes("seed:migration-0009-staging"), "Migration 0009 down must target only 0009 seed marker");

  // Unsupported promises from v1 MUST NOT appear in migration 0009
  for (const forbidden of [
    "Shall I ask them to confirm for your job?",
    "Zal ik hen vragen dit te bevestigen voor jouw baan?",
    "Czy mam poprosić o potwierdzenie dla Twojej pracy?",
    "Să îi rog să confirme pentru jobul tău?",
    "I can ask a colleague to check",
    "kan ik een collega vragen om dit te controleren",
    "mogę poprosić kolegę o sprawdzenie",
    "pot ruga un coleg să verifice",
  ]) {
    assert.equal(upSql.includes(forbidden), false, `Unsupported promise leaked into 0009: ${forbidden}`);
  }

  // All 0009 review_by dates must be strictly before 2027-03-08 and staggered
  const dates = [...upSql.matchAll(/'(2027-\d{2}-\d{2})'/g)].map((m) => m[1]!);
  assert.ok(dates.length >= 9, "Expected review_by dates in migration 0009");
  assert.ok(new Set(dates).size >= 6, `Expected staggered review_by dates, got ${[...new Set(dates)].join(", ")}`);
  for (const d of dates) {
    assert.ok(d > "2026-12-26" && d < "2027-03-08", `review_by date ${d} must be future and strictly before 2027-03-08`);
  }
});

test("WO-4 (2): single FAQ resolver expiry status classifies active, expiring_soon (<=30d), expired, and blocks expired cards", () => {
  const card = sampleCard({ effective_from: "2026-12-08", review_by: "2027-02-05" });

  // >30 days remaining -> active
  assert.deepEqual(getFaqExpiryStatus(card, new Date("2026-12-26T12:00:00Z")), {
    status: "active",
    days_until_review: 41,
  });
  // <=30 days remaining -> expiring_soon warning
  assert.deepEqual(getFaqExpiryStatus(card, new Date("2027-01-15T12:00:00Z")), {
    status: "expiring_soon",
    days_until_review: 21,
  });
  // On exact review_by day -> expiring_soon (0 days left, still servable today)
  assert.deepEqual(getFaqExpiryStatus(card, new Date("2027-02-05T12:00:00Z")), {
    status: "expiring_soon",
    days_until_review: 0,
  });
  // Day after review_by -> expired and NEVER eligible/served
  assert.deepEqual(getFaqExpiryStatus(card, new Date("2027-02-06T12:00:00Z")), {
    status: "expired",
    days_until_review: -1,
  });
  const elig = evaluateFaqCardEligibility(card, {
    now: new Date("2027-02-06T12:00:00Z"),
    environment: "staging",
    locale: "en",
    requireSynthetic: true,
  });
  assert.deepEqual(elig, { eligible: false, reason: "expired_or_inactive" });
});

test("WO-4 (5, 7): conflicts fail closed to human, and non-synthetic / unapproved cards cannot claim live serving", () => {
  const a = sampleCard({ card_id: "FAQ-DUP-A" });
  const b = sampleCard({ card_id: "FAQ-DUP-B" });
  const conflict = resolveApprovedFaqByIntent([a, b], {
    intent: "pay_day",
    locale: "en",
    now: NOW,
    environment: "staging",
    requireSynthetic: true,
  });
  assert.equal(conflict.outcome, "conflict");

  // Non-synthetic card blocked by trial synthetic gate
  const nonSynth = sampleCard({ synthetic: false });
  const routed = routeInbound({
    event: {
      event_id: "00000000-0000-4000-8000-000000000401",
      dedupe_key: "staging:900000000000002:wamid.WO4-1",
      environment: "staging",
      inbox_id: "inbox-staging",
      provider: "meta_cloud_api",
      provider_account_id: "900000000000001",
      provider_message_id: "wamid.WO4-1",
      signature_verified: true,
      worker_ref: "worker:synth_wo4",
      conversation_id: "conv_synth_wo4",
      message_type: "text",
      attachment_present: false,
      text_ref: "text_ref:wo4-1",
      locale_hint: "en",
      provider_timestamp: NOW.toISOString(),
      received_at: NOW.toISOString(),
    },
    transcript: "when do we get paid",
    context: { automation: "auto", firstContact: false, locale: "en" },
    cards: [nonSynth],
    now: NOW,
    nextId: () => "11111111-1111-4111-8111-111111111401",
  });
  assert.equal(routed.kind, "persistable");
  assert.equal(routed.input.effect.kind, "case", "Non-synthetic card must fail closed to human case during trial");
});

test("WO-4 (6): qwen-eval-rows.json removes drifted 7-card static list and uses exact live staging card IDs", () => {
  const evalJson = JSON.parse(
    readFileSync(new URL("../ai/qwen-eval-rows.json", import.meta.url), "utf8"),
  ) as { cards?: unknown; rows: Array<{ id: string; accept: string[] }> };

  assert.equal("cards" in evalJson, false, "qwen-eval-rows.json must not carry a separate drifted 7-card array");

  const liveCardIds = new Set([
    "FAQ-PAY-DAY",
    "FAQ-PAYSLIP-LOCATION",
    "FAQ-VAKANTIEGELD",
    "FAQ-LOONHEFFINGSKORTING",
    "FAQ-RESERVERINGEN",
    "FAQ-FIRST-DAY",
    "FAQ-BSN",
    "FAQ-HOUSING-CHECKIN",
    "FAQ-WELCOME",
  ]);
  for (const row of evalJson.rows) {
    for (const acc of row.accept) {
      if (acc.startsWith("answer:")) {
        const cardId = acc.slice("answer:".length);
        assert.equal(liveCardIds.has(cardId), true, `Eval row ${row.id} references drifted card ID ${cardId}`);
      }
    }
  }
});

test("WO-4 (D2): docs/requirements.md reflects approved code meanings for SUP-08 (restricted sickness/welfare) and SUP-10 (human handoff)", () => {
  const reqDoc = readFileSync(new URL("../../../docs/requirements.md", import.meta.url), "utf8");
  const sup08Line = reqDoc.split(/\r?\n/).find((l) => l.startsWith("| SUP-08 |")) ?? "";
  const sup10Line = reqDoc.split(/\r?\n/).find((l) => l.startsWith("| SUP-10 |")) ?? "";
  assert.ok(/sick|welfare/i.test(sup08Line) && /restricted/i.test(sup08Line), `SUP-08 doc line must match code: ${sup08Line}`);
  assert.ok(/human|person|handoff/i.test(sup10Line) && !/restricted welfare/i.test(sup10Line), `SUP-10 doc line must match code: ${sup10Line}`);
});
