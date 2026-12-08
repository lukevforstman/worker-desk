# STATE

_Updated 2026-12-08 19:20 CET by Claude (ENG-00 integrator)._

**Phase:** P1 → P2. ENG-00 contract freeze is on PR. Luke's 11 answers are recorded in ADR-002 and ADR-003.

**Last verified result:**
- VERIFIED: ENG-00b on Windows passed dependency install, typecheck, 21/21 repo tests and 15/15 baseline tests. PostgreSQL reached healthy on localhost, and the served v0.3 FAQ and payroll flows passed. Both services stopped and the PostgreSQL volume was retained. See [the local setup receipt](ops/sessions/2026-12-08-ENG-00b.md).
- VERIFIED: contract tests pass, 21/21 (`npm test`), typecheck clean (`npm run check`), Node 22.23.5.
- VERIFIED: the original v0.3 ZIP (SHA-256 04fb7840…3dcd) passes 15/15 with `node --test` in a fresh folder. The repo copy on `eng-00/baseline-v0.3` is byte-identical.
- VERIFIED: "Failed to fetch" reproduces when `index.html` is opened as a file (CORS on `file:///api/…`). Served at http://127.0.0.1:8787 the flows work. With the server stopped, the page cannot load. Luke's exact case is still UNKNOWN.

**Frozen:** `contracts/` v1.0 (inbound-event, conversation, case, reply, faq-card, action). Open items are listed in `contracts/states.md` section 7.

**Next smallest step:** Luke opens the repo in his IDE and gives the agent `docs/wiki/LAUNCH-PROMPT.md`; the agent runs work order ENG-00b (local environment) and returns a receipt PR. Meanwhile Claude writes the ENG-02 work order and the desk mock-ups.

**Blocked on / waiting for:**
| What | Owner |
| --- | --- |
| Review and merge PRs `eng-00/baseline-v0.3` and `eng-00/contract-freeze` | Luke |
| Desk mock-ups approval (K06) before ENG-03 | Luke |
| Billing name for trial accounts | Luke |
| VPS speed/memory check for Qwen, and deployment approval | Luke, later |
| Meta test identity (ENG-01) | Luke, later |

**Open conflicts:** none new. Old Chatwoot-first sections in Notion are labelled historical.
