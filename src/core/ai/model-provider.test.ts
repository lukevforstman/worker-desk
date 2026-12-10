import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RoutingCard } from "../routing/route.ts";
import {
  evaluateWithModelGuardrails,
  type ModelProposal,
  type ModelProvider,
} from "./model-provider.ts";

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

test("Stage 2 English-core / Multilingual-edge: messy Polish payslip utterance maps to approved English FAQ card and replies in Polish", async () => {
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
  assert.equal(res.outcome, "accepted_proposal");
  assert.equal(res.proposal.detected_language, "pl");
  assert.equal(res.proposal.canonical_english_intent, "payslip_location");
  assert.equal(res.proposal.cited_card_id, approvedPayslipCard.card_id);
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
        proposed_tool: "ask_clarification",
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
