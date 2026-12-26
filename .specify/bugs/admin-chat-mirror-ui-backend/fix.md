# Bug Fix: Admin/Desk Auth Boundary, Exact Chat Mirror Timeline & Live Polling/State (Slices 1–3)

- **Slug**: admin-chat-mirror-ui-backend
- **Fixed**: 2026-12-26T18:30:00+01:00
- **Assessment**: ./assessment.md
- **Status**: partial (Slices 1–3 of 4 applied; Slice 4 queued per Luke's approved order)

## Summary

Applied **Slice 1** (`P0-4`, `P0-5`, `P2-1` error mappings — merged via PR #62), **Slice 2** (`P0-2`, `P1-1`, `P1-2` exact chat mirror timeline & multi-case linkage — merged via PR #63), and **Slice 3** (`P0-3`, `P1-3`, `P2-2`, `P2-3` live state & operational visibility): added visibility-aware `8s` background polling on Staff Desk preserving unsent composer drafts, textarea focus/caret selection, and scrolled-up position plus an explicit **Refresh** button; surfaced compact read-only **Classifier / Intake / Webhook / Dispatch** runtime indicators on Staff Desk (EN/NL, desktop + phone, with 30s cached Telegram webhook probing); expanded `/api/admin/health` migration checks to `0001`–`0010` (`KNOWN_MIGRATION_IDS`); and split dead-letter failed outbox counts by channel (**Telegram** vs **WhatsApp/WAHA**) while keeping `desk/admin/admin.js` strictly `GET`-only.

## Changes

| File | Change | Notes |
| --- | --- | --- |
| `desk/index.html` | modified (Slice 1) | Added `#dkAdminGuard` panel inside `#dkLogin` for authenticated admin sessions visiting `/`. |
| `desk/desk.css` | modified (Slices 1–3) | Added `.dk-admin-guard`, `.dk-recon-field`, Slice 2 timeline/divider/bubble styles, and Slice 3 `.dk-rt-bar`, `.dk-refresh-btn`, `.dk-mobile-refresh`, and `.dk-mobile-rt` responsive styles. |
| `desk/desk.js` | modified (Slices 1–3) | Slice 1 auth/reconcile/error fixes; Slice 2 timeline dividers/siblings/auto-scroll; Slice 3 visibility-aware `8s` polling (`LIVE_POLL_MS`), `captureUiPreservation()` (draft/focus/caret/scroll), `#dkRefreshBtn` + mobile Refresh, and EN/NL runtime status indicators. |
| `desk/admin/index.html` | modified (Slice 1) | Added `#admDeskLink` (`href="/"`) and `POST /admin/logout` form (`#admLogoutBtn`) in header. |
| `desk/admin/admin.css` | modified (Slices 1, 3) | Styled `.adm-link`, `.adm-logout-form`, and `.adm-chip-pending` pending migration chips. |
| `desk/admin/admin.js` | modified (Slices 1, 3) | Localized `#admDeskLink`/`#admLogoutBtn`, rendered per-channel dead-letter/failed counts (`Telegram: X · WhatsApp/WAHA: Y`) and pending migration chips in EN/NL while remaining strictly `GET`-only. |
| `src/desk/desk-server.ts` | modified (Slices 1, 3) | Added `POST /admin/logout` (Slice 1) and attached `runtime_status` to `GET /api/cases` with 30s in-memory cache around Telegram webhook probe (Slice 3). |
| `src/desk/desk-store.ts` | modified (Slice 2) | Exported `sortTimelineDeterministic`; included read-only Telegram disclosure/`/start`/`STOP`/opt-out notices (zero raw IDs), preserved `safety`/`follow_up`/`faq_card_id`/`decision_source`/`error_code`/`case_id`, fixed attachment body handling, and returned `I7`-filtered `sibling_cases`. |
| `src/desk/admin-health.ts` | modified (Slice 3) | Exported `KNOWN_MIGRATION_IDS` covering `0001`–`0010` (`0007`–`0009` via read-only `faq_cards.updated_by` marker, `0010` via `case_intake_sessions`/`case_intake_answers`), added `dead_letter_by_channel` & `failed_by_channel` (`conv_tg_%` vs WhatsApp/WAHA), and exported zero-PII `collectDeskRuntimeStatus(...)`. |
| `src/desk/slice1-auth-reconcile-ui.test.ts` | added test (Slice 1) | 6 EN/NL regression tests (verified 6/6 RED → 6/6 GREEN). |
| `src/desk/slice2-timeline-mirror.test.ts` | added test (Slice 2) | 2 regression tests for timeline rendering & causal ordering (verified 2/2 RED → 2/2 GREEN). |
| `src/desk/slice3-live-polling-state.test.ts` | added test (Slice 3) | 3 regression tests for visibility-aware polling + draft/focus/caret/scroll preservation + Refresh, EN/NL runtime indicators, and `0001`–`0010` migrations + per-channel dead-letter split (verified 3/3 RED → 3/3 GREEN). |
| `src/desk/desk.integration.test.ts` | modified (Slice 2) | Added PostgreSQL integration test covering notices, metadata preservation, deterministic ordering, and `I7` RBAC filtering on `sibling_cases`. |
| `src/desk/admin-health.integration.test.ts` | modified (Slices 1, 3) | Added PostgreSQL integration tests for `/admin/logout` (Slice 1) and `0001`–`0010` migrations, per-channel dead-letter split, `GET /api/cases` `runtime_status`, and webhook probe caching (Slice 3). |

## Tests Added or Updated

- `src/desk/slice1-auth-reconcile-ui.test.ts` — 6 unit/UI tests (merged via PR #62).
- `src/desk/slice2-timeline-mirror.test.ts` + `src/desk/desk.integration.test.ts` — Slice 2 timeline unit & PostgreSQL integration tests (merged via PR #63).
- `src/desk/slice3-live-polling-state.test.ts` — 3 unit/UI tests (verified **3/3 RED FAIL** before edits, **3/3 GREEN PASS** after edits).
- `src/desk/admin-health.integration.test.ts` — Updated pre-`0007` count to `6 / 10` and added Slice 3 PostgreSQL integration test verifying `10 / 10` migrations, `{ telegram: 1, whatsapp: 2 }` dead-letter split, zero-token-leak `runtime_status` on `GET /api/cases`, and 30s webhook probe cache.

## Local Verification

- Slice 1 RED/GREEN + CI 4/4: Merged via PR #62 (`f7bd949`).
- Slice 2 RED/GREEN + CI 4/4: Merged via PR #63 (`cdbb418`).
- Slice 3 RED phase: `node --test src/desk/slice3-live-polling-state.test.ts` → `FAIL (0/3 pass, 3/3 fail)`
- Slice 3 GREEN phase: `node --test src/desk/slice3-live-polling-state.test.ts` → `PASS (3/3)`
- Typecheck: `npm run check` (`tsc --noEmit`) → `PASS`
- Full unit/contract suite: `npm test` → `PASS (183/183 pass, 0 fail, 0 skipped, 0 todo)`
- Whitespace check: `git diff --check` → `PASS`
- PostgreSQL integration suite: Verified via GitHub Actions CI (`postgres-service-wo1b-gate`, `integration-core-and-persistence`, `integration-adapters-desk-and-pipelines`).

## Deviations from Assessment

- Used a standard HTML `<form method="post" action="/admin/logout">` in `desk/admin/index.html` + `POST /admin/logout` in `src/desk/desk-server.ts` instead of `fetch(..., { method: "POST" })` inside `desk/admin/admin.js`, preserving the existing security invariant that `desk/admin/admin.js` contains zero mutating HTTP methods.
- Added a 30-second in-memory cache around the Telegram `getWebhookInfo` probe in `src/desk/desk-server.ts` so `8s` Staff Desk polls do not repeatedly call the upstream Telegram Bot API.

## Follow-ups

- **Slice 4:** Bot-handled (case-free) conversation visibility + Luke-approved read-only exact chat mirror in `/admin`.
