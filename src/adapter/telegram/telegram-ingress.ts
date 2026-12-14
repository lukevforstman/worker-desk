// Telegram DEMO transport webhook ingress adapter (DEMO ONLY — NOT production).
// Verifies X-Telegram-Bot-Api-Secret-Token in constant time, accepts ONLY 1:1 private text messages
// (ignoring groups, channels, bots, and non-text media/stickers/voice with zero DB writes),
// derives irreversible keyed-HMAC opaque worker_ref / conversation_id / provider_message_id so raw
// Telegram chat/user IDs NEVER enter core tables, normalizes to canonical InboundEvent, and waits
// for a committed PostgreSQL DurableReceipt before returning HTTP 200. Replays return exact original IDs.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { InboundSinkInput } from "../meta/ingress.ts";
import type { InboundEvent, Transcript } from "../meta/normalize.ts";
import { isValidReceipt, type DurableReceipt } from "../meta/receipt.ts";
import { validateTelegramConfig, type TelegramAdapterConfig } from "./config.ts";
import type { TelegramRouteRecord } from "./telegram-store.ts";

export interface TelegramWebhookRequest {
  rawBody: Buffer;
  secretTokenHeader?: string;
}

export interface TelegramIngressResponse {
  status: number;
  outcome:
    | "committed"
    | "replay"
    | "ignored_update"
    | "ignored_non_private_chat"
    | "ignored_bot"
    | "ignored_non_text"
    | "no_effect"
    | "invalid_secret"
    | "invalid_payload"
    | "persistence_failed";
  receipt?: DurableReceipt;
}

export interface TelegramIngressDeps {
  inboundSink: (input: InboundSinkInput) => Promise<DurableReceipt | null>;
  /** Protected route callback storing raw telegram_chat_id / telegram_user_id ONLY in desk_telegram_routes. */
  onTelegramRoute?: (route: TelegramRouteRecord) => void | Promise<void>;
  /** Optional callback to store protected transcript (text_ref) for Staff Desk viewing. */
  onTranscript?: (input: {
    event: InboundEvent;
    transcript: Transcript;
    receipt: DurableReceipt;
  }) => void | Promise<void>;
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

export function createTelegramIngress(
  config: TelegramAdapterConfig,
  deps: TelegramIngressDeps,
): (request: TelegramWebhookRequest) => Promise<TelegramIngressResponse> {
  const resolved = validateTelegramConfig(config);
  const newEventId = deps.newEventId ?? randomUUID;
  const now = deps.now ?? (() => new Date());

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

    // Ignore non-message updates (edited_message, channel_post, callback_query, my_chat_member, etc.) with 0 writes.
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
    const providerMessageId = deriveTelegramProviderMessageId(rawChatId, msg.message_id, resolved.workerRefSalt);
    const dedupeKey = `${resolved.environment}:${resolved.phoneNumberId}:${providerMessageId}`;
    const eventId = newEventId();
    const receivedAt = now().toISOString();
    const occurredAt = isPositiveSafeInt(msg.date) ? new Date(msg.date * 1000).toISOString() : receivedAt;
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
      locale_hint: null,
      provider_timestamp: occurredAt,
      received_at: receivedAt,
    };

    const transcript: Transcript = {
      text_ref: textRef,
      body: text,
    };

    try {
      // Wait for committed PostgreSQL DurableReceipt BEFORE returning HTTP 200.
      const receipt = await deps.inboundSink({ event, transcript });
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
      if (deps.onTranscript) {
        await deps.onTranscript({ event, transcript, receipt });
      }

      return {
        status: 200,
        outcome: receipt.status === "replay" ? "replay" : "committed",
        receipt,
      };
    } catch {
      return { status: 503, outcome: "persistence_failed" };
    }
  };
}
