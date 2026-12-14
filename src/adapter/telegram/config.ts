// Telegram LIVE (test period) channel configuration.
// LIVE — test period: feeds the same Staff Desk alongside WhatsApp (open to anyone with the @handle).
// Validated strictly at startup with zero silent defaults for required secrets.
// Never logs or returns secret values in error messages.
import type { Environment } from "../../core/persistence/database.ts";

export interface TelegramAdapterConfig {
  environment: Environment;
  inboxId: string;
  providerAccountId: string;
  /** Digits-only synthetic phone_number_id required by frozen dedupe_key contract pattern. */
  phoneNumberId: string;
  botToken: string;
  webhookSecret: string;
  /** Keyed-HMAC salt used to derive irreversible opaque worker_ref & provider_message_id tokens. */
  workerRefSalt: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

export interface ResolvedTelegramConfig {
  environment: Environment;
  inboxId: string;
  providerAccountId: string;
  phoneNumberId: string;
  botToken: string;
  webhookSecret: string;
  workerRefSalt: string;
  apiBaseUrl: string;
  timeoutMs: number;
}

const VALID_DIGITS = /^[0-9]+$/;
const HAS_WHITESPACE_OR_CTRL = /[\s\x00-\x1f\x7f-\x9f]/;

export function parseTelegramEnabled(raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === "") {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error("Invalid TELEGRAM_ENABLED (expected 'true' or 'false')");
}

export function validateTelegramConfig(config: TelegramAdapterConfig): ResolvedTelegramConfig {
  if (config.environment !== "local" && config.environment !== "staging") {
    throw new Error("Telegram environment must be 'local' or 'staging'");
  }
  const inboxId = typeof config.inboxId === "string" ? config.inboxId.trim() : "";
  if (!inboxId) {
    throw new Error("Telegram inboxId must be non-empty");
  }
  const providerAccountId = typeof config.providerAccountId === "string" ? config.providerAccountId.trim() : "";
  if (!providerAccountId) {
    throw new Error("Telegram providerAccountId must be non-empty");
  }
  const phoneNumberId = typeof config.phoneNumberId === "string" ? config.phoneNumberId.trim() : "";
  if (!VALID_DIGITS.test(phoneNumberId)) {
    throw new Error("Telegram phoneNumberId must be digits only");
  }
  if (typeof config.botToken !== "string" || !config.botToken || HAS_WHITESPACE_OR_CTRL.test(config.botToken)) {
    throw new Error("Telegram botToken must be a non-empty string without whitespace or control characters");
  }
  if (
    typeof config.webhookSecret !== "string" ||
    !config.webhookSecret ||
    HAS_WHITESPACE_OR_CTRL.test(config.webhookSecret)
  ) {
    throw new Error("Telegram webhookSecret must be a non-empty string without whitespace or control characters");
  }
  if (typeof config.workerRefSalt !== "string" || !config.workerRefSalt.trim()) {
    throw new Error("Telegram workerRefSalt must be non-empty");
  }
  const apiBaseUrl = (config.apiBaseUrl ?? "https://api.telegram.org").trim().replace(/\/+$/, "");
  if (!apiBaseUrl || (!apiBaseUrl.startsWith("https://") && !apiBaseUrl.startsWith("http://"))) {
    throw new Error("Telegram apiBaseUrl must start with https:// or http://");
  }
  const timeoutMs = config.timeoutMs ?? 15_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Telegram timeoutMs must be a positive finite number");
  }

  return {
    environment: config.environment,
    inboxId,
    providerAccountId,
    phoneNumberId,
    botToken: config.botToken,
    webhookSecret: config.webhookSecret,
    workerRefSalt: config.workerRefSalt,
    apiBaseUrl,
    timeoutMs,
  };
}

function requiredEnvVar(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const val = env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required Telegram env var: ${name}`);
  }
  return val;
}

export function loadTelegramConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  scope: {
    environment: Environment;
    inboxId: string;
    providerAccountId: string;
    phoneNumberId: string;
  },
): ResolvedTelegramConfig & { webhookPort: number; webhookPath: string } {
  const botToken = requiredEnvVar(env, "TELEGRAM_BOT_TOKEN");
  const webhookSecret = requiredEnvVar(env, "TELEGRAM_WEBHOOK_SECRET");
  const workerRefSalt = requiredEnvVar(env, "TELEGRAM_WORKER_REF_SALT");

  const rawPort = env.TELEGRAM_WEBHOOK_PORT?.trim() || "8790";
  const webhookPort = Number(rawPort);
  if (!Number.isInteger(webhookPort) || webhookPort <= 0 || webhookPort > 65535) {
    throw new Error("Invalid TELEGRAM_WEBHOOK_PORT (expected integer 1..65535)");
  }

  const webhookPath = env.TELEGRAM_WEBHOOK_PATH?.trim() || "/webhooks/telegram";
  if (!webhookPath.startsWith("/")) {
    throw new Error("Invalid TELEGRAM_WEBHOOK_PATH (must start with '/')");
  }

  const rawTimeout = env.TELEGRAM_TIMEOUT_MS?.trim();
  const timeoutMs = rawTimeout ? Number(rawTimeout) : 15_000;

  const resolved = validateTelegramConfig({
    environment: scope.environment,
    inboxId: scope.inboxId,
    providerAccountId: scope.providerAccountId,
    phoneNumberId: scope.phoneNumberId,
    botToken,
    webhookSecret,
    workerRefSalt,
    apiBaseUrl: env.TELEGRAM_API_BASE_URL?.trim() || "https://api.telegram.org",
    timeoutMs,
  });

  return { ...resolved, webhookPort, webhookPath };
}
