# ADR-003: Tech stack, trial hosting and staff login

- **Status:** Accepted 2026-12-08 by Luke (answers 2, 3, 6, 7, 8, 9 and 11)
- **Details and comparison:** Notion pages 08 (stack) and 09 (hosting and login)

## Decision

| Area | Choice |
| --- | --- |
| Runtime and language | Node.js 24 LTS (`.nvmrc`), TypeScript strict |
| Web server | Fastify 5, raw body for Meta's signature check |
| Validation | Ajv with the JSON Schemas in `contracts/` |
| Database | PostgreSQL; Kysely + `pg`; numbered SQL migrations with up and down |
| Outbox and background work | Our own outbox table and a worker loop in the same app (`SELECT … FOR UPDATE SKIP LOCKED`) |
| Logs | pino with redaction (no message text, phone numbers, BSUIDs or tokens) |
| Tests | `node --test`; testcontainers with a real PostgreSQL; Playwright for the desk |
| Staff desk | React + Vite, served by the same app. Desktop first; on a phone staff can open, claim, reply to and close a case. UI in English and Dutch. |
| Staff notifications | Browser notifications only, to the assigned or on-duty staff member, with no private details. No email in the first build. |
| Staff login | Built-in library (Better Auth or similar established library): invite-only, authenticator-app codes, tested role permissions. No separate login service. |
| Trial hosting | Luke's existing VPS, isolated, synthetic data only, **after** local tests pass and Luke approves deployment. Check capacity, HTTPS and a backup restore first. ENG-00 changes nothing on the VPS or DNS. |
| Accounts and cost | Luke's business owns trial accounts. No new paid service without Luke's approval. |
| Repo rules | Private repo. Agents work on feature branches and open PRs; no direct pushes to `main`. Luke reviews the diff and the passing `test` check before merging. Automatic branch protection is revisited when several agents merge regularly or a live deployment depends on `main`. |

## Consequences

Exact versions are pinned when each dependency is added, with a licence check in the PR. The VPS readiness check becomes a runbook in ENG-04.
