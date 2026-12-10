# Session Receipt — Stage 1 S4 Explicit Handback & Combined Local Prototype

Date: 2026-12-10
Owner: Antigravity (ENG-02 / Integration execution)
Repository: `lukevforstman/worker-desk`
Stacked Branch: `feat/stage1-s4-handback-prototype` (worktree: `worker-desk-s4-prototype`)
Base Commit: `feb71f0a08859916abb4d8bc66b191a2ef44f46f` (`feat/stage1-combined-integration` — historical replay fix)
Environment: Local disposable PostgreSQL 18.7 (`postgres:18.7-alpine`), synthetic fixtures only. No live Meta credentials, no real worker data, no production deployment, no merges.

---

## 1. Corrections & S4 Implementation Summary

### 1.1 Historical Replay Across Automation State Changes (`VERIFIED` — `feb71f0a08859916abb4d8bc66b191a2ef44f46f`)
- `src/integration/stage1-pipeline.ts`: Added `resolveHistoricalReplay(db, event)` BEFORE current `automation_state` lookup and `routeInbound`.
- Proven across disposable PostgreSQL + OS restart:
  - FAQ replay after human takeover returns exact original stored `event_id`, `action_id`, and `effect.id` (`status: "replay"`), creates zero duplicate rows, and never advances `last_inbound_at`.
  - Case replay after explicit handback returns exact original stored IDs, creates zero duplicate rows, and never advances `last_inbound_at`.
  - Replay after genuine OS process restart returns exact original stored IDs with unchanged `last_inbound_at`.

### 1.2 S4 Explicit Handback Aligned with Migration 0002 (`VERIFIED`)
- `src/core/cases/handback.ts`: Implemented `handbackConversationToAuto(db, cmd)`:
  - Strictly uses existing Migration 0002 schema (zero undeclared columns; uses existing `'waiting'` case state and existing `persistence_audit_log` for actor/time/revision evidence).
  - Enforces global deadlock-free lock order: `persistence_conversations (FOR UPDATE)` → `persistence_cases (FOR UPDATE)`.
  - Requires explicit authenticated non-system staff actor, matching `(environment, inbox_id)` scope, current `automation_state === 'human'`, matching `expected_automation_version`, and zero unresolved cases (`state IN ('open', 'claimed', 'waiting')`).
  - Updates `automation_state = 'auto'`, increments `automation_version`, writes redacted `conversation_handback` entry to `persistence_audit_log`, and leaves previously suppressed FAQ replies permanently `'suppressed'`.
- `src/core/cases/lifecycle.ts`: Updated `transitionCase` to acquire `persistence_conversations (FOR UPDATE)` before `persistence_cases (FOR UPDATE)` so concurrent `reopen` vs. `handbackConversationToAuto` serializes cleanly with zero deadlocks.

### 1.3 Local Visual Prototype (`VERIFIED`)
- `src/prototype/demo-server.ts` + `src/prototype/demo-ui.html`:
  - Serves `http://127.0.0.1:8790` backed by disposable PostgreSQL 18.7, the actual `createWebhookHttpServer` + `createStage1MetaIngress`, `dispatchPendingReplies` (with simulated outbound sender), `claimCaseWithTakeover`, `transitionCase`, and `handbackConversationToAuto`.
  - Verified live in headless/desktop Chrome (`1280x900`) across all 9 steps: FAQ → Payroll Dispute → Claim & Takeover (suppresses pending FAQ) → Dispatch (accepts payroll ack only) → Resolve (stays `HUMAN v1`) → Explicit Handback (`AUTO v2` + `conversation_handback` audit) → New FAQ + Dispatch (accepts new FAQ while historical FAQ stays `SUPPRESSED`).

---

## 2. Complete Regression Results (`143 / 143 PASS`, `0` Fail, `0` Skipped, `0` Todo)

| # | Suite | Result |
| --- | --- | --- |
| 0 | `git diff --check && npm run check` | `PASS` |
| 1 | `src/core/cases/handback.integration.test.ts` (S4 + full combined HTTP E2E + OS restart) | `3 / 3 PASS` |
| 2 | `src/integration/stage1-e2e.integration.test.ts` (incl. historical FAQ replay after takeover) | `4 / 4 PASS` |
| 3 | `src/integration/webhook-outbound.integration.test.ts` | `6 / 6 PASS` |
| 4 | `src/integration/stage1-pipeline.integration.test.ts` | `2 / 2 PASS` |
| 5 | `src/core/cases/takeover.integration.test.ts` | `3 / 3 PASS` |
| 6 | `src/core/cases/lifecycle.integration.test.ts` | `6 / 6 PASS` |
| 7 | `src/core/persistence/migration-0002.integration.test.ts` | `4 / 4 PASS` |
| 8 | `npm run test:integration` | `29 / 29 PASS` |
| 9 | `npm test` | `21 / 21 PASS` |
| 10 | `npm run test:baseline` | `15 / 15 PASS` |
| 11 | `src/core/routing/routing.test.ts` | `9 / 9 PASS` |
| 12 | `src/core/routing/routing.integration.test.ts` | `4 / 4 PASS` |
| 13 | `src/adapter/meta/**/*.test.ts` | `31 / 31 PASS` |
| 14 | `src/integration/inbound-pipeline.integration.test.ts` | `6 / 6 PASS` |
| **Total** | **14 suites** | **`143 / 143 PASS`** |
