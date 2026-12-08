# STATE

_Updated 2026-12-08 by Codex (ENG-00 Slice 1 readiness)._

**Phase:** P2 (pre-build preparation). PR #6 universal onboarding is merged. Luke approved [K02 requirements](docs/requirements.md) and conditionally authorized [ENG-02 Slice 1](docs/work-orders/ENG-02-slice-1-persistence.md). ENG-02 has not started.

**Last verified result:**
- VERIFIED: ENG-00b on Windows passed dependency install, typecheck, 21/21 repo tests and 15/15 baseline tests. PostgreSQL reached healthy on localhost, and the served v0.3 FAQ and payroll flows passed. Both services stopped and the PostgreSQL volume was retained. See [the local setup receipt](ops/sessions/2026-12-08-ENG-00b.md).
- VERIFIED: contract tests pass, 21/21 (`npm test`), typecheck clean (`npm run check`), Node 22.23.5.
- VERIFIED: the original v0.3 ZIP (SHA-256 04fb7840…3dcd) passes 15/15 with `node --test` in a fresh folder. The repo copy on `eng-00/baseline-v0.3` is byte-identical.
- VERIFIED: "Failed to fetch" reproduces when `index.html` is opened as a file (CORS on `file:///api/…`). Served at http://127.0.0.1:8787 the flows work. With the server stopped, the page cannot load. Luke's exact case is still UNKNOWN.

**Frozen:** `contracts/` v1.0 (inbound-event, conversation, case, reply, faq-card, action). Open items are listed in `contracts/states.md` section 7.

**Next smallest step:** Control Room assesses the [Slice 1 work order](docs/work-orders/ENG-02-slice-1-persistence.md), including the fixture and dependency plan. Pin the dispatch base and confirm exclusive ownership and independent review before implementation.

**Blocked on / waiting for:**
| What | Owner |
| --- | --- |
| Confirm the named Slice 1 executor, independent reviewer and dispatch base | Luke |
| Approve and verify the dependency setup and shared-file handoff | Luke and ENG-00 integrator |
| Assess and record Slice 1 readiness against the work order and pinned base | Control Room |
| Desk mock-ups approval (K06) before ENG-03 | Luke |
| Billing name for trial accounts | Luke |
| VPS speed/memory check for Qwen, and deployment approval | Luke, later |
| Meta test identity (ENG-01) | Luke, later |

**Acceptance records:** Luke approved A9 for missed pickup and A10 for the 24-hour reply window. [Slice 1 scenarios A3c–g](acceptance/acceptance-checklist.md#slice-1-persistence) are recorded and pending. The [Notion map](docs/wiki/07-notion-map.md) retains the older references. Real agency ownership, response promises, emergency routing and retention remain unresolved.
