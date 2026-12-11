// ENG-03 Staff Desk PostgreSQL Store (Stage 1, no AI, real PostgreSQL — zero mocks).
// Reuses existing Stage 1 core modules without duplication:
//   - Kill Switch & 24h window: src/core/cases/controls.ts (D5, D6)
//   - Claim & Takeover: src/core/cases/takeover.ts (D3)
//   - Case Lifecycle (wait/resume/release/resolve/reopen): src/core/cases/lifecycle.ts (D8, D9)
//   - Explicit Handback: src/core/cases/handback.ts (D3)
//   - Durable Outbox: src/integration/outbound-dispatch.ts (D4)
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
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
import type { CaseQueue, Environment, PersistenceDatabase } from "../core/persistence/database.ts";
import { dispatchPendingReplies, type OutboundSender } from "../integration/outbound-dispatch.ts";

export const FROZEN_OUTCOME_CODES: readonly OutcomeCode[] = [
  "answered",
  "action_completed",
  "referred",
  "worker_withdrew",
  "duplicate",
];

export interface StaffAccount {
  username: string;
  actor: string;
  displayName: string;
  roleEn: string;
  roleNl: string;
  allowedQueues: readonly CaseQueue[];
  canManageKillSwitch: boolean;
}

// Synthetic Stage 1 staff directory (D7: simple login username === password for Stage 1 only;
// NOT final invite-only + MFA + recovery A8e-f).
export const STAFF_DIRECTORY: Readonly<Record<string, StaffAccount>> = {
  joost: {
    username: "joost",
    actor: "staff-joost",
    displayName: "Joost",
    roleEn: "Operations & Payroll Lead",
    roleNl: "Teamleider Uitvoering & Salaris",
    allowedQueues: ["intake", "operations", "payroll", "safety"],
    canManageKillSwitch: true,
  },
  elvijs: {
    username: "elvijs",
    actor: "staff-elvijs",
    displayName: "Elvijs",
    roleEn: "Intake & Operations Coordinator",
    roleNl: "Coördinator Intake & Uitvoering",
    allowedQueues: ["intake", "operations"],
    canManageKillSwitch: false,
  },
  dorine: {
    username: "dorine",
    actor: "staff-dorine",
    displayName: "Dorine",
    roleEn: "Welfare & Intake Specialist",
    roleNl: "Welzijn & Intake Specialist",
    allowedQueues: ["intake", "operations", "restricted_welfare"],
    canManageKillSwitch: false,
  },
};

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
  created_at: string;
  updated_at: string;
}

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
  `.execute(db);
}

export async function storeProtectedTranscript(
  db: Kysely<PersistenceDatabase>,
  input: { text_ref: string; conversation_id: string; environment: Environment; body: string; created_at?: string },
): Promise<void> {
  await sql`
    INSERT INTO desk_transcripts (text_ref, conversation_id, environment, body, created_at)
    VALUES (${input.text_ref}, ${input.conversation_id}, ${input.environment}, ${input.body}, ${input.created_at ?? new Date().toISOString()}::timestamptz)
    ON CONFLICT (text_ref) DO NOTHING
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
    /** Optional real provider OutboundSender. Without a provider confirmation, reply stays 'pending' in shared outbox. */
    outboundSender?: OutboundSender;
  },
): Promise<DeskStaffReplyRow> {
  const body = input.body.trim();
  if (!body || body.length > 1000) {
    throw new CaseLifecycleError("invalid_input");
  }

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

    // D6 (A10): Enforce 24-hour reply window server-side!
    const checkNow = input.now ?? new Date(input.at);
    if (!isWithin24hReplyWindow(conv.last_inbound_at, checkNow)) {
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
        (reply_id, outbox_event_id, case_id, conversation_id, environment, actor, body, state, retry_of, provider_message_id, created_at, updated_at)
      VALUES
        (${replyId}::uuid, ${outboxEventId}::uuid, ${kase.case_id}, ${kase.conversation_id}, ${kase.environment}, ${input.scope.actor},
         ${body}, 'pending', ${input.retry_of ?? null}::uuid, NULL, ${input.at}::timestamptz, ${input.at}::timestamptz)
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
      created_at: input.at,
      updated_at: input.at,
    };
  });

  // If a real OutboundSender is wired, dispatch through the shared outbox dispatcher
  // so only provider-confirmed replies transition to 'accepted' with provider_message_id.
  if (input.outboundSender) {
    const dispatchNow = input.now ?? new Date(input.at);
    await dispatchPendingReplies(db, input.outboundSender, { now: () => dispatchNow, maxBatch: 10 });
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
  return db.transaction().execute(async (trx) => {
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
      WHERE r.reply_id = ${input.reply_id}::uuid
      FOR UPDATE OF r
    `.execute(trx);
    const row = res.rows[0];
    if (!row) throw new CaseLifecycleError("not_found");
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

    // Reconciling to 'accepted' requires an actual provider_message_id confirmation; never fabricate one locally.
    const confirmedPmid =
      input.resolution === "accepted"
        ? typeof input.provider_message_id === "string" && input.provider_message_id.trim()
          ? input.provider_message_id.trim()
          : null
        : null;
    if (input.resolution === "accepted" && !confirmedPmid) {
      throw new CaseLifecycleError("invalid_input");
    }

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
  });
}

export async function loadScopedDeskState(
  db: Kysely<PersistenceDatabase>,
  staff: StaffAccount,
  environment: Environment,
  inboxId: string,
  now: Date = new Date(),
): Promise<{
  automation_control: AutomationControlState;
  counts: { open: number; claimed: number; waiting: number; resolved: number; overdue: number; unknown_outbox: number };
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
    next_update_due: string | null;
    reopen_count: number;
    outcome: CaseEnvelopeRecord["outcome"];
    history: CaseEnvelopeRecord["history"];
    automation_state: "auto" | "human";
    automation_version: number;
    last_inbound_at: string | null;
    within_24h_window: boolean;
    pending_auto_reply: boolean;
    attachment_present: boolean;
    preview: string;
  }>;
  unknown_replies: DeskStaffReplyRow[];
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

  const convs = convIds.length
    ? await db
        .selectFrom("persistence_conversations")
        .selectAll()
        .where("conversation_id", "in", convIds)
        .execute()
    : [];
  const convMap = new Map(convs.map((c) => [c.conversation_id, c]));

  const events = convIds.length
    ? await db
        .selectFrom("persistence_events")
        .selectAll()
        .where("conversation_id", "in", convIds)
        .execute()
    : [];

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
          AND e.envelope->>'kind' = 'faq'
          AND e.envelope->>'state' = 'pending'
          AND ev.conversation_id = ANY(${convIds}::text[])
      `.execute(db)
    : { rows: [] };
  const pendingAutoSet = new Set(pendingEffects.rows.map((r) => r.conversation_id));

  const visibleCaseIds = visibleCases.map((c) => c.case_id);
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

  const mapped = visibleCases.map((c) => {
    const conv = convMap.get(c.conversation_id);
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
    const dueIso = c.next_update_due instanceof Date ? c.next_update_due.toISOString() : c.next_update_due;
    const lastInboundIso =
      conv?.last_inbound_at instanceof Date
        ? conv.last_inbound_at.toISOString()
        : (conv?.last_inbound_at ?? null);

    return {
      case_id: c.case_id,
      conversation_id: c.conversation_id,
      worker_ref: c.worker_ref,
      sup_id: c.sup_id,
      queue: c.queue,
      visibility: c.visibility,
      severity: c.severity,
      state: c.state,
      assignee: c.assignee,
      version: c.version,
      next_update_due: dueIso,
      reopen_count: c.reopen_count,
      outcome: env.outcome ?? null,
      history: Array.isArray(env.history) ? env.history : [],
      automation_state: conv?.automation_state ?? "auto",
      automation_version: conv?.automation_version ?? 0,
      last_inbound_at: lastInboundIso,
      within_24h_window: isWithin24hReplyWindow(lastInboundIso, now),
      pending_auto_reply: pendingAutoSet.has(c.conversation_id),
      attachment_present: attachmentPresent,
      preview,
    };
  });

  // Sort: urgent first, then earliest next_update_due
  mapped.sort((a, b) => {
    if (a.state !== "resolved" && b.state === "resolved") return -1;
    if (a.state === "resolved" && b.state !== "resolved") return 1;
    const sevRank = (s: string) => (s === "urgent" ? 0 : s === "time_sensitive" ? 1 : 2);
    const sd = sevRank(a.severity) - sevRank(b.severity);
    if (sd !== 0) return sd;
    const da = a.next_update_due ? Date.parse(a.next_update_due) : Number.MAX_SAFE_INTEGER;
    const dbTime = b.next_update_due ? Date.parse(b.next_update_due) : Number.MAX_SAFE_INTEGER;
    return da - dbTime;
  });

  const overdue = mapped.filter(
    (c) => c.state !== "resolved" && c.next_update_due && Date.parse(c.next_update_due) < now.getTime(),
  ).length;

  return {
    automation_control: automationControl,
    counts: {
      open: mapped.filter((c) => c.state === "open").length,
      claimed: mapped.filter((c) => c.state === "claimed").length,
      waiting: mapped.filter((c) => c.state === "waiting").length,
      resolved: mapped.filter((c) => c.state === "resolved").length,
      overdue,
      unknown_outbox: unknownRes.rows.length,
    },
    cases: mapped,
    unknown_replies: unknownRes.rows,
  };
}

export async function loadScopedCaseDetail(
  db: Kysely<PersistenceDatabase>,
  caseId: string,
  staff: StaffAccount,
  environment: Environment,
  inboxId: string,
  now: Date = new Date(),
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
    .select(["case_id", "queue", "visibility"])
    .where("conversation_id", "=", kase.conversation_id)
    .where("environment", "=", environment)
    .where("inbox_id", "=", inboxId)
    .execute();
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
  }>`
    SELECT e.event_id, e.effect_id, e.envelope, (d.envelope->>'text') AS decision_text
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

  const notes = await sql<DeskNoteRow>`
    SELECT note_id, case_id, conversation_id, environment, actor, body, created_at
    FROM desk_internal_notes
    WHERE case_id = ${kase.case_id}
    ORDER BY created_at ASC
  `.execute(db);

  const audits = await db
    .selectFrom("persistence_audit_log")
    .selectAll()
    .where("environment", "=", environment)
    .where((eb) => eb("entity_id", "=", kase.case_id).or("entity_id", "=", kase.conversation_id))
    .orderBy("at", "asc")
    .execute();

  const env = kase.envelope as unknown as CaseEnvelopeRecord;
  const lastInboundIso =
    conv.last_inbound_at instanceof Date ? conv.last_inbound_at.toISOString() : conv.last_inbound_at;

  const timeline = [
    ...events.map((ev) => {
      const eEnv = ev.envelope as Record<string, unknown>;
      const ref = typeof eEnv.text_ref === "string" ? eEnv.text_ref : null;
      return {
        id: `ev-${ev.event_id}`,
        kind: "worker" as const,
        at: typeof eEnv.received_at === "string" ? eEnv.received_at : new Date().toISOString(),
        actor: `Worker ${kase.worker_ref.slice(0, 6)}`,
        body: (ref && trMap.get(ref)) || "[Protected transcript unavailable]",
        text_ref: ref,
        attachment_present: eEnv.attachment_present === true,
      };
    }),
    ...sysReplies.rows.map((r) => ({
      id: `sys-${r.effect_id}`,
      kind: (r.envelope.kind === "faq" ? "faq" : "acknowledgment") as "faq" | "acknowledgment",
      at: typeof r.envelope.created_at === "string" ? r.envelope.created_at : new Date().toISOString(),
      actor: "system",
      body: r.decision_text ?? "",
      state: String(r.envelope.state ?? "pending"),
      faq_card_id:
        r.envelope.faq && typeof r.envelope.faq === "object"
          ? String((r.envelope.faq as Record<string, unknown>).card_id ?? "")
          : null,
      provider_message_id:
        typeof r.envelope.provider_message_id === "string" ? r.envelope.provider_message_id : null,
    })),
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
    })),
    ...notes.rows.map((n) => ({
      id: `note-${n.note_id}`,
      kind: "internal_note" as const,
      at: new Date(n.created_at).toISOString(),
      actor: n.actor,
      body: n.body,
    })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  return {
    case: {
      case_id: kase.case_id,
      conversation_id: kase.conversation_id,
      worker_ref: kase.worker_ref,
      sup_id: kase.sup_id,
      queue: kase.queue,
      visibility: kase.visibility,
      severity: kase.severity,
      state: kase.state,
      assignee: kase.assignee,
      version: kase.version,
      next_update_due: kase.next_update_due instanceof Date ? kase.next_update_due.toISOString() : kase.next_update_due,
      reopen_count: kase.reopen_count,
      outcome: env.outcome ?? null,
      history: env.history,
    },
    conversation: {
      conversation_id: conv.conversation_id,
      automation_state: conv.automation_state,
      automation_version: conv.automation_version,
      first_contact_disclosed_at: conv.first_contact_disclosed_at,
      last_inbound_at: lastInboundIso,
      within_24h_window: isWithin24hReplyWindow(lastInboundIso, now),
    },
    timeline,
    audits,
  };
}

export {
  claimCaseWithTakeover,
  getAutomationControl,
  handbackConversationToAuto,
  setAutomationEnabled,
  transitionCase,
};
