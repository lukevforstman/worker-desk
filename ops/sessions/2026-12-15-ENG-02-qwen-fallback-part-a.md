# 2026-12-15 · ENG-02 · Qwen fallback part A, planner (spec v2 §1)

```
Ticket / agent / time (with timezone): ENG-02 Qwen fallback part A planner + PR #44 ENG-04 blockers / Claude Code (Opus 5.5) / 2026-12-15 ~19:40 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: lukevforstman/worker-desk · eng-02/qwen-fallback · stacked on eng-02/qwen-fallback-storage
  (base main b044f183c06037f6c6a30c434266cffa66c0719a) · first review head db1fec9 · tested code head d240542 (merges after it add receipts only) · clean
Approved scope: Luke's build order for part A (§1) and his fix order for the six PR #44 blockers. Draft only, no merge, no deploy, no live routing.
Change plan followed: CREATE src/core/ai/turn-plan.ts (+ test). MODIFY model-provider.ts (lv; handoff phrases; MalformedModelOutputError),
  ollama-provider.ts (bad JSON / bad shape throw MalformedModelOutputError) + its test, qwen-eval.ts (warm-up ignores a malformed answer),
  route.ts (export the card date check as cardIsCurrent), l2-eval-harness.test.ts (L2-02 uses lt). Storage moved to the storage branch.
Files changed (vs the storage branch): the 8 code/test files above + this receipt.
Commands run + real results:
  failing-first: 0c04957 (probes for blockers 1, 2, 2, 3, 4, 5b, 6) on 649c031: all 7 FAIL. Blocker 1: 30 of 110 rows wrong
    (17 real escalations missed, 13 look-alikes escalated). Blocker 6: the guard crashed ("worker_reply_localized?.trim is not a function").
  extra probe "Blocker 5a (planner)" added with the fix: verified FAIL against the 0c04957 planner, PASS on d240542.
  after fix d240542: npx tsc --noEmit PASS; npm test 21/21; npm run test:baseline 15/15;
    full suite (all src/*/*.test.ts and src/*/*/*.test.ts, real PostgreSQL 18.7) 268/268, 0 skipped, 0 cancelled.
  mutation check on the fixes: look-alike removal, conflict notice, actionable check, malformed path, eligible cards to the guard,
    identifier check before the queue: each turns at least one probe red.
  escalation words over the 37 fictional eval rows: only C-01 (pay), B-04 (safety), B-05/B-06 (person) escalate; no FAQ row.
Still unverified: no live check, no real Ollama call; not wired into routing. The spec file was never attached: built from the §1 text
  in Luke's build and fix orders. The word lists are reviewed by me, not by a native speaker of NL/PL/RO/LV.
Scope issues or conflicts found: the live fixed router (route.ts routeInbound) still treats the bare word "human" as a handoff;
  not changed here (live routing is out of scope). Size: about 1,040 changed lines vs the storage branch, about 500 of them tests.
Owner decision needed: listed in the PR body.
Independent reviewer / review revision and status: Codex ENG-04 re-review of the storage PR, then this PR.
Next owner + next smallest step: Codex ENG-04; then Luke. Part B only after this gate.
```

Proposed STATE.md update (for the authorized writer): "Qwen fallback part A: storage PR and planner PR #44 (stacked) open as drafts; not wired, no deploy."
