# Research & Architectural Decisions: Spec 006 — Classifier Precision, Correction Recovery, Topic Intake & FAQ Gap Capture

**Branch**: `spec/006-classifier-precision-intake-gaps` | **Date**: 2027-01-02 | **Base**: `baac1dbcebecae35b92db0bfdf11e5a994cf95ae` (`main`)

All technical unknowns from `spec.md` (`f8314000746313e438da50ac04bee15ece8ac72c`) were audited directly against real `baac1db` source files. Zero unresolved `NEEDS CLARIFICATION` items remain.

---

## R-01: Veto-Only Confidence Gate (`>= 0.85`) & 9-Field Contract (`S06-DEC-01`, `FR-001`, `FR-003`)

- **Decision:** Upgrade `ModelClassification` in `src/core/ai/model-provider.ts` from 8 fields to strict 9-field JSON adding finite numeric `confidence` in `[0.0, 1.0]`. Add env `CLASSIFIER_FAQ_MIN_CONFIDENCE` (default `0.85`, fail-closed bounded `[0.50, 1.00]`). Enforce `confidence >= minConfidence` strictly as a **veto** inside `parseClassification()` / `evaluateWithModelGuardrails()` (recording `reason_code = "low_confidence"` or `"topic_card_mismatch"` with `applied = false` on rejected model proposals) — never as a bypass over safety (`SUP-12`), sick (`SUP-08`), complaints, PII, non-English (`D3`), `risk_flags`, Topic-Card Lock, or approved-card checks.
- **Rationale:** On `baac1db`, `model-provider.ts:113-122` has no `confidence` field, allowing out-of-domain guesses (e.g., PPE → `FAQ-HOUSING-CHECKIN` / `FAQ-FIRST-DAY`) to auto-serve. Making confidence strictly veto-only preserves the Spec 003 safety guarantee that high model confidence can never override deterministic rules.
- **Alternatives Considered:**
  - *Logprob/entropy extraction from Ollama:* Rejected — Ollama structured JSON mode does not expose portable calibrated token logprobs across models and adds brittle parsing.
  - *Lowering threshold below `0.85` without eval proof:* Rejected — violates `S06-DEC-01` and `E-09` calibration gate.

## R-02: PC Bridge Protocol Upgrade (`v1` ↔ `v2`) & Staggered Rollout (`FR-005`)

- **Decision:** Introduce explicit integer `protocolVersion: 1 | 2` (`1` = 8-field legacy, `2` = 9-field `confidence` + optional opaque `recent_faq_context` in `ClaimedBridgeJob.input`) across `src/core/ai/remote-bridge.ts`, `src/core/ai/local-qwen-daemon.ts`, `src/core/ai/ollama-provider.ts`, and `src/desk/desk-server.ts` (`/api/llm-bridge/heartbeat`, `/api/llm-bridge/jobs/claim`, `/api/llm-bridge/jobs/result`).
  - Heartbeat & `/api/llm-bridge/jobs/claim` responses from VPS advertise `protocol_version: 2` (absent on old VPS → daemon defaults to `protocolVersion = 1`).
  - **Dynamic 8/9-field schema in `ollama-provider.ts` + `local-qwen-daemon.ts`:** `createOllamaProvider()` accepts `protocolVersion: 1 | 2` (default `2` for local eval/v2, dynamically set to `1` by `local-qwen-daemon.ts` whenever talking to an older `v1` VPS) so the new daemon emits strict 8-field JSON to an old `v1` VPS (zero `bad_shape` rejections) and switches cleanly to strict 9-field JSON once VPS advertises `protocol_version: 2`.
  - **Rollout order:** Deploy updated PC daemon FIRST (`v1`/`v2` dynamic schema), verify `PC Online` (`v1`), then deploy VPS `v2`.
  - **Backwards-compatible fail-closed fallback:** If an old `v1` PC daemon submits an 8-field payload (missing `confidence`) to a `v2` VPS on `POST /api/llm-bridge/jobs/result`, VPS accepts the transport frame without `100% bad_shape` rejection, sets `confidence = 0.0` (vetoing auto-FAQ), escalates cleanly to a human case + approved hold notice, and emits a redacted `bridge_protocol_v1_upgrade_required` log event.
- **Rationale:** On `baac1db`, `remote-bridge.ts:6` immediately rejects any missing key as `bad_shape`; a non-versioned schema break during staggered VPS/PC updates would cause 100% classifier failures.
- **Alternatives Considered:**
  - *Flag-day simultaneous VPS + PC restart:* Rejected — operational risk on separate hosts (netcup VPS vs Luke's Windows PC).
  - *Accepting missing `confidence` as `1.0`:* Rejected — violates fail-closed safety (`S06-DEC-01`).

## R-03: Intent/Registry Topic-to-Card Lock, PPE Guard & Ambiguous Salary Disambiguation (`FR-004`, `FR-018`)

- **Decision:**
  1. **Canonical Intent-to-Topics Registry** in `src/core/faq/topic-card-registry.ts` (keyed by `faq_cards.intent`, NOT a hardcoded 9-card-ID switch): maps each approved intent to its exact allowed `ClassifierTopic[]` (e.g., `housing_checkin_time → ["housing"]`; `first_day_checklist → ["onboarding", "schedule"]` explicitly excluding `"safety"` & `"ppe"`; pay intents → `["pay"]`; `bsn_info → ["bsn", "onboarding"]`; `welcome → ["greeting"]`). Unregistered intents fail closed (`reason_code = "topic_card_mismatch"`) AND surface a clear non-blocking warning badge/banner in Staff Desk `/faqs` (`GET /api/faqs` exposes `topic_registry_registered: boolean`).
  2. **Deterministic PPE / Work-Gear Guard** in `src/core/policy/policy-engine.ts`: extends `CLASSIFIER_TOPICS` with `"ppe"`. Detects operational requests to obtain/order/replace work gear (`safety shoes`, `boots`, `helmet`, `hard hat`, `gloves`, `high-vis`, `vest`, `ppe`, `work clothes` request context) while excluding genuine first-day checklist queries (`"what should I bring on my first day"`). Routes to `topic = "ppe"` (`SUP-06` `operations` queue) and blocks `FAQ-FIRST-DAY` / `FAQ-HOUSING-CHECKIN` even if a model emits `confidence >= 0.85`.
  3. **Ambiguous Salary / Pay Disambiguation (`P1`, `FR-018`):** In `src/core/policy/policy-engine.ts` + classifier prompt + `qwen-eval-rows.json`, classify short ambiguous missing-vs-schedule salary phrases (`"Where is my salary?"`, `"where is my pay?"`, `"still no salary?"`, `"my salary?"`) as ineligible for direct `FAQ-PAY-DAY` auto-answer — route to pre-case `INTAKE-CLARIFY-PAY-V1` (`clarify_for_faq`, `case_id = null`, `OD-2` when `INTAKE_CONVERSATION_ENABLED=true`) or human fallback (`SUP-02`/`SUP-11`), while preserving `"When is payday?"` → `FAQ-PAY-DAY` and explicit missing-pay complaints → deterministic `SUP-02`.
- **Rationale:** Closes both the live staging `FAQ-FIRST-DAY` PPE bug (confirmed in Gate 6 smoke test on `baac1db`) and the 2027-01-01 live phone `"Where is my salary?"` false payday guess without breaking future staff-authored FAQ cards.
- **Alternatives Considered:**
  - *Hardcoding only the 9 current `card_id`s:* Rejected — breaks when staff publish new cards.
  - *RAG / vector embedding search over FAQ text:* **Explicitly OUT of scope for Spec 006** (deferred to a later spike; deterministic closed-list + intent registry is smaller, auditable, and zero-hallucination).

## R-04: Outbound `unknown` Diagnostics & Bot-Only `unknown` Visibility/Reconciliation (`FR-007`)

- **Decision:**
  1. In `src/adapter/telegram/telegram-outbound.ts`, distinguish uncertain failure categories (`timeout` | `network_error` | `malformed_2xx`) and emit them ONLY via redacted structured logging (`onDiagnostic` / console JSON without tokens, chat IDs, or text) — **zero** new fields or string `error_code` added to `persistence_effects.envelope`, preserving frozen `contracts/reply.schema.json` (`additionalProperties: false`, integer-only `error_code`).
  2. Extend `loadScopedDeskState()` (`src/desk/desk-store.ts:1082`) `unknown_replies` query and `reconcileUnknownReply()` (`:911`) to union `desk_staff_replies` AND bot `persistence_effects` (`kind = 'reply'`, envelope `kind IN ('faq', 'acknowledgment', 'safety', 'follow_up')`, `state = 'unknown'`) joined via `LEFT JOIN persistence_case_events pce ON pce.event_id = pe.event_id LEFT JOIN persistence_cases pc ON pc.case_id = pce.case_id`:
     - Case-linked bot replies (`pce.case_id IS NOT NULL`) follow `pc.queue IN staff.allowedQueues`;
     - Unlinked bot-only replies (`pce.case_id IS NULL`) require `"intake"` in `staff.allowedQueues`;
     - Preview text reads `persistence_decisions.envelope->>'text'` (matching `contracts/action.schema.json:87-90`);
     - Reconciling to `"accepted"` enforces `^wamid\.` on `provider_message_id` (matching `contracts/reply.schema.json:83-88`).
  3. Extend `collectDeskRuntimeStatus()` and `collectAdminHealthSnapshot()` (`src/desk/admin-health.ts`) to expose both `unknown_count` and `bot_only_unknown_count` (`pce.case_id IS NULL`).
- **Rationale:** On `baac1db`, `persistence_effects` has no `case_id` column (`migrations/0001_slice_1_persistence.up.sql:38-48`) and `desk-store.ts:936,1306` only queries `desk_staff_replies`, making bot-only `unknown` replies completely invisible and unreconcilable.
- **Alternatives Considered:**
  - *Adding diagnostic strings into `persistence_effects.envelope`:* Rejected — violates frozen `contracts/reply.schema.json`.
  - *Auto-resending `unknown` Telegram replies:* Rejected — violates frozen contract `I1`/`I2` (duplicate send risk).

## R-05: Migration `0014` Complete DDL, Health Probe & Startup Wiring (`FR-002`)

- **Decision:** Create additive, reversible `migrations/0014_classifier_precision_and_ppe_intake.{up,down}.sql`:
  - `llm_understanding_traces`: add `confidence NUMERIC(4,3) NULL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1))` and `correction_detected BOOLEAN NOT NULL DEFAULT false`; widen `topic` CHECK (`+ 'ppe'`) and `reason_code` CHECK (`+ 'low_confidence', 'topic_card_mismatch', 'correction_detected'`).
  - `case_intake_sessions`: widen `topic` CHECK (`+ 'ppe', 'contract'`).
  - `down.sql`: safely normalizes rows (`'ppe'`/`'contract'` → `'other'`/`'general'`, new reason codes → `'no_matching_card'`) before restoring prior CHECKs and dropping columns.
  - Wire `migrateClassifierPrecisionAndPpeIntake(db, direction)` in `src/core/persistence/database.ts`, add a `hasPrecisionTraceColumns(dbOrTx)` `information_schema.columns` guard in `src/core/ai/understanding-trace-store.ts` (matching `hasPrecaseIntakeColumns()` in `src/core/intake/intake-store.ts:33-42`) so pre-`0014` partial test DBs and post-`0014.down.sql` rollbacks never fail with `42703`, widen `case_intake_sessions` `topic` TypeScript unions (`'ppe' | 'contract'`) across `intake-cards.ts`/`database.ts`/`intake-store.ts`, call `0014` in `src/vps-start.ts` `ensureAllBaseMigrations()`, and register `0014` in `src/desk/admin-health.ts` `MIGRATION_TABLE_CHECKS` with `information_schema.columns` probes for `llm_understanding_traces.confidence` and `llm_understanding_traces.correction_detected` (matching `0013` at `admin-health.ts:220-227`).
- **Rationale:** Guarantees `/api/admin/health` never falsely claims `0014` applied when unapplied, and `up → down → up` works cleanly on real PostgreSQL with existing rows.
- **Alternatives Considered:**
  - *Skipping `down.sql` normalization:* Rejected — `down` migration would fail with CHECK violation if any `ppe` or `low_confidence` row existed.

## R-06: 5-Minute Recent-FAQ Context, Canonical Correction Detector & `FR-011` Trace Policy (`S06-DEC-04`, `FR-008`–`FR-011`)

- **Decision:**
  - Add a read-only `loadRecentUnsolvedFaqContext()` helper querying `persistence_effects` (`kind = 'reply'`, envelope `kind = 'faq'`, `state IN ('pending','sending','accepted','sent','delivered','read','unknown')`, `created_at >= now - 5 min`) excluding conversations with a newer `desk_telegram_updates` `effect_kind = 'callback_solved'` receipt (guarded by `to_regclass('public.desk_telegram_updates')`).
  - Add single canonical `detectCorrectionPhrase()` in `src/core/policy/policy-engine.ts`.
  - Execute in `src/core/routing/decision-gate.ts` strictly AFTER safety/human/attachment/PII/sick/complaint/exact-EN-alias/non-English and strictly BEFORE any Stage 2 model call.
  - Hard-ban any second model-proposed FAQ while recent unsolved FAQ context is active.
  - Enforce `S06-DEC-04` (`FR-011`): `llm_understanding_traces` writes ONLY when `CLASSIFIER_MODE` is `shadow` or `on` (`off` writes 0 traces; `shadow` never alters worker reply; skipped-model correction traces record `provider='rules'`, `model='deterministic_correction'`, `reason_code='correction_detected'`, `correction_detected=true`).
- **Rationale:** Matches `migrations/0011_llm_understanding_traces.up.sql:12` (`mode IN ('shadow','on')`) and prevents double-wrong-FAQ loops even when the first FAQ ended in `unknown` or `pending`.
- **Alternatives Considered:**
  - *Passing previous raw worker text to the model:* Rejected — increases PII exposure and prompt injection surface; opaque `{ previous_bot_card_id, previous_bot_topic }` is sufficient.

## R-07: Stale & Superseded `Solved` / `Human` Button Guard (`P2`, `FR-019`)

- **Decision:** In `src/adapter/telegram/telegram-ingress.ts`, extend the `callback_query` handler (after signature + replay + TTL checks at `:1042-1069` and takeover/kill-switch check at `:1081-1114`) with a lightweight read-only conversation freshness check comparing the signed button's **`verified.issuedAtSec`** (`ts36` whole-second timestamp from `telegram-buttons.ts:336,384`) using a strict **`(verified.issuedAtSec + 1) * 1000`** millisecond cutoff (`eventMs > (verified.issuedAtSec + 1) * 1000` so events persisted in the same second as button signing NEVER trigger a false-stale rejection!) against:
  1. Latest bot reply / inbound turn timestamp on the conversation (superseded by a newer turn),
  2. Any open human case (`open_case_count > 0` created after `(verified.issuedAtSec + 1) * 1000` or already open when tapping `faq_solved` / `faq_human`),
  3. Any active `case_intake_sessions` row created after `(verified.issuedAtSec + 1) * 1000`,
  4. Any prior `callback_solved` receipt in `desk_telegram_updates` with `received_at > (verified.issuedAtSec + 1) * 1000`.
  When expired or superseded, return `ack_clear` with approved plain-English feedback (`APPROVED_TELEGRAM_CALLBACK_ACKS.expired` / `already_handled` / `takeover`), clear the inline keyboard on that message, and make zero DB state mutations.
- **Rationale:** Zero new DB tables or migrations required; `telegram-buttons.ts:325,384` already signs `issuedAtSec = Math.floor(ms / 1000)`, and the `+ 1` second boundary prevents sub-second clock truncation false positives.
- **Alternatives Considered:**
  - *Adding a new `telegram_button_messages` tracking table:* Rejected — unnecessary schema complexity when `verified.issuedAtSec` + existing tables already determine staleness deterministically.

## R-08: Minimal Desk Status Labels (`P3`, `FR-020`) & Minimal `Solved` Visibility (`P4`, `FR-021`)

- **Decision:**
  - **`FR-020` (`P3`):** Add one small pure helper `resolveConversationStatusLabel(conv, globalAutomationEnabled, L)` in `desk/desk.js` (used across `/conversations` list, `/conversations/:id` header, and `/cases/:id` header):
    1. If `globalAutomationEnabled === false` → `"Bot paused"` / NL `"Bot gepauzeerd"`;
    2. Else if `conv.automation_state === "human"` → `"Staff answering"` / NL `"Team antwoordt"`;
    3. Else if `conv.open_case_count > 0` → `"Needs staff"` / NL `"Team nodig"`;
    4. Else → `"Bot answering"` / NL `"Bot antwoordt"`.
    Also include `automation_enabled` in `GET /api/conversations` response so direct `/conversations` loads never miss the global pause state.
  - **`FR-021` (`P4`):** In `src/desk/desk-store.ts` (`listConversationsInternal` & `buildConversationMirrorData`, shared by Staff Desk & Read-Only Admin mirror), reuse `to_regclass('public.desk_telegram_updates')` to query `effect_kind = 'callback_solved'` rows (`received_at` projected as `solved_at` ISO string, `has_solved_feedback: boolean`, `counts.solved: number`, timeline item `{ id: "cb_solved:" + update_id, kind: "callback_solved", at: received_at, outcome: "solved" }` with `TIMELINE_CAUSAL_RANK.callback_solved = 4.5`), and render one minimal timeline notice + one `"Solved"` / NL `"Opgelost"` chip in `desk/desk.js` (strictly `I7` `allowedQueues` scoped).
  - **Strict boundary:** Zero Spec 005 UI/UX redesign, zero layout/route/theme overhaul, zero new DB tables.
- **Rationale:** Directly closes live phone UX bugs observed on 2027-01-01 using existing `desk_telegram_updates` and `open_case_count` fields with minimal diff footprint.
- **Alternatives Considered:**
  - *Waiting for Spec 005 full Desk redesign:* Rejected — operators currently see `"Bot answering"` on escalated cases waiting for staff.

## R-09: Operational Topic Intake Coexistence (`OD-2`/`OD-3`) & `I7`-Scoped FAQ Gaps (`FR-012`–`FR-015`)

- **Decision:**
  - Preserve `OD-2` pre-case `clarify_for_faq` (`case_id = null`, max `1` Q) untouched.
  - Narrowly amend `OD-3` in `src/core/routing/decision-gate.ts`: un-park `mode = 'post_case_triage'` when `CLASSIFIER_MODE=on` **only** when a card carries an explicit `allowedWithClassifierOn: true` flag (starting with `INTAKE-PPE-V1`, `sup_id: "SUP-06"`, `topic: "ppe"`, `operations` queue, 3 questions: item, size, needed-by date) AND only after the human case is opened before Q1. Extend `telegram-buttons.ts` to resolve keyboards by `(card_id, step)` (`<= 3`/row, always including `Other` / `Human`).
  - Add read-only `GET /api/faqs/gaps` in `src/desk/desk-server.ts` + `loadScopedFaqGaps()` in `src/desk/desk-store.ts` querying `llm_understanding_traces` joined via `LEFT JOIN persistence_case_events pce ON pce.event_id = t.event_id LEFT JOIN persistence_cases pc ON pc.case_id = COALESCE(t.case_id, pce.case_id)`, strictly excluding `topic = 'sick'`, `'sick_medical' = ANY(t.risk_flags)`, and `pc.queue = 'restricted_welfare'`, and enforcing `COALESCE(pc.queue, derived_topic_queue) IN allowedQueues` (requiring `payroll` for `pay`/`payroll`, `intake` for unlinked `COALESCE(t.case_id, pce.case_id) IS NULL`, and including `safety` only for roles holding `safety`). Render as a compact read-only card in `/faqs` (zero auto-publish, `DEC-04`).
- **Rationale:** Reuses `case_intake_sessions`, `case_intake_answers`, `telegram-buttons.ts`, and `llm_understanding_traces` with zero duplicate tables and airtight `I7` RBAC.
- **Alternatives Considered:**
  - *Un-parking all legacy `post_case_triage` cards globally when `CLASSIFIER_MODE=on`:* Rejected — violates `S06-DEC-03`.

## R-10: Custom `worker-desk-qwen` vs Base `qwen3:8b` `temp=0` A/B Eval Gate (`P5`, `FR-022`, `E-11`)

- **Decision:** Split `E-11` cleanly across slices in `src/core/ai/qwen-eval.ts`:
  - **Slice 6A (`--compare-base <baseModel>`):** Runs both base `qwen3:8b` and candidate `worker-desk-qwen` at `temperature: 0, seed: 7` across 3 consecutive runs over the exact same 9-field schema (`142+` base rows + `E-01` PPE + `P1` ambiguous salary).
  - **Slice 6B (`E-07` multi-turn correction harness added to `E-11`):** Extends the `--compare-base` A/B runner with `--include-correction-harness` (`E-07` post-FAQ correction harness) so the full combined A/B report (`ops/evals/`) verifies exact 9-field schema compliance, zero safety/wrong-card regressions, `MG-1 = 0`, `MG-2 = 0`, `MG-3 = 0%` on `E-01`/`P1` (`<= 2.0%` overall), `MG-4 = 100%`, `MG-5 >= 88.0%`, `MG-6 p95 <= 2500ms`, `MG-8 >= 98%`, and `E-07 = 0%` second wrong FAQ.
  - Bridge/staging `OLLAMA_MODEL` stays `qwen3:8b` until the **full** `E-11` A/B gate (including Slice 6B `E-07`) passes `100%` AND Luke explicitly approves the swap.
- **Rationale:** Prevents unverified Modelfile regressions (schema drift, latency blowups, or over-eager FAQ guesses) from reaching staging.
- **Alternatives Considered:**
  - *Swapping `OLLAMA_MODEL=worker-desk-qwen` directly on staging after ad-hoc chat tests:* Rejected — violates `FR-022` and Constitution Principle V.
