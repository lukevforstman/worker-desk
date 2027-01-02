// Spec Kit 001 + Spec 003 Ponytail (OD-1..OD-3) — PostgreSQL Intake Session Store.
// - Supports pre-case clarifying sessions (mode='clarify_for_faq', case_id NULL while active,
//   initial_text_redacted preserved for Turn 2) AND Spec 001 post_case_triage (case_id NOT NULL).
// - Runs redactIntakeAnswer (sanitizeTranscriptForStorage) BEFORE every DB answer insert.
// - Safe no-op if migration 0010/0013 tables/columns are not present yet (preserves 0001-0010 tests).
// - Zero raw worker PII in admin stats or logs.
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { Environment, PersistenceDatabase } from "../persistence/database.ts";
import {
  getIntakeCardById,
  getIntakeQuestionLabels,
  type IntakeTopic,
} from "./intake-cards.ts";
import {
  redactIntakeAnswer,
  type ActiveIntakeSessionSnapshot,
  type IntakeSessionMode,
  type IntakeSessionStatus,
} from "./intake-machine.ts";

type DbOrTx = Kysely<PersistenceDatabase> | Transaction<PersistenceDatabase>;

export async function hasCaseIntakeTables(db: DbOrTx): Promise<boolean> {
  const res = await sql<{ exists: boolean }>`
    SELECT
      to_regclass('public.case_intake_sessions') IS NOT NULL
      AND to_regclass('public.case_intake_answers') IS NOT NULL AS exists
  `.execute(db);
  return res.rows[0]?.exists === true;
}

async function hasPrecaseIntakeColumns(db: DbOrTx): Promise<boolean> {
  const res = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'case_intake_sessions'
      AND column_name IN ('mode', 'resolved_faq_card_id', 'initial_text_redacted')
  `.execute(db);
  return Number(res.rows[0]?.cnt ?? "0") === 3;
}

export interface ActiveIntakeLookupResult {
  session: ActiveIntakeSessionSnapshot;
  caseSupId: string | null;
  caseQueue: string | null;
  caseSeverity: string | null;
  caseState: string | null;
  lastPromptStillPending: boolean;
  priorAnswers: string[];
}

export async function getActiveIntakeSessionForConversation(
  db: DbOrTx,
  conversationId: string,
): Promise<ActiveIntakeLookupResult | null> {
  if (!(await hasCaseIntakeTables(db))) return null;
  const hasPrecase = await hasPrecaseIntakeColumns(db);

  const rowRes = hasPrecase
    ? await sql<{
        session_id: string;
        case_id: string | null;
        conversation_id: string;
        topic: IntakeTopic;
        card_id: string;
        mode: IntakeSessionMode;
        resolved_faq_card_id: string | null;
        initial_text_redacted: string;
        status: IntakeSessionStatus;
        current_step: number;
        max_steps: number;
        last_prompt_event_id: string | null;
        expires_at: Date | string;
        updated_at: Date | string;
        sup_id: string | null;
        queue: string | null;
        severity: string | null;
        case_state: string | null;
        prompt_state: string | null;
      }>`
        SELECT
          s.session_id,
          s.case_id,
          s.conversation_id,
          s.topic,
          s.card_id,
          s.mode,
          s.resolved_faq_card_id,
          s.initial_text_redacted,
          s.status,
          s.current_step,
          s.max_steps,
          s.last_prompt_event_id,
          s.expires_at,
          s.updated_at,
          c.sup_id,
          c.queue,
          c.severity,
          c.state AS case_state,
          (e.envelope->>'state') AS prompt_state
        FROM case_intake_sessions s
        LEFT JOIN persistence_cases c ON c.case_id = s.case_id
        LEFT JOIN persistence_effects e
          ON e.event_id = s.last_prompt_event_id
         AND e.kind = 'reply'
        WHERE s.conversation_id = ${conversationId}
          AND s.status = 'active'
        LIMIT 1
      `.execute(db)
    : await sql<{
        session_id: string;
        case_id: string | null;
        conversation_id: string;
        topic: IntakeTopic;
        card_id: string;
        mode?: IntakeSessionMode;
        resolved_faq_card_id?: string | null;
        initial_text_redacted?: string;
        status: IntakeSessionStatus;
        current_step: number;
        max_steps: number;
        last_prompt_event_id: string | null;
        expires_at: Date | string;
        updated_at: Date | string;
        sup_id: string | null;
        queue: string | null;
        severity: string | null;
        case_state: string | null;
        prompt_state: string | null;
      }>`
        SELECT
          s.session_id,
          s.case_id,
          s.conversation_id,
          s.topic,
          s.card_id,
          s.status,
          s.current_step,
          s.max_steps,
          s.last_prompt_event_id,
          s.expires_at,
          s.updated_at,
          c.sup_id,
          c.queue,
          c.severity,
          c.state AS case_state,
          (e.envelope->>'state') AS prompt_state
        FROM case_intake_sessions s
        LEFT JOIN persistence_cases c ON c.case_id = s.case_id
        LEFT JOIN persistence_effects e
          ON e.event_id = s.last_prompt_event_id
         AND e.kind = 'reply'
        WHERE s.conversation_id = ${conversationId}
          AND s.status = 'active'
        LIMIT 1
      `.execute(db);

  const row = rowRes.rows[0];
  if (!row) return null;

  const priorRows = await db
    .selectFrom("case_intake_answers")
    .select(["answer_redacted"])
    .where("session_id", "=", row.session_id)
    .orderBy("step", "asc")
    .orderBy("created_at", "asc")
    .execute();

  return {
    session: {
      session_id: row.session_id,
      case_id: row.case_id ?? null,
      conversation_id: row.conversation_id,
      topic: row.topic,
      card_id: row.card_id,
      mode: row.mode === "clarify_for_faq" ? "clarify_for_faq" : "post_case_triage",
      resolved_faq_card_id: row.resolved_faq_card_id ?? null,
      initial_text_redacted: row.initial_text_redacted ?? "",
      status: row.status,
      current_step: Number(row.current_step),
      max_steps: Number(row.max_steps),
      last_prompt_at:
        row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
      expires_at:
        row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
    },
    caseSupId: row.sup_id ?? null,
    caseQueue: row.queue ?? null,
    caseSeverity: row.severity ?? null,
    caseState: row.case_state ?? null,
    lastPromptStillPending: row.prompt_state === "pending" || row.prompt_state === "sending",
    priorAnswers: priorRows.map((r) => r.answer_redacted),
  };
}

export async function startIntakeSessionInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    caseId: string | null;
    conversationId: string;
    environment: Environment;
    topic: IntakeTopic;
    cardId: string;
    mode?: IntakeSessionMode;
    initialTextRedacted?: string;
    maxSteps: number;
    lastPromptEventId: string;
    expiresAt: string;
    at: string;
  },
): Promise<string | null> {
  if (!(await hasCaseIntakeTables(trx))) return null;
  const hasPrecase = await hasPrecaseIntakeColumns(trx);
  const mode: IntakeSessionMode = input.mode === "clarify_for_faq" ? "clarify_for_faq" : "post_case_triage";
  if (mode === "clarify_for_faq" && !hasPrecase) return null;
  if (mode === "post_case_triage" && !input.caseId) return null;

  const initialRedacted =
    typeof input.initialTextRedacted === "string" && input.initialTextRedacted.trim()
      ? redactIntakeAnswer(input.initialTextRedacted).answerRedacted.slice(0, 300)
      : "";
  const sessionId = randomUUID();

  const inserted = hasPrecase
    ? await sql<{ session_id: string }>`
        INSERT INTO case_intake_sessions (
          session_id,
          case_id,
          conversation_id,
          environment,
          topic,
          card_id,
          mode,
          resolved_faq_card_id,
          initial_text_redacted,
          status,
          current_step,
          max_steps,
          last_prompt_event_id,
          expires_at,
          created_at,
          updated_at
        ) VALUES (
          ${sessionId}::uuid,
          ${input.caseId},
          ${input.conversationId},
          ${input.environment},
          ${input.topic},
          ${input.cardId},
          ${mode},
          NULL,
          ${initialRedacted},
          'active',
          1,
          ${input.maxSteps},
          ${input.lastPromptEventId}::uuid,
          ${input.expiresAt}::timestamptz,
          ${input.at}::timestamptz,
          ${input.at}::timestamptz
        )
        ON CONFLICT DO NOTHING
        RETURNING session_id
      `.execute(trx)
    : await sql<{ session_id: string }>`
        INSERT INTO case_intake_sessions (
          session_id,
          case_id,
          conversation_id,
          environment,
          topic,
          card_id,
          status,
          current_step,
          max_steps,
          last_prompt_event_id,
          expires_at,
          created_at,
          updated_at
        ) VALUES (
          ${sessionId}::uuid,
          ${input.caseId!},
          ${input.conversationId},
          ${input.environment},
          ${input.topic},
          ${input.cardId},
          'active',
          1,
          ${input.maxSteps},
          ${input.lastPromptEventId}::uuid,
          ${input.expiresAt}::timestamptz,
          ${input.at}::timestamptz,
          ${input.at}::timestamptz
        )
        ON CONFLICT DO NOTHING
        RETURNING session_id
      `.execute(trx);

  return inserted.rows[0]?.session_id ?? null;
}

export async function completeIntakeWithResolvedFaqInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionId: string;
    answeredStep: number;
    questionKey: string;
    rawAnswerText: string;
    sourceEventId: string;
    resolvedFaqCardId: string;
    at: string;
  },
): Promise<boolean> {
  if (!(await hasCaseIntakeTables(trx))) return false;
  // Lock session row first to serialize against concurrent timer expiry.
  const locked = await sql<{ session_id: string }>`
    SELECT session_id
    FROM case_intake_sessions
    WHERE session_id = ${input.sessionId}::uuid
      AND status = 'active'
    FOR UPDATE
  `.execute(trx);
  if (!locked.rows[0]) return false;

  const { answerRedacted, redacted } = redactIntakeAnswer(input.rawAnswerText);
  await trx
    .insertInto("case_intake_answers")
    .values({
      answer_id: randomUUID(),
      session_id: input.sessionId,
      step: input.answeredStep,
      question_key: input.questionKey,
      answer_redacted: answerRedacted,
      redacted,
      source_event_id: input.sourceEventId,
      created_at: input.at,
    })
    .onConflict((oc) => oc.column("source_event_id").doNothing())
    .execute();

  const hasPrecase = await hasPrecaseIntakeColumns(trx);
  if (hasPrecase) {
    const upd = await sql`
      UPDATE case_intake_sessions
      SET status = 'completed',
          resolved_faq_card_id = ${input.resolvedFaqCardId},
          last_prompt_event_id = ${input.sourceEventId}::uuid,
          updated_at = ${input.at}::timestamptz
      WHERE session_id = ${input.sessionId}::uuid
        AND status = 'active'
    `.execute(trx);
    return Number(upd.numAffectedRows ?? 0n) === 1;
  }
  const upd = await trx
    .updateTable("case_intake_sessions")
    .set({
      status: "completed",
      last_prompt_event_id: input.sourceEventId,
      updated_at: input.at,
    })
    .where("session_id", "=", input.sessionId)
    .where("status", "=", "active")
    .executeTakeFirst();
  return Number(upd?.numUpdatedRows ?? 0n) === 1;
}

/**
 * Atomically locks an active intake session, optionally links case_id (for pre-case clarifying sessions
 * when escalating to a single scoped case), optionally records a redacted answer on that scoped case,
 * and transitions status to terminal. Safe if already closed by a concurrent timer sweep.
 */
export async function finalizeSessionToCaseInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionId: string;
    status: Exclude<IntakeSessionStatus, "active">;
    caseIdToLink: string | null;
    recordAnswer?: {
      step: number;
      questionKey: string;
      rawAnswerText: string;
      sourceEventId: string;
    };
    at: string;
  },
): Promise<boolean> {
  if (!(await hasCaseIntakeTables(trx))) return false;
  const lockedRes = await sql<{ session_id: string; case_id: string | null }>`
    SELECT session_id, case_id
    FROM case_intake_sessions
    WHERE session_id = ${input.sessionId}::uuid
      AND status = 'active'
    FOR UPDATE
  `.execute(trx);
  const locked = lockedRes.rows[0];
  if (!locked) return false;

  if (input.recordAnswer) {
    const { answerRedacted, redacted } = redactIntakeAnswer(input.recordAnswer.rawAnswerText);
    await trx
      .insertInto("case_intake_answers")
      .values({
        answer_id: randomUUID(),
        session_id: input.sessionId,
        step: input.recordAnswer.step,
        question_key: input.recordAnswer.questionKey,
        answer_redacted: answerRedacted,
        redacted,
        source_event_id: input.recordAnswer.sourceEventId,
        created_at: input.at,
      })
      .onConflict((oc) => oc.column("source_event_id").doNothing())
      .execute();
  }

  let nextCaseId = locked.case_id;
  if (nextCaseId === null && input.caseIdToLink) {
    const owner = await sql<{ session_id: string }>`
      SELECT session_id
      FROM case_intake_sessions
      WHERE case_id = ${input.caseIdToLink}
      LIMIT 1
    `.execute(trx);
    if (!owner.rows[0]) {
      nextCaseId = input.caseIdToLink;
    }
  }

  const upd = await sql`
    UPDATE case_intake_sessions
    SET status = ${input.status},
        case_id = ${nextCaseId},
        updated_at = ${input.at}::timestamptz
    WHERE session_id = ${input.sessionId}::uuid
      AND status = 'active'
  `.execute(trx);
  return Number(upd.numAffectedRows ?? 0n) === 1;
}

export async function recordIntakeAnswerAndAdvanceInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionId: string;
    answeredStep: number;
    questionKey: string;
    rawAnswerText: string;
    sourceEventId: string;
    nextStatus: "active" | "completed";
    nextStep?: number;
    nextExpiresAt?: string;
    lastPromptEventId?: string | null;
    at: string;
  },
): Promise<boolean> {
  if (!(await hasCaseIntakeTables(trx))) return false;

  // Defense-in-depth: ALWAYS redact inside the store right before DB write.
  const { answerRedacted, redacted } = redactIntakeAnswer(input.rawAnswerText);
  const answerId = randomUUID();

  await trx
    .insertInto("case_intake_answers")
    .values({
      answer_id: answerId,
      session_id: input.sessionId,
      step: input.answeredStep,
      question_key: input.questionKey,
      answer_redacted: answerRedacted,
      redacted,
      source_event_id: input.sourceEventId,
      created_at: input.at,
    })
    .onConflict((oc) => oc.column("source_event_id").doNothing())
    .execute();

  if (input.nextStatus === "active") {
    const upd = await trx
      .updateTable("case_intake_sessions")
      .set({
        current_step: input.nextStep ?? input.answeredStep + 1,
        last_prompt_event_id: input.lastPromptEventId ?? input.sourceEventId,
        expires_at: input.nextExpiresAt ?? input.at,
        updated_at: input.at,
      })
      .where("session_id", "=", input.sessionId)
      .where("status", "=", "active")
      .executeTakeFirst();
    return Number(upd?.numUpdatedRows ?? 0n) === 1;
  }

  const upd = await trx
    .updateTable("case_intake_sessions")
    .set({
      status: "completed",
      last_prompt_event_id: input.lastPromptEventId ?? input.sourceEventId,
      updated_at: input.at,
    })
    .where("session_id", "=", input.sessionId)
    .where("status", "=", "active")
    .executeTakeFirst();
  return Number(upd?.numUpdatedRows ?? 0n) === 1;
}

export async function mergeDoubleTextAnswerInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionId: string;
    step: number;
    questionKey: string;
    rawAnswerText: string;
    sourceEventId: string;
    at: string;
  },
): Promise<void> {
  if (!(await hasCaseIntakeTables(trx))) return;
  const { answerRedacted, redacted } = redactIntakeAnswer(input.rawAnswerText);
  await trx
    .insertInto("case_intake_answers")
    .values({
      answer_id: randomUUID(),
      session_id: input.sessionId,
      step: input.step,
      question_key: input.questionKey,
      answer_redacted: answerRedacted,
      redacted,
      source_event_id: input.sourceEventId,
      created_at: input.at,
    })
    .onConflict((oc) => oc.column("source_event_id").doNothing())
    .execute();
}

export async function appendClarifyDoubleTextInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionId: string;
    step: number;
    questionKey: string;
    rawAnswerText: string;
    sourceEventId: string;
    at: string;
  },
): Promise<string | null> {
  if (!(await hasCaseIntakeTables(trx))) return null;
  const locked = await sql<{ session_id: string; last_prompt_event_id: string | null }>`
    SELECT session_id, last_prompt_event_id
    FROM case_intake_sessions
    WHERE session_id = ${input.sessionId}::uuid
      AND status = 'active'
    FOR UPDATE
  `.execute(trx);
  const row = locked.rows[0];
  if (!row) return null;

  await mergeDoubleTextAnswerInTx(trx, input);

  if (row.last_prompt_event_id) {
    const rep = await trx
      .selectFrom("persistence_effects")
      .select(["effect_id"])
      .where("event_id", "=", row.last_prompt_event_id)
      .where("kind", "=", "reply")
      .executeTakeFirst();
    return rep?.effect_id ?? null;
  }
  return null;
}

export async function stopIntakeSessionByIdInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionId: string;
    status: Exclude<IntakeSessionStatus, "active" | "completed">;
    at: string;
  },
): Promise<boolean> {
  if (!(await hasCaseIntakeTables(trx))) return false;
  const res = await trx
    .updateTable("case_intake_sessions")
    .set({ status: input.status, updated_at: input.at })
    .where("session_id", "=", input.sessionId)
    .where("status", "=", "active")
    .executeTakeFirst();
  return Number(res?.numUpdatedRows ?? 0n) === 1;
}

export async function stopActiveIntakeForConversationInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    conversationId: string;
    status: Exclude<IntakeSessionStatus, "active" | "completed">;
    at: string;
  },
): Promise<number> {
  if (!(await hasCaseIntakeTables(trx))) return 0;
  const res = await trx
    .updateTable("case_intake_sessions")
    .set({ status: input.status, updated_at: input.at })
    .where("conversation_id", "=", input.conversationId)
    .where("status", "=", "active")
    .executeTakeFirst();
  return Number(res?.numUpdatedRows ?? 0n);
}

/**
 * Atomically expires one active pre-case clarifying session (case_id IS NULL) inside an
 * already-open transaction where the caller holds `persistence_conversations FOR UPDATE`.
 * Strict global lock order:
 *   persistence_conversations (held by caller) -> persistence_cases (FOR UPDATE)
 *   -> case_intake_sessions (FOR UPDATE) -> persistence_effects.
 * Opens (or converges onto existing open) ONE SUP-11 intake case linked to Turn 1's event
 * with 0 replies so no worker message is ever dropped, links case_id, and marks timed_out.
 */
export async function expirePrecaseSessionToSup11InTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionId: string;
    conversationId: string;
    nowIso: string;
    requireExpired?: boolean;
    excludeLinkCaseId?: string | null;
  },
): Promise<boolean> {
  if (!(await hasCaseIntakeTables(trx))) return false;
  const requireExpired = input.requireExpired !== false;

  // 1. Lock any existing open SUP-11 case FIRST (global lock order: conversations -> cases -> sessions).
  const openSup11 = await trx
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", input.conversationId)
    .where("sup_id", "=", "SUP-11")
    .where("state", "<>", "resolved")
    .forUpdate()
    .executeTakeFirst();

  // 2. Lock the active pre-case clarifying session SECOND.
  const sessRes = requireExpired
    ? await sql<{
        session_id: string;
        case_id: string | null;
        last_prompt_event_id: string | null;
      }>`
        SELECT session_id, case_id, last_prompt_event_id
        FROM case_intake_sessions
        WHERE session_id = ${input.sessionId}::uuid
          AND conversation_id = ${input.conversationId}
          AND status = 'active'
          AND case_id IS NULL
          AND expires_at <= ${input.nowIso}::timestamptz
        FOR UPDATE
      `.execute(trx)
    : await sql<{
        session_id: string;
        case_id: string | null;
        last_prompt_event_id: string | null;
      }>`
        SELECT session_id, case_id, last_prompt_event_id
        FROM case_intake_sessions
        WHERE session_id = ${input.sessionId}::uuid
          AND conversation_id = ${input.conversationId}
          AND status = 'active'
          AND case_id IS NULL
        FOR UPDATE
      `.execute(trx);
  const sess = sessRes.rows[0];
  if (!sess) return false;

  // Locate Turn 1 event & decision (fallback to latest conversation event if last_prompt_event_id is null).
  const evRow = sess.last_prompt_event_id
    ? await trx
        .selectFrom("persistence_events")
        .select(["event_id", "environment", "inbox_id", "worker_ref", "conversation_id"])
        .where("event_id", "=", sess.last_prompt_event_id)
        .executeTakeFirst()
    : await trx
        .selectFrom("persistence_events")
        .select(["event_id", "environment", "inbox_id", "worker_ref", "conversation_id"])
        .where("conversation_id", "=", input.conversationId)
        .orderBy("event_id", "desc")
        .executeTakeFirst();

  const decRow = evRow
    ? await trx
        .selectFrom("persistence_decisions")
        .select(["action_id"])
        .where("event_id", "=", evRow.event_id)
        .executeTakeFirst()
    : undefined;

  if (!evRow || !decRow) {
    await trx
      .updateTable("case_intake_sessions")
      .set({ status: "timed_out", updated_at: input.nowIso })
      .where("session_id", "=", sess.session_id)
      .execute();
    return true;
  }

  let targetCaseId: string;
  if (openSup11) {
    targetCaseId = openSup11.case_id;
    const envObj = openSup11.envelope as Record<string, unknown>;
    const prevSources = Array.isArray(envObj.source_event_ids) ? (envObj.source_event_ids as string[]) : [];
    const nextSources = prevSources.includes(evRow.event_id) ? prevSources : [...prevSources, evRow.event_id];
    await trx
      .updateTable("persistence_cases")
      .set({
        envelope: JSON.stringify({ ...envObj, source_event_ids: nextSources }),
        updated_at: input.nowIso,
      })
      .where("case_id", "=", targetCaseId)
      .execute();
  } else {
    targetCaseId = randomUUID();
    const caseRecord = {
      case_id: targetCaseId,
      conversation_id: input.conversationId,
      source_event_ids: [evRow.event_id],
      sup_id: "SUP-11",
      queue: "intake" as const,
      visibility: "queue" as const,
      severity: "routine" as const,
      state: "open" as const,
      assignee: null,
      version: 0,
      next_update_due: null,
      outcome: null,
      reopen_count: 0,
      history: [
        {
          from: "none",
          to: "open",
          actor: "system",
          at: input.nowIso,
          reason: "Clarifying intake timed out silently after 15m",
        },
      ],
      created_at: input.nowIso,
    };
    await trx
      .insertInto("persistence_cases")
      .values({
        case_id: targetCaseId,
        conversation_id: input.conversationId,
        environment: evRow.environment,
        inbox_id: evRow.inbox_id,
        worker_ref: evRow.worker_ref,
        sup_id: "SUP-11",
        queue: "intake",
        visibility: "queue",
        severity: "routine",
        state: "open",
        assignee: null,
        version: 0,
        next_update_due: null,
        reopen_count: 0,
        envelope: JSON.stringify(caseRecord),
        created_at: input.nowIso,
        updated_at: input.nowIso,
      })
      .execute();

    await trx
      .insertInto("persistence_effects")
      .values({
        event_id: evRow.event_id,
        action_id: decRow.action_id,
        kind: "case",
        effect_id: targetCaseId,
        idempotency_key: null,
        envelope: JSON.stringify(caseRecord),
      })
      .onConflict((oc) => oc.columns(["event_id", "kind"]).doNothing())
      .execute();
  }

  await trx
    .insertInto("persistence_case_events")
    .values({
      event_id: evRow.event_id,
      case_id: targetCaseId,
      conversation_id: input.conversationId,
      environment: evRow.environment,
      inbox_id: evRow.inbox_id,
      worker_ref: evRow.worker_ref,
      action_id: decRow.action_id,
      created_at: input.nowIso,
    })
    .onConflict((oc) => oc.column("event_id").doNothing())
    .execute();

  const excluded = Boolean(input.excludeLinkCaseId && input.excludeLinkCaseId === targetCaseId);
  const existingOwner = excluded
    ? { rows: [] }
    : await sql<{ session_id: string }>`
        SELECT session_id FROM case_intake_sessions WHERE case_id = ${targetCaseId} LIMIT 1
      `.execute(trx);
  const linkCaseId = excluded || existingOwner.rows[0] ? null : targetCaseId;

  await sql`
    UPDATE case_intake_sessions
    SET status = 'timed_out',
        case_id = ${linkCaseId},
        updated_at = ${input.nowIso}::timestamptz
    WHERE session_id = ${sess.session_id}::uuid
      AND status = 'active'
  `.execute(trx);
  return true;
}

/**
 * Silent inactivity timeout sweep (ID-3: 15 minutes, zero timeout nag message).
 * - Case-backed sessions (case_id IS NOT NULL): mark status='timed_out' silently.
 * - Pre-case clarify_for_faq sessions (case_id IS NULL, OD-1): lock conversation -> case -> session
 *   in global lock order, open (or converge onto) ONE SUP-11 intake case linked to Turn 1's event
 *   so no worker message is ever dropped, link case_id, and mark status='timed_out' with 0 replies.
 */
export async function expireTimedOutIntakeSessions(
  db: Kysely<PersistenceDatabase>,
  now: Date = new Date(),
): Promise<number> {
  if (!(await hasCaseIntakeTables(db))) return 0;
  const nowIso = now.toISOString();

  // 1. Fast path for case-backed sessions.
  const caseBacked = await sql<{ session_id: string }>`
    UPDATE case_intake_sessions
    SET status = 'timed_out',
        updated_at = ${nowIso}::timestamptz
    WHERE status = 'active'
      AND case_id IS NOT NULL
      AND expires_at <= ${nowIso}::timestamptz
    RETURNING session_id
  `.execute(db);
  let expiredCount = caseBacked.rows.length;

  // 2. Pre-case clarifying sessions (case_id IS NULL): atomically open/converge ONE SUP-11 case per session.
  const precaseCandidates = await sql<{
    session_id: string;
    conversation_id: string;
  }>`
    SELECT session_id, conversation_id
    FROM case_intake_sessions
    WHERE status = 'active'
      AND case_id IS NULL
      AND expires_at <= ${nowIso}::timestamptz
    ORDER BY expires_at ASC
  `.execute(db);

  for (const cand of precaseCandidates.rows) {
    const didExpire = await db.transaction().execute(async (trx) => {
      // Global lock order: persistence_conversations -> persistence_cases -> case_intake_sessions -> effects.
      const conv = await trx
        .selectFrom("persistence_conversations")
        .select(["conversation_id"])
        .where("conversation_id", "=", cand.conversation_id)
        .forUpdate()
        .executeTakeFirst();
      if (!conv) return false;

      return expirePrecaseSessionToSup11InTx(trx, {
        sessionId: cand.session_id,
        conversationId: conv.conversation_id,
        nowIso,
        requireExpired: true,
      });
    });
    if (didExpire) expiredCount += 1;
  }

  return expiredCount;
}

export interface DeskIntakeSummaryAnswer {
  step: number;
  question_key: string;
  label_en: string;
  label_nl: string;
  answer: string;
  redacted: boolean;
  answered_at: string;
}

export interface DeskCaseIntakeSummary {
  topic: IntakeTopic;
  mode: IntakeSessionMode;
  resolved_faq_card_id: string | null;
  status: IntakeSessionStatus;
  answered_count: number;
  max_steps: number;
  missing_count: number;
  answers: DeskIntakeSummaryAnswer[];
  updated_at: string;
}

export interface DeskBoardIntakeBadge {
  status: IntakeSessionStatus;
  answered_count: number;
  max_steps: number;
}

async function buildIntakeSummaryFromSessionRow(
  db: DbOrTx,
  session: {
    session_id: string;
    topic: IntakeTopic;
    card_id: string;
    mode?: IntakeSessionMode;
    resolved_faq_card_id?: string | null;
    status: IntakeSessionStatus;
    max_steps: number;
    updated_at: Date | string;
  },
): Promise<DeskCaseIntakeSummary> {
  const rawAnswers = await db
    .selectFrom("case_intake_answers")
    .selectAll()
    .where("session_id", "=", session.session_id)
    .orderBy("step", "asc")
    .orderBy("created_at", "asc")
    .execute();

  const mergedByStep = new Map<number, DeskIntakeSummaryAnswer>();
  for (const row of rawAnswers) {
    const labels = getIntakeQuestionLabels(session.card_id, row.question_key);
    const createdIso = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
    const existing = mergedByStep.get(row.step);
    if (existing) {
      existing.answer = `${existing.answer} · ${row.answer_redacted}`;
      existing.redacted = existing.redacted || row.redacted;
      existing.answered_at = createdIso;
    } else {
      mergedByStep.set(row.step, {
        step: row.step,
        question_key: row.question_key,
        label_en: labels.labelEn,
        label_nl: labels.labelNl,
        answer: row.answer_redacted,
        redacted: row.redacted,
        answered_at: createdIso,
      });
    }
  }

  const card = getIntakeCardById(session.card_id);
  const maxSteps = Math.min(session.max_steps, card?.questions.length ?? session.max_steps);
  const answers = [...mergedByStep.values()].sort((a, b) => a.step - b.step);
  const answeredCount = answers.length;
  const missingCount = Math.max(0, maxSteps - answeredCount);

  return {
    topic: session.topic,
    mode: session.mode === "clarify_for_faq" ? "clarify_for_faq" : "post_case_triage",
    resolved_faq_card_id: session.resolved_faq_card_id ?? null,
    status: session.status,
    answered_count: answeredCount,
    max_steps: maxSteps,
    missing_count: missingCount,
    answers,
    updated_at:
      session.updated_at instanceof Date ? session.updated_at.toISOString() : String(session.updated_at),
  };
}

export async function getCaseIntakeSummary(
  db: Kysely<PersistenceDatabase>,
  caseId: string,
): Promise<DeskCaseIntakeSummary | null> {
  if (!(await hasCaseIntakeTables(db))) return null;

  const session = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("case_id", "=", caseId)
    .executeTakeFirst();
  if (!session) return null;

  return buildIntakeSummaryFromSessionRow(db, session);
}

/**
 * Returns the latest authorized intake summary for a conversation (for Staff Desk / Admin
 * conversation mirrors), enforcing I7 RBAC by excluding sessions linked to unauthorized cases.
 */
export async function getConversationIntakeSummary(
  db: Kysely<PersistenceDatabase>,
  conversationId: string,
  unauthorizedCaseIds: ReadonlySet<string>,
): Promise<DeskCaseIntakeSummary | null> {
  if (!(await hasCaseIntakeTables(db))) return null;

  const sessions = await db
    .selectFrom("case_intake_sessions")
    .selectAll()
    .where("conversation_id", "=", conversationId)
    .orderBy("updated_at", "desc")
    .execute();

  const visible = sessions.find((s) => !s.case_id || !unauthorizedCaseIds.has(s.case_id));
  if (!visible) return null;

  return buildIntakeSummaryFromSessionRow(db, visible);
}

export async function getBulkCaseIntakeBadges(
  db: Kysely<PersistenceDatabase>,
  caseIds: readonly string[],
): Promise<Map<string, DeskBoardIntakeBadge>> {
  const result = new Map<string, DeskBoardIntakeBadge>();
  if (caseIds.length === 0 || !(await hasCaseIntakeTables(db))) return result;

  const rows = await sql<{
    case_id: string;
    status: IntakeSessionStatus;
    max_steps: number;
    answered_count: string;
  }>`
    SELECT
      s.case_id::text AS case_id,
      s.status,
      s.max_steps,
      COUNT(DISTINCT a.step)::text AS answered_count
    FROM case_intake_sessions s
    LEFT JOIN case_intake_answers a ON a.session_id = s.session_id
    WHERE s.case_id = ANY(${caseIds as string[]}::text[])
    GROUP BY s.case_id, s.status, s.max_steps
  `.execute(db);

  for (const r of rows.rows) {
    result.set(r.case_id, {
      status: r.status,
      answered_count: Number(r.answered_count),
      max_steps: Number(r.max_steps),
    });
  }
  return result;
}

export interface AdminIntakeHealthStats {
  enabled: boolean;
  table_present: boolean;
  active_sessions: number;
  completed_total: number;
  timed_out_total: number;
  stopped_by_takeover_total: number;
  stopped_by_worker_total: number;
  preempted_total: number;
}

export async function getAdminIntakeHealthStats(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  enabled: boolean,
): Promise<AdminIntakeHealthStats> {
  const base: AdminIntakeHealthStats = {
    enabled,
    table_present: false,
    active_sessions: 0,
    completed_total: 0,
    timed_out_total: 0,
    stopped_by_takeover_total: 0,
    stopped_by_worker_total: 0,
    preempted_total: 0,
  };
  try {
    if (!(await hasCaseIntakeTables(db))) return base;
    const res = await sql<{ status: IntakeSessionStatus; cnt: string }>`
      SELECT status, COUNT(*)::text AS cnt
      FROM case_intake_sessions
      WHERE environment = ${environment}
      GROUP BY status
    `.execute(db);
    base.table_present = true;
    for (const row of res.rows) {
      const n = Number(row.cnt);
      if (row.status === "active") base.active_sessions = n;
      else if (row.status === "completed") base.completed_total = n;
      else if (row.status === "timed_out") base.timed_out_total = n;
      else if (row.status === "stopped_by_takeover") base.stopped_by_takeover_total = n;
      else if (row.status === "stopped_by_worker") base.stopped_by_worker_total = n;
      else if (row.status === "preempted_by_policy") base.preempted_total = n;
    }
    return base;
  } catch {
    return base;
  }
}

/**
 * Cancels any active pre-case clarifying intake session (mode='clarify_for_faq' AND case_id IS NULL)
 * when a worker taps Back / Main menu / /menu (wrong-tap recovery, FR-023).
 * Never mutates case-backed post_case_triage sessions.
 */
export async function cancelPrecaseClarifySessionForConversation(
  db: Kysely<PersistenceDatabase>,
  input: { conversationId: string; at: string },
): Promise<boolean> {
  if (!(await hasCaseIntakeTables(db))) return false;
  const res = await sql`
    UPDATE case_intake_sessions
    SET status = 'stopped_by_worker',
        updated_at = ${input.at}::timestamptz
    WHERE conversation_id = ${input.conversationId}
      AND status = 'active'
      AND mode = 'clarify_for_faq'
      AND case_id IS NULL
  `.execute(db);
  return Number(res.numAffectedRows ?? 0n) > 0;
}

/**
 * Stops any active intake session (pre-case clarify_for_faq OR operational post_case_triage)
 * when a worker taps Back / Main menu / /menu, leaving any already-opened case intact.
 */
export async function stopActiveIntakeForNavigation(
  db: Kysely<PersistenceDatabase>,
  input: { conversationId: string; at: string },
): Promise<boolean> {
  if (!(await hasCaseIntakeTables(db))) return false;
  const res = await sql`
    UPDATE case_intake_sessions
    SET status = 'stopped_by_worker',
        updated_at = ${input.at}::timestamptz
    WHERE conversation_id = ${input.conversationId}
      AND status = 'active'
  `.execute(db);
  return Number(res.numAffectedRows ?? 0n) > 0;
}
