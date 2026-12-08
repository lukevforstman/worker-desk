# STATE

_Updated 2026-12-08 by Codex (assigned ENG-00 execution owner)._

**Phase:** P2 (pre-build preparation). PRs #1–#3 merged the baseline, contracts v1.0 and wiki. PR #4 recorded the fixture implementation gate and PR #5 recorded the ENG-00b local checks. Luke's 11 answers are in ADR-002 and ADR-003.

**Last verified result:**
- VERIFIED: ENG-00b on Windows passed dependency install, typecheck, 21/21 repo tests and 15/15 baseline tests. PostgreSQL reached healthy on localhost, and the served v0.3 FAQ and payroll flows passed. Both services stopped and the PostgreSQL volume was retained. See [the local setup receipt](ops/sessions/2026-12-08-ENG-00b.md).
- VERIFIED: contract tests pass, 21/21 (`npm test`), typecheck clean (`npm run check`), Node 22.23.5.
- VERIFIED: the original v0.3 ZIP (SHA-256 04fb7840…3dcd) passes 15/15 with `node --test` in a fresh folder. The repo copy on `eng-00/baseline-v0.3` is byte-identical.
- VERIFIED: "Failed to fetch" reproduces when `index.html` is opened as a file (CORS on `file:///api/…`). Served at http://127.0.0.1:8787 the flows work. With the server stopped, the page cannot load. Luke's exact case is still UNKNOWN.

**Frozen:** `contracts/` v1.0 (inbound-event, conversation, case, reply, faq-card, action). Open items are listed in `contracts/states.md` section 7.

**Next smallest step:** Review the universal onboarding changes in PR #6 independently. Luke reviews the K02 requirements and proposed ENG-02 work order. The [fixture implementation gate](docs/wiki/06-roadmap.md#fixture-implementation-gate) controls when engineering work may start.

**Blocked on / waiting for:**
| What | Owner |
| --- | --- |
| Approve requirements (K02) | Luke |
| Authorize the ENG-02 work order after its owned paths, fixtures and acceptance criteria are confirmed | Luke |
| Assess and record ENG-02 readiness against the approved work order | Control Room |
| Desk mock-ups approval (K06) before ENG-03 | Luke |
| Billing name for trial accounts | Luke |
| VPS speed/memory check for Qwen, and deployment approval | Luke, later |
| Meta test identity (ENG-01) | Luke, later |

**Open conflicts:** The [Notion map](docs/wiki/07-notion-map.md) records superseded text and the conflicting A9 references for missed pickup and the 24-hour window. The K02 draft preserves missed pickup as A9 and proposes A10 for the window. Notion corrections require separate authorization.
