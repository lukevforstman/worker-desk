---
name: session-receipt
description: End-of-session receipt for the Worker Desk repo. Use only when the user asks for a session receipt or to hand off a session. Writes ops/sessions/YYYY-MM-DD-<ticket>.md from what actually happened, using the receipt template in AGENTS.md.
---

# Session receipt

Fills the "Session receipt" template in `AGENTS.md`. Use that template exactly: same fields, same order. Do not copy the template into this file; read it from `AGENTS.md` each time.

## Steps

1. Collect facts from this session only:
   - branch, full base SHA and tested HEAD SHA (`git rev-parse`), dirty or clean (`git status --porcelain`);
   - files changed (`git diff --stat <base>...HEAD` plus uncommitted changes);
   - every command run and its real result: PASS, FAIL or BLOCKED, with the counts it printed (for example `npm test` 21/21).
2. Label claims VERIFIED, REPORTED, PROPOSED or UNKNOWN. A command that exits zero is not proof. Never write deployed, delivered, merged or passed review without a receipt or link.
3. Write the receipt to `ops/sessions/YYYY-MM-DD-<ticket>.md` (today's date, ticket ID in lowercase-with-hyphens). If that file exists, append a dated section instead of overwriting it.
4. No secrets, tokens, phone numbers, BSN, IBAN or real worker data in the receipt.
5. Do not edit `STATE.md` unless this session is its authorized writer. Otherwise put the proposed `STATE.md` change under "Owner decision needed".
6. Show the receipt to the user and say where it was written.
