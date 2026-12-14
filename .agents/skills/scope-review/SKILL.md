---
name: scope-review
description: Read-only check, before opening a PR, that a branch diff stays inside its work order. Use when the user asks for a scope review or before a PR is opened. Flags files outside owned paths, protected-path changes, parallel v2 files, oversized PRs and migrations without a down file.
---

# Scope review

A self-check for the builder. It does not replace the independent ENG-04 review.

Read-only. Use only `git diff`, `git log`, `git show`, `git status`, `git ls-files` and file reads. Never edit, commit or push.

## Inputs

- The work order (`docs/work-orders/...`) and its owned paths. If none is given, ask for it; without it, report UNKNOWN for check 1.
- Base: `origin/main` unless the work order pins another base SHA.

## Checks

Run `git diff --name-status <base>...HEAD` and `git diff --shortstat <base>...HEAD`, then report each check as PASS, FLAG or UNKNOWN with the file names:

1. Owned paths: every changed file is inside the work order's owned paths, or is its own session receipt in `ops/sessions/`.
2. Protected paths: no change to any path in the "Protected paths" list in `AGENTS.md`, unless the work order explicitly authorizes it.
3. No parallel versions: no new file or folder named `v2`, `new`, `old`, `copy` or similar next to an existing one; code that a new file replaces is deleted in the same diff.
4. Size: changed lines (insertions + deletions) about 400 or fewer. Over that, FLAG with the count.
5. Migrations: every new `migrations/NNNN_*.up.sql` has a matching `.down.sql`, and numbering continues from the highest number on the base.
6. Receipt: the diff contains a session receipt in `ops/sessions/` for this ticket.

## Output

One table with the six checks, then a one-line verdict: "In scope" or "Out of scope: <reasons>". Label it as a builder self-check.
