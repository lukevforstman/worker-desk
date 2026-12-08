# 2026-12-08 · ENG-00 · v0.3 baseline import and "Failed to fetch" reproduction

Ticket / agent / time: ENG-00 · Claude (integrator) · 2026-12-08 ~17:30 Europe/Amsterdam
Branch + commit: eng-00/baseline-v0.3 (see PR)
Approved scope: ENG-00 first assignment (Notion 04): import v0.3, run existing tests, try to reproduce the browser fetch failure through the served entry point, record exact observations. No accounts, no deploy, no fixes to v0.3.
Change plan: CREATE baseline/v0.3 (unchanged copy), baseline/README.md, baseline/repro/fetch-failure.mjs; MODIFY package.json (test:baseline), CI (run baseline), .gitignore (demo sqlite).

## Input
ZIP uploaded by Luke in the project thread, 10 entries, 31,108 bytes unpacked, SHA-256 04fb7840…63dcd. Code read before running: local HTTP server on 127.0.0.1:8787, node:sqlite, no outbound network calls.

## Tests
- VERIFIED: `node --test` on pilot.test.mjs + channel.test.mjs → PASS 15/15 on Node v22.23.5 (matches the shipped TEST-RESULTS.txt names, which were run on Node 24 per its README).
- Node prints "ExperimentalWarning: SQLite is an experimental feature" on start. Harmless, but it looks alarming.

## "Failed to fetch": browser reproduction (headless Chrome via Playwright)
| Scenario | How opened | Result |
| --- | --- | --- |
| A | `node server.mjs`, page at http://127.0.0.1:8787 | Works. FAQ reply shown; payroll case created, claimed, resolved. No console errors. |
| B | same server, http://localhost:8787 | Works. No errors. |
| C | index.html opened directly as a file (double-click, file:///…/index.html) | **"Failed to fetch"** in both the queue error and reply box. Console: CORS blocked `file:///api/cases` and `file:///api/intake`, net::ERR_FAILED. |
| D | page loaded from server, then server stopped (terminal closed / Ctrl+C / crash) | **"Failed to fetch"** in reply box on next action. Console: net::ERR_CONNECTION_REFUSED. |

Conclusion (REPORTED → likely, not confirmed for Luke's PC): the message appears exactly when the page is not talking to a running server, either because it was opened as a file (C) or because the server was not running or stopped (D). On Node older than 22.5, `node:sqlite` does not exist, so the server fails to start, which leads to D or a browser "can't connect" page. Which one Luke hit is UNKNOWN until we have his address bar URL, `node --version`, and the terminal output.

Implication for ENG-03: the desk must show an actionable message when the backend is unreachable or the page is opened from disk (already an ENG-03 pass criterion in Notion 04). Not fixed in v0.3 by design: the baseline stays unchanged.

## Still unverified
Luke's actual environment (OS, browser, Node version, URL). No real provider events were tested; v0.3 fixtures are Chatwoot-shaped.

## Owner decision needed
Luke: send address bar URL + `node --version` + terminal text from a failing attempt, or confirm it was opened by double-click. Contract review/freeze still open.

## Next owner + next smallest step
Luke reviews the PR and the contracts. Then ENG-00 closes with the contract freeze, and ENG-01/ENG-02 work orders are issued.
