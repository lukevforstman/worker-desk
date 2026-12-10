// Protected PostgreSQL lookup table for WAHA demo chatId routing (separate from frozen core tables).
// Core tables (persistence_events, persistence_cases, audit_log) store only opaque worker_ref.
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
