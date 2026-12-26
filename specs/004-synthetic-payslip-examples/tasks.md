---
description: "RED-first, dependency-ordered implementation tasks for Spec 004 (Synthetic Payslip Examples & Eval Harness)"
---

# Tasks: Synthetic Flexhub Payslip Examples, Eval Harness & Explainer (`004-synthetic-payslip-examples`)

- **Input:** `assess.md`, `spec.md`, `clarify.md`, `contracts/synthetic-payslip-dataset.md`, `plan.md`, `docs/knowledge/flexhub-payslip.md`
- **Status:** **PLANNING ONLY — DO NOT EXECUTE UNTIL LUKE APPROVES `S04-DEC-01`..`S04-DEC-05` AND AUTHORIZES SLICE 4A.**
- **Hard Guardrails:** Zero raw PDFs/images committed to Git; zero live worker upload feature; zero DB card inserts; zero changes to `contracts/**`, `migrations/**`, `desk/admin/*`, `.env*`, or `package-lock.json`.

---

## Slice 4A — Synthetic Generator + 12 Templates + Expected JSON + Eval Harness *(Smallest First Implement Slice)*

**Goal:** Build the deterministic synthetic Flexhub payslip generator for all `12` canonical templates (`T01`–`T12`), paired expected JSON sidecars, mandatory `SYNTHETIC EXAMPLE — NOT A REAL PAYSLIP` watermark verification, PII pre-gate (`OG-4`), and automated `OG-1`..`OG-6` eval harness with **zero live upload UI or endpoints**.

### RED Tests (Write & Verify FAIL First)
- [ ] **T4A-01** `[RED]` Write schema & hygiene unit tests in `src/core/payslip/synthetic-payslip.test.ts` verifying:
  - All `12` templates (`T01`–`T12`) exist, set `synthetic: true`, include mandatory watermark `SYNTHETIC EXAMPLE — NOT A REAL PAYSLIP`, follow the exact 10-stage Flexhub section order, balance synthetic math deterministically from fixed seed, and contain **zero** prohibited PII keys/patterns (checked via `desk/faq-gdpr-rules.cjs`).
  - `T05` (`reserve_payout`) exercises nullable/blank `week_label`; `T06` exercises multi-document duplicate-week correction cluster; `T07` exercises missing `zorgkosten`/`huisvesting`/ET; `T08` exercises sick deferred housing (`Nog te verrekenen inhouding huisvesting`).
- [ ] **T4A-02** `[RED]` Write RED eval-harness unit tests in `src/core/payslip/payslip-eval-harness.test.ts` enforcing all 6 release gates (`OG-1` label recall `>= 98%` & `100%` critical labels, `OG-2` `100%` 10-stage section order, `OG-3` anomaly precision/recall `>= 95%`, `OG-4` `100%` PII blocking on adversarial synthetic BSN/IBAN/DOB/address/candidate-ID/name fixtures, `OG-5` `0` forbidden claims / `0` medical Qs on `T04`/`T08`, `OG-6` `100%` human escalation to `payroll`/`restricted_welfare`).

### Implementation
- [ ] **T4A-03** Implement deterministic synthetic template definitions (`T01`–`T12`) and expected JSON sidecar generator (`src/core/payslip/synthetic-templates.ts`) covering all 43 verified Flexhub labels from `docs/knowledge/flexhub-payslip.md` using fictional `2099-W*` periods and seeded synthetic round figures.
- [ ] **T4A-04** Implement watermarked HTML layout renderer + optional local temp PDF/PNG render script (`src/core/payslip/synthetic-renderer.ts` — writes only to gitignored temp/scratch dir, never commits binary PDFs/PNGs to Git) preserving 10-stage section order and prominent diagonal + banner `SYNTHETIC EXAMPLE — NOT A REAL PAYSLIP` watermark.
- [ ] **T4A-05** Implement pre-gate PII blocker (`src/core/payslip/payslip-pii-guard.ts`, delegating to `desk/faq-gdpr-rules.cjs` + payslip header field checks) and `OG-1`..`OG-6` automated eval harness (`src/core/payslip/payslip-eval-harness.ts`).

### Verification Gate (Slice 4A)
- [ ] **T4A-06** Run `npm run check`, `npm test`, tracked-file binary/PII/host/IP regex scans (`0` hits, `0` committed PDFs/PNGs), and full CI 4/4 on exact PR head; verify `OG-1`..`OG-6` all `PASS` and write redacted metrics-only report to `ops/evals/`.

---

## Slice 4B — `flexhub-payslip-explainer` Tool & Redacted Card Suggestion Hook *(Gated on Slice 4A PASS + Spec 003 Slice 3D)*

- [ ] **T4B-01** `[RED]` Add unit tests in `src/core/payslip/payslip-explainer.test.ts` verifying: rejects any input failing `payslip-pii-guard.ts`; detects all 10 anomaly patterns deterministically; returns `0` medical questions on `T04`/`T08`; never emits forbidden claims (`pay_confirmed_correct`, `deduction_waived`, payout amount/date); always flags human `payroll` (`SUP-02`) / `restricted_welfare` (`SUP-08`) confirmation; emits redacted `faq_card_suggestions` draft candidates on repeated unmapped anomalies (never auto-publishing).
- [ ] **T4B-02** Implement `src/core/payslip/payslip-explainer.ts` (consuming strictly redacted/synthetic structure JSON, zero raw uploads) and optional internal agent skill documentation.
- [ ] **T4B-03** Wire repeated anomaly suggestion handoff cleanly to Spec 003's Staff Desk `faq_card_suggestions` pipeline (`suggested → draft → staff edit → lead approve → eval → publish`) while keeping `/admin` strictly read-only with zero raw images.
- [ ] **T4B-04** Verify `npm run check`, `npm test`, CI 4/4, and zero attachment-gate regressions (`ATTACHMENT_NOTICE_TEXT` still active for live worker uploads).
