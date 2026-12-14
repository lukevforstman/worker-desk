// Protected PostgreSQL store for Telegram LIVE (test period) routing, disclosure/opt-out state,
// and inbound update_id deduplication.
// Strictly isolated from frozen core tables (persistence_events, persistence_cases, persistence_effects,
// persistence_audit_log, desk_staff_replies), which store ONLY opaque keyed-HMAC tokens.
// PUBLIC privileges are revoked on desk_telegram_routes and desk_telegram_updates.
// Never logs raw Telegram chat/user IDs.
import { sql, type Kysely } from "kysely";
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

export interface TelegramRouteState {
  disclosedAt: string | null;
  optedOutAt: string | null;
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
  const res = await sql<{ disclosed_at: Date | string | null; opted_out_at: Date | string | null }>`
    SELECT disclosed_at, opted_out_at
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
    optedOutAt: row.opted_out_at ? new Date(row.opted_out_at).toISOString() : null,
  };
}

export async function markTelegramDisclosed(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    conversationId: string;
    language?: "en" | "nl";
    at: string;
  },
): Promise<void> {
  await sql`
    UPDATE desk_telegram_routes
    SET disclosed_at = COALESCE(disclosed_at, ${input.at}::timestamptz),
        updated_at = ${input.at}::timestamptz
    WHERE environment = ${input.environment}
      AND inbox_id = ${input.inboxId}
      AND worker_ref = ${input.workerRef}
  `.execute(db);

  await sql`
    UPDATE persistence_conversations
    SET first_contact_disclosed_at = COALESCE(first_contact_disclosed_at, ${input.at}::timestamptz)
    WHERE conversation_id = ${input.conversationId}
  `.execute(db);

  const hasProfiles = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.worker_profiles') IS NOT NULL AS exists
  `.execute(db);
  if (hasProfiles.rows[0]?.exists) {
    const lang = input.language ?? "en";
    const label = `Worker ${input.workerRef.slice(-6).toUpperCase()}`;
    await sql`
      INSERT INTO worker_profiles
        (worker_ref, environment, display_name, language, masked_phone, opt_in_status, updated_at)
      VALUES
        (${input.workerRef}, ${input.environment}, ${label}, ${lang}, 'Telegram (opaque)', 'opted_in', ${input.at}::timestamptz)
      ON CONFLICT (worker_ref)
      DO UPDATE SET
        opt_in_status = CASE WHEN worker_profiles.opt_in_status = 'opted_out' THEN 'opted_out' ELSE 'opted_in' END,
        updated_at = ${input.at}::timestamptz
    `.execute(db);
  }
}

export async function markTelegramOptedOut(
  db: Kysely<PersistenceDatabase>,
  input: {
    environment: Environment;
    inboxId: string;
    workerRef: string;
    language?: "en" | "nl";
    at: string;
  },
): Promise<void> {
  await sql`
    UPDATE desk_telegram_routes
    SET opted_out_at = COALESCE(opted_out_at, ${input.at}::timestamptz),
        updated_at = ${input.at}::timestamptz
    WHERE environment = ${input.environment}
      AND inbox_id = ${input.inboxId}
      AND worker_ref = ${input.workerRef}
  `.execute(db);

  const hasProfiles = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.worker_profiles') IS NOT NULL AS exists
  `.execute(db);
  if (hasProfiles.rows[0]?.exists) {
    const lang = input.language ?? "en";
    const label = `Worker ${input.workerRef.slice(-6).toUpperCase()}`;
    await sql`
      INSERT INTO worker_profiles
        (worker_ref, environment, display_name, language, masked_phone, opt_in_status, updated_at)
      VALUES
        (${input.workerRef}, ${input.environment}, ${label}, ${lang}, 'Telegram (opaque)', 'opted_out', ${input.at}::timestamptz)
      ON CONFLICT (worker_ref)
      DO UPDATE SET
        opt_in_status = 'opted_out',
        updated_at = ${input.at}::timestamptz
    `.execute(db);
  }
}

export async function getTelegramUpdateReceipt(
  db: Kysely<PersistenceDatabase>,
  lookup: { environment: Environment; inboxId: string; updateId: number },
): Promise<DurableReceipt | null> {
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
