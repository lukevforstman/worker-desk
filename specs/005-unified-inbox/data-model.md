# Data Model: Spec 005 Unified Inbox & Read-Only Admin UX Overhaul

**Feature**: `specs/005-unified-inbox/`
**Base Revision**: `5b7521fe168f8a73acad13cc9ea615e622c0daa2` (`main`, applied migrations `0001`–`0014`)
**Date**: 2027-01-02
**Scope**: Strictly additive, reversible Migration `0015` (introduced in Slice 5B; Slice 5A requires zero DB changes). Applied migrations `0001`–`0014` and frozen `contracts/*.schema.json` v1.0 are untouched.

---

## 1. Existing Tables Reused Read/Write Without Schema Changes (`VERIFIED` on `5b7521f`)

| Table | Role in Spec 005 | Key Fields Used |
| --- | --- | --- |
| `persistence_conversations` | Unified queue conversation root | `conversation_id` (`TEXT PK`), `environment`, `inbox_id`, `worker_ref`, `automation_state`, `automation_version`, `last_inbound_at` |
| `persistence_cases` | Scoped human cases (`I7` RBAC) | `case_id` (`TEXT PK`), `conversation_id`, `queue`, `visibility`, `severity`, `state`, `assignee`, `version`, `sup_id`, `next_update_due`, `reopen_count` |
| `case_triage_meta` | SLA / waiting / triage metadata | `priority`, `category`, `due_at`, `waiting_on`, `waiting_since`, `next_action_type`, `tags`, `summary`, `language` |
| `case_tasks` | Follow-up task cards in right `Case` tab | `task_id`, `case_id`, `title`, `due_at`, `state`, `owner` |
| `case_events` | Case audit trail in right `History` tab | `event_id`, `case_id`, `action`, `actor`, `at`, `reason` |
| `desk_staff_replies` + `persistence_effects` | Timeline replies & `unknown` reconciliation (staff + bot-only) | `reply_id`, `state`, `provider_message_id`, `client_idempotency_key`, `kind` |
| `llm_understanding_traces` (`0011` + `0014`) | Plain-English AI suggestion, `AI` inspector tab, FAQ gaps | `trace_id` (`UUID PK`), `event_id`, `conversation_id`, `case_id`, `mode`, `stage`, `msg_type`, `topic`, `card_id`, `needs_intake`, `intake_question_id`, `language`, `risk_flags`, `reason_code`, `confidence` (`NUMERIC(4,3) NULL`), `correction_detected` (`BOOLEAN`), `applied`, `final_outcome`, `error_code`, `latency_ms`, `created_at` |
| `faq_cards` (`0005`–`0009`, `0012`) | Exact approved English wording preview for AI Suggestion card | `card_id`, `locale`, `environment`, `status`, `body`, `title`, `synthetic` |
| `desk_staff_duty` | Operator on-duty status in topbar | `environment`, `actor`, `on_duty`, `updated_at` |

---

## 2. New Additive Entities (Migration `0015` — Slice 5B Only)

### Entity A: `desk_staff_read_cursors` (Durable Per-Operator Unread State)

Stores ONLY opaque identifiers and timestamps — **zero** worker text, **zero** phone numbers, **zero** PII (`I8`).

| Column | PostgreSQL Type | Constraints | Purpose |
| --- | --- | --- | --- |
| `environment` | `TEXT` | `NOT NULL CHECK (environment IN ('local', 'staging', 'production'))` | Environment scope |
| `actor` | `TEXT` | `NOT NULL CHECK (length(trim(actor)) > 0)` | Operator actor ID (e.g., `staff-joost`, `staff-elvijs`, `staff-dorine`) |
| `conversation_id` | `TEXT` | `NOT NULL REFERENCES persistence_conversations(conversation_id) ON DELETE CASCADE` | Conversation viewed |
| `last_read_at` | `TIMESTAMPTZ` | `NOT NULL` | Monotonic timestamp of latest viewed message/open action |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Row update audit timestamp |

- **Primary Key**: `(environment, actor, conversation_id)`
- **Monotonic Upsert Rule**: `ON CONFLICT (environment, actor, conversation_id) DO UPDATE SET last_read_at = GREATEST(desk_staff_read_cursors.last_read_at, EXCLUDED.last_read_at), updated_at = EXCLUDED.updated_at` so out-of-order requests can never regress a read cursor backwards.
- **Unread Computation**: `unread_for_actor = (last_inbound_at !== null) && (last_read_at === null || last_inbound_at > last_read_at)`.
- **RBAC Guard**: `POST /api/conversations/:id/read` MUST first verify `canStaffAccessConversation(staff.allowedQueues, caseQueues)` (`desk-store.ts:2218`); unauthorized `SUP-08` or `SUP-02` requests return `403`/`404` and write **zero** rows.

### Entity B: `desk_ai_suggestion_reviews` (Redacted AI Suggestion Operator Audit)

Stores ONLY closed-enum decisions and opaque IDs — **zero** free-text note column, **zero** raw worker text, **zero** PII (`I8`).

| Column | PostgreSQL Type | Constraints | Purpose |
| --- | --- | --- | --- |
| `review_id` | `UUID` | `PRIMARY KEY` | Unique review record ID |
| `environment` | `TEXT` | `NOT NULL CHECK (environment IN ('local', 'staging', 'production'))` | Environment scope |
| `conversation_id` | `TEXT` | `NOT NULL REFERENCES persistence_conversations(conversation_id) ON DELETE CASCADE` | Conversation reviewed |
| `case_id` | `TEXT` | `NULL REFERENCES persistence_cases(case_id) ON DELETE SET NULL` | Linked case if present (nullable for bot-only/escalated) |
| `trace_id` | `UUID` | `NOT NULL REFERENCES llm_understanding_traces(trace_id) ON DELETE CASCADE` | Exact trace being reviewed |
| `card_id` | `TEXT` | `NULL` | Approved FAQ card ID referenced by the trace (regex-validated `^[A-Za-z0-9._:/-]{1,80}$`) |
| `actor` | `TEXT` | `NOT NULL CHECK (length(trim(actor)) > 0)` | Signed-in staff actor (`staff-joost`, etc.) |
| `action` | `TEXT` | `NOT NULL CHECK (action IN ('approved', 'edited_and_sent', 'rejected', 'escalated_human'))` | Closed-enum operator decision |
| `reason_code` | `TEXT` | `NULL CHECK (reason_code IS NULL OR reason_code IN ('wrong_card', 'needs_personal_check', 'outdated_faq', 'risk_or_policy_block', 'other'))` | Optional closed-enum rejection/escalation reason (never free text) |
| `reply_id` | `TEXT` | `NULL` | Linked `desk_staff_replies.reply_id` when `action IN ('approved', 'edited_and_sent')` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` | Decision timestamp |

- **Indexes**:
  - `idx_desk_ai_suggestion_reviews_conv_time ON desk_ai_suggestion_reviews (environment, conversation_id, created_at DESC)`
  - `idx_desk_ai_suggestion_reviews_trace ON desk_ai_suggestion_reviews (trace_id, created_at DESC)`
- **RBAC Guard**:
  - Write (`POST /api/conversations/:id/ai-suggestion-action`) requires `role === "staff"` + `canStaffAccessConversation` (`I7`) + `trace.conversation_id === conversationId` (prevents cross-conversation trace spoofing).
  - Read: embedded ONLY inside scoped `GET /api/conversations/:id`, `GET /api/cases/:id`, and read-only `GET /api/admin/conversations/:id` (strictly filtered by `I7` for staff; never leaked across unauthorized `SUP-08` or `SUP-02` conversations).

---

## 3. Exact Reversible Migration `0015` DDL Outline

### `migrations/0015_unified_inbox_cursors_and_reviews.up.sql`
```sql
CREATE TABLE IF NOT EXISTS desk_staff_read_cursors (
    environment TEXT NOT NULL CHECK (environment IN ('local', 'staging', 'production')),
    actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
    conversation_id TEXT NOT NULL REFERENCES persistence_conversations(conversation_id) ON DELETE CASCADE,
    last_read_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (environment, actor, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_desk_staff_read_cursors_actor
    ON desk_staff_read_cursors (environment, actor, last_read_at DESC);

CREATE TABLE IF NOT EXISTS desk_ai_suggestion_reviews (
    review_id UUID PRIMARY KEY,
    environment TEXT NOT NULL CHECK (environment IN ('local', 'staging', 'production')),
    conversation_id TEXT NOT NULL REFERENCES persistence_conversations(conversation_id) ON DELETE CASCADE,
    case_id TEXT NULL REFERENCES persistence_cases(case_id) ON DELETE SET NULL,
    trace_id UUID NOT NULL REFERENCES llm_understanding_traces(trace_id) ON DELETE CASCADE,
    card_id TEXT NULL,
    actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
    action TEXT NOT NULL CHECK (action IN ('approved', 'edited_and_sent', 'rejected', 'escalated_human')),
    reason_code TEXT NULL CHECK (
        reason_code IS NULL OR reason_code IN (
            'wrong_card', 'needs_personal_check', 'outdated_faq', 'risk_or_policy_block', 'other'
        )
    ),
    reply_id TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_desk_ai_suggestion_reviews_conv_time
    ON desk_ai_suggestion_reviews (environment, conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_desk_ai_suggestion_reviews_trace
    ON desk_ai_suggestion_reviews (trace_id, created_at DESC);
```

### `migrations/0015_unified_inbox_cursors_and_reviews.down.sql`
```sql
DROP TABLE IF EXISTS desk_ai_suggestion_reviews;
DROP TABLE IF EXISTS desk_staff_read_cursors;
```

---

## 4. Migration Probe, Startup Wiring & Pre-0015 Safety

1. **`src/desk/admin-health.ts` (`MIGRATION_TABLE_CHECKS`, line 205+)**:
   - Add entry `{ id: "0015_unified_inbox_cursors_and_reviews", tables: ["public.desk_staff_read_cursors", "public.desk_ai_suggestion_reviews"] }`.
   - Ensures `/api/admin/health` accurately reports `15/15` applied once deployed and never misreports `14/14` when `0015` is pending on disk.
2. **`src/vps-start.ts` (`ensureAllBaseMigrations`, line 562+)**:
   - Include `0015_unified_inbox_cursors_and_reviews.up.sql` in the ordered startup migration sequence after `0014`.
3. **`src/core/persistence/database.ts` (`PersistenceDatabase`)**:
   - Add typed interfaces `DeskStaffReadCursorsTable` and `DeskAiSuggestionReviewsTable` (zero `any`).
4. **Graceful Pre-0015 / Down-Migration Guard**:
   - Implement `hasUnifiedInboxTables(db)` probing `to_regclass('public.desk_staff_read_cursors') IS NOT NULL AND to_regclass('public.desk_ai_suggestion_reviews') IS NOT NULL`.
   - Read endpoints (`GET /api/conversations*`, `GET /api/cases/:id`, `GET /api/admin/conversations/:id`) return `last_read_at: null`, `unread_for_actor: false`, `ai_suggestion_reviews: []` when pre-0015 (never crashing existing `0001`–`0014` tests with `42P01`).
   - Write endpoints (`POST /api/conversations/:id/read`, `POST /api/conversations/:id/ai-suggestion-action`) return `503 { error: "migration_pending" }` cleanly if called before `0015` is applied.

---

## 5. Conceptual Client-Side View Models (Zero DB Storage)

- **`UnifiedQueueItem`** (merged deterministically in `desk/inbox-logic.cjs` from `GET /api/cases` + `GET /api/conversations`):
  - Identity: `conversation_id`, `case_id | null`, `worker_ref`, `worker_display_name`, `channel` (`"telegram" | "whatsapp"`)
  - Truth flags: `automation_state`, `case_state | null`, `queue | null`, `severity | null`, `sup_id | null`, `assignee | null`, `open_case_count`, `visible_open_case_count`, `hidden_open_case_count`, `has_solved_feedback`, `solved_at`, `has_failed_reply`, `has_unknown_reply`
  - Priority/SLA: `due_at | null`, `waiting_on | null`, `waiting_since | null`, `last_activity_at`, `last_read_at | null`, `unread_for_actor`
  - AI hint: `latest_faq_card_id | null`, `latest_decision_source | null`
- **`NextBestAction`** (`computeNextBestAction`): `{ action_id, tone, label_en, label_nl, cta_id | null, cta_label_en | null, cta_label_nl | null, blocked_reason_en | null, blocked_reason_nl | null }`
- **`CertaintyTier`** (`computeCertaintyTier`): `{ tier_id, tone, label_en, label_nl, confidence_display: string | null }` (never fabricates numeric scores when `trace.confidence === null`).
