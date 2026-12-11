// WD-2 (demo only — NOT production): WAHA outbound reply client (POST /api/sendText).
// Implements OutboundSender so existing Stage 1 dispatchPendingReplies and Staff Desk
// can send approved replies back to a linked SPARE WhatsApp number via WAHA without logging
// raw phone numbers or API keys.
// - Never fabricates a provider message ID if WAHA returns 2xx without a valid ID.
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

export function deriveOpaqueWahaProviderMessageId(rawProviderMessageId: string, salt: string): string {
  const digest = createHmac("sha256", salt)
    .update(`waha:out:${rawProviderMessageId.trim()}`)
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

    const data = (await res.json().catch(() => ({}))) as { id?: unknown; key?: { id?: unknown } };
    const rawId =
      typeof data.id === "string" && data.id.trim()
        ? data.id.trim()
        : typeof data.key?.id === "string" && data.key.id.trim()
          ? data.key.id.trim()
          : null;

    // Finding 1: Never fabricate a provider message ID from clock or random values.
    // Without a real provider ID from WAHA, treat the send as not accepted (failure / retryable).
    if (!rawId) {
      return { ok: false, error_code: 502 };
    }

    // Finding 2: Never persist raw WAHA IDs (which often embed phone numbers / chat IDs) in core.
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
