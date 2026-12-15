# 2026-12-15 · ENG-02 · Qwen fallback part A (spec v2 §1)

```
Ticket / agent / time (with timezone): ENG-02 Qwen fallback part A (spec v2 §1) / Claude Code (Opus 5.5) / 2026-12-15 ~18:10 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: lukevforstman/worker-desk · eng-02/qwen-fallback · base b044f183c06037f6c6a30c434266cffa66c0719a · tested 3a316a871c572249a19232bf53393a5a9c027eba · clean
Approved scope: Luke's build order for part A only (§1 unknown → case + improvement queue). Draft PR. No merge, no deploy, no live routing.
Change plan followed: CREATE src/core/ai/turn-plan.ts (+ test); CREATE migrations/0009 up/down + src/core/cases/improvement-queue.ts (+ Postgres test);
  MODIFY model-provider.ts (add lv), route.ts (export the card date check as cardIsCurrent), database.ts (table type + migrate helper),
  l2-eval-harness.test.ts (L2-02 unsupported-language row now uses lt, because lv is supported).
Files changed: the 10 files above + this receipt.
Commands run + real results:
  npx tsc --noEmit: PASS
  npm test: PASS 21/21
  npm run test:baseline: PASS 15/15
  full suite (all src/*/*.test.ts and src/*/*/*.test.ts, real PostgreSQL 18.7 via testcontainers): PASS 258/258, 0 skipped, 0 cancelled
  new probes: turn-plan.test.ts 8/8, improvement-queue.integration.test.ts 4/4
  mutation check: 6 mutations of turn-plan.ts (pre-model escalation, guard conflict, locale conflict, draft rule,
    second clarification, model-topic escalation): each one turns at least one probe red
Still unverified: no live check, no real Ollama call in this part, not wired into routing, migration 0009 not applied anywhere but test containers.
  The spec file worker-desk-qwen-fallback-spec-v2.md was not attached; built from the §1 text in Luke's build order (UNKNOWN where the spec says more).
Scope issues or conflicts found: size ~1,030 changed lines (over the ~400 guide; ~470 are tests). No HR queue in frozen contracts: HR = restricted_welfare.
Owner decision needed: listed in the PR body (sick queue, safety worker text, notice wording, no-reply after a clarification).
Independent reviewer / review revision and status: Codex ENG-04, not started.
Next owner + next smallest step: Codex ENG-04 reviews the Draft PR head; then Luke decides; part B only after this gate.
```

Proposed STATE.md update (for the authorized writer): "Qwen fallback part A Draft PR open on eng-02/qwen-fallback; not wired, no deploy."
