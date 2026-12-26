# Bug Fix: Staff Desk "Back to bot" and "Close case" failures on claimed/new cases

- **Slug**: back-to-bot-fails
- **Fixed**: 2026-12-26
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Fixed two interlocking Staff Desk UI/API mismatches on `d59e13c`/`5ea9d58` while preserving frozen `contracts/states.md` §2/`I4` and the DEF-2 strict resolve gate:
1. Exposed `conversation.open_case_count` and `triage.category_saved` / `triage.saved_category` from `loadScopedCaseDetail`.
2. Gated **Back to bot** while open cases remain, added EN/NL `friendlyError` mappings for `unresolved_cases_exist` and `not_in_human_mode`, and rendered an explicit unsaved-category placeholder (`Choose topic…` / `Kies onderwerp…`) + missing-field notice when `category_saved === false` so operators can save `Intake` directly and close → hand back cleanly.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `src/desk/triage-store.ts` | modified | Added optional `category_saved` and `saved_category` fields to `CaseTriageMeta`. |
| `src/desk/desk-store.ts` | modified | Computed `open_case_count` from conversation cases (count-only, I7-safe) and returned `category_saved` + `saved_category` in `loadScopedCaseDetail`. |
| `desk/desk.js` | modified | Added EN/NL strings (`errUnresolvedCases`, `errNotInHumanMode`, `handbackNeedClose`, `chooseCategory`); mapped `unresolved_cases_exist` & `not_in_human_mode` in `friendlyError()`; disabled **Back to bot** while `open_case_count > 0`; rendered unsaved category placeholder `<option value="" selected disabled>` and surfaced missing `Topic`/`Onderwerp` in `missingResolveFields()`. |
| `src/desk/handback-resolve-ui.test.ts` | added | Added 3 EN/NL unit/UI regression tests (written RED first, now GREEN). |
| `src/desk/desk.integration.test.ts` | modified | Added PostgreSQL integration assertions for `open_case_count` (1 → 0 across resolve) and `category_saved` / `saved_category` (`false`/`null` → `true`/`"pay"`). |
| `.specify/bugs/telegram-staging-no-reply/assessment.md` | added | Committed read-only staging diagnosis assessment (synthetic/redacted only). |
| `.specify/bugs/back-to-bot-fails/assessment.md` | added | Committed bug assessment contract for this fix. |

## Diff Highlights

- `src/desk/desk-store.ts`: `open_case_count: convCases.filter((c) => c.state !== "resolved").length` on `conversation`, and `category_saved: savedCategory !== null, saved_category: savedCategory` on `triage` (retaining inferred `category` for backward compatibility).
- `desk/desk.js`: `friendlyError()` maps `unresolved_cases_exist` and `not_in_human_mode` in EN & NL; **Back to bot** sets `disabled aria-disabled="true"` with tooltip when `open_case_count > 0`; `<select data-triage="category">` renders an explicit unsaved placeholder option when `category_saved === false` so selecting `intake` triggers `onchange` and persists `case_triage_meta.category`.

## Tests Added or Updated

- `src/desk/handback-resolve-ui.test.ts::Back to bot is disabled with EN/NL tooltip while open_case_count > 0, and enabled when 0` — verifies disabled state, tooltip, zero API call when disabled, and enabled POST `/handback` once resolved (`open_case_count === 0`).
- `src/desk/handback-resolve-ui.test.ts::friendlyError maps 409 unresolved_cases_exist and not_in_human_mode cleanly in EN and NL (never generic)` — verifies stale-tab 409 responses never fall back to `"Something went wrong. Please try again."`.
- `src/desk/handback-resolve-ui.test.ts::unsaved category shows placeholder option + missing Category warning in Close case drawer and saves intake on change (EN & NL)` — verifies placeholder option, no pre-selected `intake`, missing `Topic`/`Onderwerp` notice in Close case drawer, and `PATCH /triage` on selecting `intake`.
- `src/desk/desk.integration.test.ts::ENG-03 D1–D6, D8–D9 full PostgreSQL lifecycle...` — verifies `open_case_count` and `category_saved`/`saved_category` against real PostgreSQL before triage save, after triage save, and after resolve.

## Local Verification

- Commands run:
  - RED phase: `node --test src/desk/handback-resolve-ui.test.ts` → `3/3 FAIL` (reproduced all 3 defects before edits).
  - GREEN phase: `git diff --check` → `PASS`; `npm run check` (`tsc --noEmit`) → `PASS`; `npm test` → `172/172 PASS (0 fail, 0 skipped, 0 todo)`.
  - PostgreSQL integration suites: verified via GitHub Actions CI (`postgres-service-wo1b-gate`, `integration-core-and-persistence`, `integration-adapters-desk-and-pipelines`) — local Docker Desktop engine not running.
- Manual checks: Live browser screenshots captured against local preview of `desk/` verifying disabled **Back to bot** + unsaved `Choose topic…` + Close case missing-field notice, and enabled **Back to bot** after topic save + resolve.

## Deviations from Assessment

- EN label for `fields.category` in existing `desk/desk.js` is `"Topic"` (NL: `"Onderwerp"`), so the unsaved placeholder uses `"Choose topic…"` / `"Kies onderwerp…"` to match the existing field label verbatim.

## Follow-ups

- After independent `ENG-04` review PASS and Luke's merge + explicit staging deploy approval, verify the full **Choose topic → Close case → Back to bot → Telegram reply** flow on staging and update `STATE.md` staging SHA.
