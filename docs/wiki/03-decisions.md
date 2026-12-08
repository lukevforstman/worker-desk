# 03 Decisions

Luke's answers of 2026-12-08 (also at the top of Notion page 13):

| # | Decision |
| --- | --- |
| 1 | Staged. Stage 1 fixed flow with role-based queues and one desk. Stage 2: a model suggests an answer, follow-up or task; code validates. Human requests and emergencies bypass the model. No decisions on pay, shifts, contracts or scores. |
| 2 | Stack approved: TypeScript/Node.js, Fastify, PostgreSQL, React, Meta WhatsApp Cloud API. Contracts frozen v1.0 (message, case, FAQ, action). Unknowns are recorded, not invented. |
| 3 | Desk desktop first and phone-capable (open, claim, reply, close). |
| 4 | Model: fixed responses in tests, then local Qwen via Ollama with fictional cases. Swappable. Desk works when the model is offline. No paid API now. Unanswered questions logged; FAQ changes need human approval. Hosted model only after checking EU processing and no-training terms. |
| 5 | Worker side English only for the first test. Desk English and Dutch. |
| 6 | Browser notifications only, to the assigned or on-duty person, no private details. No email yet. |
| 7 | Trial on Luke's existing VPS, isolated and synthetic, only after local tests pass and Luke approves. Check capacity, HTTPS and backup restore first. |
| 8 | Built-in login library, invite-only, authenticator-app codes, tested roles. |
| 9 | Luke's business owns trial accounts. Billing name open. No new paid service without approval. |
| 10 | Meta account and separate test number later, done by Luke with a guide. Never the agency's number; never credentials in chat. |
| 11 | No branch protection now. Feature branches and PRs only; agents never push to `main`; Luke merges after the `test` check passes. |

## ADRs

- [ADR-001](../adr/ADR-001-own-core-official-transport.md) Own a thin core on Meta's official API. Accepted.
- [ADR-002](../adr/ADR-002-staged-assistant-swappable-model.md) Staged assistant, swappable model, code decides. Accepted.
- [ADR-003](../adr/ADR-003-stack-hosting-login.md) Stack, trial hosting, staff login, repo rules. Accepted.
