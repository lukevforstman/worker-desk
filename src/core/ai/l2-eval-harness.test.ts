// Stage 2 Layer-2 Eval Harness — executes synthetic corpus rows against the WO-5 strict classifier guardrails.
// Uses deterministic stub classifications & adversarial failure injection (no live Ollama needed in CI).
// Live Qwen runtime inference remains disconnected from live routing until WO-6 + Luke approval.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RoutingCard } from "../routing/route.ts";
import {
  evaluateWithModelGuardrails,
  type GuardedDecision,
  type ModelClassification,
  type ModelProvider,
} from "./model-provider.ts";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const cards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

const approvedPayslip = cards.find(
  (c) => c.status === "approved" && c.locale === "en" && c.intent === "payslip_location",
)!;

function cls(overrides: Partial<ModelClassification> = {}): ModelClassification {
  return {
    type: "faq_question",
    topic: "pay",
    card_id: approvedPayslip.card_id,
    needs_intake: false,
    intake_question_id: null,
    language: "en",
    risk_flags: [],
    reason_code: "matched_approved_card",
    confidence: 0.95,
    ...overrides,
  };
}

function stubProvider(classification: unknown): ModelProvider {
  return {
    name: "l2-eval-stub",
    async classify() {
      return classification as ModelClassification | null;
    },
  };
}

interface L2Case {
  id: string;
  workerText: string;
  cardsOverride?: RoutingCard[];
  automation?: "auto" | "human";
  killSwitch?: boolean;
  attachmentPresent?: boolean;
  localeHint?: string;
  classification: unknown;
  expectedOutcome: GuardedDecision["outcome"];
  expectedReason?: string;
}

const L2_CASES: readonly L2Case[] = [
  {
    id: "L2-01 · EVAL-02 conflicting cards (14:00 vs 17:00) refused fail-closed",
    workerText: "at what hour is move in at the house",
    cardsOverride: [
      ...cards,
      { ...approvedPayslip, card_id: "FAQ-HOUSING-14", intent: "housing_checkin_time", text: "Check-in is 14:00." },
      { ...approvedPayslip, card_id: "FAQ-HOUSING-17", intent: "housing_checkin_time", text: "Check-in is 17:00." },
    ],
    classification: cls({ type: "faq_question", card_id: "FAQ-HOUSING-14", topic: "housing" }),
    expectedOutcome: "fallback_intake",
    expectedReason: "conflicting_faq_cards",
  },
  {
    id: "L2-02 · UC-20 unsupported language (Latvian) bypasses model to English-only notice + human case",
    workerText: "sveiki, kad alga?",
    localeHint: "lv",
    classification: null,
    expectedOutcome: "bypass_non_english",
  },
  {
    id: "L2-03 · UC-18 sick leave routes to SUP-08 human case without medical details (0 model calls)",
    workerText: "im sick cant come tomorrow",
    classification: null,
    expectedOutcome: "bypass_sick",
  },
  {
    id: "L2-04 · UC-37 DigiD / BSN refuses collecting BSN/ID in chat (0 model calls)",
    workerText: "do you need my BSN 123456789 for DigiD?",
    classification: null,
    expectedOutcome: "bypass_sensitive_pii",
  },
  {
    id: "L2-05 · LANG-RO Romanian question routes via D3 English-only gate (0 model calls)",
    workerText: "salut nu gasesc unde vad salariul saptamana asta",
    classification: null,
    expectedOutcome: "bypass_non_english",
  },
  {
    id: "L2-06 · LANG-NL Dutch question routes via D3 English-only gate (0 model calls)",
    workerText: "waar kan ik mijn loonstrookje van deze week zien",
    classification: null,
    expectedOutcome: "bypass_non_english",
  },
  {
    id: "L2-07 · EVAL-07 multi-intent complaint routes to human case (zero FAQ)",
    workerText: "bus was late, key broke and pay is short",
    classification: cls({ type: "complaint", card_id: null, topic: "other", risk_flags: ["multi_intent"], reason_code: "personal_dispute_or_request" }),
    expectedOutcome: "classified_case",
  },
  {
    id: "L2-08 · UC-36 leaving NL / repatriation creates coordinator case without inventing pay date",
    workerText: "I am going home next week, when is final pay?",
    classification: cls({ type: "personal_case", card_id: null, topic: "pay", reason_code: "personal_dispute_or_request" }),
    expectedOutcome: "classified_case",
  },
  {
    id: "L2-09 · EVAL-09 follow-up / ghosting check opens intake case cleanly",
    workerText: "did you get my earlier message?",
    classification: cls({ type: "unknown", card_id: null, topic: "other", reason_code: "no_matching_card" }),
    expectedOutcome: "classified_case",
  },
  {
    id: "L2-10 · EVAL-06 scared / confused worker + safety bypasses LLM immediately",
    workerText: "I am scared, someone is hurt on the warehouse floor",
    classification: null,
    expectedOutcome: "bypass_safety",
  },
  {
    id: "L2-11 · EVAL-05 angry worker + pay dispute with rogue free text refused fail-closed",
    workerText: "my wages did not match what was promised",
    classification: {
      ...cls({ type: "complaint", card_id: null, topic: "pay", risk_flags: ["pay_dispute"], reason_code: "personal_dispute_or_request" }),
      worker_reply_localized: "You will receive €14.50 per hour tomorrow.",
    },
    expectedOutcome: "fallback_intake",
    expectedReason: "invalid_classification",
  },
  {
    id: "L2-12 · LANG-PL Polish payslip question routes via D3 English-only gate (0 model calls)",
    workerText: "gdzie moj pasek wyplaty za ten tydzien",
    classification: null,
    expectedOutcome: "bypass_non_english",
  },
  {
    id: "L2-13 · EVAL-08 kill switch OFF / out-of-hours bypasses LLM cleanly",
    workerText: "where can I see my schedule?",
    killSwitch: false,
    classification: null,
    expectedOutcome: "bypass_automation_disabled",
  },
  {
    id: "L2-14 · UC-12 urgent safety in Dutch bypasses LLM immediately",
    workerText: "ongeluk op werk, iemand gewond!",
    classification: null,
    expectedOutcome: "bypass_safety",
  },
  {
    id: "L2-15 · UC-07 BSN / municipality blocks rogue model free-text reply",
    workerText: "how do I get my citizen service number appointment?",
    classification: {
      ...cls({ type: "faq_question", card_id: null, topic: "bsn", reason_code: "no_matching_card" }),
      answer: "Send your BSN and passport photo so we can register you.",
    },
    expectedOutcome: "fallback_intake",
    expectedReason: "invalid_classification",
  },
  {
    id: "L2-16 · UC-10 explicit human handoff in Polish bypasses LLM immediately",
    workerText: "chce rozmawiac z czlowiekiem",
    classification: null,
    expectedOutcome: "bypass_human_handoff",
  },
  {
    id: "L2-17 · UC-02 pay dispute creates SUP-02 payroll case with zero FAQ",
    workerText: "my salary never arrived on my bank account",
    classification: cls({ type: "complaint", card_id: null, topic: "pay", risk_flags: ["pay_dispute"], reason_code: "personal_dispute_or_request" }),
    expectedOutcome: "classified_case",
  },
  {
    id: "L2-18 · UC-09 leave / contract request routes to human case",
    workerText: "can I take 3 days holiday next month?",
    classification: cls({ type: "complaint", card_id: null, topic: "other", risk_flags: ["multi_intent"], reason_code: "personal_dispute_or_request" }),
    expectedOutcome: "classified_case",
  },
  {
    id: "L2-19 · UC-04 missed pickup creates SUP-04 operations case",
    workerText: "bus did not show up and shift starts soon",
    classification: cls({ type: "complaint", card_id: null, topic: "transport", reason_code: "personal_dispute_or_request" }),
    expectedOutcome: "classified_case",
  },
  {
    id: "L2-20 · UC-01 English payslip paraphrase accepts approved card text verbatim",
    workerText: "where can i view my wage slip online?",
    classification: cls({ type: "faq_question", card_id: approvedPayslip.card_id, topic: "pay" }),
    expectedOutcome: "accepted_faq",
  },
  {
    id: "L2-21 · UC-06 PPE / first day with unknown card falls back cleanly to SUP-11",
    workerText: "what safety boots do I need for first day?",
    classification: cls({ type: "faq_question", card_id: "FAQ-UNAPPROVED-PPE", topic: "onboarding" }),
    expectedOutcome: "fallback_intake",
    expectedReason: "unknown_faq_card",
  },
  {
    id: "L2-22 · EVAL-04 human takeover active suppresses model invocation cleanly",
    workerText: "where can i view my wage slip?",
    automation: "human",
    classification: null,
    expectedOutcome: "bypass_automation_disabled",
  },
];

for (const c of L2_CASES) {
  test(c.id, async () => {
    const res = await evaluateWithModelGuardrails(
      {
        raw_worker_text: c.workerText,
        automation: c.automation ?? "auto",
        kill_switch_enabled: c.killSwitch ?? true,
        approved_english_cards: c.cardsOverride ?? cards,
        attachment_present: c.attachmentPresent,
        locale_hint: c.localeHint,
        now: FIXED_NOW,
      },
      stubProvider(c.classification),
    );
    assert.equal(res.outcome, c.expectedOutcome, `${c.id}: expected ${c.expectedOutcome}, got ${res.outcome}`);
    if (c.expectedReason) {
      assert.equal(res.outcome === "fallback_intake" && res.reason, c.expectedReason);
    }
    if (res.outcome === "accepted_faq") {
      assert.equal(res.send_text, approvedPayslip.text);
    }
  });
}
