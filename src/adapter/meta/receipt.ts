// Validates the durable receipt returned by the injected inbound sink.
// Field names follow the Slice 1 PersistReceipt; scope fields bind it to the input.
import type { InboundEvent } from "./normalize.ts";

export interface DurableReceipt {
  status: "committed" | "replay";
  dedupe_key: string;
  environment: InboundEvent["environment"];
  inbox_id: string;
  worker_ref: string;
  conversation_id: string;
  event_id: string;
  action_id: string;
  effect: { kind: "case" | "reply"; id: string };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export function isValidReceipt(receipt: unknown, input: InboundEvent): receipt is DurableReceipt {
  if (!isRecord(receipt)) return false;
  if (receipt.status !== "committed" && receipt.status !== "replay") return false;
  for (const field of ["dedupe_key", "environment", "inbox_id", "worker_ref", "conversation_id"] as const) {
    if (receipt[field] !== input[field]) return false;
  }
  if (!isUuid(receipt.event_id) || !isUuid(receipt.action_id)) return false;
  if (receipt.status === "committed" && receipt.event_id !== input.event_id) return false;

  const effect = receipt.effect;
  if (!isRecord(effect)) return false;
  if (effect.kind === "reply") return isUuid(effect.id);
  if (effect.kind === "case") return typeof effect.id === "string" && effect.id.trim() !== "";
  return false;
}
