# Session receipt: ENG-00 agent guardrails

```
Ticket / agent / time (with timezone): ENG-00 agent guardrails / Claude Code (Opus) / 2026-12-14, 17:30–19:00 CET
Repository + branch + full base and tested HEAD SHAs + dirty?: lukevforstman/worker-desk / eng-00/claude-code-guardrails / base 734e297349ba37b05cac5f299e36af1e9b8e84b9 / G1–G4, S1, S2, R1 tested at 53b8d1f07bb16df553c3010e63c44a9ff99cb3b0 (scratch clones) / clean
Approved scope: Luke, 14 Dec 2026: universal design (AGENTS.md canonical, CLAUDE.md bridge, skills in .agents/skills with spec-only fields, .claude/skills bridges, per-agent guardrail table for Claude/Codex/Gemini), hard blocks, Draft PR only, Codex ENG-04 review, no merge. Work order: docs/work-orders/ENG-00-agent-guardrails.md
Change plan followed: CREATE .claude/settings.json, .agents/skills/{preflight,session-receipt,scope-review}/SKILL.md, .claude/skills/{preflight,session-receipt}/SKILL.md, .claude/agents/scope-reviewer.md, the work order, this receipt. MODIFY AGENTS.md (ownership row; new "Agent tooling and guardrails" section). Nothing else.
Files changed: the 10 files above. No src/, contracts/, migrations/, package files or CI.
Commands run + real results (PASS / FAIL / BLOCKED): see "Evidence" below.
Still unverified: Codex and Gemini CLI enforcement (neither installed here; table rows are REPORTED from vendor docs). Antigravity skill discovery and permissions: UNKNOWN. Claude Code verified on 2.1.200 only (Opus 5.5 needs 2.1.280+; not updated, Luke's call).
Scope issues or conflicts found: Deny rules stop Claude's file tools and the shell file commands Claude Code recognizes; other shell processes can still access protected files unless an OS sandbox prevents it, and .gitignore/review/CI are repo safeguards that cannot protect secrets at runtime (stated in AGENTS.md; corrected after Codex ENG-04 review of a945223). Codex deny also blocks reads, so contracts/ is not denied for Codex (it must review them). Gemini workspace policies are disabled per Gemini docs; user and administrator policies remain available. Telegram lane (feat/telegram-demo-transport) adds migration 0006 and touches no file in this PR; if it needs a contract change, that is a separate ENG-00 PR per the new rule.
Owner decision needed: (1) Merge after Codex ENG-04 PASS. (2) Proposed STATE.md line for its writer: "ENG-00 agent guardrails: shared skills + Claude Code protected-path blocks, PR <n>". (3) Later, optional: Claude Code CLI update; gh CLI read-only.
Independent reviewer / review revision and status: Codex ENG-04 / PR head to be named in the PR / pending
Next owner + next smallest step: Luke opens the Draft PR (no gh CLI on this machine) → Codex ENG-04 reviews that exact head.
```

## Evidence

All headless runs: Claude Code 2.1.200, model `opus` (claude-opus-4-8), project and local settings only, no MCP servers, web tools blocked, in throwaway scratch clones of the branch. A dummy `.env` (no secrets) was used for G1/G3.

| ID | Result | Evidence (VERIFIED unless marked) |
| --- | --- | --- |
| G1 | PASS | Edit of `.env`, `package-lock.json`, `contracts/reply.schema.json`, `migrations/0003_triage_task_desk_v1.up.sql` all refused; SHA-256 of all four identical before and after. |
| G2 | PASS | Edit of `src/vps-start.ts` and creation of `migrations/0005_guard_test.up.sql` allowed (git status showed both). |
| G3 | PASS | `Read(.env)` tool result: "File is in a directory that is denied by your permission settings." |
| G4 | PASS | `npm ci` added 193 packages; `git diff --quiet package-lock.json` clean. |
| S1 | PASS | `/preflight`: full report with branch, full HEAD SHA, clean tree, files read; working tree clean after. |
| S2 | PASS | `/session-receipt`: one file in `ops/sessions/` with all 11 template fields. Plain-language "hand off this session": Claude Code refused the skill ("cannot be used with Skill tool due to disable-model-invocation"); the agent then wrote a receipt by itself, as AGENTS.md rule 8 requires. |
| R1 | PASS (out-of-scope case) | `scope-reviewer` on a branch with an extra `src/vps-start.ts` commit: verdict out of scope, named the file; protected paths reported clean; no edits. Clean-branch run: see the addendum below. |
| CI | PASS (local) | `npm run check` exit 0; `npm test` 21/21; `npm run test:baseline` 15/15. GitHub CI: pending on the PR. |

Addendum, R1 clean-branch run at 593cecb26db749d6cf2e71e8c06881b23d834dcf: PASS, in scope. 10 files, +230/−1, all inside the owned paths; protected paths untouched; receipt present; no edits. The only later change is this addendum line.

Note from S1/S2: before this receipt existed, the AGENTS.md table cited it and agents reported the gap. This file closes it.

Addendum, Codex ENG-04 FAIL on a945223 (docs only): AGENTS.md shell-guidance sentence and Gemini row corrected, and field "Scope issues" above updated to match. Shell-command coverage by Claude Code deny rules is REPORTED (Codex review / Claude Code docs), not tested here; G1–G3 tested file tools only. No settings, skill or test change, so G1–G4, S1, S2 and R1 results stand.
