# Interface Contracts: Spec 005 Unified Inbox & Read-Only Admin UX Overhaul

**Feature**: `specs/005-unified-inbox/`
**Base Revision**: `5b7521fe168f8a73acad13cc9ea615e622c0daa2` (`main`)
**Date**: 2027-01-02
**Frozen Contracts Invariant**: `contracts/*.schema.json` v1.0 (`inbound-event`, `conversation`, `case`, `reply`, `faq-card`, `action`) and `contracts/states.md` are **NOT modified**. All API additions below are internal Staff Desk HTTP contracts (`src/desk/`).

---

## 1. Runtime Feature Flag & SPA Route Contract (Slice 5A)

### Environment Variable (`.env.example` — name only, no secret value)
- `UNIFIED_INBOX_ENABLED=false` (default OFF).
- Parsed strictly by `parseUnifiedInboxEnabled(raw: string | undefined): boolean`:
  - Returns `true` ONLY when `raw?.trim().toLowerCase()` is `"true"` or `"1"`.
  - Any other value (missing, empty, `"false"`, `"0"`, malformed) returns `false` (fail-closed).

### Flag Exposure in Existing Read Endpoints (Strictly Additive Field)
- `GET /api/auth/me` (`desk-server.ts:307`):
  ```json
  {
    "auth_mode": "stage1_simple_login_not_mfa",
    "staff": { "...": "..." },
    "unified_inbox_enabled": false
  }
  ```
- `GET /api/cases` (`desk-server.ts:453`): adds `unified_inbox_enabled: boolean` inside `runtime_status` (preserving all existing fields).
- `GET /api/admin/health` (`admin-health.ts`): adds `unified_inbox_enabled: boolean` inside `deploy` (or top-level read-only feature flags object) so `/admin` knows whether to render the upgraded read-only layout or baseline `5b7521f` layout.

### SPA Route Allowlist (`src/desk/desk-server.ts:1120`)
- **When `UNIFIED_INBOX_ENABLED=false` (default)**:
  - `GET /inbox` and `GET /inbox/:conversationId` → HTTP `302` redirect with `Location: /board` (zero broken 404, zero `/inbox` nav item rendered).
  - Existing routes `/`, `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale`, `/admin`, `/admin/` behave identically to `5b7521f`.
- **When `UNIFIED_INBOX_ENABLED=true`**:
  - `GET /inbox` and `GET /inbox/:conversationId` → serve `desk/index.html` (`200`), matching `/board` and `/conversations/:id`.
  - `GET /inbox-logic.js` → serves `desk/inbox-logic.cjs` (`200`, `application/javascript; charset=utf-8`), matching `/faq-gdpr-rules.js` (`desk-server.ts:1091`).
  - `GET /inbox.js` and `GET /inbox.css` → served from `staticDir` cleanly.
  - Fallback routes `/`, `/board`, `/cases/:id`, `/conversations`, `/conversations/:id`, `/faqs`, `/faqs/:cardId/:locale` remain 100% functional.
- **Admin Role Guard**:
  - `role === "admin"` visiting `/inbox` or `/inbox/:conversationId` sees the existing `#dkAdminGuard` redirect-to-`/admin` notice (client) and receives `403` on every `/api/*` staff endpoint (server).

---

## 2. New Staff Desk HTTP Endpoints (Slice 5B)

All endpoints below live under `src/desk/desk-server.ts` after the `role === "staff"` gate (`desk-server.ts:439`). Unauthenticated → `401`; `role === "admin"` → `403`; out-of-scope queue (`SUP-08` for non-welfare, `SUP-02` for non-payroll) → `403` or `404` with zero payload leak.

### 2.1 `POST /api/conversations/:conversationId/read`
Records or advances the signed-in operator's durable read cursor for a scoped conversation.

- **Request Body** (JSON, optional fields):
  ```json
  {
    "last_read_at": "2027-01-02T16:30:00.000Z"
  }
  ```
  - If `last_read_at` is omitted, server uses `now().toISOString()`.
  - If supplied and not a valid ISO-8601 timestamp, returns `400 { "error": "invalid_input" }`.
- **RBAC & Existence**:
  - Verifies conversation exists in `(environment, inbox_id)` → `404 { "error": "not_found" }` if absent.
  - Verifies `canStaffAccessConversation(staff.allowedQueues, caseQueues)` (`I7`) → `403 { "error": "forbidden" }` if unauthorized (e.g., `elvijs`/`joost` targeting a `SUP-08`-only conversation).
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "conversation_id": "conv_tg_synth_001",
    "actor": "staff-joost",
    "last_read_at": "2027-01-02T16:30:00.000Z"
  }
  ```
- **Pre-0015 Guard**: Returns `503 { "error": "migration_pending" }` if `desk_staff_read_cursors` is not applied.

### 2.2 `POST /api/conversations/:conversationId/ai-suggestion-action`
Records a redacted, closed-enum operator review decision on a specific `llm_understanding_traces` row. Does **not** send any worker message directly (replies always go through existing `POST /api/cases/:id/replies`; escalations go through `POST /api/conversations/:id/escalate`).

- **Request Body** (JSON, strict allowlist — free-text fields rejected):
  ```json
  {
    "trace_id": "11111111-2222-4333-8444-555555555555",
    "action": "approved | edited_and_sent | rejected | escalated_human",
    "reason_code": "wrong_card | needs_personal_check | outdated_faq | risk_or_policy_block | other | null",
    "case_id": "case_synth_001 | null",
    "reply_id": "reply_synth_001 | null"
  }
  ```
- **Validation**:
  - `trace_id`: valid UUID; MUST exist in `llm_understanding_traces` for `(environment, conversation_id)` → `404 { "error": "trace_not_found" }` otherwise.
  - `action`: strictly one of `"approved" | "edited_and_sent" | "rejected" | "escalated_human"` → `400 { "error": "invalid_input" }` otherwise.
  - `reason_code`: `null`/`undefined` or one of `"wrong_card" | "needs_personal_check" | "outdated_faq" | "risk_or_policy_block" | "other"` → `400 { "error": "invalid_input" }` otherwise.
  - `card_id`: derived server-side from the stored `llm_understanding_traces.card_id` (never trusted from client input!).
- **RBAC**:
  - `role === "staff"` + `canStaffAccessConversation(staff.allowedQueues, caseQueues)` (`I7`).
  - If `case_id` is supplied, verifies `case_id` belongs to `conversationId` and `case.queue` is in `staff.allowedQueues` → `403`/`404` otherwise.
- **Response (`201 Created`)**:
  ```json
  {
    "ok": true,
    "review": {
      "review_id": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      "conversation_id": "conv_tg_synth_001",
      "case_id": "case_synth_001",
      "trace_id": "11111111-2222-4333-8444-555555555555",
      "card_id": "FAQ-PAY-DAY",
      "actor": "staff-joost",
      "action": "rejected",
      "reason_code": "needs_personal_check",
      "reply_id": null,
      "created_at": "2027-01-02T16:31:00.000Z"
    }
  }
  ```

---

## 3. Additive Read Enrichments on Existing Endpoints (Slice 5B, Backward-Compatible)

- **`GET /api/conversations`** (`ConversationSummaryItem`, `desk-store.ts:2177`):
  - Adds optional fields:
    - `last_read_at: string | null` (for signed-in `staff.actor`)
    - `unread_for_actor: boolean`
    - `has_unknown_reply: boolean`
- **`GET /api/conversations/:id`** and **`GET /api/cases/:id`**:
  - Adds optional array:
    - `ai_suggestion_reviews: AiSuggestionReviewRecord[]` (chronological descending, redacted, strictly scoped to that conversation)
- **`GET /api/admin/conversations/:id`** (Read-Only Admin Mirror):
  - Adds optional read-only `ai_suggestion_reviews: AiSuggestionReviewRecord[]` (zero worker text, zero PII, zero mutations).

---

## 4. Pure Shared Frontend Module Contract (`desk/inbox-logic.cjs`, Slice 5A)

Served at `/inbox-logic.js` and imported directly in `node --test` (dual UMD/CommonJS export, matching `desk/faq-gdpr-rules.cjs`):

1. **`sortUnifiedQueue(items, nowMs)`**:
   - Deterministic comparator:
     1. Urgent safety (`severity === "urgent"` or `sup_id === "SUP-12"`)
     2. Unknown delivery requiring reconciliation (`has_unknown_reply === true`)
     3. Overdue SLA (`due_at` or `next_update_due` `< nowMs`)
     4. Due-soon SLA (`<= 2h`)
     5. Unread worker message (`unread_for_actor === true`) or `Needs staff` unclaimed open case (`open_case_count > 0 && case_state === "open"`)
     6. Active claimed case (`case_state === "claimed"`)
     7. Waiting case (`case_state === "waiting"`)
     8. Active bot-only conversation (`bot_only === true && !has_solved_feedback`)
     9. `Solved` / resolved items (`has_solved_feedback` or `case_state === "resolved"`)
     - Tie-breakers: newest `last_activity_at` descending, then `conversation_id` ascending (100% deterministic).
2. **`computeConversationTruthStatus(item)`**:
   - Never returns `bot_answering` when `open_case_count > 0` or `automation_state === "human"`.
   - Returns one canonical code: `"urgent_safety" | "unknown_delivery" | "needs_staff_bot_paused" | "human_claimed" | "waiting_worker" | "waiting_internal" | "resolved_bot_paused" | "resolved_hidden_open" | "solved_bot_auto" | "bot_answering"`.
3. **`formatSlaBadge(item, nowMs, lang)`**:
   - Pure formatter returning `{ code: "overdue" | "due_soon" | "due_today" | "none", label: string, tone: "danger" | "warn" | "info" | "muted" }` from existing internal `due_at` / `next_update_due` / `waiting_since` fields (never invents worker-facing SLA promises).
4. **`computeCertaintyTier(trace, lang)`**:
   - Maps `llm_understanding_traces` row → `{ tier_id, tone, label, confidence_display }`:
     - `confidence_display`: `trace.confidence !== null ? trace.confidence.toFixed(2) : null` (**never** fabricated).
     - Blocking/veto reasons take strict precedence (`safety_escalation` / `sick_privacy_escalation` / `pii_escalation` / `non_english_escalation` / `attachment_escalation` → `policy_escalated`; `correction_detected` → `correction_routed`; `topic_card_mismatch` → `topic_mismatch`; `low_confidence` or `confidence !== null && confidence < 0.85` → `vetoed_low_confidence`; `needs_intake` → `needs_clarification`; `card_id && applied` → `high_approved_match`; `card_id && !applied` → `review_suggested`; no trace → `no_trace`).
5. **`canApproveAiSuggestion(ctx)`**:
   - Returns `{ allowed: boolean, mode: "send_direct" | "claim_then_send" | "blocked", block_reason: string | null }`.
   - Returns `allowed: false` if ANY of:
     - `!trace || !trace.card_id || !approvedCard || approvedCard.locale !== "en" || approvedCard.status !== "approved"`
     - `trace.risk_flags.length > 0` or `trace.correction_detected === true`
     - `trace.confidence !== null && trace.confidence < 0.85`
     - `trace.reason_code` in `["safety_escalation", "sick_privacy_escalation", "pii_escalation", "non_english_escalation", "attachment_escalation", "low_confidence", "topic_card_mismatch", "correction_detected", "personal_dispute_or_request", "prompt_injection_blocked"]`
     - `case?.sup_id === "SUP-08" || case?.sup_id === "SUP-12" || case?.queue === "restricted_welfare" || case?.queue === "safety"`
     - `conversation.open_case_count === 0` (bot-only → must escalate first) or `case?.state === "resolved"`
     - `case?.assignee && case.assignee !== currentActor` (assigned to another colleague)
     - `workerOptedOut === true` or `(!isTelegram && !within24hWindow)`
     - `latestReviewForTrace?.action === "rejected"`
   - Returns `mode: "claim_then_send"` when `case?.state === "open" && !case.assignee`; `mode: "send_direct"` when `case?.assignee === currentActor`.
6. **`computeNextBestAction(ctx, lang)`**:
   - Deterministic single primary recommendation matching `computeConversationTruthStatus` + `canApproveAiSuggestion` + `hidden_open_case_count` non-leaking handback gate.

---

## 5. Canonical EN / NL Naming & Control Contract (Slice 5A–5C)

| Surface / Control | Canonical EN | Canonical NL | Guard / Visibility |
| --- | --- | --- | --- |
| Primary Unified Inbox | `Inbox` | `Inbox` | Visible only when `UNIFIED_INBOX_ENABLED=true` |
| Fallback Board | `Board` | `Overzicht` | Always reachable at `/` & `/board` |
| Fallback Conversations | `Conversations` | `Gesprekken` | Always reachable at `/conversations` |
| FAQ Studio & Gaps | `FAQs` · `FAQ Gaps` | `FAQ-antwoorden` · `FAQ-gaten` | Scoped `GET /api/faqs/gaps` (`I7`, zero `sick`) |
| Controls Drawer | `Controls` | `Instellingen` | Bot Kill Switch 2-step confirm for `canManageKillSwitch` (`joost`) only; closes phone menu |
| Unclaimed / Human Handoff | `Needs staff · Bot paused` | `Medewerker nodig · Bot gepauzeerd` | Never labelled `Bot answering` |
| Worker Solved Feedback | `Solved` | `Opgelost` | Filter pill + inline thread badge + `/admin` mirror filter |
| Hidden Open Case Handback | `Another restricted team case is still open` | `Er staat nog een andere afgeschermde teamzaak open` | Shown when `visible_open_case_count === 0 && hidden_open_case_count > 0`; zero `SUP-08`/sick mention |
| Admin System Health | `System Health` | `Systeemstatus` | `role === "admin"`, strictly `GET`-only |
| Admin Chat Mirror | `Chat Mirror (Read-only)` | `Chatspiegel (Alleen-lezen)` | `role === "admin"`, `0` mutating HTTP methods in `admin.js` |
