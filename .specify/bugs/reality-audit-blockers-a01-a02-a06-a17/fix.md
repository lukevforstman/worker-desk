# Bug Fix: Reality Audit Blockers (A01, A02, A06/A12, A17, A18)

- **Slug**: reality-audit-blockers-a01-a02-a06-a17
- **Fixed**: 2026-12-26T22:45:00+01:00
- **Status**: applied (Draft PR only — NOT merged, NOT deployed)

## Summary

Closed the critical and high reality-audit blockers before any further staging deploy or client demo:
1. **A01 (CRITICAL):** Replaced `username === password` login in `staging` with strictly env-backed, fail-closed staff passwords (`DESK_STAFF_PASSWORD_JOOST`, `DESK_STAFF_PASSWORD_ELVIJS`, `DESK_STAFF_PASSWORD_DORINE`) using constant-time comparison, preserving explicit local-only dev fallback when `environment === "local"`, and removed staff username hints from `desk/index.html`.
2. **A01/A17 (CRITICAL/LOW):** Scrubbed the live staging hostname and VPS IPv4 from all tracked files (replacing test IPs with RFC 5737 `203.0.113.10` and doc hostnames with `staging.example.invalid`) and added a unit test guarding against regressions.
3. **A02 (CRITICAL):** Removed the literal `[SYNTHETIC]` prefix from `SUP-02` payroll worker acknowledgment text (`SYNTHETIC_PAYROLL_ACK_TEXT` in `src/core/policy/policy-engine.ts`) and asserted zero `[SYNTHETIC]` across every `selectCaseWorkerNotice()` path.
4. **A06/A12 (HIGH/MEDIUM):** Synced `STATE.md`, `README.md`, `AGENTS.md` (`migrations/0001`–`0010`), `.env.example` (names only, zero values), and committed `specs/002-desk-nav-controls-foundation/`.
5. **A18 (LOW):** Added minimal per-IP exponential backoff rate limiting (`429 rate_limited` + `Retry-After`) on `POST /api/auth/login` with localized EN/NL UI error copy.

## Changes

| File | Change | Notes |
| --- | --- | --- |
| `src/desk/desk-store.ts` | modified | Added `DESK_STAFF_PASSWORD_ENV_VARS`, `loadDeskStaffPasswords`, `verifyDeskStaffLogin` (fail-closed in staging, local-only fallback). |
| `src/desk/desk-server.ts` | modified | Wired env-backed staff auth and `createLoginRateLimiter` (`429` + `Retry-After`) on `POST /api/auth/login`. |
| `desk/index.html` | modified | Removed `joost / elvijs / dorine` login placeholder hints; added `autocomplete="username"` / `current-password`. |
| `desk/desk.js` | modified | Added localized `errRateLimited` (EN/NL) and localized login input placeholders. |
| `src/core/policy/policy-engine.ts` | modified | Removed literal `[SYNTHETIC]` prefix from `SUP-02` payroll notice; clean human text with zero SLA/policy promise. |
| `src/desk/staging-auth-and-hygiene.test.ts` | added | RED→GREEN tests for A01 staging fail-closed auth, HTML placeholder hygiene, A17 tracked-file host/IP scan, and A18 rate-limiter backoff. |
| `src/desk/desk.integration.test.ts` | modified | Added PostgreSQL HTTP integration test verifying staging fail-closed auth, env password login, and `429` backoff. |
| `src/core/policy/wo3-always-reply.test.ts` | modified | Added A02 assertions verifying zero `[SYNTHETIC]` prefix and zero SLA promise across all `selectCaseWorkerNotice()` paths. |
| `src/core/ai/ollama-provider.test.ts`, `src/core/ai/wo6-classifier-wiring.test.ts` | modified | Replaced real VPS IP with RFC 5737 `203.0.113.10`. |
| `src/desk/admin-health.integration.test.ts`, `.specify/bugs/*/assessment.md` | modified | Replaced live staging hostname with `staging.example.invalid`; updated staging auth test fixtures to pass synthetic env passwords. |
| `src/integration/wo1b-gate.integration.test.ts`, `src/core/cases/faq-staging-serving.integration.test.ts`, `src/core/cases/wo4-faq-cards-v2.integration.test.ts`, `src/desk/worker-masking.integration.test.ts`, `src/integration/intake-conversation.integration.test.ts` | modified | Passed explicit synthetic `DESK_STAFF_PASSWORD_*` env vars to staging `createDeskServer` test fixtures so fail-closed staging auth is respected across all PG integration suites. |
| `STATE.md`, `README.md`, `AGENTS.md`, `.env.example` | modified | Synced truth docs to post-PR #67 `e8d31ba`, `0001`–`0010` migrations, and complete variable names list (zero values). |
| `specs/002-desk-nav-controls-foundation/**` | added | Committed clean Spec 002 Slice 1 specification, plan, data model, contracts, quickstart, checklist, and tasks. |

## Required Staging Env Variables Before Deploy (Names Only)

Luke must set these 3 secrets in staging `.env` before deploying this PR (otherwise staging Staff Desk login fails closed with `401` by design):
- `DESK_STAFF_PASSWORD_JOOST`
- `DESK_STAFF_PASSWORD_ELVIJS`
- `DESK_STAFF_PASSWORD_DORINE`
