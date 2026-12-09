import { createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE = /^sha256=([0-9a-fA-F]{64})$/;

/** Verifies X-Hub-Signature-256 over the exact raw body before any parsing. */
export function verifySignature(rawBody: Uint8Array, header: unknown, appSecret: string): boolean {
  if (typeof header !== "string") return false;
  const match = SIGNATURE.exec(header);
  if (!match?.[1]) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const supplied = Buffer.from(match[1], "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

/** Case-insensitive header lookup. A repeated header is treated as missing. */
export function signatureHeader(headers: Readonly<Record<string, string | readonly string[] | undefined>>): string | undefined {
  const values = Object.entries(headers).filter(([name]) => name.toLowerCase() === "x-hub-signature-256");
  if (values.length !== 1) return undefined;
  const value = values[0]?.[1];
  return typeof value === "string" ? value : undefined;
}
