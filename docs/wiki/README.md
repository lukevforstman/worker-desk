# Worker Desk wiki

The short, offline version of everything an agent or a new person needs. Notion holds the full research and decisions; this wiki is the summary that lives with the code.

**Truth order** (from `AGENTS.md`): owner decisions (Notion, accepted ADRs) → frozen `contracts/` → drafts → notes. If this wiki and Notion disagree, report it; don't pick one.

| Page | Read it for |
| --- | --- |
| [01 Product](01-product.md) | What we're building, for whom, and what we never build |
| [02 How it works](02-how-it-works.md) | The message flow, case and reply states, the two stages |
| [03 Decisions](03-decisions.md) | Luke's 11 answers and the ADRs |
| [04 Glossary](04-glossary.md) | Words like BSUID, outbox, takeover, 24-hour window |
| [05 Demo FAQ and personas](05-demo-faq.md) | The client-neutral answers and synthetic testers |
| [06 Roadmap](06-roadmap.md) | Stages, gates, tickets ENG-00 to ENG-04, what's next |
| [07 Notion map](07-notion-map.md) | Which Notion page holds what |
| [08 Local setup](08-local-setup.md) | Getting the repo running on your machine |

Update rule: a PR that changes behaviour or a decision updates the matching wiki page in the same PR.
