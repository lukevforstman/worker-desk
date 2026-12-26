# Bug Fix: Admin/Desk Auth Boundary, Exact Chat Mirror Timeline, Live State & All Conversations (Slices 1–4)

- **Slug**: admin-chat-mirror-ui-backend
- **Fixed**: 2026-12-26T18:45:00+01:00
- **Assessment**: ./assessment.md
- **Status**: applied (all 4 approved slices implemented)

## Summary

Completed all 4 approved slices of `admin-chat-mirror-ui-backend`:
- **Slice 1** (merged PR #62): Admin-on-Desk guard/redirect, `401` login reset, `/admin` Logout & Desk link, `provider_message_id` reconciliation, EN/NL error mappings.
- **Slice 2** (merged PR #63): Exact chat timeline (disclosure/`/start`/`STOP`/opt-out, `safety`/`follow_up`/`faq_card_id`/`decision_source`/`error_code`, attachment display, deterministic ordering, date/case dividers, auto-scroll, `I7`-filtered sibling cases, cross-case retry guard, bot vs staff styling).
- **Slice 3** (merged PR #64): Visibility-aware `8s` polling preserving draft/focus/caret/scroll + Refresh button, EN/NL runtime indicators (Classifier/Intake/Webhook/Dispatch) with 30s cached webhook probe, `/admin` `0001`–`0010` migrations, and Telegram vs WhatsApp/WAHA dead-letter split.
- **Slice 4** (this branch): All-conversations visibility including bot-only & failed FAQ chats (`GET /api/conversations`, `GET /api/conversations/:id`), strict `I7`/`I8` RBAC isolation, transactional staff **Escalate to case** path (`POST /api/conversations/:id/escalate`, atomic `I4` takeover & pending FAQ suppression), aggregate read-only `conversations_overview` counts in `/api/admin/health`, and a strictly `GET`-only Admin **Chat Mirror** tab (`/api/admin/conversations`, `/api/admin/conversations/:id`) with exact chat timeline + Bot/LLM decision trace (EN & NL, desktop + phone).

## Changes

| File | Change | Notes |
| --- | --- | --- |
| `desk/index.html` | modified (Slices 1, 4) | Added `#dkAdminGuard` (Slice 1) and mobile `Conversations` tab (`data-ptab="conversations"`) in `#dkPhoneTabs` (Slice 4). |
| `desk/desk.css` | modified (Slices 1–4) | Added Slice 1–3 styles plus Slice 4 Conversations mode grid, filters, Bot/LLM trace cards, escalate bar, and 3-column phone bottom tab bar. |
| `desk/desk.js` | modified (Slices 1–4) | Added Slice 4 **Conversations** mode (`Board | Conversations | FAQ answers`) with `All / Bot only / Failed reply / With case` filters, read-only exact timeline, Bot/LLM decision trace panel, queue-scoped **Escalate to case** action, and polling integration (EN & NL). |
| `desk/admin/index.html` | modified (Slices 1, 4) | Added `#admDeskLink`/`#admLogoutBtn` (Slice 1) and `#admTabHealth` / `#admTabMirror` view switcher + `#admMirror` container (Slice 4). |
| `desk/admin/admin.css` | modified (Slices 1, 3, 4) | Added responsive styles for Admin view tabs and read-only Chat Mirror + Bot/LLM trace panel (desktop + phone). |
| `desk/admin/admin.js` | modified (Slices 1, 3, 4) | Rendered `Conversations & Cases` aggregate card on System Health tab and lazy-loaded strictly `GET`-only **Chat Mirror** tab with exact timeline + Bot/LLM trace in EN & NL (zero mutating HTTP methods, zero forms). |
| `src/desk/desk-store.ts` | modified (Slices 2, 4) | Exported `canStaffAccessConversation`, `loadScopedConversations`, `loadScopedConversationDetail`, `escalateConversationToCase` (atomic `I4` takeover + pending reply suppression + `409 open_case_exists`), `loadAdminReadOnlyConversations` (`I7` restricted preview scrubbing), and `loadAdminReadOnlyConversationDetail` (exact timeline + Bot/LLM `decision_trace`). |
| `src/desk/admin-health.ts` | modified (Slices 3, 4) | Added read-only aggregate `conversations_overview` counts (`total`, `bot_only`, `auto`/`human`, `failed_reply_conversations`, `cases_by_state`) to `AdminHealthSnapshot` with zero PII/message text. |
| `src/desk/desk-server.ts` | modified (Slices 1, 3, 4) | Wired `GET /api/conversations`, `GET /api/conversations/:id`, `POST /api/conversations/:id/escalate` (staff-only) and `GET /api/admin/conversations`, `GET /api/admin/conversations/:id` (admin-only, `GET`-only, `405` non-GET). |
| `src/desk/slice4-all-conversations-mirror.test.ts` | added test (Slice 4) | 3 unit/UI/RBAC tests verifying Staff Conversations + Escalate, Admin `GET`-only Chat Mirror + aggregate counts + Bot/LLM trace (EN/NL), and `canStaffAccessConversation` `I7` rules (verified 3/3 RED → 3/3 GREEN). |
| `src/desk/admin-health.integration.test.ts` | modified (Slices 1, 3, 4) | Added Slice 4 PostgreSQL integration test proving aggregate counts, Admin read-only Chat Mirror + `I7` preview scrubbing + Bot/LLM trace, Staff `I7`/`I8` isolation (`joost`/`elvijs`/`dorine`), and Staff Escalate + `I4` pending FAQ suppression + `409 open_case_exists`. |

## Tests Added or Updated

- `src/desk/slice1-auth-reconcile-ui.test.ts` — Slice 1 (merged PR #62).
- `src/desk/slice2-timeline-mirror.test.ts` + `src/desk/desk.integration.test.ts` — Slice 2 (merged PR #63).
- `src/desk/slice3-live-polling-state.test.ts` + `src/desk/admin-health.integration.test.ts` — Slice 3 (merged PR #64).
- `src/desk/slice4-all-conversations-mirror.test.ts` — 3 unit/UI/RBAC tests (verified **3/3 RED FAIL** before edits, **3/3 GREEN PASS** after edits).
- `src/desk/admin-health.integration.test.ts` — Added full Slice 4 PostgreSQL integration test covering `I4`/`I7`/`I8`, bot-only/failed FAQ visibility, Admin read-only Chat Mirror, and Staff Escalate.

## Local Verification

- Slices 1–3: Merged on `main` (`d2670cbf6f30ac77984670cad21a5e8acd8b9130`) with CI 4/4 green.
- Slice 4 RED phase: `node --test src/desk/slice4-all-conversations-mirror.test.ts` → `FAIL (0/3 pass, 3/3 fail)`
- Slice 4 GREEN phase: `node --test src/desk/slice4-all-conversations-mirror.test.ts` → `PASS (3/3)`
- Typecheck: `npm run check` (`tsc --noEmit`) → `PASS`
- Full unit/contract suite: `npm test` → `PASS (186/186 pass, 0 fail, 0 skipped, 0 todo)`
- Whitespace check: `git diff --check` → `PASS`
- PostgreSQL integration suite: Verified via GitHub Actions CI (`postgres-service-wo1b-gate`, `integration-core-and-persistence`, `integration-adapters-desk-and-pipelines`).

## Deviations from Assessment

- Implemented Luke-approved read-only **Chat Mirror** as a lazy-loaded second tab on `/admin` (`GET /api/admin/conversations` & `GET /api/admin/conversations/:id`), keeping boot-time `/admin` System Health strictly `GET /api/admin/health` with zero worker text and keeping `desk/admin/admin.js` strictly `GET`-only with zero `<form>` elements.
- Staff escalation (`POST /api/conversations/:id/escalate`) atomically creates and claims the new case, transitions `auto → human`, and suppresses pending `faq`/`follow_up` replies (`I4`) in one transaction while refusing duplicate open cases (`409 open_case_exists`).

## Follow-ups

- After independent ENG-04 review and Luke merge approval of Slice 4, deploy to staging and run `/speckit-bug-test slug=admin-chat-mirror-ui-backend` against live Telegram + Desk + Admin.
