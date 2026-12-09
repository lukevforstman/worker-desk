# ENG-00 adapter CI handoff · PR #14

- **Assignment / writer / time:** ENG-00 CI integration / Codex / 2026-12-09, 14:42 CET (Europe/Amsterdam). [Control Room handoff](https://github.com/lukevforstman/worker-desk/pull/14#issuecomment-7552750619).
- **VERIFIED before edits:** Clean `eng-01/synthetic-whatsapp-adapter` at `0d8c36f73e4a5d2d92619466d5acbfce6bec4448` over base `0008533ad35d0cf20ab6b115adda65afeb0301bd`. Claude Code handed this candidate to ENG-00 for CI integration.
- **Scope:** SUP-01 and SUP-02 fixtures. Adapter portions of A3a, A3b, A3g, A5a, A5d and A8a–c, plus I2 and I9. MODIFY `.github/workflows/ci.yml` to discover the existing adapter suite explicitly. CREATE this receipt. Preserve existing checks. Stop if branch ownership or protected paths change unexpectedly.
- **Review:** Separate ChatGPT ENG-04 independently executes and reviews the resulting pinned candidate. The fixture sink exercises the adapter boundary. Durable safety and human-handoff cases remain separate integration work. Luke retains merge authority.

**VERIFIED local:** `git diff --check` passed. `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` passed 31/31 with zero failures, skips or todos. The existing GitHub `test` job runs that explicit adapter suite alongside the existing checks. Hosted PostgreSQL regression remains in the same job. [PR #14 evidence and handoff](https://github.com/lukevforstman/worker-desk/pull/14).

## PR #14 receipt-timing CI correction

- **Recorded before edits · 2026-12-09, 15:10 CET:** After pushing the separate ENG-02 routing correction, Codex resumed exclusive ENG-00 CI ownership under Luke's correction instruction and the existing [ENG-01 to ENG-00 handoff](https://github.com/lukevforstman/worker-desk/pull/14#issuecomment-7552750619). Verified a clean `eng-01/synthetic-whatsapp-adapter` checkout at draft head `2380a99591139fee14b4d9ac07e5e872f75394c1` over main `0008533ad35d0cf20ab6b115adda65afeb0301bd`.
- **MODIFY:** `.github/workflows/ci.yml` and this receipt only. Require a passing TAP result for the adapter's I2 receipt-timing test for SUP-01/SUP-02 and the A3b adapter boundary. Preserve the existing checks. Prove the guard fails with that one test omitted in a disposable copy and passes with the intact suite. Stop on any contract or ownership conflict.
- **Review:** Separate ChatGPT ENG-04 independently reviews the corrected candidate. Luke retains merge authority. This correction requires no `STATE.md` writer.

**VERIFIED omission control:** Extracted the corrected adapter step verbatim from `.github/workflows/ci.yml` and ran it in Git Bash in a disposable checkout of the prior head. With only `I2 — HTTP 200 waits for the final valid durable receipt` removed, all 30 remaining tests passed and the step exited 1 with `Missing passing adapter test: I2 — HTTP 200 waits for the final valid durable receipt`.

**VERIFIED intact control:** Restored the test file byte-for-byte and reran the same step. It recorded the required I2 test as passing and exited 0 after 31 passes, zero failures, skips and todos. `git diff --check` and `npm run check` passed locally. `npm test` passed 21 tests and `npm run test:baseline` passed 15.

**Next owner:** ENG-04 independently reviews the exact corrected revision and hosted CI evidence in the PR #14 discussion. This evidence covers synthetic adapter receipts at the injected sink and leaves durable adapter-to-core composition to its separate order.
