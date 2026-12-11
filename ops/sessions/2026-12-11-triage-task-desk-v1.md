# Session Receipt — Worker Desk Triage & Task Desk v1

- **Date:** 2026-12-11
- **Role:** Builder (`Antigravity`)
- **Base `main` SHA:** `14f650f6737b28aa9662888ad4c3084b8a8f6800`
- **Branch:** `feat/triage-task-desk-v1`
- **Status:** Draft PR opened, pending independent Codex ENG-04 review (NOT merged, NOT deployed).

## Summary of Changes

1. **Additive Migration 0003 (`migrations/0003_triage_task_desk_v1.up.sql` & `.down.sql`):**
   - `case_triage_meta`: `category`, `priority` (`urgent`/`high`/`normal`/`low`), `due_at`, `next_action_text`, `next_action_type`, `waiting_on` (`worker`/`internal`/`none`), `waiting_since`, `summary`, `language`, controlled `tags` (max 12), validated `intake_form` JSONB.
   - `case_events`: append-only audit log protected by PostgreSQL trigger `prevent_case_events_mutation` rejecting `UPDATE` and `DELETE`.
   - `case_tasks`: follow-up / snooze tasks (`due_at`, `status` `open`/`snoozed`/`done`) resurfacing in `Mine due today`, `Overdue`, and Task Desk groups.
   - `worker_profiles`: synthetic/operational worker metadata (`worker_ref`, `display_name`, `language`, `masked_phone`, `site_code`, `pickup_code`, `housing_code`, `opt_in_status`).
   - `whatsapp_templates`: seeded with 4 placeholder utility templates (`EN`/`NL`/`PL`/`RO`), all `approved = false` (`UNAPPROVED`), sending hard-blocked until `approved = true`.
   - `staff_case_presence`: active case viewer heartbeat table for collision warnings.
   - Frozen `contracts/` and migrations `0001`/`0002` remain completely untouched.

2. **Backend (`src/core/persistence/database.ts`, `src/desk/triage-store.ts`, `src/desk/desk-store.ts`, `src/desk/desk-server.ts`):**
   - Deterministic sorting: `priority -> due_at -> waiting longest`.
   - 10 Triage views + counts (`unassigned`, `mine_due_today`, `overdue`, `urgent`, `sick_today`, `pickup`, `pay`, `waiting`, `window_closing_4h`, `all_open`) plus `resolved`.
   - Task Desk list grouping (`overdue`, `today`, `tomorrow`, `later`, `waiting` — list view, not kanban).
   - Validated category intake forms (`pay`, `sick` with **no diagnosis field**, `transport`, `housing`, `contract`, `safety`, `intake`); hard-blocks `diagnosis`/medical keys and BSN/IBAN/ID/payslip identifiers.
   - Resolve gate: requires `category` + frozen `outcome_code`, plus `pay` (`period`, `hours_disputed`) and `sick` (`reported_at`, `first_sick_date`, `expected_duration`).
   - Assignment dropdown data (`on_duty`, `languages`, `open_load`, `due_today_load`), suggested assignee with reason, audited reassignment with mandatory `reason`, and presence collision warning.
   - Double-send idempotency via per-submit `(case_id, client_idempotency_key)` unique partial index on `desk_staff_replies`.
   - WhatsApp 24h window badge (`open` / `closing_soon` `<4h` / `closed`) + guarded template endpoint (`403 template_unapproved`).

3. **Frontend (`desk/desk.css`, `desk/desk.js`):**
   - Triage vs Task Desk mode switcher, 10 triage views with counts, grouped Task Desk list, search across worker ref/name/category/notes/summary/tags.
   - Worker/case sidebar with Worker Profile card, autosaving Triage card, validated Category Intake form (no diagnosis field on sick), Follow-up/Snooze task controls, and append-only Audit/History list.
   - Presence collision warning banner + 25s heartbeat, assignee selector with load/languages/duty + suggested assignee chip, WhatsApp window badge (amber `<4h`, template-only closed state with UNAPPROVED pills), Send reply button disabled while sending with per-submit `idempotency_key`, and resolve gate missing-field banner.

## Verification Evidence (First Run, Real Disposable PostgreSQL 18.7)

- `npm run check` (`tsc --noEmit`): **PASS (0 errors)**
- `git diff --check`: **PASS**
- `npm test`: **21 / 21 PASS (0 fail, 0 skipped)**
- `npm run test:baseline`: **15 / 15 PASS (0 fail, 0 skipped)**
- `node --test $(find src -type f -name '*.test.ts' | sort)`: **150 / 150 PASS (0 fail, 0 skipped)**
  - Includes 6 new integration tests in `src/desk/triage-task-desk.integration.test.ts` and updated resolve-gate check in `src/desk/desk.integration.test.ts`.
- **Total:** **186 / 186 PASS, 0 fail, 0 skipped.**
