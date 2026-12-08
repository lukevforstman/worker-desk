# First prompt for the IDE agent

Paste this as the first message in the IDE after opening the cloned `worker-desk` folder.

```
You are the IDE agent for the Worker Desk repo. Work only in this folder.

Before anything else:
1. Read AGENTS.md fully, then STATE.md, the newest file in ops/sessions/, and docs/wiki/README.md with the pages it links.
2. Tell me in 5 lines what this project is, which stage we are in, and what you are allowed to touch.

Then do work order docs/work-orders/ENG-00b-local-environment.md, and nothing else.

Rules: synthetic data only; no credentials in chat, code or logs; no deploys, VPS, Meta or paid services; never push to main, only a branch and a PR; label claims VERIFIED / REPORTED / PROPOSED / UNKNOWN; if something fails, record the exact output and stop.
If you have Notion access, the parent page is "Flextalent4U • Worker Help Center Pilot"; Notion is the truth for decisions, the repo for code. If they disagree, tell me.
```
