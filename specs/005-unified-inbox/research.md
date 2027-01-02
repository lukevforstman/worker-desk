# Research & Architecture Decisions: Spec 005 Unified Inbox & Read-Only Admin UX Overhaul

**Feature**: `specs/005-unified-inbox/`
**Base Revision**: `5b7521fe168f8a73acad13cc9ea615e622c0daa2` (`main`)
**Date**: 2027-01-02
**Inputs**: `specs/005-unified-inbox/spec.md`, `.specify/assessments/worker-desk-ux-control-llm-quality/` (`research.md`, `problem.md`, `concept.md`, `decision.md`), `contracts/states.md`, `docs/adr/ADR-001`–`003`, `STATE.md`, and verified `5b7521f` source files.

---

## Decision 1: Modular Zero-Build Frontend (`desk/inbox-logic.cjs` + `desk/inbox.js` + `desk/inbox.css`) Instead of Bloating `desk/desk.js`

- **Decision**: Keep `desk/desk.js` (`4,458` lines) minimal-touch (flag wiring, nav item when `UNIFIED_INBOX_ENABLED=true`, route branch in `parseDeskRoute`/`buildDeskPath`, and delegation hooks) and place all new Unified Inbox pure logic in `desk/inbox-logic.cjs` (served at `/inbox-logic.js`, matching the proven `desk/faq-gdpr-rules.cjs` → `/faq-gdpr-rules.js` pattern at `src/desk/desk-server.ts:1091`) plus UI rendering in `desk/inbox.js` and `desk/inbox.css`.
- **Rationale**:
  - Zero new frontend build pipeline (`ADR-003` minimal stack; preserves zero-build static serving in `desk-server.ts`).
  - Pure functions (`sortUnifiedQueue`, `formatSlaBadge`, `computeConversationTruthStatus`, `computeNextBestAction`, `computeCertaintyTier`, `canApproveAiSuggestion`) become directly importable in `node --test` without browser/DOM mocking.
  - Turning `UNIFIED_INBOX_ENABLED=false` leaves the existing `/board`, `/conversations`, `/cases/:id`, and `/faqs` code paths untouched for instant zero-risk rollback.
- **Alternatives considered**:
  - *Inline inside `desk/desk.js`*: Rejected — would push `desk.js` past 6,000+ lines, increase regression risk on existing `/board` & `/conversations`, and make unit testing queue sorting and certainty rules fragile.
  - *React/Vite rewrite (`ADR-003` historical note)*: Rejected per `.specify/assessments/worker-desk-ux-control-llm-quality/concept.md` Option C — weeks of migration risk with zero user value over modular vanilla assets.

---

## Decision 2: Single Runtime Rollback Flag (`UNIFIED_INBOX_ENABLED`, Default `false`)

- **Decision**: Gate both `/inbox` (plus `/inbox/:conversationId`) and the upgraded read-only `/admin` presentation behind one boolean environment variable `UNIFIED_INBOX_ENABLED` parsed by `parseUnifiedInboxEnabled(raw)` (strictly `true` only on `"true"` or `"1"`, default `false`). Expose `unified_inbox_enabled: boolean` in `GET /api/auth/me`, `GET /api/cases` runtime payload, and `GET /api/admin/health`.
- **Rationale**:
  - Complies with Constitution Principle IV (new UX/capabilities ship default-OFF until independently verified and approved by Luke).
  - When `false`: `desk-server.ts` redirects `GET /inbox` and `GET /inbox/*` (`302` to `/board`), `/inbox` nav item is not rendered, and `/admin` renders baseline `5b7521f` layout.
  - When `true`: `/inbox` appears as the primary first nav tab (`Inbox`), while `/` (Board), `/board`, `/conversations`, `/cases/:id`, and `/faqs` remain 100% reachable as parallel fallback routes.
- **Alternatives considered**:
  - *Replacing `/board` in place*: Rejected — violates Luke's explicit rollback-flag requirement and risks disrupting live Telegram phone testing.
  - *Separate flags for `/inbox` and `/admin`*: Rejected — unnecessary flag matrix complexity; one coherent UX toggle guarantees atomic rollout and rollback.

---

## Decision 3: Additive Reversible Migration `0015` Only in Slice 5B (Zero DB Changes in Slice 5A)

- **Decision**: Ship Slice 5A with **zero** database schema changes (client-session unread tracking + full reuse of `GET /api/cases`, `GET /api/conversations`, `GET /api/faqs`, `GET /api/faqs/gaps`, `GET /api/llm-status`). Add reversible `migrations/0015_unified_inbox_cursors_and_reviews.{up,down}.sql` in Slice 5B containing two strictly zero-PII tables:
  1. `desk_staff_read_cursors` — `(environment, actor, conversation_id, last_read_at)`
  2. `desk_ai_suggestion_reviews` — `(review_id, environment, conversation_id, case_id, trace_id, card_id, actor, action, reason_code, created_at)`
  Wire `0015` into `MIGRATION_TABLE_CHECKS` (`src/desk/admin-health.ts`) and `ensureAllBaseMigrations` (`src/vps-start.ts`), plus a `hasUnifiedInboxTables()` runtime probe so pre-0015 or rolled-back test databases degrade gracefully without `42P01` errors (mirroring `hasPrecisionTraceColumns()` at `src/core/ai/understanding-trace-store.ts:116`).
- **Rationale**:
  - Keeps applied migrations `0001`–`0014` 100% immutable (Constitution Principle II).
  - Enforces `I8` minimal data: strictly closed-enum `action` and `reason_code` columns — **zero** free-text note field where an operator could accidentally paste PII or raw worker messages.
  - Reversible `.down.sql` cleanly drops both tables without touching core persistence tables (`persistence_*`, `llm_understanding_traces`, `faq_cards`).
- **Alternatives considered**:
  - *Store read cursors / AI rejections in `localStorage` only*: Rejected for Slice 5B — switching between desktop and phone loses unread state and re-shows rejected AI suggestions.
  - *Reuse `case_events` for AI rejections*: Rejected — bot-only or shadow traces can have `case_id IS NULL`, and `case_events` requires a `case_id`.

---

## Decision 4: Honest Certainty Tier + Persisted Migration `0014` Veto-Only `confidence`

- **Decision**: Compute a deterministic plain-English **Certainty Tier** (`computeCertaintyTier(trace)`) from `llm_understanding_traces` (`reason_code`, `applied`, `confidence`, `correction_detected`, `risk_flags`, `needs_intake`, `card_id`), and show the real persisted `confidence` (`NUMERIC(4,3) NULL` from migration `0014`) strictly as secondary diagnostic text (e.g., `0.91`, or `—` when `NULL` on pre-0014 / deterministic rows). Never fabricate a number when `NULL`, and never let high `confidence` override safety/sick/complaint/PII/non-English/approved-card gates (`S06-DEC-01`).
- **Rationale**: Reconciles old Spec 005 `GAP-03` (written before migration `0014`) with live `5b7521f` reality while upholding zero hallucinated percentages and Luke's veto-only `< 0.85` rule.
- **Alternatives considered**:
  - *Hide `confidence` completely*: Rejected — operators and reviewers specifically benefit from seeing why a trace triggered `low_confidence` (`< 0.85`) vs high-certainty match.
  - *Show a percentage bar for every trace*: Rejected — misleading for deterministic rules or pre-0014 rows where `confidence IS NULL`.

---

## Decision 5: `I3` / `I4` Safe Orchestration for AI Suggestion `Approve / Edit / Reject / Human`

- **Decision**:
  - **Claimed case assigned to current operator** (and eligible: zero blocking risk flags, `confidence === null || confidence >= 0.85`, not opted out, WA 24h open, valid approved EN `card_id`): **Approve** sends exact approved FAQ wording via existing `POST /api/cases/:id/replies` (with deterministic `idempotency_key: "ai-approve:<trace_id>"`) and records `action="approved"` via `POST /api/conversations/:id/ai-suggestion-action`.
  - **Unclaimed open case** (eligible): **Approve** first calls `POST /api/cases/:id/claim` with `expected_version`. If `409` conflict occurs (another colleague claimed first), abort immediately with zero reply sent and refresh state; only after `200` claim does it send the reply and audit `approved`.
  - **Bot-only conversation (`open_case_count === 0`)**: **Approve** is withheld (preserving `I3` one owner and `I4` explicit takeover). Operator uses **Take over & Edit** or **Human** (`POST /api/conversations/:id/escalate`).
  - **Edit**: Loads exact approved FAQ text into the composer (zero auto-send); sending records `edited_and_sent`.
  - **Reject**: Prompts inline closed-enum reason chips (`wrong_card`, `needs_personal_check`, `outdated_faq`, `other` — zero `window.prompt`), posts `action="rejected"` to persist dismissal across reloads, sends zero worker message.
  - **Human**: Claims open case (`POST /api/cases/:id/claim`) or escalates bot-only conversation (`POST /api/conversations/:id/escalate`) and records `action="escalated_human"`.
- **Rationale**: Zero duplicate reply pipelines, preserves server-side `assignee === actor` guard (`src/desk/desk-store.ts:716`), prevents double-send via `idempotency_key`, and never bypasses `I4` takeover or `I7` RBAC.
- **Alternatives considered**:
  - *New backend endpoint that auto-claims and sends in one bypass call*: Rejected — duplicates existing tested `claimCaseWithTakeover` + `createStaffReply` guards and increases `I4`/concurrency surface unnecessarily.

---

## Decision 6: Conversation/Case Truth, `Solved`, Hidden Open Cases & FAQ Gaps Integration

- **Decision**:
  - Consume exact `5b7521f` truth fields from `loadScopedDeskState` (`desk-store.ts:1193`), `loadScopedCaseDetail` (`desk-store.ts:1636`), `loadScopedConversations` (`desk-store.ts:3022`), and `loadScopedFaqGaps` (`desk-store.ts:3330`):
    - Status truth: never label an unclaimed or human-handoff conversation `Bot answering`; show `Needs staff · Bot paused` when `open_case_count > 0 && state === "open"`, `Human` when claimed/waiting or `automation_state === "human"`, `Solved` badge when `has_solved_feedback === true`, and `Unknown` badge when an outbox reply (staff or bot-only `persistence_effects`) is in `unknown` state.
    - Handback truth: enable `Back to bot` only when `automation_state === "human" && open_case_count === 0`. When `visible_open_case_count === 0 && hidden_open_case_count > 0`, show disabled `Back to bot` with the neutral non-leaking restricted-team notice (`PR #87` — zero mention of `SUP-08` or `sick`).
    - FAQ Gaps: expose a scoped **FAQ Gaps** button/drawer in `/inbox` backed by `GET /api/faqs/gaps` (`excluded_restricted: true`, `pay` gated on `payroll`, null-case gaps gated on `intake`) with direct link to `/faqs`.
- **Rationale**: Eliminates the live confusion observed during Slice 6B/6C phone testing without duplicating a single SQL query or weakening `I7`.

---

## Decision 7: Read-Only `/admin` UX Overhaul (`GET`-Only Invariant Preserved)

- **Decision**: Behind `UNIFIED_INBOX_ENABLED`, enhance `desk/admin/index.html`, `desk/admin/admin.js`, and `desk/admin/admin.css` strictly as a read-only presentation upgrade over existing `GET /api/admin/health`, `GET /api/admin/conversations`, and `GET /api/admin/conversations/:id`:
  - **System Health** (`Systeemstatus`): top KPI status strip (Bot, PC Qwen Bridge `v2`/`qwen3:8b`, Webhook Pending, Dispatch/Dead-Letter Telegram vs WAHA, Migrations `14/14`→`15/15`, FAQ Sync `35/35`, WhatsApp Frozen) + clean scannable cards.
  - **Chat Mirror (Read-only)** (`Chatspiegel (Alleen-lezen)`): filter chips (`All`, `Solved`, `Human`, `Bot only`, `Failed`, `Unknown`), accurate status truth (`Needs staff · Bot paused` vs `Bot answering`), plain-English AI trace + real `confidence`/`correction_detected`, responsive `1440`/`1024`/`390` layout, EN/NL + light/dark parity.
  - Preserve existing static guard test (`src/desk/slice4-all-conversations-mirror.test.ts:429`: `/\b(?:POST|PUT|PATCH|DELETE)\b/.test(ADMIN_JS) === false`) and `403` on all staff `/api/*` and `/inbox`.
- **Rationale**: Delivers Luke's "moderator/admin 100x better" goal while honoring `DEC-04` and Constitution Principles III & IV with zero security boundary drift.

---

## Unresolved Items / Remaining Unknowns

None blocking `/speckit-plan` or `/speckit-tasks`. Real client SLA targets, production FAQ wording approval (`35/35` cards remain `synthetic=true`), WhatsApp Meta onboarding (frozen), and off-tab notifications remain tracked in `contracts/states.md` §7 and `STATE.md` outside Spec 005 scope.
