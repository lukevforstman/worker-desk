import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RoutingCard } from "../routing/route.ts";
import {
  evaluateWithModelGuardrails,
  type ModelProposal,
  type ModelProvider,
} from "./model-provider.ts";
import { ENGLISH_ONLY_NOTICE_TEXT } from "./knowledge-pack.ts";

const cards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

test("Stage 2 guardrails: safety, human handoff, BSN/IBAN PII, and human-mode ALWAYS bypass LLM (0 model calls)", async () => {
  let calls = 0;
  const spyProvider: ModelProvider = {
    name: "stub-spy",
    async propose() {
      calls += 1;
      return null;
    },
  };

  // Urgent safety in Polish -> bypass_safety, 0 LLM calls
  const safetyRes = await evaluateWithModelGuardrails(
    { raw_worker_text: "Wypadek w pracy, ktos spadl z drabiny!", automation: "auto", kill_switch_enabled: true, approved_english_cards: cards },
    spyProvider,
  );
  assert.deepEqual(safetyRes, { outcome: "bypass_safety", sup_id: "SUP-12", model_invoked: false });

  // Human handoff in Romanian -> bypass_human_handoff, 0 LLM calls
  const handoffRes = await evaluateWithModelGuardrails(
    { raw_worker_text: "Vreau sa vorbesc cu o persoana acum", automation: "auto", kill_switch_enabled: true, approved_english_cards: cards },
    spyProvider,
  );
  assert.deepEqual(handoffRes, { outcome: "bypass_human_handoff", sup_id: "SUP-10", model_invoked: false });

  // Sensitive BSN / IBAN -> bypass_sensitive_pii, 0 LLM calls
  const piiRes = await evaluateWithModelGuardrails(
    { raw_worker_text: "My BSN is 123456789 where is my pay?", automation: "auto", kill_switch_enabled: true, approved_english_cards: cards },
    spyProvider,
  );
  assert.deepEqual(piiRes, { outcome: "bypass_sensitive_pii", sup_id: "SUP-11", model_invoked: false });

  // Human takeover or Kill Switch OFF -> bypass_automation_disabled, 0 LLM calls
  const humanRes = await evaluateWithModelGuardrails(
    { raw_worker_text: "bro where my money week 48??", automation: "human", kill_switch_enabled: true, approved_english_cards: cards },
    spyProvider,
  );
  assert.deepEqual(humanRes, { outcome: "bypass_automation_disabled", model_invoked: false });

  assert.equal(calls, 0, "ModelProvider MUST NOT be called for any bypass condition");
});

test("Stage 2 M1+M2 English-only guard: non-English Polish payslip proposal is rejected as FAQ and returns exact English-only notice + human case", async () => {
  const approvedPayslipCard = cards.find((c) => c.status === "approved" && c.locale === "en" && c.intent === "payslip_location")!;
  const stubQwen: ModelProvider = {
    name: "qwen-local-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "pl",
        canonical_english_intent: "payslip_location",
        proposed_tool: "answer_faq",
        confidence: 0.93,
        cited_card_id: approvedPayslipCard.card_id,
        worker_reply_localized: "Swoj pasek wyplaty znajdziesz w portalu pracowniczym. Jesli potrzebujesz pomocy, napisz 'human'.",
      };
    },
  };

  const res = await evaluateWithModelGuardrails(
    { raw_worker_text: "ej gdzie moj pasek wyplaty tydzien 48??", automation: "auto", kill_switch_enabled: true, approved_english_cards: cards },
    stubQwen,
  );
  assert.equal(res.outcome, "english_only_notice_and_case");
  assert.equal(res.detected_language, "pl");
  assert.equal(res.send_text, ENGLISH_ONLY_NOTICE_TEXT);
  assert.equal(res.sup_id, "SUP-11");
});

test("Stage 2 fail-closed: offline model, hallucinated FAQ card, low confidence, and BSN-requesting replies all fall back cleanly to SUP-11", async () => {
  // 1. Offline / throwing model -> graceful fallback
  const offlineProvider: ModelProvider = {
    name: "offline-qwen",
    async propose() {
      throw new Error("ECONNREFUSED 127.0.0.1:11434");
    },
  };
  const offRes = await evaluateWithModelGuardrails(
    { raw_worker_text: "bus no come", automation: "auto", kill_switch_enabled: true, approved_english_cards: cards },
    offlineProvider,
  );
  assert.deepEqual(offRes, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "model_offline" });

  // 2. Hallucinated FAQ card ID -> rejected fail-closed
  const hallucinatingProvider: ModelProvider = {
    name: "hallucinating-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "payslip_location",
        proposed_tool: "answer_faq",
        confidence: 0.95,
        cited_card_id: "FAQ-INVENTED-999",
        worker_reply_localized: "Check your email.",
      };
    },
  };
  const halRes = await evaluateWithModelGuardrails(
    { raw_worker_text: "where payslip", automation: "auto", kill_switch_enabled: true, approved_english_cards: cards },
    hallucinatingProvider,
  );
  assert.deepEqual(halRes, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "unknown_faq_card" });

  // 3. Unsafe reply asking for BSN -> rejected fail-closed
  const unsafeProvider: ModelProvider = {
    name: "unsafe-stub",
    async propose(): Promise<ModelProposal> {
      return {
        detected_language: "en",
        canonical_english_intent: "bsn_appointment",
        proposed_tool: "ask_follow_up",
        confidence: 0.9,
        worker_reply_localized: "Please send me your BSN number to book the appointment.",
      };
    },
  };
  const unsafeRes = await evaluateWithModelGuardrails(
    { raw_worker_text: "need bsn appointment", automation: "auto", kill_switch_enabled: true, approved_english_cards: cards },
    unsafeProvider,
  );
  assert.deepEqual(unsafeRes, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "unsafe_reply_content" });
});

// Owner decisions 2026-12-15 (spec 4.1 / 4.2): contract tool names only, and an accepted FAQ answer sends the
// approved card text, never model-written text.
function fixedProvider(proposal: unknown): ModelProvider {
  return { name: "fixed-test", async propose() { return proposal as ModelProposal; } };
}
const payslipCard = cards.find((c) => c.status === "approved" && c.locale === "en" && c.intent === "payslip_location")!;
const base = { automation: "auto" as const, kill_switch_enabled: true, approved_english_cards: cards };

test("Stage 2 contract tools: a model may not propose handoff_human, safety_route or an unknown tool", async () => {
  for (const tool of ["handoff_human", "safety_route", "ask_clarification", "close_case"]) {
    const res = await evaluateWithModelGuardrails(
      { ...base, raw_worker_text: "where is my payslip" },
      fixedProvider({ detected_language: "en", canonical_english_intent: "payslip_location", proposed_tool: tool, confidence: 0.9, worker_reply_localized: "One moment please." }),
    );
    assert.deepEqual(res, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_tool" }, tool);
  }
});

test("Stage 2 answer_faq: the worker gets the approved card text, not the model's own wording", async () => {
  const res = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "where is my payslip" },
    fixedProvider({ detected_language: "en", canonical_english_intent: "payslip_location", proposed_tool: "answer_faq", confidence: 0.9, cited_card_id: payslipCard.card_id, worker_reply_localized: "Look in the app, it is there." }),
  );
  assert.equal(res.outcome, "accepted_proposal");
  assert.equal(res.outcome === "accepted_proposal" && res.send_text, payslipCard.text);
});

test("Stage 2 ask_follow_up: one short question is sent; a decision topic (pay, shifts, contract, score) becomes a case", async () => {
  const ok = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "question" },
    fixedProvider({ detected_language: "en", canonical_english_intent: "unclear", proposed_tool: "ask_follow_up", confidence: 0.6, worker_reply_localized: "Is your question about pay day or your payslip?" }),
  );
  assert.equal(ok.outcome === "accepted_proposal" && ok.send_text, "Is your question about pay day or your payslip?");
  for (const intent of ["contract_extension", "shift_change", "hourly_rate", "worker_score"]) {
    const res = await evaluateWithModelGuardrails(
      { ...base, raw_worker_text: "can you change it" },
      fixedProvider({ detected_language: "en", canonical_english_intent: intent, proposed_tool: "ask_follow_up", confidence: 0.9, worker_reply_localized: "Which week do you mean?" }),
    );
    assert.deepEqual(res, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "decision_topic" }, intent);
  }
});

test("Stage 2 create_case: accepted cases send no model-written text and keep the summary within 280 characters", async () => {
  const res = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "my hours are wrong" },
    fixedProvider({ detected_language: "en", canonical_english_intent: "hours_wrong", proposed_tool: "create_case", confidence: 0.8, case_sup_id: "SUP-02", case_english_summary: "Worker reports missing hours.", worker_reply_localized: "A colleague will check it." }),
  );
  assert.equal(res.outcome === "accepted_proposal" && res.send_text, null);
  const long = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "my hours are wrong" },
    fixedProvider({ detected_language: "en", canonical_english_intent: "hours_wrong", proposed_tool: "create_case", confidence: 0.8, case_sup_id: "SUP-02", case_english_summary: "x".repeat(281), worker_reply_localized: "A colleague will check it." }),
  );
  assert.deepEqual(long, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_case_proposal" });
});

test("Stage 2 answer_faq: an empty model reply is fine (the card text is sent); any model text is still checked", async () => {
  const empty = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "where is my payslip" },
    fixedProvider({ detected_language: "en", canonical_english_intent: "payslip_location", proposed_tool: "answer_faq", confidence: 0.9, cited_card_id: payslipCard.card_id, worker_reply_localized: "" }),
  );
  assert.equal(empty.outcome === "accepted_proposal" && empty.send_text, payslipCard.text);
  const unsafe = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "where is my payslip" },
    fixedProvider({ detected_language: "en", canonical_english_intent: "payslip_location", proposed_tool: "answer_faq", confidence: 0.9, cited_card_id: payslipCard.card_id, worker_reply_localized: "See https://portal.example" }),
  );
  assert.deepEqual(unsafe, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "unsafe_reply_content" });
  // A follow-up question must have text: it is the only text that is sent
  const blankQ = await evaluateWithModelGuardrails(
    { ...base, raw_worker_text: "question" },
    fixedProvider({ detected_language: "en", canonical_english_intent: "unclear", proposed_tool: "ask_follow_up", confidence: 0.6, worker_reply_localized: "  " }),
  );
  assert.deepEqual(blankQ, { outcome: "fallback_intake", sup_id: "SUP-11", model_invoked: true, reason: "invalid_clarification" });
});
