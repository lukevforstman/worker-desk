# Phase 0 Research & Technical Decisions: Slice 1 (`002-desk-nav-controls-foundation`)

**Date**: 2026-12-26 | **Plan**: [plan.md](./plan.md)

All specification ambiguities were resolved during `/speckit-assess-define`, `/speckit-assess-shape`, and `/speckit-clarify`. Below are the concrete technical design decisions for Slice 1.

## 1. Clean URL Routing & Browser Back/Forward Synchronization

- **Decision**: Use standard browser `window.history.pushState` / `replaceState` + `window.addEventListener("popstate", ...)` in `desk/desk.js`, backed by an explicit Desk SPA route allowlist in `src/desk/desk-server.ts` serving `desk/index.html` for `/`, `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, and `/faqs/:cardId/:locale`.
- **Rationale**: Eliminates hash-only drift (`#faqs`, `#conversations`), ensures `/` and `/board` always close any open case to render the full Board, keeps deep links reloadable, and makes desktop & mobile OS Back buttons predictable. Keeping an explicit allowlist prevents missing asset files (`.js`, `.css`, `.png`) from silently receiving `index.html` and preserves strict `/api/*` and `/admin*` precedence.
- **Alternatives considered**:
  - *Hash routing with `hashchange`*: Fails Luke's approved clean URLs (`/board`, `/cases/:id`, `/conversations`, `/faqs`).
  - *Wildcard catch-all fallback*: Already exists for non-file paths, but an explicit Desk route guard makes 404 behavior deterministic for invalid paths/assets and trivial to test.

## 2. Operator On-Duty Persistence Across Restarts

- **Decision**: Add `desk_staff_duty (environment, actor, on_duty, updated_at)` inside existing `ensureDeskTables(db)` (`CREATE TABLE IF NOT EXISTS ...`) in `src/desk/desk-store.ts`, load persisted duty state from PostgreSQL on `GET /api/cases` (returning `staff_on_duty: boolean` for the signed-in operator alongside `staff_directory`), and persist updates on `POST /api/staff/duty`.
- **Rationale**: Directly implements Luke's Clarify Q1 Option B decision — survives app restarts and staging deploys in PostgreSQL without requiring a manual migration step or altering the `10/10` numbered migrations probe. Matches the established pattern of `desk_transcripts`, `desk_internal_notes`, and `desk_staff_replies`.
- **Alternatives considered**:
  - *Numbered migration `0011_desk_staff_duty`*: Rejected in Q1 (adds deploy ceremony & migration probe churn for a single boolean preference table).
  - *Browser `localStorage`*: Rejected in Q1 (does not survive server restarts for other operators' assignment suggestions).

## 3. Unified `Wait` Action (`state: "waiting"` + `waiting_on` + `due_at`)

- **Decision**: Extend existing `POST /api/cases/:id/wait` to accept optional `waiting_on` (`"worker"` | `"internal"`, defaulting to `"worker"` when omitted for backward compatibility) in addition to `next_update_due`, updating `case_triage_meta` (`waiting_on`, `waiting_since`, `due_at`) immediately after `transitionCase(kind: "wait")`.
- **Rationale**: Keeps the frozen `contracts/case.schema.json` lifecycle untouched, stays 100% backward-compatible with all existing tests calling `POST /api/cases/:id/wait` with `{ expected_version }`, and lets the UI's unified **Wait ▾** popover set waiting reason and follow-up preset (`+2h`, `Tomorrow 09:00`, `Custom`) in one single click.
- **Alternatives considered**:
  - *Two separate client requests (`POST /wait` + `PATCH /triage`)*: Risks partial failure leaving `state = waiting` out of sync with `waiting_on`.

## 4. Safe Controls Drawer, Close + Handback Modal & Inline Reason Drawer

- **Decision**:
  - Move `#dkKillSwitch` out of `#dkTop` into a slide-over `#dkControlsDrawer` triggered by `#dkControlsBtn`. Toggling requires an explicit 2-step confirmation inside the drawer (lead-only via `canManageKillSwitch`; read-only badge for non-leads).
  - Replace the 5-button inline resolve strip with an accessible modal `#dkCloseModal` containing outcome selection + an **unchecked-by-default** `☐ Also hand back to bot after closing` checkbox shown ONLY when `conv.automation_state === "human"` and `conv.open_case_count === 1`. Confirming calls `POST /api/cases/:id/resolve`, then (if checked) `POST /api/conversations/:convId/handback`; if handback returns `409 unresolved_cases_remain`, the closed case stays closed and a localized partial-success banner explains the conversation stayed with staff (Clarify Q3 Option A).
  - Replace all 3 `window.prompt()` calls (`Release`, `Reassign`, `Reopen`) with a shared accessible inline modal/drawer `#dkReasonModal` that validates non-empty reason text.
- **Rationale**: Zero accidental global bot pauses, zero ugly mobile browser prompt popups, strict preservation of `I4` explicit human handback, and zero backend lifecycle contract changes.
- **Alternatives considered**:
  - *New atomic `/resolve-and-handback` endpoint*: Unnecessary complexity; sequential calls reuse proven `I4` lifecycle & handback transactions and match Clarify Q3 Option A cleanly.

## 5. `Now / Worker / History` Right Panel & Background Poll State Preservation

- **Decision**: Render the right panel as three semantic `<details>` elements (`data-section="now"`, `data-section="worker"`, `data-section="history"`) whose open/closed states are tracked in `state.panelOpen` (defaults: desktop `{ now: true, worker: true, history: false }`, 390px phone `{ now: true, worker: false, history: false }`, auto-opening `history` on `resolved` cases). Preserve open drawers/modals (`controlsOpen`, `closeModalOpen`, `reasonModal`, `waitPopoverOpen`), `panelOpen`, and unsent task title/due draft inside `state` so 8s background refreshes never clobber in-progress operator actions.
- **Rationale**: Native `<details>`/`<summary>` gives built-in keyboard accessibility and crisp accordion behavior on 390px phones with minimal CSS/JS. Storing draft/drawer state in memory guarantees zero disruption during 8s live polls (`FR-017`).

## 6. Browser-First Unread & Urgent Alerts (Zero PII)

- **Decision**:
  - Update `document.title` to `(${attentionCount}) Worker Desk` when unassigned or urgent cases exist (`attentionCount = open unassigned + urgent open/claimed`).
  - Persist chime preference (`wd_alert_chime`: `"on"` | `"off"`, default `"on"`) in `localStorage` and expose a toggle inside the **Controls** drawer.
  - When a new `urgent` (`priority === "urgent"` / `SUP-12`) case ID appears on a subsequent poll (never on initial page load), trigger a brief two-tone Web Audio API chime wrapped in `try/catch` (safely no-ops when AudioContext is unavailable or blocked by autoplay policy).
- **Rationale**: Zero external audio files, zero worker text/PII/restricted queue leakage (`I7`/`I8`), works immediately on desktop & phone browsers, and stays unobtrusive.
