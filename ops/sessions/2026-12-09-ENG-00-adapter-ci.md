# ENG-00 adapter CI handoff · PR #14

- **Assignment / writer / time:** ENG-00 CI integration / Codex / 2026-12-09, 14:42 CET (Europe/Amsterdam). [Control Room handoff](https://github.com/lukevforstman/worker-desk/pull/14#issuecomment-7552750619).
- **VERIFIED before edits:** Clean `eng-01/synthetic-whatsapp-adapter` at `0d8c36f73e4a5d2d92619466d5acbfce6bec4448` over base `0008533ad35d0cf20ab6b115adda65afeb0301bd`. Claude Code handed this candidate to ENG-00 for CI integration.
- **Scope:** SUP-01 and SUP-02 fixtures. Adapter portions of A3a, A3b, A3g, A5a, A5d and A8a–c, plus I2 and I9. MODIFY `.github/workflows/ci.yml` to discover the existing adapter suite explicitly. CREATE this receipt. Preserve existing checks. Stop if branch ownership or protected paths change unexpectedly.
- **Review:** Separate ChatGPT ENG-04 independently executes and reviews the resulting pinned candidate. The fixture sink exercises the adapter boundary. Durable safety and human-handoff cases remain separate integration work. Luke retains merge authority.

**VERIFIED local:** `git diff --check` passed. `node --test --test-reporter=tap "src/adapter/meta/**/*.test.ts"` passed 31/31 with zero failures, skips or todos. The existing GitHub `test` job runs that explicit adapter suite alongside the existing checks. Hosted PostgreSQL regression remains in the same job. [PR #14 evidence and handoff](https://github.com/lukevforstman/worker-desk/pull/14).
