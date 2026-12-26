# Phase 1 Data Model: Slice 1 (`002-desk-nav-controls-foundation`)

**Date**: 2026-12-26 | **Plan**: [plan.md](./plan.md)

## 1. Persistent Storage Additions (Zero Numbered Migration)

### `desk_staff_duty` (bootstrapped idempotently in `ensureDeskTables(db)`)

Stores per-operator availability so `On duty / Off duty` persists across browser refreshes and server restarts (`FR-014`, Clarify Q1 Option B).

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `environment` | `text` | `NOT NULL CHECK (environment IN ('local', 'staging'))`, PK (1) | Scoped to active environment |
| `actor` | `text` | `NOT NULL`, PK (2) | Staff actor ID (e.g., `staff-joost`, `staff-elvijs`, `staff-dorine`) |
| `on_duty` | `boolean` | `NOT NULL DEFAULT true` | Current availability flag |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT NOW()` | Last toggle timestamp |

**Validation & fallback rules:**
- Missing row defaults to `on_duty: true` (matches existing `STAFF_DIRECTORY` bootstrap default).
- Only authenticated `role === "staff"` actors may update their own `actor` row via `POST /api/staff/duty`.
- Zero PII stored.

## 2. Existing Tables Reused Unmodified

| Table | Role in Slice 1 | Compatibility Notes |
| --- | --- | --- |
| `persistence_cases` & `persistence_conversations` | Case lifecycle (`claim`, `wait`, `resume`, `release`, `resolve`, `reopen`) and `automation_state` (`auto` / `human`) | Unchanged (`contracts/*.schema.json` frozen v1.0). |
| `case_triage_meta` | Stores `category`, `priority`, `due_at`, `waiting_on`, `waiting_since`, `summary`, `tags`, `intake_form` (plus legacy `next_action_type`/`next_action_text` kept intact for backward compatibility per Clarify Q2 Option A) | `POST /api/cases/:id/wait` updates `waiting_on`, `waiting_since`, `due_at` atomically alongside case transition. |
| `case_tasks` | Powers unified **Task Cards** in the **Now** panel (`task_id`, `case_id`, `assignee`, `title`, `due_at`, `status: open \| snoozed \| done`) | Existing `POST /api/cases/:id/tasks`, `/complete`, `/snooze` endpoints reused directly. |
| `persistence_controls` | Global bot automation switch (`automation_enabled`, `version`) | Guarded by 2-step confirmation inside lead-only **Controls** drawer (`FR-004`/`FR-005`). |

## 3. Client-Side State Entities (`desk/desk.js`)

### `DeskRoute` (1-to-1 with `window.location.pathname`)
- `{ kind: "board" }` ↔ `/` or `/board`
- `{ kind: "case", caseId: string }` ↔ `/cases/:caseId`
- `{ kind: "conversations", convId: string | null }` ↔ `/conversations` or `/conversations/:convId`
- `{ kind: "faqs", cardId: string | null, locale: string | null }` ↔ `/faqs` or `/faqs/:cardId/:locale`

### `ControlsAndModalState` (preserved across 8s background polls)
- `controlsOpen: boolean` — Controls slide-over visibility
- `killSwitchConfirm: boolean` — 2nd-step confirmation state inside Controls drawer
- `alertChime: boolean` — Browser urgent chime preference (`localStorage["wd_alert_chime"]`, default `true`)
- `closeModal: { caseId: string; outcome: OutcomeCode | null; handback: boolean } | null` — Close case confirmation modal (`handback` ALWAYS initializes `false`!)
- `waitPopover: { caseId: string; waitingOn: "worker" | "internal"; preset: "+2h" | "tomorrow_9" | "custom"; customDue: string } | null`
- `reasonModal: { kind: "release" | "reassign" | "reopen"; caseId: string; targetActor?: string; reason: string } | null`
- `panelOpen: { now: boolean; worker: boolean; history: boolean } | null` — Explicit user accordion overrides (defaults: desktop `{ now: true, worker: true, history: false }`, phone `< 768px` `{ now: true, worker: false, history: false }`; `history` defaults `true` on `resolved` cases)
- `taskDrafts: Map<string, { title: string; preset: "+2h" | "today_17" | "tomorrow_9" | "custom"; customDue: string }>` — Unsent task inputs preserved across background polls
- `seenUrgentCaseIds: Set<string>` — Tracks seen urgent case IDs after initial load so only newly arrived urgent cases trigger the chime
