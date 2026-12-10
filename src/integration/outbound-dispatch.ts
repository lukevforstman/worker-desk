// Durable outbound reply dispatcher and delivery status tracker on PostgreSQL.
// Implements the frozen reply outbox lifecycle (states.md §4):
//   pending -> sending -> accepted | failed | unknown
//   accepted -> sent -> delivered -> read (forward-only via status webhooks) or failed
// Never auto-resends 'unknown' or revives 'suppressed' replies.
import { sql, type Kysely } from "kysely";
import type { DeliveryObservation } from "../adapter/meta/normalize.ts";
import type { PersistenceDatabase } from "../core/persistence/database.ts";

export interface OutboundSendRequest {
  reply_id: string;
  idempotency_key: string;
  conversation_id: string;
  environment: string;
  inbox_id: string;
  worker_ref: string;
  kind: string;
  text: string;
}

export type OutboundSendResult =
  | { ok: true; provider_message_id: string }
  | { ok: false; error_code: number };

export type OutboundSender = (request: OutboundSendRequest) => Promise<OutboundSendResult>;

export interface DispatchReport {
  attempted: number;
  accepted: number;
  failed: number;
  unknown: number;
}

type ReplyHistoryEntry = {
  state: string;
  source: "core" | "provider_response" | "status_webhook" | "reconciliation" | "staff";
  at: string;
};

type ReplyEnvelope = Record<string, unknown> & {
  reply_id: string;
  idempotency_key: string;
  conversation_id: string;
  kind: string;
  state: string;
  provider_message_id: string | null;
  error_code?: number | null;
  history: ReplyHistoryEntry[];
};

const DELIVERY_RANK: Readonly<Record<string, number>> = {
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

function appendHistory(envelope: ReplyEnvelope, entry: ReplyHistoryEntry): ReplyEnvelope {
  const history = Array.isArray(envelope.history) ? [...envelope.history, entry] : [entry];
  return { ...envelope, state: entry.state, history };
}

/**
 * Claims pending reply intents from PostgreSQL using FOR UPDATE SKIP LOCKED,
 * moves each to 'sending', invokes the injected OutboundSender, and persists
 * 'accepted', 'failed', or 'unknown' (on timeout/exception, never auto-resent).
 */
export async function dispatchPendingReplies(
  db: Kysely<PersistenceDatabase>,
  sender: OutboundSender,
  options: { now?: () => Date; maxBatch?: number } = {},
): Promise<DispatchReport> {
  const now = options.now ?? (() => new Date());
  const maxBatch = options.maxBatch ?? 20;
  const report: DispatchReport = { attempted: 0, accepted: 0, failed: 0, unknown: 0 };

  for (let i = 0; i < maxBatch; i++) {
    const claimed = await db.transaction().execute(async (trx) => {
      const result = await sql<{
        event_id: string;
        envelope: ReplyEnvelope;
        decision_envelope: Record<string, unknown>;
        environment: string;
        inbox_id: string;
        worker_ref: string;
      }>`
        SELECT e.event_id,
               e.envelope,
               d.envelope AS decision_envelope,
               ev.environment,
               ev.inbox_id,
               ev.worker_ref
        FROM persistence_effects e
        JOIN persistence_decisions d ON d.event_id = e.event_id
        JOIN persistence_events ev ON ev.event_id = e.event_id
        WHERE e.kind = 'reply'
          AND e.envelope->>'state' = 'pending'
        ORDER BY e.event_id
        LIMIT 1
        FOR UPDATE OF e SKIP LOCKED
      `.execute(trx);

      const row = result.rows[0];
      if (!row) return null;

      const at = now().toISOString();
      const sending = appendHistory(row.envelope, { state: "sending", source: "core", at });
      await trx
        .updateTable("persistence_effects")
        .set({ envelope: JSON.stringify(sending) })
        .where("event_id", "=", row.event_id)
        .execute();

      return { ...row, envelope: sending };
    });

    if (!claimed) break;
    report.attempted += 1;

    const text = typeof claimed.decision_envelope.text === "string" ? claimed.decision_envelope.text : "";
    let outcome: OutboundSendResult | null = null;
    try {
      outcome = await sender({
        reply_id: claimed.envelope.reply_id,
        idempotency_key: claimed.envelope.idempotency_key,
        conversation_id: claimed.envelope.conversation_id,
        environment: claimed.environment,
        inbox_id: claimed.inbox_id,
        worker_ref: claimed.worker_ref,
        kind: claimed.envelope.kind,
        text,
      });
    } catch {
      outcome = null;
    }

    const at = now().toISOString();
    let nextEnvelope: ReplyEnvelope;
    if (outcome === null) {
      nextEnvelope = appendHistory(claimed.envelope, { state: "unknown", source: "core", at });
      report.unknown += 1;
    } else if (outcome.ok && outcome.provider_message_id.startsWith("wamid.")) {
      nextEnvelope = {
        ...appendHistory(claimed.envelope, { state: "accepted", source: "provider_response", at }),
        provider_message_id: outcome.provider_message_id,
      };
      report.accepted += 1;
    } else {
      const errorCode = outcome.ok ? 0 : outcome.error_code;
      nextEnvelope = {
        ...appendHistory(claimed.envelope, { state: "failed", source: "provider_response", at }),
        error_code: errorCode,
      };
      report.failed += 1;
    }

    await db
      .updateTable("persistence_effects")
      .set({ envelope: JSON.stringify(nextEnvelope) })
      .where("event_id", "=", claimed.event_id)
      .execute();
  }

  return report;
}

/**
 * Applies a scoped delivery status observation from Meta status webhooks to the
 * matching outbound reply. Advances delivery states forward-only and ignores
 * unmatched or out-of-order observations without creating work.
 */
export async function applyDeliveryStatus(
  db: Kysely<PersistenceDatabase>,
  observation: DeliveryObservation,
  options: { now?: () => Date } = {},
): Promise<{ matched: boolean; updated: boolean }> {
  const now = options.now ?? (() => new Date());

  return db.transaction().execute(async (trx) => {
    const result = await sql<{ event_id: string; envelope: ReplyEnvelope }>`
      SELECT e.event_id, e.envelope
      FROM persistence_effects e
      JOIN persistence_events ev ON ev.event_id = e.event_id
      WHERE e.kind = 'reply'
        AND ev.environment = ${observation.environment}
        AND ev.inbox_id = ${observation.inbox_id}
        AND e.envelope->>'provider_message_id' = ${observation.provider_message_id}
      LIMIT 1
      FOR UPDATE OF e
    `.execute(trx);

    const row = result.rows[0];
    if (!row) return { matched: false, updated: false };

    const current = row.envelope.state;
    const incoming = observation.status;
    if (current === "failed" || current === "suppressed" || current === "unknown") {
      return { matched: true, updated: false };
    }

    const at = now().toISOString();
    if (incoming === "failed") {
      const updatedEnvelope: ReplyEnvelope = {
        ...appendHistory(row.envelope, { state: "failed", source: "status_webhook", at }),
        error_code: observation.error_code,
      };
      await trx
        .updateTable("persistence_effects")
        .set({ envelope: JSON.stringify(updatedEnvelope) })
        .where("event_id", "=", row.event_id)
        .execute();
      return { matched: true, updated: true };
    }

    const curRank = DELIVERY_RANK[current] ?? 0;
    const nextRank = DELIVERY_RANK[incoming] ?? 0;
    if (nextRank <= curRank) {
      return { matched: true, updated: false };
    }

    const updatedEnvelope = appendHistory(row.envelope, {
      state: incoming,
      source: "status_webhook",
      at,
    });
    await trx
      .updateTable("persistence_effects")
      .set({ envelope: JSON.stringify(updatedEnvelope) })
      .where("event_id", "=", row.event_id)
      .execute();
    return { matched: true, updated: true };
  });
}
