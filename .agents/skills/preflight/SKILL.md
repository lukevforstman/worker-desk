---
name: preflight
description: Start-of-assignment check for the Worker Desk repo. Use only when the user asks to run preflight or to start an assignment. Confirms branch, full HEAD SHA and working-tree state, reads the required state files, and states scope before any edit. Read-only.
---

# Preflight

Runs the "Start an assignment" section of `AGENTS.md`. `AGENTS.md` is the rule; this skill only makes it repeatable. If the two ever disagree, `AGENTS.md` wins: report the difference.

Read-only. Do not edit, create, commit or push anything during preflight.

## Steps

1. Repository state. Run and report the real output:
   - `git rev-parse --abbrev-ref HEAD` (branch)
   - `git rev-parse HEAD` (full SHA)
   - `git status --porcelain` (dirty or clean; list changed files, never their secret contents)
   - `git fetch origin` then `git rev-parse origin/main` (is `main` newer than the base?)
2. Read, at that revision: `STATE.md`, the newest file in `ops/sessions/` for this ticket (or the newest overall), `docs/wiki/README.md`, the accepted ADRs in `docs/adr/`, and the assigned work order in `docs/work-orders/`.
3. Read the "Protected paths" list in `AGENTS.md`.
4. Report, labelling each line VERIFIED, REPORTED or UNKNOWN:

```
Ticket / SUP IDs / acceptance IDs:
Authorized by (Luke, where and when):
Branch + base SHA + HEAD SHA + dirty?:
Owned paths:
Protected paths this ticket must not touch:
Independent reviewer:
STATE.md writer (me or someone else):
Stop conditions:
Conflicts or stale state found:
```

5. If the work order, authorization or reviewer is missing, stop after the report: the session stays read-only until Luke resolves it.
