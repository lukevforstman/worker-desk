# Bug Fix: Admin/Desk Auth Boundary, 401 Session Reset, Admin Logout, Reconcile Contract & EN/NL Errors (Slice 1)

- **Slug**: admin-chat-mirror-ui-backend
- **Fixed**: 2026-12-26T18:05:00+01:00
- **Assessment**: ./assessment.md
- **Status**: partial (Slice 1 of 4 applied; Slices 2–4 queued per Luke's approved order)

## Summary

Applied Slice 1 (`P0-4`, `P0-5`, `P2-1` error mappings) from the bug assessment: prevented Admin sessions on Staff Desk (`/`) from rendering a blank app shell or hitting `403 /api/cases`, redirected admin logins on `/` to `/admin`, added automatic `401 unauthenticated` session-expiry reset to login, added a **Worker Desk** link and server-backed **`POST /admin/logout`** button on `/admin` (keeping `admin.js` strictly `GET`-only), fixed unconfirmed-reply reconciliation (`"Mark as sent"`) to require and transmit `provider_message_id`, and mapped remaining server error codes cleanly in EN and NL.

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
| `src/desk/admin-health.integration.test.ts` | modified | Added PostgreSQL integration assertions for `/admin` header links and `POST /admin/logout` (`405`/`403`/`303`/`401` post-logout). |

## Tests Added or Updated

- `src/desk/slice1-auth-reconcile-ui.test.ts` — 6 unit/UI tests (verified **6/6 RED FAIL** before edits, **6/6 GREEN PASS** after edits).
- `src/desk/admin-health.integration.test.ts` — Verified `/admin` header links (`admDeskLink`, `admLogoutBtn`) and `POST /admin/logout` session invalidation in PostgreSQL CI.

## Local Verification

- RED phase: `node --test src/desk/slice1-auth-reconcile-ui.test.ts` → `FAIL (0/6 pass, 6/6 fail)`
- GREEN phase: `node --test src/desk/slice1-auth-reconcile-ui.test.ts` → `PASS (6/6)`
- Typecheck: `npm run check` (`tsc --noEmit`) → `PASS`
- Full unit/contract suite: `npm test` → `PASS (178/178 pass, 0 fail, 0 skipped, 0 todo)`
- Whitespace check: `git diff --check` → `PASS`
- PostgreSQL integration suite: Verified via GitHub Actions CI (`postgres-service-wo1b-gate`, `integration-core-and-persistence`, `integration-adapters-desk-and-pipelines`).

## Deviations from Assessment

- Used a standard HTML `<form method="post" action="/admin/logout">` in `desk/admin/index.html` + `POST /admin/logout` in `src/desk/desk-server.ts` instead of `fetch(..., { method: "POST" })` inside `desk/admin/admin.js`, preserving the existing security invariant that `desk/admin/admin.js` contains zero mutating HTTP methods.

## Follow-ups

- **Slice 2:** Exact chat mirror timeline (first-contact disclosure & `STOP` notices, `safety`/`follow_up`/`faq_card_id`/`error_code`/`source`, attachment rendering, deterministic ordering, date dividers, auto-scroll to latest, sibling-case links, cross-case Retry fix, Bot vs Staff styling).
- **Slice 3:** Visibility-aware polling + Refresh button on `/`, runtime Classifier/Intake/health indicators, `/admin` migrations `0001`–`0010`, and per-channel dead-letter split.
- **Slice 4:** Bot-handled (case-free) conversation visibility + Luke-approved read-only exact chat mirror in `/admin`.
