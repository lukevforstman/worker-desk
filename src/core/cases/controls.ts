// Slice S5: Global Automation Kill Switch & 24-Hour Reply Window Eligibility (A5, A6, A7d, A10).
// Aligned strictly with Migration 0002 schema (persistence_controls, persistence_audit_log,
// persistence_conversations.last_inbound_at).
// Global deadlock-free lock order:
//   persistence_controls (FOR UPDATE / FOR SHARE) -> persistence_conversations -> persistence_cases -> persistence_effects
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { Environment, PersistenceDatabase } from "../persistence/database.ts";

export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

export type ControlErrorCode = "invalid_input" | "not_found" | "version_conflict";

export class ControlError extends Error {
  readonly code: ControlErrorCode;
  constructor(code: ControlErrorCode) {
    super(`Control update rejected: ${code}`);
    this.name = "ControlError";
    this.code = code;
  }
}

export interface AutomationControlState {
  environment: Environment;
  automation_enabled: boolean;
  version: number;
  updated_by: string;
  updated_at: string;
}

export interface SetAutomationEnabledCommand {
  environment: Environment;
  automation_enabled: boolean;
  expected_version: number;
  actor: string;
  at: string;
}

function isIsoDateTime(value: string): boolean {
  const t = Date.parse(value);
  return Number.isFinite(t) && value.includes("T");
}

function assertStaffActor(actor: string): string {
  const trimmed = actor.trim();
  if (!trimmed || trimmed.toLowerCase() === "system" || trimmed.toLowerCase().startsWith("system:")) {
    throw new ControlError("invalid_input");
  }
  return trimmed;
}

/**
 * Pure 24-hour WhatsApp customer-service reply window check (A10).
 * Returns true iff lastInboundAt is present, valid, and strictly less than 24 hours before `now`.
 * Clock skew where lastInboundAt is slightly in the future is treated as within window.
 */
export function isWithin24hReplyWindow(lastInboundAt: Date | string | null | undefined, now: Date): boolean {
  if (!lastInboundAt) return false;
  const inboundMs = lastInboundAt instanceof Date ? lastInboundAt.getTime() : Date.parse(lastInboundAt);
  if (!Number.isFinite(inboundMs)) return false;
  return now.getTime() - inboundMs < REPLY_WINDOW_MS;
}

/**
 * Reads the current global kill-switch state for an environment.
 * Fails closed (automation_enabled = false) if the row is absent.
 */
export async function getAutomationControl(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
): Promise<AutomationControlState> {
  const row = await db
    .selectFrom("persistence_controls")
    .selectAll()
    .where("environment", "=", environment)
    .executeTakeFirst();

  if (!row) {
    return {
      environment,
      automation_enabled: false,
      version: 0,
      updated_by: "default",
      updated_at: new Date(0).toISOString(),
    };
  }

  return {
    environment: row.environment,
    automation_enabled: row.automation_enabled,
    version: row.version,
    updated_by: row.updated_by,
    updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

/**
 * Checks whether global automation is enabled for the environment.
 * Fails closed (false) whenever persistence_controls exists and the row is absent or false.
 * Preserves 0001-only compatibility (returns true) when persistence_controls does not exist.
 */
export async function isAutomationEnabled(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
): Promise<boolean> {
  const probe = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.persistence_controls') IS NOT NULL AS exists
  `.execute(db);
  if (!probe.rows[0]?.exists) return true;
  const ctrl = await getAutomationControl(db, environment);
  return ctrl.automation_enabled === true;
}

/**
 * Atomically updates persistence_controls.automation_enabled with optimistic locking,
 * non-system staff actor enforcement, and an immutable redacted audit log entry.
 */
export async function setAutomationEnabled(
  db: Kysely<PersistenceDatabase>,
  cmd: SetAutomationEnabledCommand,
): Promise<AutomationControlState & { audit_id: string }> {
  const actor = assertStaffActor(cmd.actor);
  if (
    !isIsoDateTime(cmd.at) ||
    !Number.isSafeInteger(cmd.expected_version) ||
    cmd.expected_version < 0
  ) {
    throw new ControlError("invalid_input");
  }

  return db.transaction().execute(async (trx) => {
    await trx
      .insertInto("persistence_controls")
      .values({
        environment: cmd.environment,
        automation_enabled: false,
        version: 0,
        updated_by: actor,
        updated_at: cmd.at,
      })
      .onConflict((oc) => oc.column("environment").doNothing())
      .execute();

    const existing = await trx
      .selectFrom("persistence_controls")
      .selectAll()
      .where("environment", "=", cmd.environment)
      .forUpdate()
      .executeTakeFirstOrThrow();

    if (existing.version !== cmd.expected_version) {
      throw new ControlError("version_conflict");
    }

    const nextVersion = existing.version + 1;
    const upd = await trx
      .updateTable("persistence_controls")
      .set({
        automation_enabled: cmd.automation_enabled,
        version: nextVersion,
        updated_by: actor,
        updated_at: cmd.at,
      })
      .where("environment", "=", cmd.environment)
      .where("version", "=", cmd.expected_version)
      .executeTakeFirst();

    if (Number(upd?.numUpdatedRows ?? 0n) !== 1) {
      throw new ControlError("version_conflict");
    }

    const auditId = randomUUID();
    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: auditId,
        environment: cmd.environment,
        entity_kind: "control",
        entity_id: `automation:${cmd.environment}`,
        action: cmd.automation_enabled ? "automation_enable" : "automation_disable",
        actor,
        revision: nextVersion,
        at: cmd.at,
      })
      .execute();

    return {
      environment: cmd.environment,
      automation_enabled: cmd.automation_enabled,
      version: nextVersion,
      updated_by: actor,
      updated_at: cmd.at,
      audit_id: auditId,
    };
  });
}
