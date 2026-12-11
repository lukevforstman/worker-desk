// Protected PostgreSQL lookup tables for WAHA demo routing & provider IDs (separate from frozen core tables).
// Core tables (persistence_events, persistence_cases, persistence_effects, audit_log) store only opaque tokens.
import { sql, type Kysely } from "kysely";
import type { PersistenceDatabase } from "../../core/persistence/database.ts";

export async function ensureWahaRoutesTable(db: Kysely<PersistenceDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS desk_waha_routes (
      worker_ref TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS desk_waha_message_ids (
      opaque_provider_message_id TEXT PRIMARY KEY,
      raw_provider_message_id TEXT NOT NULL,
      reply_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.execute(db);
}

export async function saveWahaChatRoute(
  db: Kysely<PersistenceDatabase>,
  input: { workerRef: string; conversationId: string; chatId: string },
): Promise<void> {
  await sql`
    INSERT INTO desk_waha_routes (worker_ref, conversation_id, chat_id, updated_at)
    VALUES (${input.workerRef}, ${input.conversationId}, ${input.chatId}, NOW())
    ON CONFLICT (worker_ref)
    DO UPDATE SET
      conversation_id = EXCLUDED.conversation_id,
      chat_id = EXCLUDED.chat_id,
      updated_at = NOW()
  `.execute(db);
}

export async function getWahaChatId(
  db: Kysely<PersistenceDatabase>,
  workerRef: string,
): Promise<string | undefined> {
  const res = await sql<{ chat_id: string }>`
    SELECT chat_id FROM desk_waha_routes WHERE worker_ref = ${workerRef} LIMIT 1
  `.execute(db);
  return res.rows[0]?.chat_id;
}

export async function saveWahaProviderMessageId(
  db: Kysely<PersistenceDatabase>,
  input: {
    opaqueProviderMessageId: string;
    rawProviderMessageId: string;
    replyId: string;
    conversationId: string;
  },
): Promise<void> {
  await sql`
    INSERT INTO desk_waha_message_ids (opaque_provider_message_id, raw_provider_message_id, reply_id, conversation_id, created_at)
    VALUES (${input.opaqueProviderMessageId}, ${input.rawProviderMessageId}, ${input.replyId}, ${input.conversationId}, NOW())
    ON CONFLICT (opaque_provider_message_id) DO NOTHING
  `.execute(db);
}

export async function getRawWahaProviderMessageId(
  db: Kysely<PersistenceDatabase>,
  opaqueProviderMessageId: string,
): Promise<string | undefined> {
  const res = await sql<{ raw_provider_message_id: string }>`
    SELECT raw_provider_message_id
    FROM desk_waha_message_ids
    WHERE opaque_provider_message_id = ${opaqueProviderMessageId}
    LIMIT 1
  `.execute(db);
  return res.rows[0]?.raw_provider_message_id;
}
