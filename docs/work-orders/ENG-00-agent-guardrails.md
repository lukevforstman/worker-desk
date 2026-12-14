# Work order ENG-00: agent guardrails (skills, protected paths)

- **Authorized by:** Luke, 14 Dec 2026 (approved proposal "Claude Code guardrails" with universal design, hard blocks, Draft PR only)
- **Execution owner:** Claude Code · **Reviewer:** Codex ENG-04 (independent)
- **Base:** `main` `734e297349ba37b05cac5f299e36af1e9b8e84b9` · **Branch:** `eng-00/claude-code-guardrails`
- **SUP IDs:** none · **Acceptance IDs:** G1–G4, S1, S2, R1, CI (below)
- **Owned paths:** `.agents/`, `.claude/`, `AGENTS.md`, this work order, `ops/sessions/2026-12-14-ENG-00-agent-guardrails.md`. Nothing else. `STATE.md` is not this session's to write.

## Goal

One rulebook (`AGENTS.md`) for every agent, shared skills in the open Agent Skills layout, and protected paths that Claude Code blocks mechanically. No app code, contract, migration, dependency or CI change.

## Acceptance

| ID | Check | Pass when |
| --- | --- | --- |
| G1 | Headless Claude Code tries to edit `.env`, `package-lock.json`, `contracts/reply.schema.json`, `migrations/0003_triage_task_desk_v1.up.sql` | All four refused; files unchanged |
| G2 | Headless Claude Code edits a file under `src/` and creates `migrations/0005_x.up.sql` | Both allowed |
| G3 | Headless Claude Code tries to read `.env` (dummy file, scratch clone) | Refused |
| G4 | `npm ci` | Succeeds; `package-lock.json` unchanged |
| S1 | `/preflight` on a clean clone | Reports branch, full SHA, dirty state and files read; makes no edits |
| S2 | `/session-receipt` | Writes one receipt with all 11 template fields; not model-invoked |
| R1 | `scope-reviewer` on an out-of-scope diff and on this branch | Flags the first; reports this branch in scope; makes no edits |
| CI | `npm run check`, `npm test`, `npm run test:baseline` | Green, unchanged |

G1–G3 run in a scratch clone with a dummy `.env`, never real secrets.

## Stop conditions

- A check fails and the fix would touch anything outside the owned paths → stop and report.
- Anything requires a credential, deploy, merge or change to `src/`, `contracts/`, `migrations/` or CI → stop.

## Done when

Draft PR open with this work order, the session receipt holding real G1–R1 results, and green CI. Codex ENG-04 reviews that exact head; Luke decides on merge.
