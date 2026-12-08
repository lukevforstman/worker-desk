# STATE

_Updated 2026-12-08 20:30 CET by Claude (ENG-00 integrator)._

**Phase:** P2 (ready to build, gate not complete). PRs #1–#3 merged: baseline, contracts v1.0, wiki. Luke's 11 answers are in ADR-002 and ADR-003.

**Last verified result:**
- VERIFIED: ENG-00b on Windows passed dependency install, typecheck, 21/21 repo tests and 15/15 baseline tests. PostgreSQL reached healthy on localhost, and the served v0.3 FAQ and payroll flows passed. Both services stopped and the PostgreSQL volume was retained. See [the local setup receipt](ops/sessions/2026-12-08-ENG-00b.md).
- VERIFIED: contract tests pass, 21/21 (`npm test`), typecheck clean (`npm run check`), Node 22.23.5.
- VERIFIED: the original v0.3 ZIP (SHA-256 04fb7840…3dcd) passes 15/15 with `node --test` in a fresh folder. The repo copy on `eng-00/baseline-v0.3` is byte-identical.
- VERIFIED: "Failed to fetch" reproduces when `index.html` is opened as a file (CORS on `file:///api/…`). Served at http://127.0.0.1:8787 the flows work. With the server stopped, the page cannot load. Luke's exact case is still UNKNOWN.

**Frozen:** `contracts/` v1.0 (inbound-event, conversation, case, reply, faq-card, action). Open items are listed in `contracts/states.md` section 7.

**Next smallest step:** Luke reviews and merges PR #4 (roadmap order) and PR #5 (ENG-00b receipt). Claude writes the ENG-02 work order and the desk mock-ups. ENG-02 starts when K02 is approved.

**Blocked on / waiting for:**
| What | Owner |
| --- | --- |
| Approve requirements, Notion page 07 (K02, last gate item for ENG-02) | Luke |
| ENG-02 work order | Claude |
| Desk mock-ups approval (K06) before ENG-03 | Luke |
| Billing name for trial accounts | Luke |
| VPS speed/memory check for Qwen, and deployment approval | Luke, later |
| Meta test identity (ENG-01) | Luke, later |

**Open conflicts:** Notion pages 04, 05, 06, 07, 09, 10, 12, 13 and some tracker notes still carry text that newer decisions override. Listed in `docs/wiki/07-notion-map.md`; Notion fixes wait for Luke's OK. ENG-01/ENG-02 order is settled in PR #4.
