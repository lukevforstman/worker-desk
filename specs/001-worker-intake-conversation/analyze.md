# Spec Kit — Analyze: Cross-Artifact Consistency & Conflict Audit (`001-worker-intake-conversation`)

Audited `assess.md`, `spec.md`, `clarify.md`, `plan.md`, and `tasks.md` against `lukevforstman/worker-desk` `main` `d59e13cce7bd69579a802218ada49efbe4e295f4` (`contracts/`, `docs/adr/`, `docs/requirements.md`, `AGENTS.md`, `STATE.md`).

## 1. Consistency & Contract Audit Table

| # | Check | Status | Resolution |
| --- | --- | --- | --- |
| 1 | **Frozen JSON Schemas (`contracts/*.schema.json`)** | **PASS (0 changes)** | `reply.schema.json` already supports `acknowledgment` & `follow_up`; `action.schema.json` already supports `source: "rules"`; `case.schema.json` untouched. |
| 2 | **`contracts/states.md` §6 (`ID-6`)** | **RESOLVED BY LUKE (`T-0`)** | Luke approved `ID-6` (2026-12-26): Turn 1 = `acknowledgment`, Turn 2+ = `follow_up` (`source: "rules"`), clarified in `contracts/states.md` with zero JSON schema edits. |
| 3 | **`contracts/states.md` §2/§4 takeover suppression (`I4`)** | **RESOLVED IN `T-0` & `T-3`** | `claimCaseWithTakeover` (`src/core/cases/takeover.ts`) and `outbound-dispatch.ts` suppress `kind IN ('faq', 'follow_up')` and mark active intake sessions `stopped_by_takeover` atomically under `FOR UPDATE`. |
| 4 | **`lifecycle.ts` `assertIntakeReferences` (`kind: "follow_up"`)** | **RESOLVED IN `T-3`** | `persistStage1CaseIntake` accepts `kind: "follow_up"` with `idempotency_key: <dedupe_key>:follow_up` on converged open cases while keeping zero duplicate `acknowledgment` on normal convergence. |
| 5 | **Safety (`SUP-12`) & Sick (`SUP-08`) zero-harm invariants** | **PASS** | Accident (`SUP-12`) = `0` intake questions, `0` delay, `"Call 112"` priority #1. Sick (`SUP-08`, `ID-2`) = `0` intake questions, zero diagnosis, transcript redacted. Mid-intake emergency/sick/PII always preempts intake via `evaluatePreRoutingPolicy`. |
| 6 | **GDPR minimisation & `FAQ-BSN` isolation** | **PASS** | Every intake question card passes `desk/faq-gdpr-rules.cjs` (`0` BSN/IBAN/DOB/address/diagnosis/document wording). Every worker intake answer runs through `sanitizeTranscriptForStorage()` BEFORE DB insert. |
| 7 | **Non-English (`D3`, `ID-5`) & Attachment** | **PASS** | Non-English = `0` intake questions + exact `ENGLISH_ONLY_NOTICE_TEXT`. Attachment = `0` intake questions + `ATTACHMENT_NOTICE_TEXT`. |
| 8 | **Classifier OFF (`WO-6`) & Feature Flag OFF (`ID-8`)** | **PASS** | `CLASSIFIER_MODE=off` untouched; `INTAKE_CONVERSATION_ENABLED=false` default. |
| 9 | **Applied migrations `0001`–`0009` protected** | **PASS** | Zero edits to `0001`–`0009`. Additive reversible migration `0010` only. |
| 10 | **Double-texting / replay / infinite loop** | **PASS** | `I1` dedupe blocks replays; double-text merge avoids re-asking active step; `UNIQUE (case_id)` prevents infinite loops. |

## 2. Readiness Gate Verdict

- **Spec & Decisions Gate:** **PASS — APPROVED & LOCKED (`ID-1`..`ID-8`, Luke 2026-12-26).**
- **Build Gate:** Implementing `T-0`..`T-4` on `feature/001-worker-intake-conversation` (Draft PR only; no merge, no deploy).
