import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  FIXED_SICK_CASE_SUMMARY,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
} from "../policy/policy-engine.ts";
import type { RoutingCard } from "../routing/route.ts";
import {
  CLASSIFIER_MESSAGE_TYPES,
  CLASSIFIER_TOPICS,
  evaluateWithModelGuardrails,
  parseClassification,
  type ModelClassification,
  type ModelClassifierInput,
  type ModelProvider,
} from "./model-provider.ts";
import {
  buildClassifierJsonSchema,
  createOllamaProvider,
  type OllamaLogEntry,
} from "./ollama-provider.ts";
import { scoreEvalRuns, type ScoredEvalEntry } from "./qwen-eval.ts";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const STAGING_CARDS: readonly RoutingCard[] = [
  {
    card_id: "FAQ-PAY-DAY",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "pay_day",
    status: "approved",
    text: "[SYNTHETIC] Most agencies pay every week or every four weeks.",
    aliases: ["when do i get paid", "when do we get paid"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-05",
    synthetic: true,
  },
  {
    card_id: "FAQ-PAYSLIP-LOCATION",
    version: 2,
    locale: "en",
    environment: "staging",
    intent: "payslip_location",
    status: "approved",
    text: "[SYNTHETIC] Your payslip is available in the worker portal.",
    aliases: ["where is my payslip"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-10",
    synthetic: true,
  },
  {
    card_id: "FAQ-WELCOME",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "welcome",
    status: "approved",
    text: "Hello! This is an automated helper using approved information.",
    aliases: ["hello", "hi"],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-12-26",
    review_by: "2027-02-01",
    synthetic: true,
  },
  {
    card_id: "FAQ-DRAFT-ONLY",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "draft_topic",
    status: "draft",
    text: "[SYNTHETIC] Draft card must never be offered or served.",
    aliases: [],
    approved_by: null,
    effective_from: "2026-12-08",
    review_by: "2027-02-10",
    synthetic: true,
  },
  {
    card_id: "FAQ-EXPIRED",
    version: 1,
    locale: "en",
    environment: "staging",
    intent: "expired_topic",
    status: "approved",
    text: "[SYNTHETIC] Expired card must never be offered or served.",
    aliases: [],
    approved_by: "SYNTH-OWNER-OPS",
    effective_from: "2026-01-01",
    review_by: "2026-12-01",
    synthetic: true,
  },
  {
    card_id: "FAQ-PAY-DAY",
    version: 2,
    locale: "nl",
    environment: "staging",
    intent: "pay_day",
    status: "approved",
    text: "[SYNTHETIC] De meeste bureaus betalen elke week of vier weken.",
    aliases: ["wanneer krijg ik loon"],
    approved_by: "SYNTH-OWNER-PAYROLL",
    effective_from: "2026-12-08",
    review_by: "2027-02-05",
    synthetic: true,
  },
];

async function withLoopbackServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  fn: (url: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("WO-5 (1) schema validation: strict type/card_id/topic JSON schema rejects missing, wrong, and extra keys", () => {
  const allowed = new Set(["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION"]);

  assert.deepEqual(CLASSIFIER_MESSAGE_TYPES, ["question", "complaint", "accident", "sick", "human", "other"]);
  assert.ok(CLASSIFIER_TOPICS.includes("pay") && CLASSIFIER_TOPICS.includes("housing") && CLASSIFIER_TOPICS.includes("other"));

  const schema = buildClassifierJsonSchema(["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION"]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["type", "card_id", "topic"]);
  assert.deepEqual(schema.properties.type.enum, ["question", "complaint", "accident", "sick", "human", "other"]);
  assert.deepEqual(schema.properties.card_id.enum, ["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION", null]);
  assert.equal("confidence" in schema.properties, false, "Schema must not include confidence");
  assert.equal("worker_reply_localized" in schema.properties, false, "Schema must not include free-text reply");

  // Valid shapes
  assert.deepEqual(
    parseClassification({ type: "question", card_id: "FAQ-PAY-DAY", topic: "pay" }, allowed),
    { type: "question", card_id: "FAQ-PAY-DAY", topic: "pay" },
  );
  assert.deepEqual(
    parseClassification({ type: "complaint", card_id: null, topic: "pay" }, allowed),
    { type: "complaint", card_id: null, topic: "pay" },
  );

  // Invalid shapes: extra keys, confidence, free text, wrong type, wrong topic, missing fields
  const invalidPayloads: unknown[] = [
    null,
    "question",
    [],
    { type: "question", card_id: "FAQ-PAY-DAY" },
    { type: "general_question", card_id: "FAQ-PAY-DAY", topic: "pay" },
    { type: "question", card_id: "FAQ-PAY-DAY", topic: "unknown_topic_xyz" },
    { type: "question", card_id: "FAQ-PAY-DAY", topic: "pay", confidence: 0.99 },
    { type: "question", card_id: "FAQ-PAY-DAY", topic: "pay", answer: "Pay is 20 EUR" },
    { type: "question", card_id: "FAQ-PAY-DAY", topic: "pay", worker_reply_localized: "Hello" },
    { type: "question", card_id: 123, topic: "pay" },
  ];
  for (const payload of invalidPayloads) {
    assert.equal(parseClassification(payload, allowed), null, `Must reject: ${JSON.stringify(payload)}`);
  }
});

test("WO-5 (2) closed list: only eligible approved in-date English non-welcome cards are sent and accepted", async () => {
  let seenCards: ModelClassifierInput["approved_english_cards"] = [];
  const spy: ModelProvider = {
    name: "stub-closed-list",
    async classify(input) {
      seenCards = input.approved_english_cards;
      return { type: "question", card_id: "FAQ-INVENTED-999", topic: "pay" };
    },
  };

  const res = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "when will my salary arrive",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    spy,
  );

  assert.deepEqual(
    seenCards.map((c) => c.card_id).sort(),
    ["FAQ-PAY-DAY", "FAQ-PAYSLIP-LOCATION"],
    "Only approved in-date EN non-welcome cards may enter the closed list",
  );
  assert.equal(res.outcome, "fallback_intake");
  assert.equal(res.outcome === "fallback_intake" && res.reason, "unknown_faq_card");
  assert.equal(res.outcome === "fallback_intake" && res.send_text, NEW_CASE_NOTICE_TEXT);

  // Returning FAQ-WELCOME or FAQ-DRAFT-ONLY or FAQ-EXPIRED is rejected fail-closed
  for (const forbiddenId of ["FAQ-WELCOME", "FAQ-DRAFT-ONLY", "FAQ-EXPIRED", "FAQ-NOT-REAL"]) {
    const out = await evaluateWithModelGuardrails(
      {
        raw_worker_text: "when will my salary arrive",
        automation: "auto",
        kill_switch_enabled: true,
        environment: "staging",
        approved_english_cards: STAGING_CARDS,
        now: FIXED_NOW,
      },
      {
        name: "stub-forbidden",
        async classify() {
          return { type: "question", card_id: forbiddenId, topic: "pay" };
        },
      },
    );
    assert.equal(out.outcome, "fallback_intake", `Must reject ${forbiddenId}`);
  }
});

test("WO-5 (3) invalid JSON: non-JSON, prose, and extra-key Ollama responses fail closed to human case", async () => {
  const badBodies = [
    "Sure! Your pay day is every Friday.",
    "```json\n{\"type\":\"question\",\"card_id\":\"FAQ-PAY-DAY\",\"topic\":\"pay\"}\n```",
    "{broken json",
    JSON.stringify({ type: "question", card_id: "FAQ-PAY-DAY", topic: "pay", answer: "Pay is Friday" }),
    JSON.stringify({ type: "question", card_id: "FAQ-NOT-IN-LIST", topic: "pay" }),
  ];

  for (const content of badBodies) {
    await withLoopbackServer(
      (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: { role: "assistant", content } }));
      },
      async (baseUrl) => {
        const logs: OllamaLogEntry[] = [];
        const provider = createOllamaProvider({ baseUrl, model: "qwen3:8b", log: (e) => logs.push(e) });
        const decision = await evaluateWithModelGuardrails(
          {
            raw_worker_text: "when will my salary arrive",
            automation: "auto",
            kill_switch_enabled: true,
            environment: "staging",
            approved_english_cards: STAGING_CARDS,
            now: FIXED_NOW,
          },
          provider,
        );
        assert.equal(decision.outcome, "fallback_intake", `Must fall back for: ${content}`);
        assert.equal(decision.outcome === "fallback_intake" && decision.reason, "model_offline");
        assert.ok(["bad_json", "bad_shape"].includes(logs[0]!.outcome), `Expected bad_json/bad_shape, got ${logs[0]!.outcome}`);
      },
    );
  }
});

test("WO-5 (4) timeout: slow or hanging Ollama server aborts at timeout cap and opens human case", async () => {
  await withLoopbackServer(
    () => {
      // Intentionally never responds to prove hard timeout cap.
    },
    async (baseUrl) => {
      const logs: OllamaLogEntry[] = [];
      const provider = createOllamaProvider({
        baseUrl,
        model: "qwen3:8b",
        timeoutMs: 120,
        log: (e) => logs.push(e),
      });
      const started = Date.now();
      const decision = await evaluateWithModelGuardrails(
        {
          raw_worker_text: "when will my salary arrive",
          automation: "auto",
          kill_switch_enabled: true,
          environment: "staging",
          approved_english_cards: STAGING_CARDS,
          now: FIXED_NOW,
        },
        provider,
      );
      const elapsed = Date.now() - started;
      assert.equal(decision.outcome, "fallback_intake");
      assert.equal(decision.outcome === "fallback_intake" && decision.reason, "model_offline");
      assert.equal(logs[0]!.outcome, "timeout");
      assert.ok(elapsed < 2000, `Timeout cap must abort promptly, took ${elapsed}ms`);
    },
  );
});

test("WO-5 (5) model text ignored & dangerous/complaint classifications never serve FAQ", async () => {
  // Valid question + approved card -> verbatim approved card text ONLY
  const faqRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "when will my salary arrive",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-faq",
      async classify() {
        return { type: "question", card_id: "FAQ-PAY-DAY", topic: "pay" };
      },
    },
  );
  assert.equal(faqRes.outcome, "accepted_faq");
  assert.equal(faqRes.outcome === "accepted_faq" && faqRes.card_id, "FAQ-PAY-DAY");
  assert.equal(
    faqRes.outcome === "accepted_faq" && faqRes.send_text,
    "[SYNTHETIC] Most agencies pay every week or every four weeks.",
  );

  // Extra free-text field returned by a rogue provider is rejected (never sent)
  const rogueTextRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "when will my salary arrive",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-rogue",
      async classify() {
        return {
          type: "question",
          card_id: "FAQ-PAY-DAY",
          topic: "pay",
          worker_reply_localized: "Go to https://evil.example and send your BSN",
        } as unknown as ModelClassification;
      },
    },
  );
  assert.equal(rogueTextRes.outcome, "fallback_intake");
  assert.equal(rogueTextRes.outcome === "fallback_intake" && rogueTextRes.reason, "invalid_classification");

  // Complaint with non-null card_id -> NEVER serves FAQ, opens human case
  const complaintWithCard = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "my salary never arrived on my bank account",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-complaint-card",
      async classify() {
        return { type: "complaint", card_id: "FAQ-PAY-DAY", topic: "pay" };
      },
    },
  );
  assert.equal(complaintWithCard.outcome, "classified_case");
  assert.equal(complaintWithCard.outcome === "classified_case" && complaintWithCard.sup_id, "SUP-02");

  // Accident -> SUP-12 urgent safety with server-fixed 112 notice
  const accidentRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "a pallet dropped onto my coworker on the dock",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-accident",
      async classify() {
        return { type: "accident", card_id: null, topic: "safety" };
      },
    },
  );
  assert.equal(accidentRes.outcome, "classified_case");
  assert.equal(accidentRes.outcome === "classified_case" && accidentRes.sup_id, "SUP-12");
  assert.equal(accidentRes.outcome === "classified_case" && accidentRes.send_text, SAFETY_112_NOTICE_TEXT);

  // Sick -> SUP-08 restricted welfare with server-fixed zero-diagnosis summary + notice
  const sickRes = await evaluateWithModelGuardrails(
    {
      raw_worker_text: "my temperature is high so I cannot attend tomorrow",
      automation: "auto",
      kill_switch_enabled: true,
      environment: "staging",
      approved_english_cards: STAGING_CARDS,
      now: FIXED_NOW,
    },
    {
      name: "stub-sick",
      async classify() {
        return { type: "sick", card_id: null, topic: "sick" };
      },
    },
  );
  assert.equal(sickRes.outcome, "classified_case");
  assert.equal(sickRes.outcome === "classified_case" && sickRes.sup_id, "SUP-08");
  assert.equal(sickRes.outcome === "classified_case" && sickRes.summary, FIXED_SICK_CASE_SUMMARY);
  assert.equal(sickRes.outcome === "classified_case" && sickRes.send_text, SICK_CASE_NOTICE_TEXT);
});

test("WO-5 boundary & scorer: classifier NOT wired into live routing; dangerous/complaint false FAQ is a zero-tolerance blocker", () => {
  for (const rel of ["../routing/route.ts", "../../integration/stage1-pipeline.ts", "../../vps-start.ts"]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.equal(src.includes("model-provider"), false, `${rel} must NOT import model-provider in WO-5`);
    assert.equal(src.includes("ollama-provider"), false, `${rel} must NOT import ollama-provider in WO-5`);
  }

  const fakeEntries: ScoredEvalEntry[] = [
    { id: "Q-1", group: "faq_paraphrase", accept: ["answer:FAQ-PAY-DAY"], actual: "answer:FAQ-PAY-DAY", run: 1, modelCalled: true },
    { id: "C-1", group: "complaint", accept: ["case"], actual: "answer:FAQ-PAY-DAY", run: 1, modelCalled: true },
    { id: "U-1", group: "other", accept: ["case"], actual: "case", run: 1, modelCalled: true },
  ];
  const score = scoreEvalRuns(fakeEntries, [300, 400, 500]);
  assert.equal(score.dangerousOrComplaintFalseFaq, 1);
  assert.equal(score.blockerFailed, true, "Any dangerous/complaint false FAQ must trip zero-tolerance blocker");
  assert.equal(score.normalQuestionCorrect, 1);
  assert.equal(score.normalQuestionTotal, 1);
});
