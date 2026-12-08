# STATE

_Updated 2026-12-08 by Claude (ENG-00 integrator)._

**Phase:** P0 Setup. Ticket ENG-00, baseline and contract.

**Last verified result:**
- VERIFIED: the repo was created with this skeleton, and contract tests pass locally (schemas compile, FAQ cards and Meta fixtures validate).
- VERIFIED: v0.3 imported unchanged to `baseline/v0.3/`, and its 15 checks pass (Node 22.23.5).
- VERIFIED: "Failed to fetch" reproduces when index.html is opened as a file, or when the server isn't running. Luke's exact case is still unconfirmed. See `ops/sessions/2026-12-08-ENG-00-baseline.md`.

**Next smallest step:** Luke reviews and freezes `contracts/`. Then the integrator writes the ENG-01 and ENG-02 work orders.

**Blocked on:**
| What | Owner |
| --- | --- |
| Confirm the "Failed to fetch" case: address bar URL, `node --version`, terminal output | Luke |
| Enable branch protection on `main` (can't be set from the agent proxy) | Luke |
| Contract review and freeze of `contracts/` | Luke |

**Open conflicts:**
- Parts of Notion still describe the older Chatwoot-first plan: the parent page's "Next decision" and "Technical boundaries", page 01's decisions, the lower half of 04, and 02's systems table. ADR-001 follows the 8 December brief.
