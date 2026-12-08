# worker-desk

A private staging pilot for Flextalent4U worker support. A worker's WhatsApp message gets either one approved FAQ answer or a case that a signed-in operator claims, answers and closes. Transport is Meta's official Cloud API. The core is a small TypeScript/Node service on PostgreSQL. See [ADR-001](docs/adr/ADR-001-own-core-official-transport.md).

**Status:** Contracts are frozen at v1.0. See [STATE.md](STATE.md) for implementation gates and the latest verified results.

**New here?** Read the [wiki](docs/wiki/README.md). Agents start with [AGENTS.md](AGENTS.md) and use the [launch prompt](docs/wiki/LAUNCH-PROMPT.md) when given an authorized work order.

## Prerequisites

- Node.js (version in `.nvmrc`; must support type stripping)
- npm
- Docker, for the local PostgreSQL (`compose.yaml`). Setup: [docs/wiki/08-local-setup.md](docs/wiki/08-local-setup.md)

## Commands

```
npm ci
npm test        # contract tests: schemas compile, fixtures validate
npm run check   # TypeScript typecheck
```

## Layout

| Path | What |
| --- | --- |
| `AGENTS.md` | Rules for every coding agent. Read it first. |
| `STATE.md` | Current phase, next step, blockers |
| `docs/` | ADRs, wiki, work orders, requirements, threat model, test strategy, runbooks |
| `compose.yaml` | Local PostgreSQL only (127.0.0.1) |
| `contracts/` | JSON Schemas and `states.md` (ENG-00) |
| `fixtures/` | Synthetic Meta webhook payloads and FAQ cards |
| `acceptance/` | A1 to A9 checklist and receipt template |
| `src/adapter/meta/` | ENG-01: Meta transport adapter |
| `src/core/`, `migrations/` | ENG-02: routing, cases, outbox, persistence |
| `desk/` | ENG-03: staff desk |
| `e2e/` | ENG-04: end-to-end harness |
| `ops/sessions/` | One handoff note per agent session |

## Data rules

Synthetic data only. Secrets never go in this repo: `.env.example` lists variable names only. No real worker data, agency numbers or private WhatsApp sessions.
