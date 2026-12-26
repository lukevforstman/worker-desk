# Bug Fix: Admin/Desk Auth Boundary, Reconcile & Exact Chat Mirror Timeline (Slices 1–2)

- **Slug**: admin-chat-mirror-ui-backend
- **Fixed**: 2026-12-26T18:18:00+01:00
- **Assessment**: ./assessment.md
- **Status**: partial (Slices 1–2 of 4 applied; Slices 3–4 queued per Luke's approved order)

## Summary

Applied **Slice 1** (`P0-4`, `P0-5`, `P2-1` error mappings — merged on `main` via PR #62) and **Slice 2** (`P0-2`, `P1-1`, `P1-2` exact chat mirror timeline & multi-case linkage): surfaced first-contact disclosures, `/start`, and `STOP` opt-out notices in `loadScopedCaseDetail`, preserved `safety`/`follow_up`/`faq_card_id`/`decision_source`/`error_code`, fixed attachment display (`attachment_present: true`), added deterministic causal timeline ordering (`sortTimelineDeterministic`), rendered date & case dividers, clickable `I7`-filtered sibling-case links, cross-case Retry guard, distinct Bot vs Staff bubble styles, and auto-scroll to latest message.

## Changes

| File | Change | Notes |
| --- | --- | --- |
| `desk/index.html` | modified | Added `#dkAdminGuard` panel inside `#dkLogin` for authenticated admin sessions visiting `/`. |
| `desk/desk.css` | modified | Added minimal styles for `.dk-admin-guard` and `.dk-recon-field` / `.dk-recon-pmid`. |
| `desk/desk.js` | modified | Guarded admin role on boot/login (redirect to `/admin` on login; guard card with `/admin` link & logout on boot), handled `401` session expiry reset to login, added `provider_message_id` input + validation in `"Mark as sent"` reconciliation, and added EN/NL `friendlyError()` mappings (`unauthenticated`, `invalid_credentials`, `invalid_input`, `invalid_transition`, `invalid_assignee`, `invalid_outcome_code`, `template_unapproved`, `channel_not_supported`). |
| `desk/admin/index.html` | modified | Added `#admDeskLink` (`href="/"`) and `POST /admin/logout` form (`#admLogoutBtn`) in header. |
| `desk/admin/admin.css` | modified | Styled `.adm-link` and `.adm-logout-form` in `.adm-top-r`. |
| `desk/admin/admin.js` | modified | Localized `#admDeskLink` & `#admLogoutBtn` (EN/NL) and reloaded `/admin` on `401` while remaining strictly `GET`-only. |
| `src/desk/desk-server.ts` | modified | Added `POST /admin/logout` (role-checked: `405` non-POST, `403` staff, `303 Location: /admin` + `Max-Age=0` cookie clear for admin). |
| `src/desk/slice1-auth-reconcile-ui.test.ts` | added test | 6 EN/NL regression tests pinning admin-on-desk guard/redirect, `401` login reset, reconcile `provider_message_id`, EN/NL error mappings, and `/admin` logout + GET-only `admin.js`. |
| `src/desk/admin-health.integration.test.ts` | modified (Slice 1) | Added PostgreSQL integration assertions for `/admin` header links and `POST /admin/logout` (`405`/`403`/`303`/`401` post-logout). |
| `src/desk/desk-store.ts` | modified (Slice 2) | Exported `sortTimelineDeterministic`; included read-only Telegram disclosure/`/start`/`STOP`/opt-out notices (zero raw IDs), preserved `safety`/`follow_up`/`faq_card_id`/`decision_source`/`error_code`/`case_id`, fixed attachment body handling, and returned `I7`-filtered `sibling_cases`. |
| `desk/desk.js` | modified (Slice 2) | Rendered date dividers, case dividers, clickable sibling-case switcher, distinct Bot vs Staff metadata pills & classes, localized attachment labels, cross-case Retry guard (`Open case to retry`), and auto-scroll to latest message (EN & NL). |
| `desk/desk.css` | modified (Slice 2) | Added distinct `.dk-b.bot`, `.dk-b.safety`, `.dk-b.start_command`/`.worker_command`, `.dk-date-sep`, `.dk-case-sep`, `.dk-siblings`, and phone responsive rules. |
| `src/desk/slice2-timeline-mirror.test.ts` | added test (Slice 2) | 2 regression tests (EN & NL UI + `sortTimelineDeterministic` causal ordering) — verified 2/2 RED FAIL before edits, 2/2 GREEN PASS after. |
| `src/desk/desk.integration.test.ts` | modified (Slice 2) | Added PostgreSQL integration test covering disclosure/`/start`/`STOP`/opt-out notices, `safety`/`follow_up`/`faq`/`error_code`/`decision_source`, attachment metadata, deterministic ordering, and `I7` RBAC filtering on `sibling_cases`. |

## Tests Added or Updated

- `src/desk/slice1-auth-reconcile-ui.test.ts` — 6 unit/UI tests (verified **6/6 RED FAIL** before edits, **6/6 GREEN PASS** after edits).
- `src/desk/admin-health.integration.test.ts` — Verified `/admin` header links (`admDeskLink`, `admLogoutBtn`) and `POST /admin/logout` session invalidation in PostgreSQL CI.

## Local Verification

- Slice 1 RED/GREEN + CI 4/4: Merged via PR #62 (`f7bd949`).
- Slice 2 RED phase: `node --test src/desk/slice2-timeline-mirror.test.ts` → `FAIL (0/2 pass, 2/2 fail)`
- Slice 2 GREEN phase: `node --test src/desk/slice2-timeline-mirror.test.ts` → `PASS (2/2)`
- Typecheck: `npm run check` (`tsc --noEmit`) → `PASS`
- Full unit/contract suite: `npm test` → `PASS (180/180 pass, 0 fail, 0 skipped, 0 todo)`
- Whitespace check: `git diff --check` → `PASS`
- PostgreSQL integration suite: Verified via GitHub Actions CI (`postgres-service-wo1b-gate`, `integration-core-and-persistence`, `integration-adapters-desk-and-pipelines`).

## Deviations from Assessment

- Used a standard HTML `<form method="post" action="/admin/logout">` in `desk/admin/index.html` + `POST /admin/logout` in `src/desk/desk-server.ts` instead of `fetch(..., { method: "POST" })` inside `desk/admin/admin.js`, preserving the existing security invariant that `desk/admin/admin.js` contains zero mutating HTTP methods.

## Follow-ups

- **Slice 3:** Visibility-aware polling + Refresh button on `/`, runtime Classifier/Intake/health indicators, `/admin` migrations `0001`–`0010`, and per-channel dead-letter split.
- **Slice 4:** Bot-handled (case-free) conversation visibility + Luke-approved read-only exact chat mirror in `/admin`.
