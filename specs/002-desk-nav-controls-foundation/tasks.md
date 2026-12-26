---
description: "RED-first, dependency-ordered implementation tasks for Slice 1 (002-desk-nav-controls-foundation)"
---

# Tasks: Worker Desk Navigation, Safe Controls & Task-Card Foundation (Slice 1)

**Input**: Design documents from `specs/002-desk-nav-controls-foundation/`
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/desk-slice1-routes-and-api.md`, `quickstart.md`
**Tests**: RED-first TDD is **required** across every user story (`AGENTS.md` + Luke work order). Write and run failing tests before writing production edits.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on incomplete tasks)
- **[Story]**: User story mapping (`[US1]`..`[US5]`; omitted in Setup, Foundational, and Final Verification phases)
- Every task cites exact repository file paths and canonical `data-model.md` entity fields where constrained.

## Path Conventions

- Backend Desk server & store: `src/desk/desk-store.ts`, `src/desk/desk-server.ts`
- Frontend Desk UI: `desk/index.html`, `desk/desk.js`, `desk/desk.css`
- Unit/UI RED→GREEN tests: `src/desk/slice1-nav-controls-foundation.test.ts`
- Aligned existing UI unit tests (updated for superseded Slice 1 contracts): `src/desk/handback-resolve-ui.test.ts`, `src/desk/slice1-auth-reconcile-ui.test.ts`, `src/desk/moderator-board.test.ts`
- PostgreSQL integration tests (CI 4/4): `src/desk/desk.integration.test.ts`
- Protected (DO NOT EDIT): `contracts/**`, `migrations/0001`–`0010`, `desk/admin/*`, `.env`, `package-lock.json`

---

## Phase 1: Setup (Branch & Preflight Gate)

**Purpose**: Create a clean short-lived branch from `main` and confirm baseline tests pass before adding RED tests.

- [X] T001 Confirm `main` HEAD SHA (`4fef47a11b2cad9819b8e59f665fd771e4c9cbd6` or latest Luke-approved `main`), create branch `feat/002-desk-nav-controls-slice1` from `main`, and verify clean tracked status via `git status -s` in repository root
- [X] T002 Run baseline `npm run check` and `npm test` to confirm `186/186` green baseline before writing RED tests

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared EN/NL localization copy keys, modal/drawer shell markup, and poll-preserved client state scaffolding required across US1–US5.

**⚠️ CRITICAL**: Complete before implementing user story UI logic so background 8s polling preserves all new Slice 1 UI states (`FR-016`, `FR-017`).

- [X] T003 Add Controls drawer trigger (`#dkControlsBtn`), slide-over Controls drawer container (`#dkControlsDrawer`), Close case modal container (`#dkCloseModal`), and inline Reason modal container (`#dkReasonModal`) in `desk/index.html`
- [X] T004 [P] Add shared Slice 1 drawer, modal, popover, and 44px mobile touch-target layout styles in `desk/desk.css`
- [X] T005 Add Slice 1 EN & NL localization copy keys (canonical `Conversations` / `Gesprekken` tab label, Controls drawer, 2-step Bot pause confirm, Close+Handback modal & partial-success notice, inline Release/Reassign/Reopen drawers, `Now / Worker / History` headings, unified Wait presets, Task presets, browser alert labels) and poll-preserved `ControlsAndModalState` fields (`data-model.md`: `ControlsAndModalState.controlsOpen`, `ControlsAndModalState.killSwitchConfirm`, `ControlsAndModalState.alertChime`, `ControlsAndModalState.closeModal`, `ControlsAndModalState.waitPopover`, `ControlsAndModalState.reasonModal`, `ControlsAndModalState.panelOpen`, `ControlsAndModalState.taskDrafts`, `ControlsAndModalState.seenUrgentCaseIds`) in `desk/desk.js`

**Checkpoint**: Shared modal/drawer shells, EN/NL copy, and poll-preserved state fields ready.

---

## Phase 3: User Story 1 - Predictable URL Navigation & Browser Back Behavior (Priority: P1) 🎯 MVP

**Goal**: Bookmarkable History API routes (`/`, `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale`) with deterministic `popstate` browser Back/Forward and full Board landing at `/` & `/board`.

**Independent Test**: Open each route directly, navigate across views via tabs and browser Back/Forward, reload each route, and verify `/` & `/board` always render full Board with `/admin*` and `/api/*` isolation untouched.

### RED Tests for User Story 1 ⚠️

> **Write and run these tests FIRST — verify they FAIL before T008–T009.**

- [X] T006 [P] [US1] Write RED unit/UI tests in `src/desk/slice1-nav-controls-foundation.test.ts` verifying `DeskRoute` parsing/building (`data-model.md`: `DeskRoute.kind`), `history.pushState`/`popstate` Back navigation (`/` & `/board` → full Board, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale`), active mobile tab sync, and preserved EN/NL language across Back
- [X] T007 [P] [US1] Add PostgreSQL server integration test in `src/desk/desk.integration.test.ts` asserting `GET` `/`, `/board`, `/cases/demo`, `/conversations`, `/conversations/demo`, `/faqs`, `/faqs/FAQ-PAY-DAY/en` serve `desk/index.html` (`200`), missing `.js`/`.css` assets return `404`, and `/admin*` remains strictly `401`/`403`

### Implementation for User Story 1

- [X] T008 [P] [US1] Add explicit Desk SPA route allowlist (`/`, `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale`) returning `200 desk/index.html` while keeping `404` for missing static asset extensions and preserving `/api/*` + `/admin*` precedence in `src/desk/desk-server.ts` per `contracts/desk-slice1-routes-and-api.md`
- [X] T009 [US1] Implement History API router (`parseDeskRoute`, `buildDeskPath`, `navigateTo`, `window.addEventListener("popstate", ...)`) implementing `data-model.md` `DeskRoute` (`DeskRoute.kind`, `DeskRoute.caseId`, `DeskRoute.convId`, `DeskRoute.cardId`, `DeskRoute.locale`), closing any open case on `/` & `/board`, syncing `[data-ptab]` mobile indicators with canonical `Conversations` / `Gesprekken` label, and showing localized Not-Found/No-Access recovery link on invalid direct `/cases/:id` in `desk/desk.js`

**Checkpoint**: Run `node --test src/desk/slice1-nav-controls-foundation.test.ts` — US1 tests GREEN.

---

## Phase 4: User Story 2 - Safe Operational Controls & Intentional Close-and-Handback (Priority: P1)

**Goal**: Move global Bot kill switch into a lead-only **Controls** drawer with 2-step confirmation, replace Close strip & disabled `Back to bot` with an intentional Close modal (`☐ Also hand back to bot` unchecked by default, sequential Close → Handback per `I4`), and eliminate every `window.prompt()` call.

**Independent Test**: Test as lead (`joost`) and non-lead (`elvijs`) in EN & NL; verify 2-step confirm for global bot pause, non-lead read-only status, unchecked Close+Handback checkbox only when `open_case_count === 1`, partial-success notice on `409 unresolved_cases_remain`, and zero `window.prompt()` across Release/Reassign/Reopen.

### RED Tests for User Story 2 ⚠️

- [X] T010 [US2] Add RED unit/UI tests in `src/desk/slice1-nav-controls-foundation.test.ts` asserting: (a) global bot switch lives inside `#dkControlsDrawer` with 2-step confirmation for leads and read-only for non-leads, (b) disabled `Back to bot` is hidden when `open_case_count > 0`, (c) Close modal initializes `ControlsAndModalState.closeModal.handback === false` (`data-model.md`) only when `open_case_count === 1` and handles `409 unresolved_cases_remain` with localized partial-success notice while keeping case closed, (d) zero `window.prompt` occurrences exist in `desk/desk.js` with inline reason drawers for Release/Reassign/Reopen (EN & NL), and (e) an open `#dkControlsDrawer`, `#dkCloseModal`, or `#dkReasonModal` remains open and preserves unsent reason/checkbox input across an `8s` background poll (`FR-017`)

### Implementation for User Story 2

- [X] T011 [US2] Replace topbar `#dkKillSwitch` with `#dkControlsBtn` + `#dkControlsDrawer` implementing lead-only 2-step global bot pause/resume confirmation (`data-model.md`: `ControlsAndModalState.controlsOpen`, `ControlsAndModalState.killSwitchConfirm`) and read-only status display for non-leads in `desk/desk.js`
- [X] T012 [US2] Implement `#dkCloseModal` with outcome selection + unchecked-by-default `☐ Also hand back to bot after closing` (shown only when `automation_state === "human"` and `open_case_count === 1`), sequential `POST /api/cases/:id/resolve` → `POST /api/conversations/:convId/handback` with localized `409 unresolved_cases_remain` partial-success notice (`data-model.md`: `ControlsAndModalState.closeModal`), and hide disabled `Back to bot` header button on open cases in `desk/desk.js`
- [X] T013 [US2] Implement accessible inline `#dkReasonModal` (`data-model.md`: `ControlsAndModalState.reasonModal`) replacing all `window.prompt()` calls on Release (also accessible from `Assigned to`), Reassign, and Reopen in `desk/desk.js` and style controls/modals in `desk/desk.css`
- [X] T014 [P] [US2] Align superseded UI unit assertions in `src/desk/handback-resolve-ui.test.ts` (assert disabled `Back to bot` header button is hidden on open cases and unchecked `☐ Also hand back to bot` appears in Close modal only when `open_case_count === 1`, preserving `I4` resolved-case handback) and `src/desk/slice1-auth-reconcile-ui.test.ts` (trigger `POST /api/controls/automation` via the 2-step `#dkControlsDrawer` confirm flow while preserving `401` login-reset and `friendlyError()` assertions)

**Checkpoint**: Run `node --test src/desk/slice1-nav-controls-foundation.test.ts src/desk/handback-resolve-ui.test.ts src/desk/slice1-auth-reconcile-ui.test.ts` — US1 + US2 tests GREEN.

---

## Phase 5: User Story 3 - Focused `Now / Worker / History` Right Panel & Telegram-Clean Workspace (Priority: P2)

**Goal**: Hide WhatsApp-only `No time limit` badges on Telegram while preserving WhatsApp window badges/guards, and restructure the Case right panel into 3 clean `<details>` sections (**Now**, **Worker**, **History**) with phone accordions defaulting to **`Now` open**.

**Independent Test**: Render a Telegram case and a WhatsApp case on desktop (`1440px`) and phone (`390px`); verify zero `No time limit` badge on Telegram, `≤ 6` primary controls in default **Now** (hiding `Next action`, `Next step`, manual `Due`, keeping compact `Summary`), compact **Worker** (omitting empty codes and `Intro sent`), collapsed **History** on active cases (expanded on `resolved`), and phone accordions (`Now` open, `Worker`/`History` collapsed) with zero horizontal overflow.

### RED Tests for User Story 3 ⚠️

- [X] T015 [US3] Add RED unit/UI tests in `src/desk/slice1-nav-controls-foundation.test.ts` verifying: (a) Telegram board cards and case headers render zero `No time limit` / reply-window badges while WhatsApp cases retain window badges, (b) right panel renders exactly three `<details>` sections (`data-section="now"`, `data-section="worker"`, `data-section="history"`) matching `data-model.md` `ControlsAndModalState.panelOpen` defaults (desktop vs 390px phone, and `resolved` auto-expanding `history`), (c) `Next action`, `Next step`, and manual `Due` are hidden from default **Now** while compact `Summary` and topic-specific fields (zero diagnosis on sick) remain, and (d) active tags render with `+ Tag` popover instead of 12 permanently expanded buttons

### Implementation for User Story 3

- [X] T016 [US3] Gate reply-window badges to `channel !== "Telegram"` on Board cards and Case headers (preserving full WhatsApp 24h window enforcement and templates for WhatsApp cases) in `desk/desk.js`
- [X] T017 [US3] Refactor `renderDetailsPane` into three `<details>` sections (`Now`, `Worker`, `History`) respecting `ControlsAndModalState.panelOpen` (`data-model.md`), hiding `Next action` / `Next step` / manual `Due` (keeping compact `Summary` and topic-specific fields + active tags `+ Tag` popover), omitting empty worker codes & `Intro sent` in `Worker`, and preserving open/closed state across 8s background polls in `desk/desk.js`
- [X] T018 [P] [US3] Style desktop and 390px phone `Now / Worker / History` `<details>` accordions, compact `+ Tag` popover, and ≥44px touch targets with zero horizontal overflow in `desk/desk.css`
- [X] T019 [P] [US3] Align superseded Telegram reply-window assertion in `src/desk/moderator-board.test.ts` (assert Telegram board cards omit `"No time limit"` while WhatsApp board cards retain 24h reply-window badges per `FR-009`)

**Checkpoint**: Run `node --test src/desk/slice1-nav-controls-foundation.test.ts src/desk/moderator-board.test.ts` — US1–US3 tests GREEN.

---

## Phase 6: User Story 4 - Unified Task-Card Foundation & Waiting Simplification (Priority: P2)

**Goal**: Unify `Set to waiting` + `Waiting on` + due preset into one **Wait ▾** popover (`POST /api/cases/:id/wait` with `waiting_on` + `next_update_due`), and upgrade `Follow-ups` inside **Now** into scannable **Task Cards** with 1-tap due presets (`+2h`, `Today 17:00`, `Tomorrow 09:00`, `Custom`), `Done`, `Snooze`, and PII protection.

**Independent Test**: Place a claimed case into Waiting with `Waiting internal` + `Tomorrow 09:00` in one step and verify both `state === "waiting"` and `triage.waiting_on === "internal"`; create a Task Card with `+2h` preset, verify overdue/today pill, `Snooze`, `Done`, poll preservation of unsent task draft and open Wait popover, and IBAN block via `piiAllowed()`.

### RED Tests for User Story 4 ⚠️

- [X] T020 [P] [US4] Add RED unit/UI tests in `src/desk/slice1-nav-controls-foundation.test.ts` verifying: (a) unified **Wait ▾** popover sends `waiting_on` + `next_update_due` to `POST /api/cases/:id/wait` (`data-model.md`: `ControlsAndModalState.waitPopover`), (b) Task Card quick due presets (`+2h`, `Today 17:00`, `Tomorrow 09:00`, `Custom`) compute deterministic due ISO timestamps and send `POST /api/cases/:id/tasks`, (c) `piiAllowed()` blocks IBAN in task titles, (d) unsent task draft (`data-model.md`: `ControlsAndModalState.taskDrafts`) survives background 8s poll, and (e) an open `waitPopover` (`ControlsAndModalState.waitPopover`) remains open and preserves selected `waitingOn`/`preset` across an `8s` background poll (`FR-017`)
- [X] T021 [P] [US4] Add PostgreSQL integration test in `src/desk/desk.integration.test.ts` verifying `POST /api/cases/:id/wait` persists `waiting_on` (`"worker"` | `"internal"`) + `due_at` alongside `state = "waiting"`, defaults `waiting_on` to `"worker"` when omitted, and rejects invalid `waiting_on` with `400 invalid_input`

### Implementation for User Story 4

- [X] T022 [US4] Extend `POST /api/cases/:id/wait` in `src/desk/desk-server.ts` to validate optional `waiting_on` (`"worker" | "internal"`, default `"worker"`) per `contracts/desk-slice1-routes-and-api.md` and synchronize `case_triage_meta` (`waiting_on`, `waiting_since`, `due_at`) via `updateCaseTriageMeta`
- [X] T023 [US4] Implement unified **Wait ▾** popover (`data-model.md`: `ControlsAndModalState.waitPopover`) and scannable **Task Cards** with 1-tap due presets (`+2h`, `Today 17:00`, `Tomorrow 09:00`, `Custom`), overdue/today pills, `Done`, `Snooze`, `piiAllowed()` check, and poll-preserved `taskDrafts` (`data-model.md`: `ControlsAndModalState.taskDrafts`) in `desk/desk.js` and style in `desk/desk.css`

**Checkpoint**: Run `node --test src/desk/slice1-nav-controls-foundation.test.ts` — US1–US4 tests GREEN.

---

## Phase 7: User Story 5 - Browser-First Alerts & Persistent Operator Duty Status (Priority: P3)

**Goal**: Persist operator `On duty / Off duty` in PostgreSQL via `ensureDeskTables` (`desk_staff_duty`) so it survives restarts without a manual migration, and add zero-PII browser tab unread counts + urgent `SUP-12` chime toggle inside **Controls**.

**Independent Test**: Toggle `On duty` to `false`, instantiate a fresh `createDeskServer` against the same PostgreSQL DB, confirm `GET /api/cases` returns `staff_on_duty: false`; simulate a newly arriving urgent case on a subsequent poll and verify `document.title` updates to `(N) Worker Desk` with zero worker text/PII and chime respects the Controls mute toggle without throwing on restricted browsers.

### RED Tests for User Story 5 ⚠️

- [X] T024 [P] [US5] Add RED unit/UI tests in `src/desk/slice1-nav-controls-foundation.test.ts` verifying: (a) `document.title` updates to `(N) Worker Desk` with zero worker text/PII/restricted queue names when unassigned/urgent cases exist, (b) urgent chime fires only on newly arrived urgent case IDs (`data-model.md`: `ControlsAndModalState.seenUrgentCaseIds`), respects `ControlsAndModalState.alertChime` toggle in Controls drawer, and catches AudioContext errors safely, and (c) `state.duty` hydrates from `GET /api/cases` `staff_on_duty`
- [X] T025 [P] [US5] Add PostgreSQL integration test in `src/desk/desk.integration.test.ts` verifying `POST /api/staff/duty` persists `(environment, actor, on_duty, updated_at)` in `desk_staff_duty` (`data-model.md`: `desk_staff_duty.environment`, `desk_staff_duty.actor`, `desk_staff_duty.on_duty`, `desk_staff_duty.updated_at`) across a fresh `createDeskServer` restart and reflects in `GET /api/cases` `staff_on_duty` & `staff_directory`

### Implementation for User Story 5

- [X] T026 [US5] Add `CREATE TABLE IF NOT EXISTS desk_staff_duty` to `ensureDeskTables(db)` plus `loadStaffDutyMap(db, environment)` and `setStaffDuty(db, environment, actor, onDuty, at)` enforcing `data-model.md` constraints (`desk_staff_duty.environment`, `desk_staff_duty.actor`, `desk_staff_duty.on_duty`, `desk_staff_duty.updated_at`) in `src/desk/desk-store.ts`
- [X] T027 [US5] Wire persistent `loadStaffDutyMap` and `setStaffDuty` into `GET /api/cases` (returning additive `staff_on_duty: boolean`) and `POST /api/staff/duty` in `src/desk/desk-server.ts` per `contracts/desk-slice1-routes-and-api.md`
- [X] T028 [US5] Implement `state.duty` hydration from `staff_on_duty`, zero-PII `document.title` unread/urgent badge counter, urgent indicator pill, and muteable Web Audio chime (`data-model.md`: `ControlsAndModalState.alertChime`, `ControlsAndModalState.seenUrgentCaseIds`) inside Controls drawer in `desk/desk.js`

**Checkpoint**: All US1–US5 unit tests GREEN locally.

---

## Phase 8: Verification, Synthetic Screenshots & CI 4/4 Gate

**Purpose**: Full regression pass, visual verification on desktop (`1440×900`) and phone (`390×844`), Draft PR creation, and 4/4 GitHub Actions CI proof (NO merge, NO staging deploy without Luke's explicit approval).

- [X] T029 Run full local verification: `npm run check` (`tsc --noEmit`), `npm test` (100% pass, 0 fail, 0 skipped), `git diff --check`, and verify zero changes to protected paths (`contracts/**`, `migrations/0001`–`0010`, `desk/admin/*`, `.env`, `package-lock.json`)
- [X] T030 Capture and visually inspect synthetic headless Edge CDP screenshots (`1440×900` desktop & `390×844` phone) covering: (1) Full Board + Controls drawer 2-step Bot confirm, (2) Desktop Case `Now / Worker / History` + Close & Handback modal + zero `No time limit` on Telegram, (3) Phone 390px Details accordions (`Now` open, `Worker`/`History` collapsed, zero horizontal overflow), and (4) Unified Wait popover + Task Cards with quick presets; save user-facing screenshot artifact
- [X] T031 Stage only Slice 1 files (keeping `.specify/assessments/` and unrelated untracked files excluded unless explicitly requested), commit with Conventional Commit (`feat(desk): ENG-03 Slice 1 navigation routes, Controls drawer, Now/Worker/History panel & Task Cards`), push branch, and open Draft PR targeting `main` with full `AGENTS.md` Session Receipt
- [X] T032 Verify GitHub Actions CI **4/4 GREEN** (`unit-and-contracts`, `postgres-service-wo1b-gate`, `integration-core-and-persistence`, `integration-adapters-desk-and-pipelines`) on exact PR head SHA and update Draft PR body with verified CI links — STOP for independent `ENG-04` review and Luke approval (NO merge, NO deploy)

---

## Dependencies & Execution Order

### Phase Dependencies
- **Phase 1 (Setup)**: Starts immediately (`T001`–`T002`).
- **Phase 2 (Foundational)**: Depends on Phase 1 (`T003`–`T005`); blocks all UI user stories.
- **Phase 3 (US1 — P1 MVP)** → **Phase 4 (US2 — P1)** → **Phase 5 (US3 — P2)** → **Phase 6 (US4 — P2)** → **Phase 7 (US5 — P3)**: Ordered by priority; each phase begins with RED tests that MUST fail before implementation.
- **Phase 8 (Verification & CI Gate)**: Depends on Phases 3–7 completion (`T029`–`T032`).

### Parallel Opportunities
- Within **Phase 2**: `T004` (`desk/desk.css`) runs in parallel with `T003` (`desk/index.html`).
- Within **Phase 3 (US1)**: `T006` (`slice1-nav-controls-foundation.test.ts`) and `T007` (`desk.integration.test.ts`) run in parallel; `T008` (`desk-server.ts`) can run in parallel with `T009` (`desk.js`).
- Within **Phase 4 (US2)**: `T014` (existing UI test alignment) can run alongside final US2 checks after `T011`–`T013`.
- Within **Phase 5 (US3)**: `T018` (`desk/desk.css`) and `T019` (`moderator-board.test.ts`) run in parallel with `T016`/`T017` (`desk/desk.js`).
- Within **Phase 6 (US4)** & **Phase 7 (US5)**: Unit RED tests (`T020`, `T024`) and PG integration RED tests (`T021`, `T025`) run in parallel.

### Suggested MVP Scope
- **Minimum Viable Slice**: Phase 1 + Phase 2 + **Phase 3 (US1: Clean Routes & Back)** + **Phase 4 (US2: Safe Controls & Close+Handback)** already eliminate the top demo hazards (`0` accidental bot kills, `0` `window.prompt`, clean Back navigation); completing Phases 5–7 finishes the full approved Slice 1 PR cleanly within one cohesive ~350–500 LOC slice.


---

## Phase 9: Convergence

**Purpose**: Close 4 verified partial gaps discovered by `/speckit-converge` against `main` `7f485ae3552e8b79e4d146fc0d4e67f75baec50c` (RED-first follow-up micro-PR when authorized by Luke).

- [X] T033 Clear `case_triage_meta` (`waiting_on: "none"`, `waiting_since: null`) inside `POST /api/cases/:id/resume` in `src/desk/desk-server.ts` and add a RED→GREEN PostgreSQL integration test in `src/desk/desk.integration.test.ts` verifying resumed cases return to the `Mine` column per FR-012 / US4/AC2 (partial)
- [X] T034 Sync `#dkApp` `open-case` class for direct `/faqs/:cardId/:locale` mobile loads and `popstate` Back to `/faqs` in `desk/desk.js`, with a RED→GREEN 390px phone route test in `src/desk/slice1-nav-controls-foundation.test.ts` per FR-001 / FR-003 / US1/AC3 (partial)
- [X] T035 Render a zero-PII localized urgent-case count indicator pill in the Staff Desk navigation/alert bar (linking to Board) when urgent non-resolved cases exist in `desk/desk.js` and `desk/desk.css`, with a RED→GREEN unit test in `src/desk/slice1-nav-controls-foundation.test.ts` per FR-015 / US5/AC2 (partial)
- [X] T036 Close `state.menuOpen = false` when opening `#dkControlsDrawer` from `#dkControlsBtn` on `< 768px` viewports in `desk/desk.js` so the phone hamburger menu never remains open behind the drawer, with a unit test in `src/desk/slice1-nav-controls-foundation.test.ts` per FR-004 / SC-006 (partial)
