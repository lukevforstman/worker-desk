// Telegram LIVE (test period) webhook ingress adapter.
// Access model: open to any user who has the bot @handle — zero user gating in code.
// Enforces:
//   - Constant-time X-Telegram-Bot-Api-Secret-Token verification
//   - Private 1:1 text messages only (groups, supergroups, channels, bots, non-text ignored with 0 writes)
//   - Opaque keyed-HMAC worker_ref / conversation_id / provider_message_id (raw IDs stay ONLY in desk_telegram_routes)
//   - Per-conversation serialization (disclosure, STOP, message intake run one at a time per conversation_id;
//     other conversations remain unaffected)
//   - Telegram update_id deduplication (same update_id twice -> one effect, zero duplicates)
//   - STOP / /stop opt-out evaluated BEFORE rate limiter (never counts toward limit, never rate-limited),
//     recorded durably against opaque worker_ref, suppresses queued replies, subsequent messages ignored
//   - Per-user inbound rate limit: max 10 messages/minute; over limit -> ignore for 5 minutes (opaque-only log)
//   - First-contact disclosure recorded durably AT COMMIT TIME (independent of network send result),
//     retried via idempotent notice key tg:disclosure:... without ever delivering twice
//   - Waits for committed PostgreSQL DurableReceipt before returning HTTP 200.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { InboundSinkInput } from "../meta/ingress.ts";
import type { InboundEvent, Transcript } from "../meta/normalize.ts";
import { isValidReceipt, type DurableReceipt } from "../meta/receipt.ts";
import { validateTelegramConfig, type TelegramAdapterConfig } from "./config.ts";
import type { TelegramRouteRecord, TelegramRouteState } from "./telegram-store.ts";

// Single canonical disclosure & opt-out copy constants (do not duplicate across files).
export const TELEGRAM_DISCLOSURE_TEXT = {
  en: "Hello, this is Flextalent4U Worker Help — a test channel. Your messages go to our staff team, who will reply here. We only use your messages to help with your question. You can stop any time by sending STOP.",
  nl: "Hallo, dit is Flextalent4U Worker Help — een testkanaal. Je berichten gaan naar ons team, dat hier antwoordt. We gebruiken je berichten alleen om je vraag te beantwoorden. Stoppen kan altijd met STOP.",
} as const;

export const TELEGRAM_OPTOUT_TEXT = {
  en: "You will no longer receive messages. To rejoin, ask Flextalent4U for the bot again.",
  nl: "Je ontvangt geen berichten meer. Om opnieuw mee te doen, vraag Flextalent4U opnieuw om de bot.",
} as const;

export type TelegramLocale = keyof typeof TELEGRAM_DISCLOSURE_TEXT;

export interface TelegramWebhookRequest {
  rawBody: Buffer;
  secretTokenHeader?: string;
}

export interface TelegramIngressResponse {
  status: number;
  outcome:
    | "committed"
    | "replay"
    | "opted_out"
    | "ignored_opted_out"
    | "rate_limited"
    | "ignored_update"
    | "ignored_non_private_chat"
    | "ignored_bot"
    | "ignored_non_text"
    | "no_effect"
    | "invalid_secret"
    | "invalid_payload"
    | "persistence_failed";
  receipt?: DurableReceipt;
  disclosure_sent?: boolean;
}

export class TelegramInboundRateLimiter {
  private readonly maxPerMinute: number;
  private readonly cooldownMs: number;
  private readonly now: () => Date;
  private readonly state = new Map<string, { timestamps: number[]; blockedUntilMs: number }>();

  constructor(options: { maxPerMinute?: number; cooldownMs?: number; now?: () => Date } = {}) {
    this.maxPerMinute = options.maxPerMinute ?? 10;
    this.cooldownMs = options.cooldownMs ?? 5 * 60_000;
    this.now = options.now ?? (() => new Date());
  }

  checkAndRecord(workerRef: string): boolean {
    const nowMs = this.now().getTime();
    const entry = this.state.get(workerRef) ?? { timestamps: [], blockedUntilMs: 0 };
    if (nowMs < entry.blockedUntilMs) {
      return false;
    }
    const cutoff = nowMs - 60_000;
    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);
    if (entry.timestamps.length >= this.maxPerMinute) {
      entry.blockedUntilMs = nowMs + this.cooldownMs;
      entry.timestamps = [];
      this.state.set(workerRef, entry);
      return false;
    }
    entry.timestamps.push(nowMs);
    this.state.set(workerRef, entry);
    return true;
  }
}

export interface TelegramBotNoticeInput {
  environment: "local" | "staging";
  inboxId: string;
  workerRef: string;
  conversationId: string;
  text: string;
  idempotencyKey: string;
  noticeKind: "disclosure" | "optout";
}

export interface TelegramIngressDeps {
  inboundSink: (input: InboundSinkInput) => Promise<DurableReceipt | null>;
  /** Protected route callback storing raw telegram_chat_id / telegram_user_id ONLY in desk_telegram_routes. */
  onTelegramRoute?: (route: TelegramRouteRecord) => void | Promise<void>;
  /** Protected state lookup for first-contact disclosure and opt-out flags against opaque worker_ref. */
  getRouteState?: (lookup: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
  }) => Promise<TelegramRouteState | null>;
  /** Marks first-contact disclosure durably at commit time against opaque worker_ref & conversation. */
  onMarkDisclosed?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    conversationId: string;
    language: TelegramLocale;
    noticeKey: string;
    at: string;
  }) => void | Promise<void>;
  /** Marks first-contact disclosure delivered AFTER Telegram Bot API accepts the notice. */
  onMarkDisclosureDelivered?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    at: string;
  }) => void | Promise<void>;
  /** Marks opt-out against opaque worker_ref (visible to staff on cases & suppresses pending replies). */
  onMarkOptedOut?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    conversationId: string;
    language: TelegramLocale;
    at: string;
  }) => void | Promise<void>;
  /**
   * Sends a direct Telegram bot notice (ONLY for first-contact disclosure and STOP opt-out confirmation).
   * Returns true if accepted by Telegram, false if failed (or throws on transport error).
   */
  sendBotNotice?: (input: TelegramBotNoticeInput) => Promise<boolean | void>;
  /** Persistent update_id dedup lookup. */
  getUpdateReceipt?: (lookup: {
    environment: "local" | "staging";
    inboxId: string;
    updateId: number;
  }) => Promise<DurableReceipt | null>;
  /** Persistent update_id dedup write. */
  recordUpdateReceipt?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    updateId: number;
    receipt: DurableReceipt;
    at: string;
  }) => Promise<void>;
  /** Optional callback to store protected transcript (text_ref) and dispatch pending Telegram replies. */
  onTranscript?: (input: {
    event: InboundEvent;
    transcript: Transcript;
    receipt: DurableReceipt;
    disclosureDelivered: boolean;
  }) => void | Promise<void>;
  /** Optional opaque-only warning logger (never logs raw chat/user IDs, tokens, or message text). */
  onRateLimited?: (info: { workerRef: string; cooldownSeconds: number }) => void;
  rateLimiter?: TelegramInboundRateLimiter;
  newEventId?: () => string;
  now?: () => Date;
}

const NON_TEXT_MESSAGE_KEYS = [
  "photo",
  "sticker",
  "voice",
  "audio",
  "video",
  "document",
  "animation",
  "video_note",
  "location",
  "venue",
  "contact",
  "poll",
  "dice",
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function resolveTelegramLocale(languageCode: unknown): TelegramLocale {
  if (typeof languageCode === "string" && languageCode.trim().toLowerCase().startsWith("nl")) {
    return "nl";
  }
  return "en";
}

function isStopCommand(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  return normalized === "stop" || normalized === "/stop";
}

export function verifyTelegramSecretHeader(headerValue: string | undefined, expectedSecret: string): boolean {
  if (typeof headerValue !== "string" || !headerValue || !expectedSecret) {
    return false;
  }
  return constantTimeEquals(headerValue, expectedSecret);
}

export function deriveTelegramWorkerRef(rawUserId: string, salt: string): string {
  const digest = createHmac("sha256", salt).update(`tg:worker:${rawUserId}`, "utf8").digest("hex").slice(0, 24);
  return `worker:tg_${digest}`;
}

export function deriveTelegramConversationId(environment: string, inboxId: string, workerRef: string): string {
  const digest = createHash("sha256")
    .update(`tg:conv:${environment}\n${inboxId}\n${workerRef}`, "utf8")
    .digest("hex")
    .slice(0, 24);
  return `conv_tg_${digest}`;
}

export function deriveTelegramProviderMessageId(rawChatId: string, rawMessageId: number, salt: string): string {
  const digest = createHmac("sha256", salt)
    .update(`tg:in:${rawChatId}:${rawMessageId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `wamid.tg_${digest}`;
}

export function deriveTelegramDisclosureNoticeKey(environment: string, inboxId: string, workerRef: string): string {
  return `tg:disclosure:${environment}:${inboxId}:${workerRef}`;
}

export function createTelegramIngress(
  config: TelegramAdapterConfig,
  deps: TelegramIngressDeps,
): (request: TelegramWebhookRequest) => Promise<TelegramIngressResponse> {
  const resolved = validateTelegramConfig(config);
  const newEventId = deps.newEventId ?? randomUUID;
  const now = deps.now ?? (() => new Date());
  const rateLimiter = deps.rateLimiter ?? new TelegramInboundRateLimiter({ now });
  const conversationChains = new Map<string, Promise<void>>();
  const seenMemoryUpdates = new Map<number, DurableReceipt>();
  const deliveredNoticeKeys = new Set<string>();

  async function withConversationLock<T>(conversationId: string, fn: () => Promise<T>): Promise<T> {
    const prev = conversationChains.get(conversationId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const next = prev.then(() => gate);
    conversationChains.set(conversationId, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (conversationChains.get(conversationId) === next) {
        conversationChains.delete(conversationId);
      }
    }
  }

  async function tryDeliverDisclosure(params: {
    workerRef: string;
    conversationId: string;
    locale: TelegramLocale;
    noticeKey: string;
    alreadyDelivered: boolean;
    at: string;
  }): Promise<boolean> {
    if (params.alreadyDelivered || deliveredNoticeKeys.has(params.noticeKey)) {
      return false;
    }
    if (!deps.sendBotNotice) {
      return false;
    }
    try {
      const result = await deps.sendBotNotice({
        environment: resolved.environment,
        inboxId: resolved.inboxId,
        workerRef: params.workerRef,
        conversationId: params.conversationId,
        text: TELEGRAM_DISCLOSURE_TEXT[params.locale],
        idempotencyKey: params.noticeKey,
        noticeKind: "disclosure",
      });
      const accepted = result !== false;
      if (accepted) {
        deliveredNoticeKeys.add(params.noticeKey);
        if (deps.onMarkDisclosureDelivered) {
          await deps.onMarkDisclosureDelivered({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef: params.workerRef,
            at: params.at,
          });
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async function processPrivateTextMessage(input: {
    updateId: number;
    rawChatId: string;
    rawUserId: string;
    messageId: number;
    msgDate: unknown;
    text: string;
    locale: TelegramLocale;
    workerRef: string;
    conversationId: string;
  }): Promise<TelegramIngressResponse> {
    const { updateId, rawChatId, rawUserId, messageId, msgDate, text, locale, workerRef, conversationId } = input;
    const receivedAt = now().toISOString();
    const disclosureKey = deriveTelegramDisclosureNoticeKey(resolved.environment, resolved.inboxId, workerRef);

    // 1. Check fresh disclosure / opt-out state under the per-conversation lock.
    const routeState = deps.getRouteState
      ? await deps.getRouteState({ environment: resolved.environment, inboxId: resolved.inboxId, workerRef })
      : null;

    // 2. Inbound update_id dedup (PostgreSQL-backed + in-process fallback).
    const persistedDup = deps.getUpdateReceipt
      ? await deps.getUpdateReceipt({ environment: resolved.environment, inboxId: resolved.inboxId, updateId })
      : null;
    const dupReceipt = persistedDup ?? seenMemoryUpdates.get(updateId) ?? null;
    if (dupReceipt) {
      // If a previous commit recorded disclosed_at but the disclosure send failed, retry once via the
      // same idempotent notice key without duplicating the case/FAQ effect.
      let disclosureSentOnReplay = false;
      if (routeState?.disclosedAt && !routeState.disclosureDeliveredAt && !routeState.optedOutAt) {
        const retryLocale = routeState.disclosureLocale ?? locale;
        const retryKey = routeState.disclosureNoticeKey ?? disclosureKey;
        disclosureSentOnReplay = await tryDeliverDisclosure({
          workerRef,
          conversationId,
          locale: retryLocale,
          noticeKey: retryKey,
          alreadyDelivered: false,
          at: receivedAt,
        });
      }
      return {
        status: 200,
        outcome: "replay",
        receipt: { ...dupReceipt, status: "replay" },
        ...(disclosureSentOnReplay ? { disclosure_sent: true } : {}),
      };
    }

    // 3. Already opted out -> ignore completely (0 cases, 0 sends).
    if (routeState?.optedOutAt) {
      return { status: 200, outcome: "ignored_opted_out" };
    }

    // 4. STOP / /stop MUST be evaluated BEFORE the rate limiter:
    //    STOP never counts toward the limit and is never rate-limited.
    if (isStopCommand(text)) {
      try {
        if (deps.onTelegramRoute) {
          await deps.onTelegramRoute({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef,
            conversationId,
            telegramChatId: rawChatId,
            telegramUserId: rawUserId,
          });
        }
        if (deps.onMarkOptedOut) {
          await deps.onMarkOptedOut({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef,
            conversationId,
            language: locale,
            at: receivedAt,
          });
        }
      } catch {
        return { status: 503, outcome: "persistence_failed" };
      }

      // Send single opt-out confirmation best-effort AFTER durable opt-out commit.
      if (deps.sendBotNotice) {
        try {
          await deps.sendBotNotice({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef,
            conversationId,
            text: TELEGRAM_OPTOUT_TEXT[locale],
            idempotencyKey: `tg:optout:${resolved.environment}:${resolved.inboxId}:${workerRef}`,
            noticeKind: "optout",
          });
        } catch {
          // Opt-out is already durably recorded; do not undo it on transient send failure.
        }
      }
      return { status: 200, outcome: "opted_out" };
    }

    // 5. Per-user inbound rate limit: max 10 messages/min; over limit -> ignore for 5 minutes (opaque-only log).
    if (!rateLimiter.checkAndRecord(workerRef)) {
      if (deps.onRateLimited) {
        deps.onRateLimited({ workerRef, cooldownSeconds: 300 });
      } else {
        console.warn(`[telegram] inbound rate limit exceeded worker_ref=${workerRef} cooldown_sec=300`);
      }
      return { status: 200, outcome: "rate_limited" };
    }

    const providerMessageId = deriveTelegramProviderMessageId(rawChatId, messageId, resolved.workerRefSalt);
    const dedupeKey = `${resolved.environment}:${resolved.phoneNumberId}:${providerMessageId}`;
    const eventId = newEventId();
    const occurredAt = isPositiveSafeInt(msgDate) ? new Date(msgDate * 1000).toISOString() : receivedAt;
    const textRef = `text_ref:${eventId}`;

    // Canonical frozen InboundEvent (contracts/inbound-event.schema.json) — zero raw chat/user IDs.
    const event: InboundEvent = {
      event_id: eventId,
      environment: resolved.environment,
      inbox_id: resolved.inboxId,
      provider: "meta_cloud_api",
      provider_account_id: resolved.providerAccountId,
      provider_message_id: providerMessageId,
      dedupe_key: dedupeKey,
      signature_verified: true,
      worker_ref: workerRef,
      conversation_id: conversationId,
      message_type: "text",
      attachment_present: false,
      text_ref: textRef,
      locale_hint: locale,
      provider_timestamp: occurredAt,
      received_at: receivedAt,
    };

    const transcript: Transcript = {
      text_ref: textRef,
      body: text,
    };

    let receipt: DurableReceipt | null;
    let isFirstContact = false;
    try {
      // Wait for committed PostgreSQL DurableReceipt BEFORE returning HTTP 200.
      receipt = await deps.inboundSink({ event, transcript });
      if (receipt === null) {
        return { status: 200, outcome: "no_effect" };
      }
      if (!isValidReceipt(receipt, event)) {
        return { status: 503, outcome: "persistence_failed" };
      }

      if (deps.onTelegramRoute) {
        await deps.onTelegramRoute({
          environment: resolved.environment,
          inboxId: resolved.inboxId,
          workerRef,
          conversationId,
          telegramChatId: rawChatId,
          telegramUserId: rawUserId,
        });
      }

      // 6. Durable commit-time disclosure recording: ALWAYS persist disclosed_at BEFORE any network send
      //    so a failed send never leaves a committed case/FAQ undisclosed.
      isFirstContact = !routeState?.disclosedAt && receipt.status !== "replay";
      if (isFirstContact && deps.onMarkDisclosed) {
        await deps.onMarkDisclosed({
          environment: resolved.environment,
          inboxId: resolved.inboxId,
          workerRef,
          conversationId,
          language: locale,
          noticeKey: disclosureKey,
          at: receivedAt,
        });
      }

      seenMemoryUpdates.set(updateId, receipt);
      if (deps.recordUpdateReceipt) {
        await deps.recordUpdateReceipt({
          environment: resolved.environment,
          inboxId: resolved.inboxId,
          updateId,
          receipt,
          at: receivedAt,
        });
      }
    } catch {
      return { status: 503, outcome: "persistence_failed" };
    }

    // 7. Network delivery phase (after durable commit — failures never undo disclosed_at or return 503).
    const alreadyDelivered = Boolean(routeState?.disclosureDeliveredAt) || deliveredNoticeKeys.has(disclosureKey);
    const shouldAttemptDisclosure = !alreadyDelivered && (isFirstContact || Boolean(routeState?.disclosedAt));
    let disclosureSent = false;
    if (shouldAttemptDisclosure) {
      const targetLocale = routeState?.disclosureLocale ?? locale;
      const targetKey = routeState?.disclosureNoticeKey ?? disclosureKey;
      disclosureSent = await tryDeliverDisclosure({
        workerRef,
        conversationId,
        locale: targetLocale,
        noticeKey: targetKey,
        alreadyDelivered,
        at: receivedAt,
      });
    }
    const disclosureDelivered = alreadyDelivered || disclosureSent || !deps.sendBotNotice;

    if (deps.onTranscript) {
      try {
        await deps.onTranscript({ event, transcript, receipt, disclosureDelivered });
      } catch {
        // Transcript/dispatch side-effect errors must not turn a committed receipt into 503.
      }
    }

    return {
      status: 200,
      outcome: receipt.status === "replay" ? "replay" : "committed",
      receipt,
      disclosure_sent: disclosureSent,
    };
  }

  return async function handleTelegramWebhook(request: TelegramWebhookRequest): Promise<TelegramIngressResponse> {
    if (!verifyTelegramSecretHeader(request.secretTokenHeader, resolved.webhookSecret)) {
      return { status: 401, outcome: "invalid_secret" };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(request.rawBody.toString("utf8"));
    } catch {
      return { status: 400, outcome: "invalid_payload" };
    }
    if (!isPlainRecord(parsed) || !isPositiveSafeInt(parsed.update_id)) {
      return { status: 400, outcome: "invalid_payload" };
    }

    const updateId = parsed.update_id;

    // Ignore non-message updates (edited_message, channel_post, callback_query, etc.) with 0 writes.
    if (!("message" in parsed) || parsed.message === undefined) {
      return { status: 200, outcome: "ignored_update" };
    }
    if (!isPlainRecord(parsed.message)) {
      return { status: 400, outcome: "invalid_payload" };
    }
    const msg = parsed.message;

    // Accept ONLY 1:1 private chats; ignore group / supergroup / channel with 0 writes.
    if (!isPlainRecord(msg.chat) || typeof msg.chat.type !== "string") {
      return { status: 400, outcome: "invalid_payload" };
    }
    if (msg.chat.type !== "private") {
      return { status: 200, outcome: "ignored_non_private_chat" };
    }

    // Ignore bot senders with 0 writes.
    if (!isPlainRecord(msg.from)) {
      return { status: 400, outcome: "invalid_payload" };
    }
    if (msg.from.is_bot === true) {
      return { status: 200, outcome: "ignored_bot" };
    }

    // Ignore non-text updates (photo, sticker, voice, audio, video, document, etc.) or empty text with 0 writes.
    for (const mediaKey of NON_TEXT_MESSAGE_KEYS) {
      if (mediaKey in msg && msg[mediaKey] !== undefined) {
        return { status: 200, outcome: "ignored_non_text" };
      }
    }
    const text = typeof msg.text === "string" ? msg.text.trim() : "";
    if (!text) {
      return { status: 200, outcome: "ignored_non_text" };
    }

    if (!isPositiveSafeInt(msg.chat.id) || !isPositiveSafeInt(msg.from.id) || !isPositiveSafeInt(msg.message_id)) {
      return { status: 400, outcome: "invalid_payload" };
    }

    const rawChatId = String(msg.chat.id);
    const rawUserId = String(msg.from.id);
    const workerRef = deriveTelegramWorkerRef(rawUserId, resolved.workerRefSalt);
    const conversationId = deriveTelegramConversationId(resolved.environment, resolved.inboxId, workerRef);
    const locale = resolveTelegramLocale(msg.from.language_code);

    // Serialize ALL handling per conversation_id (disclosure, STOP, update_id dedup, message intake).
    return withConversationLock(conversationId, () =>
      processPrivateTextMessage({
        updateId,
        rawChatId,
        rawUserId,
        messageId: msg.message_id as number,
        msgDate: msg.date,
        text,
        locale,
        workerRef,
        conversationId,
      }),
    );
  };
}
