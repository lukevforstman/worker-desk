# Spec Kit — Tasks: Worker Intake Conversation (`001-worker-intake-conversation`)

- **Status:** **APPROVED BY LUKE (`ID-1`..`ID-8`, 2026-12-26).** Implementing `T-0`..`T-4` on `feature/001-worker-intake-conversation` (Draft PR only; `INTAKE_CONVERSATION_ENABLED=false` default; `CLASSIFIER_MODE=off`; no merge/deploy).

| Task | Scope | Owned Paths | Verification |
| --- | --- | --- | --- |
| **T-0** | Contract wording clarification (`ID-6`) | `contracts/states.md` (zero `contracts/*.schema.json` edits) | `npm test` (contracts 100% pass) |
| **T-1** | Approved intake question cards & pure state machine | `src/core/intake/intake-cards.ts`, `src/core/intake/intake-machine.ts`, `src/core/intake/intake-conversation.test.ts` | RED unit tests first -> GREEN (`desk/faq-gdpr-rules.cjs`, all 10 journeys, stop words, preemption, timeout, flag default OFF) |
| **T-2** | Additive reversible migration `0010` + intake store | `migrations/0010_case_intake_sessions.{up,down}.sql`, `src/core/persistence/database.ts`, `src/core/intake/intake-store.ts` | Migration `up/up/down/up` on real Postgres; partial unique active session; redacted answer write |
| **T-3** | Pipeline wiring (default OFF) + takeover suppression + timeout sweep | `src/integration/stage1-pipeline.ts`, `src/core/cases/lifecycle.ts`, `src/core/cases/takeover.ts`, `src/integration/outbound-dispatch.ts`, `src/integration/dispatch-timer.ts`, `src/vps-start.ts`, `.env.example` | Full Postgres integration suite (`src/integration/intake-conversation.integration.test.ts`): all 10 journeys, I1 replay, I4 `faq`+`follow_up` suppression, kill switch OFF, 15m timeout via 30s timer, double-text merge, GDPR redaction |
| **T-4** | Staff Desk Intake Summary + Admin Health counts (EN/NL) | `src/desk/desk-store.ts`, `desk/desk.js`, `desk/desk.css`, `src/desk/admin-health.ts`, `desk/admin/admin.js`, `STATE.md` | RBAC `I7` isolation, EN/NL Desk & Admin UI render tests, synthetic Desktop & Phone (390px) screenshots |
| **T-5** | Staging rehearsal & gradual enable | Later (separate Luke deploy approval — NOT in this PR) | Blocked until ENG-04 review PASS + Luke merge/deploy |
