# Session receipt · ENG-00 Slice 1 CI handoff

- **Assignment / writer / time:** ENG-00 CI integration for ENG-02 Slice 1 / Codex / 2026-12-09 00:13 CET. SUP-01 and SUP-02 synthetic inputs. CI must verify migration apply/down/reapply and A3c–g.
- **Repo / branch:** `lukevforstman/worker-desk` · `eng-02/slice-1-persistence`. PR #9 base `90a0c6dba18790ec96e771fa8f4e8b071f08c681`. Verified clean handoff head `2cfb00cb7a60afb6018900a7edefbf9989debc13`.
- **REPORTED authorization:** Luke authorized the sequential handoff. ENG-02 editing is paused and Codex now executes only the authorized ENG-00 CI and documentation changes. Control Room inspected the handoff head and gave a conditional pass pending CI integration and independent acceptance.
- **Approved scope:** MODIFY `.github/workflows/ci.yml` and `STATE.md`. CREATE this receipt. Preserve implementation, package manifests, fixtures, and frozen contracts. Claude Code remains the independent reviewer. Luke retains merge authority.
- **Status at handoff:** Slice 1 implementation and its local PostgreSQL evidence exist on [PR #9](https://github.com/lukevforstman/worker-desk/pull/9). Independent acceptance is pending. See the [ENG-02 receipt](2026-12-08-ENG-02-slice-1-persistence.md).

## Changes and evidence

- **VERIFIED scope:** Only the existing GitHub Actions workflow, shared state and this receipt are in the ENG-00 change. The persistence implementation, migrations, frozen contracts, fixtures, and package files match the handoff head.
- **VERIFIED local checks:** `git diff --check` and `npm run check` passed. `npm test` passed 21/21 and `npm run test:baseline` passed 15/15, both with zero skips.
- **VERIFIED local PostgreSQL:** `npm run test:integration` ran under the TAP reporter. Migration 0001 applied, rolled down and reapplied. A3c (atomic writes), A3d (six rollbacks and retries), A3e (concurrent duplicates), A3f (restart replay) and A3g (scope isolation) passed. TAP reported 6 passed, 0 failed, 0 skipped and 0 todo. The disposable container used loopback and tmpfs and was removed. Its image was `postgres@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411`.
- **CI gate:** The existing `test` job verifies a local Linux Docker server, preserves dependency install and existing tests, and requires passing TAP entries for migration 0001 and all five Slice 1 scenarios, with zero skips or todos. GitHub run evidence is tracked on [PR #9](https://github.com/lukevforstman/worker-desk/pull/9/checks).
- **REPORTED owner exception:** Luke temporarily accepted the PR #8 development-only findings for isolated synthetic testing. [STATE.md](../../STATE.md) records unresolved debt owned by ENG-00, with reassessment before deployment. The [tooling receipt](2026-12-08-ENG-00-slice-1-tooling.md) contains the original audit evidence.
- **Handoff:** Codex stops after verifying CI on the review revision. Claude Code independently reviews the implementation and acceptance evidence. Luke retains final approval and merge authority.
