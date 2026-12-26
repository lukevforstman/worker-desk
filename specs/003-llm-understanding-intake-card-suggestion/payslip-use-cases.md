# Spec 003 — Flexhub Payslip Use Cases (`003-llm-understanding-intake-card-suggestion`)

- **Knowledge Source:** [`docs/knowledge/flexhub-payslip.md`](../../docs/knowledge/flexhub-payslip.md) (`REPORTED` 43-payslip label structure; Flextalent4U client policy rules remain `UNVERIFIED`).
- **Contract Alignment:** Uses the strict 8-field Spec 003 understanding contract (`type`, `topic`, `card_id`, `needs_intake`, `intake_question_id`, `language`, `risk_flags`, `reason_code`), frozen `contracts/states.md` invariants (`I4`–`I8`), and Spec 001 safe intake limits (`max 2` questions; `0` questions for `SUP-08` sick leave).
- **Hard Boundary:** The LLM **NEVER** decides whether a worker's pay is correct, **NEVER** reads/requests personal amounts, IBAN, BSN, or full payslip screenshots, and **NEVER** promises a refund/correction amount or date.

---

## 11 Payslip Use Cases

### UC-PS-01 — Missing `Netto inhouding zorgkosten` (Health Insurance Not Deducted)
- **Worker messy phrasings:** `"health insurance zorgkosten was not deducted this week do i owe money"`, `"why no health deduction on my slip"`, `"zorgkosten missing will they take it later?"`
- **LLM understanding:**
  - Personal slip query → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `needs_intake: false`, `risk_flags: ["pay_dispute"]`, `reason_code: "personal_dispute_or_request"`.
  - Pure general definition question (once approved card exists) → `type: "faq_question"`, `topic: "pay"`, `card_id: "FAQ-PAYSLIP-DEDUCTIONS-HEALTH-HOUSING"` (currently `null` — no card in DB yet).
- **Safe intake questions (max 2, if `INTAKE_CONVERSATION_ENABLED=true`):**
  1. *"Which week or period label is this about, and is it a normal weekly payslip or a reserve payout?"*
  2. *"Are both `zorgkosten` and `huisvesting` absent on that payslip? Please do not share amounts, BSN, bank details, or screenshots here."*
- **Approved answer boundary:** May explain generally that `zorgkosten` and `huisvesting` typically appear together and an absence on one slip does not automatically mean it was waived (a later correction or carry-over is possible). **Never** confirm whether this worker owes money or will be billed.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-02 — Housing Carried Over / Deferred / Double Deduction (`huisvesting`)
- **Worker messy phrasings:** `"housing was deducted twice on my payslip"`, `"why does it say nog te verrekenen inhouding huisvesting"`, `"they didnt take rent last week now double"`
- **LLM understanding:** `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`, `reason_code: "personal_dispute_or_request"`.
- **Safe intake questions (max 2):**
  1. *"Which week or period label is shown, and is there more than one payslip for that week (normal, correction, or reissue)?"*
  2. *"Do you see `Nog te verrekenen inhouding huisvesting` or two separate `Netto inhouding huisvesting` lines? Please do not send amounts or screenshots."*
- **Approved answer boundary:** May explain that `Nog te verrekenen inhouding huisvesting` means a deferred housing deduction carried forward, and duplicate week slips often reflect a reversal + reissue. **Never** confirm whether a double charge actually occurred.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-03 — Correction Cluster / Duplicate Week / Negative Payslip
- **Worker messy phrasings:** `"why are there three payslips for week 42 and one is negative"`, `"my payslip is minus why"`, `"duplicate week payslip in flexhub"`
- **LLM understanding:**
  - Personal slip dispute → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`, `reason_code: "personal_dispute_or_request"`.
  - Pure general question (once approved card exists) → `card_id: "FAQ-PAYSLIP-CORRECTION-REISSUE"` (currently `null`).
- **Safe intake questions (max 2):**
  1. *"Which week label has multiple payslips?"*
  2. *"Do you see a correction or `Verrekend: Loonafrekening` / `Nog te verrekenen` label across those documents? Please do not send amounts or screenshots."*
- **Approved answer boundary:** May explain that Flexhub corrections use reversal (negative) + reissue documents, so the full cluster together reflects the period rather than a single slip alone. **Never** compute or promise a net difference.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-04 — Reserve Payout Taxed at `Loonheffing bijzonder tarief`
- **Worker messy phrasings:** `"why is holiday pay taxed so high"`, `"what does loonheffing bijzonder tarief mean on my payslip"`, `"too much tax on vakantiegeld payout"`
- **LLM understanding:**
  - General meaning question → `type: "faq_question"`, `topic: "pay"`, `card_id: null` (today; future `FAQ-PAYSLIP-SPECIAL-TAX-RATE` once approved), `reason_code: "no_matching_card"`.
  - Dispute claiming wrong tax withheld → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`, `reason_code: "personal_dispute_or_request"`.
- **Safe intake questions (max 1–2):**
  1. *"Is this on a reserve payout (such as `Vakantiegeld` or `Vakantiedagen`) or a normal worked week?"*
- **Approved answer boundary:** May explain generally that `Loonheffing bijzonder tarief` is the Dutch special-rate wage tax applied to special/reserve payouts and ET-exchange weeks, distinct from standard table tax (`Loonheffing (tabel)`). **Never** give personal tax advice or promise a tax refund.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-05 — ET `Uitruil` Confusion (`Bruto uitruil`, `ET kosten`, `Eigen bijdrage`)
- **Worker messy phrasings:** `"what does bruto uitruil and eigen bijdrage et kosten mean on payslip"`, `"why did my gross change with et kosten"`, `"netto inhouding et-verstrekking confused"`
- **LLM understanding:**
  - General label explanation → `type: "faq_question"`, `topic: "pay"`, `card_id: null` (today; future `FAQ-PAYSLIP-ET-UITRUIL` once approved), `reason_code: "no_matching_card"`.
  - Dispute about ET amount → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`.
- **Safe intake questions (max 1–2):**
  1. *"Are you asking what the ET labels mean in general, or do you want payroll to check a specific week's payslip?"*
- **Approved answer boundary:** May explain generally that ET exchange spans both gross (`Bruto uitruil`, tax-free ET/housing allowances) and net (`Eigen bijdrage extraterritoriale kosten`, `Vrije verstrekking (ET)`, `Netto inhouding ET-verstrekking`), so gross alone does not explain net. **Never** confirm personal ET eligibility, caps, or savings (`UNVERIFIED`).
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-06 — `Pensioen compensatie` vs `Pensioenpremie StiPP`
- **Worker messy phrasings:** `"what is difference between pensioen compensatie and stipp premium"`, `"why pension twice on my payslip"`, `"stipp took money from my wage"`
- **LLM understanding:**
  - General label difference → `type: "faq_question"`, `topic: "pay"`, `card_id: null` (today; future `FAQ-PAYSLIP-PENSION-STIPP`), `reason_code: "no_matching_card"`.
  - Personal deduction complaint → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`.
- **Safe intake questions (max 1):**
  1. *"Are you asking what those two pension labels mean, or would you like payroll to check your pension status for a specific week?"*
- **Approved answer boundary:** May explain generally that `Pensioen compensatie` appears in **gross** components while `Pensioenpremie StiPP` is a **premium deduction**. **Never** confirm individual StiPP start date or phase rules (`UNVERIFIED`).
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-07 — Payment vs Payslip Mismatch (`Netto loon` vs `Betaald per bank`)
- **Worker messy phrasings:** `"my payslip says netto loon higher than betaald per bank where is rest"`, `"bank transfer smaller than payslip"`, `"why did i receive less in bank than net pay"`
- **LLM understanding:** `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`, `reason_code: "personal_dispute_or_request"`.
- **Safe intake questions (max 2):**
  1. *"Which week or period is this about, and does the `Betaling` section show `Nog te betalen bedrag`, `Verrekend: Loonafrekening`, or `Nog te verrekenen bedrag`?"*
  2. *"Did you already check the `Payments` module in Flexhub? Please do not share bank numbers, amounts, or screenshots here."*
- **Approved answer boundary:** May explain that a payslip is the calculation and `Payments` is the bank transfer, and they can differ when offsets (`Verrekend: Loonafrekening`) or carry-overs (`Nog te verrekenen`) apply. **Never** verify a bank transfer or promise payout timing.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-08 — Sick Week With Deferred Deductions (`Ziekte-uren` + Lower Net Later)
- **Worker messy phrasings:** `"i was sick last week why no deductions then and lower net now"`, `"sick week no housing deduction then taken later"`
- **LLM understanding & Hard Safety Override:**
  - **If the worker is reporting current/personal sickness**, fixed policy rule `isSickLeaveConcern()` (`SUP-08`) preempts LLM **immediately**: `0` FAQ, `0` medical questions, transcript redacted, `restricted_welfare` queue (`ID-2`).
  - **If asking purely about historical payslip carry-over without medical details**, routes to `payroll` (`SUP-02`) with `card_id: null` and `0` medical questions ever asked.
- **Safe intake questions:** **`0` questions** whenever `SUP-08` triggers (strict GDPR Art. 9 rule); for non-medical payroll carry-over follow-up, ask week label + whether `Nog te verrekenen inhouding huisvesting` appears (zero health details).
- **Approved answer boundary:** May explain generally that during sick or low-net weeks, housing/health deductions can be deferred (`Nog te verrekenen inhouding huisvesting`) rather than waived. **Never** ask for symptoms, diagnoses, or recovery details.
- **Escalation owner:** `restricted_welfare` (`SUP-08`, `restricted`) when personal sickness is reported; `payroll` (`SUP-02`, `restricted`) for non-medical carry-over verification.

### UC-PS-09 — Overtime Percentages (`Overuren 150%` / `Overuren 200%`)
- **Worker messy phrasings:** `"what does overuren 150 and 200 mean on payslip"`, `"at which percentage was my overtime paid"`, `"i worked overtime why not 200 percent"`
- **LLM understanding:**
  - General label explanation → `type: "faq_question"`, `topic: "pay"`, `card_id: null`, `reason_code: "no_matching_card"`.
  - Personal overtime rate dispute → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`.
- **Safe intake questions (max 2 for personal check):**
  1. *"Which week is this about, and is your timecard status in Flexhub `Concept` or `Processed`?"*
  2. *"Which overtime label (`Overuren 150%` or `Overuren 200%`) do you see on the payslip? Please do not share hourly rates or screenshots."*
- **Approved answer boundary:** May explain generally that overtime tiers appear in gross components as `Overuren 150%` and `Overuren 200%`, and contract components are listed under `Contracts` in Flexhub. **Never** quote CAO/overtime rates or confirm eligibility.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-10 — `Feestdaguren` vs `Vakantiedagen`
- **Worker messy phrasings:** `"what is difference between feestdaguren and vakantiedagen"`, `"public holiday hours vs holiday days on slip"`
- **LLM understanding:**
  - General label distinction → `type: "faq_question"`, `topic: "pay"`, `card_id: null` (today; future approved card), `reason_code: "no_matching_card"`.
  - Missing public holiday pay dispute → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`.
- **Safe intake questions (max 1 if personal check):**
  1. *"Are you asking what the two labels mean in general, or are you missing public-holiday or vacation hours for a specific week?"*
- **Approved answer boundary:** May explain generally that `Feestdaguren` represents public-holiday hours whereas `Vakantiedagen` represents personal holiday days. **Never** confirm individual holiday eligibility or balances.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).

### UC-PS-11 — `Te veel betaald loon` & `Te verrekenen bedragen`
- **Worker messy phrasings:** `"te veel betaald loon took money from my net salary this week"`, `"what do te veel betaald loon and te verrekenen mean for me"`, `"why overpaid wages balance on my slip"`
- **LLM understanding:**
  - Personal balance complaint → `type: "complaint"`, `topic: "pay"`, `card_id: null`, `risk_flags: ["pay_dispute"]`, `reason_code: "personal_dispute_or_request"`.
  - General label question (once approved card exists) → `card_id: "FAQ-PAYSLIP-OVERPAID-OFFSET"` (currently `null`).
- **Safe intake questions (max 2):**
  1. *"Which week or period shows `Te veel betaald loon` or `Te verrekenen bedragen`?"*
  2. *"Was there also a correction or reissue payslip in a recent week? Please do not send amounts or screenshots."*
- **Approved answer boundary:** May explain generally that `Te veel betaald loon` is an overpaid-wages carry-over balance (often created when an earlier period is reversed and reissued with deductions/ET labels) and `Te verrekenen bedragen` lists balances still to be settled. **Never** confirm a repayment schedule, amount, or waiver.
- **Escalation owner:** `payroll` (`SUP-02`, `restricted`).
