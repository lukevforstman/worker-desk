# STATE

_Updated 2026-12-08 by Claude (ENG-00 integrator, P0)._

**Phase:** P0 Setup. Ticket ENG-00, baseline and contract.

**Last verified result:**
- VERIFIED: the repo was created with this skeleton, and contract tests pass locally (schemas compile, FAQ cards and Meta fixtures validate).
- Not yet in this repo: the v0.3 prototype and its 15-check receipt.

**Next smallest step:** import v0.3 into `baseline/v0.3/` unchanged. Run its tests. Try to reproduce the "Failed to fetch" error through the served browser entry point, and record exactly what happens in `ops/sessions/`.

**Blocked on:**
| What | Owner |
| --- | --- |
| v0.3 ZIP (in Luke's ChatGPT library) | Luke |
| Exact "Failed to fetch" symptom: address, console, server log | Luke |
| Contract review and freeze of `contracts/` | Luke |

**Open conflicts:**
- Parts of Notion still describe the older Chatwoot-first plan: the parent page's "Next decision" and "Technical boundaries", page 01's decisions, the lower half of 04, and 02's systems table. ADR-001 follows the 8 December brief.
