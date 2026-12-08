# Test strategy (DRAFT, P3)

| Level | Tool | Owner | What |
| --- | --- | --- | --- |
| Contract | `node --test` + Ajv | ENG-00 | Schemas compile, fixtures and FAQ cards validate |
| Unit | `node --test` | ENG-01, ENG-02 | Pure logic: classification, routing, state transitions |
| Integration | `node --test` + real Postgres container | ENG-02 | Transactions, dedupe, outbox, restart recovery |
| Browser | Playwright | ENG-03 | Desk flows on desktop and mobile against a real backend |
| End to end | ENG-04 harness | ENG-04 | A1 to A9 at fixture level, then on the tester phone |

A fixture pass never counts as a phone pass. Every bug fix starts with a failing test.
