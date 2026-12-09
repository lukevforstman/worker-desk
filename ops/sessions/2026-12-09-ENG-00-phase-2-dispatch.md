# Session receipt · ENG-00 Phase 2 dispatch preparation

- **Assignment / writer / time:** ENG-00 Phase 2 canonical baseline, ownership and preflight / Codex / 2026-12-09, 01:56 CET (Europe/Amsterdam). Repository `lukevforstman/worker-desk`, documentation branch `eng-00/phase-2-dispatch`.
- **Authorized scope:** MODIFY `STATE.md`, CREATE this receipt and the three preparation receipts, record the owner decision in Notion, and coordinate main with ENG-04. Codex is the exclusive ENG-00 writer in this session. Future assignment ownership is separate. Feature edits, acceptance checklist edits, merging and live services are outside this session.
- **REPORTED owner authorization:** [PR #10 owner approval](https://github.com/lukevforstman/worker-desk/pull/10#issuecomment-7535924067) pins approved work orders and conditional designations. Luke retains merge and release authority. Control Room provides readiness assessment.

## Verified revision and main CI

| Evidence | Verified result |
| --- | --- |
| PR #10 approved head | `b7463dd95a218c8c1d2cd98c5e1bdd46f6231d9c` |
| PR #10 actual merge and current main candidate | `a6ce4c973223b88e3708a18b9a12b37205a8d459`. The two parents are the earlier main `94531e4f0470f60f8e72628c9d812472257ec5e9` and the approved head. |
| Tree comparison | Both trees are `8bbfbb5a6901fb1cf0c7f3dcc2c49bd683f7af1a`. `git diff --exit-code` returned an empty diff between the approved head and merge. |
| Main CI | Install, typecheck, 21 repo tests, 15 baseline tests and 29 PostgreSQL results passed with zero PostgreSQL failures, skips or todos. Migration 0001 apply/down/reapply and A3c–g passed. The log shows container removal. [Main CI](https://github.com/lukevforstman/worker-desk/actions/runs/48199589893) · [PostgreSQL job log](https://github.com/lukevforstman/worker-desk/actions/runs/48199589893/job/147948173235#step:9:1) |
| Branch preflight | None of the three proposed implementation/design branches existed locally or on origin at preflight. |
| PR #11 baseline coordination | ENG-04 owns final preparation at head `bd52304361b4764eb7fd4c345ea8148d4cbeb612`. Its patch is checklist-only. ENG-00 asked ENG-04 to relay Luke's merge SHA, resulting main and CI. If main changes before release, verify the approved work orders, frozen contracts and code, verify that main's CI and re-pin readiness to the new SHA. [Coordination comment](https://github.com/lukevforstman/worker-desk/pull/11#issuecomment-7536470093) |

## Approved behavior and readiness records

| Track | Owner and outstanding gates |
| --- | --- |
| ENG-02 fixed routing | **REPORTED:** Codex is the conditional exclusive executor. The independent reviewer must confirm the recipes and Control Room must release the implementation base. The approved rules include inclusive UTC FAQ dates, deterministic fallback, sensitive identifier protection and both accepted Slice 1 persistence pairs. Safety/handoff remain decision-only. [Fixture-review package and preflight](2026-12-09-ENG-02-slice-2-preflight.md) |
| ENG-01 synthetic adapter | **PROPOSED:** A dedicated Claude Code session as executor, subject to Luke's confirmation and the session's acknowledgment. Independent reviewer and readiness are pending. Approved behaviors include raw-body HMAC, authorized scopes, BSUID, the 1,000-candidate POST limit, durable receipt validation and retry with original keys. [Adapter preflight](2026-12-09-ENG-01-synthetic-adapter-preflight.md) |
| ENG-03 desktop design and K06 | **PROPOSED:** A dedicated Antigravity session as design executor, subject to Luke's confirmation and the session's acknowledgment. Independent design reviewer and readiness are pending. Scope is a clickable bilingual design pack. Luke must approve its pinned revision to satisfy K06. [Design preflight](2026-12-09-ENG-03-k06-design-preflight.md) |

**VERIFIED owner record:** [Notion decision record](https://app.notion.com/p/43085cf96b7e815da620ffb9e98c2c51) records the verified merge, approved rules and conditional authorizations. With one feature executor, ENG-02 starts first. With two exclusive executors and both releases, ENG-01 can run in parallel. Codex needs a sequential ENG-00 to ENG-02 handoff after release.

The existing Slice 1-only runtime exception, development-only security debt, and unresolved real agency policies carry forward. [Slice 1 closure receipt](2026-12-09-ENG-00-slice-1-closure.md)

**VERIFIED preparation checks:** `git diff --check`, the relative Markdown link paths and `npm run check` passed. The acceptance checklist, approved work orders, frozen contracts, shared fixtures, application code, manifests and CI match the verified PR #10 merge. The fixture package defines future tests for independent review.

**Stop:** All three assignments remain gated. The independent review and final implementation SHA, actual ENG-01 and ENG-03 designations, and Control Room readiness remain to be recorded. Integrated Stage 1 acceptance and deployment readiness remain open.
