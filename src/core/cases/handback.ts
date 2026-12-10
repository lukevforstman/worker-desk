// Slice S4: Explicit operator handback from human mode back to automatic mode (A4b–d, FR-04, BR-04).
// Aligned strictly with Migration 0002 schema (no undeclared columns; uses existing 'waiting' case state
// and persistence_audit_log for actor/time evidence).
// Global deadlock-free lock order:
//   persistence_conversations (FOR UPDATE) -> persistence_cases (FOR UPDATE)
// Invariants:
//   - Only an explicit, authenticated non-system staff actor may hand back.
//   - Conversation must belong to actor's (environment, inbox_id) scope.
//   - Conversation must currently be in automation_state = 'human' (prevents duplicate handback).
//   - Optimistic expected_automation_version must match current automation_version.
//   - Zero unresolved cases (state IN ('open', 'claimed', 'waiting')) may exist in the conversation.
//   - Updates automation_state = 'auto' and increments automation_version.
//   - Writes immutable redacted audit entry (entity_kind = 'conversation', action = 'conversation_handback').
//   - Previously suppressed FAQ replies remain permanently 'suppressed' (never touched).
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import type { AutomationState, Environment, PersistenceDatabase } from "../persistence/database.ts";

export type HandbackErrorCode =
  | "invalid_input"
  | "not_found"
  | "not_in_human_mode"
  | "version_conflict"
  | "unresolved_cases_exist";

export class HandbackError extends Error {
  readonly code: HandbackErrorCode;
  constructor(code: HandbackErrorCode) {
    super(`Handback rejected: ${code}`);
    this.name = "HandbackError";
    this.code = code;
  }
}

export interface HandbackActorScope {
  environment: Environment;
  inbox_id: string;
  actor: string;
}

export interface HandbackCommand {
  conversation_id: string;
  expected_automation_version: number;
  scope: HandbackActorScope;
  at: string;
}

export interface HandbackResult {
  conversation_id: string;
  automation_state: AutomationState;
  automation_version: number;
  actor: string;
  at: string;
  audit_id: string;
}

function isIsoDateTime(value: string): boolean {
  const t = Date.parse(value);
  return Number.isFinite(t) && value.includes("T");
}

function assertStaffActor(actor: string): string {
  const trimmed = actor.trim();
  if (!trimmed || trimmed.toLowerCase() === "system" || trimmed.toLowerCase().startsWith("system:")) {
    throw new HandbackError("invalid_input");
  }
  return trimmed;
}

export async function handbackConversationToAuto(
  db: Kysely<PersistenceDatabase>,
  cmd: HandbackCommand,
  checkpoint?: (stage: "after_conversation_lock" | "after_case_check") => void | Promise<void>,
): Promise<HandbackResult> {
  const actor = assertStaffActor(cmd.scope.actor);
  if (
    !cmd.conversation_id.trim() ||
    !isIsoDateTime(cmd.at) ||
    !Number.isSafeInteger(cmd.expected_automation_version) ||
    cmd.expected_automation_version < 0
  ) {
    throw new HandbackError("invalid_input");
  }

  return db.transaction().execute(async (trx) => {
    // 1. Lock persistence_conversations FIRST (global deadlock-free lock order).
    const conv = await trx
      .selectFrom("persistence_conversations")
      .selectAll()
      .where("conversation_id", "=", cmd.conversation_id)
      .where("environment", "=", cmd.scope.environment)
      .where("inbox_id", "=", cmd.scope.inbox_id)
      .forUpdate()
      .executeTakeFirst();

    if (!conv) {
      throw new HandbackError("not_found");
    }

    if (checkpoint) await checkpoint("after_conversation_lock");

    // 2. Reject duplicate / invalid handback if not currently in 'human' mode,
    //    and enforce optimistic automation_version check.
    if (conv.automation_state !== "human") {
      throw new HandbackError("not_in_human_mode");
    }
    if (conv.automation_version !== cmd.expected_automation_version) {
      throw new HandbackError("version_conflict");
    }

    // 3. Lock all unresolved cases in this conversation (state IN ('open', 'claimed', 'waiting')).
    const unresolved = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "state"])
      .where("conversation_id", "=", conv.conversation_id)
      .where("state", "in", ["open", "claimed", "waiting"])
      .orderBy("case_id", "asc")
      .forUpdate()
      .execute();

    if (checkpoint) await checkpoint("after_case_check");

    if (unresolved.length > 0) {
      throw new HandbackError("unresolved_cases_exist");
    }

    // 4. Switch automation_state human -> auto and increment automation_version.
    const nextVersion = conv.automation_version + 1;
    const upd = await trx
      .updateTable("persistence_conversations")
      .set({
        automation_state: "auto",
        automation_version: nextVersion,
      })
      .where("conversation_id", "=", conv.conversation_id)
      .where("automation_state", "=", "human")
      .where("automation_version", "=", cmd.expected_automation_version)
      .executeTakeFirst();

    if (Number(upd?.numUpdatedRows ?? 0n) !== 1) {
      throw new HandbackError("version_conflict");
    }

    // 5. Record redacted actor/time/revision evidence in existing persistence_audit_log.
    const auditId = randomUUID();
    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: auditId,
        environment: conv.environment,
        entity_kind: "conversation",
        entity_id: conv.conversation_id,
        action: "conversation_handback",
        actor,
        revision: nextVersion,
        at: cmd.at,
      })
      .execute();

    return {
      conversation_id: conv.conversation_id,
      automation_state: "auto",
      automation_version: nextVersion,
      actor,
      at: cmd.at,
      audit_id: auditId,
    };
  });
}
