# Session receipt · Issue #15 adapter-to-core durable integration

- **Ticket / agent / time:** Issue #15 (`src/integration/` durable ingress composition) / Antigravity / 2026-12-09 22:45 CET (`Europe/Amsterdam`).
- **Repository + branch + base SHAs:** `lukevforstman/worker-desk`, local worktree `C:\Users\User\Desktop\digitalTalent4\worker-desk-issue-15`, branch `feat/issue-15-ingress-integration`.
  - Base `main`: `0008533ad35d0cf20ab6b115adda65afeb0301bd`
  - Merged reviewed PR #13 (`eng-02/slice-2-fixed-routing`): `602e2cbac70bee812ea558720b247eefe3cb0c79`
  - Merged reviewed PR #14 (`eng-01/synthetic-whatsapp-adapter`): `b671e1edc1bc66e7c775ad66129d58427e2d428f`
  - Both original PR branches remain intact and untouched.

## Implementation plan (written before code changes)

### What exists
1. **PR #14 (`src/adapter/meta/`):** `createMetaIngress` verifies raw-body HMAC signatures, preflights/normalizes Meta webhook batches into frozen `InboundEvent` + separate `Transcript`, passes `{ event, transcript }` to an injected `inboundSink`, and requires a valid `DurableReceipt` (`isValidReceipt`) before returning HTTP `200`. Currently tested only with an in-memory `FixtureStore`.
2. **PR #13 (`src/core/routing/`):** `routeInbound` deterministically maps `{ event, transcript, context, cards, now, nextId }` to either `{ kind: "persistable", input: PersistInput }` (`answer_faq` + pending FAQ reply, or `create_case` + case) or `{ kind: "decision_only", decision }` (`safety_route` / `handoff_human`).
3. **Slice 1 (`src/core/persistence/`):** `persistInbound(db, input, checkpoint?)` atomically commits event, decision, and effect in PostgreSQL and returns `PersistReceipt` (`{ status: "committed" | "replay", event_id, action_id, effect }`).

### What is missing
- A composition layer under `src/integration/` that wires `createMetaIngress`'s `inboundSink` through `routeInbound` into `persistInbound`, maps `PersistReceipt` + the event's scope fields (`dedupe_key`, `environment`, `inbox_id`, `worker_ref`, `conversation_id`) into `DurableReceipt`, and refuses to fabricate receipts for `decision_only` routes.
- Disposable PostgreSQL integration tests proving signed Meta webhook fixtures flow end-to-end from `createMetaIngress` through `routeInbound` to `persistInbound` with commit-before-200 and replay idempotency.

### Change plan
- **CREATE** `ops/sessions/2026-12-09-issue-15-ingress-integration.md` (this receipt).
- **CREATE** `src/integration/inbound-pipeline.ts` — `createDurableInboundSink` and `createIntegratedMetaIngress` (zero `any`, zero network calls, zero edits to PR #13, PR #14, frozen `contracts/`, or `fixtures/`).
- **CREATE** `src/integration/inbound-pipeline.integration.test.ts` — disposable PostgreSQL (`postgres:18.7-alpine`, loopback `127.0.0.1` + `tmpfs`) integration suite proving:
  1. Signed `01-inbound-payslip-question.json` in an established conversation commits exactly one pending FAQ reply (`FAQ-PAYSLIP-LOCATION` v1) and zero cases.
  2. Signed `02-inbound-missing-hours.json` commits exactly one restricted payroll case (`SUP-02`, `payroll`, `restricted`) and zero replies.
  3. HTTP `200` waits for the PostgreSQL `COMMIT` on both messages (verified via `after_effect` transaction gate + second `reader` connection).
  4. Replaying either signed message with fresh IDs returns HTTP `200`, `status: "replay"`, the original stored IDs, and zero duplicate rows.
  5. `decision_only` (`10-inbound-safety.json`) returns HTTP `500` (`invalid_receipt`) with zero DB writes; invalid signature returns HTTP `401` with zero DB writes.

### Proof plan
Run `git diff --check`, `npm run check`, `npm test`, `npm run test:baseline`, `npm run test:integration`, routing unit + PG tests, adapter TAP tests + I2 guard, and `node --test --test-reporter=tap "src/integration/**/*.test.ts"` with zero failures, zero skips, and zero todos.

## Execution results (`VERIFIED`, Node `v24.11.1`, Docker `29.10.1` `desktop-linux`)

| Command | Result |
| --- | --- |
| `git diff --check` | **PASS** |
| `npm run check` (`tsc --noEmit`) | **PASS** (0 errors) |
| `node --test --test-reporter=tap "src/integration/**/*.test.ts"` | **PASS 3/3** (0 fail, 0 skipped, 0 todo; disposable PG `postgres@sha256:4239b4ee...` loopback/tmpfs removed) |
| `npm test` | **PASS 21/21** (0 fail, 0 skipped, 0 todo) |
| `npm run test:baseline` | **PASS 15/15** (0 fail, 0 skipped, 0 todo) |
| `node --test --test-reporter=tap src/core/routing/routing.test.ts` | **PASS 9/9** (0 fail, 0 skipped, 0 todo) |
| `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` | **PASS 4/4** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` + I2 grep | **PASS 31/31** (I2 grep PASS, `# skipped 0`, `# todo 0`) |
| `npm run test:integration` | **PASS 29/29** (0 fail, 0 skipped, 0 todo; disposable PG removed) |

- **Files changed:** Created `src/integration/inbound-pipeline.ts`, `src/integration/inbound-pipeline.integration.test.ts`, and `ops/sessions/2026-12-09-issue-15-ingress-integration.md`. Zero edits to PR #13, PR #14, frozen `contracts/`, `fixtures/`, or `STATE.md`.
- **Still unverified / next task:** Fresh first-contact WhatsApp conversation from Luke's iPhone requires: (1) approved staging first-contact FAQ wording (`A1a`) and `environment: "staging"` card eligibility, (2) a reachable HTTP webhook server (`GET` `META_VERIFY_TOKEN` + raw-body `POST` to `createIntegratedMetaIngress`), and (3) an outbound WhatsApp Cloud API sender draining `pending` replies from PostgreSQL.
- **Review & merge:** Independent reviewer to assess this commit; Luke retains merge, deployment, and external messaging authority.
