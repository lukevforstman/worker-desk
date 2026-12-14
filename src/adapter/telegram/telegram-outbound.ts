// Telegram DEMO transport outbound sender (DEMO ONLY — NOT production).
// Implements OutboundSender (POST https://api.telegram.org/bot<token>/sendMessage { chat_id, text }).
// Maps strictly to the frozen outbox lifecycle: pending -> sending -> accepted | failed | unknown.
//   - Valid Telegram 2xx { ok: true, result: { message_id: <positive int> } } -> accepted (real message_id).
//   - Explicit Telegram API error ({ ok: false, error_code } or non-2xx API error) -> failed.
//   - Full-body timeout (headers AND body read past timeoutMs), transport error, or malformed 2xx body
//     (invalid JSON, null, array, missing ok/message_id) -> throws redacted Error so core marks 'unknown'
//     with provider_message_id: null and performs zero auto-resend.
//   - Never fabricates a provider_message_id. Never leaks botToken or raw chat_id in errors or logs.
import type { Environment } from "../../core/persistence/database.ts";
import type {
  OutboundSendRequest,
  OutboundSendResult,
  OutboundSender,
} from "../../integration/outbound-dispatch.ts";
import { isValidPrivateTelegramId } from "./telegram-store.ts";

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

export function createTelegramOutboundSender(config: TelegramOutboundConfig): OutboundSender {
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
  const endpointUrl = `${apiBaseUrl}/bot${config.botToken}/sendMessage`;

  return async function sendViaTelegram(req: OutboundSendRequest): Promise<OutboundSendResult> {
    const env: Environment = req.environment === "local" ? "local" : "staging";
    const chatId = await config.resolveChatId({
      environment: env,
      inboxId: req.inbox_id,
      workerRef: req.worker_ref,
      conversationId: req.conversation_id,
    });
    if (!isValidPrivateTelegramId(chatId)) {
      return { ok: false, error_code: 404 };
    }

    const bodyText = typeof req.text === "string" ? req.text.trim() : "";
    if (!bodyText) {
      return { ok: false, error_code: 400 };
    }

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
      throw new Error("telegram_outbound_uncertain_error");
    }

    const messageId = parsed.result.message_id;
    if (!isPositiveSafeInt(messageId)) {
      throw new Error("telegram_outbound_uncertain_error");
    }

    return {
      ok: true,
      provider_message_id: formatTelegramProviderMessageId(messageId),
    };
  };
}
