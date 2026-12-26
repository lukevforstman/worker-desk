# Spec Kit — Clarify: Owner Decisions Needed (Max 5) (`004-synthetic-payslip-examples`)

- **Date:** 2026-12-27
- **Status:** **APPROVED BY LUKE (`S04-DEC-01`..`S04-DEC-05` defaults accepted, 2026-12-27).** Slice 4A implementation remains pending separate authorization (Spec 003 Slice 3B runs first).

---

## 5 Decisions for Luke (with Recommended Defaults)

| ID | Decision Question | Recommended Default | Alternative(s) | Impact if Changed |
| --- | --- | --- | --- | --- |
| **S04-DEC-01** | **Synthetic Payslip Rendering Format:** How should the 12 synthetic payslip templates be generated? | **Code-generated HTML → reproducible local headless PDF/PNG + deterministic JSON sidecar (gitignored binary renders or generated on-the-fly in tests; only code templates + expected JSON live in Git) (Recommended)**. | Commit static generated PNG/PDF binaries to Git. | Committing binaries bloats the public repo and risks accidental confusion with real documents; on-the-fly seeded generation is 100% reproducible, auditable, and zero-bloat. |
| **S04-DEC-02** | **Real Worker Payslip Uploads Policy:** Keep real worker image/PDF uploads hard-blocked (`ATTACHMENT_NOTICE_TEXT`) until client DPIA + retention + approval complete? | **Keep hard-blocked (Recommended)** — zero live worker uploads in Slice 4A/4B. | Allow workers to upload payslip photos on staging now. | Direct GDPR violation risk (`I8` — worker payslips contain BSN, IBAN, DOB, home address, and salary). |
| **S04-DEC-03** | **PII Gate Placement:** Should the PII detector (`desk/faq-gdpr-rules.cjs` + payslip header guards) run **before** any extracted text enters the explainer, LLM, logs, or DB? | **Mandatory pre-gate (fail-closed `100%`, Recommended)** — any unredacted BSN, IBAN, DOB, street address, or candidate ID aborts processing immediately. | Post-hoc redaction only after LLM/explainer call. | Post-hoc redaction leaks personal data into prompts/intermediate memory. |
| **S04-DEC-04** | **`flexhub-payslip-explainer` Authority:** Restrict the explainer strictly to structural explanation + safe intake + draft card suggestions, with human `payroll` confirming every personal case? | **Explain + safe intake + draft suggestion ONLY (`payroll` human confirms, Recommended)**. | Let explainer compute or state whether a worker's pay is correct/short. | Violates `ADR-002`, EU AI Act high-risk employment boundary, and creates financial liability if pay math differs from CAO/Flexhub rules (`UNVERIFIED`). |
| **S04-DEC-05** | **First Implementation Slice:** Start with **Slice 4A** (synthetic generator + 12 templates + expected JSON contract + OCR/layout/PII eval harness, zero live upload UI)? | **Slice 4A first only (Recommended)** — proves `OG-1`..`OG-6` locally and in CI with zero live staging risk. | Build explainer + Desk upload UI together in one PR. | Expands PR scope well beyond 400 lines and builds live UI before extraction/PII gates are proven. |

---

## Explicitly Recorded `UNVERIFIED` External Dependencies
1. Exact Flexhub PDF typography/column coordinates (synthetic templates mirror the verified 10-stage section order and 43 Dutch labels, not proprietary pixel layout — pixel fidelity is **`UNVERIFIED`**).
2. Flextalent4U client DPIA, retention period, deletion SLA, and written consent for any future real-worker upload workflow (**`UNVERIFIED`**).
3. Client-approved wording for the 10 draft payslip FAQ cards (`specs/003.../payslip-card-suggestions.md`, **`UNVERIFIED`**).
4. Optional Flexhub back-office API/export availability (`docs/knowledge/flexhub-payslip.md` §9, **`UNVERIFIED`** — if Flexhub provides structured APIs later, OCR may never be needed at all!).
