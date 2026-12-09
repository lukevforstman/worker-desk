# STATE

_Updated 2026-12-09 by Codex (ENG-00 CI handoff)._

**Phase:** P2 (Slice 1 implemented, acceptance pending). Luke approved [K02 requirements](docs/requirements.md) and Control Room released [ENG-02 Slice 1](docs/work-orders/ENG-02-slice-1-persistence.md) against `90a0c6dba18790ec96e771fa8f4e8b071f08c681`. The implementation is in [draft PR #9](https://github.com/lukevforstman/worker-desk/pull/9).

**Last verified result:**
- VERIFIED: At PR #9 handoff head `2cfb00cb7a60afb6018900a7edefbf9989debc13`, disposable PostgreSQL passed migration apply/down/reapply and A3c–g locally with zero skips. See the [ENG-02 receipt](ops/sessions/2026-12-08-ENG-02-slice-1-persistence.md).
- VERIFIED: ENG-00b on Windows passed dependency install, typecheck, 21/21 repo tests and 15/15 baseline tests. PostgreSQL reached healthy on localhost, and the served v0.3 FAQ and payroll flows passed. Both services stopped and the PostgreSQL volume was retained. See [the local setup receipt](ops/sessions/2026-12-08-ENG-00b.md).
- VERIFIED: contract tests pass, 21/21 (`npm test`), typecheck clean (`npm run check`), Node 22.23.5.
- VERIFIED: the original v0.3 ZIP (SHA-256 04fb7840…3dcd) passes 15/15 with `node --test` in a fresh folder. The repo copy on `eng-00/baseline-v0.3` is byte-identical.
- VERIFIED: "Failed to fetch" reproduces when `index.html` is opened as a file (CORS on `file:///api/…`). Served at http://127.0.0.1:8787 the flows work. With the server stopped, the page cannot load. Luke's exact case is still UNKNOWN.

**Frozen:** `contracts/` v1.0 (inbound-event, conversation, case, reply, faq-card, action). Open items are listed in `contracts/states.md` section 7.

**Dispatch and next step:** Luke assigned Codex to execute ENG-02 Slice 1 and Claude Code to review it independently. ENG-02 editing is paused. Codex holds the sequential ENG-00 handoff for CI and state changes to PR #9. Control Room gave the implementation a conditional pass pending CI and independent acceptance. See the [handoff receipt](ops/sessions/2026-12-09-ENG-00-slice-1-ci-handoff.md). Claude Code reviews the CI-verified head, and Luke retains final approval and merge authority.

**Blocked on / waiting for:**
| What | Owner |
| --- | --- |
| Verify PostgreSQL integration CI on the PR #9 review head | ENG-00 |
| Independently review Slice 1 and its acceptance evidence on that head | Claude Code |
| Desk mock-ups approval (K06) before ENG-03 | Luke |
| Billing name for trial accounts | Luke |
| VPS speed/memory check for Qwen, and deployment approval | Luke, later |
| Meta test identity (ENG-01) | Luke, later |

**Acceptance records:** Luke approved A9 for missed pickup and A10 for the 24-hour reply window. [Slice 1 scenarios A3c–g](acceptance/acceptance-checklist.md#slice-1-persistence) passed locally on the handoff head. Independent acceptance remains pending. The [Notion map](docs/wiki/07-notion-map.md) retains the older references. Real agency ownership, response promises, emergency routing and retention remain unresolved.

**Open technical debt · Testcontainers development advisories:** Luke temporarily accepted the PR #8 development-only findings for isolated synthetic testing. The tooling audit reported seven moderate affected development entries based on four advisories and zero runtime findings. ENG-00 owns the unresolved debt. Before deployment, rerun the full and runtime-only audits on the candidate lockfile, assess compatible remediation, and record Luke's decision. [Tooling audit receipt](ops/sessions/2026-12-08-ENG-00-slice-1-tooling.md)
