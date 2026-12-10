# Session receipt · Slice S1 Migration 0002 (Stage 1 lifecycle schema)

- **Ticket / agent / time:** Slice S1 (`migrations/0002_stage1_lifecycle`) / Antigravity / 2026-12-10 08:11 CET (`Europe/Amsterdam`).
- **Repository + branch + base SHA:** `lukevforstman/worker-desk`, branch `feat/migration-0002-stage1-lifecycle`, base `main` `9d8f75477b0d98fdbc96dac432c49cbb013f12a3`.
- **Owner approval:** Luke approved Migration 0002 Rev 3 design (`migration-0002-rev3-and-plan.md`).
- **Preserved branch:** `feat/http-webhook-outbound-dispatch` @ `71e71a5de7dce636fce5b48d6a14d047cfc23f70` untouched.

## Change plan followed
- **CREATE** `migrations/0002_stage1_lifecycle.up.sql` — fail-closed duplicate-case preflight (no system auto-resolution), 4 additive `persistence_conversations` columns (`automation_state`, `automation_version`, `first_contact_disclosed_at`, `last_inbound_at`), composite `(event_id, kind)` PK on `persistence_effects`, `persistence_cases` (complete 4-column FK + 5-column scope UNIQUE), `persistence_case_events` (dual 5-column composite FKs enforcing worker/conversation/inbox/environment isolation at the database layer), deterministic `0001` backfill, `idx_cases_open_convergence`, `persistence_controls`, and `persistence_audit_log`.
- **CREATE** `migrations/0002_stage1_lifecycle.down.sql` — fail-closed transactional rollback with all 7 non-reconstructible state preflight guards before any `DROP`/`ALTER`.
- **MODIFY** `src/core/persistence/database.ts` — Kysely types for all `0002` tables/columns (100% backward-compatible with `0001` inserts via `Generated<>`) and `migrateStage1Lifecycle`.
- **CREATE** `src/core/persistence/migration-0002.integration.test.ts` — disposable PostgreSQL (`postgres:18.7-alpine`, loopback + `tmpfs`) suite proving up/backfill/down/reapply, up-migration duplicate conflict abort, all 7 rollback preflight guards, and PostgreSQL FK rejection (`23503`) of cross-worker, cross-conversation, cross-inbox, and cross-environment `persistence_case_events` links.
- **CREATE** `ops/sessions/2026-12-10-migration-0002-slice-s1.md` (this receipt).

## Commands run + real results (`VERIFIED`, Node `v24.11.1`, Docker `29.10.1` `desktop-linux`)

| Command | Result |
| --- | --- |
| `git diff --check` & `npm run check` | **PASS** (0 errors) |
| `node --test --test-reporter=tap src/core/persistence/migration-0002.integration.test.ts` | **PASS 4/4** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `npm run test:integration` (Slice 1 PG) | **PASS 29/29** (disposable PG removed) |
| `npm test` | **PASS 21/21** |
| `npm run test:baseline` | **PASS 15/15** |
| `node --test --test-reporter=tap src/core/routing/routing.test.ts` | **PASS 9/9** |
| `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` | **PASS 4/4** (disposable PG removed) |
| `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` | **PASS 31/31** |
| `node --test --test-reporter=tap src/integration/inbound-pipeline.integration.test.ts` | **PASS 6/6** (disposable PG removed) |

- **Next owner + next smallest step:** ENG-04 independent verification of `feat/migration-0002-stage1-lifecycle`; ENG-00 to open draft PR and register `migration-0002.integration.test.ts` in CI; next slice is **S2** (Case Lifecycle, `A2a` convergence & atomic case+ack).
