# 06 Roadmap

Stages per item: Not started → Researching → Drafted → Approved → Built → Tested → Running. Live status: Notion "Worker Desk Build Tracker" and the build board.

## Gate before feature code (8 items)

| Code | Item | Status 2026-12-08 |
| --- | --- | --- |
| K01 | Scope: staged flow, then model suggestions | Approved |
| K02 | Requirements (Notion page 07) | Drafted, waiting on Luke |
| K03 | ADR-001 | Approved |
| K04 | Tech stack (ADR-003) | Approved |
| K05 | Data design, contracts frozen v1.0 | Approved |
| K06 | Desk mock-ups | In progress (Claude) |
| K10 | Hosting and login | Approved |
| K11 | Model for stage 2 | Approved (Qwen via Ollama, swappable) |

## Tickets

| Ticket | What | Owner | Starts when |
| --- | --- | --- | --- |
| ENG-00 | Repo, rules, baseline, contracts | Integrator (Claude) | Done on PRs 1–3 |
| ENG-00b | Local environment on Luke's machine | IDE agent | Now (see `docs/work-orders/`) |
| ENG-02 | Core: persistence, rules router, cases, outbox | IDE agent | After the contract freeze and K02 approved |
| ENG-01 | Meta adapter against fixtures; real test number later | IDE agent | After the contract freeze, in parallel with ENG-02 against fixtures (Notion page 04). With one IDE agent, do ENG-02 first. Real number needs Luke. |
| ENG-03 | Desk | IDE agent | K06 mock-ups approved |
| ENG-04 | End-to-end, VPS readiness runbook | Reviewer | After ENG-01–03 |
| Stage 2 | Model suggestions behind `ModelProvider` | IDE agent | Stage 1 acceptance passes |
