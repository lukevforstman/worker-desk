// ENG-03 Staff Desk PostgreSQL Store (Stage 1, no AI, real PostgreSQL — zero mocks).
// Reuses existing Stage 1 core modules without duplication:
//   - Kill Switch & 24h window: src/core/cases/controls.ts (D5, D6)
//   - Claim & Takeover: src/core/cases/takeover.ts (D3)
//   - Case Lifecycle (wait/resume/release/resolve/reopen): src/core/cases/lifecycle.ts (D8, D9)
//   - Explicit Handback: src/core/cases/handback.ts (D3)
//   - Durable Outbox: src/integration/outbound-dispatch.ts (D4)
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { TELEGRAM_DISCLOSURE_TEXT, TELEGRAM_OPTOUT_TEXT } from "../adapter/telegram/telegram-ingress.ts";
import {
  listLlmUnderstandingTracesForConversation,
  type LlmUnderstandingTraceRecord,
} from "../core/ai/understanding-trace-store.ts";
import {
  getAutomationControl,
  isWithin24hReplyWindow,
  setAutomationEnabled,
  type AutomationControlState,
} from "../core/cases/controls.ts";
import { handbackConversationToAuto } from "../core/cases/handback.ts";
import {
  CaseLifecycleError,
  transitionCase,
  type CaseActorScope,
  type CaseEnvelopeRecord,
  type OutcomeCode,
} from "../core/cases/lifecycle.ts";
import { claimCaseWithTakeover } from "../core/cases/takeover.ts";
import {
  getBulkCaseIntakeBadges,
  getCaseIntakeSummary,
  getConversationIntakeSummary,
  stopActiveIntakeForConversationInTx,
} from "../core/intake/intake-store.ts";
import {
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  REDACTED_SENSITIVE_TRANSCRIPT_TEXT,
  sanitizeTranscriptForStorage,
} from "../core/policy/policy-engine.ts";
import type { TranscriptRedactionOverride } from "../core/routing/decision-gate.ts";
import {
  migrateTriageTaskDeskV1,
  type CaseQueue,
  type Environment,
  type NextActionType,
  type PersistenceDatabase,
  type TriageCategory,
  type TriagePriority,
  type WaitingOn,
  type WorkerLanguage,
} from "../core/persistence/database.ts";
import { dispatchPendingReplies, type OutboundSender } from "../integration/outbound-dispatch.ts";
import {
  classifyMaskedPhoneRejection,
  defaultWorkerProfile,
  isGenuineMaskedPhone,
  isLegacyDefaultWorkerName,
  isOpaqueNonPhoneRef,
  legacyDefaultMaskedPhone,
  sanitizeMaskedPhone,
  sanitizeWorkerDisplayName,
  sanitizeWorkerProfile,
  type MaskSanitizeContext,
  type MaskedPhoneRejectionReason,
} from "./worker-masking.ts";
import {
  CONTROLLED_TAGS,
  assignOrReassignCase,
  computeTaskDeskGroups,
  computeTriageViewCounts,
  computeWindowBadge,
  createCaseTask,
  heartbeatCasePresence,
  inferDefaultCategory,
  inferDefaultPriority,
  isDueTodayOrEarlier,
  listWhatsappTemplates,
  sendTemplateReplyGuarded,
  sortTriageCases,
  suggestAssigneeForCase,
  TriageValidationError,
  updateCaseTask,
  updateCaseTriageMeta,
  upsertWorkerProfile,
  validateResolveGate,
  type CaseEventRow,
  type CaseTaskRow,
  type CaseTriageMeta,
  type StaffAssigneeInfo,
  type SuggestedAssignee,
  type TaskDeskGroups,
  type TriageViewId,
  type WhatsappTemplateRow,
  type WindowBadgeState,
  type WorkerProfileRow,
} from "./triage-store.ts";

export type CaseChannel = "Telegram" | "WhatsApp";

const TIMELINE_CAUSAL_RANK: Readonly<Record<string, number>> = {
  start_command: 0,
  worker: 1,
  worker_command: 1,
  disclosure: 2,
  safety: 3,
  faq: 4,
  callback_solved: 4.5,
  acknowledgment: 5,
  follow_up: 6,
  optout: 7,
  staff_reply: 8,
  internal_note: 9,
};

/**
 * Deterministic timeline comparator:
 *   1. Timestamp ascending (ISO-8601 Date.parse, invalid -> 0)
 *   2. Causal message kind order for equal timestamps
 *   3. Stable item id tiebreaker
 */
export function sortTimelineDeterministic<T extends { id: string; kind: string; at: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    const safeA = Number.isFinite(ta) ? ta : 0;
    const safeB = Number.isFinite(tb) ? tb : 0;
    if (safeA !== safeB) return safeA - safeB;
    const ra = TIMELINE_CAUSAL_RANK[a.kind] ?? 50;
    const rb = TIMELINE_CAUSAL_RANK[b.kind] ?? 50;
    if (ra !== rb) return ra - rb;
    return a.id.localeCompare(b.id);
  });
}

/** Derives channel label strictly from conversation_id prefix (NO schema change). */
export function deriveCaseChannel(conversationId: string): CaseChannel {
  return conversationId.startsWith("conv_tg_") ? "Telegram" : "WhatsApp";
}

export const FROZEN_OUTCOME_CODES: readonly OutcomeCode[] = [
  "answered",
  "action_completed",
  "referred",
  "worker_withdrew",
  "duplicate",
];

export type DeskRole = "staff" | "admin";

export interface StaffAccount {
  username: string;
  actor: string;
  displayName: string;
  role: DeskRole;
  roleEn: string;
  roleNl: string;
  allowedQueues: readonly CaseQueue[];
  languages: readonly WorkerLanguage[];
  canManageKillSwitch: boolean;
}

export interface DeskAdminCredentials {
  readonly account: StaffAccount;
  readonly password: string;
}

// Synthetic Stage 1 staff directory (D7: simple login username === password for Stage 1 only;
// NOT final invite-only + MFA + recovery A8e-f).
// Every staff account has role: "staff". canManageKillSwitch is separate and NEVER grants admin.
export const STAFF_DIRECTORY: Readonly<Record<string, StaffAccount>> = {
  joost: {
    username: "joost",
    actor: "staff-joost",
    displayName: "Joost",
    role: "staff",
    roleEn: "Operations & Payroll Lead",
    roleNl: "Teamleider Uitvoering & Salaris",
    allowedQueues: ["intake", "operations", "payroll", "safety"],
    languages: ["nl", "en"],
    canManageKillSwitch: true,
  },
  elvijs: {
    username: "elvijs",
    actor: "staff-elvijs",
    displayName: "Elvijs",
    role: "staff",
    roleEn: "Intake & Operations Coordinator",
    roleNl: "Coördinator Intake & Uitvoering",
    allowedQueues: ["intake", "operations"],
    languages: ["en", "nl", "pl"],
    canManageKillSwitch: false,
  },
  dorine: {
    username: "dorine",
    actor: "staff-dorine",
    displayName: "Dorine",
    role: "staff",
    roleEn: "Welfare & Intake Specialist",
    roleNl: "Welzijn & Intake Specialist",
    allowedQueues: ["intake", "operations", "restricted_welfare"],
    languages: ["nl", "en", "ro"],
    canManageKillSwitch: false,
  },
};

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a, "utf8").digest();
  const hashB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(hashA, hashB);
}

export const DESK_STAFF_PASSWORD_ENV_VARS: Readonly<Record<string, string>> = {
  joost: "DESK_STAFF_PASSWORD_JOOST",
  elvijs: "DESK_STAFF_PASSWORD_ELVIJS",
  dorine: "DESK_STAFF_PASSWORD_DORINE",
};

/**
 * Loads env-backed staff passwords for STAFF_DIRECTORY accounts (names documented in .env.example).
 * Blank or whitespace-only values are ignored so missing secrets always fail closed.
 */
export function loadDeskStaffPasswords(env: NodeJS.ProcessEnv = process.env): ReadonlyMap<string, string> {
  const passwords = new Map<string, string>();
  for (const [username, envKey] of Object.entries(DESK_STAFF_PASSWORD_ENV_VARS)) {
    const raw = typeof env[envKey] === "string" ? env[envKey] : "";
    if (raw.trim().length > 0) {
      passwords.set(username, raw);
    }
  }
  return passwords;
}

/**
 * Verifies a Staff Desk login.
 * - In staging (and any non-local environment): strictly env-backed & fail-closed (constant-time match;
 *   missing env password ALWAYS returns null; username === password is NEVER accepted).
 * - In local dev/test ONLY: uses env password if configured, otherwise allows local-only fallback
 *   username === password (never enabled in staging).
 */
export function verifyDeskStaffLogin(
  usernameRaw: string,
  passwordRaw: string,
  environment: Environment,
  envPasswords: ReadonlyMap<string, string>,
): StaffAccount | null {
  const username = usernameRaw.trim().toLowerCase();
  if (!username || !passwordRaw) return null;
  const staffEntry = STAFF_DIRECTORY[username];
  if (!staffEntry) return null;

  const configuredPassword = envPasswords.get(username);
  if (configuredPassword !== undefined) {
    return timingSafeStringEqual(passwordRaw, configuredPassword) ? staffEntry : null;
  }

  // Strictly local-dev fallback ONLY (never active in staging).
  if (environment === "local") {
    const passwordLower = passwordRaw.trim().toLowerCase();
    return passwordLower !== "" && timingSafeStringEqual(passwordLower, username) ? staffEntry : null;
  }
  return null;
}

/**
 * Loads the single dedicated admin account strictly from environment variables:
 *   - DESK_ADMIN_USERNAME
 *   - DESK_ADMIN_PASSWORD
 *
 * Fail-closed: if either variable is missing/blank, or if DESK_ADMIN_USERNAME collides
 * with a staff account in STAFF_DIRECTORY, returns null (no admin account exists; NO
 * default or fallback credentials ever).
 */
export function loadDeskAdminCredentials(env: NodeJS.ProcessEnv = process.env): DeskAdminCredentials | null {
  const rawUser = typeof env.DESK_ADMIN_USERNAME === "string" ? env.DESK_ADMIN_USERNAME.trim().toLowerCase() : "";
  const rawPass = typeof env.DESK_ADMIN_PASSWORD === "string" ? env.DESK_ADMIN_PASSWORD : "";
  if (!rawUser || !rawPass.trim()) return null;
  if (Object.prototype.hasOwnProperty.call(STAFF_DIRECTORY, rawUser)) return null;

  return {
    account: {
      username: rawUser,
      actor: "desk-admin",
      displayName: "Admin",
      role: "admin",
      roleEn: "System Administrator",
      roleNl: "Systeembeheerder",
      allowedQueues: [],
      languages: ["en", "nl"],
      canManageKillSwitch: false,
    },
    password: rawPass,
  };
}

/**
 * Constant-time credential verification for the dedicated env-configured admin account.
 * Returns the StaffAccount (role: "admin", without password) on match, or null otherwise.
 */
export function verifyDeskAdminLogin(
  usernameRaw: string,
  passwordRaw: string,
  adminCreds: DeskAdminCredentials | null,
): StaffAccount | null {
  if (!adminCreds) return null;
  const username = usernameRaw.trim().toLowerCase();
  if (!username || !passwordRaw) return null;
  const userOk = timingSafeStringEqual(username, adminCreds.account.username);
  const passOk = timingSafeStringEqual(passwordRaw, adminCreds.password);
  return userOk && passOk ? adminCreds.account : null;
}

export interface DeskTranscriptRow {
  text_ref: string;
  conversation_id: string;
  environment: Environment;
  body: string;
  created_at: string;
}

export interface DeskNoteRow {
  note_id: string;
  case_id: string;
  conversation_id: string;
  environment: Environment;
  actor: string;
  body: string;
  created_at: string;
}

export interface DeskStaffReplyRow {
  reply_id: string;
  outbox_event_id?: string | null;
  case_id: string;
  conversation_id: string;
  environment: Environment;
  actor: string;
  body: string;
  state: "pending" | "sending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "unknown";
  retry_of: string | null;
  provider_message_id: string | null;
  client_idempotency_key?: string | null;
  deduplicated?: boolean;
  created_at: string;
  updated_at: string;
}

export interface DeskUnknownReplyItem {
  reply_id: string;
  outbox_event_id?: string | null;
  case_id: string | null;
  conversation_id: string;
  environment: Environment;
  actor: string;
  body: string;
  state: "unknown";
  retry_of: string | null;
  provider_message_id: string | null;
  source: "staff_reply" | "bot_effect";
  created_at: string;
  updated_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WAMID_PATTERN = /^wamid\./;

/**
 * Ensures ENG-03 Stage 1 operational tables exist alongside Migrations 0001 & 0002.
 * Non-destructive so Slice 1 / Migration 0002 up/down tests remain unaffected.
 */
export async function ensureDeskTables(db: Kysely<PersistenceDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS desk_transcripts (
      text_ref text PRIMARY KEY,
      conversation_id text NOT NULL REFERENCES persistence_conversations(conversation_id),
      environment text NOT NULL CHECK (environment IN ('local', 'staging')),
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT NOW()
    );
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS desk_internal_notes (
      note_id uuid PRIMARY KEY,
      case_id text NOT NULL REFERENCES persistence_cases(case_id),
      conversation_id text NOT NULL REFERENCES persistence_conversations(conversation_id),
      environment text NOT NULL CHECK (environment IN ('local', 'staging')),
      actor text NOT NULL,
      body text NOT NULL,
      created_at timestamptz NOT NULL
    );
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS desk_staff_replies (
      reply_id uuid PRIMARY KEY,
      outbox_event_id uuid NULL REFERENCES persistence_events(event_id),
      case_id text NOT NULL REFERENCES persistence_cases(case_id),
      conversation_id text NOT NULL REFERENCES persistence_conversations(conversation_id),
      environment text NOT NULL CHECK (environment IN ('local', 'staging')),
      actor text NOT NULL,
      body text NOT NULL,
      state text NOT NULL CHECK (state IN ('pending','sending','accepted','sent','delivered','read','failed','unknown')),
      retry_of uuid NULL REFERENCES desk_staff_replies(reply_id),
      provider_message_id text NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL
    );
    ALTER TABLE desk_staff_replies
      ADD COLUMN IF NOT EXISTS outbox_event_id uuid NULL REFERENCES persistence_events(event_id);
    ALTER TABLE desk_staff_replies
      ADD COLUMN IF NOT EXISTS client_idempotency_key text NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS desk_staff_replies_case_client_idem_uidx
      ON desk_staff_replies (case_id, client_idempotency_key)
      WHERE client_idempotency_key IS NOT NULL;
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS desk_staff_duty (
      environment text NOT NULL CHECK (environment IN ('local', 'staging')),
      actor text NOT NULL,
      on_duty boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT NOW(),
      PRIMARY KEY (environment, actor)
    );
  `.execute(db);

  // Ensure Migration 0003 (Triage & Task Desk v1) tables exist idempotently.
  const triageExists = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.case_triage_meta') IS NOT NULL AS exists
  `.execute(db);
  if (!triageExists.rows[0]?.exists) {
    await migrateTriageTaskDeskV1(db, "up");
  }

  // Idempotent backfill for existing worker_profiles rows carrying legacy broken masks
  // ("+31 6 **** rker", "Telegram (opaque)", "Worker worker", or raw phone digits).
  await backfillWorkerProfileMasks(db);
}

/**
 * Loads persisted operator On-Duty status from desk_staff_duty for an environment,
 * defaulting any unrecorded STAFF_DIRECTORY actor to true (FR-014, zero manual migration).
 */
export async function loadStaffDutyMap(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
): Promise<Map<string, boolean>> {
  const dutyMap = new Map<string, boolean>(Object.values(STAFF_DIRECTORY).map((s) => [s.actor, true]));
  const existsRes = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.desk_staff_duty') IS NOT NULL AS exists
  `.execute(db);
  if (!existsRes.rows[0]?.exists) return dutyMap;
  const rowsRes = await sql<{ actor: string; on_duty: boolean }>`
    SELECT actor, on_duty
    FROM desk_staff_duty
    WHERE environment = ${environment}
  `.execute(db);
  for (const row of rowsRes.rows) {
    dutyMap.set(row.actor, Boolean(row.on_duty));
  }
  return dutyMap;
}

/**
 * Persists operator On-Duty status in desk_staff_duty so availability survives refreshes and restarts.
 */
export async function setStaffDuty(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  actor: string,
  onDuty: boolean,
  at: string,
): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS desk_staff_duty (
      environment text NOT NULL CHECK (environment IN ('local', 'staging')),
      actor text NOT NULL,
      on_duty boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT NOW(),
      PRIMARY KEY (environment, actor)
    );
  `.execute(db);
  await sql`
    INSERT INTO desk_staff_duty (environment, actor, on_duty, updated_at)
    VALUES (${environment}, ${actor}, ${onDuty}, ${at}::timestamptz)
    ON CONFLICT (environment, actor)
    DO UPDATE SET on_duty = EXCLUDED.on_duty, updated_at = EXCLUDED.updated_at
  `.execute(db);
}

export interface BackfillMaskProvenanceResult {
  checked: number;
  updated: number;
  reasons: {
    opaque_channel_phone: number;
    legacy_fabricated_mask: number;
    invalid_or_raw_phone: number;
    legacy_default_name: number;
  };
}

/**
 * Idempotently cleans existing worker_profiles rows in PostgreSQL using channel and legacy
 * provenance checks (Telegram worker_ref / conv_tg_* / desk_telegram_routes, legacy
 * defaultWorkerProfile fabricated masks including numeric-tail slices, opaque placeholders,
 * and raw phone digits) without touching genuine masked phone numbers or real worker names.
 */
export async function backfillWorkerProfileMasks(
  db: Kysely<PersistenceDatabase>,
): Promise<BackfillMaskProvenanceResult> {
  const reasons = {
    opaque_channel_phone: 0,
    legacy_fabricated_mask: 0,
    invalid_or_raw_phone: 0,
    legacy_default_name: 0,
  };
  const tables = await sql<{
    has_profiles: boolean;
    has_conversations: boolean;
    has_tg_routes: boolean;
  }>`
    SELECT
      to_regclass('public.worker_profiles') IS NOT NULL AS has_profiles,
      to_regclass('public.persistence_conversations') IS NOT NULL AS has_conversations,
      to_regclass('public.desk_telegram_routes') IS NOT NULL AS has_tg_routes
  `.execute(db);
  const probe = tables.rows[0];
  if (!probe?.has_profiles) {
    return { checked: 0, updated: 0, reasons };
  }

  const telegramRefs = new Set<string>();
  if (probe.has_conversations) {
    const convRows = await sql<{ worker_ref: string }>`
      SELECT DISTINCT worker_ref
      FROM persistence_conversations
      WHERE conversation_id LIKE 'conv_tg_%'
    `.execute(db);
    for (const r of convRows.rows) telegramRefs.add(r.worker_ref);
  }
  if (probe.has_tg_routes) {
    const routeRows = await sql<{ worker_ref: string }>`
      SELECT DISTINCT worker_ref
      FROM desk_telegram_routes
    `.execute(db);
    for (const r of routeRows.rows) telegramRefs.add(r.worker_ref);
  }

  const rows = await db
    .selectFrom("worker_profiles")
    .select(["worker_ref", "display_name", "masked_phone"])
    .execute();

  const pendingUpdates: Array<{ worker_ref: string; display_name: string; masked_phone: string }> = [];
  for (const row of rows) {
    const channel = telegramRefs.has(row.worker_ref) ? "Telegram" : undefined;
    const phoneCtx = { workerRef: row.worker_ref, channel, displayName: row.display_name };
    const nextName = sanitizeWorkerDisplayName(row.display_name, row.worker_ref);
    const rejection = classifyMaskedPhoneRejection(row.masked_phone, phoneCtx);
    const nextPhone = rejection === null ? String(row.masked_phone).trim() : "";

    const nameChanged = nextName !== row.display_name;
    const phoneChanged = nextPhone !== row.masked_phone;
    if (nameChanged || phoneChanged) {
      if (nameChanged) reasons.legacy_default_name += 1;
      if (phoneChanged && rejection && rejection !== "empty") {
        reasons[rejection] += 1;
      }
      pendingUpdates.push({
        worker_ref: row.worker_ref,
        display_name: nextName,
        masked_phone: nextPhone,
      });
    }
  }

  if (pendingUpdates.length > 0) {
    await db.transaction().execute(async (trx) => {
      for (const upd of pendingUpdates) {
        await sql`
          UPDATE worker_profiles
          SET display_name = ${upd.display_name}, masked_phone = ${upd.masked_phone}, updated_at = NOW()
          WHERE worker_ref = ${upd.worker_ref}
        `.execute(trx);
      }
    });
  }

  return { checked: rows.length, updated: pendingUpdates.length, reasons };
}

export async function storeProtectedTranscript(
  db: Kysely<PersistenceDatabase>,
  input: {
    text_ref: string;
    conversation_id: string;
    environment: Environment;
    body: string;
    created_at?: string;
    redactionOverride?: TranscriptRedactionOverride;
  },
): Promise<void> {
  const sanitized = sanitizeTranscriptForStorage(input.body);
  const body =
    input.redactionOverride === "sensitive_identifier"
      ? REDACTED_SENSITIVE_TRANSCRIPT_TEXT
      : input.redactionOverride === "health_details"
        ? REDACTED_HEALTH_TRANSCRIPT_TEXT
        : sanitized.body;
  await sql`
    INSERT INTO desk_transcripts (text_ref, conversation_id, environment, body, created_at)
    VALUES (${input.text_ref}, ${input.conversation_id}, ${input.environment}, ${body}, ${input.created_at ?? new Date().toISOString()}::timestamptz)
    ON CONFLICT (text_ref) DO UPDATE SET body = CASE
      WHEN desk_transcripts.body = ${REDACTED_SENSITIVE_TRANSCRIPT_TEXT} OR desk_transcripts.body = ${REDACTED_HEALTH_TRANSCRIPT_TEXT}
        THEN desk_transcripts.body
      WHEN EXCLUDED.body = ${REDACTED_SENSITIVE_TRANSCRIPT_TEXT} OR EXCLUDED.body = ${REDACTED_HEALTH_TRANSCRIPT_TEXT}
        THEN EXCLUDED.body
      ELSE desk_transcripts.body
    END
  `.execute(db);
}

export async function addInternalNote(
  db: Kysely<PersistenceDatabase>,
  input: { case_id: string; body: string; scope: CaseActorScope; at: string },
): Promise<DeskNoteRow> {
  const body = input.body.trim();
  if (!body || body.length > 1000) {
    throw new CaseLifecycleError("invalid_input");
  }

  return db.transaction().execute(async (trx) => {
    const kase = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "conversation_id", "environment", "inbox_id", "queue", "state", "assignee"])
      .where("case_id", "=", input.case_id)
      .where("environment", "=", input.scope.environment)
      .where("inbox_id", "=", input.scope.inbox_id)
      .executeTakeFirst();
    if (!kase) throw new CaseLifecycleError("not_found");
    if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");
    // D2: Owner-only internal notes — case must be claimed by the acting operator first.
    if (kase.state === "open" || !kase.assignee || kase.assignee !== input.scope.actor) {
      throw new CaseLifecycleError("forbidden");
    }

    const noteId = randomUUID();
    await sql`
      INSERT INTO desk_internal_notes (note_id, case_id, conversation_id, environment, actor, body, created_at)
      VALUES (${noteId}::uuid, ${kase.case_id}, ${kase.conversation_id}, ${kase.environment}, ${input.scope.actor}, ${body}, ${input.at}::timestamptz)
    `.execute(trx);

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: kase.environment,
        entity_kind: "case",
        entity_id: kase.case_id,
        action: "case_internal_note",
        actor: input.scope.actor,
        revision: null,
        at: input.at,
      })
      .execute();

    return {
      note_id: noteId,
      case_id: kase.case_id,
      conversation_id: kase.conversation_id,
      environment: kase.environment,
      actor: input.scope.actor,
      body,
      created_at: input.at,
    };
  });
}

export async function createStaffReply(
  db: Kysely<PersistenceDatabase>,
  input: {
    case_id: string;
    body: string;
    scope: CaseActorScope;
    at: string;
    now?: Date;
    retry_of?: string | null;
    /** Client-supplied per-submit idempotency key to prevent double-sends. */
    idempotency_key?: string | null;
    /** Optional real provider OutboundSender. Without a provider confirmation, reply stays 'pending' in shared outbox. */
    outboundSender?: OutboundSender;
  },
): Promise<DeskStaffReplyRow> {
  const body = input.body.trim();
  if (!body || body.length > 1000) {
    throw new CaseLifecycleError("invalid_input");
  }
  const clientIdemKey =
    typeof input.idempotency_key === "string" && input.idempotency_key.trim().length > 0
      ? input.idempotency_key.trim().slice(0, 128)
      : null;

  const queued = await db.transaction().execute(async (trx) => {
    const kase = await trx
      .selectFrom("persistence_cases")
      .selectAll()
      .where("case_id", "=", input.case_id)
      .where("environment", "=", input.scope.environment)
      .where("inbox_id", "=", input.scope.inbox_id)
      .executeTakeFirst();
    if (!kase) throw new CaseLifecycleError("not_found");
    if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");
    if (kase.assignee !== input.scope.actor) throw new CaseLifecycleError("forbidden");
    if (kase.state === "resolved") throw new CaseLifecycleError("invalid_transition");

    const conv = await trx
      .selectFrom("persistence_conversations")
      .selectAll()
      .where("conversation_id", "=", kase.conversation_id)
      .forUpdate()
      .executeTakeFirstOrThrow();

    // Double-send idempotency check under conversation lock: if this (case_id, client_idempotency_key)
    // was already submitted, return the exact existing row without creating duplicate outbox entries.
    if (clientIdemKey) {
      const existing = await sql<DeskStaffReplyRow>`
        SELECT r.reply_id,
               r.outbox_event_id,
               r.case_id,
               r.conversation_id,
               r.environment,
               r.actor,
               r.body,
               COALESCE(pe.envelope->>'state', r.state) AS state,
               r.retry_of,
               COALESCE(pe.envelope->>'provider_message_id', r.provider_message_id) AS provider_message_id,
               r.client_idempotency_key,
               r.created_at,
               r.updated_at
        FROM desk_staff_replies r
        LEFT JOIN persistence_effects pe ON pe.effect_id = r.reply_id::text AND pe.kind = 'reply'
        WHERE r.case_id = ${kase.case_id}
          AND r.client_idempotency_key = ${clientIdemKey}
        LIMIT 1
      `.execute(trx);
      const dup = existing.rows[0];
      if (dup) {
        return {
          ...dup,
          created_at: new Date(dup.created_at).toISOString(),
          updated_at: new Date(dup.updated_at).toISOString(),
          deduplicated: true,
        };
      }
    }

    // D6 (A10): Enforce WhatsApp 24-hour reply window server-side (Telegram live channel has NO 24h window).
    const checkNow = input.now ?? new Date(input.at);
    const isTelegramConv = kase.conversation_id.startsWith("conv_tg_");
    if (!isTelegramConv && !isWithin24hReplyWindow(conv.last_inbound_at, checkNow)) {
      const err = new Error("24-hour reply window expired");
      (err as Error & { code: string }).code = "window_expired";
      throw err;
    }

    // D4 (A7c): If retrying, verify target is a known 'failed' reply in the same case (checked against shared outbox).
    if (input.retry_of) {
      const prev = await sql<{ reply_id: string; state: string; case_id: string }>`
        SELECT r.reply_id,
               COALESCE(pe.envelope->>'state', r.state) AS state,
               r.case_id
        FROM desk_staff_replies r
        LEFT JOIN persistence_effects pe ON pe.effect_id = r.reply_id::text AND pe.kind = 'reply'
        WHERE r.reply_id = ${input.retry_of}::uuid
      `.execute(trx);
      const orig = prev.rows[0];
      if (!orig || orig.case_id !== kase.case_id || orig.state !== "failed") {
        throw new CaseLifecycleError("invalid_transition");
      }
    }

    const replyId = randomUUID();
    const outboxEventId = randomUUID();
    const outboxActionId = randomUUID();
    const idempotencyKey = `staff_reply:${replyId}`;

    // D4 (K02 FR-10): Queue staff reply into the REAL shared durable outbox (persistence_effects)
    // in 'pending' state with provider_message_id = null. Never fabricate local 'accepted' status.
    await trx
      .insertInto("persistence_events")
      .values({
        event_id: outboxEventId,
        environment: kase.environment,
        inbox_id: kase.inbox_id,
        worker_ref: kase.worker_ref,
        conversation_id: kase.conversation_id,
        dedupe_key: `${kase.environment}:${kase.inbox_id}:staff_reply:${replyId}`,
        envelope: JSON.stringify({
          event_id: outboxEventId,
          kind: "staff_reply_trigger",
          case_id: kase.case_id,
          actor: input.scope.actor,
          received_at: input.at,
        }),
      })
      .execute();

    await trx
      .insertInto("persistence_decisions")
      .values({
        action_id: outboxActionId,
        event_id: outboxEventId,
        envelope: JSON.stringify({
          action_id: outboxActionId,
          event_id: outboxEventId,
          conversation_id: kase.conversation_id,
          source: "staff",
          kind: "staff_reply",
          text: body,
        }),
      })
      .execute();

    const replyEnvelope = {
      reply_id: replyId,
      conversation_id: kase.conversation_id,
      source_event_id: outboxEventId,
      case_id: kase.case_id,
      action_id: outboxActionId,
      idempotency_key: idempotencyKey,
      kind: "human",
      faq: null,
      actor: input.scope.actor,
      state: "pending",
      provider_message_id: null,
      ...(input.retry_of ? { retry_of: input.retry_of } : {}),
      history: [{ state: "pending", source: "staff", at: input.at }],
      created_at: input.at,
    };

    await trx
      .insertInto("persistence_effects")
      .values({
        event_id: outboxEventId,
        action_id: outboxActionId,
        kind: "reply",
        effect_id: replyId,
        idempotency_key: idempotencyKey,
        envelope: JSON.stringify(replyEnvelope),
      })
      .execute();

    await sql`
      INSERT INTO desk_staff_replies
        (reply_id, outbox_event_id, case_id, conversation_id, environment, actor, body, state, retry_of, provider_message_id, client_idempotency_key, created_at, updated_at)
      VALUES
        (${replyId}::uuid, ${outboxEventId}::uuid, ${kase.case_id}, ${kase.conversation_id}, ${kase.environment}, ${input.scope.actor},
         ${body}, 'pending', ${input.retry_of ?? null}::uuid, NULL, ${clientIdemKey}, ${input.at}::timestamptz, ${input.at}::timestamptz)
    `.execute(trx);

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: kase.environment,
        entity_kind: "reply",
        entity_id: replyId,
        action: input.retry_of ? "staff_reply_retry" : "staff_reply_queued",
        actor: input.scope.actor,
        revision: null,
        at: input.at,
      })
      .execute();

    return {
      reply_id: replyId,
      outbox_event_id: outboxEventId,
      case_id: kase.case_id,
      conversation_id: kase.conversation_id,
      environment: kase.environment,
      actor: input.scope.actor,
      body,
      state: "pending" as DeskStaffReplyRow["state"],
      retry_of: input.retry_of ?? null,
      provider_message_id: null as string | null,
      client_idempotency_key: clientIdemKey,
      deduplicated: false,
      created_at: input.at,
      updated_at: input.at,
    };
  });

  // Never re-dispatch a deduplicated replay of an already-submitted reply.
  if (queued.deduplicated) {
    return queued;
  }

  // If a real OutboundSender is wired, dispatch through the shared outbox dispatcher
  // scoped strictly to this conversation's channel so Telegram and WhatsApp never cross-claim.
  if (input.outboundSender) {
    const dispatchNow = input.now ?? new Date(input.at);
    const channel = queued.conversation_id.startsWith("conv_tg_") ? "telegram" : "whatsapp";
    await dispatchPendingReplies(db, input.outboundSender, { now: () => dispatchNow, maxBatch: 10, channel });
    const synced = await sql<{ state: DeskStaffReplyRow["state"]; provider_message_id: string | null }>`
      SELECT (envelope->>'state') AS state, (envelope->>'provider_message_id') AS provider_message_id
      FROM persistence_effects
      WHERE event_id = ${queued.outbox_event_id}::uuid AND kind = 'reply'
      LIMIT 1
    `.execute(db);
    const latest = synced.rows[0];
    if (latest) {
      await sql`
        UPDATE desk_staff_replies
        SET state = ${latest.state}, provider_message_id = ${latest.provider_message_id}, updated_at = ${input.at}::timestamptz
        WHERE reply_id = ${queued.reply_id}::uuid
      `.execute(db);
      return {
        ...queued,
        state: latest.state,
        provider_message_id: latest.provider_message_id,
      };
    }
  }

  return queued;
}

export async function reconcileUnknownReply(
  db: Kysely<PersistenceDatabase>,
  input: {
    reply_id: string;
    resolution: "accepted" | "failed";
    provider_message_id?: string | null;
    scope: CaseActorScope;
    at: string;
  },
): Promise<{ reply_id: string; state: "accepted" | "failed"; provider_message_id: string | null }> {
  const replyId = typeof input.reply_id === "string" ? input.reply_id.trim() : "";
  if (!replyId) throw new CaseLifecycleError("not_found");

  // Reconciling to 'accepted' requires an actual provider_message_id matching ^wamid\. (contracts/reply.schema.json).
  const confirmedPmid =
    input.resolution === "accepted"
      ? typeof input.provider_message_id === "string" && input.provider_message_id.trim()
        ? input.provider_message_id.trim()
        : null
      : null;
  if (input.resolution === "accepted" && (!confirmedPmid || !WAMID_PATTERN.test(confirmedPmid))) {
    throw new CaseLifecycleError("invalid_input");
  }

  return db.transaction().execute(async (trx) => {
    // 1. Check staff-authored replies ONLY when reply_id is a valid UUID and desk_staff_replies table exists
    // (avoids PG 22P02 500 on ::uuid cast and works cleanly on minimal DBs without desk_staff_replies).
    const hasStaffRepliesTable = UUID_PATTERN.test(replyId)
      ? Boolean(
          (
            await sql<{ exists: boolean }>`
              SELECT to_regclass('public.desk_staff_replies') IS NOT NULL AS exists
            `.execute(trx)
          ).rows[0]?.exists,
        )
      : false;
    if (hasStaffRepliesTable) {
      const res = await sql<{
        reply_id: string;
        outbox_event_id: string | null;
        case_id: string;
        state: string;
        environment: Environment;
        outbox_envelope: Record<string, unknown> | null;
      }>`
        SELECT r.reply_id,
               r.outbox_event_id,
               r.case_id,
               COALESCE(pe.envelope->>'state', r.state) AS state,
               r.environment,
               pe.envelope AS outbox_envelope
        FROM desk_staff_replies r
        LEFT JOIN persistence_effects pe ON pe.effect_id = r.reply_id::text AND pe.kind = 'reply'
        WHERE r.reply_id = ${replyId}::uuid
        FOR UPDATE OF r
      `.execute(trx);
      const row = res.rows[0];
      if (row) {
        if (row.state !== "unknown") throw new CaseLifecycleError("invalid_transition");

        const kase = await trx
          .selectFrom("persistence_cases")
          .select(["queue", "environment", "inbox_id"])
          .where("case_id", "=", row.case_id)
          .where("environment", "=", input.scope.environment)
          .where("inbox_id", "=", input.scope.inbox_id)
          .executeTakeFirst();
        if (!kase) throw new CaseLifecycleError("not_found");
        if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");

        if (row.outbox_event_id && row.outbox_envelope) {
          const prevHist = Array.isArray(row.outbox_envelope.history) ? row.outbox_envelope.history : [];
          const updatedEnv = {
            ...row.outbox_envelope,
            state: input.resolution,
            provider_message_id: confirmedPmid,
            history: [...prevHist, { state: input.resolution, source: "reconciliation", at: input.at }],
          };
          await trx
            .updateTable("persistence_effects")
            .set({ envelope: JSON.stringify(updatedEnv) })
            .where("event_id", "=", row.outbox_event_id)
            .where("kind", "=", "reply")
            .execute();
        }

        await sql`
          UPDATE desk_staff_replies
          SET state = ${input.resolution}, provider_message_id = ${confirmedPmid}, updated_at = ${input.at}::timestamptz
          WHERE reply_id = ${row.reply_id}::uuid
        `.execute(trx);

        await trx
          .insertInto("persistence_audit_log")
          .values({
            audit_id: randomUUID(),
            environment: kase.environment,
            entity_kind: "reply",
            entity_id: row.reply_id,
            action: `reply_reconciled_${input.resolution}`,
            actor: input.scope.actor,
            revision: null,
            at: input.at,
          })
          .execute();

        return { reply_id: row.reply_id, state: input.resolution, provider_message_id: confirmedPmid };
      }
    }

    // 2. Fallback: bot-authored persistence_effects (both case-linked via persistence_case_events and bot-only case_id IS NULL).
    const botRes = await sql<{
      effect_id: string;
      event_id: string;
      action_id: string;
      environment: Environment;
      envelope: Record<string, unknown>;
      case_id: string | null;
      case_queue: CaseQueue | null;
    }>`
      SELECT pe.effect_id,
             pe.event_id,
             pe.action_id,
             ev.environment,
             pe.envelope,
             pce.case_id,
             pc.queue AS case_queue
      FROM persistence_effects pe
      JOIN persistence_events ev ON ev.event_id = pe.event_id
      LEFT JOIN persistence_case_events pce ON pce.event_id = pe.event_id
      LEFT JOIN persistence_cases pc ON pc.case_id = pce.case_id
      WHERE pe.effect_id = ${replyId}
        AND pe.kind = 'reply'
        AND ev.environment = ${input.scope.environment}
        AND ev.inbox_id = ${input.scope.inbox_id}
      LIMIT 1
      FOR UPDATE OF pe
    `.execute(trx);
    const botRow = botRes.rows[0];
    if (!botRow) throw new CaseLifecycleError("not_found");

    const currentState = typeof botRow.envelope.state === "string" ? botRow.envelope.state : "";
    if (currentState !== "unknown") throw new CaseLifecycleError("invalid_transition");

    // I7 RBAC: case-linked bot replies follow linked case's queue; bot-only (pce.case_id IS NULL) require intake permission.
    if (botRow.case_id !== null) {
      if (!botRow.case_queue || !input.scope.allowedQueues.includes(botRow.case_queue)) {
        throw new CaseLifecycleError("forbidden");
      }
    } else if (!input.scope.allowedQueues.includes("intake")) {
      throw new CaseLifecycleError("forbidden");
    }

    const prevHist = Array.isArray(botRow.envelope.history) ? botRow.envelope.history : [];
    const updatedEnv = {
      ...botRow.envelope,
      state: input.resolution,
      provider_message_id: confirmedPmid,
      history: [...prevHist, { state: input.resolution, source: "reconciliation", at: input.at }],
    };
    await trx
      .updateTable("persistence_effects")
      .set({ envelope: JSON.stringify(updatedEnv) })
      .where("event_id", "=", botRow.event_id)
      .where("action_id", "=", botRow.action_id)
      .where("kind", "=", "reply")
      .execute();

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: botRow.environment,
        entity_kind: "reply",
        entity_id: botRow.effect_id,
        action: `reply_reconciled_${input.resolution}`,
        actor: input.scope.actor,
        revision: null,
        at: input.at,
      })
      .execute();

    return { reply_id: botRow.effect_id, state: input.resolution, provider_message_id: confirmedPmid };
  });
}

export {
  classifyMaskedPhoneRejection,
  defaultWorkerProfile,
  isGenuineMaskedPhone,
  isLegacyDefaultWorkerName,
  isOpaqueNonPhoneRef,
  legacyDefaultMaskedPhone,
  sanitizeMaskedPhone,
  sanitizeWorkerDisplayName,
  sanitizeWorkerProfile,
  type MaskSanitizeContext,
  type MaskedPhoneRejectionReason,
};

export async function buildStaffAssigneeDirectory(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  inboxId: string,
  now: Date,
  dutyMap?: ReadonlyMap<string, boolean>,
): Promise<StaffAssigneeInfo[]> {
  const activeCases = await db
    .selectFrom("persistence_cases")
    .select(["case_id", "assignee", "state", "next_update_due"])
    .where("environment", "=", environment)
    .where("inbox_id", "=", inboxId)
    .where("state", "!=", "resolved")
    .execute();

  const caseIds = activeCases.map((c) => c.case_id);
  const metas = caseIds.length
    ? await db
        .selectFrom("case_triage_meta")
        .select(["case_id", "due_at"])
        .where("case_id", "in", caseIds)
        .execute()
    : [];
  const metaDue = new Map(
    metas.map((m) => [m.case_id, m.due_at instanceof Date ? m.due_at.toISOString() : m.due_at]),
  );

  const openTasks = caseIds.length
    ? await db
        .selectFrom("case_tasks")
        .select(["case_id", "assignee", "due_at", "status"])
        .where("case_id", "in", caseIds)
        .where("status", "!=", "done")
        .execute()
    : [];

  return Object.values(STAFF_DIRECTORY).map((s) => {
    const owned = activeCases.filter((c) => c.assignee === s.actor);
    const dueCases = new Set<string>();
    for (const c of owned) {
      const due =
        metaDue.get(c.case_id) ??
        (c.next_update_due instanceof Date ? c.next_update_due.toISOString() : c.next_update_due);
      if (isDueTodayOrEarlier(due, now)) dueCases.add(c.case_id);
    }
    for (const t of openTasks) {
      const tDue = t.due_at instanceof Date ? t.due_at.toISOString() : t.due_at;
      if (t.assignee === s.actor && isDueTodayOrEarlier(tDue, now)) dueCases.add(t.case_id);
    }
    return {
      actor: s.actor,
      username: s.username,
      display_name: s.displayName,
      allowed_queues: s.allowedQueues,
      languages: s.languages,
      on_duty: dutyMap?.has(s.actor) ? dutyMap.get(s.actor)! : true,
      open_load: owned.length,
      due_today_load: dueCases.size,
    };
  });
}

export async function loadScopedDeskState(
  db: Kysely<PersistenceDatabase>,
  staff: StaffAccount,
  environment: Environment,
  inboxId: string,
  now: Date = new Date(),
  dutyMap?: ReadonlyMap<string, boolean>,
): Promise<{
  automation_control: AutomationControlState;
  counts: { open: number; claimed: number; waiting: number; resolved: number; overdue: number; unknown_outbox: number };
  triage_counts: Record<TriageViewId, number>;
  task_desk_groups: TaskDeskGroups;
  cases: Array<{
    case_id: string;
    conversation_id: string;
    worker_ref: string;
    sup_id: string;
    queue: CaseQueue;
    visibility: "queue" | "restricted";
    severity: "routine" | "time_sensitive" | "urgent";
    state: "open" | "claimed" | "waiting" | "resolved";
    assignee: string | null;
    version: number;
    created_at: string;
    next_update_due: string | null;
    reopen_count: number;
    outcome: CaseEnvelopeRecord["outcome"];
    history: CaseEnvelopeRecord["history"];
    automation_state: "auto" | "human";
    automation_version: number;
    last_inbound_at: string | null;
    within_24h_window: boolean;
    window_closes_at: string | null;
    window_status: WindowBadgeState;
    window_remaining_minutes: number | null;
    pending_auto_reply: boolean;
    attachment_present: boolean;
    preview: string;
    category: TriageCategory;
    priority: TriagePriority;
    due_at: string | null;
    next_action_text: string;
    next_action_type: NextActionType;
    waiting_on: WaitingOn;
    waiting_since: string | null;
    summary: string;
    language: WorkerLanguage;
    tags: string[];
    intake_form: Record<string, unknown>;
    worker_profile: WorkerProfileRow;
    notes_text: string;
    open_tasks_count: number;
    next_task_due_at: string | null;
  }>;
  tasks: CaseTaskRow[];
  staff_directory: StaffAssigneeInfo[];
  controlled_tags: readonly string[];
  templates: WhatsappTemplateRow[];
  unknown_replies: DeskUnknownReplyItem[];
}> {
  const automationControl = await getAutomationControl(db, environment);
  const allCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("environment", "=", environment)
    .where("inbox_id", "=", inboxId)
    .orderBy("created_at", "desc")
    .execute();

  // D10 (A8d, A8g, I7): Strict server-side RBAC filtering!
  const visibleCases = allCases.filter((c) => staff.allowedQueues.includes(c.queue));
  const convIds = [...new Set(visibleCases.map((c) => c.conversation_id))];
  const visibleCaseIds = visibleCases.map((c) => c.case_id);
  const workerRefs = [...new Set(visibleCases.map((c) => c.worker_ref))];

  const [convs, events, triageRows, profileRows, taskRows, noteRows, templates, staffDirectory] = await Promise.all([
    convIds.length
      ? db.selectFrom("persistence_conversations").selectAll().where("conversation_id", "in", convIds).execute()
      : Promise.resolve([]),
    convIds.length
      ? db.selectFrom("persistence_events").selectAll().where("conversation_id", "in", convIds).execute()
      : Promise.resolve([]),
    visibleCaseIds.length
      ? db.selectFrom("case_triage_meta").selectAll().where("case_id", "in", visibleCaseIds).execute()
      : Promise.resolve([]),
    workerRefs.length
      ? db
          .selectFrom("worker_profiles")
          .selectAll()
          .where("environment", "=", environment)
          .where("worker_ref", "in", workerRefs)
          .execute()
      : Promise.resolve([]),
    visibleCaseIds.length
      ? db
          .selectFrom("case_tasks")
          .selectAll()
          .where("case_id", "in", visibleCaseIds)
          .orderBy("due_at", "asc")
          .execute()
      : Promise.resolve([]),
    visibleCaseIds.length
      ? sql<{ case_id: string; body: string }>`
          SELECT case_id, body FROM desk_internal_notes
          WHERE case_id = ANY(${visibleCaseIds}::text[])
          ORDER BY created_at ASC
        `.execute(db).then((r) => r.rows)
      : Promise.resolve([]),
    listWhatsappTemplates(db),
    buildStaffAssigneeDirectory(db, environment, inboxId, now, dutyMap),
  ]);

  const convMap = new Map(convs.map((c) => [c.conversation_id, c]));
  const triageMap = new Map(triageRows.map((m) => [m.case_id, m]));
  const profileMap = new Map(profileRows.map((p) => [p.worker_ref, p]));
  const notesByCase = new Map<string, string[]>();
  for (const n of noteRows) {
    const arr = notesByCase.get(n.case_id) ?? [];
    arr.push(n.body);
    notesByCase.set(n.case_id, arr);
  }

  const normalizedTasks: CaseTaskRow[] = taskRows.map((t) => ({
    task_id: t.task_id,
    case_id: t.case_id,
    environment: t.environment,
    assignee: t.assignee,
    title: t.title,
    due_at: new Date(t.due_at).toISOString(),
    status: t.status,
    created_by: t.created_by,
    created_at: new Date(t.created_at).toISOString(),
    updated_at: new Date(t.updated_at).toISOString(),
  }));

  const tasksByCase = new Map<string, CaseTaskRow[]>();
  for (const t of normalizedTasks) {
    if (t.status === "done") continue;
    const arr = tasksByCase.get(t.case_id) ?? [];
    arr.push(t);
    tasksByCase.set(t.case_id, arr);
  }

  // D10 (I8): Identify every event linked to an unauthorized/restricted case on these conversations
  // so restricted transcript text can NEVER leak into a permitted case's preview.
  const allConvCases = convIds.length
    ? await db
        .selectFrom("persistence_cases")
        .select(["case_id", "conversation_id", "queue", "visibility"])
        .where("conversation_id", "in", convIds)
        .where("environment", "=", environment)
        .where("inbox_id", "=", inboxId)
        .execute()
    : [];
  const unauthorizedCaseIds = new Set(
    allConvCases.filter((c) => !staff.allowedQueues.includes(c.queue)).map((c) => c.case_id),
  );
  const caseEventLinks = convIds.length
    ? await db
        .selectFrom("persistence_case_events")
        .select(["event_id", "case_id"])
        .where("conversation_id", "in", convIds)
        .execute()
    : [];
  const restrictedEventIds = new Set(
    caseEventLinks.filter((l) => unauthorizedCaseIds.has(l.case_id)).map((l) => l.event_id),
  );
  const eventIdsByCase = new Map<string, Set<string>>();
  for (const link of caseEventLinks) {
    let set = eventIdsByCase.get(link.case_id);
    if (!set) {
      set = new Set();
      eventIdsByCase.set(link.case_id, set);
    }
    set.add(link.event_id);
  }

  const permittedEvents = events.filter(
    (e) =>
      !restrictedEventIds.has(e.event_id) &&
      (e.envelope as Record<string, unknown>).kind !== "staff_reply_trigger",
  );
  const permittedTextRefs = permittedEvents
    .map((e) => (e.envelope as Record<string, unknown>).text_ref)
    .filter((v): v is string => typeof v === "string");

  const transcriptsRes = permittedTextRefs.length
    ? await sql<DeskTranscriptRow>`
        SELECT text_ref, conversation_id, environment, body, created_at
        FROM desk_transcripts
        WHERE environment = ${environment}
          AND text_ref = ANY(${permittedTextRefs}::text[])
      `.execute(db)
    : { rows: [] };
  const transcriptByRef = new Map(transcriptsRes.rows.map((t) => [t.text_ref, t.body]));

  const pendingEffects = convIds.length
    ? await sql<{ conversation_id: string }>`
        SELECT DISTINCT ev.conversation_id
        FROM persistence_effects e
        JOIN persistence_events ev ON ev.event_id = e.event_id
        WHERE e.kind = 'reply'
          AND e.envelope->>'kind' IN ('faq', 'follow_up')
          AND e.envelope->>'state' = 'pending'
          AND ev.conversation_id = ANY(${convIds}::text[])
      `.execute(db)
    : { rows: [] };
  const pendingAutoSet = new Set(pendingEffects.rows.map((r) => r.conversation_id));
  const intakeBadges = await getBulkCaseIntakeBadges(db, visibleCaseIds);

  const unknownRes = visibleCaseIds.length
    ? await sql<DeskStaffReplyRow>`
        SELECT r.reply_id,
               r.outbox_event_id,
               r.case_id,
               r.conversation_id,
               r.environment,
               r.actor,
               r.body,
               COALESCE(pe.envelope->>'state', r.state) AS state,
               r.retry_of,
               COALESCE(pe.envelope->>'provider_message_id', r.provider_message_id) AS provider_message_id,
               r.created_at,
               r.updated_at
        FROM desk_staff_replies r
        LEFT JOIN persistence_effects pe ON pe.effect_id = r.reply_id::text AND pe.kind = 'reply'
        WHERE COALESCE(pe.envelope->>'state', r.state) = 'unknown'
          AND r.case_id = ANY(${visibleCaseIds}::text[])
        ORDER BY r.created_at DESC
      `.execute(db)
    : { rows: [] };

  // Spec 006 FR-007: Include bot-authored persistence_effects in state='unknown' (both case-linked via
  // persistence_case_events -> persistence_cases.queue and bot-only pce.case_id IS NULL gated on intake).
  // Filter out human staff replies by envelope kind ('human') and staffReplyIds so minimal DBs without
  // desk_staff_replies stay 100% compatible.
  const botUnknownRes = await sql<{
    effect_id: string;
    event_id: string;
    conversation_id: string;
    case_id: string | null;
    case_queue: CaseQueue | null;
    decision_text: string | null;
    created_at: string | null;
  }>`
    SELECT DISTINCT ON (pe.effect_id)
           pe.effect_id,
           pe.event_id,
           ev.conversation_id,
           pce.case_id,
           pc.queue AS case_queue,
           pd.envelope->>'text' AS decision_text,
           COALESCE(pe.envelope->>'created_at', ev.envelope->>'received_at') AS created_at
    FROM persistence_effects pe
    JOIN persistence_events ev ON ev.event_id = pe.event_id
    LEFT JOIN persistence_decisions pd ON pd.action_id = pe.action_id
    LEFT JOIN persistence_case_events pce ON pce.event_id = pe.event_id
    LEFT JOIN persistence_cases pc ON pc.case_id = pce.case_id
    WHERE ev.environment = ${environment}
      AND ev.inbox_id = ${inboxId}
      AND pe.kind = 'reply'
      AND pe.envelope->>'state' = 'unknown'
      AND COALESCE(pe.envelope->>'kind', '') <> 'human'
    ORDER BY pe.effect_id, pce.case_id NULLS LAST
  `.execute(db);

  const staffUnknownItems: DeskUnknownReplyItem[] = unknownRes.rows.map((r) => ({
    reply_id: r.reply_id,
    outbox_event_id: r.outbox_event_id ?? null,
    case_id: r.case_id,
    conversation_id: r.conversation_id,
    environment: r.environment,
    actor: r.actor,
    body: r.body,
    state: "unknown",
    retry_of: r.retry_of,
    provider_message_id: r.provider_message_id,
    source: "staff_reply",
    created_at: typeof r.created_at === "string" ? r.created_at : new Date(r.created_at).toISOString(),
    updated_at: typeof r.updated_at === "string" ? r.updated_at : new Date(r.updated_at).toISOString(),
  }));

  const staffReplyIdSet = new Set(staffUnknownItems.map((r) => r.reply_id));
  const botUnknownItems: DeskUnknownReplyItem[] = botUnknownRes.rows
    .filter((r) => {
      if (staffReplyIdSet.has(r.effect_id)) return false;
      if (r.case_id !== null) {
        return r.case_queue !== null && staff.allowedQueues.includes(r.case_queue);
      }
      return staff.allowedQueues.includes("intake");
    })
    .map((r) => {
      const ts = r.created_at ?? now.toISOString();
      return {
        reply_id: r.effect_id,
        outbox_event_id: r.event_id,
        case_id: r.case_id,
        conversation_id: r.conversation_id,
        environment,
        actor: "bot",
        body: r.decision_text ?? "[Automated reply]",
        state: "unknown",
        retry_of: null,
        provider_message_id: null,
        source: "bot_effect",
        created_at: ts,
        updated_at: ts,
      };
    });

  const unknownReplies: DeskUnknownReplyItem[] = [...staffUnknownItems, ...botUnknownItems].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );

  const mapped = visibleCases.map((c) => {
    const conv = convMap.get(c.conversation_id);
    const meta = triageMap.get(c.case_id);
    const env = c.envelope as unknown as CaseEnvelopeRecord;
    const linkedIds = eventIdsByCase.get(c.case_id);
    const linkedCaseEvents = linkedIds
      ? permittedEvents.filter((e) => linkedIds.has(e.event_id))
      : [];
    const caseEvents = linkedCaseEvents.length
      ? linkedCaseEvents
      : permittedEvents.filter((e) => e.conversation_id === c.conversation_id);
    const lastEv = caseEvents[caseEvents.length - 1];
    const lastEvEnv = (lastEv?.envelope ?? {}) as Record<string, unknown>;
    const textRef = typeof lastEvEnv.text_ref === "string" ? lastEvEnv.text_ref : null;
    const preview = (textRef && transcriptByRef.get(textRef)) || `[${c.sup_id} · ${c.queue}]`;
    const attachmentPresent = caseEvents.some(
      (e) => (e.envelope as Record<string, unknown>).attachment_present === true,
    );
    const createdAtIso = c.created_at instanceof Date ? c.created_at.toISOString() : c.created_at;
    const dueIso = c.next_update_due instanceof Date ? c.next_update_due.toISOString() : c.next_update_due;
    const metaDueIso = meta?.due_at instanceof Date ? meta.due_at.toISOString() : (meta?.due_at ?? null);
    const effectiveDueAt = metaDueIso ?? dueIso;
    const lastInboundIso =
      conv?.last_inbound_at instanceof Date
        ? conv.last_inbound_at.toISOString()
        : (conv?.last_inbound_at ?? null);
    const windowInfo = computeWindowBadge(lastInboundIso, now);

    const category = meta?.category ?? inferDefaultCategory(c.sup_id, c.queue);
    const priority = meta?.priority ?? inferDefaultPriority(c.severity);
    const waitingOn: WaitingOn = meta?.waiting_on ?? (c.state === "waiting" ? "worker" : "none");
    const waitingSince =
      meta?.waiting_since instanceof Date
        ? meta.waiting_since.toISOString()
        : (meta?.waiting_since ?? (c.state === "waiting" ? createdAtIso : null));
    const caseChannel = deriveCaseChannel(c.conversation_id);
    const prof = profileMap.get(c.worker_ref);
    const language: WorkerLanguage = meta?.language ?? prof?.language ?? "en";
    const workerProfile: WorkerProfileRow = prof
      ? sanitizeWorkerProfile(
          {
            worker_ref: prof.worker_ref,
            environment: prof.environment,
            display_name: prof.display_name,
            language: prof.language,
            masked_phone: prof.masked_phone,
            site_code: prof.site_code,
            pickup_code: prof.pickup_code,
            housing_code: prof.housing_code,
            opt_in_status: prof.opt_in_status,
          },
          { channel: caseChannel },
        )
      : defaultWorkerProfile(c.worker_ref, environment, language);

    const caseTasks = tasksByCase.get(c.case_id) ?? [];

    return {
      case_id: c.case_id,
      conversation_id: c.conversation_id,
      channel: caseChannel,
      worker_ref: c.worker_ref,
      sup_id: c.sup_id,
      queue: c.queue,
      visibility: c.visibility,
      severity: c.severity,
      state: c.state,
      assignee: c.assignee,
      version: c.version,
      created_at: createdAtIso,
      next_update_due: dueIso,
      reopen_count: c.reopen_count,
      outcome: env.outcome ?? null,
      history: Array.isArray(env.history) ? env.history : [],
      automation_state: conv?.automation_state ?? "auto",
      automation_version: conv?.automation_version ?? 0,
      last_inbound_at: lastInboundIso,
      within_24h_window: c.conversation_id.startsWith("conv_tg_") ? true : isWithin24hReplyWindow(lastInboundIso, now),
      window_closes_at: c.conversation_id.startsWith("conv_tg_") ? null : windowInfo.window_closes_at,
      window_status: c.conversation_id.startsWith("conv_tg_") ? "open" : windowInfo.window_status,
      window_remaining_minutes: c.conversation_id.startsWith("conv_tg_") ? null : windowInfo.window_remaining_minutes,
      pending_auto_reply: pendingAutoSet.has(c.conversation_id),
      attachment_present: attachmentPresent,
      preview,
      category,
      priority,
      due_at: effectiveDueAt,
      next_action_text: meta?.next_action_text ?? "",
      next_action_type: meta?.next_action_type ?? "review",
      waiting_on: waitingOn,
      waiting_since: waitingSince,
      summary: meta?.summary ?? "",
      language,
      tags: Array.isArray(meta?.tags) ? meta.tags : [],
      intake_form: (meta?.intake_form ?? {}) as Record<string, unknown>,
      worker_profile: workerProfile,
      notes_text: (notesByCase.get(c.case_id) ?? []).join(" "),
      open_tasks_count: caseTasks.length,
      next_task_due_at: caseTasks[0]?.due_at ?? null,
      intake_badge: intakeBadges.get(c.case_id) ?? null,
    };
  });

  // Deterministic Triage sort: priority -> due_at -> waiting longest
  const sorted = sortTriageCases(mapped);
  const triageCounts = computeTriageViewCounts(sorted, normalizedTasks, staff.actor, now);
  const taskDeskGroups = computeTaskDeskGroups(sorted, normalizedTasks, now);

  return {
    automation_control: automationControl,
    counts: {
      open: sorted.filter((c) => c.state === "open").length,
      claimed: sorted.filter((c) => c.state === "claimed").length,
      waiting: sorted.filter((c) => c.state === "waiting").length,
      resolved: sorted.filter((c) => c.state === "resolved").length,
      overdue: triageCounts.overdue,
      unknown_outbox: unknownReplies.length,
    },
    triage_counts: triageCounts,
    task_desk_groups: taskDeskGroups,
    cases: sorted,
    tasks: normalizedTasks,
    staff_directory: staffDirectory,
    controlled_tags: CONTROLLED_TAGS,
    templates,
    unknown_replies: unknownReplies,
  };
}

export async function loadScopedCaseDetail(
  db: Kysely<PersistenceDatabase>,
  caseId: string,
  staff: StaffAccount,
  environment: Environment,
  inboxId: string,
  now: Date = new Date(),
  dutyMap?: ReadonlyMap<string, boolean>,
) {
  const kase = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("case_id", "=", caseId)
    .where("environment", "=", environment)
    .where("inbox_id", "=", inboxId)
    .executeTakeFirst();
  if (!kase) throw new CaseLifecycleError("not_found");
  if (!staff.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");

  const conv = await db
    .selectFrom("persistence_conversations")
    .selectAll()
    .where("conversation_id", "=", kase.conversation_id)
    .executeTakeFirstOrThrow();

  const convCases = await db
    .selectFrom("persistence_cases")
    .select(["case_id", "queue", "visibility", "state", "sup_id", "created_at"])
    .where("conversation_id", "=", kase.conversation_id)
    .where("environment", "=", environment)
    .where("inbox_id", "=", inboxId)
    .orderBy("created_at", "asc")
    .execute();
  const openCaseCount = convCases.filter((c) => c.state !== "resolved").length;
  const visibleOpenCaseCount = convCases.filter(
    (c) => c.state !== "resolved" && staff.allowedQueues.includes(c.queue),
  ).length;
  const hiddenOpenCaseCount = Math.max(0, openCaseCount - visibleOpenCaseCount);
  const siblingCases = convCases
    .filter((c) => staff.allowedQueues.includes(c.queue))
    .map((c) => ({
      case_id: c.case_id,
      state: c.state,
      queue: c.queue,
      sup_id: c.sup_id,
      created_at: c.created_at instanceof Date ? c.created_at.toISOString() : c.created_at,
      is_current: c.case_id === kase.case_id,
    }));
  const unauthorizedCaseIds = new Set(
    convCases.filter((c) => !staff.allowedQueues.includes(c.queue)).map((c) => c.case_id),
  );
  const caseEventLinks = await db
    .selectFrom("persistence_case_events")
    .select(["event_id", "case_id"])
    .where("conversation_id", "=", kase.conversation_id)
    .execute();
  const restrictedEventIds = new Set(
    caseEventLinks.filter((l) => unauthorizedCaseIds.has(l.case_id)).map((l) => l.event_id),
  );
  const caseIdByEventId = new Map<string, string>();
  for (const l of caseEventLinks) {
    if (!unauthorizedCaseIds.has(l.case_id) && !caseIdByEventId.has(l.event_id)) {
      caseIdByEventId.set(l.event_id, l.case_id);
    }
  }

  const rawEvents = await db
    .selectFrom("persistence_events")
    .selectAll()
    .where("conversation_id", "=", kase.conversation_id)
    .execute();

  // D10 (I8): Exclude events belonging to restricted/unauthorized cases on the same conversation
  // (and synthetic staff_reply_trigger rows) BEFORE fetching protected transcripts by text_ref.
  const events = rawEvents.filter(
    (e) =>
      !restrictedEventIds.has(e.event_id) &&
      (e.envelope as Record<string, unknown>).kind !== "staff_reply_trigger",
  );

  const textRefs = events
    .map((e) => (e.envelope as Record<string, unknown>).text_ref)
    .filter((v): v is string => typeof v === "string");

  // D10 (I8): Fetch protected transcripts strictly by authorized text_ref AFTER server-side RBAC check!
  const trRows = textRefs.length
    ? await sql<DeskTranscriptRow>`
        SELECT text_ref, conversation_id, environment, body, created_at
        FROM desk_transcripts
        WHERE text_ref = ANY(${textRefs}::text[])
      `.execute(db)
    : { rows: [] };
  const trMap = new Map(trRows.rows.map((r) => [r.text_ref, r.body]));

  const sysRepliesRaw = await sql<{
    event_id: string;
    effect_id: string;
    envelope: Record<string, unknown>;
    decision_text: string | null;
    decision_source: string | null;
  }>`
    SELECT e.event_id, e.effect_id, e.envelope, (d.envelope->>'text') AS decision_text, (d.envelope->>'source') AS decision_source
    FROM persistence_effects e
    JOIN persistence_events ev ON ev.event_id = e.event_id
    JOIN persistence_decisions d ON d.event_id = e.event_id
    WHERE e.kind = 'reply'
      AND e.envelope->>'kind' <> 'human'
      AND ev.conversation_id = ${kase.conversation_id}
    ORDER BY e.event_id ASC
  `.execute(db);
  const sysReplies = {
    rows: sysRepliesRaw.rows.filter((r) => !restrictedEventIds.has(r.event_id)),
  };

  // Read-only Telegram route & /start update notices (STRICTLY never selects raw chat/user IDs).
  // Guarded with to_regclass so minimal local test DBs without migration 0006 stay unaffected.
  const tgTableProbe = await sql<{ has_routes: boolean; has_updates: boolean }>`
    SELECT
      to_regclass('public.desk_telegram_routes') IS NOT NULL AS has_routes,
      to_regclass('public.desk_telegram_updates') IS NOT NULL AS has_updates
  `.execute(db);
  const tgRouteRow = tgTableProbe.rows[0]?.has_routes
    ? (
        await sql<{
          disclosed_at: Date | string | null;
          disclosure_delivered_at: Date | string | null;
          disclosure_locale: string | null;
          disclosure_state: string | null;
          opted_out_at: Date | string | null;
        }>`
          SELECT disclosed_at, disclosure_delivered_at, disclosure_locale, disclosure_state, opted_out_at
          FROM desk_telegram_routes
          WHERE environment = ${environment}
            AND inbox_id = ${inboxId}
            AND conversation_id = ${kase.conversation_id}
          LIMIT 1
        `.execute(db)
      ).rows[0] ?? null
    : null;
  const tgStartRows = tgTableProbe.rows[0]?.has_updates
    ? (
        await sql<{ update_id: string; received_at: Date | string }>`
          SELECT update_id::text AS update_id, received_at
          FROM desk_telegram_updates
          WHERE environment = ${environment}
            AND inbox_id = ${inboxId}
            AND conversation_id = ${kase.conversation_id}
            AND effect_kind = 'start'
          ORDER BY received_at ASC, update_id ASC
        `.execute(db)
      ).rows
    : [];

  const staffRepliesRaw = await sql<DeskStaffReplyRow>`
    SELECT r.reply_id,
           r.outbox_event_id,
           r.case_id,
           r.conversation_id,
           r.environment,
           r.actor,
           r.body,
           COALESCE(pe.envelope->>'state', r.state) AS state,
           r.retry_of,
           COALESCE(pe.envelope->>'provider_message_id', r.provider_message_id) AS provider_message_id,
           r.created_at,
           r.updated_at
    FROM desk_staff_replies r
    LEFT JOIN persistence_effects pe ON pe.effect_id = r.reply_id::text AND pe.kind = 'reply'
    WHERE r.conversation_id = ${kase.conversation_id}
    ORDER BY r.created_at ASC
  `.execute(db);
  const staffReplies = {
    rows: staffRepliesRaw.rows.filter((r) => !unauthorizedCaseIds.has(r.case_id)),
  };

  const [
    notes,
    audits,
    metaRow,
    profRow,
    caseEventRows,
    taskRows,
    templates,
    staffDirectory,
    activeViewers,
    intakeSummary,
  ] = await Promise.all([
      sql<DeskNoteRow>`
        SELECT note_id, case_id, conversation_id, environment, actor, body, created_at
        FROM desk_internal_notes
        WHERE case_id = ${kase.case_id}
        ORDER BY created_at ASC
      `.execute(db),
      db
        .selectFrom("persistence_audit_log")
        .selectAll()
        .where("environment", "=", environment)
        .where((eb) => eb("entity_id", "=", kase.case_id).or("entity_id", "=", kase.conversation_id))
        .orderBy("at", "asc")
        .execute(),
      db.selectFrom("case_triage_meta").selectAll().where("case_id", "=", kase.case_id).executeTakeFirst(),
      db
        .selectFrom("worker_profiles")
        .selectAll()
        .where("environment", "=", environment)
        .where("worker_ref", "=", kase.worker_ref)
        .executeTakeFirst(),
      db
        .selectFrom("case_events")
        .selectAll()
        .where("case_id", "=", kase.case_id)
        .orderBy("created_at", "asc")
        .execute(),
      db
        .selectFrom("case_tasks")
        .selectAll()
        .where("case_id", "=", kase.case_id)
        .orderBy("due_at", "asc")
        .execute(),
      listWhatsappTemplates(db),
      buildStaffAssigneeDirectory(db, environment, inboxId, now, dutyMap),
      heartbeatCasePresence(db, {
        case_id: kase.case_id,
        actor: staff.actor,
        display_name: staff.displayName,
        now,
      }),
      getCaseIntakeSummary(db, kase.case_id),
    ]);

  const env = kase.envelope as unknown as CaseEnvelopeRecord;
  const lastInboundIso =
    conv.last_inbound_at instanceof Date ? conv.last_inbound_at.toISOString() : conv.last_inbound_at;
  const windowInfo = computeWindowBadge(lastInboundIso, now);
  const createdAtIso = kase.created_at instanceof Date ? kase.created_at.toISOString() : kase.created_at;
  const dueIso = kase.next_update_due instanceof Date ? kase.next_update_due.toISOString() : kase.next_update_due;

  const savedCategory = metaRow?.category ?? null;
  const triage: CaseTriageMeta = {
    case_id: kase.case_id,
    category: savedCategory ?? inferDefaultCategory(kase.sup_id, kase.queue),
    category_saved: savedCategory !== null,
    saved_category: savedCategory,
    priority: metaRow?.priority ?? inferDefaultPriority(kase.severity),
    due_at: metaRow?.due_at instanceof Date ? metaRow.due_at.toISOString() : (metaRow?.due_at ?? dueIso),
    next_action_text: metaRow?.next_action_text ?? "",
    next_action_type: metaRow?.next_action_type ?? "review",
    waiting_on: metaRow?.waiting_on ?? (kase.state === "waiting" ? "worker" : "none"),
    waiting_since:
      metaRow?.waiting_since instanceof Date
        ? metaRow.waiting_since.toISOString()
        : (metaRow?.waiting_since ?? (kase.state === "waiting" ? createdAtIso : null)),
    summary: metaRow?.summary ?? "",
    language: metaRow?.language ?? profRow?.language ?? "en",
    tags: Array.isArray(metaRow?.tags) ? metaRow.tags : [],
    intake_form: (metaRow?.intake_form ?? {}) as Record<string, unknown>,
    updated_at: metaRow?.updated_at ? new Date(metaRow.updated_at).toISOString() : createdAtIso,
  };

  const detailChannel = deriveCaseChannel(kase.conversation_id);
  const workerProfile: WorkerProfileRow = profRow
    ? sanitizeWorkerProfile(
        {
          worker_ref: profRow.worker_ref,
          environment: profRow.environment,
          display_name: profRow.display_name,
          language: profRow.language,
          masked_phone: profRow.masked_phone,
          site_code: profRow.site_code,
          pickup_code: profRow.pickup_code,
          housing_code: profRow.housing_code,
          opt_in_status: profRow.opt_in_status,
        },
        { channel: detailChannel },
      )
    : defaultWorkerProfile(kase.worker_ref, environment, triage.language);

  const suggestedAssignee = suggestAssigneeForCase(kase.queue, triage.language, staffDirectory);

  const toIsoOrNull = (val: Date | string | null | undefined): string | null => {
    if (!val) return null;
    const d = val instanceof Date ? val : new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };

  type BotReplyKind = "faq" | "acknowledgment" | "safety" | "follow_up";
  const normalizeBotReplyKind = (raw: unknown): BotReplyKind => {
    if (raw === "faq" || raw === "safety" || raw === "follow_up" || raw === "acknowledgment") {
      return raw;
    }
    return "acknowledgment";
  };

  const noticeItems: Array<{
    id: string;
    kind: "start_command" | "disclosure" | "worker_command" | "optout";
    at: string;
    actor: string;
    body: string;
    state?: string;
    case_id: null;
  }> = [];

  for (const st of tgStartRows) {
    const at = toIsoOrNull(st.received_at);
    if (at) {
      noticeItems.push({
        id: `tg-start-${st.update_id}`,
        kind: "start_command",
        at,
        actor: workerProfile.display_name,
        body: "/start",
        case_id: null,
      });
    }
  }

  const noticeLoc: "en" | "nl" = tgRouteRow?.disclosure_locale === "nl" ? "nl" : "en";
  const disclosureAt =
    toIsoOrNull(tgRouteRow?.disclosure_delivered_at) ??
    toIsoOrNull(tgRouteRow?.disclosed_at) ??
    toIsoOrNull(conv.first_contact_disclosed_at);
  const disclosureText = TELEGRAM_DISCLOSURE_TEXT[noticeLoc];
  const disclosureAlreadyEmbedded = sysReplies.rows.some(
    (r) => typeof r.decision_text === "string" && r.decision_text.includes(disclosureText.slice(0, 32)),
  );
  if (disclosureAt && !disclosureAlreadyEmbedded) {
    const rawState = tgRouteRow?.disclosure_state;
    const mappedState =
      rawState === "delivered" ? "accepted" : rawState === "pending" || rawState === "sending" || rawState === "unknown" ? rawState : "accepted";
    noticeItems.push({
      id: "notice-disclosure",
      kind: "disclosure",
      at: disclosureAt,
      actor: "system",
      body: disclosureText,
      state: mappedState,
      case_id: null,
    });
  }

  const optedOutAt = toIsoOrNull(tgRouteRow?.opted_out_at);
  if (optedOutAt) {
    noticeItems.push({
      id: "cmd-stop",
      kind: "worker_command",
      at: optedOutAt,
      actor: workerProfile.display_name,
      body: "STOP",
      case_id: null,
    });
    noticeItems.push({
      id: "notice-optout",
      kind: "optout",
      at: optedOutAt,
      actor: "system",
      body: TELEGRAM_OPTOUT_TEXT[noticeLoc],
      state: "accepted",
      case_id: null,
    });
  }

  const timeline = sortTimelineDeterministic([
    ...noticeItems,
    ...events.map((ev) => {
      const eEnv = ev.envelope as Record<string, unknown>;
      const ref = typeof eEnv.text_ref === "string" ? eEnv.text_ref : null;
      const attachmentPresent = eEnv.attachment_present === true;
      const messageType = typeof eEnv.message_type === "string" ? eEnv.message_type : "text";
      const providerTs = toIsoOrNull(typeof eEnv.provider_timestamp === "string" ? eEnv.provider_timestamp : null);
      const receivedTs = toIsoOrNull(typeof eEnv.received_at === "string" ? eEnv.received_at : null);
      const transcriptBody = ref ? trMap.get(ref) : undefined;
      return {
        id: `ev-${ev.event_id}`,
        kind: "worker" as const,
        at: providerTs ?? receivedTs ?? new Date().toISOString(),
        actor: workerProfile.display_name,
        body: transcriptBody ?? (attachmentPresent ? "" : "[Protected transcript unavailable]"),
        text_ref: ref,
        attachment_present: attachmentPresent,
        message_type: messageType,
        case_id: caseIdByEventId.get(ev.event_id) ?? null,
      };
    }),
    ...sysReplies.rows.map((r) => {
      const rawCaseId = typeof r.envelope.case_id === "string" ? r.envelope.case_id : null;
      const safeCaseId =
        rawCaseId && !unauthorizedCaseIds.has(rawCaseId) ? rawCaseId : (caseIdByEventId.get(r.event_id) ?? null);
      const rawSource = r.decision_source === "rules" || r.decision_source === "model" ? r.decision_source : null;
      const rawErr =
        typeof r.envelope.error_code === "string" && r.envelope.error_code.trim()
          ? r.envelope.error_code.trim()
          : typeof r.envelope.error_code === "number"
            ? String(r.envelope.error_code)
            : null;
      return {
        id: `sys-${r.effect_id}`,
        kind: normalizeBotReplyKind(r.envelope.kind),
        at: typeof r.envelope.created_at === "string" ? r.envelope.created_at : new Date().toISOString(),
        actor: "system",
        body: r.decision_text ?? "",
        state: String(r.envelope.state ?? "pending"),
        faq_card_id:
          r.envelope.faq && typeof r.envelope.faq === "object"
            ? String((r.envelope.faq as Record<string, unknown>).card_id ?? "") || null
            : null,
        decision_source: rawSource,
        error_code: rawErr,
        provider_message_id:
          typeof r.envelope.provider_message_id === "string" ? r.envelope.provider_message_id : null,
        case_id: safeCaseId,
      };
    }),
    ...staffReplies.rows.map((r) => ({
      id: `stf-${r.reply_id}`,
      reply_id: r.reply_id,
      kind: "staff_reply" as const,
      at: new Date(r.created_at).toISOString(),
      actor: r.actor,
      body: r.body,
      state: r.state,
      retry_of: r.retry_of,
      provider_message_id: r.provider_message_id,
      case_id: r.case_id,
    })),
    ...notes.rows.map((n) => ({
      id: `note-${n.note_id}`,
      kind: "internal_note" as const,
      at: new Date(n.created_at).toISOString(),
      actor: n.actor,
      body: n.body,
      case_id: n.case_id,
    })),
  ]);

  return {
    case: {
      case_id: kase.case_id,
      conversation_id: kase.conversation_id,
      channel: deriveCaseChannel(kase.conversation_id),
      worker_ref: kase.worker_ref,
      sup_id: kase.sup_id,
      queue: kase.queue,
      visibility: kase.visibility,
      severity: kase.severity,
      state: kase.state,
      assignee: kase.assignee,
      version: kase.version,
      next_update_due: dueIso,
      reopen_count: kase.reopen_count,
      outcome: env.outcome ?? null,
      history: env.history,
    },
    conversation: {
      conversation_id: conv.conversation_id,
      channel: deriveCaseChannel(conv.conversation_id),
      automation_state: conv.automation_state,
      automation_version: conv.automation_version,
      open_case_count: openCaseCount,
      visible_open_case_count: visibleOpenCaseCount,
      hidden_open_case_count: hiddenOpenCaseCount,
      first_contact_disclosed_at: conv.first_contact_disclosed_at,
      last_inbound_at: lastInboundIso,
      within_24h_window: conv.conversation_id.startsWith("conv_tg_") ? true : isWithin24hReplyWindow(lastInboundIso, now),
      window_closes_at: conv.conversation_id.startsWith("conv_tg_") ? null : windowInfo.window_closes_at,
      window_status: conv.conversation_id.startsWith("conv_tg_") ? "open" : windowInfo.window_status,
      window_remaining_minutes: conv.conversation_id.startsWith("conv_tg_") ? null : windowInfo.window_remaining_minutes,
    },
    sibling_cases: siblingCases,
    triage,
    worker_profile: workerProfile,
    case_events: caseEventRows.map((ev) => ({
      event_id: ev.event_id,
      case_id: ev.case_id,
      environment: ev.environment,
      actor: ev.actor,
      event_type: ev.event_type,
      changes: ev.changes,
      reason: ev.reason,
      created_at: new Date(ev.created_at).toISOString(),
    })),
    tasks: taskRows.map((t) => ({
      task_id: t.task_id,
      case_id: t.case_id,
      environment: t.environment,
      assignee: t.assignee,
      title: t.title,
      due_at: new Date(t.due_at).toISOString(),
      status: t.status,
      created_by: t.created_by,
      created_at: new Date(t.created_at).toISOString(),
      updated_at: new Date(t.updated_at).toISOString(),
    })),
    suggested_assignee: suggestedAssignee,
    staff_directory: staffDirectory,
    controlled_tags: CONTROLLED_TAGS,
    templates,
    active_viewers: activeViewers,
    intake_summary: intakeSummary,
    timeline,
    audits,
  };
}

export type ConversationUnderstandingTrace = Pick<
  LlmUnderstandingTraceRecord,
  | "trace_id"
  | "mode"
  | "stage"
  | "provider"
  | "model"
  | "msg_type"
  | "topic"
  | "card_id"
  | "needs_intake"
  | "intake_question_id"
  | "language"
  | "risk_flags"
  | "reason_code"
  | "applied"
  | "final_outcome"
  | "error_code"
  | "latency_ms"
>;

export interface ConversationDecisionTraceItem {
  action_id: string;
  event_id: string;
  at: string;
  kind: string;
  source: "rules" | "model" | "unknown";
  validation_result: string | null;
  faq_card_id: string | null;
  sup_id: string | null;
  queue: string | null;
  reply_state: string | null;
  error_code: string | null;
  case_id: string | null;
  understanding?: ConversationUnderstandingTrace | null;
}

export interface ConversationSummaryItem {
  conversation_id: string;
  channel: CaseChannel;
  worker_ref: string;
  worker_display_name: string;
  worker_language: WorkerLanguage;
  automation_state: "auto" | "human";
  automation_version: number;
  last_inbound_at: string | null;
  case_count: number;
  open_case_count: number;
  visible_open_case_count: number;
  hidden_open_case_count: number;
  bot_only: boolean;
  has_failed_reply: boolean;
  failed_reply_count: number;
  has_solved_feedback: boolean;
  solved_at: string | null;
  restricted: boolean;
  latest_case_id: string | null;
  latest_case_state: string | null;
  latest_case_queue: CaseQueue | null;
  latest_reply_kind: string | null;
  latest_reply_state: string | null;
  latest_faq_card_id: string | null;
  latest_decision_source: "rules" | "model" | null;
  preview: string | null;
}

/**
 * Strict I7 RBAC check for conversation visibility:
 *  - Bot-only conversations (no cases yet) require "intake" queue access.
 *  - Conversations with cases require access to at least one case's queue;
 *    unauthorized sibling cases & their transcripts/replies are stripped separately.
 */
export function canStaffAccessConversation(
  allowedQueues: readonly string[],
  caseQueues: readonly string[],
): boolean {
  if (caseQueues.length === 0) {
    return allowedQueues.includes("intake");
  }
  return caseQueues.some((q) => allowedQueues.includes(q));
}

function toIsoOrNullShared(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizeBotReplyKindShared(raw: unknown): "faq" | "acknowledgment" | "safety" | "follow_up" {
  if (raw === "faq" || raw === "safety" || raw === "follow_up" || raw === "acknowledgment") {
    return raw;
  }
  return "acknowledgment";
}

async function buildConversationMirrorData(
  db: Kysely<PersistenceDatabase>,
  opts: {
    conversationId: string;
    environment: Environment;
    inboxId: string;
    now: Date;
    mode: "staff" | "admin";
    allowedQueues?: readonly CaseQueue[];
  },
) {
  const conv = await db
    .selectFrom("persistence_conversations")
    .selectAll()
    .where("conversation_id", "=", opts.conversationId)
    .where("environment", "=", opts.environment)
    .where("inbox_id", "=", opts.inboxId)
    .executeTakeFirst();
  if (!conv) throw new CaseLifecycleError("not_found");

  const allCases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", conv.conversation_id)
    .where("environment", "=", opts.environment)
    .where("inbox_id", "=", opts.inboxId)
    .orderBy("created_at", "asc")
    .execute();

  const allowedSet = new Set<string>(opts.allowedQueues ?? []);
  if (opts.mode === "staff") {
    if (!canStaffAccessConversation([...allowedSet], allCases.map((c) => c.queue))) {
      throw new CaseLifecycleError("forbidden");
    }
  }

  const unauthorizedCaseIds = new Set<string>(
    opts.mode === "staff" ? allCases.filter((c) => !allowedSet.has(c.queue)).map((c) => c.case_id) : [],
  );
  const visibleCases =
    opts.mode === "staff" ? allCases.filter((c) => allowedSet.has(c.queue)) : allCases;
  const openCaseCount = allCases.filter((c) => c.state !== "resolved").length;
  const visibleOpenCaseCount = visibleCases.filter((c) => c.state !== "resolved").length;
  const hiddenOpenCaseCount = Math.max(0, openCaseCount - visibleOpenCaseCount);

  const [allEvents, caseEventLinks, profRow] = await Promise.all([
    db
      .selectFrom("persistence_events")
      .selectAll()
      .where("conversation_id", "=", conv.conversation_id)
      .where("environment", "=", opts.environment)
      .where("inbox_id", "=", opts.inboxId)
      .orderBy("event_id", "asc")
      .execute(),
    db
      .selectFrom("persistence_case_events")
      .select(["event_id", "case_id"])
      .where("conversation_id", "=", conv.conversation_id)
      .where("environment", "=", opts.environment)
      .where("inbox_id", "=", opts.inboxId)
      .execute(),
    db
      .selectFrom("worker_profiles")
      .selectAll()
      .where("environment", "=", opts.environment)
      .where("worker_ref", "=", conv.worker_ref)
      .executeTakeFirst(),
  ]);

  const caseIdByEventId = new Map<string, string>();
  const unauthorizedEventIds = new Set<string>();
  const restrictedCaseIds = new Set<string>(
    allCases.filter((c) => c.visibility === "restricted").map((c) => c.case_id),
  );
  const restrictedEventIdsForAdmin = new Set<string>();
  for (const link of caseEventLinks) {
    if (restrictedCaseIds.has(link.case_id)) {
      restrictedEventIdsForAdmin.add(link.event_id);
    }
    if (unauthorizedCaseIds.has(link.case_id)) {
      unauthorizedEventIds.add(link.event_id);
    } else if (!caseIdByEventId.has(link.event_id)) {
      caseIdByEventId.set(link.event_id, link.case_id);
    }
  }

  const events = allEvents.filter((ev) => {
    const eEnv = ev.envelope as Record<string, unknown>;
    return eEnv.kind !== "staff_reply_trigger" && !unauthorizedEventIds.has(ev.event_id);
  });

  const textRefs = events
    .map((ev) => (ev.envelope as Record<string, unknown>).text_ref)
    .filter((ref): ref is string => typeof ref === "string" && ref.length > 0);
  const trMap = new Map<string, string>();
  if (textRefs.length > 0) {
    const trRows = await sql<DeskTranscriptRow>`
      SELECT text_ref, conversation_id, environment, body, created_at
      FROM desk_transcripts
      WHERE environment = ${opts.environment}
        AND text_ref = ANY(${sql.val(textRefs)}::text[])
    `.execute(db);
    for (const row of trRows.rows) {
      trMap.set(row.text_ref, row.body);
    }
  }

  const [sysRepliesRaw, decisionRowsRaw, staffRepliesRaw, tgTableProbe, understandingTracesRaw, convIntakeSummary] = await Promise.all([
    sql<{
      effect_id: string;
      event_id: string;
      action_id: string;
      envelope: Record<string, unknown>;
      decision_text: string | null;
      decision_source: string | null;
    }>`
      SELECT pe.effect_id,
             pe.event_id,
             pe.action_id,
             pe.envelope,
             pd.envelope->>'text' AS decision_text,
             pd.envelope->>'source' AS decision_source
      FROM persistence_effects pe
      JOIN persistence_events ev ON ev.event_id = pe.event_id
      LEFT JOIN persistence_decisions pd ON pd.action_id = pe.action_id
      WHERE ev.conversation_id = ${conv.conversation_id}
        AND ev.environment = ${opts.environment}
        AND ev.inbox_id = ${opts.inboxId}
        AND pe.kind = 'reply'
        AND COALESCE(pe.envelope->>'kind', '') <> 'human'
      ORDER BY pe.envelope->>'created_at' ASC
    `.execute(db),
    sql<{
      action_id: string;
      event_id: string;
      decision_envelope: Record<string, unknown>;
      event_envelope: Record<string, unknown>;
      reply_state: string | null;
      reply_error_code: string | null;
      reply_case_id: string | null;
      reply_created_at: string | null;
      reply_faq_card_id: string | null;
    }>`
      SELECT pd.action_id,
             pd.event_id,
             pd.envelope AS decision_envelope,
             ev.envelope AS event_envelope,
             pe.envelope->>'state' AS reply_state,
             pe.envelope->>'error_code' AS reply_error_code,
             pe.envelope->>'case_id' AS reply_case_id,
             pe.envelope->>'created_at' AS reply_created_at,
             pe.envelope->'faq'->>'card_id' AS reply_faq_card_id
      FROM persistence_decisions pd
      JOIN persistence_events ev ON ev.event_id = pd.event_id
      LEFT JOIN persistence_effects pe ON pe.action_id = pd.action_id AND pe.kind = 'reply'
      WHERE ev.conversation_id = ${conv.conversation_id}
        AND ev.environment = ${opts.environment}
        AND ev.inbox_id = ${opts.inboxId}
        AND COALESCE(ev.envelope->>'kind', '') <> 'staff_reply_trigger'
      ORDER BY COALESCE(ev.envelope->>'provider_timestamp', ev.envelope->>'received_at', '') ASC, pd.action_id ASC
    `.execute(db),
    sql<DeskStaffReplyRow>`
      SELECT r.reply_id,
             r.outbox_event_id,
             r.case_id,
             r.conversation_id,
             r.environment,
             r.actor,
             r.body,
             COALESCE(pe.envelope->>'state', r.state) AS state,
             r.retry_of,
             COALESCE(pe.envelope->>'provider_message_id', r.provider_message_id) AS provider_message_id,
             r.created_at,
             r.updated_at
      FROM desk_staff_replies r
      LEFT JOIN persistence_effects pe ON pe.effect_id = r.reply_id::text AND pe.kind = 'reply'
      WHERE r.conversation_id = ${conv.conversation_id}
      ORDER BY r.created_at ASC
    `.execute(db),
    sql<{ has_routes: boolean; has_updates: boolean }>`
      SELECT
        to_regclass('public.desk_telegram_routes') IS NOT NULL AS has_routes,
        to_regclass('public.desk_telegram_updates') IS NOT NULL AS has_updates
    `.execute(db),
    listLlmUnderstandingTracesForConversation(db, conv.conversation_id),
    getConversationIntakeSummary(
      db,
      conv.conversation_id,
      opts.mode === "admin" ? restrictedCaseIds : unauthorizedCaseIds,
    ),
  ]);

  const understandingByEventId = new Map<string, ConversationUnderstandingTrace>();
  for (const tr of understandingTracesRaw) {
    if (tr.environment !== opts.environment) continue;
    if (unauthorizedEventIds.has(tr.event_id)) continue;
    if (tr.case_id && unauthorizedCaseIds.has(tr.case_id)) continue;
    understandingByEventId.set(tr.event_id, {
      trace_id: tr.trace_id,
      mode: tr.mode,
      stage: tr.stage,
      provider: tr.provider,
      model: tr.model,
      msg_type: tr.msg_type,
      topic: tr.topic,
      card_id: tr.card_id,
      needs_intake: tr.needs_intake,
      intake_question_id: tr.intake_question_id,
      language: tr.language,
      risk_flags: tr.risk_flags,
      reason_code: tr.reason_code,
      applied: tr.applied,
      final_outcome: tr.final_outcome,
      error_code: tr.error_code,
      latency_ms: tr.latency_ms,
    });
  }

  const sysReplies = sysRepliesRaw.rows.filter((r) => {
    const rawCaseId = typeof r.envelope.case_id === "string" ? r.envelope.case_id : null;
    if (rawCaseId && unauthorizedCaseIds.has(rawCaseId)) return false;
    if (unauthorizedEventIds.has(r.event_id)) return false;
    return true;
  });

  const staffReplies = staffRepliesRaw.rows.filter((r) => !unauthorizedCaseIds.has(r.case_id));

  const tgRouteRow = tgTableProbe.rows[0]?.has_routes
    ? (
        await sql<{
          disclosed_at: Date | string | null;
          disclosure_delivered_at: Date | string | null;
          disclosure_locale: string | null;
          disclosure_state: string | null;
          opted_out_at: Date | string | null;
        }>`
          SELECT disclosed_at, disclosure_delivered_at, disclosure_locale, disclosure_state, opted_out_at
          FROM desk_telegram_routes
          WHERE environment = ${opts.environment}
            AND inbox_id = ${opts.inboxId}
            AND conversation_id = ${conv.conversation_id}
          LIMIT 1
        `.execute(db)
      ).rows[0] ?? null
    : null;
  const tgStartRows = tgTableProbe.rows[0]?.has_updates
    ? (
        await sql<{ update_id: string; received_at: Date | string }>`
          SELECT update_id::text AS update_id, received_at
          FROM desk_telegram_updates
          WHERE environment = ${opts.environment}
            AND inbox_id = ${opts.inboxId}
            AND conversation_id = ${conv.conversation_id}
            AND effect_kind = 'start'
          ORDER BY received_at ASC, update_id ASC
        `.execute(db)
      ).rows
    : [];
  const tgSolvedRows = tgTableProbe.rows[0]?.has_updates
    ? (
        await sql<{ update_id: string; received_at: Date | string }>`
          SELECT update_id::text AS update_id, received_at
          FROM desk_telegram_updates
          WHERE environment = ${opts.environment}
            AND inbox_id = ${opts.inboxId}
            AND conversation_id = ${conv.conversation_id}
            AND effect_kind = 'callback_solved'
          ORDER BY received_at ASC, update_id ASC
        `.execute(db)
      ).rows
    : [];

  const channel = deriveCaseChannel(conv.conversation_id);
  const workerProfile: WorkerProfileRow = profRow
    ? sanitizeWorkerProfile(
        {
          worker_ref: profRow.worker_ref,
          environment: profRow.environment,
          display_name: profRow.display_name,
          language: profRow.language,
          masked_phone: profRow.masked_phone,
          site_code: profRow.site_code,
          pickup_code: profRow.pickup_code,
          housing_code: profRow.housing_code,
          opt_in_status: profRow.opt_in_status,
        },
        { channel },
      )
    : defaultWorkerProfile(conv.worker_ref, opts.environment, "en");

  const noticeItems: Array<{
    id: string;
    kind: "start_command" | "disclosure" | "worker_command" | "optout" | "callback_solved";
    at: string;
    actor: string;
    body: string;
    state?: string;
    outcome?: "solved";
    case_id: null;
  }> = [];

  for (const st of tgStartRows) {
    const at = toIsoOrNullShared(st.received_at);
    if (at) {
      noticeItems.push({
        id: `tg-start-${st.update_id}`,
        kind: "start_command",
        at,
        actor: workerProfile.display_name,
        body: "/start",
        case_id: null,
      });
    }
  }

  let latestSolvedAtIso: string | null = null;
  for (const sv of tgSolvedRows) {
    const at = toIsoOrNullShared(sv.received_at);
    if (at) {
      latestSolvedAtIso = at;
      noticeItems.push({
        id: `cb_solved:${sv.update_id}`,
        kind: "callback_solved",
        at,
        actor: workerProfile.display_name,
        body: "✅ Solved",
        outcome: "solved",
        case_id: null,
      });
    }
  }

  const noticeLoc: "en" | "nl" = tgRouteRow?.disclosure_locale === "nl" ? "nl" : "en";
  const disclosureAt =
    toIsoOrNullShared(tgRouteRow?.disclosure_delivered_at) ??
    toIsoOrNullShared(tgRouteRow?.disclosed_at) ??
    toIsoOrNullShared(conv.first_contact_disclosed_at);
  const disclosureText = TELEGRAM_DISCLOSURE_TEXT[noticeLoc];
  const disclosureAlreadyEmbedded = sysReplies.some(
    (r) => typeof r.decision_text === "string" && r.decision_text.includes(disclosureText.slice(0, 32)),
  );
  if (disclosureAt && !disclosureAlreadyEmbedded) {
    const rawState = tgRouteRow?.disclosure_state;
    const mappedState =
      rawState === "delivered"
        ? "accepted"
        : rawState === "pending" || rawState === "sending" || rawState === "unknown"
          ? rawState
          : "accepted";
    noticeItems.push({
      id: "notice-disclosure",
      kind: "disclosure",
      at: disclosureAt,
      actor: "system",
      body: disclosureText,
      state: mappedState,
      case_id: null,
    });
  }

  const optedOutAt = toIsoOrNullShared(tgRouteRow?.opted_out_at);
  if (optedOutAt) {
    noticeItems.push({
      id: "cmd-stop",
      kind: "worker_command",
      at: optedOutAt,
      actor: workerProfile.display_name,
      body: "STOP",
      case_id: null,
    });
    noticeItems.push({
      id: "notice-optout",
      kind: "optout",
      at: optedOutAt,
      actor: "system",
      body: TELEGRAM_OPTOUT_TEXT[noticeLoc],
      state: "accepted",
      case_id: null,
    });
  }

  const timeline = sortTimelineDeterministic([
    ...noticeItems,
    ...events.map((ev) => {
      const eEnv = ev.envelope as Record<string, unknown>;
      const ref = typeof eEnv.text_ref === "string" ? eEnv.text_ref : null;
      const attachmentPresent = eEnv.attachment_present === true;
      const messageType = typeof eEnv.message_type === "string" ? eEnv.message_type : "text";
      const providerTs = toIsoOrNullShared(typeof eEnv.provider_timestamp === "string" ? eEnv.provider_timestamp : null);
      const receivedTs = toIsoOrNullShared(typeof eEnv.received_at === "string" ? eEnv.received_at : null);
      const transcriptBody = ref ? trMap.get(ref) : undefined;
      const adminScrubbed = opts.mode === "admin" && restrictedEventIdsForAdmin.has(ev.event_id);
      return {
        id: `ev-${ev.event_id}`,
        kind: "worker" as const,
        at: providerTs ?? receivedTs ?? new Date().toISOString(),
        actor: workerProfile.display_name,
        body: adminScrubbed
          ? "[Restricted queue transcript withheld per I7]"
          : (transcriptBody ?? (attachmentPresent ? "" : "[Protected transcript unavailable]")),
        text_ref: ref,
        attachment_present: attachmentPresent,
        message_type: messageType,
        case_id: caseIdByEventId.get(ev.event_id) ?? null,
      };
    }),
    ...sysReplies.map((r) => {
      const rawCaseId = typeof r.envelope.case_id === "string" ? r.envelope.case_id : null;
      const safeCaseId =
        rawCaseId && !unauthorizedCaseIds.has(rawCaseId) ? rawCaseId : (caseIdByEventId.get(r.event_id) ?? null);
      const rawSource = r.decision_source === "rules" || r.decision_source === "model" ? r.decision_source : null;
      const rawErr =
        typeof r.envelope.error_code === "string" && r.envelope.error_code.trim()
          ? r.envelope.error_code.trim()
          : typeof r.envelope.error_code === "number"
            ? String(r.envelope.error_code)
            : null;
      return {
        id: `sys-${r.effect_id}`,
        kind: normalizeBotReplyKindShared(r.envelope.kind),
        at: typeof r.envelope.created_at === "string" ? r.envelope.created_at : new Date().toISOString(),
        actor: "system",
        body: r.decision_text ?? "",
        state: String(r.envelope.state ?? "pending"),
        faq_card_id:
          r.envelope.faq && typeof r.envelope.faq === "object"
            ? String((r.envelope.faq as Record<string, unknown>).card_id ?? "") || null
            : null,
        decision_source: rawSource,
        error_code: rawErr,
        provider_message_id:
          typeof r.envelope.provider_message_id === "string" ? r.envelope.provider_message_id : null,
        case_id: safeCaseId,
      };
    }),
    ...staffReplies.map((r) => ({
      id: `stf-${r.reply_id}`,
      reply_id: r.reply_id,
      kind: "staff_reply" as const,
      at: new Date(r.created_at).toISOString(),
      actor: r.actor,
      body: r.body,
      state: r.state,
      retry_of: r.retry_of,
      provider_message_id: r.provider_message_id,
      case_id: r.case_id,
    })),
  ]);

  const decisionTrace: ConversationDecisionTraceItem[] = [];
  for (const row of decisionRowsRaw.rows) {
    if (unauthorizedEventIds.has(row.event_id)) continue;
    const dec = row.decision_envelope ?? {};
    const decCase =
      dec.case && typeof dec.case === "object" ? (dec.case as Record<string, unknown>) : null;
    const decQueue =
      typeof decCase?.queue === "string"
        ? decCase.queue
        : typeof dec.queue === "string"
          ? dec.queue
          : null;
    const decSupId =
      typeof decCase?.sup_id === "string"
        ? decCase.sup_id
        : typeof dec.sup_id === "string"
          ? dec.sup_id
          : null;
    const linkedCaseId =
      (row.reply_case_id && !unauthorizedCaseIds.has(row.reply_case_id) ? row.reply_case_id : null) ??
      caseIdByEventId.get(row.event_id) ??
      null;
    if (opts.mode === "staff" && decQueue && !allowedSet.has(decQueue)) continue;
    const evEnv = row.event_envelope ?? {};
    const at =
      toIsoOrNullShared(row.reply_created_at) ??
      toIsoOrNullShared(typeof evEnv.provider_timestamp === "string" ? evEnv.provider_timestamp : null) ??
      toIsoOrNullShared(typeof evEnv.received_at === "string" ? evEnv.received_at : null) ??
      new Date().toISOString();
    const rawSource = dec.source === "rules" || dec.source === "model" ? dec.source : "unknown";
    const validation =
      dec.validation && typeof dec.validation === "object" && typeof (dec.validation as Record<string, unknown>).result === "string"
        ? String((dec.validation as Record<string, unknown>).result)
        : null;
    const faqObj =
      dec.faq_ref && typeof dec.faq_ref === "object"
        ? (dec.faq_ref as Record<string, unknown>)
        : dec.faq && typeof dec.faq === "object"
          ? (dec.faq as Record<string, unknown>)
          : null;
    const faqCardId =
      row.reply_faq_card_id ??
      (typeof faqObj?.card_id === "string" ? faqObj.card_id : null) ??
      (typeof dec.faq_card_id === "string" ? dec.faq_card_id : null);
    decisionTrace.push({
      action_id: row.action_id,
      event_id: row.event_id,
      at,
      kind: typeof dec.kind === "string" ? dec.kind : "unknown",
      source: rawSource,
      validation_result: validation,
      faq_card_id: faqCardId,
      sup_id: decSupId,
      queue: decQueue,
      reply_state: row.reply_state ?? null,
      error_code: row.reply_error_code ?? null,
      case_id: linkedCaseId,
      understanding: understandingByEventId.get(row.event_id) ?? null,
    });
  }

  const lastInboundIso = toIsoOrNullShared(conv.last_inbound_at);
  const windowInfo = computeWindowBadge(lastInboundIso, opts.now);
  const hasFailedReply =
    sysReplies.some((r) => String(r.envelope.state ?? "") === "failed") ||
    staffReplies.some((r) => r.state === "failed");

  return {
    conversation: {
      conversation_id: conv.conversation_id,
      channel,
      automation_state: conv.automation_state,
      automation_version: conv.automation_version,
      open_case_count: openCaseCount,
      visible_open_case_count: visibleOpenCaseCount,
      hidden_open_case_count: hiddenOpenCaseCount,
      bot_only: allCases.length === 0,
      has_failed_reply: hasFailedReply,
      has_solved_feedback: latestSolvedAtIso !== null,
      solved_at: latestSolvedAtIso,
      first_contact_disclosed_at: toIsoOrNullShared(conv.first_contact_disclosed_at),
      last_inbound_at: lastInboundIso,
      within_24h_window: conv.conversation_id.startsWith("conv_tg_") ? true : isWithin24hReplyWindow(lastInboundIso, opts.now),
      window_closes_at: conv.conversation_id.startsWith("conv_tg_") ? null : windowInfo.window_closes_at,
      window_status: conv.conversation_id.startsWith("conv_tg_") ? "open" : windowInfo.window_status,
      window_remaining_minutes: conv.conversation_id.startsWith("conv_tg_") ? null : windowInfo.window_remaining_minutes,
    },
    worker_profile: workerProfile,
    cases: visibleCases.map((c) => ({
      case_id: c.case_id,
      state: c.state,
      queue: c.queue,
      sup_id: c.sup_id,
      visibility: c.visibility,
      severity: c.severity,
      assignee: c.assignee,
      created_at: toIsoOrNullShared(c.created_at) ?? new Date().toISOString(),
    })),
    timeline,
    decision_trace: decisionTrace,
    intake_summary: convIntakeSummary,
  };
}

async function listConversationsInternal(
  db: Kysely<PersistenceDatabase>,
  opts: {
    environment: Environment;
    inboxId: string;
    mode: "staff" | "admin";
    allowedQueues?: readonly CaseQueue[];
  },
) {
  const [convs, cases, profRows, replyRows, lastInboundRows, tgUpdatesProbe] = await Promise.all([
    db
      .selectFrom("persistence_conversations")
      .selectAll()
      .where("environment", "=", opts.environment)
      .where("inbox_id", "=", opts.inboxId)
      .execute(),
    db
      .selectFrom("persistence_cases")
      .select(["case_id", "conversation_id", "queue", "visibility", "state", "created_at"])
      .where("environment", "=", opts.environment)
      .where("inbox_id", "=", opts.inboxId)
      .orderBy("created_at", "desc")
      .execute(),
    db
      .selectFrom("worker_profiles")
      .selectAll()
      .where("environment", "=", opts.environment)
      .execute(),
    sql<{
      conversation_id: string;
      reply_kind: string | null;
      reply_state: string | null;
      faq_card_id: string | null;
      decision_source: string | null;
      case_id: string | null;
      created_at: string | null;
    }>`
      SELECT ev.conversation_id,
             pe.envelope->>'kind' AS reply_kind,
             pe.envelope->>'state' AS reply_state,
             pe.envelope->'faq'->>'card_id' AS faq_card_id,
             pd.envelope->>'source' AS decision_source,
             pe.envelope->>'case_id' AS case_id,
             pe.envelope->>'created_at' AS created_at
      FROM persistence_effects pe
      JOIN persistence_events ev ON ev.event_id = pe.event_id
      LEFT JOIN persistence_decisions pd ON pd.action_id = pe.action_id
      WHERE ev.environment = ${opts.environment}
        AND ev.inbox_id = ${opts.inboxId}
        AND pe.kind = 'reply'
      ORDER BY pe.envelope->>'created_at' DESC
    `.execute(db),
    sql<{
      conversation_id: string;
      event_id: string;
      text_ref: string | null;
      attachment_present: boolean;
      at_iso: string | null;
      linked_case_id: string | null;
      body: string | null;
    }>`
      SELECT ev.conversation_id,
             ev.event_id,
             ev.envelope->>'text_ref' AS text_ref,
             COALESCE((ev.envelope->>'attachment_present')::boolean, false) AS attachment_present,
             COALESCE(ev.envelope->>'provider_timestamp', ev.envelope->>'received_at') AS at_iso,
             pce.case_id AS linked_case_id,
             tr.body AS body
      FROM persistence_events ev
      LEFT JOIN persistence_case_events pce ON pce.event_id = ev.event_id
      LEFT JOIN desk_transcripts tr ON tr.text_ref = ev.envelope->>'text_ref' AND tr.environment = ev.environment
      WHERE ev.environment = ${opts.environment}
        AND ev.inbox_id = ${opts.inboxId}
        AND COALESCE(ev.envelope->>'kind', '') <> 'staff_reply_trigger'
      ORDER BY COALESCE(ev.envelope->>'provider_timestamp', ev.envelope->>'received_at', '') DESC
    `.execute(db),
    sql<{ has_updates: boolean }>`
      SELECT to_regclass('public.desk_telegram_updates') IS NOT NULL AS has_updates
    `.execute(db),
  ]);

  const solvedAtByConv = new Map<string, string>();
  if (tgUpdatesProbe.rows[0]?.has_updates) {
    const solvedRows = await sql<{ conversation_id: string; solved_at: Date | string }>`
      SELECT conversation_id, MAX(received_at) AS solved_at
      FROM desk_telegram_updates
      WHERE environment = ${opts.environment}
        AND inbox_id = ${opts.inboxId}
        AND effect_kind = 'callback_solved'
      GROUP BY conversation_id
    `.execute(db);
    for (const row of solvedRows.rows) {
      const iso = toIsoOrNullShared(row.solved_at);
      if (iso) solvedAtByConv.set(row.conversation_id, iso);
    }
  }

  const casesByConv = new Map<string, typeof cases>();
  for (const c of cases) {
    const arr = casesByConv.get(c.conversation_id) ?? [];
    arr.push(c);
    casesByConv.set(c.conversation_id, arr);
  }

  const profByWorker = new Map<string, (typeof profRows)[number]>();
  for (const p of profRows) profByWorker.set(p.worker_ref, p);

  const repliesByConv = new Map<string, typeof replyRows.rows>();
  for (const r of replyRows.rows) {
    const arr = repliesByConv.get(r.conversation_id) ?? [];
    arr.push(r);
    repliesByConv.set(r.conversation_id, arr);
  }

  const inboundByConv = new Map<string, typeof lastInboundRows.rows>();
  for (const ev of lastInboundRows.rows) {
    const arr = inboundByConv.get(ev.conversation_id) ?? [];
    arr.push(ev);
    inboundByConv.set(ev.conversation_id, arr);
  }

  const allowedSet = new Set<string>(opts.allowedQueues ?? []);
  const items: ConversationSummaryItem[] = [];

  for (const conv of convs) {
    const convCases = casesByConv.get(conv.conversation_id) ?? [];
    if (opts.mode === "staff") {
      if (!canStaffAccessConversation([...allowedSet], convCases.map((c) => c.queue))) {
        continue;
      }
    }
    const unauthorizedCaseIds = new Set<string>(
      opts.mode === "staff" ? convCases.filter((c) => !allowedSet.has(c.queue)).map((c) => c.case_id) : [],
    );
    const visibleCases =
      opts.mode === "staff" ? convCases.filter((c) => allowedSet.has(c.queue)) : convCases;
    const isRestricted = convCases.some((c) => c.visibility === "restricted");
    const convReplies = (repliesByConv.get(conv.conversation_id) ?? []).filter(
      (r) => !r.case_id || !unauthorizedCaseIds.has(r.case_id),
    );
    const failedReplies = convReplies.filter((r) => r.reply_state === "failed");
    const latestReply = convReplies[0] ?? null;

    const convInbounds = (inboundByConv.get(conv.conversation_id) ?? []).filter(
      (ev) => !ev.linked_case_id || !unauthorizedCaseIds.has(ev.linked_case_id),
    );
    const latestInbound = convInbounds[0] ?? null;
    // I7 shared list protection: never leak restricted payroll/welfare transcript preview in admin list
    let preview: string | null = null;
    if (!(opts.mode === "admin" && isRestricted)) {
      if (latestInbound?.body) {
        preview = latestInbound.body.slice(0, 140);
      } else if (latestInbound?.attachment_present) {
        preview = "[Attachment]";
      }
    }

    const channel = deriveCaseChannel(conv.conversation_id);
    const rawProf = profByWorker.get(conv.worker_ref);
    const prof = rawProf
      ? sanitizeWorkerProfile(
          {
            worker_ref: rawProf.worker_ref,
            environment: rawProf.environment,
            display_name: rawProf.display_name,
            language: rawProf.language,
            masked_phone: rawProf.masked_phone,
            site_code: rawProf.site_code,
            pickup_code: rawProf.pickup_code,
            housing_code: rawProf.housing_code,
            opt_in_status: rawProf.opt_in_status,
          },
          { channel },
        )
      : defaultWorkerProfile(conv.worker_ref, opts.environment, "en");

    const latestCase = visibleCases[0] ?? null;
    const solvedAt = solvedAtByConv.get(conv.conversation_id) ?? null;
    const totalOpenCaseCount = convCases.filter((c) => c.state !== "resolved").length;
    const visibleOpenCaseCount = visibleCases.filter((c) => c.state !== "resolved").length;
    const hiddenOpenCaseCount = Math.max(0, totalOpenCaseCount - visibleOpenCaseCount);
    items.push({
      conversation_id: conv.conversation_id,
      channel,
      worker_ref: conv.worker_ref,
      worker_display_name: prof.display_name,
      worker_language: prof.language,
      automation_state: conv.automation_state,
      automation_version: conv.automation_version,
      last_inbound_at: toIsoOrNullShared(conv.last_inbound_at) ?? toIsoOrNullShared(latestInbound?.at_iso),
      case_count: visibleCases.length,
      open_case_count: totalOpenCaseCount,
      visible_open_case_count: visibleOpenCaseCount,
      hidden_open_case_count: hiddenOpenCaseCount,
      bot_only: convCases.length === 0,
      has_failed_reply: failedReplies.length > 0,
      failed_reply_count: failedReplies.length,
      has_solved_feedback: solvedAt !== null,
      solved_at: solvedAt,
      restricted: isRestricted,
      latest_case_id: latestCase?.case_id ?? null,
      latest_case_state: latestCase?.state ?? null,
      latest_case_queue: latestCase?.queue ?? null,
      latest_reply_kind: latestReply?.reply_kind ?? null,
      latest_reply_state: latestReply?.reply_state ?? null,
      latest_faq_card_id: latestReply?.faq_card_id ?? null,
      latest_decision_source:
        latestReply?.decision_source === "rules" || latestReply?.decision_source === "model"
          ? latestReply.decision_source
          : null,
      preview,
    });
  }

  items.sort((a, b) => {
    const ta = a.last_inbound_at ? Date.parse(a.last_inbound_at) : 0;
    const tb = b.last_inbound_at ? Date.parse(b.last_inbound_at) : 0;
    if (tb !== ta) return tb - ta;
    return a.conversation_id.localeCompare(b.conversation_id);
  });

  const counts = {
    total: items.length,
    bot_only: items.filter((i) => i.bot_only).length,
    with_cases: items.filter((i) => !i.bot_only).length,
    failed_replies: items.filter((i) => i.has_failed_reply).length,
    solved: items.filter((i) => i.has_solved_feedback).length,
    auto: items.filter((i) => i.automation_state === "auto").length,
    human: items.filter((i) => i.automation_state === "human").length,
  };

  return { counts, conversations: items };
}

export async function loadScopedConversations(
  db: Kysely<PersistenceDatabase>,
  staff: StaffAccount,
  environment: Environment,
  inboxId: string,
) {
  return listConversationsInternal(db, {
    environment,
    inboxId,
    mode: "staff",
    allowedQueues: staff.allowedQueues,
  });
}

export async function loadScopedConversationDetail(
  db: Kysely<PersistenceDatabase>,
  conversationId: string,
  staff: StaffAccount,
  environment: Environment,
  inboxId: string,
  now: Date,
) {
  const data = await buildConversationMirrorData(db, {
    conversationId,
    environment,
    inboxId,
    now,
    mode: "staff",
    allowedQueues: staff.allowedQueues,
  });
  return {
    ...data,
    can_escalate: data.conversation.open_case_count === 0 && staff.allowedQueues.includes("intake"),
  };
}

export async function loadAdminReadOnlyConversations(
  db: Kysely<PersistenceDatabase>,
  environment: Environment,
  inboxId: string,
) {
  const result = await listConversationsInternal(db, {
    environment,
    inboxId,
    mode: "admin",
  });
  return { read_only: true as const, ...result };
}

export async function loadAdminReadOnlyConversationDetail(
  db: Kysely<PersistenceDatabase>,
  conversationId: string,
  environment: Environment,
  inboxId: string,
  now: Date,
) {
  const data = await buildConversationMirrorData(db, {
    conversationId,
    environment,
    inboxId,
    now,
    mode: "admin",
  });
  return { read_only: true as const, ...data };
}

const ESCALATE_SUP_BY_QUEUE: Readonly<Record<CaseQueue, string>> = {
  intake: "SUP-10",
  operations: "SUP-04",
  payroll: "SUP-02",
  safety: "SUP-12",
  restricted_welfare: "SUP-08",
};

/**
 * Staff escalation path for a bot-only (or all-resolved) conversation:
 *   - Enforces I7 RBAC (staff must be authorized for the conversation AND target queue).
 *   - Refuses duplicate open case creation (409 open_case_exists).
 *   - Atomically creates + claims the new case, moves automation_state auto -> human,
 *     and suppresses any pending faq/follow_up outbox replies (I4 Takeover wins).
 */
export async function escalateConversationToCase(
  db: Kysely<PersistenceDatabase>,
  input: {
    conversation_id: string;
    queue?: CaseQueue;
    reason?: string;
    scope: CaseActorScope;
    at: string;
  },
): Promise<{
  ok: true;
  case_id: string;
  queue: CaseQueue;
  state: "claimed";
  automation_state: "human";
  suppressed_replies: number;
}> {
  const targetQueue: CaseQueue = input.queue ?? "intake";
  if (!input.scope.allowedQueues.includes(targetQueue)) {
    throw new CaseLifecycleError("forbidden");
  }
  const cleanReason =
    typeof input.reason === "string" && input.reason.trim()
      ? input.reason.trim().slice(0, 240)
      : "Escalated from conversation mirror";

  return db.transaction().execute(async (trx) => {
    const conv = await trx
      .selectFrom("persistence_conversations")
      .selectAll()
      .where("conversation_id", "=", input.conversation_id)
      .where("environment", "=", input.scope.environment)
      .where("inbox_id", "=", input.scope.inbox_id)
      .forUpdate()
      .executeTakeFirst();
    if (!conv) throw new CaseLifecycleError("not_found");

    const existingCases = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "queue", "state"])
      .where("conversation_id", "=", conv.conversation_id)
      .where("environment", "=", input.scope.environment)
      .where("inbox_id", "=", input.scope.inbox_id)
      .execute();

    if (!canStaffAccessConversation(input.scope.allowedQueues, existingCases.map((c) => c.queue))) {
      throw new CaseLifecycleError("forbidden");
    }

    const existingOpen = existingCases.find((c) => c.state !== "resolved");
    if (existingOpen) {
      const err = new Error("An open case already exists for this conversation") as Error & {
        code?: string;
        existing_case_id?: string;
      };
      err.code = "open_case_exists";
      err.existing_case_id = existingOpen.case_id;
      throw err;
    }

    const caseId = randomUUID();
    const supId = ESCALATE_SUP_BY_QUEUE[targetQueue] ?? "SUP-10";
    const visibility = targetQueue === "payroll" || targetQueue === "restricted_welfare" ? "restricted" : "queue";
    const severity = targetQueue === "safety" ? "urgent" : "routine";
    const history = [
      { from: null, to: "open", actor: input.scope.actor, at: input.at, reason: cleanReason },
      { from: "open", to: "claimed", actor: input.scope.actor, at: input.at, reason: cleanReason },
    ];

    const caseEnvelope: Record<string, unknown> = {
      case_id: caseId,
      conversation_id: conv.conversation_id,
      environment: input.scope.environment,
      inbox_id: input.scope.inbox_id,
      worker_ref: conv.worker_ref,
      sup_id: supId,
      queue: targetQueue,
      visibility,
      severity,
      state: "claimed",
      assignee: input.scope.actor,
      version: 1,
      next_update_due: null,
      reopen_count: 0,
      outcome: null,
      history,
      created_at: input.at,
      updated_at: input.at,
    };

    await trx
      .insertInto("persistence_cases")
      .values({
        case_id: caseId,
        conversation_id: conv.conversation_id,
        environment: input.scope.environment,
        inbox_id: input.scope.inbox_id,
        worker_ref: conv.worker_ref,
        sup_id: supId,
        queue: targetQueue,
        visibility,
        severity,
        state: "claimed",
        assignee: input.scope.actor,
        version: 1,
        next_update_due: null,
        reopen_count: 0,
        envelope: JSON.stringify(caseEnvelope),
        created_at: input.at,
        updated_at: input.at,
      })
      .execute();

    // I4 Takeover wins: switch auto -> human and suppress pending faq / follow_up replies
    let nextAutoVer = conv.automation_version;
    if (conv.automation_state !== "human") {
      nextAutoVer = conv.automation_version + 1;
      await trx
        .updateTable("persistence_conversations")
        .set({ automation_state: "human", automation_version: nextAutoVer })
        .where("conversation_id", "=", conv.conversation_id)
        .execute();
    }

    const suppressed = await sql<{ effect_id: string }>`
      UPDATE persistence_effects pe
      SET envelope = jsonb_set(
        jsonb_set(pe.envelope, '{state}', '"suppressed"'::jsonb),
        '{history}',
        COALESCE(pe.envelope->'history', '[]'::jsonb) || jsonb_build_array(
          jsonb_build_object('state', 'suppressed', 'source', 'core', 'at', ${input.at}::text)
        )
      )
      FROM persistence_events ev
      WHERE pe.event_id = ev.event_id
        AND ev.conversation_id = ${conv.conversation_id}
        AND ev.environment = ${input.scope.environment}
        AND ev.inbox_id = ${input.scope.inbox_id}
        AND pe.kind = 'reply'
        AND pe.envelope->>'state' = 'pending'
        AND pe.envelope->>'kind' IN ('faq', 'follow_up')
      RETURNING pe.effect_id
    `.execute(trx);

    await stopActiveIntakeForConversationInTx(trx, {
      conversationId: conv.conversation_id,
      status: "stopped_by_takeover",
      at: input.at,
    });

    await trx
      .insertInto("case_triage_meta")
      .values({
        case_id: caseId,
        category: inferDefaultCategory(supId, targetQueue),
        priority: inferDefaultPriority(severity),
        due_at: null,
        next_action_text: "",
        next_action_type: "review",
        waiting_on: "none",
        waiting_since: null,
        summary: "",
        language: "en",
        tags: [],
        intake_form: JSON.stringify({}),
        updated_at: input.at,
      })
      .onConflict((oc) => oc.column("case_id").doNothing())
      .execute();

    await trx
      .insertInto("case_events")
      .values({
        event_id: randomUUID(),
        case_id: caseId,
        environment: input.scope.environment,
        actor: input.scope.actor,
        event_type: "escalated_from_conversation",
        changes: JSON.stringify({ queue: targetQueue, sup_id: supId, suppressed_replies: suppressed.rows.length }),
        reason: cleanReason,
        created_at: input.at,
      })
      .execute();

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: input.scope.environment,
        entity_kind: "case",
        entity_id: caseId,
        action: "escalate_from_conversation",
        actor: input.scope.actor,
        revision: 1,
        at: input.at,
      })
      .execute();

    return {
      ok: true as const,
      case_id: caseId,
      queue: targetQueue,
      state: "claimed" as const,
      automation_state: "human" as const,
      suppressed_replies: suppressed.rows.length,
    };
  });
}

export interface RedactedFaqGapBucket {
  topic: string;
  reason_code: string;
  occurrence_count: number;
  correction_count: number;
  last_seen_at: string;
}

export interface ScopedFaqGapsResult {
  gaps: RedactedFaqGapBucket[];
  excluded_restricted: true;
}

/**
 * Loads strictly I7-scoped redacted FAQ Gap buckets from llm_understanding_traces
 * (Spec 006 Slice 6C FR-015, DEC-04 — read-only, zero raw worker text/PII, zero auto-publish).
 * Always excludes sick, sick_medical, and restricted_welfare rows even for welfare staff.
 */
export async function loadScopedFaqGaps(
  db: Kysely<PersistenceDatabase>,
  opts: {
    environment: Environment;
    allowedQueues: readonly CaseQueue[];
  },
): Promise<ScopedFaqGapsResult> {
  const queues = opts.allowedQueues.filter((q) => q !== "restricted_welfare");
  if (queues.length === 0) {
    return { gaps: [], excluded_restricted: true };
  }

  const tableCheck = await sql<{ has_traces: boolean; has_correction_col: boolean }>`
    SELECT
      to_regclass('public.llm_understanding_traces') IS NOT NULL AS has_traces,
      EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'llm_understanding_traces'
          AND column_name = 'correction_detected'
      ) AS has_correction_col
  `.execute(db);

  if (!tableCheck.rows[0]?.has_traces) {
    return { gaps: [], excluded_restricted: true };
  }

  const hasCorrectionCol = tableCheck.rows[0]?.has_correction_col === true;
  const corrExpr = hasCorrectionCol ? sql`COALESCE(t.correction_detected, false)` : sql`false`;

  const res = await sql<{
    topic: string;
    reason_code: string;
    occurrence_count: number;
    correction_count: number;
    last_seen_at: Date | string;
  }>`
    WITH scoped_traces AS (
      SELECT DISTINCT ON (t.trace_id)
        t.trace_id,
        COALESCE(t.topic, 'other') AS topic,
        COALESCE(t.reason_code, 'no_matching_card') AS reason_code,
        ${corrExpr} AS correction_detected,
        t.created_at,
        COALESCE(t.case_id, pce.case_id) AS resolved_case_id,
        pc.queue AS resolved_queue,
        t.risk_flags
      FROM llm_understanding_traces t
      LEFT JOIN persistence_case_events pce ON pce.event_id = t.event_id
      LEFT JOIN persistence_cases pc ON pc.case_id = COALESCE(t.case_id, pce.case_id)
      WHERE t.environment = ${opts.environment}
        AND (
          t.reason_code IN (
            'no_matching_card',
            'out_of_scope_topic',
            'low_confidence',
            'topic_card_mismatch',
            'correction_detected'
          )
          OR ${corrExpr} = true
        )
      ORDER BY t.trace_id, pc.created_at DESC NULLS LAST
    )
    SELECT
      topic,
      reason_code,
      COUNT(*)::int AS occurrence_count,
      COUNT(*) FILTER (WHERE correction_detected = true)::int AS correction_count,
      MAX(created_at) AS last_seen_at
    FROM scoped_traces
    WHERE topic <> 'sick'
      AND NOT ('sick_medical' = ANY(COALESCE(risk_flags, ARRAY[]::text[])))
      AND COALESCE(resolved_queue, '') <> 'restricted_welfare'
      AND (topic <> 'pay' OR 'payroll' = ANY(${sql.val(queues)}::text[]))
      AND (topic <> 'safety' OR 'safety' = ANY(${sql.val(queues)}::text[]))
      AND (resolved_case_id IS NOT NULL OR 'intake' = ANY(${sql.val(queues)}::text[]))
      AND COALESCE(
        resolved_queue,
        CASE
          WHEN topic = 'pay' THEN 'payroll'
          WHEN topic = 'safety' THEN 'safety'
          WHEN topic IN ('ppe', 'housing', 'transport', 'schedule') THEN 'operations'
          ELSE 'intake'
        END
      ) = ANY(${sql.val(queues)}::text[])
    GROUP BY topic, reason_code
    ORDER BY occurrence_count DESC, last_seen_at DESC, topic ASC, reason_code ASC
    LIMIT 100
  `.execute(db);

  return {
    gaps: res.rows.map((row) => ({
      topic: row.topic,
      reason_code: row.reason_code,
      occurrence_count: Number(row.occurrence_count ?? 0),
      correction_count: Number(row.correction_count ?? 0),
      last_seen_at:
        row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : new Date(row.last_seen_at).toISOString(),
    })),
    excluded_restricted: true,
  };
}

export {
  CONTROLLED_TAGS,
  TriageValidationError,
  assignOrReassignCase,
  claimCaseWithTakeover,
  createCaseTask,
  getAutomationControl,
  handbackConversationToAuto,
  heartbeatCasePresence,
  listWhatsappTemplates,
  sendTemplateReplyGuarded,
  setAutomationEnabled,
  transitionCase,
  updateCaseTask,
  updateCaseTriageMeta,
  upsertWorkerProfile,
  validateResolveGate,
};
