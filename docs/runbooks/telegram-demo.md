# Telegram Demo Transport Setup Runbook (DEMO ONLY — Not Production)

> **DEMO ONLY.** This Telegram transport is a temporary demo bridge so Luke can demonstrate the full phone → Staff Desk → phone loop while the client's official Meta WhatsApp Business portfolio is being set up. It is **not** production and **not** a WhatsApp replacement. Turn it off as soon as the official Meta Cloud API channel is live.

## What This Does (and Does Not Do)
- **Does:** Receives 1:1 private text messages sent to a demo Telegram bot, verifies `X-Telegram-Bot-Api-Secret-Token`, stores raw Telegram chat/user IDs strictly in the protected `desk_telegram_routes` table (`PUBLIC` revoked), creates a Worker Desk case with opaque HMAC worker/conversation IDs, and sends staff replies back via Telegram `sendMessage`.
- **Does NOT:** Handle group/channel messages, media/stickers/voice, WhatsApp 24-hour windows, WhatsApp templates, auto-FAQ AI replies, or real worker data. **Use synthetic test messages only.**

---

## Step 1 — Create the Demo Bot in Telegram (Luke only)
1. Open Telegram on your phone and chat with **`@BotFather`**.
2. Send `/newbot` and follow the prompts (e.g., name: `Worker Desk Demo`, username ending in `bot`).
3. Copy the **bot token** BotFather gives you and save it in your password manager.
   - **Never paste the bot token into chat, GitHub, Notion, or screenshots.**

---

## Step 2 — Configure VPS Environment Variables (Luke enters secrets directly on VPS)
SSH into the VPS and edit the Worker Desk `.env` file (keep permissions `chmod 600`):

```bash
# Generate two fresh random secrets directly on the VPS (do not print/share them):
#   openssl rand -hex 32   -> TELEGRAM_WEBHOOK_SECRET
#   openssl rand -hex 32   -> TELEGRAM_WORKER_REF_SALT
```

Add these variables to the Worker Desk `.env` (leave existing `WHATSAPP_TRANSPORT` unchanged):

```dotenv
TELEGRAM_ENABLED=true
TELEGRAM_BOT_TOKEN=<paste BotFather token here>
TELEGRAM_WEBHOOK_SECRET=<paste 64-hex random webhook secret here>
TELEGRAM_WORKER_REF_SALT=<paste 64-hex random salt here>
TELEGRAM_WEBHOOK_PORT=8790
TELEGRAM_WEBHOOK_PATH=/webhooks/telegram
```

Ensure `chmod 600` on `.env`, route your HTTPS reverse proxy (Traefik) for `/webhooks/telegram` (or a dedicated hostname) to `dt4-worker-desk-app:8790`, and restart the Worker Desk app container.

Confirm the bridge health check responds HTTP 200:

```bash
curl -sS https://<your-telegram-webhook-host>/health
# Expected: {"ok":true,"adapter":"telegram_demo_only"}
```

---

## Step 3 — Register the Telegram Webhook (`setWebhook`)
Run directly from the VPS (substituting your shell env vars so secrets never sit in shell history or chat):

```bash
set -a && source /path/to/worker-desk/.env && set +a
curl -sS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H "content-type: application/json" \
  -d "{\"url\":\"https://<your-telegram-webhook-host>/webhooks/telegram\",\"secret_token\":\"${TELEGRAM_WEBHOOK_SECRET}\",\"allowed_updates\":[\"message\"]}"
```

Expected response: `{"ok":true,"result":true,"description":"Webhook was set"}`.

---

## Step 4 — One-Message Live Demo Test (Synthetic Data Only)
1. Open your demo bot in Telegram on your phone (1:1 private chat) and tap **Start**.
2. Send **one** synthetic test message, e.g.: `My hours from last week are missing on my payslip` (synthetic test only — never real worker info).
3. Open Staff Desk (`https://<your-desk-host>/`) and sign in with your Stage 1 demo account.
4. Confirm a new case appears in the queue (Payroll for the missing-hours test).
5. Click **Claim case**, type one synthetic reply (e.g., `Synthetic demo test reply from Worker Desk`), and click **Send reply**.
6. Confirm the reply arrives in your 1:1 Telegram chat on your phone, and the Staff Desk timeline shows the reply state as `ACCEPTED`.

---

## Step 5 — Turn Off the Telegram Demo Transport
When the demo is finished or when swapping to the official Meta WhatsApp Cloud API:

1. Remove the webhook at Telegram:
   ```bash
   set -a && source /path/to/worker-desk/.env && set +a
   curl -sS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/deleteWebhook" \
     -H "content-type: application/json" \
     -d '{"drop_pending_updates":true}'
   ```
2. Set `TELEGRAM_ENABLED=false` in the VPS `.env` (or remove the `TELEGRAM_*` lines) and restart `dt4-worker-desk-app`.
3. Optionally revoke/delete the demo bot in `@BotFather` (`/deletebot`) when no longer needed.
