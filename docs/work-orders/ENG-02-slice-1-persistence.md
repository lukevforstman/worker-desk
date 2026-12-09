# ENG-02 work order · Slice 1 persistence

**VERIFIED closure, 2026-12-09:** Slice 1 is implemented, tested, independently reviewed and owner approved. PR #9 merged at `94531e4f0470f60f8e72628c9d812472257ec5e9`. Review and CI details, including Luke's alternative acceptance procedure for Slice 1, are in the [closure receipt](../../ops/sessions/2026-12-09-ENG-00-slice-1-closure.md). The preflight table, readiness items and coverage statuses below preserve the original planning record.

**REPORTED original authorization, 2026-12-08 (Europe/Amsterdam):** Luke conditionally authorized Slice 1 after the requirements, acceptance criteria, exclusive assignment, dependencies and work order are recorded and the Control Room confirms readiness.

| Preflight item | Record |
| --- | --- |
| Objective | Persist a normalized event, its supplied decision and one case or reply intent atomically in PostgreSQL. Prove durable replay, rollback, concurrent duplicate handling and isolation with fictional data. |
| Scope IDs | SUP-01 and SUP-02 fixture inputs. Required Slice 1 acceptance A3c–g. A1, A2, A3a–b and A7a provide related test context. |
| Verified planning base | `lukevforstman/worker-desk@29bf681954171112008992a21ebf648ac3559f36`, the current main containing merged PR #6 when this order was prepared. |
| Assigned feature branch | `eng-02/slice-1-persistence`. Branch name reserved by this order. Create it from the dispatch base only after readiness. |
| Pinned dispatch base | **UNKNOWN until prerequisite PRs land.** Record the full main SHA containing this approved order and the approved dependency setup before creating the feature branch. The verified planning base is the reference for this review. |
| Exclusive execution owner | One ENG-02 executor designated by Luke at dispatch. The designation and branch handoff are pending. |
| Independent reviewer | One reviewer who did not author the slice, designated at dispatch. The Control Room provides the separate readiness assessment. Independent review is pending. |
| Owned implementation paths | `src/core/persistence/` for the persistence entry point, migration harness, normalized fixture builders and tests. `migrations/` for the matching numbered up/down SQL. |
| Shared-file exceptions | No root, CI, shared fixture, acceptance or contract write exceptions are granted to the ENG-02 executor. The executor records only its own session receipt under `ops/sessions/` per [AGENTS.md](../../AGENTS.md). Use the ownership handoffs below. |

Inputs: [approved K02](../requirements.md), [frozen states and invariants](../../contracts/states.md), [ADR-003](../adr/ADR-003-stack-hosting-login.md), and the [acceptance checklist](../../acceptance/acceptance-checklist.md#slice-1-persistence).

## Deliverable and transaction rules

1. Use Kysely and `pg` with PostgreSQL. Provide numbered up/down SQL and prove apply, down and reapply on a disposable empty test database. Use connection pooling and close resources after the test. The tests must not use a shared database or the retained ENG-00b volume.
2. Save an event, its supplied action record, and one supplied case or pending reply intent in a single transaction. Return committed IDs only after commit. Propagate a failed attempt without reporting success. Discard its uncommitted rows and permit retry using the same normalized event.
3. Enforce uniqueness in PostgreSQL for the canonical `dedupe_key` and reply `idempotency_key`. The latter follows `<source dedupe_key>:<reply kind>` for an automatic intent. Use transaction conflict handling or equivalent database serialization. Simultaneous duplicates must converge on the first committed result. A provisional insert or process-local check cannot establish durable success.
4. Persist the original IDs and outcome for replay. A re-delivery after a process restart or a lost commit response returns the existing result without reconstructing the decision, creating a case or enqueueing another intent.
5. Bind each conversation and returned result to environment, internal inbox and opaque worker reference. Validate cross-record ownership and foreign-key relationships on persistence and replay. Equal provider IDs in distinct authorized scopes must stay independent. A mismatched scope or worker must not see the original result, overwrite it, or attach a cross-scope case or reply.

Slice 1 stores the supplied fixture decision. Deterministic business routing, case commands and takeover, handback, dispatch, kill-switch enforcement, reply-window enforcement, staff auth, staff desk, and the ENG-01 adapter are outside this slice. No provider send path is required.

## Minimal normalized fixture interface

The interface below is a local harness boundary. It uses existing schema shapes without changing the frozen wire contracts.

```text
PersistFixtureInput
  event: normalized inbound-event v1.0
  decision: action v1.0 with source = rules and validation.result = accepted
  effect: one case v1.0 OR one pending reply v1.0

PersistResult
  committed | replay: persisted event, decision and effect IDs
  failure: no success receipt and no new committed partial result
```

- Start with `inbound-event.schema.json`. Provide `event_id`, canonical `dedupe_key`, `environment` (`local` or `staging`), fictional provider-account and inbox scope, `provider_message_id`, opaque `worker_ref`, `conversation_id`, required message metadata and fixture timestamps. Keep `text_ref` null or point to a fixture transcript. Use `signature_verified: true` only as the synthetic normalized input marker. This bypasses adapter setup in the suite while preserving the adapter's independent verification responsibility.
- The frozen event carries the provider phone-number ID inside `dedupe_key`, while `inbox_id` is the internal scope. Match the key's environment and message ID to the normalized fields and use the explicit fictional inbox mapping in the fixture. Add no raw phone-number field to the envelope.
- Set the action's `event_id` and `conversation_id` to the input's references. The case effect includes the event in `source_event_ids`. The reply effect uses the same `source_event_id` and conversation, links `action_id`, is `pending`, and has no provider-assigned outbound ID.
- Use fixture-derived approved-FAQ and payroll-case decisions with synthetic IDs and no free-text processing. Validate the existing envelopes. Include a second worker, a second configured inbox and a different normalized environment. Never derive new policy from the archived v0.3 demo.

## Acceptance and fixture coverage

IDs and ownership correspond to the [checklist](../../acceptance/acceptance-checklist.md#slice-1-persistence). The repo holds the source fixture payloads. Normalized builders and running DB tests are Slice 1 deliverables. The reviewer must confirm the fixture recipes or request any additional shared fixture data before dispatch.

| ID | Fixture and exercise | Measurable acceptance | Status |
| --- | --- | --- | --- |
| A3c | Derive the SUP-01 pending FAQ intent from [fixture 01](../../fixtures/meta/01-inbound-payslip-question.json) and SUP-02 case from [fixture 02](../../fixtures/meta/02-inbound-missing-hours.json). Exercise each committed effect separately. | Independent DB read sees exactly one new event, one decision and its single effect for each input, with consistent references. No provider calls. Success follows commit. | Pending |
| A3d | Run both effect variants with controlled faults after the event, decision and effect writes but before commit. Retry each with the same input. | Zero newly committed event, decision or effect rows after failure, and no success receipt. Each clean retry produces exactly one complete result. | Pending |
| A3e | Feed identical normalized input to two independent DB connections. Coordinate a barrier at persistence so both attempts contend for the same key. Exercise case and reply variants. | Exactly one complete committed result. Both successful receipts identify the same stored IDs. No duplicate case or reply. | Pending |
| A3f | Commit a fixture, lose or discard the success receipt, then stop the core. Start a new process and DB pool against the same disposable database and replay. | Original event, decision and effect IDs returned. Row counts unchanged, with the case or pending intent still available. | Pending |
| A3g | Use [fixture 03](../../fixtures/meta/03-inbound-batch-two-workers.json) for separate worker inputs. Reuse a synthetic provider message ID in a second authorized inbox and environment. Attempt a mismatched-reference replay and mismatched case or reply attachment. | Separate worker and environment/inbox scopes keep separate results. Invalid cross-scope references disclose no IDs and write nothing. Replay only returns IDs for the matching scope. | Pending |

The suite exercises the normal core persistence entry point against real local PostgreSQL. Its inputs are already normalized. It needs no ENG-01 code, provider credentials, raw signature validation or outbound HTTP. Run it from a clean checkout pinned to the full implementation SHA, keep evidence synthetic, and have the independent reviewer repeat it.

## Dependency and shared-file plan

**PROPOSED direct pins** checked against public npm version metadata on 2026-12-08. None was added to this documentation PR.

| Package | Exact pin | Scope | Declared license and compatibility evidence |
| --- | --- | --- | --- |
| [Kysely](https://registry.npmjs.org/kysely/0.29.9) | `0.29.9` | Runtime | MIT. Node >=22, ESM exports and types. Use the built-in PostgreSQL dialect. |
| [pg](https://registry.npmjs.org/pg/8.23.1) | `8.23.1` | Runtime | MIT. Node >=16, ESM entry, documented Node 24 and PostgreSQL support. The optional native driver is unnecessary. |
| [@types/pg](https://registry.npmjs.org/@types%2fpg/8.23.1) | `8.23.1` | Dev | MIT. Typed entry points for ESM and CommonJS. Match the selected driver under strict NodeNext. |
| [@testcontainers/postgresql](https://registry.npmjs.org/@testcontainers%2fpostgresql/12.2.2) | `12.2.2` | Dev | MIT. PostgreSQL module with declarations. It depends on `testcontainers` ^12.2.2, so the base library does not need a separate direct pin. |

**VERIFIED metadata:** [Testcontainers 12.2.2](https://registry.npmjs.org/testcontainers/12.2.2) declares MIT and Node >=22.22. Its declared ranges start at [undici 8.12.4](https://registry.npmjs.org/undici/8.12.4) (MIT, Node >=22.19) and [dockerode 5.0.1](https://registry.npmjs.org/dockerode/5.0.1) (Apache-2.0). The observed Node `v24.11.1` and the CI Node 24 selection meet those published floors. The current manifest still advertises >=22.18. The ENG-00 dependency change should align the supported engine range with ADR-003's Node 24, verify the resolved tree's engine and license metadata, and run a strict TypeScript compile and Docker/PostgreSQL smoke test with the actual lockfile. Full resolved-tree and runtime compatibility remain **UNKNOWN** until that check. [Node-postgres compatibility](https://node-postgres.com/#version-compatibility) · [Testcontainers PostgreSQL](https://node.testcontainers.org/modules/postgresql/) · [Docker runtime](https://node.testcontainers.org/supported-container-runtimes/)

Use the existing image tag `postgres:18.7-alpine` for the disposable test container and record the resolved image digest with the test receipt. No new hosted service, ORM, migration dependency or test framework is required. PostgreSQL startup or migration failure must fail the suite.

| Paths | Owner and required action |
| --- | --- |
| `package.json`, `package-lock.json` | ENG-00 integrator owns exact dependency pins, resolved-tree license review, Node engine alignment and the integration script. Requires a separate approval before editing. |
| `.github/workflows/ci.yml` | ENG-00 integrator owns the required DB invocation in the existing `test` job. Activate it when the real suite exists, as part of the reviewed integration of Slice 1. Until then the preparation PR's green CI covers only existing tests. |
| `tsconfig.json` | ENG-00 integrator owns this file. `src` is already included, so the planned TypeScript test path is typechecked without a config edit. |
| `fixtures/`, `contracts/`, `STATE.md`, `acceptance/` | Shared source inputs and governance records. The ENG-00 integrator owns shared fixtures, contracts and authorized state updates. ENG-04 owns the integrated acceptance records. Slice 1 uses the listed fixtures read-only and stages its local test builders in its owned directory. |

### Test discovery and CI handoff

**VERIFIED:** The existing `npm test` command matches `test/**/*.test.ts` and does not discover files in `src/core/`. A disposable Node 24.11.1 TypeScript probe confirmed that the explicit entry below runs a core-path test and fails when the entry is missing. This is discovery evidence only.

```text
package.json scripts.test:integration = node --test src/core/persistence/slice-1.integration.test.ts
CI test job: add a local Docker server availability check, then run npm run test:integration
```

Keep the existing `npm ci`, typecheck, contract tests and baseline tests. In the approved tooling preparation, ENG-00 can pin the dependencies and register the script while CI still runs the existing checks. After the real suite exists, activate the required CI step through an authorized, sequential branch handoff to ENG-00. The ENG-02 executor retains no root or workflow write access. Run `npm run test:integration` locally and in CI on the review candidate. The entry must execute A3c–g with no silent skips or continue-on-error. The reviewer verifies all five IDs and zero skips in the CI log. [Node 24 test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)

## Definition of Ready and handoff

- [x] Luke's K02 approval recorded. Frozen v1.0 inputs, A9/A10 reconciliation and measurable A3c–g scenarios documented.
- [x] Reviewed base, proposed feature branch, owned paths, fixture recipes and stop conditions documented.
- [ ] Luke confirms the actual exclusive executor and independent reviewer, accepts this order, and confirms any later shared-file handoff.
- [ ] ENG-00 obtains approval and verifies the dependency setup, actual lockfile and target Node/PostgreSQL smoke checks. Confirm the test-discovery/CI activation plan and any required shared fixtures.
- [ ] Pin the full implementation base from main after approved prerequisites land. Record Control Room readiness against that exact base and work order.

Stop on a contract mismatch, scope conflict, failed prerequisite, or unavailable fixture. Flag it to the ENG-00 integrator and Control Room before changing behavior. For the future Slice 1 PR, record the base/head, migration apply/down/reapply observations, local and CI test commands and results, isolation evidence, and the independent review. Luke makes the merge decision.
