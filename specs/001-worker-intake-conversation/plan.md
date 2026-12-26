# Spec Kit — Plan: Worker Intake Conversation (`001-worker-intake-conversation`)

- **Base:** `main` `d59e13cce7bd69579a802218ada49efbe4e295f4` (`CLASSIFIER_MODE=off`)
- **Status:** **APPROVED & LOCKED** (`ID-1`..`ID-8`, Luke 2026-12-26). Implementing `T-0`..`T-4` behind `INTAKE_CONVERSATION_ENABLED=false`.

## 1. Maximum Reuse of Existing Core (`d59e13c`)

| Existing Module | How Intake Reuses It (Zero Duplication) |
| --- | --- |
| `src/core/policy/policy-engine.ts` | Pre-routing safety/handoff/attachment/PII/sick/non-EN checks run **first** on EVERY inbound turn, including mid-intake replies. `sanitizeTranscriptForStorage()` redacts every intake answer before storage. |
| `src/core/routing/route.ts` | Unchanged on Turn 1 for FAQ exact match (`answer_faq`), safety (`SUP-12`), sick (`SUP-08`), handoff (`SUP-10`), pay (`SUP-02`), housing (`SUP-05`), transport (`SUP-04`), unknown (`SUP-11`). |
| `src/core/cases/lifecycle.ts` & `src/core/cases/takeover.ts` | Reuses `persistStage1CaseIntake` (case creation + convergence + atomic outbox reply; extended to accept `kind: "follow_up"` on converged open cases). `claimCaseWithTakeover` suppresses pending `faq` AND `follow_up` and marks active intake sessions `stopped_by_takeover` in the SAME `FOR UPDATE` transaction. |
| `src/integration/stage1-pipeline.ts` | Checks active intake session right after pre-routing bypasses & before routing (guarded by `INTAKE_CONVERSATION_ENABLED=false` default). Keeps `CLASSIFIER_MODE=off` untouched. |
| `src/integration/outbound-dispatch.ts` | Holds `follow_up` when kill switch is OFF, enforces 24h WhatsApp window & Telegram no-window, prioritizes `safety` #1, and enforces `automation_state = 'human'` blocking for `kind IN ('faq', 'follow_up')`. |
| `src/integration/dispatch-timer.ts` | Reuses the existing 30s tick to sweep expired `case_intake_sessions` (`status = 'active' AND expires_at <= now()` -> `status = 'timed_out'`), with zero extra timers or intervals. |
| `desk/faq-gdpr-rules.cjs` | Validates every approved intake question card at test time (zero BSN/IBAN/DOB/address/diagnosis/document collection wording). |
| `src/desk/desk-store.ts` & `desk/desk.js` | `loadScopedCaseDetail` loads optional read-only `intake_summary` strictly after RBAC check (`I7`), and `loadScopedDeskState` exposes non-PII `intake_status` / `intake_progress` pills. Renders one compact `"Intake summary"` / `"Intake-overzicht"` card inside the existing Case Details right pane. |
| `src/desk/admin-health.ts` & `desk/admin/admin.js` | Adds read-only `intake` counts (`enabled`, `table_present`, `active_sessions`, `completed_total`, `timed_out_total`, `stopped_by_takeover_total`, `stopped_by_worker_total`, `preempted_total` — zero worker text/PII). |

## 2. Protected Contracts & Migrations Impact

| Protected Asset | Impact | Notes |
| --- | --- | --- |
| `contracts/*.schema.json` (v1.0) | **ZERO CHANGES** | `reply.schema.json` already allows `kind: "acknowledgment"` and `kind: "follow_up"`; `action.schema.json` already allows `source: "rules"`; `case.schema.json` stays untouched. |
| `contracts/states.md` | **Luke-approved clarification (`ID-6`, `T-0`)** | Clarifies rules-originated `follow_up` on Turn 2+ (max 1 open follow-up per conversation) and `I4` takeover suppression covering both `faq` and `follow_up`. |
| `migrations/0001`–`0009` | **ZERO CHANGES** | Immutable. |
| **NEW `migrations/0010_case_intake_sessions.{up,down}.sql`** | **Additive, reversible** | `case_intake_sessions` (`UNIQUE (case_id)`, partial unique index `(conversation_id) WHERE status = 'active'`) + `case_intake_answers` (`UNIQUE (source_event_id)`). Down migration drops both tables cleanly. |

## 3. Rollback Plan

- **Instant zero-code rollback:** Keep/set `INTAKE_CONVERSATION_ENABLED=false` (default OFF) and restart `dt4-worker-desk-app`.
- **Full DB rollback:** Run `migrations/0010_case_intake_sessions.down.sql` (drops only the two additive intake tables; `0001`–`0009` and existing cases are completely unaffected).
