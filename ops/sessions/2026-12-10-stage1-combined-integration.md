# Session Receipt — Stage 1 Combined Integration Corrections (S2/S3 + Real Dispatcher)

Date: 2026-12-10
Owner: Antigravity (ENG-02 / Integration execution)
Repository: `lukevforstman/worker-desk`
Branch: `feat/stage1-combined-integration` (isolated worktree: `worker-desk-combined-s123`)
Environment: Local disposable PostgreSQL 18.7 (`postgres:18.7-alpine` via Docker Desktop `desktop-linux`), synthetic fixtures only. No live Meta credentials, no real worker data, no production deployment, no merges.

---

## 1. Combined Tree Lineage (Original Branches Preserved Untouched)

| Role | Branch | Exact SHA | Status |
| --- | --- | --- | --- |
| Verified `main` | `main` | `9d8f75477b0d98fdbc96dac432c49cbb013f12a3` | VERIFIED (untouched) |
| Webhook + real outbound dispatcher | `feat/http-webhook-outbound-dispatch` | `71e71a5de7dce636fce5b48d6a14d047cfc23f70` | VERIFIED (untouched) |
| Migration 0002 (S1) | `feat/migration-0002-stage1-lifecycle` | `d1215affc52e4d0e47aa19c46febc88b7a9b16ca` | VERIFIED (untouched) |
| Case lifecycle + S2 intake | `feat/stage1-case-lifecycle-s2` | `ec3c605d4d1fcf5e7d2850e647d7e17053cb2cc7` | VERIFIED (untouched) |
| Operator claim & takeover (S3) | `feat/stage1-operator-takeover-s3` | `44275de7f6316a2da0d0d2e47ec5c0fcdfd4d7ab` | VERIFIED (untouched) |
| Combined clean merge base | `feat/stage1-combined-integration` | `9e66142d06adef7e1d07570cbebd29bf953d48d9` | VERIFIED (0 conflicts) |

---

## 2. Integration Corrections Implemented

### 2.1 Acknowledgment Contract Compatibility (`VERIFIED`)
- **Finding:** `contracts/reply.schema.json` defines `additionalProperties: false` with no `text` field. `contracts/action.schema.json` allows `text` (max 1000 chars), and `src/integration/outbound-dispatch.ts` resolves outbound send text from `decision_envelope.text`.
- **Changes:**
  - `src/core/cases/lifecycle.ts`: Removed `text` from `AcknowledgmentReplyRecord`, added optional `text?: string` on `Stage1CaseIntakeInput["decision"]`, and updated `assertIntakeReferences` to fail closed if `"text" in acknowledgment` or if `decision.text` is blank / > 1000 chars when an acknowledgment is attached.
  - `src/integration/stage1-pipeline.ts`: Places `SYNTHETIC_PAYROLL_ACK_TEXT` on `decision.text` while keeping the persisted `acknowledgment` reply envelope strictly compliant with `contracts/reply.schema.json`.
  - `src/core/cases/lifecycle.integration.test.ts` & `src/integration/stage1-pipeline.integration.test.ts`: Updated to assert `"text" in ackEnv === false` and `decision.text === SYNTHETIC_PAYROLL_ACK_TEXT`.
  - `src/integration/stage1-e2e.integration.test.ts`: Validates persisted `event`, `action`, `case`, and `reply` envelopes directly against frozen `contracts/*.schema.json` using `Ajv2020`, and proves `dispatchPendingReplies` delivers `SYNTHETIC_PAYROLL_ACK_TEXT` to the simulated `OutboundSender` exactly once.

### 2.2 Durable Human Takeover & Atomic FAQ Persistence (`VERIFIED`)
- **Changes (`src/integration/stage1-pipeline.ts`):**
  - Reads persisted `persistence_conversations.automation_state` before `routeInbound`; if persisted state is `"human"`, overrides any stale external context `automation: "auto"` to `"human"` so `routeInbound` suppresses automatic FAQ generation while preserving authorized acknowledgments and urgent safety (`SUP-12`) routing.
  - Added `persistStage1FaqAtomic` which persists the FAQ `persistence_events`, `persistence_decisions`, `persistence_effects` (`kind = 'reply'`), and `persistence_conversations.last_inbound_at` update inside one PostgreSQL transaction under `persistence_conversations FOR UPDATE`:
    - Re-checks `conv.automation_state === "human"` under the row lock to prevent concurrent takeover races from committing a stale FAQ reply.
    - Never advances `last_inbound_at` on replay; returns exact original stored IDs.
    - Supports optional `faqCheckpoint` for pre-commit fault injection and rollback/retry verification.

### 2.3 Real Dispatcher vs. Operator Takeover Integration (`VERIFIED`)
- **Changes (`src/integration/outbound-dispatch.ts`):**
  - Uses an unlocked candidate peek followed by strict global deadlock-free lock order:
    1. `persistence_conversations` (`FOR UPDATE`)
    2. `persistence_effects` (`FOR UPDATE OF e SKIP LOCKED`)
    3. `pg_try_advisory_lock` for that single `event_id` with guaranteed `finally` unlock.
  - Filters out pending `faq` replies when `COALESCE(to_jsonb(c)->>'automation_state', 'auto') = 'human'` (remaining 100% compatible with both Migration `0001`-only and Migration `0002` schemas).
  - Adds optional `onClaimedSending?: (eventId: string) => void | Promise<void>` hook for deterministic concurrent race testing.
- **Proven in `src/integration/stage1-e2e.integration.test.ts`:**
  - Claim wins before dispatch: pending FAQ suppressed, already-accepted reply unchanged, dispatcher sends 0.
  - Dispatch wins before claim (concurrent PostgreSQL pools): in-flight `sending` FAQ protected and finishes `accepted`, conversation flips to `human`, 0 deadlocks, 0 duplicate sends, `pg_locks` advisory lock count = `0`.
  - Genuine OS child-process restart (`spawnSync(process.execPath, ...)`) verifies durable `automation_state = 'human'`, `automation_version = 1`, `resolved` payroll case, `SUP-12` safety case, and immutable audit trail.

---

## 3. Exact Verification Commands & Results (`139 / 139 PASS`)

All checks executed in `worker-desk-combined-s123` on Node `v24.11.1` + Docker `29.10.1` (`desktop-linux`), `0` fail, `0` skipped, `0` todo:

| # | Command | Result |
| --- | --- | --- |
| 0 | `git diff --check && npm run check` | `PASS` (0 errors) |
| 1 | `node --test --test-reporter=tap src/integration/stage1-e2e.integration.test.ts` | `3 / 3 PASS` |
| 2 | `node --test --test-reporter=tap src/integration/webhook-outbound.integration.test.ts` | `6 / 6 PASS` |
| 3 | `node --test --test-reporter=tap src/integration/stage1-pipeline.integration.test.ts` | `2 / 2 PASS` |
| 4 | `node --test --test-reporter=tap src/core/cases/takeover.integration.test.ts` | `3 / 3 PASS` |
| 5 | `node --test --test-reporter=tap src/core/cases/lifecycle.integration.test.ts` | `6 / 6 PASS` (verified 4x consecutive) |
| 6 | `node --test --test-reporter=tap src/core/persistence/migration-0002.integration.test.ts` | `4 / 4 PASS` |
| 7 | `npm run test:integration` | `29 / 29 PASS` |
| 8 | `npm test` | `21 / 21 PASS` |
| 9 | `npm run test:baseline` | `15 / 15 PASS` |
| 10 | `node --test --test-reporter=tap src/core/routing/routing.test.ts` | `9 / 9 PASS` |
| 11 | `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` | `4 / 4 PASS` |
| 12 | `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` | `31 / 31 PASS` |
| 13 | `node --test --test-reporter=tap src/integration/inbound-pipeline.integration.test.ts` | `6 / 6 PASS` |
| **Total** | **13 suites** | **`139 / 139 PASS` (`0` fail, `0` skipped, `0` todo)** |

---

## 4. S4 Explicit Handback Implementation Requirements (`PROPOSED` — Do Not Implement Until Combined Evidence Is Reviewed)

### Scope & Ownership
- **Slice:** S4 — Explicit Handback (`A4b–d`, `FR-04`, `BR-04`).
- **Authorized files:** `src/core/cases/handback.ts`, `src/core/cases/handback.integration.test.ts`, `ops/sessions/2026-12-10-stage1-s4-handback.md` (read-only reuse of `src/core/persistence/types.ts`, `src/core/cases/lifecycle.ts`, `src/core/cases/takeover.ts`, `src/integration/stage1-pipeline.ts`).
- **Branch strategy:** Isolated stacked branch `feat/stage1-explicit-handback-s4` cut after combined integration review/approval.

### Functional & Concurrency Requirements
1. **Explicit staff action only (`BR-04`):** Resolving the last case MUST NEVER automatically restore `automation_state = 'auto'`. Only an explicit `handbackConversationToAuto(db, input)` call by an authenticated non-system staff actor (`actor` validated with `assertNonBlankStaffActor`) may switch `human -> auto`.
2. **Global deadlock-free lock order:**
   - Lock `persistence_conversations` (`FOR UPDATE`) FIRST.
   - Verify tenant/scope isolation (`environment`, `inbox_id`).
   - Verify current `automation_state === "human"` (reject repeated handback when already `"auto"` with deterministic conflict error `not_in_human_mode`).
   - Verify optimistic lock `automation_version === input.expected_automation_version` (reject stale version with `version_conflict`).
   - Lock and check unresolved cases for that conversation (`SELECT case_id FROM persistence_cases WHERE conversation_id = $1 AND state IN ('open', 'claimed', 'waiting_worker') FOR SHARE` or `FOR UPDATE`): if `COUNT(*) > 0`, fail closed with `unresolved_cases_exist`.
3. **State mutation & immutable audit:**
   - Update `persistence_conversations` setting `automation_state = 'auto'`, `automation_version = automation_version + 1`, `automation_updated_at = input.at`, `automation_updated_by = input.scope.actor`.
   - Insert immutable redacted row into `persistence_audit_log` (`entity_kind = 'conversation'`, `action = 'handback_auto'`, `actor = input.scope.actor`, `revision = new_automation_version`, `detail = { previous_state: 'human', next_state: 'auto' }` — zero PII or message text).
4. **Suppressed / replayed work stays inert (`A4c`):**
   - Previously suppressed FAQ replies (`state = 'suppressed'`) MUST remain `suppressed` after handback; `dispatchPendingReplies` MUST NOT resend them.
   - Replaying any historical inbound event from the human-owned period MUST return its original stored receipt without creating or dispatching a new FAQ reply.
   - Only a **new** signed inbound FAQ message arriving *after* committed handback resumes automatic FAQ creation and dispatch.
5. **Concurrent race protection (`A4d`):**
   - Concurrent `handbackConversationToAuto` vs. `reopen` (or new inbound case creation) on separate PostgreSQL pools MUST serialize on `persistence_conversations FOR UPDATE`:
     - If `reopen` / new case commits first, `handbackConversationToAuto` sees `unresolved_cases_exist` and fails closed.
     - If `handbackConversationToAuto` commits first, `reopen` / new case succeeds cleanly with zero deadlocks and accurate `automation_version`.
   - Two concurrent `handbackConversationToAuto` calls with the same `expected_automation_version`: exactly one succeeds, the second fails cleanly with `not_in_human_mode` / `version_conflict`.
6. **Restart durability:** Genuine OS child-process restart confirms `automation_state = 'auto'`, incremented `automation_version`, audit row, and that a new post-handback FAQ message dispatches while suppressed historical replies remain inert.

### Executable Acceptance Tests Required for S4
- `S4 A4b: explicit handback succeeds only after all cases resolved, increments automation_version, writes redacted audit, and survives OS restart`
- `S4 negative: handback rejected when any case is open/claimed/waiting_worker, when already auto, on stale automation_version, on system actor, or across inbox/environment scope`
- `S4 A4c: suppressed FAQ replies remain inert after handback; historical replay creates zero replies; new signed FAQ resumes auto reply`
- `S4 A4d: concurrent handback vs reopen/new-case and double-handback races serialize cleanly with zero deadlocks`
