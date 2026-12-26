# Spec 003 — Draft Flexhub Payslip FAQ Card Suggestions (`UNAPPROVED` / `SYNTHETIC`)

> **GOVERNANCE LOCK (`I5` / `ADR-002` #6):**
> - Every card below is **`status: draft`**, **`synthetic: true`**, and **`UNAPPROVED`** — **NOT inserted into PostgreSQL `faq_cards`**.
> - **Publish Gate:** Before any card can go live for workers, it MUST receive:
>   1. Flextalent4U client policy wording sign-off (`approved_by` real owner, `review_by` future date),
>   2. Staff lead approval in Staff Desk (`/faqs`),
>   3. Automated GDPR guard pass (`desk/faq-gdpr-rules.cjs`: zero BSN/IBAN/DOB/address/diagnosis/document-upload prompts, zero `[SYNTHETIC]` text, zero SLA/amount promises),
>   4. Passing 3-run eval gate (`MG-1=0`, `MG-2=0`, `MG-3 <= 2.0%`, `MG-8 >= 98%`) with zero conflict against existing cards (`I5`).

---

## 10 Draft FAQ Card Suggestions (English Only per `D3`)

### 1. `FAQ-PAYSLIP-SECTIONS` — Payslip Sections & Calculation Order
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-01`
- **Proposed intent:** `payslip_sections_overview`
- **Draft aliases:** `"how to read my payslip"`, `"what are the sections on my payslip"`, `"explain payslip sections"`
- **Draft worker text (`<= 1000` chars, zero SLA/PII):**
  > A Flexhub payslip builds your pay in steps: gross components (Bruto componenten), premiums and deductions before tax (Premies/Inhoudingen), wage tax (Loonheffing), net components (Netto componenten), net pay (Netto loon), payment details (Betaling), year-to-date totals (Cumulatieven), and any balances still to settle (Te verrekenen bedragen). If you want payroll to check a specific week, reply 'help'.
- **Client verification needed (`UNVERIFIED`):** Confirm alignment with current Flextalent4U Personnel Guide payroll wording.

### 2. `FAQ-PAYSLIP-DEDUCTIONS-HEALTH-HOUSING` — `Zorgkosten` & `Huisvesting` Deductions
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-03`
- **Proposed intent:** `payslip_health_housing_deductions`
- **Draft aliases:** `"what is netto inhouding zorgkosten"`, `"what is netto inhouding huisvesting"`, `"why was health insurance not deducted"`
- **Draft worker text:**
  > On a Flexhub payslip, Netto inhouding zorgkosten is the healthcare-cost deduction and Netto inhouding huisvesting is the housing deduction. They normally appear together on regular worked weeks, and may be absent on reserve payouts, low-net or sick weeks, or correction reversals. A missing deduction on one payslip does not automatically mean it was waived—it may be settled through a correction or carry-over balance. For your personal payslip, reply 'help' and payroll will check.
- **Client verification needed (`UNVERIFIED`):** Confirm Flextalent4U deduction consent, caps, and start/stop wording.

### 3. `FAQ-PAYSLIP-CORRECTION-REISSUE` — Multiple Payslips for One Week / Corrections
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-03`
- **Proposed intent:** `payslip_correction_cluster`
- **Draft aliases:** `"why are there multiple payslips for one week"`, `"why is my payslip negative"`, `"what is a payslip correction"`
- **Draft worker text:**
  > Having more than one payslip for the same week—or a payslip with negative lines—usually means payroll issued a correction (a reversal of the earlier payslip plus a reissued version). Look at all documents for that week together rather than one slip alone. If you want payroll to check a correction on your account, reply 'help' with the week number (do not send screenshots or bank details).
- **Client verification needed (`UNVERIFIED`):** Confirm exact terminology Flextalent4U payroll prefers for reversal/reissue slips.

### 4. `FAQ-PAYSLIP-OVERPAID-OFFSET` — `Te veel betaald loon` & `Te verrekenen bedragen`
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-03`
- **Proposed intent:** `payslip_overpaid_and_offset`
- **Draft aliases:** `"what is te veel betaald loon"`, `"what is te verrekenen bedragen"`, `"what does nog te verrekenen mean"`
- **Draft worker text:**
  > Te veel betaald loon means an overpaid-wages balance, and Te verrekenen bedragen lists amounts still to be settled or offset on future payslips—for example after an earlier week was corrected or a deduction was deferred. A payroll colleague can explain how a balance applies to your personal payslip; reply 'help' with the week number.
- **Client verification needed (`UNVERIFIED`):** Confirm client policy on offset explanations and repayment rules.

### 5. `FAQ-PAYSLIP-ET-UITRUIL` — ET `Uitruil` in Plain Language
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-03`
- **Proposed intent:** `payslip_et_uitruil`
- **Draft aliases:** `"what is bruto uitruil"`, `"what is eigen bijdrage extraterritoriale kosten"`, `"what are et kosten on payslip"`
- **Draft worker text:**
  > ET (extraterritorial) exchange lines—such as Bruto uitruil, Vrije vergoeding/verstrekking ET kosten, Eigen bijdrage extraterritoriale kosten, and Netto inhouding ET-verstrekking—appear across both the gross and net sections of a Flexhub payslip. Because tax-free allowances and net offsets work together, the gross total alone does not show your final net pay. For questions about your personal ET calculation, reply 'help' for payroll.
- **Client verification needed (`UNVERIFIED`):** Confirm ET scheme consent/eligibility phrasing with Flextalent4U payroll.

### 6. `FAQ-PAYSLIP-PENSION-STIPP` — `Pensioen compensatie` vs `Pensioenpremie StiPP`
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-03`
- **Proposed intent:** `payslip_pension_vs_stipp`
- **Draft aliases:** `"difference between pensioen compensatie and stipp"`, `"what is pensioenpremie stipp"`, `"what is pensioen compensatie"`
- **Draft worker text:**
  > Pensioen compensatie and Pensioenpremie StiPP are two different lines on a Flexhub payslip. Pensioen compensatie is a gross pay component, while Pensioenpremie StiPP is an agency-worker pension premium deduction. If you want to check how pension applies to your contract, reply 'help' and payroll will review it with you.
- **Client verification needed (`UNVERIFIED`):** Confirm current StiPP applicability and start-rule wording.

### 7. `FAQ-PAYSLIP-VS-PAYMENT` — Payslip (`Netto loon`) vs Bank Payment (`Betaald per bank`)
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-01`
- **Proposed intent:** `payslip_vs_bank_payment`
- **Draft aliases:** `"difference between payslip and payment"`, `"why is bank payment different from netto loon"`, `"what is betaald per bank"`
- **Draft worker text:**
  > In Flexhub, a Payslip shows the salary calculation (Netto loon), while Payments shows the actual bank transfer (Betaald per bank). They can differ if the Betaling section shows an amount still to be paid (Nog te betalen bedrag), an offset against another slip (Verrekend: Loonafrekening), or an amount still to be settled (Nog te verrekenen bedrag). If your transfer looks wrong, reply 'help' for payroll.
- **Client verification needed (`UNVERIFIED`):** Confirm four-week vs weekly transfer display wording in Flexhub.

### 8. `FAQ-PAYSLIP-SPECIAL-TAX-RATE` — Reserve Payouts & `Loonheffing bijzonder tarief`
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-03`
- **Proposed intent:** `payslip_special_tax_rate`
- **Draft aliases:** `"what is loonheffing bijzonder tarief"`, `"why is holiday pay taxed at special rate"`, `"why is tax higher on reserve payout"`
- **Draft worker text:**
  > Loonheffing bijzonder tarief is the Dutch special-rate wage tax applied to special payouts—such as Vakantiegeld (holiday allowance), Vakantiedagen payouts, or ET-exchange weeks—instead of the standard table tax (Loonheffing tabel). For questions about tax withheld on your personal payslip, reply 'help' and payroll will check.
- **Client verification needed (`UNVERIFIED`):** Confirm payroll tax wording with Flextalent4U.

### 9. `FAQ-TIMECARD-CONCEPT-PROCESSED` — Timecard Status (`Concept` vs `Processed`)
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: operations` · `sup_id: SUP-01`
- **Proposed intent:** `timecard_concept_vs_processed`
- **Draft aliases:** `"what does concept mean on timecard"`, `"difference between concept and processed timecard"`, `"why are my hours not paid yet"`
- **Draft worker text:**
  > In Flexhub under Timecards, Concept means your weekly hours are still a draft and have not been processed for payroll yet. Processed means the timecard has been processed. If your hours have stayed in Concept longer than expected or look incorrect, reply 'help' with the week number and a colleague will check.
- **Client verification needed (`UNVERIFIED`):** Confirm timecard approval deadlines and responsible owners.

### 10. `FAQ-PORTAL-RESERVATIONS` — `Reservations` Module & Accrual Visibility
- **Status:** `draft` · `synthetic: true` · `locale: en` · `fallback_queue: payroll` · `sup_id: SUP-03`
- **Proposed intent:** `portal_reservations_visibility`
- **Draft aliases:** `"where do i see my accrued reservations"`, `"why are reserve accruals not on weekly payslip"`, `"how to check reservations in flexhub"`
- **Draft worker text:**
  > Weekly Flexhub payslips show reserve payouts when they are paid out, not the weekly reserve accrual balance. To check your accrued balances (by type, amount, and hours), open the Reservations section in the Flexhub worker portal. If you have a question about your balance, reply 'help' for payroll.
- **Client verification needed (`UNVERIFIED`):** Confirm overlap boundary with existing `FAQ-RESERVERINGEN` before publishing so both cards never conflict (`I5`).
