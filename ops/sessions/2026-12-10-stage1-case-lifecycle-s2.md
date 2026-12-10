# Session receipt · Slice S2 Case Lifecycle, Multi-Effect Convergence & Audit Trail

- **Ticket / agent / time:** Slice S2 (`src/core/cases/lifecycle.ts`) / Antigravity / 2026-12-10 08:27 CET (`Europe/Amsterdam`).
- **Repository + branch + base SHA:** `lukevforstman/worker-desk`, stacked branch `feat/stage1-case-lifecycle-s2` over S1 `d1215affc52e4d0e47aa19c46febc88b7a9b16ca` (base `main`: `9d8f75477b0d98fdbc96dac432c49cbb013f12a3`).
- **Preserved branches (untouched):** `feat/migration-0002-stage1-lifecycle` @ `d1215affc52e4d0e47aa19c46febc88b7a9b16ca` and `feat/http-webhook-outbound-dispatch` @ `71e71a5de7dce636fce5b48d6a14d047cfc23f70`.

## Delivered in S2
- **CREATE** `src/core/cases/lifecycle.ts`:
  - `persistStage1CaseIntake(db, input, checkpoint?)`: atomic case + optional `acknowledgment` reply in one PostgreSQL transaction; `A2a` concurrent convergence onto 1 open case via `persistence_conversations FOR UPDATE` + `persistence_case_events` with zero duplicate acknowledgments; deterministic replay returning all original stored IDs (`effect` + `effects[]`); monotonic `last_inbound_at` updates on valid new inbound events only (never on replay).
  - `transitionCase(db, cmd)`: optimistic-locked (`expected_version`) `claim`, `wait`, `resume`, `resolve` (confirmed human outcome only, rejecting `"system"`), and `reopen` (non-blank reason, increments `reopen_count`) with queue/scope isolation (`forbidden`/`not_found`), immutable append-only `envelope.history`, and redacted `persistence_audit_log` entries.
- **CREATE** `src/core/cases/lifecycle.integration.test.ts` (6 disposable PostgreSQL tests).

## S1 Rollback Compatibility Finding (`SUP-04` with `next_update_due`)
- **Finding (`VERIFIED` in test 5):** `0002_stage1_lifecycle.down.sql` Guard 3 rejects rollback if `persistence_cases.next_update_due IS NOT NULL`. Because pre-existing `0001` `SUP-04` missed-pickup cases already carry `next_update_due` inside `persistence_effects.envelope`, `0002.down.sql` conservatively refuses rollback when a backfilled `SUP-04` case is present — **safely preserving the existing `SUP-04` record with zero data loss**.
- **Assessment:** Conservatively safe (no destructive rollback), though slightly over-strict for unmodified `version = 0, state = 'open'` `SUP-04` backfills where `next_update_due` is reconstructible from `persistence_effects.envelope`. Because S1 (`d1215af`) is preserved frozen for independent review, no S1 SQL was altered; if Luke wants unmodified `SUP-04` rows to be rollback-eligible in a future cleanup, Guard 3 can drop `OR next_update_due IS NOT NULL` (since post-0002 `wait` mutations already increment `version > 0` and set `state = 'waiting'`).

## Verification Results (`VERIFIED`, Node `v24.11.1`, Docker `29.10.1` `desktop-linux`)

| Command | Result |
| --- | --- |
| `git diff --check` & `npm run check` | **PASS** (0 errors) |
| `node --test --test-reporter=tap src/core/cases/lifecycle.integration.test.ts` | **PASS 6/6** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap src/core/persistence/migration-0002.integration.test.ts` | **PASS 4/4** (disposable PG removed) |
| `npm run test:integration` (Slice 1 PG) | **PASS 29/29** (disposable PG removed) |
| `npm test` | **PASS 21/21** |
| `npm run test:baseline` | **PASS 15/15** |
| `node --test --test-reporter=tap src/core/routing/routing.test.ts` | **PASS 9/9** |
| `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` | **PASS 4/4** (disposable PG removed) |
| `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` | **PASS 31/31** |
| `node --test --test-reporter=tap src/integration/inbound-pipeline.integration.test.ts` | **PASS 6/6** (disposable PG removed) |

## S2 Integration Corrections (Part 1)
- **CREATE** `src/integration/stage1-pipeline.ts` (`createStage1InboundSink`, `createStage1MetaIngress`) wiring signed ENG-01 Meta ingress through ENG-02 `routeInbound` into `persistStage1CaseIntake` (with atomic `SUP-02` acknowledgment text) and `persistInbound` (for FAQ replies, advancing `last_inbound_at`), preserving all classification (`create_case`, `safety_route`, `handoff_human`), scope, and reference validation.
- **MODIFY** `src/core/cases/lifecycle.ts`: enforce non-blank acknowledgment `text`, strict `safety_route`/`handoff_human` classification invariants, and preserve prior confirmed resolution outcomes inside `history` `reason` (`[prior outcome: <code> by <actor> at <at>]`) + `persistence_audit_log` on reopen (100% compatible with frozen `case.schema.json` and `0002` CHECK constraints).
- **CREATE** `src/core/cases/lifecycle-probe.ts` & `src/integration/stage1-pipeline.integration.test.ts` (**2/2 PASS**): proves signed payroll dispute → 1 restricted case + 1 pending ack, replay, concurrent convergence with 0 duplicate acks, pre-commit rollback & retry, FAQ/pickup/safety/handoff routes, and genuine OS child-process restart verification.
- **Full verification:** `127/127 PASS` (`0` fail, `0` skipped, `0` todo; all disposable PG containers removed).

## S3 Operator Takeover Preparation (`PROPOSED` next slice)
- **Scope (`A4`, `A4a`):** Transactional `claimCaseWithTakeover` locking `persistence_conversations -> persistence_cases -> persistence_effects` in global lock order: claims case (`expected_version`), flips `persistence_conversations.automation_state = 'human'` (`automation_version + 1`), atomically suppresses all `pending` FAQ replies for that `conversation_id` to terminal `suppressed` (`source: 'core'`), leaves already-`sending`/`accepted` replies honest, and writes redacted audit rows for both case claim and conversation takeover.
- **Note:** Do not merge stacked S2 before S1 (`d1215af`) passes independent acceptance.
