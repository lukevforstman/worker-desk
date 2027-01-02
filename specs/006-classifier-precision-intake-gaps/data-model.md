# Data Model & Migration 0014 Specification: Spec 006

**Branch**: `spec/006-classifier-precision-intake-gaps` | **Date**: 2027-01-02 | **Base**: `baac1dbcebecae35b92db0bfdf11e5a994cf95ae`

---

## 1. Frozen Contracts & Immutable Migrations Guarantee

- **Frozen `contracts/*.schema.json` v1.0:** **ZERO modifications.** `contracts/reply.schema.json` (`additionalProperties: false`, `provider_message_id` pattern `^wamid\.`, integer-only `error_code`) and `contracts/action.schema.json` (`envelope->>'text'`) remain byte-for-byte unchanged.
- **Applied Migrations `0001`–`0013`:** **Immutable and untouched.**
- **Zero New Tables:** Spec 006 introduces **zero** new database tables. All persistence extends `llm_understanding_traces` (`0011`) and `case_intake_sessions` (`0010`/`0013`) via additive, reversible Migration `0014`, and reuses existing `persistence_effects`, `persistence_case_events`, `persistence_cases`, `persistence_decisions`, `desk_telegram_updates`, and `faq_cards`.

---

## 2. Migration `0014`: `migrations/0014_classifier_precision_and_ppe_intake.{up,down}.sql`

### 2.1 `0014` Up Migration (Additive & Idempotent)

| Target Table | Operation | Exact Definition & Existing-Row Safety |
| --- | --- | --- |
| `llm_understanding_traces` | `ADD COLUMN IF NOT EXISTS confidence` | `NUMERIC(4,3) NULL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1))` — existing rows receive `NULL` safely. |
| `llm_understanding_traces` | `ADD COLUMN IF NOT EXISTS correction_detected` | `BOOLEAN NOT NULL DEFAULT false` — existing rows default to `false` safely. |
| `llm_understanding_traces` | Replace `llm_understanding_traces_topic_check` | `topic IS NULL OR topic IN ('pay', 'housing', 'transport', 'sick', 'safety', 'onboarding', 'bsn', 'greeting', 'human_handoff', 'contract', 'schedule', 'ppe', 'other')` (`+ 'ppe'`). |
| `llm_understanding_traces` | Replace `llm_understanding_traces_reason_code_check` | Prior 13 reason codes **`+ 'low_confidence', 'topic_card_mismatch', 'correction_detected'`**. |
| `case_intake_sessions` | Replace `case_intake_sessions_topic_check` | `topic IN ('pay', 'housing', 'transport', 'schedule', 'ppe', 'contract', 'general')` (`+ 'ppe', 'contract'`). |

### 2.2 `0014` Down Migration (Reversible Without Constraint Failures)

1. Normalize rows added under `0014` before restoring prior CHECKs:
   - `UPDATE llm_understanding_traces SET topic = 'other' WHERE topic = 'ppe';`
   - `UPDATE llm_understanding_traces SET reason_code = 'no_matching_card' WHERE reason_code IN ('low_confidence', 'topic_card_mismatch', 'correction_detected');`
   - `UPDATE case_intake_sessions SET topic = 'general' WHERE topic IN ('ppe', 'contract');`
2. Restore `0011` `topic` & `reason_code` CHECK constraints and `0013` `case_intake_sessions_topic_check`.
3. `ALTER TABLE llm_understanding_traces DROP COLUMN IF EXISTS correction_detected, DROP COLUMN IF EXISTS confidence;`

### 2.3 Startup Wiring, Pre-0014 Column Guard & Health Applied-Probe (`FR-002(6)`)

- **`src/core/persistence/database.ts`:** Add `migrateClassifierPrecisionAndPpeIntake(db, direction)` loading `migrations/0014_classifier_precision_and_ppe_intake.{up,down}.sql`, update `LlmUnderstandingTracesTable` TypeScript row types (`confidence: string | number | null`, `correction_detected: boolean`), and widen `CaseIntakeSessionsTable["topic"]` (plus `IntakeTopic` in `src/core/intake/intake-cards.ts` and `src/core/intake/intake-store.ts`) to include `'ppe' | 'contract'`.
- **`src/core/ai/understanding-trace-store.ts` (`hasPrecisionTraceColumns` guard):** Add an `information_schema.columns` probe checking `llm_understanding_traces.confidence` and `llm_understanding_traces.correction_detected` (matching `hasPrecaseIntakeColumns()` in `src/core/intake/intake-store.ts:33-42`). When `false` (pre-`0014` partial test DBs or after `0014.down.sql` rollback), `insertLlmUnderstandingTraceInTx()` omits `confidence`/`correction_detected` from the `INSERT` column list and read queries default them to `confidence: null, correction_detected: false` — preventing PostgreSQL `42703` undefined-column errors.
- **`src/vps-start.ts` (`ensureAllBaseMigrations`):** Call `await migrateClassifierPrecisionAndPpeIntake(db, "up");` immediately after `migrateClarifyingIntakePrecase(db, "up")`.
- **`src/desk/admin-health.ts` (`MIGRATION_TABLE_CHECKS`):** Register `0014_classifier_precision_and_ppe_intake` checking `tables: ["public.llm_understanding_traces", "public.case_intake_sessions"]` AND `columns: [{ table: "llm_understanding_traces", column: "confidence" }, { table: "llm_understanding_traces", column: "correction_detected" }]` via existing `information_schema.columns` probe (`admin-health.ts:538-554`). Health reports `14/14` ONLY after `0014` is genuinely applied; never reports `13/13` or `14/14` applied when `0014` is missing.

---

## 3. Existing Tables Reused Without Schema Changes

| Table (Origin) | Spec 006 Usage | Key Columns & Guards |
| --- | --- | --- |
| `persistence_effects` (`0001`) | Bot `unknown` replies (`FR-007`) & 5-min recent-FAQ lookup (`FR-008`) | No `case_id` column! Joined via `LEFT JOIN persistence_case_events pce ON pce.event_id = pe.event_id LEFT JOIN persistence_cases pc ON pc.case_id = pce.case_id`. `envelope->>'state'`, `envelope->>'kind'`, `envelope->'faq'->>'card_id'`, `envelope->>'created_at'`. Projects `{ reply_id: pe.effect_id, body: persistence_decisions.envelope->>'text', case_id: pce.case_id, source: "bot_effect" }` into `unknown_replies` (compatible with `desk/desk.js:3099-3110`), and `reconcileUnknownReply()` validates UUID syntax before `::uuid` cast on `desk_staff_replies` (never throwing PG `22P02` `500`). |
| `persistence_decisions` (`0001`) | Reply preview text for bot `unknown` items (`FR-007`) | Joined on `(event_id, action_id)`; reads `envelope->>'text'` (matching `contracts/action.schema.json:87-90`). |
| `desk_telegram_updates` (`0006`) | `callback_solved` suppression (`FR-008`), stale button guard (`FR-019`), & Desk `Solved` thread/filter (`FR-021`) | **Always guarded with `to_regclass('public.desk_telegram_updates')`**. Uses `effect_kind = 'callback_solved'`, `conversation_id`, `update_id`, `received_at` (projected as `solved_at` in Desk API; timeline entry `{ id: "cb_solved:" + update_id, kind: "callback_solved", at: received_at, outcome: "solved" }`, `TIMELINE_CAUSAL_RANK.callback_solved = 4.5` in `src/desk/desk-store.ts:105-113`). `PUBLIC` revoked. |
| `case_intake_sessions` & `case_intake_answers` (`0010`, `0013`) | Coexisting `clarify_for_faq` (`case_id IS NULL`, max 1 Q) and operational `post_case_triage` (`case_id IS NOT NULL`, max 3 Qs) | Preserves `case_intake_sessions_mode_case_id_check` (`mode = 'clarify_for_faq' OR case_id IS NOT NULL`). Answers redacted via `redactIntakeAnswer()`. |
| `faq_cards` (`0005`, `0009`) | Intent/registry Topic-to-Card Lock (`FR-004`) | Reads existing `intent`, `card_id`, `locale`, `status`, `is_current` — zero schema change. |

---

## 4. `I7` RBAC Scoping Matrix (Verified Against `src/desk/desk-store.ts:180-202`)

| Surface | `joost` (`intake, operations, payroll, safety`) | `elvijs` (`intake, operations`) | `dorine` (`intake, operations, restricted_welfare`) | `deskadmin` (Read-Only Admin) |
| --- | --- | --- | --- | --- |
| **Bot `unknown` replies (`FR-007`)** — case-linked (`pce.case_id IS NOT NULL`) | Sees & reconciles `intake`, `operations`, `payroll`, `safety` (NOT `restricted_welfare`) | Sees & reconciles `intake`, `operations` only | Sees & reconciles `intake`, `operations`, `restricted_welfare` (NOT `payroll`, `safety`) | Read-only counts (`unknown_count`, `bot_only_unknown_count`), zero reconcile write (`403`/`405`) |
| **Bot-only `unknown` replies (`FR-007`)** — unlinked (`pce.case_id IS NULL`) | Allowed (`intake` in `allowedQueues`) | Allowed (`intake` in `allowedQueues`) | Allowed (`intake` in `allowedQueues`) | Read-only count only |
| **Redacted FAQ Gaps (`FR-015`)** | `intake`, `operations`, `payroll`, `safety`, unlinked (`intake`); **0** `sick`/`restricted_welfare` | `intake`, `operations`, unlinked (`intake`); **0** `pay`/`payroll`, `safety`, `sick`/`restricted_welfare` | `intake`, `operations`, unlinked (`intake`); **0** `pay`/`payroll`, `safety`, `sick`/`restricted_welfare` | Read-only admin has no `/faqs` write; `/admin` mirror stays read-only |
| **Desk `Solved` thread & filter (`FR-021`)** | Scoped to visible conversations (`allowedQueues`) | Scoped to visible conversations (`allowedQueues`) | Scoped to visible conversations (`allowedQueues`) | Read-only mirror parity in `/admin` conversations |

---

## 5. State Transition Invariants

- **Trace Write State Machine (`S06-DEC-04`, `FR-011`):**
  - `CLASSIFIER_MODE=off` → **0** rows written to `llm_understanding_traces` (deterministic correction still opens case + queues approved handoff reply).
  - `CLASSIFIER_MODE=shadow` → traces written with `applied=false`, **0** changes to worker reply; skipped-model correction writes `provider='rules'`, `model='deterministic_correction'`, `reason_code='correction_detected'`, `correction_detected=true`, `final_outcome='shadow:deterministic_correction'`, `latency_ms=0`.
  - `CLASSIFIER_MODE=on` → skipped-model correction writes `provider='rules'`, `model='deterministic_correction'`, `reason_code='correction_detected'`, `correction_detected=true`, `applied=true`, `final_outcome='deterministic_correction'`, `latency_ms=0`.
- **Bot `unknown` Reconciliation (`FR-007`, `I1`/`I2`):**
  - `unknown` → `accepted` (requires confirmed `provider_message_id` matching `^wamid\.`, appends `{ state: "accepted", source: "reconciliation", at }`, writes `persistence_audit_log`).
  - `unknown` → `failed` (`provider_message_id = null`, appends `{ state: "failed", source: "reconciliation", at }`, writes `persistence_audit_log`).
  - **Never** auto-resends `unknown` rows.
- **Intake Coexistence (`S06-DEC-02`, `S06-DEC-03`, `FR-012`):**
  - `clarify_for_faq`: `case_id = null`, `max_steps = 1`, completes via `complete_faq` (`0` cases) or `complete_case` (`1` scoped case).
  - Operational `post_case_triage` (`INTAKE-PPE-V1` & approved operational cards): case created **before** Q1 (`case_id` non-null), `max_steps <= 3`, interrupts (`human`/`skip`, 15m silent timeout, `I4` staff claim, kill switch OFF, safety/sick/PII/non-English) always win atomically while leaving the open case intact.
