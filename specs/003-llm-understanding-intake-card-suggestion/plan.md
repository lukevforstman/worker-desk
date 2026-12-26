# Implementation Plan: LLM Understanding, Clarifying Intake & Card Suggestion (`003-llm-understanding-intake-card-suggestion`)

- **Branch (Planning Docs Only):** `docs/003-llm-understanding-intake-card-suggestion`
- **Base:** `origin/main` `7d79838aa09e1606c9dcd259306faa419f22ef24`
- **Prerequisite:** Luke approval of `DEC-01`..`DEC-05` in `clarify.md`. No production code is written in this PR.

---

## 1. Architectural Guardrails (Preserved Unchanged)

1. **Single Policy & FAQ Sources (`constitution.md` §IV):** Fixed deterministic rules stay in `src/core/policy/policy-engine.ts`; FAQ eligibility stays in `src/core/faq/faq-resolver.ts`; GDPR guard stays in `desk/faq-gdpr-rules.cjs`. Zero duplicate rule engines.
2. **Frozen Contracts v1.0 (`constitution.md` §II):** Zero edits to `contracts/*.schema.json` or `contracts/states.md`.
3. **Immutable Migrations `0001`–`0010`:** New tables (`llm_understanding_traces`, `faq_card_suggestions`) and additive `case_intake_sessions` columns go exclusively into reversible `migrations/0011_llm_understanding_and_suggestions.{up,down}.sql` during Slice 3B/3C.
4. **Admin Strictly Read-Only:** `/admin` and `/api/admin/*` remain 100% `GET`-only (`405` on non-GET; `403` for staff). All card-suggestion editing, approval, and publishing happen strictly in Staff Desk (`/faqs`).
5. **Instant Rollback Flags (`FR-018`):**
   - `CLASSIFIER_MODE=off` — immediately disables all LLM calls (reverts to pure deterministic Stage 1 routing).
   - `INTAKE_CONVERSATION_ENABLED=false` — immediately disables all clarifying intake prompts (reverts to immediate human case + hold notice).
   - Neither flag requires code revert or DB rollback to engage.

---

## 2. Smallest Safe Implementation Slices (Ordered, One Draft PR per Slice)

| Slice | Scope | Owned Paths | Risk / Live Impact | Gate to Advance |
| --- | --- | --- | --- | --- |
| **Slice 3A** *(Smallest First Implement Slice)* | Upgrade strict JSON understanding schema (`8` fields, `9` types, closed `reason_code` & `risk_flags`) in `model-provider.ts` & `ollama-provider.ts`; expand `qwen-eval-rows.json` from `58` to **`128` messy cases** (`eval-plan.md`); run 3-run local PC Ollama `qwen3:8b` benchmark. | `src/core/ai/*` | **ZERO live staging impact** (`CLASSIFIER_MODE=off` unchanged; no DB migration; no UI edits). | CI 4/4 green + Local PC `qwen3:8b` passes `MG-1`..`MG-8` (`0` dangerous/complaint false FAQ, `<=2%` wrong card, `>=98%` consistency). |
| **Slice 3B** | Additive migration `0011` (`llm_understanding_traces` table); persist `shadow` & `on` understanding traces in `stage1-pipeline.ts` (zero worker text/PII); expose structured `understanding` trace + `why card chosen` in `GET /api/conversations/:id`, Staff Desk `/conversations/:id`, and read-only `/admin` Chat Mirror. | `migrations/0011*`, `src/core/persistence/`, `src/integration/stage1-pipeline.ts`, `src/desk/`, `desk/` | **ZERO live behavior change** while `CLASSIFIER_MODE=off` (and read-only in `shadow`). | Real PG integration tests + real browser/phone screenshot + CI 4/4 green. |
| **Slice 3C** | Clarifying Intake + Post-Intake FAQ Re-Check (`clarify_for_faq` mode): wire 5 approved static clarifying cards (`INTAKE-CLARIFY-*-V1`), max `2` questions, stop rules (`I4` takeover / `help` / `stop` / `15m` silent timeout / kill switch / safety preemption), post-reply closed-list FAQ re-check, and clean approved hold notice + remove remaining `[SYNTHETIC]` prefix from `FAQ-PAYSLIP-LOCATION`/`FAQ-HOUSING-CHECKIN` via additive migration/update. | `src/core/intake/`, `src/integration/stage1-pipeline.ts`, `src/desk/`, `desk/` | **Ships OFF** behind `INTAKE_CONVERSATION_ENABLED=false`. | Real PG tests proving Turn 1 clarify → Turn 2 FAQ match AND Turn 2 no-card human handoff + `I4` takeover suppression + CI 4/4. |
| **Slice 3D** | Staff Desk Suggested Card Queue (`faq_card_suggestions` table, PII/name-stripped clustering of unanswered general questions, Staff Desk `/faqs` **Suggested Cards** tab: `Create Draft` / `Edit` / `Reject` / `Approve + Eval Check` / `Publish` to versioned `faq_cards`; read-only aggregate counts on `/admin`). | `migrations/0011*` (or `0012`), `src/core/cases/`, `src/desk/`, `desk/` | **Staff-only workflow**; zero auto-publish (`I5`). | Real PG tests proving PII stripping (`"my name is Denis..."` → no name stored), lead-only publish, `/admin` `403`/`405`, real browser/phone proof, CI 4/4. |
| **Slice 3E** *(Optional — Gated on `DEC-05` + `ADR-002 #8`)* | If 24/7 live staging classification is needed beyond local PC shadow: add swappable EU-only `VertexGeminiProvider` (`europe-west4`) behind `ModelProvider`, pass the exact same `128`-case eval gate (`MG-1`..`MG-8`), run `CLASSIFIER_MODE=shadow` on staging first, and only flip `CLASSIFIER_MODE=on` after Luke's written sign-off. | `src/core/ai/`, `src/desk/admin-health.ts` | Gated on EU DPA, zero-training terms, billing approval, and shadow review. | `ADR-002 #8` privacy sign-off + 128-case eval PASS + live shadow review + Luke approval. |

---

## 3. UI Integration Design (Reusing Existing Spec 002 Surfaces)

- **Conversations (`/conversations/:id`, Staff Desk):**
  - Under each inbound event / bot decision in the timeline and trace drawer, render a compact structured trace card:
    - Mode badge (`Rules` / `Shadow` / `Model`)
    - Understanding pills (`type`, `topic`, `language`, `card_id` or `No card`)
    - **Why chosen / blocked:** localized label mapped from closed `reason_code` + any `risk_flags` badges + `latency_ms`
    - **Intake Q&A:** sanitized clarifying questions & answers when present (respecting `I7` restricted queue isolation)
- **FAQ Studio (`/faqs`, Staff Desk):**
  - Add a **Suggested Cards** tab alongside live FAQ cards:
    - Redacted example list (max 5 anonymized phrasings, zero names/PII) + occurrence count badge + topic pill
    - Actions: **Create Draft**, **Edit**, **Reject**, **Approve & Check Eval** (lead), **Publish** (lead, enabled only when GDPR + conflict + eval checks pass)
    - Displays latest eval gate status (`MG-1`..`MG-8` summary badge)
- **Admin (`/admin`, Strictly Read-Only):**
  - Health card: aggregate `classifier` counters + `suggestions_overview` counts (`suggested / draft / eval_passed / published / rejected`) — zero worker text.
  - Chat Mirror: displays read-only `understanding` trace badges (`GET`-only; restricted previews scrubbed per `I7`/`I8`; zero edit/approve buttons).

---

## 4. Verification & Proof Strategy
- **RED-first tests** before every production slice (`AGENTS.md`).
- **Real disposable PostgreSQL 18.7** for all persistence, `I4` takeover, `I5` conflict, `I7` RBAC, and migration up/down tests (zero DB mocks).
- **Real browser (`1440×900` desktop + `390×844` phone)** Playwright/CDP verification against a **live HTTP + PostgreSQL server** (closing reality-audit gap `A11`) for Conversations trace and Suggested Cards UI in Slices 3B–3D.
- **Zero live LLM calls in GitHub Actions CI** (`fixed-test` provider only); local PC Ollama `qwen3:8b` runs `qwen-eval.ts --runs 3` as the offline quality gate.
