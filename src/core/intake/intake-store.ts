// Spec Kit 001-worker-intake-conversation — PostgreSQL Intake Session Store (T-2).
// - Runs redactIntakeAnswer (sanitizeTranscriptForStorage) BEFORE every DB answer insert.
// - Safe no-op if migration 0010 tables are not present yet (preserves 0001-0006 tests).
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

async function hasClarifyIntakeColumns(db: DbOrTx): Promise<boolean> {
  const res = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'case_intake_sessions'
      AND column_name IN ('mode', 'resolved_faq_card_id')
  `.execute(db);
  return Number(res.rows[0]?.cnt ?? "0") === 2;
}

export interface ActiveIntakeLookupResult {
  session: ActiveIntakeSessionSnapshot;
  caseSupId: string;
  caseQueue: string;
  caseSeverity: string;
  caseState: string;
  lastPromptStillPending: boolean;
  priorAnswers: string[];
}

export async function getActiveIntakeSessionForConversation(
  db: DbOrTx,
  conversationId: string,
): Promise<ActiveIntakeLookupResult | null> {
  if (!(await hasCaseIntakeTables(db))) return null;
  const hasClarifyCols = await hasClarifyIntakeColumns(db);

  const rowRes = hasClarifyCols
    ? await sql<{
        session_id: string;
        case_id: string;
        conversation_id: string;
        topic: IntakeTopic;
        card_id: string;
        mode: IntakeSessionMode;
        resolved_faq_card_id: string | null;
        status: IntakeSessionStatus;
        current_step: number;
        max_steps: number;
        last_prompt_event_id: string | null;
        expires_at: Date | string;
        updated_at: Date | string;
        sup_id: string;
        queue: string;
        severity: string;
        case_state: string;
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
        JOIN persistence_cases c ON c.case_id = s.case_id
        LEFT JOIN persistence_effects e
          ON e.event_id = s.last_prompt_event_id
         AND e.kind = 'reply'
        WHERE s.conversation_id = ${conversationId}
          AND s.status = 'active'
        LIMIT 1
      `.execute(db)
    : await sql<{
        session_id: string;
        case_id: string;
        conversation_id: string;
        topic: IntakeTopic;
        card_id: string;
        mode?: IntakeSessionMode;
        resolved_faq_card_id?: string | null;
        status: IntakeSessionStatus;
        current_step: number;
        max_steps: number;
        last_prompt_event_id: string | null;
        expires_at: Date | string;
        updated_at: Date | string;
        sup_id: string;
        queue: string;
        severity: string;
        case_state: string;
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
        JOIN persistence_cases c ON c.case_id = s.case_id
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
      case_id: row.case_id,
      conversation_id: row.conversation_id,
      topic: row.topic,
      card_id: row.card_id,
      mode: row.mode === "clarify_for_faq" ? "clarify_for_faq" : "post_case_triage",
      resolved_faq_card_id: row.resolved_faq_card_id ?? null,
      status: row.status,
      current_step: Number(row.current_step),
      max_steps: Number(row.max_steps),
      last_prompt_at:
        row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
      expires_at:
        row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
    },
    caseSupId: row.sup_id,
    caseQueue: row.queue,
    caseSeverity: row.severity,
    caseState: row.case_state,
    lastPromptStillPending: row.prompt_state === "pending" || row.prompt_state === "sending",
    priorAnswers: priorRows.map((r) => r.answer_redacted),
  };
}

export async function startIntakeSessionInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    caseId: string;
    conversationId: string;
    environment: Environment;
    topic: IntakeTopic;
    cardId: string;
    mode?: IntakeSessionMode;
    maxSteps: number;
    lastPromptEventId: string;
    expiresAt: string;
    at: string;
  },
): Promise<string | null> {
  if (!(await hasCaseIntakeTables(trx))) return null;
  const hasClarifyCols = await hasClarifyIntakeColumns(trx);
  const mode: IntakeSessionMode = input.mode === "clarify_for_faq" ? "clarify_for_faq" : "post_case_triage";
  const sessionId = randomUUID();
  const inserted = hasClarifyCols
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
          ${input.caseId},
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

  const hasClarifyCols = await hasClarifyIntakeColumns(trx);
  if (hasClarifyCols) {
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
 * Silent inactivity timeout sweep (ID-3: 15 minutes, zero timeout nag message).
 * Invoked by the existing 30s dispatch timer tick.
 */
export async function expireTimedOutIntakeSessions(
  db: Kysely<PersistenceDatabase>,
  now: Date = new Date(),
): Promise<number> {
  if (!(await hasCaseIntakeTables(db))) return 0;
  const nowIso = now.toISOString();
  const res = await sql<{ session_id: string }>`
    UPDATE case_intake_sessions
    SET status = 'timed_out',
        updated_at = ${nowIso}::timestamptz
    WHERE status = 'active'
      AND expires_at <= ${nowIso}::timestamptz
    RETURNING session_id
  `.execute(db);
  return res.rows.length;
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

  const rawAnswers = await db
    .selectFrom("case_intake_answers")
    .selectAll()
    .where("session_id", "=", session.session_id)
    .orderBy("step", "asc")
    .orderBy("created_at", "asc")
    .execute();

  // Merge multiple answers on the same step (double-texting) cleanly in chronological order.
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
    status: session.status,
    answered_count: answeredCount,
    max_steps: maxSteps,
    missing_count: missingCount,
    answers,
    updated_at:
      session.updated_at instanceof Date ? session.updated_at.toISOString() : String(session.updated_at),
  };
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
