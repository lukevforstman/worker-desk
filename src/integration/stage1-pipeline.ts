// Unified Stage 1 / Stage 2 Inbound Pipeline (SPEC-003-3C-B Ponytail, OD-1..OD-3).
// - Connects Meta, Telegram, and WAHA ingress through ONE pure central decision gate
//   (src/core/routing/decision-gate.ts) into ONE transactional commit path.
// - Enforces strict global lock order:
//     persistence_controls (FOR SHARE) -> persistence_conversations (FOR UPDATE)
//     -> persistence_cases (FOR UPDATE) -> case_intake_sessions (FOR UPDATE)
//     -> persistence_events / decisions / effects / traces / transcripts.
// - Kill switch OFF or human takeover discovered inside the transaction downgrades
//   serve_faq / ask_clarify in-place to open_case(SUP-11) with 0 replies (except safety SUP-12).
// - Clarifying prompts use reply.kind = 'follow_up' (suppressible on I4 takeover) with
//   case_id = NULL while active (0 cases on FAQ resolution; 1 scoped case on escalation/timeout).
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { MetaAdapterConfig } from "../adapter/meta/config.ts";
import {
  createMetaIngress,
  type InboundSinkInput,
  type IngressDiagnostic,
  type IngressRequest,
  type IngressResponse,
} from "../adapter/meta/ingress.ts";
import type { DeliveryObservation, InboundEvent } from "../adapter/meta/normalize.ts";
import type { DurableReceipt } from "../adapter/meta/receipt.ts";
import type { TelegramAdapterConfig } from "../adapter/telegram/config.ts";
import {
  createTelegramIngress,
  type TelegramInboundSinkInput,
  type TelegramIngressDeps,
  type TelegramIngressResponse,
  type TelegramWebhookRequest,
} from "../adapter/telegram/telegram-ingress.ts";
import {
  markTelegramDisclosed,
  recordTelegramUpdateReceipt,
  saveTelegramRoute,
} from "../adapter/telegram/telegram-store.ts";
import {
  parseModelIdentity,
  type ClassifierErrorCode,
  type ClassifierLogEvent,
  type ClassifierMode,
  type ClassifierTelemetry,
} from "../core/ai/classifier-runtime.ts";
import {
  evaluateWithModelGuardrails,
  type ClassifierTopic,
  type ModelProvider,
  type RecentFaqContext,
} from "../core/ai/model-provider.ts";
import { getAllowedTopicsForIntent } from "../core/faq/topic-card-registry.ts";
import {
  buildLlmUnderstandingTraceRecord,
  insertLlmUnderstandingTraceInTx,
  type LlmUnderstandingTraceRecord,
} from "../core/ai/understanding-trace-store.ts";
import { isAutomationEnabled } from "../core/cases/controls.ts";
import {
  persistStage1CaseIntake,
  type AcknowledgmentReplyRecord,
  type CaseEnvelopeRecord,
  type CaseIntakeCheckpoint,
  type MultiEffectReceipt,
  type Stage1CaseIntakeInput,
} from "../core/cases/lifecycle.ts";
import {
  appendClarifyDoubleTextInTx,
  completeIntakeWithResolvedFaqInTx,
  expirePrecaseSessionToSup11InTx,
  finalizeSessionToCaseInTx,
  getActiveIntakeSessionForConversation,
  mergeDoubleTextAnswerInTx,
  recordIntakeAnswerAndAdvanceInTx,
  startIntakeSessionInTx,
  stopActiveIntakeForConversationInTx,
} from "../core/intake/intake-store.ts";
import {
  SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../core/policy/policy-engine.ts";
import type { Environment, PersistenceDatabase } from "../core/persistence/database.ts";
import {
  PersistenceRejected,
  type NormalizedEvent,
} from "../core/persistence/persist.ts";
import {
  evaluateDeterministicStage,
  evaluatePostModelStage,
  RECENT_FAQ_CONTEXT_WINDOW_MS,
  type InboundDecisionPlan,
  type PendingTraceSpec,
  type PriorCloseSpec,
  type SessionOp,
  type TranscriptRedactionOverride,
} from "../core/routing/decision-gate.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import type { RoutingContext } from "./inbound-pipeline.ts";

export { SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT, SYNTHETIC_PAYROLL_ACK_TEXT };

export type FaqIntakeCheckpoint = (stage: "after_faq_effect" | "after_timestamp") => void | Promise<void>;

export interface Stage1ClassifierOption {
  mode: ClassifierMode;
  provider?: ModelProvider | null;
  telemetry?: ClassifierTelemetry;
  /** Veto-only minimum confidence for model FAQ serving (default 0.85, FR-003). */
  minConfidence?: number;
  onClassifierEvent?: (event: ClassifierLogEvent) => void;
  /** Optional test hook invoked immediately after classifier evaluation and before DB persistence. */
  afterClassify?: () => void | Promise<void>;
}

export interface Stage1BeforeCommitContext {
  event: InboundEvent;
  receipt: DurableReceipt;
  input: InboundSinkInput;
  transcriptRedactionOverride: TranscriptRedactionOverride;
}

export interface Stage1InboundSinkDeps {
  db: Kysely<PersistenceDatabase>;
  cards: readonly RoutingCard[];
  /** Optional dynamic environment-scoped FAQ loader (e.g. PostgreSQL faq_cards). */
  loadCards?: (environment: Environment) => Promise<readonly RoutingCard[]>;
  resolveContext: (event: InboundEvent) => RoutingContext | Promise<RoutingContext | undefined> | undefined;
  /** Optional Stage 2 classifier configuration (WO-6). Strictly OFF unless mode is "shadow" or "on" with a provider. */
  classifier?: Stage1ClassifierOption;
  /** Optional worker intake conversation flag (default false = OFF per ID-8). */
  intakeEnabled?: boolean;
  /** Optional approved first-contact disclosure text (FR-01). When set, prepended once atomically on first reply. */
  firstContactDisclosureText?: string;
  now?: () => Date;
  nextId?: () => string;
  caseCheckpoint?: CaseIntakeCheckpoint;
  faqCheckpoint?: FaqIntakeCheckpoint;
  /** Optional test hook invoked immediately before entering the PostgreSQL write transaction (for inside-tx race proofs). */
  beforeTxCommit?: () => void | Promise<void>;
  /** Optional transactional hook executed INSIDE the intake PostgreSQL transaction right before commit. */
  onBeforeCommit?: (
    trx: Transaction<PersistenceDatabase>,
    context: Stage1BeforeCommitContext,
  ) => Promise<void>;
  onReceipt?: (receipt: DurableReceipt, full?: MultiEffectReceipt) => void;
}

export interface Stage1MetaIngressDeps extends Stage1InboundSinkDeps {
  statusSink?: (observation: DeliveryObservation) => Promise<void>;
  diagnostics?: (diagnostic: IngressDiagnostic) => void;
  newEventId?: () => string;
}

export interface Stage1TelegramIngressDeps
  extends Stage1InboundSinkDeps,
    Omit<TelegramIngressDeps, "inboundSink" | "now"> {}

function toNormalizedEvent(event: InboundEvent): NormalizedEvent {
  return { ...event };
}

function toDurableReceipt(
  event: InboundEvent,
  committed: { status: "committed" | "replay"; event_id: string; action_id: string; effect: DurableReceipt["effect"] },
): DurableReceipt {
  return {
    status: committed.status,
    dedupe_key: event.dedupe_key,
    environment: event.environment,
    inbox_id: event.inbox_id,
    worker_ref: event.worker_ref,
    conversation_id: event.conversation_id,
    event_id: committed.event_id,
    action_id: committed.action_id,
    effect: committed.effect,
  };
}

function recordClassifierObservability(
  cls: Stage1ClassifierOption | undefined,
  trace: PendingTraceSpec | undefined,
  now: Date,
): void {
  if (!cls || !trace) return;
  cls.telemetry?.record({
    mode: trace.mode,
    outcome: trace.finalOutcome,
    latencyMs: trace.latencyMs,
    errorCode: trace.errorCode,
    at: now,
    appliedFaq: trace.appliedFaq,
    fallback: trace.fallback,
  });
  cls.onClassifierEvent?.({
    mode: trace.mode,
    provider: trace.modelId.provider,
    model: trace.modelId.name,
    outcome: trace.finalOutcome,
    latency_ms: trace.latencyMs,
    error_code: trace.errorCode,
    card_id: trace.cardId,
    applied: trace.applied,
    at: now.toISOString(),
  });
}

function toTraceRecord(
  trace: PendingTraceSpec,
  input: {
    traceId: string;
    event: InboundEvent;
    caseId: string | null;
    createdAt: string;
  },
): LlmUnderstandingTraceRecord {
  return buildLlmUnderstandingTraceRecord({
    traceId: input.traceId,
    eventId: input.event.event_id,
    conversationId: input.event.conversation_id,
    caseId: input.caseId,
    environment: input.event.environment,
    mode: trace.mode,
    stage: trace.stage,
    provider: trace.modelId.provider,
    model: trace.modelId.name,
    classification: trace.classification,
    ...(trace.reasonCodeOverride !== undefined ? { reasonCodeOverride: trace.reasonCodeOverride } : {}),
    ...(trace.correctionDetected !== undefined ? { correctionDetected: trace.correctionDetected } : {}),
    applied: trace.applied,
    finalOutcome: trace.finalOutcome,
    errorCode: trace.errorCode,
    latencyMs: trace.latencyMs,
    createdAt: input.createdAt,
  });
}

async function assertInboxScopeInTx(trx: Transaction<PersistenceDatabase>, event: InboundEvent): Promise<void> {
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

async function lockGlobalControlInTx(
  trx: Transaction<PersistenceDatabase>,
  environment: Environment,
): Promise<boolean> {
  const ctrlProbe = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.persistence_controls') IS NOT NULL AS exists
  `.execute(trx);
  if (!ctrlProbe.rows[0]?.exists) return true;
  const ctrlRow = await sql<{ automation_enabled: boolean }>`
    SELECT automation_enabled
    FROM persistence_controls
    WHERE environment = ${environment}
    FOR SHARE
  `.execute(trx);
  return ctrlRow.rows[0]?.automation_enabled === true;
}

async function resolveReplayInTx(
  trx: Transaction<PersistenceDatabase>,
  event: InboundEvent,
): Promise<{ receipt: DurableReceipt; full?: MultiEffectReceipt } | null> {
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

  const origDecision = await trx
    .selectFrom("persistence_decisions")
    .select(["action_id"])
    .where("event_id", "=", existingEvent.event_id)
    .executeTakeFirstOrThrow();

  const caseLink = await trx
    .selectFrom("persistence_case_events")
    .select(["case_id"])
    .where("event_id", "=", existingEvent.event_id)
    .executeTakeFirst();

  if (caseLink) {
    const effectRows = await trx
      .selectFrom("persistence_effects")
      .select(["kind", "effect_id"])
      .where("event_id", "=", existingEvent.event_id)
      .orderBy("kind", "asc")
      .execute();
    const hasCreatedCaseEffect = effectRows.some((r) => r.kind === "case");
    const effects: Array<{ kind: "case" | "reply"; id: string }> = [{ kind: "case", id: caseLink.case_id }];
    for (const row of effectRows) {
      if (row.kind === "reply") effects.push({ kind: "reply", id: row.effect_id });
    }
    const full: MultiEffectReceipt = {
      status: "replay",
      converged: !hasCreatedCaseEffect,
      event_id: existingEvent.event_id,
      action_id: origDecision.action_id,
      effect: { kind: "case", id: caseLink.case_id },
      effects,
    };
    return { receipt: toDurableReceipt(event, full), full };
  }

  const origEffect = await trx
    .selectFrom("persistence_effects")
    .select(["kind", "effect_id"])
    .where("event_id", "=", existingEvent.event_id)
    .orderBy("kind", "asc")
    .executeTakeFirst();

  if (origEffect) {
    return {
      receipt: toDurableReceipt(event, {
        status: "replay",
        event_id: existingEvent.event_id,
        action_id: origDecision.action_id,
        effect: { kind: origEffect.kind, id: origEffect.effect_id },
      }),
    };
  }

  // Pre-case clarifying benign double-text replay (no_action decision linked via case_intake_answers -> session -> Q1 reply).
  const ansRes = await sql<{ effect_id: string }>`
    SELECT pe.effect_id
    FROM case_intake_answers a
    JOIN case_intake_sessions s ON s.session_id = a.session_id
    JOIN persistence_effects pe ON pe.event_id = s.last_prompt_event_id AND pe.kind = 'reply'
    WHERE a.source_event_id = ${existingEvent.event_id}::uuid
    LIMIT 1
  `.execute(trx);
  const replyId = ansRes.rows[0]?.effect_id ?? existingEvent.event_id;
  return {
    receipt: toDurableReceipt(event, {
      status: "replay",
      event_id: existingEvent.event_id,
      action_id: origDecision.action_id,
      effect: { kind: "reply", id: replyId },
    }),
  };
}

/**
 * Resolves any previously committed inbound event by dedupe_key BEFORE applying current
 * routing context or automation_state (I1).
 */
async function resolveHistoricalReplay(
  db: Kysely<PersistenceDatabase>,
  event: InboundEvent,
): Promise<{ receipt: DurableReceipt; full?: MultiEffectReceipt } | null> {
  const existingEvent = await db
    .selectFrom("persistence_events")
    .select(["event_id"])
    .where("dedupe_key", "=", event.dedupe_key)
    .executeTakeFirst();
  if (!existingEvent) return null;
  return db.transaction().execute((trx) => resolveReplayInTx(trx, event));
}

/**
 * Applies a prior session close under an active `persistence_conversations FOR UPDATE` lock.
 * When closing an expired pre-case clarifying session, opens/converges ONE SUP-11 case
 * (lock order: conversations -> cases -> sessions) so Turn 1 is never lost and the partial
 * unique index is freed before any new session inserts.
 */
async function applyPriorCloseInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    priorClose: PriorCloseSpec;
    conversationId: string;
    excludeLinkCaseId?: string | null;
    at: string;
  },
): Promise<void> {
  if (input.priorClose.status === "timed_out" && input.priorClose.isPrecase) {
    const expired = await expirePrecaseSessionToSup11InTx(trx, {
      sessionId: input.priorClose.sessionId,
      conversationId: input.conversationId,
      nowIso: input.at,
      requireExpired: true,
      excludeLinkCaseId: input.excludeLinkCaseId,
    });
    if (expired) return;
  }
  await finalizeSessionToCaseInTx(trx, {
    sessionId: input.priorClose.sessionId,
    status: input.priorClose.status,
    caseIdToLink: null,
    at: input.at,
  });
}

/**
 * ONE unified transactional commit path for serve_faq, ask_clarify, and pre-case merge_double_text.
 * Enforces strict global lock order:
 *   persistence_controls (FOR SHARE) -> persistence_conversations (FOR UPDATE)
 *   -> persistence_cases (if downgraded or expiring prior pre-case) -> case_intake_sessions (FOR UPDATE)
 *   -> effects/traces/transcripts.
 * If kill switch OFF or human takeover is discovered under lock, atomically downgrades
 * serve_faq / ask_clarify / merge_double_text in-place to open_case with 0 replies (zero race window!).
 */
async function commitReplyOrClarifyPlanAtomic(input: {
  db: Kysely<PersistenceDatabase>;
  event: InboundEvent;
  sinkInput: InboundSinkInput;
  plan: Extract<InboundDecisionPlan, { kind: "serve_faq" | "ask_clarify" | "merge_double_text" }>;
  createdAtIso: string;
  nextId: () => string;
  firstContactDisclosureText?: string;
  faqCheckpoint?: FaqIntakeCheckpoint;
  onBeforeCommit?: Stage1InboundSinkDeps["onBeforeCommit"];
}): Promise<{
  receipt: DurableReceipt;
  full?: MultiEffectReceipt;
  finalTrace?: PendingTraceSpec;
}> {
  const {
    db,
    event,
    sinkInput,
    plan,
    createdAtIso,
    nextId,
    firstContactDisclosureText,
    faqCheckpoint,
    onBeforeCommit,
  } = input;

  return db.transaction().execute(async (trx) => {
    await assertInboxScopeInTx(trx, event);

    // 1. Lock persistence_controls FOR SHARE FIRST.
    const lockedGlobalAuto = await lockGlobalControlInTx(trx, event.environment);

    // 2. Ensure conversation exists & lock persistence_conversations FOR UPDATE SECOND.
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

    // Dedupe replay check under lock (never advances last_inbound_at).
    const replay = await resolveReplayInTx(trx, event);
    if (replay) return replay;

    // Advance last_inbound_at monotonically on valid new inbound event.
    await sql`
      UPDATE persistence_conversations
      SET last_inbound_at = GREATEST(COALESCE(last_inbound_at, ${event.received_at}::timestamptz), ${event.received_at}::timestamptz)
      WHERE conversation_id = ${event.conversation_id}
    `.execute(trx);
    if (plan.kind === "serve_faq" && faqCheckpoint) {
      await faqCheckpoint("after_timestamp");
    }

    // 3. Inside-tx kill switch OFF or human takeover guard (MUST run BEFORE merge_double_text, serve_faq, and ask_clarify!).
    const controlBlocked = !lockedGlobalAuto || conv.automation_state === "human";

    // Also verify active session for benign merge_double_text; if closed concurrently (e.g. timer sweep),
    // fall through to the exact same case-convergence path with 0 fake reply receipts.
    let mergePromptReplyId: string | null = null;
    if (!controlBlocked && plan.kind === "merge_double_text") {
      mergePromptReplyId = await appendClarifyDoubleTextInTx(trx, {
        sessionId: plan.sessionOp.sessionId,
        step: plan.sessionOp.step,
        questionKey: plan.sessionOp.questionKey,
        rawAnswerText: plan.sessionOp.rawAnswerText,
        sourceEventId: event.event_id,
        at: createdAtIso,
      });
      if (mergePromptReplyId) {
        const actionId = nextId();
        await trx
          .insertInto("persistence_events")
          .values({
            event_id: event.event_id,
            dedupe_key: event.dedupe_key,
            environment: event.environment,
            inbox_id: event.inbox_id,
            worker_ref: event.worker_ref,
            conversation_id: event.conversation_id,
            envelope: JSON.stringify(toNormalizedEvent(event)),
          })
          .execute();

        await trx
          .insertInto("persistence_decisions")
          .values({
            action_id: actionId,
            event_id: event.event_id,
            envelope: JSON.stringify({
              action_id: actionId,
              event_id: event.event_id,
              conversation_id: event.conversation_id,
              source: "rules",
              kind: "no_action",
              validation: { result: "accepted", reasons: [] },
              created_at: createdAtIso,
            }),
          })
          .execute();

        const receipt = toDurableReceipt(event, {
          status: "committed",
          event_id: event.event_id,
          action_id: actionId,
          effect: { kind: "reply", id: mergePromptReplyId },
        });
        if (onBeforeCommit) {
          await onBeforeCommit(trx, {
            event,
            receipt,
            input: sinkInput,
            transcriptRedactionOverride: null,
          });
        }
        return { receipt };
      }
    }

    if (controlBlocked || plan.kind === "merge_double_text") {
      const actionId = nextId();
      await trx
        .insertInto("persistence_events")
        .values({
          event_id: event.event_id,
          dedupe_key: event.dedupe_key,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
          conversation_id: event.conversation_id,
          envelope: JSON.stringify(toNormalizedEvent(event)),
        })
        .execute();

      // For takeover-raced double-text, converge onto the existing open/claimed case (preferring SUP-11)
      // so the worker message attaches to staff's case without opening a duplicate.
      const existingOpenCase =
        plan.kind === "merge_double_text" && conv.automation_state === "human"
          ? await trx
              .selectFrom("persistence_cases")
              .selectAll()
              .where("conversation_id", "=", event.conversation_id)
              .where("state", "<>", "resolved")
              .orderBy(sql`CASE WHEN sup_id = 'SUP-11' THEN 0 ELSE 1 END`, "asc")
              .orderBy("created_at", "desc")
              .forUpdate()
              .executeTakeFirst()
          : await trx
              .selectFrom("persistence_cases")
              .selectAll()
              .where("conversation_id", "=", event.conversation_id)
              .where("sup_id", "=", "SUP-11")
              .where("state", "<>", "resolved")
              .forUpdate()
              .executeTakeFirst();

      await trx
        .insertInto("persistence_decisions")
        .values({
          action_id: actionId,
          event_id: event.event_id,
          envelope: JSON.stringify({
            action_id: actionId,
            event_id: event.event_id,
            conversation_id: event.conversation_id,
            source: "rules",
            kind: "create_case",
            case: {
              sup_id: existingOpenCase ? existingOpenCase.sup_id : "SUP-11",
              queue: existingOpenCase ? existingOpenCase.queue : "intake",
              severity: existingOpenCase ? existingOpenCase.severity : "routine",
              summary: "Fictional intake review",
            },
            validation: { result: "accepted", reasons: [] },
            created_at: createdAtIso,
          }),
        })
        .execute();

      let targetCaseId: string;
      let converged = false;
      if (existingOpenCase) {
        converged = true;
        targetCaseId = existingOpenCase.case_id;
        const existingEnv = existingOpenCase.envelope as unknown as CaseEnvelopeRecord;
        const prevSources = Array.isArray(existingEnv.source_event_ids) ? existingEnv.source_event_ids : [];
        const nextSources = prevSources.includes(event.event_id)
          ? prevSources
          : [...prevSources, event.event_id];
        await trx
          .updateTable("persistence_cases")
          .set({
            envelope: JSON.stringify({ ...existingEnv, source_event_ids: nextSources }),
            updated_at: event.received_at,
          })
          .where("case_id", "=", targetCaseId)
          .execute();
      } else {
        targetCaseId = nextId();
        const caseRecord: CaseEnvelopeRecord = {
          case_id: targetCaseId,
          conversation_id: event.conversation_id,
          source_event_ids: [event.event_id],
          sup_id: "SUP-11",
          queue: "intake",
          visibility: "queue",
          severity: "routine",
          state: "open",
          assignee: null,
          version: 0,
          next_update_due: null,
          outcome: null,
          reopen_count: 0,
          history: [{ from: "none", to: "open", actor: "system", at: createdAtIso }],
          created_at: createdAtIso,
        };
        await trx
          .insertInto("persistence_cases")
          .values({
            case_id: targetCaseId,
            conversation_id: event.conversation_id,
            environment: event.environment,
            inbox_id: event.inbox_id,
            worker_ref: event.worker_ref,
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
            created_at: createdAtIso,
            updated_at: createdAtIso,
          })
          .execute();
        await trx
          .insertInto("persistence_effects")
          .values({
            event_id: event.event_id,
            action_id: actionId,
            kind: "case",
            effect_id: targetCaseId,
            idempotency_key: null,
            envelope: JSON.stringify(caseRecord),
          })
          .execute();
      }

      await trx
        .insertInto("persistence_case_events")
        .values({
          event_id: event.event_id,
          case_id: targetCaseId,
          conversation_id: event.conversation_id,
          environment: event.environment,
          inbox_id: event.inbox_id,
          worker_ref: event.worker_ref,
          action_id: actionId,
          created_at: createdAtIso,
        })
        .execute();

      // Stop any active intake session (linking pre-case session to the downgraded/converged case).
      const stopStatus = conv.automation_state === "human" ? "stopped_by_takeover" : "preempted_by_policy";
      if (
        plan.sessionOp.kind === "complete_faq" ||
        plan.sessionOp.kind === "complete_case" ||
        plan.sessionOp.kind === "merge_double_text"
      ) {
        await finalizeSessionToCaseInTx(trx, {
          sessionId: plan.sessionOp.sessionId,
          status: stopStatus,
          caseIdToLink: targetCaseId,
          at: createdAtIso,
        });
      } else if (plan.sessionOp.kind === "start_clarify" && plan.sessionOp.priorClose) {
        await applyPriorCloseInTx(trx, {
          priorClose: plan.sessionOp.priorClose,
          conversationId: event.conversation_id,
          at: createdAtIso,
        });
      } else {
        await stopActiveIntakeForConversationInTx(trx, {
          conversationId: event.conversation_id,
          status: stopStatus,
          at: createdAtIso,
        });
      }

      const downgradedTrace: PendingTraceSpec | undefined =
        plan.kind !== "merge_double_text" && plan.trace
          ? {
              ...plan.trace,
              applied: false,
              appliedFaq: false,
              fallback: true,
              finalOutcome: `${plan.trace.mode}:takeover_or_killswitch`,
              errorCode: "takeover_or_killswitch",
            }
          : undefined;
      if (downgradedTrace) {
        await insertLlmUnderstandingTraceInTx(
          trx,
          toTraceRecord(downgradedTrace, {
            traceId: nextId(),
            event,
            caseId: targetCaseId,
            createdAt: createdAtIso,
          }),
        );
      }

      const full: MultiEffectReceipt = {
        status: "committed",
        converged,
        event_id: event.event_id,
        action_id: actionId,
        effect: { kind: "case", id: targetCaseId },
        effects: [{ kind: "case", id: targetCaseId }],
      };
      const receipt = toDurableReceipt(event, full);
      if (onBeforeCommit) {
        await onBeforeCommit(trx, {
          event,
          receipt,
          input: sinkInput,
          transcriptRedactionOverride: null,
        });
      }
      return { receipt, full, finalTrace: downgradedTrace };
    }

    // 4. Close any expired/resolved prior active session BEFORE inserting events/effects/new session
    //    (preserves strict global lock order: controls -> conversations -> cases -> sessions -> effects).
    if (plan.sessionOp.kind === "start_clarify" && plan.sessionOp.priorClose) {
      await applyPriorCloseInTx(trx, {
        priorClose: plan.sessionOp.priorClose,
        conversationId: event.conversation_id,
        at: createdAtIso,
      });
    } else if (
      plan.sessionOp.kind === "complete_case" &&
      plan.sessionOp.status === "timed_out" &&
      plan.sessionOp.isPrecase
    ) {
      await applyPriorCloseInTx(trx, {
        priorClose: {
          sessionId: plan.sessionOp.sessionId,
          status: "timed_out",
          isPrecase: true,
        },
        conversationId: event.conversation_id,
        at: createdAtIso,
      });
    }

    // 4. Normal locked commit for serve_faq or ask_clarify (0 cases created!).
    const actionId = nextId();
    const replyId = nextId();
    let outboundText = plan.kind === "serve_faq" ? plan.card.text : plan.replyText;

    if (firstContactDisclosureText?.trim() && !conv.first_contact_disclosed_at) {
      const combined = `${firstContactDisclosureText.trim()}\n\n${outboundText}`.trim();
      if (Array.from(combined).length > 1000) {
        throw new PersistenceRejected("references");
      }
      outboundText = combined;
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
      .insertInto("persistence_events")
      .values({
        event_id: event.event_id,
        dedupe_key: event.dedupe_key,
        environment: event.environment,
        inbox_id: event.inbox_id,
        worker_ref: event.worker_ref,
        conversation_id: event.conversation_id,
        envelope: JSON.stringify(toNormalizedEvent(event)),
      })
      .execute();

    const decisionEnvelope =
      plan.kind === "serve_faq"
        ? {
            action_id: actionId,
            event_id: event.event_id,
            conversation_id: event.conversation_id,
            source: plan.source,
            ...(plan.model ? { model: plan.model } : {}),
            kind: "answer_faq",
            faq_ref: {
              card_id: plan.card.card_id,
              version: plan.card.version,
              locale: plan.card.locale,
            },
            text: outboundText,
            validation: { result: "accepted", reasons: [] },
            created_at: createdAtIso,
          }
        : {
            action_id: actionId,
            event_id: event.event_id,
            conversation_id: event.conversation_id,
            source: plan.source,
            ...(plan.model ? { model: plan.model } : {}),
            kind: "ask_follow_up",
            text: outboundText,
            validation: { result: "accepted", reasons: [] },
            created_at: createdAtIso,
          };

    await trx
      .insertInto("persistence_decisions")
      .values({
        action_id: actionId,
        event_id: event.event_id,
        envelope: JSON.stringify(decisionEnvelope),
      })
      .execute();

    const replyKind = plan.kind === "serve_faq" ? "faq" : "follow_up";
    const replyEnvelope = {
      reply_id: replyId,
      conversation_id: event.conversation_id,
      source_event_id: event.event_id,
      action_id: actionId,
      idempotency_key: `${event.dedupe_key}:${replyKind}`,
      kind: replyKind,
      faq:
        plan.kind === "serve_faq"
          ? {
              card_id: plan.card.card_id,
              version: plan.card.version,
              locale: plan.card.locale,
            }
          : null,
      actor: "system",
      state: "pending",
      provider_message_id: null,
      history: [{ state: "pending", source: "core", at: createdAtIso }],
      created_at: createdAtIso,
    };

    await trx
      .insertInto("persistence_effects")
      .values({
        event_id: event.event_id,
        action_id: actionId,
        kind: "reply",
        effect_id: replyId,
        idempotency_key: replyEnvelope.idempotency_key,
        envelope: JSON.stringify(replyEnvelope),
      })
      .execute();
    if (plan.kind === "serve_faq" && faqCheckpoint) {
      await faqCheckpoint("after_faq_effect");
    }

    // Apply session operation under lock (lock order: controls -> conv -> session).
    if (plan.sessionOp.kind === "start_clarify") {
      await startIntakeSessionInTx(trx, {
        caseId: null,
        conversationId: event.conversation_id,
        environment: event.environment,
        topic: plan.sessionOp.card.topic,
        cardId: plan.sessionOp.card.card_id,
        mode: "clarify_for_faq",
        initialTextRedacted: plan.sessionOp.initialTextRedacted,
        maxSteps: 1,
        lastPromptEventId: event.event_id,
        expiresAt: plan.sessionOp.expiresAt.toISOString(),
        at: createdAtIso,
      });
    } else if (plan.sessionOp.kind === "complete_faq") {
      await completeIntakeWithResolvedFaqInTx(trx, {
        sessionId: plan.sessionOp.sessionId,
        answeredStep: plan.sessionOp.answeredStep,
        questionKey: plan.sessionOp.questionKey,
        rawAnswerText: plan.sessionOp.rawAnswerText,
        sourceEventId: event.event_id,
        resolvedFaqCardId: plan.sessionOp.resolvedFaqCardId,
        at: createdAtIso,
      });
    } else if (
      plan.sessionOp.kind === "complete_case" &&
      !(plan.sessionOp.status === "timed_out" && plan.sessionOp.isPrecase)
    ) {
      await finalizeSessionToCaseInTx(trx, {
        sessionId: plan.sessionOp.sessionId,
        status: plan.sessionOp.status,
        caseIdToLink: null,
        at: createdAtIso,
      });
    }

    if (plan.trace) {
      await insertLlmUnderstandingTraceInTx(
        trx,
        toTraceRecord(plan.trace, {
          traceId: nextId(),
          event,
          caseId: null,
          createdAt: createdAtIso,
        }),
      );
    }

    const receipt = toDurableReceipt(event, {
      status: "committed",
      event_id: event.event_id,
      action_id: actionId,
      effect: { kind: "reply", id: replyId },
    });
    if (onBeforeCommit) {
      await onBeforeCommit(trx, {
        event,
        receipt,
        input: sinkInput,
        transcriptRedactionOverride: null,
      });
    }
    return { receipt, finalTrace: plan.trace };
  });
}

async function applyCaseSessionOpInTx(
  trx: Transaction<PersistenceDatabase>,
  input: {
    sessionOp: SessionOp;
    event: InboundEvent;
    caseId: string;
    converged: boolean;
    lockedGlobalAuto: boolean;
    lockedAutomationState: "auto" | "human";
    createdAtIso: string;
  },
): Promise<void> {
  const { sessionOp, event, caseId, converged, lockedGlobalAuto, lockedAutomationState, createdAtIso } = input;
  const blocked = !lockedGlobalAuto || lockedAutomationState === "human";
  const stopStatus = lockedAutomationState === "human" ? "stopped_by_takeover" : "preempted_by_policy";

  if (blocked) {
    if (
      sessionOp.kind === "complete_case" ||
      sessionOp.kind === "advance_post_case" ||
      sessionOp.kind === "merge_double_text"
    ) {
      await finalizeSessionToCaseInTx(trx, {
        sessionId: sessionOp.sessionId,
        status: stopStatus,
        caseIdToLink: caseId,
        at: createdAtIso,
      });
    } else {
      await stopActiveIntakeForConversationInTx(trx, {
        conversationId: event.conversation_id,
        status: stopStatus,
        at: createdAtIso,
      });
    }
    return;
  }

  switch (sessionOp.kind) {
    case "none":
    case "start_clarify":
    case "complete_faq":
      return;
    case "start_post_case":
      if (sessionOp.priorClose) {
        await applyPriorCloseInTx(trx, {
          priorClose: sessionOp.priorClose,
          conversationId: event.conversation_id,
          excludeLinkCaseId: !converged ? caseId : null,
          at: createdAtIso,
        });
      }
      if (!converged) {
        await startIntakeSessionInTx(trx, {
          caseId,
          conversationId: event.conversation_id,
          environment: event.environment,
          topic: sessionOp.card.topic,
          cardId: sessionOp.card.card_id,
          mode: "post_case_triage",
          maxSteps: sessionOp.maxSteps,
          lastPromptEventId: event.event_id,
          expiresAt: sessionOp.expiresAt.toISOString(),
          at: createdAtIso,
        });
      }
      return;
    case "complete_case":
      if (sessionOp.status === "timed_out" && sessionOp.isPrecase) {
        await applyPriorCloseInTx(trx, {
          priorClose: {
            sessionId: sessionOp.sessionId,
            status: "timed_out",
            isPrecase: true,
          },
          conversationId: event.conversation_id,
          at: createdAtIso,
        });
        return;
      }
      await finalizeSessionToCaseInTx(trx, {
        sessionId: sessionOp.sessionId,
        status: sessionOp.status,
        caseIdToLink: sessionOp.linkCase ? caseId : null,
        recordAnswer: sessionOp.recordAnswer
          ? { ...sessionOp.recordAnswer, sourceEventId: event.event_id }
          : undefined,
        at: createdAtIso,
      });
      return;
    case "advance_post_case":
      await recordIntakeAnswerAndAdvanceInTx(trx, {
        sessionId: sessionOp.sessionId,
        answeredStep: sessionOp.answeredStep,
        questionKey: sessionOp.questionKey,
        rawAnswerText: sessionOp.rawAnswerText,
        sourceEventId: event.event_id,
        nextStatus: "active",
        nextStep: sessionOp.nextStep,
        nextExpiresAt: sessionOp.nextExpiresAt.toISOString(),
        lastPromptEventId: event.event_id,
        at: createdAtIso,
      });
      return;
    case "merge_double_text":
      await mergeDoubleTextAnswerInTx(trx, {
        sessionId: sessionOp.sessionId,
        step: sessionOp.step,
        questionKey: sessionOp.questionKey,
        rawAnswerText: sessionOp.rawAnswerText,
        sourceEventId: event.event_id,
        at: createdAtIso,
      });
      return;
  }
}

/**
 * Looks up whether this conversation has any recent unsolved FAQ reply within the last 5 minutes
 * (pending/sending/accepted/sent/delivered/read/unknown; excluding suppressed/failed and excluding
 * FAQs followed by a durable desk_telegram_updates callback_solved receipt).
 * Uses a to_regclass('public.desk_telegram_updates') guard so non-Telegram DBs stay unaffected.
 * Returns strictly opaque { previous_bot_card_id, previous_bot_topic } (zero raw worker text).
 */
async function findRecentUnsolvedFaqContext(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    conversationId: string;
    dedupeKey: string;
    now: Date;
    activeCards: readonly RoutingCard[];
  },
): Promise<RecentFaqContext | null> {
  const cutoffIso = new Date(input.now.getTime() - RECENT_FAQ_CONTEXT_WINDOW_MS).toISOString();
  const faqRes = await sql<{ card_id: string | null; created_at: string | null }>`
    SELECT pe.envelope->'faq'->>'card_id' AS card_id,
           pe.envelope->>'created_at' AS created_at
    FROM persistence_effects pe
    JOIN persistence_events ev ON ev.event_id = pe.event_id
    WHERE ev.environment = ${input.environment}
      AND ev.inbox_id = ${input.inboxId}
      AND ev.conversation_id = ${input.conversationId}
      AND ev.dedupe_key <> ${input.dedupeKey}
      AND pe.kind = 'reply'
      AND pe.envelope->>'kind' = 'faq'
      AND COALESCE(pe.envelope->'faq'->>'card_id', '') <> 'FAQ-WELCOME'
      AND pe.envelope->>'state' IN ('pending', 'sending', 'accepted', 'sent', 'delivered', 'read', 'unknown')
      AND pe.envelope->>'created_at' IS NOT NULL
      AND (pe.envelope->>'created_at')::timestamptz >= ${cutoffIso}::timestamptz
      AND (pe.envelope->>'created_at')::timestamptz <= ${input.now.toISOString()}::timestamptz
    ORDER BY (pe.envelope->>'created_at')::timestamptz DESC
    LIMIT 1
  `.execute(db);

  const row = faqRes.rows[0];
  if (!row?.card_id || !row.created_at) return null;

  const hasTgUpdates = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.desk_telegram_updates') IS NOT NULL AS exists
  `.execute(db);
  if (hasTgUpdates.rows[0]?.exists) {
    const solvedRes = await sql<{ exists: boolean }>`
      SELECT EXISTS (
        SELECT 1
        FROM desk_telegram_updates
        WHERE environment = ${input.environment}
          AND inbox_id = ${input.inboxId}
          AND conversation_id = ${input.conversationId}
          AND effect_kind = 'callback_solved'
          AND received_at >= ${row.created_at}::timestamptz
      ) AS exists
    `.execute(db);
    if (solvedRes.rows[0]?.exists) {
      return null;
    }
  }

  const matchedCard = input.activeCards.find((c) => c.card_id === row.card_id);
  const allowedTopics = matchedCard ? getAllowedTopicsForIntent(matchedCard.intent) : null;
  const previousTopic: ClassifierTopic = allowedTopics?.[0] ?? "other";
  return {
    previous_bot_card_id: row.card_id,
    previous_bot_topic: previousTopic,
  };
}

export function createStage1InboundSink(
  deps: Stage1InboundSinkDeps,
): (input: InboundSinkInput) => Promise<DurableReceipt | null> {
  const now = deps.now ?? (() => new Date());
  const nextId = deps.nextId ?? randomUUID;

  return async function stage1InboundSink(sinkInput): Promise<DurableReceipt | null> {
    const { event, transcript } = sinkInput;

    // 1. Historical replay check BEFORE current routing context / automation_state (I1).
    const historical = await resolveHistoricalReplay(deps.db, event);
    if (historical) {
      deps.onReceipt?.(historical.receipt, historical.full);
      return historical.receipt;
    }

    const externalContext = await deps.resolveContext(event);
    const globalAutomationEnabled = await isAutomationEnabled(deps.db, event.environment);
    const existingConv = await deps.db
      .selectFrom("persistence_conversations")
      .select(["automation_state"])
      .where("conversation_id", "=", event.conversation_id)
      .executeTakeFirst();
    const convAutomationState: "auto" | "human" =
      existingConv?.automation_state === "human" ? "human" : "auto";

    const normalizedContext = externalContext
      ? {
          ...externalContext,
          firstContact: deps.firstContactDisclosureText ? false : externalContext.firstContact,
        }
      : undefined;

    const currentNow = now();
    const createdAtIso = currentNow.toISOString();
    const intakeEnabled = deps.intakeEnabled === true;
    const cls = deps.classifier;
    const classifierMode: ClassifierMode = cls?.mode ?? "off";
    const hasClassifierProvider = Boolean(cls && cls.mode !== "off" && cls.provider);

    // Always inspect active intake session (even if intakeEnabled was rolled back to false mid-session!).
    const activeSession = await getActiveIntakeSessionForConversation(deps.db, event.conversation_id);
    const activeCards = deps.loadCards ? await deps.loadCards(event.environment) : deps.cards;
    const recentFaqContext =
      globalAutomationEnabled && convAutomationState === "auto"
        ? await findRecentUnsolvedFaqContext(deps.db, {
            environment: event.environment,
            inboxId: event.inbox_id,
            conversationId: event.conversation_id,
            dedupeKey: event.dedupe_key,
            now: currentNow,
            activeCards,
          })
        : null;

    // 2. ONE central pure deterministic gate (identical for Turn 1 and Turn 2).
    // If a Telegram reply-keyboard button provided canonical routingText, route using it while
    // keeping transcript.body verbatim in desk_transcripts (typed/button equivalence + verbatim Desk history).
    const routingInputText = (sinkInput as TelegramInboundSinkInput).routingText ?? transcript?.body ?? "";
    const det = evaluateDeterministicStage({
      event: toNormalizedEvent(event),
      rawText: routingInputText,
      context: normalizedContext,
      cards: activeCards,
      globalAutomationEnabled,
      conversationAutomationState: convAutomationState,
      intakeEnabled,
      classifierMode,
      hasClassifierProvider,
      activeSession,
      recentFaqContext,
      now: currentNow,
      nextId,
    });

    // 3. Optional single Stage 2 classifier call (strictly outside DB tx, 0 retries) -> ONE pure post-model gate.
    let plan: InboundDecisionPlan;
    if (det.stage === "decided") {
      plan = det.plan;
    } else {
      const provider = cls!.provider!;
      const mode = cls!.mode as "shadow" | "on";
      const startedAtMs = Date.now();
      const guarded = await evaluateWithModelGuardrails(
        {
          raw_worker_text: det.combinedText,
          automation: "auto",
          kill_switch_enabled: true,
          environment: event.environment,
          attachment_present: event.attachment_present === true,
          message_type: event.message_type,
          locale_hint: typeof event.locale_hint === "string" ? event.locale_hint : null,
          approved_english_cards: activeCards,
          now: currentNow,
          ...(det.recentFaqContext ? { recent_faq_context: det.recentFaqContext } : {}),
          ...(typeof cls!.minConfidence === "number" ? { min_confidence: cls!.minConfidence } : {}),
        },
        provider,
      );
      const latencyMs = Math.max(0, Date.now() - startedAtMs);
      const providerErr = cls!.telemetry?.consumeLastProviderError() ?? null;
      const modelId = parseModelIdentity(provider.name);

      if (cls!.afterClassify) {
        await cls!.afterClassify();
      }

      const freshGlobalAutomationEnabled = await isAutomationEnabled(deps.db, event.environment);
      const latestConv = await deps.db
        .selectFrom("persistence_conversations")
        .select(["automation_state"])
        .where("conversation_id", "=", event.conversation_id)
        .executeTakeFirst();

      plan = evaluatePostModelStage({
        det,
        mode,
        modelId,
        guarded,
        errorCode: providerErr,
        latencyMs,
        freshGlobalAutomationEnabled,
        freshConversationAutomationState: latestConv?.automation_state ?? null,
        intakeEnabled,
        activeSession: det.activeClarifySession,
        now: currentNow,
      });
    }

    if (deps.beforeTxCommit) {
      await deps.beforeTxCommit();
    }

    // 4. ONE transactional commit path.
    if (
      plan.kind === "serve_faq" ||
      plan.kind === "ask_clarify" ||
      (plan.kind === "merge_double_text" && plan.convergeCaseId === null)
    ) {
      const committed = await commitReplyOrClarifyPlanAtomic({
        db: deps.db,
        event,
        sinkInput,
        plan,
        createdAtIso,
        nextId,
        firstContactDisclosureText: deps.firstContactDisclosureText,
        faqCheckpoint: deps.faqCheckpoint,
        onBeforeCommit: deps.onBeforeCommit,
      });
      recordClassifierObservability(cls, committed.finalTrace, currentNow);
      deps.onReceipt?.(committed.receipt, committed.full);
      return committed.receipt;
    }

    // Case-opening / case-converging plan (open_case or case-backed merge_double_text).
    const actionId = nextId();
    const openPlan = plan.kind === "open_case" ? plan : null;
    const notice = openPlan ? openPlan.notice : null;
    const acknowledgment: AcknowledgmentReplyRecord | undefined = notice
      ? {
          reply_id: nextId(),
          conversation_id: event.conversation_id,
          source_event_id: event.event_id,
          action_id: actionId,
          idempotency_key: `${event.dedupe_key}:${notice.kind}`,
          kind: notice.kind,
          faq: null,
          actor: "system",
          state: "pending",
          provider_message_id: null,
          history: [{ state: "pending", source: "core", at: createdAtIso }],
          created_at: createdAtIso,
        }
      : undefined;

    const intakeInput: Stage1CaseIntakeInput = {
      event: toNormalizedEvent(event),
      decision: {
        action_id: actionId,
        event_id: event.event_id,
        conversation_id: event.conversation_id,
        source: openPlan ? openPlan.source : "rules",
        ...(openPlan?.model ? { model: openPlan.model } : {}),
        kind: openPlan ? openPlan.decisionKind : "create_case",
        ...(notice ? { text: notice.text } : {}),
        case: {
          sup_id: plan.supId,
          queue: plan.queue,
          severity: plan.severity,
          summary: plan.summary,
        },
        validation: { result: "accepted", reasons: [] },
        created_at: createdAtIso,
      },
      caseRecord: {
        case_id: nextId(),
        conversation_id: event.conversation_id,
        source_event_ids: [event.event_id],
        sup_id: plan.supId,
        queue: plan.queue,
        severity: plan.severity,
        visibility: plan.visibility,
        state: "open",
        assignee: null,
        version: 0,
        next_update_due: openPlan ? openPlan.nextUpdateDue : null,
        outcome: null,
        reopen_count: 0,
        history: [{ from: "none", to: "open", actor: "system", at: createdAtIso }],
        created_at: createdAtIso,
      },
      acknowledgment,
      ...(plan.convergeCaseId ? { convergeCaseId: plan.convergeCaseId } : {}),
    };

    let observedTrace: PendingTraceSpec | undefined = openPlan ? openPlan.trace : undefined;

    const multi = await persistStage1CaseIntake(
      deps.db,
      intakeInput,
      deps.caseCheckpoint,
      async (trx, committed, lockedState) => {
        if (observedTrace) {
          const txBlocked =
            observedTrace.mode === "on" &&
            observedTrace.applied &&
            (!lockedState.globalAutomationEnabled || lockedState.automationState === "human");
          if (txBlocked) {
            observedTrace = {
              ...observedTrace,
              applied: false,
              appliedFaq: false,
              fallback: true,
              finalOutcome: `${observedTrace.mode}:takeover_or_killswitch`,
              errorCode: "takeover_or_killswitch",
            };
          }
          await insertLlmUnderstandingTraceInTx(
            trx,
            toTraceRecord(observedTrace, {
              traceId: nextId(),
              event,
              caseId: committed.effect.id,
              createdAt: createdAtIso,
            }),
          );
        }

        await applyCaseSessionOpInTx(trx, {
          sessionOp: plan.sessionOp,
          event,
          caseId: committed.effect.id,
          converged: committed.converged,
          lockedGlobalAuto: lockedState.globalAutomationEnabled,
          lockedAutomationState: lockedState.automationState,
          createdAtIso,
        });

        if (deps.onBeforeCommit) {
          await deps.onBeforeCommit(trx, {
            event,
            receipt: toDurableReceipt(event, committed),
            input: sinkInput,
            transcriptRedactionOverride: plan.transcriptRedactionOverride,
          });
        }
      },
      {
        firstContactDisclosureText: deps.firstContactDisclosureText,
        enforceControlsInTx: true,
      },
    );

    recordClassifierObservability(cls, observedTrace, currentNow);
    const receipt = toDurableReceipt(event, multi);
    deps.onReceipt?.(receipt, multi);
    return receipt;
  };
}

export function createStage1MetaIngress(
  config: MetaAdapterConfig,
  deps: Stage1MetaIngressDeps,
): (request: IngressRequest) => Promise<IngressResponse> {
  const inboundSink = createStage1InboundSink(deps);
  const statusSink = deps.statusSink ?? (async () => {});
  return createMetaIngress(config, {
    inboundSink,
    statusSink,
    diagnostics: deps.diagnostics,
    newEventId: deps.newEventId,
    now: deps.now,
  });
}

/**
 * Wires Telegram LIVE (test period) ingress through the exact same central decision gate
 * as Meta: approved FAQ matches produce 0 cases; clarifying intake uses pre-case follow_up.
 */
export function createStage1TelegramIngress(
  config: TelegramAdapterConfig,
  deps: Stage1TelegramIngressDeps,
): (request: TelegramWebhookRequest) => Promise<TelegramIngressResponse> {
  const inboundSink = createStage1InboundSink({
    db: deps.db,
    cards: deps.cards,
    loadCards: deps.loadCards,
    classifier: deps.classifier,
    intakeEnabled: deps.intakeEnabled,
    now: deps.now,
    nextId: deps.nextId,
    caseCheckpoint: deps.caseCheckpoint,
    faqCheckpoint: deps.faqCheckpoint,
    beforeTxCommit: deps.beforeTxCommit,
    onReceipt: deps.onReceipt,
    resolveContext: async (event) => {
      const ctx = await deps.resolveContext(event);
      if (!ctx) return undefined;
      return {
        ...ctx,
        firstContact: false,
      };
    },
    onBeforeCommit: async (trx, context) => {
      const { event, receipt, input } = context;
      const meta = (input as TelegramInboundSinkInput).telegramMeta;
      if (meta) {
        await saveTelegramRoute(trx, {
          environment: event.environment,
          inboxId: event.inbox_id,
          workerRef: event.worker_ref,
          conversationId: event.conversation_id,
          telegramChatId: meta.rawChatId,
          telegramUserId: meta.rawUserId,
        });
        await markTelegramDisclosed(trx, {
          environment: event.environment,
          inboxId: event.inbox_id,
          workerRef: event.worker_ref,
          conversationId: event.conversation_id,
          language: meta.locale,
          noticeKey: meta.disclosureNoticeKey,
          at: event.received_at,
        });
        await recordTelegramUpdateReceipt(trx, {
          environment: event.environment,
          inboxId: event.inbox_id,
          updateId: meta.updateId,
          receipt,
          at: event.received_at,
        });
      }
      if (deps.onBeforeCommit) {
        await deps.onBeforeCommit(trx, context);
      }
    },
  });
  return createTelegramIngress(config, {
    inboundSink,
    atomicIntakeTransaction: true,
    onTelegramRoute: deps.onTelegramRoute,
    getRouteState: deps.getRouteState,
    onRecordStartContact: deps.onRecordStartContact,
    onRecordStartUpdate: deps.onRecordStartUpdate,
    onMarkDisclosed: deps.onMarkDisclosed,
    claimDisclosureForSend: deps.claimDisclosureForSend,
    completeDisclosureClaim: deps.completeDisclosureClaim,
    onMarkDisclosureDelivered: deps.onMarkDisclosureDelivered,
    onMarkOptedOut: deps.onMarkOptedOut,
    sendBotNotice: deps.sendBotNotice,
    getUpdateReceipt: deps.getUpdateReceipt,
    recordUpdateReceipt: deps.recordUpdateReceipt,
    onStoreTranscript: deps.onStoreTranscript,
    onTranscript: deps.onTranscript,
    conversationLock: deps.conversationLock,
    onRateLimited: deps.onRateLimited,
    rateLimiter: deps.rateLimiter,
    callbackTtlSeconds: deps.callbackTtlSeconds,
    hasCallbackDedupeReceipt: deps.hasCallbackDedupeReceipt,
    recordCallbackReceipt: deps.recordCallbackReceipt,
    getAutomationControlState: deps.getAutomationControlState,
    getCallbackFreshnessState: deps.getCallbackFreshnessState,
    cancelPrecaseClarifySession: deps.cancelPrecaseClarifySession,
    hasActiveClarifySession: deps.hasActiveClarifySession,
    getConversationStatusSummary: deps.getConversationStatusSummary,
    doubleTapWindowMs: deps.doubleTapWindowMs,
    answerCallbackQuery: deps.answerCallbackQuery,
    clearInlineKeyboard: deps.clearInlineKeyboard,
    editMessageSelected: deps.editMessageSelected,
    newEventId: deps.newEventId,
    now: deps.now,
  });
}
