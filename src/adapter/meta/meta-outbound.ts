// Official Meta WhatsApp Cloud API outbound sender (POST /{graphApiVersion}/{PHONE_NUMBER_ID}/messages).
// Implements OutboundSender for text replies inside the 24h customer-service window and
// MetaTemplateSender for APPROVED utility templates only.
// Security & reliability invariants:
//   - Strict wamid structural validation (non-empty string starting with "wamid.", no whitespace or
//     ASCII/C1 control chars, no JID suffixes) + irreversible keyed-HMAC opaque token derivation
//     (wamid.meta_out_<32hex>) so core tables (persistence_effects, desk_staff_replies) NEVER store
//     raw phone numbers, different phones, grouped digits, or reversible base64/hex phone encodings.
//     Raw Meta wamids live exclusively in the protected desk_meta_message_ids table (PUBLIC revoked).
//   - Never fabricates a provider_message_id when Graph API omits or returns an invalid ID.
//   - Safely parses 2xx JSON bodies (null/array/primitive/malformed/invalid wamid -> ok:false 502,
//     retryable 'failed' with provider_message_id: null — never 'unknown').
//   - End-to-end deadline (AbortController + timeout race) covers BOTH response headers AND full body
//     read; delayed bodies past deadline abort cleanly and throw a redacted Error so core outbox marks
//     the reply 'unknown' with provider_message_id: null (zero automatic resend, A7b).
//   - Never logs or surfaces access tokens or raw phone numbers (wa_id) in errors or outputs.
import { createHmac } from "node:crypto";
import type { Environment } from "../../core/persistence/database.ts";
import type {
  OutboundSendRequest,
  OutboundSendResult,
  OutboundSender,
} from "../../integration/outbound-dispatch.ts";
import { isValidMetaWaId, type MetaProviderMessageIdMapping } from "./meta-store.ts";

export interface MetaOutboundConfig {
  phoneNumberId: string;
  accessToken: string;
  /** Secret salt used to derive irreversible opaque wamid.meta_out_<32hex> tokens handed to core. */
  providerIdSalt: string;
  /** Graph API version, e.g. "v21.0" (default). */
  graphApiVersion?: string;
  /** Graph API base URL, default "https://graph.facebook.com" (overrideable in tests). */
  graphBaseUrl?: string;
  /** Total request deadline in ms covering headers AND body read (default 15000). */
  timeoutMs?: number;
  /** Protected lookup resolving opaque worker_ref -> raw wa_id strictly inside the Meta adapter. */
  resolveWaId: (lookup: {
    workerRef: string;
    conversationId: string;
    environment: Environment;
    inboxId: string;
  }) => string | undefined | Promise<string | undefined>;
  /** Protected hook storing opaque -> raw Meta wamid mapping in desk_meta_message_ids. */
  onProviderMessageId?: (mapping: MetaProviderMessageIdMapping) => void | Promise<void>;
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
// Matches raw 7+ digit sequences OR grouped phone-like digit sequences (e.g. 316-000-00111, 1555_000_0101, 31(6)000-00111).
const PHONE_DIGIT_RUN = /(?:\d[\s._+()/-]{0,2}){7,20}/;
const HEX_RUN = /[0-9a-fA-F]{14,64}/g;
const BASE64_RUN = /[A-Za-z0-9+/_-]{10,250}={0,2}/g;
const OPAQUE_CORE_META_WAMID = /^wamid\.meta_out_[0-9a-f]{32}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Detects whether a string directly embeds a phone-shaped digit sequence (raw or grouped)
 * or a reversible encoding (base64/base64url/hex) that decodes to a phone-shaped digit sequence.
 */
export function containsPhoneOrReversiblePhone(value: string, recipientWaId?: string): boolean {
  const payload = value.startsWith("wamid.") ? value.slice("wamid.".length) : value;
  if (recipientWaId && recipientWaId.length >= 7 && payload.includes(recipientWaId)) {
    return true;
  }
  const hasPhoneDigits = (text: string): boolean => {
    if (recipientWaId && recipientWaId.length >= 7 && text.includes(recipientWaId)) return true;
    const m = text.match(PHONE_DIGIT_RUN);
    if (!m) return false;
    const digitsOnly = m[0].replace(/\D/g, "");
    return digitsOnly.length >= 7 && digitsOnly.length <= 20;
  };
  if (hasPhoneDigits(payload)) return true;

  // Check hex-encoded ASCII digits (both even and odd nibble alignments, e.g. "3135353530303030313031" -> "15550000101")
  for (const hexMatch of payload.matchAll(HEX_RUN)) {
    const hex = hexMatch[0];
    for (const offset of [0, 1]) {
      const sliced = hex.slice(offset);
      const evenHex = sliced.length % 2 === 0 ? sliced : sliced.slice(0, -1);
      if (evenHex.length < 14) continue;
      const decoded = Buffer.from(evenHex, "hex").toString("latin1");
      if (hasPhoneDigits(decoded)) return true;
    }
  }

  // Check base64 / base64url decoded bytes (real Meta wamid.HBgL... embeds base64 phone digits)
  for (const b64Match of payload.matchAll(BASE64_RUN)) {
    const std = b64Match[0].replace(/-/g, "+").replace(/_/g, "/");
    for (let offset = 0; offset < 4; offset += 1) {
      const slice = std.slice(offset);
      if (slice.length < 10) continue;
      const padded = slice + "=".repeat((4 - (slice.length % 4)) % 4);
      const decoded = Buffer.from(padded, "base64").toString("latin1");
      if (hasPhoneDigits(decoded)) return true;
    }
  }
  return false;
}

/**
 * Validates structural Meta Graph API wamid syntax (no blank, no whitespace, no control chars, no JID suffix).
 * Note: Real Meta wamids (e.g. wamid.HBgL...) embed base64-encoded phone digits, so callers MUST
 * NEVER persist raw wamids in core tables — deriveOpaqueMetaProviderMessageId() always maps accepted
 * wamids into irreversible HMAC tokens for core.
 */
export function isValidMetaWamid(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value || !VALID_META_WAMID.test(value)) {
    return false;
  }
  if (value.includes("@c.us") || value.includes("@s.whatsapp.net")) {
    return false;
  }
  return true;
}

export function isOpaqueCoreMetaWamid(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_CORE_META_WAMID.test(value);
}

/**
 * Validates that a provider_message_id is safe to persist in core tables (persistence_effects, desk_staff_replies):
 * either an irreversible keyed-HMAC token (wamid.meta_out_<32hex>) OR a structurally valid wamid containing
 * zero raw phone digits, grouped digits, or reversible base64/hex phone encodings.
 */
export function isSafeCoreMetaWamid(value: unknown, recipientWaId?: string): value is string {
  if (isOpaqueCoreMetaWamid(value)) {
    return true;
  }
  return isValidMetaWamid(value) && !containsPhoneOrReversiblePhone(value, recipientWaId);
}

/**
 * Derives an irreversible keyed-HMAC opaque provider_message_id (wamid.meta_out_<32hex>)
 * that satisfies frozen contracts/reply.schema.json (^wamid\.) while guaranteeing zero raw
 * or reversibly encoded phone numbers ever enter core tables or logs.
 */
export function deriveOpaqueMetaProviderMessageId(rawWamid: string, salt: string): string {
  const digest = createHmac("sha256", salt)
    .update(`meta:out:${rawWamid}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `wamid.meta_out_${digest}`;
}

function extractValidMetaWamid(body: Record<string, unknown>): string | null {
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return null;
  }
  const first = body.messages[0];
  if (!isPlainRecord(first)) {
    return null;
  }
  return isValidMetaWamid(first.id) ? first.id : null;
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
  providerIdSalt: string;
  timeoutMs: number;
  fetchFn: typeof fetch;
  resolveWaId: MetaOutboundConfig["resolveWaId"];
  onProviderMessageId: MetaOutboundConfig["onProviderMessageId"];
} {
  if (typeof config.phoneNumberId !== "string" || !VALID_PHONE_NUMBER_ID.test(config.phoneNumberId)) {
    throw new Error("Meta phoneNumberId must be digits only");
  }
  if (typeof config.accessToken !== "string" || !config.accessToken.trim()) {
    throw new Error("Meta accessToken must be non-empty");
  }
  if (typeof config.providerIdSalt !== "string" || !config.providerIdSalt.trim()) {
    throw new Error("Meta providerIdSalt must be non-empty");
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
    providerIdSalt: config.providerIdSalt,
    timeoutMs,
    fetchFn: config.fetchImpl ?? fetch,
    resolveWaId: config.resolveWaId,
    onProviderMessageId: config.onProviderMessageId,
  };
}

async function postToMetaMessagesApi(
  runtime: ReturnType<typeof normalizeConfig>,
  payload: Record<string, unknown>,
  idempotencyKey: string,
  metaContext: {
    replyId: string;
    conversationId: string;
    environment: Environment;
    inboxId: string;
  },
): Promise<OutboundSendResult> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadlinePromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("meta_outbound_transport_error"));
    }, runtime.timeoutMs);
  });
  deadlinePromise.catch(() => {});

  let statusCode: number;
  let responseOk: boolean;
  let rawText: string;

  try {
    const fetchPromise = runtime.fetchFn(runtime.endpointUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${runtime.accessToken}`,
        "content-type": "application/json",
        "x-idempotency-key": idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    fetchPromise.catch(() => {});
    const res = await Promise.race([fetchPromise, deadlinePromise]);
    statusCode = res.status;
    responseOk = res.ok;
    // Keep AbortController + deadline active across the ENTIRE body read!
    const bodyPromise = res.text();
    bodyPromise.catch(() => {});
    rawText = await Promise.race([bodyPromise, deadlinePromise]);
    if (timedOut || controller.signal.aborted) {
      throw new Error("meta_outbound_transport_error");
    }
  } catch {
    // Redacted transport/timeout error: never leak accessToken or recipientWaId.
    // Propagates so core outbox marks the reply 'unknown' (never auto-resending, A7b).
    throw new Error("meta_outbound_transport_error");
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

  if (!responseOk) {
    return { ok: false, error_code: jsonValid ? extractGraphErrorCode(parsed, statusCode) : statusCode };
  }

  // Safely parse 2xx body: null, array, primitive, invalid JSON, or missing/invalid wamid
  // must NEVER throw (which would become 'unknown') and must NEVER fabricate an ID.
  if (!jsonValid || !isPlainRecord(parsed)) {
    return { ok: false, error_code: 502 };
  }

  const rawWamid = extractValidMetaWamid(parsed);
  if (!rawWamid) {
    return { ok: false, error_code: 502 };
  }

  // Never persist raw Meta wamids (which may carry phone digits or base64/hex encodings) in core.
  // Always hand core an irreversible keyed-HMAC opaque token, keeping raw mapping in protected storage.
  const opaqueId = deriveOpaqueMetaProviderMessageId(rawWamid, runtime.providerIdSalt);
  if (runtime.onProviderMessageId) {
    await runtime.onProviderMessageId({
      environment: metaContext.environment,
      inboxId: metaContext.inboxId,
      opaqueProviderMessageId: opaqueId,
      rawProviderMessageId: rawWamid,
      replyId: metaContext.replyId,
      conversationId: metaContext.conversationId,
    });
  }

  return {
    ok: true,
    provider_message_id: opaqueId,
  };
}

/**
 * Creates an OutboundSender for free-form text replies inside the 24-hour customer-service window.
 */
export function createMetaOutboundSender(config: MetaOutboundConfig): OutboundSender {
  const runtime = normalizeConfig(config);

  return async function sendTextViaMeta(req: OutboundSendRequest): Promise<OutboundSendResult> {
    // Channel guard: Meta sender MUST NEVER send to Telegram conversations (conv_tg_*).
    if (typeof req.conversation_id === "string" && req.conversation_id.startsWith("conv_tg_")) {
      return { ok: false, error_code: 400 };
    }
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
      {
        replyId: req.reply_id,
        conversationId: req.conversation_id,
        environment: env,
        inboxId: req.inbox_id,
      },
    );
  };
}

/**
 * Creates a MetaTemplateSender strictly restricted to APPROVED utility templates only.
 */
export function createMetaTemplateSender(config: MetaOutboundConfig): MetaTemplateSender {
  const runtime = normalizeConfig(config);

  return async function sendTemplateViaMeta(req: MetaTemplateSendRequest): Promise<OutboundSendResult> {
    // Channel guard: WhatsApp utility templates are NEVER supported on Telegram conversations (conv_tg_*).
    if (typeof req.conversation_id === "string" && req.conversation_id.startsWith("conv_tg_")) {
      return { ok: false, error_code: 400 };
    }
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
      {
        replyId: req.reply_id,
        conversationId: req.conversation_id,
        environment: req.environment,
        inboxId: req.inbox_id,
      },
    );
  };
}
