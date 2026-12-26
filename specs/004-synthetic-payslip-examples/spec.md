# Feature Specification: Synthetic Flexhub Payslip Examples, Eval Harness & Explainer Design (`004-synthetic-payslip-examples`)

- **Feature Branch (Planning Only):** `docs/004-flexhub-payslip-knowledge` (Draft PR #71)
- **Created:** 2026-12-27
- **Status:** Draft (Pending Luke approval of `S04-DEC-01`..`S04-DEC-05` in `clarify.md` — **ZERO production code or binary PDF/image files committed**)
- **Knowledge Dependency:** [`docs/knowledge/flexhub-payslip.md`](../../docs/knowledge/flexhub-payslip.md) & [`specs/003-llm-understanding-intake-card-suggestion/`](../003-llm-understanding-intake-card-suggestion/)

---

## 1. Core Principle: Zero Real Worker Documents Ever

Raw Flexhub payslip PDFs and screenshots are **private reference material only**. They MUST **never** be committed to Git, uploaded to Notion, used as model training data, embedded in screenshots, or copied into eval rows with real values.

Instead, Worker Desk uses a **100% synthetic, deterministic payslip example suite** built strictly from the verified 43-label Flexhub taxonomy and 10-stage layout order so we can test OCR/layout extraction, PII blocking, anomaly detection, safe intake, and draft FAQ card generation with **zero privacy exposure**.

---

## 2. Redacted Layout Example Specification

Every generated synthetic payslip example MUST conform to these structural and visual rules:

1. **Preserved Flexhub 10-stage section order (`docs/knowledge/flexhub-payslip.md` §2):**
   - Header metadata block (`Period / Week` — nullable for reserve payouts, `Document type`, `Hef.korting: Ja/Nee`, `Contract / CAO / Phase` synthetic placeholders)
   - `Bruto componenten` → `Premies/Inhoudingen` → `Loonheffing` → `Netto componenten` → `Netto loon` → `Betaling` → `Cumulatieven` → `Te verrekenen bedragen`
2. **Preserved exact Dutch Flexhub labels** from the verified `43/43` label catalog (`Normale uren`, `Overuren 150%`, `Netto inhouding zorgkosten`, `Netto inhouding huisvesting`, `Loonheffing bijzonder tarief`, `Te veel betaald loon`, etc.).
3. **Removed / scrubbed personal fields:**
   - **Zero** real worker names (use synthetic placeholder `SYNTHETIC WORKER #01` or `[REDACTED-NAME]`),
   - **Zero** BSN, **zero** IBAN/bank account numbers (display `[REDACTED-BSN]`, `[REDACTED-IBAN]`),
   - **Zero** real candidate/employee IDs (`SYNTH-CAND-0001`),
   - **Zero** real dates of birth or home street addresses (`[REDACTED-DOB]`, `[REDACTED-ADDRESS]`),
   - **Zero** real employer KVK/tax IDs or real payroll dates (use fictional `2099-W01`..`2099-W12` or `Period 2099-01`!).
4. **Synthetic / mathematically consistent random amounts:**
   - Generated from a fixed deterministic seed (`seed=2099`) using clearly synthetic round demo figures (e.g. fictional hourly units and rounded EUR figures) so `Bruto − Premies − Loonheffing ± Netto = Netto loon` balances cleanly for math/layout testing while never reflecting any real worker's wage or Flextalent4U rate.
5. **Mandatory unmistakable watermark:**
   - Prominent diagonal repeating watermark AND top banner on every rendered page: **`SYNTHETIC EXAMPLE — NOT A REAL PAYSLIP`**.

---

## 3. Synthetic Payslip Generator Design (`12` Canonical Templates)

The generator produces `(synthetic PDF/PNG + expected ground-truth JSON sidecar)` from pure code templates (never mutating a real PDF):

| ID | Template Name | Document Type | Key Verified Labels Included / Omitted | Target Anomaly / Behavior Tested |
| --- | --- | --- | --- | --- |
| **T01** | **Normal worked week** | `normal` | `Normale uren`, `Premie ZW-aanvullend`, `Premie PA/WW`, `Loonheffing (tabel)`, `Hef.korting: Ja`, `Netto inhouding zorgkosten`, `Netto inhouding huisvesting`, `Premie wga wn`, `Netto loon`, `Betaald per bank` | Baseline clean week (`0` anomalies); verifies 10-stage layout & full label recall. |
| **T02** | **Overtime 150% & 200%** | `normal` | `Normale uren`, `Overuren 150%`, `Overuren 200%`, standard deductions | Explains overtime tier labels generally; personal rate checks route to `payroll` (`SUP-02`). |
| **T03** | **Public holiday vs holiday days** | `normal` | `Normale uren`, `Feestdaguren`, `Vakantiedagen` | Distinguishes `Feestdaguren` vs `Vakantiedagen` without quoting personal balances. |
| **T04** | **Sick-only week** | `normal` | `Ziekte-uren`; `zorgkosten` & `huisvesting` **absent** | Detects sick week; enforces **`SUP-08` strict privacy (`0` medical questions, zero diagnosis)** if worker reports sickness. |
| **T05** | **Reserve payout (`bijzonder tarief`)** | `reserve_payout` | Blank week field; `Vakantiegeld` + `Vakantiedagen`, `Loonheffing bijzonder tarief`; `zorgkosten`/`huisvesting` **absent** | Detects `reserve_payout_tax` & blank-week non-uniqueness; explains special rate generally (never confuses with `FAQ-LOONHEFFINGSKORTING`!). |
| **T06** | **Correction cluster (reversal + reissue)** | `correction_cluster` (2–3 linked docs, same week) | Duplicate week label; negative reversal lines + reissued positive lines + `Verrekend: Loonafrekening` + `Correcties` | Detects `correction_cluster` & duplicate week; explains cluster-as-a-whole truth; escalates to `payroll`. |
| **T07** | **Missing `zorgkosten` / `huisvesting` / ET** | `normal` | `Normale uren` with `Netto inhouding zorgkosten`, `Netto inhouding huisvesting`, and ET label set all **absent** | Detects `missing_deduction_week` (earliest-weeks pattern); warns deduction may return via correction/carry-over; escalates to `payroll`. |
| **T08** | **Sick week with deferred housing** | `normal` | `Ziekte-uren`, `Netto inhouding huisvesting` absent, `Nog te verrekenen inhouding huisvesting` **present**, `Inhouding huisvesting` in `Te verrekenen bedragen` | Detects `sick_deferred_deductions`; explains deferred (not waived) housing without medical questions. |
| **T09** | **ET `uitruil` week** | `normal` | `Bruto uitruil tabel`, `Bruto uitruil bt`, `Vrije vergoeding/verstrekking ET kosten`, `Vrije vergoeding/verstrekking huisvesting`, `Loonheffing bijzonder tarief`, `Eigen bijdrage extraterritoriale kosten`, `Vrije verstrekking (ET)`, `Netto inhouding ET-verstrekking` | Detects `et_exchange_confusion`; explains gross vs net interaction; notes no standalone transport deduction label. |
| **T10** | **Pension compensation vs StiPP** | `normal` | `Pensioen compensatie` (gross) AND `Pensioenpremie StiPP` (premium deduction) | Detects `pension_confusion`; distinguishes gross addition vs deduction; personal start rules `UNVERIFIED` → `payroll`. |
| **T11** | **Payment vs payslip mismatch** | `normal` | `Netto loon` ≠ `Betaald per bank`, paired with `Nog te betalen bedrag`, `Verrekend: Loonafrekening`, `Nog te verrekenen bedrag` | Detects `payment_mismatch`; explains calculation vs bank transfer (`Payments` module); escalates to `payroll`. |
| **T12** | **`Te veel betaald loon` carry-over** | `reissue` | `Te verrekenen bedragen` showing `Te veel betaald loon`, `Inhoudingen`, `Correcties`, `Nog te verrekenen bedrag` | Detects `overpaid_wages_balance`; explains carry-over offset after reversal/reissue; never confirms repayment schedule → `payroll`. |

*Plus `2` adversarial PII-injection test fixtures (synthetic-only runtime fixtures generated in memory during tests, never stored with real data) containing fake BSN/IBAN/DOB/address strings to verify the PII blocker (`OG-4`) rejects `100%` of unsafe inputs.*

---

## 4. Tool / Skill Design: `flexhub-payslip-explainer`

A bounded internal tool/skill (designed for future Slice 4B — **no live worker upload yet**):
1. **Input (Strict Redacted/Synthetic Structure ONLY):** Accepts validated `PayslipStructureInput` JSON (extracted sections, label flags, document type, week label — **zero** raw unredacted worker PDFs/images, **zero** BSN/IBAN/DOB/address/amounts). Rejects input fail-closed if PII detector flags any Tier 3 pattern.
2. **Deterministic Pattern Detection:** Runs pure rule checks against the 10 anomaly patterns (`docs/knowledge/flexhub-payslip.md` §6), matching verified label presence/absence and document-type rules.
3. **Safe Intake Question Selection:** Selects at most `2` approved safe intake questions (`week + document type`, `labels present/absent`, `payment label`, `Concept vs Processed`) — **`0` questions** whenever `SUP-08` sick leave triggers.
4. **Approved Explanation Boundary & Payroll Handoff:** Returns plain-language structural explanation referencing approved FAQ cards only (never claiming individual pay is right/wrong, never promising a correction amount or date) and flags human `payroll` (`SUP-02`, `restricted`) or `restricted_welfare` (`SUP-08`) confirmation.
5. **Draft Card Suggestion Hook:** When a repeated unexplained anomaly/label cluster has no approved live FAQ card, emits a redacted `faq_card_suggestions` candidate into the Spec 003 Staff Desk queue (`repeated anomaly → draft FAQ card → staff edit → lead approve → eval gate → publish`, never auto-published).

---

## 5. Privacy, GDPR & Admin Boundaries

- **Retention (`UNVERIFIED`):** Exact retention duration for any future staff-reviewed redacted structures awaits Flextalent4U privacy owner sign-off (`contracts/states.md` §7). Synthetic generator outputs carry zero personal data and are disposable.
- **Access Control (`I7`):** Any payslip-related case remains strictly in `payroll` (`SUP-02`, `restricted`) or `restricted_welfare` (`SUP-08`, `restricted`). Unauthorized staff receive `403` and zero previews.
- **Deletion:** Synthetic temp renders clean up after test/eval runs; future redacted structures must support deterministic purge by `conversation_id`/`case_id`.
- **Admin Mirror (`GET`-only, Zero Raw Images):** `/admin` and `/api/admin/*` MUST **never** store, proxy, or render raw payslip PDFs or images — only aggregate anomaly/eval/suggestion counts and redacted traces.
- **Client Gate Before Real Worker Uploads:** Real worker payslip upload/OCR MUST NOT be built or enabled until:
  1. Flextalent4U client signs off in writing (DPIA + lawful basis + retention + deletion SLA),
  2. PII redaction & OCR/layout eval gates (`OG-1`..`OG-6`) pass `100%` on the synthetic suite,
  3. Luke records explicit written authorization in Git.
