# PROPOSED Design · Migration 0002 (Case Lifecycle, Takeover/Handback, Multi-Effect Ack, Kill Switch & 24h Window)

- **Status:** `PROPOSED` — design only. **Migration implementation (`migrations/0002_*`) is reserved for Luke's explicit approval.**
- **Author / Date:** Antigravity / 2026-12-10 (`Europe/Amsterdam`).
- **Base schema:** `migrations/0001_slice_1_persistence.up.sql` (verified on `main` `9d8f75477b0d98fdbc96dac432c49cbb013f12a3`).
- **Frozen contracts preserved:** `contracts/case.schema.json`, `contracts/reply.schema.json`, `contracts/conversation.schema.json`, `contracts/action.schema.json`, `contracts/states.md` v1.0 (zero frozen contract changes required).

---

## 1. Goals & Scope
Close the remaining Stage 1 PostgreSQL persistence gaps without breaking any Slice 1 (`A3c–g`), Slice 2, Issue #15, or Issue #17 tests:
1. **Case lifecycle & optimistic concurrency (`A2`, `A2a`, `A4a`, `A9`):** Open → Claimed → Waiting → Resolved → Reopen with `expected_version` guards, single queue/assignee (`I3`), confirmed human outcome on resolve, and open-case convergence per `(conversation_id, sup_id)`.
2. **Conversation takeover, handback, first-contact & 24h reply window (`A1a`, `A4`, `A4b–d`, `A10`):** Durable `automation_state` (`auto` | `human`), `automation_version` optimistic lock, transactional claim suppressing `pending` FAQ replies (`I4`), explicit authorized handback only when zero unresolved cases exist, `first_contact_disclosed_at`, and `last_inbound_at` (advancing only on valid inbound worker messages, never on replay or status webhooks).
3. **Atomic case + acknowledgment persistence (`A2`, `A6`):** Allow one inbound event to atomically commit both a `case` effect and a `reply` (`acknowledgment` or `safety`) effect in one transaction.
4. **Durable kill switch (`A7d`):** Environment-scoped `automation_enabled` flag surviving restarts, checked transactionally at the send boundary while allowing durable intake, safety case routing, and authorized manual staff replies.
5. **Redacted audit log (`A4b–d`, `A7d`, `A8f`):** Append-only actor/time/action/revision audit records containing zero message text, phone numbers, BSUIDs, or tokens (`I8`).

---

## 2. Schema Additions (`migrations/0002_stage1_lifecycle.up.sql` — PROPOSED)

### 2.1 `persistence_conversations` (additive columns, 100% backward-compatible)
```sql
ALTER TABLE persistence_conversations
  ADD COLUMN automation_state text NOT NULL DEFAULT 'auto'
    CHECK (automation_state IN ('auto', 'human')),
  ADD COLUMN automation_version integer NOT NULL DEFAULT 0
    CHECK (automation_version >= 0),
  ADD COLUMN first_contact_disclosed_at timestamptz NULL,
  ADD COLUMN last_inbound_at timestamptz NULL;
```
- **Existing data compatibility:** All existing `0001` rows safely default to `automation_state = 'auto'`, `automation_version = 0`, `first_contact_disclosed_at = NULL`, `last_inbound_at = NULL`.

### 2.2 Multi-effect `persistence_effects` (atomic case + acknowledgment)
- In `0001`, `persistence_effects` has `event_id uuid PRIMARY KEY`, which restricts an event to 1 effect.
- **Proposed change:** Replace `PRIMARY KEY (event_id)` with `PRIMARY KEY (event_id, kind)` (preserving `UNIQUE (kind, effect_id)`, `idempotency_key UNIQUE`, `FOREIGN KEY (event_id, action_id)`, and `CHECK ((kind = 'reply') = (idempotency_key IS NOT NULL))`).
- **Existing data compatibility:** Every existing `0001` row has unique `(event_id, kind)` so the constraint migration is lossless and requires zero row rewrites.
- **Atomic `A2` / `A6` effect:** One transaction can now insert `(event_id, 'case')` and `(event_id, 'reply')` (`kind: 'acknowledgment'` or `'safety'`), with replay returning both original IDs.

### 2.3 `persistence_cases` (indexed lifecycle projection with `A2a` convergence & `A4a` optimistic lock)
```sql
CREATE TABLE persistence_cases (
  case_id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES persistence_conversations (conversation_id),
  environment text NOT NULL,
  inbox_id text NOT NULL,
  sup_id text NOT NULL CHECK (sup_id ~ '^SUP-(0[1-9]|1[0-3])$'),
  queue text NOT NULL CHECK (queue IN ('intake', 'operations', 'payroll', 'safety', 'restricted_welfare')),
  visibility text NOT NULL CHECK (visibility IN ('queue', 'restricted')),
  severity text NOT NULL CHECK (severity IN ('routine', 'time_sensitive', 'urgent')),
  state text NOT NULL CHECK (state IN ('open', 'claimed', 'waiting', 'resolved')),
  assignee text NULL,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  next_update_due timestamptz NULL,
  reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  envelope jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK ((state IN ('claimed', 'waiting')) = (assignee IS NOT NULL)),
  FOREIGN KEY (conversation_id, environment, inbox_id)
    REFERENCES persistence_conversations (conversation_id, environment, inbox_id)
);

-- A2a: at most one unresolved case per (conversation_id, sup_id)
CREATE UNIQUE INDEX idx_cases_open_convergence
  ON persistence_cases (conversation_id, sup_id)
  WHERE state <> 'resolved';

CREATE INDEX idx_cases_queue_state
  ON persistence_cases (environment, queue, state, next_update_due);
```
*(Note: add `UNIQUE (conversation_id, environment, inbox_id)` or reference the existing 4-column unique key including `worker_ref` from `0001`.)*

### 2.4 `persistence_controls` (durable kill switch `A7d`)
```sql
CREATE TABLE persistence_controls (
  environment text PRIMARY KEY CHECK (environment IN ('local', 'staging')),
  automation_enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL
);
```

### 2.5 `persistence_audit_log` (redacted actor/time trail)
```sql
CREATE TABLE persistence_audit_log (
  audit_id uuid PRIMARY KEY,
  environment text NOT NULL CHECK (environment IN ('local', 'staging')),
  entity_kind text NOT NULL CHECK (entity_kind IN ('conversation', 'case', 'reply', 'control')),
  entity_id text NOT NULL,
  action text NOT NULL,
  actor text NOT NULL,
  revision integer NULL,
  at timestamptz NOT NULL
);
```

---

## 3. Rollback Plan (`migrations/0002_stage1_lifecycle.down.sql` — PROPOSED)
1. `DROP TABLE IF EXISTS persistence_audit_log;`
2. `DROP TABLE IF EXISTS persistence_controls;`
3. `DROP TABLE IF EXISTS persistence_cases;`
4. Verify no `event_id` has `COUNT(*) > 1` in `persistence_effects` (fail closed if multi-effect rows exist in a live DB, or delete test rows in disposable down/reapply test), then drop `PRIMARY KEY (event_id, kind)` and restore `PRIMARY KEY (event_id)`.
5. `ALTER TABLE persistence_conversations DROP COLUMN IF EXISTS last_inbound_at, DROP COLUMN IF EXISTS first_contact_disclosed_at, DROP COLUMN IF EXISTS automation_version, DROP COLUMN IF EXISTS automation_state;`
6. Test `migrate up -> down -> up` cleanly on disposable PostgreSQL (matching Slice 1's migration test standard).

---

## 4. Transactional Invariants & Reply Eligibility at Send Boundary
1. **Claim + Takeover (`A4`, `A4a`):** In one transaction: lock `persistence_cases` (`WHERE case_id = $1 AND version = $expected`), set `state = 'claimed'`, `assignee = $actor`, `version = version + 1`; update `persistence_conversations` to `automation_state = 'human'`, `automation_version = automation_version + 1`; atomically move all `pending` FAQ replies in `persistence_effects` for that `conversation_id` to `suppressed` (terminal); append audit row.
2. **Explicit Handback (`A4b–d`):** In one transaction: lock `persistence_conversations` (`WHERE conversation_id = $1 AND automation_version = $expected`), assert `COUNT(*) = 0` unresolved rows in `persistence_cases` (locks/checks against concurrent reopen), set `automation_state = 'auto'`, `automation_version = automation_version + 1`, append audit row.
3. **Send-boundary eligibility (`A4`, `A7d`, `A10`):** Before transitioning `pending -> sending` in `dispatchPendingReplies`:
   - Re-check `persistence_controls.automation_enabled` (`A7d` blocks automatic sends when `false`; manual `human` replies remain eligible).
   - Re-check `persistence_conversations.automation_state` (`human` blocks `faq` replies).
   - Re-check `now - last_inbound_at < interval '24 hours'` (`A10` blocks free-form sends at/after 24h expiry, including previously queued intents).

---

## 5. Acceptance Tests Mapped
- **A1a:** First-contact disclosure sets `first_contact_disclosed_at` once and emits 1 approved disclosure-bearing reply.
- **A2 & A2a:** Concurrent duplicate inputs for same `(conversation_id, sup_id)` converge on 1 open case via `idx_cases_open_convergence`, plus atomic acknowledgment reply.
- **A4 & A4a:** Competing claims on same `expected_version` yield exactly 1 winner; committed claim suppresses `pending` FAQ replies while leaving already-`accepted` replies honest.
- **A4b–d:** Resolve leaves `human`; unauthorized/unresolved/concurrent-reopen handback fails; authorized handback succeeds once and leaves suppressed/replayed work inert.
- **A7d:** Kill switch `false` survives restart, blocks automatic dispatch while allowing intake + safety case routing + manual staff replies; re-enable leaves `unknown` and `suppressed` unsent.
- **A10:** Fixed clock proves dispatch allowed at `23h59m59s` and blocked at `24h00m00s`; replay and status webhooks never advance `last_inbound_at`; new valid inbound event does.

---

## 6. Ownership Boundaries
- **Luke:** Approves this design, approves `A1a` first-contact disclosure wording, and authorizes `migrations/0002_*`.
- **ENG-00:** Reviews any shared schema/CI registration updates and updates `STATE.md`.
- **ENG-02:** Owns `migrations/0002_*`, `src/core/persistence/`, `src/core/cases/`, and core PostgreSQL tests.
- **ENG-03:** Consumes the case/takeover/handback API from `desk/` (after K06 approval).
- **ENG-04:** Independently verifies migration up/down/reapply and all acceptance tests on disposable PostgreSQL.
