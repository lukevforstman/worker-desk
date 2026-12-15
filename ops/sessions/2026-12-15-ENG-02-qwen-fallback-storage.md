# 2026-12-15 · ENG-02 · Qwen fallback part A, storage half (spec v2 §1, PR #44 blocker 5)

```
Ticket / agent / time (with timezone): ENG-02 Qwen fallback part A storage / Claude Code (Opus 5.5) / 2026-12-15 ~19:30 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: lukevforstman/worker-desk · eng-02/qwen-fallback-storage · base b044f183c06037f6c6a30c434266cffa66c0719a · tested 114f5ee (code; this receipt adds no code) · clean
Approved scope: Luke's fix order for PR #44: split storage / planner if clean; blocker 5 (ID block in every field, case required). Draft only.
Change plan followed: CREATE migrations/0009 up/down, src/core/cases/improvement-queue.ts (+ Postgres test); MODIFY src/core/persistence/database.ts (table type + migrate helper).
  Split from PR #44 at db1fec9; entry types moved here so the planner builds on the store.
Files changed: the 5 files above + this receipt.
Commands run + real results:
  failing-first: 7e130a7 (probes) on 013d2be (baseline store): Blocker 5a and 5b probes FAIL; 10 question shapes got through
    (BSN 4-2-3 / dashed / Arabic-Indic digits / spaced, IBAN with dashes or dots, passport with a space, NL document shape,
    two phone shapes); near-miss card ID, case ID and event ID were not checked at all.
  after fix 114f5ee: improvement-queue.integration.test.ts 6/6 PASS (real PostgreSQL 18.7), faq-store.integration.test.ts PASS,
    npx tsc --noEmit PASS, npm test 21/21, npm run test:baseline 15/15
  identifier rule over the 37 fictional eval rows: flags only B-01..B-03 (the identifier rows); 0 fixture cards flagged
Still unverified: migration 0009 applied only in test containers; not called at startup; nothing writes to the table outside tests.
Scope issues or conflicts found: none; GDPR guard not modified (its normalizeForGdpr is imported, read-only).
Owner decision needed: phone-number shapes are refused as identifiers too (beyond BSN/IBAN/ID); say if that is too strict.
Independent reviewer / review revision and status: Codex ENG-04, not started.
Next owner + next smallest step: Codex reviews this PR, then the planner PR #44 stacked on it.
```
