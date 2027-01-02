// Durable outbound reply dispatcher and delivery status tracker on PostgreSQL.
// Implements the frozen reply outbox lifecycle (states.md §4):
//   pending -> sending -> accepted | failed | unknown
//   accepted -> sent -> delivered -> read (strictly forward-only via status webhooks)
//   accepted | sent -> failed (late failed never downgrades delivered or read)
//
// Advisory lock discipline:
//   1. Select and row-lock ONE candidate row FIRST (no advisory lock inside WHERE/SCAN).
//   2. Acquire pg_try_advisory_lock ONLY for that single selected event_id on the dedicated
//      connection, with guaranteed unlock in finally (on claim failure, rollback, exception,
//      or connection reuse).
//   3. Every reply mutation is scoped to BOTH event_id AND kind = 'reply' (multi-effect safe)
//      and validates numUpdatedRows === 1.
import { sql, type Kysely } from "kysely";
import type { DeliveryObservation } from "../adapter/meta/normalize.ts";
import { isWithin24hReplyWindow } from "../core/cases/controls.ts";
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
  /** Optional approved FAQ card_id for deterministic adapter formatting/keyboard selection (F4). */
  faq_card_id?: string | null;
}

export type OutboundSendResult =
  | { ok: true; provider_message_id: string }
  | { ok: false; error_code: number };

export type OutboundSender = (request: OutboundSendRequest) => Promise<OutboundSendResult>;

export interface DispatchReport {
  recovered: number;
  attempted: number;
  accepted: number;
  failed: number;
  unknown: number;
}

export interface OutboundRetryPolicy {
  /** Maximum total attempts before dead-lettering as state='failed' (default 3). */
  maxAttempts?: number;
  /** Initial backoff delay in ms after attempt 1 fails transiently (default 30_000). */
  baseBackoffMs?: number;
  /** Cap on exponential backoff delay in ms (default 120_000). */
  maxBackoffMs?: number;
}

/** Transient provider/channel errors eligible for bounded retry (429 rate-limit or 5xx server failure). */
export function isTransientChannelError(errorCode: number): boolean {
  return errorCode === 429 || (Number.isInteger(errorCode) && errorCode >= 500 && errorCode <= 599);
}

/** Exponential backoff in ms for 1-based failed attempt number, capped at maxBackoffMs. */
export function computeRetryBackoffMs(
  failedAttempts: number,
  baseBackoffMs = 30_000,
  maxBackoffMs = 120_000,
): number {
  const exp = Math.max(0, Math.floor(failedAttempts) - 1);
  return Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, exp));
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

function assertSingleRowUpdated(numUpdatedRows: bigint | undefined, context: string): void {
  if (Number(numUpdatedRows ?? 0n) !== 1) {
    throw new Error(`Expected exactly 1 reply effect updated (${context}), got ${String(numUpdatedRows ?? 0n)}`);
  }
}

export type OutboundDispatchChannel = "all" | "telegram" | "whatsapp";

function conversationMatchesChannel(conversationId: string, channel: OutboundDispatchChannel): boolean {
  if (channel === "telegram") return conversationId.startsWith("conv_tg_");
  if (channel === "whatsapp") return !conversationId.startsWith("conv_tg_");
  return true;
}

/**
 * Recovers orphaned 'sending' replies left behind by a crashed/terminated dispatcher.
 * Selects candidate event_ids first, then tries a session advisory lock per candidate
 * with guaranteed unlock in finally. Active concurrent senders holding their lock are
 * never interrupted. Never auto-resends 'unknown'.
 */
export async function recoverInterruptedSends(
  db: Kysely<PersistenceDatabase>,
  options: { now?: () => Date; channel?: OutboundDispatchChannel } = {},
): Promise<number> {
  const now = options.now ?? (() => new Date());
  const channel: OutboundDispatchChannel = options.channel ?? "all";
  let recovered = 0;

  await db.connection().execute(async (conn) => {
    const candidates = await sql<{ event_id: string }>`
      SELECT event_id
      FROM persistence_effects
      WHERE kind = 'reply'
        AND envelope->>'state' = 'sending'
        AND (
          ${channel}::text = 'all'
          OR (${channel}::text = 'telegram' AND COALESCE(envelope->>'conversation_id', '') LIKE 'conv_tg_%')
          OR (${channel}::text = 'whatsapp' AND COALESCE(envelope->>'conversation_id', '') NOT LIKE 'conv_tg_%')
        )
      ORDER BY event_id
    `.execute(conn);

    for (const candidate of candidates.rows) {
      let lockHeld = false;
      try {
        const lockRes = await sql<{ locked: boolean }>`
          SELECT pg_try_advisory_lock(hashtextextended(${candidate.event_id}::text, 0)) AS locked
        `.execute(conn);
        lockHeld = lockRes.rows[0]?.locked === true;
        if (!lockHeld) continue;

        const didRecover = await conn.transaction().execute(async (trx) => {
          const fresh = await sql<{ event_id: string; envelope: ReplyEnvelope }>`
            SELECT event_id, envelope
            FROM persistence_effects
            WHERE event_id = ${candidate.event_id}::uuid
              AND kind = 'reply'
              AND envelope->>'state' = 'sending'
            FOR UPDATE
          `.execute(trx);
          const row = fresh.rows[0];
          if (!row) return false;

          const at = now().toISOString();
          const unknownEnvelope = appendHistory(row.envelope, {
            state: "unknown",
            source: "reconciliation",
            at,
          });
          const res = await trx
            .updateTable("persistence_effects")
            .set({ envelope: JSON.stringify(unknownEnvelope) })
            .where("event_id", "=", row.event_id)
            .where("kind", "=", "reply")
            .executeTakeFirst();
          assertSingleRowUpdated(res?.numUpdatedRows, "recoverInterruptedSends");
          return true;
        });
        if (didRecover) recovered += 1;
      } finally {
        if (lockHeld) {
          await sql`SELECT pg_advisory_unlock(hashtextextended(${candidate.event_id}::text, 0))`.execute(conn);
        }
      }
    }
  });

  return recovered;
}

/**
 * Recovers any orphaned 'sending' rows, then claims 'pending' reply intents one at a time.
 * Row-locks ONE candidate FIRST (FOR UPDATE OF e SKIP LOCKED), then acquires the session
 * advisory lock ONLY for that single row, with guaranteed unlock on all exit paths.
 */
export async function dispatchPendingReplies(
  db: Kysely<PersistenceDatabase>,
  sender: OutboundSender,
  options: {
    now?: () => Date;
    maxBatch?: number;
    recoverInterrupted?: boolean;
    channel?: OutboundDispatchChannel;
    retryPolicy?: OutboundRetryPolicy;
    onRetryScheduled?: (info: { eventId: string; attempt: number; errorCode: number; nextBackoffMs: number }) => void;
    onClaimedSending?: (eventId: string) => void | Promise<void>;
  } = {},
): Promise<DispatchReport> {
  const now = options.now ?? (() => new Date());
  const maxBatch = options.maxBatch ?? 20;
  const shouldRecover = options.recoverInterrupted ?? true;
  const channel: OutboundDispatchChannel = options.channel ?? "all";
  const retryEnabled = options.retryPolicy !== undefined;
  const maxAttempts = Math.max(1, options.retryPolicy?.maxAttempts ?? 3);
  const baseBackoffMs = Math.max(0, options.retryPolicy?.baseBackoffMs ?? 30_000);
  const maxBackoffMs = Math.max(baseBackoffMs, options.retryPolicy?.maxBackoffMs ?? 120_000);
  const report: DispatchReport = { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 };

  if (shouldRecover) {
    report.recovered = await recoverInterruptedSends(db, { now, channel });
  }

  // Detect optional Migration 0002 / 0003 / 0006 tables once (keeps 100% 0001-only compatibility).
  const tableProbe = await sql<{
    has_controls: boolean;
    has_telegram_routes: boolean;
    has_worker_profiles: boolean;
  }>`
    SELECT
      to_regclass('public.persistence_controls') IS NOT NULL AS has_controls,
      to_regclass('public.desk_telegram_routes') IS NOT NULL AS has_telegram_routes,
      to_regclass('public.worker_profiles') IS NOT NULL AS has_worker_profiles
  `.execute(db);
  const hasControlsTable = tableProbe.rows[0]?.has_controls === true;
  const hasTelegramRoutesTable = tableProbe.rows[0]?.has_telegram_routes === true;
  const hasWorkerProfilesTable = tableProbe.rows[0]?.has_worker_profiles === true;

  for (let i = 0; i < maxBatch; i++) {
    const processed = await db.connection().execute(async (conn) => {
      let lockedEventId: string | null = null;
      try {
        const claimed = await conn.transaction().execute(async (trx) => {
          const checkNow = now();
          const checkNowIso = checkNow.toISOString();

          const channelClause =
            channel === "telegram"
              ? sql`AND ev.conversation_id LIKE 'conv_tg_%'`
              : channel === "whatsapp"
                ? sql`AND ev.conversation_id NOT LIKE 'conv_tg_%'`
                : sql``;

          const telegramOptOutClause = hasTelegramRoutesTable
            ? sql`AND NOT EXISTS (
                SELECT 1
                FROM desk_telegram_routes tgr
                WHERE tgr.environment = ev.environment
                  AND tgr.inbox_id = ev.inbox_id
                  AND tgr.worker_ref = ev.worker_ref
                  AND tgr.opted_out_at IS NOT NULL
              )`
            : sql``;

          const profileOptOutClause = hasWorkerProfilesTable
            ? sql`AND NOT EXISTS (
                SELECT 1
                FROM worker_profiles wp
                WHERE wp.worker_ref = ev.worker_ref
                  AND wp.opt_in_status = 'opted_out'
              )`
            : sql``;

          const backoffClause = retryEnabled
            ? sql`AND (
                (
                  SELECT COUNT(*)
                  FROM jsonb_array_elements(COALESCE(e.envelope->'history', '[]'::jsonb)) AS h
                  WHERE h->>'state' = 'sending'
                ) = 0
                OR (
                  EXTRACT(EPOCH FROM (
                    ${checkNowIso}::timestamptz
                    - COALESCE((e.envelope->'history'->-1->>'at')::timestamptz, '1970-01-01T00:00:00Z'::timestamptz)
                  )) * 1000
                  >= LEAST(
                    ${maxBackoffMs}::double precision,
                    ${baseBackoffMs}::double precision * POWER(
                      2,
                      GREATEST(
                        0,
                        (
                          SELECT COUNT(*)
                          FROM jsonb_array_elements(COALESCE(e.envelope->'history', '[]'::jsonb)) AS h
                          WHERE h->>'state' = 'sending'
                        ) - 1
                      )
                    )
                  )
                )
              )`
            : sql``;

          // 1. Unlocked peek for one eligible pending reply (zero locks acquired yet),
          // prioritizing SUP-12 safety replies FIRST, then oldest created_at FIFO,
          // respecting channel isolation, bounded backoff, opt-out state (opaque worker_ref),
          // human takeover, global kill switch (if 0002), and 24h reply window (if last_inbound_at set).
          const peek = hasControlsTable
            ? await sql<{ event_id: string; conversation_id: string; environment: string }>`
                SELECT e.event_id, ev.conversation_id, ev.environment
                FROM persistence_effects e
                JOIN persistence_events ev ON ev.event_id = e.event_id
                JOIN persistence_conversations c ON c.conversation_id = ev.conversation_id
                LEFT JOIN persistence_controls ctrl ON ctrl.environment = ev.environment
                WHERE e.kind = 'reply'
                  AND e.envelope->>'state' = 'pending'
                  ${channelClause}
                  ${backoffClause}
                  ${telegramOptOutClause}
                  ${profileOptOutClause}
                  AND NOT (
                    e.envelope->>'kind' IN ('faq', 'follow_up')
                    AND COALESCE(to_jsonb(c)->>'automation_state', 'auto') = 'human'
                  )
                  AND NOT (
                    e.envelope->>'kind' IN ('faq', 'acknowledgment', 'safety', 'follow_up')
                    AND COALESCE(ctrl.automation_enabled, false) = false
                  )
                  AND (
                    c.conversation_id LIKE 'conv_tg_%'
                    OR (to_jsonb(c)->>'last_inbound_at') IS NULL
                    OR (${checkNowIso}::timestamptz - (to_jsonb(c)->>'last_inbound_at')::timestamptz) < interval '24 hours'
                  )
                ORDER BY
                  CASE WHEN e.envelope->>'kind' = 'safety' THEN 0 ELSE 1 END ASC,
                  COALESCE((e.envelope->>'created_at')::timestamptz, '1970-01-01T00:00:00Z'::timestamptz) ASC,
                  e.event_id ASC
                LIMIT 1
              `.execute(trx)
            : await sql<{ event_id: string; conversation_id: string; environment: string }>`
                SELECT e.event_id, ev.conversation_id, ev.environment
                FROM persistence_effects e
                JOIN persistence_events ev ON ev.event_id = e.event_id
                JOIN persistence_conversations c ON c.conversation_id = ev.conversation_id
                WHERE e.kind = 'reply'
                  AND e.envelope->>'state' = 'pending'
                  ${channelClause}
                  ${backoffClause}
                  ${telegramOptOutClause}
                  ${profileOptOutClause}
                  AND NOT (
                    e.envelope->>'kind' IN ('faq', 'follow_up')
                    AND COALESCE(to_jsonb(c)->>'automation_state', 'auto') = 'human'
                  )
                  AND (
                    c.conversation_id LIKE 'conv_tg_%'
                    OR (to_jsonb(c)->>'last_inbound_at') IS NULL
                    OR (${checkNowIso}::timestamptz - (to_jsonb(c)->>'last_inbound_at')::timestamptz) < interval '24 hours'
                  )
                ORDER BY
                  CASE WHEN e.envelope->>'kind' = 'safety' THEN 0 ELSE 1 END ASC,
                  COALESCE((e.envelope->>'created_at')::timestamptz, '1970-01-01T00:00:00Z'::timestamptz) ASC,
                  e.event_id ASC
                LIMIT 1
              `.execute(trx);

          const candidate = peek.rows[0];
          if (!candidate) return null;
          if (!conversationMatchesChannel(candidate.conversation_id, channel)) {
            return null;
          }

          // 2. Lock persistence_controls FOR SHARE first (if present), then persistence_conversations FOR UPDATE
          // to strictly preserve global lock order: controls -> conversations -> effects.
          let automationEnabled = true;
          if (hasControlsTable) {
            const ctrlLock = await sql<{ automation_enabled: boolean }>`
              SELECT automation_enabled
              FROM persistence_controls
              WHERE environment = ${candidate.environment}
              FOR SHARE
            `.execute(trx);
            // Fail closed when persistence_controls exists and the row is absent or false.
            automationEnabled = ctrlLock.rows[0]?.automation_enabled === true;
          }

          const convLock = await sql<{ automation_state: string; last_inbound_at: string | null }>`
            SELECT COALESCE(to_jsonb(c)->>'automation_state', 'auto') AS automation_state,
                   (to_jsonb(c)->>'last_inbound_at') AS last_inbound_at
            FROM persistence_conversations c
            WHERE c.conversation_id = ${candidate.conversation_id}
            FOR UPDATE
          `.execute(trx);

          // 3. Lock persistence_effects SECOND (SKIP LOCKED for competing dispatchers).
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
            WHERE e.event_id = ${candidate.event_id}::uuid
              AND e.kind = 'reply'
              AND e.envelope->>'state' = 'pending'
            FOR UPDATE OF e SKIP LOCKED
          `.execute(trx);

          const row = result.rows[0];
          if (!row) return null;
          if (
            (row.envelope.kind === "faq" || row.envelope.kind === "follow_up") &&
            convLock.rows[0]?.automation_state === "human"
          ) {
            return null;
          }
          if (
            (row.envelope.kind === "faq" ||
              row.envelope.kind === "acknowledgment" ||
              row.envelope.kind === "safety" ||
              row.envelope.kind === "follow_up") &&
            !automationEnabled
          ) {
            return null;
          }
          const lastInboundAt = convLock.rows[0]?.last_inbound_at ?? null;
          // Telegram LIVE channel (test period) has NO 24-hour reply window (WhatsApp rule does not apply).
          if (!candidate.conversation_id.startsWith("conv_tg_") && lastInboundAt && !isWithin24hReplyWindow(lastInboundAt, checkNow)) {
            return null;
          }

          // Re-verify opt-out state under the locked row (opaque worker_ref only) so concurrent STOP never races a send.
          if (hasTelegramRoutesTable) {
            const tgOpt = await sql<{ opted_out: boolean }>`
              SELECT (opted_out_at IS NOT NULL) AS opted_out
              FROM desk_telegram_routes
              WHERE environment = ${row.environment}
                AND inbox_id = ${row.inbox_id}
                AND worker_ref = ${row.worker_ref}
              LIMIT 1
            `.execute(trx);
            if (tgOpt.rows[0]?.opted_out === true) {
              return null;
            }
          }
          if (hasWorkerProfilesTable) {
            const profOpt = await sql<{ opt_in_status: string }>`
              SELECT opt_in_status
              FROM worker_profiles
              WHERE worker_ref = ${row.worker_ref}
              LIMIT 1
            `.execute(trx);
            if (profOpt.rows[0]?.opt_in_status === "opted_out") {
              return null;
            }
          }

          // Acquire session advisory lock ONLY for this single row-locked candidate.
          const lockRes = await sql<{ locked: boolean }>`
            SELECT pg_try_advisory_lock(hashtextextended(${row.event_id}::text, 0)) AS locked
          `.execute(trx);
          if (!lockRes.rows[0]?.locked) return null;
          lockedEventId = row.event_id;

          const at = now().toISOString();
          const sending = appendHistory(row.envelope, { state: "sending", source: "core", at });
          const upd = await trx
            .updateTable("persistence_effects")
            .set({ envelope: JSON.stringify(sending) })
            .where("event_id", "=", row.event_id)
            .where("kind", "=", "reply")
            .executeTakeFirst();
          assertSingleRowUpdated(upd?.numUpdatedRows, "claimPendingToSending");

          return { ...row, envelope: sending };
        });

        if (!claimed) return false;
        if (options.onClaimedSending) {
          await options.onClaimedSending(claimed.event_id);
        }

        report.attempted += 1;
        const text = typeof claimed.decision_envelope.text === "string" ? claimed.decision_envelope.text : "";
        const rawFaqObj = claimed.envelope.faq as { card_id?: unknown } | null | undefined;
        const faqCardId =
          typeof rawFaqObj?.card_id === "string" && rawFaqObj.card_id.trim() ? rawFaqObj.card_id.trim() : null;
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
            ...(faqCardId ? { faq_card_id: faqCardId } : {}),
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
          const sendingAttempts = claimed.envelope.history.filter((h) => h.state === "sending").length;
          if (retryEnabled && isTransientChannelError(errorCode) && sendingAttempts < maxAttempts) {
            const nextBackoffMs = computeRetryBackoffMs(sendingAttempts, baseBackoffMs, maxBackoffMs);
            nextEnvelope = {
              ...appendHistory(claimed.envelope, { state: "pending", source: "reconciliation", at }),
              error_code: errorCode,
            };
            options.onRetryScheduled?.({
              eventId: claimed.event_id,
              attempt: sendingAttempts,
              errorCode,
              nextBackoffMs,
            });
          } else {
            nextEnvelope = {
              ...appendHistory(claimed.envelope, { state: "failed", source: "provider_response", at }),
              error_code: errorCode,
            };
            report.failed += 1;
          }
        }

        const fin = await conn
          .updateTable("persistence_effects")
          .set({ envelope: JSON.stringify(nextEnvelope) })
          .where("event_id", "=", claimed.event_id)
          .where("kind", "=", "reply")
          .executeTakeFirst();
        assertSingleRowUpdated(fin?.numUpdatedRows, "finalizeOutboundSend");

        return true;
      } finally {
        if (lockedEventId !== null) {
          await sql`SELECT pg_advisory_unlock(hashtextextended(${lockedEventId}::text, 0))`.execute(conn);
        }
      }
    });

    if (!processed) break;
  }

  return report;
}

/**
 * Applies a scoped delivery status observation from Meta status webhooks to the
 * matching outbound reply. Enforces the frozen forward-only delivery contract:
 *   accepted -> sent -> delivered -> read
 * Late 'failed' observations may only transition from 'accepted' or 'sent' and
 * never downgrade 'delivered' or 'read' replies. Multi-effect safe (scoped to
 * event_id AND kind = 'reply' with affected-row count validation).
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
      if (current !== "accepted" && current !== "sent") {
        return { matched: true, updated: false };
      }
      const updatedEnvelope: ReplyEnvelope = {
        ...appendHistory(row.envelope, { state: "failed", source: "status_webhook", at }),
        error_code: observation.error_code,
      };
      const res = await trx
        .updateTable("persistence_effects")
        .set({ envelope: JSON.stringify(updatedEnvelope) })
        .where("event_id", "=", row.event_id)
        .where("kind", "=", "reply")
        .executeTakeFirst();
      assertSingleRowUpdated(res?.numUpdatedRows, "applyDeliveryStatus:failed");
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
    const res = await trx
      .updateTable("persistence_effects")
      .set({ envelope: JSON.stringify(updatedEnvelope) })
      .where("event_id", "=", row.event_id)
      .where("kind", "=", "reply")
      .executeTakeFirst();
    assertSingleRowUpdated(res?.numUpdatedRows, "applyDeliveryStatus:advance");
    return { matched: true, updated: true };
  });
}
