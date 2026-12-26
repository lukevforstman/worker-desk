# Bug Assessment: Admin/Desk Chat Mirror & UI-to-Backend Connection Gaps

- **Slug**: admin-chat-mirror-ui-backend
- **Created**: 2026-12-26T17:58:00+01:00
- **Source**: pasted text (Luke staging report on `2cb3eed`)
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

> Staging `2cb3eed`. Luke: exact chat does not mirror administrator, UI/UX not connected backend as should. Core first, no polish yet.
> Read-only audit live synthetic + code: worker inbound/outbound bot/staff messages, order/time/status, admin vs desk views, case/conversation linkage, refresh/realtime, errors, FAQ/intake/classifier state visibility.
> Prove each gap screenshot/API/DB redacted. Rank P0 core/P1/P2, fix slices. No code/deploy.

## Symptom

What a worker experiences in live Telegram (`@Techtalent4u_bot`) does not faithfully mirror what appears in Staff Desk (`/`) or Admin Health (`/admin`), and multiple core backend capabilities are either disconnected, silently dropped, or contract-mismatched in the UI:

1. **Missing chat messages & invisible conversations:** Bot-handled FAQ-only conversations (no case created) cannot be seen anywhere in `/` or `/admin`; first-contact disclosures, `/start` commands, and `STOP` opt-out confirmations never appear in the chat timeline.
2. **Stale, unsorted, un-scrolled, undated threads:** Staff Desk never auto-refreshes or polls for new worker messages/outbox delivery updates, has no Refresh button, opens multi-day threads scrolled to the oldest message at the top, and renders `HH:MM` only with zero date dividers or case boundaries across multi-case conversations.
3. **Broken Admin vs Desk boundary & broken API contracts:** Loading `/` with an Admin session produces a blank dead app shell (`403` on `/api/cases`); `/admin` has no Logout button, no conversation/case visibility, and reports `6/6` migrations instead of `10`; clicking **"Mark as sent"** on unconfirmed replies always fails `400 invalid_input` because the UI omits `provider_message_id`; `401 unauthenticated` after restarts falls back to generic `"Something went wrong. Please try again."`.

## Live Staging Read-Only Evidence (Redacted, `2cb3eed965f8f96e0cfcf54e023321ed987c2d5d`)

All live probes on `srv2175850` (`https://desk.2-24-145-11.sslip.io/`) were strictly read-only, with zero mutations and zero raw worker text/PII/tokens collected.

### A. Staging DB Conversation vs Desk Case Visibility (`VERIFIED`)

| Conv prefix | Automation | Disclosed | Inbound events (`persistence_events`) | `desk_telegram_updates` | `desk_transcripts` | Bot reply effects | Cases (`persistence_cases`) | Visible in `/`? | Visible in `/admin`? |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `conv_tg_54c871` | `auto` (v2) | `delivered` (`en`) | 16 (+1 staff trigger) | 25 (incl. 9 `start`) | 16 | 1 (`acknowledgment`, `accepted`) + 1 `staff_reply` (`accepted`) | 2 (Case 1 `resolved`, Case 2 `open`) | Partial (missing disclosure + 9 `/start`; both cases duplicate 18-item timeline) | No |
| `conv_tg_e7a75f` | `human` (v1) | `delivered` (`en`) | 1 | 1 | 1 | 0 | 1 (`open`) | Partial (missing disclosure) | No |
| `conv_waha_5ba9` | `human` (v1) | `false` | 1 (+2 staff triggers) | N/A | 2 | 1 (`acknowledgment`, `failed` 422) + 2 `staff_reply` (`failed` 422) | 1 (`open`, `payroll`) | Partial | No |
| `conv_tg_b0e7c6` | `auto` (v0) | `unknown` (`en`) | 1 | 1 | 1 | 1 (`faq` `FAQ-PAYSLIP-LOCATION`, **`failed` 400**) | **0** | **NO (100% invisible)** | **NO** |
| `conv_waha_2aed` | `auto` (v0) | `false` | 3 | N/A | 3 | 3 (`faq`, **`failed` 422**) | **0** | **NO (100% invisible)** | **NO** |

### B. Live Staging API Redacted Probes (`VERIFIED`)

1. **Staff Desk `GET /api/cases` (as `joost`):** returned `200`, `total_returned: 4` cases across only **3** conversations (`conv_tg_54c871` ×2, `conv_tg_e7a75f` ×1, `conv_waha_5ba9` ×1). Confirmed **0** visibility of FAQ-only conversations (`conv_tg_b0e7c6`, `conv_waha_2aed`).
2. **Staff Desk `GET /api/cases/<case_id>` on `conv_tg_54c871` (both Case 1 `d8fd1e16` and Case 2 `9dc4121b`):** both returned the exact same `timeline_len: 18` items (16 `worker`, 1 `staff_reply` `accepted`, 1 `acknowledgment` `accepted` at `2026-12-26T16:32:41.144Z`, `body_len: 108`), **0** first-contact disclosure items despite `first_contact_disclosed_at` being set, and `audits_len: 8` (unused by UI).
3. **Admin session on Desk API:** `POST /api/auth/login` with admin credentials returned `200` (setting `wd_desk_session`), then `GET /api/cases` returned **`403 {"error":"forbidden"}`** and `GET /api/faqs` returned **`403 {"error":"forbidden"}`**.
4. **Admin `GET /api/admin/health`:** returned `200` with `migrations: { total: 6, applied_count: 6, pending_count: 0 }` (`0001`–`0006` only; omits `0007`–`0010`), `dispatch.dead_letter_failed_count: 7` (6 WAHA + 1 Telegram mixed with no channel split), and zero conversation/case counts.

### C. Synthetic UI Proof Screenshots (`VERIFIED` against exact `2cb3eed` `desk/` & `desk/admin/`)

Captured locally with synthetic fixtures (zero real worker data):
- `audit-1-admin-on-desk-blank-shell.png`: Admin session loading `/` hides `#dkLogin` and reveals an empty `#dkApp` (`listHtmlLen: 0`, `sideHtmlLen: 0`).
- `audit-2-chat-mirror-gaps.png`: Multi-day/multi-case Telegram thread shows zero first-contact disclosure, zero date dividers (`HH:MM` only), thread scrolled to top (hiding newest Dec 26 bot reply below the fold), attachment rendered as `"[Protected transcript unavailable]"`, failed FAQ bubble missing `faq_card_id`/error reason/retry, and no Refresh or Classifier/Intake status.
- `audit-3-reconcile-400-contract-bug.png`: Clicking **"Mark as sent"** on an unconfirmed reply fires `POST /api/replies/:id/reconcile` without `provider_message_id` → `400 invalid_input` → `"Something went wrong. Please try again."`.
- `audit-4-admin-health-gaps.png`: `/admin` shows `Applied 6 / 6` (missing `0007`–`0010`), `Dead-letter (failed) 7` without channel breakdown, no Logout button, no Desk link, and zero conversation/case visibility.

## Reproduction

1. **Invisible FAQ-only chat (P0-1):** Have a worker ask a matching English FAQ on Telegram (e.g. payslip location) while Bot is On and conversation is in `auto`. Open `/` and `/admin`. Neither screen lists the conversation or the bot's reply (even if delivery failed with HTTP `400`).
2. **Missing disclosure & `/start` (P0-2):** Start a new Telegram chat (`/start` + first message). Telegram delivers `TELEGRAM_DISCLOSURE_TEXT`. Open the created case in `/`: the disclosure message does not appear in the chat thread.
3. **No live refresh & wrong scroll position (P0-3 / P1-1):** Open an existing multi-day case in `/`. Send a new Telegram message from the worker. Wait 60+ seconds without reloading: the new worker message and bot acknowledgment never appear in `/`. Reload and re-open: the thread opens scrolled to the oldest message at the top with `HH:MM` only and no date dividers.
4. **Admin blank shell on `/` (P0-4):** Sign in at `/admin` with admin credentials, then navigate to `/` in the same browser. `/api/auth/me` returns `200`, `/api/cases` returns `403`, and `/` renders an empty dead app shell.
5. **Broken reconciliation contract (P0-5):** With an `unknown` staff reply in `unknown_replies`, open `"Unconfirmed messages to check"` and click **"Mark as sent"**. Server returns `400 {"error":"invalid_input"}` and banner displays `"Something went wrong. Please try again."`.

## Suspected Code Paths

- `src/desk/desk-store.ts:897-905` — `loadScopedDeskState` queries only `persistence_cases`; bot-only conversations (`persistence_conversations` with 0 cases) are never returned.
- `src/adapter/telegram/telegram-ingress.ts:361-428,530-657` — `sendBotNotice` delivers first-contact disclosure and `STOP` confirmation outside `persistence_effects`; `/start` writes only `desk_telegram_updates` (`effect_kind='start'`).
- `src/desk/desk-store.ts:1430-1505` — `loadScopedCaseDetail` omits disclosures/opt-out notices, collapses `safety` and `follow_up` reply kinds into `"acknowledgment"` (line 1473), uses `ev.envelope.received_at` instead of `provider_timestamp` with no deterministic sort tiebreaker (line 1463, 1502), leaves attachment events with `text_ref: null` as `"[Protected transcript unavailable]"` (line 1465), drops `error_code`/`decision.source` from system replies, and mixes conversation-wide messages with `case_id`-only internal notes without case boundary metadata or sibling case links.
- `desk/desk.js:763-777` — `startPresenceHeartbeat()` only heartbeats `/presence` every 25s; zero polling/SSE for `/api/cases` or `/api/cases/:id`, and zero manual Refresh button.
- `desk/desk.js:892-899,2108-2116,2416` & `src/desk/desk-server.ts:154-246` — Admin login succeeds on `/api/auth/login` and `/api/auth/me` (`200`), then fails `403` on `/api/cases`, leaving `#dkLogin` hidden and `#dkApp` blank.
- `desk/admin/index.html:1-39` & `desk/admin/admin.js:535-555` — `/admin` has no Logout button, no link to `/`, no auto-refresh, and no conversation/case summary.
- `desk/desk.js:2284` vs `src/desk/desk-store.ts:775-781` — `"Mark as sent"` omits `provider_message_id` while `reconcileUnknownReply` requires it (`400 invalid_input`).
- `desk/desk.js:1805-1820` & `desk/desk.css:362-369` — Timeline renders `timeOf(m.at)` (no date/day separators), never auto-scrolls `.dk-conv` to bottom (0 matches for `scrollTop`/`scrollIntoView`/`scrollTo`), ignores `faq_card_id`/`attachment_present`/`provider_message_id`/`audits`, styles `faq`/`acknowledgment`/`staff_reply` identically, and binds Retry to the currently open `k.case_id` even if the failed `staff_reply` belongs to a sibling case (`desk/desk.js:1814,2289`).
- `src/desk/admin-health.ts:137-144` — `MIGRATION_TABLE_CHECKS` is hardcoded to 6 entries (`0001`–`0006`), hiding migrations `0007`–`0010` from the Migrations card.
- `src/desk/desk-server.ts:138` & `desk/desk.js:641-671` — In-memory session map wipes on restart; `friendlyError()` does not map `unauthenticated` (`401`), `invalid_input`, `invalid_transition`, `template_unapproved`, or `channel_not_supported`, falling back to `"Something went wrong. Please try again."`.

## Root Cause Hypothesis

**Confidence: high.** The backend persistence layer (`persistence_events`, `persistence_decisions`, `persistence_effects`, `desk_telegram_routes`, `desk_telegram_updates`, `case_intake_sessions`, `persistence_audit_log`) evolved across WO-1 through Spec Kit 001 and PR #61, while the UI layer (`desk/desk.js`, `desk/admin/admin.js`) and Desk read models (`src/desk/desk-store.ts`, `src/desk/admin-health.ts`) remained case-centric, pull-on-click only, and partially wired. Consequently: (a) non-case bot conversations and direct Telegram bot notices have no Desk read model; (b) Staff Desk never refreshes live state or scrolls to latest messages; (c) role boundaries between `/` and `/admin` fail ungracefully; and (d) several API fields and error codes were never connected end-to-end.

## Ranked Gap Matrix (P0 Core / P1 / P2)

| Rank | ID | Area | Gap (Verified) |
| --- | --- | --- | --- |
| **P0** | **P0-1** | Bot-only chats | FAQ-only conversations (`cases_total = 0`, e.g. live `conv_tg_b0e7c6` with failed FAQ send & `conv_waha_2aed`) are 100% invisible in both `/` and `/admin`. |
| **P0** | **P0-2** | Chat mirror fidelity | First-contact disclosure (`TELEGRAM_DISCLOSURE_TEXT`), `/start`, and `STOP` confirmation never appear in `timeline[]`; worker sees messages in Telegram that do not exist in Desk. |
| **P0** | **P0-3** | Refresh / realtime | Zero auto-refresh/polling in `/` (only 25s presence POST) and zero Refresh button; new worker messages and 30s background outbox state changes stay invisible until F5. |
| **P0** | **P0-4** | Admin vs Desk auth & nav | Admin cookie on `/` breaks into a blank empty shell (`403` on `/api/cases`); `/admin` has no Logout button, no Desk link, and zero conversation/case visibility; `401` after restart shows generic error instead of login screen. |
| **P0** | **P0-5** | Broken API contract | `"Mark as sent"` reconciliation (`desk/desk.js:2284`) omits required `provider_message_id` → always `400 invalid_input`; `unknown_replies` ignores `unknown`/`failed` bot replies. |
| **P1** | **P1-1** | Multi-case timeline & order | No date dividers (`HH:MM` only across 12-day live chat), opens scrolled to oldest message at top, no case dividers or sibling-case links, inconsistent note scoping, `received_at` vs `provider_timestamp` with no tiebreaker, cross-case Retry fails `409`. |
| **P1** | **P1-2** | Bot reply & attachment rendering | `safety` & `follow_up` collapsed to `"acknowledgment"`; `faq_card_id`, `decision.source`, `error_code` dropped; attachments show `"[Protected transcript unavailable]"` while ignoring `attachment_present: true`; bot vs staff bubbles visually identical. |
| **P1** | **P1-3** | State visibility (FAQ/Intake/Classifier/Migrations) | `/` hides Classifier mode, Intake ON/OFF, webhook/dispatch errors; `/admin` hardcodes `6/6` migrations (missing `0007`–`0010`) and mixes WAHA/Telegram dead-letter counts (`7`) with no channel split. |
| **P2** | **P2-1** | Error mapping & dead payloads | `friendlyError()` misses `401`/`invalid_input`/`invalid_transition`/`template_unapproved`/`channel_not_supported`; backend computes unused `audits`, `triage_counts`, `task_desk_groups`, `pending_auto_reply`, `queue`, `sup_id` every request. |
| **P2** | **P2-2** | Admin conversation audit & auto-refresh | `/admin` lacks aggregate case/conversation status counts (open/claimed/waiting/resolved, auto vs human) and optional periodic refresh. |

## Proposed Remediation (Phased Core-First Fix Slices)

**Preferred**: Ship **4 small, independent PRs (~200–400 LOC each)** in strict P0 → P1 → P2 order, keeping frozen `contracts/*.schema.json` v1.0 and `I4`/`I7`/`I8` invariants untouched. No visual polish until P0–P1 core wiring is verified.

1. **Slice 1 (P0-4 + P0-5 + P2-1 errors) — Auth/Role Boundary, Session Expiry & Reconciliation Contract (`ENG-03`)**
   - When `staff.role === "admin"` on `/`, immediately redirect to `/admin` (or show clear role notice + `"Open Admin Health"` / `"Log out"` instead of blank shell); on `401 unauthenticated` from any `/api/*` call, clear session state and return cleanly to login with an explicit `"Session expired"` banner.
   - Add **Log out** button + `"Back to Worker Desk"` link on `/admin` (`desk/admin/index.html`, `desk/admin/admin.js`).
   - Fix `"Mark as sent"` reconciliation UI to prompt/input `provider_message_id` (matching `reconcileUnknownReply` server contract — never fabricating an ID!) and extend `friendlyError()` EN/NL mapping for `unauthenticated`, `invalid_input`, `invalid_transition`, `template_unapproved`, `channel_not_supported`.
2. **Slice 2 (P0-2 + P1-1 + P1-2) — Exact Chat Mirror Timeline & Multi-Case Linkage (`ENG-02`/`ENG-03`)**
   - Include first-contact disclosure & `STOP` opt-out notice events (synthesized read-only from `desk_telegram_routes` / `first_contact_disclosed_at` + canonical `TELEGRAM_DISCLOSURE_TEXT`/`TELEGRAM_OPTOUT_TEXT` without duplicating outbound sends, or persisted as read-only timeline markers) so the Desk chat mirrors Telegram accurately.
   - Preserve exact bot reply `kind` (`faq`, `acknowledgment`, `safety`, `follow_up`), attach `faq_card_id`, `decision_source`, `error_code`, and `case_id` on timeline items; render attachment messages cleanly when `attachment_present === true` instead of `"[Protected transcript unavailable]"`.
   - Use deterministic timeline ordering (`provider_timestamp` / `created_at` + causal sequence tiebreaker), render day/date dividers + auto-scroll `.dk-conv` to bottom on open/new message, surface sibling cases on the same conversation with clickable links & case-scoped Retry (`m.case_id`), and visually distinguish Bot vs Staff bubbles.
3. **Slice 3 (P0-3 + P1-3) — Live Polling Refresh & Runtime State Visibility (`ENG-03`)**
   - Add safe lightweight polling (e.g., 5–10s visibility-aware poll on `/api/cases` + open `/api/cases/:id` that preserves composer drafts, scroll position, and focus) plus an explicit **Refresh** button on Staff Desk (`/`).
   - Expose read-only runtime badges on Staff Desk (or topbar status popover): `Classifier: Off/Shadow/On`, `Intake: Off/On`, and outbound/webhook warning indicator; fix `MIGRATION_TABLE_CHECKS` in `src/desk/admin-health.ts` to cover all `0001`–`0010` migrations and split `dead_letter_failed_count` by channel (`telegram` vs `whatsapp`).
4. **Slice 4 (P0-1 + P2-2) — Bot-Handled (Case-Free) Conversation Visibility & Admin Overview (`ENG-02`/`ENG-03`)**
   - Add a read-only `"Bot chats"` / `"Conversations"` tab or filter in Staff Desk (strictly respecting `I7`/`I8` RBAC — no restricted queue leakage!) backed by `GET /api/conversations` so operators can inspect FAQ-only conversations (including failed FAQ sends like live `conv_tg_b0e7c6`) and escalate/take over if needed.
   - Add aggregate read-only case/conversation counts (`open/claimed/waiting/resolved`, `auto vs human`) to `/api/admin/health` and `/admin` (zero PII, zero raw text).

**Alternatives**:
- *WebSocket / SSE push instead of polling in Slice 3*: lower latency (~100ms vs 5s), but adds Traefik proxy timeout/reconnect complexity and statefulness. Visibility-aware HTTP polling is minimal, stateless, and trivial to test.
- *Granting Admin direct access to `/api/cases`*: violates `ADR-003` / `admin-health` RBAC separation (`admin` has `allowedQueues: []` and strictly read-only system health). Keeping separate roles with clean redirect + logout + aggregate admin metrics preserves least privilege.

**Files likely to change (across Slices 1–4)**:
- `src/desk/desk-store.ts`, `src/desk/desk-server.ts`, `src/desk/admin-health.ts`
- `desk/desk.js`, `desk/desk.css`, `desk/index.html`
- `desk/admin/index.html`, `desk/admin/admin.js`
- `src/desk/*.test.ts`, `src/desk/*.integration.test.ts`

**Tests to add or update**:
- Unit + integration tests for Admin-on-`/` redirect/handling, `401` session expiry reset, and `reconcile` `provider_message_id` flow.
- Integration tests asserting disclosure/attachment/safety/follow_up/`faq_card_id`/`error_code` + deterministic timeline ordering + sibling case metadata in `loadScopedCaseDetail`.
- Unit tests for polling preservation of unsent composer drafts, date dividers, auto-scroll, and cross-case Retry scoping.
- Integration tests for `0001`–`0010` migration checks & per-channel dead-letter counts in `collectAdminHealthSnapshot`, plus `GET /api/conversations` RBAC (`I7`/`I8`) tests.

## Risks & Considerations

- **Strict `I7`/`I8` RBAC on `GET /api/conversations` (Slice 4):** Must never expose restricted (`restricted_welfare` / `payroll`) transcripts or case details to unauthorized operators (`elvijs`).
- **Frozen `contracts/*.schema.json` v1.0:** All 4 slices stay strictly within Desk/Admin read models and UI — zero schema contract edits required.
- **Polling vs active typing (Slice 3):** Re-rendering `#dkCase` during background polling must NOT wipe textarea focus/cursor, unsent drafts, open Resolve drawer, or scroll position when the operator scrolled up to read history.
- **Historical WAHA dead-letter rows (`6` from Dec 11–15):** Splitting dead-letter counts by channel prevents old WAHA demo failures from masking live Telegram health without deleting audit history.

## Open Questions

- [NEEDS CLARIFICATION: For Slice 4 (P0-1), should Luke's `admin` role stay strictly read-only system health + aggregate counts (no worker message text), with full bot-chat inspection inside Staff Desk (`/`) for authorized staff (`joost`), or should an admin also have a read-only chat mirror view?]
- [NEEDS CLARIFICATION: Confirm slice execution order — start with Slice 1 + Slice 2 first (auth/reconcile + exact chat mirror timeline), or Slice 2 + Slice 3 first (exact chat mirror + live auto-refresh)?]
