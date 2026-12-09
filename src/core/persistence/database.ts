import { readFile } from "node:fs/promises";
import { Kysely, PostgresDialect, sql } from "kysely";
import type { JSONColumnType } from "kysely";
import { Pool } from "pg";
import type { PoolConfig } from "pg";

export type Environment = "local" | "staging";
export type EffectKind = "case" | "reply";

export interface Inbox {
  environment: Environment;
  inbox_id: string;
  phone_number_id: string;
  provider_account_id: string;
}

interface ConversationScope {
  conversation_id: string;
  environment: Environment;
  inbox_id: string;
  worker_ref: string;
}

export interface PersistenceDatabase {
  persistence_inboxes: Inbox;
  persistence_conversations: ConversationScope;
  persistence_events: ConversationScope & {
    event_id: string;
    dedupe_key: string;
    envelope: JSONColumnType<Record<string, unknown>>;
  };
  persistence_decisions: {
    action_id: string;
    event_id: string;
    envelope: JSONColumnType<Record<string, unknown>>;
  };
  persistence_effects: {
    event_id: string;
    action_id: string;
    kind: EffectKind;
    effect_id: string;
    idempotency_key: string | null;
    envelope: JSONColumnType<Record<string, unknown>>;
  };
}

export function openPersistenceDatabase(config: PoolConfig): Kysely<PersistenceDatabase> {
  return new Kysely({ dialect: new PostgresDialect({ pool: new Pool(config) }) });
}

export async function migrateSlice1(db: Kysely<PersistenceDatabase>, direction: "up" | "down"): Promise<void> {
  const file = direction === "up" ? "0001_slice_1_persistence.up.sql" : "0001_slice_1_persistence.down.sql";
  const statement = await readFile(new URL(`../../../migrations/${file}`, import.meta.url), "utf8");
  await db.transaction().execute(async (trx) => {
    await sql.raw(statement).execute(trx);
  });
}
