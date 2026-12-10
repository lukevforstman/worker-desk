// Minimal raw-body HTTP webhook server for Meta Cloud API verification and ingress.
// Captures exact raw bytes for HMAC-SHA256 verification and delegates POST /webhook
// directly to createIntegratedMetaIngress without logging raw bodies or tokens.
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { IngressRequest, IngressResponse } from "../adapter/meta/ingress.ts";

export interface WebhookHttpServerOptions {
  verifyToken: string;
  ingress: (request: IngressRequest) => Promise<IngressResponse>;
  webhookPath?: string;
  maxBodyBytes?: number;
}

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

function extractSingleSignatureHeader(req: IncomingMessage): string | undefined | "repeated" {
  let found: string | undefined;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i];
    const value = req.rawHeaders[i + 1];
    if (name && name.toLowerCase() === "x-hub-signature-256") {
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

export function createWebhookHttpServer(options: WebhookHttpServerOptions): Server {
  if (!options.verifyToken.trim()) {
    throw new Error("Webhook verifyToken must be non-empty");
  }
  const webhookPath = options.webhookPath ?? "/webhook";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && url.pathname === webhookPath) {
        const mode = url.searchParams.get("hub.mode") ?? "";
        const token = url.searchParams.get("hub.verify_token") ?? "";
        const challenge = url.searchParams.get("hub.challenge") ?? "";
        if (mode === "subscribe" && challenge !== "" && constantTimeEquals(token, options.verifyToken)) {
          res.writeHead(200, {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          });
          res.end(challenge);
          return;
        }
        sendJson(res, 403, { outcome: "invalid_verify_token" });
        return;
      }

      if (req.method === "POST" && url.pathname === webhookPath) {
        const sig = extractSingleSignatureHeader(req);
        if (sig === "repeated") {
          sendJson(res, 401, { outcome: "invalid_signature" });
          return;
        }
        const rawBody = await readRawBody(req, maxBodyBytes);
        if (rawBody === "too_large") {
          sendJson(res, 413, { outcome: "body_too_large" });
          return;
        }
        const result = await options.ingress({ rawBody, signatureHeader: sig });
        sendJson(res, result.status, { outcome: result.outcome });
        return;
      }

      sendJson(res, 404, { outcome: "not_found" });
    } catch {
      sendJson(res, 500, { outcome: "internal_error" });
    }
  });
}
