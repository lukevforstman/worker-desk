# PROPOSED Design (Rev 2) · Migration 0002 (Case Lifecycle, Takeover/Handback, Multi-Effect Ack, Kill Switch & 24h Window)

- **Status:** `PROPOSED` (Rev 2 — incorporates independent architectural review) — **design only. Migration SQL implementation (`migrations/0002_*`) remains reserved for Luke's explicit approval.**
- **Author / Date:** Antigravity / 2026-12-10 (`Europe/Amsterdam`).
- **Base schema:** `migrations/0001_slice_1_persistence.up.sql` (verified on `main` `9d8f75477b0d98fdbc96dac432c49cbb013f12a3`).
- **Frozen contracts preserved:** `contracts/case.schema.json`, `contracts/reply.schema.json`, `contracts/conversation.schema.json`, `contracts/action.schema.json`, `contracts/states.md` v1.0 (zero frozen contract edits required).

---

## 1. Multi-Effect Replay & Receipt Contract Compatibility
- **Schema change on `persistence_effects`:** Replace `PRIMARY KEY (event_id)` with `PRIMARY KEY (event_id, kind)` (preserving `UNIQUE (kind, effect_id)`, `idempotency_key UNIQUE`, `FOREIGN KEY (event_id, action_id)`, and `CHECK ((kind = 'reply') = (idempotency_key IS NOT NULL))`).
  - One inbound event (e.g. `A2` pay dispute or `A6` safety route) can now atomically commit both `(event_id, 'case')` and `(event_id, 'reply')` (`acknowledgment` or `safety`) in one transaction.
- **Multi-effect replay returning ALL original IDs:**
  - `persistInbound` (and a new additive `persistInboundMulti` / extended `PersistReceipt`) queries `SELECT kind, effect_id FROM persistence_effects WHERE event_id = $1 ORDER BY kind` on replay and returns:
    - `effect`: the primary effect (`case` if a case exists, else `reply`) — **100% backward-compatible with `PersistReceipt` (`src/core/persistence/persist.ts`) and `DurableReceipt` / `isValidReceipt` (`src/adapter/meta/receipt.ts`) without touching ENG-01!**
    - `effects`: the full ordered list `Array<{ kind: 'case' | 'reply'; id: string }>` containing **all** committed/replayed original effect IDs for that `event_id` (1 element for single-effect events, 2 elements `[case, reply]` for multi-effect events).
  - Single-effect callers and existing Slice 1 / Issue #15 / Issue #17 tests continue passing unchanged; multi-effect callers assert exact original IDs for both `case` and `reply` on commit and replay.
  - All outbound reply updates in `src/integration/outbound-dispatch.ts` are already scoped to `WHERE event_id = $1 AND kind = 'reply'` with `numUpdatedRows === 1` validation.

---

## 2. Complete Schema Additions (`migrations/0002_stage1_lifecycle.up.sql` — PROPOSED)

### 2.1 `persistence_conversations` (additive, zero-downtime compatible)
```sql
ALTER TABLE persistence_conversations
  ADD COLUMN automation_state text NOT NULL DEFAULT 'auto'
    CHECK (automation_state IN ('auto', 'human')),
  ADD COLUMN automation_version integer NOT NULL DEFAULT 0
    CHECK (automation_version >= 0),
  ADD COLUMN first_contact_disclosed_at timestamptz NULL,
  ADD COLUMN last_inbound_at timestamptz NULL;
```
- Existing `0001` rows safely default to `automation_state = 'auto'`, `automation_version = 0`, `first_contact_disclosed_at = NULL`, `last_inbound_at = NULL`.

### 2.2 `persistence_cases` (complete 4-column FK preserving `0001` scope invariant)
```sql
CREATE TABLE persistence_cases (
  case_id text PRIMARY KEY,
  conversation_id text NOT NULL,
  environment text NOT NULL,
  inbox_id text NOT NULL,
  worker_ref text NOT NULL,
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
  CHECK ((state = 'resolved') = (envelope->'outcome' IS NOT NULL AND jsonb_typeof(envelope->'outcome') = 'object')),
  FOREIGN KEY (conversation_id, environment, inbox_id, worker_ref)
    REFERENCES persistence_conversations (conversation_id, environment, inbox_id, worker_ref)
);
```

### 2.3 Existing Case Data Backfill & Duplicate Resolution (before unique index)
Before creating `idx_cases_open_convergence`, `0002.up.sql` runs a deterministic backfill inside the same migration transaction:
1. **Backfill `persistence_cases` from `persistence_effects` (`WHERE kind = 'case'`):**
   - Joins `persistence_effects e` with `persistence_events ev` on `ev.event_id = e.event_id` to populate `(case_id, conversation_id, environment, inbox_id, worker_ref, sup_id, queue, visibility, severity, state, assignee, version, next_update_due, reopen_count, envelope, created_at, updated_at)`.
2. **Deterministic duplicate resolution for pre-existing open `(conversation_id, sup_id)` pairs:**
   - If `0001` already contains multiple unresolved (`state <> 'resolved'`) cases for the same `(conversation_id, sup_id)`:
     - Keep the **earliest** case (`ORDER BY created_at ASC, case_id ASC`) open and append the duplicate's `source_event_ids` into the kept case's `envelope->'source_event_ids'` (deduplicated).
     - Mark later duplicates `state = 'resolved'` with `outcome = { code: 'duplicate', confirmed_by: 'system:migration-0002', confirmed_at: now() }` and append `{ from: <prior>, to: 'resolved', actor: 'system:migration-0002', at: now(), reason: 'Merged duplicate open case during migration 0002' }` to `envelope->'history'` — **never deleting case history or audit evidence**.
3. **Create convergence & queue indexes:**
   ```sql
   CREATE UNIQUE INDEX idx_cases_open_convergence
     ON persistence_cases (conversation_id, sup_id)
     WHERE state <> 'resolved';

   CREATE INDEX idx_cases_queue_state
     ON persistence_cases (environment, queue, state, next_update_due);
   ```

### 2.4 `persistence_controls` & `persistence_audit_log`
```sql
CREATE TABLE persistence_controls (
  environment text PRIMARY KEY CHECK (environment IN ('local', 'staging')),
  automation_enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL
);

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
- **History & audit preservation:** `persistence_cases.envelope->'history'` is append-only (every transition appends `{ from, to, actor, at, reason? }`), `persistence_effects` remains immutable for original intake events, and `persistence_audit_log` is append-only (redacted: zero message text, phone numbers, BSUIDs, or tokens per `I8`).

---

## 3. Transactional Rollback with Preflight Checks (`migrations/0002_stage1_lifecycle.down.sql` — PROPOSED)
The entire down-migration executes inside a single transaction (`BEGIN; ... COMMIT;`) and runs **fail-closed preflight assertions BEFORE any destructive `DROP`/`ALTER`**:
```sql
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM persistence_effects GROUP BY event_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 0002: multi-effect events exist in persistence_effects';
  END IF;

  IF EXISTS (
    SELECT 1 FROM persistence_cases WHERE version > 0 OR state <> 'open'
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 0002: progressed case lifecycle state exists in persistence_cases';
  END IF;

  IF EXISTS (
    SELECT 1 FROM persistence_conversations WHERE automation_state <> 'auto' OR automation_version > 0
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 0002: non-default conversation automation state exists';
  END IF;

  IF EXISTS (SELECT 1 FROM persistence_audit_log) THEN
    RAISE EXCEPTION 'Cannot rollback 0002: audit records exist in persistence_audit_log';
  END IF;
END $$;
```
- Only if all preflight checks pass (e.g., clean/empty or disposable test DB with zero un-migratable lifecycle/multi-effect/audit data) does `0002.down.sql` proceed to drop `persistence_audit_log`, `persistence_controls`, `persistence_cases`, restore `PRIMARY KEY (event_id)` on `persistence_effects`, and drop the 4 additive columns on `persistence_conversations`.
- If any preflight check fails, PostgreSQL rolls back the entire transaction with **zero partial destruction**.

---

## 4. Concurrency & Race Serialization (Deadlock-Free Lock Ordering)
All multi-table transactions acquire row locks in a **strict global order** to prevent deadlocks:
1. **`persistence_controls`** (shared/update read of `automation_enabled` for `environment`)
2. **`persistence_conversations`** (`FOR UPDATE` on `conversation_id`)
3. **`persistence_cases`** (`FOR UPDATE` on `case_id` / `ORDER BY case_id`)
4. **`persistence_effects`** (`FOR UPDATE` on `(event_id, kind)` / `ORDER BY event_id`)

How each race resolves cleanly:
- **Competing claims (`A4a`):** Both lock `persistence_conversations` then `persistence_cases WHERE case_id = $1 AND version = $expected`; first commits `version + 1`, `state = 'claimed'`, `assignee = $actor`, `automation_state = 'human'`, and moves all `pending` FAQ replies in `persistence_effects` for that `conversation_id` to `suppressed`; second sees stale `version` and receives a conflict rejection (`409`) with zero side effects.
- **Claim vs. Outbound Dispatch (`A4`):** Both lock `persistence_conversations` (and dispatcher holds `FOR UPDATE OF e` + session advisory lock on the reply). If claim commits first, `pending -> suppressed` happens before dispatch sees it; if dispatch committed `pending -> sending` first, claim leaves the in-flight/accepted reply untouched (recorded honestly as `accepted`, never "recalled").
- **Handback vs. Reopen / New Case (`A4b–d`):** Handback locks `persistence_conversations WHERE conversation_id = $1 AND automation_version = $expected`, then checks `SELECT 1 FROM persistence_cases WHERE conversation_id = $1 AND state <> 'resolved' FOR SHARE`. A concurrent reopen or new case intake also locks `persistence_conversations` first, so handback and reopen strictly serialize — handback can never succeed while an unresolved case exists, and repeated handback fails on `automation_version`.
- **Kill Switch vs. Outbound Dispatch (`A7d`):** Kill-switch toggle locks `persistence_controls` (`FOR UPDATE`) and increments `version`; dispatcher checks `persistence_controls.automation_enabled` inside its claim transaction before transitioning `pending -> sending` (blocks automatic `faq`/`acknowledgment`/`safety` sends when `false`, while leaving `human` manual replies eligible and leaving `unknown`/`suppressed` untouched on re-enable).
- **24-Hour Reply Window (`A10`):** `last_inbound_at` advances ONLY when a new valid inbound event commits (never on replay or status webhooks). Dispatcher checks `now - last_inbound_at < interval '24 hours'` inside its claim transaction before `pending -> sending`.

---

## 5. Acceptance Tests Mapped
- `0002` migration `up -> down -> up` + preflight rollback-refusal test when multi-effect or progressed case/audit rows exist.
- `A1a` (first-contact disclosure once), `A2` + `A2a` (atomic case + ack, replay returning both IDs, concurrent convergence on 1 open case), `A4` + `A4a–d` (competing claims, pending FAQ suppression, handback vs. reopen race), `A7d` (kill switch across restart), `A10` (24h window boundary at `23:59:59` vs `24:00:00`).

---

## 6. Explicit Ownership of All Affected Code Paths
| Code Path | Owner | Responsibility |
| --- | --- | --- |
| `contracts/*`, `.github/workflows/ci.yml`, `STATE.md` | **ENG-00** | Frozen contract governance (no edits needed), CI test registration, `STATE.md` updates |
| `src/adapter/meta/*` | **ENG-01** (Claude Code) | Unchanged (`DurableReceipt` stays compatible via primary `effect`) |
| `migrations/0002_*`, `src/core/persistence/*`, `src/core/cases/*`, `src/core/routing/*` | **ENG-02** (Codex / authorized owner) | Schema migration, backfill, case lifecycle, takeover/handback, kill switch, 24h window |
| `src/integration/*` | **Integration owner** (Antigravity) | HTTP webhook server, outbound dispatcher send-boundary eligibility checks, multi-effect receipt mapping |
| `desk/*` | **ENG-03** | Staff UI consuming case/takeover/handback/kill-switch APIs (gated on K06 approval) |
| `acceptance/*`, independent verification | **ENG-04** | Independent execution of migration up/down/reapply and all acceptance tests |
| Design approval, `A1a` wording, merge & deploy | **Luke** | Final approval before `migrations/0002_*` implementation begins |
