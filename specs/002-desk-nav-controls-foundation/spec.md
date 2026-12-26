# Feature Specification: Worker Desk Navigation, Safe Controls & Task-Card Foundation (Slice 1)

**Feature Branch**: `feat/002-desk-nav-controls-slice1`

**Created**: 2026-12-26

**Status**: Draft

**Input**: User description: "Luke GO Option B, Slice 1 first only: clean bookmarkable navigation routes and predictable browser Back behavior (Board URL always full board, Messages/Conversations, FAQ Studio), lead-only Controls drawer with confirmation for global Bot switch, Close case with explicit unchecked handback checkbox, inline Release/Reopen confirmations without browser prompts, Telegram-clean workspace hiding WhatsApp-only badges while WhatsApp is frozen, right panel structured into Now / Worker / History (collapsible accordions on phone with Now open by default), unified Task-Card foundation with quick due presets and Waiting unification, and browser-first alerts with persistent operator duty status."

## Clarifications

### Session 2026-12-26

- Q: How should operator On-Duty status be persisted across service restarts? → A: Persist duty status in shared server storage bootstrapped automatically on startup (surviving restarts with no manual migration step on deploy).
- Q: How should the older overlapping triage fields (`Next action`, `Next step`, manual `Due`, and `Summary`) be handled in the new **Now** section? → A: Hide `Next action`, `Next step`, and manual `Due` from default **Now** (replaced by Task Cards and Waiting presets); keep a compact `Summary` field in **Now** and keep stored fields intact for backward compatibility.
- Q: When an operator checks `Also hand back to bot after closing` and a second open case appears concurrently before handback completes, what should happen? → A: Close the case first, then run handback; if another open case blocks handback, keep the case closed and display a clear localized notice explaining the conversation stayed with staff.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Predictable URL Navigation & Browser Back Behavior (Priority: P1)

As a desk operator working on desktop or mobile, I want distinct, bookmarkable web addresses for the full Board, an individual Case, Conversations, and the FAQ library so that clicking navigation tabs, reloading the page, or pressing the browser Back button always takes me to the expected view without losing my place or leaving a stale case open.

**Why this priority**: Broken Back navigation and unpredictable landing views undermine every single operator workflow and immediately derail live phone demonstrations.

**Independent Test**: Open each primary address directly (`/` or `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale`), navigate between them using both in-app links and browser Back/Forward, and reload each address; verify `/` and `/board` always display the full Board with no case unexpectedly pre-opened.

**Acceptance Scenarios**:

1. **Given** an operator is viewing an open case at `/cases/:id`, **When** they press the browser Back button or click **Board**, **Then** the address updates to `/` (or `/board`) and the full Board is displayed with no open case blocking it.
2. **Given** an operator navigates directly to `/conversations` or `/faqs` (or reloads while on either view), **When** the page finishes loading, **Then** that exact section opens immediately without flashing or redirecting back to the Board.
3. **Given** an operator on a phone switches between **Board**, **Conversations** (`Gesprekken` in NL), and **FAQs** via the bottom bar and opens an item, **When** they press the device/browser Back button, **Then** the interface steps cleanly back to the corresponding list view and the active navigation indicator stays synchronized.
4. **Given** an unauthenticated user or an admin account visits any Staff Desk route, **When** the page loads, **Then** existing role isolation and sign-in protection remain enforced identically to today.

---

### User Story 2 - Safe Operational Controls & Intentional Close-and-Handback (Priority: P1)

As a team lead or desk operator, I want high-impact actions—pausing automatic bot replies globally, closing a case with optional handback to the bot, releasing a case, or reopening a case—to use clear, deliberate confirmations instead of accidental single-click toggles or jarring browser popups.

**Why this priority**: A single unconfirmed click on the global bot switch can halt automated replies for every worker at once, while a permanently disabled "Back to bot" button on open cases and unstyled browser prompts create operator errors and poor mobile usability.

**Independent Test**: Sign in as a team lead and as a regular operator; verify the global Bot switch is accessible only inside a dedicated **Controls** drawer with a 2-step confirmation (read-only for non-leads), verify closing the last open case presents an unchecked opt-in "Also hand back to bot" option, and verify Release and Reopen use clean inline drawers in English and Dutch with zero browser prompt dialogs.

**Acceptance Scenarios**:

1. **Given** a team lead is signed in on Staff Desk, **When** they open the **Controls** drawer and choose to pause or resume automatic bot replies globally, **Then** an explicit confirmation step explains that this affects all workers and requires confirmation before any change takes effect.
2. **Given** a regular operator without lead permissions opens the **Controls** drawer, **When** they view automatic bot status, **Then** the status is displayed read-only with no toggle control available.
3. **Given** an operator has an open claimed case that is the only open case in its conversation, **When** they click **Close case**, **Then** the close confirmation presents outcome choices plus an **unchecked** opt-in checkbox (`Also hand back to bot after closing`); closing without checking it keeps the conversation in human mode, while checking it closes the case and hands the conversation back to the bot in one clear flow.
4. **Given** a conversation has two open cases, **When** an operator opens the Close confirmation on one of them, **Then** the handback checkbox is not offered (or explains another open case remains) and the conversation remains in human mode after closing the first case.
5. **Given** an operator releases a claimed case or reopens a resolved case, **When** they trigger that action on desktop or phone, **Then** an inline reason drawer appears (never a native browser prompt popup) and requires a short reason before submitting.

---

### User Story 3 - Focused `Now / Worker / History` Right Panel & Telegram-Clean Workspace (Priority: P2)

As a desk operator handling Telegram worker conversations on desktop or phone, I want the case details panel organized into three scannable sections—**Now**, **Worker**, and **History**—with WhatsApp-only badges hidden on Telegram so that I can see what needs action right now without scrolling past 18 inputs and irrelevant channel labels.

**Why this priority**: Cluttered forms and WhatsApp 24-hour window badges ("No time limit") slow down triage and distract operators during Telegram phone testing.

**Independent Test**: Open a Telegram case on both desktop (1440px) and phone (390px); verify zero WhatsApp reply-window badges appear on Telegram cards or headers, verify the right panel displays three distinct sections (**Now**, **Worker**, **History**) with **History** collapsed by default on open cases and collapsible accordions on phone with **Now** open by default, and verify restricted privacy rules (e.g. zero medical diagnosis fields on sick cases) remain enforced.

**Acceptance Scenarios**:

1. **Given** a case originates from Telegram, **When** it renders on the Board, in Conversations, or in the Case Workspace, **Then** no WhatsApp 24-hour window badge (such as "No time limit") is displayed anywhere on that case.
2. **Given** an operator opens an active case on desktop, **When** they inspect the right panel, **Then** **Now** (assignee, topic, priority, active topic-specific fields, tasks, active tags) is expanded at the top, **Worker** (name, channel, language, opt-in status, non-empty work codes, sibling cases) is compact below it, and **History** (outcome and audit events) is collapsed by default until expanded.
3. **Given** an operator opens a case on a 390px phone and switches to the **Details** tab, **When** the panel renders, **Then** **Now**, **Worker**, and **History** render as collapsible accordions with **Now** open by default and **Worker** and **History** collapsed, with zero horizontal overflow and comfortable touch targets.
4. **Given** an operator opens a resolved case, **When** the right panel renders, **Then** **History** (showing the confirmed outcome) is expanded so the closure decision is immediately visible.

---

### User Story 4 - Unified Task-Card Foundation & Waiting Simplification (Priority: P2)

As a desk operator, I want one clear way to record follow-up work and pause a case while waiting—using clean Task Cards with quick due presets and a unified Waiting control—instead of four overlapping follow-up fields.

**Why this priority**: Overlapping controls ("Set to waiting" hardcoded to +2h, "Waiting on" dropdown, "Next action", "Next step", "Due", and "Follow-ups") create duplicate data entry and confusion about where follow-ups live.

**Independent Test**: Open a claimed case, place it in Waiting with a chosen preset (e.g., waiting for worker until tomorrow 09:00), add a follow-up Task Card using a 1-tap due preset (`+2h`, `Today 17:00`, `Tomorrow 09:00`, or custom date), snooze it, and mark it done; verify case state, waiting status, and task list stay consistent without duplicate inputs.

**Acceptance Scenarios**:

1. **Given** an operator is working on a claimed case, **When** they add a task in the **Now** section, **Then** they can enter a short title and pick a quick due preset (`+2h`, `Today 17:00`, `Tomorrow 09:00`, or custom time) to create a scannable Task Card showing title, due status (`Overdue`, `Due today`, or scheduled time), `Done`, and `Snooze`.
2. **Given** an operator clicks **Wait** on a claimed case, **When** they choose a waiting reason (`Waiting on worker` or `Waiting internal`) and a follow-up preset, **Then** the case transitions to Waiting with the chosen waiting reason and due time recorded together in one action.
3. **Given** a task title contains prohibited sensitive personal identifiers (such as an IBAN or unconfirmed BSN pattern), **When** the operator tries to save it, **Then** the existing privacy guard blocks or warns before saving, identical to reply and note checks.

---

### User Story 5 - Browser-First Alerts & Persistent Operator Duty Status (Priority: P3)

As an on-duty operator monitoring live Telegram chats in a browser tab, I want unread/urgent indicators in the interface and browser tab title—plus an optional urgent alert chime and a duty status that survives refreshes and server restarts—so I notice new urgent worker issues immediately without constant manual checking.

**Why this priority**: Operators lose track of incoming Telegram cases when working in another browser tab, and losing duty state after a restart breaks assignment suggestions and alert targeting.

**Independent Test**: Toggle operator duty status, restart the service, and confirm duty status persists; simulate an incoming unassigned or urgent safety case arriving during background polling and verify the browser tab title displays an unread count badge, urgent indicator highlights clearly, and alert preferences can be muted/unmuted in the Controls drawer.

**Acceptance Scenarios**:

1. **Given** an operator sets themselves On Duty or Off Duty, **When** they refresh the browser or the service restarts, **Then** their duty status remains preserved.
2. **Given** an operator has Staff Desk open and a new unassigned or urgent safety case arrives via live refresh, **When** the board updates, **Then** the browser tab title displays the count of new/attention cases (e.g., `(1) Worker Desk`), and urgent safety cases surface a clear visual indicator without exposing restricted case details or worker text in browser alerts.
3. **Given** an operator opens the **Controls** drawer, **When** they toggle the urgent alert chime preference on or off, **Then** their preference is respected immediately (and audio never causes errors if a mobile browser restricts autoplay).

---

### Edge Cases

- **Concurrent second case opens during Close + Handback**: If an operator checks `Also hand back to bot after closing`, and a second open case appears before confirmation completes, closing the current case succeeds while handback is refused with a clear localized message explaining that another open case remains open.
- **Invalid or unauthorized direct URL**: Visiting `/cases/nonexistent-id` or a case in an unauthorized restricted queue shows a clear localized "Not found / No access" notice with a one-click return to `/` (Board) rather than a blank shell or leaked data.
- **Admin session visiting new Desk routes**: An authenticated admin visiting `/board`, `/cases/:id`, `/conversations`, or `/faqs` sees the existing localized "Signed in as Admin" guard (never a blank screen or staff data) with a direct link to `/admin`.
- **Browser Back after switching language (EN/NL)**: Pressing Back preserves the operator's selected language (EN or NL) across every route and drawer.
- **Background refresh while a modal/drawer is open**: Periodic background polling MUST NOT close an open Controls drawer, Close confirmation modal, Release/Reopen drawer, or wipe unsent task/reply input.
- **WhatsApp case visibility**: Existing historical WhatsApp/WAHA cases in the database continue to open and render cleanly (preserving reply-window enforcement for WhatsApp) while Telegram cases remain free of WhatsApp-only badges.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST provide distinct, bookmarkable web routes for the full Board (`/` and `/board`), an individual Case (`/cases/:caseId`), Conversations (`/conversations` and `/conversations/:convId`), and FAQ Studio (`/faqs` and `/faqs/:cardId/:locale`), all respecting existing authentication and role boundaries.
- **FR-002**: Navigating to `/` or `/board` (via address bar, bookmark, page reload, or clicking the Board tab) MUST always display the full Board with no case auto-opened.
- **FR-003**: System MUST synchronize in-app view changes with browser history so that browser Back and Forward buttons step cleanly between Board, Case, Conversations, and FAQs on both desktop and mobile without breaking active tab highlights or selected language.
- **FR-004**: System MUST move the global automatic bot reply kill switch out of the routine topbar buttons into a dedicated **Controls** drawer.
- **FR-005**: Within the **Controls** drawer, only authorized leads MUST be able to toggle global automatic bot replies, and every toggle MUST require an explicit second confirmation step explaining the global impact across all workers; non-leads MUST see read-only status only.
- **FR-006**: The Case header MUST hide the standalone disabled **Back to bot** action while any case in the conversation remains open.
- **FR-007**: The **Close case** confirmation flow MUST present outcome selection and, solely when closing the last open case in a human-mode conversation, an **unchecked-by-default** opt-in checkbox (`Also hand back to bot after closing`) that executes case closure first and then handback sequentially; if a concurrent open case blocks handback, the closed case MUST remain closed and the interface MUST display a clear localized notice explaining the conversation stayed with staff, while standalone **Back to bot** MUST remain available on already-resolved cases still in human mode.
- **FR-008**: Releasing a case, reassigning an already-assigned case, and reopening a resolved case MUST use accessible inline drawers or dialogs instead of native browser prompt popups.
- **FR-009**: For Telegram conversations and cases, the interface MUST hide WhatsApp 24-hour reply-window indicators (such as "No time limit") while preserving reply-window indicators and guards for WhatsApp cases.
- **FR-010**: The Case details panel MUST organize information into exactly three clear sections: **Now** (expanded by default on active cases), **Worker** (compact identity/work codes/linked cases with empty work codes omitted), and **History** (collapsed by default on active cases, expanded on resolved cases).
- **FR-011**: On phone viewports (narrow screens below 768px), **Now**, **Worker**, and **History** MUST render inside the **Details** view as collapsible accordions with **Now** open by default and **Worker** and **History** collapsed, with zero horizontal overflow and minimum 44px touch targets on interactive controls.
- **FR-012**: System MUST unify case **Waiting** state and **Waiting on** reason (`Waiting on worker` / `Waiting internal`) with selectable follow-up presets (`+2h`, `Tomorrow 09:00`, or custom time) so operators set waiting status and follow-up time in one step.
- **FR-013**: System MUST provide unified **Task Cards** inside the **Now** section supporting quick due presets (`+2h`, `Today 17:00`, `Tomorrow 09:00`, custom), one-click `Done`, and `Snooze`, while enforcing existing personal-identifier privacy checks on task titles, keeping a compact `Summary` field in **Now**, and hiding the older overlapping `Next action`, `Next step`, and manual `Due` inputs from the default view (leaving existing stored records intact for backward compatibility).
- **FR-014**: System MUST persist operator **On duty / Off duty** availability in shared server storage bootstrapped automatically on startup so duty status survives browser reloads and service restarts without requiring a manual migration step on deployment.
- **FR-015**: System MUST display browser-first alert indicators—unread/attention count in the browser tab title, clear visual urgent highlighting for urgent safety cases, and a user-controllable urgent chime toggle inside **Controls**—without ever exposing worker message text, personal identifiers, or restricted queue details in alert text.
- **FR-016**: All new and updated controls, labels, drawers, confirmations, and error messages MUST be fully localized in English (`EN`) and Dutch (`NL`), using **`Conversations`** (`EN`) / **`Gesprekken`** (`NL`) as the canonical navigation tab label across desktop and mobile.
- **FR-017**: Periodic background refreshes MUST preserve any open drawer, confirmation dialog, active composer draft, scroll position, and unsent task input.
- **FR-018**: System MUST preserve all frozen safety, takeover, queue-isolation, and data-minimization invariants (explicit human handback, strict restricted-queue isolation, zero medical diagnosis fields, zero admin mutations, and zero secrets/raw IDs exposed).

### Key Entities *(include if feature involves data)*

- **Navigation State**: Represents the operator's active destination (`Board`, `Case`, `Conversations`, `Conversation Detail`, `FAQ List`, `FAQ Card`) mapped 1-to-1 with the browser address and history stack.
- **Operational Controls State**: Represents global automatic bot status (lead-managed with confirmation), operator's persisted On-Duty availability, and per-operator browser alert preferences (chime enabled/muted).
- **Task Card**: Represents a concrete operational follow-up attached to a case, including concise title, assignee, due date/time, status (`open`, `snoozed`, `done`), and urgency indicator (`overdue`, `due today`, `upcoming`).
- **Right-Panel Context Group**: Logical presentation grouping of case metadata into **Now** (immediate triage & tasks), **Worker** (non-empty worker context & linked cases), and **History** (outcome & audit trail).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: `0` unconfirmed global bot kill-switch toggles are possible — every toggle requires opening the **Controls** drawer and completing an explicit confirmation step (`100%` guarded).
- **SC-002**: `100%` of primary route transitions (`/` & `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale`), page reloads, and browser Back/Forward actions land on the exact expected view, with `/` and `/board` always showing the full Board.
- **SC-003**: Visible default editable controls in an active Telegram case right panel drop from `18+` inputs and `12` always-visible tag toggles to `≤ 6` core triage/task controls in **Now** (with **Worker** compact and **History** collapsed), and `0` WhatsApp reply-window badges appear on Telegram cases.
- **SC-004**: `0` native browser prompt dialogs occur across any case lifecycle action (Release, Reassign, Reopen, Close, Handback).
- **SC-005**: Operators can place a case in Waiting with a chosen reason/time or create a follow-up Task Card using a quick preset in `≤ 3` clicks/taps and under `10 seconds`.
- **SC-006**: On a 390px phone screen, all Slice 1 views (`Board`, `Case Chat`, `Case Details` with `Now` accordion open, `Controls` drawer, `Close` modal, `Conversations`, `FAQs`) render with `0` horizontal overflow and `≥ 44px` touch targets on primary controls.
- **SC-007**: Operator duty status survives `100%` of page refreshes and service restarts, and incoming urgent/unassigned cases update the browser tab unread count automatically without manual reload.
- **SC-008**: `100%` of existing safety, takeover/handback, restricted-queue isolation, read-only admin, and privacy tests continue to pass with zero regressions.

## Assumptions

- **WhatsApp remains frozen**: All Slice 1 UI streamlining optimizes for Telegram phone testing while keeping existing WhatsApp backend/UI behavior intact when a WhatsApp case is viewed.
- **Existing authentication & roles remain unchanged**: Existing Stage 1 staff accounts (`joost`, `elvijs`, `dorine`) and dedicated read-only admin login stay as-is; `canManageKillSwitch` determines lead control access in the Controls drawer.
- **Admin stays strictly read-only**: No write controls or AI feedback controls are added to `/admin` in Slice 1 (or later slices).
- **Mobile browser audio limits**: On mobile browsers that block autoplay sound before user interaction, the chime plays on a best-effort basis after user interaction while visual tab/in-app urgent indicators remain the primary guaranteed signal.
- **Slices 2–4 remain separate**: Chat-bubble task extraction & cross-case `My Tasks` board view (Slice 2), FAQ Studio `aliases`/preview/phrase-tester/gaps (Slice 3), and Local-PC `qwen3:8b` shadow feedback & Gates G1–G6 (Slice 4) are intentionally deferred to their own specifications after Slice 1 ships.
