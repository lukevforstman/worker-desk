# ENG-00 routing CI handoff · PR #13

- **Assignment / writer / time:** ENG-00 CI integration / Codex / 2026-12-09, 14:40 CET (Europe/Amsterdam). [Control Room handoff](https://github.com/lukevforstman/worker-desk/pull/13#issuecomment-7552788307).
- **VERIFIED before edits:** Clean `eng-02/slice-2-fixed-routing` at `bdcc9db4ce84d7aefdd2254341400acafb93c424` over base `0008533ad35d0cf20ab6b115adda65afeb0301bd`. Codex has finished ENG-02 candidate edits and takes sequential ENG-00 CI ownership.
- **Scope:** SUP-01, SUP-02, SUP-04, SUP-05, SUP-10, SUP-11, SUP-12 fixture behavior. A1/A2, A5a–c/e, A6, A9, I5/I8 and the A3c/A3f seam. MODIFY `.github/workflows/ci.yml` to invoke both existing routing test files explicitly. CREATE this receipt. Preserve Slice 1 and all other checks. Stop if branch ownership or protected paths change unexpectedly.
- **Review:** Separate ChatGPT ENG-04 independently executes and reviews the resulting pinned candidate. Luke retains merge authority.

**VERIFIED local:** `git diff --check` passed. `node --test --test-reporter=tap src/core/routing/routing.test.ts` passed 8/8. The same command for `routing.integration.test.ts` passed 4/4 with zero failures, skips or todos across both files. The PostgreSQL suite exercised both commit/replay pairs and removed its temporary loopback and tmpfs container.

The existing GitHub `test` job adds an explicit invocation and TAP check for each file after the Slice 1 regression step. Hosted evidence for the resulting head is recorded in the [PR #13 discussion](https://github.com/lukevforstman/worker-desk/pull/13).
