// Official Meta WhatsApp Cloud API outbound sender (POST /{graphApiVersion}/{PHONE_NUMBER_ID}/messages).
// Implements OutboundSender for text replies inside the 24h customer-service window and
// MetaTemplateSender for APPROVED utility templates only.
// Security & reliability invariants:
//   - Strict wamid validation: non-empty string, starts with "wamid.", no whitespace or control chars,
//     never embeds raw recipient wa_id or JID suffixes.
//   - Never fabricates a provider_message_id when Graph API omits or returns an invalid ID.
//   - Safely parses 2xx JSON bodies (null/array/primitive/malformed/invalid wamid -> ok:false 502,
//     retryable 'failed' with provider_message_id: null — never 'unknown').
//   - Transport errors and timeouts abort cleanly and throw a redacted Error so dispatchPendingReplies
//     marks the reply 'unknown' (no automatic resend, A7b).
//   - Never logs or surfaces access tokens or raw phone numbers (wa_id) in errors or outputs.
import type { Environment } from "../../core/persistence/database.ts";
import type {
  OutboundSendRequest,
  OutboundSendResult,
  OutboundSender,
} from "../../integration/outbound-dispatch.ts";
import { isValidMetaWaId } from "./meta-store.ts";

export interface MetaOutboundConfig {
  phoneNumberId: string;
  accessToken: string;
  /** Graph API version, e.g. "v21.0" (default). */
  graphApiVersion?: string;
  /** Graph API base URL, default "https://graph.facebook.com" (overrideable in tests). */
  graphBaseUrl?: string;
  /** Request timeout in ms (default 15000). Timeout throws redacted error -> 'unknown'. */
  timeoutMs?: number;
  /** Protected lookup resolving opaque worker_ref -> raw wa_id strictly inside the Meta adapter. */
  resolveWaId: (lookup: {
    workerRef: string;
    conversationId: string;
    environment: Environment;
    inboxId: string;
  }) => string | undefined | Promise<string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface MetaTemplateSendRequest {
  reply_id: string;
  idempotency_key: string;
  conversation_id: string;
  environment: Environment;
  inbox_id: string;
  worker_ref: string;
  template_name: string;
  language: "en" | "nl" | "pl" | "ro";
  category: "utility";
  approved: boolean;
}

export type MetaTemplateSender = (request: MetaTemplateSendRequest) => Promise<OutboundSendResult>;

const VALID_PHONE_NUMBER_ID = /^[0-9]+$/;
const VALID_GRAPH_VERSION = /^v\d+\.\d+$/;
// Strict Meta wamid format: starts with "wamid.", at least 1 char after dot, max 256 total,
// zero whitespace (\s), zero ASCII control chars (\x00-\x1f, \x7f), zero C1 control chars (\x80-\x9f).
const VALID_META_WAMID = /^wamid\.[^\s\x00-\x1f\x7f-\x9f]{1,250}$/;
const VALID_TEMPLATE_NAME = /^[a-z0-9_]{1,128}$/;
const VALID_TEMPLATE_LANGS = new Set(["en", "nl", "pl", "ro"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidMetaWamid(value: unknown, recipientWaId?: string): value is string {
  if (typeof value !== "string" || value.trim() !== value || !VALID_META_WAMID.test(value)) {
    return false;
  }
  if (value.includes("@c.us") || value.includes("@s.whatsapp.net")) {
    return false;
  }
  if (recipientWaId && recipientWaId.length >= 7 && value.includes(recipientWaId)) {
    return false;
  }
  return true;
}

function extractValidMetaWamid(body: Record<string, unknown>, recipientWaId: string): string | null {
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return null;
  }
  const first = body.messages[0];
  if (!isPlainRecord(first)) {
    return null;
  }
  return isValidMetaWamid(first.id, recipientWaId) ? first.id : null;
}

function extractGraphErrorCode(body: unknown, fallbackStatus: number): number {
  if (isPlainRecord(body) && isPlainRecord(body.error)) {
    const code = body.error.code;
    if (typeof code === "number" && Number.isInteger(code) && code > 0) {
      return code;
    }
  }
  return fallbackStatus;
}

function normalizeConfig(config: MetaOutboundConfig): {
  endpointUrl: string;
  accessToken: string;
  timeoutMs: number;
  fetchFn: typeof fetch;
  resolveWaId: MetaOutboundConfig["resolveWaId"];
} {
  if (typeof config.phoneNumberId !== "string" || !VALID_PHONE_NUMBER_ID.test(config.phoneNumberId)) {
    throw new Error("Meta phoneNumberId must be digits only");
  }
  if (typeof config.accessToken !== "string" || !config.accessToken.trim()) {
    throw new Error("Meta accessToken must be non-empty");
  }
  const graphApiVersion = config.graphApiVersion ?? "v21.0";
  if (!VALID_GRAPH_VERSION.test(graphApiVersion)) {
    throw new Error("Meta graphApiVersion must match v<major>.<minor>");
  }
  const graphBaseUrl = (config.graphBaseUrl ?? "https://graph.facebook.com").replace(/\/+$/, "");
  if (!graphBaseUrl) {
    throw new Error("Meta graphBaseUrl must be non-empty");
  }
  const timeoutMs = config.timeoutMs ?? 15_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Meta timeoutMs must be a positive finite number");
  }
  return {
    endpointUrl: `${graphBaseUrl}/${graphApiVersion}/${config.phoneNumberId}/messages`,
    accessToken: config.accessToken,
    timeoutMs,
    fetchFn: config.fetchImpl ?? fetch,
    resolveWaId: config.resolveWaId,
  };
}

async function postToMetaMessagesApi(
  runtime: ReturnType<typeof normalizeConfig>,
  recipientWaId: string,
  payload: Record<string, unknown>,
  idempotencyKey: string,
): Promise<OutboundSendResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), runtime.timeoutMs);

  let res: Response;
  try {
    res = await runtime.fetchFn(runtime.endpointUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${runtime.accessToken}`,
        "content-type": "application/json",
        "x-idempotency-key": idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch {
    // Redacted transport/timeout error: never leak accessToken or recipientWaId.
    // Propagates so core outbox marks the reply as 'unknown' (never auto-resending, A7b).
    throw new Error("meta_outbound_transport_error");
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    let errBody: unknown = null;
    try {
      errBody = await res.json();
    } catch {
      errBody = null;
    }
    return { ok: false, error_code: extractGraphErrorCode(errBody, res.status) };
  }

  // Safely parse 2xx body: null, array, primitive, invalid JSON, or missing/invalid wamid
  // must NEVER throw (which would become 'unknown') and must NEVER fabricate an ID.
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    return { ok: false, error_code: 502 };
  }
  if (!isPlainRecord(parsed)) {
    return { ok: false, error_code: 502 };
  }

  const wamid = extractValidMetaWamid(parsed, recipientWaId);
  if (!wamid) {
    return { ok: false, error_code: 502 };
  }

  return {
    ok: true,
    provider_message_id: wamid,
  };
}

/**
 * Creates an OutboundSender for free-form text replies inside the 24-hour customer-service window.
 */
export function createMetaOutboundSender(config: MetaOutboundConfig): OutboundSender {
  const runtime = normalizeConfig(config);

  return async function sendTextViaMeta(req: OutboundSendRequest): Promise<OutboundSendResult> {
    const env: Environment = req.environment === "local" ? "local" : "staging";
    const waId = await runtime.resolveWaId({
      workerRef: req.worker_ref,
      conversationId: req.conversation_id,
      environment: env,
      inboxId: req.inbox_id,
    });
    if (!isValidMetaWaId(waId)) {
      return { ok: false, error_code: 404 };
    }

    const bodyText = typeof req.text === "string" ? req.text.trim() : "";
    if (!bodyText) {
      return { ok: false, error_code: 400 };
    }

    return postToMetaMessagesApi(
      runtime,
      waId,
      {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: waId,
        type: "text",
        text: {
          preview_url: false,
          body: bodyText,
        },
      },
      req.idempotency_key,
    );
  };
}

/**
 * Creates a MetaTemplateSender strictly restricted to APPROVED utility templates only.
 */
export function createMetaTemplateSender(config: MetaOutboundConfig): MetaTemplateSender {
  const runtime = normalizeConfig(config);

  return async function sendTemplateViaMeta(req: MetaTemplateSendRequest): Promise<OutboundSendResult> {
    // Defense-in-depth: refuse unapproved or non-utility templates even if called directly.
    if (req.approved !== true || req.category !== "utility") {
      return { ok: false, error_code: 403 };
    }
    if (!VALID_TEMPLATE_NAME.test(req.template_name) || !VALID_TEMPLATE_LANGS.has(req.language)) {
      return { ok: false, error_code: 400 };
    }

    const waId = await runtime.resolveWaId({
      workerRef: req.worker_ref,
      conversationId: req.conversation_id,
      environment: req.environment,
      inboxId: req.inbox_id,
    });
    if (!isValidMetaWaId(waId)) {
      return { ok: false, error_code: 404 };
    }

    return postToMetaMessagesApi(
      runtime,
      waId,
      {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: waId,
        type: "template",
        template: {
          name: req.template_name,
          language: { code: req.language },
        },
      },
      req.idempotency_key,
    );
  };
}
