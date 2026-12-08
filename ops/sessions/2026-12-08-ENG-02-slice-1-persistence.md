# Session receipt · ENG-02 Slice 1 persistence

- **Ticket / executor / time:** ENG-02 Slice 1 / Codex / 2026-12-08 23:49 CET (Europe/Amsterdam). SUP-01 and SUP-02 synthetic inputs. Acceptance IDs A3c–g.
- **Repo / branch / base:** `lukevforstman/worker-desk` · `eng-02/slice-1-persistence` · approved and checked out at `90a0c6dba18790ec96e771fa8f4e8b071f08c681`. The branch was created from the clean pinned base.
- **REPORTED release:** Control Room declared READY against the exact base above and released Luke's conditional Slice 1 authorization. Codex is the exclusive executor, Claude Code is the independent reviewer, and Luke retains final approval and merge authority.
- **Authorized scope:** [Canonical Slice 1 work order](../../docs/work-orders/ENG-02-slice-1-persistence.md). Owned paths are `src/core/persistence/`, `migrations/`, and this receipt. ENG-00 owns manifests, CI and canonical project records, including any authorized `STATE.md` update.
- **VERIFIED prerequisites:** PR #8 is merged at Luke's accepted revision and its tree matches the pinned base. Node 24, the installed tooling, the local PostgreSQL image digest, frozen v1.0 contracts and fictional source fixtures 01–03 were checked in Phase A. The existing contract suite passed 21/21. Those checks do not constitute A3c–g evidence.
- **REPORTED · Fixture-recipe review, 2026-12-09 CET:** Control Room received and accepted Claude Code's conditional pass with no blocking deficiencies, and released Phase B against the same approved base. Independent implementation review remains with Claude Code.

## Binding fixture review conditions

1. A3e and A3f use fresh event, action and effect IDs with the same canonical key. Exercise both case and reply races, replay with a different supplied decision, and restart in a genuinely separate process with a new pool.
2. A3d faults after the event, decision and effect writes for both effect variants. All six attempts must reject without partial rows and succeed exactly once on clean retry.
3. A3g varies inbox and environment independently. Check mismatched worker and scope references, cross-scope conversation attachment, wrong reply source and action IDs, and inconsistent action event and conversation references. Rejections disclose no IDs and write nothing.
4. A3c uses the exact FAQ-PAYSLIP-LOCATION v1/en text and reference from `fixtures/faq-cards.json`. Use a second fictional numeric inbox mapping distinct from `100000000000999`.
5. Bind environment in the database, preserve frozen envelopes, use case effects for staging, and persist exactly one supplied effect per event.

## Proposed security-debt entry for the authorized ENG-00 writer

**REPORTED:** Luke temporarily accepted the PR #8 development-only findings for isolated synthetic testing. **PROPOSED:** Keep an open ENG-00 technical-debt entry for the Testcontainers chain. The tooling audit reported seven moderate affected development entries based on four underlying advisories and zero runtime findings. Reassess the full and runtime-only audits on the candidate lockfile before deployment, evaluate compatible remediation, and record Luke's decision. See the [tooling receipt](2026-12-08-ENG-00-slice-1-tooling.md) for advisory references.

## Change plan

- CREATE numbered reversible PostgreSQL migrations, the normalized persistence entry point, and the disposable PostgreSQL integration suite in the owned paths.
- Verify A3c–g and migration apply/down/reapply in an isolated database with disposable storage. Run the existing tests and the registered integration command.
- Return one revision-pinned implementation PR, then request the sequential ENG-00 handoff for CI integration. Claude Code performs independent review. Luke makes the approval and merge decision.

## Implementation and verification · 2026-12-09 CET

**VERIFIED ·** Tested code commit `dcf81adf46083c550546e128e8b069656243e90e` on approved base `90a0c6dba18790ec96e771fa8f4e8b071f08c681`. The only concurrent work-tree change at test time was this receipt.

| Changed path | Responsibility |
| --- | --- |
| `migrations/0001_slice_1_persistence.up.sql` | Scoped inbox and conversation tables, unique dedupe and idempotency keys, and foreign keys for event, decision and single effect. |
| `migrations/0001_slice_1_persistence.down.sql` | Reversal in dependency order. |
| `src/core/persistence/database.ts` | Kysely and pg pool and transactional numbered SQL runner. |
| `src/core/persistence/persist.ts` | Atomic persistence, original-ID replay, scope/reference validation and redacted errors. |
| `src/core/persistence/slice-1-fixtures.ts` | Frozen-schema-validated fictional inputs, exact FAQ card and authorized synthetic inbox mappings. |
| `src/core/persistence/replay-probe.ts` | Separate Node process and pg pool for lost-receipt and restart testing. |
| `src/core/persistence/slice-1.integration.test.ts` | Disposable PostgreSQL migration and A3c–g acceptance suite. |
| This receipt | Authorization, evidence and handoff. |

| Command or scenario | Observed result |
| --- | --- |
| `git diff --check` and `git diff --check origin/main...HEAD` | VERIFIED PASS. Protected paths, including contracts, fixtures, package files and CI, are unchanged. |
| `npm run check` | VERIFIED PASS. |
| `npm test` | VERIFIED PASS: 21/21. |
| `npm run test:baseline` | VERIFIED PASS: 15/15. The existing SQLite experimental warning was emitted. |
| `npm run test:integration` | VERIFIED PASS: 6/6, zero skips. Used the local Docker CLI and the loopback host override for Testcontainers. |
| Migration 0001 | VERIFIED: applied to an empty PostgreSQL 18.7 database, rolled down with all five tables absent, and reapplied before the persistence tests. |
| A3c | VERIFIED: independent reader observed zero uncommitted rows, then one event, its linking decision and exactly one supplied effect for each case and FAQ variant. FAQ text and reference matched the approved v1/en fixture. |
| A3d | VERIFIED: all six post-write faults rejected and left no partial rows, including conversation bindings. Each clean retry committed once. Fresh-ID replay returned the committed result. |
| A3e | VERIFIED: two independent backend connections met at the insert barrier with distinct event, action and effect IDs. Each case and reply race produced one committed outcome and one replay of the winner's IDs. |
| A3f | VERIFIED: discarded the first process's receipt, then supplied fresh IDs and the other decision/effect variant from a new Node process and pg pool. Both original case and reply outcomes survived with their original IDs. |
| A3g | VERIFIED: separate worker, local inbox and staging cases committed in isolation. Eleven corrupted fixtures rejected with redacted errors, no returned IDs and identical before/after persisted state. |
| Container and cleanup | VERIFIED: loopback-only disposable PostgreSQL with tmpfs only. Observed digest `postgres@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411`. Closed all pools and verified container removal. |

**Boundary:** The persistence API takes normalized, contract-validated inputs, checks their internal references and verifies configured inbox and conversation scope. It stores one supplied outcome and uses no provider adapter or routing decisions.

**Next owner:** Request a sequential handoff to the authorized ENG-00 integrator to activate `npm run test:integration` in CI on this PR. ENG-00 also owns canonical persistence of the open security-debt entry above. Obtain the integration CI evidence on the resulting head before Claude Code's final independent review and Luke's decision.
