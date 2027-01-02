# Feature Specification: Unified Inbox & Moderator/Admin Desk UX Overhaul (`/inbox` + Read-Only `/admin`)

**Feature Branch**: `spec/005-unified-inbox`
**Base Revision**: `5b7521fe168f8a73acad13cc9ea615e622c0daa2` (`main`, post-PR #87)
**Created**: 2026-12-28
**Last Clarified**: 2027-01-02
**Status**: Draft — Clarified & Planned (Spec + Plan Only; No Feature Code)
**Authority**: Subordinate to Luke's explicit decisions in Git (`D1`–`D5`, `GO-002`, `DEC-01`–`DEC-05`, `S06-DEC-01`–`S06-DEC-04`), `AGENTS.md`, `STATE.md`, `.specify/memory/constitution.md`, and frozen `contracts/` v1.0.
**Input**: User description: "Start Spec 005 Desk UI/UX overhaul. Rebase/update draft PR #82 onto main 5b7521fe168f8a73acad13cc9ea615e622c0daa2, run /speckit-clarify then /speckit-plan only. Goal moderator/admin 100x better: unified inbox, queue priority, conversation/case truth, next action, AI suggestion approve/edit/reject, Solved/human/handback, FAQ gaps, naming/navigation/control, EN/NL, desktop/tablet/phone, RBAC SUP-08 no leak, old routes rollback flag. Use existing improvement list/audit, no code/merge/deploy."

---

## Executive Summary & Rollout Safety

Today, Staff Desk splits an operator's attention across separate **Board** (`/board`), **Conversations** (`/conversations`), **FAQ answers** (`/faqs`), and case-detail views (`/cases/:id`), while `/admin` exposes dense raw telemetry cards and a basic read-only mirror. **Spec 005** specifies a parallel **Unified Inbox** at `/inbox` plus a strictly read-only **Admin UX upgrade** behind a single explicit runtime feature flag (`UNIFIED_INBOX_ENABLED`, default **`false` / OFF**), preserving `/`, `/board`, `/conversations`, `/cases/:id`, `/faqs`, and existing `/admin` views intact as an instant zero-data-loss rollback path.

**Hard Scope Boundaries (NON-NEGOTIABLE):**
- **Parallel & Reversible:** `/inbox` (and the upgraded `/admin` layout) are gated by `UNIFIED_INBOX_ENABLED` (default `false`). Turning the flag OFF immediately hides `/inbox` navigation, redirects `/inbox*` cleanly to `/board`, and restores existing `/board`, `/conversations`, and `/admin` behavior with zero schema loss or worker impact.
- **Zero Automation Engine Changes:** No changes to classifier prompts/thresholds/schema, Qwen local PC bridge/daemon (`OLLAMA_MODEL=qwen3:8b`), clarifying or PPE intake state machines (`OD-2`/`OD-3`), Telegram reply-keyboard UX or Menu commands, WhatsApp transport (remains frozen, `meta_configured=false`), or frozen `contracts/*.schema.json` v1.0.
- **Strict Reuse & RBAC:** Reuses existing Staff Desk HTTP APIs, case lifecycle actions, `visible_open_case_count`/`hidden_open_case_count` handback guards, `has_solved_feedback` signals, `GET /api/faqs/gaps`, `unknown_replies` reconciliation, and redacted `llm_understanding_traces` (including migration `0014` veto-only `confidence` and `correction_detected`). Server-side queue/scope RBAC (`I7`), `SUP-08` restricted welfare isolation, `SUP-12` urgent safety priority (`I6`), and GDPR minimisation (`I8`/`I9`) remain strictly enforced.
- **Public Repo Hygiene:** Synthetic examples only; zero real worker text, tokens, phone numbers, live hostnames, or VPS IPs (`A17`).

---

## Clarifications

### Session 2027-01-02 (Rebase onto `main` `5b7521f` & UX Audit Reconciliation)

All ambiguities and `baac1db → 5b7521f` codebase drift items were reconciled against Luke's locked owner decisions (`GO-002`, `DEC-01`–`DEC-05`, `S06-DEC-01`–`S06-DEC-04`), `.specify/assessments/worker-desk-ux-control-llm-quality/` (`problem.md`, `concept.md`, `decision.md`, `research.md`), and verified `5b7521f` code:

- Q: How should AI certainty be displayed now that migration `0014` persists `llm_understanding_traces.confidence` (`NUMERIC(4,3) NULL`, veto-only below `0.85` per `S06-DEC-01`) and `correction_detected`? → A: Show the deterministic plain-English **Certainty Tier** as the primary label and render the real persisted `confidence` value (e.g., `0.92`, or `—` when `NULL` on pre-0014 / deterministic rows) strictly as secondary diagnostic metadata — **never** fabricating a score when `NULL`, and **never** allowing high confidence to bypass safety, sick, complaint, PII, human, or approved-card gates.
- Q: How must `/inbox` and `/admin` represent conversation/case truth, `Solved` feedback, `Needs staff / Bot paused`, and hidden restricted open cases (Spec 006 Slices 6B/6C + PR #87)? → A: Consume the live `5b7521f` fields (`has_solved_feedback`, `solved_at`, `counts.solved`, `open_case_count`, `visible_open_case_count`, `hidden_open_case_count`, `unknown_replies`, `bot_only_unknown_count`) directly: show `Needs staff · Bot paused` (never `Bot answering`) for unclaimed/human-handoff cases, add a `Solved` queue filter pill + inline thread badge, surface `Back to bot` whenever `automation_state === "human" && open_case_count === 0`, and display the non-leaking restricted-queue notice when `visible_open_case_count === 0 && hidden_open_case_count > 0` (zero mention of `SUP-08` or `sick`).
- Q: How does AI Suggestion **Approve** satisfy `I3` (one owner) and `createStaffReply` (`desk-store.ts:716`, requiring `assignee === actor` and `state !== "resolved"`) across claimed, unclaimed open, and bot-only conversations? → A: On a **claimed** case assigned to the signed-in operator, **Approve** sends the exact approved FAQ card text via `POST /api/cases/:id/replies` (with `idempotency_key`) and audits `approved`; on an **unclaimed open** case, **Approve** first runs `POST /api/cases/:id/claim` (`expected_version`, aborting cleanly on `409` with zero send) before sending; on a **bot-only** conversation (`open_case_count === 0`), **Approve** is withheld and replaced by **Take over & Edit / Human** (`POST /api/conversations/:id/escalate`). Any safety, sick, PII, attachment, non-English, opt-out, or expired WA-24h condition disables **Approve**.
- Q: How are **FAQ Gaps**, canonical navigation naming, and global Controls unified with the existing Spec 002 / UX assessment rules (`GO-002`)? → A: Reuse `GET /api/faqs/gaps` (`loadScopedFaqGaps`, strict `I7` RBAC excluding `sick`/`restricted_welfare`, gating `pay` on `payroll`, gating null-case gaps on `intake`) directly from `/inbox` via a scoped FAQ Gaps shortcut/drawer and link to `/faqs#gaps`. Keep `/` → `/board` unchanged when `UNIFIED_INBOX_ENABLED=false`; when `true`, add **Inbox** (`/inbox`) as the first primary nav item while keeping `/board` (`Board` / `Overzicht`), `/conversations` (`Conversations` / `Gesprekken`), and `/faqs` (`FAQs` / `FAQ-antwoorden`) reachable as fallback routes. Keep the global Bot Kill Switch exclusively inside the lead-only **Controls** drawer (`canManageKillSwitch`) with 2-step confirmation, keep zero `window.prompt()` dialogs, and hide WhatsApp 24h badges on Telegram (`conv_tg_*`).
- Q: What is in scope for making `/admin` "100x better" without breaking read-only isolation? → A: Behind the same `UNIFIED_INBOX_ENABLED` flag (instant rollback when OFF), upgrade `/admin` (`System Health` / `Systeemstatus` + `Chat Mirror (Read-only)` / `Chatspiegel (Alleen-lezen)`) with cleaner scannable health cards, filterable conversation status truth (`Solved`, `Human`, `Bot answering`, `Failed`, `Unknown`), plain-English AI trace + real `confidence`/`correction_detected`, responsive `1440`/`1024`/`390` layout, and EN/NL + light/dark parity — while remaining **100% `GET`-only (`0` mutating HTTP calls in `desk/admin/admin.js`, `403` on all staff `/api/*`)**.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Prioritised Unified Queue & Parallel Rollback (Priority: P1)

As a signed-in coordinator (`elvijs`, `joost`, or `dorine`), I want a single prioritised left queue at `/inbox` showing both open/active human cases and bot-handled conversations I am authorised to see — sorted by urgency, SLA due time, waiting status, `Needs staff`, and unread activity — while knowing `/board`, `/conversations`, `/cases/:id`, `/faqs`, and `/admin` remain intact if `UNIFIED_INBOX_ENABLED` is turned OFF.

**Why this priority**: Eliminates tab-hopping between Board and Conversations so urgent safety (`SUP-12`), SLA-due, unread, `Needs staff`, and `unknown` delivery items are never missed, while guaranteeing zero rollout risk via parallel flag-gated rollback.

**Independent Test**: Enable `UNIFIED_INBOX_ENABLED=true`, sign in as `elvijs`, confirm `/inbox` renders the prioritised left queue with unread/waiting/SLA/assignee/channel/`Solved`/`Needs staff` badges and only `intake`/`operations` items (zero `payroll` or `restricted_welfare` items). Set `UNIFIED_INBOX_ENABLED=false` and confirm `/board` and `/conversations` work unchanged with zero errors.

**Acceptance Scenarios**:

1. **Given** `UNIFIED_INBOX_ENABLED=false`, **When** a staff user loads Staff Desk or visits `/inbox`, **Then** `/inbox` is not shown in navigation, direct `/inbox` access cleanly redirects/falls back to `/board`, and `/board` + `/conversations` + `/faqs` + `/admin` behave identically to `5b7521f`.
2. **Given** `UNIFIED_INBOX_ENABLED=true` and there is an urgent `SUP-12` safety case, an overdue routine case, an unread unassigned case (`Needs staff`), a waiting-on-worker case, a worker-marked `Solved` conversation, and a bot-only FAQ conversation, **When** `joost` opens `/inbox`, **Then** the left queue prioritises urgent safety first, then overdue/due-soon SLA, then unread/needs-reply/unassigned items, then waiting items, then active bot-only/solved items, with clear zero-PII visual chips for priority/SLA, assignee (or `Unassigned`), waiting-on party, unread indicator, `Solved` badge, automation state (`Bot answering` vs `Needs staff · Bot paused` vs `Human`), and channel (`Telegram` / `WhatsApp`).
3. **Given** `elvijs` (`intake`, `operations`) and `dorine` (`intake`, `operations`, `restricted_welfare`) both open `/inbox` while a `SUP-08` sick case and a `SUP-02` payroll case exist, **When** each loads the queue, **Then** `elvijs` sees neither `SUP-08` nor `SUP-02`, `dorine` sees `SUP-08` (with privacy banner and zero medical details) but not `SUP-02`, and `joost` sees `SUP-02` but not `SUP-08`.
4. **Given** an operator selects a queue item and a new worker message arrives on another item during live polling, **When** the queue refreshes, **Then** the newly updated item displays an unread indicator without resetting the operator's active selection, scroll position, or unsent composer draft.

---

### User Story 2 — Centre Conversation View with Inline Case Truth, Handback & Next-Best-Action (Priority: P1)

As an operator handling a worker conversation in the centre pane, I want to read the complete chronological timeline (verbatim worker messages including reply-keyboard taps, bot disclosures/FAQ/clarifying & PPE intake prompts, `Solved` feedback receipts, staff replies with `unknown` reconcile, internal notes, and system events), see and change the **case/conversation truth directly inside the chat header**, and follow one clear **Next-Best-Action** prompt without hunting through menus or hitting broken handback buttons.

**Why this priority**: Operators spend most of their time in the centre chat; placing honest conversation/case status (`Needs staff · Bot paused`, `Solved`, `Hidden restricted case open`), direct transitions, and the single recommended next step beside the conversation removes misclicks, accidental handbacks, and forgotten claims.

**Independent Test**: Open an unclaimed open case in `/inbox`, verify the inline status bar shows `Open · Unassigned · Needs staff · Bot paused` (never `Bot answering`) and Next-Best-Action recommends `Claim & take over`. Claim in place, send a reply, set `Waiting on worker`, resume, resolve with an outcome code (testing optional unchecked `☐ Also hand back to bot` when closing the last open case), and hand back to bot — verifying every transition persists and updates the inline chat status and audit timeline.

**Acceptance Scenarios**:

1. **Given** an open, unassigned case is selected in `/inbox`, **When** the operator views the centre pane, **Then** the inline status strip displays case state, queue, assignee, honest automation mode (`Needs staff · Bot paused` rather than `Bot answering`), SLA/due status, and Next-Best-Action highlights **Claim case** as the primary action.
2. **Given** a bot-only conversation (`open_case_count === 0`, `automation_state === "auto"`) is selected, **When** the operator wants to intervene, **Then** the inline status strip shows `Bot answering · No open case`, Next-Best-Action offers **Take over / Escalate to human case**, and clicking it creates/claims a scoped case, switches automation to `human` (`I4`), and unlocks the reply composer immediately.
3. **Given** a conversation has `automation_state === "human"` and `open_case_count === 0` (all cases resolved), **When** the operator views the centre pane, **Then** Next-Best-Action offers **Hand back to Bot** (`POST /api/conversations/:id/handback`) and **Reopen case**; if `visible_open_case_count === 0 && hidden_open_case_count > 0`, **Hand back to Bot** is disabled with the non-leaking notice (`"Another restricted team case is still open"` — zero mention of `SUP-08` or `sick`).
4. **Given** a worker confirmed `Solved` on a bot FAQ reply, **When** the operator views the conversation, **Then** the header and timeline display the `Solved` feedback badge with timestamp, and the conversation appears under the `Solved` filter pill.
5. **Given** a claimed case is awaiting a worker response, **When** the operator marks `Wait (Worker)` with a quick preset due time (zero `window.prompt`), **Then** the inline status updates to `Waiting on worker` with the due badge, and Next-Best-Action shifts to `Resume / Follow up`.
6. **Given** an operator is typing a reply or internal note in the composer when background polling fires, **When** new timeline data arrives, **Then** the composer text, focus, caret position, and scrolled-up chat position are preserved intact.

---

### User Story 3 — Plain-English AI Suggestion Review (`Approve / Edit / Reject / Human`) (Priority: P2)

As an operator reviewing a conversation where the AI classifier has analysed a worker message or suggested an approved FAQ card, I want a plain-English **AI Suggestion card** inside the centre pane showing **what the AI understood**, its **source** (approved FAQ card ID / deterministic rule / clarifying prompt), and an **honest certainty indicator** (plain-English Certainty Tier + real persisted veto-only `confidence` when non-null, never fabricated), with four explicit operator actions: **Approve**, **Edit**, **Reject**, and **Human**.

**Why this priority**: Builds operator trust and speeds up accurate replies while strictly preserving human-in-the-loop control, `I3` ownership, `I4` takeover, and preventing invented policy or misleading AI confidence scores.

**Independent Test**: Open a conversation with an `llm_understanding_traces` record suggesting an approved English FAQ card (`card_id` present). Verify the card shows plain-English understanding, source card ID/title + approved text preview, honest Certainty Tier + real `confidence` (or `—` when null), and lets the operator: (a) **Approve** (claiming first if unclaimed open, aborting on `409`) to send exact approved FAQ wording via `POST /api/cases/:id/replies`, (b) **Edit** to load approved text into the composer without auto-sending, (c) **Reject** to dismiss & audit with closed reason code, or (d) **Human** to claim/escalate directly without sending the suggestion.

**Acceptance Scenarios**:

1. **Given** a conversation has a recent `llm_understanding_traces` entry with an approved English FAQ `card_id`, **When** the operator views the centre pane, **Then** the AI Suggestion card displays:
   - **What AI understood** in plain English (derived from closed enums `topic` + `msg_type` + `reason_code`, including `ppe`, `low_confidence`, `topic_card_mismatch`, `correction_detected`),
   - **Source** (`card_id`, e.g., `FAQ-PAY-DAY`, with exact approved wording preview from `GET /api/faqs`, or `Deterministic policy rule` / `Clarifying intake`),
   - **Certainty** as a plain-English deterministic **Certainty Tier** (`High — approved card match`, `Vetoed — low confidence (< 0.85)`, `Topic mismatch — routed to human`, `Correction — routed to human`, `Review suggested — shadow match`, `Needs clarification`, or `Escalated — safety/policy rule`) plus secondary real persisted `confidence` (e.g., `0.92`, or `—` when `NULL`; **zero** fabricated percentages),
   - Explicit actions: **Approve** (eligible claimed/open cases only), **Edit**, **Reject**, **Human**.
2. **Given** the operator clicks **Approve** on an eligible claimed case assigned to them, **When** confirmed, **Then** exact approved FAQ card wording dispatches via `POST /api/cases/:id/replies` (with `idempotency_key`, preserving opt-out and WhatsApp 24h guards), and `POST /api/conversations/:id/ai-suggestion-action` records `action="approved"` with zero raw worker text.
3. **Given** the operator clicks **Approve** on an eligible **unclaimed open** case, **When** triggered, **Then** the flow claims the case first via `POST /api/cases/:id/claim` (`expected_version`) — if `409` conflict occurs, it stops immediately with zero reply sent — and only after claim succeeds dispatches the approved FAQ text and audits `approved`.
4. **Given** a **bot-only** conversation (`open_case_count === 0`), **When** viewing an AI Suggestion card, **Then** one-click **Approve** is withheld (preserving `I3`/`I4`) and the operator uses **Take over & Edit / Human** (`POST /api/conversations/:id/escalate`).
5. **Given** the operator clicks **Edit**, **When** triggered, **Then** the approved card text pre-fills the reply composer (zero auto-send), focuses the composer, and records `edited_and_sent` when sent.
6. **Given** the operator clicks **Reject**, **When** triggered, **Then** the suggestion card collapses/marks rejected with a closed-enum reason (`wrong_card`, `needs_personal_check`, `outdated_faq`, `other`), persists across polling/reload via `POST /api/conversations/:id/ai-suggestion-action`, and sends zero worker message.
7. **Given** any trace carries safety, sick (`SUP-08`), PII, attachment, non-English, `correction_detected`, `low_confidence`, or `topic_card_mismatch` signals (or the worker opted out / WA 24h expired), **When** rendered, **Then** **Approve** is disabled and **Human** handling is highlighted first.
8. **Given** `CLASSIFIER_MODE=off` or no trace exists for a conversation, **When** opened, **Then** no fake AI suggestion card is fabricated; the **AI** tab honestly shows `"No AI trace for this conversation"`.

---

### User Story 4 — Stable Four-Tab Right Inspector (`Worker` | `Case` | `AI` | `History`) & Scoped FAQ Gaps (Priority: P2)

As an operator working across many conversations, I want a **fixed-width, non-jumping right-hand inspector** with exactly four stable tabs — **Worker**, **Case**, **AI**, and **History** — plus one-click visibility into scoped **FAQ Gaps** (`GET /api/faqs/gaps`), so every control stays in a predictable position and recurring unanswered topics never hide in logs.

**Why this priority**: Replaces nested, shifting accordions with predictable muscle-memory navigation while connecting live conversation triage directly to the scoped FAQ Gaps loop built in Spec 006 Slice 6C.

**Independent Test**: Switch across 5 different conversations (bot-only, open routine, waiting payroll, restricted sick `SUP-08`, resolved) and click through `Worker`, `Case`, `AI`, and `History`. Verify the right panel width and tab bar position never jump (`0 px` shift), each tab shows accurate scoped data, and the scoped FAQ Gaps shortcut/drawer matches `GET /api/faqs/gaps` RBAC (`joost` sees `pay`, `elvijs`/`dorine` do not; `0` `sick`/`restricted_welfare` gaps ever).

**Acceptance Scenarios**:

1. **Given** desktop (`>= 1200px`), **When** switching between conversations or across all 4 tabs (`Worker`, `Case`, `AI`, `History`), **Then** the right inspector maintains constant width (`0 px` horizontal shift) and keeps the tab bar at the exact same vertical anchor.
2. **Given** **Worker** tab is active, **When** viewing a Telegram or WhatsApp conversation, **Then** it shows masked/sanitized worker identity, channel (with WhatsApp 24h badge strictly hidden on Telegram `conv_tg_*`), language, opt-in/opt-out status, disclosure status, `Solved` status, and active/completed clarifying or PPE intake summary (strictly redacted; zero raw Telegram IDs, raw phone, BSN, IBAN, or medical diagnoses).
3. **Given** **Case** tab is active, **When** a case exists, **Then** it shows queue, priority, category, tags, assignee (with suggested assignee), SLA due date, waiting-on state, follow-up tasks (`create`/`complete`/`snooze`), and internal notes; when bot-only, it shows a clean empty state with **Create / Escalate case**.
4. **Given** **AI** tab is active, **When** viewing any conversation, **Then** it lists chronological redacted `llm_understanding_traces` (time, mode, stage, plain-English understanding, `card_id` / `intake_question_id`, Certainty Tier + real `confidence` or `—`, `correction_detected`, risk flags, applied yes/no, latency, error, operator review status) plus live LLM bridge status (`OFF`/`SHADOW`/`ON` + `PC Online`/`Offline`, `qwen3:8b`, protocol `v2`).
5. **Given** **History** tab is active, **When** viewing a conversation, **Then** it shows scoped sibling/past cases for the same opaque `worker_ref` (strictly filtered by `staff.allowedQueues` — zero leak of restricted sibling cases) and case audit events (`case_events`).
6. **Given** an operator opens the **FAQ Gaps** shortcut from `/inbox` navigation or header (or navigates to `/faqs`), **When** loaded, **Then** it renders the read-only `GET /api/faqs/gaps` buckets (`topic`, `reason_code`, `occurrence_count`, `correction_count`, `last_seen_at`) strictly scoped by `I7` RBAC with zero `sick`/`restricted_welfare` rows and a one-click link to open the FAQ editor (`/faqs`).

---

### User Story 5 — Read-Only `/admin` UX Overhaul (System Health + Chat Mirror) (Priority: P2)

As an administrator (`role: "admin"`, e.g. staging admin account), I want `/admin` to deliver the same crisp visual hierarchy, clear naming, honest status truth (`Solved`, `Needs staff · Bot paused`, `Bot answering`, `Unknown` outbox), plain-English AI trace + real `confidence` / `correction_detected`, and responsive EN/NL dark/light usability — while remaining **100% read-only (`GET`-only)** with zero staff write access.

**Why this priority**: Luke explicitly requires both moderator (`/inbox`) and admin (`/admin`) workflows to be dramatically clearer without weakening the strict read-only admin security boundary (`DEC-04`, `I7`, `I8`).

**Independent Test**: Sign in as `role: "admin"`, open `/admin` at `1440x900`, `1024x768`, and `390x844` in EN and NL (light + dark). Verify System Health groups KPIs clearly (Deploy/SHA, Bot & Kill Switch, PC Qwen Bridge `v2` & Latency/Errors, Telegram Webhook & Dispatch/Dead-Letter Split, Migrations `14/14` or `15/15`, FAQ Sync `35/35`, WhatsApp Frozen), Chat Mirror supports clean status filters (`All`, `Solved`, `Human`, `Bot only`, `Failed`, `Unknown`) + plain-English AI traces, `desk/admin/admin.js` contains `0` mutating HTTP methods, and `/inbox` + all staff `/api/*` endpoints return `403`.

**Acceptance Scenarios**:

1. **Given** `UNIFIED_INBOX_ENABLED=true` and signed in as `role: "admin"`, **When** viewing `/admin` System Health, **Then** top-level status pills immediately summarize Bot On/Paused, PC Bridge Online/Offline (`qwen3:8b`, `v2`), Webhook Pending, Dispatch/Dead-letter (Telegram vs WAHA), Migrations, and FAQ Sync, with clean collapsible detail groups and zero secrets/tokens/URLs with credentials.
2. **Given** `/admin` Chat Mirror tab is active, **When** filtering by `All`, `Solved`, `Human`, `Bot only`, `Failed`, or `Unknown`, **Then** the mirror displays accurate conversation truth (`Needs staff · Bot paused` vs `Bot answering` vs `Solved`), full deterministic timeline, and plain-English AI traces with real `confidence`/`correction_detected` and **zero** reply/claim/close/handback buttons.
3. **Given** `role: "admin"`, **When** attempting to visit `/inbox` or call any staff `/api/*` endpoint (`GET /api/cases`, `POST /api/conversations/:id/read`, `POST /api/conversations/:id/ai-suggestion-action`, `GET /api/faqs/gaps`), **Then** the server returns `403` and renders the existing access-denied guard.

---

### User Story 6 — Responsive Desktop / Tablet / Phone, Clean Controls & Keyboard Productivity (Priority: P3)

As a coordinator checking urgent cases on a tablet or phone, or triaging rapidly on desktop, I want `/inbox` and `/admin` to adapt cleanly across desktop (`1440x900`), tablet (`1024x768`), and phone (`390x844`) with zero horizontal overflow, clean canonical EN/NL naming, safe lead-only Controls drawer (2-step Bot Kill Switch confirmation), zero `window.prompt()` dialogs, and desktop keyboard triage (`j`/`k`, `c`, `r`, `n`, `Ctrl+K`, `Esc`).

**Why this priority**: Ensures coordinators on duty can triage urgent cases on mobile during Telegram testing without broken layouts or misclick hazards while giving desktop moderators fast keyboard triage.

**Independent Test**: Render `/inbox` and `/admin` at `1440x900`, `1024x768`, and `390x844` in EN and NL (light + dark); verify `0 px` horizontal overflow, `>= 44px` mobile touch targets, working phone Queue ↔ Chat ↔ Details switching, Controls drawer closing phone menu cleanly, and `0` `window.prompt()` calls.

**Acceptance Scenarios**:

1. **Given** a `390x844` phone viewport with `UNIFIED_INBOX_ENABLED=true`, **When** the operator selects a queue item in `/inbox`, **Then** the view switches cleanly to the Chat pane with a back-to-queue control and a Details sheet/tabs for `Worker | Case | AI | History`, with `0 px` horizontal overflow and `>= 44px` primary touch targets.
2. **Given** a `1024x768` tablet viewport, **When** viewing `/inbox`, **Then** Queue and Chat sit side-by-side and the 4-tab Inspector opens cleanly as a slide-over drawer without crushing the chat timeline.
3. **Given** a lead (`joost`, `canManageKillSwitch=true`) vs non-lead (`elvijs`, `dorine`), **When** opening **Controls** (`Instellingen`), **Then** the global Bot Kill Switch requires explicit 2-step confirmation for `joost`, shows read-only status for non-leads, and closes the mobile menu drawer when opened.

---

### Edge Cases

- **Concurrent Claim / Version Conflict (`409`):** Two operators click **Claim** or **Approve** on the same unclaimed open case simultaneously → the second receives a localized conflict notice (`"Case updated by another colleague — refreshed"` / `"Zaak bijgewerkt door een collega — vernieuwd"`), reloads fresh state, and sends **zero** duplicate reply.
- **Staff Takeover Race (`I4`):** A worker message triggers a pending bot FAQ/follow-up at the same instant an operator clicks **Take over / Claim** → core takeover suppresses pending `faq`/`follow_up` replies and stops active intake; `/inbox` shows `Human` immediately.
- **Hidden Restricted Open Case on Handback (PR #87 `I7`):** `joost` or `elvijs` closes the last visible case in a conversation where `dorine` still has an open `SUP-08` `restricted_welfare` case (`visible_open_case_count === 0 && hidden_open_case_count > 0`) → `Back to bot` stays blocked with a neutral non-leaking notice (`"Another restricted team case is still open"`), revealing zero queue name, zero `SUP-08` code, and zero medical context.
- **Global Kill Switch OFF:** When automation is paused globally, `/inbox` displays the paused banner, reflects paused status accurately, and continues allowing authorized human staff replies.
- **Sick `SUP-08` Restricted Welfare Leak Guard (`I7`/`I8`):** An operator without `restricted_welfare` (`elvijs`, `joost`) who deep-links `/inbox/<sick_conv_id>` or calls `POST /api/conversations/<sick_conv_id>/read` or `POST /api/conversations/<sick_conv_id>/ai-suggestion-action` receives server-side `403`/`404` and sees zero worker text, zero trace metadata, zero FAQ gaps, and zero sibling-case hints.
- **Admin Role Isolation:** `role: "admin"` remains strictly blocked (`403`) from `/inbox`, `/api/cases`, `/api/conversations/*`, `/api/faqs/gaps`, `/api/conversations/:id/read`, and `/api/conversations/:id/ai-suggestion-action`; `/admin` contains `0` mutating HTTP calls.
- **WhatsApp 24h Window Expired (Frozen Transport):** On WhatsApp conversations (`!conversation_id.startsWith("conv_tg_")`), expired 24h window disables composer and AI **Approve**; on Telegram (`conv_tg_*`), WhatsApp 24h badges are hidden.
- **Worker Opted Out (`STOP`):** If a Telegram worker opted out, composer and AI **Approve** are disabled with a localized `"Worker opted out — outbound replies blocked"` banner.
- **Unknown Delivery State (`reply.state === "unknown"` — Staff & Bot-Only):** Both `desk_staff_replies` and `persistence_effects` (`pce.case_id IS NULL`) unknown replies surface inline **Reconcile** (`accepted` / `failed` + optional `^wamid\.` `provider_message_id`) and clear the queue/header unknown badge once reconciled — never auto-resending.
- **AI Bridge Offline / Timeout / No Trace:** When local PC Qwen daemon is offline or timed out, header pill and **AI** tab honestly show `PC Offline` / `Timeout — human fallback` without blocking manual replies.
- **Flag Rollback Mid-Session:** If `UNIFIED_INBOX_ENABLED` is switched to `false` on restart/deploy, any browser tab refreshing `/inbox` or `/inbox/:id` gracefully lands on `/board` with zero broken state or lost DB data; `/admin` reverts to baseline layout cleanly.

---

## Requirements *(mandatory)*

### Functional Requirements

#### Rollout, Navigation, Naming & Rollback
- **FR-001**: System MUST serve the Unified Inbox at `/inbox` (and `/inbox/:conversationId`) and upgraded read-only `/admin` presentation strictly behind a dedicated runtime feature flag (`UNIFIED_INBOX_ENABLED`, default `false` / OFF), exposed as boolean `unified_inbox_enabled` in `/api/auth/me`, `GET /api/cases` runtime status, and `GET /api/admin/health`.
- **FR-002**: When `UNIFIED_INBOX_ENABLED=false`, existing `/`, `/board`, `/conversations`, `/conversations/:id`, `/cases/:id`, `/faqs`, `/faqs/:cardId/:locale`, and `/admin` routes MUST operate identically to `5b7521f` with zero regressions, and direct `/inbox*` visits MUST redirect/fall back cleanly to `/board`. When `true`, `/board`, `/conversations`, `/cases/:id`, and `/faqs` MUST remain reachable as parallel fallback routes.
- **FR-003**: System MUST NOT modify classifier prompts/thresholds/schema, local PC Qwen bridge/daemon (`qwen3:8b`), clarifying or PPE intake state machines (`OD-2`/`OD-3`), Telegram reply-keyboard UX or Menu commands, WhatsApp transport status (frozen), or frozen `contracts/*.schema.json` v1.0.
- **FR-004**: Navigation and control labels MUST follow canonical EN/NL terminology (`Inbox` / `Inbox`, `Board` / `Overzicht`, `Conversations` / `Gesprekken`, `FAQs` / `FAQ-antwoorden`, `FAQ Gaps` / `FAQ-gaten`, `Controls` / `Instellingen`), keep the global Bot Kill Switch exclusively inside the lead-only **Controls** drawer with 2-step confirmation (`canManageKillSwitch`), keep zero `window.prompt()` dialogs, and hide WhatsApp 24h badges on Telegram (`conv_tg_*`).

#### Left Pane — Prioritised Unified Queue
- **FR-005**: The left queue MUST unify scoped human cases and scoped bot-only/active conversations into one prioritised list filtered strictly by the signed-in operator's server-side `allowedQueues`.
- **FR-006**: Queue sorting MUST deterministically prioritise: (1) urgent safety (`SUP-12` / `urgent`), (2) `unknown` delivery reconciliation needed, (3) overdue or due-soon SLA (`due_at` / `next_update_due`), (4) unread worker activity / `Needs staff` unclaimed open cases, (5) active claimed cases needing reply, (6) waiting cases (`waiting_on`), (7) active bot-only conversations, (8) `Solved` and resolved conversations (filterable).
- **FR-007**: Each queue row MUST show concise, zero-PII operational cues: sanitized worker display name, channel badge (`Telegram` / `WhatsApp`), queue/priority/SLA due chip, assignee (or `Unassigned`), `waiting_on` badge (`Waiting: Worker` / `Waiting: Internal`), unread dot, `Solved` pill when `has_solved_feedback=true`, honest automation/status chip (`Bot answering`, `Needs staff · Bot paused`, `Human`, `Failed`, `Unknown`), and last-activity timestamp.
- **FR-008**: Queue controls MUST support quick filter views (`All Active`, `Needs staff`, `Mine`, `Unassigned`, `Urgent / SLA`, `Waiting`, `Bot only`, `Solved`, `Resolved`) plus zero-leak search across sanitized name, case ID, and topic/tags.
- **FR-009**: Unread state MUST accurately indicate when a worker message arrived after the operator last viewed that conversation, clear when opened, persist durably across reloads via `desk_staff_read_cursors` (Slice 5B), and avoid false resets during 8-second background polling.

#### Centre Pane — Chat Truth, Inline Case Status, Handback, Next-Best-Action & AI Suggestion
- **FR-010**: The centre pane MUST render the full deterministic timeline (`sortTimelineDeterministic`) including verbatim worker messages (and reply-keyboard taps), `/start`, disclosure, `STOP` opt-out, safety (`Call 112`), FAQ replies, clarifying & PPE intake prompts, `Solved` feedback receipts, stale-choice notices, staff replies (with delivery state & inline `unknown` reconcile for both staff and bot-only outbox rows), and internal notes, with date and case dividers.
- **FR-011**: The centre pane MUST embed an inline **Case & Conversation Truth bar** showing exact live status (`Bot answering`, `Needs staff · Bot paused`, `Claimed · Human`, `Waiting on worker/internal`, `Solved`, `Resolved · Bot paused`, `Resolved · Bot answering`), queue, assignee, SLA due chip, and direct transitions (`Claim`, `Wait` with preset chips, `Resume`, `Resolve` with unchecked `☐ Also hand back to bot` opt-in when closing the last open case, `Reopen`, `Release`, `Back to bot` gated on `open_case_count === 0`, and `Take over / Escalate`) reusing existing server-side transition guards (`expected_version`, `expected_automation_version`, `FROZEN_OUTCOME_CODES`, and non-leaking hidden-open-case notice when `visible_open_case_count === 0 && hidden_open_case_count > 0`).
- **FR-012**: The centre pane MUST display one deterministic **Next-Best-Action** strip computed purely from live state (e.g., `Urgent safety — claim & contact worker`, `Unknown delivery — reconcile before resending`, `Unassigned — claim case`, `AI suggestion ready — review`, `Reply needed`, `Waiting on worker — follow up due`, `Worker marked Solved — hand back or monitor`, `Bot answering — monitor or take over`, `All cases resolved — hand back to Bot`).
- **FR-013**: When a conversation has an actionable AI trace suggestion (and zero blocking risk flags), the centre pane MUST render a plain-English **AI Suggestion card** showing:
  - Plain-English **What AI understood** (derived from closed enums `topic`, `msg_type`, `reason_code`, including `ppe`, `low_confidence`, `topic_card_mismatch`, `correction_detected`),
  - **Source** (exact approved `card_id` + approved English wording preview from `GET /api/faqs`, or `Deterministic policy rule` / `Clarifying intake`),
  - Honest **Certainty** combining a deterministic plain-English **Certainty Tier** with the real persisted `confidence` score (`0.00–1.00`, or `—` when `NULL` — **never** fabricated),
  - Four explicit actions: **Approve** (claimed case: sends exact approved FAQ wording via `POST /api/cases/:id/replies` + audits `approved`; unclaimed open case: claims first with `expected_version`, aborting on `409` with zero send; bot-only: withheld in favour of `Take over & Edit / Human`), **Edit** (populates composer without auto-sending), **Reject** (dismisses & audits closed-enum reason via `POST /api/conversations/:id/ai-suggestion-action` so rejection survives reload), and **Human** (claims/escalates to human handling without sending AI suggestion).
- **FR-014**: Safety, sick (`SUP-08`), PII, attachment, non-English, `correction_detected`, `low_confidence`, `topic_card_mismatch`, worker opt-out, and expired WhatsApp 24h window MUST disable one-click **Approve** and highlight human handling first.
- **FR-015**: The reply / internal-note composer MUST preserve unsent drafts, focus, caret position, and scrolled-up timeline offset across 8-second live polling updates, enforce `idempotency_key` on send, and disable outbound sends when the worker opted out or (on WhatsApp) the 24h window expired.

#### Right Pane — Stable 4-Tab Inspector (`Worker` | `Case` | `AI` | `History`) & FAQ Gaps
- **FR-016**: The right pane MUST present four fixed tabs — **Worker**, **Case**, **AI**, and **History** — with constant pane width (`0 px` shift on desktop) when switching tabs or conversations.
- **FR-017**: **Worker** tab MUST display sanitized worker profile fields, channel (hiding WhatsApp 24h chrome on Telegram), language, opt-out/disclosure/`Solved` status, and redacted clarifying/PPE intake summary (never raw Telegram IDs, raw phone numbers, BSN, IBAN, or medical diagnoses).
- **FR-018**: **Case** tab MUST reuse existing triage controls (priority, category, tags, due date, waiting-on, assignee + suggested assignee, follow-up tasks `create`/`complete`/`snooze`, internal notes) and show a clean no-case empty state with one-click escalation for bot-only conversations.
- **FR-019**: **AI** tab MUST display chronological redacted `llm_understanding_traces` (including real `confidence` / `correction_detected` / `reason_code` / `risk_flags` / operator review status) plus live LLM bridge status (`mode`, `provider`, `model`, `protocol_version`, `PC Online`/`Offline`), honestly showing empty state when `CLASSIFIER_MODE=off` or no trace exists.
- **FR-020**: **History** tab MUST display scoped sibling/historical cases for the same opaque `worker_ref` (strictly filtered by `staff.allowedQueues` — zero leak of restricted sibling cases) and case audit timeline events (`case_events`).
- **FR-021**: Staff Desk MUST expose a scoped **FAQ Gaps** quick-access entry (badge/drawer in `/inbox` + deep link to `/faqs`) backed directly by `GET /api/faqs/gaps` (`I7` RBAC, excluding `sick`/`restricted_welfare`, gating `pay` on `payroll`, gating null-case gaps on `intake`), with zero auto-publish and zero raw worker text.

#### Read-Only `/admin`, Security, RBAC, Localization & Responsive Access
- **FR-022**: Behind `UNIFIED_INBOX_ENABLED`, `/admin` MUST upgrade both **System Health** and **Chat Mirror (Read-only)** with cleaner KPI hierarchy, conversation truth filters (`All`, `Solved`, `Human`, `Bot only`, `Failed`, `Unknown`), plain-English AI trace + real `confidence`/`correction_detected`, responsive `1440`/`1024`/`390` layouts, and EN/NL + light/dark parity — while enforcing **`0` mutating HTTP calls in `desk/admin/admin.js` (`GET`-only)** and `403` on all staff `/api/*` and `/inbox`.
- **FR-023**: Every `/inbox` view and backing endpoint (including new `POST /api/conversations/:id/read` and `POST /api/conversations/:id/ai-suggestion-action`) MUST enforce server-side `role === "staff"` and `staff.allowedQueues` (`I7`), keeping `SUP-08` (`restricted_welfare`) strictly isolated to welfare-authorised staff (`dorine`) and `payroll` isolated to payroll-authorised staff (`joost`).
- **FR-024**: All `/inbox` and `/admin` labels, status chips, certainty tiers, next-best-action hints, FAQ gap labels, and error messages MUST support both **EN** and **NL** and light/dark themes, with `0 px` horizontal overflow on `1440x900`, `1024x768`, and `390x844`.
- **FR-025**: `/inbox` and `/admin` MUST maintain zero PII in client logs, zero raw secrets/tokens/live hostnames/IPs in responses, and zero changes to frozen `contracts/*.schema.json` v1.0.

---

### Key Entities *(conceptual)*

- **Unified Queue Item**: A normalised view representing one scoped worker conversation (`conversation_id`, opaque `worker_ref`), optionally linked to its current active/latest scoped case (`case_id`, `sup_id`, `queue`, `state`, `severity`, `assignee`, `due_at`, `waiting_on`, `waiting_since`), enriched with `channel`, `automation_state`, `open_case_count`, `visible_open_case_count`, `hidden_open_case_count`, `has_solved_feedback`, `solved_at`, `has_unknown_reply`, `last_message_at`, `unread_for_actor`, and `latest_ai_suggestion`.
- **Operator Read Cursor (`desk_staff_read_cursors`, Migration `0015`)**: Per-`(environment, actor, conversation_id)` `last_read_at` timestamp so unread indicators persist accurately across reloads and devices without storing message text or PII.
- **AI Suggestion Review (`desk_ai_suggestion_reviews`, Migration `0015`)**: Redacted audited operator decision (`review_id`, `environment`, `conversation_id`, `case_id`, `trace_id`, `card_id`, `actor`, `action IN ('approved','edited_and_sent','rejected','escalated_human')`, closed-enum `reason_code`, `created_at`) with zero raw worker text or free-form PII.
- **Next-Best-Action**: Pure deterministic recommendation `{ action_id, label_en, label_nl, tone, primary_cta, blocked_reason_code }` computed strictly from live case/conversation truth, severity, unknown-reply state, SLA due, waiting-on, `Solved` status, hidden open case count, opt-out status, and latest AI trace.
- **Certainty Tier**: Pure deterministic plain-English label (`high_approved_match` | `vetoed_low_confidence` | `topic_mismatch` | `correction_routed` | `review_suggested` | `needs_clarification` | `policy_escalated` | `no_trace`) paired with real persisted `confidence: number | null` from migration `0014` (zero fabricated numbers).

---

## Verified Codebase Inventory (`5b7521fe168f8a73acad13cc9ea615e622c0daa2`)

_All items below were inspected directly in `src/desk/desk-server.ts`, `src/desk/desk-store.ts`, `src/desk/admin-health.ts`, `src/core/ai/understanding-trace-store.ts`, `migrations/0014_classifier_precision_and_ppe_intake.up.sql`, `desk/index.html`, `desk/desk.js`, and `desk/admin/admin.js` at `5b7521fe168f8a73acad13cc9ea615e622c0daa2` (`VERIFIED`)._

### 1. Existing Staff Desk & Admin APIs (`REUSE AS-IS`)

| Capability | Existing Endpoint(s) | Verified Handler / Guard | Spec 005 Role |
| --- | --- | --- | --- |
| Auth & session | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | `desk-server.ts:254-315` (env-backed staging passwords, per-IP backoff `A01`/`A18`, HttpOnly cookie) | Add `unified_inbox_enabled` boolean to `/api/auth/me` |
| Scoped cases, triage counts, tasks, unknown replies | `GET /api/cases` | `loadScopedDeskState` (`desk-store.ts:1193`), `role === "staff"` + `staff.allowedQueues`, includes `unknown_replies` (staff + bot-only `persistence_effects`) | Case queue source, SLA/task counts, unknown outbox alert, runtime flags |
| Scoped case detail + timeline + tasks + notes + intake + traces | `GET /api/cases/:id` | `loadScopedCaseDetail` (`desk-store.ts:1636`), `open_case_count` + `visible_open_case_count` + `hidden_open_case_count` + `has_solved_feedback` | Centre chat + right `Worker` / `Case` / `AI` / `History` tabs |
| All scoped conversations (incl. bot-only, `Solved`) | `GET /api/conversations` | `loadScopedConversations` (`desk-store.ts:3022`), `I7` RBAC, `counts.solved`, `visible_open_case_count` / `hidden_open_case_count` | Unified queue conversation source + `Solved` filter |
| Scoped conversation detail + timeline + traces | `GET /api/conversations/:id` | `loadScopedConversationDetail` (`desk-store.ts:3036`), `I7` RBAC, includes `confidence` & `correction_detected` traces | Centre chat + `AI` tab + `Back to bot` for bot-only/resolved conversations |
| Escalate bot-only conversation to human case | `POST /api/conversations/:id/escalate` | `escalateConversationToCase` (`desk-store.ts:3103`), enforces `I4` takeover | Inline **Take over / Escalate** & AI **Human** action |
| Claim, Release, Wait, Resume, Resolve, Reopen | `POST /api/cases/:id/{claim,release,wait,resume,resolve,reopen}` | `desk-server.ts:679-807` (`expected_version`, `waiting_on`, `FROZEN_OUTCOME_CODES`, resolve gate) | Inline status bar + Next-Best-Action + AI **Approve** claim-first guard |
| Hand back conversation to Bot | `POST /api/conversations/:id/handback` | `desk-server.ts:858` (`expected_automation_version`, blocks if any open case remains including hidden restricted cases) | Inline status bar + Next-Best-Action + Close checkbox |
| Reply to worker & internal note | `POST /api/cases/:id/replies`, `POST /api/cases/:id/notes` | `createStaffReply` (`desk-store.ts:682`), `assignee === actor`, `idempotency_key`, opt-out & WA 24h guard | Centre composer + AI **Approve** (exact FAQ wording) & **Edit** |
| Reconcile `unknown` delivery reply | `POST /api/replies/:id/reconcile` | `reconcileUnknownReply` (`desk-store.ts:931`), covers staff + bot-only `persistence_effects`, enforces `^wamid\.` | Inline timeline & queue reconcile control |
| Triage metadata, assignment, presence, tasks | `PATCH /api/cases/:id/triage`, `POST /api/cases/:id/{assign,presence,tasks}`, `POST /api/tasks/:id/{complete,snooze}` | `desk-server.ts:564-662`, target queue RBAC verified | Right `Case` tab + presence banner |
| Approved FAQ catalog & Scoped FAQ Gaps | `GET /api/faqs`, `GET /api/faqs/gaps` | `desk-server.ts:871-885`, `loadScopedFaqGaps` (`desk-store.ts:3330`, strict `I7` RBAC, `excluded_restricted: true`) | AI Suggestion exact wording preview + FAQ Gaps drawer/view |
| LLM status panel & traces | `GET /api/llm-status` | `desk-server.ts:478`, filtered by `staff.allowedQueues`, `admin` gets `403` | Header LLM badge + Right `AI` tab |
| Global automation kill switch & duty | `GET/POST /api/controls/automation`, `POST /api/staff/duty` | `desk-server.ts:538,973-990`, kill switch write requires `canManageKillSwitch` (`joost` only) | Top bar Controls drawer (2-step confirm) + Duty toggle |
| Admin Read-Only Health & Chat Mirror | `GET /api/admin/health`, `GET /api/admin/conversations`, `GET /api/admin/conversations/:id` | `desk-server.ts:382-436`, `role === "admin"` strictly `GET`-only | Upgraded read-only `/admin` Health & Chat Mirror |

### 2. Verified Gaps Requiring Minimal Additive Work (Zero Classifier / Intake / WhatsApp / Contract Changes)

| Gap ID | What Exists on `5b7521f` (`VERIFIED`) | Gap for Spec 005 | Smallest Safe Resolution |
| --- | --- | --- | --- |
| **GAP-01: Feature Flag & SPA Route** | `desk-server.ts:1120` SPA allowlist has `/`, `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale`. No `UNIFIED_INBOX_ENABLED` flag. | Need parallel `/inbox` + `/inbox/:conversationId` and upgraded `/admin` layout behind default-OFF flag with instant rollback. | Add env var `UNIFIED_INBOX_ENABLED` (default `false`), expose `unified_inbox_enabled` in `/api/auth/me`, `GET /api/cases`, and `GET /api/admin/health`; allow `/inbox` & `/inbox/:conversationId` only when enabled (302/fallback to `/board` when OFF). |
| **GAP-02: Durable Per-Operator Unread Cursors** | Unread count is client-memory only; reload or device switch resets unread indicators. | Left queue needs durable per-operator unread state without storing worker text. | **Slice 5A (Easy):** client-session `lastReadAt` map (zero DB change). **Slice 5B (Medium):** additive Migration `0015` table `desk_staff_read_cursors` + `POST /api/conversations/:id/read` + cursor merge in `GET /api/conversations`. |
| **GAP-03: Real `confidence` + Honest Certainty Tier** | Migration `0014` (`migrations/0014_classifier_precision_and_ppe_intake.up.sql`) persists `confidence NUMERIC(4,3) NULL` (veto-only `< 0.85`) and `correction_detected BOOLEAN`. | UI must render plain-English understanding + honest Certainty Tier + real `confidence` (or `—` when null) without ever fabricating scores or bypassing safety rules. | Pure helper `computeCertaintyTier(trace)` in shared `desk/inbox-logic.cjs` returning deterministic plain-English tier (EN/NL) + formatted real `confidence` or `null`. |
| **GAP-04: Persistent AI Suggestion Review Audit** | `POST /api/cases/:id/replies` and `POST /api/conversations/:id/escalate` exist, but there is no persisted `rejected` / `approved` / `edited_and_sent` / `escalated_human` state per `trace_id`. | Rejecting an AI suggestion must stay dismissed across polling/reloads and be auditable with zero PII. | **Slice 5B (Medium):** additive Migration `0015` table `desk_ai_suggestion_reviews` + `POST /api/conversations/:id/ai-suggestion-action` (closed-enum `action` & `reason_code`, `I7` RBAC, zero worker text) returned on conversation/case detail. |
| **GAP-05: Admin Read-Only UX Presentation** | `desk/admin/admin.js` renders basic flat cards and a minimal mirror without `Solved`/`Unknown` filters or plain-English certainty labels. | Goal requires moderator AND admin UX to be dramatically clearer while staying `100% GET`-only. | **Slice 5C (Hard / Admin Parity):** flag-gated layout & filter polish in `desk/admin/` consuming existing `GET /api/admin/health` + `GET /api/admin/conversations*` only (`0` new write endpoints; unit test asserts `0` `POST`/`PUT`/`PATCH`/`DELETE` in `admin.js`). |
| **GAP-06: Shared Pure Inbox Helpers** | `desk/desk.js` is already `4,458` lines (`239 KB`). | Adding Unified Inbox sorting, SLA badges, Next-Best-Action, and Certainty Tier inline would bloat `desk.js` and hinder unit testing. | Create pure, zero-DOM `desk/inbox-logic.cjs` (served at `/inbox-logic.js`, matching `desk/faq-gdpr-rules.cjs` pattern) + modular `desk/inbox.js` & `desk/inbox.css` directly tested by `node --test`. |

---

## Delivery Slices: Easy → Medium → Hard

Each slice ships as its own small Draft PR, RED-first tests, independent `ENG-04` review, and CI 4/4 PASS — with `UNIFIED_INBOX_ENABLED=false` default throughout until Luke approves staging enablement.

### Slice 5A — Easy (Parallel `/inbox` Shell, Queue Priority, Case Truth, Handback & FAQ Gaps — Zero New DB Tables)
- `UNIFIED_INBOX_ENABLED` flag (default `false`, `.env.example` name documented) + `/inbox` & `/inbox/:conversationId` SPA routes + instant rollback to `/board` when OFF.
- Pure shared module `desk/inbox-logic.cjs` (`sortUnifiedQueue`, `formatSlaBadge`, `computeNextBestAction`, `computeCertaintyTier`, `canApproveAiSuggestion`) with exhaustive unit tests.
- Modular `desk/inbox.js` + `desk/inbox.css`: 3-pane desktop (`1440x900`), 2-pane + drawer tablet (`1024x768`), single-pane mobile (`390x844`), fixed-width 4-tab right inspector (`Worker` | `Case` | `AI` | `History`), prioritised left queue with `Solved` / `Needs staff` / `Bot only` / `Waiting` / `Urgent` / `Unknown` filters, inline Case Truth bar + `Back to bot` (respecting `visible_open_case_count` / `hidden_open_case_count`), Next-Best-Action strip, scoped FAQ Gaps drawer (`GET /api/faqs/gaps`), canonical EN/NL labels, and light/dark themes.

### Slice 5B — Medium (AI Suggestion `Approve / Edit / Reject / Human` + Migration `0015` Durable Unread & Review Audit)
- Additive, reversible Migration `0015_unified_inbox_cursors_and_reviews.{up,down}.sql` (`desk_staff_read_cursors`, `desk_ai_suggestion_reviews`) + `MIGRATION_TABLE_CHECKS` entry in `src/desk/admin-health.ts` + `ensureAllBaseMigrations` wiring in `src/vps-start.ts`.
- Endpoints `POST /api/conversations/:id/read` and `POST /api/conversations/:id/ai-suggestion-action` enforcing strict `role === "staff"` + `I7` queue RBAC (`403`/`404` on unauthorized `SUP-08`/`SUP-02` and `403` for `admin`).
- Plain-English **AI Suggestion card** in `/inbox` centre pane (`Approve` with claim-first `409`-safe guard, `Edit`, `Reject` with closed reason code, `Human`) + full `AI` inspector tab trace & review history.
- Real PostgreSQL 18.7 integration tests covering Migration `0015` up/down/reapply, `SUP-08` isolation across `joost`/`elvijs`/`dorine`/`admin`, concurrent `409` claim-before-approve, and durable unread/reject persistence.

### Slice 5C — Hard (Read-Only `/admin` UX Overhaul, Keyboard Triage, Live Presence & Full Storyboard Verification)
- Flag-gated read-only `/admin` UX upgrade (`System Health` KPI cards + upgraded `Chat Mirror (Read-only)` with `Solved`/`Human`/`Bot only`/`Failed`/`Unknown` filters, plain-English AI traces + real `confidence`/`correction_detected`, EN/NL, light/dark, `1440`/`1024`/`390`, `0` mutating calls).
- Keyboard shortcuts (`j`/`k` queue nav, `c` claim, `r` focus reply, `n` focus note, `Ctrl+K`, `Esc`) + inline live presence collision banner (`POST /api/cases/:id/presence`) + `409` conflict recovery UX.
- Full Playwright/headless Chromium storyboard proof (`SB-01`–`SB-10`) across `1440x900`, `1024x768`, and `390x844` in EN/NL and light/dark themes (synthetic data only).

---

## Screenshots & Storyboard Verification Plan (`SB-01`–`SB-10`)

| Frame | Scenario / State | Visual Proof Required |
| --- | --- | --- |
| **SB-01** | Flag OFF rollback (`UNIFIED_INBOX_ENABLED=false`) | `/board`, `/conversations`, `/admin` unchanged; no `/inbox` nav item; `/inbox` redirects to `/board` |
| **SB-02** | Prioritised Queue (`joost`, `1440x900`) | Urgent `SUP-12` pinned top, `Unknown` delivery badge, overdue SLA chip, unread dot, `Needs staff · Bot paused`, waiting-on-worker chip, `Solved` pill, bot-only row, Telegram badge (zero WA 24h badge on TG) |
| **SB-03** | RBAC Isolation (`elvijs` vs `dorine` vs `joost`, `1440x900`) | `elvijs` sees 0 `SUP-08` & 0 `SUP-02`; `dorine` sees `SUP-08` with redacted medical banner; hidden open case shows non-leaking handback notice |
| **SB-04** | Inline Case Truth + Handback + Next-Best-Action | Unclaimed (`Needs staff · Bot paused`) → Claimed → Waiting → Resolved (`☐ Also hand back to bot`) → `Bot answering` |
| **SB-05** | Plain-English AI Suggestion Card (`Approve / Edit / Reject / Human`) | Shows plain-English understanding, `FAQ-PAY-DAY` source preview, Certainty Tier + real `confidence` (and `—` when null), all 4 buttons; risk-flagged/low-confidence trace disables `Approve` |
| **SB-06** | Stable 4-Tab Right Inspector (`Worker`, `Case`, `AI`, `History`) | All 4 tabs captured on the same conversation proving `0 px` width shift & zero tab-bar jump |
| **SB-07** | Bot-Only → Take over/Escalate + Scoped FAQ Gaps | Bot-only shows `Bot answering · No open case` + Take over; FAQ Gaps drawer shows `I7`-scoped gaps (zero `sick`) |
| **SB-08** | Dark Mode + Dutch (`NL`) Locale | Full EN/NL canonical naming & dark-theme contrast check |
| **SB-09** | Tablet (`1024x768`) & Phone (`390x844`) | Zero horizontal overflow, `>= 44px` touch targets, clean Queue ↔ Chat ↔ Details switch, Controls drawer closes phone menu |
| **SB-10** | Read-Only `/admin` Health & Chat Mirror (`1440x900` & `390x844`) | Clean KPI groups, `Solved`/`Human`/`Unknown` mirror filters, plain-English AI trace, zero mutation buttons |

---

## End-to-End Operator Journeys (Acceptance Walkthroughs)

### Journey A — Messy Pay Question with AI Suggestion (`Approve / Edit / Reject`)
1. Worker sends messy English pay question on Telegram; trace records `FAQ-PAY-DAY` (`confidence: 0.91`, zero risk flags).
2. `joost` opens `/inbox`, sees unread item in left queue, clicks it → `POST /api/conversations/:id/read` clears unread durably.
3. Centre pane shows worker message, inline status (`Open · Unassigned · Needs staff · Bot paused`), Next-Best-Action, and **AI Suggestion card**: `"Pay question — Pay day"`, Source `FAQ-PAY-DAY`, Certainty `High — approved card match (0.91)`, with **Approve / Edit / Reject / Human**.
4. `joost` clicks **Approve** (claims first with `expected_version`, then sends exact approved wording via `POST /api/cases/:id/replies`, audits `approved`) or **Edit** (pre-fills composer, no auto-send) or **Reject** (closed reason code, persists across reload).

### Journey B — Restricted Sick Report `SUP-08` & Hidden-Case Handback Guard (`I7`/`I8`)
1. Worker writes `"I am sick today"` → deterministic `SUP-08` (`restricted_welfare`, `visibility: restricted`, health details redacted).
2. `elvijs` and `joost` open `/inbox` → `SUP-08` does **not** appear in queue, search, counts, FAQ gaps, or sibling history; direct `/inbox/<conv_id>` and `POST /api/conversations/<conv_id>/{read,ai-suggestion-action}` return `403`/`404`. If the same worker also has a routine case that `joost` closes, `Back to bot` shows the neutral non-leaking restricted-team notice (`visible_open_case_count === 0 && hidden_open_case_count > 0`).
3. `dorine` (`restricted_welfare`) sees `SUP-08` with redacted placeholder, **Approve** disabled, claims, replies privately, and resolves.

### Journey C — Urgent Safety `SUP-12` Preemption (`I6`)
1. Worker writes `"Forklift hit my colleague, bleeding"` → deterministic `SUP-12` (`safety`, `urgent`), `"Call 112..."` sent immediately.
2. Left queue pins `SUP-12` at top with high-contrast urgent badge; centre Next-Best-Action prompts immediate human claim; AI **Approve** is blocked.

### Journey D — Bot-Only `Solved` / Takeover → Wait → Resolve → Handback
1. Worker gets automatic FAQ answer and taps `Solved` → conversation appears under `Solved` filter with timestamped badge (`automation_state = auto`).
2. `elvijs` reviews timeline & `AI` tab, or clicks **Take over / Escalate** → `POST /api/conversations/:id/escalate` creates claimed case (`human`, `I4`), sends reply, sets `Wait (Worker)`, resumes, resolves with unchecked `☐ Also hand back to bot` opt-in → inline status returns to `Resolved · Bot answering`.

### Journey E — Scoped FAQ Gaps Review & Read-Only `/admin`
1. `joost` opens **FAQ Gaps** from `/inbox`, sees `pay` + `transport` + `other` buckets (`0` `sick` rows) and jumps to `/faqs` to draft an approved update.
2. `admin` (`role: "admin"`) opens `/admin` (`1440` & `390`), inspects System Health KPIs and Chat Mirror (`Solved` / `Human` / `Unknown` filters + plain-English AI trace), and receives `403` on `/inbox` and every staff `/api/*` endpoint.

### Journey F — Instant Rollback
1. Operator/admin sets `UNIFIED_INBOX_ENABLED=false` and restarts `app`.
2. `/inbox` disappears from navigation and redirects cleanly to `/board`; `/admin` returns to baseline view; every case, reply, note, task, and trace remains 100% intact.

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Zero Rollback Friction):** Toggling `UNIFIED_INBOX_ENABLED` from `true` to `false` restores `/board`, `/conversations`, `/faqs`, and `/admin` with `0` lost cases/replies/tasks and `0` console/HTTP errors.
- **SC-002 (Single-Screen Triage Speed):** An operator can triage, claim, and respond to a routine case or review an AI suggestion in `/inbox` in **<= 3 clicks** without leaving `/inbox`.
- **SC-003 (Zero Layout Shift on Inspector):** Switching across all 4 right-pane tabs (`Worker`, `Case`, `AI`, `History`) and across 5 consecutive conversations produces **0 px** horizontal width shift in the inspector container on `1440x900` desktop.
- **SC-004 (Strict RBAC & Privacy):** Real PostgreSQL 18.7 integration tests prove **100% server-side isolation** (`0` leaked `SUP-08` or `SUP-02` items across queue, detail, search, FAQ gaps, read cursors, AI reviews, and sibling history for unauthorised roles; `403` for `/admin` on `/inbox` and all staff mutations; `0` mutating HTTP calls in `desk/admin/admin.js`).
- **SC-005 (Zero AI / Policy Drift):** **0** fabricated confidence numbers when `confidence IS NULL`, **0** auto-sent replies on `Edit` or `Reject`, **0** one-click `Approve` enabled on safety/sick/PII/non-English/low-confidence/correction/opt-out/WA-24h-expired items, and **0** changes to classifier/intake/Telegram/WhatsApp runtime behavior.
- **SC-006 (Conversation/Case Truth Fidelity):** **0** unclaimed/human-handoff cases mislabelled `Bot answering`, **100%** accurate `Solved` badge/filter display, and **100%** non-leaking hidden-open-case handback gating.
- **SC-007 (Responsive & Bilingual Integrity):** Real-size screenshots at `1440x900`, `1024x768`, and `390x844` verify **0 px** horizontal overflow, `>= 44px` phone touch targets, `0` `window.prompt()` calls, and complete EN + NL rendering in light and dark themes across both `/inbox` and `/admin`.
- **SC-008 (Draft & Scroll Preservation):** Background 8-second live polling preserves **100%** of unsent composer text, focus, caret position, and scrolled-up timeline offset across repeated refresh cycles.

---

## Assumptions

- Existing session-cookie Staff Desk authentication (`STAFF_DIRECTORY` + env-backed staging passwords) and `/admin` credential isolation remain unchanged and are reused directly.
- Existing 8-second visibility-aware polling remains the live-update transport for v1 (no WebSockets or SSE daemon required).
- No client-approved numeric worker SLA exists yet; queue SLA badges reflect internal operator `due_at` / `next_update_due` / `waiting_since` follow-up timers and never invent promises to workers.
- WhatsApp remains frozen (`meta_configured=false`); `/inbox` enforces WhatsApp 24h-window guards when inspecting WhatsApp fixtures while hiding WhatsApp 24h chrome on Telegram (`conv_tg_*`).
- Telegram remains the active live test channel; `/inbox` displays verbatim Telegram worker messages (including reply-keyboard taps), disclosures, opt-outs, `Solved` receipts, and clarifying/PPE intake steps without altering Telegram ingress/outbound.
- Implementation task breakdown (`/speckit-tasks`) and feature code will follow independent `ENG-04` review and Luke's approval of this Spec + Plan Draft PR; zero feature code is included in this PR.
