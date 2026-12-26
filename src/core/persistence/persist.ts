import type { Kysely, Transaction } from "kysely";
import type { EffectKind, Environment, PersistenceDatabase } from "./database.ts";

type Envelope = Record<string, unknown>;

type FaqReference = { card_id: string; version: number; locale: string };
type CaseDetails = { sup_id: string; queue: string; severity: string };

export type NormalizedEvent = Envelope & {
  event_id: string;
  dedupe_key: string;
  environment: Environment;
  provider: "meta_cloud_api";
  provider_account_id: string;
  provider_message_id: string;
  inbox_id: string;
  worker_ref: string;
  conversation_id: string;
  received_at: string;
  signature_verified: true;
};

type ModelIdentity = { provider: string; name: string; version?: string };

type AcceptedDecision = Envelope & {
  action_id: string;
  event_id: string;
  conversation_id: string;
  source: "rules" | "model";
  model?: ModelIdentity;
  kind: string;
  faq_ref?: FaqReference;
  case?: CaseDetails & { summary: string };
  validation: { result: "accepted"; reasons: string[] };
};

type CaseEnvelope = Envelope & CaseDetails & {
  case_id: string;
  conversation_id: string;
  source_event_ids: string[];
};

type PendingReply = Envelope & {
  reply_id: string;
  conversation_id: string;
  source_event_id: string;
  action_id: string;
  idempotency_key: string;
  kind: string;
  faq?: FaqReference | null;
  state: "pending";
  provider_message_id: null;
};

export interface PersistInput {
  event: NormalizedEvent;
  decision: AcceptedDecision;
  effect: { kind: "case"; value: CaseEnvelope } | { kind: "reply"; value: PendingReply };
}

export interface PersistReceipt {
  status: "committed" | "replay";
  event_id: string;
  action_id: string;
  effect: { kind: EffectKind; id: string };
}

export class PersistenceRejected extends Error {
  constructor(reason: "references" | "scope" | "storage") {
    super(`Inbound persistence rejected (${reason})`);
    this.name = "PersistenceRejected";
  }
}

export type PersistenceCheckpoint = "before_event" | "after_event" | "after_decision" | "after_effect";
type Checkpoint = (stage: PersistenceCheckpoint) => void | Promise<void>;
type Tx = Transaction<PersistenceDatabase>;

function isValidDecisionSource(decision: AcceptedDecision): boolean {
  if (decision.source === "rules") return true;
  if (decision.source === "model") {
    const m = decision.model;
    const validModel =
      Boolean(m) &&
      typeof m?.provider === "string" &&
      m.provider.trim().length > 0 &&
      typeof m.name === "string" &&
      m.name.trim().length > 0;
    // Frozen contracts/action.schema.json & ADR-002: model may propose answer_faq or create_case only;
    // safety_route and handoff_human remain rules-only.
    return validModel && (decision.kind === "answer_faq" || decision.kind === "create_case");
  }
  return false;
}

function assertReferences({ event, decision, effect }: PersistInput): void {
  if (
    decision.event_id !== event.event_id ||
    decision.conversation_id !== event.conversation_id ||
    effect.value.conversation_id !== event.conversation_id ||
    !isValidDecisionSource(decision) ||
    decision.validation.result !== "accepted"
  ) throw new PersistenceRejected("references");

  if (effect.kind === "case") {
    const requested = decision.case;
    const caseRecord = effect.value;
    const allowedCaseDecision =
      decision.kind === "create_case" ||
      (decision.kind === "safety_route" &&
        requested?.sup_id === "SUP-12" &&
        requested.queue === "safety" &&
        requested.severity === "urgent") ||
      (decision.kind === "handoff_human" &&
        requested?.sup_id === "SUP-10" &&
        requested.queue === "intake" &&
        requested.severity === "routine");
    // The frozen case envelope has no summary field. The decision retains it.
    if (
      !allowedCaseDecision ||
      !requested ||
      requested.sup_id !== caseRecord.sup_id ||
      requested.queue !== caseRecord.queue ||
      requested.severity !== caseRecord.severity ||
      !caseRecord.source_event_ids.includes(event.event_id)
    ) throw new PersistenceRejected("references");
    return;
  }
  const reply = effect.value;
  const faq = decision.faq_ref;
  if (
    effect.kind !== "reply" ||
    decision.kind !== "answer_faq" ||
    reply.kind !== "faq" ||
    !faq || !reply.faq ||
    faq.card_id !== reply.faq.card_id ||
    faq.version !== reply.faq.version ||
    faq.locale !== reply.faq.locale ||
    reply.source_event_id !== event.event_id ||
    reply.action_id !== decision.action_id ||
    reply.idempotency_key !== `${event.dedupe_key}:${reply.kind}` ||
    reply.state !== "pending" ||
    reply.provider_message_id !== null
  ) throw new PersistenceRejected("references");
}

async function assertInbox(trx: Tx, event: NormalizedEvent): Promise<void> {
  const inbox = await trx.selectFrom("persistence_inboxes").selectAll()
    .where("environment", "=", event.environment).where("inbox_id", "=", event.inbox_id)
    .executeTakeFirst();
  if (
    !inbox || inbox.provider_account_id !== event.provider_account_id ||
    event.provider !== "meta_cloud_api" || event.signature_verified !== true ||
    !event.provider_message_id.startsWith("wamid.") ||
    event.dedupe_key !== `${event.environment}:${inbox.phone_number_id}:${event.provider_message_id}`
  ) throw new PersistenceRejected("scope");
}

function assertScope(
  existing: { environment: Environment; inbox_id: string; worker_ref: string; conversation_id: string },
  event: NormalizedEvent,
): void {
  if (
    existing.environment !== event.environment || existing.inbox_id !== event.inbox_id ||
    existing.worker_ref !== event.worker_ref || existing.conversation_id !== event.conversation_id
  ) throw new PersistenceRejected("scope");
}

async function findReplay(trx: Tx, event: NormalizedEvent): Promise<PersistReceipt | undefined> {
  const result = await trx.selectFrom("persistence_events as e")
    .innerJoin("persistence_effects as f", "e.event_id", "f.event_id")
    .select(["e.event_id", "e.environment", "e.inbox_id", "e.worker_ref", "e.conversation_id",
      "f.action_id", "f.effect_id", "f.kind"])
    .where("e.dedupe_key", "=", event.dedupe_key)
    .executeTakeFirst();
  if (!result) return undefined;
  assertScope(result, event);
  return { status: "replay", event_id: result.event_id, action_id: result.action_id,
    effect: { kind: result.kind, id: result.effect_id } };
}

async function bindConversation(trx: Tx, event: NormalizedEvent): Promise<void> {
  const { conversation_id, worker_ref, environment, inbox_id } = event;
  const select = trx.selectFrom("persistence_conversations").selectAll().where("conversation_id", "=", conversation_id);
  let bound = await select.executeTakeFirst();
  if (!bound) {
    await trx.insertInto("persistence_conversations").values({ conversation_id, worker_ref, environment, inbox_id })
      .onConflict((conflict) => conflict.doNothing()).execute();
    bound = await select.executeTakeFirstOrThrow();
  }
  assertScope(bound, event);
}

async function assertCaseSources(trx: Tx, { event, effect }: PersistInput): Promise<void> {
  if (effect.kind !== "case") return;
  const otherIds = [...new Set(effect.value.source_event_ids)].filter((id) => id !== event.event_id);
  if (!otherIds.length) return;
  const sources = await trx.selectFrom("persistence_events").select(["event_id", "environment", "inbox_id",
    "worker_ref", "conversation_id"]).where("event_id", "in", otherIds).execute();
  if (sources.length !== otherIds.length) throw new PersistenceRejected("scope");
  for (const source of sources) assertScope(source, event);
}

// The caller supplies normalized, contract-validated envelopes. This boundary
// checks decision/effect consistency and scope before returning any replay IDs.
export async function persistInbound(
  db: Kysely<PersistenceDatabase>,
  supplied: PersistInput,
  checkpoint?: Checkpoint,
): Promise<PersistReceipt> {
  try {
    const input = structuredClone(supplied);
    assertReferences(input);
    const { event, decision, effect } = input;
    const { event_id, dedupe_key, environment, inbox_id, worker_ref, conversation_id } = event;
    return await db.transaction().setIsolationLevel("read committed").execute(async (trx) => {
      await assertInbox(trx, event);
      await assertCaseSources(trx, input);
      const replay = await findReplay(trx, event);
      if (replay) return replay;

      await bindConversation(trx, event);
      await checkpoint?.("before_event");
      const inserted = await trx.insertInto("persistence_events")
        .values({ event_id, dedupe_key, environment, inbox_id, worker_ref, conversation_id, envelope: JSON.stringify(event) })
        .onConflict((conflict) => conflict.column("dedupe_key").doNothing()).returning("event_id").executeTakeFirst();
      if (!inserted) {
        // The competing insert committed under the unique key. A new read sees its full result.
        const winner = await findReplay(trx, event);
        if (!winner) throw new PersistenceRejected("storage");
        return winner;
      }

      await checkpoint?.("after_event");
      await trx.insertInto("persistence_decisions")
        .values({ event_id, action_id: decision.action_id, envelope: JSON.stringify(decision) }).execute();
      await checkpoint?.("after_decision");
      const effectId = effect.kind === "case" ? effect.value.case_id : effect.value.reply_id;
      await trx.insertInto("persistence_effects").values({
        event_id, action_id: decision.action_id, kind: effect.kind, effect_id: effectId,
        idempotency_key: effect.kind === "reply" ? effect.value.idempotency_key : null,
        envelope: JSON.stringify(effect.value),
      }).execute();
      await checkpoint?.("after_effect");
      return { status: "committed", event_id, action_id: decision.action_id,
        effect: { kind: effect.kind, id: effectId } };
    });
  } catch (error) {
    // PostgreSQL diagnostics may contain row values and must stay inside this boundary.
    if (error instanceof PersistenceRejected) throw error;
    throw new PersistenceRejected("storage");
  }
}
