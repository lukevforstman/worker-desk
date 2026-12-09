# ENG-03 · Desktop design and K06 preflight

**Status:** HOLD for recorded design ownership, independent review and Control Room readiness. **VERIFIED candidate base:** PR #10 merged at `a6ce4c973223b88e3708a18b9a12b37205a8d459`. Recheck main and CI at dispatch, including any intervening [ENG-04 checklist closeout](https://github.com/lukevforstman/worker-desk/pull/11).

**PROPOSED designation:** One dedicated Antigravity session as exclusive design executor. Luke must confirm the named session, executor acknowledgment and a separate independent design reviewer. The K06 tracker still lists Claude for the research item. That status supplies historical context and no Phase 2 execution assignment. **Branch** `eng-03/k06-desktop-design`. Own `desk/design/` and an assignment receipt only. [Approved work order](../../docs/work-orders/ENG-03-k06-desktop-design.md)

## Design inputs and independent review

Use [K02](../../docs/requirements.md), [ADR-003](../../docs/adr/ADR-003-stack-hosting-login.md), frozen states, and fictional SUP-02 restricted payroll and SUP-04 pickup cases. Deliver a visually reviewable, clickable EN/NL desktop and phone mock-up pack with English worker content. Use a proposed local entry `desk/design/index.html`, repository-local assets and a screen-to-requirement map.

| Design references | Walkthrough evidence |
| --- | --- |
| A2/A9, A4/A4a–d | Open, claim, reply and resolve. Distinguish replies from notes and show takeover, stale actions and explicit handback. |
| A8d–g, A7d, A10 | Show fictional restrictions, MFA and recovery, automation on/off/unavailable, and expiry of the free-form reply window. Mark permission and control outcomes as simulated. |
| Failure and responsiveness | Show loading, empty queues, connection failure, unsuccessful actions and unknown send status. Inspect both layouts at 1440 × 900 and 390 × 844 in both UI locales, including reachable controls and keyboard focus. |

Record the artifact SHA, entry file, viewport, locale, expected and observed behavior, and screenshots. Run `git diff --check` and check local asset links. Existing CI continues to run. The independent manual browser walkthrough supplies the design evidence and must be recorded before Luke's K06 decision.

**Stop before design edits** until verified main is pinned, the exclusive owner and independent reviewer acknowledge their assignments and Control Room releases the design order. K06 stays pending until Luke approves the pinned visual artifact. Production frontend, API integration, real authentication, server-side enforcement, live data and paid tooling are outside this order. Desk implementation requires separate dispatch.
