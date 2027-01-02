# Quickstart & Validation Guide: Spec 005 Unified Inbox & Read-Only Admin UX Overhaul

**Feature**: `specs/005-unified-inbox/`
**Base Revision**: `5b7521fe168f8a73acad13cc9ea615e622c0daa2` (`main`)
**Purpose**: Runnable end-to-end validation protocol for Slices `5A`, `5B`, and `5C` before independent `ENG-04` review and Luke approval. Synthetic data only — never use real worker data or production credentials.

---

## 1. Prerequisites

- Node.js 24 LTS (see `.nvmrc`), locked dependencies installed (`npm ci`).
- Docker / Testcontainers available for real PostgreSQL 18.7 integration tests (never database mocks).
- Classifier remains OFF in automated tests (`CLASSIFIER_MODE=off` / `fixed-test`); WhatsApp remains frozen (`meta_configured=false`).

## 2. Automated Verification Commands (Per Slice)

```powershell
# TypeScript strict check
npm run check

# Full unit + contract + PostgreSQL integration suite
npm test

# Whitespace / patch hygiene
git diff --check
```

### Targeted Slice Test Suites (Added RED-First During Implementation)
- **Slice 5A (`desk/inbox-logic.cjs` + flag/route tests)**:
  - Unit tests for `sortUnifiedQueue`, `computeConversationTruthStatus`, `formatSlaBadge`, `computeCertaintyTier`, `canApproveAiSuggestion`, `computeNextBestAction` (EN/NL, `NULL` confidence vs `< 0.85` veto vs `>= 0.85`, safety/sick/PII/non-EN/opt-out/WA-24h blocks).
  - HTTP route tests confirming `UNIFIED_INBOX_ENABLED=false` redirects `GET /inbox` → `/board` (`302`) and hides `/inbox` nav; `UNIFIED_INBOX_ENABLED=true` serves `200` on `/inbox` and `/inbox/:conversationId` while preserving `/board`, `/conversations`, `/faqs`, and `/admin`.
- **Slice 5B (Migration `0015` + RBAC + Concurrency PG Integration Tests)**:
  - Apply `0001`–`0015` → verify `GET /api/admin/health` reports `15/15` applied, `0` pending → run `0015.down.sql` → verify pre-0015 graceful degradation (`unread_for_actor: false`, `503 migration_pending` on writes) → reapply `0015.up.sql`.
  - Real PostgreSQL RBAC matrix (`joost`, `elvijs`, `dorine`, `admin`):
    - `elvijs` and `joost` calling `POST /api/conversations/<sup08_conv>/read` or `/ai-suggestion-action` → `403`/`404`, `0` rows inserted.
    - `admin` calling `/inbox`, `GET /api/cases`, `GET /api/faqs/gaps`, `POST /api/conversations/:id/read`, `POST /api/conversations/:id/ai-suggestion-action` → `403`.
    - `dorine` sees `SUP-08` with redacted transcript, `Approve` disabled, `0` `sick` rows in `GET /api/faqs/gaps`.
    - Hidden restricted open case (`visible_open_case_count === 0 && hidden_open_case_count > 0`) blocks handback with neutral non-leaking message.
  - Concurrent `409` claim-before-approve race: two operators click **Approve** simultaneously on an unclaimed open case → exactly `1` claim and `1` reply succeed; second receives `409` with `0` duplicate outbox rows.
  - Durable unread cursor + AI rejection persistence across reload/re-query (`last_read_at` monotonic `GREATEST`).
- **Slice 5C (Read-Only `/admin` + Keyboard/Presence + Full Storyboard)**:
  - Static & integration guard: `desk/admin/admin.js` has `0` `POST`/`PUT`/`PATCH`/`DELETE` calls; `/admin` Health & Chat Mirror render `Solved`/`Human`/`Bot only`/`Failed`/`Unknown` filters and plain-English AI traces + real `confidence`.
  - Headless Chromium captures for `SB-01`–`SB-10` across `1440x900`, `1024x768`, and `390x844` in EN & NL, light & dark themes, asserting `0 px` horizontal overflow (`scrollWidth <= clientWidth`), `0 px` right-inspector width shift across all 4 tabs, `>= 44px` mobile touch targets, and `0` `window.prompt()` references.

---

## 3. Manual Synthetic Walkthroughs (Journeys A–F)

1. **Rollback Proof (Journey F / `SB-01`)**:
   - Start local Desk server with `UNIFIED_INBOX_ENABLED=false`.
   - Confirm `/inbox` redirects cleanly to `/board`, top nav has no `Inbox` link, and `/board`, `/conversations`, `/faqs`, and `/admin` work identically to `5b7521f`.
2. **Unified Queue, Case Truth & AI Suggestion (Journey A / `SB-02`, `SB-04`, `SB-05`, `SB-06`)**:
   - Restart with `UNIFIED_INBOX_ENABLED=true`.
   - Sign in as `joost`, open `/inbox` at `1440x900`.
   - Verify queue sort order (`SUP-12` urgent → `unknown` delivery → overdue SLA → unread / `Needs staff` → waiting → bot-only → `Solved`).
   - Open pay-question case with `FAQ-PAY-DAY` trace (`confidence: 0.91`), verify Certainty Tier + `0.91` (and verify a `NULL` confidence row shows `—`, never a fake number), test **Edit** (no auto-send), **Reject** (persists across reload), and **Approve** (claims first if unclaimed, sends approved wording, updates inline status).
   - Click through `Worker` → `Case` → `AI` → `History` tabs and verify `0 px` horizontal shift.
3. **RBAC `SUP-08` & Hidden Open Case (Journey B / `SB-03`)**:
   - Sign in as `elvijs` and `joost`: verify `0` `SUP-08` items in queue, search, FAQ Gaps, and sibling history; confirm hidden open case notice reveals zero `SUP-08`/`sick` detail.
   - Sign in as `dorine`: verify `SUP-08` visible with redacted banner and AI **Approve** disabled.
4. **Solved, Takeover, Wait, Resolve & Handback (Journey D / `SB-04`, `SB-07`)**:
   - Filter `Solved` in `/inbox`, verify timestamped badge.
   - Open bot-only conversation → **Take over / Escalate** → **Wait (Worker)** preset → **Resume** → **Resolve** with unchecked `☐ Also hand back to bot` opt-in → confirm status returns to `Resolved · Bot answering`.
5. **FAQ Gaps & Read-Only `/admin` (Journey E / `SB-07`, `SB-10`)**:
   - Open **FAQ Gaps** drawer in `/inbox`, verify `I7`-scoped counts (`joost` sees `pay`, `elvijs`/`dorine` do not, `0` `sick`).
   - Sign in as `role: "admin"` at `/admin` (`1440x900` & `390x844`), verify KPI strip, `Solved`/`Human`/`Unknown` mirror filters, plain-English AI trace, and `403` on `/inbox` + staff APIs.
6. **Responsive & Bilingual Check (`SB-08`, `SB-09`)**:
   - Switch EN ↔ NL and Light ↔ Dark at `1440x900`, `1024x768`, and `390x844`; verify `0 px` overflow, Controls drawer closes phone menu, and live 8s polling preserves unsent composer draft and scroll offset.

---

## 4. Rollback Procedure (Production / Staging)

1. Set `UNIFIED_INBOX_ENABLED=false` in host `.env` (mode `600`).
2. Recreate `app` container (`docker compose up -d --force-recreate app`).
3. Verify `GET /inbox` redirects to `/board`, `GET /api/auth/me` reports `unified_inbox_enabled: false`, and all cases/replies/tasks/traces remain 100% intact. (Migration `0015` tables are additive and safe to leave in place or revert via `0015.down.sql`.)
