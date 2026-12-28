# Local PC Qwen Shadow Bridge Runbook

Connects local Ollama (`qwen3:8b`) on Luke's PC to the staging Worker Desk VPS in **`CLASSIFIER_MODE=shadow`** mode only.

- **Security boundary:** Outbound HTTPS polling from PC to VPS only. **Zero inbound ports on PC**, **zero public Ollama exposure**, **zero worker text in logs/traces**.
- **Shadow guarantee:** Worker replies are **100% unchanged**; traces record `applied=false`. If the PC is offline, times out, or returns invalid JSON, the VPS fails closed immediately to normal deterministic fallback.
- **Secret rule:** Never paste `LLM_BRIDGE_TOKEN` into Git, chat, screenshots, prompts, or reports.

---

## 1. Generate a Strong Bridge Token (Local Shell Only)

Generate a random 32-byte hex token (64 chars, minimum 16 chars required) locally and keep it only in your password manager / terminal env:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

---

## 2. Configure Staging VPS `.env` (Shadow Mode Only)

SSH into the staging VPS as `root` and edit `/srv/digitaltalent4/worker-desk/.env` (keep file permissions `0600`):

```bash
CLASSIFIER_MODE=shadow
MODEL_PROVIDER=local_bridge
OLLAMA_MODEL=qwen3:8b
LLM_BRIDGE_TOKEN=<paste-generated-token-here>
LLM_BRIDGE_HEARTBEAT_TTL_MS=30000
LLM_BRIDGE_JOB_TIMEOUT_MS=8000
INTAKE_CONVERSATION_ENABLED=false
```

Recreate only the app container so the new env takes effect (DB and `.env` remain untouched):

```bash
docker compose -f /srv/digitaltalent4/worker-desk/docker-compose.yml up -d --force-recreate app
```

Verify in `/admin` (or Staff Desk top bar):
- Nav badge reads **`LLM SHADOW`** with a **red dot** and panel shows **`PC Offline`** (expected before starting the PC daemon).

---

## 3. Start Local Ollama + Shadow Daemon on Luke's PC

Ensure local Ollama is running on loopback (`http://127.0.0.1:11434`) and `qwen3:8b` is pulled:

```powershell
ollama list
# If qwen3:8b is missing:
ollama pull qwen3:8b
```

From the repo root on Luke's PC, set env vars for the current PowerShell session ONLY (never commit) and start the outbound daemon:

```powershell
$env:LLM_BRIDGE_URL = "https://<staging-host>"
$env:LLM_BRIDGE_TOKEN = "<paste-same-token-here>"
# Optional (local PC secret env only, never commit): pin HTTPS DNS lookup to a validated IPv4/IPv6
# if local PC DNS returns stale/split-horizon records (TLS SNI & certificate hostname verification stay strict):
# $env:LLM_BRIDGE_RESOLVE_IP = "<staging-vps-ip>"
$env:OLLAMA_BASE_URL = "http://127.0.0.1:11434"
$env:OLLAMA_MODEL = "qwen3:8b"
$env:OLLAMA_TIMEOUT_MS = "8000"
$env:LLM_BRIDGE_POLL_MS = "1000"
$env:LLM_BRIDGE_HEARTBEAT_MS = "10000"
$env:LLM_BRIDGE_WORKER_ID = "luke-pc"

node src/core/ai/local-qwen-daemon.ts
```

Expected redacted console output (zero token, zero worker text):
```text
[qwen-daemon] starting outbound shadow bridge worker=luke-pc model=qwen3:8b poll_ms=1000 heartbeat_ms=10000
[qwen-daemon] event=heartbeat outcome=online model=qwen3:8b
```

Refresh the **LLM Status** panel in Staff Desk or `/admin`:
- Nav badge dot turns **green** (`LLM SHADOW`).
- **PC Bridge** shows **`PC Online · luke-pc`** with a fresh **Last heartbeat** timestamp.

---

## 4. Run a Messy Telegram Shadow Test

1. Send a synthetic messy English paraphrase to the staging test Telegram bot (for example: `when will my cash land in my bank account`).
2. **Verify worker reply is unchanged:** Because `CLASSIFIER_MODE=shadow`, Telegram sends the normal deterministic fallback reply (human intake case `SUP-11` + hold notice — **no** shadow FAQ reply is sent to the worker).
3. **Verify redacted trace in the LLM Status panel** (Staff Desk `#dkLlmBtn` or `/admin` `#admLlmBtn`):
   - **Last trace** updates, **Latency avg / p95** shows milliseconds.
   - **Recent redacted actions** shows:
     - `Mode`: `Shadow`
     - `Type`: `faq_question`
     - `Card / SUP`: `FAQ-PAY-DAY` (or `SUP-11` on fallback)
     - `Applied`: **`No`** (`applied=false`)
     - `Error`: `—`
   - Zero raw worker text or PII appears anywhere in the panel or container logs.
4. **Verify PC Offline fail-closed behavior:** Press `Ctrl+C` in the PC daemon terminal, wait 35 seconds (> `30000ms` TTL), refresh the panel → **PC Bridge** flips to **`PC Offline`** (red dot + offline warning banner). Sending another Telegram message falls back immediately (`error_code=model_offline`, zero hang).

---

## 5. Promoting to `CLASSIFIER_MODE=on` (Approved English FAQ Only, Luke Approval Required)

Only after shadow verification passes:
1. On the staging VPS `/srv/digitaltalent4/worker-desk/.env`, change `CLASSIFIER_MODE=shadow` to `CLASSIFIER_MODE=on` (keep `MODEL_PROVIDER=local_bridge`, `INTAKE_CONVERSATION_ENABLED=false`, WhatsApp frozen).
2. Recreate only the app container:
   ```bash
   docker compose -f /srv/digitaltalent4/worker-desk/docker-compose.yml up -d --force-recreate app
   ```
3. Behavior in `on` mode:
   - Deterministic safety/112, sick, human handoff, attachment, PII/BSN/IBAN, complaints/pay disputes, and non-English rules **always run first** (zero model calls, zero FAQ replies).
   - Eligible unmatched English messages matching a single approved unexpired FAQ card receive the **verbatim DB-approved card text** (`applied=true`).
   - PC offline, timeout, or invalid JSON **fails closed** immediately to a normal human case + hold notice (zero hang, zero invented text).

---

## 6. Instant Rollback (Back to `shadow` or `off`)

1. To revert replies immediately while keeping shadow traces: set `CLASSIFIER_MODE=shadow` in `/srv/digitaltalent4/worker-desk/.env` and recreate `app`.
2. To turn off completely: stop the PC daemon (`Ctrl+C`), set `CLASSIFIER_MODE=off` and `MODEL_PROVIDER=` in `/srv/digitaltalent4/worker-desk/.env`, and recreate `app`:
   ```bash
   docker compose -f /srv/digitaltalent4/worker-desk/docker-compose.yml up -d --force-recreate app
   ```
3. Confirm the panel returns to **`LLM OFF`** with grey dot.
