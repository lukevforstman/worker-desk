# Bug Assessment: Telegram bot silent on staging for active test conversation

- **Slug**: telegram-staging-no-reply
- **Created**: 2026-12-26
- **Source**: pasted text
- **Verdict**: invalid (working as designed per frozen `contracts/states.md` §2 & `I4` — operational takeover state, not a code/webhook/kill-switch defect)
- **Severity**: low (no outage or data loss; affects only conversations still in `human` takeover mode, plus an operator-visibility gap during live testing)

## Report (verbatim or summarized)

> Telegram bot does not respond on staging. Existing Worker Desk interface and bot, main `07b38af`, PR #59 intake head `0bc9247` not merged, staging `d59e13c`, classifier OFF. Diagnose only: deployed SHA, Bot On/Paused controls row, Telegram webhook pending/errors, dispatch queue, logs redacted. No code/deploy/merge yet. Report root cause evidence, fix plan, Luke decision.

URLs supplied by Luke (not fetched externally; staging diagnosed via authorized read-only container/DB inspection):
- Staging Desk: `https://desk.2-24-145-11.sslip.io/` (host: `desk.2-24-145-11.sslip.io`, policy branch: `confirmed-by-user` — read-only VPS diagnostics used instead of unauthenticated HTTP probe)
- Admin Health: `https://desk.2-24-145-11.sslip.io/admin` (host: `desk.2-24-145-11.sslip.io`, policy branch: `confirmed-by-user`)
- Telegram Bot: `https://t.me/Techtalent4u_bot` (host: `t.me`, policy branch: `auto-refused: not needed / read-only Telegram Bot API getWebhookInfo inspected server-side`)

## Symptom

Sending `/start` and regular text messages to the staging Telegram bot produces no automatic reply in Telegram. Expected (from tester perspective): an automatic welcome/FAQ answer or new-case acknowledgment reply. Actual: messages are received, committed to PostgreSQL, and converged onto an existing claimed `SUP-11` case in Staff Desk with zero bot reply queued or sent.

## Verified Staging Evidence (2026-12-26, strictly read-only, redacted)

| Check | Status | Verified Result |
| --- | --- | --- |
| **Deployed SHA** | `VERIFIED` | `d59e13cce7bd69579a802218ada49efbe4e295f4` (`d59e13c`, WO-7 30s dispatch timer active; `CLASSIFIER_MODE=unset` → OFF; `TELEGRAM_ENABLED=true`; `WORKER_DESK_ENV=staging`) |
| **Container & Webhook Health** | `VERIFIED` | `dt4-worker-desk-app` Up 3h; `dt4-worker-desk-db` Up 2w (healthy); local `:8790/health` → `200 {"ok":true,"adapter":"telegram_live_test_period"}`; Traefik routes `:8787` and `/webhooks/telegram -> :8790` active |
| **Telegram `getWebhookInfo`** | `VERIFIED` | `200 ok: true`, `url_configured: true`, `url_host: desk.2-24-145-11.sslip.io`, `url_path: /webhooks/telegram`, `pending_update_count: 0`, `last_error_date: null`, `last_error_message: null`, `allowed_updates: ["message"]` |
| **Global Bot Kill Switch (`persistence_controls`)** | `VERIFIED` | `environment = 'staging'`, `automation_enabled = true`, `version = 1`, `updated_by = 'staff-joost'`, `updated_at = 2026-12-26T12:04:59.968Z` (**Bot is ON**) |
| **Dispatch Queue (`persistence_effects`, staging)** | `VERIFIED` | `0` pending Telegram replies, `0` unknown Telegram replies; `1` accepted human staff reply (`2026-12-14`); `1` historical failed (`400`) FAQ reply from a different conversation (`conv_tg_b0e7c6...`, `2026-12-16`) |
| **Telegram Conversations & Takeover State** | `VERIFIED` | 3 staging Telegram conversations total: **`conv_tg_54c871...` is in `automation_state = 'human'` (`version = 1`, `1` open `claimed:SUP-11` case, `disclosure_state = 'delivered'`, `opted_out = false`, latest inbound `2026-12-26T15:26:49.664Z`)**; `conv_tg_b0e7c6...` is `auto` (`0` cases, `disclosure_state = 'unknown'`, last inbound `2026-12-16`); `conv_tg_e7a75f...` is `auto` (`1` open `SUP-11` case, `disclosure_state = 'delivered'`, last inbound `2026-12-14`) |
| **Opt-Out Status (`desk_telegram_routes` / `worker_profiles`)** | `VERIFIED` | `0` opted-out Telegram workers (all 3 `opted_in`, `opted_out_at IS NULL`) |
| **Recent Inbound Events for `conv_tg_54c871...`** | `VERIFIED` | `2026-12-26T14:44:11.597Z` (`/start` → `effect_kind: start`), `14:44:18.835Z`, `14:44:34.890Z`, `15:26:49.664Z` (all 3 → `decision_kind: create_case`, `source: rules`, `sup_id: SUP-11`, `effects: none`) |
| **Audit Log (`persistence_audit_log`)** | `VERIFIED` | `2026-12-14T21:52:18.607Z` `conversation_takeover` by `staff-joost` (`revision = 1`); `2026-12-26T12:04:59.968Z` `automation_enable` by `staff-joost` (`revision = 1`); **0 `conversation_handback` events ever recorded** |
| **Staging FAQ Cards (`faq_cards`)** | `VERIFIED` | 35 current `approved` cards (9 English v1–v2 including `FAQ-WELCOME`, earliest `review_by = 2027-02-01`) |
| **App Container Logs (redacted)** | `VERIFIED` | Clean startup (`env=staging, transport=waha, telegram_live=true, dispatch_interval_ms=30000`), zero runtime errors |

## Reproduction

1. A Telegram conversation (`conv_tg_54c871...`) has an open `SUP-11` case claimed by staff (`staff-joost` on `2026-12-14T21:52:18Z`), putting `persistence_conversations.automation_state = 'human'`.
2. Without resolving the case and clicking **Hand back to bot**, the same Telegram user sends `/start` and regular messages on `2026-12-26` (`14:44Z`, `15:26Z`).
3. Observed:
   - `/start` sees `disclosure_delivered_at IS NOT NULL` and returns `200 start_ignored` (`disclosure_sent: false`).
   - Regular text messages see `automation_state = 'human'`, skip FAQ matching, converge onto the existing `claimed:SUP-11` case, and queue `0` outbound replies (`effects: none`).

## Suspected Code Paths

- `src/integration/stage1-pipeline.ts:435-448` — `createStage1InboundSink()` reads durable `persistence_conversations.automation_state` and forces `effectiveContext.automation = "human"` whenever `automation_state === "human"` (preventing FAQ matching per frozen `contracts/states.md` §2 & `I4`).
- `src/integration/stage1-pipeline.ts:716-721` — `shouldQueueNotice` evaluates `freshGlobalAutomationEnabled && (freshConversationAutomationState !== "human" || caseEnv.sup_id === "SUP-12")`, intentionally suppressing routine case acknowledgments while a human operator owns the conversation.
- `src/adapter/telegram/telegram-ingress.ts:659-674` — `/start` returns `start_ignored` (`disclosure_sent: false`) when `routeState.disclosureDeliveredAt` is already set.
- `src/core/cases/handback.ts` & `src/desk/desk-server.ts:576-583` — `handbackConversationToAuto` is the sole sanctioned path to transition `human -> auto` after all cases in the conversation are resolved.
- `contracts/states.md` (§2 & Invariant `I4`) — explicitly mandates that a conversation remains in `human` after takeover (even after closing cases and across restarts) until explicit staff handback.

## Root Cause Hypothesis

**Confidence: high (100% verified against live staging DB, webhook API, and logs).**

There is **no webhook, transport, kill-switch, or dispatch defect** on staging `d59e13c`. The active Telegram test conversation (`conv_tg_54c871...`) was claimed by `staff-joost` on `2026-12-14T21:52:18Z`, setting `persistence_conversations.automation_state = 'human'` with 1 open `claimed:SUP-11` case, and has never been resolved or handed back to the bot. Per frozen `contracts/states.md` §2 & `I4` and `src/integration/stage1-pipeline.ts:445-448,719-721`, the bot intentionally stays silent for all non-`SUP-12` messages while `automation_state = 'human'`. Because first-contact disclosure was already delivered on `2026-12-14`, `/start` also intentionally returns `start_ignored`.

**Unrelated secondary observation (`conv_tg_b0e7c6...`):** A separate historical conversation (`auto`, 0 cases, last inbound `2026-12-16`) has 1 `failed` (`400`) FAQ reply from `2026-12-16` and `disclosure_state = 'unknown'` updated `2026-12-26T12:05:24Z`. This does not affect Luke's active conversation `conv_tg_54c871...` (`disclosure_state = 'delivered'`).

## Proposed Remediation

**Preferred (Zero code change / zero deploy — Ops resolution in Staff Desk):**
1. Sign into Staff Desk (`https://desk.2-24-145-11.sslip.io/`) as an operator in the case's queue (`intake`) / `staff-joost`.
2. Open the claimed `SUP-11` case for conversation `conv_tg_54c871...` (under **Mine** / **Others have it**).
3. Resolve the case with a confirmed human outcome.
4. Click **Hand back to bot** to transition `persistence_conversations.automation_state` from `human` → `auto` (records a `conversation_handback` audit entry).
5. Re-test from Telegram with one synthetic English FAQ prompt (e.g. `"hello"` for `FAQ-WELCOME` or `"when do we get paid"` for `FAQ-PAY-DAY`) and verify the bot replies immediately.

**Alternatives (optional — only if Luke wants product/UX improvements later):**
- **Alternative A (New test account / fresh Telegram user):** Test from a second Telegram user that has never had a claimed case; expect immediate first-contact disclosure + `FAQ-WELCOME` / `FAQ-PAY-DAY` / new-case acknowledgment.
- **Alternative B (Future Staff Desk UX enhancement — separate PR, requires Luke scope approval):** Surface a prominent banner/badge in Staff Desk and `/admin` showing how many conversations are currently held in `human` takeover mode (so testers immediately see why the bot is muted for a specific worker without violating `contracts/states.md` §2 / `I4`).

**Files likely to change:**
- None for the immediate fix (operational Resolve + Hand back in Staff Desk).
- Optional future doc hygiene: update `STATE.md` live staging SHA from `b044f18` to `d59e13c` in the next authorized PR.

**Tests to add or update:**
- None required for the immediate ops fix (`I4` takeover silence and explicit handback are already covered by `src/core/cases/takeover.integration.test.ts`, `src/core/cases/handback.integration.test.ts`, and `src/integration/wo3-always-reply.integration.test.ts`).

## Risks & Considerations

- **Do NOT bypass `I4`:** Making the bot auto-reply while `automation_state = 'human'` would violate frozen `contracts/states.md` §2 & `I4` (bot talking over an active human operator).
- **Do NOT directly `UPDATE` PostgreSQL to reset `automation_state`:** Always use the Staff Desk UI (**Resolve** → **Hand back to bot**) so optimistic locking (`expected_automation_version`), case-resolution checks, and `persistence_audit_log` stay intact.
- **Unverified live re-test:** Actual Telegram reply delivery after Resolve + Hand back remains `UNVERIFIED` until Luke completes the handback and sends one synthetic test message.

## Open Questions

- `[UNVERIFIED — awaits Luke live test]`: After resolving the claimed `SUP-11` case on `conv_tg_54c871...` and clicking **Hand back to bot**, does `"hello"` / `"when do we get paid"` immediately receive an approved FAQ reply in Telegram?
- `[NEEDS CLARIFICATION — Luke decision]`: Should we leave `.specify/bugs/telegram-staging-no-reply/assessment.md` local/uncommitted, or include it in a small PR, and do you want a follow-up Staff Desk UX indicator for conversations held in `human` mode?
