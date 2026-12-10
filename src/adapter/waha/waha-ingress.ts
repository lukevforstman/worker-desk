// WD-2 (demo only — NOT production): WAHA (WhatsApp HTTP API) webhook ingress adapter.
// Verifies raw-body HMAC-SHA512 (or configured shared webhook secret) in constant time,
// ignores outbound echoes and group/status broadcasts, derives opaque HMAC worker_ref and
// conversation_id without logging or storing raw phone numbers in core tables, normalizes
// to the canonical Worker Desk InboundEvent, and waits for a committed PostgreSQL DurableReceipt
// before returning HTTP 200. Replays return the exact original case/reply ID with zero duplicates.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { InboundSinkInput } from "../meta/ingress.ts";
import type { InboundEvent, Transcript } from "../meta/normalize.ts";
import { isValidReceipt, type DurableReceipt } from "../meta/receipt.ts";
import type { Environment } from "../../core/persistence/database.ts";

export interface WahaAdapterConfig {
  environment: Environment;
  inboxId: string;
  providerAccountId: string;
  phoneNumberId: string;
  session: string;
  /** Secret used to verify X-Webhook-Hmac (HMAC-SHA512 of raw body) or X-Webhook-Secret. */
  webhookSecret: string;
  /** Salt used to derive opaque worker_ref and conversation_id (never stores raw phone numbers). */
  workerRefSalt: string;
}

export interface WahaWebhookRequest {
  rawBody: Buffer;
  hmacHeader?: string;
  hmacAlgorithmHeader?: string;
  secretHeader?: string;
}

export interface WahaIngressResponse {
  status: number;
  outcome:
    | "committed"
    | "replay"
    | "ignored_event"
    | "ignored_from_me"
    | "ignored_group_or_status"
    | "ignored_session"
    | "ignored_empty"
    | "no_effect"
    | "invalid_signature"
    | "invalid_payload"
    | "persistence_failed";
  receipt?: DurableReceipt;
}

export interface WahaIngressDeps {
  inboundSink: (input: InboundSinkInput) => Promise<DurableReceipt | null>;
  /** Optional callback to record protected worker_ref -> chatId mapping for outbound sendText. */
  onChatRoute?: (route: { workerRef: string; conversationId: string; chatId: string }) => void | Promise<void>;
  /** Optional callback to store protected transcript (text_ref) for Staff Desk viewing. */
  onTranscript?: (input: {
    event: InboundEvent;
    transcript: Transcript;
    receipt: DurableReceipt;
  }) => void | Promise<void>;
  newEventId?: () => string;
  now?: () => Date;
}

interface RawWahaPayload {
  event?: unknown;
  session?: unknown;
  payload?: {
    id?: unknown;
    from?: unknown;
    fromMe?: unknown;
    body?: unknown;
    timestamp?: unknown;
    hasMedia?: unknown;
    media?: unknown;
    _data?: {
      notifyName?: unknown;
    };
  };
}

function constantTimeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a.trim().toLowerCase(), "utf8");
  const bufB = Buffer.from(b.trim().toLowerCase(), "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function signWahaPayload(rawBody: Buffer, secret: string): string {
  return createHmac("sha512", secret).update(rawBody).digest("hex");
}

function verifyWahaRequest(req: WahaWebhookRequest, secret: string): boolean {
  if (!secret.trim()) return false;
  if (typeof req.hmacHeader === "string" && req.hmacHeader.trim().length > 0) {
    const algo = (req.hmacAlgorithmHeader ?? "sha512").trim().toLowerCase();
    if (algo !== "sha512") return false;
    const expected = signWahaPayload(req.rawBody, secret);
    return constantTimeHexEquals(req.hmacHeader, expected);
  }
  if (typeof req.secretHeader === "string" && req.secretHeader.trim().length > 0) {
    const bufA = Buffer.from(req.secretHeader, "utf8");
    const bufB = Buffer.from(secret, "utf8");
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }
  return false;
}

export function deriveWahaWorkerRef(chatId: string, salt: string): string {
  const digest = createHmac("sha256", salt).update(`waha:worker:${chatId.trim()}`).digest("hex").slice(0, 24);
  return `worker:waha_${digest}`;
}

export function deriveWahaConversationId(inboxId: string, workerRef: string): string {
  const digest = createHash("sha256").update(`${inboxId}:${workerRef}`).digest("hex").slice(0, 24);
  return `conv_waha_${digest}`;
}

export function deriveWahaProviderMessageId(wahaMessageId: string): string {
  const digest = createHash("sha256").update(wahaMessageId.trim()).digest("hex").slice(0, 32);
  return `wamid.waha_${digest}`;
}

export function createWahaIngress(
  config: WahaAdapterConfig,
  deps: WahaIngressDeps,
): (request: WahaWebhookRequest) => Promise<WahaIngressResponse> {
  if (!config.webhookSecret.trim()) {
    throw new Error("WAHA webhookSecret must be non-empty");
  }
  if (!config.workerRefSalt.trim()) {
    throw new Error("WAHA workerRefSalt must be non-empty");
  }

  const newEventId = deps.newEventId ?? randomUUID;
  const now = deps.now ?? (() => new Date());

  return async function handleWahaWebhook(request: WahaWebhookRequest): Promise<WahaIngressResponse> {
    if (!verifyWahaRequest(request, config.webhookSecret)) {
      return { status: 401, outcome: "invalid_signature" };
    }

    let parsed: RawWahaPayload;
    try {
      parsed = JSON.parse(request.rawBody.toString("utf8")) as RawWahaPayload;
    } catch {
      return { status: 400, outcome: "invalid_payload" };
    }

    if (!parsed || typeof parsed !== "object") {
      return { status: 400, outcome: "invalid_payload" };
    }

    if (typeof parsed.session === "string" && parsed.session !== config.session) {
      return { status: 200, outcome: "ignored_session" };
    }

    if (parsed.event !== "message") {
      return { status: 200, outcome: "ignored_event" };
    }

    const payload = parsed.payload;
    if (!payload || typeof payload !== "object") {
      return { status: 400, outcome: "invalid_payload" };
    }

    if (payload.fromMe === true) {
      return { status: 200, outcome: "ignored_from_me" };
    }

    const rawFrom = typeof payload.from === "string" ? payload.from.trim() : "";
    const rawMsgId = typeof payload.id === "string" ? payload.id.trim() : "";
    if (!rawFrom || !rawMsgId) {
      return { status: 400, outcome: "invalid_payload" };
    }

    if (rawFrom.endsWith("@g.us") || rawFrom === "status@broadcast" || rawFrom.endsWith("@broadcast")) {
      return { status: 200, outcome: "ignored_group_or_status" };
    }

    const bodyText = typeof payload.body === "string" ? payload.body.trim() : "";
    const hasMedia = payload.hasMedia === true;
    if (!bodyText && !hasMedia) {
      return { status: 200, outcome: "ignored_empty" };
    }

    const workerRef = deriveWahaWorkerRef(rawFrom, config.workerRefSalt);
    const conversationId = deriveWahaConversationId(config.inboxId, workerRef);
    const providerMessageId = deriveWahaProviderMessageId(rawMsgId);
    const dedupeKey = `${config.environment}:${config.phoneNumberId}:${providerMessageId}`;
    const eventId = newEventId();
    const receivedAt = now().toISOString();
    const occurredAt =
      typeof payload.timestamp === "number" && Number.isFinite(payload.timestamp) && payload.timestamp > 0
        ? new Date(payload.timestamp * 1000).toISOString()
        : receivedAt;

    const textRef = `text_ref:${eventId}`;
    const event: InboundEvent = {
      event_id: eventId,
      environment: config.environment,
      inbox_id: config.inboxId,
      provider: "meta_cloud_api",
      provider_account_id: config.providerAccountId,
      provider_message_id: providerMessageId,
      dedupe_key: dedupeKey,
      signature_verified: true,
      worker_ref: workerRef,
      conversation_id: conversationId,
      message_type: hasMedia ? "image" : "text",
      attachment_present: hasMedia,
      text_ref: textRef,
      locale_hint: null,
      provider_timestamp: occurredAt,
      received_at: receivedAt,
    };

    const transcript: Transcript = {
      text_ref: textRef,
      body: bodyText || "[media attachment]",
    };

    try {
      // Commit to PostgreSQL BEFORE acknowledging HTTP 200 (K02 / PR #18 invariant).
      const receipt = await deps.inboundSink({ event, transcript });
      if (receipt === null) {
        return { status: 200, outcome: "no_effect" };
      }

      if (!isValidReceipt(receipt, event)) {
        return { status: 503, outcome: "persistence_failed" };
      }

      if (deps.onChatRoute) {
        await deps.onChatRoute({ workerRef, conversationId, chatId: rawFrom });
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
