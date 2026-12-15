// FAQ improvement queue (Qwen fallback spec v2 §1, migration 0009). A question Qwen could not match to exactly one
// approved card is stored for the FAQ policy owner: question verbatim, language, date, near-miss card, reason.
// Nothing here changes a card: a person still approves any new card version. Not wired into routing yet.
import { randomUUID } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import type { Environment, PersistenceDatabase } from "../persistence/database.ts";
import { containsSensitiveIdentifier } from "../routing/route.ts";

/** Why no approved card was sent. The planner (src/core/ai/turn-plan.ts) builds the draft; this store keeps it. */
export type ImprovementReason =
  | "no_card_match"
  | "conflict"
  | "draft_language"
  | "no_card_in_language"
  | "second_clarification"
  | "rejected_model_output";

export interface ImprovementDraft {
  question: string;
  language: string;
  near_miss_card_id: string | null;
  reason: ImprovementReason;
}

const REASONS: ReadonlySet<ImprovementReason> = new Set([
  "no_card_match",
  "conflict",
  "draft_language",
  "no_card_in_language",
  "second_clarification",
  "rejected_model_output",
]);

export class ImprovementQueueRejected extends Error {}

export interface ImprovementQueueInput {
  environment: Environment;
  conversation_id: string;
  source_event_id: string;
  case_id: string | null;
  draft: ImprovementDraft;
}

export interface ImprovementEntry {
  entry_id: string;
  environment: Environment;
  conversation_id: string;
  source_event_id: string;
  case_id: string | null;
  question: string;
  language: string;
  near_miss_card_id: string | null;
  reason: ImprovementReason;
  created_at: string;
}

/** Records one entry per inbound event. A replay of the same event returns the first entry and adds nothing. */
export async function recordImprovement(
  db: Kysely<PersistenceDatabase> | Transaction<PersistenceDatabase>,
  input: ImprovementQueueInput,
  nextId: () => string = randomUUID,
): Promise<{ status: "recorded" | "replay"; entry_id: string }> {
  const { draft } = input;
  const question = draft.question.trim();
  if (!question || Array.from(question).length > 4096) throw new ImprovementQueueRejected("question must be 1 to 4096 characters");
  // Defence in depth: the planner never sends identifiers here, and the store refuses them as well.
  if (containsSensitiveIdentifier(question)) throw new ImprovementQueueRejected("question contains an identifier-shaped value");
  if (!REASONS.has(draft.reason)) throw new ImprovementQueueRejected("unknown reason");
  if (!/^[a-z]{2}$/.test(draft.language) && draft.language !== "unknown") throw new ImprovementQueueRejected("bad language");
  if (draft.near_miss_card_id !== null && !/^FAQ-[A-Z0-9-]+$/.test(draft.near_miss_card_id)) {
    throw new ImprovementQueueRejected("bad near-miss card id");
  }

  const entry_id = nextId();
  const inserted = await db
    .insertInto("faq_improvement_queue")
    .values({
      entry_id,
      environment: input.environment,
      conversation_id: input.conversation_id,
      source_event_id: input.source_event_id,
      case_id: input.case_id,
      question: draft.question,
      language: draft.language,
      near_miss_card_id: draft.near_miss_card_id,
      reason: draft.reason,
    })
    .onConflict((oc) => oc.columns(["environment", "source_event_id"]).doNothing())
    .returning("entry_id")
    .executeTakeFirst();
  if (inserted) return { status: "recorded", entry_id: inserted.entry_id };

  const existing = await db
    .selectFrom("faq_improvement_queue")
    .select("entry_id")
    .where("environment", "=", input.environment)
    .where("source_event_id", "=", input.source_event_id)
    .executeTakeFirstOrThrow();
  return { status: "replay", entry_id: existing.entry_id };
}

/** Newest first, for the FAQ policy owner's review. */
export async function listImprovements(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  limit = 100,
): Promise<ImprovementEntry[]> {
  const rows = await db
    .selectFrom("faq_improvement_queue")
    .selectAll()
    .where("environment", "=", environment)
    .orderBy("created_at", "desc")
    .orderBy("entry_id")
    .limit(Math.max(1, Math.min(500, Math.trunc(limit))))
    .execute();
  return rows.map((r) => ({
    entry_id: r.entry_id,
    environment: r.environment,
    conversation_id: r.conversation_id,
    source_event_id: r.source_event_id,
    case_id: r.case_id,
    question: r.question,
    language: r.language,
    near_miss_card_id: r.near_miss_card_id,
    reason: r.reason as ImprovementReason,
    created_at: new Date(r.created_at as Date | string).toISOString(),
  }));
}
