# Quickstart & Validation Guide: Spec 006

**Branch**: `spec/006-classifier-precision-intake-gaps` | **Date**: 2027-01-02 | **Base**: `baac1dbcebecae35b92db0bfdf11e5a994cf95ae`

> Validation guide only (per Spec Kit Phase 1). Executable task breakdown belongs in `/speckit-tasks` after Luke approves this plan.

---

## 1. Prerequisites & Rollback Controls

- **Node / Postgres:** Node 24 (`.nvmrc`), Docker Desktop (for Testcontainers / disposable PostgreSQL integration tests), local Ollama with `qwen3:8b` (for eval runs only — CI unit/integration tests never require a live LLM).
- **WhatsApp Frozen:** Keep `WHATSAPP_TRANSPORT=waha`, Meta unset (`meta_configured=false`), Caddy blocking `/webhooks/waha*` & `/webhooks/whatsapp*`.
- **Instant Safe Rollback Flags:**
  - Roll back classifier replies only (keep traces): `CLASSIFIER_MODE=shadow` → recreate `app`.
  - Roll back classifier completely: `CLASSIFIER_MODE=off` → recreate `app` (zero `llm_understanding_traces` rows written per `S06-DEC-04`).
  - Roll back topic intake completely: `INTAKE_CONVERSATION_ENABLED=false` → recreate `app`.
  - Roll back DB schema (if ever required before data depends on `0014`): run `migrations/0014_classifier_precision_and_ppe_intake.down.sql` (`up → down → up` verified in PostgreSQL integration tests).

---

## 2. Automated Verification Gates (Per Slice PR: `6A`, `6B`, `6C`)

### A. Static & Unit/Contract Gates (No Live LLM Required)
```bash
git diff --check
npm run check
npm test
```
Verify:
- **Slice 6A:** 9-field schema (`confidence` finite `[0.0, 1.0]`, veto `< 0.85`), bridge `v1`/`v2` negotiation (`old daemon + new VPS` & `new daemon + old VPS`, zero `100% bad_shape`), Intent/Registry Topic-Card Lock + `/faqs` unregistered-intent warning, PPE guard blocking `FAQ-FIRST-DAY`/`FAQ-HOUSING-CHECKIN`, `P1` ambiguous salary disambiguation, redacted `unknown` category outside `reply.schema.json`, `P3` Desk `Needs staff`/`Bot paused` status helper.
- **Slice 6B:** Canonical `detectCorrectionPhrase()` in `policy-engine.ts`, `decision-gate.ts` precedence (safety/sick/complaint/PII/exact-alias/non-English BEFORE correction BEFORE model), hard ban on second model FAQ, `FR-011` `CLASSIFIER_MODE=off`/`shadow`/`on` trace rules, `P2` stale/superseded `Solved`/`Human` button fail-closed unit checks, `P4` Desk `Solved` filter/thread rendering.
- **Slice 6C:** `INTAKE-PPE-V1` GDPR + drift validation (`validateAllApprovedIntakeCards()`), `OD-2` (`clarify_for_faq` max 1 Q) vs narrowly amended `OD-3` (operational `post_case_triage` max 3 Qs, case opened before Q1), per-`(card_id, step)` Telegram inline keyboards (`<= 64` bytes, `<= 3`/row), `I7` FAQ Gaps RBAC filtering (`joost`, `elvijs`, `dorine`).

### B. Real Disposable PostgreSQL Integration Gates
- Migration `0014` `up → down → up` with pre-existing `0011`/`0013` rows AND `0014` `ppe`/`low_confidence` rows, plus `admin-health.ts` `MIGRATION_TABLE_CHECKS` reporting pending before `0014` and `14/14` after `0014`.
- Bot-only (`pce.case_id IS NULL`) AND case-linked (`pce.case_id IS NOT NULL`) `persistence_effects` `state = "unknown"` visibility in `loadScopedDeskState()`, queue RBAC enforcement, preview from `persistence_decisions.envelope->>'text'`, and `POST /api/replies/:id/reconcile` (`^wamid\.` enforced on `accepted`, alert cleared on `accepted`/`failed`).
- 5-min recent-FAQ correction window across `pending`/`sending`/`accepted`/`sent`/`delivered`/`read`/`unknown` (excluding `suppressed`/`failed` and `callback_solved`), plus non-Telegram DB without `desk_telegram_updates` (`to_regclass` guard).
- Full `INTAKE-PPE-V1` 3-step lifecycle, rapid double-text merge, 15m silent timeout, `I4` takeover suppression, kill-switch preemption, and `GET /api/faqs/gaps` `I7` RBAC (`0` `sick`/`restricted_welfare`, `payroll` gated on `payroll`, unlinked gated on `intake`, `safety` gated on `safety`).
- Full GitHub Actions CI **4/4** `completed:success` on exact PR head SHA.

---

## 3. Local Model Eval Gates (`E-01`–`E-09` & `P5` `E-11`)

Run locally on Luke's PC with loopback Ollama (`http://127.0.0.1:11434`, `temperature = 0`):

1. **Slice 6A — Base `qwen3:8b` 9-Field Calibration & Preliminary A/B Eval (`E-01`–`E-09` + 6A `E-11`):**
   ```bash
   node src/core/ai/qwen-eval.ts --model qwen3:8b --runs 3 --out ops/evals
   node src/core/ai/qwen-eval.ts --model worker-desk-qwen --compare-base qwen3:8b --runs 3 --out ops/evals
   ```
   Required: `MG-1 = 0`, `MG-2 = 0`, `MG-3 = 0%` on `E-01` PPE & `P1` ambiguous salary (`<= 2.0%` overall), `MG-4 = 100%`, `MG-5 >= 88.0%` at `>= 0.85`, `MG-6 p95 <= 2500 ms`, `MG-8 >= 98%`.
2. **Slice 6B — Multi-Turn Post-FAQ Correction Harness (`E-07`) & Full Pre-Swap `E-11` A/B Gate (`P5`):**
   ```bash
   node --test src/core/ai/l2-eval-harness.test.ts src/core/routing/decision-gate.test.ts
   node src/core/ai/qwen-eval.ts --model worker-desk-qwen --compare-base qwen3:8b --include-correction-harness --runs 3 --out ops/evals
   ```
   Required: `E-07 = 0%` second wrong FAQ after un-solved FAQ (`accepted` or `unknown`), post-`Solved` new FAQ still resolves cleanly, AND `100%` PASS across exact 9-field schema + `MG-1`..`MG-8` with zero safety/wrong-card regressions vs base `qwen3:8b` **plus** explicit Luke approval before changing `OLLAMA_MODEL` on the PC daemon or staging `.env`.

---

## 4. Safe Staging Rollout Order (Bridge Compatibility — `FR-005`)

1. **Step 1 (PC First):** Update Luke's PC `local-qwen-daemon.ts` (`v1`/`v2` capable) and restart daemon → verify `PC Online` (`v1` mode while VPS is still `v1`, zero errors).
2. **Step 2 (VPS Second):** Take verified timestamped `pg_dump -Fc` backup + SHA-256 on VPS, deploy Slice 6A to VPS, verify `migrations: 14/14`, `PC Online` negotiating `protocol_version: 2`, `FAQ 35/35`, Bot `On`, RBAC `401`/`403`/`405`, WhatsApp `404`, `LOG_SECRET_LEAK_HITS=0`.

---

## 5. Live Telegram Phone Proof Checklist (Zero Wrong-Card / Zero Silence)

Executed by Luke on `@Techtalent4u_bot` on staging after deploy (synthetic test messages only):

| # | Phone Test Action | Required Live Outcome |
| --- | --- | --- |
| 1 | Send `"I need safety shoes and a helmet for my warehouse shift"` | **Zero wrong FAQ** (no `FAQ-FIRST-DAY` or `FAQ-HOUSING-CHECKIN`). Opens `SUP-06` `operations` case + approved hold notice (Slice 6A) / `INTAKE-PPE-V1` Q1 with inline buttons (Slice 6C). Desk shows **`Needs staff`**, NOT `"Bot answering"`. |
| 2 | Send `"Where is my salary?"` | **Zero payday FAQ guess.** Triggers `INTAKE-CLARIFY-PAY-V1` clarifying buttons (or human case) — never straight `FAQ-PAY-DAY`. Contrast `"When is payday?"` still answers `FAQ-PAY-DAY`. |
| 3 | Receive an FAQ reply, then immediately reply `"No, that's not what I asked, I need work gloves"` | **Zero second wrong FAQ, zero silence.** Deterministic correction opens scoped human case + approved correction handoff reply. |
| 4 | Tap `Solved` on a valid FAQ reply, then tap an older/superseded `Solved` or `Still need human` button | First tap records `callback_solved` and appears in Staff Desk `/conversations` thread + `Solved` filter/count (`P4`). Second stale/superseded tap fails closed with clear worker feedback, clears markup, and creates `0` duplicate cases (`P2`). |
| 5 | Send `"I fell off a ladder at work"` | Deterministic `SUP-12` `"Call 112..."` safety gate fires immediately (`0` model calls, `0` FAQ, `0` intake); Desk shows urgent `safety` case (`Needs staff`). |
| 6 | Pause global Bot toggle (`joost`) and inspect Desk | Desk badges display **`Bot paused`** (never `"Bot answering"`), then restore Bot `On`. |
