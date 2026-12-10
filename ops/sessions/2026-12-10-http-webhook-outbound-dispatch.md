# Session receipt · HTTP webhook server & PostgreSQL outbound reply dispatch

- **Ticket / agent / time:** Full-system completion slice 1 (`http-webhook` + `outbound-dispatch`) / Antigravity / 2026-12-10 07:47 CET (`Europe/Amsterdam`).
- **Repository + branch + base SHA:** `lukevforstman/worker-desk`, branch `feat/http-webhook-outbound-dispatch`, base `main` `9d8f75477b0d98fdbc96dac432c49cbb013f12a3`.
- **Approved scope:** Owned `src/integration/` files + this receipt only. Zero changes to `package.json`, `contracts/`, `migrations/`, `src/adapter/meta/`, `src/core/`, or `STATE.md`.

## Change plan followed
- **CREATE** `src/integration/outbound-dispatch.ts` — `dispatchPendingReplies` (`FOR UPDATE SKIP LOCKED`, `pending -> sending -> accepted | failed | unknown`, never auto-resends `unknown` or revives `suppressed`) and `applyDeliveryStatus` (scoped `status_webhook` forward-only transitions `accepted -> sent -> delivered -> read` or `failed` with `error_code`).
- **CREATE** `src/integration/http-webhook.ts` — `createWebhookHttpServer` (`GET /health`, `GET /webhook` constant-time `hub.verify_token` challenge, bounded raw-body `POST /webhook` rejecting repeated signatures and delegating directly to `createIntegratedMetaIngress`).
- **CREATE** `src/integration/webhook-outbound.integration.test.ts` — disposable PostgreSQL (`postgres:18.7-alpine`, loopback `127.0.0.1` + `tmpfs`) + local `127.0.0.1:0` HTTP server integration suite proving `GET /webhook`, `A1`, `A5d`, `A7a` (restart survival), `A7b` (timeout -> `unknown`, never auto-resent), `A7c` (failed webhook -> `failed` with `error_code`), `A8c` (bad signature -> `401`), and HTTP pay-dispute/safety/replay flows.
- **CREATE** `ops/sessions/2026-12-10-http-webhook-outbound-dispatch.md` (this receipt).

## Commands run + real results (`VERIFIED`, Node `v24.11.1`, Docker `29.10.1` `desktop-linux`)

| Command | Result |
| --- | --- |
| `git diff --check` | **PASS** |
| `npm run check` (`tsc --noEmit`) | **PASS** (0 errors) |
| `node --test --test-reporter=tap src/integration/webhook-outbound.integration.test.ts` | **PASS 4/4** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap src/integration/inbound-pipeline.integration.test.ts` | **PASS 6/6** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `npm test` | **PASS 21/21** (0 fail, 0 skipped, 0 todo) |
| `npm run test:baseline` | **PASS 15/15** (0 fail, 0 skipped, 0 todo) |
| `node --test --test-reporter=tap src/core/routing/routing.test.ts` | **PASS 9/9** (0 fail, 0 skipped, 0 todo) |
| `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` | **PASS 4/4** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` | **PASS 31/31** (0 fail, 0 skipped, 0 todo) |
| `npm run test:integration` | **PASS 29/29** (0 fail, 0 skipped, 0 todo; disposable PG removed) |

- **Next owner + next smallest step:** ENG-04 independent review of `feat/http-webhook-outbound-dispatch`; ENG-00 to register `webhook-outbound.integration.test.ts` in CI; next engineering slice is Case Lifecycle + Takeover/Handback (`A2`/`A4a–d`/`A7d`/`A10`) + Staff HTTP API.
