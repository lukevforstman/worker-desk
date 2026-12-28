// Unit tests for Telegram inline buttons, callback signing/scoping, expiry, single-use idempotency,
// staff takeover / kill switch blocking, safety/FAQ/intake/human routing, free text coexistence,
// and strict zero-PII/token/IP redaction.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { APPROVED_CLARIFYING_CARDS } from "../../core/intake/intake-cards.ts";
import { NEW_CASE_NOTICE_TEXT, SAFETY_112_NOTICE_TEXT, SICK_CASE_NOTICE_TEXT } from "../../core/policy/policy-engine.ts";
import type { DurableReceipt } from "../meta/receipt.ts";
import {
  TELEGRAM_CALLBACK_MAX_BYTES,
  TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
  TELEGRAM_MAX_BUTTONS_PER_ROW,
  buildAfterFaqKeyboard,
  buildClarifyingKeyboard,
  buildMainMenuKeyboard,
  buildTelegramInlineKeyboardForOutbound,
  deriveTelegramCallbackSecret,
  formatSelectedButtonMessageText,
  resolveClarifyingCardIdFromPrompt,
  resolveTelegramButtonAction,
  signTelegramCallbackData,
  verifyTelegramCallbackData,
  type ClarifyingKeyboardCardId,
} from "./telegram-buttons.ts";
import {
  TELEGRAM_DISCLOSURE_TEXT,
  createTelegramIngress,
  deriveTelegramConversationId,
  deriveTelegramWorkerRef,
  type TelegramInboundSinkInput,
} from "./telegram-ingress.ts";
import {
  createTelegramCallbackResponder,
  createTelegramOptOutConfirmationSender,
  createTelegramOutboundSender,
} from "./telegram-outbound.ts";

const TEST_BOT_TOKEN = "TEST-BOT-TOKEN-UNIT-123";
const TEST_WEBHOOK_SECRET = "test-webhook-secret-unit-v1";
const TEST_WORKER_SALT = "test-worker-salt-unit-v1";
const RAW_CHAT_ID = 5500112233;
const RAW_USER_ID = 6600445566;
const OTHER_USER_ID = 9900778899;

const BASE_CONFIG = {
  environment: "local" as const,
  inboxId: "synthetic-inbox-one",
  providerAccountId: "100000000000001",
  phoneNumberId: "200000000000002",
  botToken: TEST_BOT_TOKEN,
  webhookSecret: TEST_WEBHOOK_SECRET,
  workerRefSalt: TEST_WORKER_SALT,
};

function makeScope(userId = RAW_USER_ID, env: "local" | "staging" = "local", inboxId = BASE_CONFIG.inboxId) {
  const workerRef = deriveTelegramWorkerRef(String(userId), TEST_WORKER_SALT);
  const conversationId = deriveTelegramConversationId(env, inboxId, workerRef);
  return { environment: env, inboxId, workerRef, conversationId };
}

function makeCallbackUpdate(input: {
  updateId: number;
  callbackQueryId: string;
  data: unknown;
  chatId?: number;
  userId?: number;
  messageId?: number;
  chatType?: string;
  isBot?: boolean;
}) {
  return {
    update_id: input.updateId,
    callback_query: {
      id: input.callbackQueryId,
      from: {
        id: input.userId ?? RAW_USER_ID,
        is_bot: input.isBot ?? false,
        first_name: "SynthWorker",
        language_code: "en",
      },
      message: {
        message_id: input.messageId ?? 701,
        date: 1765540800,
        chat: { id: input.chatId ?? RAW_CHAT_ID, type: input.chatType ?? "private" },
        text: "Bot prompt",
      },
      data: input.data,
    },
  };
}

function makeTextUpdate(updateId: number, messageId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      from: { id: RAW_USER_ID, is_bot: false, first_name: "SynthWorker", language_code: "en" },
      chat: { id: RAW_CHAT_ID, type: "private" },
      date: 1765540800,
      text,
    },
  };
}

test("Telegram inline button layouts: Main Menu, all 5 clarifying cards, and After-FAQ enforce <=3/row and <=64-byte signed callback_data", () => {
  const signingSecret = deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT);
  const scope = makeScope();
  const issuedAt = new Date("2026-12-28T06:00:00.000Z");
  const ctx = { signingSecret, scope, issuedAt };

  // 1. Main Menu: Pay/Sick/Housing + Transport/Contract/Human, max 3/row
  const menu = buildMainMenuKeyboard(ctx);
  assert.equal(menu.inline_keyboard.length, 2);
  assert.deepEqual(
    menu.inline_keyboard.map((row) => row.map((b) => b.text)),
    [
      ["Pay", "Sick", "Housing"],
      ["Transport", "Contract", "Human"],
    ],
  );
  for (const row of menu.inline_keyboard) {
    assert.ok(row.length >= 1 && row.length <= TELEGRAM_MAX_BUTTONS_PER_ROW);
    for (const btn of row) {
      assert.ok(Buffer.byteLength(btn.callback_data, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES);
    }
  }

  // 2. All 5 Clarifying Cards: 2-4 topic choices + Other + Human, max 3/row
  const cardIds: ClarifyingKeyboardCardId[] = [
    "INTAKE-CLARIFY-GENERAL-V1",
    "INTAKE-CLARIFY-PAY-V1",
    "INTAKE-CLARIFY-HOUSING-V1",
    "INTAKE-CLARIFY-TRANSPORT-V1",
    "INTAKE-CLARIFY-SCHEDULE-V1",
  ];
  for (const cardId of cardIds) {
    const card = APPROVED_CLARIFYING_CARDS.find((c) => c.card_id === cardId);
    assert.ok(card, `Clarifying card ${cardId} must exist`);
    assert.equal(resolveClarifyingCardIdFromPrompt(card.questions[0]!.prompt), cardId);

    const kb = buildClarifyingKeyboard(cardId, ctx);
    const flatLabels = kb.inline_keyboard.flat().map((b) => b.text);
    assert.ok(flatLabels.includes("Other"), `${cardId} must include Other`);
    assert.ok(flatLabels.includes("Human"), `${cardId} must include Human`);
    const topicChoices = flatLabels.filter((l) => l !== "Other" && l !== "Human");
    assert.ok(topicChoices.length >= 2 && topicChoices.length <= 4, `${cardId} must have 2-4 topic choices`);

    for (const row of kb.inline_keyboard) {
      assert.ok(row.length >= 1 && row.length <= TELEGRAM_MAX_BUTTONS_PER_ROW);
      for (const btn of row) {
        assert.ok(Buffer.byteLength(btn.callback_data, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES);
        const v = verifyTelegramCallbackData({ raw: btn.callback_data, signingSecret, scope, now: issuedAt });
        assert.equal(v.ok, true);
      }
    }
  }

  // 3. After-FAQ: Solved / Still need human
  const afterFaq = buildAfterFaqKeyboard(ctx);
  assert.deepEqual(
    afterFaq.inline_keyboard.map((row) => row.map((b) => b.text)),
    [["Solved", "Still need human"]],
  );

  // 4. Outbound keyboard attachment gate: ONLY disclosure, approved clarifying prompts, and FAQ; NEVER staff/safety/sick/hold/optout
  assert.ok(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "acknowledgment",
      idempotencyKey: `tg:disclosure:local:${scope.inboxId}:${scope.workerRef}`,
      text: TELEGRAM_DISCLOSURE_TEXT.en,
      issuedAt,
    }),
  );
  assert.ok(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "faq",
      idempotencyKey: "k:faq",
      text: "Most agencies pay every week.",
      issuedAt,
    }),
  );
  assert.ok(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "follow_up",
      idempotencyKey: "k:clarify",
      text: APPROVED_CLARIFYING_CARDS[1]!.questions[0]!.prompt,
      issuedAt,
    }),
  );
  assert.equal(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "human",
      idempotencyKey: "staff_reply:1",
      text: "Hi, I checked your hours.",
      issuedAt,
    }),
    undefined,
  );
  assert.equal(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "safety",
      idempotencyKey: "k:safety",
      text: SAFETY_112_NOTICE_TEXT,
      issuedAt,
    }),
    undefined,
  );
  assert.equal(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "acknowledgment",
      idempotencyKey: "k:sick",
      text: SICK_CASE_NOTICE_TEXT,
      issuedAt,
    }),
    undefined,
  );
  assert.equal(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "acknowledgment",
      idempotencyKey: "k:hold",
      text: NEW_CASE_NOTICE_TEXT,
      issuedAt,
    }),
    undefined,
  );
  assert.equal(
    buildTelegramInlineKeyboardForOutbound({
      signingSecret,
      scope,
      kind: "acknowledgment",
      idempotencyKey: `tg:optout:local:${scope.inboxId}:${scope.workerRef}`,
      text: "You will no longer receive messages.",
      issuedAt,
    }),
    undefined,
  );
});

test("Telegram callback signing: tamper, wrong worker, wrong inbox, wrong env, malformed, and TTL expiry fail closed", () => {
  const signingSecret = deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT);
  const scope = makeScope(RAW_USER_ID, "local", BASE_CONFIG.inboxId);
  const issuedAt = new Date("2026-12-28T06:00:00.000Z");

  const valid = signTelegramCallbackData({
    signingSecret,
    scope,
    action: "m_pay",
    issuedAt,
  });
  assert.ok(Buffer.byteLength(valid, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES);

  // Valid within TTL
  const okRes = verifyTelegramCallbackData({
    raw: valid,
    signingSecret,
    scope,
    now: new Date(issuedAt.getTime() + 60_000),
    ttlSeconds: 900,
  });
  assert.equal(okRes.ok, true);
  if (okRes.ok) assert.equal(okRes.action, "m_pay");

  // Tampered signature -> invalid_signature
  const lastChar = valid.endsWith("a") ? "b" : "a";
  const tampered = `${valid.slice(0, -1)}${lastChar}`;
  assert.deepEqual(
    verifyTelegramCallbackData({ raw: tampered, signingSecret, scope, now: issuedAt }),
    { ok: false, reason: "invalid_signature" },
  );

  // Wrong worker -> invalid_signature (even if expired, signature fails FIRST!)
  const otherWorkerScope = makeScope(OTHER_USER_ID, "local", BASE_CONFIG.inboxId);
  assert.deepEqual(
    verifyTelegramCallbackData({
      raw: valid,
      signingSecret,
      scope: otherWorkerScope,
      now: new Date(issuedAt.getTime() + 3_600_000),
      ttlSeconds: 900,
    }),
    { ok: false, reason: "invalid_signature" },
  );

  // Wrong environment -> invalid_signature
  assert.deepEqual(
    verifyTelegramCallbackData({
      raw: valid,
      signingSecret,
      scope: makeScope(RAW_USER_ID, "staging", BASE_CONFIG.inboxId),
      now: issuedAt,
    }),
    { ok: false, reason: "invalid_signature" },
  );

  // Wrong inbox -> invalid_signature
  assert.deepEqual(
    verifyTelegramCallbackData({
      raw: valid,
      signingSecret,
      scope: makeScope(RAW_USER_ID, "local", "other-inbox"),
      now: issuedAt,
    }),
    { ok: false, reason: "invalid_signature" },
  );

  // Malformed payloads -> malformed
  for (const bad of [null, 123, "", "btn", "wd1:unknown_action:123:0123456789abcdef0123", "x".repeat(65)]) {
    assert.deepEqual(
      verifyTelegramCallbackData({ raw: bad, signingSecret, scope, now: issuedAt }),
      { ok: false, reason: "malformed" },
    );
  }

  // Legitimately signed but past TTL -> expired
  assert.deepEqual(
    verifyTelegramCallbackData({
      raw: valid,
      signingSecret,
      scope,
      now: new Date(issuedAt.getTime() + 901_000),
      ttlSeconds: 900,
    }),
    { ok: false, reason: "expired" },
  );
});

test("Telegram webhook callback_query: security, stale, single-use duplicate, staff takeover, kill switch OFF, Solved, canonical routing, and free text", async () => {
  let currentNow = new Date("2026-12-28T06:00:00.000Z");
  const signingSecret = deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT);
  const scope = makeScope();

  const sinkInputs: TelegramInboundSinkInput[] = [];
  const acks: Array<{ callbackQueryId: string; text?: string }> = [];
  const clears: Array<{ rawChatId: string; messageId: number }> = [];
  const recordedCallbacks: Array<{ effectKind: string; dedupeKey: string; updateId: number }> = [];
  const consumedDedupeKeys = new Set<string>();
  const controlState = { globalAutomationEnabled: true, conversationAutomationState: "auto" as "auto" | "human" };
  let optedOutAt: string | null = null;

  const ingress = createTelegramIngress(BASE_CONFIG, {
    now: () => currentNow,
    callbackTtlSeconds: 900,
    getRouteState: async () => ({
      disclosedAt: "2026-12-28T05:59:00.000Z",
      disclosureDeliveredAt: "2026-12-28T05:59:01.000Z",
      disclosureLocale: "en",
      disclosureNoticeKey: `tg:disclosure:local:${scope.inboxId}:${scope.workerRef}`,
      disclosureState: "delivered",
      optedOutAt,
    }),
    hasCallbackDedupeReceipt: async ({ dedupeKey }) => consumedDedupeKeys.has(dedupeKey),
    recordCallbackReceipt: async (input) => {
      consumedDedupeKeys.add(input.dedupeKey);
      recordedCallbacks.push({
        effectKind: input.effectKind,
        dedupeKey: input.dedupeKey,
        updateId: input.updateId,
      });
    },
    getAutomationControlState: async () => ({ ...controlState }),
    answerCallbackQuery: async (input) => {
      acks.push(input);
      return true;
    },
    clearInlineKeyboard: async (input) => {
      clears.push(input);
      return true;
    },
    inboundSink: async (input): Promise<DurableReceipt> => {
      sinkInputs.push(input);
      consumedDedupeKeys.add(input.event.dedupe_key);
      return {
        status: "committed",
        dedupe_key: input.event.dedupe_key,
        environment: input.event.environment,
        inbox_id: input.event.inbox_id,
        worker_ref: input.event.worker_ref,
        conversation_id: input.event.conversation_id,
        event_id: input.event.event_id,
        action_id: randomUUID(),
        effect: { kind: "case", id: randomUUID() },
      };
    },
  });

  const post = (payload: unknown) =>
    ingress({
      rawBody: Buffer.from(JSON.stringify(payload), "utf8"),
      secretTokenHeader: TEST_WEBHOOK_SECRET,
    });

  // 1. Forged / tampered callback -> ignored_callback_invalid, 0 sink calls, 0 ack/clear
  const forged = await post(
    makeCallbackUpdate({
      updateId: 1001,
      callbackQueryId: "cb-forged",
      data: "wd1:m_pay:top8g0:00000000000000000000",
      messageId: 700,
    }),
  );
  assert.equal(forged.status, 200);
  assert.equal(forged.outcome, "ignored_callback_invalid");
  assert.equal(sinkInputs.length, 0);
  assert.equal(acks.length, 0);
  assert.equal(clears.length, 0);

  // 2. Wrong worker replaying someone else's valid token -> ignored_callback_invalid, 0 side effects
  const tokenForWorkerA = signTelegramCallbackData({
    signingSecret,
    scope,
    action: "m_pay",
    issuedAt: currentNow,
  });
  const wrongWorker = await post(
    makeCallbackUpdate({
      updateId: 1002,
      callbackQueryId: "cb-wrong-worker",
      userId: OTHER_USER_ID,
      data: tokenForWorkerA,
      messageId: 700,
    }),
  );
  assert.equal(wrongWorker.outcome, "ignored_callback_invalid");
  assert.equal(sinkInputs.length, 0);

  // 3. Non-private chat and bot sender callbacks -> ignored with 0 side effects
  assert.equal(
    (
      await post(
        makeCallbackUpdate({
          updateId: 1003,
          callbackQueryId: "cb-group",
          chatType: "group",
          data: tokenForWorkerA,
          messageId: 700,
        }),
      )
    ).outcome,
    "ignored_non_private_chat",
  );
  assert.equal(
    (
      await post(
        makeCallbackUpdate({
          updateId: 1004,
          callbackQueryId: "cb-bot",
          isBot: true,
          data: tokenForWorkerA,
          messageId: 700,
        }),
      )
    ).outcome,
    "ignored_bot",
  );
  assert.equal(sinkInputs.length, 0);

  // 4. Stale / expired (valid signature, older than TTL) -> ack + remove buttons, 0 sink calls
  const oldToken = signTelegramCallbackData({
    signingSecret,
    scope,
    action: "m_pay",
    issuedAt: new Date(currentNow.getTime() - 960_000),
  });
  const expiredRes = await post(
    makeCallbackUpdate({
      updateId: 1005,
      callbackQueryId: "cb-stale",
      data: oldToken,
      messageId: 701,
    }),
  );
  assert.equal(expiredRes.outcome, "ignored_callback_expired");
  assert.equal(sinkInputs.length, 0);
  assert.equal(acks.length, 1);
  assert.equal(clears.length, 1);
  assert.equal(clears[0]!.messageId, 701);

  // 5. Valid Main Menu Sick button -> routes canonical "I am sick", ack + clear buttons
  const sickToken = signTelegramCallbackData({
    signingSecret,
    scope,
    action: "m_sick",
    issuedAt: currentNow,
  });
  const sickRes = await post(
    makeCallbackUpdate({
      updateId: 1006,
      callbackQueryId: "cb-sick",
      data: sickToken,
      messageId: 702,
    }),
  );
  assert.equal(sickRes.outcome, "committed");
  assert.equal(sinkInputs.length, 1);
  assert.equal(sinkInputs[0]!.transcript?.body, "I am sick");
  assert.equal(acks.length, 2);
  assert.equal(clears.length, 2);
  assert.equal(clears[1]!.messageId, 702);

  // 6. Duplicate tap on SAME message #702 (even with DIFFERENT update_id and DIFFERENT button!) -> replay, 0 second sink call
  const payTokenSameMsg = signTelegramCallbackData({
    signingSecret,
    scope,
    action: "m_pay",
    issuedAt: currentNow,
  });
  const dupSameMsg = await post(
    makeCallbackUpdate({
      updateId: 1007,
      callbackQueryId: "cb-dup-same-msg",
      data: payTokenSameMsg,
      messageId: 702,
    }),
  );
  assert.equal(dupSameMsg.outcome, "replay");
  assert.equal(sinkInputs.length, 1, "Second tap on same message must NOT invoke inboundSink");
  assert.equal(acks.length, 3);
  assert.equal(clears.length, 3);

  // 7. After-FAQ Solved button -> callback_solved, 0 sink calls, durable callback_solved receipt, ack + clear
  const solvedToken = signTelegramCallbackData({
    signingSecret,
    scope,
    action: "faq_solved",
    issuedAt: currentNow,
  });
  const solvedRes = await post(
    makeCallbackUpdate({
      updateId: 1008,
      callbackQueryId: "cb-solved",
      data: solvedToken,
      messageId: 703,
    }),
  );
  assert.equal(solvedRes.outcome, "callback_solved");
  assert.equal(sinkInputs.length, 1, "Solved must create 0 cases and call 0 pipeline sinks");
  assert.equal(recordedCallbacks.at(-1)?.effectKind, "callback_solved");

  // Second tap on same FAQ message #703 ("Still need human") -> blocked as single-use replay!
  const stillHumanToken = signTelegramCallbackData({
    signingSecret,
    scope,
    action: "faq_human",
    issuedAt: currentNow,
  });
  const secondOnFaq = await post(
    makeCallbackUpdate({
      updateId: 1009,
      callbackQueryId: "cb-second-faq",
      data: stillHumanToken,
      messageId: 703,
    }),
  );
  assert.equal(secondOnFaq.outcome, "replay");
  assert.equal(sinkInputs.length, 1);

  // 8. Staff takeover (automation_state = "human") stops bot buttons + removes keyboard, 0 sink calls
  controlState.conversationAutomationState = "human";
  const duringTakeover = await post(
    makeCallbackUpdate({
      updateId: 1010,
      callbackQueryId: "cb-takeover",
      data: signTelegramCallbackData({ signingSecret, scope, action: "c_pay_day", issuedAt: currentNow }),
      messageId: 704,
    }),
  );
  assert.equal(duringTakeover.outcome, "ignored_callback_takeover");
  assert.equal(sinkInputs.length, 1);
  assert.equal(recordedCallbacks.at(-1)?.effectKind, "callback_stopped");
  assert.equal(clears.at(-1)?.messageId, 704);

  // 9. Global kill switch OFF stops bot buttons + removes keyboard, 0 sink calls
  controlState.conversationAutomationState = "auto";
  controlState.globalAutomationEnabled = false;
  const duringKillSwitch = await post(
    makeCallbackUpdate({
      updateId: 1011,
      callbackQueryId: "cb-kill",
      data: signTelegramCallbackData({ signingSecret, scope, action: "c_pay_day", issuedAt: currentNow }),
      messageId: 705,
    }),
  );
  assert.equal(duringKillSwitch.outcome, "ignored_callback_automation_off");
  assert.equal(sinkInputs.length, 1);
  assert.equal(clears.at(-1)?.messageId, 705);

  // 10. Re-enabled -> clarifying choice Pay day routes exact approved FAQ alias "when do I get paid"
  controlState.globalAutomationEnabled = true;
  const payDayRes = await post(
    makeCallbackUpdate({
      updateId: 1012,
      callbackQueryId: "cb-payday",
      data: signTelegramCallbackData({ signingSecret, scope, action: "c_pay_day", issuedAt: currentNow }),
      messageId: 706,
    }),
  );
  assert.equal(payDayRes.outcome, "committed");
  assert.equal(sinkInputs.length, 2);
  assert.equal(sinkInputs[1]!.transcript?.body, "when do I get paid");

  // 11. Free text ALWAYS still works right alongside buttons
  const freeTextRes = await post(makeTextUpdate(1013, 801, "where is my payslip"));
  assert.equal(freeTextRes.outcome, "committed");
  assert.equal(sinkInputs.length, 3);
  assert.equal(sinkInputs[2]!.transcript?.body, "where is my payslip");

  // 12. Opted-out user tapping a button -> ignored_opted_out, 0 sink calls
  optedOutAt = "2026-12-28T06:01:00.000Z";
  const optedOutRes = await post(
    makeCallbackUpdate({
      updateId: 1014,
      callbackQueryId: "cb-optout",
      data: signTelegramCallbackData({ signingSecret, scope, action: "m_human", issuedAt: currentNow }),
      messageId: 707,
    }),
  );
  assert.equal(optedOutRes.outcome, "ignored_opted_out");
  assert.equal(sinkInputs.length, 3);
  assert.equal(resolveTelegramButtonAction("m_human").kind, "route_text");
});

test("Telegram outbound sender & callback responder: attaches reply_markup only on Telegram eligible replies, never on opt-out, and redacts errors", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 901 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const signingSecret = deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT);
  const scope = makeScope();
  const issuedAt = new Date("2026-12-28T06:00:00.000Z");

  const sender = createTelegramOutboundSender({
    botToken: TEST_BOT_TOKEN,
    apiBaseUrl: "https://api.telegram.test",
    fetchImpl: fakeFetch,
    resolveChatId: () => String(RAW_CHAT_ID),
    inlineKeyboardForReply: (req) =>
      buildTelegramInlineKeyboardForOutbound({
        signingSecret,
        scope: {
          environment: req.environment === "local" ? "local" : "staging",
          inboxId: req.inbox_id,
          workerRef: req.worker_ref,
          conversationId: req.conversation_id,
        },
        kind: req.kind,
        idempotencyKey: req.idempotency_key,
        text: req.text,
        issuedAt,
      }),
  });

  // FAQ reply -> includes After-FAQ reply_markup
  const faqSend = await sender({
    reply_id: randomUUID(),
    idempotency_key: "faq:1",
    conversation_id: scope.conversationId,
    environment: "local",
    inbox_id: scope.inboxId,
    worker_ref: scope.workerRef,
    kind: "faq",
    text: "Approved FAQ text",
  });
  assert.equal(faqSend.ok, true);
  assert.ok(calls[0]!.body.reply_markup, "Telegram FAQ sendMessage must attach reply_markup");

  // WhatsApp conversation_id rejected by Telegram channel guard (zero WhatsApp impact!)
  const waSend = await sender({
    reply_id: randomUUID(),
    idempotency_key: "wa:1",
    conversation_id: "conv_wa_test_001",
    environment: "local",
    inbox_id: scope.inboxId,
    worker_ref: "worker:wa_test",
    kind: "faq",
    text: "Approved FAQ text",
  });
  assert.equal(waSend.ok, false);
  assert.equal(calls.length, 1);

  // Opt-out confirmation sender NEVER attaches reply_markup
  const optOutSender = createTelegramOptOutConfirmationSender({
    botToken: TEST_BOT_TOKEN,
    apiBaseUrl: "https://api.telegram.test",
    fetchImpl: fakeFetch,
    resolveChatId: () => String(RAW_CHAT_ID),
    inlineKeyboardForReply: () => buildMainMenuKeyboard({ signingSecret, scope, issuedAt }),
  });
  await optOutSender({
    reply_id: randomUUID(),
    idempotency_key: `tg:optout:local:${scope.inboxId}:${scope.workerRef}`,
    conversation_id: scope.conversationId,
    environment: "local",
    inbox_id: scope.inboxId,
    worker_ref: scope.workerRef,
    kind: "acknowledgment",
    text: "You will no longer receive messages.",
  });
  assert.equal(calls[1]!.body.reply_markup, undefined);

  // Callback responder calls answerCallbackQuery, editMessageReplyMarkup, and editMessageText (with selected text + empty inline_keyboard)
  const responder = createTelegramCallbackResponder({
    botToken: TEST_BOT_TOKEN,
    apiBaseUrl: "https://api.telegram.test",
    fetchImpl: fakeFetch,
  });
  assert.equal(await responder.answerCallbackQuery({ callbackQueryId: "cq-1", text: "Marked as solved." }), true);
  assert.equal(await responder.clearInlineKeyboard({ rawChatId: String(RAW_CHAT_ID), messageId: 901 }), true);
  assert.equal(
    await responder.editMessageSelected({
      rawChatId: String(RAW_CHAT_ID),
      messageId: 901,
      text: "Original prompt\n\nSelected: Pay day",
    }),
    true,
  );
  assert.ok(calls[2]!.url.endsWith("/answerCallbackQuery"));
  assert.equal(calls[2]!.body.callback_query_id, "cq-1");
  assert.ok(calls[3]!.url.endsWith("/editMessageReplyMarkup"));
  assert.deepEqual(calls[3]!.body.reply_markup, { inline_keyboard: [] });
  assert.ok(calls[4]!.url.endsWith("/editMessageText"));
  assert.equal(calls[4]!.body.text, "Original prompt\n\nSelected: Pay day");
  assert.deepEqual(calls[4]!.body.reply_markup, { inline_keyboard: [] });

  // Failing fetch on callback responder returns false cleanly and never throws/leaks botToken or chat_id
  const failingResponder = createTelegramCallbackResponder({
    botToken: TEST_BOT_TOKEN,
    apiBaseUrl: "https://api.telegram.test",
    timeoutMs: 50,
    fetchImpl: async () => {
      throw new Error(`network fail ${TEST_BOT_TOKEN} ${RAW_CHAT_ID}`);
    },
  });
  assert.equal(await failingResponder.answerCallbackQuery({ callbackQueryId: "cq-err" }), false);
  assert.equal(await failingResponder.clearInlineKeyboard({ rawChatId: String(RAW_CHAT_ID), messageId: 901 }), false);
  assert.equal(
    await failingResponder.editMessageSelected({ rawChatId: String(RAW_CHAT_ID), messageId: 901, text: "Selected: Pay day" }),
    false,
  );
});

test("Telegram button tap feedback: edits original message with Selected label + removes buttons, keeps toast, sends Solved closing once, falls back cleanly, and leaves duplicate/stale/takeover/kill-switch unchanged", async () => {
  // Pure helper checks
  assert.equal(formatSelectedButtonMessageText("Ask about pay?", "Pay day"), "Ask about pay?\n\nSelected: Pay day");
  assert.equal(
    formatSelectedButtonMessageText("Ask about pay?\n\nSelected: Pay day", "Pay day"),
    "Ask about pay?\n\nSelected: Pay day",
  );
  assert.equal(formatSelectedButtonMessageText("", "Pay day"), null);
  assert.equal(formatSelectedButtonMessageText(undefined, "Pay day"), null);
  const longEdit = formatSelectedButtonMessageText("a".repeat(4095), "Pay day");
  assert.ok(longEdit && longEdit.length <= 4096 && longEdit.endsWith("\n\nSelected: Pay day"));

  const currentNow = new Date("2026-12-28T07:00:00.000Z");
  const signingSecret = deriveTelegramCallbackSecret(TEST_WEBHOOK_SECRET, TEST_WORKER_SALT);
  const scope = makeScope();
  const consumed = new Set<string>();
  const controlState = { globalAutomationEnabled: true, conversationAutomationState: "auto" as "auto" | "human" };

  const acks: Array<{ callbackQueryId: string; text?: string }> = [];
  const edits: Array<{ rawChatId: string; messageId: number; text: string }> = [];
  const clears: Array<{ rawChatId: string; messageId: number }> = [];
  const notices: Array<{ noticeKind: string; text: string; idempotencyKey: string }> = [];
  let failEdit = false;

  const ingress = createTelegramIngress(BASE_CONFIG, {
    now: () => currentNow,
    callbackTtlSeconds: 900,
    getRouteState: async () => ({
      disclosedAt: "2026-12-28T06:59:00.000Z",
      disclosureDeliveredAt: "2026-12-28T06:59:01.000Z",
      disclosureLocale: "en",
      disclosureNoticeKey: `tg:disclosure:local:${scope.inboxId}:${scope.workerRef}`,
      disclosureState: "delivered",
      optedOutAt: null,
    }),
    hasCallbackDedupeReceipt: async ({ dedupeKey }) => consumed.has(dedupeKey),
    recordCallbackReceipt: async (input) => {
      consumed.add(input.dedupeKey);
    },
    getAutomationControlState: async () => ({ ...controlState }),
    answerCallbackQuery: async (input) => {
      acks.push(input);
      return true;
    },
    editMessageSelected: async (input) => {
      if (failEdit) return false;
      edits.push(input);
      return true;
    },
    clearInlineKeyboard: async (input) => {
      clears.push(input);
      return true;
    },
    sendBotNotice: async (notice) => {
      notices.push({ noticeKind: notice.noticeKind, text: notice.text, idempotencyKey: notice.idempotencyKey });
      return true;
    },
    inboundSink: async (input): Promise<DurableReceipt> => {
      consumed.add(input.event.dedupe_key);
      return {
        status: "committed",
        dedupe_key: input.event.dedupe_key,
        environment: input.event.environment,
        inbox_id: input.event.inbox_id,
        worker_ref: input.event.worker_ref,
        conversation_id: input.event.conversation_id,
        event_id: input.event.event_id,
        action_id: randomUUID(),
        effect: { kind: "case", id: randomUUID() },
      };
    },
  });

  const post = (payload: unknown) =>
    ingress({
      rawBody: Buffer.from(JSON.stringify(payload), "utf8"),
      secretTokenHeader: TEST_WEBHOOK_SECRET,
    });

  // 1. Pay day tap -> toast + edit original message appending "Selected: Pay day" (no separate clear needed)
  await post(
    makeCallbackUpdate({
      updateId: 2001,
      callbackQueryId: "cq-payday",
      messageId: 801,
      data: signTelegramCallbackData({ signingSecret, scope, action: "c_pay_day", issuedAt: currentNow }),
    }),
  );
  assert.equal(acks.at(-1)?.text, "Pay day selected.");
  assert.equal(edits.at(-1)?.text, "Bot prompt\n\nSelected: Pay day");
  assert.equal(clears.length, 0);

  // 2. Still need human / Human / Other -> clear selected labels on original message
  for (const [idx, [action, expectedLabel]] of (
    [
      ["faq_human", "Still need human"],
      ["c_human", "Human"],
      ["c_other", "Other"],
    ] as const
  ).entries()) {
    await post(
      makeCallbackUpdate({
        updateId: 2010 + idx,
        callbackQueryId: `cq-lbl-${idx}`,
        messageId: 810 + idx,
        data: signTelegramCallbackData({ signingSecret, scope, action, issuedAt: currentNow }),
      }),
    );
    assert.equal(edits.at(-1)?.text, `Bot prompt\n\nSelected: ${expectedLabel}`);
  }

  // 3. Solved tap -> toast + edit original message with "Selected: Solved" + sends exact approved closing message once
  const solvedRes = await post(
    makeCallbackUpdate({
      updateId: 2020,
      callbackQueryId: "cq-solved",
      messageId: 820,
      data: signTelegramCallbackData({ signingSecret, scope, action: "faq_solved", issuedAt: currentNow }),
    }),
  );
  assert.equal(solvedRes.outcome, "callback_solved");
  assert.equal(edits.at(-1)?.text, "Bot prompt\n\nSelected: Solved");
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.noticeKind, "callback_solved");
  assert.equal(notices[0]!.text, TELEGRAM_FAQ_SOLVED_CLOSING_TEXT);

  // 4. Duplicate tap on SAME Solved message -> replay, 0 second edit, 0 second closing message, only ack + clear
  const editsBeforeDup = edits.length;
  const dupRes = await post(
    makeCallbackUpdate({
      updateId: 2021,
      callbackQueryId: "cq-solved-dup",
      messageId: 820,
      data: signTelegramCallbackData({ signingSecret, scope, action: "faq_human", issuedAt: currentNow }),
    }),
  );
  assert.equal(dupRes.outcome, "replay");
  assert.equal(edits.length, editsBeforeDup);
  assert.equal(notices.length, 1);
  assert.equal(clears.at(-1)?.messageId, 820);

  // 5. Fallback to clearInlineKeyboard if editMessageSelected returns false
  failEdit = true;
  await post(
    makeCallbackUpdate({
      updateId: 2022,
      callbackQueryId: "cq-fallback",
      messageId: 822,
      data: signTelegramCallbackData({ signingSecret, scope, action: "m_pay", issuedAt: currentNow }),
    }),
  );
  assert.equal(clears.at(-1)?.messageId, 822);
  failEdit = false;

  // 6. Stale, takeover, and kill switch OFF -> 0 Selected edit, 0 closing message, only ack + clearInlineKeyboard
  const editsBeforeGuards = edits.length;
  const staleRes = await post(
    makeCallbackUpdate({
      updateId: 2030,
      callbackQueryId: "cq-stale",
      messageId: 830,
      data: signTelegramCallbackData({
        signingSecret,
        scope,
        action: "c_pay_day",
        issuedAt: new Date(currentNow.getTime() - 1_200_000),
      }),
    }),
  );
  assert.equal(staleRes.outcome, "ignored_callback_expired");

  controlState.conversationAutomationState = "human";
  const takeoverRes = await post(
    makeCallbackUpdate({
      updateId: 2031,
      callbackQueryId: "cq-takeover",
      messageId: 831,
      data: signTelegramCallbackData({ signingSecret, scope, action: "c_pay_day", issuedAt: currentNow }),
    }),
  );
  assert.equal(takeoverRes.outcome, "ignored_callback_takeover");

  controlState.conversationAutomationState = "auto";
  controlState.globalAutomationEnabled = false;
  const killRes = await post(
    makeCallbackUpdate({
      updateId: 2032,
      callbackQueryId: "cq-kill",
      messageId: 832,
      data: signTelegramCallbackData({ signingSecret, scope, action: "c_pay_day", issuedAt: currentNow }),
    }),
  );
  assert.equal(killRes.outcome, "ignored_callback_automation_off");

  assert.equal(edits.length, editsBeforeGuards, "Stale/takeover/kill-switch must NOT append Selected text");
  assert.equal(notices.length, 1, "Stale/takeover/kill-switch must NOT send closing message");
});
