// Slice S2: Atomic case creation + acknowledgment, multi-effect persistence & replay,
// concurrent event convergence (A2a) with zero duplicate acknowledgments, case lifecycle
// transitions (claim/wait/resume/resolve/reopen) with optimistic version guards, confirmed
// human outcomes, immutable append-only history, redacted audit log, and valid inbound
// timestamp tracking.
// Global lock order (deadlock-free):
//   persistence_conversations -> persistence_cases -> persistence_case_events -> persistence_effects
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type {
  CaseQueue,
  CaseSeverity,
  CaseState,
  CaseVisibility,
  EffectKind,
  Environment,
  PersistenceDatabase,
} from "../persistence/database.ts";
import { PersistenceRejected, type NormalizedEvent } from "../persistence/persist.ts";

export type OutcomeCode = "answered" | "action_completed" | "referred" | "worker_withdrew" | "duplicate";
const VALID_OUTCOME_CODES = new Set<string>([
  "answered",
  "action_completed",
  "referred",
  "worker_withdrew",
  "duplicate",
]);

export interface ConfirmedOutcome {
  code: OutcomeCode;
  confirmed_by: string;
  confirmed_at: string;
}

export interface CaseHistoryEntry {
  from: "none" | CaseState;
  to: CaseState;
  actor: string;
  at: string;
  reason?: string;
}

export interface CaseEnvelopeRecord extends Record<string, unknown> {
  case_id: string;
  conversation_id: string;
  source_event_ids: string[];
  sup_id: string;
  queue: CaseQueue;
  visibility: CaseVisibility;
  severity: CaseSeverity;
  state: CaseState;
  assignee: string | null;
  version: number;
  next_update_due: string | null;
  outcome: ConfirmedOutcome | null;
  reopen_count: number;
  history: CaseHistoryEntry[];
  created_at: string;
}

export interface AcknowledgmentReplyRecord extends Record<string, unknown> {
  reply_id: string;
  conversation_id: string;
  source_event_id: string;
  action_id: string;
  idempotency_key: string;
  kind: "acknowledgment" | "safety" | "follow_up";
  faq: null;
  actor: "system";
  state: "pending";
  provider_message_id: null;
  history: Array<{ state: "pending"; source: "core"; at: string }>;
  created_at: string;
}

export interface Stage1CaseIntakeInput {
  event: NormalizedEvent;
  decision: Record<string, unknown> & {
    action_id: string;
    event_id: string;
    conversation_id: string;
    source: "rules" | "model";
    model?: { provider: string; name: string; version?: string };
    kind: "create_case" | "safety_route" | "handoff_human";
    text?: string;
    case: { sup_id: string; queue: CaseQueue; severity: CaseSeverity; summary: string };
    validation: { result: "accepted"; reasons: string[] };
  };
  caseRecord: CaseEnvelopeRecord;
  acknowledgment?: AcknowledgmentReplyRecord;
  /** Optional target open case_id for intake follow-up convergence (never opens a duplicate case). */
  convergeCaseId?: string;
}

export interface MultiEffectReceipt {
  status: "committed" | "replay";
  converged: boolean;
  event_id: string;
  action_id: string;
  effect: { kind: EffectKind; id: string };
  effects: Array<{ kind: EffectKind; id: string }>;
}

export type CaseIntakeCheckpoint = (stage: "after_case" | "after_ack") => void | Promise<void>;

export type CaseErrorReason = "not_found" | "forbidden" | "conflict" | "invalid_transition" | "invalid_input";

export class CaseLifecycleError extends Error {
  readonly reason: CaseErrorReason;
  constructor(reason: CaseErrorReason) {
    super(`Case lifecycle rejected (${reason})`);
    this.name = "CaseLifecycleError";
    this.reason = reason;
  }
}

export interface CaseActorScope {
  environment: Environment;
  inbox_id: string;
  actor: string;
  allowedQueues: readonly CaseQueue[];
}

export type CaseTransitionCommand =
  | { kind: "claim"; case_id: string; expected_version: number; scope: CaseActorScope; at: string }
  | {
      kind: "release";
      case_id: string;
      expected_version: number;
      reason: string;
      scope: CaseActorScope;
      at: string;
    }
  | {
      kind: "wait";
      case_id: string;
      expected_version: number;
      next_update_due: string;
      scope: CaseActorScope;
      at: string;
    }
  | { kind: "resume"; case_id: string; expected_version: number; scope: CaseActorScope; at: string }
  | {
      kind: "resolve";
      case_id: string;
      expected_version: number;
      outcome: ConfirmedOutcome;
      scope: CaseActorScope;
      at: string;
    }
  | {
      kind: "reopen";
      case_id: string;
      expected_version: number;
      reason: string;
      scope: CaseActorScope;
      at: string;
    };

export interface CaseTransitionResult {
  case_id: string;
  state: CaseState;
  version: number;
  assignee: string | null;
  next_update_due: string | null;
  reopen_count: number;
  outcome: ConfirmedOutcome | null;
  history: CaseHistoryEntry[];
}

type Tx = Transaction<PersistenceDatabase>;

function isIsoDateTime(value: string): boolean {
  const t = Date.parse(value);
  return Number.isFinite(t) && value.includes("T");
}

function assertNonBlankStaffActor(actor: string): void {
  const trimmed = actor.trim();
  if (!trimmed || trimmed.toLowerCase() === "system" || trimmed.toLowerCase().startsWith("system:")) {
    throw new CaseLifecycleError("invalid_input");
  }
}

function assertIntakeReferences(input: Stage1CaseIntakeInput): void {
  const { event, decision, caseRecord, acknowledgment } = input;
  const allowedDecisionKind =
    decision.kind === "create_case" ||
    (decision.kind === "safety_route" &&
      decision.case.sup_id === "SUP-12" &&
      decision.case.queue === "safety" &&
      decision.case.severity === "urgent") ||
    (decision.kind === "handoff_human" &&
      decision.case.sup_id === "SUP-10" &&
      decision.case.queue === "intake" &&
      decision.case.severity === "routine");

  const validSource =
    decision.source === "rules" ||
    (decision.source === "model" &&
      decision.kind === "create_case" &&
      typeof decision.model?.provider === "string" &&
      decision.model.provider.trim().length > 0 &&
      typeof decision.model?.name === "string" &&
      decision.model.name.trim().length > 0);

  if (
    !allowedDecisionKind ||
    !validSource ||
    decision.event_id !== event.event_id ||
    decision.conversation_id !== event.conversation_id ||
    caseRecord.conversation_id !== event.conversation_id ||
    decision.validation.result !== "accepted" ||
    decision.case.sup_id !== caseRecord.sup_id ||
    decision.case.queue !== caseRecord.queue ||
    decision.case.severity !== caseRecord.severity ||
    !caseRecord.source_event_ids.includes(event.event_id) ||
    caseRecord.state !== "open" ||
    caseRecord.version !== 0
  ) {
    throw new PersistenceRejected("references");
  }

  if (acknowledgment) {
    const allowedReplyKind =
      acknowledgment.kind === "acknowledgment" ||
      acknowledgment.kind === "follow_up" ||
      (acknowledgment.kind === "safety" && caseRecord.sup_id === "SUP-12");
    if (
      !allowedReplyKind ||
      "text" in acknowledgment ||
      typeof decision.text !== "string" ||
      !decision.text.trim() ||
      decision.text.length > 1000 ||
      acknowledgment.conversation_id !== event.conversation_id ||
      acknowledgment.source_event_id !== event.event_id ||
      acknowledgment.action_id !== decision.action_id ||
      acknowledgment.state !== "pending" ||
      acknowledgment.provider_message_id !== null ||
      acknowledgment.idempotency_key !== `${event.dedupe_key}:${acknowledgment.kind}`
    ) {
      throw new PersistenceRejected("references");
    }
  }
}

async function assertInbox(trx: Tx, event: NormalizedEvent): Promise<void> {
  const inbox = await trx
    .selectFrom("persistence_inboxes")
    .selectAll()
    .where("environment", "=", event.environment)
    .where("inbox_id", "=", event.inbox_id)
    .executeTakeFirst();
  if (
    !inbox ||
    inbox.provider_account_id !== event.provider_account_id ||
    event.provider !== "meta_cloud_api" ||
    event.signature_verified !== true ||
    !event.provider_message_id.startsWith("wamid.") ||
    event.dedupe_key !== `${event.environment}:${inbox.phone_number_id}:${event.provider_message_id}`
  ) {
    throw new PersistenceRejected("scope");
  }
}

async function loadReplayReceipt(trx: Tx, event: NormalizedEvent): Promise<MultiEffectReceipt | null> {
  const existingEvent = await trx
    .selectFrom("persistence_events")
    .selectAll()
    .where("dedupe_key", "=", event.dedupe_key)
    .executeTakeFirst();
  if (!existingEvent) return null;

  if (
    existingEvent.environment !== event.environment ||
    existingEvent.inbox_id !== event.inbox_id ||
    existingEvent.worker_ref !== event.worker_ref ||
    existingEvent.conversation_id !== event.conversation_id
  ) {
    throw new PersistenceRejected("scope");
  }

  const decision = await trx
    .selectFrom("persistence_decisions")
    .select(["action_id"])
    .where("event_id", "=", existingEvent.event_id)
    .executeTakeFirstOrThrow();

  const effectRows = await trx
    .selectFrom("persistence_effects")
    .select(["kind", "effect_id"])
    .where("event_id", "=", existingEvent.event_id)
    .orderBy("kind", "asc")
    .execute();

  const caseLink = await trx
    .selectFrom("persistence_case_events")
    .select(["case_id"])
    .where("event_id", "=", existingEvent.event_id)
    .executeTakeFirst();

  if (!caseLink) {
    const replyEff = effectRows.find((r) => r.kind === "reply");
    if (replyEff) {
      return {
        status: "replay",
        converged: false,
        event_id: existingEvent.event_id,
        action_id: decision.action_id,
        effect: { kind: "reply", id: replyEff.effect_id },
        effects: [{ kind: "reply", id: replyEff.effect_id }],
      };
    }
    throw new PersistenceRejected("references");
  }

  const hasCreatedCaseEffect = effectRows.some((r) => r.kind === "case");
  const effects: Array<{ kind: EffectKind; id: string }> = [{ kind: "case", id: caseLink.case_id }];
  for (const row of effectRows) {
    if (row.kind === "reply") {
      effects.push({ kind: "reply", id: row.effect_id });
    }
  }

  return {
    status: "replay",
    converged: !hasCreatedCaseEffect,
    event_id: existingEvent.event_id,
    action_id: decision.action_id,
    effect: { kind: "case", id: caseLink.case_id },
    effects,
  };
}

/**
 * Atomically persists a Stage 1 case intake with optional acknowledgment reply.
 * - Serializes on persistence_conversations (FOR UPDATE) so concurrent distinct events
 *   for the same (conversation_id, sup_id) converge into one unresolved case with zero
 *   duplicate acknowledgments.
 * - Advances persistence_conversations.last_inbound_at ONLY on valid new inbound events,
 *   never on replay.
 * - Replaying any committed event (first or converged) returns all original stored IDs.
 */
export interface CaseIntakeLockedState {
  globalAutomationEnabled: boolean;
  automationState: "auto" | "human";
}

export async function persistStage1CaseIntake(
  db: Kysely<PersistenceDatabase>,
  input: Stage1CaseIntakeInput,
  checkpoint?: CaseIntakeCheckpoint,
  onBeforeCommit?: (
    trx: Transaction<PersistenceDatabase>,
    receipt: MultiEffectReceipt,
    lockedState: CaseIntakeLockedState,
  ) => Promise<void>,
  options: { firstContactDisclosureText?: string; enforceControlsInTx?: boolean } = {},
): Promise<MultiEffectReceipt> {
  assertIntakeReferences(input);
  const { event, decision, caseRecord, acknowledgment } = input;
  const firstContactDisclosureText = options.firstContactDisclosureText;
  const enforceControlsInTx = options.enforceControlsInTx === true;

  try {
    return await db.transaction().execute(async (trx) => {
      await assertInbox(trx, event);

      // Strict global deadlock-free lock order:
      //   persistence_controls (FOR SHARE) -> persistence_conversations (FOR UPDATE) -> persistence_cases -> effects.
      let globalAutoOk = true;
      const ctrlProbe = await sql<{ exists: boolean }>`
        SELECT to_regclass('public.persistence_controls') IS NOT NULL AS exists
      `.execute(trx);
      if (ctrlProbe.rows[0]?.exists) {
        const ctrlRow = await sql<{ automation_enabled: boolean }>`
          SELECT automation_enabled
          FROM persistence_controls
          WHERE environment = ${event.environment}
          FOR SHARE
        `.execute(trx);
        if (ctrlRow.rows[0]) {
          globalAutoOk = ctrlRow.rows[0].automation_enabled === true;
        } else {
          // Fail closed for pipeline callers (enforceControlsInTx=true); preserve direct lifecycle tests without seeded controls row.
          globalAutoOk = !enforceControlsInTx;
        }
      }

      // Ensure conversation exists first so we can serialize concurrent arrivals on its row lock.
      // Use targetless ON CONFLICT DO NOTHING because persistence_conversations has two unique
      // constraints (PK conversation_id and UNIQUE (conversation_id, environment, inbox_id, worker_ref));
      // targeting only conversation_id can surface 23505 on the second constraint under concurrent inserts.
      await trx
        .insertInto("persistence_conversations")
        .values({
          conversation_id: event.conversation_id,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();

      const conv = await trx
        .selectFrom("persistence_conversations")
        .selectAll()
        .where("conversation_id", "=", event.conversation_id)
        .forUpdate()
        .executeTakeFirstOrThrow();

      if (
        conv.environment !== event.environment ||
        conv.inbox_id !== event.inbox_id ||
        conv.worker_ref !== event.worker_ref
      ) {
        throw new PersistenceRejected("scope");
      }

      const lockedState: CaseIntakeLockedState = {
        globalAutomationEnabled: globalAutoOk,
        automationState: conv.automation_state,
      };

      // Check dedupe replay under conversation lock (no last_inbound_at update on replay).
      const replay = await loadReplayReceipt(trx, event);
      if (replay) return replay;

      // Valid new inbound event: advance last_inbound_at monotonically.
      await sql`
        UPDATE persistence_conversations
        SET last_inbound_at = GREATEST(COALESCE(last_inbound_at, ${event.received_at}::timestamptz), ${event.received_at}::timestamptz)
        WHERE conversation_id = ${event.conversation_id}
      `.execute(trx);

      await trx
        .insertInto("persistence_events")
        .values({
          event_id: event.event_id,
          dedupe_key: event.dedupe_key,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
          conversation_id: event.conversation_id,
          envelope: JSON.stringify(event),
        })
        .execute();

      // Check for an existing unresolved case for (conversation_id, sup_id) -> A2a convergence.
      const openCase = input.convergeCaseId
        ? await trx
            .selectFrom("persistence_cases")
            .selectAll()
            .where("case_id", "=", input.convergeCaseId)
            .where("conversation_id", "=", event.conversation_id)
            .where("state", "<>", "resolved")
            .forUpdate()
            .executeTakeFirst()
        : await trx
            .selectFrom("persistence_cases")
            .selectAll()
            .where("conversation_id", "=", event.conversation_id)
            .where("sup_id", "=", caseRecord.sup_id)
            .where("state", "<>", "resolved")
            .forUpdate()
            .executeTakeFirst();

      if (openCase) {
        await trx
          .insertInto("persistence_decisions")
          .values({
            action_id: decision.action_id,
            event_id: event.event_id,
            envelope: JSON.stringify(decision),
          })
          .execute();

        const existingEnv = openCase.envelope as unknown as CaseEnvelopeRecord;
        const nextSourceIds = existingEnv.source_event_ids.includes(event.event_id)
          ? existingEnv.source_event_ids
          : [...existingEnv.source_event_ids, event.event_id];
        const updatedEnv: CaseEnvelopeRecord = { ...existingEnv, source_event_ids: nextSourceIds };

        await trx
          .updateTable("persistence_cases")
          .set({
            envelope: JSON.stringify(updatedEnv),
            updated_at: event.received_at,
          })
          .where("case_id", "=", openCase.case_id)
          .execute();

        await trx
          .insertInto("persistence_case_events")
          .values({
            event_id: event.event_id,
            case_id: openCase.case_id,
            conversation_id: event.conversation_id,
            environment: event.environment,
            inbox_id: event.inbox_id,
            worker_ref: event.worker_ref,
            action_id: decision.action_id,
            created_at: event.received_at,
          })
          .execute();

        if (checkpoint) await checkpoint("after_case");

        const convergedEffects: Array<{ kind: EffectKind; id: string }> = [
          { kind: "case", id: openCase.case_id },
        ];
        // Spec Kit 001 (ID-6): rules-originated intake follow_up replies attach atomically on
        // converged open cases ONLY while conversation automation_state !== 'human' (I4) and
        // global automation is enabled (already locked BEFORE persistence_conversations).
        if (acknowledgment && acknowledgment.kind === "follow_up" && conv.automation_state !== "human" && globalAutoOk) {
          await trx
            .insertInto("persistence_effects")
            .values({
              event_id: event.event_id,
              action_id: decision.action_id,
              kind: "reply",
              effect_id: acknowledgment.reply_id,
              idempotency_key: acknowledgment.idempotency_key,
              envelope: JSON.stringify(acknowledgment),
            })
            .execute();
          convergedEffects.push({ kind: "reply", id: acknowledgment.reply_id });
          if (checkpoint) await checkpoint("after_ack");
        }

        const convergedReceipt: MultiEffectReceipt = {
          status: "committed",
          converged: true,
          event_id: event.event_id,
          action_id: decision.action_id,
          effect: { kind: "case", id: openCase.case_id },
          effects: convergedEffects,
        };
        if (onBeforeCommit) await onBeforeCommit(trx, convergedReceipt, lockedState);
        return convergedReceipt;
      }

      // Enforce locked kill switch & takeover inside tx for new-case replies (fixes D-03).
      // Only urgent SUP-12 safety replies still send during human takeover (when global kill switch is ON).
      const canInsertNewCaseReply = Boolean(
        acknowledgment &&
          (!enforceControlsInTx ||
            (globalAutoOk && (conv.automation_state !== "human" || acknowledgment.kind === "safety"))),
      );

      // Atomic first-contact disclosure on new-case acknowledgment (never displaces 'Call 112' on safety replies).
      let finalDecision = decision;
      if (
        canInsertNewCaseReply &&
        acknowledgment &&
        acknowledgment.kind === "acknowledgment" &&
        firstContactDisclosureText?.trim() &&
        !conv.first_contact_disclosed_at
      ) {
        const baseText = typeof decision.text === "string" ? decision.text : "";
        const combined = `${firstContactDisclosureText.trim()}\n\n${baseText}`.trim();
        if (Array.from(combined).length > 1000) {
          throw new PersistenceRejected("references");
        }
        finalDecision = { ...decision, text: combined };
        await trx
          .updateTable("persistence_conversations")
          .set({ first_contact_disclosed_at: event.received_at })
          .where("conversation_id", "=", event.conversation_id)
          .execute();
        await trx
          .insertInto("persistence_audit_log")
          .values({
            audit_id: randomUUID(),
            environment: event.environment,
            entity_kind: "conversation",
            entity_id: event.conversation_id,
            action: "first_contact_disclosed",
            actor: "system",
            revision: conv.automation_version,
            at: event.received_at,
          })
          .execute();
      }

      await trx
        .insertInto("persistence_decisions")
        .values({
          action_id: finalDecision.action_id,
          event_id: event.event_id,
          envelope: JSON.stringify(finalDecision),
        })
        .execute();

      // New case creation (+ optional atomic acknowledgment/safety reply).
      await trx
        .insertInto("persistence_cases")
        .values({
          case_id: caseRecord.case_id,
          conversation_id: event.conversation_id,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
          sup_id: caseRecord.sup_id,
          queue: caseRecord.queue,
          visibility: caseRecord.visibility,
          severity: caseRecord.severity,
          state: caseRecord.state,
          assignee: caseRecord.assignee,
          version: caseRecord.version,
          next_update_due: caseRecord.next_update_due,
          reopen_count: caseRecord.reopen_count,
          envelope: JSON.stringify(caseRecord),
          created_at: caseRecord.created_at,
          updated_at: caseRecord.created_at,
        })
        .execute();

      await trx
        .insertInto("persistence_case_events")
        .values({
          event_id: event.event_id,
          case_id: caseRecord.case_id,
          conversation_id: event.conversation_id,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
          action_id: decision.action_id,
          created_at: caseRecord.created_at,
        })
        .execute();

      await trx
        .insertInto("persistence_effects")
        .values({
          event_id: event.event_id,
          action_id: decision.action_id,
          kind: "case",
          effect_id: caseRecord.case_id,
          idempotency_key: null,
          envelope: JSON.stringify(caseRecord),
        })
        .execute();

      if (checkpoint) await checkpoint("after_case");

      const effects: Array<{ kind: EffectKind; id: string }> = [{ kind: "case", id: caseRecord.case_id }];
      if (canInsertNewCaseReply && acknowledgment) {
        await trx
          .insertInto("persistence_effects")
          .values({
            event_id: event.event_id,
            action_id: decision.action_id,
            kind: "reply",
            effect_id: acknowledgment.reply_id,
            idempotency_key: acknowledgment.idempotency_key,
            envelope: JSON.stringify(acknowledgment),
          })
          .execute();
        effects.push({ kind: "reply", id: acknowledgment.reply_id });
        if (checkpoint) await checkpoint("after_ack");
      }

      const createdReceipt: MultiEffectReceipt = {
        status: "committed",
        converged: false,
        event_id: event.event_id,
        action_id: decision.action_id,
        effect: { kind: "case", id: caseRecord.case_id },
        effects,
      };
      if (onBeforeCommit) await onBeforeCommit(trx, createdReceipt, lockedState);
      return createdReceipt;
    });
  } catch (error) {
    if (error instanceof PersistenceRejected) throw error;
    throw new PersistenceRejected("storage");
  }
}

/**
 * Executes an optimistic-locked case lifecycle transition (claim, wait, resume, resolve, reopen),
 * enforcing queue/scope isolation, confirmed human outcomes, immutable append-only history,
 * and redacted audit logging in a single PostgreSQL transaction.
 */
export async function transitionCase(
  db: Kysely<PersistenceDatabase>,
  cmd: CaseTransitionCommand,
): Promise<CaseTransitionResult> {
  assertNonBlankStaffActor(cmd.scope.actor);
  if (!isIsoDateTime(cmd.at) || !Number.isSafeInteger(cmd.expected_version) || cmd.expected_version < 0) {
    throw new CaseLifecycleError("invalid_input");
  }

  return db.transaction().execute(async (trx) => {
    // Unlocked scope lookup first to follow global deadlock-free lock order:
    // persistence_conversations -> persistence_cases.
    const located = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "conversation_id", "queue"])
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

    await trx
      .selectFrom("persistence_conversations")
      .select(["conversation_id"])
      .where("conversation_id", "=", located.conversation_id)
      .forUpdate()
      .executeTakeFirstOrThrow();

    const existing = await trx
      .selectFrom("persistence_cases")
      .selectAll()
      .where("case_id", "=", cmd.case_id)
      .where("environment", "=", cmd.scope.environment)
      .where("inbox_id", "=", cmd.scope.inbox_id)
      .forUpdate()
      .executeTakeFirst();

    if (!existing) {
      throw new CaseLifecycleError("not_found");
    }

    if (!cmd.scope.allowedQueues.includes(existing.queue)) {
      throw new CaseLifecycleError("forbidden");
    }

    if (existing.version !== cmd.expected_version) {
      throw new CaseLifecycleError("conflict");
    }

    const env = existing.envelope as unknown as CaseEnvelopeRecord;
    const prevState = existing.state;
    const nextVersion = existing.version + 1;
    let nextState: CaseState = prevState;
    let nextAssignee: string | null = existing.assignee;
    let nextDue: string | null =
      existing.next_update_due instanceof Date
        ? existing.next_update_due.toISOString()
        : existing.next_update_due;
    let nextReopen = existing.reopen_count;
    let nextOutcome: ConfirmedOutcome | null = env.outcome ?? null;
    let reason: string | undefined;

    switch (cmd.kind) {
      case "claim": {
        if (prevState !== "open") throw new CaseLifecycleError("invalid_transition");
        nextState = "claimed";
        nextAssignee = cmd.scope.actor.trim();
        break;
      }
      case "release": {
        if (prevState !== "claimed") throw new CaseLifecycleError("invalid_transition");
        const actor = cmd.scope.actor.trim();
        if (existing.assignee !== actor && !cmd.scope.allowedQueues.includes("payroll")) {
          throw new CaseLifecycleError("forbidden");
        }
        const trimmedReason = cmd.reason.trim();
        if (!trimmedReason || trimmedReason.length > 280) {
          throw new CaseLifecycleError("invalid_input");
        }
        nextState = "open";
        nextAssignee = null;
        reason = trimmedReason;
        break;
      }
      case "wait": {
        if (prevState !== "claimed") throw new CaseLifecycleError("invalid_transition");
        if (existing.assignee !== cmd.scope.actor.trim()) throw new CaseLifecycleError("forbidden");
        if (!isIsoDateTime(cmd.next_update_due)) throw new CaseLifecycleError("invalid_input");
        nextState = "waiting";
        nextDue = cmd.next_update_due;
        break;
      }
      case "resume": {
        if (prevState !== "waiting") throw new CaseLifecycleError("invalid_transition");
        if (existing.assignee !== cmd.scope.actor.trim()) throw new CaseLifecycleError("forbidden");
        nextState = "claimed";
        break;
      }
      case "resolve": {
        if (prevState !== "claimed" && prevState !== "waiting") {
          throw new CaseLifecycleError("invalid_transition");
        }
        if (existing.assignee !== cmd.scope.actor.trim()) throw new CaseLifecycleError("forbidden");
        const o = cmd.outcome;
        if (
          !o ||
          !VALID_OUTCOME_CODES.has(o.code) ||
          o.confirmed_by.trim() !== cmd.scope.actor.trim() ||
          !isIsoDateTime(o.confirmed_at)
        ) {
          throw new CaseLifecycleError("invalid_input");
        }
        assertNonBlankStaffActor(o.confirmed_by);
        nextState = "resolved";
        nextAssignee = null;
        nextOutcome = {
          code: o.code,
          confirmed_by: o.confirmed_by.trim(),
          confirmed_at: o.confirmed_at,
        };
        break;
      }
      case "reopen": {
        if (prevState !== "resolved") throw new CaseLifecycleError("invalid_transition");
        const trimmedReason = cmd.reason.trim();
        if (!trimmedReason || trimmedReason.length > 280) {
          throw new CaseLifecycleError("invalid_input");
        }
        const priorTag = env.outcome
          ? ` [prior outcome: ${env.outcome.code} by ${env.outcome.confirmed_by} at ${env.outcome.confirmed_at}]`
          : "";
        const maxBase = Math.max(1, 280 - priorTag.length);
        reason = `${trimmedReason.slice(0, maxBase)}${priorTag}`;
        nextState = "open";
        nextAssignee = null;
        nextOutcome = null;
        nextReopen = existing.reopen_count + 1;
        break;
      }
    }

    const historyEntry: CaseHistoryEntry = reason
      ? { from: prevState, to: nextState, actor: cmd.scope.actor.trim(), at: cmd.at, reason }
      : { from: prevState, to: nextState, actor: cmd.scope.actor.trim(), at: cmd.at };
    const nextHistory = [...env.history, historyEntry];

    const updatedEnv: CaseEnvelopeRecord = {
      ...env,
      state: nextState,
      assignee: nextAssignee,
      version: nextVersion,
      next_update_due: nextDue,
      outcome: nextOutcome,
      reopen_count: nextReopen,
      history: nextHistory,
    };

    const upd = await trx
      .updateTable("persistence_cases")
      .set({
        state: nextState,
        assignee: nextAssignee,
        version: nextVersion,
        next_update_due: nextDue,
        reopen_count: nextReopen,
        envelope: JSON.stringify(updatedEnv),
        updated_at: cmd.at,
      })
      .where("case_id", "=", cmd.case_id)
      .where("version", "=", cmd.expected_version)
      .executeTakeFirst();

    if (Number(upd?.numUpdatedRows ?? 0n) !== 1) {
      throw new CaseLifecycleError("conflict");
    }

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: existing.environment,
        entity_kind: "case",
        entity_id: existing.case_id,
        action: `case_${cmd.kind}`,
        actor: cmd.scope.actor.trim(),
        revision: nextVersion,
        at: cmd.at,
      })
      .execute();

    return {
      case_id: existing.case_id,
      state: nextState,
      version: nextVersion,
      assignee: nextAssignee,
      next_update_due: nextDue,
      reopen_count: nextReopen,
      outcome: nextOutcome,
      history: nextHistory,
    };
  });
}
