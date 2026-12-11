// WD-2 (demo only — NOT production): HTTP webhook server for WAHA -> Worker Desk Stage 1 intake.
// Captures exact raw bytes for HMAC-SHA512 verification, commits to PostgreSQL before HTTP 200,
// and returns non-PII receipt metadata (event_id, effect_kind, effect_id, status).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { WahaIngressResponse, WahaWebhookRequest } from "./waha-ingress.ts";

export interface WahaWebhookHttpServerOptions {
  ingress: (request: WahaWebhookRequest) => Promise<WahaIngressResponse>;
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

function getHeader(req: IncomingMessage, lowerName: string): string | undefined {
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]?.toLowerCase() === lowerName) {
      return req.rawHeaders[i + 1] ?? "";
    }
  }
  return undefined;
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | "too_large"> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) return "too_large";
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export function createWahaWebhookHttpServer(options: WahaWebhookHttpServerOptions): Server {
  const webhookPath = options.webhookPath ?? "/webhooks/waha";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, adapter: "waha_demo_only" });
        return;
      }

      if (req.method === "POST" && url.pathname === webhookPath) {
        const rawBody = await readRawBody(req, maxBodyBytes);
        if (rawBody === "too_large") {
          sendJson(res, 413, { outcome: "body_too_large" });
          return;
        }

        const result = await options.ingress({
          rawBody,
          hmacHeader: getHeader(req, "x-webhook-hmac"),
          hmacAlgorithmHeader: getHeader(req, "x-webhook-hmac-algorithm"),
          secretHeader: getHeader(req, "x-webhook-secret"),
        });

        sendJson(res, result.status, {
          outcome: result.outcome,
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
