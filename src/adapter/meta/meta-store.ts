// Protected PostgreSQL store for Meta WhatsApp Cloud API recipient routing (worker_ref -> wa_id).
// Strictly isolated from frozen core tables (persistence_events, persistence_cases, persistence_effects,
// persistence_audit_log), which store ONLY opaque salted worker_ref and conversation_id tokens.
// PUBLIC privileges are revoked on desk_meta_routes. Never logs raw phone numbers / wa_ids.
import { createHash, createHmac } from "node:crypto";
import { sql, type Kysely } from "kysely";
import {
  migrateMetaCloudRoutes,
  type Environment,
  type PersistenceDatabase,
} from "../../core/persistence/database.ts";
import { resolveConfig, type MetaAdapterConfig } from "./config.ts";

const VALID_WA_ID = /^[0-9]{7,20}$/;

export interface MetaWaRouteRecord {
  workerRef: string;
  environment: Environment;
  inboxId: string;
  conversationId: string;
  waId: string;
}

export function isValidMetaWaId(value: unknown): value is string {
  return typeof value === "string" && VALID_WA_ID.test(value);
}

export async function ensureMetaRoutesTable(db: Kysely<PersistenceDatabase>): Promise<void> {
  const existsRes = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.desk_meta_routes') IS NOT NULL AS exists
  `.execute(db);
  if (!existsRes.rows[0]?.exists) {
    await migrateMetaCloudRoutes(db, "up");
  }
  await sql`REVOKE ALL ON TABLE desk_meta_routes FROM PUBLIC`.execute(db);
}

export async function saveMetaWaRoute(
  db: Kysely<PersistenceDatabase>,
  input: MetaWaRouteRecord,
): Promise<void> {
  if (!isValidMetaWaId(input.waId)) {
    throw new Error("meta_invalid_wa_id");
  }
  if (!input.workerRef.trim() || !input.inboxId.trim() || !input.conversationId.trim()) {
    throw new Error("meta_invalid_route_scope");
  }
  await sql`
    INSERT INTO desk_meta_routes (environment, inbox_id, worker_ref, conversation_id, wa_id, updated_at)
    VALUES (${input.environment}, ${input.inboxId}, ${input.workerRef}, ${input.conversationId}, ${input.waId}, NOW())
    ON CONFLICT (environment, inbox_id, worker_ref)
    DO UPDATE SET
      conversation_id = EXCLUDED.conversation_id,
      wa_id = EXCLUDED.wa_id,
      updated_at = NOW()
  `.execute(db);
}

export async function getMetaWaId(
  db: Kysely<PersistenceDatabase>,
  lookup: { workerRef: string; environment: Environment; inboxId: string },
): Promise<string | undefined> {
  const res = await sql<{ wa_id: string }>`
    SELECT wa_id
    FROM desk_meta_routes
    WHERE environment = ${lookup.environment}
      AND inbox_id = ${lookup.inboxId}
      AND worker_ref = ${lookup.workerRef}
    LIMIT 1
  `.execute(db);
  const waId = res.rows[0]?.wa_id;
  return isValidMetaWaId(waId) ? waId : undefined;
}

/**
 * Extracts scoped (worker_ref -> wa_id) routes from an ALREADY signature-verified Meta webhook body
 * using the exact same opaque worker_ref / conversation_id derivation as normalize.ts.
 * Keeps raw wa_id completely out of InboundEvent, transcripts, and frozen core tables.
 */
export function extractMetaRoutesFromVerifiedWebhook(
  rawBody: Uint8Array,
  config: MetaAdapterConfig,
): MetaWaRouteRecord[] {
  const resolved = resolveConfig(config);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(rawBody).toString("utf8"));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const root = parsed as Record<string, unknown>;
  if (root.object !== "whatsapp_business_account" || !Array.isArray(root.entry)) return [];

  const routes: MetaWaRouteRecord[] = [];
  for (const entry of root.entry) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== "string" || !resolved.wabas.has(e.id) || !Array.isArray(e.changes)) continue;

    for (const change of e.changes) {
      if (!change || typeof change !== "object" || Array.isArray(change)) continue;
      const ch = change as Record<string, unknown>;
      if (ch.field !== "messages" || !ch.value || typeof ch.value !== "object" || Array.isArray(ch.value)) continue;
      const val = ch.value as Record<string, unknown>;
      const meta = val.metadata;
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) continue;
      const phoneNumberId = (meta as Record<string, unknown>).phone_number_id;
      if (typeof phoneNumberId !== "string") continue;
      const inboxId = resolved.inboxByPhoneNumberId.get(phoneNumberId);
      if (!inboxId || !Array.isArray(val.messages)) continue;

      for (const msg of val.messages) {
        if (!msg || typeof msg !== "object" || Array.isArray(msg)) continue;
        const m = msg as Record<string, unknown>;
        const bsuid = m.from_user_id;
        const fromDigits = m.from;
        if (typeof bsuid !== "string" || !bsuid.trim()) continue;
        if (resolved.stagingAdmitted !== null && !resolved.stagingAdmitted.has(bsuid)) continue;
        if (!isValidMetaWaId(fromDigits)) continue;

        const workerRef = createHmac("sha256", resolved.workerRefSalt).update(bsuid, "utf8").digest("hex");
        const conversationId = `conv-${createHash("sha256")
          .update(`${resolved.environment}\n${inboxId}\n${workerRef}`)
          .digest("hex")
          .slice(0, 32)}`;
        routes.push({
          workerRef,
          environment: resolved.environment,
          inboxId,
          conversationId,
          waId: fromDigits,
        });
      }
    }
  }
  return routes;
}
