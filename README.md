# worker-desk

Public staging repository for Flextalent4U worker support. A worker message arrives over Telegram (live test channel) or WhatsApp (Meta Cloud API) and produces either one approved FAQ reply or a case that a signed-in operator claims, replies to, and resolves. The core is a small TypeScript/Node service on PostgreSQL. See [ADR-001](docs/adr/ADR-001-own-core-official-transport.md) and [docs/runbooks/telegram-live.md](docs/runbooks/telegram-live.md).

**Status:** Contracts are frozen at v1.0. GitHub is the source of truth for the build. See [STATE.md](STATE.md) for current SHAs, approved decisions, and the next work order. Agents start with [AGENTS.md](AGENTS.md).

## Prerequisites

- Node.js (version in `.nvmrc`; native TypeScript type stripping)
- npm
- Docker, for local PostgreSQL (`compose.yaml`) and PostgreSQL integration tests

## Commands

```
npm ci
npm test        # contract tests: schemas compile, fixtures validate
npm run check   # TypeScript strict typecheck
```

## Layout

| Path | What |
| --- | --- |
| `AGENTS.md` | Rules for every coding agent. Read it first. |
| `STATE.md` | Current build state, live SHAs, approved decisions, next steps |
| `contracts/` | Frozen v1.0 JSON Schemas and `states.md` |
| `migrations/` | Numbered reversible PostgreSQL migrations (`0001`–`0008` applied) |
| `docs/` | `adr/` decisions, `requirements.md`, `acceptance.md`, `runbooks/` |
| `fixtures/` | Synthetic webhook payloads, FAQ cards, and action fixtures |
| `compose.yaml` | Local PostgreSQL only (`127.0.0.1`) |
| `desk/` | Staff Desk static UI and read-only `/admin` health page |
| `src/adapter/` | Channel adapters (`meta/`, `telegram/`, `waha/`) |
| `src/core/` | Core routing, AI provider/eval, cases, FAQ store, persistence |
| `src/desk/` | Staff Desk HTTP server, store, triage, worker masking, admin health |
| `src/integration/` | Inbound pipeline, outbox dispatcher, webhook HTTP server |
| `src/vps-start.ts` | Application runtime entrypoint |
| `test/` | Contract schema and fixture validation tests |

## Data rules

This repository is **public**. Synthetic data only. Never commit secrets, tokens, phone numbers, real worker data, or private handoff documents. `.env.example` lists variable names only.
