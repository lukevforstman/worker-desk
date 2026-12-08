# Baseline: v0.3 prototype (reference only)

`v0.3/` is the prototype exactly as Luke delivered it on 2026-12-08: 10 files, unchanged. Its own README explains it.
ZIP SHA-256: `04fb784056db09615d71f23d984219d570fb78f1ba6be18715c84ee4c8763dcd`.

**What it is.** A local, synthetic desk. It has a deterministic router, SQLite persistence (`node:sqlite`), replay keys, claim suppression, and an offline Chatwoot-shaped fixture route.

**What it is not.** It is not the staging service. It has no Meta transport, no auth and no Postgres, and its fixtures are Chatwoot-shaped rather than Meta-shaped (see ADR-001).

**How it is used.** ENG-02 and ENG-03 may borrow logic and test ideas from it. Any reuse is a MOVE or REPLACE in their change plan, never a parallel copy. Nothing in `src/` imports from `baseline/`.

Run its checks: `npm run test:baseline`. Session evidence: `ops/sessions/2026-12-08-ENG-00-baseline.md`.
