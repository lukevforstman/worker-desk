// Worker Desk — Triage & Task Desk v1 Backend Store (PostgreSQL, synthetic data only).
// Implements:
//   - Case card triage metadata (priority, due_at, next_action, waiting_on/since, summary, language, controlled tags<=12)
//   - Append-only case_events audit log (enforced by PostgreSQL trigger)
//   - 10 Triage views with deterministic priority -> due_at -> waiting-longest sorting + search
//   - Task Desk list grouping (Overdue / Today / Tomorrow / Later / Waiting)
//   - Worker profile sidebar + validated category intake forms (NO diagnosis field on sick, NO BSN/IBAN/ID/payslip)
//   - Assignment dropdown load/language/presence + suggested assignee with reason + audited reassign
//   - WhatsApp 24h window badge (open / closing_soon <4h / closed) + UNAPPROVED utility templates guard
//   - Resolve gate (category + outcome + pay/sick required fields)
//   - Follow-up / snooze tasks (case_tasks) resurfacing in Mine due today
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type {
  CaseQueue,
  Environment,
  NextActionType,
  PersistenceDatabase,
  TaskStatus,
  TriageCategory,
  TriagePriority,
  WaitingOn,
  WorkerLanguage,
} from "../core/persistence/database.ts";
import {
  CaseLifecycleError,
  type CaseActorScope,
  type CaseEnvelopeRecord,
  type OutcomeCode,
} from "../core/cases/lifecycle.ts";
import { claimCaseWithTakeover } from "../core/cases/takeover.ts";
import { containsSensitiveIdentifier } from "../core/policy/policy-engine.ts";
import { isSafeCoreMetaWamid, type MetaTemplateSender } from "../adapter/meta/meta-outbound.ts";
import { sanitizeWorkerProfile } from "./worker-masking.ts";

export const CONTROLLED_TAGS: readonly string[] = [
  "urgent_callback",
  "missing_hours",
  "sick_cover",
  "pickup_late",
  "housing_repair",
  "safety_check",
  "contract_renewal",
  "needs_translator",
  "docs_pending",
  "window_closing",
  "supervisor_escalated",
  "repeat_issue",
];

const CONTROLLED_TAG_SET = new Set<string>(CONTROLLED_TAGS);
const VALID_CATEGORIES = new Set<TriageCategory>(["pay", "sick", "transport", "housing", "contract", "safety", "intake"]);
const VALID_PRIORITIES = new Set<TriagePriority>(["urgent", "high", "normal", "low"]);
const VALID_ACTION_TYPES = new Set<NextActionType>(["review", "call", "reply", "escalate", "follow_up", "verify_docs", "cover_shift"]);
const VALID_WAITING_ON = new Set<WaitingOn>(["worker", "internal", "none"]);
const VALID_LANGUAGES = new Set<WorkerLanguage>(["en", "nl", "pl", "ro", "other"]);

// Strictly forbidden privacy/medical field names across ALL forms (especially NO diagnosis on sick!)
const FORBIDDEN_FIELD_KEY = /diagnosis|diagnose|medical|symptom|illness|disease|condition|bsn|iban|id_number|passport|payslip|bank_account/i;

type IntakeFieldType = "string" | "number" | "boolean";

const INTAKE_FIELD_TYPES: Readonly<Record<TriageCategory, Readonly<Record<string, IntakeFieldType>>>> = {
  pay: { period: "string", hours_disputed: "number", docs_status: "string" },
  sick: {
    reported_at: "string",
    first_sick_date: "string",
    expected_duration: "string",
    shifts_to_cover: "string",
    arbodienst_notified: "boolean",
  },
  transport: { date: "string", shift: "string", pickup_point: "string", confirmed: "boolean" },
  housing: { location_code: "string", issue: "string", safety_flag: "boolean" },
  contract: { doc_type: "string", deadline: "string" },
  safety: { location_code: "string", summary_note: "string", callback_requested: "boolean" },
  intake: { location_code: "string", summary_note: "string", callback_requested: "boolean" },
};

export const PRIORITY_RANK: Readonly<Record<TriagePriority, number>> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export type TriageViewId =
  | "unassigned"
  | "mine_due_today"
  | "overdue"
  | "urgent"
  | "sick_today"
  | "pickup"
  | "pay"
  | "waiting"
  | "window_closing_4h"
  | "all_open"
  | "resolved";

export type WindowBadgeState = "open" | "closing_soon" | "closed";

export class TriageValidationError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "TriageValidationError";
    this.code = code;
    this.details = details;
  }
}

export interface CaseTriageMeta {
  case_id: string;
  category: TriageCategory | null;
  category_saved?: boolean;
  saved_category?: TriageCategory | null;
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
  updated_at: string;
}

export interface CaseEventRow {
  event_id: string;
  case_id: string;
  environment: Environment;
  actor: string;
  event_type: string;
  changes: Record<string, unknown>;
  reason: string | null;
  created_at: string;
}

export interface CaseTaskRow {
  task_id: string;
  case_id: string;
  environment: Environment;
  assignee: string;
  title: string;
  due_at: string;
  status: TaskStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface WorkerProfileRow {
  worker_ref: string;
  environment: Environment;
  display_name: string;
  language: WorkerLanguage;
  masked_phone: string;
  site_code: string | null;
  pickup_code: string | null;
  housing_code: string | null;
  opt_in_status: "opted_in" | "pending" | "opted_out";
}

export interface WhatsappTemplateRow {
  template_id: string;
  template_name: string;
  category: "utility";
  language: "en" | "nl" | "pl" | "ro";
  body_preview: string;
  approved: boolean;
  approved_by: string | null;
}

export interface StaffAssigneeInfo {
  actor: string;
  username: string;
  display_name: string;
  allowed_queues: readonly CaseQueue[];
  languages: readonly WorkerLanguage[];
  on_duty: boolean;
  open_load: number;
  due_today_load: number;
}

export interface SuggestedAssignee {
  actor: string;
  display_name: string;
  reason: string;
}

export function inferDefaultCategory(supId: string, queue: CaseQueue): TriageCategory {
  if (supId === "SUP-01" || supId === "SUP-02" || queue === "payroll") return "pay";
  if (supId === "SUP-04") return "transport";
  if (supId === "SUP-05") return "housing";
  if (supId === "SUP-12" || queue === "safety") return "safety";
  return "intake";
}

export function inferDefaultPriority(severity: "routine" | "time_sensitive" | "urgent"): TriagePriority {
  if (severity === "urgent") return "urgent";
  if (severity === "time_sensitive") return "high";
  return "normal";
}

export function computeWindowBadge(
  lastInboundAt: string | Date | null,
  now: Date = new Date(),
): {
  window_closes_at: string | null;
  window_status: WindowBadgeState;
  window_remaining_minutes: number | null;
} {
  if (!lastInboundAt) {
    return { window_closes_at: null, window_status: "open", window_remaining_minutes: null };
  }
  const inboundMs = lastInboundAt instanceof Date ? lastInboundAt.getTime() : Date.parse(lastInboundAt);
  if (!Number.isFinite(inboundMs)) {
    return { window_closes_at: null, window_status: "closed", window_remaining_minutes: 0 };
  }
  const closesMs = inboundMs + 24 * 3600_000;
  const remainingMs = closesMs - now.getTime();
  const remainingMin = Math.max(0, Math.floor(remainingMs / 60_000));
  const closesIso = new Date(closesMs).toISOString();
  if (remainingMs <= 0) {
    return { window_closes_at: closesIso, window_status: "closed", window_remaining_minutes: 0 };
  }
  if (remainingMs < 4 * 3600_000) {
    return { window_closes_at: closesIso, window_status: "closing_soon", window_remaining_minutes: remainingMin };
  }
  return { window_closes_at: closesIso, window_status: "open", window_remaining_minutes: remainingMin };
}

function containsSensitiveValue(value: unknown): boolean {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (containsSensitiveIdentifier(trimmed)) return true;
    // Catch 9–30 consecutive digits (BSN or numeric IBAN/account-like sequences)
    if (/(?<!\d)\d{9,30}(?!\d)/u.test(trimmed)) return true;
    // Catch space/dash/dot-grouped digit-only identifiers with >= 9 digits (excludes 8-digit ISO dates like 2026-12-11)
    if (/^[\d\s.\-]+$/u.test(trimmed)) {
      const digitsOnly = trimmed.replace(/\D/g, "");
      if (digitsOnly.length >= 9) return true;
    }
    return false;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return false;
    const abs = Math.abs(value);
    const asStr = Number.isInteger(abs) ? Math.trunc(abs).toLocaleString("en-US", { useGrouping: false }) : String(abs);
    if (containsSensitiveIdentifier(asStr)) return true;
    const digitsOnly = asStr.replace(/\D/g, "");
    return digitsOnly.length >= 9;
  }
  return false;
}

function assertNoSensitiveOrForbiddenPayload(obj: Record<string, unknown>, context: string): void {
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_FIELD_KEY.test(k)) {
      throw new TriageValidationError(
        "forbidden_field",
        `Field '${k}' is prohibited in ${context} (no diagnosis, BSN, IBAN, ID, or payslip fields).`,
        { field: k },
      );
    }
    if (containsSensitiveValue(v)) {
      throw new TriageValidationError(
        "sensitive_identifier_forbidden",
        `Field '${k}' contains a sensitive identifier pattern (BSN/IBAN/ID), which is not allowed.`,
        { field: k },
      );
    }
    if (Array.isArray(v)) {
      for (const item of v) {
        if (containsSensitiveValue(item)) {
          throw new TriageValidationError(
            "sensitive_identifier_forbidden",
            `Field '${k}' contains a sensitive identifier pattern (BSN/IBAN/ID), which is not allowed.`,
            { field: k },
          );
        }
        if (item && typeof item === "object" && !Array.isArray(item)) {
          assertNoSensitiveOrForbiddenPayload(item as Record<string, unknown>, context);
        }
      }
    } else if (v && typeof v === "object") {
      assertNoSensitiveOrForbiddenPayload(v as Record<string, unknown>, context);
    }
  }
}

export function validateIntakeForm(
  category: TriageCategory,
  rawForm: Record<string, unknown>,
): Record<string, unknown> {
  if (!VALID_CATEGORIES.has(category)) {
    throw new TriageValidationError("invalid_category", `Unsupported category '${String(category)}'`);
  }
  if (!rawForm || typeof rawForm !== "object" || Array.isArray(rawForm)) {
    throw new TriageValidationError("invalid_intake_form", "Intake form must be a JSON object");
  }
  // Check forbidden privacy/medical keys and sensitive string/numeric values FIRST.
  assertNoSensitiveOrForbiddenPayload(rawForm, `${category} intake form`);

  const schema = INTAKE_FIELD_TYPES[category];
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawForm)) {
    const expectedType = schema[k];
    if (!expectedType) {
      throw new TriageValidationError("unknown_field", `Field '${k}' is not valid for category '${category}'`, {
        field: k,
        category,
      });
    }
    if (v === null || v === undefined) continue;

    if (expectedType === "string") {
      if (typeof v !== "string") {
        throw new TriageValidationError("invalid_field_type", `Field '${k}' must be a string`, {
          field: k,
          expected: "string",
        });
      }
      const trimmed = v.trim();
      if (trimmed.length > 280) {
        throw new TriageValidationError("field_too_long", `Field '${k}' exceeds 280 characters`, { field: k });
      }
      cleaned[k] = trimmed;
    } else if (expectedType === "number") {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1000) {
        throw new TriageValidationError("invalid_field_type", `Field '${k}' must be a finite number (0..1000)`, {
          field: k,
          expected: "number",
        });
      }
      cleaned[k] = v;
    } else if (expectedType === "boolean") {
      if (typeof v !== "boolean") {
        throw new TriageValidationError("invalid_field_type", `Field '${k}' must be a boolean`, {
          field: k,
          expected: "boolean",
        });
      }
      cleaned[k] = v;
    }
  }

  if (category === "pay" && cleaned.docs_status !== undefined) {
    const allowedDocs = new Set(["none", "requested", "received_verified", ""]);
    if (typeof cleaned.docs_status !== "string" || !allowedDocs.has(cleaned.docs_status)) {
      throw new TriageValidationError("invalid_docs_status", "pay.docs_status must be none, requested, or received_verified");
    }
  }

  return cleaned;
}

export async function appendCaseEvent(
  db: Kysely<PersistenceDatabase>,
  input: {
    case_id: string;
    environment: Environment;
    actor: string;
    event_type: string;
    changes: Record<string, unknown>;
    reason?: string | null;
    at: string;
  },
): Promise<CaseEventRow> {
  const eventId = randomUUID();
  await db
    .insertInto("case_events")
    .values({
      event_id: eventId,
      case_id: input.case_id,
      environment: input.environment,
      actor: input.actor,
      event_type: input.event_type,
      changes: JSON.stringify(input.changes),
      reason: input.reason ?? null,
      created_at: input.at,
    })
    .execute();

  return {
    event_id: eventId,
    case_id: input.case_id,
    environment: input.environment,
    actor: input.actor,
    event_type: input.event_type,
    changes: input.changes,
    reason: input.reason ?? null,
    created_at: input.at,
  };
}

export async function updateCaseTriageMeta(
  db: Kysely<PersistenceDatabase>,
  input: {
    case_id: string;
    scope: CaseActorScope;
    at: string;
    patch: Partial<{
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
    }>;
  },
): Promise<CaseTriageMeta> {
  const { patch } = input;
  assertNoSensitiveOrForbiddenPayload(patch as Record<string, unknown>, "triage patch");
  if (patch.category !== undefined && !VALID_CATEGORIES.has(patch.category)) {
    throw new TriageValidationError("invalid_category", "Invalid category");
  }
  if (patch.priority !== undefined && !VALID_PRIORITIES.has(patch.priority)) {
    throw new TriageValidationError("invalid_priority", "Invalid priority");
  }
  if (patch.next_action_type !== undefined && !VALID_ACTION_TYPES.has(patch.next_action_type)) {
    throw new TriageValidationError("invalid_next_action_type", "Invalid next_action_type");
  }
  if (patch.waiting_on !== undefined && !VALID_WAITING_ON.has(patch.waiting_on)) {
    throw new TriageValidationError("invalid_waiting_on", "Invalid waiting_on");
  }
  if (patch.language !== undefined && !VALID_LANGUAGES.has(patch.language)) {
    throw new TriageValidationError("invalid_language", "Invalid language");
  }
  if (patch.due_at !== undefined && patch.due_at !== null && (typeof patch.due_at !== "string" || Number.isNaN(Date.parse(patch.due_at)))) {
    throw new TriageValidationError("invalid_due_at", "Invalid due_at timestamp");
  }
  if (patch.tags !== undefined) {
    if (!Array.isArray(patch.tags) || patch.tags.length > 12) {
      throw new TriageValidationError("invalid_tags", "Tags must be an array of at most 12 controlled tags");
    }
    for (const tag of patch.tags) {
      if (typeof tag !== "string" || !CONTROLLED_TAG_SET.has(tag)) {
        throw new TriageValidationError("invalid_tags", `Tag '${String(tag)}' is not in the controlled tag list`);
      }
    }
  }
  if (patch.summary !== undefined && typeof patch.summary !== "string") {
    throw new TriageValidationError("invalid_field_type", "Summary must be a string", { field: "summary" });
  }
  if (patch.next_action_text !== undefined && typeof patch.next_action_text !== "string") {
    throw new TriageValidationError("invalid_field_type", "Next action must be a string", { field: "next_action_text" });
  }

  return db.transaction().execute(async (trx) => {
    const kase = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "environment", "inbox_id", "queue", "sup_id", "severity", "state", "next_update_due"])
      .where("case_id", "=", input.case_id)
      .where("environment", "=", input.scope.environment)
      .where("inbox_id", "=", input.scope.inbox_id)
      .executeTakeFirst();
    if (!kase) throw new CaseLifecycleError("not_found");
    if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");

    const existing = await trx
      .selectFrom("case_triage_meta")
      .selectAll()
      .where("case_id", "=", kase.case_id)
      .executeTakeFirst();

    // Never silently persist an inferred category when patch.category is omitted;
    // category stays null until explicitly saved (required by the resolve gate).
    const baseCategory = existing?.category ?? null;
    const nextCategory = patch.category !== undefined ? patch.category : baseCategory;
    const nextPriority = patch.priority ?? existing?.priority ?? inferDefaultPriority(kase.severity);
    const existingDue =
      existing?.due_at instanceof Date
        ? existing.due_at.toISOString()
        : (existing?.due_at ??
          (kase.next_update_due instanceof Date ? kase.next_update_due.toISOString() : kase.next_update_due));
    const nextDueAt = patch.due_at !== undefined ? patch.due_at : existingDue;
    const nextActionText = patch.next_action_text !== undefined ? patch.next_action_text.trim().slice(0, 280) : (existing?.next_action_text ?? "");
    const nextActionType = patch.next_action_type ?? existing?.next_action_type ?? "review";
    const nextWaitingOn = patch.waiting_on ?? existing?.waiting_on ?? (kase.state === "waiting" ? "worker" : "none");
    const existingWaitingSince =
      existing?.waiting_since instanceof Date ? existing.waiting_since.toISOString() : (existing?.waiting_since ?? null);
    const nextWaitingSince =
      patch.waiting_since !== undefined
        ? patch.waiting_since
        : nextWaitingOn !== "none"
          ? (existingWaitingSince ?? input.at)
          : null;
    const nextSummary = patch.summary !== undefined ? patch.summary.trim().slice(0, 280) : (existing?.summary ?? "");
    const nextLanguage = patch.language ?? existing?.language ?? "en";
    const nextTags = patch.tags !== undefined ? [...new Set(patch.tags)] : (existing?.tags ?? []);

    const prevForm = (existing?.intake_form ?? {}) as Record<string, unknown>;
    let nextForm: Record<string, unknown>;
    if (patch.intake_form !== undefined) {
      if (!nextCategory) {
        throw new TriageValidationError("category_required", "Category must be set before saving an intake form");
      }
      nextForm = validateIntakeForm(nextCategory, patch.intake_form);
    } else {
      nextForm = nextCategory !== baseCategory ? {} : prevForm;
    }

    await sql`
      INSERT INTO case_triage_meta
        (case_id, category, priority, due_at, next_action_text, next_action_type, waiting_on, waiting_since, summary, language, tags, intake_form, updated_at)
      VALUES
        (${kase.case_id}, ${nextCategory}, ${nextPriority}, ${nextDueAt}::timestamptz, ${nextActionText},
         ${nextActionType}, ${nextWaitingOn}, ${nextWaitingSince}::timestamptz, ${nextSummary}, ${nextLanguage},
         ${nextTags}::text[], ${JSON.stringify(nextForm)}::jsonb, ${input.at}::timestamptz)
      ON CONFLICT (case_id)
      DO UPDATE SET
        category = EXCLUDED.category,
        priority = EXCLUDED.priority,
        due_at = EXCLUDED.due_at,
        next_action_text = EXCLUDED.next_action_text,
        next_action_type = EXCLUDED.next_action_type,
        waiting_on = EXCLUDED.waiting_on,
        waiting_since = EXCLUDED.waiting_since,
        summary = EXCLUDED.summary,
        language = EXCLUDED.language,
        tags = EXCLUDED.tags,
        intake_form = EXCLUDED.intake_form,
        updated_at = EXCLUDED.updated_at
    `.execute(trx);

    const changedKeys = Object.keys(patch).filter((k) => patch[k as keyof typeof patch] !== undefined);
    await appendCaseEvent(trx, {
      case_id: kase.case_id,
      environment: kase.environment,
      actor: input.scope.actor,
      event_type: patch.intake_form !== undefined && changedKeys.length === 1 ? "intake_form_updated" : "triage_updated",
      changes: {
        fields: changedKeys,
        category: nextCategory,
        priority: nextPriority,
        waiting_on: nextWaitingOn,
        due_at: nextDueAt,
      },
      at: input.at,
    });

    return {
      case_id: kase.case_id,
      category: nextCategory,
      priority: nextPriority,
      due_at: nextDueAt,
      next_action_text: nextActionText,
      next_action_type: nextActionType,
      waiting_on: nextWaitingOn,
      waiting_since: nextWaitingSince,
      summary: nextSummary,
      language: nextLanguage,
      tags: nextTags,
      intake_form: nextForm,
      updated_at: input.at,
    };
  });
}

export async function validateResolveGate(
  db: Kysely<PersistenceDatabase>,
  input: {
    case_id: string;
    outcome_code: OutcomeCode | null;
    scope: CaseActorScope;
    at: string;
  },
): Promise<{ ok: true } | { ok: false; missing: string[] }> {
  const kase = await db
    .selectFrom("persistence_cases")
    .select(["case_id", "environment", "inbox_id", "queue", "sup_id"])
    .where("case_id", "=", input.case_id)
    .where("environment", "=", input.scope.environment)
    .where("inbox_id", "=", input.scope.inbox_id)
    .executeTakeFirst();
  if (!kase) throw new CaseLifecycleError("not_found");
  if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");

  const meta = await db
    .selectFrom("case_triage_meta")
    .selectAll()
    .where("case_id", "=", kase.case_id)
    .executeTakeFirst();

  // Strictly require an explicitly saved category; NEVER infer category to satisfy the resolve gate.
  const savedCategory = meta?.category ?? null;
  const form = (meta?.intake_form ?? {}) as Record<string, unknown>;
  const missing: string[] = [];

  if (!savedCategory || !VALID_CATEGORIES.has(savedCategory)) {
    missing.push("category");
  }
  if (!input.outcome_code) missing.push("outcome_code");

  const isPresent = (val: unknown): boolean => {
    if (typeof val === "number") return Number.isFinite(val);
    if (typeof val === "boolean") return true;
    return typeof val === "string" && val.trim().length > 0;
  };

  if (savedCategory === "pay") {
    if (!isPresent(form.period)) missing.push("pay.period");
    if (!isPresent(form.hours_disputed)) missing.push("pay.hours_disputed");
  }
  if (savedCategory === "sick") {
    if (!isPresent(form.reported_at)) missing.push("sick.reported_at");
    if (!isPresent(form.first_sick_date)) missing.push("sick.first_sick_date");
    if (!isPresent(form.expected_duration)) missing.push("sick.expected_duration");
  }

  if (missing.length > 0) {
    await appendCaseEvent(db, {
      case_id: kase.case_id,
      environment: kase.environment,
      actor: input.scope.actor,
      event_type: "resolve_gate_blocked",
      changes: { category: savedCategory, missing },
      at: input.at,
    });
    return { ok: false, missing };
  }

  return { ok: true };
}

export function suggestAssigneeForCase(
  queue: CaseQueue,
  workerLanguage: WorkerLanguage,
  staffDirectory: readonly StaffAssigneeInfo[],
): SuggestedAssignee | null {
  const eligible = staffDirectory.filter((s) => s.allowed_queues.includes(queue));
  if (eligible.length === 0) return null;

  const onDuty = eligible.filter((s) => s.on_duty);
  const pool = onDuty.length > 0 ? onDuty : eligible;

  const scored = [...pool].sort((a, b) => {
    const aLang = a.languages.includes(workerLanguage) ? 0 : 1;
    const bLang = b.languages.includes(workerLanguage) ? 0 : 1;
    if (aLang !== bLang) return aLang - bLang;
    if (a.open_load !== b.open_load) return a.open_load - b.open_load;
    if (a.due_today_load !== b.due_today_load) return a.due_today_load - b.due_today_load;
    return a.actor.localeCompare(b.actor);
  });

  const pick = scored[0]!;
  const reasons: string[] = [];
  if (pick.languages.includes(workerLanguage)) {
    reasons.push(`speaks ${workerLanguage.toUpperCase()}`);
  }
  reasons.push(pick.on_duty ? "on duty" : "fallback off-duty");
  reasons.push(`load ${pick.open_load} open / ${pick.due_today_load} due today`);

  return {
    actor: pick.actor,
    display_name: pick.display_name,
    reason: reasons.join(" · "),
  };
}

export async function assignOrReassignCase(
  db: Kysely<PersistenceDatabase>,
  input: {
    case_id: string;
    target_actor: string;
    target_allowed_queues: readonly CaseQueue[];
    expected_version: number;
    reason?: string;
    scope: CaseActorScope;
    at: string;
  },
): Promise<{ case_id: string; assignee: string; version: number; mode: "assigned" | "reassigned" }> {
  const kase = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("case_id", "=", input.case_id)
    .where("environment", "=", input.scope.environment)
    .where("inbox_id", "=", input.scope.inbox_id)
    .executeTakeFirst();
  if (!kase) throw new CaseLifecycleError("not_found");
  if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");
  if (!input.target_allowed_queues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");
  if (kase.state === "resolved") throw new CaseLifecycleError("invalid_transition");

  // Unassigned open case -> atomic claim/takeover under target assignee (switches auto -> human + suppresses pending FAQ).
  if (kase.state === "open" && !kase.assignee) {
    const claimed = await claimCaseWithTakeover(db, {
      case_id: kase.case_id,
      expected_version: input.expected_version,
      scope: {
        environment: input.scope.environment,
        inbox_id: input.scope.inbox_id,
        actor: input.target_actor,
        allowedQueues: input.target_allowed_queues,
      },
      at: input.at,
    });
    await appendCaseEvent(db, {
      case_id: kase.case_id,
      environment: kase.environment,
      actor: input.scope.actor,
      event_type: "assigned",
      changes: { from_assignee: null, to_assignee: input.target_actor },
      reason: input.reason?.trim() || null,
      at: input.at,
    });
    return { case_id: kase.case_id, assignee: input.target_actor, version: claimed.version, mode: "assigned" };
  }

  // Reassignment of an already-assigned case REQUIRES a non-blank reason!
  const trimmedReason = (input.reason ?? "").trim();
  if (!trimmedReason || trimmedReason.length > 280) {
    throw new TriageValidationError("reason_required", "Reassignment requires a non-blank reason (<= 280 chars).");
  }

  return db.transaction().execute(async (trx) => {
    const locked = await trx
      .selectFrom("persistence_cases")
      .selectAll()
      .where("case_id", "=", kase.case_id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (locked.version !== input.expected_version) {
      throw new CaseLifecycleError("conflict");
    }
    const prevAssignee = locked.assignee;
    const nextVersion = locked.version + 1;
    const env = locked.envelope as unknown as CaseEnvelopeRecord;
    const updatedEnv: CaseEnvelopeRecord = {
      ...env,
      assignee: input.target_actor,
      version: nextVersion,
      history: [
        ...(Array.isArray(env.history) ? env.history : []),
        {
          from: locked.state,
          to: locked.state,
          actor: input.scope.actor,
          at: input.at,
          reason: `Reassigned ${prevAssignee ?? "unassigned"} -> ${input.target_actor}: ${trimmedReason}`,
        },
      ],
    };

    await trx
      .updateTable("persistence_cases")
      .set({
        assignee: input.target_actor,
        version: nextVersion,
        envelope: JSON.stringify(updatedEnv),
        updated_at: input.at,
      })
      .where("case_id", "=", locked.case_id)
      .execute();

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: locked.environment,
        entity_kind: "case",
        entity_id: locked.case_id,
        action: "case_reassigned",
        actor: input.scope.actor,
        revision: nextVersion,
        at: input.at,
      })
      .execute();

    await appendCaseEvent(trx, {
      case_id: locked.case_id,
      environment: locked.environment,
      actor: input.scope.actor,
      event_type: "reassigned",
      changes: { from_assignee: prevAssignee, to_assignee: input.target_actor, version: nextVersion },
      reason: trimmedReason,
      at: input.at,
    });

    return { case_id: locked.case_id, assignee: input.target_actor, version: nextVersion, mode: "reassigned" };
  });
}

export async function heartbeatCasePresence(
  db: Kysely<PersistenceDatabase>,
  input: { case_id: string; actor: string; display_name: string; now: Date },
): Promise<Array<{ actor: string; display_name: string; last_seen_at: string }>> {
  const nowIso = input.now.toISOString();
  await sql`
    INSERT INTO staff_case_presence (case_id, actor, display_name, last_seen_at)
    VALUES (${input.case_id}, ${input.actor}, ${input.display_name}, ${nowIso}::timestamptz)
    ON CONFLICT (case_id, actor)
    DO UPDATE SET display_name = EXCLUDED.display_name, last_seen_at = EXCLUDED.last_seen_at
  `.execute(db);

  const cutoffIso = new Date(input.now.getTime() - 60_000).toISOString();
  const others = await sql<{ actor: string; display_name: string; last_seen_at: string | Date }>`
    SELECT actor, display_name, last_seen_at
    FROM staff_case_presence
    WHERE case_id = ${input.case_id}
      AND actor <> ${input.actor}
      AND last_seen_at >= ${cutoffIso}::timestamptz
    ORDER BY last_seen_at DESC
  `.execute(db);

  return others.rows.map((r) => ({
    actor: r.actor,
    display_name: r.display_name,
    last_seen_at: new Date(r.last_seen_at).toISOString(),
  }));
}

export async function createCaseTask(
  db: Kysely<PersistenceDatabase>,
  input: {
    case_id: string;
    title: string;
    due_at: string;
    assignee?: string;
    scope: CaseActorScope;
    at: string;
  },
): Promise<CaseTaskRow> {
  const title = input.title.trim();
  if (!title || title.length > 200) {
    throw new TriageValidationError("invalid_task_title", "Task title is required (<= 200 chars)");
  }
  if (containsSensitiveIdentifier(title)) {
    throw new TriageValidationError("sensitive_identifier_forbidden", "Task title cannot contain BSN/IBAN/ID");
  }
  if (Number.isNaN(Date.parse(input.due_at))) {
    throw new TriageValidationError("invalid_due_at", "Task due_at must be a valid ISO timestamp");
  }

  return db.transaction().execute(async (trx) => {
    const kase = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "environment", "inbox_id", "queue", "assignee"])
      .where("case_id", "=", input.case_id)
      .where("environment", "=", input.scope.environment)
      .where("inbox_id", "=", input.scope.inbox_id)
      .executeTakeFirst();
    if (!kase) throw new CaseLifecycleError("not_found");
    if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");

    const taskId = randomUUID();
    const assignee = input.assignee?.trim() || kase.assignee || input.scope.actor;

    await trx
      .insertInto("case_tasks")
      .values({
        task_id: taskId,
        case_id: kase.case_id,
        environment: kase.environment,
        assignee,
        title,
        due_at: input.due_at,
        status: "open",
        created_by: input.scope.actor,
        created_at: input.at,
        updated_at: input.at,
      })
      .execute();

    await appendCaseEvent(trx, {
      case_id: kase.case_id,
      environment: kase.environment,
      actor: input.scope.actor,
      event_type: "task_created",
      changes: { task_id: taskId, assignee, due_at: input.due_at },
      at: input.at,
    });

    return {
      task_id: taskId,
      case_id: kase.case_id,
      environment: kase.environment,
      assignee,
      title,
      due_at: input.due_at,
      status: "open",
      created_by: input.scope.actor,
      created_at: input.at,
      updated_at: input.at,
    };
  });
}

export async function updateCaseTask(
  db: Kysely<PersistenceDatabase>,
  input: {
    task_id: string;
    status?: TaskStatus;
    due_at?: string;
    scope: CaseActorScope;
    at: string;
  },
): Promise<CaseTaskRow> {
  if (input.due_at !== undefined && Number.isNaN(Date.parse(input.due_at))) {
    throw new TriageValidationError("invalid_due_at", "Invalid due_at");
  }
  return db.transaction().execute(async (trx) => {
    const task = await trx
      .selectFrom("case_tasks")
      .selectAll()
      .where("task_id", "=", input.task_id)
      .where("environment", "=", input.scope.environment)
      .forUpdate()
      .executeTakeFirst();
    if (!task) throw new CaseLifecycleError("not_found");

    const kase = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "queue", "environment"])
      .where("case_id", "=", task.case_id)
      .where("inbox_id", "=", input.scope.inbox_id)
      .executeTakeFirst();
    if (!kase) throw new CaseLifecycleError("not_found");
    if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");

    const nextStatus = input.status ?? task.status;
    const nextDueAt = input.due_at ?? (task.due_at instanceof Date ? task.due_at.toISOString() : task.due_at);

    await trx
      .updateTable("case_tasks")
      .set({ status: nextStatus, due_at: nextDueAt, updated_at: input.at })
      .where("task_id", "=", task.task_id)
      .execute();

    await appendCaseEvent(trx, {
      case_id: task.case_id,
      environment: task.environment,
      actor: input.scope.actor,
      event_type: nextStatus === "done" ? "task_completed" : "task_snoozed",
      changes: { task_id: task.task_id, status: nextStatus, due_at: nextDueAt },
      at: input.at,
    });

    return {
      task_id: task.task_id,
      case_id: task.case_id,
      environment: task.environment,
      assignee: task.assignee,
      title: task.title,
      due_at: nextDueAt,
      status: nextStatus,
      created_by: task.created_by,
      created_at: new Date(task.created_at).toISOString(),
      updated_at: input.at,
    };
  });
}

export async function upsertWorkerProfile(
  db: Kysely<PersistenceDatabase>,
  profile: WorkerProfileRow,
  at: string = new Date().toISOString(),
): Promise<WorkerProfileRow> {
  const clean = sanitizeWorkerProfile(profile);
  await sql`
    INSERT INTO worker_profiles
      (worker_ref, environment, display_name, language, masked_phone, site_code, pickup_code, housing_code, opt_in_status, updated_at)
    VALUES
      (${clean.worker_ref}, ${clean.environment}, ${clean.display_name}, ${clean.language}, ${clean.masked_phone},
       ${clean.site_code}, ${clean.pickup_code}, ${clean.housing_code}, ${clean.opt_in_status}, ${at}::timestamptz)
    ON CONFLICT (worker_ref)
    DO UPDATE SET
      display_name = EXCLUDED.display_name,
      language = EXCLUDED.language,
      masked_phone = EXCLUDED.masked_phone,
      site_code = EXCLUDED.site_code,
      pickup_code = EXCLUDED.pickup_code,
      housing_code = EXCLUDED.housing_code,
      opt_in_status = EXCLUDED.opt_in_status,
      updated_at = EXCLUDED.updated_at
  `.execute(db);
  return clean;
}

export async function listWhatsappTemplates(db: Kysely<PersistenceDatabase>): Promise<WhatsappTemplateRow[]> {
  const rows = await db
    .selectFrom("whatsapp_templates")
    .selectAll()
    .orderBy("language", "asc")
    .execute();
  return rows.map((r) => ({
    template_id: r.template_id,
    template_name: r.template_name,
    category: r.category,
    language: r.language,
    body_preview: r.body_preview,
    approved: r.approved,
    approved_by: r.approved_by,
  }));
}

export interface TemplateReplyResult {
  ok: true;
  template_id: string;
  reply_id: string;
  state: "pending" | "sending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "unknown";
  provider_message_id: string | null;
  error_code: number | null;
  deduplicated: boolean;
}

export async function sendTemplateReplyGuarded(
  db: Kysely<PersistenceDatabase>,
  input: {
    case_id: string;
    template_id: string;
    scope: CaseActorScope;
    at: string;
    idempotency_key?: string | null;
    templateSender?: MetaTemplateSender;
  },
): Promise<TemplateReplyResult> {
  const clientIdemKey =
    typeof input.idempotency_key === "string" && input.idempotency_key.trim().length > 0
      ? input.idempotency_key.trim().slice(0, 128)
      : null;

  const prepared = await db.transaction().execute(async (trx) => {
    const kase = await trx
      .selectFrom("persistence_cases")
      .select(["case_id", "conversation_id", "worker_ref", "environment", "inbox_id", "queue", "assignee", "state"])
      .where("case_id", "=", input.case_id)
      .where("environment", "=", input.scope.environment)
      .where("inbox_id", "=", input.scope.inbox_id)
      .executeTakeFirst();
    if (!kase) throw new CaseLifecycleError("not_found");
    if (!input.scope.allowedQueues.includes(kase.queue)) throw new CaseLifecycleError("forbidden");
    if (kase.assignee !== input.scope.actor) throw new CaseLifecycleError("forbidden");
    if (kase.state === "resolved") throw new CaseLifecycleError("invalid_transition");

    // Telegram conversations do NOT support WhatsApp utility templates: reject before any writes or sends.
    if (kase.conversation_id.startsWith("conv_tg_")) {
      throw new TriageValidationError(
        "channel_not_supported",
        "WhatsApp utility templates are not supported on Telegram conversations.",
        { channel: "telegram", conversation_id: kase.conversation_id },
      );
    }

    const tpl = await trx
      .selectFrom("whatsapp_templates")
      .selectAll()
      .where("template_id", "=", input.template_id)
      .executeTakeFirst();
    if (!tpl) throw new CaseLifecycleError("not_found");

    // Hard block: utility templates MUST NOT be sent until approved = true (403 template_unapproved).
    if (tpl.approved !== true || tpl.category !== "utility") {
      await appendCaseEvent(trx, {
        case_id: kase.case_id,
        environment: kase.environment,
        actor: input.scope.actor,
        event_type: "template_send_blocked_unapproved",
        changes: { template_id: tpl.template_id, language: tpl.language, approved: tpl.approved },
        at: input.at,
      });
      throw new TriageValidationError(
        "template_unapproved",
        `Template '${tpl.template_name}' is UNAPPROVED and cannot be sent until approved.`,
        { template_id: tpl.template_id },
      );
    }

    // Lock conversation row for deterministic idempotency deduplication.
    await trx
      .selectFrom("persistence_conversations")
      .select(["conversation_id"])
      .where("conversation_id", "=", kase.conversation_id)
      .forUpdate()
      .executeTakeFirstOrThrow();

    if (clientIdemKey) {
      const existing = await sql<{
        reply_id: string;
        state: TemplateReplyResult["state"];
        provider_message_id: string | null;
        error_code: number | null;
      }>`
        SELECT r.reply_id,
               COALESCE(pe.envelope->>'state', r.state) AS state,
               COALESCE(pe.envelope->>'provider_message_id', r.provider_message_id) AS provider_message_id,
               NULLIF(pe.envelope->>'error_code', '')::int AS error_code
        FROM desk_staff_replies r
        LEFT JOIN persistence_effects pe ON pe.effect_id = r.reply_id::text AND pe.kind = 'reply'
        WHERE r.case_id = ${kase.case_id}
          AND r.client_idempotency_key = ${clientIdemKey}
        LIMIT 1
      `.execute(trx);
      const dup = existing.rows[0];
      if (dup) {
        return {
          deduplicated: true as const,
          result: {
            ok: true as const,
            template_id: tpl.template_id,
            reply_id: dup.reply_id,
            state: dup.state,
            provider_message_id: dup.provider_message_id,
            error_code: dup.error_code ?? null,
            deduplicated: true,
          },
        };
      }
    }

    const replyId = randomUUID();
    const outboxEventId = randomUUID();
    const outboxActionId = randomUUID();
    const idempotencyKey = `staff_template:${replyId}`;
    const initialState: "pending" | "sending" = input.templateSender ? "sending" : "pending";

    await trx
      .insertInto("persistence_events")
      .values({
        event_id: outboxEventId,
        environment: kase.environment,
        inbox_id: kase.inbox_id,
        worker_ref: kase.worker_ref,
        conversation_id: kase.conversation_id,
        dedupe_key: `${kase.environment}:${kase.inbox_id}:staff_template:${replyId}`,
        envelope: JSON.stringify({
          event_id: outboxEventId,
          kind: "staff_reply_trigger",
          case_id: kase.case_id,
          actor: input.scope.actor,
          template_id: tpl.template_id,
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
          kind: "staff_template_reply",
          template_id: tpl.template_id,
          template_name: tpl.template_name,
          language: tpl.language,
          text: tpl.body_preview,
        }),
      })
      .execute();

    const history: Array<{ state: string; source: "staff" | "core"; at: string }> = [
      { state: "pending", source: "staff", at: input.at },
    ];
    if (initialState === "sending") {
      history.push({ state: "sending", source: "core", at: input.at });
    }

    // Frozen contracts/reply.schema.json compliant envelope (kind: "follow_up" for utility templates).
    const replyEnvelope = {
      reply_id: replyId,
      conversation_id: kase.conversation_id,
      source_event_id: outboxEventId,
      case_id: kase.case_id,
      action_id: outboxActionId,
      idempotency_key: idempotencyKey,
      kind: "follow_up",
      faq: null,
      actor: input.scope.actor,
      state: initialState,
      provider_message_id: null,
      history,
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
         ${`[Template: ${tpl.template_name}] ${tpl.body_preview}`}, ${initialState}, NULL, NULL, ${clientIdemKey}, ${input.at}::timestamptz, ${input.at}::timestamptz)
    `.execute(trx);

    await trx
      .insertInto("persistence_audit_log")
      .values({
        audit_id: randomUUID(),
        environment: kase.environment,
        entity_kind: "reply",
        entity_id: replyId,
        action: "staff_template_reply_queued",
        actor: input.scope.actor,
        revision: null,
        at: input.at,
      })
      .execute();

    await appendCaseEvent(trx, {
      case_id: kase.case_id,
      environment: kase.environment,
      actor: input.scope.actor,
      event_type: "template_reply_queued",
      changes: { template_id: tpl.template_id, language: tpl.language, reply_id: replyId },
      at: input.at,
    });

    return {
      deduplicated: false as const,
      replyId,
      outboxEventId,
      idempotencyKey,
      replyEnvelope,
      kase,
      tpl,
    };
  });

  if (prepared.deduplicated) {
    return prepared.result;
  }

  if (!input.templateSender) {
    return {
      ok: true,
      template_id: prepared.tpl.template_id,
      reply_id: prepared.replyId,
      state: "pending",
      provider_message_id: null,
      error_code: null,
      deduplicated: false,
    };
  }

  // Dispatch outside DB transaction so network latency never holds PostgreSQL row locks.
  let sendOutcome: Awaited<ReturnType<MetaTemplateSender>> | null = null;
  try {
    sendOutcome = await input.templateSender({
      reply_id: prepared.replyId,
      idempotency_key: prepared.idempotencyKey,
      conversation_id: prepared.kase.conversation_id,
      environment: prepared.kase.environment,
      inbox_id: prepared.kase.inbox_id,
      worker_ref: prepared.kase.worker_ref,
      template_name: prepared.tpl.template_name,
      language: prepared.tpl.language,
      category: prepared.tpl.category,
      approved: prepared.tpl.approved,
    });
  } catch {
    sendOutcome = null;
  }

  let finalState: "accepted" | "failed" | "unknown";
  let providerMessageId: string | null = null;
  let errorCode: number | null = null;
  let historySource: "core" | "provider_response";

  if (sendOutcome === null) {
    finalState = "unknown";
    historySource = "core";
  } else if (sendOutcome.ok && isSafeCoreMetaWamid(sendOutcome.provider_message_id)) {
    finalState = "accepted";
    providerMessageId = sendOutcome.provider_message_id;
    historySource = "provider_response";
  } else {
    finalState = "failed";
    errorCode = sendOutcome.ok ? 502 : sendOutcome.error_code;
    historySource = "provider_response";
  }

  const finalEnvelope = {
    ...prepared.replyEnvelope,
    state: finalState,
    provider_message_id: providerMessageId,
    ...(errorCode !== null ? { error_code: errorCode } : {}),
    history: [...prepared.replyEnvelope.history, { state: finalState, source: historySource, at: input.at }],
  };

  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("persistence_effects")
      .set({ envelope: JSON.stringify(finalEnvelope) })
      .where("event_id", "=", prepared.outboxEventId)
      .where("kind", "=", "reply")
      .execute();

    await sql`
      UPDATE desk_staff_replies
      SET state = ${finalState}, provider_message_id = ${providerMessageId}, updated_at = ${input.at}::timestamptz
      WHERE reply_id = ${prepared.replyId}::uuid
    `.execute(trx);

    await appendCaseEvent(trx, {
      case_id: prepared.kase.case_id,
      environment: prepared.kase.environment,
      actor: input.scope.actor,
      event_type: `template_reply_${finalState}`,
      changes: {
        template_id: prepared.tpl.template_id,
        reply_id: prepared.replyId,
        state: finalState,
        error_code: errorCode,
      },
      at: input.at,
    });
  });

  return {
    ok: true,
    template_id: prepared.tpl.template_id,
    reply_id: prepared.replyId,
    state: finalState,
    provider_message_id: providerMessageId,
    error_code: errorCode,
    deduplicated: false,
  };
}

export interface SortableTriageCase {
  case_id: string;
  state: "open" | "claimed" | "waiting" | "resolved";
  assignee: string | null;
  queue: CaseQueue;
  category: TriageCategory;
  priority: TriagePriority;
  due_at: string | null;
  waiting_on: WaitingOn;
  waiting_since: string | null;
  window_status: WindowBadgeState;
  created_at: string;
  intake_form: Record<string, unknown>;
}

/**
 * Deterministic Triage sort:
 *   1. Open/active before resolved
 *   2. Priority: urgent (0) -> high (1) -> normal (2) -> low (3)
 *   3. Earliest due_at first (nulls last)
 *   4. Waiting longest first (earliest waiting_since, falling back to created_at)
 */
export function sortTriageCases<T extends SortableTriageCase>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const aRes = a.state === "resolved" ? 1 : 0;
    const bRes = b.state === "resolved" ? 1 : 0;
    if (aRes !== bRes) return aRes - bRes;

    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;

    const aDue = a.due_at ? Date.parse(a.due_at) : Number.MAX_SAFE_INTEGER;
    const bDue = b.due_at ? Date.parse(b.due_at) : Number.MAX_SAFE_INTEGER;
    if (aDue !== bDue) return aDue - bDue;

    const aWait = Date.parse(a.waiting_since ?? a.created_at);
    const bWait = Date.parse(b.waiting_since ?? b.created_at);
    if (aWait !== bWait) return aWait - bWait;

    return a.case_id.localeCompare(b.case_id);
  });
}

function utcDayStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function isDueTodayOrEarlier(dueIso: string | null, now: Date): boolean {
  if (!dueIso) return false;
  const dueMs = Date.parse(dueIso);
  if (!Number.isFinite(dueMs)) return false;
  const endOfToday = Date.parse(`${utcDayStr(now)}T23:59:59.999Z`);
  return dueMs <= endOfToday;
}

export function isOverdue(dueIso: string | null, now: Date): boolean {
  if (!dueIso) return false;
  const dueMs = Date.parse(dueIso);
  return Number.isFinite(dueMs) && dueMs < now.getTime();
}

export function computeTriageViewCounts<T extends SortableTriageCase>(
  cases: readonly T[],
  tasks: readonly CaseTaskRow[],
  actor: string,
  now: Date,
): Record<TriageViewId, number> {
  const todayStr = utcDayStr(now);
  const openTasksByCase = new Map<string, CaseTaskRow[]>();
  for (const t of tasks) {
    if (t.status === "done") continue;
    const list = openTasksByCase.get(t.case_id) ?? [];
    list.push(t);
    openTasksByCase.set(t.case_id, list);
  }

  const hasTaskDueTodayForActor = (caseId: string): boolean => {
    const list = openTasksByCase.get(caseId) ?? [];
    return list.some((t) => t.assignee === actor && isDueTodayOrEarlier(t.due_at, now));
  };
  const hasOverdueTask = (caseId: string): boolean => {
    const list = openTasksByCase.get(caseId) ?? [];
    return list.some((t) => isOverdue(t.due_at, now));
  };

  const active = cases.filter((c) => c.state !== "resolved");
  return {
    unassigned: active.filter((c) => c.state === "open" && !c.assignee).length,
    mine_due_today: active.filter(
      (c) =>
        (c.assignee === actor && isDueTodayOrEarlier(c.due_at, now)) ||
        hasTaskDueTodayForActor(c.case_id),
    ).length,
    overdue: active.filter((c) => isOverdue(c.due_at, now) || hasOverdueTask(c.case_id)).length,
    urgent: active.filter((c) => c.priority === "urgent").length,
    sick_today: active.filter((c) => {
      if (c.category !== "sick") return false;
      const firstDate = typeof c.intake_form.first_sick_date === "string" ? c.intake_form.first_sick_date : "";
      const rep = typeof c.intake_form.reported_at === "string" ? c.intake_form.reported_at.slice(0, 10) : "";
      return firstDate === todayStr || rep === todayStr || c.created_at.slice(0, 10) === todayStr;
    }).length,
    pickup: active.filter((c) => c.category === "transport").length,
    pay: active.filter((c) => c.category === "pay").length,
    waiting: active.filter((c) => c.state === "waiting" || c.waiting_on !== "none").length,
    window_closing_4h: active.filter((c) => c.window_status === "closing_soon").length,
    all_open: active.length,
    resolved: cases.filter((c) => c.state === "resolved").length,
  };
}

export interface TaskDeskGroups {
  overdue: string[];
  today: string[];
  tomorrow: string[];
  later: string[];
  waiting: string[];
}

export function computeTaskDeskGroups<T extends SortableTriageCase>(
  cases: readonly T[],
  tasks: readonly CaseTaskRow[],
  now: Date,
): TaskDeskGroups {
  const groups: TaskDeskGroups = { overdue: [], today: [], tomorrow: [], later: [], waiting: [] };
  const todayStr = utcDayStr(now);
  const tomorrowStr = utcDayStr(new Date(now.getTime() + 24 * 3600_000));

  const earliestTaskDueByCase = new Map<string, string>();
  for (const t of tasks) {
    if (t.status === "done") continue;
    const prev = earliestTaskDueByCase.get(t.case_id);
    if (!prev || Date.parse(t.due_at) < Date.parse(prev)) {
      earliestTaskDueByCase.set(t.case_id, t.due_at);
    }
  }

  for (const c of sortTriageCases(cases)) {
    if (c.state === "resolved") continue;
    if (c.state === "waiting" || c.waiting_on !== "none") {
      groups.waiting.push(c.case_id);
      continue;
    }
    const taskDue = earliestTaskDueByCase.get(c.case_id) ?? null;
    const effectiveDue =
      c.due_at && taskDue
        ? Date.parse(taskDue) < Date.parse(c.due_at)
          ? taskDue
          : c.due_at
        : (c.due_at ?? taskDue);

    if (!effectiveDue) {
      groups.later.push(c.case_id);
      continue;
    }
    if (isOverdue(effectiveDue, now)) {
      groups.overdue.push(c.case_id);
    } else if (effectiveDue.slice(0, 10) <= todayStr) {
      groups.today.push(c.case_id);
    } else if (effectiveDue.slice(0, 10) === tomorrowStr) {
      groups.tomorrow.push(c.case_id);
    } else {
      groups.later.push(c.case_id);
    }
  }
  return groups;
}
