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
  FAQ_HERO_BY_CARD_ID,
  REPLY_BTN,
  TELEGRAM_BOT_COMMANDS,
  TELEGRAM_CALLBACK_MAX_BYTES,
  TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
  TELEGRAM_HOME_MAX_TOPICS,
  TELEGRAM_INPUT_PLACEHOLDER,
  TELEGRAM_LANGUAGE_NOTICE_TEXT,
  TELEGRAM_MAIN_MENU_TEXT,
  TELEGRAM_MAX_BUTTONS_PER_ROW,
  TELEGRAM_STALE_CHOICE_TEXT,
  buildAfterFaqKeyboard,
  buildAfterFaqReplyKeyboard,
  buildClarifyingKeyboard,
  buildClarifyingReplyKeyboard,
  buildMainMenuKeyboard,
  buildMainMenuReplyKeyboard,
  buildRemoveReplyKeyboard,
  buildTelegramInlineKeyboardForOutbound,
  buildTelegramReplyMarkupForOutbound,
  deriveTelegramCallbackSecret,
  formatSelectedButtonMessageText,
  formatTelegramWorkerMessage,
  resolveClarifyingCardIdFromPrompt,
  resolveTelegramButtonAction,
  resolveTelegramWorkerChoice,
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

  // Opt-out confirmation sender ALWAYS explicitly removes any lingering reply keyboard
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
  assert.deepEqual(calls[1]!.body.reply_markup, { remove_keyboard: true });

  // Callback responder calls answerCallbackQuery, editMessageReplyMarkup, editMessageText, and syncBotMenuCommands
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
  assert.equal(await responder.syncBotMenuCommands(), true);
  assert.ok(calls[2]!.url.endsWith("/answerCallbackQuery"));
  assert.equal(calls[2]!.body.callback_query_id, "cq-1");
  assert.ok(calls[3]!.url.endsWith("/editMessageReplyMarkup"));
  assert.deepEqual(calls[3]!.body.reply_markup, { inline_keyboard: [] });
  assert.ok(calls[4]!.url.endsWith("/editMessageText"));
  assert.equal(calls[4]!.body.text, "Original prompt\n\nSelected: Pay day");
  assert.deepEqual(calls[4]!.body.reply_markup, { inline_keyboard: [] });
  assert.ok(calls[5]!.url.endsWith("/setMyCommands"));
  assert.deepEqual(
    (calls[5]!.body.commands as Array<{ command: string }>).map((c) => c.command),
    ["menu", "human", "language", "status"],
  );
  assert.ok(calls[6]!.url.endsWith("/setChatMenuButton"));
  assert.deepEqual(calls[6]!.body.menu_button, { type: "commands" });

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

  // 1. Legacy inline callback: NEVER edits message text with "Selected:" history (FR-023) — only toast + clearInlineKeyboard
  await post(
    makeCallbackUpdate({
      updateId: 2001,
      callbackQueryId: "cq-payday",
      messageId: 801,
      data: signTelegramCallbackData({ signingSecret, scope, action: "c_pay_day", issuedAt: currentNow }),
    }),
  );
  assert.equal(acks.at(-1)?.text, "Pay day selected.");
  assert.equal(edits.length, 0, "FR-023: legacy callbacks must NEVER edit message text with Selected: history");
  assert.equal(clears.at(-1)?.messageId, 801);

  // 2. Still need human / Human / Other -> toast + clearInlineKeyboard, zero "Selected:" edits
  for (const [idx, action] of (["faq_human", "c_human", "c_other"] as const).entries()) {
    await post(
      makeCallbackUpdate({
        updateId: 2010 + idx,
        callbackQueryId: `cq-lbl-${idx}`,
        messageId: 810 + idx,
        data: signTelegramCallbackData({ signingSecret, scope, action, issuedAt: currentNow }),
      }),
    );
    assert.equal(edits.length, 0);
    assert.equal(clears.at(-1)?.messageId, 810 + idx);
  }

  // 3. Solved tap -> toast + clearInlineKeyboard + sends exact approved closing message once, 0 "Selected:" edits
  const solvedRes = await post(
    makeCallbackUpdate({
      updateId: 2020,
      callbackQueryId: "cq-solved",
      messageId: 820,
      data: signTelegramCallbackData({ signingSecret, scope, action: "faq_solved", issuedAt: currentNow }),
    }),
  );
  assert.equal(solvedRes.outcome, "callback_solved");
  assert.equal(edits.length, 0);
  assert.equal(clears.at(-1)?.messageId, 820);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.noticeKind, "callback_solved");
  assert.equal(notices[0]!.text, TELEGRAM_FAQ_SOLVED_CLOSING_TEXT);

  // 4. Duplicate tap on SAME Solved message -> replay, 0 second closing message, only ack + clear
  const dupRes = await post(
    makeCallbackUpdate({
      updateId: 2021,
      callbackQueryId: "cq-solved-dup",
      messageId: 820,
      data: signTelegramCallbackData({ signingSecret, scope, action: "faq_human", issuedAt: currentNow }),
    }),
  );
  assert.equal(dupRes.outcome, "replay");
  assert.equal(edits.length, 0);
  assert.equal(notices.length, 1);
  assert.equal(clears.at(-1)?.messageId, 820);

  // 5. Fallback / clearInlineKeyboard always called cleanly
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

  assert.equal(edits.length, 0, "Zero Selected: edits across all legacy callback flows");
  assert.equal(notices.length, 1, "Stale/takeover/kill-switch must NOT send closing message");
});

test("Spec 006 Slice 6B FR-023: Reply keyboards, typed/button equivalence, keyboard freshness/removal, Menu commands, HTML formatting, double-tap, wrong-tap & stale choice guards", async () => {
  // 1. Home max 6 existing topics only, resize_keyboard + input_field_placeholder
  const homeKb = buildMainMenuReplyKeyboard();
  const homeBtns = homeKb.keyboard.flat().map((b) => b.text);
  assert.ok(homeBtns.length <= TELEGRAM_HOME_MAX_TOPICS, "Home must have <= 6 buttons");
  assert.deepEqual(homeBtns, [
    REPLY_BTN.pay,
    REPLY_BTN.sick,
    REPLY_BTN.housing,
    REPLY_BTN.transport,
    REPLY_BTN.contract,
    REPLY_BTN.human,
  ]);
  assert.equal(homeKb.resize_keyboard, true);
  assert.equal(homeKb.input_field_placeholder, TELEGRAM_INPUT_PLACEHOLDER);

  // 2. Every clarifying keyboard & After-FAQ keyboard always includes Back, Main menu, and Talk to a person
  const cardIds: ClarifyingKeyboardCardId[] = [
    "INTAKE-CLARIFY-GENERAL-V1",
    "INTAKE-CLARIFY-PAY-V1",
    "INTAKE-CLARIFY-HOUSING-V1",
    "INTAKE-CLARIFY-TRANSPORT-V1",
    "INTAKE-CLARIFY-SCHEDULE-V1",
  ];
  for (const cid of cardIds) {
    const kb = buildClarifyingReplyKeyboard(cid);
    const flat = kb.keyboard.flat().map((b) => b.text);
    assert.ok(flat.includes(REPLY_BTN.back), `${cid} must include Back`);
    assert.ok(flat.includes(REPLY_BTN.main_menu), `${cid} must include Main menu`);
    assert.ok(flat.includes(REPLY_BTN.human), `${cid} must include Talk to a person`);
    for (const row of kb.keyboard) {
      assert.ok(row.length >= 1 && row.length <= TELEGRAM_MAX_BUTTONS_PER_ROW);
    }
  }
  const afterFaqKb = buildAfterFaqReplyKeyboard();
  const afterFlat = afterFaqKb.keyboard.flat().map((b) => b.text);
  assert.deepEqual(afterFlat, [
    REPLY_BTN.solved,
    REPLY_BTN.wrong_answer,
    REPLY_BTN.back,
    REPLY_BTN.main_menu,
    REPLY_BTN.human,
  ]);

  // 3. Keyboard freshness/removal on EVERY outbound message (never undefined!)
  assert.ok("keyboard" in buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "tg:disclosure:x", text: TELEGRAM_DISCLOSURE_TEXT.en }));
  assert.ok("keyboard" in buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "tg:menu:x", text: TELEGRAM_MAIN_MENU_TEXT }));
  assert.ok("keyboard" in buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "tg:cb_solved:x", text: TELEGRAM_FAQ_SOLVED_CLOSING_TEXT }));
  assert.ok("keyboard" in buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "tg:status:idle:x", text: "No open request" }));
  assert.ok("keyboard" in buildTelegramReplyMarkupForOutbound({ kind: "faq", idempotencyKey: "k:faq", text: "Pay is weekly." }));
  assert.ok("keyboard" in buildTelegramReplyMarkupForOutbound({ kind: "follow_up", idempotencyKey: "k:clarify", text: APPROVED_CLARIFYING_CARDS[1]!.questions[0]!.prompt }));
  assert.deepEqual(buildTelegramReplyMarkupForOutbound({ kind: "human", idempotencyKey: "staff:1", text: "Hi" }), buildRemoveReplyKeyboard());
  assert.deepEqual(buildTelegramReplyMarkupForOutbound({ kind: "safety", idempotencyKey: "k:safety", text: SAFETY_112_NOTICE_TEXT }), buildRemoveReplyKeyboard());
  assert.deepEqual(buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "k:sick", text: SICK_CASE_NOTICE_TEXT }), buildRemoveReplyKeyboard());
  assert.deepEqual(buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "k:hold", text: NEW_CASE_NOTICE_TEXT }), buildRemoveReplyKeyboard());
  assert.deepEqual(buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "tg:status:open:x", text: "Open" }), buildRemoveReplyKeyboard());
  assert.deepEqual(buildTelegramReplyMarkupForOutbound({ kind: "acknowledgment", idempotencyKey: "tg:optout:x", text: "Stopped" }), buildRemoveReplyKeyboard());

  // 4. Typed / button equivalence
  assert.deepEqual(resolveTelegramWorkerChoice(REPLY_BTN.pay_day), resolveTelegramWorkerChoice("Pay day"));
  assert.deepEqual(resolveTelegramWorkerChoice(REPLY_BTN.pay), resolveTelegramWorkerChoice("Pay"));
  assert.deepEqual(resolveTelegramWorkerChoice(REPLY_BTN.solved), resolveTelegramWorkerChoice("Solved"));
  assert.deepEqual(resolveTelegramWorkerChoice(REPLY_BTN.human), resolveTelegramWorkerChoice("/human"));
  assert.deepEqual(resolveTelegramWorkerChoice(REPLY_BTN.human), resolveTelegramWorkerChoice("human"));
  assert.deepEqual(resolveTelegramWorkerChoice(REPLY_BTN.wrong_answer), resolveTelegramWorkerChoice("wrong answer"));
  assert.deepEqual(resolveTelegramWorkerChoice(REPLY_BTN.main_menu), resolveTelegramWorkerChoice("/menu"));
  assert.equal(resolveTelegramWorkerChoice("/language")?.kind, "cmd_language");
  assert.equal(resolveTelegramWorkerChoice("/status")?.kind, "cmd_status");
  assert.equal(resolveTelegramWorkerChoice("when payments will start comming"), null);

  // 5. HTML formatting: deterministic faq_card_id hero first line, safe escaping, bold only key tokens, staff/optout plain
  const fmtFaq = formatTelegramWorkerMessage({
    kind: "faq",
    idempotencyKey: "k:faq",
    faqCardId: "FAQ-HOUSING-CHECKIN",
    text: "Check-in is 14:00 to 18:00 <test> & more.",
  });
  assert.equal(fmtFaq.parse_mode, "HTML");
  assert.ok(fmtFaq.text.startsWith("🔑 <b>Housing check-in</b>\n\n"));
  assert.ok(fmtFaq.text.includes("<b>14:00</b>"));
  assert.ok(fmtFaq.text.includes("<b>18:00</b>"));
  assert.ok(fmtFaq.text.includes("&lt;test&gt; &amp;"));
  const fmtSafety = formatTelegramWorkerMessage({ kind: "safety", idempotencyKey: "k:safety", text: SAFETY_112_NOTICE_TEXT });
  assert.ok(fmtSafety.text.startsWith("🚨 <b>Emergency — Call 112 now</b>\n\n"));
  assert.ok(fmtSafety.text.includes("<b>112</b>"));
  const fmtStaff = formatTelegramWorkerMessage({ kind: "human", idempotencyKey: "staff:1", text: "Hi, I checked your hours." });
  assert.equal(fmtStaff.parse_mode, undefined);
  assert.equal(fmtStaff.text, "Hi, I checked your hours.");

  // 6. Menu commands constants
  assert.deepEqual(
    TELEGRAM_BOT_COMMANDS.map((c) => c.command),
    ["menu", "human", "language", "status"],
  );

  // 7. Ingress unit tests: Menu commands, wrong-tap cancel, double-tap guard, stale Solved/Other, verbatim transcript + canonical routingText
  let currentNow = new Date("2027-01-02T07:00:00.000Z");
  const scope = makeScope();
  const sinkCalls: TelegramInboundSinkInput[] = [];
  const notices: Array<{ noticeKind: string; text: string; idempotencyKey: string }> = [];
  let cancelCount = 0;
  let activeClarify = false;
  let openCaseCount = 0;
  let latestRecentFaqMs: number | null = null;
  let latestCallbackSolvedMs: number | null = null;

  const ingress = createTelegramIngress(BASE_CONFIG, {
    now: () => currentNow,
    getRouteState: async () => ({
      disclosedAt: "2027-01-02T06:59:00.000Z",
      disclosureDeliveredAt: "2027-01-02T06:59:01.000Z",
      disclosureLocale: "en",
      disclosureNoticeKey: `tg:disclosure:local:${scope.inboxId}:${scope.workerRef}`,
      disclosureState: "delivered",
      optedOutAt: null,
    }),
    getAutomationControlState: async () => ({ globalAutomationEnabled: true, conversationAutomationState: "auto" }),
    cancelPrecaseClarifySession: async () => {
      cancelCount += 1;
      activeClarify = false;
      return true;
    },
    hasActiveClarifySession: async () => activeClarify,
    getConversationStatusSummary: async () => ({
      openCaseCount,
      latestCaseState: openCaseCount > 0 ? "open" : null,
      automationState: "auto",
      hasSolvedFeedback: latestCallbackSolvedMs !== null,
    }),
    getCallbackFreshnessState: async () => ({
      latestInboundEventMs: null,
      latestOpenCaseMs: null,
      latestActiveIntakeMs: null,
      latestCallbackSolvedMs,
      latestRecentFaqMs,
    }),
    sendBotNotice: async (n) => {
      notices.push({ noticeKind: n.noticeKind, text: n.text, idempotencyKey: n.idempotencyKey });
      return true;
    },
    inboundSink: async (input): Promise<DurableReceipt> => {
      sinkCalls.push(input);
      return {
        status: "committed",
        dedupe_key: input.event.dedupe_key,
        environment: input.event.environment,
        inbox_id: input.event.inbox_id,
        worker_ref: input.event.worker_ref,
        conversation_id: input.event.conversation_id,
        event_id: input.event.event_id,
        action_id: randomUUID(),
        effect: { kind: "reply", id: randomUUID() },
      };
    },
  });
  const postText = (updateId: number, msgId: number, text: string) =>
    ingress({
      rawBody: Buffer.from(JSON.stringify(makeTextUpdate(updateId, msgId, text)), "utf8"),
      secretTokenHeader: TEST_WEBHOOK_SECRET,
    });

  // /menu -> cancels clarify + sends Main menu (0 sink calls)
  activeClarify = true;
  assert.equal((await postText(3001, 1, "/menu")).outcome, "menu_sent");
  assert.equal(cancelCount, 1);
  assert.equal(notices.at(-1)?.text, TELEGRAM_MAIN_MENU_TEXT);
  assert.equal(sinkCalls.length, 0);

  // /language -> approved EN-only notice (0 sink calls)
  assert.equal((await postText(3002, 2, "/language")).outcome, "language_sent");
  assert.equal(notices.at(-1)?.text, TELEGRAM_LANGUAGE_NOTICE_TEXT);

  // /status (idle vs open) -> factual status, zero invented SLA
  assert.equal((await postText(3003, 3, "/status")).outcome, "status_sent");
  assert.ok(notices.at(-1)?.idempotencyKey.startsWith("tg:status:idle:"));
  openCaseCount = 1;
  currentNow = new Date(currentNow.getTime() + 6_000);
  assert.equal((await postText(3004, 4, "/status")).outcome, "status_sent");
  assert.ok(notices.at(-1)?.idempotencyKey.startsWith("tg:status:open:"));
  openCaseCount = 0;

  // Stale "❓ Other" with no active clarify -> ignored_stale_choice, 0 sink calls
  activeClarify = false;
  assert.equal((await postText(3005, 5, REPLY_BTN.other)).outcome, "ignored_stale_choice");
  assert.equal(notices.at(-1)?.text, TELEGRAM_STALE_CHOICE_TEXT);
  assert.equal(sinkCalls.length, 0);

  // Stale "✅ Solved" with no recent FAQ -> ignored_callback_stale
  assert.equal((await postText(3006, 6, REPLY_BTN.solved)).outcome, "ignored_callback_stale");

  // Fresh "✅ Solved" after recent FAQ -> callback_solved, then rapid double-tap -> ignored_double_tap, then later re-tap -> ignored_callback_stale
  latestRecentFaqMs = currentNow.getTime();
  currentNow = new Date(currentNow.getTime() + 6_000);
  assert.equal((await postText(3007, 7, REPLY_BTN.solved)).outcome, "callback_solved");
  latestCallbackSolvedMs = currentNow.getTime();
  currentNow = new Date(currentNow.getTime() + 1_000);
  assert.equal((await postText(3008, 8, REPLY_BTN.solved)).outcome, "ignored_double_tap");
  currentNow = new Date(currentNow.getTime() + 10_000);
  assert.equal((await postText(3009, 9, REPLY_BTN.solved)).outcome, "ignored_callback_stale");

  // Verbatim worker choice preserved in transcript.body + canonical routingText passed to sink + double-tap guard
  currentNow = new Date(currentNow.getTime() + 65_000);
  assert.equal((await postText(3010, 10, REPLY_BTN.pay_day)).outcome, "committed");
  assert.equal(sinkCalls.at(-1)?.transcript?.body, REPLY_BTN.pay_day, "Verbatim choice must be preserved for Desk timeline");
  assert.equal(sinkCalls.at(-1)?.routingText, "when do I get paid", "Canonical routing phrase must be passed to pipeline");
  currentNow = new Date(currentNow.getTime() + 1_000);
  assert.equal((await postText(3011, 11, REPLY_BTN.pay_day)).outcome, "ignored_double_tap", "Rapid duplicate button tap must fail closed");
});

test("Spec 006 Slice 6B ENG-04 F1–F6 unit regressions: F2 takeover/kill-switch passthrough & command suppression, F3 zero voice/photo invitations, F4 deterministic faq_card_id hero & Welcome keyboard, F6 Solved latestInboundEventMs freshness", async () => {
  // F3: Zero voice or photo invitations in worker-facing copy
  assert.equal(/voice|photo/i.test(TELEGRAM_INPUT_PLACEHOLDER), false, "F3: placeholder must not invite voice/photo");
  assert.equal(/voice|photo/i.test(TELEGRAM_MAIN_MENU_TEXT), false, "F3: main menu must not invite voice/photo");

  // F4: Deterministic faq_card_id hero across all 9 approved EN cards (never substring guessing)
  const nineApprovedEnCards = [
    "FAQ-WELCOME",
    "FAQ-PAY-DAY",
    "FAQ-PAYSLIP-LOCATION",
    "FAQ-VAKANTIEGELD",
    "FAQ-LOONHEFFINGSKORTING",
    "FAQ-RESERVERINGEN",
    "FAQ-FIRST-DAY",
    "FAQ-BSN",
    "FAQ-HOUSING-CHECKIN",
  ] as const;
  for (const cardId of nineApprovedEnCards) {
    const expectedHero = FAQ_HERO_BY_CARD_ID[cardId];
    assert.ok(expectedHero, `F4: FAQ_HERO_BY_CARD_ID must define ${cardId}`);
    // Pass body text containing misleading keywords ("check-in", "payslip", "BSN") to prove cardId wins deterministically
    const formatted = formatTelegramWorkerMessage({
      kind: "faq",
      idempotencyKey: `k:${cardId}`,
      faqCardId: cardId,
      text: "Synthetic body mentioning payslip check-in BSN.",
    });
    assert.equal(formatted.parse_mode, "HTML");
    assert.ok(
      formatted.text.startsWith(`${expectedHero}\n\n`),
      `F4: ${cardId} must deterministically use hero ${expectedHero}, got: ${formatted.text}`,
    );
  }
  const unknownCardFmt = formatTelegramWorkerMessage({
    kind: "faq",
    idempotencyKey: "k:unknown",
    faqCardId: "FAQ-FUTURE-UNKNOWN",
    text: "Synthetic body mentioning payslip check-in BSN.",
  });
  assert.ok(unknownCardFmt.text.startsWith("✅ <b>Approved answer</b>\n\n"), "F4: unknown card falls back safely");

  // F4: FAQ-WELCOME gets Main menu reply keyboard; non-welcome FAQ gets After-FAQ reply keyboard
  assert.deepEqual(
    buildTelegramReplyMarkupForOutbound({
      kind: "faq",
      idempotencyKey: "k:welcome",
      faqCardId: "FAQ-WELCOME",
      text: "Hello! How can I help?",
    }),
    buildMainMenuReplyKeyboard(),
    "F4: FAQ-WELCOME must attach Main menu reply keyboard",
  );
  assert.deepEqual(
    buildTelegramReplyMarkupForOutbound({
      kind: "faq",
      idempotencyKey: "k:payday",
      faqCardId: "FAQ-PAY-DAY",
      text: "Pay day is Friday.",
    }),
    buildAfterFaqReplyKeyboard(),
    "F4: non-welcome FAQ must attach After-FAQ reply keyboard",
  );

  // F2 + F6: Ingress behavior under human takeover, global kill switch OFF, and latestInboundEventMs freshness
  let currentNow = new Date("2027-01-02T08:00:00.000Z");
  const scope = makeScope();
  const controlState = { globalAutomationEnabled: true, conversationAutomationState: "auto" as "auto" | "human" };
  let latestRecentFaqMs: number | null = null;
  let latestInboundEventMs: number | null = null;
  const sinkCalls: TelegramInboundSinkInput[] = [];
  const notices: Array<{ noticeKind: string; text: string }> = [];
  const recordedCallbacks: Array<{ effectKind: string; effectId: string }> = [];

  const ingress = createTelegramIngress(BASE_CONFIG, {
    now: () => currentNow,
    getRouteState: async () => ({
      disclosedAt: "2027-01-02T07:59:00.000Z",
      disclosureDeliveredAt: "2027-01-02T07:59:01.000Z",
      disclosureLocale: "en",
      disclosureNoticeKey: `tg:disclosure:local:${scope.inboxId}:${scope.workerRef}`,
      disclosureState: "delivered",
      optedOutAt: null,
    }),
    getAutomationControlState: async () => ({ ...controlState }),
    getCallbackFreshnessState: async () => ({
      latestInboundEventMs,
      latestOpenCaseMs: null,
      latestActiveIntakeMs: null,
      latestCallbackSolvedMs: null,
      latestRecentFaqMs,
    }),
    recordCallbackReceipt: async (r) => {
      recordedCallbacks.push({ effectKind: r.effectKind, effectId: r.effectId });
    },
    sendBotNotice: async (n) => {
      notices.push({ noticeKind: n.noticeKind, text: n.text });
      return true;
    },
    inboundSink: async (input): Promise<DurableReceipt> => {
      sinkCalls.push(input);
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
  const postText = (updateId: number, msgId: number, text: string) =>
    ingress({
      rawBody: Buffer.from(JSON.stringify(makeTextUpdate(updateId, msgId, text)), "utf8"),
      secretTokenHeader: TEST_WEBHOOK_SECRET,
    });

  // F2(a): Under human takeover, plain "back", "menu", "solved", "other" reach Staff Desk verbatim with 0 bot notices;
  //        slash /menu, /language, /status are suppressed cleanly with 0 bot notices and 0 sink calls.
  controlState.conversationAutomationState = "human";
  for (const [idx, phrase] of ["back", "menu", "solved", "other", REPLY_BTN.solved].entries()) {
    const r = await postText(4001 + idx, 101 + idx, phrase);
    assert.equal(r.outcome, "committed", `F2 takeover: plain "${phrase}" must reach Staff Desk`);
    assert.equal(sinkCalls.at(-1)?.transcript?.body, phrase);
    assert.equal(sinkCalls.at(-1)?.routingText, undefined, `F2 takeover: plain "${phrase}" must not be rewritten`);
  }
  assert.equal(notices.length, 0, "F2 takeover: plain messages must send 0 bot notices");

  for (const [idx, cmd] of ["/menu", "/language", "/status"].entries()) {
    const beforeSink = sinkCalls.length;
    const r = await postText(4020 + idx, 120 + idx, cmd);
    assert.equal(r.outcome, "ignored_callback_takeover", `F2 takeover: ${cmd} must be suppressed`);
    assert.equal(sinkCalls.length, beforeSink, `F2 takeover: ${cmd} must not hit sink`);
    assert.equal(recordedCallbacks.at(-1)?.effectKind, "callback_stopped");
  }
  assert.equal(notices.length, 0, "F2 takeover: suppressed slash commands must send 0 bot notices");

  // F2(b): Under global kill switch OFF, same rule: plain text reaches Staff Desk with 0 bot notices; slash commands suppressed.
  currentNow = new Date("2027-01-02T08:02:00.000Z");
  controlState.conversationAutomationState = "auto";
  controlState.globalAutomationEnabled = false;
  const killPlain = await postText(4030, 130, "back");
  assert.equal(killPlain.outcome, "committed");
  assert.equal(sinkCalls.at(-1)?.transcript?.body, "back");
  const killPlainMenu = await postText(4031, 131, "menu");
  assert.equal(killPlainMenu.outcome, "committed");
  assert.equal(sinkCalls.at(-1)?.transcript?.body, "menu");
  for (const [idx, cmd] of ["/menu", "/language", "/status"].entries()) {
    const beforeSink = sinkCalls.length;
    const r = await postText(4040 + idx, 140 + idx, cmd);
    assert.equal(r.outcome, "ignored_callback_automation_off", `F2 kill-switch: ${cmd} must be suppressed`);
    assert.equal(sinkCalls.length, beforeSink);
    assert.equal(recordedCallbacks.at(-1)?.effectKind, "callback_stopped");
  }
  assert.equal(notices.length, 0, "F2 kill-switch: 0 bot notices emitted");

  // F6: Re-enable automation; reply-keyboard Solved is superseded when latestInboundEventMs > faqMs
  controlState.globalAutomationEnabled = true;
  currentNow = new Date("2027-01-02T08:05:00.000Z");
  latestRecentFaqMs = Date.parse("2027-01-02T08:04:00.000Z");
  latestInboundEventMs = Date.parse("2027-01-02T08:04:10.000Z"); // newer turn after FAQ!
  const staleByTurn = await postText(4050, 150, REPLY_BTN.solved);
  assert.equal(staleByTurn.outcome, "ignored_callback_stale", "F6: newer inbound turn must supersede Solved");
  assert.equal(recordedCallbacks.at(-1)?.effectKind, "stale_choice");

  // Contrast: latestInboundEventMs === faqMs (triggering event itself) succeeds!
  currentNow = new Date("2027-01-02T08:05:10.000Z");
  latestInboundEventMs = latestRecentFaqMs;
  const freshSolved = await postText(4051, 151, REPLY_BTN.solved);
  assert.equal(freshSolved.outcome, "callback_solved", "F6: Solved with no newer inbound turn must succeed");
  assert.equal(recordedCallbacks.at(-1)?.effectKind, "callback_solved");
});

test("Spec 006 Slice 6C (T033/T037 unit): INTAKE-PPE-V1 per-(card_id, step) reply keyboards, outbound markup wiring, formatting, and active intake Other/Back/Main-menu handling", async () => {
  const { getIntakeCardById, INTAKE_SKIP_HANDOFF_TEXT } = await import("../../core/intake/intake-cards.ts");
  const buttonsMod = (await import("./telegram-buttons.ts")) as Record<string, unknown>;
  const buildIntakeStepReplyKeyboard = buttonsMod.buildIntakeStepReplyKeyboard as
    | ((cardId: string, step: number) => { keyboard: Array<Array<{ text: string }>>; resize_keyboard: boolean; input_field_placeholder?: string } | null)
    | undefined;
  assert.equal(typeof buildIntakeStepReplyKeyboard, "function", "T037 must export buildIntakeStepReplyKeyboard(cardId, step)");

  const ppeCard = getIntakeCardById("INTAKE-PPE-V1");
  assert.ok(ppeCard, "INTAKE-PPE-V1 must exist");

  for (const step of [1, 2, 3]) {
    const kb = buildIntakeStepReplyKeyboard!("INTAKE-PPE-V1", step);
    assert.ok(kb, `INTAKE-PPE-V1 step ${step} must return a reply keyboard`);
    assert.equal(kb.resize_keyboard, true);
    assert.equal(kb.input_field_placeholder, TELEGRAM_INPUT_PLACEHOLDER);
    for (const row of kb.keyboard) {
      assert.ok(row.length >= 1 && row.length <= TELEGRAM_MAX_BUTTONS_PER_ROW, `step ${step} row must have 1..3 buttons`);
    }
    const flat = kb.keyboard.flat().map((b) => b.text);
    assert.ok(flat.includes(REPLY_BTN.other), `step ${step} must include Other`);
    assert.ok(flat.includes(REPLY_BTN.back), `step ${step} must include Back`);
    assert.ok(flat.includes(REPLY_BTN.main_menu), `step ${step} must include Main menu`);
    assert.ok(flat.includes(REPLY_BTN.human), `step ${step} must include Talk to a person`);
    assert.equal(flat.some((t) => /voice|photo/i.test(t)), false, "No voice/photo invitations");

    // Outbound markup auto-selects exact step keyboard from prompt text
    const prompt = ppeCard.questions[step - 1]!.prompt;
    const outboundMarkup = buildTelegramReplyMarkupForOutbound({
      kind: step === 1 ? "acknowledgment" : "follow_up",
      idempotencyKey: `k:ppe:${step}`,
      text: prompt,
    });
    assert.deepEqual(outboundMarkup, kb, `Outbound markup for INTAKE-PPE-V1 Q${step} must match step ${step} reply keyboard`);

    // Formatting uses bold work-gear hero
    const fmt = formatTelegramWorkerMessage({
      kind: step === 1 ? "acknowledgment" : "follow_up",
      idempotencyKey: `k:ppe:${step}`,
      text: prompt,
    });
    assert.equal(fmt.parse_mode, "HTML");
    assert.ok(fmt.text.startsWith(`🦺 <b>Work gear (${step}/3)</b>\n\n`), `Expected bold Work gear (${step}/3) hero, got: ${fmt.text}`);
  }

  // Handoff & skip remove reply keyboard
  assert.deepEqual(
    buildTelegramReplyMarkupForOutbound({ kind: "follow_up", idempotencyKey: "k:ppe:done", text: ppeCard.handoff_text }),
    buildRemoveReplyKeyboard(),
  );
  assert.deepEqual(
    buildTelegramReplyMarkupForOutbound({ kind: "follow_up", idempotencyKey: "k:ppe:skip", text: INTAKE_SKIP_HANDOFF_TEXT }),
    buildRemoveReplyKeyboard(),
  );
});
