# Quickstart Validation Guide: Slice 1 (`002-desk-nav-controls-foundation`)

**Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

Use this guide during `/speckit-implement` and `/speckit-bug-test` to validate every Slice 1 acceptance criterion end-to-end.

## 1. Automated Verification Commands

```powershell
# 1. Strict TypeScript check
npm run check

# 2. Slice 1 unit/UI tests (RED before implementation -> GREEN after)
node --test src/desk/slice1-nav-controls-foundation.test.ts

# 3. Full unit + contract suite (zero regressions across all existing suites)
npm test

# 4. Whitespace & diff hygiene
git diff --check
```

PostgreSQL integration tests run automatically in GitHub Actions CI (`postgres-service-wo1b-gate`, `integration-core-and-persistence`, `integration-adapters-desk-and-pipelines`) against disposable PostgreSQL 18.7, covering:
- Persistent `desk_staff_duty` surviving fresh `createDeskServer` re-initialization.
- Unified `POST /api/cases/:id/wait` with `waiting_on` + `next_update_due`.
- Explicit Desk SPA routes (`/`, `/board`, `/cases/:id`, `/conversations`, `/faqs`) vs strict `/admin*` isolation (`401`/`403`).

## 2. Synthetic Browser Verification (Desktop `1440×900` & Phone `390×844`)

Verify via headless Edge CDP against a local synthetic server (zero real worker data):

1. **Navigation & Back**:
   - Open `/` → full Board; click a case → URL updates to `/cases/:id`; trigger browser Back → returns cleanly to `/` full Board.
   - Open `/conversations` directly → Conversations list loads immediately; open `/faqs` directly → FAQ Studio loads immediately.
2. **Controls Drawer & Guarded Kill Switch**:
   - Sign in as `joost` (lead) → open **Controls** drawer → click **Pause bot…** → confirm 2nd confirmation step appears before `POST /api/controls/automation` fires.
   - Sign in as `elvijs` (non-lead) → open **Controls** drawer → verify read-only bot status with no toggle button.
3. **Close Case + Opt-in Handback & Zero `window.prompt()`**:
   - On single-open-case conversation → click **Close case** → verify modal opens with **unchecked** `☐ Also hand back to bot after closing`.
   - Click `Release` / `Reopen` → verify inline reason drawer opens (`window.prompt` is never invoked).
4. **Telegram-Clean Workspace & `Now / Worker / History` Accordions**:
   - Open a Telegram case on desktop (`1440×900`) → zero `No time limit` badges; **Now** expanded, **Worker** compact (empty codes omitted), **History** collapsed; `Next action`/`Next step`/manual `Due` hidden from default **Now** view.
   - Open same case on phone (`390×844`) → switch to **Details** → **Now** accordion open, **Worker** & **History** collapsed, zero horizontal overflow, ≥44px touch targets.
5. **Unified Wait + Task Cards + Browser Alerts**:
   - Click **Wait ▾** → select `Waiting on worker` + `Tomorrow 09:00` → case moves to Waiting with synchronized metadata.
   - Create a Task Card with 1-tap `+2h` preset → verify overdue/today pill, `Snooze`, `Done`, and PII guard on IBAN input.
   - Trigger incoming urgent case on background poll → verify `document.title` updates to `(N) Worker Desk` with zero worker text/PII in title or alerts.
