# Flexhub Payslip Knowledge Base (Structure & Labels Only)

- **Source & Evidence Status:** Ported into Git (canonical build source) from Luke's anonymized 43-payslip Flexhub structural audit (`REPORTED`, 2026-12-26). Contains **structure, portal modules, and label taxonomy ONLY**.
- **Public Repository Hygiene (`VERIFIED`):** Zero personal values, zero names, zero BSN/IBAN/DOB/addresses, zero candidate numbers, zero individual amounts, zero personal dates, and zero screenshots.
- **Policy Boundary (`UNVERIFIED` client approval):** All Flextalent4U-specific policy rules, rates, consent caps, and final worker-facing FAQ copy remain **`UNVERIFIED`** until approved in writing by Flextalent4U. Worker Desk explains approved structure only; it **never** decides whether an individual worker's pay is correct and **never** promises a correction amount or payout date.

---

## 1. Flexhub Worker Portal Map (`REPORTED` structure)

| Module | What Workers See | Worker Desk Rule |
| --- | --- | --- |
| **General** | Action required, last payment, last payslip, weekly hours, comments, and news. | Safe to reference as a navigation pointer. |
| **My profile** | Personal and contact details. | **Private — NEVER use in automated answers or ask workers to paste.** |
| **Contracts** | Employer, contract type, phase, status, calculation scheme, CAO, function, and salary components for normal/overtime hours. | Explain concept meanings only; individual contract terms are human-only. |
| **Documents** | Document categories (ID document, BSN letter, signed contract, VCU form, health-insurer letter). | **Documents belong in the Flexhub portal, NEVER in chat.** |
| **Timecards** | Week, status, normal/other hours, expenses, allowances. **`Concept`** = draft / not yet processed; **`Processed`** = processed. | Safe to explain `Concept` vs `Processed`; individual hour disputes go to payroll/operations. |
| **Payslips** | Salary specification for a period (detailed calculation lines are inside the PDF/document). | Safe to explain sections & labels; never ask for full payslip screenshots containing ID/bank data. |
| **Reservations** | Accrued reserve balances shown by type, amount, and hours. | Safe to point workers here for accrual visibility (accruals do not appear on weekly payslips). |
| **Payments** | Actual bank transfer record. **A payslip is the calculation; a payment is the money sent.** | Safe to explain calculation vs transfer; individual transfer checks are payroll-only. |
| **News** | Agency announcements, including four-week payroll information and personnel guidance. | Safe general pointer (exact current schedule version is `UNVERIFIED`). |

---

## 2. Payslip Calculation Order (10 Stages)

1. **Contract inputs** — CAO, phase, function, salary components, and calculation scheme.
2. **Timecard inputs** — approved hours by type plus any expenses or allowances.
3. **Bruto componenten** — gross pay components before premiums and wage tax.
4. **Premies/Inhoudingen** — premiums and deductions before the wage-tax stage.
5. **Loonheffing** — wage tax and social premiums, either by standard table or special rate (`bijzonder tarief`).
6. **Netto componenten** — net-stage components and deductions.
7. **Netto loon** — net pay calculated for the payslip.
8. **Betaling** — how the net amount was paid, offset, or carried forward.
9. **Cumulatieven** — year-to-date cumulative totals.
10. **Te verrekenen bedragen** — balances still to be settled or offset.

---

## 3. Verified Payslip Label Catalog (`43 / 43` Accessible Payslips, Labels Only)

> **Critical Identifier Rule:** A **week label alone is NOT a unique key**. The 43-document audit found duplicate week labels, out-of-order documents, and reserve payouts with a blank week field. Support/intake must ask for **week/period + document type** (`normal`, `reserve payout`, `correction`, or `reissue`), never assuming one payslip per week.

Documents observed across the 43 payslips: normal worked weeks, mixed overtime/public-holiday/holiday/sick weeks, sick-only weeks, holiday-only weeks, a birth-leave week, reserve payouts, and a correction cluster containing reversals and reissues.

### 3.1 Gross Components (`Bruto componenten`)
- `Normale uren`
- `Overuren 150%`
- `Overuren 200%`
- `Feestdaguren`
- `Vakantiedagen`
- `Vakantiegeld`
- `Ziekte-uren`
- `Opname geboorteverlof`
- `Bruto uitruil tabel`
- `Bruto uitruil bt`
- `Vrije vergoeding/verstrekking ET kosten`
- `Vrije vergoeding/verstrekking huisvesting`
- `Pensioen compensatie` (for worked and non-worked hours)

### 3.2 Premiums & Wage Tax (`Premies/Inhoudingen` & `Loonheffing`)
- `Premie ZW-aanvullend`
- `Premie PA/WW`
- `Pensioenpremie StiPP`
- `Loonheffing (tabel)`
- `Loonheffing bijzonder tarief`
- `Hef.korting` *(yes/no header flag for the payroll tax credit — NOT a separate amount line)*

### 3.3 Net Components (`Netto componenten`)
- `Netto inhouding huisvesting`
- `Netto inhouding zorgkosten` *(the health-insurance deduction label)*
- `Premie wga wn`
- `Eigen bijdrage extraterritoriale kosten`
- `Vrije verstrekking (ET)`
- `Netto inhouding ET-verstrekking`
- `Nog te verrekenen inhouding huisvesting`

### 3.4 Payment & Carry-Over Labels (`Betaling` & `Te verrekenen bedragen`)
- `Betaald per bank`
- `Nog te betalen bedrag`
- `Verrekend: Loonafrekening`
- `Nog te verrekenen bedrag`
- `Te verrekenen bedragen`
- `Inhoudingen`
- `Correcties`
- `Te veel betaald loon`
- `Inhouding huisvesting`

---

## 4. Dutch → Plain English Payslip Glossary

| Dutch Flexhub Label | Plain English Meaning | Stage |
| --- | --- | --- |
| `Normale uren` | Normal worked hours | Gross |
| `Overuren 150%` / `Overuren 200%` | Overtime hour tiers paid at 150% or 200% | Gross |
| `Feestdaguren` | Public-holiday hours (distinct from personal holiday days) | Gross |
| `Vakantiedagen` | Holiday days paid out / taken | Gross |
| `Vakantiegeld` | Holiday allowance payout | Gross |
| `Ziekte-uren` | Sick hours | Gross |
| `Opname geboorteverlof` | Birth-leave uptake | Gross |
| `Bruto uitruil tabel` / `Bruto uitruil bt` | Gross wage exchange amounts (table rate / special rate) under ET scheme | Gross |
| `Vrije vergoeding/verstrekking ET kosten` | Tax-free extraterritorial (ET) cost allowance/provision | Gross |
| `Vrije vergoeding/verstrekking huisvesting` | Tax-free housing allowance/provision | Gross |
| `Pensioen compensatie` | Pension compensation added in gross (worked and non-worked hours) — distinct from StiPP premium deduction | Gross |
| `Premie ZW-aanvullend` | Supplementary sickness-act premium | Premiums |
| `Premie PA/WW` | Supplementary unemployment premium | Premiums |
| `Pensioenpremie StiPP` | Agency-worker pension premium deduction (StiPP) | Premiums |
| `Loonheffing (tabel)` | Standard table wage tax & social premiums | Tax |
| `Loonheffing bijzonder tarief` | Special-rate wage tax (seen on reserve payouts and ET-exchange weeks) | Tax |
| `Hef.korting` | Yes/no header flag for payroll tax credit (`loonheffingskorting`), not a money line | Header |
| `Netto inhouding huisvesting` | Net housing deduction | Net |
| `Netto inhouding zorgkosten` | Net healthcare-cost / health-insurance deduction | Net |
| `Premie wga wn` | Employee WGA disability-insurance premium | Net |
| `Eigen bijdrage extraterritoriale kosten` | Worker's own contribution toward ET costs | Net |
| `Vrije verstrekking (ET)` | Tax-free ET provision (net-stage presentation) | Net |
| `Netto inhouding ET-verstrekking` | Net deduction offsetting an ET provision | Net |
| `Nog te verrekenen inhouding huisvesting` | Housing deduction deferred / still to be offset later | Net / Carry-over |
| `Betaald per bank` | Actual amount transferred by bank | Payment |
| `Nog te betalen bedrag` | Amount still remaining to be paid | Payment |
| `Verrekend: Loonafrekening` | Amount offset against another payslip | Payment |
| `Nog te verrekenen bedrag` | Amount still remaining to be offset | Payment |
| `Te verrekenen bedragen` | Section listing balances still to be settled/offset | Carry-over |
| `Inhoudingen` | Outstanding deductions balance | Carry-over |
| `Correcties` | Outstanding corrections balance | Carry-over |
| `Te veel betaald loon` | Overpaid wages balance to be settled | Carry-over |
| `Inhouding huisvesting` | Outstanding housing deduction balance | Carry-over |

---

## 5. Key Structural Patterns & Blind Spots (`REPORTED` from 43-Payslip Audit)

1. **Health & Housing Co-Occurrence (`32` present / `11` absent):**
   - `Netto inhouding zorgkosten` and `Netto inhouding huisvesting` **always appeared together or were both absent** (`32` documents present, `11` absent).
   - Absences occurred on: reserve payouts, sick-only or low-net weeks, correction reversals, and the **earliest original normal worked weeks**.
2. **Earliest-Weeks Missing Set → Correction Reversal/Reissue → `Te veel betaald loon`:**
   - In the earliest original normal weeks, health (`zorgkosten`), housing (`huisvesting`), AND the ET label set were all missing.
   - The subsequent correction cluster used **reversals + reissues**, added the missing health, housing, and ET labels, and created a **`Te veel betaald loon`** (overpaid wages) carry-over balance to offset later.
   - **Plain meaning for workers:** A missing deduction in one week does **not** necessarily mean it was waived/forgiven; it can return via a correction, reissue, or carry-over balance. Payroll must verify every individual case.
3. **No Separate Transport Deduction Label:**
   - Zero separate transport deduction label appeared across all 43 payslips. Transport appears via travel-cost cumulatives and ET-cost labels — transport deduction questions must be evaluated against ET/housing logic rather than searching for a standalone transport deduction line.
4. **Reserve Accrual Blind Spot:**
   - **Reserve accrual lines do NOT appear on weekly payslips.** Only reserve **payouts** appear on payslips; accrued balances must be checked in the Flexhub **`Reservations`** portal module or by back-office payroll.

---

## 6. Anomaly Detection Rules (Recognize → Explain Category → Escalate to Payroll)

| # | Anomaly Pattern | Recognition Signal | Action |
| --- | --- | --- | --- |
| 1 | **Missing deduction week** | Normal worked week missing `zorgkosten` & `huisvesting` while adjacent weeks include them. | Explain possible admin omission / later correction; escalate to `payroll` (`SUP-02`). |
| 2 | **Extra or double deduction** | Health/housing appears on a reserve payout or twice across duplicate week docs. | Check document type first (reversal vs reissue); escalate to `payroll`. |
| 3 | **Sick or low-net week** | Deductions absent + `Nog te verrekenen inhouding huisvesting` present. | Explain deductions may be deferred, not forgiven; if worker reports sickness, enforce `SUP-08` strict privacy (`0` medical questions). |
| 4 | **Correction cluster** | Negative lines, correction reference, duplicate week labels, or `Nog te verrekenen bedrag`. | Explain that the full set of documents together is the truth, not one document alone; escalate to `payroll`. |
| 5 | **Reserve payout tax** | `Vakantiegeld` or `Vakantiedagen` paired with `Loonheffing bijzonder tarief`. | Explain general special-rate tax concept; individual tax checks go to `payroll`. |
| 6 | **ET exchange confusion** | `Bruto uitruil`, tax-free ET/housing allowance, `Eigen bijdrage`, and `Netto inhouding ET-verstrekking` together. | Explain gross alone does not equal net under ET exchange; escalate individual checks to `payroll`. |
| 7 | **Pension confusion** | Worker confuses `Pensioen compensatie` (gross addition) with `Pensioenpremie StiPP` (deduction). | Explain difference generally; individual eligibility/amounts go to `payroll`. |
| 8 | **Payment mismatch** | `Netto loon` differs from `Betaald per bank` alongside `Nog te betalen`, `Verrekend: Loonafrekening`, or `Nog te verrekenen`. | Explain payslip vs bank payment and offset lines; escalate to `payroll`. |
| 9 | **Timecard mismatch** | Payslip hours differ from Timecards hours or timecard status is still `Concept`. | Point to Timecards status (`Concept` vs `Processed`); escalate discrepancies to `payroll`/operations. |
| 10 | **Sequence gap or duplicate week** | Missing week number (may be reserve payout / correction batch) or duplicate week (reversal + reissue). | Ask for week + document type; escalate to `payroll`. |

---

## 7. Predicted Worker Questions

1. Health insurance was not deducted. Will I have to repay it?
2. Why are there three payslips for one week?
3. Why is my payslip or net pay negative?
4. Why is holiday pay taxed so high?
5. What do `Bruto uitruil`, `ET kosten`, and `Eigen bijdrage` mean?
6. Was housing deducted twice, not deducted, or carried over?
7. I was sick. Why were there no deductions then, and why is net lower later?
8. At which percentage was overtime paid?
9. What is the difference between `Feestdaguren` and `Vakantiedagen`?
10. What is `Pensioen compensatie` compared with the `StiPP` premium?
11. Why does net pay differ from the bank payment?
12. What do `Te veel betaald loon` and `Te verrekenen` mean for me?

---

## 8. Safe Intake & Data Tiers

### 8.1 Safe Intake Questions (Allowed to Ask ONLY)
- Topic
- Week or period label
- Document type (`normal`, `reserve payout`, `correction`, or `reissue`)
- Which labels are present or absent (`zorgkosten`, `huisvesting`, ET set)
- Payment label seen (`Betaald per bank`, `Nog te betalen`, `Verrekend`, `Nog te verrekenen`)
- Timecard status (`Concept` or `Processed`)
- Preferred language
- Permission for human follow-up

**NEVER ask for:** BSN / identity numbers, bank details / IBAN, identity photos, date of birth, home address, portal login details, or a full payslip screenshot containing identity and bank data. Individual amounts and balances stay strictly with authorized staff in Flexhub.

### 8.2 Three Data Tiers
| Tier | Allowed Scope | Examples |
| --- | --- | --- |
| **Tier 1 — Safe for general explanation** | Approved FAQ / general explanations only | Portal module names & navigation, label definitions, `Concept`/`Processed` meanings, four-week payroll concept, document-type categories, approved general answers. |
| **Tier 2 — Human-only (`payroll` / staff in Flexhub)** | Authorized staff only (`I7` restricted queues) | Individual hours & rates, individual payslip lines & balances, bank transfer amounts, reservation balances, contract dates & contents, profile/contact details. |
| **Tier 3 — Never use in automated answers** | Strictly prohibited in chat, prompts, logs, and AI | BSN / ID numbers or copies, IBAN / bank details, DOB or street address, phone/email/signed contracts, screenshots of profile/payments/documents, exported worker lists. |

---

## 9. Verification Unknowns (`UNVERIFIED` — Client / Back-Office Confirmation Required)

1. Personnel Guide payroll section and current four-week payroll schedule owner and version.
2. Exact reserve accrual and payout rules for Flextalent4U.
3. Housing, health (`zorgkosten`), and ET deduction consent, statutory caps, and start/stop rules.
4. Pension (`StiPP` / `Pensioen compensatie`) applicability and start-date rules.
5. Payroll tax credit (`Hef.korting` / `loonheffingskorting`) process when a worker has more than one employer.
6. Timecard approval deadlines and responsible owners.
7. Flexhub API/export integration options for timecard status, payslip availability, payment confirmation, and document expiry.
8. Aggregated reporting options without worker-level personal data.
9. Back-office audit logging, role access, and GDPR retention controls.
10. Native-language review for Dutch (`nl`), Polish (`pl`), Romanian (`ro`), and Latvian (`lv`) worker wording.
11. Agency back-office structure (planning, clients, orders, vacancies, approvals, reports — not visible in the worker portal).
