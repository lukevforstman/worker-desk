// Telegram LIVE (test period) Reply-Keyboard UX, Menu commands, HTML formatting & legacy callback guard.
// Strict Telegram-only module: zero WhatsApp impact, zero frozen contract changes,
// zero invented policy/hours/SLAs/facts (maps every button strictly to existing approved routes).
//
// UX properties (Spec 006 Slice 6B FR-023):
//   - Worker-facing choices use Telegram ReplyKeyboardMarkup so every tap sends a real verbatim worker message
//     and every bot reply is a new message (zero edited "Selected:" history).
//   - Every outbound Telegram message carries either the fresh ReplyKeyboardMarkup for the current step
//     or an explicit { remove_keyboard: true } (staff replies, safety 112, sick, hold/handoff, STOP).
//   - Home carries <= 6 existing topics only; Back, Main menu, and Talk to a person remain available.
//   - Localization: approved EN labels only (zero machine-invented native copy; gap reported explicitly).
//   - Legacy inline callback signing/verification remains strictly fail-closed for pre-upgrade inline messages.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Environment } from "../../core/persistence/database.ts";
import { APPROVED_CLARIFYING_CARDS, APPROVED_INTAKE_CARDS } from "../../core/intake/intake-cards.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  CORRECTION_HANDOFF_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  HUMAN_HANDOFF_NOTICE_TEXT,
  NEW_CASE_NOTICE_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../../core/policy/policy-engine.ts";

export const TELEGRAM_CALLBACK_MAX_BYTES = 64;
export const TELEGRAM_CALLBACK_DEFAULT_TTL_SECONDS = 15 * 60; // 15 minutes (matches INTAKE_TIMEOUT_MS)
export const TELEGRAM_MAX_BUTTONS_PER_ROW = 3;
export const TELEGRAM_HOME_MAX_TOPICS = 6;
export const TELEGRAM_DOUBLE_TAP_WINDOW_MS = 5_000;
export const TELEGRAM_INPUT_PLACEHOLDER = "Tap a button or type your question";

export interface TelegramReplyKeyboardButton {
  text: string;
}

export interface TelegramReplyKeyboardMarkup {
  keyboard: TelegramReplyKeyboardButton[][];
  resize_keyboard: true;
  one_time_keyboard?: boolean;
  is_persistent?: boolean;
  input_field_placeholder?: string;
}

export interface TelegramReplyKeyboardRemove {
  remove_keyboard: true;
}

export type TelegramOutboundReplyMarkup =
  | TelegramReplyKeyboardMarkup
  | TelegramReplyKeyboardRemove
  | TelegramInlineKeyboardMarkup;

export interface TelegramBotCommandDef {
  readonly command: string;
  readonly description: string;
}

/** Canonical Telegram Menu button commands registered via setMyCommands + setChatMenuButton. */
export const TELEGRAM_BOT_COMMANDS: readonly TelegramBotCommandDef[] = [
  { command: "menu", description: "Show main help topics" },
  { command: "human", description: "Talk to a colleague" },
  { command: "language", description: "Language information" },
  { command: "status", description: "Check your current request status" },
];

export const TELEGRAM_MAIN_MENU_TEXT =
  "Choose a topic below or write your question in one sentence. Tap Talk to a person anytime.";

export const TELEGRAM_STALE_CHOICE_TEXT =
  "That choice is no longer active. Choose a topic below or write your question in one sentence.";

export const TELEGRAM_LANGUAGE_NOTICE_TEXT =
  "Automated answers are currently in English only. A coordinator will help you in your language. Write your question here or tap Talk to a person.";

export const TELEGRAM_LOCALIZATION_GAP_LOCALES = ["nl", "pl", "ro", "lv"] as const;

const CALLBACK_VERSION = "wd1";
const SIGNATURE_HEX_LEN = 20; // 80-bit truncated HMAC tag, keeps callback_data <= 44 bytes

export interface TelegramInlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramCallbackScope {
  environment: Environment;
  inboxId: string;
  workerRef: string;
  conversationId: string;
}

export type TelegramButtonAction =
  // Main Menu (6 buttons: 2 rows x 3)
  | "m_pay"
  | "m_sick"
  | "m_housing"
  | "m_transport"
  | "m_contract"
  | "m_human"
  // Clarifying Intake: General
  | "c_gen_pay"
  | "c_gen_hsg"
  | "c_gen_tr"
  | "c_gen_sch"
  // Clarifying Intake: Pay
  | "c_pay_day"
  | "c_pay_slip"
  | "c_pay_hol"
  | "c_pay_tax"
  // Clarifying Intake: Housing
  | "c_hsg_in"
  | "c_hsg_keys"
  | "c_hsg_fix"
  // Clarifying Intake: Transport
  | "c_tr_work"
  | "c_tr_miss"
  // Clarifying Intake: Schedule
  | "c_sch_day1"
  | "c_sch_shift"
  // Clarifying Intake: Shared Escape Hatches
  | "c_other"
  | "c_human"
  // After FAQ Reply (2 buttons: 1 row x 2)
  | "faq_solved"
  | "faq_human";

export type TelegramButtonResolution =
  | { kind: "faq_solved"; label: string; ackText: string; closingText: string }
  | { kind: "route_text"; label: string; text: string; ackText: string };

interface ButtonActionSpec {
  readonly resolution: TelegramButtonResolution;
}

export const TELEGRAM_FAQ_SOLVED_CLOSING_TEXT =
  "Glad that helped. Send a message anytime if you need more help.";

export const APPROVED_TELEGRAM_CALLBACK_ACKS = {
  solved: "Marked as solved. Send a message anytime if you need more help.",
  expired: "This button has expired. Send a text message anytime and we will help.",
  takeover: "A colleague is handling this chat. Please send a text message here.",
  already_handled: "Already handled. Send a text message anytime if you need more help.",
} as const;

const TELEGRAM_EDIT_MESSAGE_MAX_CHARS = 4096;

/**
 * Formats the edited original Telegram bot message text by appending "Selected: <label>"
 * cleanly without duplicating an existing selection suffix or exceeding Telegram's 4096-char cap.
 * Returns null when no original message text is available (caller falls back to clearing markup only).
 */
export function formatSelectedButtonMessageText(originalText: unknown, label: string): string | null {
  if (typeof originalText !== "string") return null;
  const base = originalText.trim();
  const cleanLabel = label.trim();
  if (!base || !cleanLabel) return null;
  if (/\nSelected:\s+\S/u.test(base)) {
    return base.slice(0, TELEGRAM_EDIT_MESSAGE_MAX_CHARS);
  }
  const suffix = `\n\nSelected: ${cleanLabel}`;
  if (base.length + suffix.length <= TELEGRAM_EDIT_MESSAGE_MAX_CHARS) {
    return `${base}${suffix}`;
  }
  const maxBaseLen = Math.max(0, TELEGRAM_EDIT_MESSAGE_MAX_CHARS - suffix.length - 3);
  return `${base.slice(0, maxBaseLen)}...${suffix}`;
}

const ACTION_SPECS: Readonly<Record<TelegramButtonAction, ButtonActionSpec>> = {
  // Main Menu
  m_pay: {
    resolution: { kind: "route_text", label: "Pay", text: "I have a question about pay", ackText: "Pay selected." },
  },
  m_sick: {
    resolution: { kind: "route_text", label: "Sick", text: "I am sick", ackText: "Sick report received." },
  },
  m_housing: {
    resolution: {
      kind: "route_text",
      label: "Housing",
      text: "I have a question about housing",
      ackText: "Housing selected.",
    },
  },
  m_transport: {
    resolution: {
      kind: "route_text",
      label: "Transport",
      text: "I have a question about transport",
      ackText: "Transport selected.",
    },
  },
  m_contract: {
    resolution: {
      kind: "route_text",
      label: "Contract",
      text: "I have a question about my contract",
      ackText: "Contract selected.",
    },
  },
  m_human: {
    resolution: { kind: "route_text", label: "Human", text: "human", ackText: "Connecting to a colleague." },
  },

  // Clarifying: General
  c_gen_pay: {
    resolution: { kind: "route_text", label: "Pay", text: "I have a question about pay", ackText: "Pay selected." },
  },
  c_gen_hsg: {
    resolution: {
      kind: "route_text",
      label: "Housing",
      text: "I have a question about housing",
      ackText: "Housing selected.",
    },
  },
  c_gen_tr: {
    resolution: {
      kind: "route_text",
      label: "Transport",
      text: "I have a question about transport",
      ackText: "Transport selected.",
    },
  },
  c_gen_sch: {
    resolution: {
      kind: "route_text",
      label: "Schedule",
      text: "I have a question about my schedule",
      ackText: "Schedule selected.",
    },
  },

  // Clarifying: Pay (exact approved FAQ aliases)
  c_pay_day: {
    resolution: { kind: "route_text", label: "Pay day", text: "when do I get paid", ackText: "Pay day selected." },
  },
  c_pay_slip: {
    resolution: { kind: "route_text", label: "Payslip", text: "where is my payslip", ackText: "Payslip selected." },
  },
  c_pay_hol: {
    resolution: { kind: "route_text", label: "Holiday pay", text: "holiday pay", ackText: "Holiday pay selected." },
  },
  c_pay_tax: {
    resolution: { kind: "route_text", label: "Tax discount", text: "tax discount", ackText: "Tax discount selected." },
  },

  // Clarifying: Housing
  c_hsg_in: {
    resolution: {
      kind: "route_text",
      label: "Check-in",
      text: "housing check in time",
      ackText: "Check-in selected.",
    },
  },
  c_hsg_keys: {
    resolution: {
      kind: "route_text",
      label: "Keys / access",
      text: "I need help with housing keys or access",
      ackText: "Keys / access selected.",
    },
  },
  c_hsg_fix: {
    resolution: {
      kind: "route_text",
      label: "Repair",
      text: "I need help with a housing repair",
      ackText: "Repair selected.",
    },
  },

  // Clarifying: Transport
  c_tr_work: {
    resolution: {
      kind: "route_text",
      label: "Get to work",
      text: "I have a question about getting to work",
      ackText: "Get to work selected.",
    },
  },
  c_tr_miss: {
    resolution: {
      kind: "route_text",
      label: "Missed pickup",
      text: "pickup has not arrived",
      ackText: "Missed pickup selected.",
    },
  },

  // Clarifying: Schedule
  c_sch_day1: {
    resolution: {
      kind: "route_text",
      label: "First day",
      text: "what to bring first day",
      ackText: "First day selected.",
    },
  },
  c_sch_shift: {
    resolution: {
      kind: "route_text",
      label: "Shifts / time off",
      text: "I have a question about shifts or time off",
      ackText: "Shifts / time off selected.",
    },
  },

  // Clarifying: Shared
  c_other: {
    resolution: {
      kind: "route_text",
      label: "Other",
      text: "My question is about something else",
      ackText: "Other selected.",
    },
  },
  c_human: {
    resolution: { kind: "route_text", label: "Human", text: "human", ackText: "Connecting to a colleague." },
  },

  // After FAQ
  faq_solved: {
    resolution: {
      kind: "faq_solved",
      label: "Solved",
      ackText: APPROVED_TELEGRAM_CALLBACK_ACKS.solved,
      closingText: TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
    },
  },
  faq_human: {
    resolution: {
      kind: "route_text",
      label: "Still need human",
      text: "human",
      ackText: "Connecting to a colleague.",
    },
  },
};

const VALID_ACTIONS = new Set<string>(Object.keys(ACTION_SPECS));

export function isTelegramButtonAction(value: string): value is TelegramButtonAction {
  return VALID_ACTIONS.has(value);
}

export function resolveTelegramButtonAction(action: TelegramButtonAction): TelegramButtonResolution {
  return ACTION_SPECS[action].resolution;
}

/**
 * Derives a dedicated callback signing key from existing Telegram adapter secrets
 * so zero new env vars are required and signing material is domain-separated.
 */
export function deriveTelegramCallbackSecret(webhookSecret: string, workerRefSalt: string): string {
  return createHmac("sha256", webhookSecret)
    .update(`tg_cb_key_v1|${workerRefSalt}`)
    .digest("hex");
}

function computeCallbackSignature(
  signingSecret: string,
  scope: TelegramCallbackScope,
  action: TelegramButtonAction,
  ts36: string,
): string {
  const payload = `${CALLBACK_VERSION}|${scope.environment}|${scope.inboxId}|${scope.workerRef}|${scope.conversationId}|${action}|${ts36}`;
  return createHmac("sha256", signingSecret)
    .update(payload)
    .digest("hex")
    .slice(0, SIGNATURE_HEX_LEN);
}

export function signTelegramCallbackData(input: {
  signingSecret: string;
  scope: TelegramCallbackScope;
  action: TelegramButtonAction;
  issuedAt: Date;
}): string {
  const issuedSec = Math.max(0, Math.floor(input.issuedAt.getTime() / 1000));
  const ts36 = issuedSec.toString(36);
  const sig = computeCallbackSignature(input.signingSecret, input.scope, input.action, ts36);
  const data = `${CALLBACK_VERSION}:${input.action}:${ts36}:${sig}`;
  if (Buffer.byteLength(data, "utf8") > TELEGRAM_CALLBACK_MAX_BYTES) {
    throw new Error("telegram_callback_data_exceeds_64_bytes");
  }
  return data;
}

export type CallbackVerifyResult =
  | { ok: true; action: TelegramButtonAction; issuedAtSec: number }
  | { ok: false; reason: "malformed" | "invalid_signature" | "expired" };

const TS36_PATTERN = /^[0-9a-z]{1,12}$/;
const SIG_HEX_PATTERN = new RegExp(`^[0-9a-f]{${SIGNATURE_HEX_LEN}}$`);

/**
 * Verifies signed callback_data strictly against (environment, inboxId, workerRef, conversationId).
 * Checks HMAC signature (timingSafeEqual) BEFORE expiry so tampered/wrong-scope payloads
 * are never confused with legitimately expired buttons.
 */
export function verifyTelegramCallbackData(input: {
  raw: unknown;
  signingSecret: string;
  scope: TelegramCallbackScope;
  now: Date;
  ttlSeconds?: number;
}): CallbackVerifyResult {
  if (typeof input.raw !== "string") return { ok: false, reason: "malformed" };
  if (input.raw.length === 0 || Buffer.byteLength(input.raw, "utf8") > TELEGRAM_CALLBACK_MAX_BYTES) {
    return { ok: false, reason: "malformed" };
  }
  const parts = input.raw.split(":");
  if (parts.length !== 4) return { ok: false, reason: "malformed" };
  const [version, action, ts36, sig] = parts;
  if (version !== CALLBACK_VERSION) return { ok: false, reason: "malformed" };
  if (!action || !isTelegramButtonAction(action)) return { ok: false, reason: "malformed" };
  if (!ts36 || !TS36_PATTERN.test(ts36)) return { ok: false, reason: "malformed" };
  if (!sig || !SIG_HEX_PATTERN.test(sig)) return { ok: false, reason: "malformed" };

  const expected = computeCallbackSignature(input.signingSecret, input.scope, action, ts36);
  const actualBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return { ok: false, reason: "invalid_signature" };
  }

  const issuedAtSec = Number.parseInt(ts36, 36);
  if (!Number.isSafeInteger(issuedAtSec) || issuedAtSec < 0) {
    return { ok: false, reason: "malformed" };
  }
  const nowSec = Math.floor(input.now.getTime() / 1000);
  const ttl = input.ttlSeconds ?? TELEGRAM_CALLBACK_DEFAULT_TTL_SECONDS;
  // Reject buttons older than TTL or more than 60s in the future (clock skew guard).
  if (nowSec - issuedAtSec > ttl || issuedAtSec - nowSec > 60) {
    return { ok: false, reason: "expired" };
  }

  return { ok: true, action, issuedAtSec };
}

interface ButtonSpecRowItem {
  readonly label: string;
  readonly action: TelegramButtonAction;
}

function buildKeyboardFromRows(
  rows: readonly (readonly ButtonSpecRowItem[])[],
  ctx: { signingSecret: string; scope: TelegramCallbackScope; issuedAt: Date },
): TelegramInlineKeyboardMarkup {
  const inline_keyboard = rows.map((row) => {
    if (row.length === 0 || row.length > TELEGRAM_MAX_BUTTONS_PER_ROW) {
      throw new Error(`telegram_keyboard_row_exceeds_max_${TELEGRAM_MAX_BUTTONS_PER_ROW}`);
    }
    return row.map((item) => ({
      text: item.label,
      callback_data: signTelegramCallbackData({
        signingSecret: ctx.signingSecret,
        scope: ctx.scope,
        action: item.action,
        issuedAt: ctx.issuedAt,
      }),
    }));
  });
  return { inline_keyboard };
}

const MAIN_MENU_ROWS: readonly (readonly ButtonSpecRowItem[])[] = [
  [
    { label: "Pay", action: "m_pay" },
    { label: "Sick", action: "m_sick" },
    { label: "Housing", action: "m_housing" },
  ],
  [
    { label: "Transport", action: "m_transport" },
    { label: "Contract", action: "m_contract" },
    { label: "Human", action: "m_human" },
  ],
];

const AFTER_FAQ_ROWS: readonly (readonly ButtonSpecRowItem[])[] = [
  [
    { label: "Solved", action: "faq_solved" },
    { label: "Still need human", action: "faq_human" },
  ],
];

export type ClarifyingKeyboardCardId =
  | "INTAKE-CLARIFY-GENERAL-V1"
  | "INTAKE-CLARIFY-PAY-V1"
  | "INTAKE-CLARIFY-HOUSING-V1"
  | "INTAKE-CLARIFY-TRANSPORT-V1"
  | "INTAKE-CLARIFY-SCHEDULE-V1";

const CLARIFYING_ROWS_BY_CARD_ID: Readonly<
  Record<ClarifyingKeyboardCardId, readonly (readonly ButtonSpecRowItem[])[]>
> = {
  "INTAKE-CLARIFY-GENERAL-V1": [
    [
      { label: "Pay", action: "c_gen_pay" },
      { label: "Housing", action: "c_gen_hsg" },
      { label: "Transport", action: "c_gen_tr" },
    ],
    [
      { label: "Schedule", action: "c_gen_sch" },
      { label: "Other", action: "c_other" },
      { label: "Human", action: "c_human" },
    ],
  ],
  "INTAKE-CLARIFY-PAY-V1": [
    [
      { label: "Pay day", action: "c_pay_day" },
      { label: "Payslip", action: "c_pay_slip" },
      { label: "Holiday pay", action: "c_pay_hol" },
    ],
    [
      { label: "Tax discount", action: "c_pay_tax" },
      { label: "Other", action: "c_other" },
      { label: "Human", action: "c_human" },
    ],
  ],
  "INTAKE-CLARIFY-HOUSING-V1": [
    [
      { label: "Check-in", action: "c_hsg_in" },
      { label: "Keys / access", action: "c_hsg_keys" },
      { label: "Repair", action: "c_hsg_fix" },
    ],
    [
      { label: "Other", action: "c_other" },
      { label: "Human", action: "c_human" },
    ],
  ],
  "INTAKE-CLARIFY-TRANSPORT-V1": [
    [
      { label: "Get to work", action: "c_tr_work" },
      { label: "Missed pickup", action: "c_tr_miss" },
    ],
    [
      { label: "Other", action: "c_other" },
      { label: "Human", action: "c_human" },
    ],
  ],
  "INTAKE-CLARIFY-SCHEDULE-V1": [
    [
      { label: "First day", action: "c_sch_day1" },
      { label: "Shifts / time off", action: "c_sch_shift" },
    ],
    [
      { label: "Other", action: "c_other" },
      { label: "Human", action: "c_human" },
    ],
  ],
};

// Map exact approved clarifying prompts (+ SUP-11 general intake prompt) to their keyboard card ID.
const CLARIFYING_PROMPT_MAP: ReadonlyMap<string, ClarifyingKeyboardCardId> = (() => {
  const map = new Map<string, ClarifyingKeyboardCardId>();
  for (const card of APPROVED_CLARIFYING_CARDS) {
    const id = card.card_id as ClarifyingKeyboardCardId;
    if (id in CLARIFYING_ROWS_BY_CARD_ID) {
      for (const q of card.questions) {
        map.set(q.prompt.trim(), id);
      }
    }
  }
  const generalIntake = APPROVED_INTAKE_CARDS.find((c) => c.card_id === "INTAKE-GENERAL-V1");
  if (generalIntake) {
    for (const q of generalIntake.questions) {
      map.set(q.prompt.trim(), "INTAKE-CLARIFY-GENERAL-V1");
    }
  }
  return map;
})();

export function resolveClarifyingCardIdFromPrompt(text: string): ClarifyingKeyboardCardId | null {
  return CLARIFYING_PROMPT_MAP.get(text.trim()) ?? null;
}

export function buildMainMenuKeyboard(ctx: {
  signingSecret: string;
  scope: TelegramCallbackScope;
  issuedAt: Date;
}): TelegramInlineKeyboardMarkup {
  return buildKeyboardFromRows(MAIN_MENU_ROWS, ctx);
}

export function buildAfterFaqKeyboard(ctx: {
  signingSecret: string;
  scope: TelegramCallbackScope;
  issuedAt: Date;
}): TelegramInlineKeyboardMarkup {
  return buildKeyboardFromRows(AFTER_FAQ_ROWS, ctx);
}

export function buildClarifyingKeyboard(
  cardId: ClarifyingKeyboardCardId,
  ctx: {
    signingSecret: string;
    scope: TelegramCallbackScope;
    issuedAt: Date;
  },
): TelegramInlineKeyboardMarkup {
  return buildKeyboardFromRows(CLARIFYING_ROWS_BY_CARD_ID[cardId], ctx);
}

/**
 * Resolves the appropriate Telegram inline keyboard for an outbound Telegram message,
 * or undefined when no buttons should be attached (staff replies, safety/112, sick, opt-out, plain hold notices).
 */
export function buildTelegramInlineKeyboardForOutbound(input: {
  signingSecret: string;
  scope: TelegramCallbackScope;
  kind: string;
  idempotencyKey: string;
  text: string;
  issuedAt: Date;
}): TelegramInlineKeyboardMarkup | undefined {
  const ctx = {
    signingSecret: input.signingSecret,
    scope: input.scope,
    issuedAt: input.issuedAt,
  };
  if (input.kind === "faq") {
    return buildAfterFaqKeyboard(ctx);
  }
  if (input.kind === "follow_up" || input.kind === "acknowledgment") {
    if (input.idempotencyKey.startsWith("tg:disclosure:")) {
      return buildMainMenuKeyboard(ctx);
    }
    const clarifyCardId = resolveClarifyingCardIdFromPrompt(input.text);
    if (clarifyCardId) {
      return buildClarifyingKeyboard(clarifyCardId, ctx);
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Reply-Keyboard Layouts (Spec 006 Slice 6B FR-023 — Worker-Facing UX)
// ---------------------------------------------------------------------------

export const REPLY_BTN = {
  // Home (max 6 existing topics/actions only)
  pay: "💰 Pay",
  sick: "🤒 Sick",
  housing: "🏠 Housing",
  transport: "🚌 Transport",
  contract: "📄 Contract",
  human: "👤 Talk to a person",
  // Clarifying: General
  schedule: "🗓️ Schedule",
  other: "❓ Other",
  // Clarifying: Pay
  pay_day: "📅 Pay day",
  payslip: "🧾 Payslip",
  holiday_pay: "🌴 Holiday pay",
  tax_discount: "🏷️ Tax discount",
  // Clarifying: Housing
  check_in: "🔑 Check-in",
  keys_access: "🚪 Keys / access",
  repair: "🔧 Repair",
  // Clarifying: Transport
  get_to_work: "🚌 Get to work",
  missed_pickup: "⏰ Missed pickup",
  // Clarifying: Schedule
  first_day: "🎒 First day",
  shifts_time_off: "🗓️ Shifts / time off",
  // After FAQ
  solved: "✅ Solved",
  wrong_answer: "❌ Wrong answer",
  // Operational Intake: INTAKE-PPE-V1 steps 1..3 (FR-013, FR-023)
  ppe_shoes: "🥾 Safety shoes",
  ppe_helmet: "🪖 Helmet",
  ppe_gloves: "🧤 Gloves",
  ppe_vest: "🦺 High-vis vest",
  ppe_size_s: "📏 S",
  ppe_size_m: "📏 M",
  ppe_size_l: "📏 L",
  ppe_size_xl: "📏 XL",
  ppe_today: "📅 Today",
  ppe_tomorrow: "📅 Tomorrow",
  ppe_next_shift: "📅 Next shift",
  // Navigation (always available on sub-screens)
  back: "⬅️ Back",
  main_menu: "🏠 Main menu",
} as const;

function makeReplyKeyboard(rows: readonly (readonly string[])[]): TelegramReplyKeyboardMarkup {
  const keyboard = rows.map((row) => {
    if (row.length === 0 || row.length > TELEGRAM_MAX_BUTTONS_PER_ROW) {
      throw new Error(`telegram_reply_keyboard_row_exceeds_max_${TELEGRAM_MAX_BUTTONS_PER_ROW}`);
    }
    return row.map((text) => ({ text }));
  });
  return {
    keyboard,
    resize_keyboard: true,
    one_time_keyboard: false,
    is_persistent: true,
    input_field_placeholder: TELEGRAM_INPUT_PLACEHOLDER,
  };
}

export function buildRemoveReplyKeyboard(): TelegramReplyKeyboardRemove {
  return { remove_keyboard: true };
}

export function buildMainMenuReplyKeyboard(): TelegramReplyKeyboardMarkup {
  return makeReplyKeyboard([
    [REPLY_BTN.pay, REPLY_BTN.sick, REPLY_BTN.housing],
    [REPLY_BTN.transport, REPLY_BTN.contract, REPLY_BTN.human],
  ]);
}

export function buildAfterFaqReplyKeyboard(): TelegramReplyKeyboardMarkup {
  return makeReplyKeyboard([
    [REPLY_BTN.solved, REPLY_BTN.wrong_answer],
    [REPLY_BTN.back, REPLY_BTN.main_menu, REPLY_BTN.human],
  ]);
}

const CLARIFYING_REPLY_ROWS_BY_CARD_ID: Readonly<
  Record<ClarifyingKeyboardCardId, readonly (readonly string[])[]>
> = {
  "INTAKE-CLARIFY-GENERAL-V1": [
    [REPLY_BTN.pay, REPLY_BTN.housing, REPLY_BTN.transport],
    [REPLY_BTN.schedule, REPLY_BTN.other],
    [REPLY_BTN.back, REPLY_BTN.main_menu, REPLY_BTN.human],
  ],
  "INTAKE-CLARIFY-PAY-V1": [
    [REPLY_BTN.pay_day, REPLY_BTN.payslip],
    [REPLY_BTN.holiday_pay, REPLY_BTN.tax_discount],
    [REPLY_BTN.other, REPLY_BTN.human],
    [REPLY_BTN.back, REPLY_BTN.main_menu],
  ],
  "INTAKE-CLARIFY-HOUSING-V1": [
    [REPLY_BTN.check_in, REPLY_BTN.keys_access],
    [REPLY_BTN.repair, REPLY_BTN.other],
    [REPLY_BTN.back, REPLY_BTN.main_menu, REPLY_BTN.human],
  ],
  "INTAKE-CLARIFY-TRANSPORT-V1": [
    [REPLY_BTN.get_to_work, REPLY_BTN.missed_pickup],
    [REPLY_BTN.other, REPLY_BTN.human],
    [REPLY_BTN.back, REPLY_BTN.main_menu],
  ],
  "INTAKE-CLARIFY-SCHEDULE-V1": [
    [REPLY_BTN.first_day, REPLY_BTN.shifts_time_off],
    [REPLY_BTN.other, REPLY_BTN.human],
    [REPLY_BTN.back, REPLY_BTN.main_menu],
  ],
};

export function buildClarifyingReplyKeyboard(cardId: ClarifyingKeyboardCardId): TelegramReplyKeyboardMarkup {
  return makeReplyKeyboard(CLARIFYING_REPLY_ROWS_BY_CARD_ID[cardId]);
}

const INTAKE_STEP_REPLY_ROWS: Readonly<Record<string, Readonly<Record<number, readonly (readonly string[])[]>>>> = {
  "INTAKE-PPE-V1": {
    1: [
      [REPLY_BTN.ppe_shoes, REPLY_BTN.ppe_helmet],
      [REPLY_BTN.ppe_gloves, REPLY_BTN.ppe_vest],
      [REPLY_BTN.other, REPLY_BTN.human],
      [REPLY_BTN.back, REPLY_BTN.main_menu],
    ],
    2: [
      [REPLY_BTN.ppe_size_s, REPLY_BTN.ppe_size_m, REPLY_BTN.ppe_size_l],
      [REPLY_BTN.ppe_size_xl, REPLY_BTN.other],
      [REPLY_BTN.back, REPLY_BTN.main_menu, REPLY_BTN.human],
    ],
    3: [
      [REPLY_BTN.ppe_today, REPLY_BTN.ppe_tomorrow],
      [REPLY_BTN.ppe_next_shift, REPLY_BTN.other],
      [REPLY_BTN.back, REPLY_BTN.main_menu, REPLY_BTN.human],
    ],
  },
};

/**
 * Builds the worker-facing Telegram ReplyKeyboardMarkup for a specific operational intake
 * (card_id, step) (Spec 006 Slice 6C FR-013 + FR-023 reply-keyboard worker-message steps).
 */
export function buildIntakeStepReplyKeyboard(cardId: string, step: number): TelegramReplyKeyboardMarkup | null {
  const rows = INTAKE_STEP_REPLY_ROWS[cardId]?.[step];
  if (!rows) return null;
  return makeReplyKeyboard(rows);
}

/**
 * Matches an outbound approved operational intake prompt back to its exact (card_id, step, totalSteps).
 */
export function resolveIntakeStepFromPrompt(
  text: string,
): { cardId: string; step: number; totalSteps: number } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  for (const card of APPROVED_INTAKE_CARDS) {
    for (const q of card.questions) {
      if (q.prompt.trim() === trimmed) {
        return { cardId: card.card_id, step: q.step, totalSteps: card.questions.length };
      }
    }
  }
  return null;
}

/**
 * Resolves the fresh ReplyKeyboardMarkup or explicit ReplyKeyboardRemove for EVERY outbound
 * Telegram message (never leaves a stale keyboard attached).
 */
export function buildTelegramReplyMarkupForOutbound(input: {
  kind: string;
  idempotencyKey: string;
  text: string;
  faqCardId?: string | null;
}): TelegramReplyKeyboardMarkup | TelegramReplyKeyboardRemove {
  if (input.kind === "human" || input.kind === "safety") {
    return buildRemoveReplyKeyboard();
  }
  if (input.idempotencyKey.startsWith("tg:optout:")) {
    return buildRemoveReplyKeyboard();
  }
  if (input.kind === "faq") {
    if (input.faqCardId === "FAQ-WELCOME") {
      return buildMainMenuReplyKeyboard();
    }
    return buildAfterFaqReplyKeyboard();
  }
  if (input.kind === "follow_up" || input.kind === "acknowledgment") {
    if (
      input.idempotencyKey.startsWith("tg:disclosure:") ||
      input.idempotencyKey.startsWith("tg:menu:") ||
      input.idempotencyKey.startsWith("tg:cb_solved:") ||
      input.idempotencyKey.startsWith("tg:lang:") ||
      input.idempotencyKey.startsWith("tg:stale:") ||
      input.idempotencyKey.startsWith("tg:status:idle:")
    ) {
      return buildMainMenuReplyKeyboard();
    }
    const clarifyCardId = resolveClarifyingCardIdFromPrompt(input.text);
    if (clarifyCardId) {
      return buildClarifyingReplyKeyboard(clarifyCardId);
    }
    const intakeStep = resolveIntakeStepFromPrompt(input.text);
    if (intakeStep) {
      const stepKb = buildIntakeStepReplyKeyboard(intakeStep.cardId, intakeStep.step);
      if (stepKb) return stepKb;
    }
  }
  return buildRemoveReplyKeyboard();
}

// ---------------------------------------------------------------------------
// Typed / Reply-Button Equivalence & Menu Command Normalization
// ---------------------------------------------------------------------------

export type TelegramWorkerChoiceResolution =
  | { kind: "nav_back"; buttonKey: "nav_back" }
  | { kind: "nav_menu"; buttonKey: "nav_menu" }
  | { kind: "cmd_language"; buttonKey: "cmd_language" }
  | { kind: "cmd_status"; buttonKey: "cmd_status" }
  | { kind: "faq_solved"; buttonKey: "faq_solved" }
  | { kind: "other_choice"; buttonKey: "other_choice"; routingText: string }
  | { kind: "route_text"; buttonKey: string; routingText: string; allowDoubleTapBypass?: boolean };

function normalizeChoiceKey(raw: string): string {
  return raw
    .trim()
    // Strip leading emojis / pictographs / variation selectors so typed "Pay day" === tapped "📅 Pay day".
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function matchSlashCommand(raw: string, cmd: string): boolean {
  const re = new RegExp(`^\\/${cmd}(?:@[a-z0-9_]+)?(?:\\s|$)`, "i");
  return re.test(raw.trim());
}

const CHOICE_LOOKUP: Readonly<Record<string, TelegramWorkerChoiceResolution>> = {
  // Navigation
  "back": { kind: "nav_back", buttonKey: "nav_back" },
  "main menu": { kind: "nav_menu", buttonKey: "nav_menu" },
  "menu": { kind: "nav_menu", buttonKey: "nav_menu" },
  // After FAQ
  "solved": { kind: "faq_solved", buttonKey: "faq_solved" },
  "wrong answer": { kind: "route_text", buttonKey: "wrong_answer", routingText: "wrong answer" },
  // Human escape
  "talk to a person": { kind: "route_text", buttonKey: "human", routingText: "human" },
  "still need human": { kind: "route_text", buttonKey: "human", routingText: "human" },
  "human": { kind: "route_text", buttonKey: "human", routingText: "human" },
  // Home topics
  "pay": { kind: "route_text", buttonKey: "m_pay", routingText: "I have a question about pay" },
  "sick": { kind: "route_text", buttonKey: "m_sick", routingText: "I am sick", allowDoubleTapBypass: true },
  "housing": { kind: "route_text", buttonKey: "m_housing", routingText: "I have a question about housing" },
  "transport": { kind: "route_text", buttonKey: "m_transport", routingText: "I have a question about transport" },
  "contract": { kind: "route_text", buttonKey: "m_contract", routingText: "I have a question about my contract" },
  "schedule": { kind: "route_text", buttonKey: "c_gen_sch", routingText: "I have a question about my schedule" },
  // Pay sub-choices (exact approved FAQ aliases)
  "pay day": { kind: "route_text", buttonKey: "c_pay_day", routingText: "when do I get paid" },
  "payday": { kind: "route_text", buttonKey: "c_pay_day", routingText: "when do I get paid" },
  "payslip": { kind: "route_text", buttonKey: "c_pay_slip", routingText: "where is my payslip" },
  "holiday pay": { kind: "route_text", buttonKey: "c_pay_hol", routingText: "holiday pay" },
  "tax discount": { kind: "route_text", buttonKey: "c_pay_tax", routingText: "tax discount" },
  // Housing sub-choices
  "check-in": { kind: "route_text", buttonKey: "c_hsg_in", routingText: "housing check in time" },
  "check in": { kind: "route_text", buttonKey: "c_hsg_in", routingText: "housing check in time" },
  "keys / access": { kind: "route_text", buttonKey: "c_hsg_keys", routingText: "I need help with housing keys or access" },
  "repair": { kind: "route_text", buttonKey: "c_hsg_fix", routingText: "I need help with a housing repair" },
  // Transport sub-choices
  "get to work": { kind: "route_text", buttonKey: "c_tr_work", routingText: "I have a question about getting to work" },
  "missed pickup": { kind: "route_text", buttonKey: "c_tr_miss", routingText: "pickup has not arrived" },
  // Schedule sub-choices
  "first day": { kind: "route_text", buttonKey: "c_sch_day1", routingText: "what to bring first day" },
  "shifts / time off": { kind: "route_text", buttonKey: "c_sch_shift", routingText: "I have a question about shifts or time off" },
  // Other (context-checked in ingress)
  "other": { kind: "other_choice", buttonKey: "other_choice", routingText: "My question is about something else" },
};

/**
 * Resolves a Telegram Menu slash command or reply-keyboard/typed button choice cleanly
 * with exact typed/button equivalence. Returns null for normal free-text messages.
 */
export function resolveTelegramWorkerChoice(rawText: string): TelegramWorkerChoiceResolution | null {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) return null;
  if (matchSlashCommand(trimmed, "menu")) return { kind: "nav_menu", buttonKey: "nav_menu" };
  if (matchSlashCommand(trimmed, "human")) return { kind: "route_text", buttonKey: "human", routingText: "human" };
  if (matchSlashCommand(trimmed, "language")) return { kind: "cmd_language", buttonKey: "cmd_language" };
  if (matchSlashCommand(trimmed, "status")) return { kind: "cmd_status", buttonKey: "cmd_status" };

  const key = normalizeChoiceKey(trimmed);
  if (!key) return null;
  return CHOICE_LOOKUP[key] ?? null;
}

// ---------------------------------------------------------------------------
// Scannable Low-Literacy Telegram HTML Formatting (Adapter Boundary Only)
// ---------------------------------------------------------------------------

export interface FormattedTelegramMessage {
  text: string;
  parse_mode?: "HTML";
}

function escapeTelegramHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Highlights ONLY concrete date/time/amount/emergency/core-action tokens inside already-escaped text.
 * Never bolds whole paragraphs and never invents any new facts or policy.
 */
function emphasizeKeyTokens(escaped: string): string {
  return escaped
    .replace(/\b(\d{1,2}:\d{2})\b/g, "<b>$1</b>")
    .replace(/\b(112)\b/g, "<b>$1</b>")
    .replace(/\b(STOP)\b/g, "<b>$1</b>")
    .replace(/\b(Talk to a person)\b/g, "<b>$1</b>")
    .replace(/(€\s?\d+(?:[.,]\d{1,2})?)/g, "<b>$1</b>");
}

/** Deterministic hero headings keyed strictly by approved FAQ card_id (all 9 EN cards + sick procedure, F4). */
export const FAQ_HERO_BY_CARD_ID: Readonly<Record<string, string>> = {
  "FAQ-WELCOME": "👋 <b>Welcome</b>",
  "FAQ-PAY-DAY": "📅 <b>Pay day</b>",
  "FAQ-PAYSLIP-LOCATION": "🧾 <b>Payslip</b>",
  "FAQ-VAKANTIEGELD": "🌴 <b>Holiday pay</b>",
  "FAQ-LOONHEFFINGSKORTING": "🏷️ <b>Tax discount</b>",
  "FAQ-RESERVERINGEN": "💰 <b>Saved-up pay</b>",
  "FAQ-FIRST-DAY": "🎒 <b>First day</b>",
  "FAQ-BSN": "🪪 <b>BSN number</b>",
  "FAQ-HOUSING-CHECKIN": "🔑 <b>Housing check-in</b>",
  "FAQ-SICK-PROCEDURE": "🤒 <b>Sick leave procedure</b>",
};

function resolveHeroLine(input: { text: string; kind: string; idempotencyKey: string; faqCardId?: string | null }): string | null {
  const t = input.text.trim();
  const key = input.idempotencyKey;
  if (input.kind === "safety" || t === SAFETY_112_NOTICE_TEXT) {
    return "🚨 <b>Emergency — Call 112 now</b>";
  }
  if (key.startsWith("tg:disclosure:")) {
    return "👋 <b>Flextalent4U Worker Help</b>";
  }
  if (key.startsWith("tg:menu:")) {
    return "🏠 <b>Main menu</b>";
  }
  if (key.startsWith("tg:cb_solved:")) {
    return "✅ <b>Marked as solved</b>";
  }
  if (key.startsWith("tg:status:")) {
    return "📋 <b>Request status</b>";
  }
  if (key.startsWith("tg:lang:")) {
    return "🌐 <b>Language</b>";
  }
  if (key.startsWith("tg:stale:")) {
    return "ℹ️ <b>Old choice</b>";
  }
  if (input.kind === "faq") {
    const cardId = typeof input.faqCardId === "string" ? input.faqCardId.trim() : "";
    if (cardId && cardId in FAQ_HERO_BY_CARD_ID) {
      return FAQ_HERO_BY_CARD_ID[cardId]!;
    }
    return "✅ <b>Approved answer</b>";
  }
  const intakeStep = resolveIntakeStepFromPrompt(t);
  if (intakeStep && intakeStep.cardId === "INTAKE-PPE-V1") {
    return `🦺 <b>Work gear (${intakeStep.step}/${intakeStep.totalSteps})</b>`;
  }
  if (input.kind === "follow_up" || resolveClarifyingCardIdFromPrompt(t)) {
    return "❓ <b>Quick question</b>";
  }
  if (t === SICK_CASE_NOTICE_TEXT) {
    return "🤒 <b>Sick report received</b>";
  }
  if (t === ATTACHMENT_NOTICE_TEXT.en || t === ATTACHMENT_NOTICE_TEXT.nl) {
    return "📎 <b>Attachment received</b>";
  }
  if (t === ENGLISH_ONLY_NOTICE_TEXT) {
    return "🌐 <b>Language</b>";
  }
  if (t === CORRECTION_HANDOFF_NOTICE_TEXT) {
    return "🔄 <b>Sent to a colleague</b>";
  }
  if (t === HUMAN_HANDOFF_NOTICE_TEXT || t === NEW_CASE_NOTICE_TEXT || t === SYNTHETIC_PAYROLL_ACK_TEXT) {
    return "👤 <b>Sent to a colleague</b>";
  }
  return "ℹ️ <b>Update</b>";
}

/**
 * Formats worker-facing Telegram bot messages with a bold hero first line, short scannable body,
 * consistent icons, and bolding limited strictly to date/time/amount/case/core action.
 * Staff replies (kind="human") and STOP opt-out confirmations pass through plain & untouched.
 */
export function formatTelegramWorkerMessage(input: {
  text: string;
  kind: string;
  idempotencyKey: string;
  faqCardId?: string | null;
}): FormattedTelegramMessage {
  const raw = String(input.text ?? "").trim();
  if (!raw) return { text: "" };
  if (input.kind === "human" || input.idempotencyKey.startsWith("tg:optout:")) {
    return { text: raw };
  }
  const hero = resolveHeroLine(input);
  const body = emphasizeKeyTokens(escapeTelegramHtml(raw));
  if (!hero) {
    return { text: body, parse_mode: "HTML" };
  }
  return {
    text: `${hero}\n\n${body}`,
    parse_mode: "HTML",
  };
}
