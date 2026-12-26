# Spec Kit — Assess: Worker Intake Conversation (`001-worker-intake-conversation`)

- **Date:** 2026-12-26 (Europe/Amsterdam)
- **Baseline:** `lukevforstman/worker-desk` `main` `d59e13cce7bd69579a802218ada49efbe4e295f4` (WO-1a..WO-7 merged; `CLASSIFIER_MODE=off`; staging deployed separately)
- **Spec Kit CLI status (`VERIFIED`):** `specify` CLI is **not installed** and `.specify/` does not exist in `worker-desk`. `uv` / `uvx` exist on the host, but `specify init` was intentionally **not forced** because it scaffolds `.specify/` and unrelated third-party agent templates into this public repository without a clean pinned Antigravity integration. Spec Kit artifacts are committed cleanly under `specs/001-worker-intake-conversation/`.
- **Implementation status:** Luke approved `ID-1`..`ID-8` recommended defaults (2026-12-26). Implementing `T-0`..`T-4` behind `INTAKE_CONVERSATION_ENABLED=false` (default OFF) with `CLASSIFIER_MODE=off`.

## 1. Current Baseline Assessment (`VERIFIED` at `d59e13c`)

| Capability | Status on `d59e13c` | Exact Repo Proof | Gap for Worker Intake Conversation |
| --- | --- | --- | --- |
| Deterministic safety / handoff / attachment / PII / sick / complaint / non-EN gate | **Built & live** | `src/core/policy/policy-engine.ts`, `src/core/routing/route.ts` | None — must stay #1 priority and preempt any active intake session. |
| Approved FAQ matching & 35 staging v2 cards | **Built & live** | `src/core/faq/faq-resolver.ts`, `migrations/0005/0007/0008/0009` | Exact FAQ still bypasses intake completely (0 cases, 0 intake questions). |
| Universal empathetic / honest case notices (`acknowledgment` + `safety`) | **Built & live** | `selectCaseWorkerNotice()` in `src/core/policy/policy-engine.ts` | Currently static 1-shot notice with no structured follow-up questions to collect missing case context. |
| Case convergence (subsequent worker messages join open case) | **Built & live** | `persistStage1CaseIntake()` in `src/core/cases/lifecycle.ts` | Converges events onto open case, but has no intake session state machine or structured intake summary card on Staff Desk. |
| Outbound reply kinds (`faq`, `acknowledgment`, `human`, `safety`, `follow_up`) | **Contract ready; `follow_up` unused** | `contracts/reply.schema.json`, `contracts/action.schema.json`, `src/integration/outbound-dispatch.ts` | `follow_up` is already in frozen JSON schemas & kill-switch hold list; wired in `T-3` with `I4` takeover suppression. |
| 30s periodic dispatch timer + safety priority + bounded backoff | **Built & live** | `src/integration/dispatch-timer.ts`, `src/integration/outbound-dispatch.ts` | Reused unchanged for intake replies and 15m silent timeout sweep. |
| GDPR transcript redaction & shared FAQ GDPR rules | **Built & live** | `sanitizeTranscriptForStorage()`, `desk/faq-gdpr-rules.cjs` | Reused on every intake question card AND every worker intake answer before DB write. |
| Staff Desk case details panel | **Built & live** | `desk/desk.js`, `src/desk/desk-store.ts` | Extended with read-only `"Intake summary"` card (EN/NL) inside existing Details pane. |
| Qwen classifier (`CLASSIFIER_MODE=off`) | **Built, OFF by default** | `src/core/ai/classifier-runtime.ts`, `model-provider.ts` | Stays **OFF**; intake wording is 100% approved static cards — AI never invents empathy, questions, policy, or promises. |

## 2. Hard Constraints & Boundaries

1. **Frozen v1.0 JSON Schemas (`contracts/*.schema.json`):** Zero changes. Only `contracts/states.md` carries the Luke-approved `ID-6` clarification (`T-0`).
2. **Applied migrations (`0001`–`0009`):** Immutable. New intake tables live in additive reversible migration `0010_case_intake_sessions.{up,down}.sql`.
3. **Zero AI policy/answer/promise invention:** Every acknowledgement, intake question, and handoff message comes verbatim from an approved static card checked by `desk/faq-gdpr-rules.cjs`.
4. **Safety & GDPR supremacy:** Accidents (`SUP-12`) get `"Call 112..."` immediately with **zero** intake questions/delay; sickness (`SUP-08`) stores **zero** medical diagnosis and asks **zero** questions (`ID-2`); BSN/IBAN/DOB/passport/payslip photos are never requested and are redacted if sent.
5. **Classifier stays OFF & Intake defaults OFF:** `CLASSIFIER_MODE=off` and `INTAKE_CONVERSATION_ENABLED=false` (`ID-8`).
