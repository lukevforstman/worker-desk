import { readFile } from "node:fs/promises";
import { Kysely, PostgresDialect, sql } from "kysely";
import type { Generated, JSONColumnType } from "kysely";
import { Pool } from "pg";
import type { PoolConfig } from "pg";

export type Environment = "local" | "staging";
export type EffectKind = "case" | "reply";
export type AutomationState = "auto" | "human";
export type CaseQueue = "intake" | "operations" | "payroll" | "safety" | "restricted_welfare";
export type CaseVisibility = "queue" | "restricted";
export type CaseSeverity = "routine" | "time_sensitive" | "urgent";
export type CaseState = "open" | "claimed" | "waiting" | "resolved";
export type AuditEntityKind = "conversation" | "case" | "reply" | "control";
export type TriageCategory = "pay" | "sick" | "transport" | "housing" | "contract" | "safety" | "intake";
export type TriagePriority = "urgent" | "high" | "normal" | "low";
export type NextActionType = "review" | "call" | "reply" | "escalate" | "follow_up" | "verify_docs" | "cover_shift";
export type WaitingOn = "worker" | "internal" | "none";
export type WorkerLanguage = "en" | "nl" | "pl" | "ro" | "other";
export type TaskStatus = "open" | "snoozed" | "done";
export type FaqStatus = "draft" | "approved" | "retired";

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
  persistence_conversations: ConversationScope & {
    automation_state: Generated<AutomationState>;
    automation_version: Generated<number>;
    first_contact_disclosed_at: Generated<Date | string | null>;
    last_inbound_at: Generated<Date | string | null>;
  };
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
  persistence_cases: ConversationScope & {
    case_id: string;
    sup_id: string;
    queue: CaseQueue;
    visibility: CaseVisibility;
    severity: CaseSeverity;
    state: CaseState;
    assignee: string | null;
    version: Generated<number>;
    next_update_due: Date | string | null;
    reopen_count: Generated<number>;
    envelope: JSONColumnType<Record<string, unknown>>;
    created_at: Date | string;
    updated_at: Date | string;
  };
  persistence_case_events: ConversationScope & {
    event_id: string;
    case_id: string;
    action_id: string;
    created_at: Date | string;
  };
  persistence_controls: {
    environment: Environment;
    automation_enabled: Generated<boolean>;
    version: Generated<number>;
    updated_by: string;
    updated_at: Date | string;
  };
  persistence_audit_log: {
    audit_id: string;
    environment: Environment;
    entity_kind: AuditEntityKind;
    entity_id: string;
    action: string;
    actor: string;
    revision: number | null;
    at: Date | string;
  };
  case_triage_meta: {
    case_id: string;
    category: TriageCategory | null;
    priority: TriagePriority;
    due_at: Date | string | null;
    next_action_text: string;
    next_action_type: NextActionType;
    waiting_on: WaitingOn;
    waiting_since: Date | string | null;
    summary: string;
    language: WorkerLanguage;
    tags: string[];
    intake_form: JSONColumnType<Record<string, unknown>>;
    updated_at: Date | string;
  };
  case_events: {
    event_id: string;
    case_id: string;
    environment: Environment;
    actor: string;
    event_type: string;
    changes: JSONColumnType<Record<string, unknown>>;
    reason: string | null;
    created_at: Date | string;
  };
  case_tasks: {
    task_id: string;
    case_id: string;
    environment: Environment;
    assignee: string;
    title: string;
    due_at: Date | string;
    status: TaskStatus;
    created_by: string;
    created_at: Date | string;
    updated_at: Date | string;
  };
  worker_profiles: {
    worker_ref: string;
    environment: Environment;
    display_name: string;
    language: WorkerLanguage;
    masked_phone: string;
    site_code: string | null;
    pickup_code: string | null;
    housing_code: string | null;
    opt_in_status: "opted_in" | "pending" | "opted_out";
    updated_at: Date | string;
  };
  whatsapp_templates: {
    template_id: string;
    template_name: string;
    category: "utility";
    language: "en" | "nl" | "pl" | "ro";
    body_preview: string;
    approved: boolean;
    approved_by: string | null;
    updated_at: Date | string;
  };
  staff_case_presence: {
    case_id: string;
    actor: string;
    display_name: string;
    last_seen_at: Date | string;
  };
  desk_meta_routes: {
    worker_ref: string;
    environment: Environment;
    inbox_id: string;
    conversation_id: string;
    wa_id: string;
    updated_at: Date | string;
  };
  desk_meta_message_ids: {
    environment: Environment;
    inbox_id: string;
    opaque_provider_message_id: string;
    raw_provider_message_id: string;
    reply_id: string;
    conversation_id: string;
    created_at: Date | string;
  };
  faq_cards: {
    environment: Environment;
    card_id: string;
    sup_id: string;
    intent: string;
    version: number;
    locale: string;
    status: FaqStatus;
    text: string;
    aliases: string[];
    policy_owner: string | null;
    approved_by: string | null;
    source_ref: string;
    effective_from: Date | string;
    review_by: Date | string;
    fallback_queue: CaseQueue;
    synthetic: boolean;
    is_current: boolean;
    updated_by: string;
    created_at: Date | string;
    updated_at: Date | string;
  };
  desk_telegram_routes: {
    environment: Environment;
    inbox_id: string;
    worker_ref: string;
    conversation_id: string;
    telegram_chat_id: string;
    telegram_user_id: string;
    disclosed_at: Date | string | null;
    disclosure_delivered_at: Date | string | null;
    disclosure_locale: "en" | "nl" | null;
    disclosure_notice_key: string | null;
    disclosure_state: "pending" | "sending" | "delivered" | "unknown" | null;
    disclosure_claim_id: string | null;
    opted_out_at: Date | string | null;
    updated_at: Date | string;
  };
  desk_telegram_updates: {
    environment: Environment;
    inbox_id: string;
    update_id: number | string;
    dedupe_key: string;
    worker_ref: string;
    conversation_id: string;
    event_id: string;
    action_id: string;
    effect_kind: string;
    effect_id: string;
    received_at: Date | string;
  };
  case_intake_sessions: {
    session_id: string;
    case_id: string | null;
    conversation_id: string;
    environment: Environment;
    topic: "pay" | "housing" | "transport" | "schedule" | "ppe" | "contract" | "general";
    card_id: string;
    mode?: "post_case_triage" | "clarify_for_faq";
    resolved_faq_card_id?: string | null;
    initial_text_redacted?: string;
    status: "active" | "completed" | "timed_out" | "stopped_by_takeover" | "stopped_by_worker" | "preempted_by_policy";
    current_step: number;
    max_steps: number;
    last_prompt_event_id: string | null;
    expires_at: Date | string;
    created_at: Date | string;
    updated_at: Date | string;
  };
  case_intake_answers: {
    answer_id: string;
    session_id: string;
    step: number;
    question_key: string;
    answer_redacted: string;
    redacted: boolean;
    source_event_id: string;
    created_at: Date | string;
  };
  llm_understanding_traces: {
    trace_id: string;
    event_id: string;
    conversation_id: string;
    case_id: string | null;
    environment: Environment;
    mode: "shadow" | "on";
    stage: "initial" | "post_intake_recheck";
    provider: string;
    model: string;
    msg_type: string | null;
    topic: string | null;
    card_id: string | null;
    needs_intake: boolean;
    intake_question_id: string | null;
    language: string | null;
    risk_flags: string[];
    reason_code: string | null;
    confidence?: string | number | null;
    correction_detected?: boolean;
    applied: boolean;
    final_outcome: string;
    error_code: string | null;
    latency_ms: number;
    created_at: Date | string;
  };
}

export function openPersistenceDatabase(config: PoolConfig): Kysely<PersistenceDatabase> {
  return new Kysely({ dialect: new PostgresDialect({ pool: new Pool(config) }) });
}

async function runMigrationFile(db: Kysely<PersistenceDatabase>, file: string): Promise<void> {
  const statement = await readFile(new URL(`../../../migrations/${file}`, import.meta.url), "utf8");
  await db.transaction().execute(async (trx) => {
    await sql.raw(statement).execute(trx);
  });
}

export async function migrateSlice1(db: Kysely<PersistenceDatabase>, direction: "up" | "down"): Promise<void> {
  const file = direction === "up" ? "0001_slice_1_persistence.up.sql" : "0001_slice_1_persistence.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateStage1Lifecycle(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file = direction === "up" ? "0002_stage1_lifecycle.up.sql" : "0002_stage1_lifecycle.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateTriageTaskDeskV1(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file = direction === "up" ? "0003_triage_task_desk_v1.up.sql" : "0003_triage_task_desk_v1.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateMetaCloudRoutes(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file = direction === "up" ? "0004_meta_cloud_routes.up.sql" : "0004_meta_cloud_routes.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateFaqCards(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file = direction === "up" ? "0005_faq_cards.up.sql" : "0005_faq_cards.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateTelegramRoutes(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file = direction === "up" ? "0006_telegram_routes.up.sql" : "0006_telegram_routes.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateFaqCardsStagingSeed(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file =
    direction === "up" ? "0007_faq_cards_staging_seed.up.sql" : "0007_faq_cards_staging_seed.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateFaqCardsStagingApprovedSeed(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file =
    direction === "up"
      ? "0008_faq_cards_staging_approved_seed.up.sql"
      : "0008_faq_cards_staging_approved_seed.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateFaqCardsV2(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file = direction === "up" ? "0009_faq_cards_v2.up.sql" : "0009_faq_cards_v2.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateCaseIntakeSessions(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file =
    direction === "up"
      ? "0010_case_intake_sessions.up.sql"
      : "0010_case_intake_sessions.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateLlmUnderstandingTraces(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file =
    direction === "up"
      ? "0011_llm_understanding_traces.up.sql"
      : "0011_llm_understanding_traces.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateCleanSyntheticFaqPrefix(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file =
    direction === "up"
      ? "0012_clean_synthetic_faq_prefix.up.sql"
      : "0012_clean_synthetic_faq_prefix.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateClarifyingIntakePrecase(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file =
    direction === "up"
      ? "0013_clarifying_intake_precase.up.sql"
      : "0013_clarifying_intake_precase.down.sql";
  await runMigrationFile(db, file);
}

export async function migrateClassifierPrecisionAndPpeIntake(
  db: Kysely<PersistenceDatabase>,
  direction: "up" | "down",
): Promise<void> {
  const file =
    direction === "up"
      ? "0014_classifier_precision_and_ppe_intake.up.sql"
      : "0014_classifier_precision_and_ppe_intake.down.sql";
  await runMigrationFile(db, file);
}
