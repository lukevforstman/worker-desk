// Slice S2 authorized integration path: connects ENG-01 createMetaIngress through
// ENG-02 routeInbound into Stage 1 case lifecycle persistence (persistStage1CaseIntake)
// for cases (with atomic SUP-02 acknowledgment) and Slice 1 persistInbound for FAQ replies.
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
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
import {
  persistStage1CaseIntake,
  type AcknowledgmentReplyRecord,
  type CaseEnvelopeRecord,
  type CaseIntakeCheckpoint,
  type MultiEffectReceipt,
  type Stage1CaseIntakeInput,
} from "../core/cases/lifecycle.ts";
import type { CaseQueue, CaseSeverity, PersistenceDatabase } from "../core/persistence/database.ts";
import { persistInbound, type NormalizedEvent } from "../core/persistence/persist.ts";
import { routeInbound, type RoutingCard } from "../core/routing/route.ts";
import type { RoutingContext } from "./inbound-pipeline.ts";

export const SYNTHETIC_PAYROLL_ACK_TEXT =
  "[SYNTHETIC] Thanks for flagging this payroll issue. Please do not share documents, BSN, or bank details here; a payroll colleague will follow up.";

export interface Stage1InboundSinkDeps {
  db: Kysely<PersistenceDatabase>;
  cards: readonly RoutingCard[];
  resolveContext: (event: InboundEvent) => RoutingContext | Promise<RoutingContext | undefined> | undefined;
  now?: () => Date;
  nextId?: () => string;
  caseCheckpoint?: CaseIntakeCheckpoint;
  onReceipt?: (receipt: DurableReceipt, full?: MultiEffectReceipt) => void;
}

export interface Stage1MetaIngressDeps extends Stage1InboundSinkDeps {
  statusSink?: (observation: DeliveryObservation) => Promise<void>;
  diagnostics?: (diagnostic: IngressDiagnostic) => void;
  newEventId?: () => string;
}

function toNormalizedEvent(event: InboundEvent): NormalizedEvent {
  return { ...event };
}

export function createStage1InboundSink(
  deps: Stage1InboundSinkDeps,
): (input: InboundSinkInput) => Promise<DurableReceipt | null> {
  const now = deps.now ?? (() => new Date());
  const nextId = deps.nextId ?? randomUUID;

  return async function stage1InboundSink({ event, transcript }): Promise<DurableReceipt | null> {
    const context = await deps.resolveContext(event);
    const currentNow = now();
    const routed = routeInbound({
      event: toNormalizedEvent(event),
      transcript: transcript?.body ?? "",
      context,
      cards: deps.cards,
      now: currentNow,
      nextId,
    });

    if (routed.kind !== "persistable") {
      return null;
    }

    if (routed.input.effect.kind === "case") {
      const caseEnv = routed.input.effect.value as unknown as CaseEnvelopeRecord;
      const decision = routed.input.decision;
      const decisionKind = decision.kind as "create_case" | "safety_route" | "handoff_human";
      const caseDetails = decision.case as {
        sup_id: string;
        queue: CaseQueue;
        severity: CaseSeverity;
        summary: string;
      };

      const createdAt = currentNow.toISOString();
      const acknowledgment: AcknowledgmentReplyRecord | undefined =
        caseEnv.sup_id === "SUP-02"
          ? {
              reply_id: nextId(),
              conversation_id: event.conversation_id,
              source_event_id: event.event_id,
              action_id: decision.action_id,
              idempotency_key: `${event.dedupe_key}:acknowledgment`,
              kind: "acknowledgment",
              text: SYNTHETIC_PAYROLL_ACK_TEXT,
              faq: null,
              actor: "system",
              state: "pending",
              provider_message_id: null,
              history: [{ state: "pending", source: "core", at: createdAt }],
              created_at: createdAt,
            }
          : undefined;

      const intakeInput: Stage1CaseIntakeInput = {
        event: routed.input.event,
        decision: {
          ...decision,
          kind: decisionKind,
          case: caseDetails,
        },
        caseRecord: caseEnv,
        acknowledgment,
      };

      const multi = await persistStage1CaseIntake(deps.db, intakeInput, deps.caseCheckpoint);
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

    const persisted = await persistInbound(deps.db, routed.input);
    if (persisted.status === "committed") {
      await sql`
        UPDATE persistence_conversations
        SET last_inbound_at = GREATEST(COALESCE(last_inbound_at, ${event.received_at}::timestamptz), ${event.received_at}::timestamptz)
        WHERE conversation_id = ${event.conversation_id}
      `.execute(deps.db);
    }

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
