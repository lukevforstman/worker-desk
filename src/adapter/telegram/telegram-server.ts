// Telegram LIVE (test period) minimal HTTP webhook server.
// Same shape as src/integration/http-webhook.ts:
//   - GET /health -> 200 { ok: true, adapter: "telegram_live_test_period" }
//   - POST /webhooks/telegram -> constant-time X-Telegram-Bot-Api-Secret-Token check, 1 MiB body cap
//   - Rejects repeated X-Telegram-Bot-Api-Secret-Token headers with HTTP 401.
//   - Never logs bot tokens, webhook secrets, raw Telegram chat/user IDs, or message text.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { TelegramIngressResponse, TelegramWebhookRequest } from "./telegram-ingress.ts";

export interface TelegramWebhookHttpServerOptions {
  ingress: (request: TelegramWebhookRequest) => Promise<TelegramIngressResponse>;
  webhookPath?: string;
  maxBodyBytes?: number;
}

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

function extractSingleSecretHeader(req: IncomingMessage): string | undefined | "repeated" {
  let found: string | undefined;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i];
    const value = req.rawHeaders[i + 1];
    if (name && name.toLowerCase() === "x-telegram-bot-api-secret-token") {
      if (found !== undefined) return "repeated";
      found = value ?? "";
    }
  }
  return found;
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | "too_large"> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      return "too_large";
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export function createTelegramWebhookHttpServer(options: TelegramWebhookHttpServerOptions): Server {
  const webhookPath = options.webhookPath ?? "/webhooks/telegram";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, adapter: "telegram_live_test_period" });
        return;
      }

      if (req.method === "POST" && url.pathname === webhookPath) {
        const secretHeader = extractSingleSecretHeader(req);
        if (secretHeader === "repeated") {
          sendJson(res, 401, { outcome: "invalid_secret" });
          return;
        }
        const rawBody = await readRawBody(req, maxBodyBytes);
        if (rawBody === "too_large") {
          sendJson(res, 413, { outcome: "body_too_large" });
          return;
        }

        const result = await options.ingress({
          rawBody,
          secretTokenHeader: secretHeader,
        });

        sendJson(res, result.status, {
          outcome: result.outcome,
          ...(result.disclosure_sent !== undefined ? { disclosure_sent: result.disclosure_sent } : {}),
          ...(result.receipt
            ? {
                event_id: result.receipt.event_id,
                action_id: result.receipt.action_id,
                effect: result.receipt.effect,
              }
            : {}),
        });
        return;
      }

      sendJson(res, 404, { outcome: "not_found" });
    } catch {
      sendJson(res, 500, { outcome: "internal_error" });
    }
  });
}
