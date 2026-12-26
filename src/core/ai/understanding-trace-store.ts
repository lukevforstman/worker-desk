// Durable redacted LLM understanding trace store (Spec 003 Slice 3B).
// Stores ONLY closed enum values, card/question IDs, and millisecond timings in llm_understanding_traces.
// ZERO raw worker text, ZERO prompts, ZERO model free text, ZERO phone numbers, BSUIDs, BSN/IBAN, or secrets.
import type { Kysely, Transaction } from "kysely";
import type { Environment, PersistenceDatabase } from "../persistence/database.ts";
import { sanitizeModelName, type ClassifierErrorCode } from "./classifier-runtime.ts";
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
    reason_code: cls ? cls.reason_code : null,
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

/**
 * Inserts a redacted understanding trace inside an active persistence transaction.
 * Uses a SAVEPOINT-free best-effort check via regclass so older partial test DBs without migration 0011
 * never abort the outer event transaction, while fully migrated DBs commit atomically with the event (I2).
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
      topic: trace.topic,
      card_id: trace.card_id,
      needs_intake: trace.needs_intake,
      intake_question_id: trace.intake_question_id,
      language: trace.language,
      risk_flags: trace.risk_flags,
      reason_code: trace.reason_code,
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
