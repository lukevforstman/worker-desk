# 06 Roadmap

Stages per item: Not started → Researching → Drafted → Approved → Built → Tested → Running. Live status: Notion "Worker Desk Build Tracker" and the build board.

## Gate before feature code (8 items)

| Code | Item | Status 2026-12-09 |
| --- | --- | --- |
| K01 | Scope: staged flow, then model suggestions | Approved |
| K02 | [Stage 1 requirements](../requirements.md) | Approved by Luke |
| K03 | ADR-001 | Approved |
| K04 | Tech stack (ADR-003) | Approved |
| K05 | Data design, contracts frozen v1.0 | Approved |
| K06 | Desk mock-ups | Researching |
| K10 | Hosting and login | Approved |
| K11 | Model for stage 2 | Approved (Qwen via Ollama, swappable) |

## Tickets

| Ticket | What | Owner | Starts when |
| --- | --- | --- | --- |
| ENG-00 | Repo, rules, baseline, contracts | Integrator | Baseline, contract freeze and wiki merged in PRs 1–3 |
| ENG-00b | Local environment on Luke's machine | Assigned execution owner | Local checks recorded in PR #5 |
| ENG-02 | Core · [Slice 1 persistence](../work-orders/ENG-02-slice-1-persistence.md) | Codex completed execution | Implemented, tested, independently reviewed and merged in [PR #9](https://github.com/lukevforstman/worker-desk/pull/9) |
| ENG-02 | Core · [Slice 2 fixed routing](../work-orders/ENG-02-slice-2-fixed-routing.md) | Codex, conditional | Independent [fixture review](../../ops/sessions/2026-12-09-ENG-02-slice-2-preflight.md) and Control Room release at the pinned base |
| ENG-01 | [Synthetic WhatsApp adapter](../work-orders/ENG-01-synthetic-whatsapp-adapter.md) | Executor to be confirmed | [Exclusive designation, independent review and readiness](../../ops/sessions/2026-12-09-ENG-01-synthetic-adapter-preflight.md) under the fixture implementation gate |
| ENG-03 | [Desktop design and K06 mock-ups](../work-orders/ENG-03-k06-desktop-design.md) | Design executor to be confirmed | [Design-only readiness](../../ops/sessions/2026-12-09-ENG-03-k06-design-preflight.md). Desk implementation requires Luke's K06 approval and a separate authorized order |
| ENG-04 | End-to-end, VPS readiness runbook | Independent reviewer | After ENG-01–03 |
| Stage 2 | Model suggestions behind `ModelProvider` | Assigned execution owner | Stage 1 acceptance passes |

### Fixture implementation gate

Both ENG-01 and ENG-02 require consistent frozen contracts, Luke's approval of K02 (requirements), and an authorized work order for each assignment. Before ENG-02 starts, its required fixtures and acceptance criteria must exist and the Control Room must complete its readiness assessment.

- With one execution agent, ENG-02 starts first.
- With two execution agents, ENG-01 and ENG-02 may run in parallel using synthetic fixtures and exclusive file ownership for each assignment.

Real Meta testing requires separate approval from Luke.

The [Phase 2 dispatch preparation receipt](../../ops/sessions/2026-12-09-ENG-00-phase-2-dispatch.md) records the verified PR #10 merge, proposed executor designations and the pending release gates. The [Slice 1 closure receipt](../../ops/sessions/2026-12-09-ENG-00-slice-1-closure.md) records the acceptance procedure for that slice only. Integrated Stage 1 acceptance and deployment readiness remain open.
