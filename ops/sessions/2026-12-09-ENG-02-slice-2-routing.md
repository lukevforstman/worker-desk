# ENG-02 Slice 2 routing session

- **VERIFIED dispatch base:** `0008533ad35d0cf20ab6b115adda65afeb0301bd`, [main CI passed](https://github.com/lukevforstman/worker-desk/actions/runs/48213897655). [Owner authorization](https://github.com/lukevforstman/worker-desk/pull/12#issuecomment-7537774028) · [Notion decision](https://app.notion.com/p/43085cf96b7e815da620ffb9e98c2c51) · [Independent fixture PASS and Control Room readiness](https://github.com/lukevforstman/worker-desk/pull/12#issuecomment-7551637546).
- **Recorded before edits · 2026-12-09 14:01 CET:** Codex completed ENG-00 dispatch and assumed exclusive ENG-02 execution on `eng-02/slice-2-fixed-routing`. [Separate pinned releases](https://github.com/lukevforstman/worker-desk/pull/12#issuecomment-7551851815). ENG-01 fixture PASS carries forward to Claude Code, whose launch acknowledgment is separate. Independent ChatGPT ENG-04 retains acceptance. Luke merges.
- **CREATE:** Routing and colocated tests under `src/core/routing/` and this receipt. Use the approved fixture recipes for A1/A2, A5a–c/e, A6, A9, I5/I8 and the A3c/A3f seam. Hand shared CI registration to ENG-00 after implementation. Stop on a frozen contract or ownership conflict.

## Inputs and result

Read [AGENTS.md](../../AGENTS.md), [STATE.md](../../STATE.md), the [approved work order](../../docs/work-orders/ENG-02-slice-2-fixed-routing.md), [routing preflight](2026-12-09-ENG-02-slice-2-preflight.md), the referenced frozen action, case, reply and FAQ schemas, [FAQ cards](../../fixtures/faq-cards.json), Meta fixtures 01, 02 and 07–10, and the accepted Slice 1 persistence entry point, migration runner and test harness. The release comment, owner decision, Notion decision and baseline CI above record authorization.

Routing yields one matching FAQ reply intent or one matching case for persistence. The two decision-only branches carry no effect or receipt. Safety wins when both triggers match. The synthetic rule set covers the approved fixture intents, UTC card eligibility, redacted fallback and conservative identifier patterns.

| Author verification | Result |
| --- | --- |
| `git diff --check` and `npm run check` | Pass |
| `npm test` | 21 passed |
| `npm run test:baseline` | 15 passed |
| `node --test "src/core/routing/**/*.test.ts"` | 12 passed, including 4 disposable PostgreSQL cases |
| `npm run test:integration` | 29 Slice 1 results passed, including migration apply/down/reapply and A3c–g |

All suites reported zero skips. For each supported pair, an independent database connection saw the three committed records and matching IDs. Replay used fresh event, action and effect IDs with the same canonical key, returned the committed IDs and left row counts unchanged. The decision-only tests left rows unchanged. PostgreSQL used loopback and tmpfs with image digest `sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411`. Both suites removed their containers.

**Handoff:** ENG-00 reviews routing test discovery and registers the explicit command in shared CI. Independent ENG-04 executes the suite against the candidate revision. Existing CI discovers the Slice 1 suite. First-contact wording and integration, adapter composition, case plus acknowledgment, safety/handoff persistence and provider dispatch require separate work. The identifier patterns cover the synthetic fixture scope. Luke retains merge authority.

## PR #13 mixed-intent correction

- **Recorded before edits · 2026-12-09, 15:07 CET:** Luke authorized Codex to resume exclusive ENG-02 ownership from ENG-00 on `eng-02/slice-2-fixed-routing`. Verified a clean checkout and matching draft PR head `6deeaf4032e0d48b27c9d37680f11ef059d9cd17` over main `0008533ad35d0cf20ab6b115adda65afeb0301bd`. [Previous ENG-00 handoff](https://github.com/lukevforstman/worker-desk/pull/13#issuecomment-7553042401).
- **MODIFY:** `src/core/routing/routing.test.ts` to reproduce the I5 conflict in both sentence orders, then `src/core/routing/route.ts` to send mixed ordinary SUP-01, SUP-02 and SUP-04 intents to SUP-11 intake. Preserve A1, A2, A9 and the A5e/A6 decision-only priority. The routing files and this receipt are the owned paths for this correction. Stop on any contract or ownership conflict.
- **Review:** Separate ChatGPT ENG-04 owns the independent re-review. Luke retains merge authority. This correction requires no `STATE.md` writer.

**VERIFIED regression:** Before the route change, `node --test --test-reporter=tap src/core/routing/routing.test.ts` exited 1 with eight passes and one failure. The mixed-intent test reported `Expected values to be strictly equal: 'SUP-02' !== 'SUP-11'`. After the change, all nine tests passed. The new test covers FAQ plus pay dispute and pickup plus pay dispute in both orders. The existing single-intent and safety and human-request tests passed.

**VERIFIED checks:** `git diff --check` and `npm run check` passed. `npm test` passed 21 tests and `npm run test:baseline` passed 15. `npm run test:integration` passed 29 Slice 1 results. `node --test --test-reporter=tap src/core/routing/routing.integration.test.ts` passed four tests, including case and reply commit/replay and the decision-only boundary. Both disposable PostgreSQL containers used loopback and tmpfs and were removed. All final local suites had zero failures, skips and todos.

**Next owner:** ENG-04 independently reviews the correction at the exact candidate and CI run linked in the PR #13 discussion. The separate adapter composition and durable safety and human-handoff work remain outside this correction.
