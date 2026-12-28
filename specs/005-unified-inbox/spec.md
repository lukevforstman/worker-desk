# Feature Specification: Unified Inbox (`/inbox`)

**Feature Branch**: `spec/005-unified-inbox`
**Base Revision**: `baac1dbcebecae35b92db0bfdf11e5a994cf95ae` (`main`)
**Created**: 2026-12-28
**Status**: Draft — Spec Only (No Feature Code)
**Authority**: Subordinate to Luke's explicit decisions in Git, `AGENTS.md`, `STATE.md`, `.specify/memory/constitution.md`, and frozen `contracts/` v1.0.
**Input**: User description: "Spec 005 Unified Inbox: parallel /inbox behind flag, old Board/Conversations rollback. Left prioritised queue, centre chat/composer/AI suggestion, right stable Worker/Case/AI/History tabs, case status inside chat, next-best-action, plain AI understood/source/confidence Approve/Edit/Reject/Human, SLA/assignment/unread/waiting, RBAC/sick restricted, reuse APIs/actions/traces, no classifier/intake/WhatsApp change. Inventory APIs/actions/RBAC/gaps, screenshots/storyboard plan, slices easy-medium-hard, acceptance/operator journey."

---

## Executive Summary & Rollout Safety

Today, Staff Desk splits an operator's attention across separate **Board** (`/board`), **Conversations** (`/conversations`), and case-detail views, with collapsible right-side accordions that shift layout height during triage. **Spec 005** specifies a parallel **Unified Inbox** at `/inbox` behind an explicit feature flag (default **OFF**), preserving `/board`, `/conversations`, `/cases/:id`, `/faqs`, and `/admin` intact as an instant zero-data-loss rollback path.

**Hard Scope Boundaries (NON-NEGOTIABLE):**
- **Parallel & Reversible:** `/inbox` is gated by a single flag (default OFF). Turning the flag OFF immediately hides `/inbox` navigation and restores existing `/board` and `/conversations` workflows with zero schema loss or worker impact.
- **Zero Automation Engine Changes:** No changes to classifier logic, Qwen bridge/daemon, clarifying intake state machine, Telegram inline buttons, WhatsApp transport (remains frozen), or frozen `contracts/*.schema.json` v1.0.
- **Strict Reuse & RBAC:** Reuses existing Staff Desk HTTP APIs, case lifecycle actions, intake summaries, and redacted `llm_understanding_traces`. Server-side queue/scope RBAC (`I7`), `SUP-08` restricted welfare isolation, `SUP-12` urgent safety priority (`I6`), and GDPR minimisation (`I8`/`I9`) remain strictly enforced.
- **Public Repo Hygiene:** Synthetic examples only; zero real worker text, tokens, phone numbers, live hostnames, or VPS IPs.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Prioritised Unified Queue & Parallel Rollback (Priority: P1)

As a signed-in coordinator (`elvijs`, `joost`, or `dorine`), I want a single prioritised left queue at `/inbox` showing both open/active human cases and bot-handled conversations I am authorised to see, sorted by urgency, SLA due time, waiting status, and unread activity — while knowing `/board` and `/conversations` remain intact if the `/inbox` flag is disabled.

**Why this priority**: Eliminates tab-hopping between Board and Conversations so urgent safety (`SUP-12`), SLA-due, unread, and unassigned items are never missed, while guaranteeing zero rollout risk via parallel flag-gated rollback.

**Independent Test**: Enable the `/inbox` flag, sign in as `elvijs`, confirm `/inbox` renders the prioritised left queue with unread/waiting/SLA/assignee/channel badges and only `intake`/`operations` items (zero `payroll` or `restricted_welfare` items). Disable the flag and confirm `/board` and `/conversations` work unchanged with zero errors.

**Acceptance Scenarios**:

1. **Given** the Unified Inbox flag is OFF, **When** a staff user loads Staff Desk or visits `/inbox`, **Then** `/inbox` is not exposed in navigation, direct `/inbox` access cleanly falls back or redirects to `/board`, and `/board` + `/conversations` behave identically to `baac1db`.
2. **Given** the Unified Inbox flag is ON and there is an urgent `SUP-12` safety case, an overdue routine case, an unread unassigned case, a waiting-on-worker case, and a bot-only FAQ conversation, **When** `joost` opens `/inbox`, **Then** the left queue prioritises urgent safety first, then overdue/due-soon SLA, then unread/needs-reply items, then waiting items, with clear visual chips for priority/SLA, assignee (or Unassigned), waiting-on party, unread indicator, and channel (`Telegram` / `WhatsApp`).
3. **Given** `elvijs` (`intake`, `operations`) and `dorine` (`intake`, `operations`, `restricted_welfare`) both open `/inbox` while a `SUP-08` sick case and a `SUP-02` payroll case exist, **When** each loads the queue, **Then** `elvijs` sees neither `SUP-08` nor `SUP-02`, `dorine` sees `SUP-08` (with privacy banner and zero medical details) but not `SUP-02`, and `joost` sees `SUP-02` but not `SUP-08`.
4. **Given** an operator selects a queue item and a new worker message arrives on another item during live polling, **When** the queue refreshes, **Then** the newly updated item displays an unread indicator without resetting the operator's active selection, scroll position, or unsent composer draft.

---

### User Story 2 — Centre Conversation View with Inline Case Status & Next-Best-Action (Priority: P1)

As an operator handling a worker conversation in the centre pane, I want to read the complete chronological timeline (worker messages, bot disclosures/FAQ/clarifying prompts, staff replies, internal notes, and system events), see and change the **case status directly inside the chat header/bar**, and follow one clear **next-best-action** prompt without hunting through menus.

**Why this priority**: Operators spend 80% of their time in the centre chat; placing case status transitions and the single recommended next step directly beside the conversation removes misclicks, accidental handbacks, and forgotten claims.

**Independent Test**: Open an unclaimed open case in `/inbox`, verify the inline status bar shows `Open · Unassigned · Bot/Human` and next-best-action recommends `Claim & take over`. Claim in place, send a reply, set `Waiting on worker`, resume, and resolve with an outcome code — verifying every transition persists and updates the inline chat status and audit timeline.

**Acceptance Scenarios**:

1. **Given** an open, unassigned case is selected in `/inbox`, **When** the operator views the centre pane, **Then** the inline status strip displays case state, queue, assignee, automation mode (`Bot` vs `Human`), SLA/due status, and the next-best-action bar highlights **Claim case** as the primary action.
2. **Given** a bot-only conversation (no open case) is selected, **When** the operator wants to intervene, **Then** the inline status strip shows `Bot answering · No open case`, the next-best-action offers **Take over / Escalate to human case**, and clicking it creates/claims a scoped case, switches automation to `human` (`I4`), and unlocks the reply composer immediately.
3. **Given** a claimed case is awaiting a worker response, **When** the operator marks `Wait (Worker)` with a follow-up due time, **Then** the inline status updates to `Waiting on worker` with the due badge, and the next-best-action shifts to `Resume / Follow up`.
4. **Given** a resolved case has `automation_state = human`, **When** the operator views the centre pane, **Then** the next-best-action offers **Hand back to Bot** (only enabled when no sibling open case exists) or **Reopen case**.
5. **Given** an operator is typing a reply or internal note in the composer when background polling fires, **When** new timeline data arrives, **Then** the composer text, focus, caret position, and scrolled-up chat position are preserved intact.

---

### User Story 3 — Plain-English AI Suggestion Review (Approve / Edit / Reject / Human) (Priority: P2)

As an operator reviewing a conversation where the AI classifier/assistant has analysed a worker message or suggested an approved FAQ card, I want a plain-English **AI Suggestion card** inside the centre pane showing **what the AI understood**, its **source** (approved FAQ card ID / deterministic rule / clarifying prompt), and an **honest certainty indicator** (never a fabricated percentage), with four explicit operator actions: **Approve**, **Edit**, **Reject**, and **Human**.

**Why this priority**: Builds operator trust and speeds up accurate replies while strictly preserving human-in-the-loop control and preventing invented policy or misleading AI confidence scores.

**Independent Test**: Open a conversation with an existing `llm_understanding_traces` record suggesting an approved FAQ card (`card_id` present, `applied=false` in shadow or pending review). Verify the card shows plain-English understanding, source card ID/title, honest certainty tier, and lets the operator: (a) **Approve** to send the exact approved FAQ wording via the staff reply flow, (b) **Edit** to load the approved text into the composer for human review before sending, (c) **Reject** to dismiss the suggestion and record why, or (d) **Human** to escalate/take over directly without using the suggestion.

**Acceptance Scenarios**:

1. **Given** a conversation has a recent `llm_understanding_traces` entry with an approved English FAQ `card_id`, **When** the operator views the centre pane, **Then** the AI Suggestion card displays:
   - **What AI understood** in plain English (e.g., `"Pay question — Pay day"` derived from closed enum `topic` + `msg_type` + `reason_code`),
   - **Source** (`card_id`, e.g., `FAQ-PAY-DAY`, or `Deterministic policy rule` / `Clarifying intake`),
   - **Certainty** as an honest, deterministic tier label (e.g., `High — approved card match`, `Review suggested — shadow match`, `Low — unclear / needs clarification`, or `Escalated — safety/policy rule`) with **zero fabricated numeric percentages**,
   - Four buttons: **Approve**, **Edit**, **Reject**, **Human**.
2. **Given** the operator clicks **Approve** on an eligible approved FAQ suggestion on an active/claimed case, **When** confirmed, **Then** the exact approved FAQ card text is dispatched via the existing guarded staff reply flow (`POST /api/cases/:id/replies`, preserving idempotency and 24h window rules for WhatsApp), the suggestion marks as approved, and the decision is audited.
3. **Given** the operator clicks **Edit**, **When** triggered, **Then** the approved card text pre-fills the reply composer (without auto-sending), focuses the composer, and lets the operator edit and explicitly click Send.
4. **Given** the operator clicks **Reject**, **When** triggered, **Then** the suggestion card collapses/marks rejected with an optional short reason (recorded for QA/audit) and zero worker message is sent.
5. **Given** the operator clicks **Human** (or the trace carries any safety/sick/PII/non-English `risk_flags`), **When** triggered or rendered, **Then** **Approve** is blocked for unsafe/restricted/non-English/risk-flagged traces, and **Human** escalates/claims the conversation into human control (`I4`) immediately.
6. **Given** `CLASSIFIER_MODE=off` or no trace exists for a conversation, **When** the operator opens it, **Then** no fake AI suggestion card is fabricated; the **AI** tab honestly shows `"No AI trace for this conversation"`.

---

### User Story 4 — Stable Four-Tab Right Inspector (`Worker` | `Case` | `AI` | `History`) (Priority: P2)

As an operator working quickly across many cases, I want a **fixed-width, non-jumping right-hand inspector** with exactly four stable tabs — **Worker**, **Case**, **AI**, and **History** — so every control stays in a predictable position regardless of which conversation I open.

**Why this priority**: Replaces nested, shifting accordions with predictable muscle-memory navigation, keeping worker context, case triage/tasks, AI understanding/traces, and full audit history one click away without obscuring the chat.

**Independent Test**: Switch across 5 different conversations (bot-only, open routine, waiting payroll, restricted sick `SUP-08`, resolved) and click through `Worker`, `Case`, `AI`, and `History`. Verify the right panel width and tab bar position never jump, each tab shows accurate scoped data, and the active tab persists cleanly across selection switches.

**Acceptance Scenarios**:

1. **Given** the operator is on `/inbox` on desktop (`>= 1200px`), **When** switching between conversations, **Then** the right inspector maintains a stable width and preserves the 4-tab bar (`Worker`, `Case`, `AI`, `History`) at the exact same vertical position without layout shift.
2. **Given** the **Worker** tab is active, **When** viewing a Telegram or WhatsApp conversation, **Then** it shows masked/sanitized worker identity, channel, language, opt-in/opt-out status, first-contact disclosure status, and active/completed clarifying intake summary (strictly redacted; zero raw Telegram IDs or raw phone/BSN/IBAN).
3. **Given** the **Case** tab is active, **When** a case exists, **Then** it shows queue, priority, category, tags, assignee (with suggested assignee), SLA due date, waiting-on state, follow-up tasks (`create`/`complete`/`snooze`), and internal notes; when no case exists (bot-only), it shows a clean empty state with a single **Create / Escalate case** button.
4. **Given** the **AI** tab is active, **When** viewing any conversation, **Then** it lists chronological redacted `llm_understanding_traces` (time, mode, stage, plain-English understanding, `card_id` / `intake_question_id`, risk flags, applied yes/no, latency, error) plus current LLM bridge status (`OFF`/`SHADOW`/`ON` + PC Online/Offline).
5. **Given** the **History** tab is active, **When** viewing a conversation, **Then** it shows sibling/past cases for the same opaque `worker_ref` (scoped to the operator's `allowedQueues` only — never leaking restricted sibling cases!) and case audit events (`case_events`).

---

### User Story 5 — Responsive Tablet & Phone Access & Keyboard Productivity (Priority: P3)

As a coordinator checking urgent cases on a tablet or phone, or triaging rapidly on desktop, I want `/inbox` to adapt cleanly across desktop (3-pane), tablet (2-pane + inspector drawer), and phone (single-pane with Queue / Chat / Details tabs) without horizontal overflow, and support keyboard queue navigation (`j`/`k`, `Ctrl+K`, `Esc`).

**Why this priority**: Ensures coordinators on duty can triage urgent cases on mobile without broken layouts while giving desktop power users fast keyboard triage.

**Independent Test**: Render `/inbox` at `1440x900`, `1024x768`, and `390x844` viewports; verify zero horizontal scroll, readable typography, reachable primary actions, and working phone tab switch between Queue, Chat, and Details.

**Acceptance Scenarios**:

1. **Given** a `390x844` phone viewport with `/inbox` enabled, **When** the operator selects a queue item, **Then** the view switches cleanly to the Chat pane with a back-to-queue control and a Details drawer/tab for `Worker | Case | AI | History`, with zero horizontal overflow.
2. **Given** a `1024x768` tablet viewport, **When** viewing `/inbox`, **Then** Queue and Chat sit side-by-side and the 4-tab Inspector opens cleanly as a slide-over drawer without crushing the chat timeline.

---

### Edge Cases

- **Concurrent Claim / Version Conflict (`409`):** Two operators click **Claim** or **Approve** on the same case simultaneously → the second receives a clear localized conflict notice (`"Case updated by another colleague — refreshed"`), reloads fresh state, and never double-sends a reply.
- **Staff Takeover Race (`I4`):** A worker message triggers a pending bot FAQ/follow-up at the same instant an operator clicks **Take over / Claim** → existing core takeover suppresses pending bot replies; `/inbox` shows `Human handling` immediately.
- **Global Kill Switch OFF:** When automation is paused globally, `/inbox` displays the existing paused banner, blocks automated FAQ/bot handback claims appropriately, and continues allowing human staff replies.
- **Sick `SUP-08` Restricted Welfare Leak Guard (`I7`/`I8`):** An operator without `restricted_welfare` (`elvijs`, `joost`) who deep-links `/inbox?conversation=<sick_conv_id>` or `/inbox?case=<sick_case_id>` receives server-side `403`/`404` and sees zero worker text, zero trace metadata, and zero sibling-case hint.
- **Admin Role Isolation:** The dedicated `/admin` account (`role: "admin"`) remains strictly blocked (`403`) from `/inbox` and all staff `/api/*` mutation routes, and `/admin` remains strictly read-only (`GET`-only).
- **WhatsApp 24h Window Expired (Frozen Transport Readiness):** If a WhatsApp case's 24h window is expired, the composer and AI Suggestion **Approve** button remain disabled with the existing window-expired notice (no unapproved template bypass; WhatsApp stays frozen).
- **Worker Opted Out (`STOP`):** If a Telegram worker has opted out, the composer and AI Suggestion **Approve** button are disabled with a clear `"Worker opted out — outbound replies blocked"` banner.
- **Unknown Delivery State (`reply.state === "unknown"`):** Outbox replies in `unknown` state surface the existing manual **Reconcile** control (`accepted` / `failed` + optional `provider_message_id`) inline on the timeline — never auto-resending.
- **AI Bridge Offline / Timeout / No Trace:** When the local Qwen daemon is offline or timed out, the AI tab and header indicator honestly display `PC Offline` / `Timeout — human fallback` without blocking manual replies.
- **Flag Rollback Mid-Session:** If the `/inbox` flag is switched OFF on deployment, any browser tab refreshing `/inbox` gracefully lands on `/board` with zero broken state or lost DB data.

---

## Requirements *(mandatory)*

### Functional Requirements

#### Rollout & Rollback
- **FR-001**: System MUST serve the Unified Inbox at `/inbox` (and `/inbox/:conversationId` or query-scoped deep links) strictly behind a dedicated runtime feature flag (`UNIFIED_INBOX_ENABLED`, default `false` / OFF).
- **FR-002**: When the Unified Inbox flag is OFF, existing `/board`, `/conversations`, `/cases/:id`, `/faqs`, and `/admin` routes MUST operate identically to `baac1db` with zero regressions; when ON, `/board` and `/conversations` MUST remain accessible as fallback links during pilot rollout.
- **FR-003**: System MUST NOT modify classifier prompts/thresholds/schema, clarifying intake state machine, Telegram inline button behavior, WhatsApp transport status (frozen), or frozen `contracts/*.schema.json` v1.0.

#### Left Pane — Prioritised Unified Queue
- **FR-004**: The left queue MUST unify scoped human cases and scoped bot-only/active conversations into one prioritised list filtered strictly by the signed-in operator's server-side `allowedQueues`.
- **FR-005**: Queue sorting MUST deterministically prioritise: (1) urgent safety (`SUP-12` / `urgent`), (2) overdue or due-soon SLA (`due_at` / `next_update_due`), (3) unread worker activity / needs human reply, (4) unassigned open cases, (5) waiting cases, (6) active/recent bot-only conversations, (7) recently resolved conversations (filterable).
- **FR-006**: Each queue row MUST show concise, zero-PII operational cues: sanitized worker display name, channel badge (`Telegram` / `WhatsApp`), queue/priority/SLA due chip, assignee (or `Unassigned`), `waiting_on` badge (`Waiting: Worker` / `Waiting: Internal`), unread dot/count, automation mode (`Bot` / `Human`), and last-activity timestamp.
- **FR-007**: Queue controls MUST support quick filter views (`All Active`, `Mine`, `Unassigned`, `Urgent / SLA`, `Waiting`, `Bot only`, `Resolved`) plus client/server search across sanitized name, case ID, and topic/tags without leaking out-of-scope cases.
- **FR-008**: Unread state MUST accurately indicate when a worker message arrived after the operator last viewed that conversation, clear when the operator opens/reads the conversation, and avoid false resets on background polling.

#### Centre Pane — Chat, Inline Case Status, Next-Best-Action & AI Suggestion
- **FR-009**: The centre pane MUST render the full deterministic timeline (`sortTimelineDeterministic`) including worker messages, `/start`, disclosure, `STOP` opt-out, safety (`Call 112`), FAQ replies, clarifying follow-ups, staff replies (with delivery state & `unknown` reconcile), and internal notes, with date and case dividers.
- **FR-010**: The centre pane MUST embed an inline **Case Status bar** showing current state (`Bot only`, `Open`, `Claimed`, `Waiting`, `Resolved`), queue, assignee, SLA due status, automation state (`Bot` / `Human`), and direct status transitions (`Claim`, `Wait`, `Resume`, `Resolve`, `Reopen`, `Release`, `Hand back to Bot`, `Escalate to case`) reusing existing server-side transition guards (`expected_version`, resolve gate, handback gate).
- **FR-011**: The centre pane MUST display one deterministic **Next-Best-Action** strip tailored to the conversation's exact live state (e.g., `Urgent safety — claim & contact worker`, `Unassigned — claim case`, `AI suggestion ready — review`, `Reply needed`, `Waiting on worker — follow up due`, `Bot active — monitor or take over`, `Resolved — hand back to Bot`).
- **FR-012**: When a conversation has an actionable AI understanding/card suggestion (and zero blocking risk flags), the centre pane MUST render a plain-English **AI Suggestion card** showing:
  - Plain-English **What AI understood** (derived from closed enums `topic`, `msg_type`, `reason_code`),
  - **Source** (exact approved `card_id` + preview of approved card wording, or deterministic rule / clarifying card ID),
  - Honest **Certainty** tier derived strictly from deterministic trace/rule signals (NEVER a fabricated numeric confidence score),
  - Four explicit actions: **Approve** (sends exact approved FAQ wording via existing staff reply guard), **Edit** (populates composer without auto-sending), **Reject** (dismisses & audits rejection with optional reason), and **Human** (claims/escalates to human handling without sending AI suggestion).
- **FR-013**: Safety, sick (`SUP-08`), PII, attachment, and non-English risk flags MUST disable one-click **Approve** and highlight human handling first.
- **FR-014**: The reply / internal-note composer MUST preserve unsent drafts, focus, caret position, and scrolled-up timeline position across live polling updates, enforce idempotency keys on send, and disable outbound sends when the worker opted out or (for WhatsApp) the 24h window expired.

#### Right Pane — Stable 4-Tab Inspector (`Worker` | `Case` | `AI` | `History`)
- **FR-015**: The right pane MUST present four fixed tabs — **Worker**, **Case**, **AI**, and **History** — with constant pane width and zero layout jump when switching tabs or conversations.
- **FR-016**: **Worker** tab MUST display sanitized worker profile fields, channel, language, opt-out/disclosure status, and redacted intake summary (never raw Telegram IDs, raw phone numbers, BSN, IBAN, or medical diagnoses).
- **FR-017**: **Case** tab MUST reuse existing triage controls (priority, category, tags, due date, waiting-on, assignee + suggested assignee, follow-up tasks, internal notes) and show a clean no-case empty state with one-click escalation for bot-only conversations.
- **FR-018**: **AI** tab MUST display chronological redacted `llm_understanding_traces` for the conversation plus live LLM status (`mode`, `provider`, `model`, `PC Online`/`Offline`), honestly showing empty state when `CLASSIFIER_MODE=off` or no trace exists.
- **FR-019**: **History** tab MUST display scoped sibling/historical cases for the same opaque `worker_ref` (strictly filtered by `staff.allowedQueues`) and case audit timeline events (`case_events`).

#### Security, RBAC, Localization & Accessibility
- **FR-020**: Every `/inbox` view and backing endpoint MUST enforce server-side `role === "staff"` and `staff.allowedQueues` (`I7`), keeping `SUP-08` (`restricted_welfare`) strictly isolated to welfare-authorised staff (`dorine`) and `payroll` isolated to payroll-authorised staff (`joost`).
- **FR-021**: All new `/inbox` labels, status chips, certainty tiers, next-best-action hints, and error messages MUST support both **EN** and **NL** (matching existing Desk language toggle) and light/dark themes.
- **FR-022**: `/inbox` MUST maintain zero PII in client logs, zero raw secrets/tokens/IPs in responses, and zero `POST`/`PUT`/`PATCH`/`DELETE` drift in read-only `/admin`.

---

### Key Entities *(conceptual)*

- **Unified Queue Item**: A normalised view representing one worker conversation (`conversation_id`, opaque `worker_ref`), optionally linked to its current active/latest scoped case (`case_id`, `sup_id`, `queue`, `state`, `severity`, `assignee`, `due_at`, `waiting_on`, `waiting_since`), enriched with `channel`, `automation_state`, `last_message_at`, `unread_for_actor`, and `has_ai_suggestion`.
- **Operator Read Cursor** *(minimal additive gap — see Inventory)*: Per-`(environment, actor, conversation_id)` `last_read_at` timestamp so unread state persists accurately across reloads and devices without storing message text.
- **AI Suggestion Review Event** *(minimal additive gap — see Inventory)*: Audited operator decision (`approved` | `edited_and_sent` | `rejected` | `escalated_human`) linked to `(conversation_id, case_id, trace_id, card_id, actor, reason, at)` with zero raw worker text.
- **Next-Best-Action**: Pure deterministic recommendation `{ action_id, label_en, label_nl, tone, primary_cta }` computed strictly from live case state, severity, SLA due, waiting-on, automation mode, opt-out status, and latest AI trace.
- **Certainty Tier**: Pure deterministic plain-English label (`high_approved_match` | `review_suggested` | `low_needs_clarification` | `policy_escalated` | `no_trace`) derived strictly from existing `llm_understanding_traces` + deterministic routing state (zero fabricated numbers).

---

## Verified Codebase Inventory: APIs, Actions, RBAC & Exact Gaps

_All items below were inspected directly in `src/desk/desk-server.ts`, `src/desk/desk-store.ts`, `src/desk/triage-store.ts`, `src/core/ai/understanding-trace-store.ts`, and `desk/index.html` at `baac1dbcebecae35b92db0bfdf11e5a994cf95ae` (`VERIFIED`)._

### 1. Existing Staff Desk APIs & Actions (`REUSE AS-IS`)

| Capability | Existing Endpoint(s) | Guard / RBAC (`VERIFIED`) | Unified Inbox Role |
| --- | --- | --- | --- |
| Auth & session | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | Env-backed staging passwords, per-IP backoff (`A01`/`A18`), HttpOnly cookie | Reuse unchanged |
| Scoped cases + counts + duty + runtime | `GET /api/cases` | `role === "staff"` + `staff.allowedQueues` | Case queue source, task counts, runtime/LLM indicators |
| Scoped case detail + timeline + tasks + notes + intake + traces | `GET /api/cases/:id` | `role === "staff"` + case queue in `staff.allowedQueues` (`403` otherwise) | Centre chat + right `Worker` / `Case` / `AI` / `History` tabs |
| All scoped conversations (incl. bot-only) | `GET /api/conversations` | `role === "staff"` + `I7` queue isolation | Bot-only + unified queue source |
| Scoped conversation detail + timeline + traces | `GET /api/conversations/:id` | `role === "staff"` + `I7` queue isolation | Centre chat + AI tab for bot-only conversations |
| Escalate bot-only conversation to human case | `POST /api/conversations/:id/escalate` | `role === "staff"`, queue in `staff.allowedQueues`, enforces `I4` takeover | Inline **Take over / Escalate** & AI **Human** action |
| Claim & human takeover (`I4`) | `POST /api/cases/:id/claim` | `expected_version`, suppresses pending `faq`/`follow_up` + stops active intake | Inline status bar + Next-Best-Action + AI **Human** |
| Release / Wait / Resume / Resolve / Reopen | `POST /api/cases/:id/{release,wait,resume,resolve,reopen}` | `expected_version`, `waiting_on` (`worker`/`internal`), `FROZEN_OUTCOME_CODES`, resolve gate | Inline status bar + Next-Best-Action |
| Hand back conversation to Bot | `POST /api/conversations/:id/handback` | `expected_automation_version`, blocks if any open case remains | Inline status bar + Next-Best-Action on resolved |
| Reply to worker & internal note | `POST /api/cases/:id/replies`, `POST /api/cases/:id/notes` | Idempotency key, opt-out guard, WhatsApp 24h window guard | Centre composer + AI **Approve** (exact FAQ text) & **Edit** |
| Reconcile `unknown` delivery reply | `POST /api/replies/:id/reconcile` | Scoped staff only (`accepted`/`failed` + optional `provider_message_id`) | Inline timeline reconcile control |
| Triage metadata & assignment & presence | `PATCH /api/cases/:id/triage`, `POST /api/cases/:id/assign`, `POST /api/cases/:id/presence` | Target assignee queue RBAC verified (`assignOrReassignCase`), live viewer heartbeat | Right `Case` tab + collision awareness |
| Follow-up tasks | `POST /api/cases/:id/tasks`, `POST /api/tasks/:id/{complete,snooze}` | Scoped to case queue | Right `Case` tab |
| Approved FAQ lookup (for card text preview) | `GET /api/faqs` | `role === "staff"` | AI Suggestion approved wording preview (`card_id` -> exact approved text) |
| LLM status panel & traces | `GET /api/llm-status` | `role === "staff"` (filtered by `staff.allowedQueues`, `admin` gets `403`) | Header LLM badge + Right `AI` tab |
| Global automation kill switch & duty | `GET/POST /api/controls/automation`, `POST /api/staff/duty` | Kill switch write requires `canManageKillSwitch` (`joost` only) | Top bar Controls drawer + Duty toggle |

### 2. Verified RBAC Matrix (`baac1db`)

| Account | `role` | `allowedQueues` | `SUP-08` Sick (`restricted_welfare`) | `SUP-02` Payroll (`payroll`) | `SUP-12` Safety (`safety`) | Kill Switch Write | `/admin` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `joost` | `staff` | `intake`, `operations`, `payroll`, `safety` | **BLOCKED (403/hidden)** | Allowed | Allowed | **Allowed** | **403** |
| `elvijs` | `staff` | `intake`, `operations` | **BLOCKED (403/hidden)** | **BLOCKED (403/hidden)** | **BLOCKED (403/hidden)** | **403** | **403** |
| `dorine` | `staff` | `intake`, `operations`, `restricted_welfare` | **Allowed (redacted)** | **BLOCKED (403/hidden)** | **BLOCKED (403/hidden)** | **403** | **403** |
| `desk-admin` | `admin` | `[]` (read-only health/mirror) | Read-only via `/admin` only | Read-only via `/admin` only | Read-only via `/admin` only | **403** | **GET-only** |

### 3. Verified Gaps Requiring Minimal Additive Work (Zero Classifier / Intake / WhatsApp Changes)

| Gap ID | What Exists Today (`VERIFIED`) | Gap for Spec 005 | Smallest Ponytail Resolution |
| --- | --- | --- | --- |
| **GAP-01: Feature Flag & SPA Route** | `desk-server.ts` SPA allowlist has `/`, `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`. No `UNIFIED_INBOX_ENABLED` flag. | Need parallel `/inbox` gated behind default-OFF flag with instant rollback. | Add env var `UNIFIED_INBOX_ENABLED` (default `false`), expose `unified_inbox_enabled` in `runtime_status` / `/api/auth/me`, serve SPA on `/inbox` (and `/inbox/:id`) only when enabled (otherwise redirect/fallback to `/board`). |
| **GAP-02: Per-Operator Unread Tracking** | Browser tab badge exists client-side in `desk.js` only; no durable per-operator `last_read_at` table in `desk-store.ts`. | Reloading or switching devices loses unread dots on left queue rows. | **Slice 1 (Easy):** local per-tab `lastReadAt` map for zero-DB MVP. **Slice 2 (Medium):** tiny idempotent `desk_staff_read_cursors (environment, actor, conversation_id, last_read_at)` table + `POST /api/conversations/:id/read` (zero PII, additive). |
| **GAP-03: Numeric AI `confidence` Absent** | `ModelClassification` & `llm_understanding_traces` store 8 closed fields (`msg_type`, `topic`, `card_id`, `needs_intake`, `intake_question_id`, `language`, `risk_flags`, `reason_code`, `applied`, `final_outcome`, `error_code`, `latency_ms`) — **no numeric `confidence` column**. | Spec calls for plain-English AI understood / source / confidence **without changing classifier**. | Derive honest, deterministic **Certainty Tier** purely from existing trace + routing fields (`High — approved match`, `Review suggested`, `Low — needs clarification`, `Escalated — safety/policy`). Explicitly ban fake percentages. |
| **GAP-04: AI Suggestion Approve / Edit / Reject Audit** | `POST /api/cases/:id/replies` sends replies and `POST /api/conversations/:id/escalate` handles human takeover, but there is no persisted `rejected` state for a trace suggestion. | Rejecting a suggestion needs to stay dismissed across polling/reloads and be auditable (`case_events` / audit log). | **Slice 2 (Medium):** add `POST /api/conversations/:id/ai-suggestion-action` (`action: "approve" | "edit" | "reject" | "human"`, `trace_id`, optional short `reason`) writing a redacted `case_events` / `persistence_audit_log` entry (and reusing existing reply/escalate flows — zero classifier changes). |
| **GAP-05: Unified Queue Read Efficiency** | Currently requires two fetches (`GET /api/cases` + `GET /api/conversations`) merged client-side. | Works cleanly in Slice 1 (reuse as-is!), may want single sorted payload later if volume grows. | **Slice 1 (Easy):** merge `GET /api/cases` + `GET /api/conversations` deterministically in UI helper (0 backend API churn!). **Slice 3 (Hard, optional):** add read-only `GET /api/inbox` aggregator reusing the same server-side RBAC + read cursors if polling latency warrants it. |
| **GAP-06: SLA Breach Indicator Standardisation** | `due_at`, `next_update_due`, `waiting_on`, `waiting_since`, `next_task_due_at`, and `isDueTodayOrEarlier` exist (`VERIFIED`). | No single unified SLA badge taxonomy (`Overdue`, `Due <2h`, `Due today`, `No SLA`) across queue rows + inline chat header. | Pure shared formatter helper using existing `due_at` / `next_update_due` / `waiting_since` fields (zero invented worker-facing SLA promises!). |

---

## Delivery Slices: Easy → Medium → Hard

Each slice ships as its own small Draft PR (`<= ~400` changed lines where practical), RED-first tests, independent `ENG-04` review, and CI 4/4 PASS — with `UNIFIED_INBOX_ENABLED=false` default throughout until Luke approves staging enablement.

### Slice 1 — Easy (Foundation & Parallel Shell, Zero New DB Tables)
- **Scope:**
  - `UNIFIED_INBOX_ENABLED` flag (default `false`) + `/inbox` route + nav toggle (hidden when OFF) + clean rollback to `/board` & `/conversations`.
  - Three-pane CSS/HTML layout (`1440x900` desktop, `1024x768` tablet drawer, `390x844` phone tabs) with fixed-width stable 4-tab right inspector (`Worker` | `Case` | `AI` | `History`).
  - Client-merged prioritised left queue from existing `GET /api/cases` + `GET /api/conversations` (sorting, priority/SLA/assignee/waiting/channel badges, quick filter chips, in-memory unread dots).
  - Centre timeline (`sortTimelineDeterministic`), inline **Case Status bar** wired to existing claim/wait/resume/resolve/reopen/handback/escalate APIs, and existing composer (draft/scroll preservation across 8s polling).
- **Risk:** Very low — purely additive UI + flag gate; zero DB changes, zero backend logic risk.

### Slice 2 — Medium (Next-Best-Action, Plain-English AI Suggestion & Durable Unread)
- **Scope:**
  - Deterministic **Next-Best-Action** strip in centre pane (pure function + unit tests covering every case/conversation state).
  - Plain-English **AI Suggestion card** inside centre pane: What AI understood, Source (`card_id` + exact approved FAQ card text from `GET /api/faqs`), honest deterministic **Certainty Tier** (zero fabricated %), and **Approve / Edit / Reject / Human** actions with safety/sick/PII/non-EN gating.
  - Minimal additive persistence: `desk_staff_read_cursors` (`POST /api/conversations/:id/read`) for durable per-operator unread state + `POST /api/conversations/:id/ai-suggestion-action` redacted audit recording for Reject/Approve/Edit/Human.
  - Right **AI** tab full redacted trace list + live bridge status (`OFF`/`SHADOW`/`ON` + `PC Online`/`Offline`).
- **Risk:** Moderate — touches `desk-server.ts` / `desk-store.ts` additively; proven with real PostgreSQL 18.7 integration + RBAC tests (`joost`/`elvijs`/`dorine`/`admin`).

### Slice 3 — Hard (Keyboard Triage, Polish, Collision Hardening & Optional Aggregator)
- **Scope:**
  - Keyboard shortcuts (`j`/`k` queue navigation, `c` claim, `r` focus reply, `n` focus note, `Esc` close popover/drawer, `Ctrl+K` command palette integration).
  - Live presence indicator (`POST /api/cases/:id/presence`) inside inline chat header to warn when a colleague is viewing the same case + graceful `409` optimistic-lock conflict recovery UX.
  - Optional read-only `GET /api/inbox` server-side queue aggregator (only if Slice 2 profiling shows two-endpoint polling overhead) + accessibility audit (focus traps, ARIA tabs/live regions, contrast in light & dark themes, EN/NL parity).
- **Risk:** Higher polish/concurrency surface — verified with concurrent `409` PG tests + full screenshot storyboard across all viewports.

---

## Screenshots & Storyboard Verification Plan

Before any implementation slice is marked ready for Luke's approval, automated headless browser captures MUST verify real-size viewports (synthetic data only, zero secrets/hostnames) for every frame below:

### Required Viewport Matrix
1. **Desktop (`1440x900`)** — full 3-pane Unified Inbox (`Left Queue` + `Centre Chat/AI/Composer` + `Right 4-Tab Inspector`).
2. **Tablet (`1024x768`)** — 2-pane (`Queue` + `Chat`) + Inspector slide-over drawer open/closed.
3. **Phone (`390x844`)** — single-pane with clean Queue ↔ Chat ↔ Details switching and zero horizontal overflow.

### Operator Storyboard Frames (Must Be Captured & Visually Reviewed)

| Frame | Scenario / State | Visual Proof Required |
| --- | --- | --- |
| **SB-01** | Flag OFF rollback | `/board` & `/conversations` unchanged; no `/inbox` nav item |
| **SB-02** | Prioritised Queue (`joost`, Desktop `1440x900`) | Urgent `SUP-12` pinned top, overdue SLA chip, unread dot, unassigned badge, waiting-on-worker chip, bot-only row, Telegram/WhatsApp badges |
| **SB-03** | RBAC Isolation (`elvijs` vs `dorine`, Desktop) | `elvijs` sees 0 `SUP-08` & 0 `SUP-02`; `dorine` sees `SUP-08` with redacted medical banner |
| **SB-04** | Inline Case Status + Next-Best-Action (Unclaimed → Claimed → Waiting → Resolved) | Status strip updates in place inside chat header; single clear next-best-action CTA |
| **SB-05** | Plain-English AI Suggestion Card (`Approve / Edit / Reject / Human`) | Shows plain-English understanding, `FAQ-PAY-DAY` source, honest Certainty Tier (no fake %), and all 4 buttons; risk-flagged trace disables `Approve` |
| **SB-06** | Stable 4-Tab Right Inspector (`Worker`, `Case`, `AI`, `History`) | All 4 tabs captured on the same conversation proving identical panel width & zero tab-bar jump |
| **SB-07** | Bot-Only Conversation → Escalate to Human | Shows `Bot answering · No open case`, one-click Take over/Escalate unlocks composer |
| **SB-08** | Dark Mode + Dutch (`NL`) Locale | Full EN/NL localization & dark-theme contrast check |
| **SB-09** | Tablet (`1024x768`) & Phone (`390x844`) | Zero horizontal overflow, reachable composer & status actions, clean drawer/tabs |

---

## End-to-End Operator Journeys (Acceptance Walkthroughs)

### Journey A — Pay Question with AI Suggestion (Happy Path + Edit/Reject)
1. Worker sends messy English pay question on Telegram; classifier records redacted trace suggesting `FAQ-PAY-DAY` (`applied=false` in shadow or human-review case).
2. `joost` opens `/inbox`, sees unread item in left queue, clicks it → unread clears.
3. Centre pane shows worker message, inline status (`Open · Unassigned`), Next-Best-Action (`Claim & review AI suggestion`), and the **AI Suggestion card**: `"Pay question — Pay day"`, Source `FAQ-PAY-DAY`, Certainty `Review suggested — approved card match`, with **Approve / Edit / Reject / Human**.
4. `joost` clicks **Approve** (or **Edit** → reviews wording → Send) → exact approved wording sends via `POST /api/cases/:id/replies`, case marks `Claimed · Human`, timeline shows delivered reply, and right `AI` tab records the reviewed decision.

### Journey B — Restricted Sick Report `SUP-08` (Privacy & RBAC Gate)
1. Worker taps `Sick` or writes `"I am sick today"` → deterministic `SUP-08` (`restricted_welfare`, `visibility: restricted`, health details redacted in transcript).
2. `elvijs` (`intake`, `operations`) and `joost` (`intake`, `operations`, `payroll`, `safety`) open `/inbox` → `SUP-08` does **not** appear in queue, search, counts, or sibling history; direct URL `/inbox/<conv_id>` returns `403`/`404`.
3. `dorine` (`restricted_welfare`) opens `/inbox` → sees `SUP-08` with redacted transcript placeholder, zero AI **Approve** button (policy/sick gate first), claims, replies privately, and resolves with outcome code.

### Journey C — Urgent Safety `SUP-12` Preemption (`I6`)
1. Worker writes `"Forklift hit my colleague, bleeding"` → deterministic `SUP-12` (`safety`, `urgent`), `"Call 112..."` sent immediately.
2. Left queue pins `SUP-12` at top with high-contrast urgent badge; centre Next-Best-Action prompts immediate human claim; AI Suggestion **Approve** is blocked.

### Journey D — Bot-Only Conversation → Human Takeover → Wait → Resolve → Handback
1. Worker gets automatic FAQ answer (`0` cases, `automation_state = auto`).
2. `elvijs` filters `Bot only` in `/inbox`, reviews timeline & `AI` tab, clicks **Take over / Escalate** → `POST /api/conversations/:id/escalate` creates claimed case and switches to `human` (`I4`).
3. `elvijs` sends reply, clicks **Wait (Worker)** (`due +2h`), later clicks **Resume**, then **Resolve** (`answered`), then **Hand back to Bot** → inline status returns to `Resolved · Bot answering`.

### Journey E — Instant Rollback
1. Operator/admin sets `UNIFIED_INBOX_ENABLED=false` and restarts app.
2. `/inbox` disappears from navigation and redirects cleanly to `/board`; every case, reply, note, task, and trace created during `/inbox` usage is 100% visible in `/board` and `/conversations`.

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Zero Rollback Friction):** Toggling `UNIFIED_INBOX_ENABLED` from `true` to `false` restores `/board` and `/conversations` with `0` lost cases/replies/tasks and `0` console/HTTP errors.
- **SC-002 (Single-Screen Triage Speed):** An operator can triage, claim, and respond to a routine case or approve/edit an AI suggestion in `/inbox` in **<= 3 clicks** without leaving `/inbox`.
- **SC-003 (Zero Layout Shift on Inspector):** Switching across all 4 right-pane tabs (`Worker`, `Case`, `AI`, `History`) and across 5 consecutive conversations produces **0 px** horizontal width shift in the inspector container on `1440x900` desktop.
- **SC-004 (Strict RBAC & Privacy):** Automated PostgreSQL integration tests prove **100% server-side isolation** (`0` leaked `SUP-08` or `SUP-02` items across queue, detail, search, AI traces, and sibling history for unauthorised roles; `403` for `/admin` on all staff mutations).
- **SC-005 (Zero AI / Policy Drift):** **0** fabricated numeric confidence percentages, **0** auto-sent replies on `Edit` or `Reject`, **0** one-click `Approve` enabled on safety/sick/PII/non-English risk-flagged items, and **0** changes to classifier/intake/WhatsApp runtime behavior.
- **SC-006 (Responsive Integrity):** Real-size screenshots at `1440x900`, `1024x768`, and `390x844` verify **0 px** horizontal overflow and complete EN + NL rendering in light and dark themes.
- **SC-007 (Draft & Scroll Preservation):** Background live polling preserves **100%** of unsent composer text, focus, caret position, and scrolled-up timeline offset across repeated refresh cycles.

---

## Assumptions

- Existing session-cookie Staff Desk authentication (`STAFF_DIRECTORY` + env-backed staging passwords) and `/admin` isolation remain unchanged and are reused directly.
- Existing 8-second visibility-aware polling remains the live-update transport for v1 (no WebSockets or SSE daemon required).
- No client-approved numeric worker SLA exists yet; queue SLA badges reflect internal operator `due_at` / `next_update_due` / `waiting_since` follow-up timers and never invent promises to workers.
- WhatsApp remains frozen (`meta_configured=false`); `/inbox` renders WhatsApp channel badges and 24h-window guards consistently from existing data without enabling live Meta sending.
- Telegram remains the active live test channel; `/inbox` displays Telegram messages, disclosures, opt-outs, and button-selected messages from the existing timeline without altering Telegram ingress/outbound.
- Implementation planning (`/speckit-plan`) and task breakdown (`/speckit-tasks`) will follow Luke's review and approval of this Draft Spec PR; zero feature code is included in this PR.
