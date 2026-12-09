// Batch preflight and normalization of a verified Meta webhook body.
// Nothing here calls a sink: the full plan is built before any side effect.
import { createHash, createHmac } from "node:crypto";
import type { Environment, ResolvedConfig } from "./config.ts";

export const MAX_CANDIDATES_PER_POST = 1000;

/** Frozen inbound-event v1.0 envelope. */
export interface InboundEvent {
  event_id: string;
  dedupe_key: string;
  environment: Environment;
  provider: "meta_cloud_api";
  provider_account_id: string;
  inbox_id: string;
  provider_message_id: string;
  worker_ref: string;
  conversation_id: string;
  message_type: MessageType;
  attachment_present: boolean;
  text_ref: string | null;
  locale_hint: string | null;
  provider_timestamp: string;
  received_at: string;
  signature_verified: true;
}

/** Protected transcript content, kept outside the event envelope. */
export interface Transcript {
  text_ref: string;
  body: string;
}

export interface InboundCandidate {
  kind: "message";
  event: InboundEvent;
  transcript: Transcript | null;
}

/** A delivery observation for the core to match against its own outbound reply. */
export interface DeliveryObservation {
  environment: Environment;
  inbox_id: string;
  provider_message_id: string;
  status: string;
  provider_timestamp: string;
  error_code: number | null;
}

export interface StatusCandidate {
  kind: "status";
  observation: DeliveryObservation;
}

export type Candidate = InboundCandidate | StatusCandidate;

export interface IgnoredCounts {
  out_of_scope: number;
  staging_sender_not_admitted: number;
  non_input: number;
}

export type Plan =
  | { ok: true; candidates: Candidate[]; ignored: IgnoredCounts }
  | { ok: false; reason: "malformed_envelope" | "malformed_candidate" | "batch_too_large" };

type MessageType = (typeof MESSAGE_TYPES)[number];
const MESSAGE_TYPES = ["text", "image", "document", "audio", "video", "sticker", "location", "contacts",
  "interactive", "button", "reaction", "unsupported", "other"] as const;
const ATTACHMENT_TYPES = new Set(["image", "document", "audio", "video", "sticker"]);

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const nonBlank = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isWamid = (value: unknown): value is string => typeof value === "string" && /^wamid\..+$/.test(value);

class Malformed extends Error {
  readonly reason: "malformed_envelope" | "malformed_candidate";
  constructor(reason: "malformed_envelope" | "malformed_candidate") {
    super(reason);
    this.reason = reason;
  }
}

interface Change {
  account: string;
  phoneNumberId: string;
  messages: unknown[];
  statuses: unknown[];
}

export interface PlanContext {
  newEventId: () => string;
  now: () => Date;
}

export function planBatch(rawBody: Uint8Array, config: ResolvedConfig, context: PlanContext): Plan {
  try {
    const { changes, nonInput } = readEnvelope(rawBody);
    const total = changes.reduce((sum, change) => sum + change.messages.length + change.statuses.length, 0);
    if (total > MAX_CANDIDATES_PER_POST) return { ok: false, reason: "batch_too_large" };

    const ignored: IgnoredCounts = { out_of_scope: 0, staging_sender_not_admitted: 0, non_input: nonInput };
    const candidates: Candidate[] = [];
    const receivedAt = context.now().toISOString();
    for (const change of changes) {
      const inboxId = config.inboxByPhoneNumberId.get(change.phoneNumberId);
      if (!config.wabas.has(change.account) || inboxId === undefined) {
        ignored.out_of_scope += change.messages.length + change.statuses.length;
        continue;
      }
      const scope = { config, account: change.account, phoneNumberId: change.phoneNumberId, inboxId };
      for (const message of change.messages) {
        const candidate = normalizeMessage(message, scope, context.newEventId(), receivedAt);
        if (candidate === "not_admitted") ignored.staging_sender_not_admitted += 1;
        else candidates.push(candidate);
      }
      for (const status of change.statuses) candidates.push(normalizeStatus(status, config.environment, inboxId));
    }
    return { ok: true, candidates, ignored };
  } catch (error) {
    if (error instanceof Malformed) return { ok: false, reason: error.reason };
    throw error;
  }
}

function readEnvelope(rawBody: Uint8Array): { changes: Change[]; nonInput: number } {
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(rawBody).toString("utf8"));
  } catch {
    throw new Malformed("malformed_envelope");
  }
  if (!isRecord(body) || body.object !== "whatsapp_business_account" || !Array.isArray(body.entry)) {
    throw new Malformed("malformed_envelope");
  }

  const changes: Change[] = [];
  let nonInput = 0;
  for (const entry of body.entry) {
    if (!isRecord(entry) || !nonBlank(entry.id) || !Array.isArray(entry.changes)) throw new Malformed("malformed_envelope");
    for (const change of entry.changes) {
      if (!isRecord(change) || typeof change.field !== "string") throw new Malformed("malformed_envelope");
      if (change.field !== "messages") {
        nonInput += 1;
        continue;
      }
      const value = change.value;
      if (!isRecord(value) || !isRecord(value.metadata) || typeof value.metadata.phone_number_id !== "string") {
        throw new Malformed("malformed_envelope");
      }
      const messages = value.messages ?? [];
      const statuses = value.statuses ?? [];
      if (!Array.isArray(messages) || !Array.isArray(statuses)) throw new Malformed("malformed_envelope");
      if (messages.length === 0 && statuses.length === 0) {
        nonInput += 1;
        continue;
      }
      changes.push({ account: entry.id, phoneNumberId: value.metadata.phone_number_id, messages, statuses });
    }
  }
  return { changes, nonInput };
}

function normalizeMessage(
  message: unknown,
  scope: { config: ResolvedConfig; account: string; phoneNumberId: string; inboxId: string },
  eventId: string,
  receivedAt: string,
): InboundCandidate | "not_admitted" {
  if (!isRecord(message) || !isWamid(message.id) || typeof message.type !== "string") throw new Malformed("malformed_candidate");
  // Identity comes only from the BSUID. A phone number never substitutes for it.
  const bsuid = message.from_user_id;
  if (!nonBlank(bsuid)) throw new Malformed("malformed_candidate");
  const providerTimestamp = unixSeconds(message.timestamp);

  const { config } = scope;
  if (config.stagingAdmitted !== null && !config.stagingAdmitted.has(bsuid)) return "not_admitted";

  const dedupeKey = `${config.environment}:${scope.phoneNumberId}:${message.id}`;
  const body = transcriptBody(message);
  const transcript = body === null ? null : { text_ref: `transcript:${dedupeKey}`, body };
  const workerRef = createHmac("sha256", config.workerRefSalt).update(bsuid, "utf8").digest("hex");
  const conversationId = `conv-${createHash("sha256").update(`${config.environment}\n${scope.inboxId}\n${workerRef}`).digest("hex").slice(0, 32)}`;
  const messageType: MessageType = (MESSAGE_TYPES as readonly string[]).includes(message.type)
    ? (message.type as MessageType)
    : "other";

  return {
    kind: "message",
    transcript,
    event: {
      event_id: eventId,
      dedupe_key: dedupeKey,
      environment: config.environment,
      provider: "meta_cloud_api",
      provider_account_id: scope.account,
      inbox_id: scope.inboxId,
      provider_message_id: message.id,
      worker_ref: workerRef,
      conversation_id: conversationId,
      message_type: messageType,
      attachment_present: ATTACHMENT_TYPES.has(message.type),
      text_ref: transcript?.text_ref ?? null,
      locale_hint: null,
      provider_timestamp: providerTimestamp,
      received_at: receivedAt,
      signature_verified: true,
    },
  };
}

// Text bodies and media captions are worker text. Media itself is never fetched.
function transcriptBody(message: Json): string | null {
  if (message.type === "text") {
    if (!isRecord(message.text) || typeof message.text.body !== "string") throw new Malformed("malformed_candidate");
    return message.text.body;
  }
  const media = message[message.type as string];
  if (ATTACHMENT_TYPES.has(message.type as string) && isRecord(media) && typeof media.caption === "string") {
    return media.caption;
  }
  return null;
}

function normalizeStatus(status: unknown, environment: Environment, inboxId: string): StatusCandidate {
  if (!isRecord(status) || !isWamid(status.id) || !nonBlank(status.status)) throw new Malformed("malformed_candidate");
  const firstError = Array.isArray(status.errors) && isRecord(status.errors[0]) ? status.errors[0].code : undefined;
  return {
    kind: "status",
    observation: {
      environment,
      inbox_id: inboxId,
      provider_message_id: status.id,
      status: status.status,
      provider_timestamp: unixSeconds(status.timestamp),
      error_code: Number.isInteger(firstError) ? (firstError as number) : null,
    },
  };
}

function unixSeconds(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9]{1,12}$/.test(value)) throw new Malformed("malformed_candidate");
  return new Date(Number(value) * 1000).toISOString();
}
