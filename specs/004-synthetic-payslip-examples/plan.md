# Implementation Plan: Synthetic Payslip Examples, Eval Harness & Explainer (`004-synthetic-payslip-examples`)

- **Branch (Planning Only):** `docs/004-flexhub-payslip-knowledge` (Draft PR #71)
- **Prerequisite:** Luke approval of `S04-DEC-01`..`S04-DEC-05` in `clarify.md`. Zero production code, zero binary PDFs/images, and zero live upload endpoints in this PR.

---

## 1. Architectural Guardrails

1. **Zero Real Worker Documents in Git/Notion/Training:** Every test fixture is generated deterministically from pure code templates using verified Flexhub structural labels only (`docs/knowledge/flexhub-payslip.md`), with mandatory `SYNTHETIC EXAMPLE — NOT A REAL PAYSLIP` watermark.
2. **Single GDPR Module (`constitution.md` §IV):** Payslip PII blocking reuses `desk/faq-gdpr-rules.cjs` (`containsSensitiveIdentifier`, BSN/IBAN/DOB/address/diagnosis) plus header-field guards — zero duplicate regex rulebases.
3. **No Live Worker Upload Feature:** Existing attachment hard-block (`ATTACHMENT_NOTICE_TEXT`, `SUP-11`, `I8`) remains 100% unchanged throughout Slices 4A and 4B.
4. **Admin Strictly Read-Only & Image-Free:** `/admin` NEVER receives, stores, or renders raw payslip PDFs/images — only aggregate metrics and redacted trace metadata (`GET`-only).
5. **Human-in-the-Loop Card Pipeline:** Repeated anomaly patterns emit redacted draft suggestions into the Spec 003 Staff Desk queue (`suggested → draft → staff edit → lead approve → eval → versioned publish`); zero auto-publish (`I5`).

---

## 2. Smallest Safe Implementation Slices (Ordered, One Draft PR per Slice)

| Slice | Scope | Owned Paths | Live Staging Impact | Release Gate |
| --- | --- | --- | --- | --- |
| **Slice 4A** *(Smallest First Implement Slice)* | Deterministic synthetic Flexhub payslip generator (`12` templates `T01`–`T12` + `2` in-memory adversarial PII fixtures), watermarked HTML→PDF/PNG local renderer (gitignored temp output; zero binaries committed), expected JSON sidecar validator, and OCR/layout/PII eval harness checking `OG-1`..`OG-6`. | `src/core/payslip/*` (or `tools/synthetic-payslips/*` + unit tests) | **ZERO live staging impact** (offline generator + CI test suite only; zero live upload endpoints; zero DB changes). | `npm run check`, `npm test`, CI 4/4, and **`OG-1`..`OG-6` 100% PASS** on all 12 templates + adversarial PII fixtures. |
| **Slice 4B** | `flexhub-payslip-explainer` deterministic structural analyzer + safe intake question selector + redacted card-suggestion emitter wired cleanly to Spec 003's `faq_card_suggestions` contract (reads strictly redacted/synthetic structure JSON only — zero raw uploads). | `src/core/payslip/explainer.ts`, tests, optional internal agent skill | **ZERO live worker uploads**; staff/eval-only structured explanation helper. | `OG-3`..`OG-6` PASS (`0` forbidden claims, `0` medical Qs on `T04`/`T08`, `100%` `payroll`/`restricted_welfare` handoff), CI 4/4. |
| **Slice 4C** *(Strictly Gated — NOT Scheduled Yet)* | Future staff-side or worker-side upload/redaction flow **ONLY IF** Flexhub API export is unavailable AND Flextalent4U completes DPIA, retention/deletion SLA, client legal sign-off, and Luke writes explicit Git approval (`S04-DEC-02`). | Separate future spec & ADR required | Blocked until client privacy sign-off. | Signed DPIA + retention policy + explicit Luke GO. |
