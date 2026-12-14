# Session Receipt — Telegram Live Channel + Migration 0006 (`LIVE — test period`)

- **Ticket / agent / time (with timezone):** Telegram LIVE channel (`feat/telegram-demo-transport`, PR #31 Codex ENG-04 re-gate Race 1 & Race 2 fix pass) / Antigravity (Builder) / 2026-12-14 18:30 CET
- **Repository + branch + full base and tested HEAD SHAs + dirty?:**
  - Repository: `lukevforstman/worker-desk`
  - Branch: `feat/telegram-demo-transport` (existing branch, same Draft PR #31)
  - Base `main`: `734e297349ba37b05cac5f299e36af1e9b8e84b9`
  - Prior SHAs on branch: `7c8a283fcf2930d006079593da4e37daf9ed95b0` (v1), `5f5875c7368690bee4983db5febde98a0ff5cac7` (V2), `9620bf93566fdc8a02fa9ce434794ec1fce15e1f` (6-blocker pass — 4/6 PASS, 2 races remaining)
  - Tested Race 1 + Race 2 fix commit SHA: recorded on Draft PR #31 head (clean working tree)
  - PR: Draft PR #31 (`https://github.com/lukevforstman/worker-desk/pull/31`), titled `feat(telegram): Telegram live channel + migration 0006` (NOT merged, NOT deployed)
- **Codex ENG-04 Re-Gate 2 Races Fixed (no new features, no spec changes, `contracts/` untouched):**
  1. **Race 1 — Disclosure marker inside intake transaction + atomic once-only claim:**
     - Added optional transactional `onBeforeCommit(trx, receipt)` hook to `persistStage1CaseIntake` (`src/core/cases/lifecycle.ts`) and `persistStage1FaqAtomic` (`src/integration/stage1-pipeline.ts`). `createStage1TelegramIngress` now persists `desk_telegram_routes` + `disclosed_at` + `disclosure_notice_key` (`tg:disclosure:...`) + `disclosure_state = 'pending'` + `persistence_conversations.first_contact_disclosed_at` + `desk_telegram_updates` **inside the exact same PostgreSQL transaction** as the case/FAQ intake receipt — marker and case/FAQ commit or roll back atomically together.
     - Added `disclosure_state` (`pending | sending | delivered | unknown`) and `disclosure_claim_id` to `desk_telegram_routes` (`migrations/0006_telegram_routes.up.sql`, `src/core/persistence/database.ts`).
     - Added atomic conditional row-level claim `claimTelegramDisclosureForSend` (`UPDATE desk_telegram_routes SET disclosure_state = 'sending', disclosure_claim_id = $claimId WHERE ... AND disclosed_at IS NOT NULL AND disclosure_delivered_at IS NULL AND COALESCE(disclosure_state, 'pending') = 'pending' AND opted_out_at IS NULL RETURNING ...`) and `completeTelegramDisclosureClaim` (`delivered` / `failed`->`pending` / `unknown`) in `src/adapter/telegram/telegram-store.ts`.
     - Initial webhook delivery, webhook replay (`telegram-ingress.ts`), and `retryPendingTelegramDisclosures` (`src/vps-start.ts`) ALL go through the exact same atomic claim — only the single winner sends; losers never send or retry.
  2. **Race 2 — Recheck opt-out after pacing wait + atomic per-conversation coordination with STOP:**
     - Exported shared `TelegramConversationLock` from `src/adapter/telegram/telegram-outbound.ts` and shared ONE instance per runtime in `buildTelegramLiveComponents` (`src/vps-start.ts`) between `createStage1TelegramIngress` and `createTelegramOutboundSender`.
     - Pacing wait (`await rateLimiter.acquireSlot(req.conversation_id)`) runs outside the lock so `STOP` is never blocked during a wait; after `acquireSlot` returns, `sendViaTelegram` acquires `conversationLock.run(req.conversation_id, ...)`, performs a **second fresh `isOptedOut` read** immediately before `fetch`, and executes `fetch` atomically inside the lock. `createTelegramOptOutConfirmationSender` (`bypassOptOutCheckForStopConfirmation: true`, independent rate limiter) remains exempt.
     - `markTelegramOptedOut` (`src/adapter/telegram/telegram-store.ts`) atomically sets `opted_out_at` with `WHERE opted_out_at IS NULL RETURNING worker_ref` returning `{ newlyOptedOut }` so concurrent STOPs emit at most **1** opt-out confirmation.
- **Untouched (`0` files changed vs `main`):** `contracts/`, `fixtures/`, `migrations/0001*`–`0004*`, `src/core/routing/`, `src/adapter/waha/`, PR #30 (`feat/faq-sync-editor`), `main`.
- **Commands run + real results (VERIFIED — Own Run on Disposable PostgreSQL 18.7):**
  - `npm run check` (`tsc --noEmit`): **PASS** (`0` errors)
  - `git diff --check`: **PASS** (`0` issues)
  - Frozen paths diff vs `734e297349ba37b05cac5f299e36af1e9b8e84b9`: **PASS** (`CONTRACTS_AND_FROZEN_CHANGED=0`)
  - `npm test`: **PASS** — `21/21` pass, `0` fail, `0` skipped
  - `npm run test:baseline`: **PASS** — `15/15` pass, `0` fail, `0` skipped
  - `src/adapter/telegram/telegram-adapter.integration.test.ts`: **PASS** — `16/16` pass, `0` fail, `0` skipped (`3` v1 + `5` V2 + `6` blocker probes + `2` race probes)
  - Full `src/**/*.test.ts` (21 files, disposable PostgreSQL 18.7): **PASS** — `171/171` pass, `0` fail, `0` skipped
  - **Combined total:** **207/207 PASS, 0 fail, 0 skipped** (`205` previous + `2` new race probe tests)
- **UNVERIFIED (not yet executed; out of scope for local PR build):**
  - Webhook registration (`setWebhook`) and HTTPS routing on the real VPS (`srv2175850`)
  - One-message live test with a person Luke gave the `@handle` to via real Telegram BotFather bot → Staff Desk → phone
  - Live test-period / rehearsal operation with real participants
- **Independent reviewer / review revision and status:**
  - Codex (ENG-04) — Pending independent re-review on new Draft PR #31 HEAD SHA.
- **Next owner + next smallest step:**
  - Codex (ENG-04): independently re-review Draft PR #31 (`feat/telegram-demo-transport`) new HEAD on disposable PostgreSQL and record PASS/FAIL verdict.
