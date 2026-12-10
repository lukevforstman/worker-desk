# Session receipt · HTTP webhook server & PostgreSQL outbound reply dispatch

- **Ticket / agent / time:** Full-system completion slice 1 (`http-webhook` + `outbound-dispatch`) / Antigravity / 2026-12-10 08:00 CET (`Europe/Amsterdam`).
- **Repository + branch + base SHA:** `lukevforstman/worker-desk`, branch `feat/http-webhook-outbound-dispatch`, base `main` `9d8f75477b0d98fdbc96dac432c49cbb013f12a3`.
- **Approved scope:** Owned `src/integration/` files + session receipts only. Zero changes to `package.json`, `contracts/`, `migrations/`, `src/adapter/meta/`, `src/core/`, or `STATE.md`.

## Initial slice + Review R1 corrections (from `7d31b4d`)
1. **Safe recovery for interrupted `sending` operations + concurrent dispatcher protection:** `outbound-dispatch.ts` holds a PostgreSQL session advisory lock (`pg_try_advisory_lock(hashtextextended(event_id::text, 0))`) on a dedicated connection (`db.connection()`) across `pending -> sending -> accepted|failed|unknown`. `recoverInterruptedSends` only transitions orphaned `sending` rows whose session lock can be acquired (process died/terminated) to `unknown` (`source: "reconciliation"`), never clobbering active concurrent senders and never auto-resending `unknown`.
2. **Strict forward-only delivery state contract (`states.md §4`):** `applyDeliveryStatus` only permits `failed` transitions from `accepted` or `sent`; late `failed` observations never downgrade `delivered` or `read` replies. Duplicate and out-of-order statuses are ignored without mutating state or history.
3. **Genuine OS process termination & restart testing (`A7a`):** `dispatch-worker-probe.ts` runs in separate Node OS child processes to prove both restart-before-dispatch (`pending -> accepted` across process boundary) and `SIGKILL` interruption during `sending` (protected while alive; recovered to `unknown:reconciliation` by a fresh OS process after kill with zero auto-resend).
4. **Regression tests added:** Concurrent active dispatchers racing on pending replies (zero double sends), duplicate/out-of-order statuses, and late `failed` after `delivered` and `read`.
5. **Acceptance coverage status:**
   - **A1 (established chat), A5d, A7a, A8c:** **PASS** (backend/HTTP + disposable PG).
   - **A7b (timeout / interrupted send → `unknown`, no auto-resend):** **PARTIAL** — state transition, crash recovery, and no-auto-resend are verified; operator reconciliation view/action remains unimplemented.
   - **A7c (`accepted`/`sent` → `failed` with `error_code`):** **PARTIAL** — webhook state transition is verified; authorized manual retry creating a new reply with `retry_of` remains unimplemented.

## Commands run + real results (`VERIFIED`, Node `v24.11.1`, Docker `29.10.1` `desktop-linux`)

| Command | Result |
| --- | --- |
| `git diff --check` | **PASS** |
| `npm run check` (`tsc --noEmit`) | **PASS** (0 errors) |
| `node --test --test-reporter=tap src/integration/webhook-outbound.integration.test.ts` | **PASS 6/6** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap src/integration/inbound-pipeline.integration.test.ts` | **PASS 6/6** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `npm test` | **PASS 21/21** (0 fail, 0 skipped, 0 todo) |
| `npm run test:baseline` | **PASS 15/15** (0 fail, 0 skipped, 0 todo) |
| `node --test --test-reporter=tap src/core/routing/routing.test.ts` | **PASS 9/9** (0 fail, 0 skipped, 0 todo) |
| `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` | **PASS 4/4** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` | **PASS 31/31** (0 fail, 0 skipped, 0 todo) |
| `npm run test:integration` | **PASS 29/29** (0 fail, 0 skipped, 0 todo; disposable PG removed) |

## Architectural Review R2 corrections (from `fe58b5d`)
1. **Corrected advisory lock acquisition:** Removed `pg_try_advisory_lock(...)` from the scan `WHERE` clause. `dispatchPendingReplies` now row-locks ONE eligible `pending` row first (`LIMIT 1 FOR UPDATE OF e SKIP LOCKED`), then acquires `pg_try_advisory_lock(hashtextextended(row.event_id::text, 0))` ONLY for that single selected row, with guaranteed `finally` unlock on claim failure, rollback, exception, and connection reuse. Verified `SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory'` returns `0` after 2 competing dispatchers race across 4 pending replies (including an injected sender exception) with pools kept open.
2. **Multi-effect safe reply updates + affected row count validation:** Every `UPDATE persistence_effects` in `outbound-dispatch.ts` (`recoverInterruptedSends`, `claimPendingToSending`, `finalizeOutboundSend`, `applyDeliveryStatus`) is scoped to `.where("event_id", "=", ...).where("kind", "=", "reply")` and asserts `numUpdatedRows === 1`.
3. **Complete `A7a` intake-process termination proof:** `dispatch-worker-probe.ts` (`serve-webhook`) runs an actual separate OS Node HTTP intake server, receives signed `01-inbound-payslip-question.json` (`HTTP 200`), is killed with `SIGKILL` before any dispatch runs, and a fresh OS worker process using the same PostgreSQL DB dispatches the pending reply exactly once.
4. **Revised Migration `0002` design (Rev 2):** Updated `ops/sessions/2026-12-10-migration-0002-design.md` with multi-effect replay compatibility, deterministic case backfill & duplicate resolution, complete 4-column FK, fail-closed transactional rollback preflight checks, deadlock-free lock ordering, and explicit code-path ownership (implementation remains pending Luke's approval).

- **Next owner + next smallest step:** ENG-04 independent re-review of `feat/http-webhook-outbound-dispatch`; ENG-00 to register the 6 `webhook-outbound.integration.test.ts` tests in CI; Luke to review Rev 2 of `ops/sessions/2026-12-10-migration-0002-design.md` before authorizing `migrations/0002_*`.
