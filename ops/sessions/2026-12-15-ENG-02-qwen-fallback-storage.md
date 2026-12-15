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

## Re-gate (Codex ENG-04 on 1ad3fd0: separators, Unicode digits, system IDs)

```
Ticket / agent / time (with timezone): ENG-02 PR #45 re-gate / Claude Code (Opus 5.5) / 2026-12-15 ~23:00 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: eng-02/qwen-fallback-storage · reviewed head
  1ad3fd0cb466824e07860aa5a0e30896e81603cf · tested code head 18baa98 · clean
Approved scope: Luke's re-gate fix order for #45, checked against spec v2 §1 / §8 (GDPR minimisation). Draft only.
Change plan followed: MODIFY improvement-queue.ts (digit run across any separators; system-ID set-aside only for whole-token
  UUIDs and 24/32/64-char hex digests; "digests" that are hex letters around one digit run are checked);
  migration 0009 up EDITED IN PLACE (not deployed): question CHECK covers every Unicode Nd digit range and the same separators.
  Down migration unchanged (drops the index and the table only).
Files changed: src/core/cases/improvement-queue.ts, its integration test, migrations/0009_faq_improvement_queue.up.sql, this receipt.
Commands run + real results:
  failing-first: fdadf4a (probes) on 1ad3fd0: re-gate 1 FAIL ("123 - 456 - 789" accepted by the store), re-gate 2 FAIL (nine
    Arabic-Indic digits accepted by a direct SQL insert), re-gate 3 FAIL ("event-abcdefabcdefabc123456789" accepted as a system ID);
    re-gate 4 (keep: case FK, NOT NULL, replay, cascade, rollback scope, dormant startup) PASS before and after.
  after fix 18baa98: improvement-queue.integration.test.ts 10/10 (real PostgreSQL 18.7); npx tsc --noEmit PASS; npm test 21/21;
    npm run test:baseline 15/15. Postgres probe: [[:digit:]] and \d do not match Arabic-Indic digits in postgres:18.7-alpine,
    hence explicit Nd ranges.
  false-refusal check: eval rows flag only B-01..B-03; 0 fixture cards; 14 of 600,000 random real-format digests are refused
    as system IDs (the improvement entry is refused, the case is unaffected).
Still unverified: migration 0009 applied only in test containers; not called at startup.
Scope issues or conflicts found: two numbers joined only by separators that reach 9 digits ("week 48 15-12-2026") are refused too,
  as the fix order asks; the safe side.
Owner decision needed: none new.
Independent reviewer / review revision and status: Codex ENG-04 re-gate of the new head.
Next owner + next smallest step: Codex ENG-04, then the planner PR #44 on top.
```

## Round 3 (Codex ENG-04 on 84374ff: commas, Unicode digit sets, system IDs)

```
Ticket / agent / time (with timezone): ENG-02 PR #45 fix round 3 (FINAL prompt) / Claude Code (Opus 5.5) / 2026-12-15 ~20:30 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: eng-02/qwen-fallback-storage · reviewed head
  84374ffa5b203b64427c11116c6b10652b18a704 · probes 1be094e · tested code head 748fabe · clean
Approved scope: Luke's FINAL round-3 fix order for #45, checked against spec v2 §1 / §8. Draft only. No merge, no deploy.
Change plan followed: MODIFY improvement-queue.ts: a digit is any \p{Nd} or unassigned code point; a separator is anything that
  is not a letter, letter number, digit or unassigned (commas, apostrophes, underscores, newlines, any punctuation or symbol);
  no hard-coded Unicode ranges. isSystemId refuses a token with a 9+ digit run anywhere (only a whole-token UUID is set aside).
  Migration 0009 up EDITED IN PLACE (not deployed): the 71 hard-coded ranges replaced by property classes under the builtin
  pg_unicode_fast collation ([[:digit:]] = Nd, [[:alpha:]] = Alphabetic, unassigned = not graph/space/cntrl). Needs PostgreSQL 18
  and a UTF8 database (compose uses postgres:18.7-alpine). Down migration unchanged.
Files changed: src/core/cases/improvement-queue.ts, improvement-queue.integration.test.ts, migrations/0009_faq_improvement_queue.up.sql,
  this receipt.
Commands run + real results:
  failing-first: 1be094e on 84374ff: round 3 · 1 FAIL ("123,456,789" accepted), round 3 · 2 FAIL (nine Tolong Siki digits
    U+11DE0-U+11DE9 accepted by store and SQL), round 3 · 3 FAIL ("abcdef123456789a12345678" accepted as a system ID); the
    re-gate 3 loop (rewritten to "a 9-digit run is refused") FAIL. Keep-probes (null/nonexistent case FK, replay, cascade,
    rollback of only the table + index, 0009 not applied at startup, "week 48 15-12-2026" refused) PASS before and after.
  after fix 748fabe: improvement-queue.integration.test.ts 13/13 (real PostgreSQL 18.7); npx tsc --noEmit PASS; npm test 21/21;
    npm run test:baseline 15/15; full suite on the planner head with this merged: 291/291, 0 skipped, 0 cancelled.
  sweep: every code point U+0000-U+10FFFF run through the live CHECK: 820,293 count as digits in SQL and in the store; the store
    refuses everything SQL refuses (the store treats 1,495 more code points as separators: stricter, never looser).
  MEASURED refusal (deterministic, sha256("synthetic-digest-" + i), i = 0..199,999): 24-char digests 19,080 / 200,000 refused
    (9.54%, 1 in 10.5); conv-<32 hex> 27,199 (13.60%); 64-hex 56,316 (28.16%). A refused ID skips the improvement entry; the
    case stays open (probed in a transaction: case open, 0 entries). UUIDs stay exempt (~3.1% contain a 9-digit run).
Still unverified: migration 0009 applied only in test containers; not called at startup.
Scope issues or conflicts found: Codex's "Tolong Siki U+1E5D0-U+1E5D9" are OL ONAL LETTER O..AH (Lo, Unicode 16), letters not
  digits (UnicodeData 16.0/17.0); probed the real Tolong Siki digits U+11DE0-U+11DE9 (the only new Nd set in Unicode 17) and
  kept a probe that nine Ol Onal letters are accepted.
Owner decision needed: the 9.54% (24-hex) / 13.6% (32-hex) refusal rate for adapter IDs means those turns get no improvement
  entry (the case itself is unaffected); alternative: adapter IDs without long digit runs.
Independent reviewer / review revision and status: Codex ENG-04 re-gate of the new head.
Next owner + next smallest step: Codex ENG-04, then the planner PR #44 on top; Rider verifies live.
```
