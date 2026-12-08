# Work order ENG-00b: local environment on Luke's machine

- **Execution owner:** Agent assigned by Luke with access to Luke's computer · **Reviewer:** Independent reviewer designated for this work order
- **SUP IDs:** none · **Acceptance IDs:** none (setup only)
- **Owned paths:** `ops/sessions/` (receipt), `STATE.md` (one line). Nothing else.

## Goal

Prove the repo runs on Luke's machine: install, typecheck, tests, the v0.3 reference, and a healthy local PostgreSQL. No feature code.

## Steps

1. Complete the shared assignment preflight in [AGENTS.md](../../AGENTS.md).
2. Report the machine: OS, `node --version`, `npm --version`, `docker --version`, `git --version`. If Node isn't 24, use nvm/fnm with `.nvmrc`.
3. Follow `docs/wiki/08-local-setup.md` exactly. Record each command and its real result.
4. Start the v0.3 reference server, open http://127.0.0.1:8787, run the FAQ example and the payroll example, then stop it. Record what you saw. If "Failed to fetch" appears, record the URL, browser console and server output.
5. Stop the database (`docker compose down`, keep the volume).
6. On `eng-00b/local-env-receipt`, add `ops/sessions/YYYY-MM-DD-ENG-00b.md` using the receipt in `AGENTS.md`. Update the "Last verified result" in `STATE.md` only if assigned as its writer. Open a PR for independent review.

## Stop conditions

- Any test fails → record output, stop, don't change tests or contracts.
- Docker isn't installed → ask Luke; don't install system software without his OK.
- Anything asks for a Meta login, VPS access, payment or real data → stop.

## Done when

The PR holds a receipt showing: typecheck PASS, `npm test` PASS, `npm run test:baseline` 15/15, database healthy, v0.3 page served and working (or the exact failure recorded).
