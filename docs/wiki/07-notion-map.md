# 07 Notion map

Parent page: "Flextalent4U • Worker Help Center Pilot". Use [AGENTS.md](../../AGENTS.md) to check which decisions apply and how to proceed when Notion is unavailable.

| Page | Holds | Watch out (audit 2026-12-08) |
| --- | --- | --- |
| 01 Research dossier | Business context, sources, non-goals | Chatwoot parts are historical |
| 02 Architecture | Interface contract origins, ordering, failure handling | Chatwoot parts are historical |
| 03 Knowledge, routing, safeguards | SUP-01…13, queue map, privacy rules | |
| 04 Build sprint | ENG-00…04 plan, acceptance A1–A8 | Luke approved A9 for missed pickup and A10 for the 24-hour window in the [repo checklist](../../acceptance/acceptance-checklist.md). Older Notion text calls the window A9. ADR-002 refines the LLM rule. Lower half historical. |
| 05 Root instructions | How agents should work on this project | Load order is Notion-first; for coding agents `AGENTS.md` is the entry point |
| 06 Pre-build checklist | Gate list and stage meanings | Ticked state lives in the tracker, not the page list |
| 07 Requirements | Approved K02 and historical FR/NFR lists | [Approved Stage 1 scope](../requirements.md): fixed rules, role-based queues, worker English and desk EN/NL. Earlier alternatives remain historical. |
| 08 Tech stack | ADR-003 comparison | |
| 09 Hosting and login | Options behind ADR-003 | PaaS recommendation is superseded: Luke's own VPS later (ADR-003) |
| 10 Data design | Tables, automation cycle diagrams, timers | "ai_steps"/"tasks" wording is superseded by `contracts/action.schema.json` |
| 11 Knowledge base template | Client-specific wording template (for later) | |
| 12 Privacy and AI rules | GDPR and AI Act checklist | Callout saying the AI talks to workers from v1 is superseded: stage 1 has no model (ADR-002) |
| 13 Demo direction | Luke's 11 answers | Only the top decisions callout is a decision; the AI-first body below it is superseded |
| 14 Client toolbox | Future features | Ideas only, not scope |
| 15 Common FAQ | Demo answers and personas | Not yet copied into `fixtures/` |
| Worker Desk Build Tracker | Status of every item | |

If you find a new mismatch, report it in your receipt. Do not fix Notion yourself.
