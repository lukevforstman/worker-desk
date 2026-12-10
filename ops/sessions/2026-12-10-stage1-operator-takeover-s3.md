# Session receipt · Slice S3 Operator Claim & Conversation Takeover (`A4`, `A4a`, `A8d`)

- **Ticket / agent / time:** Slice S3 (`src/core/cases/takeover.ts`) / Antigravity / 2026-12-10 08:33 CET (`Europe/Amsterdam`).
- **Repository + branch + base SHA:** `lukevforstman/worker-desk`, stacked branch `feat/stage1-operator-takeover-s3` over corrected S2 `ec3c605d4d1fcf5e7d2850e647d7e17053cb2cc7`.
- **Preserved branches (untouched):** `feat/http-webhook-outbound-dispatch` (`71e71a5`), `feat/migration-0002-stage1-lifecycle` (`d1215af`), `feat/stage1-case-lifecycle-s2` (`ec3c605`).

## Delivered in S3
- **CREATE** `src/core/cases/takeover.ts`:
  - `claimCaseWithTakeover(db, cmd, checkpoint?)`: locks `persistence_conversations -> persistence_cases -> persistence_effects` in global deadlock-free order; enforces queue/scope RBAC (`forbidden`/`not_found`) and optimistic `expected_version` (`conflict`); claims open case (`open -> claimed`), flips `automation_state` from `auto -> human` (`automation_version + 1`), suppresses all `pending` FAQ replies in that conversation to terminal `suppressed` (`source: "core"`), protects already-`sending`, `accepted`, and non-FAQ (`acknowledgment`) replies untouched, and records redacted `case_claim` + `conversation_takeover` audit rows.
  - `claimFaqReplyAtSendBoundary(db, eventId, at)`: takeover-aware send-boundary guard following the same global lock order (`persistence_conversations -> persistence_effects`) for claim-vs-dispatch race proof.
- **CREATE** `src/core/cases/takeover-probe.ts` & `src/core/cases/takeover.integration.test.ts` (**3/3 PASS** on disposable PG + genuine OS child-process restart).

## Verification Results (`VERIFIED`, Node `v24.11.1`, Docker `29.10.1` `desktop-linux`)

| Command | Result |
| --- | --- |
| `git diff --check` & `npm run check` | **PASS** (0 errors) |
| `node --test --test-reporter=tap src/core/cases/takeover.integration.test.ts` | **PASS 3/3** (0 fail, 0 skipped, 0 todo; disposable PG removed) |
| `node --test --test-reporter=tap src/integration/stage1-pipeline.integration.test.ts` | **PASS 2/2** (disposable PG removed) |
| `node --test --test-reporter=tap src/core/cases/lifecycle.integration.test.ts` | **PASS 6/6** (disposable PG removed) |
| `node --test --test-reporter=tap src/core/persistence/migration-0002.integration.test.ts` | **PASS 4/4** (disposable PG removed) |
| `npm run test:integration` (Slice 1 PG) | **PASS 29/29** (disposable PG removed) |
| `npm test` (21) · `test:baseline` (15) · `routing.test.ts` (9) · `routing.integration.test.ts` (4) · `adapter` (31) · `inbound-pipeline` (6) | **ALL PASS (130/130 total)** |

## S4 Preparation · Explicit Handback & Reopen Races (`A4b–d`)
- **Owned files:** `src/core/cases/handback.ts`, `src/core/cases/handback.integration.test.ts` (`ENG-02`).
- **Contract:** `handbackToAuto(db, { conversation_id, expected_automation_version, scope, at })` locks `persistence_conversations -> persistence_cases` in global lock order: verifies `automation_state === "human"`, `automation_version === expected_automation_version`, authorized role, and `COUNT(*) = 0` unresolved cases (`state <> 'resolved'`); sets `automation_state = 'auto'`, `automation_version + 1`, and writes redacted `conversation_handback` audit row. Proves `A4b` (resolve + restart stays `human`; unresolved/stale/unauthorized handback rejected), `A4c` (authorized handback restores `auto` for future input only; suppressed/replayed work stays inert), and `A4d` (concurrent reopen blocks handback; repeated handback fails on stale version).
