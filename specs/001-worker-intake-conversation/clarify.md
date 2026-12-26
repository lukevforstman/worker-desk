# Spec Kit — Clarify: Knowns, Unknowns & Locked Decisions (`001-worker-intake-conversation`)

- **Base:** `main` `d59e13c` (`CLASSIFIER_MODE=off`)
- **Decision Status:** **ALL DECISIONS `ID-1`..`ID-8` APPROVED & LOCKED BY LUKE (2026-12-26).**

## 1. Known Facts (`VERIFIED` from GitHub `main` `d59e13c`)

- Frozen `contracts/reply.schema.json` already supports `kind: "follow_up"` and `contracts/action.schema.json` already supports `kind: "ask_follow_up"` (with `source: "rules"` or `"model"`).
- `outbound-dispatch.ts` already holds `follow_up` when the kill switch is OFF (`('faq', 'acknowledgment', 'safety', 'follow_up')`).
- `lifecycle.ts` already converges repeated worker messages onto the same open `(conversation_id, sup_id)` case.
- `dispatch-timer.ts` already runs every 30s with overlap protection and clean shutdown.
- `desk/faq-gdpr-rules.cjs` + `sanitizeTranscriptForStorage()` already enforce Unicode-normalized BSN/IBAN/DOB/address/diagnosis/document redaction.
- `CLASSIFIER_MODE` defaults to `off`; intake works 100% deterministically without Qwen.

## 2. Unknowns (`UNVERIFIED` / Client-Dependent)

- Real Flextalent4U coordinator SLA / expected reply times (wording remains honest: *"A colleague will reply to you here"*, zero invented timeframes).
- Real operational intake questions Flextalent4U payroll & operations teams prefer (v1 intake cards remain `synthetic: true` placeholders until client review).
- Native-language intake for NL/PL/RO/LV remains deferred under D3 (`ID-5`).

## 3. Locked Decisions (Approved by Luke, 2026-12-26)

| ID | Decision Question | Locked Decision (Approved by Luke) |
| --- | --- | --- |
| **ID-1** | Turn 1 UX: combined message vs two messages | **LOCKED: One combined `acknowledgment` message** (`Ack + Q1 + Write 'human' anytime to skip`) |
| **ID-2** | Sick leave (`SUP-08`): 0 vs 1 operational question | **LOCKED: `0` questions for `SUP-08`** (strict GDPR Art. 9 safety; immediate `SICK_CASE_NOTICE_TEXT`) |
| **ID-3** | Intake inactivity timeout & nag message | **LOCKED: `15 minutes`, silent timeout** (case stays open on Desk, zero nag reply) |
| **ID-4** | Unknown (`SUP-11`) question count | **LOCKED: `1` short routing question** (`INTAKE-GENERAL-V1`) |
| **ID-5** | Non-English messages during intake (`D3`) | **LOCKED: `0` intake questions for non-English** (`ENGLISH_ONLY_NOTICE_TEXT`) |
| **ID-6** | `contracts/states.md` wording for `follow_up` & `I4` | **LOCKED: Turn 1 = `acknowledgment`, Turn 2+ = `follow_up` (`source: "rules"`), `I4` suppresses pending `faq` + `follow_up`, clarified in `contracts/states.md` with ZERO `contracts/*.schema.json` edits** |
| **ID-7** | Intake cards storage (v1) | **LOCKED: Code-owned approved synthetic cards (`src/core/intake/intake-cards.ts`)** checked by `desk/faq-gdpr-rules.cjs` |
| **ID-8** | Feature flag default | **LOCKED: `INTAKE_CONVERSATION_ENABLED=false` (default OFF)** |
