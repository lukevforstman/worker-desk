// Telegram LIVE (test period) outbound sender.
// Implements OutboundSender (POST https://api.telegram.org/bot<token>/sendMessage { chat_id, text }).
// Maps strictly to the frozen outbox lifecycle: pending -> sending -> accepted | failed | unknown.
//   - Channel guard: accepts ONLY conv_tg_* conversations (never sends WhatsApp replies).
//   - Send-time opt-out guard: checks opaque worker_ref opt-out state BEFORE pacing wait AND
//     rechecks fresh opt-out state AFTER pacing wait inside the shared per-conversation lock
//     atomically with the final fetch (so STOP committing during pacing wait always wins).
//   - Valid Telegram 2xx { ok: true, result: { message_id: <positive int> } } -> accepted (real message_id).
//   - Explicit Telegram API error ({ ok: false, error_code } or non-2xx API error) -> failed.
//   - Full-body timeout (headers AND body read past timeoutMs), transport error, or malformed 2xx body
//     (invalid JSON, null, array, missing ok/message_id) -> throws redacted Error so core marks 'unknown'
//     with provider_message_id: null and performs zero auto-resend.
//   - Outbound rate limiter: max 1 message/sec per chat, max 20 messages/sec overall (queues & backs off, never bursts).
//   - Never fabricates a provider_message_id. Never leaks botToken or raw chat_id in errors or logs.
import type { Environment } from "../../core/persistence/database.ts";
import type {
  OutboundSendRequest,
  OutboundSendResult,
  OutboundSender,
} from "../../integration/outbound-dispatch.ts";
import {
  TELEGRAM_BOT_COMMANDS,
  buildRemoveReplyKeyboard,
  type FormattedTelegramMessage,
  type TelegramOutboundReplyMarkup,
} from "./telegram-buttons.ts";
import { isValidPrivateTelegramId } from "./telegram-store.ts";

/**
 * Shared FIFO per-conversation lock coordinating ingress (STOP, intake) with the outbound
 * final opt-out check-and-send so a STOP that commits before fetch always wins.
 * Other conversations run completely concurrently.
 */
export class TelegramConversationLock {
  private readonly chains = new Map<string, Promise<void>>();

  async run<T>(conversationId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(conversationId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const next = prev.then(() => gate);
    this.chains.set(conversationId, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(conversationId) === next) {
        this.chains.delete(conversationId);
      }
    }
  }
}

export class TelegramOutboundRateLimiter {
  private readonly perChatMinIntervalMs: number;
  private readonly globalMaxPerSec: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly lastChatSendMs = new Map<string, number>();
  private globalSendTimes: number[] = [];
  private tail: Promise<void> = Promise.resolve();

  constructor(options: {
    perChatMinIntervalMs?: number;
    globalMaxPerSec?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {}) {
    this.perChatMinIntervalMs = options.perChatMinIntervalMs ?? 1_000;
    this.globalMaxPerSec = options.globalMaxPerSec ?? 20;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * Acquires a paced send slot (<= 1/sec per chat, <= 20/sec overall), backing off cleanly instead of bursting.
   */
  acquireSlot(chatKey: string): Promise<void> {
    const run = this.tail.then(async () => {
      for (;;) {
        const nowMs = this.now();
        this.globalSendTimes = this.globalSendTimes.filter((t) => nowMs - t < 1_000);
        const lastChat = this.lastChatSendMs.get(chatKey);
        const chatWait = lastChat !== undefined ? Math.max(0, this.perChatMinIntervalMs - (nowMs - lastChat)) : 0;
        const globalWait =
          this.globalSendTimes.length >= this.globalMaxPerSec
            ? Math.max(1, 1_000 - (nowMs - this.globalSendTimes[0]!))
            : 0;
        const waitMs = Math.max(chatWait, globalWait);
        if (waitMs > 0) {
          await this.sleep(waitMs);
          continue;
        }
        const stamp = this.now();
        this.lastChatSendMs.set(chatKey, stamp);
        this.globalSendTimes.push(stamp);
        return;
      }
    });
    this.tail = run.catch(() => {});
    return run;
  }
}

export type TelegramUnknownDiagnosticCategory = "timeout" | "network_error" | "malformed_2xx";

export interface TelegramUnknownDiagnosticEvent {
  category: TelegramUnknownDiagnosticCategory;
  kind: OutboundSendRequest["kind"];
  duration_ms: number;
}

export interface TelegramOutboundConfig {
  botToken: string;
  /** Overrideable for tests (default "https://api.telegram.org"). */
  apiBaseUrl?: string;
  /** Full request deadline in ms covering headers AND body read (default 15000). */
  timeoutMs?: number;
  /** Protected lookup resolving opaque worker_ref -> raw telegram_chat_id strictly inside the adapter. */
  resolveChatId: (lookup: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    conversationId: string;
  }) => string | undefined | Promise<string | undefined>;
  /** Send-time opt-out check keyed by opaque worker_ref (never sends to opted-out users). */
  isOptedOut?: (lookup: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    conversationId: string;
  }) => boolean | Promise<boolean>;
  /** Shared per-conversation lock coordinating final opt-out check-and-send with ingress STOP. */
  conversationLock?: TelegramConversationLock;
  /** Optional Telegram-only reply keyboard / remove_keyboard builder (preferred over legacy inline buttons). */
  replyMarkupForReply?: (req: OutboundSendRequest) => TelegramOutboundReplyMarkup | undefined;
  /** Legacy alias for replyMarkupForReply (kept for backwards compatibility in tests). */
  inlineKeyboardForReply?: (req: OutboundSendRequest) => TelegramOutboundReplyMarkup | undefined;
  /** Optional Telegram-only message presentation formatter (HTML bold hero + icons at adapter boundary). */
  formatMessage?: (req: OutboundSendRequest) => FormattedTelegramMessage;
  rateLimiter?: TelegramOutboundRateLimiter;
  /** Optional redacted sink for uncertain 'unknown' failures (strictly outside frozen reply.schema.json, FR-007). */
  onUnknownDiagnostic?: (entry: TelegramUnknownDiagnosticEvent) => void;
  fetchImpl?: typeof fetch;
}

const HAS_WHITESPACE_OR_CTRL = /[\s\x00-\x1f\x7f-\x9f]/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function formatTelegramProviderMessageId(messageId: number): string {
  return `wamid.tg_out_${messageId}`;
}

function buildValidatedSender(
  config: TelegramOutboundConfig,
  options: { bypassOptOutCheckForStopConfirmation?: boolean } = {},
): OutboundSender {
  if (typeof config.botToken !== "string" || !config.botToken || HAS_WHITESPACE_OR_CTRL.test(config.botToken)) {
    throw new Error("Telegram botToken must be non-empty without whitespace or control characters");
  }
  const apiBaseUrl = (config.apiBaseUrl ?? "https://api.telegram.org").trim().replace(/\/+$/, "");
  if (!apiBaseUrl || (!apiBaseUrl.startsWith("https://") && !apiBaseUrl.startsWith("http://"))) {
    throw new Error("Telegram apiBaseUrl must start with https:// or http://");
  }
  const timeoutMs = config.timeoutMs ?? 15_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Telegram timeoutMs must be a positive finite number");
  }
  const fetchFn = config.fetchImpl ?? fetch;
  const rateLimiter = config.rateLimiter ?? new TelegramOutboundRateLimiter();
  const conversationLock = config.conversationLock;
  const emitUnknownDiagnostic = (category: TelegramUnknownDiagnosticCategory, kind: OutboundSendRequest["kind"], startedAtMs: number) => {
    const entry: TelegramUnknownDiagnosticEvent = {
      category,
      kind,
      duration_ms: Math.max(0, Date.now() - startedAtMs),
    };
    if (config.onUnknownDiagnostic) {
      config.onUnknownDiagnostic(entry);
    } else {
      console.warn(
        `[telegram-outbound] outcome=unknown category=${entry.category} kind=${entry.kind} duration_ms=${entry.duration_ms}`,
      );
    }
  };
  const endpointUrl = `${apiBaseUrl}/bot${config.botToken}/sendMessage`;

  async function executeSendFetch(
    chatId: string,
    bodyText: string,
    replyKind: OutboundSendRequest["kind"],
    replyMarkup?: TelegramOutboundReplyMarkup,
    parseMode?: "HTML",
  ): Promise<OutboundSendResult> {
    const startedAtMs = Date.now();
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const deadlinePromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("telegram_outbound_uncertain_error"));
      }, timeoutMs);
    });
    deadlinePromise.catch(() => {});

    let statusCode: number;
    let responseOk: boolean;
    let rawText: string;

    try {
      const fetchPromise = fetchFn(endpointUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          chat_id: Number.isSafeInteger(Number(chatId)) ? Number(chatId) : chatId,
          text: bodyText,
          ...(parseMode ? { parse_mode: parseMode } : {}),
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
        signal: controller.signal,
      });
      fetchPromise.catch(() => {});
      const res = await Promise.race([fetchPromise, deadlinePromise]);
      statusCode = res.status;
      responseOk = res.ok;
      // Full-body timeout: AbortController + deadline stay active until body read completes.
      const bodyPromise = res.text();
      bodyPromise.catch(() => {});
      rawText = await Promise.race([bodyPromise, deadlinePromise]);
      if (timedOut || controller.signal.aborted) {
        throw new Error("telegram_outbound_uncertain_error");
      }
    } catch {
      // Redacted error: never leak botToken or raw chat_id. Core marks reply 'unknown' (zero auto-resend).
      emitUnknownDiagnostic(timedOut || controller.signal.aborted ? "timeout" : "network_error", replyKind, startedAtMs);
      throw new Error("telegram_outbound_uncertain_error");
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }

    let parsed: unknown;
    let jsonValid = true;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      jsonValid = false;
    }

    // Explicit Telegram API failure (non-2xx OR valid JSON { ok: false, error_code }) -> failed (retryable).
    if (!responseOk) {
      const apiCode =
        jsonValid && isPlainRecord(parsed) && isPositiveSafeInt(parsed.error_code)
          ? parsed.error_code
          : statusCode;
      return { ok: false, error_code: apiCode };
    }

    if (jsonValid && isPlainRecord(parsed) && parsed.ok === false) {
      const apiCode = isPositiveSafeInt(parsed.error_code) ? parsed.error_code : 502;
      return { ok: false, error_code: apiCode };
    }

    // Malformed 2xx body or missing real result.message_id: never fabricate ID; throw redacted error -> 'unknown'.
    if (!jsonValid || !isPlainRecord(parsed) || parsed.ok !== true || !isPlainRecord(parsed.result)) {
      emitUnknownDiagnostic("malformed_2xx", replyKind, startedAtMs);
      throw new Error("telegram_outbound_uncertain_error");
    }

    const messageId = parsed.result.message_id;
    if (!isPositiveSafeInt(messageId)) {
      emitUnknownDiagnostic("malformed_2xx", replyKind, startedAtMs);
      throw new Error("telegram_outbound_uncertain_error");
    }

    return {
      ok: true,
      provider_message_id: formatTelegramProviderMessageId(messageId),
    };
  }

  return async function sendViaTelegram(req: OutboundSendRequest): Promise<OutboundSendResult> {
    // Channel guard: Telegram sender MUST ONLY send conv_tg_* conversations.
    if (typeof req.conversation_id !== "string" || !req.conversation_id.startsWith("conv_tg_")) {
      return { ok: false, error_code: 400 };
    }

    const env: Environment = req.environment === "local" ? "local" : "staging";
    const lookup = {
      environment: env,
      inboxId: req.inbox_id,
      workerRef: req.worker_ref,
      conversationId: req.conversation_id,
    };

    // Fast-path pre-wait opt-out check by opaque worker_ref (avoids pointless pacing waits).
    if (!options.bypassOptOutCheckForStopConfirmation && config.isOptedOut) {
      if (await config.isOptedOut(lookup)) {
        return { ok: false, error_code: 403 };
      }
    }

    const chatId = await config.resolveChatId(lookup);
    if (!isValidPrivateTelegramId(chatId)) {
      return { ok: false, error_code: 404 };
    }

    const bodyText = typeof req.text === "string" ? req.text.trim() : "";
    if (!bodyText) {
      return { ok: false, error_code: 400 };
    }

    // Outbound pacing runs OUTSIDE conversationLock so STOP is never blocked during a pacing wait.
    await rateLimiter.acquireSlot(req.conversation_id);

    // STOP confirmation sender stays exempt from opt-out blocking and conversationLock wait,
    // and explicitly removes any lingering reply keyboard cleanly.
    if (options.bypassOptOutCheckForStopConfirmation) {
      return executeSendFetch(chatId, bodyText, req.kind, buildRemoveReplyKeyboard());
    }

    // Atomic per-conversation check-and-send: re-read FRESH opt-out state AFTER acquireSlot returns,
    // holding the same per-conversation lock used by ingress STOP so any STOP committing before fetch
    // always wins and the queued reply is never sent.
    const markupBuilder = config.replyMarkupForReply ?? config.inlineKeyboardForReply;
    const replyMarkup = markupBuilder ? markupBuilder(req) : undefined;
    const formatted = config.formatMessage ? config.formatMessage(req) : { text: bodyText };
    const finalText = formatted.text || bodyText;
    const checkAndSend = async (): Promise<OutboundSendResult> => {
      if (config.isOptedOut && (await config.isOptedOut(lookup))) {
        return { ok: false, error_code: 403 };
      }
      return executeSendFetch(chatId, finalText, req.kind, replyMarkup, formatted.parse_mode);
    };

    if (conversationLock) {
      return conversationLock.run(req.conversation_id, checkAndSend);
    }
    return checkAndSend();
  };
}

export function createTelegramOutboundSender(config: TelegramOutboundConfig): OutboundSender {
  return buildValidatedSender(config, { bypassOptOutCheckForStopConfirmation: false });
}

/**
 * Dedicated sender used ONLY to deliver the single STOP opt-out confirmation message
 * right after durable opt-out commit (never used for staff replies, FAQ answers, or disclosures).
 */
export function createTelegramOptOutConfirmationSender(config: TelegramOutboundConfig): OutboundSender {
  return buildValidatedSender(config, { bypassOptOutCheckForStopConfirmation: true });
}

export interface TelegramCallbackResponderConfig {
  botToken: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface TelegramCallbackResponder {
  answerCallbackQuery: (input: { callbackQueryId: string; text?: string }) => Promise<boolean>;
  clearInlineKeyboard: (input: { rawChatId: string; messageId: number }) => Promise<boolean>;
  editMessageSelected: (input: { rawChatId: string; messageId: number; text: string }) => Promise<boolean>;
  /** Registers /menu, /human, /language, /status in Telegram's Menu button via setMyCommands + setChatMenuButton. */
  syncBotMenuCommands: () => Promise<boolean>;
}

/**
 * Best-effort, timeout-guarded Telegram Bot API responder for callback_query acknowledgments
 * (answerCallbackQuery) and single-use keyboard removal (editMessageReplyMarkup -> empty inline_keyboard).
 * Strictly redacted: never leaks botToken or raw chat_id in errors or return values.
 */
export function createTelegramCallbackResponder(
  config: TelegramCallbackResponderConfig,
): TelegramCallbackResponder {
  if (typeof config.botToken !== "string" || !config.botToken || HAS_WHITESPACE_OR_CTRL.test(config.botToken)) {
    throw new Error("Telegram botToken must be non-empty without whitespace or control characters");
  }
  const apiBaseUrl = (config.apiBaseUrl ?? "https://api.telegram.org").trim().replace(/\/+$/, "");
  if (!apiBaseUrl || (!apiBaseUrl.startsWith("https://") && !apiBaseUrl.startsWith("http://"))) {
    throw new Error("Telegram apiBaseUrl must start with https:// or http://");
  }
  const timeoutMs = config.timeoutMs ?? 10_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Telegram timeoutMs must be a positive finite number");
  }
  const fetchFn = config.fetchImpl ?? fetch;

  async function postTelegramMethod(method: string, payload: Record<string, unknown>): Promise<boolean> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadlinePromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("telegram_callback_api_timeout"));
      }, timeoutMs);
    });
    deadlinePromise.catch(() => {});

    try {
      const url = `${apiBaseUrl}/bot${config.botToken}/${method}`;
      const fetchPromise = fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      fetchPromise.catch(() => {});
      const res = await Promise.race([fetchPromise, deadlinePromise]);
      const bodyPromise = res.text();
      bodyPromise.catch(() => {});
      const rawText = await Promise.race([bodyPromise, deadlinePromise]);
      if (!res.ok) return false;
      const parsed = JSON.parse(rawText) as unknown;
      return isPlainRecord(parsed) && parsed.ok === true;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  return {
    answerCallbackQuery: async ({ callbackQueryId, text }) => {
      if (typeof callbackQueryId !== "string" || !callbackQueryId.trim()) return false;
      return postTelegramMethod("answerCallbackQuery", {
        callback_query_id: callbackQueryId,
        ...(text && text.trim() ? { text: text.trim().slice(0, 180) } : {}),
      });
    },
    clearInlineKeyboard: async ({ rawChatId, messageId }) => {
      if (!isValidPrivateTelegramId(rawChatId) || !isPositiveSafeInt(messageId)) return false;
      return postTelegramMethod("editMessageReplyMarkup", {
        chat_id: Number.isSafeInteger(Number(rawChatId)) ? Number(rawChatId) : rawChatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      });
    },
    editMessageSelected: async ({ rawChatId, messageId, text }) => {
      if (!isValidPrivateTelegramId(rawChatId) || !isPositiveSafeInt(messageId)) return false;
      const cleanText = typeof text === "string" ? text.trim() : "";
      if (!cleanText) return false;
      return postTelegramMethod("editMessageText", {
        chat_id: Number.isSafeInteger(Number(rawChatId)) ? Number(rawChatId) : rawChatId,
        message_id: messageId,
        text: cleanText,
        reply_markup: { inline_keyboard: [] },
      });
    },
    syncBotMenuCommands: async () => {
      const cmdsOk = await postTelegramMethod("setMyCommands", {
        commands: TELEGRAM_BOT_COMMANDS.map((c) => ({ command: c.command, description: c.description })),
      });
      const menuOk = await postTelegramMethod("setChatMenuButton", {
        menu_button: { type: "commands" },
      });
      return cmdsOk && menuOk;
    },
  };
}
