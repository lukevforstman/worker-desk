// Telegram LIVE (test period) webhook ingress adapter.
// Access model: open to any user who has the bot @handle — zero user gating in code.
// Enforces:
//   - Constant-time X-Telegram-Bot-Api-Secret-Token verification
//   - Private 1:1 text messages only (groups, supergroups, channels, bots, non-text ignored with 0 writes)
//   - Opaque keyed-HMAC worker_ref / conversation_id / provider_message_id (raw IDs stay ONLY in desk_telegram_routes)
//   - Shared per-conversation lock coordinating STOP, message intake, and outbound check-and-send
//   - Telegram update_id deduplication (same update_id twice -> one effect, zero duplicates)
//   - STOP / /stop opt-out evaluated BEFORE rate limiter (never counts toward limit, never rate-limited),
//     atomically recorded once against opaque worker_ref, suppresses queued replies, subsequent messages ignored
//   - Per-user inbound rate limit: max 10 messages/minute; over limit -> ignore for 5 minutes (opaque-only log)
//   - First-contact disclosure marker persisted INSIDE the intake PostgreSQL transaction and delivered via
//     an atomic durable once-only claim shared across initial send, webhook replay, and recovery runs
//   - Waits for committed PostgreSQL DurableReceipt before returning HTTP 200.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { InboundSinkInput } from "../meta/ingress.ts";
import type { InboundEvent, Transcript } from "../meta/normalize.ts";
import { isValidReceipt, type DurableReceipt } from "../meta/receipt.ts";
import { validateTelegramConfig, type TelegramAdapterConfig } from "./config.ts";
import {
  APPROVED_TELEGRAM_CALLBACK_ACKS,
  TELEGRAM_CALLBACK_DEFAULT_TTL_SECONDS,
  TELEGRAM_DOUBLE_TAP_WINDOW_MS,
  TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
  TELEGRAM_LANGUAGE_NOTICE_TEXT,
  TELEGRAM_MAIN_MENU_TEXT,
  TELEGRAM_STALE_CHOICE_TEXT,
  deriveTelegramCallbackSecret,
  resolveTelegramButtonAction,
  resolveTelegramWorkerChoice,
  verifyTelegramCallbackData,
} from "./telegram-buttons.ts";
import { TelegramConversationLock } from "./telegram-outbound.ts";
import type {
  ClaimedTelegramDisclosure,
  TelegramCallbackFreshnessState,
  TelegramConversationStatusSummary,
  TelegramRouteRecord,
  TelegramRouteState,
  TelegramStoredUpdate,
} from "./telegram-store.ts";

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
    | "start_disclosed"
    | "start_ignored"
    | "menu_sent"
    | "language_sent"
    | "status_sent"
    | "callback_solved"
    | "opted_out"
    | "ignored_opted_out"
    | "ignored_double_tap"
    | "ignored_stale_choice"
    | "rate_limited"
    | "ignored_update"
    | "ignored_non_private_chat"
    | "ignored_bot"
    | "ignored_non_text"
    | "ignored_callback_invalid"
    | "ignored_callback_expired"
    | "ignored_callback_stale"
    | "ignored_callback_takeover"
    | "ignored_callback_automation_off"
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
  noticeKind: "disclosure" | "optout" | "callback_solved" | "menu" | "language" | "status" | "stale_choice";
}

export interface TelegramIntakeMeta {
  updateId: number;
  rawChatId: string;
  rawUserId: string;
  locale: TelegramLocale;
  disclosureNoticeKey: string;
}

export interface TelegramInboundSinkInput extends InboundSinkInput {
  /** Adapter-private metadata consumed ONLY inside the intake transaction to persist protected route/disclosure/update_id atomically. */
  telegramMeta?: TelegramIntakeMeta;
  /** Optional canonical routing phrase mapped from a reply-keyboard button while transcript.body preserves worker's verbatim choice. */
  routingText?: string;
}

export interface TelegramIngressDeps {
  inboundSink: (input: TelegramInboundSinkInput) => Promise<DurableReceipt | null>;
  /** True when inboundSink persists desk_telegram_routes + disclosed_at + desk_telegram_updates inside the intake DB transaction. */
  atomicIntakeTransaction?: boolean;
  /** Protected route callback storing raw telegram_chat_id / telegram_user_id ONLY in desk_telegram_routes. */
  onTelegramRoute?: (route: TelegramRouteRecord) => void | Promise<void>;
  /** Protected state lookup for first-contact disclosure and opt-out flags against opaque worker_ref. */
  getRouteState?: (lookup: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
  }) => Promise<TelegramRouteState | null>;
  /** Atomically records route + disclosure marker + update_id receipt on /start in one transaction with ZERO case/event writes. */
  onRecordStartContact?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    updateId: number;
    workerRef: string;
    conversationId: string;
    telegramChatId: string;
    telegramUserId: string;
    language: TelegramLocale;
    noticeKey: string;
    at: string;
  }) => void | Promise<void>;
  /** Records update_id receipt for a repeat /start command so replays cost zero rate-limit budget. */
  onRecordStartUpdate?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    updateId: number;
    workerRef: string;
    conversationId: string;
    at: string;
  }) => void | Promise<void>;
  /** Fallback non-transactional disclosure marker (used only when atomicIntakeTransaction is false). */
  onMarkDisclosed?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    conversationId: string;
    language: TelegramLocale;
    noticeKey: string;
    at: string;
  }) => void | Promise<void>;
  /** Atomic durable once-only disclosure claim shared across initial send, webhook replay, and recovery runs. */
  claimDisclosureForSend?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    at: string;
  }) => Promise<ClaimedTelegramDisclosure | null>;
  /** Finalizes an active disclosure claim after the send attempt completes. */
  completeDisclosureClaim?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    claimId: string;
    outcome: "delivered" | "failed" | "unknown";
    at: string;
  }) => Promise<void>;
  /** Marks first-contact disclosure delivered (legacy fallback when claim hooks are absent). */
  onMarkDisclosureDelivered?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    at: string;
  }) => void | Promise<void>;
  /** Marks opt-out atomically against opaque worker_ref; returns { newlyOptedOut } so only one STOP confirms. */
  onMarkOptedOut?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    workerRef: string;
    conversationId: string;
    language: TelegramLocale;
    at: string;
  }) => Promise<{ newlyOptedOut: boolean } | void> | { newlyOptedOut: boolean } | void;
  /**
   * Sends a direct Telegram bot notice (ONLY for first-contact disclosure and STOP opt-out confirmation).
   * Returns true if explicitly accepted by Telegram, false if explicitly rejected, or throws on uncertain error.
   */
  sendBotNotice?: (input: TelegramBotNoticeInput) => Promise<boolean | void>;
  /** Persistent update_id dedup lookup (returns DurableReceipt for message intake or { kind: "start" } for /start). */
  getUpdateReceipt?: (lookup: {
    environment: "local" | "staging";
    inboxId: string;
    updateId: number;
  }) => Promise<TelegramStoredUpdate | null>;
  /** Fallback persistent update_id dedup write (used only when atomicIntakeTransaction is false). */
  recordUpdateReceipt?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    updateId: number;
    receipt: DurableReceipt;
    at: string;
  }) => Promise<void>;
  /** Stores protected transcript (text_ref) for Staff Desk viewing (DB write only, no outbound send). */
  onStoreTranscript?: (input: {
    event: InboundEvent;
    transcript: Transcript;
    receipt: DurableReceipt;
  }) => void | Promise<void>;
  /** Post-commit outbound hook (runs OUTSIDE conversationLock so outbound check-and-send never deadlocks). */
  onTranscript?: (input: {
    event: InboundEvent;
    transcript: Transcript;
    receipt: DurableReceipt;
    disclosureDelivered: boolean;
  }) => void | Promise<void>;
  /** Shared per-conversation lock coordinated with telegram-outbound check-and-send. */
  conversationLock?: TelegramConversationLock;
  /** Optional opaque-only warning logger (never logs raw chat/user IDs, tokens, or message text). */
  onRateLimited?: (info: { workerRef: string; cooldownSeconds: number }) => void;
  rateLimiter?: TelegramInboundRateLimiter;
  /** Inline callback TTL in seconds (default 900s / 15m). */
  callbackTtlSeconds?: number;
  /** Durable single-use check for callback_query dedupe_key (per tapped message). */
  hasCallbackDedupeReceipt?: (lookup: {
    environment: "local" | "staging";
    inboxId: string;
    dedupeKey: string;
  }) => Promise<boolean>;
  /** Records non-pipeline callback_query consumption (e.g., Solved or stopped by takeover). */
  recordCallbackReceipt?: (input: {
    environment: "local" | "staging";
    inboxId: string;
    updateId: number;
    dedupeKey: string;
    workerRef: string;
    conversationId: string;
    effectKind:
      | "callback_solved"
      | "callback_stopped"
      | "menu_command"
      | "language_command"
      | "status_command"
      | "stale_choice";
    effectId: string;
    at: string;
  }) => Promise<void>;
  /** Checks live global kill switch + per-conversation staff takeover state before acting on bot buttons. */
  getAutomationControlState?: (lookup: {
    environment: "local" | "staging";
    conversationId: string;
  }) => Promise<{ globalAutomationEnabled: boolean; conversationAutomationState: "auto" | "human" }>;
  /** Queries latest superseding timestamps for P2 stale/superseded faq_solved & faq_human callbacks (FR-019). */
  getCallbackFreshnessState?: (lookup: {
    environment: "local" | "staging";
    inboxId: string;
    conversationId: string;
  }) => Promise<TelegramCallbackFreshnessState>;
  /** Cancels any active pre-case clarifying intake on Back / Main menu / /menu (wrong-tap recovery, FR-023). */
  cancelPrecaseClarifySession?: (input: { conversationId: string; at: string }) => Promise<boolean>;
  /** Checks whether an active pre-case clarifying intake session currently exists (for stale 'Other' guard). */
  hasActiveClarifySession?: (input: { conversationId: string }) => Promise<boolean>;
  /** Queries factual open-case / automation status for /status command (zero invented ETA/SLA). */
  getConversationStatusSummary?: (lookup: {
    environment: "local" | "staging";
    inboxId: string;
    conversationId: string;
  }) => Promise<TelegramConversationStatusSummary>;
  /** Rapid duplicate reply-button tap window in ms (default 5000ms). */
  doubleTapWindowMs?: number;
  /** Sends Telegram answerCallbackQuery acknowledgment. */
  answerCallbackQuery?: (input: { callbackQueryId: string; text?: string }) => Promise<boolean | void>;
  /** Removes inline keyboard from the tapped Telegram message via editMessageReplyMarkup. */
  clearInlineKeyboard?: (input: { rawChatId: string; messageId: number }) => Promise<boolean | void>;
  /** Edits the tapped bot message text to append "Selected: <label>" and remove inline buttons. */
  editMessageSelected?: (input: { rawChatId: string; messageId: number; text: string }) => Promise<boolean | void>;
  newEventId?: () => string;
  now?: () => Date;
}

const IGNORED_NON_TEXT_MESSAGE_KEYS = [
  "sticker",
  "location",
  "venue",
  "contact",
  "poll",
  "dice",
] as const;

type TelegramAttachmentMessageType = "image" | "document" | "audio" | "video";

function detectTelegramAttachmentType(msg: Record<string, unknown>): TelegramAttachmentMessageType | null {
  if ("photo" in msg && msg.photo !== undefined) return "image";
  if ("document" in msg && msg.document !== undefined) return "document";
  if (("voice" in msg && msg.voice !== undefined) || ("audio" in msg && msg.audio !== undefined)) return "audio";
  if (
    ("video" in msg && msg.video !== undefined) ||
    ("video_note" in msg && msg.video_note !== undefined) ||
    ("animation" in msg && msg.animation !== undefined)
  ) {
    return "video";
  }
  return null;
}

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

/**
 * Matches ONLY a complete /start command token:
 *   /start, /start@BotName, /start <payload>, /start@BotName <payload> (case-insensitive).
 * Non-space, non-@ suffixes such as /startXYZ are treated as normal worker messages.
 */
export function isStartCommand(text: string): boolean {
  return /^\/start(?:@[a-z0-9_]+)?(?:\s|$)/i.test(text.trim());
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

/**
 * Derives a deterministic single-use provider message ID for a callback tap on a specific
 * Telegram bot message (chat_id, message_id). Separate prefix ("wamid.tgcb_") ensures zero
 * collision with inbound free-text message IDs ("wamid.tg_"), while guaranteeing that any
 * second tap on the same message shares the exact same dedupe_key.
 */
export function deriveTelegramCallbackProviderMessageId(
  rawChatId: string,
  rawMessageId: number,
  salt: string,
): string {
  const digest = createHmac("sha256", salt)
    .update(`tg:cb:${rawChatId}:${rawMessageId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `wamid.tgcb_${digest}`;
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
  const conversationLock = deps.conversationLock ?? new TelegramConversationLock();
  const seenMemoryUpdates = new Map<number, DurableReceipt>();
  const seenMemoryStartUpdates = new Set<number>();
  const seenMemoryCallbackUpdates = new Set<number>();
  const seenMemoryCallbackDedupeKeys = new Set<string>();
  const lastButtonTapByConv = new Map<string, { buttonKey: string; atMs: number }>();
  const deliveredNoticeKeys = new Set<string>();
  const callbackSigningSecret = deriveTelegramCallbackSecret(resolved.webhookSecret, resolved.workerRefSalt);
  const callbackTtlSeconds = deps.callbackTtlSeconds ?? TELEGRAM_CALLBACK_DEFAULT_TTL_SECONDS;
  const doubleTapWindowMs = deps.doubleTapWindowMs ?? TELEGRAM_DOUBLE_TAP_WINDOW_MS;

  /**
   * Claims the disclosure durably ONCE before sending (shared across initial webhook,
   * webhook replay, and recovery runs). Lost claim -> no send, no retry by the loser.
   */
  async function claimAndDeliverDisclosure(params: {
    workerRef: string;
    conversationId: string;
    locale: TelegramLocale;
    noticeKey: string;
    at: string;
  }): Promise<{ sent: boolean; alreadyDelivered: boolean }> {
    if (!deps.sendBotNotice) {
      return { sent: false, alreadyDelivered: true };
    }

    // Primary path: durable atomic PostgreSQL row-level claim (UPDATE ... WHERE disclosure_state = 'pending' RETURNING ...)
    if (deps.claimDisclosureForSend && deps.completeDisclosureClaim) {
      const claim = await deps.claimDisclosureForSend({
        environment: resolved.environment,
        inboxId: resolved.inboxId,
        workerRef: params.workerRef,
        at: params.at,
      });
      if (!claim) {
        // Lost claim (already delivered, currently being sent by another winner, unknown, or opted out) -> NO send!
        const fresh = deps.getRouteState
          ? await deps.getRouteState({
              environment: resolved.environment,
              inboxId: resolved.inboxId,
              workerRef: params.workerRef,
            })
          : null;
        return { sent: false, alreadyDelivered: Boolean(fresh?.disclosureDeliveredAt) };
      }

      let outcome: "delivered" | "failed" | "unknown";
      try {
        const res = await deps.sendBotNotice({
          environment: claim.environment,
          inboxId: claim.inboxId,
          workerRef: claim.workerRef,
          conversationId: claim.conversationId,
          text: TELEGRAM_DISCLOSURE_TEXT[claim.language],
          idempotencyKey: claim.idempotencyKey,
          noticeKind: "disclosure",
        });
        outcome = res === false ? "failed" : "delivered";
      } catch {
        outcome = "unknown";
      }

      await deps.completeDisclosureClaim({
        environment: claim.environment,
        inboxId: claim.inboxId,
        workerRef: claim.workerRef,
        claimId: claim.claimId,
        outcome,
        at: now().toISOString(),
      });

      if (outcome === "delivered") {
        deliveredNoticeKeys.add(claim.idempotencyKey);
        return { sent: true, alreadyDelivered: false };
      }
      return { sent: false, alreadyDelivered: false };
    }

    // Fallback when running standalone without DB claim hooks (unit-test only).
    if (deliveredNoticeKeys.has(params.noticeKey)) {
      return { sent: false, alreadyDelivered: true };
    }
    try {
      const res = await deps.sendBotNotice({
        environment: resolved.environment,
        inboxId: resolved.inboxId,
        workerRef: params.workerRef,
        conversationId: params.conversationId,
        text: TELEGRAM_DISCLOSURE_TEXT[params.locale],
        idempotencyKey: params.noticeKey,
        noticeKind: "disclosure",
      });
      if (res !== false) {
        deliveredNoticeKeys.add(params.noticeKey);
        if (deps.onMarkDisclosureDelivered) {
          await deps.onMarkDisclosureDelivered({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef: params.workerRef,
            at: params.at,
          });
        }
        return { sent: true, alreadyDelivered: false };
      }
      return { sent: false, alreadyDelivered: false };
    } catch {
      return { sent: false, alreadyDelivered: false };
    }
  }

  async function processPrivateMessage(input: {
    updateId: number;
    rawChatId: string;
    rawUserId: string;
    messageId: number;
    msgDate: unknown;
    text: string;
    messageType: "text" | TelegramAttachmentMessageType;
    attachmentPresent: boolean;
    locale: TelegramLocale;
    workerRef: string;
    conversationId: string;
  }): Promise<TelegramIngressResponse> {
    const {
      updateId,
      rawChatId,
      rawUserId,
      messageId,
      msgDate,
      text,
      messageType,
      attachmentPresent,
      locale,
      workerRef,
      conversationId,
    } = input;
    const receivedAt = now().toISOString();
    const disclosureKey = deriveTelegramDisclosureNoticeKey(resolved.environment, resolved.inboxId, workerRef);

    // Phase 1: Critical section under per-conversation lock (DB state reads/commits ONLY — never holds lock across network sends).
    type LockedOutcome =
      | { kind: "done"; response: TelegramIngressResponse }
      | { kind: "replay"; receipt?: DurableReceipt; retryDisclosure: boolean; disclosureLocale: TelegramLocale; disclosureKey: string }
      | { kind: "start"; disclosureLocale: TelegramLocale; disclosureKey: string }
      | { kind: "opted_out"; sendConfirmation: boolean }
      | {
          kind: "bot_notice";
          response: TelegramIngressResponse;
          text: string;
          idempotencyKey: string;
          noticeKind: TelegramBotNoticeInput["noticeKind"];
        }
      | {
          kind: "committed";
          receipt: DurableReceipt;
          event: InboundEvent;
          transcript: Transcript;
          tryDisclosure: boolean;
          disclosureLocale: TelegramLocale;
          disclosureKey: string;
        };

    const locked: LockedOutcome = await conversationLock.run(conversationId, async () => {
      // 1. Check fresh disclosure / opt-out state under per-conversation lock.
      const routeState = deps.getRouteState
        ? await deps.getRouteState({ environment: resolved.environment, inboxId: resolved.inboxId, workerRef })
        : null;

      // 2. Inbound update_id dedup BEFORE rate-limit charge (covers BOTH normal messages AND /start).
      const persistedDup = deps.getUpdateReceipt
        ? await deps.getUpdateReceipt({ environment: resolved.environment, inboxId: resolved.inboxId, updateId })
        : null;
      if (
        (persistedDup && "kind" in persistedDup && (persistedDup.kind === "start" || persistedDup.kind === "callback")) ||
        seenMemoryStartUpdates.has(updateId) ||
        seenMemoryCallbackUpdates.has(updateId)
      ) {
        const retryDisclosure = Boolean(
          routeState?.disclosedAt && !routeState.disclosureDeliveredAt && !routeState.optedOutAt,
        );
        return {
          kind: "replay",
          retryDisclosure,
          disclosureLocale: routeState?.disclosureLocale ?? locale,
          disclosureKey: routeState?.disclosureNoticeKey ?? disclosureKey,
        };
      }
      const dupReceipt =
        (persistedDup && !("kind" in persistedDup) ? persistedDup : null) ?? seenMemoryUpdates.get(updateId) ?? null;
      if (dupReceipt) {
        const retryDisclosure = Boolean(
          routeState?.disclosedAt && !routeState.disclosureDeliveredAt && !routeState.optedOutAt,
        );
        return {
          kind: "replay",
          receipt: { ...dupReceipt, status: "replay" },
          retryDisclosure,
          disclosureLocale: routeState?.disclosureLocale ?? locale,
          disclosureKey: routeState?.disclosureNoticeKey ?? disclosureKey,
        };
      }

      // 3. Already opted out -> ignore completely (0 cases, 0 sends).
      if (routeState?.optedOutAt) {
        return { kind: "done", response: { status: 200, outcome: "ignored_opted_out" } };
      }

      // 4. STOP / /stop MUST be evaluated BEFORE the rate limiter:
      //    STOP never counts toward the limit and is never rate-limited.
      if (!attachmentPresent && isStopCommand(text)) {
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
          let newlyOptedOut = true;
          if (deps.onMarkOptedOut) {
            const markRes = await deps.onMarkOptedOut({
              environment: resolved.environment,
              inboxId: resolved.inboxId,
              workerRef,
              conversationId,
              language: locale,
              at: receivedAt,
            });
            if (markRes && typeof markRes.newlyOptedOut === "boolean") {
              newlyOptedOut = markRes.newlyOptedOut;
            }
          }
          return { kind: "opted_out", sendConfirmation: newlyOptedOut };
        } catch {
          return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
        }
      }

      // 5. Per-user inbound rate limit: max 10 messages/min; over limit -> ignore for 5 minutes (opaque-only log).
      if (!rateLimiter.checkAndRecord(workerRef)) {
        if (deps.onRateLimited) {
          deps.onRateLimited({ workerRef, cooldownSeconds: 300 });
        } else {
          console.warn(`[telegram] inbound rate limit exceeded worker_ref=${workerRef} cooldown_sec=300`);
        }
        return { kind: "done", response: { status: 200, outcome: "rate_limited" } };
      }

      // 6. /start (complete /start token only): NEVER creates a case — first contact or not.
      //    First /start records disclosure + update_id receipt durably and delivers once; repeat /start
      //    records update_id receipt and sends nothing.
      if (!attachmentPresent && isStartCommand(text)) {
        if (routeState?.disclosureDeliveredAt) {
          try {
            if (deps.onRecordStartUpdate) {
              await deps.onRecordStartUpdate({
                environment: resolved.environment,
                inboxId: resolved.inboxId,
                updateId,
                workerRef,
                conversationId,
                at: receivedAt,
              });
            }
            seenMemoryStartUpdates.add(updateId);
          } catch {
            return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
          }
          return {
            kind: "done",
            response: { status: 200, outcome: "start_ignored", disclosure_sent: false },
          };
        }
        try {
          if (!routeState?.disclosedAt) {
            if (deps.onRecordStartContact) {
              await deps.onRecordStartContact({
                environment: resolved.environment,
                inboxId: resolved.inboxId,
                updateId,
                workerRef,
                conversationId,
                telegramChatId: rawChatId,
                telegramUserId: rawUserId,
                language: locale,
                noticeKey: disclosureKey,
                at: receivedAt,
              });
            } else {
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
              if (deps.onMarkDisclosed) {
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
              if (deps.onRecordStartUpdate) {
                await deps.onRecordStartUpdate({
                  environment: resolved.environment,
                  inboxId: resolved.inboxId,
                  updateId,
                  workerRef,
                  conversationId,
                  at: receivedAt,
                });
              }
            }
          } else if (deps.onRecordStartUpdate) {
            await deps.onRecordStartUpdate({
              environment: resolved.environment,
              inboxId: resolved.inboxId,
              updateId,
              workerRef,
              conversationId,
              at: receivedAt,
            });
          }
          seenMemoryStartUpdates.add(updateId);
          return {
            kind: "start",
            disclosureLocale: routeState?.disclosureLocale ?? locale,
            disclosureKey: routeState?.disclosureNoticeKey ?? disclosureKey,
          };
        } catch {
          return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
        }
      }

      // 6b. Telegram Reply-Keyboard UX, Menu Commands (/menu, /human, /language, /status),
      //     Solved confirmation, wrong-tap recovery (Back / Main menu), double-tap & stale-choice guards (FR-023).
      let routingTextOverride: string | undefined;
      if (!attachmentPresent) {
        const choice = resolveTelegramWorkerChoice(text);
        if (choice) {
          const nowMs = now().getTime();
          const lastTap = lastButtonTapByConv.get(conversationId);
          const bypassDoubleTap = choice.kind === "route_text" && choice.allowDoubleTapBypass === true;
          if (
            !bypassDoubleTap &&
            lastTap &&
            lastTap.buttonKey === choice.buttonKey &&
            nowMs - lastTap.atMs >= 0 &&
            nowMs - lastTap.atMs < doubleTapWindowMs
          ) {
            seenMemoryCallbackUpdates.add(updateId);
            return {
              kind: "done",
              response: { status: 200, outcome: "ignored_double_tap", disclosure_sent: false },
            };
          }
          lastButtonTapByConv.set(conversationId, { buttonKey: choice.buttonKey, atMs: nowMs });

          const ensureRouteSaved = async () => {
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
          };
          const recordCmd = async (
            effectKind:
              | "callback_solved"
              | "callback_stopped"
              | "menu_command"
              | "language_command"
              | "status_command"
              | "stale_choice",
            effectId: string,
          ) => {
            if (deps.recordCallbackReceipt) {
              await deps.recordCallbackReceipt({
                environment: resolved.environment,
                inboxId: resolved.inboxId,
                updateId,
                dedupeKey: `${resolved.environment}:${resolved.phoneNumberId}:${deriveTelegramProviderMessageId(rawChatId, messageId, resolved.workerRefSalt)}`,
                workerRef,
                conversationId,
                effectKind,
                effectId,
                at: receivedAt,
              });
            }
            seenMemoryCallbackUpdates.add(updateId);
          };

          if (choice.kind === "nav_back" || choice.kind === "nav_menu") {
            try {
              await ensureRouteSaved();
              const ctrl = deps.getAutomationControlState
                ? await deps.getAutomationControlState({ environment: resolved.environment, conversationId })
                : { globalAutomationEnabled: true, conversationAutomationState: "auto" as const };
              if (!ctrl.globalAutomationEnabled || ctrl.conversationAutomationState === "human") {
                await recordCmd("callback_stopped", `nav_stop:${messageId}`);
                return {
                  kind: "bot_notice",
                  text: APPROVED_TELEGRAM_CALLBACK_ACKS.takeover,
                  idempotencyKey: `tg:takeover:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`,
                  noticeKind: "stale_choice",
                  response: {
                    status: 200,
                    outcome: !ctrl.globalAutomationEnabled
                      ? "ignored_callback_automation_off"
                      : "ignored_callback_takeover",
                    disclosure_sent: false,
                  },
                };
              }
              if (deps.cancelPrecaseClarifySession) {
                await deps.cancelPrecaseClarifySession({ conversationId, at: receivedAt });
              }
              await recordCmd("menu_command", `menu:${messageId}`);
              return {
                kind: "bot_notice",
                text: TELEGRAM_MAIN_MENU_TEXT,
                idempotencyKey: `tg:menu:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`,
                noticeKind: "menu",
                response: { status: 200, outcome: "menu_sent", disclosure_sent: false },
              };
            } catch {
              return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
            }
          }

          if (choice.kind === "cmd_language") {
            try {
              await ensureRouteSaved();
              const ctrl = deps.getAutomationControlState
                ? await deps.getAutomationControlState({ environment: resolved.environment, conversationId })
                : { globalAutomationEnabled: true, conversationAutomationState: "auto" as const };
              await recordCmd("language_command", `lang:${messageId}`);
              const pausedOrHuman = !ctrl.globalAutomationEnabled || ctrl.conversationAutomationState === "human";
              return {
                kind: "bot_notice",
                text: TELEGRAM_LANGUAGE_NOTICE_TEXT,
                idempotencyKey: pausedOrHuman
                  ? `tg:takeover:lang:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`
                  : `tg:lang:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`,
                noticeKind: "language",
                response: { status: 200, outcome: "language_sent", disclosure_sent: false },
              };
            } catch {
              return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
            }
          }

          if (choice.kind === "cmd_status") {
            try {
              await ensureRouteSaved();
              const summary = deps.getConversationStatusSummary
                ? await deps.getConversationStatusSummary({
                    environment: resolved.environment,
                    inboxId: resolved.inboxId,
                    conversationId,
                  })
                : { openCaseCount: 0, latestCaseState: null, automationState: "auto" as const, hasSolvedFeedback: false };
              await recordCmd("status_command", `status:${messageId}`);
              const hasOpen = summary.openCaseCount > 0;
              const statusText = hasOpen
                ? summary.latestCaseState === "claimed" || summary.automationState === "human"
                  ? "Your request is open and with a colleague. You can reply here to add details."
                  : "Your request is open and waiting for a colleague. You can reply here to add details."
                : "You have no open request right now. Choose a topic below or write your question in one sentence.";
              return {
                kind: "bot_notice",
                text: statusText,
                idempotencyKey: hasOpen
                  ? `tg:status:open:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`
                  : `tg:status:idle:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`,
                noticeKind: "status",
                response: { status: 200, outcome: "status_sent", disclosure_sent: false },
              };
            } catch {
              return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
            }
          }

          if (choice.kind === "faq_solved") {
            try {
              await ensureRouteSaved();
              if (deps.getAutomationControlState) {
                const ctrl = await deps.getAutomationControlState({
                  environment: resolved.environment,
                  conversationId,
                });
                if (!ctrl.globalAutomationEnabled || ctrl.conversationAutomationState === "human") {
                  await recordCmd("callback_stopped", `cb_stop:${messageId}`);
                  return {
                    kind: "bot_notice",
                    text: APPROVED_TELEGRAM_CALLBACK_ACKS.takeover,
                    idempotencyKey: `tg:takeover:solved:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`,
                    noticeKind: "stale_choice",
                    response: {
                      status: 200,
                      outcome: !ctrl.globalAutomationEnabled
                        ? "ignored_callback_automation_off"
                        : "ignored_callback_takeover",
                      disclosure_sent: false,
                    },
                  };
                }
              }

              if (deps.getCallbackFreshnessState) {
                const freshness = await deps.getCallbackFreshnessState({
                  environment: resolved.environment,
                  inboxId: resolved.inboxId,
                  conversationId,
                });
                const faqMs = freshness.latestRecentFaqMs ?? null;
                const expired = faqMs === null || nowMs - faqMs > callbackTtlSeconds * 1000;
                const supersededByState =
                  faqMs !== null &&
                  ((freshness.latestCallbackSolvedMs !== null && freshness.latestCallbackSolvedMs >= faqMs) ||
                    (freshness.latestOpenCaseMs !== null && freshness.latestOpenCaseMs >= faqMs) ||
                    (freshness.latestActiveIntakeMs !== null && freshness.latestActiveIntakeMs >= faqMs));
                if (expired || supersededByState) {
                  await recordCmd("stale_choice", `stale_solved:${messageId}`);
                  return {
                    kind: "bot_notice",
                    text: supersededByState
                      ? APPROVED_TELEGRAM_CALLBACK_ACKS.already_handled
                      : APPROVED_TELEGRAM_CALLBACK_ACKS.expired,
                    idempotencyKey: `tg:stale:solved:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`,
                    noticeKind: "stale_choice",
                    response: { status: 200, outcome: "ignored_callback_stale", disclosure_sent: false },
                  };
                }
              }

              await recordCmd("callback_solved", `cb_solved:${messageId}`);
              return {
                kind: "bot_notice",
                text: TELEGRAM_FAQ_SOLVED_CLOSING_TEXT,
                idempotencyKey: `tg:cb_solved:${resolved.environment}:${resolved.inboxId}:${conversationId}:${messageId}`,
                noticeKind: "callback_solved",
                response: { status: 200, outcome: "callback_solved", disclosure_sent: false },
              };
            } catch {
              return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
            }
          }

          if (choice.kind === "other_choice") {
            const ctrl = deps.getAutomationControlState
              ? await deps.getAutomationControlState({ environment: resolved.environment, conversationId })
              : { globalAutomationEnabled: true, conversationAutomationState: "auto" as const };
            if (
              ctrl.globalAutomationEnabled &&
              ctrl.conversationAutomationState === "auto" &&
              deps.hasActiveClarifySession &&
              !(await deps.hasActiveClarifySession({ conversationId }))
            ) {
              try {
                await ensureRouteSaved();
                await recordCmd("stale_choice", `stale_other:${messageId}`);
                return {
                  kind: "bot_notice",
                  text: TELEGRAM_STALE_CHOICE_TEXT,
                  idempotencyKey: `tg:stale:other:${resolved.environment}:${resolved.inboxId}:${conversationId}:${updateId}`,
                  noticeKind: "stale_choice",
                  response: { status: 200, outcome: "ignored_stale_choice", disclosure_sent: false },
                };
              } catch {
                return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
              }
            }
            routingTextOverride = choice.routingText;
          }

          if (choice.kind === "route_text") {
            routingTextOverride = choice.routingText;
          }
        }
      }

      const providerMessageId = deriveTelegramProviderMessageId(rawChatId, messageId, resolved.workerRefSalt);
      const dedupeKey = `${resolved.environment}:${resolved.phoneNumberId}:${providerMessageId}`;
      const eventId = newEventId();
      const occurredAt = isPositiveSafeInt(msgDate) ? new Date(msgDate * 1000).toISOString() : receivedAt;
      // Never store raw attachment metadata/file_ids or unredacted attachment captions in desk_transcripts.
      const textRef = attachmentPresent ? null : `text_ref:${eventId}`;

      // Canonical frozen InboundEvent (contracts/inbound-event.schema.json) — zero raw chat/user/file IDs.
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
        message_type: messageType,
        attachment_present: attachmentPresent,
        text_ref: textRef,
        locale_hint: locale,
        provider_timestamp: occurredAt,
        received_at: receivedAt,
      };

      const transcript: Transcript = {
        text_ref: textRef ?? `attachment:${eventId}`,
        body: text,
      };

      try {
        // Wait for committed PostgreSQL DurableReceipt BEFORE returning HTTP 200.
        // When atomicIntakeTransaction is true, route + disclosed_at + disclosure_notice_key + update_id
        // commit or roll back inside the EXACT SAME PostgreSQL transaction as the case/FAQ receipt.
        const receipt = await deps.inboundSink({
          event,
          transcript,
          ...(routingTextOverride ? { routingText: routingTextOverride } : {}),
          telegramMeta: {
            updateId,
            rawChatId,
            rawUserId,
            locale,
            disclosureNoticeKey: disclosureKey,
          },
        });
        if (receipt === null) {
          return { kind: "done", response: { status: 200, outcome: "no_effect" } };
        }
        if (!isValidReceipt(receipt, event)) {
          return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
        }

        if (!deps.atomicIntakeTransaction) {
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
          const isFirstContact = !routeState?.disclosedAt && receipt.status !== "replay";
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
          if (deps.recordUpdateReceipt) {
            await deps.recordUpdateReceipt({
              environment: resolved.environment,
              inboxId: resolved.inboxId,
              updateId,
              receipt,
              at: receivedAt,
            });
          }
        }

        seenMemoryUpdates.set(updateId, receipt);

        if (deps.onStoreTranscript) {
          await deps.onStoreTranscript({ event, transcript, receipt });
        }

        const alreadyDelivered = Boolean(routeState?.disclosureDeliveredAt);
        return {
          kind: "committed",
          receipt,
          event,
          transcript,
          tryDisclosure: !alreadyDelivered,
          disclosureLocale: routeState?.disclosureLocale ?? locale,
          disclosureKey: routeState?.disclosureNoticeKey ?? disclosureKey,
        };
      } catch {
        return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
      }
    });

    // Phase 2: Outbound network delivery (runs OUTSIDE conversationLock; telegramSender acquires conversationLock
    // atomically around its post-pacing opt-out recheck + fetch so STOP always wins with zero deadlock).
    if (locked.kind === "done") {
      return locked.response;
    }

    if (locked.kind === "bot_notice") {
      if (deps.sendBotNotice) {
        try {
          await deps.sendBotNotice({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef,
            conversationId,
            text: locked.text,
            idempotencyKey: locked.idempotencyKey,
            noticeKind: locked.noticeKind,
          });
        } catch {
          // Receipt is already durably committed.
        }
      }
      return locked.response;
    }

    if (locked.kind === "opted_out") {
      if (locked.sendConfirmation && deps.sendBotNotice) {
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
          // Opt-out is already durably committed.
        }
      }
      return { status: 200, outcome: locked.sendConfirmation ? "opted_out" : "ignored_opted_out" };
    }

    if (locked.kind === "start") {
      const res = await claimAndDeliverDisclosure({
        workerRef,
        conversationId,
        locale: locked.disclosureLocale,
        noticeKey: locked.disclosureKey,
        at: receivedAt,
      });
      return {
        status: 200,
        outcome: res.sent ? "start_disclosed" : "start_ignored",
        disclosure_sent: res.sent,
      };
    }

    if (locked.kind === "replay") {
      let disclosureSentOnReplay = false;
      if (locked.retryDisclosure) {
        const res = await claimAndDeliverDisclosure({
          workerRef,
          conversationId,
          locale: locked.disclosureLocale,
          noticeKey: locked.disclosureKey,
          at: receivedAt,
        });
        disclosureSentOnReplay = res.sent;
      }
      return {
        status: 200,
        outcome: "replay",
        ...(locked.receipt ? { receipt: locked.receipt } : {}),
        disclosure_sent: disclosureSentOnReplay,
      };
    }

    let disclosureSent = false;
    let disclosureDelivered = !locked.tryDisclosure;
    if (locked.tryDisclosure) {
      const res = await claimAndDeliverDisclosure({
        workerRef,
        conversationId,
        locale: locked.disclosureLocale,
        noticeKey: locked.disclosureKey,
        at: receivedAt,
      });
      disclosureSent = res.sent;
      disclosureDelivered = res.sent || res.alreadyDelivered;
    }

    if (deps.onTranscript) {
      try {
        await deps.onTranscript({
          event: locked.event,
          transcript: locked.transcript,
          receipt: locked.receipt,
          disclosureDelivered,
        });
      } catch {
        // Post-commit dispatch errors must not turn a committed receipt into 503.
      }
    }

    return {
      status: 200,
      outcome: locked.receipt.status === "replay" ? "replay" : "committed",
      receipt: locked.receipt,
      disclosure_sent: disclosureSent,
    };
  }

  async function processCallbackQuery(params: {
    updateId: number;
    callbackQueryId: string;
    rawData: unknown;
    rawChatId: string;
    rawUserId: string;
    messageId: number;
    originalMessageText?: string;
    msgDate: unknown;
    locale: TelegramLocale;
    workerRef: string;
    conversationId: string;
  }): Promise<TelegramIngressResponse> {
    const {
      updateId,
      callbackQueryId,
      rawData,
      rawChatId,
      rawUserId,
      messageId,
      originalMessageText,
      msgDate,
      locale,
      workerRef,
      conversationId,
    } = params;

    const currentNow = now();
    const receivedAt = currentNow.toISOString();
    const scope = {
      environment: resolved.environment,
      inboxId: resolved.inboxId,
      workerRef,
      conversationId,
    };

    // 1. Verify HMAC signature + scope BEFORE expiry or any side effects (fail closed on tamper/wrong worker/wrong chat).
    const verified = verifyTelegramCallbackData({
      raw: rawData,
      signingSecret: callbackSigningSecret,
      scope,
      now: currentNow,
      ttlSeconds: callbackTtlSeconds,
    });
    if (!verified.ok && verified.reason !== "expired") {
      return { status: 200, outcome: "ignored_callback_invalid" };
    }

    const providerMessageId = deriveTelegramCallbackProviderMessageId(rawChatId, messageId, resolved.workerRefSalt);
    const dedupeKey = `${resolved.environment}:${resolved.phoneNumberId}:${providerMessageId}`;
    const disclosureKey = deriveTelegramDisclosureNoticeKey(resolved.environment, resolved.inboxId, workerRef);

    type LockedCallbackOutcome =
      | { kind: "done"; response: TelegramIngressResponse }
      | {
          kind: "ack_clear";
          response: TelegramIngressResponse;
          ackText?: string;
        }
      | {
          kind: "solved";
          response: TelegramIngressResponse;
          ackText: string;
          selectedLabel: string;
          closingText: string;
        }
      | {
          kind: "committed";
          event: InboundEvent;
          transcript: Transcript;
          receipt: DurableReceipt;
          ackText: string;
          selectedLabel: string;
          tryDisclosure: boolean;
          disclosureLocale: TelegramLocale;
          disclosureKey: string;
        };

    const locked: LockedCallbackOutcome = await conversationLock.run(conversationId, async () => {
      const routeState = deps.getRouteState
        ? await deps.getRouteState({ environment: resolved.environment, inboxId: resolved.inboxId, workerRef })
        : null;

      // 2. Opted-out workers -> ignore completely (0 cases, 0 sends, 0 API calls).
      if (routeState?.optedOutAt) {
        return { kind: "done", response: { status: 200, outcome: "ignored_opted_out" } };
      }

      // 3. Duplicate update_id OR single-use per-message consumption check BEFORE rate-limit charge.
      const persistedDup = deps.getUpdateReceipt
        ? await deps.getUpdateReceipt({ environment: resolved.environment, inboxId: resolved.inboxId, updateId })
        : null;
      const persistedMsgUsed = deps.hasCallbackDedupeReceipt
        ? await deps.hasCallbackDedupeReceipt({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            dedupeKey,
          })
        : false;
      if (
        persistedDup ||
        persistedMsgUsed ||
        seenMemoryUpdates.has(updateId) ||
        seenMemoryCallbackUpdates.has(updateId) ||
        seenMemoryCallbackDedupeKeys.has(dedupeKey)
      ) {
        const dupReceipt = persistedDup && !("kind" in persistedDup) ? { ...persistedDup, status: "replay" as const } : undefined;
        return {
          kind: "ack_clear",
          ackText: APPROVED_TELEGRAM_CALLBACK_ACKS.already_handled,
          response: {
            status: 200,
            outcome: "replay",
            ...(dupReceipt ? { receipt: dupReceipt } : {}),
            disclosure_sent: false,
          },
        };
      }

      // 4. Legitimately signed but expired / stale button -> ack + remove buttons, 0 pipeline side effects.
      if (!verified.ok) {
        return {
          kind: "ack_clear",
          ackText: APPROVED_TELEGRAM_CALLBACK_ACKS.expired,
          response: { status: 200, outcome: "ignored_callback_expired" },
        };
      }

      // 5. Per-user inbound rate limit.
      if (!rateLimiter.checkAndRecord(workerRef)) {
        if (deps.onRateLimited) {
          deps.onRateLimited({ workerRef, cooldownSeconds: 300 });
        } else {
          console.warn(`[telegram] inbound rate limit exceeded worker_ref=${workerRef} cooldown_sec=300`);
        }
        return { kind: "done", response: { status: 200, outcome: "rate_limited" } };
      }

      // 6. Staff takeover or global kill switch OFF stops bot buttons -> ack + remove buttons, 0 bot replies/cases.
      if (deps.getAutomationControlState) {
        const ctrl = await deps.getAutomationControlState({
          environment: resolved.environment,
          conversationId,
        });
        if (!ctrl.globalAutomationEnabled || ctrl.conversationAutomationState === "human") {
          seenMemoryCallbackUpdates.add(updateId);
          seenMemoryCallbackDedupeKeys.add(dedupeKey);
          if (deps.recordCallbackReceipt) {
            await deps.recordCallbackReceipt({
              environment: resolved.environment,
              inboxId: resolved.inboxId,
              updateId,
              dedupeKey,
              workerRef,
              conversationId,
              effectKind: "callback_stopped",
              effectId: `cb_stop:${messageId}`,
              at: receivedAt,
            });
          }
          return {
            kind: "ack_clear",
            ackText: APPROVED_TELEGRAM_CALLBACK_ACKS.takeover,
            response: {
              status: 200,
              outcome: !ctrl.globalAutomationEnabled
                ? "ignored_callback_automation_off"
                : "ignored_callback_takeover",
            },
          };
        }
      }

      // 6b. P2 Stale/superseded guard for After-FAQ buttons (FR-019):
      // Compare using (verified.issuedAtSec + 1) * 1000 so same-second taps are NEVER falsely marked stale,
      // while any newer turn, open human case, active intake, or prior callback_solved fails closed cleanly.
      if (
        (verified.action === "faq_solved" || verified.action === "faq_human") &&
        deps.getCallbackFreshnessState
      ) {
        const freshness = await deps.getCallbackFreshnessState({
          environment: resolved.environment,
          inboxId: resolved.inboxId,
          conversationId,
        });
        const cutoffMs = (verified.issuedAtSec + 1) * 1000;
        const supersededByState =
          (freshness.latestCallbackSolvedMs !== null && freshness.latestCallbackSolvedMs > cutoffMs) ||
          (freshness.latestOpenCaseMs !== null && freshness.latestOpenCaseMs > cutoffMs) ||
          (freshness.latestActiveIntakeMs !== null && freshness.latestActiveIntakeMs > cutoffMs);
        const supersededByTurn =
          freshness.latestInboundEventMs !== null && freshness.latestInboundEventMs > cutoffMs;
        if (supersededByState || supersededByTurn) {
          seenMemoryCallbackUpdates.add(updateId);
          seenMemoryCallbackDedupeKeys.add(dedupeKey);
          return {
            kind: "ack_clear",
            ackText: supersededByState
              ? APPROVED_TELEGRAM_CALLBACK_ACKS.already_handled
              : APPROVED_TELEGRAM_CALLBACK_ACKS.expired,
            response: { status: 200, outcome: "ignored_callback_stale" },
          };
        }
      }

      const resolution = resolveTelegramButtonAction(verified.action);

      // 7. After-FAQ "Solved" -> single-use durable receipt + ack + remove buttons, 0 cases, 0 LLM calls.
      if (resolution.kind === "faq_solved") {
        try {
          if (deps.recordCallbackReceipt) {
            await deps.recordCallbackReceipt({
              environment: resolved.environment,
              inboxId: resolved.inboxId,
              updateId,
              dedupeKey,
              workerRef,
              conversationId,
              effectKind: "callback_solved",
              effectId: `cb_solved:${messageId}`,
              at: receivedAt,
            });
          }
          seenMemoryCallbackUpdates.add(updateId);
          seenMemoryCallbackDedupeKeys.add(dedupeKey);
        } catch {
          return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
        }
        return {
          kind: "solved",
          ackText: resolution.ackText,
          selectedLabel: resolution.label,
          closingText: resolution.closingText,
          response: { status: 200, outcome: "callback_solved", disclosure_sent: false },
        };
      }

      // 8. All other verified buttons route canonical English text through the EXACT existing pipeline.
      const eventId = newEventId();
      const textRef = `text_ref:${eventId}`;
      const occurredAt = isPositiveSafeInt(msgDate) ? new Date(msgDate * 1000).toISOString() : receivedAt;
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
        locale_hint: "en",
        provider_timestamp: occurredAt,
        received_at: receivedAt,
      };
      const transcript: Transcript = {
        text_ref: textRef,
        body: resolution.text,
      };

      const telegramMeta: TelegramIntakeMeta = {
        updateId,
        rawChatId,
        rawUserId,
        locale: routeState?.disclosureLocale ?? locale,
        disclosureNoticeKey: routeState?.disclosureNoticeKey ?? disclosureKey,
      };

      let receipt: DurableReceipt | null;
      try {
        if (!deps.atomicIntakeTransaction && deps.onTelegramRoute) {
          await deps.onTelegramRoute({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef,
            conversationId,
            telegramChatId: rawChatId,
            telegramUserId: rawUserId,
          });
        }
        if (!deps.atomicIntakeTransaction && !routeState?.disclosedAt && deps.onMarkDisclosed) {
          await deps.onMarkDisclosed({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef,
            conversationId,
            language: telegramMeta.locale,
            noticeKey: telegramMeta.disclosureNoticeKey,
            at: receivedAt,
          });
        }
        receipt = await deps.inboundSink({
          event,
          transcript,
          telegramMeta,
        });
      } catch {
        return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
      }

      if (receipt === null) {
        return { kind: "done", response: { status: 200, outcome: "no_effect" } };
      }
      if (!isValidReceipt(receipt, event)) {
        return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
      }

      if (!deps.atomicIntakeTransaction && deps.recordUpdateReceipt) {
        try {
          await deps.recordUpdateReceipt({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            updateId,
            receipt,
            at: receivedAt,
          });
        } catch {
          return { kind: "done", response: { status: 503, outcome: "persistence_failed" } };
        }
      }

      seenMemoryUpdates.set(updateId, receipt);
      seenMemoryCallbackDedupeKeys.add(dedupeKey);

      if (!deps.atomicIntakeTransaction && deps.onStoreTranscript) {
        try {
          await deps.onStoreTranscript({ event, transcript, receipt });
        } catch {
          // Receipt is already durably committed.
        }
      }

      return {
        kind: "committed",
        event,
        transcript,
        receipt,
        ackText: resolution.ackText,
        selectedLabel: resolution.label,
        tryDisclosure: !routeState?.disclosureDeliveredAt,
        disclosureLocale: routeState?.disclosureLocale ?? locale,
        disclosureKey: routeState?.disclosureNoticeKey ?? disclosureKey,
      };
    });

    if (locked.kind === "done") {
      return locked.response;
    }

    // Legacy inline callback_query handler (pre-reply-keyboard messages only):
    // NEVER edits message text with "Selected:" history (FR-023) — only answers callback & clears stale inline markup.
    const ackText = locked.ackText;
    if (deps.answerCallbackQuery) {
      await deps.answerCallbackQuery({ callbackQueryId, text: ackText }).catch(() => {});
    }
    if (deps.clearInlineKeyboard) {
      await deps.clearInlineKeyboard({ rawChatId, messageId }).catch(() => {});
    }

    if (locked.kind === "ack_clear") {
      return locked.response;
    }

    if (locked.kind === "solved") {
      if (deps.sendBotNotice) {
        try {
          await deps.sendBotNotice({
            environment: resolved.environment,
            inboxId: resolved.inboxId,
            workerRef,
            conversationId,
            text: locked.closingText,
            idempotencyKey: `tg:cb_solved:${resolved.environment}:${resolved.inboxId}:${conversationId}:${messageId}`,
            noticeKind: "callback_solved",
          });
        } catch {
          // Callback solved receipt is already durably committed.
        }
      }
      return locked.response;
    }

    let disclosureSent = false;
    let disclosureDelivered = !locked.tryDisclosure;
    if (locked.tryDisclosure) {
      const res = await claimAndDeliverDisclosure({
        workerRef,
        conversationId,
        locale: locked.disclosureLocale,
        noticeKey: locked.disclosureKey,
        at: receivedAt,
      });
      disclosureSent = res.sent;
      disclosureDelivered = res.sent || res.alreadyDelivered;
    }

    if (deps.onTranscript) {
      try {
        await deps.onTranscript({
          event: locked.event,
          transcript: locked.transcript,
          receipt: locked.receipt,
          disclosureDelivered,
        });
      } catch {
        // Post-commit dispatch errors must not turn a committed receipt into 503.
      }
    }

    return {
      status: 200,
      outcome: locked.receipt.status === "replay" ? "replay" : "committed",
      receipt: locked.receipt,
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

    // Handle signed Telegram inline button callbacks (private 1:1 non-bot chats only).
    if ("callback_query" in parsed && parsed.callback_query !== undefined) {
      if (!isPlainRecord(parsed.callback_query)) {
        return { status: 200, outcome: "ignored_callback_invalid" };
      }
      const cq = parsed.callback_query;
      if (typeof cq.id !== "string" || !cq.id.trim() || !isPlainRecord(cq.from) || !isPlainRecord(cq.message)) {
        return { status: 200, outcome: "ignored_callback_invalid" };
      }
      if (cq.from.is_bot === true) {
        return { status: 200, outcome: "ignored_bot" };
      }
      const cqMsg = cq.message;
      if (!isPlainRecord(cqMsg.chat) || cqMsg.chat.type !== "private") {
        return { status: 200, outcome: "ignored_non_private_chat" };
      }
      if (
        !isPositiveSafeInt(cqMsg.chat.id) ||
        !isPositiveSafeInt(cq.from.id) ||
        !isPositiveSafeInt(cqMsg.message_id)
      ) {
        return { status: 200, outcome: "ignored_callback_invalid" };
      }
      const rawChatId = String(cqMsg.chat.id);
      const rawUserId = String(cq.from.id);
      const workerRef = deriveTelegramWorkerRef(rawUserId, resolved.workerRefSalt);
      const conversationId = deriveTelegramConversationId(resolved.environment, resolved.inboxId, workerRef);
      const locale = resolveTelegramLocale(cq.from.language_code);
      return processCallbackQuery({
        updateId,
        callbackQueryId: cq.id,
        rawData: cq.data,
        rawChatId,
        rawUserId,
        messageId: cqMsg.message_id,
        originalMessageText: typeof cqMsg.text === "string" ? cqMsg.text : undefined,
        msgDate: cqMsg.date,
        locale,
        workerRef,
        conversationId,
      });
    }

    // Ignore non-message updates (edited_message, channel_post, etc.) with 0 writes.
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

    // Private 1:1 attachments (photo, document, voice/audio, video) route to a SUP-11 human case + fixed notice
    // (never silently dropped, never answered by FAQ/LLM, never stores raw media/caption in desk_transcripts).
    const attachmentType = detectTelegramAttachmentType(msg);
    let text = "";
    let messageType: "text" | TelegramAttachmentMessageType = "text";
    let attachmentPresent = false;

    if (attachmentType) {
      messageType = attachmentType;
      attachmentPresent = true;
      text = "";
    } else {
      // Ignore non-attachment non-text updates (sticker, location, contact, poll, dice) or empty text with 0 writes.
      for (const mediaKey of IGNORED_NON_TEXT_MESSAGE_KEYS) {
        if (mediaKey in msg && msg[mediaKey] !== undefined) {
          return { status: 200, outcome: "ignored_non_text" };
        }
      }
      text = typeof msg.text === "string" ? msg.text.trim() : "";
      if (!text) {
        return { status: 200, outcome: "ignored_non_text" };
      }
    }

    if (!isPositiveSafeInt(msg.chat.id) || !isPositiveSafeInt(msg.from.id) || !isPositiveSafeInt(msg.message_id)) {
      return { status: 400, outcome: "invalid_payload" };
    }

    const rawChatId = String(msg.chat.id);
    const rawUserId = String(msg.from.id);
    const workerRef = deriveTelegramWorkerRef(rawUserId, resolved.workerRefSalt);
    const conversationId = deriveTelegramConversationId(resolved.environment, resolved.inboxId, workerRef);
    const locale = resolveTelegramLocale(msg.from.language_code);

    return processPrivateMessage({
      updateId,
      rawChatId,
      rawUserId,
      messageId: msg.message_id as number,
      msgDate: msg.date,
      text,
      messageType,
      attachmentPresent,
      locale,
      workerRef,
      conversationId,
    });
  };
}
