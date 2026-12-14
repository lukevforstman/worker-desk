# Session Receipt — Telegram Live Channel + Migration 0006 (`LIVE — test period`)

- **Ticket / agent / time (with timezone):** Telegram LIVE channel (`feat/telegram-demo-transport`, PR #31 Codex ENG-04 6-blocker fix pass) / Antigravity (Builder) / 2026-12-14 18:10 CET
- **Repository + branch + full base and tested HEAD SHAs + dirty?:**
  - Repository: `lukevforstman/worker-desk`
  - Branch: `feat/telegram-demo-transport` (existing branch, same Draft PR #31)
  - Base `main`: `734e297349ba37b05cac5f299e36af1e9b8e84b9`
  - Prior v1 SHA (superseded): `7c8a283fcf2930d006079593da4e37daf9ed95b0`
  - Prior V2 SHA (Codex ENG-04 FAIL): `5f5875c7368690bee4983db5febde98a0ff5cac7`
  - Tested V2 fix commit SHA: recorded on Draft PR #31 head (clean working tree)
  - PR: Draft PR #31 (`https://github.com/lukevforstman/worker-desk/pull/31`), titled `feat(telegram): Telegram live channel + migration 0006` (NOT merged, NOT deployed)
- **Codex ENG-04 6 Blockers Fixed (no new features, no spec changes, `contracts/` untouched):**
  1. **First FAQ still creates case:** Added `createStage1TelegramIngress` in `src/integration/stage1-pipeline.ts` (mirroring `createStage1MetaIngress`) and wired `buildTelegramLiveComponents` in `src/vps-start.ts` through `createStage1InboundSink` → `routeInbound` with `firstContact: false` (since Telegram delivers its own canonical EN/NL disclosure). First message matching an approved FAQ card (`"Where can I get my payslip?"`) delivers disclosure + approved FAQ answer with **zero cases**; non-FAQ creates a case.
  2. **Disclosure recorded only after send succeeds:** Added durable `disclosure_delivered_at`, `disclosure_locale`, `disclosure_notice_key` columns to `desk_telegram_routes` (Migration 0006). `telegram-ingress.ts` now persists `disclosed_at` + `first_contact_disclosed_at` + `disclosure_notice_key` (`tg:disclosure:...`) durably AT COMMIT TIME BEFORE any network send, and only marks `disclosure_delivered_at` after Telegram accepts the notice. Failed sends retry via `retryPendingTelegramDisclosures` or replay using the exact idempotent key `tg:disclosure:...` and never send disclosure twice or leave a committed case undisclosed.
  3. **Serialize disclosure/STOP per conversation:** Replaced `update_id`-only in-flight tracking in `src/adapter/telegram/telegram-ingress.ts` with a per-`conversation_id` FIFO serialization lock (`withConversationLock`) covering `update_id` dedup, route state reads, `STOP`, rate limiting, message intake, and disclosure delivery — strictly one at a time per conversation, leaving other conversations unaffected.
  4. **STOP before rate limit; opt-out blocks sends:** Moved `STOP` / `/stop` handling BEFORE `rateLimiter.checkAndRecord` in `src/adapter/telegram/telegram-ingress.ts` (STOP never counts toward the 10/min limit and is never rate-limited). Enforced opt-out at send time across three layers using opaque `worker_ref`: `markTelegramOptedOut` suppresses already-queued pending replies in `persistence_effects`, `dispatchPendingReplies` skips opted-out workers in peek + locked check, and `createTelegramOutboundSender` refuses sends with `{ ok: false, error_code: 403 }`. Dedicated `createTelegramOptOutConfirmationSender` delivers only the single opt-out confirmation.
  5. **Channel-aware dispatch:** Added `channel?: "all" | "telegram" | "whatsapp"` to `recoverInterruptedSends` and `dispatchPendingReplies` in `src/integration/outbound-dispatch.ts`. Telegram webhook/retry uses `channel: "telegram"` (`conv_tg_%`), Meta/WAHA webhooks use `channel: "whatsapp"` (`NOT LIKE 'conv_tg_%'`), Staff Desk `createStaffReply` scopes by conversation prefix, and `createTelegramOutboundSender` / `createMetaOutboundSender` reject cross-channel conversations with `400`.
  6. **Reject template endpoint on Telegram:** `sendTemplateReplyGuarded` in `src/desk/triage-store.ts` rejects `conv_tg_*` cases before any DB writes with HTTP `400` (`channel_not_supported`, zero case_events/outbox/staff_replies/sends), and `createMetaTemplateSender` in `src/adapter/meta/meta-outbound.ts` rejects `conv_tg_*` directly with `{ ok: false, error_code: 400 }` (zero network calls).
- **Files changed vs `main` `734e297349ba37b05cac5f299e36af1e9b8e84b9` (19 files):**
  - `desk/desk.css`
  - `desk/desk.js`
  - `docs/runbooks/telegram-live.md` *(replaces deleted `docs/runbooks/telegram-demo.md`)*
  - `migrations/0006_telegram_routes.down.sql`
  - `migrations/0006_telegram_routes.up.sql`
  - `ops/sessions/2026-12-14-telegram-adapter.md`
  - `src/adapter/meta/meta-outbound.ts`
  - `src/adapter/telegram/config.ts`
  - `src/adapter/telegram/telegram-adapter.integration.test.ts`
  - `src/adapter/telegram/telegram-ingress.ts`
  - `src/adapter/telegram/telegram-outbound.ts`
  - `src/adapter/telegram/telegram-server.ts`
  - `src/adapter/telegram/telegram-store.ts`
  - `src/core/persistence/database.ts`
  - `src/desk/desk-store.ts`
  - `src/desk/triage-store.ts`
  - `src/integration/outbound-dispatch.ts`
  - `src/integration/stage1-pipeline.ts`
  - `src/vps-start.ts`
- **Untouched (`0` files changed):** `contracts/`, `fixtures/`, `migrations/0001*`–`0004*`, `src/core/routing/`, `src/core/cases/`, `src/adapter/waha/`, PR #30 (`feat/faq-sync-editor`), `main`.
- **Commands run + real results (VERIFIED — Own Run on Disposable PostgreSQL 18.7):**
  - `npm run check` (`tsc --noEmit`): **PASS** (`0` errors)
  - `git diff --check`: **PASS** (`0` issues)
  - Frozen paths diff vs `734e297349ba37b05cac5f299e36af1e9b8e84b9`: **PASS** (`FROZEN_PATHS_CHANGED=0`)
  - `npm test`: **PASS** — `21/21` pass, `0` fail, `0` skipped
  - `npm run test:baseline`: **PASS** — `15/15` pass, `0` fail, `0` skipped
  - `src/adapter/telegram/telegram-adapter.integration.test.ts`: **PASS** — `14/14` pass, `0` fail, `0` skipped (3 v1 + 5 V2 + 6 Codex ENG-04 blocker probes)
  - Full `src/**/*.test.ts` (21 files, disposable PostgreSQL 18.7): **PASS** — `169/169` pass, `0` fail, `0` skipped
  - **Combined total:** **205/205 PASS, 0 fail, 0 skipped** (`199` previous + `6` new blocker probe tests)
- **UNVERIFIED (not yet executed; out of scope for local PR build):**
  - Webhook registration (`setWebhook`) and HTTPS routing on the real VPS (`srv2175850`)
  - One-message live test with a person Luke gave the `@handle` to via real Telegram BotFather bot → Staff Desk → phone
  - Live test-period / rehearsal operation with real participants
- **Independent reviewer / review revision and status:**
  - Codex (ENG-04) — Pending independent re-review on new Draft PR #31 HEAD SHA.
- **Next owner + next smallest step:**
  - Codex (ENG-04): independently re-review Draft PR #31 (`feat/telegram-demo-transport`) new HEAD on disposable PostgreSQL and record PASS/FAIL verdict.
