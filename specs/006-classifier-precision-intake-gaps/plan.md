# Implementation Plan: Spec 006 — Classifier Precision, Correction Recovery, Topic Intake & FAQ Gap Capture

**Branch**: `spec/006-classifier-precision-intake-gaps` | **Date**: 2027-01-02 | **Spec**: [spec.md](./spec.md)
**Base Revision**: `baac1dbcebecae35b92db0bfdf11e5a994cf95ae` (`main`) | **Spec Head**: `f8314000746313e438da50ac04bee15ece8ac72c`
**Status**: Draft Plan Only — **No tasks, no production code, no merge, no deploy.**

---

## Summary

Spec 006 eliminates wrong-card over-eagerness, post-FAQ correction loops, invisible bot-only `unknown` silence, and the 2027-01-01 live phone findings (`P1`–`P5`) across three small, ordered, reversible PR slices (**6A → 6B → 6C**):
- **Slice 6A (Precision, Bridge Compatibility, Bot-Only `unknown`, `P1`/`P3`/`P5`):** Strict 9-field classifier contract (`confidence >= 0.85` veto-only, `S06-DEC-01`), `v1`/`v2` PC bridge protocol upgrade (`remote-bridge.ts` ↔ `local-qwen-daemon.ts`), additive reversible Migration `0014` + `admin-health.ts` applied-probe + `vps-start.ts` wiring, Intent/Registry Topic-to-Card Lock + `/faqs` unregistered-intent warning + deterministic PPE guard, ambiguous salary/pay disambiguation (`P1`), redacted outbound `unknown` diagnostics (strictly outside frozen `reply.schema.json`) + bot-only & case-linked bot `unknown` visibility/reconciliation (`loadScopedDeskState` & `reconcileUnknownReply`), minimal Desk status labels (`P3`: `Needs staff` / `Bot paused`, never `Bot answering`), and custom `worker-desk-qwen` vs base `qwen3:8b` `temp=0` A/B eval gate (`P5`).
- **Slice 6B (Correction Recovery, Stale Buttons `P2`, Minimal `Solved` Visibility `P4`):** 5-minute recent-FAQ opaque context (covering `pending`/`sending`/`accepted`/`sent`/`delivered`/`read`/`unknown` excluding `suppressed`/`failed` and `callback_solved`), canonical `detectCorrectionPhrase()` in `policy-engine.ts`, pinned `decision-gate.ts` precedence, hard ban on second unverified model FAQ, `FR-011` `CLASSIFIER_MODE` trace write rules (`S06-DEC-04`), stale/superseded `Solved`/`Human` button fail-closed guard (`P2`), and minimal Desk `Solved` thread marker + filter/count (`P4`).
- **Slice 6C (Narrowed Operational Topic Intake & `I7`-Scoped FAQ Gaps):** Preserves pre-case `clarify_for_faq` (`OD-2`, max 1 Q, `case_id = null`), narrowly un-parks approved non-welfare/non-medical operational `post_case_triage` (`OD-3` amended, case opened before Q1, max 3 Qs, `INTAKE-PPE-V1` `SUP-06` + per-`(card_id, step)` signed Telegram buttons), and adds `I7`-scoped read-only **FAQ Gaps** in Staff Desk `/faqs` (`FR-015`).

---

## Explicit Scope Boundaries (IN vs OUT)

- **IN Scope:** Only `FR-001`–`FR-022`, `E-01`–`E-11`, and `SC-001`–`SC-009` in [spec.md](./spec.md) across Slices `6A`, `6B`, and `6C`.
- **OUT of Scope — RAG / Vector Search:** **Explicitly OUT** of Spec 006 (deferred to a separate later spike). Spec 006 stays strictly closed-list approved English FAQ cards + deterministic intent/topic registry.
- **OUT of Scope — Spec 005 UI/UX Redesign:** **Explicitly OUT** of Spec 006, except the two narrow, minimal Desk items explicitly approved in `FR-020` (`Needs staff` / `Bot paused` status label) and `FR-021` (redacted `Solved` thread marker + filter chip/count). No Board/layout/route/theme overhaul.
- **OUT of Scope — Frozen Contracts & WhatsApp:** Root `contracts/*.schema.json` v1.0 untouched; applied migrations `0001`–`0013` untouched; WhatsApp remains frozen (`meta_configured=false`); no automated FAQ publishing (`DEC-04`); no client/worker messages.

---

## Technical Context

**Language/Version**: TypeScript (strict, no `any` in `contracts/` or `src/core/`), Node.js `24` (`.nvmrc`, native type stripping), vanilla ES2022 JS (`desk/desk.js`, `desk/admin/admin.js`)
**Primary Dependencies**: `kysely` `0.29.9`, `pg` `8.23.1`, `ajv` `8.20.0`, `ajv-formats` `3.0.1` — **zero new npm dependencies**
**Storage**: PostgreSQL `18.7-alpine` (additive reversible Migration `0014`, zero new tables)
**Testing**: `node --test` (`npm test`), `tsc --noEmit` (`npm run check`), real disposable PostgreSQL integration tests (`@testcontainers/postgresql` / PG service in CI — zero DB mocks), local Ollama `qwen3:8b` 3-run `temp=0` eval (`src/core/ai/qwen-eval.ts`)
**Target Platform**: Linux Docker container (`node:24-alpine` behind Caddy TLS on netcup staging VPS) + Windows local PC outbound daemon (`local-qwen-daemon.ts` ↔ loopback Ollama `127.0.0.1:11434`)
**Performance Goals**: Warm classifier latency `p95 <= 2500 ms` (`MG-6`), hard timeout cap `8000 ms` (`OLLAMA_TIMEOUT_MS` / `LLM_BRIDGE_JOB_TIMEOUT_MS`), fail-closed immediately on timeout/offline
**Constraints**: Public repo (synthetic data only, `A17` zero host/IP/secret hits), `I1`–`I9` frozen invariants, `D3` English-only automated replies, `S06-DEC-01`..`S06-DEC-04`, zero new DB tables, zero new inbound ports on PC
**Scale/Scope**: 3 sequential PR slices (`6A`, `6B`, `6C`), ~15–20 modified source/test files total + 2 migration files (`0014.{up,down}.sql`) + 1 new registry module (`src/core/faq/topic-card-registry.ts`)

---

## Constitution Check

*Pre-Design & Post-Design Gate Evaluation against [constitution.md](../../.specify/memory/constitution.md):*

| Principle | Gate Status | Evidence / Design Compliance |
| --- | --- | --- |
| **I. Truth Order & Owner Authority** | **PASS** | Grounded in Luke's explicit `S06-DEC-01`..`S06-DEC-04`, `P1`–`P5` approval, and independent `ENG-04` PASS on `f831400`. No bridge model swap (`P5`) or staging deploy without explicit Luke approval. |
| **II. Frozen Contracts & Immutable Migrations** | **PASS** | Zero changes to `contracts/**` (`reply.schema.json` `additionalProperties: false` & `^wamid\.` preserved; `unknown` diagnostics strictly outside envelope). Applied `0001`–`0013` untouched; `0014` is additive, numbered, reversible (`up`/`down`), and probed in `admin-health.ts`. |
| **III. Safety, Privacy & GDPR Minimisation** | **PASS** | `I6` safety (`SUP-12`), `SUP-08` sick privacy (`restricted_welfare`, 0 intake, excluded from FAQ Gaps), `I7` strict queue RBAC (`joost`/`elvijs`/`dorine`), `I8` redacted logs/traces (0 worker text/PII), `I9` opaque `worker_ref`. Synthetic data only. |
| **IV. Deterministic Fail-Closed Automation & Single Policy Source** | **PASS** | Single policy engine (`src/core/policy/policy-engine.ts`), single central gate (`src/core/routing/decision-gate.ts`), single GDPR guard (`desk/faq-gdpr-rules.cjs`), single intent registry (`src/core/faq/topic-card-registry.ts`). `I1`/`I2`/`I4`/`I5` preserved; confidence strictly veto-only; flags roll back instantly (`CLASSIFIER_MODE=off`, `INTAKE_CONVERSATION_ENABLED=false`). |
| **V. Test-First Delivery & Independent Verification** | **PASS** | Every slice follows RED → GREEN unit + real PostgreSQL integration tests + `git diff --check` + `npm run check` + `npm test` + CI 4/4 + local 3-run `temp=0` eval (`E-01`–`E-11`) + independent `ENG-04` review before Luke merges. |

**Post-Design Re-Check:** All 5 principles remain **PASS** with zero violations requiring justification.

---

## Project Structure & Slice-by-Slice Change Plan

### Feature Documentation (`specs/006-classifier-precision-intake-gaps/`)

```text
specs/006-classifier-precision-intake-gaps/
├── spec.md                  # Approved specification (f831400)
├── checklists/
│   └── requirements.md      # Spec quality & P1-P5 checklist
├── plan.md                  # This file (/speckit-plan)
├── research.md              # Phase 0 architectural decisions (R-01..R-10)
├── data-model.md            # Phase 1 Migration 0014, table reuse, I7 RBAC matrix
├── contracts/
│   └── interfaces.md        # Phase 1 additive 9-field, v1/v2 bridge, Desk API & eval contracts
├── quickstart.md            # Phase 1 runnable validation, rollout & live phone proof checklist
└── tasks.md                 # NOT CREATED HERE — deferred to /speckit-tasks after Luke approves plan
```

### Source Code Change Plan by Slice (Per `AGENTS.md` Rule 4 — No Parallel `v2` Files)

#### Slice 6A — Confidence Gate, Bridge `v1`/`v2`, Migration `0014`, Topic-Card Lock, PPE & `P1`, Bot-Only `unknown`, `P3` Labels & `P5` A/B Eval
- **`CREATE`** `migrations/0014_classifier_precision_and_ppe_intake.up.sql` & `.down.sql` — `confidence`, `correction_detected`, 3 widened CHECK constraints, safe reversible `down` normalization (`FR-002`).
- **`CREATE`** `src/core/faq/topic-card-registry.ts` — Single canonical `faq_cards.intent` → allowed `ClassifierTopic[]` registry + lookup/warning helpers (`FR-004`).
- **`MODIFY`** `src/core/persistence/database.ts` — Add `migrateClassifierPrecisionAndPpeIntake()`, update `LlmUnderstandingTracesTable` types (`confidence`, `correction_detected`), and widen `CaseIntakeSessionsTable["topic"]` to include `'ppe' | 'contract'` (`FR-002`).
- **`MODIFY`** `src/core/intake/intake-cards.ts` & `src/core/intake/intake-store.ts` — Widen `IntakeTopic` union (`+ "ppe" | "contract"`) so TypeScript types align with Migration `0014`'s `case_intake_sessions_topic_check` (`FR-002`).
- **`MODIFY`** `src/vps-start.ts` — Call `migrateClassifierPrecisionAndPpeIntake(db, "up")` inside `ensureAllBaseMigrations()` (`FR-002`).
- **`MODIFY`** `src/desk/admin-health.ts` — Add `0014` entry to `MIGRATION_TABLE_CHECKS` (`information_schema.columns` probe for `confidence` & `correction_detected`), add `bot_only_unknown_count` to `collectDeskRuntimeStatus()` & `collectAdminHealthSnapshot()` (`FR-002`, `FR-007`).
- **`MODIFY`** `src/core/ai/model-provider.ts` — Upgrade `ModelClassification` to strict 9-field JSON (`confidence`), add `"ppe"` to `CLASSIFIER_TOPICS`, add `"low_confidence"`, `"topic_card_mismatch"`, `"correction_detected"` to `CLASSIFIER_REASON_CODES`, extend `GuardedDecision` (`SUP-06` `operations` for PPE), and enforce in `evaluateWithModelGuardrails()` veto-only `confidence >= minConfidence` (`0.85` default), Intent/Registry Topic-Card Lock (recording trace `reason_code = "low_confidence"` / `"topic_card_mismatch"` with `applied = false`), PPE guard, and `P1` ambiguous salary block (`FR-001`, `FR-003`, `FR-004`, `FR-018`).
- **`MODIFY`** `src/core/routing/route.ts` & `src/core/routing/decision-gate.ts` — Add `SUP-06` (`operations` queue) `CaseCandidate` in `route.ts`, wire PPE guard → `SUP-06` (`operations`), wire `P1` ambiguous salary → `INTAKE-CLARIFY-PAY-V1` (`clarify_for_faq`, `case_id = null`, `OD-2` max 1 Q when `INTAKE_CONVERSATION_ENABLED=true`) or scoped human fallback (`SUP-02`/`SUP-11` when intake OFF), and pass rejected `low_confidence`/`topic_card_mismatch` trace specs through `decision-gate.ts` (`FR-003`, `FR-004`, `FR-018`).
- **`MODIFY`** `src/core/ai/classifier-runtime.ts` — Parse fail-closed `CLASSIFIER_FAQ_MIN_CONFIDENCE` (`[0.50, 1.00]`, default `0.85`); add `.env.example` name entry only (`FR-003`).
- **`MODIFY`** `src/core/ai/ollama-provider.ts` — Support `protocolVersion: 1 | 2` dynamic strict JSON schema (`v1` 8-field for old VPS compatibility, `v2` 9-field with `confidence` default) and strengthen prompt against stretching cards on PPE or guessing `FAQ-PAY-DAY` on ambiguous salary (`FR-001`, `FR-005`, `FR-018`).
- **`MODIFY`** `src/core/ai/remote-bridge.ts` & `src/core/ai/local-qwen-daemon.ts` & `src/desk/desk-server.ts` (`/api/llm-bridge/heartbeat`, `/api/llm-bridge/jobs/claim`, `/api/llm-bridge/jobs/result`) — Add `protocol_version` `v1`/`v2` negotiation, dynamic `protocolVersion` wiring in `local-qwen-daemon.ts` → `createOllamaProvider()`, optional opaque `recent_faq_context` slot, and fail-closed `v1`-daemon tolerance on `v2` VPS (`FR-005`).
- **`MODIFY`** `src/core/policy/policy-engine.ts` — Add canonical deterministic PPE/work-gear detector (`topic = "ppe"`) and `P1` ambiguous salary/pay disambiguation detector (`FR-004`, `FR-018`).
- **`MODIFY`** `src/core/ai/understanding-trace-store.ts` & `src/integration/stage1-pipeline.ts` — Add `hasPrecisionTraceColumns(dbOrTx)` `information_schema.columns` guard (safe on pre-`0014` test DBs and post-`0014.down.sql` rollbacks) and persist `confidence`, `correction_detected`, `low_confidence`, and `topic_card_mismatch` in redacted traces (`FR-002`).
- **`MODIFY`** `src/adapter/telegram/telegram-outbound.ts` — Emit redacted uncertain failure category (`timeout` | `network_error` | `malformed_2xx`) in structured logs only, strictly outside frozen `reply.schema.json` (`FR-007`).
- **`MODIFY`** `src/desk/desk-store.ts` & `src/desk/desk-server.ts` — Extend `loadScopedDeskState()` `unknown_replies` (projecting `{ reply_id: pe.effect_id, body: persistence_decisions.envelope->>'text', case_id: pce.case_id, source: "bot_effect" }` for `desk/desk.js:3099-3110`) + `reconcileUnknownReply()` (validating UUID syntax before `::uuid` cast; covering bot `persistence_effects` joined via `persistence_case_events` → `persistence_cases.queue`, `pce.case_id IS NULL` `intake`-gated, `^wamid\.` enforced on `accepted`), expose `topic_registry_registered` in `GET /api/faqs`, and include `automation_enabled` in `GET /api/conversations` (`FR-004`, `FR-007`, `FR-020`).
- **`MODIFY`** `desk/desk.js` — Minimal `P3` status label helper (`Needs staff` / `Bot paused`, never `Bot answering`, EN & NL) + `/faqs` unregistered-intent warning + bot-only `unknown` reconcile badge (`FR-004`, `FR-007`, `FR-020`).
- **`MODIFY`** `src/core/ai/qwen-eval-rows.json` & `src/core/ai/qwen-eval.ts` — Add `E-01` PPE + `P1` ambiguous salary rows, update to 9-field schema, and add Slice 6A `--compare-base` `temp=0` A/B eval (`142+` + `E-01` + `P1`; full pre-swap gate adds `E-07` in Slice 6B) (`E-01`, `E-09`, `E-11`, `FR-022`).
- **`MODIFY`** All **14** existing test files referencing 8-field `ModelClassification` / `reason_code` (`telegram-adapter.integration.test.ts`, `l2-eval-harness.test.ts`, `model-provider.test.ts`, `ollama-provider.test.ts`, `remote-bridge.test.ts`, `understanding-trace.test.ts`, `wo5-classifier-eval.test.ts`, `wo1a-core-foundation.test.ts`, `wo1b-gate.test.ts`, `wo2-accidents-complaints.test.ts`, `decision-gate.test.ts`, `admin-health.integration.test.ts`, `intake-conversation.integration.test.ts`, `wo6-classifier-wiring.integration.test.ts`) + new RED→GREEN PG integration tests for `0014` `up→down→up`, `hasPrecisionTraceColumns`, and bot-only `unknown` reconciliation.

#### Slice 6B — Recent-FAQ Correction Recovery, Stale Buttons (`P2`), Minimal `Solved` Visibility (`P4`) & Full `E-07`+`E-11` Gate
- **`MODIFY`** `src/core/policy/policy-engine.ts` — Add single canonical `detectCorrectionPhrase()` + approved plain-English correction handoff notice (`FR-009`, `FR-010`, `FR-014`).
- **`MODIFY`** `src/core/routing/decision-gate.ts` & `src/integration/stage1-pipeline.ts` — Add 5-min recent-FAQ lookup (`pending`/`sending`/`accepted`/`sent`/`delivered`/`read`/`unknown` excl. `suppressed`/`failed` and `callback_solved`, `to_regclass('public.desk_telegram_updates')` guarded), enforce exact precedence (deterministic bypasses → exact alias → non-English → deterministic correction → model), pass opaque `recent_faq_context` to classifier, hard-block any second model FAQ, and enforce `FR-011` `CLASSIFIER_MODE` trace write rules (`S06-DEC-04`: `off` = 0 traces, `shadow` never alters reply) (`FR-008`–`FR-011`).
- **`MODIFY`** `src/adapter/telegram/telegram-buttons.ts`, `src/adapter/telegram/telegram-outbound.ts`, `src/adapter/telegram/telegram-ingress.ts`, `src/adapter/telegram/telegram-store.ts`, `src/core/intake/intake-store.ts`, `src/integration/stage1-pipeline.ts`, & `src/vps-start.ts` — Implement Luke-approved Telegram Reply-Keyboard UX Upgrade (`FR-023`): replace worker-facing inline choice flow with `ReplyKeyboardMarkup` / explicit `{ remove_keyboard: true }` (zero edited `"Selected:"` history; Home `<= 6` existing topics; `⬅️ Back`, `🏠 Main menu`, `👤 Talk to a person` always available; After-FAQ `✅ Solved` + `❌ Wrong answer`; typed/button equivalence preserving verbatim worker text in `desk_transcripts`; wrong-tap pre-case cancel; 5s rapid double-tap & stale/old-choice fail-closed guards; Menu commands `/menu`, `/human`, `/language`, `/status` + `setMyCommands`/`setChatMenuButton`; Telegram HTML bold-hero formatting with consistent icons and zero invented facts; English fallback button labels with localization gap reported) while preserving `P2` legacy callback freshness guard (`(verified.issuedAtSec + 1) * 1000`, `clearInlineKeyboard` only).
- **`MODIFY`** `src/desk/desk-store.ts` & `desk/desk.js` & `desk/admin/admin.js` — Add `P4` minimal `Solved` thread marker in `listConversationsInternal` & `buildConversationMirrorData` (`desk_telegram_updates.received_at` → `solved_at`, timeline item `{ id: "cb_solved:" + update_id, kind: "callback_solved", at: received_at, outcome: "solved" }`, `TIMELINE_CAUSAL_RANK.callback_solved = 4.5`) + `Solved` filter chip & count in `/conversations` within `I7` `allowedQueues` and read-only `/admin` mirror parity (`FR-021`).
- **`MODIFY`** `src/core/ai/qwen-eval.ts` — Extend `--compare-base` `E-11` A/B runner with `--include-correction-harness` (`E-07` multi-turn correction harness) required for `100%` PASS before any `worker-desk-qwen` bridge swap (`FR-022`, `E-07`, `E-11`).
- **`CREATE`/`MODIFY`** Unit + PG integration tests covering `E-07` multi-turn correction harness, `FR-011` `off`/`shadow`/`on` trace assertions, `P2` stale/superseded button matrix (including same-second non-stale boundary), and `P4` `I7`-scoped `Solved` visibility (`E-10`).

#### Slice 6C — Narrowed Operational Topic Intake (`INTAKE-PPE-V1`, `OD-2`/`OD-3`) & `I7`-Scoped FAQ Gaps
- **`MODIFY`** `src/core/intake/intake-cards.ts` — Widen `IntakeCardDef.sup_id` (`+ "SUP-06"`), add `allowedWithClassifierOn?: boolean`, add `INTAKE-PPE-V1` (item, size, needed-by date, `synthetic: true`, `locale: "en"`, GDPR + drift validated; `IntakeTopic` already widened in Slice 6A) (`FR-012`, `FR-013`, `FR-014`).
- **`MODIFY`** `src/core/routing/decision-gate.ts` & `src/core/intake/intake-machine.ts` — Preserve `OD-2` pre-case `clarify_for_faq` (`case_id = null`, max 1 Q); narrowly un-park `post_case_triage` when `CLASSIFIER_MODE=on` **only** for `allowedWithClassifierOn: true` operational cards after case is opened before Q1, enforcing all interrupts (`human`/`skip`, 15m silent timeout, 15s double-text merge, `I4` takeover, kill switch OFF, safety/sick/PII/non-English) (`S06-DEC-03`, `FR-012`).
- **`MODIFY`** `src/adapter/telegram/telegram-buttons.ts` & `src/vps-start.ts` — Add per-`(card_id, step)` signed Telegram inline keyboards for `INTAKE-PPE-V1` steps 1–3 (`<= 3`/row, `<= 64` bytes, always `Other` / `Human`) (`FR-013`).
- **`MODIFY`** `src/desk/desk-store.ts` & `src/desk/desk-server.ts` & `desk/desk.js` — Add `loadScopedFaqGaps()` & `GET /api/faqs/gaps` resolving case via `COALESCE(t.case_id, pce.case_id)` + `COALESCE(pc.queue, derived_topic_queue) IN allowedQueues` (always excluding `sick`/`sick_medical`/`restricted_welfare`, gating `pay` on `payroll`, unlinked on `intake`, `safety` on `safety`) and render read-only **FAQ Gaps** panel in `/faqs` (`FR-015`).
- **`CREATE`/`MODIFY`** Unit + PG integration tests proving `OD-2`/`OD-3` coexistence, `INTAKE-PPE-V1` full lifecycle + all 6 interrupts, per-step button signing, and `I7` RBAC isolation for `joost`, `elvijs`, `dorine` on `GET /api/faqs/gaps`.

---

## Bridge Protocol Upgrade, Rollback & Eval Strategy

- **Bridge Upgrade Order (`FR-005`):** Update PC daemon first (`v1`/`v2` negotiation) → verify `PC Online` (`v1`) → backup VPS DB (`pg_dump -Fc` + SHA-256) → deploy VPS `v2` (Migration `0014`) → verify `14/14` & `PC Online` (`v2`). If order is accidentally reversed, `v2` VPS accepts `v1` daemon results fail-closed (`confidence = 0.0` → human case + notice, zero `100% bad_shape` blackout).
- **Eval & Model Swap Gate (`E-01`–`E-11`, `FR-022`):**
  1. **Slice 6A:** Run 3-run `temp=0` calibration eval on base `qwen3:8b` (`E-01`–`E-09`) + preliminary `--compare-base` A/B (`142+` + `E-01` PPE + `P1` ambiguous salary) before enabling Slice 6A on staging.
  2. **Slice 6B (Pre-Swap Gate):** Run full head-to-head `temp=0` A/B eval (`E-11` including `E-07` multi-turn correction harness) verifying exact 9-field schema, `MG-1 = 0`, `MG-2 = 0`, `MG-3 = 0%` on `E-01`/`P1` (`<= 2.0%` overall), `MG-4 = 100%`, `MG-5 >= 88.0%`, `MG-6 p95 <= 2500ms`, `MG-8 >= 98%`, and `E-07 = 0%` second wrong FAQ, and obtain explicit Luke approval before swapping `OLLAMA_MODEL` on the bridge or staging.
- **Instant Rollback:** `CLASSIFIER_MODE=shadow` (observe only) or `CLASSIFIER_MODE=off` (0 traces, 100% Stage 1 rules) and `INTAKE_CONVERSATION_ENABLED=false`, plus verified `0014.down.sql` + pre-deploy `pg_dump -Fc`.
- **Live Phone Proof (`quickstart.md` §5):** Luke verifies zero wrong-card / zero silence on `@Techtalent4u_bot` for PPE (`safety shoes`), `"Where is my salary?"`, post-FAQ correction, valid + stale `Solved`/`Human` taps, safety `112`, and Desk `Needs staff`/`Bot paused` + `Solved` filter.

---

## Key Risks & Mitigations

| Risk | Impact | Mitigation in Plan |
| --- | --- | --- |
| **Calibration recall drop at `>= 0.85`** | Base `qwen3:8b` might under-score valid messy FAQ paraphrases (`MG-5 < 88%`) | Mandatory 3-run `E-09` calibration eval before staging enable; tune prompt wording only, never lower threshold or gates without Luke approval. |
| **Cold Ollama load > `8000 ms` (verified in netcup Gate 6)** | First request after Ollama model unload fails closed to `SUP-11` | Preserves safe fail-closed behavior (`0` hang, `0` silence); keep warm-up note in `quickstart.md` and benchmark `p95` warm latency in `E-09`/`E-11`. |
| **Staggered VPS ↔ PC daemon mismatch** | Could reject all classifier jobs as `bad_shape` | Explicit `protocol_version` `v1`/`v2` negotiation + PC-first rollout + fail-closed `v1` tolerance on `v2` VPS (`R-02`). |
| **Accidental RBAC leak in bot `unknown` or FAQ Gaps** | Exposes `payroll`, `safety`, or `restricted_welfare` rows across staff queues | Server-side `persistence_case_events` → `persistence_cases.queue` joins + `COALESCE(pc.queue, ...) IN allowedQueues` + hard exclusion of `sick`/`restricted_welfare`, proved by real PG tests for `joost`/`elvijs`/`dorine`. |
| **Scope creep into Spec 005 or RAG/vector** | Delays precision fix and bloats PR diff (>400 LOC) | Hard scope boundary: RAG/vector OUT (later spike); Spec 005 OUT except minimal `FR-020`/`FR-021`; 3 separate small PRs (`6A`, `6B`, `6C`). |

---

## Complexity Tracking

No Constitution violations — table intentionally empty.
