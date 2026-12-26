# Spec Kit — Analyze: Cross-Artifact Consistency & Privacy Audit (`004-synthetic-payslip-examples`)

- **Audited Artifacts:** `assess.md`, `spec.md`, `clarify.md`, `contracts/synthetic-payslip-dataset.md`, `plan.md`, `tasks.md`
- **Canonical Sources Checked:** `AGENTS.md`, `STATE.md`, `.specify/memory/constitution.md`, `contracts/states.md`, `docs/knowledge/flexhub-payslip.md`, `specs/003-llm-understanding-intake-card-suggestion/`

---

## 1. Cross-Artifact & Constitution Consistency Matrix

| # | Check | Status | Verified Finding / Resolution |
| --- | --- | --- | --- |
| **1** | **Zero raw PDFs/images or real worker values** | **PASS** | Planning docs only; zero binary PDFs/images in Git; zero personal values, BSN, IBAN, DOB, addresses, candidate numbers, real amounts, or real dates. |
| **2** | **12 canonical templates match verified Flexhub taxonomy** | **PASS** | `T01`–`T12` cover every requested scenario (normal week, overtime 150/200, `Feestdaguren`/`Vakantiedagen`, `Ziekte-uren`, reserve payout `bijzonder tarief` with blank week, correction reversal+reissue, missing `zorgkosten`/`huisvesting`/ET, sick deferred housing, ET `uitruil`, `Pensioen compensatie` vs `StiPP`, payment mismatch, `Te veel betaald loon`) strictly using labels from `docs/knowledge/flexhub-payslip.md`. |
| **3** | **Frozen v1.0 contracts & immutable migrations (`0001`–`0010`)** | **PASS** | Zero changes to `contracts/**` or `migrations/**`. Slice 4A runs completely offline/in-memory with zero DB migrations. |
| **4** | **GDPR / Privacy & `SUP-08` sick boundary (`I7`, `I8`)** | **PASS** | `OG-4` enforces `100%` pre-gate PII blocking reusing `desk/faq-gdpr-rules.cjs`; `T04` & `T08` enforce `0` medical questions (`SUP-08` `restricted_welfare`); all pay anomalies route to `payroll` (`SUP-02`, `restricted`). |
| **5** | **No live worker upload feature & Admin image-free** | **PASS** | Worker attachment hard-block (`ATTACHMENT_NOTICE_TEXT`) remains untouched; `/admin` remains strictly `GET`-only with zero raw images ever displayed. |
| **6** | **Human-in-the-loop FAQ card governance (`I5`, `ADR-002` #6)** | **PASS** | Repeated anomalies feed Spec 003's Staff Desk `faq_card_suggestions` (`draft → edit → lead approve → eval → publish`), never auto-publishing. |
| **7** | **Honest `UNVERIFIED` marking** | **PASS** | Retention window, Flextalent4U client DPIA/upload consent, exact proprietary Flexhub PDF pixel layout, and Flexhub API/export availability are all marked `UNVERIFIED`. |

---

## 2. Top Residual Risks Tracked
1. **Pixel layout drift vs real Flexhub PDF (`MEDIUM`, `UNVERIFIED`):** Synthetic HTML templates mirror verified 10-stage structure and 43 Dutch labels, not proprietary Flexhub PDF coordinates. Any future real-document OCR would need local private-only validation (never in Git) OR—preferably—structured Flexhub API export if available (`clarify.md` Unknown #4).
2. **Premature upload exposure (`HIGH` if `S04-DEC-02` overridden):** Accepting real worker payslip images in chat without DPIA/retention/pre-gate PII scrubbing would ingest Tier 3 PII (BSN, IBAN, DOB, address). Mitigated by keeping uploads hard-blocked.
3. **Dutch tax-term confusion (`HIGH`, proven by Spec 003 `PS-10`):** Models can confuse `Loonheffing bijzonder tarief` with `FAQ-LOONHEFFINGSKORTING`; mitigated by `T05` + `OG-3` + `OG-5` (`0` wrong explanations).

---

## 3. Readiness Gate Verdict
- **Spec Kit Documentation Gate:** **PASS (READY FOR LUKE REVIEW ON `S04-DEC-01`..`S04-DEC-05`)**.
- **Smallest Next Implementation Slice (once Luke approves `S04-DEC-01`..`S04-DEC-05`):** **Slice 4A** (`T4A-01`–`T4A-06`: deterministic synthetic generator + 12 templates + expected JSON + `OG-1`..`OG-6` eval harness, zero live uploads).
