// Telegram LIVE (test period) inline button layouts and signed callback_data utilities.
// Strict Telegram-only module: zero WhatsApp impact, zero frozen contract changes,
// zero new policy wording (maps button taps strictly to existing approved pipeline inputs).
//
// Security properties:
//   - Compact signed payload: "wd1:<action>:<ts36>:<sig20>" (<= 44 bytes, strictly <= Telegram 64-byte cap).
//   - HMAC-SHA256 scoped to (environment, inboxId, workerRef, conversationId, action, ts36) verified via timingSafeEqual.
//   - Signature checked BEFORE expiry so forged/wrong-scope payloads are cleanly separated from legitimately expired taps.
//   - Max 3 buttons per row across all surfaces (Main Menu, Clarifying Choices, After-FAQ).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Environment } from "../../core/persistence/database.ts";
import { APPROVED_CLARIFYING_CARDS, APPROVED_INTAKE_CARDS } from "../../core/intake/intake-cards.ts";

export const TELEGRAM_CALLBACK_MAX_BYTES = 64;
export const TELEGRAM_CALLBACK_DEFAULT_TTL_SECONDS = 15 * 60; // 15 minutes (matches INTAKE_TIMEOUT_MS)
export const TELEGRAM_MAX_BUTTONS_PER_ROW = 3;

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
