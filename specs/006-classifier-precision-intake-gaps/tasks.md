# Tasks: Spec 006 — Classifier Precision, Correction Recovery, Topic Intake & FAQ Gap Capture

**Input**: Design documents from `/specs/006-classifier-precision-intake-gaps/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/interfaces.md](./contracts/interfaces.md), [quickstart.md](./quickstart.md)
**Base Revision**: `baac1dbcebecae35b92db0bfdf11e5a994cf95ae` (`main`) | **Plan Head**: `efda2e1da3714782f50d57c06b1cc42d46f895df`
**Status**: Tasks Ready — **No production code, no merge, no deploy until Luke approves Slice 6A implementation.**

**Tests**: Required (Constitution Principle V & Spec 006 `E-01`–`E-11`). Every slice starts with failing `RED` unit + real disposable PostgreSQL integration tests (zero DB mocks, zero live LLM in CI), followed by `GREEN` implementation, local `temp=0` eval gates, independent `ENG-04` review, Luke merge approval, and live `@Techtalent4u_bot` phone verification.

**Explicit Scope Guard**:
- **OUT**: RAG / vector search (deferred to a later spike); Spec 005 UI/UX redesign (OUT except minimal `FR-020` `Needs staff`/`Bot paused` status labels and `FR-021` `Solved` thread marker + filter chip); root frozen `contracts/*.schema.json` v1.0; applied migrations `0001`–`0013`; WhatsApp (remains frozen, `meta_configured=false`); auto-publishing FAQ cards (`DEC-04`).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Maps user story / delivery slice: `[US1]` = Slice 6A (MVP), `[US2]` = Slice 6B, `[US3]` = Slice 6C
- Every task includes exact repository-relative file paths and explicit `data-model.md` constrained-field citations where applicable.

---

## Phase 1: Setup (Shared Branch & Env Name Prep — Slice 6A Branch)

**Purpose**: Prepare clean Slice 6A branch from `main` and document new env variable name (names only, zero values).

- [X] T001 Verify clean Slice 6A feature branch from `main` and confirm baseline `npm run check` and `npm test` pass (`package.json`)
- [X] T002 [P] Document `CLASSIFIER_FAQ_MIN_CONFIDENCE` variable name only (default `0.85`, no secrets/values) in `.env.example`

---

## Phase 2: Foundational (Migration 0014, Shared Types & Pre-0014 Guards)

**Purpose**: Additive, reversible Migration `0014` + startup wiring + health probe + pre-`0014` column guard. Blocks all user stories (`6A`, `6B`, `6C`).

**⚠️ CRITICAL**: No user story work begins until `T003`–`T007` are complete and `0014` `up → down → up` passes on real PostgreSQL.

- [X] T003 Write RED PostgreSQL integration test covering Migration `0014` `up → down → up` with existing `0011`/`0013` rows and `ppe`/`low_confidence`/`topic_card_mismatch`/`correction_detected` rows, `hasPrecisionTraceColumns` fallback on pre-`0014` DBs, and `admin-health.ts` reporting `0014` pending before apply and `14/14` after apply in `src/desk/admin-health.integration.test.ts`
- [X] T004 Create additive reversible `migrations/0014_classifier_precision_and_ppe_intake.up.sql` and `migrations/0014_classifier_precision_and_ppe_intake.down.sql` enforcing `data-model.md` §2.1–2.2 constraints on `llm_understanding_traces.confidence`, `llm_understanding_traces.correction_detected`, `llm_understanding_traces.topic`, `llm_understanding_traces.reason_code`, and `case_intake_sessions.topic`
- [X] T005 Wire `migrateClassifierPrecisionAndPpeIntake()`, update `LlmUnderstandingTracesTable` types (`llm_understanding_traces.confidence`, `llm_understanding_traces.correction_detected` per `data-model.md` §2.1), and widen `case_intake_sessions.topic` (`'ppe' | 'contract'` per `data-model.md` §2.3) in `src/core/persistence/database.ts`, `src/core/intake/intake-cards.ts`, and `src/core/intake/intake-store.ts` (depends on T004)
- [X] T006 [P] Add `hasPrecisionTraceColumns(dbOrTx)` `information_schema.columns` guard and support `llm_understanding_traces.confidence` & `llm_understanding_traces.correction_detected` (per `data-model.md` §2.3) safely on pre-`0014` / rolled-back DBs in `src/core/ai/understanding-trace-store.ts` (depends on T005)
- [X] T007 Wire `migrateClassifierPrecisionAndPpeIntake(db, "up")` in `src/vps-start.ts` (`ensureAllBaseMigrations`) and register `0014_classifier_precision_and_ppe_intake` (`information_schema.columns` probes for `llm_understanding_traces.confidence` and `llm_understanding_traces.correction_detected` per `data-model.md` §2.3) in `src/desk/admin-health.ts` (`MIGRATION_TABLE_CHECKS`) (depends on T005)

**Checkpoint**: Migration `0014` `up → down → up`, `hasPrecisionTraceColumns`, startup wiring, and `14/14` health probe are GREEN on real PostgreSQL.

---

## Phase 3: User Story 1 — Slice 6A (Priority: P1) 🎯 MVP

**Slice PR**: `feat/006-6a-confidence-unknown-precision` (first independently mergeable & deployable PR)
**Goal**: Eliminate wrong-card guesses (9-field veto-only `confidence >= 0.85`, Intent/Registry Topic-Card Lock, PPE `SUP-06` guard, `P1` ambiguous salary disambiguation), upgrade PC bridge `v1`/`v2` without `100% bad_shape` lockouts, surface/reconcile bot-only & case-linked bot `unknown` replies with redacted diagnostics outside `reply.schema.json`, fix minimal Desk `Needs staff`/`Bot paused` labels (`P3`), and add Slice 6A `--compare-base` `temp=0` A/B eval (`P5`).
**Independent Test**: Send synthetic PPE (`"I need safety shoes"`), ambiguous salary (`"Where is my salary?"`), low-confidence (`0.62`), topic-card mismatch (`topic="safety"` + `FAQ-FIRST-DAY`), `v1`-daemon payload to `v2`-VPS, and simulated bot-only `unknown` Telegram failure; verify zero wrong FAQ, zero `bad_shape` crash, `Needs staff`/`Bot paused` labels, and clean `POST /api/replies/:id/reconcile` clearing.

### Tests for Slice 6A (`US1`) — RED First ⚠️

- [X] T008 [P] [US1] Write RED unit tests for 9-field `ModelClassification`, veto-only `confidence < 0.85`, Intent/Registry Topic-Card Lock (including unregistered intent fail-closed), PPE `SUP-06` guard vs first-day contrast, `P1` ambiguous salary clarify/fallback vs `"When is payday?"`, and `low_confidence`/`topic_card_mismatch` trace recording in `src/core/ai/model-provider.test.ts` and `src/core/routing/decision-gate.test.ts`
- [X] T009 [P] [US1] Write RED unit tests for PC bridge `protocolVersion: 1 | 2` negotiation on `POST /api/llm-bridge/heartbeat`, `POST /api/llm-bridge/jobs/claim`, and `POST /api/llm-bridge/jobs/result` (new daemon + old `v1` VPS dynamic 8-field schema, old `v1` daemon + new `v2` VPS fail-closed `confidence = 0.0` with zero `100% bad_shape`) in `src/core/ai/remote-bridge.test.ts` and `src/core/ai/ollama-provider.test.ts`
- [X] T010 [P] [US1] Write RED unit + real PostgreSQL integration tests for redacted `telegram-outbound.ts` `unknown` categories (`timeout` | `network_error` | `malformed_2xx` strictly outside `contracts/reply.schema.json`), `unknown_count` + `bot_only_unknown_count`, `loadScopedDeskState()` bot `unknown_replies` projection + `I7` RBAC (`pce.case_id` queue vs `intake`-gated `NULL`), and `reconcileUnknownReply()` UUID guard + `^wamid\.` enforcement in `src/adapter/telegram/telegram-adapter.integration.test.ts` and `src/desk/desk.integration.test.ts`
- [X] T011 [P] [US1] Write RED UI unit tests for `P3` minimal Desk status labels (`Needs staff`/`Team nodig` when `open_case_count > 0` & `automation_state === "auto"`, `Bot paused`/`Bot gepauzeerd` when `automation_enabled === false`, never `Bot answering`), `/faqs` unregistered-intent warning, and bot-only `unknown` reconcile rendering in `src/desk/slice1-auth-reconcile-ui.test.ts` and `src/desk/slice4-all-conversations-mirror.test.ts`

### Implementation for Slice 6A (`US1`)

- [X] T012 [P] [US1] Create canonical `faq_cards.intent` → allowed `ClassifierTopic[]` registry and unregistered-intent warning helpers (citing `data-model.md` §3 `faq_cards.intent`) in `src/core/faq/topic-card-registry.ts`
- [X] T013 [P] [US1] Add deterministic PPE/work-gear detector (`topic = "ppe"`) and `P1` ambiguous salary/pay disambiguation detector in `src/core/policy/policy-engine.ts`
- [X] T014 [US1] Upgrade `ModelClassification` to strict 9-field JSON (`confidence`), add `"ppe"` to `CLASSIFIER_TOPICS`, add `"low_confidence"`, `"topic_card_mismatch"`, `"correction_detected"` to `CLASSIFIER_REASON_CODES`, extend `GuardedDecision` with `SUP-06` (`operations`), enforce veto-only `confidence >= minConfidence` + Topic-Card Lock + PPE + `P1` guards in `evaluateWithModelGuardrails()`, and parse fail-closed `CLASSIFIER_FAQ_MIN_CONFIDENCE` in `src/core/ai/model-provider.ts` and `src/core/ai/classifier-runtime.ts` (depends on T012, T013)
- [X] T015 [US1] Add `SUP-06` (`operations`) `CaseCandidate` in `src/core/routing/route.ts` and wire PPE → `SUP-06`, `P1` ambiguous salary → `INTAKE-CLARIFY-PAY-V1` (`OD-2`, `case_id = null`) or scoped human fallback (`SUP-02`/`SUP-11`), and rejected `low_confidence`/`topic_card_mismatch` trace specs through `src/core/routing/decision-gate.ts` and `src/integration/stage1-pipeline.ts` (depends on T006, T014)
- [X] T016 [US1] Implement dynamic `protocolVersion: 1 | 2` (8-field / 9-field JSON schema + stricter prompt against PPE/`P1` guesses) in `src/core/ai/ollama-provider.ts`, `src/core/ai/remote-bridge.ts`, `src/core/ai/local-qwen-daemon.ts`, and `src/desk/desk-server.ts` (`POST /api/llm-bridge/heartbeat`, `POST /api/llm-bridge/jobs/claim`, `POST /api/llm-bridge/jobs/result` per `contracts/interfaces.md` §2) (depends on T014)
- [X] T017 [P] [US1] Emit redacted uncertain `unknown` failure categories (`timeout` | `network_error` | `malformed_2xx`) strictly via structured logs outside `persistence_effects.envelope` (preserving `data-model.md` §1 frozen `contracts/reply.schema.json`) in `src/adapter/telegram/telegram-outbound.ts`
- [X] T018 [US1] Extend `loadScopedDeskState()` `unknown_replies` (projecting `persistence_effects.effect_id` as `reply_id` and `persistence_decisions.envelope` `->>'text'` as `body` with `persistence_case_events` → `persistence_cases.queue` RBAC per `data-model.md` §3–4) + `reconcileUnknownReply()` (UUID guard + `^wamid\.` check), expose `bot_only_unknown_count` in `collectDeskRuntimeStatus()`/`collectAdminHealthSnapshot()`, expose `topic_registry_registered` on `GET /api/faqs`, and include `automation_enabled` on `GET /api/conversations` in `src/desk/desk-store.ts`, `src/desk/desk-server.ts`, and `src/desk/admin-health.ts` (depends on T007, T012)
- [X] T019 [US1] Implement minimal `P3` `resolveConversationStatusLabel()` (`Needs staff`/`Team nodig`, `Bot paused`/`Bot gepauzeerd`, never `Bot answering`, zero Spec 005 redesign), `/faqs` unregistered-intent warning badge, and bot `unknown` reconcile rendering in `desk/desk.js` (depends on T018)
- [X] T020 [US1] Update all 14 existing test files referencing 8-field `ModelClassification`/`reason_code` (`telegram-adapter.integration.test.ts`, `l2-eval-harness.test.ts`, `model-provider.test.ts`, `ollama-provider.test.ts`, `remote-bridge.test.ts`, `understanding-trace.test.ts`, `wo5-classifier-eval.test.ts`, `wo1a-core-foundation.test.ts`, `wo1b-gate.test.ts`, `wo2-accidents-complaints.test.ts`, `decision-gate.test.ts`, `admin-health.integration.test.ts`, `intake-conversation.integration.test.ts`, `wo6-classifier-wiring.integration.test.ts`) to the strict 9-field schema (depends on T014, T015, T016)

### Slice 6A Eval, Review, Merge & Deploy Gate (`US1`)

- [X] T021 [US1] Add `E-01` PPE + `P1` ambiguous salary rows to `src/core/ai/qwen-eval-rows.json`, update `src/core/ai/qwen-eval.ts` to strict 9-field schema + Slice 6A `--compare-base` `temp=0` A/B runner (`contracts/interfaces.md` §5), and run 3-run `qwen3:8b` calibration (`E-01`–`E-09`) verifying `MG-1=0`, `MG-2=0`, `MG-3=0%` on `E-01`/`P1` (`<= 2.0%` overall), `MG-4=100%`, `MG-5>=88.0%`, `MG-6 p95<=2500ms`, `MG-8>=98%` (depends on T014, T016, T020)
- [ ] T022 [US1] Slice 6A Gate: pass `git diff --check`, `npm run check`, `npm test`, GitHub Actions CI `4/4` on exact Draft PR head, independent `ENG-04` PASS, Luke merge approval, PC-first daemon update → pre-deploy `pg_dump -Fc` + SHA-256 → VPS deploy (`14/14` migrations, `PC Online` `v2`), and Luke phone proof for PPE + `"Where is my salary?"` + `Needs staff`/`Bot paused` (`quickstart.md` §4–5) (depends on T008–T021)

**Checkpoint (MVP)**: Slice 6A live on staging with zero wrong-card guesses on PPE / ambiguous salary, zero `bad_shape` bridge outages, bot-only `unknown` visible & reconcilable, and accurate Desk handoff status labels.

---

## Phase 4: User Story 2 — Slice 6B (Priority: P1)

**Slice PR**: `feat/006-6b-correction-stale-buttons-solved` (branched from `main` after Slice 6A merge)
**Goal**: Catch worker corrections within 5 minutes of any active/unknown FAQ (`0` second unverified model FAQ), enforce `S06-DEC-04` `CLASSIFIER_MODE` trace write rules (`FR-011`), fail closed cleanly on expired/superseded `Solved`/`Human` buttons (`P2` using `(verified.issuedAtSec + 1) * 1000`), surface minimal `Solved` feedback + filter/count in Desk & read-only Admin (`P4`), and complete the full `E-07` + `E-11` pre-swap A/B eval gate (`P5`).
**Independent Test**: Serve FAQ (`accepted` or `unknown`) → send `"No, I meant safety shoes, not housing"` within 5 min → verify `0` second FAQ, scoped human case + correction handoff notice, `FR-011` `off`/`shadow`/`on` trace assertions, stale `Solved`/`Human` button fail-closed (`0` state corruption), and Desk `Solved` thread marker + filter/count.

### Tests for Slice 6B (`US2`) — RED First ⚠️

- [X] T023 [P] [US2] Write RED unit + real PostgreSQL integration tests for 5-min recent-FAQ lookup (`pending`/`sending`/`accepted`/`sent`/`delivered`/`read`/`unknown` excl. `suppressed`/`failed`/`callback_solved`, `to_regclass` guarded), `decision-gate.ts` precedence, hard ban on second model FAQ, and `FR-011` `CLASSIFIER_MODE=off`/`shadow`/`on` trace write rules in `src/core/routing/decision-gate.test.ts` and `src/integration/wo6-classifier-wiring.integration.test.ts`
- [X] T024 [P] [US2] Write RED unit + PG integration tests for `P2` expired (`> 15 min`) and superseded `faq_solved`/`faq_human` callbacks using `(verified.issuedAtSec + 1) * 1000` (proving same-second tap is NOT false-stale while newer turn / open case / active intake / prior `callback_solved` fails closed with `ack_clear`, cleared markup, and `0` duplicate cases) in `src/adapter/telegram/telegram-adapter.integration.test.ts`
- [X] T025 [P] [US2] Write RED unit + PG integration tests for `P4` minimal Desk/Admin `Solved` thread item (`id: "cb_solved:<update_id>"`, `TIMELINE_CAUSAL_RANK.callback_solved = 4.5`), `Solved` filter chip + count, `I7` RBAC scoping, and non-Telegram DB without `desk_telegram_updates` in `src/desk/desk.integration.test.ts`, `src/desk/slice2-timeline-mirror.test.ts`, and `src/desk/slice4-all-conversations-mirror.test.ts`

### Implementation for Slice 6B (`US2`)

- [X] T026 [P] [US2] Add single canonical `detectCorrectionPhrase()` and GDPR/drift-validated plain-English correction handoff notice in `src/core/policy/policy-engine.ts`
- [X] T027 [US2] Implement 5-min recent-unsolved-FAQ context lookup (reusing `persistence_effects.envelope` and `to_regclass`-guarded `desk_telegram_updates.effect_kind` per `data-model.md` §3), wire `decision-gate.ts` precedence (deterministic bypasses → exact alias → non-English → deterministic correction → model), forward opaque `recent_faq_context` over `ClaimedBridgeJob.input`, hard-block second model FAQ, and enforce `FR-011` (`S06-DEC-04`: `off` = 0 traces, `shadow` never alters reply) in `src/core/routing/decision-gate.ts`, `src/integration/stage1-pipeline.ts`, `src/core/ai/model-provider.ts`, `src/core/ai/ollama-provider.ts`, and `src/core/ai/remote-bridge.ts` (depends on T026)
- [X] T028 [US2] Implement `P2` stale/superseded `faq_solved`/`faq_human` freshness guard comparing `(verified.issuedAtSec + 1) * 1000` against newer conversation turn, open case, active intake session, and prior `desk_telegram_updates.received_at` (`effect_kind = 'callback_solved'` per `data-model.md` §3) in `src/adapter/telegram/telegram-ingress.ts` and `src/adapter/telegram/telegram-store.ts`
- [X] T029 [US2] Implement `P4` minimal `Solved` thread marker (`{ id: "cb_solved:" + update_id, kind: "callback_solved", at: received_at, outcome: "solved" }`, `TIMELINE_CAUSAL_RANK.callback_solved = 4.5`) and `Solved` filter chip + `counts.solved` (EN/NL, `I7` `allowedQueues` scoped, read-only `/admin` parity, zero Spec 005 redesign) in `src/desk/desk-store.ts` (`listConversationsInternal` & `buildConversationMirrorData`), `desk/desk.js`, and `desk/admin/admin.js`
- [X] T030 [US2] Extend `src/core/ai/qwen-eval.ts` `--compare-base` A/B runner with `--include-correction-harness` (`E-07` multi-turn correction harness per `contracts/interfaces.md` §5) (depends on T027)

### Slice 6B Eval, Review, Merge & Deploy Gate (`US2`)

- [X] T031 [US2] Run `E-07` multi-turn correction suite and full `E-11` `temp=0` 3-run A/B eval (`worker-desk-qwen` vs base `qwen3:8b`, `quickstart.md` §3) verifying `0%` second wrong FAQ + `MG-1`..`MG-8` PASS with zero safety/wrong-card regressions (model swap remains blocked pending explicit Luke approval) (depends on T027, T030)
- [X] T031b [US2] Implement Luke-approved Telegram Reply-Keyboard UX Upgrade (`FR-023`, PR #85 amendment): replace worker-facing inline choices with `ReplyKeyboardMarkup` / explicit `{ remove_keyboard: true }` (zero `"Selected:"` edits), add Menu commands (`/menu`, `/human`, `/language`, `/status` + `setMyCommands`/`setChatMenuButton`), add Telegram HTML bold-hero formatting (consistent icons, bold only date/time/amount/case/core action, max 3 steps), typed/button equivalence preserving verbatim worker choices in Desk transcripts, wrong-tap pre-case cancel, 5s double-tap & stale/old-choice fail-closed guards in `src/adapter/telegram/telegram-buttons.ts`, `telegram-outbound.ts`, `telegram-ingress.ts`, `telegram-store.ts`, `src/core/intake/intake-store.ts`, `src/core/routing/decision-gate.ts`, `src/integration/stage1-pipeline.ts`, and `src/vps-start.ts`
- [X] T031c [US2] Add unit + real PG integration tests for `FR-023` covering typed/button equivalence, salary clarify → Pay day → Solved worker-message history, human escape, wrong tap recovery, double tap, old choice, correction, Desk timeline verbatim choices, `/menu`/`/human`/`/language`/`/status` commands, and keyboard freshness/removal in `src/adapter/telegram/telegram-buttons.test.ts` and `src/adapter/telegram/telegram-adapter.integration.test.ts`
- [ ] T032 [US2] Slice 6B Gate: pass `git diff --check`, `npm run check`, `npm test`, GitHub Actions CI `4/4` on exact Draft PR head, independent `ENG-04` PASS, Luke merge approval, pre-deploy `pg_dump -Fc` + SHA-256 → VPS deploy, and Luke phone proof for reply-keyboard back-and-forth, post-FAQ correction, valid/stale `Solved` & `Human`, Menu commands, and Desk `Solved` filter (`quickstart.md` §5) (depends on T023–T031c)

**Checkpoint**: Slice 6A + 6B live with zero post-FAQ correction loops, zero stale button corruption, visible `Solved` feedback in Desk, and full `E-11` A/B harness ready.

---

## Phase 5: User Story 3 — Slice 6C (Priority: P2)

**Slice PR**: `feat/006-6c-topic-intake-faq-gaps` (branched from `main` after Slice 6B merge)
**Goal**: Coexist pre-case `clarify_for_faq` (`OD-2`, max 1 Q, `case_id = null`) with narrowly un-parked operational `post_case_triage` (`OD-3` amended, case opened before Q1, max 3 Qs, `INTAKE-PPE-V1` `SUP-06` + per-`(card_id, step)` signed Telegram buttons) and add `I7`-scoped read-only **FAQ Gaps** in Staff Desk `/faqs` (`FR-015`).
**Independent Test**: Send `"I need safety shoes and a helmet"` with `INTAKE_CONVERSATION_ENABLED=true` and `CLASSIFIER_MODE=on` → verify `SUP-06` `operations` case opens before Q1, `INTAKE-PPE-V1` runs 3 steps with per-step Telegram buttons and redacted answers, all 6 interrupts win cleanly, `OD-2` stays max 1 Q, and `/faqs` FAQ Gaps enforces strict `I7` RBAC (`joost`/`elvijs`/`dorine`, `0` `sick`/`restricted_welfare`, `0` PII).

### Tests for Slice 6C (`US3`) — RED First ⚠️

- [X] T033 [P] [US3] Write RED unit + real PostgreSQL integration tests for `OD-2` (`clarify_for_faq` max 1 Q) vs narrowly amended `OD-3` (`INTAKE-PPE-V1` `SUP-06` case opened before Q1, 3 steps, per-`(card_id, step)` reply-keyboard buttons `<= 3`/row, `human`/`skip`, 15m silent timeout, 15s double-text merge, `I4` takeover, kill switch OFF, safety/sick/PII/non-English preemption) in `src/integration/intake-conversation.integration.test.ts` and `src/adapter/telegram/telegram-buttons.test.ts`
- [X] T034 [P] [US3] Write RED PostgreSQL integration + UI tests for `GET /api/faqs/gaps` proving `COALESCE(t.case_id, pce.case_id)` + `COALESCE(pc.queue, derived_topic_queue) IN allowedQueues` across `joost`, `elvijs`, `dorine` (`0` `sick`/`sick_medical`/`restricted_welfare`, `pay` gated on `payroll`, unlinked gated on `intake`, `safety` gated on `safety`, `0` raw worker text/PII, `0` auto-publish) in `src/desk/desk.integration.test.ts` and `src/desk/slice4-all-conversations-mirror.test.ts`

### Implementation for Slice 6C (`US3`)

- [X] T035 [P] [US3] Extend `IntakeCardDef.sup_id` with `"SUP-06"`, add `allowedWithClassifierOn?: boolean`, add GDPR/drift-validated `INTAKE-PPE-V1` (item, size, needed-by date; citing `data-model.md` §2.1 `case_intake_sessions.topic`), and verify `validateAllApprovedIntakeCards()` in `src/core/intake/intake-cards.ts`
- [X] T036 [US3] Preserve `OD-2` pre-case `clarify_for_faq` (`case_id = null`, max 1 Q) and narrowly un-park `post_case_triage` when `CLASSIFIER_MODE=on` strictly for `allowedWithClassifierOn: true` operational cards after opening the human case before Q1 (enforcing all 6 interrupts) in `src/core/routing/decision-gate.ts` and `src/core/intake/intake-machine.ts` (depends on T035)
- [X] T037 [US3] Add `buildIntakeStepReplyKeyboard(cardId, step)` for `("INTAKE-PPE-V1", 1..3)` (`<= 3` buttons/row, always `Other`/`Back`/`Main menu`/`Talk to a person` per `contracts/interfaces.md` §4 & `FR-023` reply-keyboard UX) in `src/adapter/telegram/telegram-buttons.ts` and wire step-aware keyboard + active-intake navigation/Other support in `src/vps-start.ts` and `src/core/intake/intake-store.ts` (depends on T035)
- [X] T038 [US3] Implement `loadScopedFaqGaps()` (`LEFT JOIN persistence_case_events pce ON pce.event_id = t.event_id LEFT JOIN persistence_cases pc ON pc.case_id = COALESCE(t.case_id, pce.case_id)`, `I7` RBAC per `data-model.md` §4, hard exclusion of `sick`/`sick_medical`/`restricted_welfare`, `0` raw text/PII) and wire read-only `GET /api/faqs/gaps` in `src/desk/desk-store.ts` and `src/desk/desk-server.ts`
- [X] T039 [US3] Render compact read-only **FAQ Gaps** panel (EN/NL, zero auto-publish, `DEC-04`) in Staff Desk `/faqs` in `desk/desk.js` (depends on T038)

### Slice 6C Review, Merge & Deploy Gate (`US3`)

- [ ] T040 [US3] Slice 6C Gate: pass `git diff --check`, `npm run check`, `npm test`, GitHub Actions CI `4/4` on exact Draft PR head, independent `ENG-04` PASS, Luke merge approval, pre-deploy `pg_dump -Fc` + SHA-256 → VPS deploy, and Luke phone proof for full 3-step `INTAKE-PPE-V1` buttons + `'human'` skip + `/faqs` FAQ Gaps RBAC (`quickstart.md` §5) (depends on T033–T039)

**Checkpoint**: All 3 slices (`6A`, `6B`, `6C`) independently built, tested, reviewed, merged, and verified live.

---

## Phase 6: Cross-Slice Rollback, Final Phone Proof & Governance Closeout

**Purpose**: Verify full end-to-end rollback safety, final 6-scenario phone proof, explicit `P5` model-swap decision gate, and authorized repo state sync.

- [ ] T041 Execute rollback verification drill confirming instant safe degradation under `CLASSIFIER_MODE=shadow`, `CLASSIFIER_MODE=off` (`0` trace rows), and `INTAKE_CONVERSATION_ENABLED=false` plus verified `migrations/0014_classifier_precision_and_ppe_intake.down.sql` reversibility (`quickstart.md` §1) (depends on T040)
- [ ] T042 Complete full 6-scenario live `@Techtalent4u_bot` phone proof (`quickstart.md` §5: PPE zero wrong-card, `"Where is my salary?"` clarify, post-FAQ correction zero silence, valid + stale `Solved`/`Human`, `112` safety, Desk `Needs staff`/`Bot paused` + `Solved` filter) with Luke sign-off (depends on T040)
- [ ] T043 Enforce `P5` model-swap gate: keep `OLLAMA_MODEL=qwen3:8b` on PC bridge & staging `.env` unless full `E-11` (`E-01` + `P1` + `E-07` + `MG-1`..`MG-8`, `temp=0` 3 runs) reports `100%` PASS AND Luke explicitly approves switching to `worker-desk-qwen` (`contracts/interfaces.md` §5) (depends on T031)
- [ ] T044 Update `STATE.md` and `AGENTS.md` (protected migrations range `0001`–`0014`) ONLY after Luke authorizes final deploy & closeout, preserving RAG/vector and Spec 005 redesign explicitly out of scope (depends on T041, T042)

---

## Dependencies & Execution Order

### Slice & Phase Dependencies

```text
Phase 1 (Setup: T001-T002)
  └─► Phase 2 (Foundational Migration 0014: T003-T007)
        └─► Phase 3 (Slice 6A [US1] MVP: T008-T022) ──► PR #6A -> ENG-04 -> Luke Merge -> PC-First Deploy
              └─► Phase 4 (Slice 6B [US2]: T023-T032) ──► PR #6B -> ENG-04 -> Luke Merge -> Deploy + Full E-11
                    └─► Phase 5 (Slice 6C [US3]: T033-T040) ──► PR #6C -> ENG-04 -> Luke Merge -> Deploy
                          └─► Phase 6 (Rollback, Final Phone Proof, P5 Gate, Closeout: T041-T044)
```

- **Strict Sequential Delivery (`6A → 6B → 6C`):** Each slice ships as its own small, reversible Draft PR from `main` (~400 changed lines target per `AGENTS.md`). Slice 6B builds on 6A's 9-field contract + `0014` trace columns + bridge `v2`; Slice 6C builds on 6A's `SUP-06`/PPE guard + 6B's correction precedence.
- **Zero Parallel Branch Collision:** Do not start implementing Slice 6B until Slice 6A is merged (or explicitly stacked by Luke), and do not swap `OLLAMA_MODEL` to `worker-desk-qwen` before `T031` + `T043`.

### Parallel Execution Opportunities (Within Each Slice)

```bash
# Slice 6A RED Tests (can run in parallel — separate test files):
T008 (model-provider.test.ts, decision-gate.test.ts)
T009 (remote-bridge.test.ts, ollama-provider.test.ts)
T010 (telegram-adapter.integration.test.ts, desk.integration.test.ts)
T011 (slice1-auth-reconcile-ui.test.ts, slice4-all-conversations-mirror.test.ts)

# Slice 6A Core Helpers (can run in parallel — separate source files):
T012 (src/core/faq/topic-card-registry.ts)
T013 (src/core/policy/policy-engine.ts)
T017 (src/adapter/telegram/telegram-outbound.ts)

# Slice 6B RED Tests (can run in parallel):
T023 (decision-gate.test.ts, wo6-classifier-wiring.integration.test.ts)
T024 (telegram-adapter.integration.test.ts)
T025 (desk.integration.test.ts, slice2-timeline-mirror.test.ts, slice4-all-conversations-mirror.test.ts)

# Slice 6C RED Tests (can run in parallel):
T033 (intake-conversation.integration.test.ts, telegram-buttons.test.ts)
T034 (desk.integration.test.ts, slice4-all-conversations-mirror.test.ts)
```

---

## Implementation Strategy

1. **MVP First (Slice 6A — `T001`–`T022`):** Immediately closes the 07:31 CET wrong-card + silent bot-only `unknown` incident, the `"Where is my salary?"` false payday guess (`P1`), the misleading `"Bot answering"` Desk badge (`P3`), and the staggered VPS ↔ PC bridge rollout risk (`v1`/`v2`).
2. **Incremental Safety (Slice 6B — `T023`–`T032`):** Adds deterministic post-FAQ correction recovery (`0` second wrong FAQ), stale/superseded button hygiene (`P2`), Desk `Solved` visibility (`P4`), and the full `E-07` + `E-11` pre-swap A/B eval gate (`P5`).
3. **Structured Capture (Slice 6C — `T033`–`T040`):** Adds first-pass 3-question `INTAKE-PPE-V1` with per-step Telegram buttons (preserving `OD-2` max 1 Q pre-case) and `I7`-scoped zero-PII **FAQ Gaps** in `/faqs`.
4. **Hard Stop Before Implementation:** This PR (`#83`) is docs-only (`spec.md`, `requirements.md`, `plan.md`, `research.md`, `data-model.md`, `contracts/interfaces.md`, `quickstart.md`, `tasks.md`). Implementation of Slice 6A (`T001`–`T022`) begins **only** after Luke approves this task list and authorizes the Slice 6A branch.
