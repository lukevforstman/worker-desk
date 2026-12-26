# Bug Assessment: Staff Desk "Back to bot" and "Close case" fail on claimed/new cases

- **Slug**: back-to-bot-fails
- **Created**: 2026-12-26
- **Source**: pasted text
- **Verdict**: valid
- **Severity**: high (blocks staff from closing new cases cleanly and handing conversations back to the bot in Staff Desk on staging `d59e13c`, leaving Telegram workers in permanent bot silence)

## Report (verbatim or summarized)

> Staff Desk staging `d59e13c`, Worker case Staff answering, clicking Back to bot / Close case shows "Something went wrong. Please try again.", all new records cannot hand back. Diagnose read-only first: browser network status/error code redacted, app logs, DB case/conversation state, handback endpoint code/tests. No mutation until root cause verified. Report cause, fix plan, Luke decision.

## Symptom

On staging (`d59e13c`), an operator opens a claimed case in **Staff answering** (`human`) mode and clicks **Back to bot** (or tries to close the case first so handback is allowed):
1. Clicking **Back to bot** while the case is still `claimed` shows the generic error banner `"Something went wrong. Please try again."` instead of explaining that open cases must be closed first (and the button is enabled even though handback cannot succeed).
2. Trying to **Close case** on any newly created case with no saved `case_triage_meta` row fails the server resolve gate (`400 resolve_gate_failed`, `missing: ["category"]`) even though the Details dropdown already displays an inferred category (e.g. `Intake`) as selected — preventing `onchange` from firing when the operator tries to confirm `Intake`.

## Verified Evidence (2026-12-26, strictly read-only, redacted)

### Live Staging DB & App State (`VERIFIED`)
- **Deployed SHA:** `d59e13cce7bd69579a802218ada49efbe4e295f4` (`WORKER_DESK_INBOX_ID=inbox-waha-demo`, `WORKER_DESK_ENV=staging`, `TELEGRAM_ENABLED=true`, `CLASSIFIER_MODE=unset` → OFF).
- **Inbox scope consistency (`VERIFIED`):** `persistence_inboxes`, all 5 `persistence_conversations`, and all 3 `persistence_cases` share `environment = 'staging'`, `inbox_id = 'inbox-waha-demo'` (no scope mismatch / no `404 not_found`).
- **Cases & Conversations (`VERIFIED`):** All 3 active staging cases are `state = 'claimed'`, `assignee = 'staff-joost'`, `version = 1`, `has_outcome = false`:
  - `d8fd1e16...` (`conv_tg_54c871...`, `SUP-11`, `intake`, `automation_state = 'human'`, `automation_version = 1`)
  - `4f453f79...` (`conv_tg_e7a75f...`, `SUP-11`, `intake`, `automation_state = 'human'`, `automation_version = 1`, claimed `2026-12-26T15:30:38.778Z`)
  - `3e3405ee...` (`conv_waha_5ba9...`, `SUP-02`, `payroll`, `automation_state = 'human'`, `automation_version = 1`)
- **Triage & Events Tables (`VERIFIED`):**
  - `case_triage_meta`: **`0` rows** (table exists with valid Migration 0003 schema).
  - `case_events`: **`0` rows** (confirms `POST /api/cases/:id/resolve` has not yet recorded a `resolve_gate_blocked` event on staging — the observed `"Something went wrong. Please try again."` banner matches `POST /api/conversations/:id/handback` returning `409 unresolved_cases_exist`).
  - `persistence_audit_log`: `0` `case_resolve` and `0` `conversation_handback` entries.
- **App Container Logs (`VERIFIED`, redacted):** Startup lines only; zero uncaught 500 stack traces.

### Unverified Live Item
- `[UNVERIFIED]`: Live browser DevTools Network response capture from Luke's authenticated Staff Desk session (not accessible without Luke's session; exact HTTP status/error codes below are verified directly from deployed `d59e13c` server + UI source and live DB state).

## Reproduction

1. On staging `d59e13c`, open any of the 3 claimed cases (`d8fd1e16...`, `4f453f79...`, `3e3405ee...`) in Staff Desk (conversation pill shows **Staff answering**).
2. Click **Back to bot** in the case header while the case is still `claimed`:
   - Browser sends `POST /api/conversations/<id>/handback` with `{ expected_automation_version: 1 }`.
   - Server returns `HTTP 409 { "error": "unresolved_cases_exist" }`.
   - `friendlyError()` in `desk/desk.js` does not handle `unresolved_cases_exist` and displays `"Something went wrong. Please try again."`.
3. Click **Close case** → select any outcome button (e.g. **Answered the question**) on a case with no saved `case_triage_meta` row (`case_triage_meta` has `0` rows):
   - UI shows `Category = Intake` already selected in Details and `missingResolveFields()` shows no warning.
   - Browser sends `POST /api/cases/<id>/resolve` with `{ expected_version: 1, outcome_code: "answered" }`.
   - Server `validateResolveGate()` rejects with `HTTP 400 { "error": "resolve_gate_failed", "missing": ["category"] }`.
   - Opening Details shows `Intake` already selected; re-selecting `Intake` cannot trigger `onchange`, trapping the operator unless they switch Category to another value and back.

## Suspected Code Paths

- `desk/desk.js:1825` — Renders the **Back to bot** button whenever `conv.automation_state === "human"`, even when the current case (or another case in the conversation) is still unresolved (`open` / `claimed` / `waiting`).
- `desk/desk.js:622-630` — `friendlyError()` maps `conflict`/`version_conflict`/`already_claimed`, `window_expired`, `resolve_gate_failed`, `forbidden`, and `not_found`, but omits `unresolved_cases_exist` and `not_in_human_mode`, falling back to `L().errGeneric` (`"Something went wrong. Please try again."`).
- `src/core/cases/handback.ts:111-123` & `src/desk/desk-server.ts:832-835` — Correctly enforces frozen `contracts/states.md` §2 (`HandbackError("unresolved_cases_exist")` → HTTP `409 { error: "unresolved_cases_exist" }`). Tested in `src/core/cases/handback.integration.test.ts:283-330`.
- `src/desk/desk-store.ts:1423` — `loadScopedCaseDetail()` returns `category: metaRow?.category ?? inferDefaultCategory(kase.sup_id, kase.queue)`, hiding the fact that `case_triage_meta.category` is `NULL` (unsaved).
- `src/desk/triage-store.ts:592-599` — `validateResolveGate()` strictly requires an explicitly saved `case_triage_meta.category` (`missing.push("category")` → HTTP `400 resolve_gate_failed`), verified by DEF-2 test in `src/desk/triage-task-desk.integration.test.ts:1030-1071`.
- `desk/desk.js:1087-1101` & `desk/desk.js:1691-1695` — `missingResolveFields(triage)` ignores unsaved `category`, and `<select data-triage="category">` pre-selects the inferred category so `onchange` cannot fire to save it.

## Root Cause Hypothesis

**Confidence: high (100% verified in deployed `d59e13c` source + live staging PostgreSQL state).**

Two interlocking UI/API contract mismatches in Staff Desk block operators from closing new cases and handing conversations back to the bot:
1. **Handback UI + Error Masking Bug:** `desk/desk.js` exposes an enabled **Back to bot** button on unresolved cases (`claimed`/`open`/`waiting`) and fails to map `409 unresolved_cases_exist` (and `not_in_human_mode`) in `friendlyError()`, showing `"Something went wrong. Please try again."` on every click.
2. **Unsaved Category Pre-Selection Trap:** `desk-store.ts` populates `triage.category` with an inferred default when `case_triage_meta` has no row, causing `desk/desk.js` to pre-select `"Intake"` (preventing `onchange` from saving it and hiding `"category"` from `missingResolveFields`), while `triage-store.ts` (`validateResolveGate`, guarded by DEF-2 tests) strictly rejects `/resolve` with `400 resolve_gate_failed (missing: ["category"])` until `case_triage_meta.category` is explicitly persisted.

## Proposed Remediation

**Preferred (Minimal single-slice ENG-03 PR from `main`, preserving frozen `contracts/states.md` §2/`I4` and DEF-2 resolve gate 100%):**
1. **`src/desk/desk-store.ts` (`loadScopedCaseDetail`):**
   - Return `open_case_count` (count of unresolved cases in the conversation) on `detail.conversation`.
   - Return `category_saved: Boolean(metaRow?.category)` (and `saved_category: metaRow?.category ?? null`) on `detail.triage` without breaking existing `triage.category` consumers.
2. **`desk/desk.js` (EN & NL parity):**
   - Map `unresolved_cases_exist` (EN: *"Close all open cases in this conversation before handing back to the bot."*, NL equivalent) and `not_in_human_mode` in `friendlyError()`.
   - Disable (with clear tooltip) or hide **Back to bot** while `k.state !== "resolved"` or `conv.open_case_count > 0` (keeping the server guard in `handback.ts` unchanged).
   - When `triage.category_saved === false`:
     - Show an explicit unsaved placeholder option (`-- Choose category --`, selected) in `<select data-triage="category">` so selecting `Intake` (or any category) immediately fires `onchange` and persists `case_triage_meta.category`.
     - Include `Category` in `missingResolveFields(triage)` so the **Close case** drawer warns clearly (and/or lets the operator pick/save Category inline before closing).
3. **Zero-code immediate staging workaround (for Luke right now before PR deploy):**
   - In Details, change **Category** from `Intake` to another value (e.g. `Housing`) and back to `Intake` (saves `case_triage_meta`), then click **Close case** → pick outcome, then click **Back to bot**.

**Alternatives (optional):**
- **Alternative A (Relax DEF-2 resolve gate for non-pay/non-sick cases):** Allow `validateResolveGate()` to accept `inferDefaultCategory()` for `intake`/`transport`/`housing`/`safety` cases. *Trade-off:* weakens explicit operator classification (conflicts with existing DEF-2 integration test in `src/desk/triage-task-desk.integration.test.ts:1030-1071`; requires explicit Luke approval).
- **Alternative B (One-click "Close & Back to bot" action):** Separate future UX enhancement chaining `/resolve` + `/handback` after category/outcome confirmation. *Trade-off:* larger UX scope; better kept separate from this bug fix.

**Files likely to change:**
- `src/desk/desk-store.ts`
- `desk/desk.js`
- `src/desk/desk.integration.test.ts` (or a dedicated `src/desk/handback-resolve-ui.test.ts`)

**Tests to add or update:**
- Unit/integration test proving `loadScopedCaseDetail` returns `open_case_count` and `category_saved: false` for a brand-new case with no `case_triage_meta` row, and `category_saved: true` after `PATCH /triage`.
- UI test proving `friendlyError({ payload: { error: "unresolved_cases_exist" } })` returns the specific EN/NL message (never `errGeneric`).
- UI test proving **Back to bot** is disabled/gated while `open_case_count > 0`, and enabled once `k.state === "resolved"` and `open_case_count === 0`.
- UI test proving a new case with `category_saved: false` shows `Category` in `missingResolveFields` and renders an unsaved `<option value="">` so selecting `Intake` triggers `onchange` and unblocks **Close case** → **Back to bot**.

## Risks & Considerations

- **Frozen contract compliance:** `contracts/states.md` §2 & `I4` remain 100% intact (`handbackConversationToAuto` still requires 0 unresolved cases in DB transaction; zero changes to `contracts/` or `migrations/`).
- **PR #59 coordination:** PR #59 (`feature/001-worker-intake-conversation`, head `0bc9247`) is currently open/unmerged and may touch `desk/desk.js` or `src/desk/desk-store.ts` — keep this fix small and clean on its own branch from `main` (or sequence cleanly with PR #59 per Luke's decision).
- **Staging deploy:** Fixing `desk/desk.js` + `src/desk/desk-store.ts` will only take effect on staging after PR merge and an explicit Luke-approved staging deploy.

## Open Questions

- `[NEEDS CLARIFICATION — Luke decision]`: Confirm the preferred fix approach — **Preferred** (keep DEF-2 strict category gate + fix UI `friendlyError`, `Back to bot` gating, and unsaved Category dropdown) vs **Alternative A** (relax DEF-2 so inferred category satisfies `/resolve` for non-pay/non-sick cases)?
- `[NEEDS CLARIFICATION — Luke decision]`: Authorize `/speckit-bug-fix slug=back-to-bot-fails` on a new branch from `main` (`07b38af`), and confirm whether to open it independently or wait for PR #59?
