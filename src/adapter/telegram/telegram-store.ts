// Protected PostgreSQL store for Telegram DEMO transport routing (worker_ref -> telegram_chat_id, telegram_user_id).
// DEMO ONLY — strictly isolated from frozen core tables (persistence_events, persistence_cases,
// persistence_effects, persistence_audit_log, desk_staff_replies), which store ONLY opaque keyed-HMAC tokens.
// PUBLIC privileges are revoked on desk_telegram_routes. Never logs raw Telegram chat/user IDs.
import { sql, type Kysely } from "kysely";
import {
  migrateTelegramRoutes,
  type Environment,
  type PersistenceDatabase,
} from "../../core/persistence/database.ts";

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

export function isValidPrivateTelegramId(value: unknown): value is string {
  return typeof value === "string" && VALID_PRIVATE_TELEGRAM_ID.test(value);
}

export async function ensureTelegramRoutesTable(db: Kysely<PersistenceDatabase>): Promise<void> {
  const check = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.desk_telegram_routes') IS NOT NULL AS exists
  `.execute(db);
  if (!check.rows[0]?.exists) {
    await migrateTelegramRoutes(db, "up");
  }
  await sql`REVOKE ALL ON TABLE desk_telegram_routes FROM PUBLIC`.execute(db);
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
