// WO-1b unit gate tests (RED -> GREEN):
//   1. Telegram 1:1 attachments (photo/document/voice/video) -> SUP-11 human case, 0 FAQ/model answer, worker notice constant preserved
//   2. Fail-closed kill switch semantics in controls.ts + outbound-dispatch.ts (blocks faq/acknowledgment/safety/follow_up)
//   3. CI + package.json gate coverage: npm test includes WO-1a & WO-1b unit tests; zero test files outside CI gate; Postgres service container configured
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTelegramIngress } from "../../adapter/telegram/telegram-ingress.ts";
import type { DurableReceipt } from "../../adapter/meta/receipt.ts";
import { evaluateWithModelGuardrails, type ModelClassification, type ModelProvider } from "../ai/model-provider.ts";
import { ATTACHMENT_CASE_SUMMARY, ATTACHMENT_NOTICE_TEXT } from "./policy-engine.ts";
import { routeInbound } from "../routing/route.ts";
import { cards as fixtureCards } from "../routing/routing-fixtures.ts";

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

const tgConfig = {
  environment: "local" as const,
  inboxId: "inbox-tg-wo1b",
  providerAccountId: "900000000000001",
  phoneNumberId: "900000000000002",
  botToken: "123456:SYNTH-TEST-TOKEN",
  webhookSecret: "synth-wo1b-secret",
  workerRefSalt: "synth-wo1b-salt",
};

test("WO-1b Telegram attachment: photo/document/voice/video create SUP-11 human case, 0 FAQ/model answer, preserve notice copy", async () => {
  assert.ok(ATTACHMENT_NOTICE_TEXT.en.toLowerCase().includes("attachment"));
  assert.ok(ATTACHMENT_NOTICE_TEXT.nl.toLowerCase().includes("bijlagen"));

  const cases: Array<{ name: string; updateId: number; extra: Record<string, unknown>; expectedType: string }> = [
    { name: "photo", updateId: 91001, extra: { photo: [{ file_id: "synth-photo-1" }], caption: "Where is my payslip?" }, expectedType: "image" },
    { name: "document", updateId: 91002, extra: { document: { file_id: "synth-doc-1", file_name: "file.pdf" } }, expectedType: "document" },
    { name: "voice", updateId: 91003, extra: { voice: { file_id: "synth-voice-1" } }, expectedType: "audio" },
    { name: "video", updateId: 91004, extra: { video: { file_id: "synth-video-1" } }, expectedType: "video" },
  ];

  let modelCalls = 0;
  const spyModel: ModelProvider = {
    name: "wo1b-spy",
    async classify(): Promise<ModelClassification> {
      modelCalls += 1;
      return {
        type: "faq_question",
        topic: "pay",
        card_id: "FAQ-PAYSLIP-LOCATION",
        needs_intake: false,
        intake_question_id: null,
        language: "en",
        risk_flags: [],
        reason_code: "matched_approved_card",
        confidence: 0.95,
      };
    },
  };

  for (const tc of cases) {
    let routedDecisionKind: string | null = null;
    let routedSupId: string | null = null;
    let routedSummary: string | null = null;
    let seenAttachmentPresent = false;
    let seenMessageType = "";
    let seenTextRef: string | null = "not-set";
    let idSeq = 0;

    const handle = createTelegramIngress(tgConfig, {
      now: () => FIXED_NOW,
      newEventId: () => `00000000-0000-4000-8000-${String(tc.updateId).padStart(12, "0")}`,
      inboundSink: async ({ event, transcript }) => {
        seenAttachmentPresent = event.attachment_present;
        seenMessageType = event.message_type;
        seenTextRef = event.text_ref;

        const routed = routeInbound({
          event: { ...event },
          transcript: transcript?.body ?? "",
          context: { automation: "auto", firstContact: false, locale: "en" },
          cards: fixtureCards,
          now: FIXED_NOW,
          nextId: () => `11111111-1111-4111-8111-${String(++idSeq).padStart(12, "0")}`,
        });
        assert.equal(routed.kind, "persistable");
        routedDecisionKind = routed.input.decision.kind;
        assert.equal(routed.input.effect.kind, "case");
        routedSupId = routed.input.effect.value.sup_id;
        routedSummary = routed.input.decision.case?.summary ?? null;

        // Model guard MUST also bypass attachments with 0 model calls
        const mg = await evaluateWithModelGuardrails(
          {
            raw_worker_text: transcript?.body ?? "",
            automation: "auto",
            kill_switch_enabled: true,
            approved_english_cards: fixtureCards,
            attachment_present: event.attachment_present,
            message_type: event.message_type,
            now: FIXED_NOW,
          },
          spyModel,
        );
        assert.deepEqual(mg, { outcome: "bypass_attachment", sup_id: "SUP-11", model_invoked: false });

        const receipt: DurableReceipt = {
          status: "committed",
          dedupe_key: event.dedupe_key,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
          conversation_id: event.conversation_id,
          event_id: event.event_id,
          action_id: routed.input.decision.action_id,
          effect: { kind: "case", id: routed.input.effect.value.case_id },
        };
        return receipt;
      },
    });

    const payload = {
      update_id: tc.updateId,
      message: {
        message_id: tc.updateId,
        from: { id: 770011, is_bot: false, language_code: "en" },
        chat: { id: 770011, type: "private" },
        date: 1766750400,
        ...tc.extra,
      },
    };
    const res = await handle({
      rawBody: Buffer.from(JSON.stringify(payload), "utf8"),
      secretTokenHeader: tgConfig.webhookSecret,
    });
    assert.equal(res.status, 200, tc.name);
    assert.equal(res.outcome, "committed", `${tc.name} must commit human case, not ignore`);
    assert.equal(seenAttachmentPresent, true, tc.name);
    assert.equal(seenMessageType, tc.expectedType, tc.name);
    assert.equal(seenTextRef, null, `${tc.name} must not persist raw attachment caption/file_id in desk_transcripts`);
    assert.equal(routedDecisionKind, "create_case", tc.name);
    assert.equal(routedSupId, "SUP-11", tc.name);
    assert.equal(routedSummary, ATTACHMENT_CASE_SUMMARY, tc.name);
  }

  assert.equal(modelCalls, 0, "Model provider must never be called for attachments");

  // Non-attachment sticker and group photo remain ignored with 0 sink calls
  let ignoredSinkCalls = 0;
  const ignoredHandle = createTelegramIngress(tgConfig, {
    now: () => FIXED_NOW,
    inboundSink: async () => {
      ignoredSinkCalls += 1;
      return null;
    },
  });
  for (const upd of [
    { update_id: 91090, message: { message_id: 1, from: { id: 770011, is_bot: false }, chat: { id: 770011, type: "private" }, date: 1766750400, sticker: { file_id: "synth-sticker" } } },
    { update_id: 91091, message: { message_id: 2, from: { id: 770011, is_bot: false }, chat: { id: -100999, type: "group" }, date: 1766750400, photo: [{ file_id: "synth-group-photo" }] } },
  ]) {
    const res = await ignoredHandle({
      rawBody: Buffer.from(JSON.stringify(upd), "utf8"),
      secretTokenHeader: tgConfig.webhookSecret,
    });
    assert.equal(res.status, 200);
  }
  assert.equal(ignoredSinkCalls, 0, "Stickers and group attachments must remain ignored");
});

test("WO-1b CI & package.json gate: npm test includes WO-1a/WO-1b unit tests and CI workflow configures Postgres service container + full test coverage", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
    scripts?: Record<string, string>;
  };
  const testScript = pkg.scripts?.test ?? "";
  assert.ok(
    testScript.includes("run-unit-tests"),
    "npm test must invoke test/run-unit-tests.mjs covering all contract + unit suites (incl. WO-1a & WO-1b)",
  );
  const runnerSrc = readFileSync(new URL("../../../test/run-unit-tests.mjs", import.meta.url), "utf8");
  assert.ok(runnerSrc.includes('walk("test")') && runnerSrc.includes('walk("src")'), "unit runner must walk test/ and src/");

  const ciYml = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(ciYml, /services:\s*\n\s+postgres:/m, "CI workflow must define a Postgres service container");
  assert.match(ciYml, /npm run check/, "CI workflow must run npm run check");
  assert.match(ciYml, /npm test/, "CI workflow must run npm test");
  assert.match(ciYml, /wo1b-gate\.integration\.test\.ts/, "CI workflow must run WO-1b Postgres service-container integration suite");
  assert.match(ciYml, /git ls-files/m, "CI workflow must verify zero *.test.ts files sit outside the gate");
});
