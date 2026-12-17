// Durable PostgreSQL Classification Queue & 15s Offline Failover Sweeper (Spec v3).
// Connects VPS intake -> PostgreSQL ai_classification_jobs -> persistent outbound PC Ollama worker
// -> VPS validator & abstain gate -> verbatim approved FAQ reply OR converged human case + notice.
// Invariants enforced:
//   - Lease uses FOR UPDATE SKIP LOCKED + random 256-bit lease_token + 15s SLA expiry.
//   - Late/wrong-token/wrong-worker submissions rejected with 409 (never overwrite abstained case).
//   - Kill switch (persistence_controls) & human takeover (persistence_conversations.automation_state)
//     are re-checked under FOR UPDATE at final commit (I4).
//   - Non-PII ai_abstain_metrics keyed on event_id (0% skip rate, non-blocking best-effort).
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { Environment, PersistenceDatabase } from "../persistence/database.ts";
import type { RoutingCard } from "../routing/route.ts";
import { HANDOVER_NOTICE_TEXT, resolveSupRouting, type SupRoutingEntry } from "./knowledge-pack.ts";
import { SUPPORTED_WORKER_LANGUAGES, type ModelProposal } from "./model-provider.ts";
import { validateClassificationProposal, type SpecV3ValidatedDecision } from "./spec-v3-policy.ts";

export const AI_JOB_LEASE_TTL_MS = 15_000;

export interface EnqueueAiJobInput {
  event_id: string;
  conversation_id: string;
  environment: Environment;
  inbox_id: string;
  worker_ref: string;
  text_ref: string | null;
  created_at?: string;
}

export interface LeasedAiJobPayload {
  job_id: string;
  event_id: string;
  lease_token: string;
  lease_expires_at: string;
  raw_worker_text: string;
  approved_english_cards: Array<{
    card_id: string;
    version: number;
    intent: string;
    canonical_english_text: string;
  }>;
  supported_languages: readonly string[];
}

export class AiQueueError extends Error {
  readonly code: "job_not_found" | "lease_expired_or_mismatch";
  readonly status: 404 | 409;
  constructor(code: "job_not_found" | "lease_expired_or_mismatch", status: 404 | 409, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface CommitAiJobResult {
  job_id: string;
  status: "completed" | "abstained";
  outcome:
    | "answer_faq"
    | "english_only_notice_and_case"
    | "create_case"
    | "abstain"
    | "suppressed_by_takeover_or_kill_switch";
  case_id: string | null;
  reply_id: string | null;
  notice_text: string | null;
  abstain_reason: string | null;
}

function safeEqualString(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Enqueues one idempotent AI classification job (safe inside intake transaction). */
export async function enqueueAiClassificationJob(
  exec: Kysely<PersistenceDatabase> | Transaction<PersistenceDatabase>,
  input: EnqueueAiJobInput,
): Promise<{ job_id: string; created: boolean }> {
  const newId = randomUUID();
  const createdAt = input.created_at ?? new Date().toISOString();
  const inserted = await sql<{ job_id: string }>`
    INSERT INTO ai_classification_jobs
      (job_id, event_id, conversation_id, environment, inbox_id, worker_ref, text_ref, status, created_at)
    VALUES
      (${newId}::uuid, ${input.event_id}::uuid, ${input.conversation_id}, ${input.environment},
       ${input.inbox_id}, ${input.worker_ref}, ${input.text_ref}, 'pending', ${createdAt}::timestamptz)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING job_id::text AS job_id
  `.execute(exec);

  if (inserted.rows[0]?.job_id) {
    return { job_id: inserted.rows[0].job_id, created: true };
  }
  const existing = await sql<{ job_id: string }>`
    SELECT job_id::text AS job_id FROM ai_classification_jobs WHERE event_id = ${input.event_id}::uuid
  `.execute(exec);
  return { job_id: existing.rows[0]!.job_id, created: false };
}

/**
 * Atomically leases the oldest pending job for `environment` using FOR UPDATE SKIP LOCKED.
 * Returns null if no pending job is available.
 */
export async function leaseNextAiClassificationJob(
  db: Kysely<PersistenceDatabase>,
  params: {
    environment: Environment;
    workerId: string;
    cards: readonly (RoutingCard & { sup_id?: string })[];
    leaseTtlMs?: number;
    now?: Date;
  },
): Promise<LeasedAiJobPayload | null> {
  const now = params.now ?? new Date();
  const ttl = params.leaseTtlMs ?? AI_JOB_LEASE_TTL_MS;
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + ttl).toISOString();
  const leaseToken = randomBytes(32).toString("hex");

  const leased = await db.transaction().execute(async (trx) => {
    const picked = await sql<{
      job_id: string;
      event_id: string;
      text_ref: string | null;
      conversation_id: string;
    }>`
      SELECT job_id::text AS job_id, event_id::text AS event_id, text_ref, conversation_id
      FROM ai_classification_jobs
      WHERE environment = ${params.environment}
        AND status = 'pending'
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    `.execute(trx);

    const row = picked.rows[0];
    if (!row) return null;

    await sql`
      UPDATE ai_classification_jobs
      SET status = 'leased',
          lease_token = ${leaseToken},
          leased_by = ${params.workerId},
          leased_at = ${nowIso}::timestamptz,
          lease_expires_at = ${expiresIso}::timestamptz
      WHERE job_id = ${row.job_id}::uuid
    `.execute(trx);

    let workerText = "";
    if (row.text_ref) {
      const hasTranscripts = await sql<{ exists: boolean }>`
        SELECT to_regclass('public.desk_transcripts') IS NOT NULL AS exists
      `.execute(trx);
      if (hasTranscripts.rows[0]?.exists) {
        const tr = await sql<{ body: string }>`
          SELECT body FROM desk_transcripts WHERE text_ref = ${row.text_ref} LIMIT 1
        `.execute(trx);
        workerText = tr.rows[0]?.body ?? "";
      }
    }

    return { ...row, workerText };
  });

  if (!leased) return null;

  const approvedEnglishCards = params.cards
    .filter((c) => c.status === "approved" && c.locale === "en" && c.environment === params.environment)
    .map((c) => ({
      card_id: c.card_id,
      version: c.version,
      intent: c.intent,
      canonical_english_text: c.text,
    }));

  return {
    job_id: leased.job_id,
    event_id: leased.event_id,
    lease_token: leaseToken,
    lease_expires_at: expiresIso,
    raw_worker_text: leased.workerText,
    approved_english_cards: approvedEnglishCards,
    supported_languages: SUPPORTED_WORKER_LANGUAGES,
  };
}

async function commitHumanCaseAndNotice(
  trx: Transaction<PersistenceDatabase>,
  params: {
    job: {
      job_id: string;
      event_id: string;
      conversation_id: string;
      environment: Environment;
      inbox_id: string;
      worker_ref: string;
    };
    sup: SupRoutingEntry;
    summary: string;
    noticeText: string;
    decisionSource: "rules" | "model";
    modelMeta?: { provider: string; name: string };
    abstainReason: string | null;
    detectedLanguage: string | null;
    outcomeLabel: "english_only_notice_and_case" | "create_case" | "abstain";
    jobStatus: "abstained" | "expired";
    nowIso: string;
  },
): Promise<{ case_id: string; reply_id: string }> {
  const { job, sup, summary, noticeText, nowIso } = params;

  // Converge on existing open/claimed/waiting case for (conversation_id, sup_id) per frozen Migration 0002.
  const existingCase = await trx
    .selectFrom("persistence_cases")
    .select(["case_id", "envelope"])
    .where("conversation_id", "=", job.conversation_id)
    .where("sup_id", "=", sup.sup_id)
    .where("state", "!=", "resolved")
    .forUpdate()
    .executeTakeFirst();

  const actionId = randomUUID();
  const caseId = existingCase?.case_id ?? randomUUID();
  const replyId = randomUUID();

  const decisionEnvelope: Record<string, unknown> = {
    action_id: actionId,
    event_id: job.event_id,
    conversation_id: job.conversation_id,
    source: params.decisionSource,
    kind: "create_case",
    text: noticeText,
    case: {
      sup_id: sup.sup_id,
      queue: sup.queue,
      severity: sup.default_severity,
      summary,
    },
    validation: { result: "accepted", reasons: params.abstainReason ? [params.abstainReason] : [] },
    created_at: nowIso,
  };
  if (params.decisionSource === "model" && params.modelMeta) {
    decisionEnvelope.model = params.modelMeta;
  }

  await trx
    .insertInto("persistence_decisions")
    .values({
      action_id: actionId,
      event_id: job.event_id,
      envelope: JSON.stringify(decisionEnvelope),
    })
    .onConflict((oc) => oc.doNothing())
    .execute();

  if (!existingCase) {
    const caseEnvelope = {
      case_id: caseId,
      conversation_id: job.conversation_id,
      source_event_ids: [job.event_id],
      sup_id: sup.sup_id,
      queue: sup.queue,
      severity: sup.default_severity,
      visibility: sup.visibility,
      state: "open",
      assignee: null,
      version: 0,
      next_update_due: null,
      outcome: null,
      reopen_count: 0,
      history: [{ from: "none", to: "open", actor: "system", at: nowIso }],
      created_at: nowIso,
    };
    await trx
      .insertInto("persistence_cases")
      .values({
        case_id: caseId,
        conversation_id: job.conversation_id,
        environment: job.environment,
        inbox_id: job.inbox_id,
        worker_ref: job.worker_ref,
        sup_id: sup.sup_id,
        queue: sup.queue,
        visibility: sup.visibility,
        severity: sup.default_severity,
        state: "open",
        assignee: null,
        version: 0,
        next_update_due: null,
        reopen_count: 0,
        envelope: JSON.stringify(caseEnvelope),
        created_at: nowIso,
        updated_at: nowIso,
      })
      .execute();

    // Persist language tag in case_triage_meta when table exists (warm transfer for bilingual coordinators).
    const hasTriage = await sql<{ exists: boolean }>`
      SELECT to_regclass('public.case_triage_meta') IS NOT NULL AS exists
    `.execute(trx);
    if (hasTriage.rows[0]?.exists) {
      const langCode =
        params.detectedLanguage && ["en", "nl", "pl", "ro"].includes(params.detectedLanguage)
          ? params.detectedLanguage
          : "other";
      await sql`
        INSERT INTO case_triage_meta (case_id, summary, language, updated_at)
        VALUES (${caseId}, ${summary}, ${langCode}, ${nowIso}::timestamptz)
        ON CONFLICT (case_id) DO NOTHING
      `.execute(trx);
    }
  }

  // Queue fixed notice reply intent (acknowledgment or safety) in persistence_effects.
  const replyKind = sup.sup_id === "SUP-12" ? "safety" : "acknowledgment";
  const replyEnvelope = {
    reply_id: replyId,
    conversation_id: job.conversation_id,
    source_event_id: job.event_id,
    action_id: actionId,
    idempotency_key: `${job.environment}:ai:${job.event_id}:${replyKind}`,
    kind: replyKind,
    actor: "system",
    state: "pending",
    provider_message_id: null,
    history: [{ state: "pending", source: "core", at: nowIso }],
    created_at: nowIso,
  };
  await trx
    .insertInto("persistence_effects")
    .values({
      event_id: job.event_id,
      action_id: actionId,
      kind: "reply",
      effect_id: replyId,
      idempotency_key: replyEnvelope.idempotency_key,
      envelope: JSON.stringify(replyEnvelope),
    })
    .onConflict((oc) => oc.doNothing())
    .execute();

  await sql`
    UPDATE ai_classification_jobs
    SET status = ${params.jobStatus},
        lease_token = NULL,
        decision_outcome = ${params.outcomeLabel},
        abstain_reason = ${params.abstainReason},
        result_case_id = ${caseId},
        result_reply_id = ${replyId},
        completed_at = ${nowIso}::timestamptz
    WHERE job_id = ${job.job_id}::uuid
  `.execute(trx);

  // Best-effort non-PII metric keyed on event_id (SAVEPOINT ensures telemetry error can NEVER roll back case creation).
  await sql`SAVEPOINT sp_ai_metric`.execute(trx);
  try {
    await sql`
      INSERT INTO ai_abstain_metrics (event_id, environment, outcome, reason, detected_language, sup_id, recorded_at)
      VALUES (${job.event_id}::uuid, ${job.environment}, ${params.outcomeLabel},
              ${params.abstainReason ?? params.outcomeLabel}, ${params.detectedLanguage}, ${sup.sup_id}, ${nowIso}::timestamptz)
      ON CONFLICT (event_id) DO NOTHING
    `.execute(trx);
    await sql`RELEASE SAVEPOINT sp_ai_metric`.execute(trx);
  } catch {
    await sql`ROLLBACK TO SAVEPOINT sp_ai_metric`.execute(trx);
  }

  return { case_id: caseId, reply_id: replyId };
}

/**
 * Validates and commits a PC Ollama worker classification result under FOR UPDATE.
 * Enforces lease token match, 15s lease expiry, live kill-switch & takeover re-check (I4),
 * and strict Spec v3 M1 validation (verbatim approved card ONLY or abstain -> human case).
 */
export async function submitAiClassificationResult(
  db: Kysely<PersistenceDatabase>,
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    proposal: ModelProposal | null;
    modelName?: string;
    cards: readonly (RoutingCard & { sup_id?: string })[];
    confidenceThreshold?: number;
    now?: Date;
  },
): Promise<CommitAiJobResult> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  return db.transaction().execute(async (trx) => {
    const job = await trx
      .selectFrom("ai_classification_jobs")
      .selectAll()
      .where("job_id", "=", params.jobId)
      .forUpdate()
      .executeTakeFirst();

    if (!job) {
      throw new AiQueueError("job_not_found", 404, "AI classification job not found.");
    }

    const leaseExpiresMs = job.lease_expires_at ? new Date(job.lease_expires_at).getTime() : 0;
    if (
      job.status !== "leased" ||
      !safeEqualString(job.leased_by, params.workerId) ||
      !safeEqualString(job.lease_token, params.leaseToken) ||
      leaseExpiresMs <= now.getTime()
    ) {
      throw new AiQueueError("lease_expired_or_mismatch", 409, "AI job lease expired or mismatched.");
    }

    // Re-check durable conversation automation_state AND kill-switch under FOR UPDATE (I4 / D5).
    const conv = await trx
      .selectFrom("persistence_conversations")
      .select(["automation_state"])
      .where("conversation_id", "=", job.conversation_id)
      .forUpdate()
      .executeTakeFirst();

    const ctrl = await trx
      .selectFrom("persistence_controls")
      .select(["automation_enabled"])
      .where("environment", "=", job.environment)
      .executeTakeFirst();

    const automationEnabled = ctrl ? ctrl.automation_enabled === true : true;
    const isHumanTakeover = conv?.automation_state === "human";

    if (!automationEnabled || isHumanTakeover) {
      await sql`
        UPDATE ai_classification_jobs
        SET status = 'abstained',
            lease_token = NULL,
            decision_outcome = 'suppressed_by_takeover_or_kill_switch',
            abstain_reason = ${isHumanTakeover ? "human_takeover" : "kill_switch_off"},
            completed_at = ${nowIso}::timestamptz
        WHERE job_id = ${job.job_id}::uuid
      `.execute(trx);
      return {
        job_id: job.job_id,
        status: "abstained",
        outcome: "suppressed_by_takeover_or_kill_switch",
        case_id: null,
        reply_id: null,
        notice_text: null,
        abstain_reason: isHumanTakeover ? "human_takeover" : "kill_switch_off",
      };
    }

    const validated: SpecV3ValidatedDecision = validateClassificationProposal(
      {
        environment: job.environment,
        approved_cards: params.cards,
        now,
        confidence_threshold: params.confidenceThreshold,
      },
      params.proposal,
    );

    const modelMeta = { provider: "ollama", name: params.modelName ?? "qwen3:8b" };

    if (validated.outcome === "answer_faq") {
      const actionId = randomUUID();
      const replyId = randomUUID();
      const faqRef = {
        card_id: validated.card.card_id,
        version: validated.card.version,
        locale: validated.card.locale,
      };
      const decisionEnvelope = {
        action_id: actionId,
        event_id: job.event_id,
        conversation_id: job.conversation_id,
        source: "model",
        model: modelMeta,
        kind: "answer_faq",
        faq_ref: faqRef,
        text: validated.send_text, // VERBATIM approved card text ONLY!
        validation: { result: "accepted", reasons: [] },
        created_at: nowIso,
      };
      const replyEnvelope = {
        reply_id: replyId,
        conversation_id: job.conversation_id,
        source_event_id: job.event_id,
        action_id: actionId,
        idempotency_key: `${job.environment}:ai:${job.event_id}:faq`,
        kind: "faq",
        faq: faqRef,
        actor: "system",
        state: "pending",
        provider_message_id: null,
        history: [{ state: "pending", source: "core", at: nowIso }],
        created_at: nowIso,
      };

      await trx
        .insertInto("persistence_decisions")
        .values({
          action_id: actionId,
          event_id: job.event_id,
          envelope: JSON.stringify(decisionEnvelope),
        })
        .execute();

      await trx
        .insertInto("persistence_effects")
        .values({
          event_id: job.event_id,
          action_id: actionId,
          kind: "reply",
          effect_id: replyId,
          idempotency_key: replyEnvelope.idempotency_key,
          envelope: JSON.stringify(replyEnvelope),
        })
        .execute();

      await sql`
        UPDATE ai_classification_jobs
        SET status = 'completed',
            lease_token = NULL,
            decision_outcome = 'answer_faq',
            cited_card_id = ${validated.card.card_id},
            result_reply_id = ${replyId},
            completed_at = ${nowIso}::timestamptz
        WHERE job_id = ${job.job_id}::uuid
      `.execute(trx);

      return {
        job_id: job.job_id,
        status: "completed",
        outcome: "answer_faq",
        case_id: null,
        reply_id: replyId,
        notice_text: validated.send_text,
        abstain_reason: null,
      };
    }

    const reason = validated.outcome === "abstain" ? validated.reason : null;
    const committed = await commitHumanCaseAndNotice(trx, {
      job,
      sup: validated.sup,
      summary: validated.summary,
      noticeText: validated.notice_text,
      decisionSource: "model",
      modelMeta,
      abstainReason: reason,
      detectedLanguage: validated.detected_language,
      outcomeLabel: validated.outcome,
      jobStatus: "abstained",
      nowIso,
    });

    return {
      job_id: job.job_id,
      status: "abstained",
      outcome: validated.outcome,
      case_id: committed.case_id,
      reply_id: committed.reply_id,
      notice_text: validated.notice_text,
      abstain_reason: reason,
    };
  });
}

/**
 * Deterministic 15s PC-offline failover sweeper (Spec v3).
 * Any leased job past lease_expires_at OR unleased pending job older than slaMs is cleanly
 * abstained to a human SUP-11 case + fixed handover notice. Never drops or duplicates a message.
 */
export async function sweepExpiredAiClassificationJobs(
  db: Kysely<PersistenceDatabase>,
  params: {
    environment: Environment;
    slaMs?: number;
    now?: Date;
  },
): Promise<{ expired: number; case_ids: string[] }> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const slaCutoffIso = new Date(now.getTime() - (params.slaMs ?? AI_JOB_LEASE_TTL_MS)).toISOString();

  return db.transaction().execute(async (trx) => {
    const stale = await sql<{
      job_id: string;
      event_id: string;
      conversation_id: string;
      environment: Environment;
      inbox_id: string;
      worker_ref: string;
    }>`
      SELECT job_id::text AS job_id, event_id::text AS event_id, conversation_id, environment, inbox_id, worker_ref
      FROM ai_classification_jobs
      WHERE environment = ${params.environment}
        AND (
          (status = 'leased' AND lease_expires_at <= ${nowIso}::timestamptz)
          OR (status = 'pending' AND created_at <= ${slaCutoffIso}::timestamptz)
        )
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
    `.execute(trx);

    const caseIds: string[] = [];
    for (const job of stale.rows) {
      const committed = await commitHumanCaseAndNotice(trx, {
        job,
        sup: resolveSupRouting("SUP-11"),
        summary: "Abstained to human review (PC Ollama worker offline or exceeded 15s SLA).",
        noticeText: HANDOVER_NOTICE_TEXT,
        decisionSource: "rules",
        abstainReason: "worker_offline_timeout",
        detectedLanguage: null,
        outcomeLabel: "abstain",
        jobStatus: "expired",
        nowIso,
      });
      caseIds.push(committed.case_id);
    }

    return { expired: stale.rows.length, case_ids: caseIds };
  });
}
