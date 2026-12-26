# Phase 1 Interface Contracts: Slice 1 (`002-desk-nav-controls-foundation`)

**Date**: 2026-12-26 | **Frozen Schemas Impact**: **ZERO changes** to `contracts/*.schema.json` (v1.0) or `contracts/states.md`.

## 1. Staff Desk URL Routes (`GET`, HTML Entrypoint)

`src/desk/desk-server.ts` serves `desk/index.html` (`200 text/html`) for the explicit Desk route set below, preserving strict precedence for `/api/*`, `/admin*`, and static assets:

| Path Pattern | Behavior | Auth / Role Enforcement |
| --- | --- | --- |
| `/` | Serves `desk/index.html` → Full Board | Client boots via `GET /api/auth/me`; admin sees Admin Guard, unauth sees login. |
| `/board` | Serves `desk/index.html` → Full Board | Same as `/`. |
| `/cases/:caseId` | Serves `desk/index.html` → Opens `:caseId` in Case Workspace | `GET /api/cases/:caseId` enforces staff role + `I7` queue RBAC (`401`/`403`/`404`). |
| `/conversations` | Serves `desk/index.html` → Conversations (`Gesprekken`) list | `GET /api/conversations` enforces staff role + `I7` RBAC. |
| `/conversations/:convId` | Serves `desk/index.html` → Opens `:convId` mirror | `GET /api/conversations/:convId` enforces staff role + `I7` RBAC. |
| `/faqs` | Serves `desk/index.html` → FAQ Studio list | `GET /api/faqs` enforces staff role. |
| `/faqs/:cardId/:locale` | Serves `desk/index.html` → Opens FAQ card editor | `GET /api/faqs` + history enforces staff role. |
| `/admin`, `/admin/*`, `/api/admin/*` | **UNCHANGED** — strict admin-only gate (`401`/`403`/`405`) | Never falls through to `desk/index.html`. |
| Missing static assets (`/*.js`, `/*.css`, `/*.map`, etc.) | Returns `404` | Never silently returns `desk/index.html`. |

## 2. Additive API Contract Refinements (100% Backward Compatible)

### A. `GET /api/cases` (existing staff endpoint)
- **Additive field**: `staff_on_duty: boolean` (hydrated from PostgreSQL `desk_staff_duty` for the signed-in operator; defaults `true` if no row exists).
- Existing fields (`staff`, `runtime_status`, `cases`, `counts`, `staff_directory`, `automation_control`, etc.) remain 100% unchanged; `staff_directory` uses persisted `desk_staff_duty` rows for assignment suggestions.

### B. `POST /api/staff/duty` (existing staff endpoint)
- **Request**: `{ "on_duty": boolean }`
- **Behavior**: Upserts `(environment, staff.actor, on_duty, updated_at)` in `desk_staff_duty` (persists across restarts) and returns `200 { ok: true, actor, on_duty }`.

### C. `POST /api/cases/:id/wait` (existing staff endpoint)
- **Request**:
  ```json
  {
    "expected_version": 2,
    "next_update_due": "2026-12-27T08:00:00.000Z",
    "waiting_on": "worker"
  }
  ```
  - `waiting_on` is **optional** (`"worker" | "internal"`, defaults to `"worker"` if omitted; returns `400 { error: "invalid_input" }` if an invalid value is supplied).
  - `next_update_due` remains optional (defaults to `now + 2h` if omitted).
- **Behavior**: Runs `transitionCase(kind: "wait")` (optimistic lock + `I7` RBAC) and updates `case_triage_meta` (`waiting_on`, `waiting_since`, `due_at`) to keep Waiting state and Waiting-on metadata synchronized in one request.
- **Response**: `200 { ok: true, result, waiting_on }` (backward compatible with `{ ok: true, result }`).

### D. Sequential Close + Optional Handback (`FR-007`, Q3 Option A)
- Uses existing `POST /api/cases/:id/resolve` followed (only when operator explicitly checked `☐ Also hand back to bot`) by existing `POST /api/conversations/:convId/handback`.
- **No new backend mutation endpoint required**; preserves frozen `I4` handback contract and handles `409 unresolved_cases_remain` cleanly with a localized partial-success notice in the UI.
