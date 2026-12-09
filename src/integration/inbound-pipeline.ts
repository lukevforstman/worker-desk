// Issue #15: durable composition from ENG-01 Meta ingress through ENG-02 routing
// into Slice 1 PostgreSQL persistence. Keeps transcript text out of persisted envelopes
// and waits for the PostgreSQL commit before returning a scoped DurableReceipt.
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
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
import type { PersistenceDatabase } from "../core/persistence/database.ts";
import {
  persistInbound,
  type NormalizedEvent,
  type PersistenceCheckpoint,
} from "../core/persistence/persist.ts";
import { routeInbound, type RoutingCard } from "../core/routing/route.ts";

export interface RoutingContext {
  automation: "auto" | "human";
  firstContact: boolean;
  locale: string;
}

export interface DurableInboundSinkDeps {
  db: Kysely<PersistenceDatabase>;
  cards: readonly RoutingCard[];
  resolveContext: (event: InboundEvent) => RoutingContext | Promise<RoutingContext | undefined> | undefined;
  now?: () => Date;
  nextId?: () => string;
  persistCheckpoint?: (stage: PersistenceCheckpoint) => void | Promise<void>;
  onReceipt?: (receipt: DurableReceipt) => void;
}

export interface IntegratedMetaIngressDeps extends DurableInboundSinkDeps {
  statusSink?: (observation: DeliveryObservation) => Promise<void>;
  diagnostics?: (diagnostic: IngressDiagnostic) => void;
  newEventId?: () => string;
}

function toNormalizedEvent(event: InboundEvent): NormalizedEvent {
  return { ...event };
}

/**
 * Connects an adapter InboundSinkInput to deterministic routing and Slice 1 PostgreSQL persistence.
 * Decision-only routes (safety_route, handoff_human) intentionally perform no write and return no
 * durable receipt so createMetaIngress fails closed (HTTP 500) until durable safety/handoff lands.
 */
export function createDurableInboundSink(
  deps: DurableInboundSinkDeps,
): (input: InboundSinkInput) => Promise<DurableReceipt | null> {
  const now = deps.now ?? (() => new Date());
  const nextId = deps.nextId ?? randomUUID;

  return async function durableInboundSink({ event, transcript }): Promise<DurableReceipt | null> {
    const context = await deps.resolveContext(event);
    const routed = routeInbound({
      event: toNormalizedEvent(event),
      transcript: transcript?.body ?? "",
      context,
      cards: deps.cards,
      now: now(),
      nextId,
    });

    if (routed.kind !== "persistable") {
      return null;
    }

    const persisted = await persistInbound(deps.db, routed.input, deps.persistCheckpoint);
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

export function createIntegratedMetaIngress(
  config: MetaAdapterConfig,
  deps: IntegratedMetaIngressDeps,
): (request: IngressRequest) => Promise<IngressResponse> {
  const inboundSink = createDurableInboundSink(deps);
  const statusSink = deps.statusSink ?? (async () => {});

  return createMetaIngress(config, {
    inboundSink,
    statusSink,
    diagnostics: deps.diagnostics,
    newEventId: deps.newEventId,
    now: deps.now,
  });
}
