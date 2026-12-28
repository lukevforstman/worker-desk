---
description: "RED-first, dependency-ordered implementation tasks for Spec 003 (LLM Understanding, Clarifying Intake & Staff-Approved Card Suggestion)"
---

# Tasks: LLM Message Understanding, Clarifying Intake & Card Suggestion (`003-llm-understanding-intake-card-suggestion`)

- **Input:** `assess.md`, `spec.md`, `clarify.md`, `contracts/llm-understanding-and-suggestions.md`, `data-model.md`, `eval-plan.md`, `plan.md`
- **Status:** **SLICE 3A MERGED (`68501d1`); SLICE 3B MERGED (`ac7105c`); SLICE 3C IMPLEMENTED UNDER APPROVED PONYTAIL ARCHITECTURE (`OD-1`..`OD-4`, split across Draft PR #74 / 73A & Draft PR 73B, 2026-12-27).** Slices 3D–3E remain pending separate authorization.
- **Rollback Switches (Default OFF throughout):** `CLASSIFIER_MODE=off` and `INTAKE_CONVERSATION_ENABLED=false`.
- **Protected Paths (NEVER edit without explicit separate ENG-00 authorization):** `contracts/**`, `migrations/0001`–`0011`, `.env`, `package-lock.json`.

---

## Slice 3A — Strict 8-Field Understanding Contract & 128-Case Local Eval Harness *(Smallest First Implement Slice — Zero Live Staging Risk)*

**Goal:** Upgrade the strict JSON understanding schema and expand the offline messy-message eval dataset to 128 cases; prove `qwen3:8b` passes `MG-1`..`MG-8` on Luke's local PC while staging stays `CLASSIFIER_MODE=off`.

### RED Tests (Write & Verify FAIL First)
- [X] **T3A-01** `[RED]` Update/add unit tests in `src/core/ai/wo5-classifier-eval.test.ts` and `src/core/ai/ollama-provider.test.ts` asserting the strict 8-field JSON schema (`type` 9 values, `topic` 12 values, `card_id`, `needs_intake`, `intake_question_id`, `language`, `risk_flags`, `reason_code`), rejecting extra keys / free-text answers / confidence scores / non-null `card_id` when `risk_flags` is non-empty or `language !== "en"` or `type !== "faq_question"`.
- [X] **T3A-02** `[RED]` Add dataset validation unit test in `src/core/ai/wo5-classifier-eval.test.ts` requiring `>= 120` synthetic rows in `src/core/ai/qwen-eval-rows.json`, covering all 8 categories in `eval-plan.md` (including Luke's 5 messy examples, pay complaint vs pay question contrasts, sick vs cold house contrasts, accident variants, unmapped transport with `card_id: null`, and NL/PL/RO/LV rows tagged `native_review: "UNVERIFIED"`), zero raw PII/BSN, and verifying `scoreEvalRuns()` enforces `MG-1`..`MG-8`.

### Implementation
- [X] **T3A-03** Upgrade `ModelClassification`, `parseClassification()`, and `evaluateWithModelGuardrails()` in `src/core/ai/model-provider.ts` to enforce all 8 fields, 9 `type` values, `risk_flags` hard-block, `language !== "en"` `D3` block, and closed approved `intake_question_id` enum while keeping fixed pre-routing rules #1.
- [X] **T3A-04** Upgrade `buildClassifierJsonSchema()` and `SYSTEM_PROMPT` in `src/core/ai/ollama-provider.ts` (loopback-only, `temperature: 0`, `seed: 7`, `think: false`, `8,000 ms` timeout, redacted logs only).
- [X] **T3A-05** Expand `src/core/ai/qwen-eval-rows.json` from `58` to **`128` synthetic messy rows** (`eval-plan.md`) and update `src/core/ai/qwen-eval.ts` to report all 8 gates (`MG-1`..`MG-8`, including `wrong_card_pct <= 2.0%`, `unknown_fallback_pct = 100%`, `latency_p95_ms`, and 3-run `consistency_pct >= 98%`).

### Verification Gate (Slice 3A)
- [X] **T3A-06** Run `npm run check`, `npm test`, and CI 4/4 on exact PR head (using `fixed-test` provider only in CI); run `node src/core/ai/qwen-eval.ts --runs 3` on Luke's local PC against loopback Ollama `qwen3:8b` and archive redacted metrics-only report proving `MG-1`..`MG-8` PASS.

---

## Slice 3B — Durable Shadow/On Decision Traces & Conversations/Admin Trace UI

**Goal:** Persist redacted `shadow` & `on` LLM understanding traces in PostgreSQL (`0` worker text/PII) and display exact "why card chosen / blocked" traces in Staff Desk `/conversations/:id` and read-only `/admin`.

### RED Tests (Write & Verify FAIL First)
- [X] **T3B-01** `[RED]` Add PostgreSQL integration test in `src/integration/wo6-classifier-wiring.integration.test.ts` proving `migrations/0011` up/down reversibility, persisted `llm_understanding_traces` rows in both `shadow` (zero change to worker reply) and `on` modes, zero raw worker text in DB trace columns, and timeout/malformed fail-closed trace recording.
- [X] **T3B-02** `[RED]` Add PostgreSQL & UI tests in `src/desk/admin-health.integration.test.ts` and `src/core/ai/understanding-trace.test.ts` verifying `GET /api/conversations/:id` and read-only `GET /api/admin/conversations/:id` return structured `understanding` trace while enforcing `I7`/`I8` restricted queue isolation and `/admin` `405` on mutations.

### Implementation
- [X] **T3B-03** Add reversible `migrations/0011_llm_understanding_traces.{up,down}.sql` (strictly scoped to `llm_understanding_traces` so Slice 3D suggestions stay deferred without dead tables; zero edits to `0001`–`0010`) and wire into `src/core/persistence/database.ts`, `src/vps-start.ts`, and `src/desk/admin-health.ts` migration probe (`0001`–`0011`).
- [X] **T3B-04** Persist redacted `llm_understanding_traces` inside `src/integration/stage1-pipeline.ts` for `shadow` and `on` calls (recording `error_code` on timeout/bad JSON/offline).
- [X] **T3B-05** Expose `understanding` trace in `src/desk/desk-store.ts` and render localized EN/NL "why card chosen / blocked" badges in `desk/desk.js` (`/conversations/:id`) and read-only `desk/admin/admin.js` (`/admin` Chat Mirror).

### Verification Gate (Slice 3B)
- [X] **T3B-06** Run `npm run check`, `npm test`, CI 4/4, 142-row 3-run `qwen3:8b` eval (`PS-10` fix + all `MG-1`..`MG-8` GREEN), and real browser (`1440×900` + `390×844` phone) CDP verification proving Conversations trace and read-only Admin Mirror render cleanly.

---

## Slice 3C — Approved Clarifying Intake (Ponytail `OD-1`..`OD-4`: Pre-Case, Max 1 Q) & Post-Intake Closed-List FAQ Re-Check

**Goal:** Enable unclear English messages (when `CLASSIFIER_MODE=on` and `INTAKE_CONVERSATION_ENABLED=true`) to start a pre-case clarifying session (`case_id NULL`), ask **strictly 1** approved static clarifying question (`reply.kind = 'follow_up'`, **no Turn 3**, `OD-2`), re-check approved DB FAQ cards on the combined Turn 1 + Turn 2 context via ONE pure central decision gate (`src/core/routing/decision-gate.ts`) and ONE transactional commit path (`controls → conversation → case → session → events/traces/transcripts`), creating **0 cases** on FAQ match or **1 scoped case** on escalation/timeout (`OD-1`), while parking Spec 001 `post_case_triage` (`OD-3`) and splitting `[SYNTHETIC]` prefix cleanup into standalone PR 73A (`OD-4`).

### RED Tests (Write & Verify FAIL First)
- [X] **T3C-01** `[RED]` Add exhaustive pure decision-gate unit matrix (`src/core/routing/decision-gate.test.ts`), intake unit tests, and real PG integration tests (`src/integration/intake-conversation.integration.test.ts`) covering:
  - Pre-case clarifying Turn 1 (`case_id NULL`, `0` cases, `reply.kind = 'follow_up'`) → Turn 2 combined Turn 1 + Turn 2 context matches approved DB FAQ (`FAQ-HOUSING-CHECKIN`) → verbatim card sent, `0` cases, `resolved_faq_card_id` & `post_intake_recheck` trace persisted.
  - Turn 2 escalation (fixed pay dispute, model `complaint`, or still unclear) → opens **1** scoped case (`SUP-02` restricted payroll with `I7` RBAC & `0` `SUP-11`, or `SUP-11` with `NEW_CASE_NOTICE_TEXT`, strict max `1` question / no Turn 3).
  - Hard stops & concurrency: `OD-3` parks `post_case_triage`, Turn 1 PII/general complaints `0` intake, `fallback_intake` incl. `SUP-08`, model `sick` transcript redaction, staff takeover (`I4` suppresses `follow_up`), takeover/kill-switch during classifier & inside tx (`beforeTxCommit` downgrade), deadlock-free concurrency, `15m` silent timeout opening `1` `SUP-11` case with `0` nag replies, Telegram `STOP`, `shadow` zero change, double-text complaint vs benign merge, and frozen `reply`/`action` contract validation.
- [X] **T3C-02** `[RED]` Add GDPR & text hygiene tests (`src/core/cases/clean-synthetic-prefix.test.ts`, `src/core/intake/intake-machine.test.ts`) asserting zero `[SYNTHETIC]` prefix in any active English FAQ card body (`FAQ-PAYSLIP-LOCATION`, `FAQ-HOUSING-CHECKIN`) and all 5 `INTAKE-CLARIFY-*-V1` cards passing `desk/faq-gdpr-rules.cjs` with strictly 1 question (`CLARIFY_INTAKE_MAX_QUESTIONS = 1`).

### Implementation
- [X] **T3C-03** Add the 5 approved 1-question static clarifying cards (`INTAKE-CLARIFY-GENERAL-V1`, `PAY`, `TRANSPORT`, `HOUSING`, `SCHEDULE`) to `src/core/intake/intake-cards.ts` (all GDPR-validated, `<= 280` chars, zero `[SYNTHETIC]`, zero SLA promise), reversible `migrations/0013_clarifying_intake_precase.{up,down}.sql` (nullable `case_id`, `mode`, `resolved_faq_card_id`, `initial_text_redacted`, `topic='schedule'`), and pre-case store support in `src/core/intake/intake-machine.ts` & `intake-store.ts`.
- [X] **T3C-04** Implement ONE pure central decision gate (`src/core/routing/decision-gate.ts`) and ONE transactional commit path in `src/integration/stage1-pipeline.ts` + `src/core/cases/lifecycle.ts` (global lock order `controls → conversation → case → session`, inside-tx kill-switch/takeover downgrade, model `sick`/`PII` transcript redaction override, Meta transcript wiring in `src/vps-start.ts`, Telegram `STOP` & Desk `escalateConversationToCase` session stop, Admin mirror restricted transcript scrubbing), deleting duplicated Turn 2 blocks and preserving `I1`, `I2`, `I4`, `I5`, `I6`, `I7`, and default-OFF flags.
- [X] **T3C-05** Clean literal `[SYNTHETIC] ` prefix from staging v2 `FAQ-PAYSLIP-LOCATION` and `FAQ-HOUSING-CHECKIN` card bodies via standalone PR #74 (`migrations/0012_clean_synthetic_faq_prefix.{up,down}.sql`, preserving `synthetic = true` boolean column until Flextalent4U approves real copy).

### Verification Gate (Slice 3C)
- [ ] **T3C-06** Run `npm run check`, `npm test`, full CI 4/4 on exact PR #73A (`#74`) & PR #73B head SHAs, and verify rollback by toggling `INTAKE_CONVERSATION_ENABLED=false` and `CLASSIFIER_MODE=off` in PG integration test.

---

## Slice 3D — Staff Desk Suggested Card Queue (Redacted Cluster → Draft → Edit → Approve → Eval → Publish)

**Goal:** Turn repeated redacted unanswered worker questions (e.g., `"my name is Denis how can i get to work"` → redacted `"how can i get to work"`) into human-reviewed, eval-checked, lead-published FAQ cards in Staff Desk (`/faqs`), with zero auto-publish and strictly read-only `/admin` aggregate counts.

### RED Tests (Write & Verify FAIL First)
- [ ] **T3D-01** `[RED]` Add unit & PG integration tests in `src/core/cases/faq-suggestions.integration.test.ts` proving:
  - Name/intro stripping + `sanitizeTranscriptForStorage()` + `desk/faq-gdpr-rules.cjs` remove `"my name is Denis"`, phones, BSN/IBAN before writing `faq_card_suggestions` (and sick/safety/PII messages NEVER create suggestions).
  - Duplicate unanswered questions increment `occurrence_count` on existing open cluster instead of duplicating rows.
  - Full lifecycle `suggested → draft → approved_pending_eval → eval_passed → published` requires lead role (`canManageKillSwitch`), blocks publish if `eval_status !== 'passed'` or GDPR/conflict fails, and creates a versioned `faq_cards` row (`I5`) with zero auto-publish.
  - `/admin` gets `403` on all suggestion write routes and sees read-only `suggestions_overview` counts on `GET /api/admin/health`.

### Implementation
- [ ] **T3D-02** Implement suggestion redaction/clustering & store (`src/core/cases/faq-suggestions-store.ts`) wired on unmatched general questions (`card_id === null`, zero safety/sick/PII flags) in `src/integration/stage1-pipeline.ts`.
- [ ] **T3D-03** Add Staff Desk suggestion endpoints (`GET /api/faq-suggestions`, `POST .../draft`, `POST .../approve-eval`, `POST .../publish`, `POST .../reject`) in `src/desk/desk-server.ts` and read-only `suggestions_overview` in `src/desk/admin-health.ts`.
- [ ] **T3D-04** Add Staff Desk `/faqs` **Suggested Cards** tab (EN/NL: redacted examples, count, Create Draft / Edit / Reject / Approve & Check Eval / Publish, eval result badge) in `desk/desk.js` & `desk/desk.css`, and aggregate count card in read-only `desk/admin/admin.js`.

### Verification Gate (Slice 3D)
- [ ] **T3D-05** Run `npm run check`, `npm test`, CI 4/4, and real browser (`1440×900` desktop + `390×844` phone) end-to-end verification against live HTTP + PostgreSQL proving Draft → Edit → Approve/Eval → Publish creates a live versioned FAQ card with zero PII leakage.

---

## Slice 3E — Optional Hosted EU Provider Evaluation *(Gated on `DEC-05` + `ADR-002 #8`)*

- [ ] **T3E-01** Complete `ADR-002 #8` checklist (EU-only `europe-west4` Vertex AI / Gemini endpoint, Google Cloud DPA & zero-training/no-retention confirmation, Luke billing approval) — **BLOCKED until Luke signs off**.
- [ ] **T3E-02** Implement swappable `VertexGeminiProvider` behind `ModelProvider` using the exact same strict 8-field `responseSchema` and `8,000 ms` timeout, pass `MG-1`..`MG-8` on all `128` messy cases (`3` runs), run `CLASSIFIER_MODE=shadow` on staging first, and require Luke's explicit approval before any `CLASSIFIER_MODE=on` switch.
