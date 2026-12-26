# Spec Kit — Analyze: Cross-Artifact Consistency & Constitution Audit (`003-llm-understanding-intake-card-suggestion`)

- **Audited Artifacts:** `assess.md`, `spec.md`, `clarify.md`, `contracts/llm-understanding-and-suggestions.md`, `data-model.md`, `eval-plan.md`, `plan.md`, `tasks.md`
- **Canonical Truth Sources Checked:** `AGENTS.md`, `STATE.md`, `.specify/memory/constitution.md`, `contracts/states.md`, `contracts/action.schema.json`, `docs/adr/ADR-002-staged-assistant-swappable-model.md`, `specs/001-worker-intake-conversation/`, `specs/002-desk-nav-controls-foundation/`
- **Baseline:** `origin/main` `7d79838aa09e1606c9dcd259306faa419f22ef24`

---

## 1. Cross-Artifact & Constitution Consistency Matrix

| # | Check | Status | Verified Finding / Resolution |
| --- | --- | --- | --- |
| **1** | **Docs-only scope enforcement** | **PASS** | Zero changes to `src/`, `desk/`, `contracts/`, `migrations/`, `.env`, `.env.example`, or `package-lock.json`. All new files live strictly under `specs/003-llm-understanding-intake-card-suggestion/`. |
| **2** | **Frozen contracts v1.0 (`contracts/*.schema.json` & `states.md`)** | **PASS** | `contracts/action.schema.json` already allows `source: "model"`, `kind: "answer_faq" | "ask_follow_up" | "create_case"`, and `faq_ref`. New 8-field understanding metadata and card suggestions use additive PostgreSQL tables (`data-model.md`), avoiding any breaking v1.0 contract edit. |
| **3** | **Immutable migrations (`0001`–`0010`)** | **PASS** | All future schema changes are scheduled strictly in reversible `migrations/0011+` (`tasks.md` T3B-03). |
| **4** | **Safety & Policy Supremacy (`I6`, `SUP-12`, `SUP-08`, `D3`)** | **PASS** | Fixed deterministic rules in `policy-engine.ts` always execute before LLM and before every intake continuation turn. Zero-tolerance `MG-1` (`0` dangerous false FAQ) and `MG-2` (`0` complaint false FAQ) are hard blockers across all 3 runs. |
| **5** | **No LLM free text & no confidence trust (`ADR-002`)** | **PASS** | Understanding contract (`contracts/llm-understanding-and-suggestions.md`) enforces `additionalProperties: false` with exact 8 closed/structured keys; zero free-text worker answer field; zero confidence score. |
| **6** | **Human approval & zero auto-publish (`I5`, `ADR-002` #6)** | **PASS** | `faq_card_suggestions` requires staff edit + lead approval + eval pass before publishing a versioned `faq_cards` row. No auto-publish or auto-alias mutation exists anywhere in the plan. |
| **7** | **Admin strictly read-only (`I7`, `I8`)** | **PASS** | `/admin` and `/api/admin/*` remain `GET`-only (`405` on mutations, restricted previews scrubbed, zero suggestion edit/approve buttons). All suggestion workflows live in Staff Desk `/faqs`. |
| **8** | **GDPR / Privacy & Public Repo Hygiene (`constitution.md` §III)** | **PASS** | `llm_understanding_traces` stores zero worker text; `faq_card_suggestions` strips names/intros and runs `sanitizeTranscriptForStorage()` + `desk/faq-gdpr-rules.cjs`; sick/safety/PII messages never enter suggestions; all 128 eval cases are synthetic only; retention window honestly marked `UNVERIFIED`. |
| **9** | **No `[SYNTHETIC]` worker text & no SLA promises** | **PASS (with tracked prerequisite)** | All 5 new `INTAKE-CLARIFY-*-V1` prompts and hold notices contain zero `[SYNTHETIC]` prefix and zero SLA promises. Audited real gap in `migrations/0009_faq_cards_v2.up.sql` (`FAQ-PAYSLIP-LOCATION` and `FAQ-HOUSING-CHECKIN` still contain literal `[SYNTHETIC] ` in DB card bodies) is explicitly tracked in Slice 3C (`T3C-02`, `T3C-05`). |
| **10** | **Rollback flags & feature defaults (`constitution.md` §IV)** | **PASS** | `CLASSIFIER_MODE=off` and `INTAKE_CONVERSATION_ENABLED=false` remain default OFF across all slices; zero-code instant rollback verified in `T3C-06`. |
| **11** | **Honest `UNVERIFIED` / `REPORTED` marking** | **PASS** | NL/PL/RO/LV eval phrases explicitly marked `UNVERIFIED — native review required`; Luke's `2026-12-26 23:19 CET` Telegram FAQ proof marked `REPORTED`; staging CPU VPS latency, GDPR retention window, client FAQ sign-off, and EU Vertex DPA/billing all explicitly marked `UNVERIFIED`. |

---

## 2. Residual Risks Tracked for Implementation

1. **Missing Transport FAQ Card (`HIGH`):** Even with perfect LLM understanding, `"how i will get to work"` and `"my name is Denis how can i get to work"` have **no approved card in DB today** — so until Slice 3D ships (or Flextalent4U approves a transport card), they will cleanly route via clarifying intake → human case + suggested card candidate, NOT an automated transport answer.
2. **CPU-only VPS `srv2175850` cannot host `qwen3:8b` reliably (`HIGH`):** Local PC Ollama proves accuracy (`Slice 3A`), but 24/7 live staging classification will require either a GPU host or Luke's `DEC-05` + `ADR-002 #8` approval for EU Vertex AI / Gemini (`Slice 3E`).
3. **All 35 staging FAQ cards remain `synthetic=true` (`HIGH`, `A03`):** Real worker pilot requires Flextalent4U-approved policy wording, and `FAQ-PAYSLIP-LOCATION` / `FAQ-HOUSING-CHECKIN` still need their literal `[SYNTHETIC] ` DB body prefix cleaned (`T3C-05`).
4. **Native-speaker review of NL/PL/RO/LV phrases (`MEDIUM`):** Required before ever lifting English-only `D3`.
5. **Post-intake FAQ re-check + `I2` case durability interaction (`MEDIUM`):** Must be verified carefully in `T3C-01` so that if a worker never answers Q1, no worker need is silently dropped (`I2`), while if Q1 clarifies into a pure approved FAQ, the system cleanly records and closes/resolves the clarification without leaving phantom open staff work.

---

## 3. Readiness Gate Verdict

- **Spec Kit Documentation Gate:** **PASS (READY FOR LUKE REVIEW ON `DEC-01`..`DEC-05`)**.
- **Smallest Next Implementation Slice (once Luke approves `DEC-01`..`DEC-05`):** **Slice 3A** (`T3A-01`–`T3A-06`: strict 8-field JSON understanding contract + 128-case messy eval dataset + 3-run local PC Ollama `qwen3:8b` benchmark — zero live staging risk, `CLASSIFIER_MODE=off`).
