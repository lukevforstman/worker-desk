// Slice S3: Atomic operator claim and conversation takeover (A4, A4a).
// Global deadlock-free lock order:
//   persistence_conversations -> persistence_cases -> persistence_effects
// Atomically:
//   1. Claims an open case with optimistic expected_version + queue/scope RBAC.
//   2. Switches conversation automation_state from 'auto' -> 'human' (incrementing automation_version).
//   3. Moves all 'pending' automatic FAQ replies in that conversation to terminal 'suppressed',
//      while protecting already 'sending' or 'accepted' (and non-FAQ) replies untouched.
//   4. Writes redacted audit log entries for both case_claim and conversation_takeover.
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { stopActiveIntakeForConversationInTx } from "../intake/intake-store.ts";
import type { AutomationState, PersistenceDatabase } from "../persistence/database.ts";
import {
  CaseLifecycleError,
  type CaseActorScope,
  type CaseEnvelopeRecord,
  type CaseHistoryEntry,
} from "./lifecycle.ts";

export interface ClaimTakeoverCommand {
  case_id: string;
  expected_version: number;
  scope: CaseActorScope;
  at: string;
}

export interface ClaimTakeoverResult {
  case_id: string;
  conversation_id: string;
  state: "claimed";
  version: number;
  assignee: string;
  automation_state: AutomationState;
  automation_version: number;
  suppressed_reply_ids: string[];
  preserved_reply_ids: string[];
  history: CaseHistoryEntry[];
}

type ReplyEnvelope = Record<string, unknown> & {
  reply_id: string;
  kind: string;
  state: string;
  history: Array<{ state: string; source: string; at: string }>;
};

function isIsoDateTime(value: string): boolean {
  const t = Date.parse(value);
  return Number.isFinite(t) && value.includes("T");
}

function assertStaffActor(actor: string): string {
  const trimmed = actor.trim();
  if (!trimmed || trimmed.toLowerCase() === "system" || trimmed.toLowerCase().startsWith("system:")) {
    throw new CaseLifecycleError("invalid_input");
  }
  return trimmed;
}

export async function claimCaseWithTakeover(
  db: Kysely<PersistenceDatabase>,
  cmd: ClaimTakeoverCommand,
  checkpoint?: (stage: "after_conversation_lock" | "after_case_claim") => void | Promise<void>,
): Promise<ClaimTakeoverResult> {
  const actor = assertStaffActor(cmd.scope.actor);
  if (!isIsoDateTime(cmd.at) || !Number.isSafeInteger(cmd.expected_version) || cmd.expected_version < 0) {
    throw new CaseLifecycleError("invalid_input");
  }

  return db.transaction().execute(async (trx) => {
    // Locate scoped case first (unlocked) to obtain conversation_id for global lock ordering.
    const located = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "conversation_id", "environment", "inbox_id", "queue"])
      .where("case_id", "=", cmd.case_id)
      .where("environment", "=", cmd.scope.environment)
      .where("inbox_id", "=", cmd.scope.inbox_id)
      .executeTakeFirst();

    if (!located) {
      throw new CaseLifecycleError("not_found");
    }
    if (!cmd.scope.allowedQueues.includes(located.queue)) {
      throw new CaseLifecycleError("forbidden");
    }

    // 1. Lock persistence_conversations FIRST (global lock order).
    const conv = await trx
      .selectFrom("persistence_conversations")
      .selectAll()
      .where("conversation_id", "=", located.conversation_id)
      .forUpdate()
      .executeTakeFirstOrThrow();

    if (checkpoint) await checkpoint("after_conversation_lock");

    // 2. Lock persistence_cases SECOND and validate state + expected_version.
    const existing = await trx
      .selectFrom("persistence_cases")
      .selectAll()
      .where("case_id", "=", cmd.case_id)
      .where("environment", "=", cmd.scope.environment)
      .where("inbox_id", "=", cmd.scope.inbox_id)
      .forUpdate()
      .executeTakeFirst();

    if (!existing) throw new CaseLifecycleError("not_found");
    if (!cmd.scope.allowedQueues.includes(existing.queue)) throw new CaseLifecycleError("forbidden");
    if (existing.version !== cmd.expected_version) throw new CaseLifecycleError("conflict");
    if (existing.state !== "open") throw new CaseLifecycleError("invalid_transition");

    const env = existing.envelope as unknown as CaseEnvelopeRecord;
    const nextVersion = existing.version + 1;
    const nextHistory: CaseHistoryEntry[] = [
      ...env.history,
      { from: "open", to: "claimed", actor, at: cmd.at },
    ];
    const updatedCaseEnv: CaseEnvelopeRecord = {
      ...env,
      state: "claimed",
      assignee: actor,
      version: nextVersion,
      history: nextHistory,
    };

    const caseUpd = await trx
      .updateTable("persistence_cases")
      .set({
        state: "claimed",
        assignee: actor,
        version: nextVersion,
        envelope: JSON.stringify(updatedCaseEnv),
        updated_at: cmd.at,
      })
      .where("case_id", "=", existing.case_id)
      .where("version", "=", cmd.expected_version)
      .executeTakeFirst();

    if (Number(caseUpd?.numUpdatedRows ?? 0n) !== 1) {
      throw new CaseLifecycleError("conflict");
    }

    if (checkpoint) await checkpoint("after_case_claim");

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: existing.environment,
        entity_kind: "case",
        entity_id: existing.case_id,
        action: "case_claim",
        actor,
        revision: nextVersion,
        at: cmd.at,
      })
      .execute();

    // Switch automation_state auto -> human if not already human.
    let nextAutomationState: AutomationState = conv.automation_state;
    let nextAutomationVersion = conv.automation_version;
    if (conv.automation_state !== "human") {
      nextAutomationState = "human";
      nextAutomationVersion = conv.automation_version + 1;
      await trx
        .updateTable("persistence_conversations")
        .set({
          automation_state: "human",
          automation_version: nextAutomationVersion,
        })
        .where("conversation_id", "=", conv.conversation_id)
        .execute();

      await trx
        .insertInto("persistence_audit_log")
        .values({
          audit_id: randomUUID(),
          environment: existing.environment,
          entity_kind: "conversation",
          entity_id: conv.conversation_id,
          action: "conversation_takeover",
          actor,
          revision: nextAutomationVersion,
          at: cmd.at,
        })
        .execute();
    }

    // 3. Lock all reply effects for this conversation (ORDER BY event_id FOR UPDATE).
    // Suppress pending automatic FAQ and intake follow_up replies (I4 / ID-6);
    // protect in-flight 'sending', 'accepted', and non-automatic replies.
    const replyRows = await sql<{ event_id: string; effect_id: string; envelope: ReplyEnvelope }>`
      SELECT e.event_id, e.effect_id, e.envelope
      FROM persistence_effects e
      JOIN persistence_events ev ON ev.event_id = e.event_id
      WHERE e.kind = 'reply'
        AND ev.conversation_id = ${conv.conversation_id}
      ORDER BY e.event_id
      FOR UPDATE OF e
    `.execute(trx);

    const suppressedReplyIds: string[] = [];
    const preservedReplyIds: string[] = [];

    for (const row of replyRows.rows) {
      const replyEnv = row.envelope;
      if ((replyEnv.kind === "faq" || replyEnv.kind === "follow_up") && replyEnv.state === "pending") {
        const suppressed: ReplyEnvelope = {
          ...replyEnv,
          state: "suppressed",
          history: [...(Array.isArray(replyEnv.history) ? replyEnv.history : []), { state: "suppressed", source: "core", at: cmd.at }],
        };
        const upd = await trx
          .updateTable("persistence_effects")
          .set({ envelope: JSON.stringify(suppressed) })
          .where("event_id", "=", row.event_id)
          .where("kind", "=", "reply")
          .executeTakeFirst();
        if (Number(upd?.numUpdatedRows ?? 0n) !== 1) {
          throw new CaseLifecycleError("conflict");
        }
        suppressedReplyIds.push(row.effect_id);
      } else {
        preservedReplyIds.push(row.effect_id);
      }
    }

    // Stop any active worker intake session on this conversation atomically under the same lock.
    await stopActiveIntakeForConversationInTx(trx, {
      conversationId: conv.conversation_id,
      status: "stopped_by_takeover",
      at: cmd.at,
    });

    return {
      case_id: existing.case_id,
      conversation_id: conv.conversation_id,
      state: "claimed",
      version: nextVersion,
      assignee: actor,
      automation_state: nextAutomationState,
      automation_version: nextAutomationVersion,
      suppressed_reply_ids: suppressedReplyIds,
      preserved_reply_ids: preservedReplyIds,
      history: nextHistory,
    };
  });
}

/**
 * Takeover-aware send-boundary claim for a pending FAQ reply (follows the exact same
 * persistence_conversations -> persistence_effects global lock order).
 * Returns 'claimed_sending' if the conversation is still 'auto' and the reply moved
 * pending -> sending, or 'blocked_by_takeover' if a committed claim already flipped
 * the conversation to 'human' or suppressed the reply.
 */
export async function claimFaqReplyAtSendBoundary(
  db: Kysely<PersistenceDatabase>,
  eventId: string,
  at: string,
): Promise<"claimed_sending" | "blocked_by_takeover" | "not_pending"> {
  return db.transaction().execute(async (trx) => {
    const ev = await trx
      .selectFrom("persistence_events")
      .select(["conversation_id"])
      .where("event_id", "=", eventId)
      .executeTakeFirst();
    if (!ev) return "not_pending";

    const conv = await trx
      .selectFrom("persistence_conversations")
      .selectAll()
      .where("conversation_id", "=", ev.conversation_id)
      .forUpdate()
      .executeTakeFirstOrThrow();

    const rowRes = await sql<{ event_id: string; envelope: ReplyEnvelope }>`
      SELECT event_id, envelope
      FROM persistence_effects
      WHERE event_id = ${eventId}::uuid
        AND kind = 'reply'
      FOR UPDATE
    `.execute(trx);
    const row = rowRes.rows[0];
    if (!row) return "not_pending";

    if (row.envelope.state === "suppressed" || conv.automation_state === "human") {
      return "blocked_by_takeover";
    }
    if (row.envelope.state !== "pending") {
      return "not_pending";
    }

    const sending: ReplyEnvelope = {
      ...row.envelope,
      state: "sending",
      history: [...row.envelope.history, { state: "sending", source: "core", at }],
    };
    await trx
      .updateTable("persistence_effects")
      .set({ envelope: JSON.stringify(sending) })
      .where("event_id", "=", eventId)
      .where("kind", "=", "reply")
      .execute();

    return "claimed_sending";
  });
}
