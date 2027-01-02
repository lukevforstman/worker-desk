// Durable redacted LLM understanding trace store (Spec 003 Slice 3B).
// Stores ONLY closed enum values, card/question IDs, and millisecond timings in llm_understanding_traces.
// ZERO raw worker text, ZERO prompts, ZERO model free text, ZERO phone numbers, BSUIDs, BSN/IBAN, or secrets.
import { sql, type Kysely, type Transaction } from "kysely";
import type { CaseQueue, Environment, PersistenceDatabase } from "../persistence/database.ts";
import { sanitizeModelName, type ClassifierErrorCode, type ClassifierHealthState } from "./classifier-runtime.ts";
import type { LlmBridgeStatusSnapshot } from "./remote-bridge.ts";
import type {
  ClassifierIntakeQuestionId,
  ClassifierLanguage,
  ClassifierMessageType,
  ClassifierReasonCode,
  ClassifierRiskFlag,
  ClassifierTopic,
  ModelClassification,
} from "./model-provider.ts";

export interface LlmUnderstandingTraceRecord {
  trace_id: string;
  event_id: string;
  conversation_id: string;
  case_id: string | null;
  environment: Environment;
  mode: "shadow" | "on";
  stage: "initial" | "post_intake_recheck";
  provider: string;
  model: string;
  msg_type: ClassifierMessageType | null;
  topic: ClassifierTopic | null;
  card_id: string | null;
  needs_intake: boolean;
  intake_question_id: ClassifierIntakeQuestionId | null;
  language: ClassifierLanguage | null;
  risk_flags: ClassifierRiskFlag[];
  reason_code: ClassifierReasonCode | null;
  confidence: number | null;
  correction_detected: boolean;
  applied: boolean;
  final_outcome: string;
  error_code: ClassifierErrorCode | null;
  latency_ms: number;
  created_at: string;
}

export interface BuildLlmUnderstandingTraceInput {
  traceId: string;
  eventId: string;
  conversationId: string;
  caseId: string | null;
  environment: Environment;
  mode: "shadow" | "on";
  stage?: "initial" | "post_intake_recheck";
  provider: string;
  model: string;
  classification: ModelClassification | null;
  reasonCodeOverride?: ClassifierReasonCode | null;
  confidenceOverride?: number | null;
  correctionDetected?: boolean;
  applied: boolean;
  finalOutcome: string;
  errorCode: ClassifierErrorCode | null;
  latencyMs: number;
  createdAt: string;
}

const SAFE_TOKEN_RE = /^[A-Za-z0-9._:/-]{1,80}$/;

function sanitizeCode(raw: string | null | undefined, fallback: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || !SAFE_TOKEN_RE.test(trimmed)) return fallback;
  return trimmed;
}

export function buildLlmUnderstandingTraceRecord(
  input: BuildLlmUnderstandingTraceInput,
): LlmUnderstandingTraceRecord {
  const cls = input.classification;
  return {
    trace_id: input.traceId,
    event_id: input.eventId,
    conversation_id: input.conversationId,
    case_id: input.caseId,
    environment: input.environment,
    mode: input.mode,
    stage: input.stage ?? "initial",
    provider: sanitizeCode(input.provider, "unknown"),
    model: sanitizeModelName(input.model) ?? "unknown",
    msg_type: cls ? cls.type : null,
    topic: cls ? cls.topic : null,
    card_id: cls && cls.card_id && SAFE_TOKEN_RE.test(cls.card_id) ? cls.card_id : null,
    needs_intake: cls ? Boolean(cls.needs_intake) : false,
    intake_question_id: cls ? cls.intake_question_id : null,
    language: cls ? cls.language : null,
    risk_flags: cls ? [...cls.risk_flags] : [],
    reason_code: input.reasonCodeOverride !== undefined ? input.reasonCodeOverride : cls ? cls.reason_code : null,
    confidence:
      input.confidenceOverride !== undefined
        ? input.confidenceOverride
        : cls && typeof cls.confidence === "number" && Number.isFinite(cls.confidence)
          ? Math.max(0, Math.min(1, Math.round(cls.confidence * 1000) / 1000))
          : null,
    correction_detected: Boolean(input.correctionDetected ?? false),
    applied: input.mode === "shadow" ? false : Boolean(input.applied),
    final_outcome: sanitizeCode(input.finalOutcome, "unknown").slice(0, 64),
    error_code: input.errorCode ?? null,
    latency_ms: Math.max(0, Math.round(Number.isFinite(input.latencyMs) ? input.latencyMs : 0)),
    created_at: input.createdAt,
  };
}

function isUndefinedTableError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "42P01";
}

export async function hasPrecisionTraceColumns(
  dbOrTx: Kysely<PersistenceDatabase> | Transaction<PersistenceDatabase>,
): Promise<boolean> {
  const res = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'llm_understanding_traces'
      AND column_name IN ('confidence', 'correction_detected')
  `.execute(dbOrTx);
  return Number(res.rows[0]?.cnt ?? "0") === 2;
}

/**
 * Inserts a redacted understanding trace inside an active persistence transaction.
 * Uses a SAVEPOINT-free best-effort check via regclass so older partial test DBs without migration 0011
 * never abort the outer event transaction, while fully migrated DBs commit atomically with the event (I2).
 * Also probes hasPrecisionTraceColumns() so pre-0014 / rolled-back DBs never fail with 42703.
 */
export async function insertLlmUnderstandingTraceInTx(
  trx: Transaction<PersistenceDatabase>,
  trace: LlmUnderstandingTraceRecord,
): Promise<boolean> {
  const check = await trx
    .selectFrom("pg_tables" as never)
    .select("tablename" as never)
    .where("schemaname" as never, "=", "public" as never)
    .where("tablename" as never, "=", "llm_understanding_traces" as never)
    .executeTakeFirst();
  if (!check) return false;

  const hasPrecisionCols = await hasPrecisionTraceColumns(trx);
  const safeTopic =
    !hasPrecisionCols && trace.topic === "ppe" ? "other" : trace.topic;
  const safeReasonCode =
    !hasPrecisionCols &&
    (trace.reason_code === "low_confidence" ||
      trace.reason_code === "topic_card_mismatch" ||
      trace.reason_code === "correction_detected")
      ? "no_matching_card"
      : trace.reason_code;

  await trx
    .insertInto("llm_understanding_traces")
    .values({
      trace_id: trace.trace_id,
      event_id: trace.event_id,
      conversation_id: trace.conversation_id,
      case_id: trace.case_id,
      environment: trace.environment,
      mode: trace.mode,
      stage: trace.stage,
      provider: trace.provider,
      model: trace.model,
      msg_type: trace.msg_type,
      topic: safeTopic,
      card_id: trace.card_id,
      needs_intake: trace.needs_intake,
      intake_question_id: trace.intake_question_id,
      language: trace.language,
      risk_flags: trace.risk_flags,
      reason_code: safeReasonCode,
      ...(hasPrecisionCols
        ? {
            confidence: trace.confidence,
            correction_detected: trace.correction_detected,
          }
        : {}),
      applied: trace.applied,
      final_outcome: trace.final_outcome,
      error_code: trace.error_code,
      latency_ms: trace.latency_ms,
      created_at: trace.created_at,
    })
    .onConflict((oc) => oc.column("trace_id").doNothing())
    .execute();
  return true;
}

export async function listLlmUnderstandingTracesForConversation(
  db: Kysely<PersistenceDatabase>,
  conversationId: string,
): Promise<LlmUnderstandingTraceRecord[]> {
  try {
    const rows = await db
      .selectFrom("llm_understanding_traces")
      .selectAll()
      .where("conversation_id", "=", conversationId)
      .orderBy("created_at", "asc")
      .execute();
    return rows.map((r) => ({
      trace_id: r.trace_id,
      event_id: r.event_id,
      conversation_id: r.conversation_id,
      case_id: r.case_id ?? null,
      environment: r.environment,
      mode: r.mode,
      stage: r.stage,
      provider: r.provider,
      model: r.model,
      msg_type: (r.msg_type as ClassifierMessageType | null) ?? null,
      topic: (r.topic as ClassifierTopic | null) ?? null,
      card_id: r.card_id ?? null,
      needs_intake: Boolean(r.needs_intake),
      intake_question_id: (r.intake_question_id as ClassifierIntakeQuestionId | null) ?? null,
      language: (r.language as ClassifierLanguage | null) ?? null,
      risk_flags: Array.isArray(r.risk_flags) ? (r.risk_flags as ClassifierRiskFlag[]) : [],
      reason_code: (r.reason_code as ClassifierReasonCode | null) ?? null,
      confidence:
        r.confidence !== null && r.confidence !== undefined && Number.isFinite(Number(r.confidence))
          ? Number(r.confidence)
          : null,
      correction_detected: Boolean(r.correction_detected ?? false),
      applied: Boolean(r.applied),
      final_outcome: r.final_outcome,
      error_code: (r.error_code as ClassifierErrorCode | null) ?? null,
      latency_ms: Number(r.latency_ms) || 0,
      created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }));
  } catch (err) {
    if (isUndefinedTableError(err)) return [];
    throw err;
  }
}

export type LlmHealthDotState = "off" | "ok" | "warn" | "error";

export interface LlmRecentActionItem {
  created_at: string;
  mode: "shadow" | "on";
  stage: "initial" | "post_intake_recheck";
  msg_type: ClassifierMessageType | null;
  card_id: string | null;
  sup_id: string | null;
  applied: boolean;
  latency_ms: number;
  error_code: ClassifierErrorCode | null;
}

export interface LlmStatusTraceRow {
  created_at: string;
  mode: "shadow" | "on";
  stage: "initial" | "post_intake_recheck";
  msg_type: ClassifierMessageType | null;
  card_id: string | null;
  sup_id: string | null;
  needs_intake: boolean;
  applied: boolean;
  final_outcome: string;
  error_code: ClassifierErrorCode | null;
  latency_ms: number;
}

export interface LlmStatusPanelSnapshot {
  mode: "off" | "shadow" | "on";
  health: LlmHealthDotState;
  provider: string;
  model: string | null;
  timeout_ms: number;
  table_present: boolean;
  traces_total: number;
  last_trace_at: string | null;
  latency_avg_ms: number | null;
  latency_p95_ms: number | null;
  errors_total: number;
  timeouts_total: number;
  card_hit_count: number;
  card_hit_pct: number | null;
  human_fallback_count: number;
  human_fallback_pct: number | null;
  recent_actions: LlmRecentActionItem[];
  empty_state_reason: "classifier_off_no_vps_model" | "bridge_offline" | "no_traces_yet" | null;
  bridge: LlmBridgeStatusSnapshot | null;
}

function roundPct(part: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((part / total) * 1000) / 10;
}

/**
 * Pure metrics & redacted feed builder over durable llm_understanding_traces rows.
 * Input rows MUST be ordered newest-first (created_at DESC).
 * Strictly zero worker text, zero PII, zero fake local PC health when OFF.
 */
export function computeLlmStatusMetrics(
  rowsNewestFirst: readonly LlmStatusTraceRow[],
  classifier: ClassifierHealthState,
  opts: { tablePresent?: boolean; recentLimit?: number; bridge?: LlmBridgeStatusSnapshot | null } = {},
): LlmStatusPanelSnapshot {
  const tablePresent = opts.tablePresent ?? true;
  const recentLimit = Math.max(1, Math.min(50, opts.recentLimit ?? 20));
  const bridge = opts.bridge ?? null;
  const total = rowsNewestFirst.length;

  let latencySum = 0;
  const latencies: number[] = [];
  let errorsTotal = 0;
  let timeoutsTotal = 0;
  let cardHitCount = 0;
  let humanFallbackCount = 0;

  for (const row of rowsNewestFirst) {
    const ms = Math.max(0, Math.round(Number.isFinite(row.latency_ms) ? row.latency_ms : 0));
    latencySum += ms;
    latencies.push(ms);
    if (row.error_code) {
      errorsTotal += 1;
      if (row.error_code === "timeout") timeoutsTotal += 1;
    }
    const isCardHit = Boolean(row.card_id) && !row.error_code;
    if (isCardHit) {
      cardHitCount += 1;
    } else if (row.error_code || !row.needs_intake) {
      humanFallbackCount += 1;
    }
  }

  latencies.sort((a, b) => a - b);
  const latencyAvgMs = total > 0 ? Math.round(latencySum / total) : null;
  const p95Idx = total > 0 ? Math.min(total - 1, Math.max(0, Math.ceil(total * 0.95) - 1)) : -1;
  const latencyP95Ms = p95Idx >= 0 ? latencies[p95Idx]! : null;
  const lastTraceAt = rowsNewestFirst[0]?.created_at ?? classifier.last_called_at ?? null;

  let health: LlmHealthDotState;
  if (classifier.mode === "off") {
    health = "off";
  } else if (bridge && bridge.configured && !bridge.online) {
    health = "error";
  } else if (classifier.last_error || rowsNewestFirst[0]?.error_code) {
    health = "error";
  } else if (errorsTotal > 0 || timeoutsTotal > 0) {
    health = "warn";
  } else {
    health = "ok";
  }

  const recentActions: LlmRecentActionItem[] = rowsNewestFirst.slice(0, recentLimit).map((r) => ({
    created_at: r.created_at,
    mode: r.mode,
    stage: r.stage,
    msg_type: r.msg_type,
    card_id: r.card_id,
    sup_id: r.sup_id,
    applied: Boolean(r.applied),
    latency_ms: Math.max(0, Math.round(Number.isFinite(r.latency_ms) ? r.latency_ms : 0)),
    error_code: r.error_code,
  }));

  const emptyStateReason =
    total === 0
      ? classifier.mode === "off"
        ? "classifier_off_no_vps_model"
        : bridge && bridge.configured && !bridge.online
          ? "bridge_offline"
          : "no_traces_yet"
      : null;

  return {
    mode: classifier.mode,
    health,
    provider: classifier.provider,
    model: bridge?.model ?? classifier.model,
    timeout_ms: classifier.timeout_ms,
    table_present: tablePresent,
    traces_total: total,
    last_trace_at: lastTraceAt,
    latency_avg_ms: latencyAvgMs,
    latency_p95_ms: latencyP95Ms,
    errors_total: errorsTotal,
    timeouts_total: timeoutsTotal,
    card_hit_count: cardHitCount,
    card_hit_pct: roundPct(cardHitCount, total),
    human_fallback_count: humanFallbackCount,
    human_fallback_pct: roundPct(humanFallbackCount, total),
    recent_actions: recentActions,
    empty_state_reason: emptyStateReason,
    bridge,
  };
}

/**
 * Loads durable redacted LLM status metrics + recent actions feed directly from
 * llm_understanding_traces (no new table, no new daemon).
 * When allowedQueues is provided (Staff Desk I7 RBAC), excludes any trace linked to a case
 * outside allowedQueues (bot-only traces with no linked case remain visible, matching traces RBAC).
 */
export async function loadLlmStatusPanelSnapshot(
  db: Kysely<PersistenceDatabase>,
  opts: {
    environment: Environment;
    classifier: ClassifierHealthState;
    allowedQueues?: readonly CaseQueue[];
    maxWindowRows?: number;
    recentLimit?: number;
    bridge?: LlmBridgeStatusSnapshot | null;
  },
): Promise<LlmStatusPanelSnapshot> {
  const maxWindowRows = Math.max(20, Math.min(500, opts.maxWindowRows ?? 200));
  const recentLimit = opts.recentLimit ?? 20;
  try {
    const tableCheck = await sql<{ has_traces: boolean; has_cases: boolean }>`
      SELECT
        to_regclass('public.llm_understanding_traces') IS NOT NULL AS has_traces,
        to_regclass('public.persistence_cases') IS NOT NULL AS has_cases
    `.execute(db);
    if (!tableCheck.rows[0]?.has_traces) {
      return computeLlmStatusMetrics([], opts.classifier, { tablePresent: false, recentLimit, bridge: opts.bridge });
    }
    const hasCases = tableCheck.rows[0]?.has_cases === true;

    const rawRows = hasCases
      ? (
          await sql<{
            created_at: Date | string;
            mode: "shadow" | "on";
            stage: "initial" | "post_intake_recheck";
            msg_type: ClassifierMessageType | null;
            card_id: string | null;
            sup_id: string | null;
            case_queue: CaseQueue | null;
            needs_intake: boolean;
            applied: boolean;
            final_outcome: string;
            error_code: ClassifierErrorCode | null;
            latency_ms: number;
          }>`
            SELECT
              t.created_at,
              t.mode,
              t.stage,
              t.msg_type,
              t.card_id,
              COALESCE(c_direct.sup_id, c_ev.sup_id) AS sup_id,
              COALESCE(c_direct.queue, c_ev.queue) AS case_queue,
              t.needs_intake,
              t.applied,
              t.final_outcome,
              t.error_code,
              t.latency_ms
            FROM llm_understanding_traces t
            LEFT JOIN persistence_cases c_direct ON c_direct.case_id = t.case_id
            LEFT JOIN persistence_case_events pce ON pce.event_id = t.event_id
            LEFT JOIN persistence_cases c_ev ON c_ev.case_id = pce.case_id
            WHERE t.environment = ${opts.environment}
            ORDER BY t.created_at DESC
            LIMIT ${maxWindowRows}
          `.execute(db)
        ).rows
      : (
          await sql<{
            created_at: Date | string;
            mode: "shadow" | "on";
            stage: "initial" | "post_intake_recheck";
            msg_type: ClassifierMessageType | null;
            card_id: string | null;
            sup_id: string | null;
            case_queue: CaseQueue | null;
            needs_intake: boolean;
            applied: boolean;
            final_outcome: string;
            error_code: ClassifierErrorCode | null;
            latency_ms: number;
          }>`
            SELECT
              t.created_at,
              t.mode,
              t.stage,
              t.msg_type,
              t.card_id,
              NULL::text AS sup_id,
              NULL::text AS case_queue,
              t.needs_intake,
              t.applied,
              t.final_outcome,
              t.error_code,
              t.latency_ms
            FROM llm_understanding_traces t
            WHERE t.environment = ${opts.environment}
            ORDER BY t.created_at DESC
            LIMIT ${maxWindowRows}
          `.execute(db)
        ).rows;

    const allowedSet = opts.allowedQueues ? new Set<string>(opts.allowedQueues) : null;
    const scopedRows: LlmStatusTraceRow[] = [];
    for (const r of rawRows) {
      if (allowedSet && r.case_queue && !allowedSet.has(r.case_queue)) {
        continue;
      }
      scopedRows.push({
        created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        mode: r.mode,
        stage: r.stage,
        msg_type: r.msg_type ?? null,
        card_id: r.card_id ?? null,
        sup_id: r.sup_id ?? null,
        needs_intake: Boolean(r.needs_intake),
        applied: Boolean(r.applied),
        final_outcome: r.final_outcome,
        error_code: r.error_code ?? null,
        latency_ms: Number(r.latency_ms) || 0,
      });
    }

    return computeLlmStatusMetrics(scopedRows, opts.classifier, { tablePresent: true, recentLimit, bridge: opts.bridge });
  } catch (err) {
    if (isUndefinedTableError(err)) {
      return computeLlmStatusMetrics([], opts.classifier, { tablePresent: false, recentLimit, bridge: opts.bridge });
    }
    throw err;
  }
}
