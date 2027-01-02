# Implementation Plan: Spec 005 Unified Inbox & Read-Only Admin UX Overhaul (`/inbox` + Read-Only `/admin`)

**Branch**: `spec/005-unified-inbox` | **Date**: 2027-01-02 | **Spec**: [spec.md](./spec.md)
**Base Revision**: `5b7521fe168f8a73acad13cc9ea615e622c0daa2` (`main`, post-PR #87)
**Status**: Draft — Plan Only (No `/speckit-tasks`, No Feature Code, No Deploy)

## Summary

Deliver a dramatically clearer, faster moderator and read-only admin workspace for Flextalent4U Worker Desk via a parallel **Unified Inbox** at `/inbox` (3-pane prioritised queue + centre conversation truth/inline status/Next-Best-Action/AI Suggestion `Approve · Edit · Reject · Human` + fixed-width 4-tab right inspector `Worker | Case | AI | History` + scoped **FAQ Gaps** access) and a matching **read-only `/admin` UX overhaul** — strictly behind a single default-OFF runtime rollback flag (`UNIFIED_INBOX_ENABLED=false`).

The architecture reuses 100% of existing `5b7521f` Staff Desk & Admin APIs, case lifecycle guards, `visible_open_case_count`/`hidden_open_case_count` handback truth, `has_solved_feedback`, `GET /api/faqs/gaps`, `unknown_replies` reconciliation, and redacted `llm_understanding_traces` (including migration `0014` veto-only `confidence` and `correction_detected`). Pure UI decision logic lives in a zero-DOM shared module (`desk/inbox-logic.cjs`, served at `/inbox-logic.js`) plus modular `desk/inbox.js`/`desk/inbox.css` so `desk/desk.js` stays clean and existing `/board`, `/conversations`, `/cases/:id`, `/faqs`, and `/admin` routes roll back instantaneously when `UNIFIED_INBOX_ENABLED=false`. Only Slice 5B introduces one small additive, reversible migration (`0015_unified_inbox_cursors_and_reviews`) for zero-PII per-operator read cursors and closed-enum AI suggestion review audits.

---

## Technical Context

**Language/Version**: TypeScript 5.x (strict, native type stripping) on Node.js 24 LTS (`.nvmrc`) for backend (`src/desk/`, `src/core/persistence/`); zero-build ES2022 vanilla JS/CSS + shared CommonJS/UMD helper (`desk/inbox-logic.cjs`) for Staff Desk & Admin UI.
**Primary Dependencies**: Existing repo dependencies only (`kysely`, `pg`, `node:http`, `node:crypto`, `node:test`) — **zero** new npm runtime packages or frontend build tools.
**Storage**: PostgreSQL 18.7 (`migrations/0001`–`0014` immutable + one additive reversible Migration `0015_unified_inbox_cursors_and_reviews` in Slice 5B for `desk_staff_read_cursors` and `desk_ai_suggestion_reviews`).
**Testing**: `npm run check` (`tsc --noEmit`), `npm test` (`node --test` unit + contract + real disposable PostgreSQL integration tests via Testcontainers), plus headless Chromium storyboard screenshots (`SB-01`–`SB-10` at `1440x900`, `1024x768`, `390x844`, EN/NL, light/dark).
**Target Platform**: Linux Docker staging VPS (`node:24-alpine` behind Caddy HTTPS) + modern desktop/tablet/mobile browsers (Chrome, Edge, Safari 390px phone).
**Project Type**: Single TypeScript/Node web service serving static Desk & Admin UIs alongside JSON HTTP APIs (`src/desk/desk-server.ts`).
**Performance Goals**: `0 px` horizontal width shift across all 4 right-inspector tabs (`SC-003`); `0 px` horizontal overflow at `1440x900`, `1024x768`, `390x844` (`SC-007`); `<= 3` clicks for routine triage (`SC-002`); 8-second visibility-aware polling preserves `100%` of unsent composer draft, focus, caret, and scroll position (`SC-008`); zero additional LLM calls on VPS.
**Constraints**: Default-OFF rollback flag (`UNIFIED_INBOX_ENABLED=false`); zero changes to classifier, PC Qwen daemon (`qwen3:8b`), intake state machine (`OD-2`/`OD-3`), Telegram reply-keyboard UX, WhatsApp transport (frozen, `meta_configured=false`), or frozen `contracts/*.schema.json` v1.0; strict server-side `I7` RBAC (`SUP-08` zero leak); `/admin` strictly `GET`-only (`0` mutating HTTP calls in `desk/admin/admin.js`); public repo hygiene (`A17`, synthetic data only).
**Scale/Scope**: 3 independently shippable Draft PR slices (`5A` Easy, `5B` Medium, `5C` Hard), ~250–450 LOC core per slice, serving Flextalent4U small-team staging operators (`joost`, `elvijs`, `dorine`) and dedicated read-only admin (`role: "admin"`).

---

## Constitution Check

*GATE: Evaluated Pre-Design and Re-Verified Post-Design against `.specify/memory/constitution.md` (v1.0.0).*

| Principle | Gate Requirement | Pre-Design Status | Post-Design Status & Evidence |
| --- | --- | :---: | --- |
| **I. Truth Order & Owner Authority** | Subordinate to Luke's decisions (`GO-002`, `DEC-01`–`05`, `S06-DEC-01`–`04`), `AGENTS.md`, `STATE.md`; honest evidence marks; no merge/deploy without Luke approval. | PASS | PASS — All `baac1db → 5b7521f` drift reconciled in `spec.md` Clarifications Session 2027-01-02; plan stops at Draft PR for independent `ENG-04` review. |
| **II. Frozen Contracts & Immutable Migrations** | `contracts/**` untouched; `migrations/0001`–`0014` immutable; new migration `0015` additive & reversible (`.up.sql`/`.down.sql`); `.env` & `package-lock.json` untouched. | PASS | PASS — Zero `contracts/**` edits; Slice 5A has zero DB changes; Slice 5B adds reversible `0015` with `MIGRATION_TABLE_CHECKS`, `ensureAllBaseMigrations`, and `hasUnifiedInboxTables()` pre-0015 guard. |
| **III. Safety, Privacy & GDPR (`I6`–`I9`)** | `SUP-12` urgent pinned first; `SUP-08` (`restricted_welfare`) & `SUP-02` (`payroll`) server-side isolated; zero PII/free-text in new tables/logs; public repo synthetic only. | PASS | PASS — `desk_staff_read_cursors` & `desk_ai_suggestion_reviews` store only opaque IDs, timestamps, and closed enums (`0` raw text); `POST /read` & `/ai-suggestion-action` enforce `canStaffAccessConversation`; hidden open cases use PR #87 non-leaking notice; FAQ Gaps reuses `loadScopedFaqGaps` (`excluded_restricted: true`). |
| **IV. Deterministic Fail-Closed Automation & Single Policy Source** | Zero duplicate policy/FAQ/GDPR copies; `I4` takeover wins; AI never invents policy or bypasses safety; default-OFF rollout flag. | PASS | PASS — `UNIFIED_INBOX_ENABLED=false` default; AI **Approve** reuses `claimCaseWithTakeover` (`409`-safe) + `createStaffReply` (exact approved EN card text, `idempotency_key`) and disables on any risk/veto/opt-out/WA-24h signal; zero classifier/intake/WhatsApp edits. |
| **V. Test-First Delivery & Independent Verification** | Small single-slice Draft PRs; RED→GREEN tests; real disposable PostgreSQL (zero DB mocks); `npm run check`, `npm test`, CI 4/4, `ENG-04` review `PASS`. | PASS | PASS — 3 ordered slices (`5A` → `5B` → `5C`), each with RED-first unit + real PG integration + storyboard screenshot gates (`SB-01`–`SB-10`). |

**Gate Result**: **PASS (0 violations — Complexity Tracking table not required).**

---

## Project Structure

### Documentation (this feature)

```text
specs/005-unified-inbox/
├── spec.md                  # Rebased & clarified specification (Session 2027-01-02, FR-001..FR-025)
├── checklists/
│   └── requirements.md      # Re-validated quality checklist (15/15 PASS)
├── plan.md                  # This file (/speckit-plan output)
├── research.md              # Phase 0 architecture & UX audit decisions
├── data-model.md            # Phase 1 entities & Migration 0015 DDL / probes
├── contracts/
│   └── interfaces.md        # Phase 1 HTTP, flag, pure-helper, EN/NL & /admin contracts
└── quickstart.md            # Phase 1 runnable validation & rollback guide
```

*(Note: `tasks.md` is intentionally NOT created here — generated only by `/speckit-tasks` after independent `ENG-04` review and Luke approval.)*

### Source Code (repository root — concrete files per slice)

```text
.env.example                                                  # [MODIFY 5A] Document UNIFIED_INBOX_ENABLED=false (name only)

migrations/
├── 0015_unified_inbox_cursors_and_reviews.up.sql             # [CREATE 5B] desk_staff_read_cursors + desk_ai_suggestion_reviews
└── 0015_unified_inbox_cursors_and_reviews.down.sql           # [CREATE 5B] Reversible DROP TABLE IF EXISTS

src/
├── core/
│   └── persistence/
│       └── database.ts                                       # [MODIFY 5B] Add Kysely table types for 0015 (zero any)
├── desk/
│   ├── desk-server.ts                                        # [MODIFY 5A, 5B] Flag parsing, /inbox SPA route & OFF 302 redirect,
│   │                                                         #   /inbox-logic.js serving, POST /read & /ai-suggestion-action
│   ├── desk-store.ts                                         # [MODIFY 5B] hasUnifiedInboxTables(), upsertReadCursor(),
│   │                                                         #   recordAiSuggestionReview(), enrich conversations/detail reads
│   ├── admin-health.ts                                       # [MODIFY 5A, 5B] Expose unified_inbox_enabled; add 0015 to MIGRATION_TABLE_CHECKS
│   ├── inbox-logic.test.ts                                   # [CREATE 5A] Unit tests for desk/inbox-logic.cjs (queue, SLA, NBA, certainty, approve)
│   ├── unified-inbox.integration.test.ts                     # [CREATE 5A, 5B] Real PG tests: flag ON/OFF, 0015 up/down, I7 SUP-08 RBAC, 409 approve
│   └── admin-ux-readonly.test.ts                             # [CREATE 5C] Read-only /admin upgrade guards (0 mutating methods, filters, EN/NL)
└── vps-start.ts                                              # [MODIFY 5B] Wire 0015 into ensureAllBaseMigrations()

desk/
├── index.html                                                # [MODIFY 5A] Load /inbox-logic.js, /inbox.js, /inbox.css; mount #dkInbox container
├── desk.js                                                   # [MODIFY 5A, 5B, 5C] Flag-gated Inbox nav item, parseDeskRoute/buildDeskPath /inbox,
│                                                             #   delegate render/poll/draft-preservation to window.WorkerDeskInbox
├── desk.css                                                  # [MODIFY 5A] Minimal nav/root tokens compatibility (zero regressions on /board)
├── inbox-logic.cjs                                           # [CREATE 5A] Pure deterministic queue sort, SLA, status truth, NBA, certainty, approve gate
├── inbox-logic.d.cts                                         # [CREATE 5A] Strict TypeScript declarations for desk/inbox-logic.cjs
├── inbox.js                                                  # [CREATE 5A, 5B, 5C] 3-pane Unified Inbox UI, AI Suggestion card, 4-tab inspector,
│                                                             #   FAQ Gaps drawer, keyboard triage, live presence banner
├── inbox.css                                                 # [CREATE 5A, 5C] Fixed-width 4-tab inspector, 1440/1024/390 responsive, light/dark
└── admin/
    ├── index.html                                            # [MODIFY 5C] Clean KPI strip + filter bar hooks (strictly read-only)
    ├── admin.js                                              # [MODIFY 5C] Flag-gated Health & Chat Mirror UX overhaul (0 POST/PUT/PATCH/DELETE)
    └── admin.css                                             # [MODIFY 5C] Scannable KPI cards, filter pills, 1440/1024/390 responsive, light/dark
```

**Structure Decision**: Reuse the existing single-service layout (`src/desk/` + `desk/` + `migrations/`) with a dedicated pure logic module (`desk/inbox-logic.cjs`) mirroring the already-proven `desk/faq-gdpr-rules.cjs` pattern (`desk-server.ts:1091`). This isolates all Unified Inbox UI and logic from `desk/desk.js` (`4,458` lines), guarantees zero regressions when `UNIFIED_INBOX_ENABLED=false`, and enables direct `node --test` coverage without adding any build toolchain.

---

## Slice-by-Slice Execution Architecture

### Slice 5A — Parallel `/inbox` Foundation, Queue Priority, Case Truth, Handback & FAQ Gaps (Easy — Zero DB Changes)
1. **Flag & Routing (`src/desk/desk-server.ts`, `src/desk/admin-health.ts`, `.env.example`)**:
   - Add `parseUnifiedInboxEnabled(env.UNIFIED_INBOX_ENABLED)` (default `false`).
   - Expose `unified_inbox_enabled` in `GET /api/auth/me`, `GET /api/cases` runtime status, and `GET /api/admin/health`.
   - When `false`: `GET /inbox` and `GET /inbox/*` return `302` → `/board`.
   - When `true`: allow `/inbox` and `/inbox/:conversationId` in `isDeskSpaRoute` (`desk-server.ts:1120`) and serve `/inbox-logic.js` from `desk/inbox-logic.cjs`.
2. **Pure Logic Module (`desk/inbox-logic.cjs` + `desk/inbox-logic.d.cts`)**:
   - Implement & unit-test: `sortUnifiedQueue`, `computeConversationTruthStatus`, `formatSlaBadge`, `computeCertaintyTier`, `canApproveAiSuggestion`, `computeNextBestAction` (full EN/NL dictionaries, zero DOM).
3. **Parallel 3-Pane UI (`desk/inbox.js`, `desk/inbox.css`, thin hooks in `desk/index.html` & `desk/desk.js`)**:
   - Left prioritised queue merging `GET /api/cases` + `GET /api/conversations` with filters (`All Active`, `Needs staff`, `Mine`, `Unassigned`, `Urgent / SLA`, `Waiting`, `Bot only`, `Solved`, `Resolved`), zero-leak search, and session-scoped unread dots (upgraded to durable DB cursors in 5B).
   - Centre pane: full `sortTimelineDeterministic` timeline (including reply-keyboard verbatim taps, `Solved` receipts, stale-choice notices, and inline staff + bot-only `unknown` reconcile), inline **Case & Conversation Truth bar** (`Needs staff · Bot paused` never `Bot answering`, `Back to bot` respecting `visible_open_case_count`/`hidden_open_case_count` non-leaking notice, `Resolve` with unchecked `☐ Also hand back to bot` opt-in, preset `Wait` chips with zero `window.prompt`), **Next-Best-Action** strip, and draft/scroll-preserving composer.
   - Right pane: fixed-width (`0 px` shift) 4-tab inspector (`Worker` | `Case` | `AI` | `History`) hiding WhatsApp 24h badges on Telegram (`conv_tg_*`), plus scoped **FAQ Gaps** drawer (`GET /api/faqs/gaps`, `I7` RBAC, zero `sick`) linking to `/faqs`.
   - Canonical EN/NL naming & lead-only Controls drawer (2-step Bot Kill Switch confirm, closes phone menu); responsive `1440`/`1024`/`390` + light/dark themes.
4. **Gate**: `npm run check`, `npm test` (new unit + HTTP route/flag rollback tests), CI 4/4, `SB-01`/`SB-02`/`SB-04`/`SB-06`/`SB-07`/`SB-08`/`SB-09` synthetic captures, independent `ENG-04` review.

### Slice 5B — AI Suggestion `Approve / Edit / Reject / Human` + Migration `0015` Durable Unread & Review Audit (Medium)
1. **Additive Reversible Migration `0015` (`migrations/0015_*.sql`, `database.ts`, `admin-health.ts`, `vps-start.ts`)**:
   - Create `desk_staff_read_cursors` and `desk_ai_suggestion_reviews` (zero PII / zero free-text columns).
   - Register `0015_unified_inbox_cursors_and_reviews` in `MIGRATION_TABLE_CHECKS` and `ensureAllBaseMigrations`.
   - Add `hasUnifiedInboxTables(db)` guard so pre-0015 or down-migrated DBs degrade gracefully.
2. **Backend Endpoints & Enriched Reads (`src/desk/desk-store.ts`, `src/desk/desk-server.ts`)**:
   - `POST /api/conversations/:id/read` (monotonic `GREATEST` cursor upsert, `I7` RBAC).
   - `POST /api/conversations/:id/ai-suggestion-action` (closed-enum `action` & `reason_code`, server-derived `card_id` from verified `trace_id`, `I7` RBAC).
   - Enrich `GET /api/conversations` (`last_read_at`, `unread_for_actor`, `has_unknown_reply`) and `GET /api/conversations/:id` / `GET /api/cases/:id` / `GET /api/admin/conversations/:id` (`ai_suggestion_reviews`).
3. **AI Suggestion Card & `AI` Inspector Tab (`desk/inbox.js`)**:
   - Plain-English **What AI understood**, **Source** (`card_id` + exact approved EN card preview from `GET /api/faqs`), **Certainty Tier** + real persisted `confidence` (`—` when null), and **Approve / Edit / Reject / Human**:
     - **Approve**: claimed case → `POST /api/cases/:id/replies` (`idempotency_key: "ai-approve:<trace_id>"`) + audit `approved`; unclaimed open case → `POST /api/cases/:id/claim` (`expected_version`, abort cleanly on `409` with zero send) then send + audit; bot-only → withheld (use `Take over & Edit / Human`).
     - **Edit**: fills composer without auto-sending; **Reject**: inline closed-enum reason chips, persisted dismissal across reload; **Human**: claim/escalate + audit `escalated_human`.
     - Risk/veto/opt-out/WA-24h guard strictly disables **Approve**.
4. **Gate**: Real PostgreSQL 18.7 integration tests (`0015` up/down/reapply, `SUP-08` zero-leak RBAC matrix `joost`/`elvijs`/`dorine`/`admin`, concurrent `409` claim-before-approve race, durable unread & rejection reload), `SB-03`/`SB-05` captures, CI 4/4, independent `ENG-04` review.

### Slice 5C — Read-Only `/admin` UX Overhaul, Keyboard Triage, Live Presence & Full Storyboard (Hard)
1. **Read-Only `/admin` UX Overhaul (`desk/admin/index.html`, `desk/admin/admin.js`, `desk/admin/admin.css`)**:
   - Flag-gated (`deploy.unified_inbox_enabled`): upgraded top KPI strip (Bot, PC Bridge `v2`/`qwen3:8b`, Webhook Pending, Dispatch/Dead-Letter Telegram vs WAHA, Migrations `15/15`, FAQ Sync `35/35`, WhatsApp Frozen), grouped scannable health cards, and upgraded **Chat Mirror (Read-only)** with filter chips (`All`, `Solved`, `Human`, `Bot only`, `Failed`, `Unknown`), accurate status truth (`Needs staff · Bot paused` vs `Bot answering`), plain-English AI trace + real `confidence`/`correction_detected`, EN/NL + light/dark + `1440`/`1024`/`390`.
   - Zero mutating HTTP calls in `desk/admin/admin.js` (verified by static regex test + server `403` integration tests).
2. **Keyboard Productivity & Collision Hardening (`desk/inbox.js`)**:
   - Keyboard shortcuts (`j`/`k` queue nav, `c` claim, `r` focus reply, `n` focus note, `Ctrl+K` command palette, `Esc` close popovers/drawers — safely disabled while typing in inputs/textareas).
   - Live colleague presence banner (`POST /api/cases/:id/presence`) inside inline chat header + localized `409` optimistic-lock conflict refresh UX.
3. **Gate**: Full `SB-01`–`SB-10` headless Chromium storyboard verification (`1440x900`, `1024x768`, `390x844`, EN/NL, light/dark, `0 px` overflow, `0 px` inspector shift, `>= 44px` phone touch targets, `0` `window.prompt`), CI 4/4, independent `ENG-04` review.

---

## Rollback & Risk Mitigation

| Risk | Mitigation | Proof Required |
| --- | --- | --- |
| Regression on live `/board`, `/conversations`, `/faqs`, or `/admin` | `UNIFIED_INBOX_ENABLED=false` default; `/inbox` code isolated in `desk/inbox*.{cjs,js,css}`; instant `302` rollback to `/board`. | `SB-01` + existing `npm test` suite passes unchanged with flag OFF and ON. |
| `SUP-08` (`restricted_welfare`) leak via queue, search, read cursor, AI review, FAQ gaps, or hidden handback | Server-side `canStaffAccessConversation` (`I7`) on all reads & new writes; `loadScopedFaqGaps` excludes `sick`/`restricted_welfare`; PR #87 neutral hidden-open-case notice. | Real PG RBAC matrix (`joost`/`elvijs`/`dorine`/`admin`) in `unified-inbox.integration.test.ts`. |
| Duplicate reply or race when two staff click AI **Approve** | Claim-first with `expected_version` (`409` aborts before send) + deterministic `idempotency_key` (`ai-approve:<trace_id>`) enforced under `FOR UPDATE` in `createStaffReply`. | Concurrent `409` PG integration test proving `1` reply max. |
| `/admin` accidentally gains mutation controls | Strict static regex test (`0` `POST`/`PUT`/`PATCH`/`DELETE` in `desk/admin/admin.js`) + server `403` on all staff `/api/*` and `/inbox`. | `admin-ux-readonly.test.ts` + existing `slice4-all-conversations-mirror.test.ts`. |
| Stale or misleading AI confidence shown to staff | Deterministic plain-English Certainty Tier primary; real `0014` `confidence` secondary (`—` when `NULL`, never fabricated); `< 0.85` / risk flags disable **Approve**. | Exhaustive unit tests in `src/desk/inbox-logic.test.ts`. |
| Migration `0015` breaks older partial DBs or rollback | `hasUnifiedInboxTables()` runtime probe + reversible `0015.down.sql` + `MIGRATION_TABLE_CHECKS` + `ensureAllBaseMigrations`. | PG `0015` up → health `15/15` → down → degraded check → reapply test. |

---

## Next Steps (After This Draft PR)

1. Independent `ENG-04` read-only review of rebased Draft PR #82 (`spec.md`, `checklists/requirements.md`, `plan.md`, `research.md`, `data-model.md`, `contracts/interfaces.md`, `quickstart.md`) against `main` `5b7521fe168f8a73acad13cc9ea615e622c0daa2`.
2. Luke approval of Spec + Plan.
3. Run `/speckit-tasks` for Spec 005 (`tasks.md`, slice-ordered `5A → 5B → 5C`), then implement Slice 5A first in its own Draft PR.
