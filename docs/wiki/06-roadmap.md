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
| ENG-02 | Core: persistence, rules router, cases, outbox | IDE agent | After the fixture implementation gate below |
| ENG-01 | Meta adapter against fixtures; real test number later | IDE agent | After the fixture implementation gate below |
| ENG-03 | Desk | IDE agent | K06 mock-ups approved |
| ENG-04 | End-to-end, VPS readiness runbook | Reviewer | After ENG-01–03 |
| Stage 2 | Model suggestions behind `ModelProvider` | IDE agent | Stage 1 acceptance passes |

### Fixture implementation gate

Both ENG-01 and ENG-02 require consistent frozen contracts, Luke's approval of K02 (requirements), and an authorized work order for each assignment. Before ENG-02 starts, its required fixtures and acceptance criteria must exist and the Control Room must complete its readiness assessment.

- With one execution agent, ENG-02 starts first.
- With two execution agents, ENG-01 and ENG-02 may run in parallel using synthetic fixtures and exclusive file ownership for each assignment.

Real Meta testing requires separate approval from Luke.
