# Telegram Live Channel Setup Runbook (LIVE — test period)

> **Status: LIVE — test period** (owner decision 2026-12-14). During the test period before the deal closes, Flextalent4U uses this Telegram bot as a live test channel for people Luke shares the `@handle` with privately. WhatsApp remains the main channel later under the Flextalent4U Meta Business portfolio. Both channels feed the same Staff Desk, with clear **Telegram** / **WhatsApp** channel badges on every case.

## Access & Privacy Model
- **No allowlist in code:** Anyone who receives the bot's `@handle` can start a 1:1 private chat, receive the automatic first-contact disclosure, and open a Staff Desk case. Luke controls access by sharing the `@handle` privately and **never posting it publicly**.
- **Private 1:1 text only:** Group, supergroup, channel, bot, and non-text media/sticker/voice messages are ignored with zero database writes.
- **Opaque IDs in core:** Raw Telegram chat/user IDs live exclusively in the protected `desk_telegram_routes` table (`PUBLIC` revoked). Staff Desk and core tables see only irreversible keyed-HMAC `worker_ref` / `conversation_id` tokens.
- **GDPR minimisation:** Message text is stored only as the protected transcript. Staff rules remain unchanged: never record diagnosis, medical cause of sickness, BSN, IBAN, ID copies, payslip documents, DOB, or exact addresses.
- **Rate limits:** Inbound max 10 messages/user/minute (over limit ignored for 5 minutes with opaque-only logging); outbound paced to max 1 msg/sec per chat and 20 msg/sec overall.

---

## Step 1 — Create the Bot in Telegram (Luke only)
1. Open Telegram and message **`@BotFather`**.
2. Send `/newbot`, choose a clear name (e.g. `Flextalent4U Worker Help`) and a non-guessable `@handle` ending in `bot`.
3. Save the **bot token** directly in your password manager.
   - **Never paste the bot token into chat, GitHub, Notion, or screenshots.**
4. Keep the bot `@handle` private — share it only with people Luke explicitly invites into the test period.

---

## Step 2 — Configure VPS Environment Variables (Luke enters secrets directly on VPS)
SSH into the VPS and edit the Worker Desk `.env` file (`chmod 600`):

```bash
# Generate two fresh random secrets directly on the VPS (never share/print them):
#   openssl rand -hex 32   -> TELEGRAM_WEBHOOK_SECRET
#   openssl rand -hex 32   -> TELEGRAM_WORKER_REF_SALT
```

Add these variables to `.env` (leave existing `WHATSAPP_TRANSPORT` unchanged):

```dotenv
TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=<paste BotFather token here>
TELEGRAM_WEBHOOK_SECRET=<paste 64-hex random webhook secret here>
TELEGRAM_WORKER_REF_SALT=<paste 64-hex random salt here>
TELEGRAM_WEBHOOK_PORT=8790
TELEGRAM_WEBHOOK_PATH=/webhooks/telegram
```

Route HTTPS `/webhooks/telegram` (via Traefik) to `dt4-worker-desk-app:8790` and restart `dt4-worker-desk-app`. Verify health:

```bash
curl -sS https://<your-telegram-webhook-host>/health
# Expected: {"ok":true,"adapter":"telegram_live_test_period"}
```

---

## Step 3 — Register the Webhook (`setWebhook`)
Run directly on the VPS using environment variables so secrets stay out of logs and chat:

```bash
set -a && source /path/to/worker-desk/.env && set +a
curl -sS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H "content-type: application/json" \
  -d "{\"url\":\"https://<your-telegram-webhook-host>/webhooks/telegram\",\"secret_token\":\"${TELEGRAM_WEBHOOK_SECRET}\",\"allowed_updates\":[\"message\"]}"
```

Expected response: `{"ok":true,"result":true,"description":"Webhook was set"}`.

---

## Step 4 — First-Contact Disclosure & STOP Opt-Out Behaviour
1. **First message:** On the first 1:1 text message from any user, the bot automatically replies first with the canonical disclosure (EN or NL based on Telegram language setting), creates the Staff Desk case, and marks **`Intro sent`** against the opaque `worker_ref` (visible to staff on the case).
   - **EN:** *"Hello, this is Flextalent4U Worker Help — a test channel. Your messages go to our staff team, who will reply here. We only use your messages to help with your question. You can stop any time by sending STOP."*
   - **NL:** *"Hallo, dit is Flextalent4U Worker Help — een testkanaal. Je berichten gaan naar ons team, dat hier antwoordt. We gebruiken je berichten alleen om je vraag te beantwoorden. Stoppen kan altijd met STOP."*
2. **Staff reply:** Staff see the **`Telegram`** channel badge on both the case list and case detail, claim the case, and reply directly (Telegram has no 24-hour reply window and no WhatsApp templates).
3. **Opt-out (`STOP` or `/stop`):** If a user sends `STOP` or `/stop`, the bot sends one confirmation reply, records `opted_out` against the opaque `worker_ref` (staff see **`Doesn't want messages`** on the case), creates no new case, and ignores all further messages from that user.

---

## Step 5 — One-Message Live Verification Test
1. Share the bot `@handle` privately with your first test phone.
2. Send one test message in a 1:1 chat. Confirm the disclosure arrives first and a **`Telegram`**-badged case appears in Staff Desk with **`Intro sent`**.
3. Claim the case in Staff Desk and send one reply. Confirm it arrives in Telegram and shows `ACCEPTED` in the timeline.

---

## Step 6 — Turn Off the Telegram Channel
When ending the test period or moving exclusively to the official Flextalent4U Meta WhatsApp Business channel:

1. Remove the webhook at Telegram:
   ```bash
   set -a && source /path/to/worker-desk/.env && set +a
   curl -sS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/deleteWebhook" \
     -H "content-type: application/json" \
     -d '{"drop_pending_updates":true}'
   ```
2. Set `TELEGRAM_ENABLED=false` in the VPS `.env` and restart `dt4-worker-desk-app`.
3. Optionally disable or delete the bot via `@BotFather` (`/deletebot`) once retired.
