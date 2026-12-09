# Session receipt · ENG-02 Slice 1 targeted correction R1

- **Assignment / executor / time:** ENG-02 Slice 1 R1 / Codex / 2026-12-09 CET (Europe/Amsterdam). Fictional SUP-01 and SUP-02 inputs. A3c–g and migration 0001 remain required.
- **VERIFIED repo and base:** `lukevforstman/worker-desk`, `eng-02/slice-1-persistence`, clean correction base `2d438d8e57763e83ed5d00db2014f9575231e328`. [PR #9](https://github.com/lukevforstman/worker-desk/pull/9) is open, draft and unmerged against `90a0c6dba18790ec96e771fa8f4e8b071f08c681`.
- **REPORTED sequential handoff:** Luke released the branch from ENG-00 and authorized Codex to resume exclusive ENG-02 execution after the independent ENG-04 changes-requested verdict, confirmed by Control Room. ENG-04 independently re-reviews the resulting SHA. Luke retains final approval and merge authority.
- **Authorized scope:** MODIFY Slice 1 persistence and its tests under `src/core/persistence/`. CREATE this receipt. Reuse the already activated CI job. The frozen contracts, migrations, shared state and package files remain outside this correction. ENG-00 owns any shared state updates.
- **VERIFIED preflight:** The [canonical work order](../../docs/work-orders/ENG-02-slice-1-persistence.md), K02, accepted ADRs, frozen envelopes and prior receipts establish the fixture and transaction boundaries. The [Notion tracker](https://app.notion.com/p/43085cf96b7e8105b9f9eca34ede4fc1) and K02 page still report implementation unstarted. That status predates the pinned owner handoff and existing PR evidence. No decisions were edited.
- **Change plan:** Add failing cross-envelope regression tests first. Strengthen A3c's commit barrier, test both cold-conversation duplicate races, and test a PostgreSQL constraint failure and redaction. Then modify persistence validation and run all checks. Stop on a contract or ownership conflict, or after returning the correction for independent ENG-04 re-review.

## Before the persistence correction

**VERIFIED:** Ran `npm run test:integration` with the new tests and original `persist.ts` from the correction base. It exited 1. The ten individually v1.0-schema-valid inconsistent pairs each failed on first delivery and replay with `Missing expected rejection`: FAQ decision with a case, case decision with a FAQ reply, FAQ decision with an acknowledgment, unsupported handoff, each of the three mismatching FAQ reference fields, and each of the three mismatching case fields. TAP counted 20 failing attempts and their failed parent, 8 passes and zero skips.

The original implementation passed the strengthened A3c checks for both variants, both new-conversation races, both PostgreSQL effect-ID constraint rollback/redaction variants, migration apply/down/reapply and the other original acceptance tests. The before run removed its disposable container.

The test-first commit is `d0479ada4ccda8d4e0dace3b896e253543ae883d`.

## Correction and verification

| Changed path | R1 change |
| --- | --- |
| `src/core/persistence/persist.ts` | Check the supplied decision against its case or pending FAQ reply before any write or replay lookup. Keep generic rejection and preserve original IDs on valid replay. |
| `src/core/persistence/slice-1-fixtures.ts` | Reuse frozen-schema fixture validation to prove each conflicting envelope is individually valid. |
| `src/core/persistence/slice-1.integration.test.ts` | Hold both A3c transactions at `after_effect`. Observe zero uncommitted rows and an unsettled receipt, then release and inspect the committed result. Test first-conversation races and real effect ID uniqueness failures for both variants. |
| This receipt | Record sequential ownership, the before/after evidence and independent review gate. |

- **VERIFIED:** The frozen case envelope has no summary field. The decision retains its summary. The case history's optional transition reason serves a separate purpose. The reply references the same FAQ card ID, version and locale as its action.
- **VERIFIED local:** `git diff --check` and `npm run check` passed. `npm test` passed 21/21 and `npm run test:baseline` passed 15/15 with zero skips.
- **VERIFIED PostgreSQL:** `npm run test:integration` passed 29/29 with zero skips and todos. Migration 0001 apply/down/reapply and A3c–g passed. All 20 contradictory-pair attempts now reject with a generic references error and leave the database snapshot unchanged. A3f still replays the original IDs after restart with fresh IDs and the alternate internally consistent decision/effect pair.
- **VERIFIED targeted coverage:** The cold races observed the duplicate transaction blocked on the first conversation insert through PostgreSQL's `pg_blocking_pids`. The real effect ID uniqueness failures occurred after event and decision writes. Both rolled back the new conversation and all attempted records, returned a generic storage error with no exposed cause or stored IDs, and allowed a clean retry.
- **VERIFIED isolation:** Disposable PostgreSQL used loopback and tmpfs. The test removed the container. Image `postgres@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411`.
- **Remaining limits:** The persistence boundary consumes normalized, contract-validated inputs and does no FAQ selection, routing or sending. The prior [development-only advisories](../../STATE.md) remain open. The [PR checks](https://github.com/lukevforstman/worker-desk/pull/9/checks) provide the revision-pinned CI evidence. Independent ENG-04 acceptance remains pending, followed by Luke's decision.
