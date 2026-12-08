# Session receipt: ENG-00 universal onboarding

- **Ticket / agent / time:** ENG-00 / Codex / 2026-12-08 evening CET (Europe/Amsterdam). SUP IDs: none. Product acceptance IDs: none.
- **Repository, branch, base and tested HEAD:** `lukevforstman/worker-desk`, `eng-00/alignment-fixes`. Main base `0411c48138711b55945e39fc6ed5626a41f6e6d8`. Original PR #6 head `724aaaefa6425b243efac3e1293a4634cdf7564a`. Onboarding content verified at clean commit `6ea3c06dccb9388b289223c34e1ff5c0d938df37` before this receipt.
- **Approved scope:** Complete the universal onboarding documentation on existing PR #6 after PR #4 merged. Exclusive branch ownership and the continuation were confirmed by Luke.
- **Change plan followed:** Integrate current main into the feature branch. MODIFY the shared rules, entry links, launch prompt, roadmap, Notion map, ENG-00b work order and current state. CREATE this continuation receipt.
- **Files changed in the continuation:** `AGENTS.md`, `README.md`, `STATE.md`, `docs/wiki/06-roadmap.md`, `docs/wiki/07-notion-map.md`, `docs/wiki/LAUNCH-PROMPT.md`, `docs/wiki/README.md`, `docs/work-orders/ENG-00b-local-environment.md`, and this receipt.

## Evidence

| Check | Result |
| --- | --- |
| PR dependencies and integration | VERIFIED: GitHub reported PR #4 merged from accepted head `6c5a9ffa5824fb074e7992c4e39a766c4febbc89`. Main contains #4 merge `0411c48138711b55945e39fc6ed5626a41f6e6d8` and #5 merge `6ecb9ba89dd00042c95d14bbcbedbeac3550aaf2`. Local integration commit `74052711e54787db60579367f2305730182a983a` preserves both histories. |
| Protected files and historical evidence | VERIFIED: no differences from main for contracts, acceptance, fixtures, application code, dependencies, CI or the PR #5 receipt. The original PR #6 alignment receipt, Windows guidance and `CLAUDE.md` pointer match the original PR #6 head. |
| `git diff --check` and `git diff --check origin/main...HEAD` | VERIFIED PASS. |
| `npm run check` | VERIFIED PASS: `tsc --noEmit`. |
| `npm test` | VERIFIED PASS: 21/21, no failures or skips. |
| `npm run test:baseline` | VERIFIED PASS: 15/15, no failures or skips. The local baseline printed its SQLite experimental warning. |
| Local Markdown links and pointer checks | VERIFIED PASS: relative link targets exist, `CLAUDE.md` points to `AGENTS.md`, the launch prompt accepts an explicit work order, and the shared rules require independent review and one authorized state writer. |

## Onboarding walkthrough

Verified against the committed instructions with read-only checks in this execution environment.

| Scenario | Expected handling verified in the documentation |
| --- | --- |
| Valid assignment | Proceed within the confirmed owned paths after pinning the revision and completing preflight. |
| Missing assignment | Stay read-only. |
| Missing approval | Stay read-only on the affected assignment. |
| Stale state or unexpected revision | Verify current evidence and withhold affected edits while the required facts remain unresolved. |
| Notion unavailable | Continue only where current pinned owner evidence is sufficient. Mark unavailable facts UNKNOWN and hold work with an unverified required gate. |

- **Still unverified:** Onboarding behavior in separate Claude Code and Antigravity sessions. The walkthrough evaluates the documentation and links. K02 and the ENG-02 work order require Luke's approval and are separate review drafts.
- **Scope issues or conflicts:** The repo checklist uses A9 for missed pickup. Notion uses A9 for the 24-hour window. The draft retains A9 for pickup and proposes A10 for the window. No acceptance or Notion record was edited.
- **Owner decision needed:** Luke's decisions on this PR, K02 and ENG-02 remain separate.
- **Independent reviewer:** Pending for PR #6.
- **Next owner and step:** Independent reviewer and Control Room assess the PR head, then Luke decides whether to approve it.
