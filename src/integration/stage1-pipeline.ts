// Slice S2/S3 authorized integration path: connects ENG-01 createMetaIngress through
// ENG-02 routeInbound into Stage 1 PostgreSQL persistence:
//   - Enforces persisted persistence_conversations.automation_state ('human' overrides stale external 'auto').
//   - Stores payroll acknowledgment content in decision.text (keeping reply envelope 100% compliant
//     with frozen contracts/reply.schema.json which has additionalProperties: false).
//   - Persists FAQ replies AND last_inbound_at atomically in ONE PostgreSQL transaction.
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
  type ModelProvider,
} from "../core/ai/model-provider.ts";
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
  evaluateActiveIntakeTurn,
  evaluateTurn1ClarifyingIntake,
  evaluateTurn1Intake,
} from "../core/intake/intake-machine.ts";
import {
  completeIntakeWithResolvedFaqInTx,
  getActiveIntakeSessionForConversation,
  mergeDoubleTextAnswerInTx,
  recordIntakeAnswerAndAdvanceInTx,
  startIntakeSessionInTx,
  stopIntakeSessionByIdInTx,
} from "../core/intake/intake-store.ts";
import {
  selectCaseWorkerNotice,
  SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../core/policy/policy-engine.ts";
import type { CaseQueue, CaseSeverity, Environment, PersistenceDatabase } from "../core/persistence/database.ts";
import {
  PersistenceRejected,
  type NormalizedEvent,
  type PersistInput,
  type PersistReceipt,
} from "../core/persistence/persist.ts";
import { routeInbound, type RoutingCard } from "../core/routing/route.ts";
import type { RoutingContext } from "./inbound-pipeline.ts";

export { SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT, SYNTHETIC_PAYROLL_ACK_TEXT };

export type FaqIntakeCheckpoint = (stage: "after_faq_effect" | "after_timestamp") => void | Promise<void>;

export interface Stage1ClassifierOption {
  mode: ClassifierMode;
  provider?: ModelProvider | null;
  telemetry?: ClassifierTelemetry;
  onClassifierEvent?: (event: ClassifierLogEvent) => void;
  /** Optional test hook invoked immediately after classifier evaluation and before DB persistence. */
  afterClassify?: () => void | Promise<void>;
}

export interface Stage1InboundSinkDeps {
  db: Kysely<PersistenceDatabase>;
  cards: readonly RoutingCard[];
  /** Optional dynamic environment-scoped FAQ loader (e.g. PostgreSQL faq_cards). */
  loadCards?: (environment: Environment) => Promise<readonly RoutingCard[]>;
  resolveContext: (event: InboundEvent) => RoutingContext | Promise<RoutingContext | undefined> | undefined;
  /** Optional Stage 2 classifier configuration (WO-6). Strictly OFF unless mode is "shadow" or "on" with a provider. */
  classifier?: Stage1ClassifierOption;
  /** Optional Spec Kit 001 worker intake conversation flag (default false = OFF per ID-8). */
  intakeEnabled?: boolean;
  /** Optional approved first-contact disclosure text (FR-01). When set, prepended once atomically on first reply. */
  firstContactDisclosureText?: string;
  now?: () => Date;
  nextId?: () => string;
  caseCheckpoint?: CaseIntakeCheckpoint;
  faqCheckpoint?: FaqIntakeCheckpoint;
  /** Optional transactional hook executed INSIDE the intake PostgreSQL transaction right before commit. */
  onBeforeCommit?: (
    trx: Transaction<PersistenceDatabase>,
    context: { event: InboundEvent; receipt: DurableReceipt; input: InboundSinkInput },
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

/**
 * Atomically persists an approved FAQ reply intent AND updates last_inbound_at in one
 * PostgreSQL transaction, enforcing persisted conversation automation_state under FOR UPDATE.
 */
async function persistStage1FaqAtomic(
  db: Kysely<PersistenceDatabase>,
  input: PersistInput,
  options: {
    checkpoint?: FaqIntakeCheckpoint;
    firstContactDisclosureText?: string;
    onBeforeCommit?: (trx: Transaction<PersistenceDatabase>, receipt: PersistReceipt) => Promise<void>;
  } = {},
): Promise<PersistReceipt> {
  const { checkpoint, firstContactDisclosureText, onBeforeCommit } = options;
  const { event, decision, effect } = input;
  if (effect.kind !== "reply" || decision.kind !== "answer_faq") {
    throw new PersistenceRejected("references");
  }

  return db.transaction().execute(async (trx) => {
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

    // Global lock order: persistence_controls (FOR SHARE) -> persistence_conversations (FOR UPDATE) -> effects.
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
      if (ctrlRow.rows[0]?.automation_enabled !== true) {
        throw new PersistenceRejected("scope");
      }
    }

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

    // Dedupe replay check (does NOT advance last_inbound_at).
    const existingEvent = await trx
      .selectFrom("persistence_events")
      .selectAll()
      .where("dedupe_key", "=", event.dedupe_key)
      .executeTakeFirst();
    if (existingEvent) {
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
      const origEffect = await trx
        .selectFrom("persistence_effects")
        .select(["kind", "effect_id"])
        .where("event_id", "=", existingEvent.event_id)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow();
      return {
        status: "replay",
        event_id: existingEvent.event_id,
        action_id: origDecision.action_id,
        effect: { kind: origEffect.kind, id: origEffect.effect_id },
      };
    }

    // Re-check durable automation_state under FOR UPDATE so a concurrent takeover cannot be bypassed.
    if (conv.automation_state === "human") {
      throw new PersistenceRejected("scope");
    }

    await sql`
      UPDATE persistence_conversations
      SET last_inbound_at = GREATEST(COALESCE(last_inbound_at, ${event.received_at}::timestamptz), ${event.received_at}::timestamptz)
      WHERE conversation_id = ${event.conversation_id}
    `.execute(trx);
    if (checkpoint) await checkpoint("after_timestamp");

    // S6 (FR-01): Atomic first-contact disclosure — prepend once when first_contact_disclosed_at IS NULL.
    let finalDecision = decision;
    if (firstContactDisclosureText?.trim() && !conv.first_contact_disclosed_at) {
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

    await trx
      .insertInto("persistence_decisions")
      .values({
        action_id: finalDecision.action_id,
        event_id: event.event_id,
        envelope: JSON.stringify(finalDecision),
      })
      .execute();

    await trx
      .insertInto("persistence_effects")
      .values({
        event_id: event.event_id,
        action_id: decision.action_id,
        kind: "reply",
        effect_id: effect.value.reply_id,
        idempotency_key: effect.value.idempotency_key,
        envelope: JSON.stringify(effect.value),
      })
      .execute();
    if (checkpoint) await checkpoint("after_faq_effect");

    const committedReceipt: PersistReceipt = {
      status: "committed",
      event_id: event.event_id,
      action_id: decision.action_id,
      effect: { kind: "reply", id: effect.value.reply_id },
    };
    if (onBeforeCommit) {
      await onBeforeCommit(trx, committedReceipt);
    }
    return committedReceipt;
  });
}

/**
 * Resolves any previously committed inbound event by dedupe_key BEFORE applying current
 * routing context or automation_state. Guarantees historical replays across automation
 * transitions (e.g., FAQ replay after human takeover, case replay after handback, or
 * replay after restart) return exact original stored IDs with zero new rows and no
 * last_inbound_at advancement.
 */
async function resolveHistoricalReplay(
  db: Kysely<PersistenceDatabase>,
  event: InboundEvent,
): Promise<{ receipt: DurableReceipt; full?: MultiEffectReceipt } | null> {
  const existingEvent = await db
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

  const origDecision = await db
    .selectFrom("persistence_decisions")
    .select(["action_id"])
    .where("event_id", "=", existingEvent.event_id)
    .executeTakeFirstOrThrow();

  const caseLink = await db
    .selectFrom("persistence_case_events")
    .select(["case_id"])
    .where("event_id", "=", existingEvent.event_id)
    .executeTakeFirst();

  if (caseLink) {
    const effectRows = await db
      .selectFrom("persistence_effects")
      .select(["kind", "effect_id"])
      .where("event_id", "=", existingEvent.event_id)
      .orderBy("kind", "asc")
      .execute();

    const hasCreatedCaseEffect = effectRows.some((r) => r.kind === "case");
    const effects: Array<{ kind: "case" | "reply"; id: string }> = [{ kind: "case", id: caseLink.case_id }];
    for (const row of effectRows) {
      if (row.kind === "reply") {
        effects.push({ kind: "reply", id: row.effect_id });
      }
    }

    const full: MultiEffectReceipt = {
      status: "replay",
      converged: !hasCreatedCaseEffect,
      event_id: existingEvent.event_id,
      action_id: origDecision.action_id,
      effect: { kind: "case", id: caseLink.case_id },
      effects,
    };
    const receipt: DurableReceipt = {
      status: "replay",
      dedupe_key: event.dedupe_key,
      environment: event.environment,
      inbox_id: event.inbox_id,
      worker_ref: event.worker_ref,
      conversation_id: event.conversation_id,
      event_id: full.event_id,
      action_id: full.action_id,
      effect: full.effect,
    };
    return { receipt, full };
  }

  const origEffect = await db
    .selectFrom("persistence_effects")
    .select(["kind", "effect_id"])
    .where("event_id", "=", existingEvent.event_id)
    .orderBy("kind", "asc")
    .executeTakeFirstOrThrow();

  const receipt: DurableReceipt = {
    status: "replay",
    dedupe_key: event.dedupe_key,
    environment: event.environment,
    inbox_id: event.inbox_id,
    worker_ref: event.worker_ref,
    conversation_id: event.conversation_id,
    event_id: existingEvent.event_id,
    action_id: origDecision.action_id,
    effect: { kind: origEffect.kind, id: origEffect.effect_id },
  };
  return { receipt };
}

export function createStage1InboundSink(
  deps: Stage1InboundSinkDeps,
): (input: InboundSinkInput) => Promise<DurableReceipt | null> {
  const now = deps.now ?? (() => new Date());
  const nextId = deps.nextId ?? randomUUID;

  return async function stage1InboundSink(sinkInput): Promise<DurableReceipt | null> {
    const { event, transcript } = sinkInput;
    // 1. Resolve historical replay BEFORE applying current routing context or automation_state.
    const historical = await resolveHistoricalReplay(deps.db, event);
    if (historical) {
      deps.onReceipt?.(historical.receipt, historical.full);
      return historical.receipt;
    }

    const externalContext = await deps.resolveContext(event);

    // Enforce BOTH durable global kill switch (persistence_controls, fail-closed when row absent)
    // AND durable per-conversation takeover (persistence_conversations.automation_state).
    const globalAutomationEnabled = await isAutomationEnabled(deps.db, event.environment);
    const existingConv = await deps.db
      .selectFrom("persistence_conversations")
      .select(["automation_state"])
      .where("conversation_id", "=", event.conversation_id)
      .executeTakeFirst();

    const effectiveContext: RoutingContext | undefined = externalContext
      ? {
          ...externalContext,
          automation:
            !globalAutomationEnabled || existingConv?.automation_state === "human"
              ? "human"
              : externalContext.automation,
          // When approved firstContactDisclosureText is configured, routeInbound can match FAQ cards
          // for fresh conversations while persistStage1FaqAtomic atomically attaches & records disclosure.
          firstContact: deps.firstContactDisclosureText ? false : externalContext.firstContact,
        }
      : undefined;

    const currentNow = now();
    const intakeEnabled = deps.intakeEnabled === true;

    // Spec Kit 001 (default OFF per ID-8): check for an active worker intake session on this conversation.
    // Fixed pre-routing policy (safety, handoff, attachment, PII, sick, non-EN) ALWAYS preempts intake.
    let priorSessionClose: {
      sessionId: string;
      status: "timed_out" | "stopped_by_takeover" | "preempted_by_policy";
      reason?: string;
      caseSupId: string;
    } | null = null;

    if (intakeEnabled) {
      const activeIntake = await getActiveIntakeSessionForConversation(deps.db, event.conversation_id);
      if (activeIntake) {
        if (existingConv?.automation_state === "human" || activeIntake.caseState === "resolved") {
          priorSessionClose = {
            sessionId: activeIntake.session.session_id,
            status: "stopped_by_takeover",
            caseSupId: activeIntake.caseSupId,
          };
        } else {
          const turnDecision = evaluateActiveIntakeTurn({
            session: activeIntake.session,
            rawText: transcript?.body ?? "",
            attachmentPresent: event.attachment_present === true,
            messageType: typeof event.message_type === "string" ? event.message_type : undefined,
            localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
            contextLocale: externalContext?.locale ?? null,
            lastPromptStillPending: activeIntake.lastPromptStillPending,
            now: currentNow,
          });

          if (turnDecision.action === "expired") {
            priorSessionClose = {
              sessionId: activeIntake.session.session_id,
              status: "timed_out",
              caseSupId: activeIntake.caseSupId,
            };
          } else if (turnDecision.action === "preempt") {
            priorSessionClose = {
              sessionId: activeIntake.session.session_id,
              status: "preempted_by_policy",
              reason: turnDecision.reason,
              caseSupId: activeIntake.caseSupId,
            };
          } else {
            // Spec 003 Slice 3C: When active session is in clarify_for_faq mode, re-check
            // fixed rules first -> closed-list approved English FAQ cards on clarified context
            // before falling back to next clarifying question (max 2) or human case hold notice.
            let postIntakeTrace: LlmUnderstandingTraceRecord | null = null;
            if (
              activeIntake.session.mode === "clarify_for_faq" &&
              globalAutomationEnabled &&
              (turnDecision.action === "ask_next" || turnDecision.action === "complete")
            ) {
              const activeCards = deps.loadCards ? await deps.loadCards(event.environment) : deps.cards;
              const combinedClarifiedText = [
                ...activeIntake.priorAnswers,
                transcript?.body ?? "",
              ]
                .map((s) => s.trim())
                .filter(Boolean)
                .join(" ")
                .slice(0, 600);
              const recheckRouted = routeInbound({
                event: toNormalizedEvent(event),
                transcript: combinedClarifiedText,
                context: effectiveContext,
                cards: activeCards,
                now: currentNow,
                nextId,
              });

              let matchedFaqInput: PersistInput | null = null;
              let matchedCardId: string | null = null;

              if (
                recheckRouted.kind === "persistable" &&
                recheckRouted.input.effect.kind === "reply" &&
                recheckRouted.input.decision.kind === "answer_faq"
              ) {
                matchedFaqInput = recheckRouted.input;
                const faqRef = recheckRouted.input.decision.faq_ref as { card_id?: string } | undefined;
                matchedCardId = typeof faqRef?.card_id === "string" ? faqRef.card_id : null;
              } else if (
                recheckRouted.kind === "persistable" &&
                recheckRouted.unmatchedGenericIntake === true &&
                deps.classifier &&
                deps.classifier.mode !== "off" &&
                deps.classifier.provider
              ) {
                const recheckMode: "on" | "shadow" = deps.classifier.mode;
                const recheckProvider = deps.classifier.provider;
                const recheckCls = deps.classifier;
                const startedAtMs = Date.now();
                const guarded = await evaluateWithModelGuardrails(
                  {
                    raw_worker_text: combinedClarifiedText,
                    automation: "auto",
                    kill_switch_enabled: true,
                    environment: event.environment,
                    attachment_present: false,
                    message_type: event.message_type,
                    locale_hint: typeof event.locale_hint === "string" ? event.locale_hint : null,
                    approved_english_cards: activeCards,
                    now: currentNow,
                  },
                  recheckProvider,
                );
                const latencyMs = Math.max(0, Date.now() - startedAtMs);
                const providerErr = recheckCls.telemetry?.consumeLastProviderError() ?? null;
                const modelId = parseModelIdentity(recheckProvider.name);
                const guardedCls =
                  guarded.outcome === "accepted_faq" || guarded.outcome === "classified_case"
                    ? guarded.classification
                    : null;
                const errCode: ClassifierErrorCode | null =
                  guarded.outcome === "fallback_intake" ? (providerErr ?? guarded.reason) : null;
                const rawLabel =
                  guarded.outcome === "accepted_faq"
                    ? "accepted_faq"
                    : guarded.outcome === "classified_case"
                      ? `classified_case:${guarded.classification.type}`
                      : guarded.outcome === "fallback_intake"
                        ? `fallback_intake:${errCode ?? guarded.reason}`
                        : guarded.outcome;
                const outLabel = recheckMode === "shadow" ? `shadow:${rawLabel}` : rawLabel;

                const recheckGlobalOn = await isAutomationEnabled(deps.db, event.environment);
                const recheckConv = await deps.db
                  .selectFrom("persistence_conversations")
                  .select(["automation_state"])
                  .where("conversation_id", "=", event.conversation_id)
                  .executeTakeFirst();
                const allowModelFaq =
                  recheckMode === "on" &&
                  recheckGlobalOn &&
                  recheckConv?.automation_state !== "human";

                if (allowModelFaq && guarded.outcome === "accepted_faq") {
                  const faqRef = { card_id: guarded.card_id, version: guarded.card_version, locale: "en" };
                  const createdAtIso = currentNow.toISOString();
                  const faqActionId = nextId();
                  matchedCardId = guarded.card_id;
                  matchedFaqInput = {
                    event: toNormalizedEvent(event),
                    decision: {
                      schema_version: "1.0",
                      action_id: faqActionId,
                      event_id: event.event_id,
                      conversation_id: event.conversation_id,
                      source: "model",
                      model: modelId,
                      kind: "answer_faq",
                      faq_ref: faqRef,
                      text: guarded.send_text,
                      validation: { result: "accepted", reasons: [] },
                      created_at: createdAtIso,
                    },
                    effect: {
                      kind: "reply",
                      value: {
                        schema_version: "1.0",
                        reply_id: nextId(),
                        conversation_id: event.conversation_id,
                        source_event_id: event.event_id,
                        action_id: faqActionId,
                        idempotency_key: `${event.dedupe_key}:faq`,
                        kind: "faq",
                        faq: faqRef,
                        actor: "system",
                        state: "pending",
                        provider_message_id: null,
                        history: [{ state: "pending", source: "core", at: createdAtIso }],
                        created_at: createdAtIso,
                      },
                    },
                  };
                  postIntakeTrace = buildLlmUnderstandingTraceRecord({
                    traceId: nextId(),
                    eventId: event.event_id,
                    conversationId: event.conversation_id,
                    caseId: activeIntake.session.case_id,
                    environment: event.environment,
                    mode: "on",
                    stage: "post_intake_recheck",
                    provider: modelId.provider,
                    model: modelId.name,
                    classification: guardedCls,
                    applied: true,
                    finalOutcome: outLabel,
                    errorCode: null,
                    latencyMs,
                    createdAt: createdAtIso,
                  });
                } else {
                  postIntakeTrace = buildLlmUnderstandingTraceRecord({
                    traceId: nextId(),
                    eventId: event.event_id,
                    conversationId: event.conversation_id,
                    caseId: activeIntake.session.case_id,
                    environment: event.environment,
                    mode: recheckMode,
                    stage: "post_intake_recheck",
                    provider: modelId.provider,
                    model: modelId.name,
                    classification: guardedCls,
                    applied: false,
                    finalOutcome: outLabel,
                    errorCode: errCode,
                    latencyMs,
                    createdAt: currentNow.toISOString(),
                  });
                }
                recheckCls.telemetry?.record({
                  mode: recheckMode,
                  outcome: outLabel,
                  latencyMs,
                  errorCode: errCode,
                  at: currentNow,
                  appliedFaq: Boolean(matchedFaqInput),
                  fallback: guarded.outcome === "fallback_intake",
                });
              }

              if (matchedFaqInput && matchedCardId) {
                try {
                  const persistedFaq = await persistStage1FaqAtomic(deps.db, matchedFaqInput, {
                    checkpoint: deps.faqCheckpoint,
                    firstContactDisclosureText: deps.firstContactDisclosureText,
                    onBeforeCommit: async (trx, committed) => {
                      if (postIntakeTrace) {
                        await insertLlmUnderstandingTraceInTx(trx, postIntakeTrace);
                      }
                      await completeIntakeWithResolvedFaqInTx(trx, {
                        sessionId: activeIntake.session.session_id,
                        answeredStep: turnDecision.answeredStep,
                        questionKey: turnDecision.questionKey,
                        rawAnswerText: transcript?.body ?? "",
                        sourceEventId: event.event_id,
                        resolvedFaqCardId: matchedCardId!,
                        at: currentNow.toISOString(),
                      });
                      if (deps.onBeforeCommit) {
                        const txReceipt: DurableReceipt = {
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
                        await deps.onBeforeCommit(trx, { event, receipt: txReceipt, input: sinkInput });
                      }
                    },
                  });
                  const faqReceipt: DurableReceipt = {
                    status: persistedFaq.status,
                    dedupe_key: event.dedupe_key,
                    environment: event.environment,
                    inbox_id: event.inbox_id,
                    worker_ref: event.worker_ref,
                    conversation_id: event.conversation_id,
                    event_id: persistedFaq.event_id,
                    action_id: persistedFaq.action_id,
                    effect: persistedFaq.effect,
                  };
                  deps.onReceipt?.(faqReceipt);
                  return faqReceipt;
                } catch (err) {
                  // Concurrent takeover (I4) or kill-switch-off under FOR UPDATE -> fall back to case continuation.
                  if (!(err instanceof PersistenceRejected)) throw err;
                  if (postIntakeTrace) {
                    postIntakeTrace = {
                      ...postIntakeTrace,
                      applied: false,
                      error_code: "takeover_or_killswitch",
                      final_outcome: `${postIntakeTrace.mode}:takeover_or_killswitch`,
                    };
                  }
                }
              }
            }

            // Active intake continuation: converge onto the existing open case atomically.
            const createdAt = currentNow.toISOString();
            const actionId = nextId();
            const supId = activeIntake.caseSupId;
            const queue = activeIntake.caseQueue as CaseQueue;
            const severity = activeIntake.caseSeverity as CaseSeverity;
            const visibility = queue === "payroll" || queue === "restricted_welfare" ? "restricted" : "queue";
            const canQueueFollowUp =
              globalAutomationEnabled &&
              turnDecision.action !== "merge_double_text";
            const replyText = turnDecision.action === "merge_double_text" ? undefined : turnDecision.replyText;

            const followUpReply: AcknowledgmentReplyRecord | undefined =
              canQueueFollowUp && replyText
                ? {
                    reply_id: nextId(),
                    conversation_id: event.conversation_id,
                    source_event_id: event.event_id,
                    action_id: actionId,
                    idempotency_key: `${event.dedupe_key}:follow_up`,
                    kind: "follow_up",
                    faq: null,
                    actor: "system",
                    state: "pending",
                    provider_message_id: null,
                    history: [{ state: "pending", source: "core", at: createdAt }],
                    created_at: createdAt,
                  }
                : undefined;

            const intakeCaseInput: Stage1CaseIntakeInput = {
              event: toNormalizedEvent(event),
              decision: {
                schema_version: "1.0",
                action_id: actionId,
                event_id: event.event_id,
                conversation_id: event.conversation_id,
                source: "rules",
                kind: "create_case",
                ...(replyText ? { text: replyText } : {}),
                case: {
                  sup_id: supId,
                  queue,
                  severity,
                  summary: `Intake continuation (${activeIntake.session.topic})`,
                },
                validation: { result: "accepted", reasons: [] },
                created_at: createdAt,
              },
              caseRecord: {
                schema_version: "1.0",
                case_id: nextId(),
                conversation_id: event.conversation_id,
                source_event_ids: [event.event_id],
                sup_id: supId,
                queue,
                severity,
                visibility,
                state: "open",
                assignee: null,
                version: 0,
                next_update_due: null,
                outcome: null,
                reopen_count: 0,
                history: [{ from: "none", to: "open", actor: "system", at: createdAt }],
                created_at: createdAt,
              },
              acknowledgment: followUpReply,
              convergeCaseId: activeIntake.session.case_id,
            };

            const multi = await persistStage1CaseIntake(
              deps.db,
              intakeCaseInput,
              deps.caseCheckpoint,
              async (trx, committed) => {
                if (postIntakeTrace) {
                  await insertLlmUnderstandingTraceInTx(trx, {
                    ...postIntakeTrace,
                    case_id: committed.effect.id,
                  });
                }
                const lockedConv = await trx
                  .selectFrom("persistence_conversations")
                  .select(["automation_state"])
                  .where("conversation_id", "=", event.conversation_id)
                  .executeTakeFirst();
                if (lockedConv?.automation_state === "human") {
                  await stopIntakeSessionByIdInTx(trx, {
                    sessionId: activeIntake.session.session_id,
                    status: "stopped_by_takeover",
                    at: createdAt,
                  });
                } else if (turnDecision.action === "stop_by_worker") {
                  await stopIntakeSessionByIdInTx(trx, {
                    sessionId: activeIntake.session.session_id,
                    status: "stopped_by_worker",
                    at: createdAt,
                  });
                } else if (turnDecision.action === "merge_double_text") {
                  await mergeDoubleTextAnswerInTx(trx, {
                    sessionId: activeIntake.session.session_id,
                    step: turnDecision.answeredStep,
                    questionKey: turnDecision.questionKey,
                    rawAnswerText: transcript?.body ?? "",
                    sourceEventId: event.event_id,
                    at: createdAt,
                  });
                } else if (turnDecision.action === "ask_next") {
                  await recordIntakeAnswerAndAdvanceInTx(trx, {
                    sessionId: activeIntake.session.session_id,
                    answeredStep: turnDecision.answeredStep,
                    questionKey: turnDecision.questionKey,
                    rawAnswerText: transcript?.body ?? "",
                    sourceEventId: event.event_id,
                    nextStatus: "active",
                    nextStep: turnDecision.nextStep,
                    nextExpiresAt: turnDecision.nextExpiresAt.toISOString(),
                    lastPromptEventId: event.event_id,
                    at: createdAt,
                  });
                } else if (turnDecision.action === "complete") {
                  await recordIntakeAnswerAndAdvanceInTx(trx, {
                    sessionId: activeIntake.session.session_id,
                    answeredStep: turnDecision.answeredStep,
                    questionKey: turnDecision.questionKey,
                    rawAnswerText: transcript?.body ?? "",
                    sourceEventId: event.event_id,
                    nextStatus: "completed",
                    lastPromptEventId: event.event_id,
                    at: createdAt,
                  });
                }

                if (deps.onBeforeCommit) {
                  const txReceipt: DurableReceipt = {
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
                  await deps.onBeforeCommit(trx, { event, receipt: txReceipt, input: sinkInput });
                }
              },
              { firstContactDisclosureText: deps.firstContactDisclosureText },
            );

            const receipt: DurableReceipt = {
              status: multi.status,
              dedupe_key: event.dedupe_key,
              environment: event.environment,
              inbox_id: event.inbox_id,
              worker_ref: event.worker_ref,
              conversation_id: event.conversation_id,
              event_id: multi.event_id,
              action_id: multi.action_id,
              effect: multi.effect,
            };
            deps.onReceipt?.(receipt, multi);
            return receipt;
          }
        }
      }
    }

    const activeCards = deps.loadCards ? await deps.loadCards(event.environment) : deps.cards;
    const routed = routeInbound({
      event: toNormalizedEvent(event),
      transcript: transcript?.body ?? "",
      context: effectiveContext,
      cards: activeCards,
      now: currentNow,
      nextId,
    });

    if (routed.kind !== "persistable") {
      return null;
    }

    // WO-6: Gated Stage 2 classifier (default OFF). Runs ONLY when:
    //   - fixed rules fell through to generic unmatched English text (unmatchedGenericIntake === true),
    //   - global kill switch AND conversation automation are both ON/auto,
    //   - classifier mode is explicitly "shadow" or "on" with a configured provider.
    // Runs strictly BEFORE any PostgreSQL write transaction, with zero retry loop.
    let activeRoutedInput = routed.input;
    let freshGlobalAutomationEnabled = globalAutomationEnabled;
    let freshConversationAutomationState = existingConv?.automation_state ?? null;
    let pendingUnderstandingTrace: LlmUnderstandingTraceRecord | null = null;
    let modelRequestedClarifyCardId: string | null = null;

    const cls = deps.classifier;
    if (
      routed.unmatchedGenericIntake === true &&
      globalAutomationEnabled &&
      effectiveContext?.automation === "auto" &&
      cls &&
      cls.mode !== "off" &&
      cls.provider
    ) {
      const startedAtMs = Date.now();
      const guarded = await evaluateWithModelGuardrails(
        {
          raw_worker_text: transcript?.body ?? "",
          automation: "auto",
          kill_switch_enabled: true,
          environment: event.environment,
          attachment_present: event.attachment_present === true,
          message_type: event.message_type,
          locale_hint: typeof event.locale_hint === "string" ? event.locale_hint : null,
          approved_english_cards: activeCards,
          now: currentNow,
        },
        cls.provider,
      );
      const latencyMs = Math.max(0, Date.now() - startedAtMs);
      const providerErr = cls.telemetry?.consumeLastProviderError() ?? null;
      const modelId = parseModelIdentity(cls.provider.name);
      const guardedClassification =
        guarded.outcome === "accepted_faq" || guarded.outcome === "classified_case"
          ? guarded.classification
          : null;

      let errorCode: ClassifierErrorCode | null = null;
      if (guarded.outcome === "fallback_intake") {
        errorCode = providerErr ?? guarded.reason;
      }

      const rawOutcomeLabel =
        guarded.outcome === "accepted_faq"
          ? "accepted_faq"
          : guarded.outcome === "classified_case"
            ? `classified_case:${guarded.classification.type}`
            : guarded.outcome === "fallback_intake"
              ? `fallback_intake:${errorCode ?? guarded.reason}`
              : guarded.outcome;
      const outcomeLabel = cls.mode === "shadow" ? `shadow:${rawOutcomeLabel}` : rawOutcomeLabel;

      if (cls.afterClassify) {
        await cls.afterClassify();
      }

      // Re-check durable kill switch & conversation takeover right after the async model call (I4 + kill-switch race).
      freshGlobalAutomationEnabled = await isAutomationEnabled(deps.db, event.environment);
      const latestConv = await deps.db
        .selectFrom("persistence_conversations")
        .select(["automation_state"])
        .where("conversation_id", "=", event.conversation_id)
        .executeTakeFirst();
      freshConversationAutomationState = latestConv?.automation_state ?? null;

      let appliedFaq = false;
      let applied = false;

      if (cls.mode === "on") {
        const allowModelAction = freshGlobalAutomationEnabled && freshConversationAutomationState !== "human";
        if (guarded.outcome === "accepted_faq") {
          if (allowModelAction) {
            const faqRef = { card_id: guarded.card_id, version: guarded.card_version, locale: "en" };
            const createdAt = currentNow.toISOString();
            const actionId = nextId();
            const faqUnderstandingTrace = buildLlmUnderstandingTraceRecord({
              traceId: nextId(),
              eventId: event.event_id,
              conversationId: event.conversation_id,
              caseId: null,
              environment: event.environment,
              mode: "on",
              stage: "initial",
              provider: modelId.provider,
              model: modelId.name,
              classification: guardedClassification,
              applied: true,
              finalOutcome: outcomeLabel,
              errorCode: null,
              latencyMs,
              createdAt,
            });
            const modelFaqInput: PersistInput = {
              event: routed.input.event,
              decision: {
                schema_version: "1.0",
                action_id: actionId,
                event_id: event.event_id,
                conversation_id: event.conversation_id,
                source: "model",
                model: modelId,
                kind: "answer_faq",
                faq_ref: faqRef,
                text: guarded.send_text,
                validation: { result: "accepted", reasons: [] },
                created_at: createdAt,
              },
              effect: {
                kind: "reply",
                value: {
                  schema_version: "1.0",
                  reply_id: nextId(),
                  conversation_id: event.conversation_id,
                  source_event_id: event.event_id,
                  action_id: actionId,
                  idempotency_key: `${event.dedupe_key}:faq`,
                  kind: "faq",
                  faq: faqRef,
                  actor: "system",
                  state: "pending",
                  provider_message_id: null,
                  history: [{ state: "pending", source: "core", at: createdAt }],
                  created_at: createdAt,
                },
              },
            };
            try {
              const persisted = await persistStage1FaqAtomic(deps.db, modelFaqInput, {
                checkpoint: deps.faqCheckpoint,
                firstContactDisclosureText: deps.firstContactDisclosureText,
                onBeforeCommit: async (trx, committed) => {
                  await insertLlmUnderstandingTraceInTx(trx, faqUnderstandingTrace);
                  if (deps.onBeforeCommit) {
                    const txReceipt: DurableReceipt = {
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
                    await deps.onBeforeCommit(trx, { event, receipt: txReceipt, input: sinkInput });
                  }
                },
              });
              appliedFaq = true;
              applied = true;
              cls.telemetry?.record({
                mode: "on",
                outcome: outcomeLabel,
                latencyMs,
                errorCode: null,
                at: currentNow,
                appliedFaq: true,
                fallback: false,
              });
              cls.onClassifierEvent?.({
                mode: "on",
                provider: modelId.provider,
                model: modelId.name,
                outcome: outcomeLabel,
                latency_ms: latencyMs,
                error_code: null,
                card_id: guarded.card_id,
                applied: true,
                at: currentNow.toISOString(),
              });
              const receipt: DurableReceipt = {
                status: persisted.status,
                dedupe_key: event.dedupe_key,
                environment: event.environment,
                inbox_id: event.inbox_id,
                worker_ref: event.worker_ref,
                conversation_id: event.conversation_id,
                event_id: persisted.event_id,
                action_id: persisted.action_id,
                effect: persisted.effect,
              };
              deps.onReceipt?.(receipt);
              return receipt;
            } catch (err) {
              // Concurrent human takeover (I4) or kill-switch-off under FOR UPDATE -> fall back to case intake cleanly.
              if (!(err instanceof PersistenceRejected)) throw err;
              freshGlobalAutomationEnabled = await isAutomationEnabled(deps.db, event.environment);
              const recheckConv = await deps.db
                .selectFrom("persistence_conversations")
                .select(["automation_state"])
                .where("conversation_id", "=", event.conversation_id)
                .executeTakeFirst();
              freshConversationAutomationState = recheckConv?.automation_state ?? null;
              errorCode = "takeover_or_killswitch";
            }
          } else {
            errorCode = "takeover_or_killswitch";
          }
        } else if (guarded.outcome === "classified_case" && routed.input.effect.kind === "case") {
          const baseCase = routed.input.effect.value as unknown as CaseEnvelopeRecord;
          const updatedCase: CaseEnvelopeRecord = {
            ...baseCase,
            sup_id: guarded.sup_id,
            queue: guarded.queue,
            severity: guarded.severity,
            visibility: guarded.queue === "restricted_welfare" ? "restricted" : "queue",
          };
          activeRoutedInput = {
            event: routed.input.event,
            decision: {
              ...routed.input.decision,
              source: "model",
              model: modelId,
              kind: "create_case",
              case: {
                sup_id: guarded.sup_id,
                queue: guarded.queue,
                severity: guarded.severity,
                summary: guarded.summary,
              },
            },
            effect: {
              kind: "case",
              value: updatedCase as unknown as Extract<PersistInput["effect"], { kind: "case" }>["value"],
            },
          };
          applied = true;
          if (
            guarded.classification.needs_intake === true &&
            guarded.classification.intake_question_id
          ) {
            modelRequestedClarifyCardId = guarded.classification.intake_question_id;
          }
        }
      }

      const finalTraceOutcome =
        errorCode === "takeover_or_killswitch" ? `${cls.mode}:takeover_or_killswitch` : outcomeLabel;
      pendingUnderstandingTrace = buildLlmUnderstandingTraceRecord({
        traceId: nextId(),
        eventId: event.event_id,
        conversationId: event.conversation_id,
        caseId: null,
        environment: event.environment,
        mode: cls.mode,
        stage: "initial",
        provider: modelId.provider,
        model: modelId.name,
        classification: guardedClassification,
        applied,
        finalOutcome: finalTraceOutcome,
        errorCode,
        latencyMs,
        createdAt: currentNow.toISOString(),
      });

      cls.telemetry?.record({
        mode: cls.mode,
        outcome: finalTraceOutcome,
        latencyMs,
        errorCode,
        at: currentNow,
        appliedFaq,
        fallback: guarded.outcome === "fallback_intake" || errorCode === "takeover_or_killswitch",
      });
      cls.onClassifierEvent?.({
        mode: cls.mode,
        provider: modelId.provider,
        model: modelId.name,
        outcome: finalTraceOutcome,
        latency_ms: latencyMs,
        error_code: errorCode,
        card_id: guarded.outcome === "accepted_faq" ? guarded.card_id : null,
        applied,
        at: currentNow.toISOString(),
      });
    }

    if (activeRoutedInput.effect.kind === "case") {
      const caseEnv = activeRoutedInput.effect.value as unknown as CaseEnvelopeRecord;
      const decision = activeRoutedInput.decision;
      const decisionKind = decision.kind as "create_case" | "safety_route" | "handoff_human";
      const caseDetails = decision.case as {
        sup_id: string;
        queue: CaseQueue;
        severity: CaseSeverity;
        summary: string;
      };

      const createdAt = currentNow.toISOString();
      // Fail-closed global kill switch suppresses automatic replies on inbound as well as outbound.
      // When a human operator has already taken over the conversation (automation_state === 'human'),
      // only urgent SUP-12 safety ("Call 112") still queues an automatic reply (never routine notices).
      const shouldQueueNotice =
        freshGlobalAutomationEnabled &&
        (freshConversationAutomationState !== "human" || caseEnv.sup_id === "SUP-12");

      // Spec Kit 001 + Spec 003 Slice 3C (default OFF per ID-8):
      //   - If classifier (mode=on) requested an approved clarifying card (INTAKE-CLARIFY-*-V1),
      //     start a max-2-turn clarify_for_faq session; otherwise use Spec 001 post-case intake.
      const turn1IntakePlan =
        intakeEnabled && priorSessionClose?.status !== "preempted_by_policy"
          ? (modelRequestedClarifyCardId
              ? evaluateTurn1ClarifyingIntake({
                  intakeEnabled: true,
                  globalAutomationEnabled: freshGlobalAutomationEnabled,
                  conversationAutomationState: freshConversationAutomationState === "human" ? "human" : "auto",
                  intakeQuestionId: modelRequestedClarifyCardId,
                  attachmentPresent: event.attachment_present === true,
                  localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
                  contextLocale: externalContext?.locale ?? null,
                  rawText: transcript?.body ?? "",
                  now: currentNow,
                })
              : null) ??
            evaluateTurn1Intake({
              intakeEnabled: true,
              globalAutomationEnabled: freshGlobalAutomationEnabled,
              conversationAutomationState: freshConversationAutomationState === "human" ? "human" : "auto",
              supId: caseEnv.sup_id,
              attachmentPresent: event.attachment_present === true,
              localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
              contextLocale: externalContext?.locale ?? null,
              rawText: transcript?.body ?? "",
              now: currentNow,
            })
          : null;

      const baseSelectedNotice = shouldQueueNotice
        ? turn1IntakePlan
          ? { kind: "acknowledgment" as const, text: turn1IntakePlan.replyText }
          : selectCaseWorkerNotice({
              supId: caseEnv.sup_id,
              attachmentPresent: event.attachment_present === true,
              localeHint: typeof event.locale_hint === "string" ? event.locale_hint : null,
              contextLocale: externalContext?.locale ?? null,
              rawText: transcript?.body ?? "",
            })
        : undefined;

      // If a mid-intake preemption (e.g., attachment or non-English) converges onto the same SUP-11 open case,
      // deliver the policy notice as follow_up so the worker still gets an immediate clear notice.
      const deliverConvergedPreemptNotice =
        priorSessionClose?.status === "preempted_by_policy" &&
        (priorSessionClose.reason === "attachment" || priorSessionClose.reason === "non_english") &&
        priorSessionClose.caseSupId === caseEnv.sup_id &&
        baseSelectedNotice?.kind === "acknowledgment";

      const effectiveReplyKind: AcknowledgmentReplyRecord["kind"] | undefined = baseSelectedNotice
        ? deliverConvergedPreemptNotice
          ? "follow_up"
          : baseSelectedNotice.kind
        : undefined;

      // Contract-pure: reply envelope conforms strictly to frozen reply.schema.json (no text property);
      // outbound text lives on decision.text (allowed by frozen action.schema.json) for outbound-dispatch.
      const acknowledgment: AcknowledgmentReplyRecord | undefined =
        baseSelectedNotice && effectiveReplyKind
          ? {
              reply_id: nextId(),
              conversation_id: event.conversation_id,
              source_event_id: event.event_id,
              action_id: decision.action_id,
              idempotency_key: `${event.dedupe_key}:${effectiveReplyKind}`,
              kind: effectiveReplyKind,
              faq: null,
              actor: "system",
              state: "pending",
              provider_message_id: null,
              history: [{ state: "pending", source: "core", at: createdAt }],
              created_at: createdAt,
            }
          : undefined;

      const intakeInput: Stage1CaseIntakeInput = {
        event: activeRoutedInput.event,
        decision: {
          ...decision,
          kind: decisionKind,
          ...(baseSelectedNotice ? { text: baseSelectedNotice.text } : {}),
          case: caseDetails,
        },
        caseRecord: caseEnv,
        acknowledgment,
      };

      const needsBeforeCommit = Boolean(
        deps.onBeforeCommit || priorSessionClose || turn1IntakePlan || pendingUnderstandingTrace,
      );
      const multi = await persistStage1CaseIntake(
        deps.db,
        intakeInput,
        deps.caseCheckpoint,
        needsBeforeCommit
          ? async (trx, committed) => {
              if (pendingUnderstandingTrace) {
                await insertLlmUnderstandingTraceInTx(trx, {
                  ...pendingUnderstandingTrace,
                  case_id: committed.effect.id,
                });
              }
              if (priorSessionClose) {
                await stopIntakeSessionByIdInTx(trx, {
                  sessionId: priorSessionClose.sessionId,
                  status: priorSessionClose.status,
                  at: createdAt,
                });
              }
              // Start intake session ONLY for brand-new cases (never re-start on converged open cases -> zero loops).
              if (turn1IntakePlan && !committed.converged) {
                await startIntakeSessionInTx(trx, {
                  caseId: committed.effect.id,
                  conversationId: event.conversation_id,
                  environment: event.environment,
                  topic: turn1IntakePlan.card.topic,
                  cardId: turn1IntakePlan.card.card_id,
                  mode: turn1IntakePlan.mode,
                  maxSteps: turn1IntakePlan.maxSteps,
                  lastPromptEventId: event.event_id,
                  expiresAt: turn1IntakePlan.expiresAt.toISOString(),
                  at: createdAt,
                });
              }
              if (deps.onBeforeCommit) {
                const txReceipt: DurableReceipt = {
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
                await deps.onBeforeCommit(trx, { event, receipt: txReceipt, input: sinkInput });
              }
            }
          : undefined,
        { firstContactDisclosureText: deps.firstContactDisclosureText },
      );
      const receipt: DurableReceipt = {
        status: multi.status,
        dedupe_key: event.dedupe_key,
        environment: event.environment,
        inbox_id: event.inbox_id,
        worker_ref: event.worker_ref,
        conversation_id: event.conversation_id,
        event_id: multi.event_id,
        action_id: multi.action_id,
        effect: multi.effect,
      };
      deps.onReceipt?.(receipt, multi);
      return receipt;
    }

    const persisted = await persistStage1FaqAtomic(deps.db, routed.input, {
      checkpoint: deps.faqCheckpoint,
      firstContactDisclosureText: deps.firstContactDisclosureText,
      onBeforeCommit:
        deps.onBeforeCommit || priorSessionClose || pendingUnderstandingTrace
          ? async (trx, committed) => {
              if (pendingUnderstandingTrace) {
                await insertLlmUnderstandingTraceInTx(trx, pendingUnderstandingTrace);
              }
              if (priorSessionClose) {
                await stopIntakeSessionByIdInTx(trx, {
                  sessionId: priorSessionClose.sessionId,
                  status: priorSessionClose.status,
                  at: currentNow.toISOString(),
                });
              }
              if (deps.onBeforeCommit) {
                const txReceipt: DurableReceipt = {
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
                await deps.onBeforeCommit(trx, { event, receipt: txReceipt, input: sinkInput });
              }
            }
          : undefined,
    });
    const receipt: DurableReceipt = {
      status: persisted.status,
      dedupe_key: event.dedupe_key,
      environment: event.environment,
      inbox_id: event.inbox_id,
      worker_ref: event.worker_ref,
      conversation_id: event.conversation_id,
      event_id: persisted.event_id,
      action_id: persisted.action_id,
      effect: persisted.effect,
    };
    deps.onReceipt?.(receipt);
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
 * Wires Telegram LIVE (test period) ingress through the exact same Stage 1 routeInbound + FAQ match
 * path as Meta: a first message matching an approved FAQ card produces the FAQ reply with ZERO cases,
 * while Telegram ingress handles canonical EN/NL first-contact disclosure independently.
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
    onReceipt: deps.onReceipt,
    resolveContext: async (event) => {
      const ctx = await deps.resolveContext(event);
      if (!ctx) return undefined;
      // Telegram ingress delivers and records its own canonical EN/NL disclosure independently,
      // so routeInbound evaluates approved FAQ matches on first contact identically to Meta.
      return {
        ...ctx,
        firstContact: false,
      };
    },
    onBeforeCommit: async (trx, { event, receipt, input }) => {
      const meta = (input as TelegramInboundSinkInput).telegramMeta;
      if (!meta) return;
      // Persist route + disclosure marker (disclosed_at, tg:disclosure:..., disclosure_state='pending')
      // + update_id receipt INSIDE the exact same PostgreSQL transaction as the case/FAQ intake.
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
      if (deps.onBeforeCommit) {
        await deps.onBeforeCommit(trx, { event, receipt, input });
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
    newEventId: deps.newEventId,
    now: deps.now,
  });
}
