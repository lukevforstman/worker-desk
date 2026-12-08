# Test strategy (DRAFT, P3)

| Level | Tool | Owner | What |
| --- | --- | --- | --- |
| Contract | `node --test` + Ajv | ENG-00 | Schemas compile, fixtures and FAQ cards validate |
| Unit | `node --test` | ENG-01, ENG-02 | Pure logic: classification, routing, state transitions |
| Integration | `node --test` + real Postgres container | ENG-02 | [Slice 1 persistence suite](work-orders/ENG-02-slice-1-persistence.md#test-discovery-and-ci-handoff). Uses normalized fixtures independent of ENG-01. |
| Browser | Playwright | ENG-03 | Desk flows on desktop and mobile against a real backend |
| End to end | ENG-04 harness | ENG-04 | A1 to A10 at fixture level, then authorized phone scenarios |

A fixture pass never counts as a phone pass. Every bug fix starts with a failing test.
