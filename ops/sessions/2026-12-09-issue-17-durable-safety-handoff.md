# Session receipt · Issue #17 durable safety and human-handoff cases

- **Ticket / agent / time:** Issue #17 (durable `safety_route` and `handoff_human` cases) / Antigravity / 2026-12-09 23:55 CET (`Europe/Amsterdam`).
- **Repository + branch + base SHA:** `lukevforstman/worker-desk`, branch `feat/issue-17-durable-safety-handoff`, base `main` `b5df841751e17b78298d3109656e286f0480dd0d`.
- **Approved scope:** Persist both `safety_route` (`SUP-12`, `safety`, `urgent`) and `handoff_human` (`SUP-10`, `intake`, `routine`) as durable cases on PostgreSQL before confirming receipt, with idempotent replay returning original stored IDs and zero duplicates. Zero migration or frozen contract changes needed.

## Change plan followed
- **MODIFY** `src/core/persistence/persist.ts` (`assertReferences`): allow `safety_route` (`SUP-12`/`safety`/`urgent`) and `handoff_human` (`SUP-10`/`intake`/`routine`) alongside `create_case` when `effect.kind === "case"`, while still rejecting mismatched SUP/queue/severity and unsupported decision kinds.
- **MODIFY** `src/core/routing/route.ts`: route safety triggers (`safety_route` → `SUP-12`/`safety`/`urgent`) and explicit human requests (`handoff_human` → `SUP-10`/`intake`/`routine`) through `makeCase(...)` as `persistable` cases while preserving safety-first and sensitive-identifier redaction rules.
- **MODIFY** `src/core/routing/routing.test.ts`, `src/core/routing/routing.integration.test.ts`, and `src/integration/inbound-pipeline.integration.test.ts`: prove commit-before-200, independent-connection visibility, raw-transcript redaction, and replay idempotency for both `safety_route` and `handoff_human` on disposable PostgreSQL.
- **CREATE** `ops/sessions/2026-12-09-issue-17-durable-safety-handoff.md` (this receipt).

## Commands run + real results (`VERIFIED`, Node `v24.11.1`, Docker `29.10.1` `desktop-linux`)

| Command | Result |
| --- | --- |
| `git diff --check` | **PASS** |
| `npm run check` (`tsc --noEmit`) | **PASS** (0 errors) |
| `npm test` | **PASS 21/21** (0 fail, 0 skipped, 0 todo) |
| `npm run test:baseline` | **PASS 15/15** (0 fail, 0 skipped, 0 todo) |
| `npm run test:integration` (Slice 1 PG) | **PASS 29/29** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap src/core/routing/routing.test.ts` | **PASS 9/9** (0 fail, 0 skipped, 0 todo) |
| `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` | **PASS 4/4** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` + I2 grep | **PASS 31/31** (I2 grep PASS, `# skipped 0`, `# todo 0`) |
| `node --test --test-reporter=tap "src/integration/**/*.test.ts"` | **PASS 6/6** (0 fail, 0 skipped, 0 todo; disposable PG removed) |

## PR #18 follow-up · pre-commit recovery test (2026-12-10 00:06 CET)
- Added `Issue #17 recovery: pre-commit fault on safety_route and handoff_human rolls back with no ack/receipt, then retry commits one case` in `src/integration/inbound-pipeline.integration.test.ts`.
- Verified for both `safety_route` (`SUP-12`/`safety`/`urgent`) and `handoff_human` (`SUP-10`/`intake`/`routine`): fault injected at `after_effect` before `COMMIT` returns HTTP `500` (`sink_failure`), emits `0` receipts, leaves `0` new rows visible on an independent PostgreSQL `reader` connection; removing the fault and retrying the identical signed POST returns HTTP `200`, `1` committed receipt, and exactly `1` classified case row.
- Full verification rerun: `git diff --check` PASS, `npm run check` PASS, `src/integration/**/*.test.ts` **6/6**, `npm test` **21/21**, `test:baseline` **15/15**, `routing.test.ts` **9/9**, `routing.integration.test.ts` **4/4**, `src/adapter/meta/**/*.test.ts` **31/31**, `npm run test:integration` **29/29** (`0` fail, `0` skipped, `0` todo).

- **Independent review:** Ready for independent reviewer assessment on `feat/issue-17-durable-safety-handoff`. Luke retains merge authority.
