// Protected PostgreSQL store for Telegram LIVE (test period) routing, disclosure/opt-out state,
// durable once-only disclosure claim, and inbound update_id deduplication.
// Strictly isolated from frozen core tables (persistence_events, persistence_cases, persistence_effects,
// persistence_audit_log, desk_staff_replies), which store ONLY opaque keyed-HMAC tokens.
// PUBLIC privileges are revoked on desk_telegram_routes and desk_telegram_updates.
// Never logs raw Telegram chat/user IDs.
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { isAutomationEnabled } from "../../core/cases/controls.ts";
import { stopActiveIntakeForConversationInTx } from "../../core/intake/intake-store.ts";
import {
  migrateTelegramRoutes,
  type Environment,
  type PersistenceDatabase,
} from "../../core/persistence/database.ts";
import type { DurableReceipt } from "../meta/receipt.ts";

// Private 1:1 Telegram chat & user IDs are strictly positive integer strings (1..20 digits).
const VALID_PRIVATE_TELEGRAM_ID = /^[1-9][0-9]{0,19}$/;

export interface TelegramRouteRecord {
  environment: Environment;
  inboxId: string;
  workerRef: string;
  conversationId: string;
  telegramChatId: string;
  telegramUserId: string;
}

export type TelegramDisclosureState = "pending" | "sending" | "delivered" | "unknown";

export interface TelegramRouteState {
  disclosedAt: string | null;
  disclosureDeliveredAt: string | null;
  disclosureLocale: "en" | "nl" | null;
  disclosureNoticeKey: string | null;
  disclosureState: TelegramDisclosureState | null;
  optedOutAt: string | null;
}

export interface PendingTelegramDisclosure {
  environment: Environment;
  inboxId: string;
  workerRef: string;
  conversationId: string;
  language: "en" | "nl";
  idempotencyKey: string;
}

export interface ClaimedTelegramDisclosure extends PendingTelegramDisclosure {
  claimId: string;
}

export function isValidPrivateTelegramId(value: unknown): value is string {
  return typeof value === "string" && VALID_PRIVATE_TELEGRAM_ID.test(value);
}

export async function ensureTelegramRoutesTable(db: Kysely<PersistenceDatabase>): Promise<void> {
  const check = await sql<{ routes_ok: boolean; updates_ok: boolean }>`
    SELECT
      to_regclass('public.desk_telegram_routes') IS NOT NULL AS routes_ok,
      to_regclass('public.desk_telegram_updates') IS NOT NULL AS updates_ok
  `.execute(db);
  if (!check.rows[0]?.routes_ok || !check.rows[0]?.updates_ok) {
    await migrateTelegramRoutes(db, "up");
  }
  await sql`REVOKE ALL ON TABLE desk_telegram_routes, desk_telegram_updates FROM PUBLIC`.execute(db);
}

export async function saveTelegramRoute(
  db: Kysely<PersistenceDatabase>,
  input: TelegramRouteRecord,
): Promise<void> {
  if (!isValidPrivateTelegramId(input.telegramChatId) || !isValidPrivateTelegramId(input.telegramUserId)) {
    throw new Error("telegram_invalid_route_id");
  }
  if (!input.workerRef.trim() || !input.inboxId.trim() || !input.conversationId.trim()) {
    throw new Error("telegram_invalid_route_scope");
  }
  await sql`
    INSERT INTO desk_telegram_routes
      (environment, inbox_id, worker_ref, conversation_id, telegram_chat_id, telegram_user_id, updated_at)
    VALUES
      (${input.environment}, ${input.inboxId}, ${input.workerRef}, ${input.conversationId},
       ${input.telegramChatId}, ${input.telegramUserId}, NOW())
    ON CONFLICT (environment, inbox_id, worker_ref)
    DO UPDATE SET
      conversation_id = EXCLUDED.conversation_id,
      telegram_chat_id = EXCLUDED.telegram_chat_id,
      telegram_user_id = EXCLUDED.telegram_user_id,
      updated_at = NOW()
  `.execute(db);
}

export async function getTelegramChatId(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; workerRef: string },
): Promise<string | undefined> {
  const res = await sql<{ telegram_chat_id: string }>`
    SELECT telegram_chat_id
    FROM desk_telegram_routes
    WHERE environment = ${lookup.environment}
      AND inbox_id = ${lookup.inboxId}
      AND worker_ref = ${lookup.workerRef}
    LIMIT 1
  `.execute(db);
  const chatId = res.rows[0]?.telegram_chat_id;
  return isValidPrivateTelegramId(chatId) ? chatId : undefined;
}

export async function getTelegramRouteState(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; workerRef: string },
): Promise<TelegramRouteState | null> {
  const res = await sql<{
    disclosed_at: Date | string | null;
    disclosure_delivered_at: Date | string | null;
    disclosure_locale: "en" | "nl" | null;
    disclosure_notice_key: string | null;
    disclosure_state: TelegramDisclosureState | null;
    opted_out_at: Date | string | null;
  }>`
    SELECT disclosed_at, disclosure_delivered_at, disclosure_locale, disclosure_notice_key, disclosure_state, opted_out_at
    FROM desk_telegram_routes
    WHERE environment = ${lookup.environment}
      AND inbox_id = ${lookup.inboxId}
      AND worker_ref = ${lookup.workerRef}
    LIMIT 1
  `.execute(db);
  const row = res.rows[0];
  if (!row) return null;
  return {
    disclosedAt: row.disclosed_at ? new Date(row.disclosed_at).toISOString() : null,
    disclosureDeliveredAt: row.disclosure_delivered_at ? new Date(row.disclosure_delivered_at).toISOString() : null,
    disclosureLocale: row.disclosure_locale === "nl" ? "nl" : row.disclosure_locale === "en" ? "en" : null,
    disclosureNoticeKey: row.disclosure_notice_key ?? null,
    disclosureState: row.disclosure_state ?? null,
    optedOutAt: row.opted_out_at ? new Date(row.opted_out_at).toISOString() : null,
  };
}

export async function isTelegramWorkerOptedOut(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; workerRef: string },
): Promise<boolean> {
  const routeRes = await sql<{ opted_out: boolean }>`
    SELECT (opted_out_at IS NOT NULL) AS opted_out
    FROM desk_telegram_routes
    WHERE environment = ${lookup.environment}
      AND inbox_id = ${lookup.inboxId}
      AND worker_ref = ${lookup.workerRef}
    LIMIT 1
  `.execute(db);
  if (routeRes.rows[0]?.opted_out === true) {
    return true;
  }
  const hasProfiles = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.worker_profiles') IS NOT NULL AS exists
  `.execute(db);
  if (hasProfiles.rows[0]?.exists) {
    const profRes = await sql<{ opt_in_status: string }>`
      SELECT opt_in_status
      FROM worker_profiles
      WHERE worker_ref = ${lookup.workerRef}
      LIMIT 1
    `.execute(db);
    if (profRes.rows[0]?.opt_in_status === "opted_out") {
      return true;
    }
  }
  return false;
}

/**
 * Persists first-contact disclosure marker (disclosed_at, disclosure_notice_key, disclosure_state='pending')
 * and persistence_conversations.first_contact_disclosed_at. Safe to run directly INSIDE the intake
 * PostgreSQL transaction so case/FAQ receipt and disclosure marker commit or roll back atomically.
 */
export async function markTelegramDisclosed(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    conversationId: string;
    language?: "en" | "nl";
    noticeKey?: string;
    at: string;
  },
): Promise<void> {
  const lang: "en" | "nl" = input.language === "nl" ? "nl" : "en";
  const noticeKey = input.noticeKey ?? `tg:disclosure:${input.environment}:${input.inboxId}:${input.workerRef}`;

  const run = async (exec: Kysely<PersistenceDatabase>): Promise<void> => {
    await sql`
      UPDATE desk_telegram_routes
      SET disclosed_at = COALESCE(disclosed_at, ${input.at}::timestamptz),
          disclosure_locale = COALESCE(disclosure_locale, ${lang}),
          disclosure_notice_key = COALESCE(disclosure_notice_key, ${noticeKey}),
          disclosure_state = COALESCE(disclosure_state, 'pending'),
          updated_at = ${input.at}::timestamptz
      WHERE environment = ${input.environment}
        AND inbox_id = ${input.inboxId}
        AND worker_ref = ${input.workerRef}
    `.execute(exec);

    await sql`
      UPDATE persistence_conversations
      SET first_contact_disclosed_at = COALESCE(first_contact_disclosed_at, ${input.at}::timestamptz)
      WHERE conversation_id = ${input.conversationId}
    `.execute(exec);

    const hasProfiles = await sql<{ exists: boolean }>`
      SELECT to_regclass('public.worker_profiles') IS NOT NULL AS exists
    `.execute(exec);
    if (hasProfiles.rows[0]?.exists) {
      await sql`
        INSERT INTO worker_profiles
          (worker_ref, environment, display_name, language, masked_phone, opt_in_status, updated_at)
        VALUES
          (${input.workerRef}, ${input.environment}, 'Worker', ${lang}, '', 'opted_in', ${input.at}::timestamptz)
        ON CONFLICT (worker_ref)
        DO UPDATE SET
          opt_in_status = CASE WHEN worker_profiles.opt_in_status = 'opted_out' THEN 'opted_out' ELSE 'opted_in' END,
          updated_at = ${input.at}::timestamptz
      `.execute(exec);
    }
  };

  if (db.isTransaction) {
    await run(db);
  } else {
    await db.transaction().execute(run);
  }
}

export type TelegramStoredUpdate =
  | DurableReceipt
  | { kind: "start" }
  | { kind: "callback"; effectKind: string };

export async function recordTelegramStartUpdateReceipt(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    updateId: number;
    workerRef: string;
    conversationId: string;
    at: string;
  },
): Promise<void> {
  const dedupeKey = `${input.environment}:${input.inboxId}:start:${input.updateId}`;
  await sql`
    INSERT INTO desk_telegram_updates
      (environment, inbox_id, update_id, dedupe_key, worker_ref, conversation_id,
       event_id, action_id, effect_kind, effect_id, received_at)
    VALUES
      (${input.environment}, ${input.inboxId}, ${input.updateId}, ${dedupeKey},
       ${input.workerRef}, ${input.conversationId}, 'start', 'start', 'start', 'start', ${input.at}::timestamptz)
    ON CONFLICT (environment, inbox_id, update_id) DO NOTHING
  `.execute(db);
}

/**
 * Atomically records a first-contact /start command in ONE PostgreSQL transaction:
 * upserts desk_telegram_routes, ensures persistence_conversations exists with
 * first_contact_disclosed_at set, sets disclosed_at / disclosure_notice_key /
 * disclosure_state='pending', and records the /start update_id receipt in
 * desk_telegram_updates — creating ZERO cases, events, decisions, or effects.
 */
export async function recordTelegramStartContact(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    updateId: number;
    workerRef: string;
    conversationId: string;
    telegramChatId: string;
    telegramUserId: string;
    language: "en" | "nl";
    noticeKey: string;
    at: string;
  },
): Promise<void> {
  const run = async (trx: Kysely<PersistenceDatabase>): Promise<void> => {
    await saveTelegramRoute(trx, {
      environment: input.environment,
      inboxId: input.inboxId,
      workerRef: input.workerRef,
      conversationId: input.conversationId,
      telegramChatId: input.telegramChatId,
      telegramUserId: input.telegramUserId,
    });

    await trx
      .insertInto("persistence_conversations")
      .values({
        conversation_id: input.conversationId,
        environment: input.environment,
        inbox_id: input.inboxId,
        worker_ref: input.workerRef,
      })
      .onConflict((oc) => oc.doNothing())
      .execute();

    await markTelegramDisclosed(trx, {
      environment: input.environment,
      inboxId: input.inboxId,
      workerRef: input.workerRef,
      conversationId: input.conversationId,
      language: input.language,
      noticeKey: input.noticeKey,
      at: input.at,
    });

    await recordTelegramStartUpdateReceipt(trx, {
      environment: input.environment,
      inboxId: input.inboxId,
      updateId: input.updateId,
      workerRef: input.workerRef,
      conversationId: input.conversationId,
      at: input.at,
    });
  };

  if (db.isTransaction) {
    await run(db);
  } else {
    await db.transaction().execute(run);
  }
}

/**
 * Atomic durable once-only claim for sending a pending first-contact disclosure notice.
 * Exactly ONE caller transitions disclosure_state 'pending' -> 'sending' with a unique claimId.
 * All concurrent callers (replays, recovery runs) receive null and MUST NOT send or retry.
 */
export async function claimTelegramDisclosureForSend(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    at: string;
  },
): Promise<ClaimedTelegramDisclosure | null> {
  const claimId = randomUUID();
  const res = await sql<{
    environment: Environment;
    inbox_id: string;
    worker_ref: string;
    conversation_id: string;
    disclosure_locale: string | null;
    disclosure_notice_key: string | null;
  }>`
    UPDATE desk_telegram_routes
    SET disclosure_state = 'sending',
        disclosure_claim_id = ${claimId},
        updated_at = ${input.at}::timestamptz
    WHERE environment = ${input.environment}
      AND inbox_id = ${input.inboxId}
      AND worker_ref = ${input.workerRef}
      AND disclosed_at IS NOT NULL
      AND disclosure_delivered_at IS NULL
      AND COALESCE(disclosure_state, 'pending') = 'pending'
      AND opted_out_at IS NULL
    RETURNING environment, inbox_id, worker_ref, conversation_id, disclosure_locale, disclosure_notice_key
  `.execute(db);

  const row = res.rows[0];
  if (!row) return null;
  return {
    claimId,
    environment: row.environment,
    inboxId: row.inbox_id,
    workerRef: row.worker_ref,
    conversationId: row.conversation_id,
    language: row.disclosure_locale === "nl" ? "nl" : "en",
    idempotencyKey:
      row.disclosure_notice_key ?? `tg:disclosure:${row.environment}:${row.inbox_id}:${row.worker_ref}`,
  };
}

/**
 * Finalizes an active disclosure claim owned by claimId:
 *   - 'delivered': marks disclosure_delivered_at and disclosure_state = 'delivered' (terminal).
 *   - 'failed': explicit Telegram rejection -> releases claim back to 'pending' so a later retry can claim it.
 *   - 'unknown': uncertain network/timeout outcome -> marks 'unknown' (zero automatic resend).
 */
export async function completeTelegramDisclosureClaim(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    claimId: string;
    outcome: "delivered" | "failed" | "unknown";
    at: string;
  },
): Promise<void> {
  if (input.outcome === "delivered") {
    await sql`
      UPDATE desk_telegram_routes
      SET disclosure_state = 'delivered',
          disclosure_delivered_at = COALESCE(disclosure_delivered_at, ${input.at}::timestamptz),
          updated_at = ${input.at}::timestamptz
      WHERE environment = ${input.environment}
        AND inbox_id = ${input.inboxId}
        AND worker_ref = ${input.workerRef}
        AND disclosure_claim_id = ${input.claimId}
    `.execute(db);
    return;
  }

  if (input.outcome === "failed") {
    await sql`
      UPDATE desk_telegram_routes
      SET disclosure_state = 'pending',
          disclosure_claim_id = NULL,
          updated_at = ${input.at}::timestamptz
      WHERE environment = ${input.environment}
        AND inbox_id = ${input.inboxId}
        AND worker_ref = ${input.workerRef}
        AND disclosure_claim_id = ${input.claimId}
        AND disclosure_delivered_at IS NULL
    `.execute(db);
    return;
  }

  await sql`
    UPDATE desk_telegram_routes
    SET disclosure_state = 'unknown',
        updated_at = ${input.at}::timestamptz
    WHERE environment = ${input.environment}
      AND inbox_id = ${input.inboxId}
      AND worker_ref = ${input.workerRef}
      AND disclosure_claim_id = ${input.claimId}
      AND disclosure_delivered_at IS NULL
  `.execute(db);
}

export async function markTelegramDisclosureDelivered(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    at: string;
  },
): Promise<void> {
  await sql`
    UPDATE desk_telegram_routes
    SET disclosure_state = 'delivered',
        disclosure_delivered_at = COALESCE(disclosure_delivered_at, ${input.at}::timestamptz),
        updated_at = ${input.at}::timestamptz
    WHERE environment = ${input.environment}
      AND inbox_id = ${input.inboxId}
      AND worker_ref = ${input.workerRef}
  `.execute(db);
}

export async function listPendingTelegramDisclosures(
  db: Kysely<PersistenceDatabase>,
  filter?: { environment?: Environment; inboxId?: string; workerRef?: string },
): Promise<PendingTelegramDisclosure[]> {
  const res = await sql<{
    environment: Environment;
    inbox_id: string;
    worker_ref: string;
    conversation_id: string;
    disclosure_locale: string | null;
    disclosure_notice_key: string | null;
  }>`
    SELECT environment, inbox_id, worker_ref, conversation_id, disclosure_locale, disclosure_notice_key
    FROM desk_telegram_routes
    WHERE disclosed_at IS NOT NULL
      AND disclosure_delivered_at IS NULL
      AND COALESCE(disclosure_state, 'pending') = 'pending'
      AND opted_out_at IS NULL
      AND (${filter?.environment ?? null}::text IS NULL OR environment = ${filter?.environment ?? null})
      AND (${filter?.inboxId ?? null}::text IS NULL OR inbox_id = ${filter?.inboxId ?? null})
      AND (${filter?.workerRef ?? null}::text IS NULL OR worker_ref = ${filter?.workerRef ?? null})
    ORDER BY disclosed_at ASC
  `.execute(db);

  return res.rows.map((row) => ({
    environment: row.environment,
    inboxId: row.inbox_id,
    workerRef: row.worker_ref,
    conversationId: row.conversation_id,
    language: row.disclosure_locale === "nl" ? "nl" : "en",
    idempotencyKey:
      row.disclosure_notice_key ?? `tg:disclosure:${row.environment}:${row.inbox_id}:${row.worker_ref}`,
  }));
}

/**
 * Atomically marks a Telegram worker opted out, suppresses any currently pending outbox replies,
 * and returns { newlyOptedOut: true } ONLY to the first caller that sets opted_out_at.
 */
export async function markTelegramOptedOut(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    conversationId?: string;
    language?: "en" | "nl";
    at: string;
  },
): Promise<{ newlyOptedOut: boolean }> {
  const run = async (trx: Kysely<PersistenceDatabase>): Promise<{ newlyOptedOut: boolean }> => {
    const upd = await sql<{ worker_ref: string }>`
      UPDATE desk_telegram_routes
      SET opted_out_at = ${input.at}::timestamptz,
          updated_at = ${input.at}::timestamptz
      WHERE environment = ${input.environment}
        AND inbox_id = ${input.inboxId}
        AND worker_ref = ${input.workerRef}
        AND opted_out_at IS NULL
      RETURNING worker_ref
    `.execute(trx);
    const newlyOptedOut = upd.rows.length === 1;

    const hasProfiles = await sql<{ exists: boolean }>`
      SELECT to_regclass('public.worker_profiles') IS NOT NULL AS exists
    `.execute(trx);
    if (hasProfiles.rows[0]?.exists) {
      const lang = input.language ?? "en";
      await sql`
        INSERT INTO worker_profiles
          (worker_ref, environment, display_name, language, masked_phone, opt_in_status, updated_at)
        VALUES
          (${input.workerRef}, ${input.environment}, 'Worker', ${lang}, '', 'opted_out', ${input.at}::timestamptz)
        ON CONFLICT (worker_ref)
        DO UPDATE SET
          opt_in_status = 'opted_out',
          updated_at = ${input.at}::timestamptz
      `.execute(trx);
    }

    // Suppress any already-queued pending outbound replies for this opted-out worker so they are never sent.
    const pendingEffects = await sql<{ event_id: string; effect_id: string; envelope: Record<string, unknown> }>`
      SELECT e.event_id, e.effect_id, e.envelope
      FROM persistence_effects e
      JOIN persistence_events ev ON ev.event_id = e.event_id
      WHERE e.kind = 'reply'
        AND e.envelope->>'state' = 'pending'
        AND ev.environment = ${input.environment}
        AND ev.inbox_id = ${input.inboxId}
        AND ev.worker_ref = ${input.workerRef}
      FOR UPDATE OF e
    `.execute(trx);

    for (const row of pendingEffects.rows) {
      const existingHistory = Array.isArray(row.envelope.history) ? row.envelope.history : [];
      const suppressedEnvelope = {
        ...row.envelope,
        state: "suppressed",
        history: [...existingHistory, { state: "suppressed", source: "core", at: input.at }],
      };
      await trx
        .updateTable("persistence_effects")
        .set({ envelope: JSON.stringify(suppressedEnvelope) })
        .where("event_id", "=", row.event_id)
        .where("kind", "=", "reply")
        .execute();
    }

    // Stop any active intake session for this opted-out worker atomically (D-11a).
    const convIdToStop =
      input.conversationId ??
      (
        await sql<{ conversation_id: string }>`
          SELECT conversation_id
          FROM desk_telegram_routes
          WHERE environment = ${input.environment}
            AND inbox_id = ${input.inboxId}
            AND worker_ref = ${input.workerRef}
          LIMIT 1
        `.execute(trx)
      ).rows[0]?.conversation_id;
    if (convIdToStop) {
      await stopActiveIntakeForConversationInTx(trx as never, {
        conversationId: convIdToStop,
        status: "stopped_by_worker",
        at: input.at,
      });
    }

    return { newlyOptedOut };
  };

  if (db.isTransaction) {
    return run(db);
  }
  return db.transaction().execute(run);
}

export async function getTelegramUpdateReceipt(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; updateId: number },
): Promise<TelegramStoredUpdate | null> {
  const res = await sql<{
    dedupe_key: string;
    worker_ref: string;
    conversation_id: string;
    event_id: string;
    action_id: string;
    effect_kind: string;
    effect_id: string;
  }>`
    SELECT dedupe_key, worker_ref, conversation_id, event_id, action_id, effect_kind, effect_id
    FROM desk_telegram_updates
    WHERE environment = ${lookup.environment}
      AND inbox_id = ${lookup.inboxId}
      AND update_id = ${lookup.updateId}
    LIMIT 1
  `.execute(db);
  const row = res.rows[0];
  if (!row) return null;
  if (row.effect_kind === "start") {
    return { kind: "start" };
  }
  if (
    row.effect_kind.startsWith("callback_") ||
    row.effect_kind === "menu_command" ||
    row.effect_kind === "language_command" ||
    row.effect_kind === "status_command" ||
    row.effect_kind === "stale_choice"
  ) {
    return { kind: "callback", effectKind: row.effect_kind };
  }
  return {
    dedupe_key: row.dedupe_key,
    environment: lookup.environment,
    inbox_id: lookup.inboxId,
    worker_ref: row.worker_ref,
    conversation_id: row.conversation_id,
    event_id: row.event_id,
    action_id: row.action_id,
    status: "replay",
    effect: {
      kind: row.effect_kind as "case" | "reply",
      id: row.effect_id,
    },
  };
}

export async function recordTelegramUpdateReceipt(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    updateId: number;
    receipt: DurableReceipt;
    at: string;
  },
): Promise<void> {
  await sql`
    INSERT INTO desk_telegram_updates
      (environment, inbox_id, update_id, dedupe_key, worker_ref, conversation_id,
       event_id, action_id, effect_kind, effect_id, received_at)
    VALUES
      (${input.environment}, ${input.inboxId}, ${input.updateId}, ${input.receipt.dedupe_key},
       ${input.receipt.worker_ref}, ${input.receipt.conversation_id}, ${input.receipt.event_id},
       ${input.receipt.action_id}, ${input.receipt.effect.kind}, ${input.receipt.effect.id}, ${input.at}::timestamptz)
    ON CONFLICT (environment, inbox_id, update_id) DO NOTHING
  `.execute(db);
}

export async function hasTelegramCallbackDedupeReceipt(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; dedupeKey: string },
): Promise<boolean> {
  const res = await sql<{ found: number }>`
    SELECT 1 AS found
    FROM desk_telegram_updates
    WHERE environment = ${lookup.environment}
      AND inbox_id = ${lookup.inboxId}
      AND dedupe_key = ${lookup.dedupeKey}
    LIMIT 1
  `.execute(db);
  return res.rows.length > 0;
}

export async function recordTelegramCallbackReceipt(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    updateId: number;
    dedupeKey: string;
    workerRef: string;
    conversationId: string;
    effectKind:
      | "callback_solved"
      | "callback_stopped"
      | "menu_command"
      | "language_command"
      | "status_command"
      | "stale_choice";
    effectId: string;
    at: string;
  },
): Promise<void> {
  await sql`
    INSERT INTO desk_telegram_updates
      (environment, inbox_id, update_id, dedupe_key, worker_ref, conversation_id,
       event_id, action_id, effect_kind, effect_id, received_at)
    VALUES
      (${input.environment}, ${input.inboxId}, ${input.updateId}, ${input.dedupeKey},
       ${input.workerRef}, ${input.conversationId}, ${`cb:${input.updateId}`},
       ${`cb:${input.updateId}`}, ${input.effectKind}, ${input.effectId}, ${input.at}::timestamptz)
    ON CONFLICT (environment, inbox_id, update_id) DO NOTHING
  `.execute(db);
}

export async function getTelegramAutomationControlState(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; conversationId: string },
): Promise<{ globalAutomationEnabled: boolean; conversationAutomationState: "auto" | "human" }> {
  // Single source of truth: fails closed (false) if persistence_controls row is absent.
  const globalAutomationEnabled = await isAutomationEnabled(db, lookup.environment);

  let conversationAutomationState: "auto" | "human" = "auto";
  const convRow = await sql<{ automation_state: string }>`
    SELECT automation_state
    FROM persistence_conversations
    WHERE conversation_id = ${lookup.conversationId}
    LIMIT 1
  `.execute(db);
  if (convRow.rows[0]?.automation_state === "human") {
    conversationAutomationState = "human";
  }

  return { globalAutomationEnabled, conversationAutomationState };
}

export interface TelegramCallbackFreshnessState {
  latestInboundEventMs: number | null;
  latestOpenCaseMs: number | null;
  latestActiveIntakeMs: number | null;
  latestCallbackSolvedMs: number | null;
  latestRecentFaqMs?: number | null;
}

export interface TelegramConversationStatusSummary {
  openCaseCount: number;
  latestCaseState: string | null;
  automationState: "auto" | "human";
  hasSolvedFeedback: boolean;
}

function parseTimestampMs(raw: Date | string | null | undefined): number | null {
  if (!raw) return null;
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Queries latest superseding timestamps for P2 stale/superseded faq_solved & faq_human
 * callback checks and reply-keyboard Solved validation (Spec 006 Slice 6B, FR-019, FR-023).
 * Guards optional tables with to_regclass.
 */
export async function getTelegramCallbackFreshnessState(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; conversationId: string },
): Promise<TelegramCallbackFreshnessState> {
  const [evRes, caseRes, faqRes, tableCheck] = await Promise.all([
    sql<{ latest_at: string | null }>`
      SELECT MAX(COALESCE(envelope->>'received_at', envelope->>'provider_timestamp')) AS latest_at
      FROM persistence_events
      WHERE environment = ${lookup.environment}
        AND inbox_id = ${lookup.inboxId}
        AND conversation_id = ${lookup.conversationId}
        AND COALESCE(envelope->>'kind', '') <> 'staff_reply_trigger'
    `.execute(db),
    sql<{ latest_at: Date | string | null }>`
      SELECT MAX(created_at) AS latest_at
      FROM persistence_cases
      WHERE environment = ${lookup.environment}
        AND inbox_id = ${lookup.inboxId}
        AND conversation_id = ${lookup.conversationId}
        AND state <> 'resolved'
    `.execute(db),
    sql<{ latest_at: string | null }>`
      SELECT MAX(pe.envelope->>'created_at') AS latest_at
      FROM persistence_effects pe
      JOIN persistence_events ev ON ev.event_id = pe.event_id
      WHERE ev.environment = ${lookup.environment}
        AND ev.inbox_id = ${lookup.inboxId}
        AND ev.conversation_id = ${lookup.conversationId}
        AND pe.kind = 'reply'
        AND pe.envelope->>'kind' = 'faq'
        AND COALESCE(pe.envelope->'faq'->>'card_id', '') <> 'FAQ-WELCOME'
        AND pe.envelope->>'state' IN ('pending', 'sending', 'accepted', 'sent', 'delivered', 'read', 'unknown')
    `.execute(db),
    sql<{ has_intake: boolean; has_tg_updates: boolean }>`
      SELECT
        to_regclass('public.case_intake_sessions') IS NOT NULL AS has_intake,
        to_regclass('public.desk_telegram_updates') IS NOT NULL AS has_tg_updates
    `.execute(db),
  ]);

  let latestActiveIntakeMs: number | null = null;
  if (tableCheck.rows[0]?.has_intake) {
    const intakeRes = await sql<{ latest_at: Date | string | null }>`
      SELECT MAX(created_at) AS latest_at
      FROM case_intake_sessions
      WHERE environment = ${lookup.environment}
        AND conversation_id = ${lookup.conversationId}
        AND status = 'active'
    `.execute(db);
    latestActiveIntakeMs = parseTimestampMs(intakeRes.rows[0]?.latest_at);
  }

  let latestCallbackSolvedMs: number | null = null;
  if (tableCheck.rows[0]?.has_tg_updates) {
    const solvedRes = await sql<{ latest_at: Date | string | null }>`
      SELECT MAX(received_at) AS latest_at
      FROM desk_telegram_updates
      WHERE environment = ${lookup.environment}
        AND inbox_id = ${lookup.inboxId}
        AND conversation_id = ${lookup.conversationId}
        AND effect_kind = 'callback_solved'
    `.execute(db);
    latestCallbackSolvedMs = parseTimestampMs(solvedRes.rows[0]?.latest_at);
  }

  return {
    latestInboundEventMs: parseTimestampMs(evRes.rows[0]?.latest_at),
    latestOpenCaseMs: parseTimestampMs(caseRes.rows[0]?.latest_at),
    latestActiveIntakeMs,
    latestCallbackSolvedMs,
    latestRecentFaqMs: parseTimestampMs(faqRes.rows[0]?.latest_at),
  };
}

/**
 * Queries live factual conversation status for the Telegram /status menu command (FR-023).
 * Zero PII, zero worker text, zero invented wait times or SLA promises.
 */
export async function getTelegramConversationStatusSummary(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; conversationId: string },
): Promise<TelegramConversationStatusSummary> {
  const [convRes, caseRes, tgUpdatesCheck] = await Promise.all([
    sql<{ automation_state: string }>`
      SELECT automation_state
      FROM persistence_conversations
      WHERE environment = ${lookup.environment}
        AND inbox_id = ${lookup.inboxId}
        AND conversation_id = ${lookup.conversationId}
      LIMIT 1
    `.execute(db),
    sql<{ state: string }>`
      SELECT state
      FROM persistence_cases
      WHERE environment = ${lookup.environment}
        AND inbox_id = ${lookup.inboxId}
        AND conversation_id = ${lookup.conversationId}
        AND state <> 'resolved'
      ORDER BY created_at DESC
    `.execute(db),
    sql<{ exists: boolean }>`
      SELECT to_regclass('public.desk_telegram_updates') IS NOT NULL AS exists
    `.execute(db),
  ]);

  let hasSolvedFeedback = false;
  if (tgUpdatesCheck.rows[0]?.exists) {
    const solvedRes = await sql<{ exists: boolean }>`
      SELECT EXISTS (
        SELECT 1
        FROM desk_telegram_updates
        WHERE environment = ${lookup.environment}
          AND inbox_id = ${lookup.inboxId}
          AND conversation_id = ${lookup.conversationId}
          AND effect_kind = 'callback_solved'
      ) AS exists
    `.execute(db);
    hasSolvedFeedback = solvedRes.rows[0]?.exists === true;
  }

  return {
    openCaseCount: caseRes.rows.length,
    latestCaseState: caseRes.rows[0]?.state ?? null,
    automationState: convRes.rows[0]?.automation_state === "human" ? "human" : "auto",
    hasSolvedFeedback,
  };
}
