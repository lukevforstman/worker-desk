# Implementation Plan: Worker Desk Navigation, Safe Controls & Task-Card Foundation (Slice 1)

**Branch**: `feat/002-desk-nav-controls-slice1` | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)

**Note**: Produced by `/speckit-plan` for Option B, Slice 1 only. Zero source code modified until `/speckit-tasks` and `/speckit-analyze` are approved by Luke.

## Summary

Implement the smallest safe Slice 1 foundation in Staff Desk (`desk/` + `src/desk/`) without touching frozen `contracts/*.schema.json`, applied migrations `0001`–`0010`, or read-only `/admin`:
1. Clean bookmarkable History API routes (`/`, `/board`, `/cases/:caseId`, `/conversations`, `/conversations/:convId`, `/faqs`, `/faqs/:cardId/:locale`) with deterministic `popstate` browser Back/Forward behavior and full-board landing on `/` & `/board`.
2. Dedicated **Controls** drawer moving the lead-only global Bot kill switch behind a 2-step confirmation (read-only for non-leads), plus persisted operator `On duty` status via `ensureDeskTables` (`desk_staff_duty` — zero manual migration step on deploy) and browser-first unread/urgent alert indicators + optional Web Audio chime.
3. Intentional **Close case** modal with unchecked-by-default `☐ Also hand back to bot` (`I4` sequential resolve → handback with partial-success notice), removing the disabled `Back to bot` header button on open cases, and replacing all `window.prompt()` calls (`Release`, `Reassign`, `Reopen`) with an accessible inline reason drawer.
4. Telegram-clean workspace (hiding WhatsApp 24h `No time limit` badges on Telegram while preserving WhatsApp guards), 3-section **`Now` / `Worker` / `History`** right panel (collapsible accordions on 390px phone with **`Now` open by default**), unified **Waiting** presets (`waiting_on` + `next_update_due`), and unified **Task Cards** with 1-tap due presets (`+2h`, `Today 17:00`, `Tomorrow 09:00`, `Custom`) while hiding older `Next action` / `Next step` / manual `Due` fields from default view.

## Technical Context

**Language/Version**: TypeScript (strict, Node.js 24 native type-stripping per `.nvmrc`) + zero-build vanilla ES2022 JS / HTML5 / CSS3 in `desk/`

**Primary Dependencies**: Existing repo dependencies only (`kysely`, `pg`, Node built-in `http`/`node:test`/`node:assert`, `@testcontainers/postgresql` for PG integration tests). **Zero new npm dependencies.**

**Storage**: Existing PostgreSQL 18.7 database; adds one idempotent operational table `desk_staff_duty` inside `ensureDeskTables(db)` (same pattern as `desk_transcripts`, `desk_internal_notes`, `desk_staff_replies` — zero numbered migration `0011` needed). Existing `case_triage_meta` and `case_tasks` tables are reused unmodified.

**Testing**: `npm run check` (`tsc --noEmit`), `npm test` (`node --test` unit/UI/contract suite, RED-first), GitHub Actions 4/4 PostgreSQL integration jobs (`src/desk/desk.integration.test.ts`, `src/desk/admin-health.integration.test.ts`), and synthetic headless Edge CDP desktop (`1440×900`) + phone (`390×844`) screenshot verification.

**Target Platform**: Linux Docker container (`node:24-alpine` on staging VPS `srv2175850`), modern desktop & mobile browsers (Chrome/Edge/Safari on 390px+ viewports).

**Project Type**: Full-stack web application (`src/desk/` Node HTTP server + `desk/` zero-build frontend).

**Performance Goals**: Instant client-side route transitions (`< 50ms` UI switch), zero extra polling endpoints (piggybacks on existing 8s visibility-aware polling), zero audio asset downloads (synthesized Web Audio API chime).

**Constraints**:
- Frozen `contracts/*.schema.json` v1.0 unchanged (`I1`–`I9` preserved).
- Applied migrations `0001`–`0010` untouched; zero manual staging migration required.
- `/admin` and `desk/admin/admin.js` strictly read-only (`GET`-only, zero mutations).
- WhatsApp frozen; Telegram phone testing primary (no WhatsApp 24h badges on Telegram, WhatsApp cases still functional).
- Public repo: synthetic data only; zero PII/worker text/tokens/raw IDs in logs, browser tab titles, alerts, or tests.
- All UI copy fully localized in EN & NL; background 8s polling must preserve open drawers/modals, accordion states, composer drafts, and unsent task inputs.

**Scale/Scope**: Small single-slice PR (~350–500 net changed lines across `src/desk/` and `desk/`, plus focused RED-first unit and PG integration tests).

## Constitution Check

*GATE: Evaluated before Phase 0 and re-checked post-Phase 1 design.*

| Constitution Principle | Pre-Design Status | Post-Design Status | Verification Notes |
| --- | --- | --- | --- |
| **I. Truth Order & Owner Authority** | PASS | PASS | Encodes all 6 Luke-approved defaults (`decision.md`) + 3 clarify answers (`Q1→B`, `Q2→A`, `Q3→A`). |
| **II. Frozen Contracts & Immutable Migrations** | PASS | PASS | Zero changes to `contracts/**`, `migrations/0001`–`0010`, `.env`, or `package-lock.json`. |
| **III. Safety, Privacy & GDPR Minimisation (`I6`–`I9`)** | PASS | PASS | Zero medical diagnosis fields; task titles pass `piiAllowed()`; browser tab title & alerts carry counts/labels ONLY (zero worker text/PII/restricted queue details); `I7` RBAC enforced server-side on all routes. |
| **IV. Deterministic Fail-Closed Automation & Single Policy Source** | PASS | PASS | Preserves `I4` explicit human handback (unchecked opt-in checkbox, sequential resolve → handback), lead-only 2-step global kill-switch confirm, `CLASSIFIER_MODE=off`, `INTAKE_CONVERSATION_ENABLED=false`. |
| **V. Test-First Delivery & Independent Verification** | PASS | PASS | RED-first unit/UI tests + real disposable PostgreSQL integration tests + CI 4/4 + synthetic desktop/phone screenshots + independent `ENG-04` review before Luke merges. |

**Gate Result:** **PASS (0 violations).**

## Project Structure

### Documentation (this feature)

```text
specs/002-desk-nav-controls-foundation/
├── spec.md                                 # Approved & clarified feature specification
├── plan.md                                 # This file (/speckit-plan)
├── research.md                             # Phase 0 technical decisions & alternatives
├── data-model.md                           # Phase 1 entities, desk_staff_duty table & UI state
├── quickstart.md                           # Phase 1 runnable validation & demo guide
├── contracts/
│   └── desk-slice1-routes-and-api.md       # Phase 1 route allowlist & additive API contracts
├── checklists/
│   └── requirements.md                     # 16/16 validated spec quality checklist
└── tasks.md                                # Phase 2 output (/speckit-tasks — 32 ordered RED-first tasks)
```

### Source Code (repository root — Slice 1 owned paths only)

```text
src/desk/
├── desk-store.ts                           # MODIFY: desk_staff_duty table in ensureDeskTables(), loadStaffDutyMap(), setStaffDuty()
├── desk-server.ts                          # MODIFY: explicit Desk SPA route allowlist, persistent duty endpoints/hydration, optional waiting_on on POST /api/cases/:id/wait
├── desk.integration.test.ts                # MODIFY: PG tests for duty restart persistence, unified wait+waiting_on, Desk SPA routes vs /admin* isolation
├── handback-resolve-ui.test.ts             # MODIFY: align open-case hidden Back-to-bot & Close-modal handback checkbox assertions with FR-006/FR-007 (preserving I4 resolved-case handback)
├── moderator-board.test.ts                 # MODIFY: align Telegram card omission of "No time limit" with FR-009 (preserving WhatsApp 24h window checks)
├── slice1-auth-reconcile-ui.test.ts        # MODIFY: align kill-switch trigger with 2-step #dkControlsDrawer flow per FR-004/FR-005 (preserving 401 & friendlyError checks)
└── slice1-nav-controls-foundation.test.ts  # CREATE (RED first): unit/UI tests for URL router/Back, Controls drawer confirm, Close+Handback, zero window.prompt, Now/Worker/History accordions, Task presets, browser alerts, poll preservation (EN & NL)

desk/
├── index.html                              # MODIFY: Controls button + drawer/modal containers, mobile tab labels
├── desk.js                                 # MODIFY: History API router, Controls drawer & 2-step kill-switch confirm, Close+Handback modal, inline Reason drawer, Now/Worker/History right panel, Task presets, unified Wait popover, Telegram window hiding, browser tab unread & chime
└── desk.css                                # MODIFY: Drawer/modal/popover styles, Now/Worker/History desktop & 390px phone accordion styles, 44px touch targets
```

**Structure Decision**: Strictly extends existing ENG-03 `src/desk/` and `desk/` modules with zero new runtime dependencies, zero `src/core/` or `contracts/` modifications, and zero `/admin` code changes (keeping `/admin` read-only invariant untouched).

## Complexity Tracking

No Constitution violations — table intentionally empty.
