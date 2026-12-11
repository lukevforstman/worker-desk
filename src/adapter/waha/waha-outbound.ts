// WD-2 (demo only — NOT production): WAHA outbound reply client (POST /api/sendText).
// Implements OutboundSender so existing Stage 1 dispatchPendingReplies and Staff Desk
// can send approved replies back to a linked SPARE WhatsApp number via WAHA without logging
// raw phone numbers or API keys.
// - Never fabricates a provider message ID if WAHA returns 2xx without a valid ID.
// - Strictly validates provider IDs (non-empty string, no whitespace or control characters).
// - Safely parses 2xx JSON bodies (null/array/primitive/malformed -> ok:false 502, never throws).
// - Always hands core an opaque keyed-HMAC token (never raw WAHA IDs containing phone/chat IDs).
import { createHmac } from "node:crypto";
import type {
  OutboundSendRequest,
  OutboundSendResult,
  OutboundSender,
} from "../../integration/outbound-dispatch.ts";

export interface WahaProviderMessageMapping {
  opaqueProviderMessageId: string;
  rawProviderMessageId: string;
  replyId: string;
  conversationId: string;
}

export interface WahaOutboundConfig {
  baseUrl: string;
  apiKey: string;
  session: string;
  /** Secret salt used to derive opaque provider_message_id tokens handed to core outbox. */
  providerIdSalt: string;
  resolveChatId: (workerRef: string, conversationId: string) => string | undefined | Promise<string | undefined>;
  /** Optional hook to store opaque -> raw WAHA provider ID mapping in the protected WAHA store. */
  onProviderMessageId?: (mapping: WahaProviderMessageMapping) => void | Promise<void>;
  fetchImpl?: typeof fetch;
}

// Rejects empty/blank strings, any whitespace (\s), ASCII control chars (\x00-\x1f, \x7f),
// and C1 control chars (\x80-\x9f). Accepts real WAHA IDs like "3EB0C767D097B7C7C030"
// and "true_31600000222@c.us_WAHA_OUT_01".
const VALID_WAHA_PROVIDER_ID = /^[^\s\x00-\x1f\x7f-\x9f]+$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidWahaProviderMessageId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value && VALID_WAHA_PROVIDER_ID.test(value);
}

function extractValidWahaProviderId(body: Record<string, unknown>): string | null {
  if ("id" in body && body.id !== undefined) {
    return isValidWahaProviderMessageId(body.id) ? body.id : null;
  }
  if (isPlainRecord(body.key) && "id" in body.key && body.key.id !== undefined) {
    return isValidWahaProviderMessageId(body.key.id) ? body.key.id : null;
  }
  return null;
}

export function deriveOpaqueWahaProviderMessageId(rawProviderMessageId: string, salt: string): string {
  const digest = createHmac("sha256", salt)
    .update(`waha:out:${rawProviderMessageId}`)
    .digest("hex")
    .slice(0, 32);
  return `wamid.waha_out_${digest}`;
}

export function createWahaOutboundSender(config: WahaOutboundConfig): OutboundSender {
  if (!config.baseUrl.trim()) {
    throw new Error("WAHA baseUrl must be non-empty");
  }
  if (!config.session.trim()) {
    throw new Error("WAHA session must be non-empty");
  }
  if (!config.providerIdSalt.trim()) {
    throw new Error("WAHA providerIdSalt must be non-empty");
  }
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const fetchFn = config.fetchImpl ?? fetch;

  return async function sendViaWaha(req: OutboundSendRequest): Promise<OutboundSendResult> {
    const chatId = await config.resolveChatId(req.worker_ref, req.conversation_id);
    if (!chatId) {
      return { ok: false, error_code: 404 };
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (config.apiKey.trim()) {
      headers["x-api-key"] = config.apiKey;
    }

    // Network/transport exceptions intentionally propagate so dispatchPendingReplies
    // marks the reply as `unknown` (never auto-resending uncertain sends, A7b).
    const res = await fetchFn(`${baseUrl}/api/sendText`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        session: config.session,
        chatId,
        text: req.text,
      }),
    });

    if (!res.ok) {
      return { ok: false, error_code: res.status };
    }

    // Finding 2: Parse 2xx response body safely — null, array, primitive, or invalid JSON
    // must NEVER throw (which would land in 'unknown'); return ok:false 502 so reply lands in 'failed'.
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      return { ok: false, error_code: 502 };
    }
    if (!isPlainRecord(parsed)) {
      return { ok: false, error_code: 502 };
    }

    // Finding 1: Strictly validate provider ID (no blank, no control chars, no whitespace anywhere).
    const rawId = extractValidWahaProviderId(parsed);
    if (!rawId) {
      return { ok: false, error_code: 502 };
    }

    // Never persist raw WAHA IDs (which often embed phone numbers / chat IDs) in core.
    // Hand core an opaque keyed-HMAC token and keep raw mapping only in the protected WAHA store.
    const opaqueId = deriveOpaqueWahaProviderMessageId(rawId, config.providerIdSalt);
    if (config.onProviderMessageId) {
      await config.onProviderMessageId({
        opaqueProviderMessageId: opaqueId,
        rawProviderMessageId: rawId,
        replyId: req.reply_id,
        conversationId: req.conversation_id,
      });
    }

    return {
      ok: true,
      provider_message_id: opaqueId,
    };
  };
}
