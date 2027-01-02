// Admin Dashboard Step 3 — Strictly Read-Only System Health Collector.
// Reads ONLY what is directly reachable from inside the Worker Desk app container:
//   - .deployed-sha on disk (no remote GitHub API call)
//   - PostgreSQL connectivity + migrations 0001-0006 presence + faq_cards counts + persistence_controls + outbox error counts
//   - Local :8789/health (WAHA bridge) & :8790/health (Telegram webhook)
//   - Telegram Bot API getWebhookInfo server-side (bot token NEVER logged or returned)
// Explicitly cut for this PR: sibling container Docker states, container logs streaming, remote main SHA.
// Zero database writes, zero DDL, zero secrets in output.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import {
  resolveClassifierHealthFromEnv,
  type ClassifierHealthState,
  type ClassifierTelemetry,
} from "../core/ai/classifier-runtime.ts";
import type { LlmBridgeHub } from "../core/ai/remote-bridge.ts";
import {
  computeLlmStatusMetrics,
  loadLlmStatusPanelSnapshot,
  type LlmHealthDotState,
  type LlmStatusPanelSnapshot,
} from "../core/ai/understanding-trace-store.ts";
import { evaluateFaqCardEligibility, getFaqExpiryStatus } from "../core/faq/faq-resolver.ts";
import { parseIntakeConversationEnabled } from "../core/intake/intake-cards.ts";
import {
  getAdminIntakeHealthStats,
  type AdminIntakeHealthStats,
} from "../core/intake/intake-store.ts";
import type { Environment, PersistenceDatabase } from "../core/persistence/database.ts";
import {
  DEFAULT_DISPATCH_INTERVAL_MS,
  parseDispatchIntervalMs,
  type DispatchTimerTelemetry,
} from "../integration/dispatch-timer.ts";

export interface LocalServiceProbeResult {
  ok: boolean;
  http_status: number | null;
  adapter: string | null;
}

export interface TelegramWebhookProbeResult {
  status: "ok" | "error" | "disabled" | "unconfigured";
  url_configured: boolean;
  url_host: string | null;
  url_path: string | null;
  pending_update_count: number | null;
  has_last_error: boolean;
  last_error_date: string | null;
  last_error_message: string | null;
}

export interface DeadLetterChannelSplit {
  telegram: number;
  whatsapp: number;
}

export interface DeskRuntimeStatus {
  classifier_mode: "off" | "shadow" | "on";
  llm_health: LlmHealthDotState;
  intake_enabled: boolean;
  webhook: {
    status: "ok" | "error" | "disabled" | "unconfigured";
    pending_update_count: number | null;
    has_error: boolean;
  };
  dispatch: {
    status: "ok" | "warn" | "unavailable";
    timer_running: boolean;
    pending_count: number | null;
    dead_letter_telegram: number | null;
    dead_letter_whatsapp: number | null;
    unknown_count: number | null;
    bot_only_unknown_count: number | null;
  };
}

export interface AdminHealthSnapshot {
  checked_at: string;
  read_only: true;
  deploy: {
    deployed_sha: string | null;
    deployed_sha_short: string | null;
    environment: Environment;
    node_version: string;
    uptime_seconds: number;
  };
  services: {
    desk: { status: "ok"; port: number };
    postgres: { status: "ok" | "error"; latency_ms: number | null };
    telegram_webhook: {
      status: "ok" | "error" | "disabled";
      http_status: number | null;
      adapter: string | null;
    };
    waha_bridge: {
      status: "ok" | "error" | "inactive";
      http_status: number | null;
      adapter: string | null;
    };
  };
  telegram_webhook_info: TelegramWebhookProbeResult;
  transports: {
    whatsapp_transport: "waha" | "meta";
    telegram_enabled: boolean;
    telegram_bot_username: string | null;
    meta_configured: boolean;
  };
  migrations: {
    total: number;
    applied_count: number;
    pending_count: number;
    applied: string[];
    pending: string[];
  };
  bot: {
    status: "on" | "paused" | "unavailable";
    automation_enabled: boolean | null;
    updated_at: string | null;
  };
  classifier: ClassifierHealthState;
  llm_status: LlmStatusPanelSnapshot;
  intake: AdminIntakeHealthStats;
  dispatch: {
    status: "ok" | "unavailable";
    timer_running: boolean;
    interval_ms: number;
    pending_queue_depth: number | null;
    oldest_pending_lag_seconds: number | null;
    dead_letter_failed_count: number | null;
    dead_letter_by_channel: DeadLetterChannelSplit | null;
    unknown_count: number | null;
    bot_only_unknown_count: number | null;
    ticks_total: number;
    skipped_overlaps_total: number;
    last_tick_at: string | null;
    last_tick_duration_ms: number | null;
    last_error: string | null;
  };
  faq_sync: {
    table_present: boolean;
    environment: Environment;
    total_cards: number;
    servable_cards: number;
    approved_cards: number;
    draft_cards: number;
    retired_cards: number;
    conflicts_count: number;
    expiring_within_30d_count: number;
    expired_cards_count: number;
    synthetic_cards_count: number;
    by_environment: { local: number; staging: number };
  };
  recent_errors: {
    status: "ok" | "unavailable";
    failed_outbox_count: number | null;
    failed_by_channel: DeadLetterChannelSplit | null;
    unknown_outbox_count: number | null;
    last_failed_at: string | null;
    telegram_last_error: string | null;
  };
  conversations_overview: {
    status: "ok" | "unavailable";
    total_conversations: number | null;
    bot_only_conversations: number | null;
    auto_conversations: number | null;
    human_conversations: number | null;
    failed_reply_conversations: number | null;
    cases_total: number | null;
    cases_by_state: { open: number; claimed: number; waiting: number; resolved: number } | null;
  };
  references: {
    repo_url: string;
    actions_url: string;
    pulls_url: string;
    logs_url: string | null;
    not_collected_in_container: readonly string[];
  };
}

export interface AdminHealthConfig {
  db: Kysely<PersistenceDatabase>;
  environment: Environment;
  appRoot?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  startedAt?: Date;
  probeLocalHealth?: (url: string) => Promise<LocalServiceProbeResult>;
  probeTelegramWebhook?: (botToken: string) => Promise<TelegramWebhookProbeResult>;
  classifierTelemetry?: ClassifierTelemetry;
  dispatchTimerTelemetry?: DispatchTimerTelemetry;
  llmBridge?: LlmBridgeHub | null;
}

interface MigrationCheckSpec {
  readonly id: string;
  readonly tables: readonly string[];
  /** Optional column checks for schema-altering migrations on existing tables (e.g. 0013). */
  readonly columns?: readonly { readonly table: string; readonly column: string }[];
  /** Optional read-only seed marker in faq_cards.updated_by for data-only migrations (0007-0009, 0012). */
  readonly faqSeedUpdatedBy?: string;
}

const MIGRATION_TABLE_CHECKS: readonly MigrationCheckSpec[] = [
  { id: "0001_slice_1_persistence", tables: ["public.persistence_inboxes", "public.persistence_events"] },
  { id: "0002_stage1_lifecycle", tables: ["public.persistence_cases", "public.persistence_case_events", "public.persistence_audit_log"] },
  { id: "0003_triage_task_desk_v1", tables: ["public.case_triage_meta", "public.case_events", "public.whatsapp_templates"] },
  { id: "0004_meta_cloud_routes", tables: ["public.desk_meta_routes", "public.desk_meta_message_ids"] },
  { id: "0005_faq_cards", tables: ["public.faq_cards"] },
  { id: "0006_telegram_routes", tables: ["public.desk_telegram_routes", "public.desk_telegram_updates"] },
  { id: "0007_faq_cards_staging_seed", tables: ["public.faq_cards"], faqSeedUpdatedBy: "seed:migration-0007-staging" },
  { id: "0008_faq_cards_staging_approved_seed", tables: ["public.faq_cards"], faqSeedUpdatedBy: "seed:migration-0008-staging" },
  { id: "0009_faq_cards_v2", tables: ["public.faq_cards"], faqSeedUpdatedBy: "seed:migration-0009-staging" },
  { id: "0010_case_intake_sessions", tables: ["public.case_intake_sessions", "public.case_intake_answers"] },
  { id: "0011_llm_understanding_traces", tables: ["public.llm_understanding_traces"] },
  {
    id: "0012_clean_synthetic_faq_prefix",
    tables: ["public.faq_cards"],
    faqSeedUpdatedBy: "seed:migration-0012-clean-synthetic-prefix",
  },
  {
    id: "0013_clarifying_intake_precase",
    tables: ["public.case_intake_sessions", "public.case_intake_answers"],
    columns: [
      { table: "case_intake_sessions", column: "mode" },
      { table: "case_intake_sessions", column: "resolved_faq_card_id" },
      { table: "case_intake_sessions", column: "initial_text_redacted" },
    ],
  },
  {
    id: "0014_classifier_precision_and_ppe_intake",
    tables: ["public.llm_understanding_traces", "public.case_intake_sessions"],
    columns: [
      { table: "llm_understanding_traces", column: "confidence" },
      { table: "llm_understanding_traces", column: "correction_detected" },
    ],
  },
];

export const KNOWN_MIGRATION_IDS: readonly string[] = MIGRATION_TABLE_CHECKS.map((m) => m.id);

const SHA_HEX_RE = /^[0-9a-f]{7,40}$/i;
// Matches Telegram bot tokens WITH or WITHOUT the "bot" prefix and with literal ":" or
// percent-encoded separator (%3a / %3A / double-encoded %253a / %253A).
const TOKEN_REDACT_RE = /\b(?:bot)?\d{5,}(?::|%3a|%253a)(?:[A-Za-z0-9_-]|%[0-9a-f]{2}){8,}\b/gi;

function replaceLiteralAll(input: string, needle: string, replacement: string): string {
  if (!needle) return input;
  return input.split(needle).join(replacement);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Replace an encodeURIComponent-produced needle while matching %XX hex digits case-insensitively
// (so %3a and %3A both match without weakening case sensitivity of non-escape characters).
function replacePercentEncodedAll(input: string, encodedNeedle: string, replacement: string): string {
  if (!encodedNeedle) return input;
  const parts = encodedNeedle.split(/(%[0-9A-Fa-f]{2})/g);
  const pattern = parts
    .map((part) => {
      if (/^%[0-9A-Fa-f]{2}$/.test(part)) {
        const h1 = part[1]!;
        const h2 = part[2]!;
        const c1 = /[a-f]/i.test(h1) ? `[${h1.toLowerCase()}${h1.toUpperCase()}]` : h1;
        const c2 = /[a-f]/i.test(h2) ? `[${h2.toLowerCase()}${h2.toUpperCase()}]` : h2;
        return `%${c1}${c2}`;
      }
      return escapeRegExp(part);
    })
    .join("");
  return input.replace(new RegExp(pattern, "g"), replacement);
}

function safeDecodePercentRepeatedly(input: string): string {
  let cur = input;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/**
 * Redacts every known secret token (exact literal, bot-prefixed, single/double percent-encoded
 * in any hex case such as %3a or %3A, and arbitrary percent-encoded variants) plus any remaining
 * token-shaped strings (with or without "bot" prefix, literal or percent-encoded separator).
 */
export function scrubSecretTokens(raw: unknown, secrets: readonly string[] = []): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = raw;
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (!trimmed) continue;
    cleaned = replaceLiteralAll(cleaned, `bot${trimmed}`, "[redacted]");
    cleaned = replaceLiteralAll(cleaned, trimmed, "[redacted]");
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      cleaned = replacePercentEncodedAll(cleaned, `bot${encoded}`, "[redacted]");
      cleaned = replacePercentEncodedAll(cleaned, encoded, "[redacted]");
      const doubleEncoded = encodeURIComponent(encoded);
      if (doubleEncoded !== encoded) {
        cleaned = replacePercentEncodedAll(cleaned, `bot${doubleEncoded}`, "[redacted]");
        cleaned = replacePercentEncodedAll(cleaned, doubleEncoded, "[redacted]");
      }
    }
  }
  cleaned = cleaned.replace(TOKEN_REDACT_RE, "[redacted]").trim();
  // Safety net: if any remaining arbitrary percent-encoding still decodes to a known secret, redact completely.
  const decodedCheck = safeDecodePercentRepeatedly(cleaned);
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed && decodedCheck.includes(trimmed)) {
      return "[redacted]";
    }
  }
  if (TOKEN_REDACT_RE.test(decodedCheck)) {
    TOKEN_REDACT_RE.lastIndex = 0;
    return "[redacted]";
  }
  TOKEN_REDACT_RE.lastIndex = 0;
  return cleaned ? cleaned.slice(0, 240) : null;
}

function scrubWebhookPath(rawPath: string | null, secrets: readonly string[]): string | null {
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  const cleaned = scrubSecretTokens(rawPath, secrets);
  if (!cleaned) return null;
  // Never expose a raw URL path that contained a secret token segment.
  if (cleaned !== rawPath.trim()) return "[redacted]";
  return cleaned;
}

function readDeployedSha(appRoot: string): string | null {
  try {
    const file = join(appRoot, ".deployed-sha");
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, "utf8").trim().split(/\r?\n/)[0]?.trim() ?? "";
    return SHA_HEX_RE.test(raw) ? raw.toLowerCase() : null;
  } catch {
    return null;
  }
}

function parseBoolFlag(raw: string | undefined): boolean {
  const v = (raw ?? "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

/**
 * Returns origin + pathname ONLY (dropping query string, hash, and userinfo).
 * Returns null if username or password userinfo is present or protocol is not http/https.
 */
export function sanitizePublicUrl(raw: string | undefined, secrets: readonly string[] = []): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    const base = `${parsed.origin}${parsed.pathname}`;
    const scrubbed = scrubSecretTokens(base, secrets);
    if (!scrubbed || scrubbed !== base) return null;
    return base;
  } catch {
    return null;
  }
}

function sanitizeBotUsername(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^@+/, "");
  if (!trimmed || !/^[A-Za-z0-9_]{3,64}$/.test(trimmed)) return null;
  return `@${trimmed}`;
}

async function defaultProbeLocalHealth(url: string): Promise<LocalServiceProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(url, { method: "GET", signal: controller.signal });
    let adapter: string | null = null;
    try {
      const json = (await res.json()) as { ok?: unknown; adapter?: unknown };
      if (typeof json.adapter === "string") adapter = json.adapter;
      return { ok: res.ok && json.ok !== false, http_status: res.status, adapter };
    } catch {
      return { ok: res.ok, http_status: res.status, adapter: null };
    }
  } catch {
    return { ok: false, http_status: null, adapter: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function defaultProbeTelegramWebhook(
  botToken: string,
  apiBaseUrl = "https://api.telegram.org",
): Promise<TelegramWebhookProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  const secrets = [botToken];
  const base = apiBaseUrl.replace(/\/+$/, "");
  try {
    const res = await fetch(`${base}/bot${botToken}/getWebhookInfo`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        status: "error",
        url_configured: false,
        url_host: null,
        url_path: null,
        pending_update_count: null,
        has_last_error: true,
        last_error_date: null,
        last_error_message: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as {
      ok?: boolean;
      result?: {
        url?: string;
        pending_update_count?: number;
        last_error_date?: number;
        last_error_message?: string;
      };
    };
    const r = json.result ?? {};
    let urlHost: string | null = null;
    let urlPath: string | null = null;
    if (typeof r.url === "string" && r.url.trim()) {
      try {
        const parsed = new URL(r.url.trim());
        urlHost = scrubSecretTokens(parsed.host, secrets);
        urlPath = scrubWebhookPath(parsed.pathname, secrets);
      } catch {
        urlHost = null;
        urlPath = null;
      }
    }
    const lastErrMsg = scrubSecretTokens(r.last_error_message, secrets);
    const lastErrDate =
      typeof r.last_error_date === "number" && Number.isFinite(r.last_error_date)
        ? new Date(r.last_error_date * 1000).toISOString()
        : null;
    return {
      status: json.ok ? "ok" : "error",
      url_configured: Boolean(urlHost),
      url_host: urlHost,
      url_path: urlPath,
      pending_update_count: typeof r.pending_update_count === "number" ? r.pending_update_count : null,
      has_last_error: Boolean(lastErrMsg || lastErrDate),
      last_error_date: lastErrDate,
      last_error_message: lastErrMsg,
    };
  } catch {
    return {
      status: "error",
      url_configured: false,
      url_host: null,
      url_path: null,
      pending_update_count: null,
      has_last_error: true,
      last_error_date: null,
      last_error_message: "Unable to reach Telegram API",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function collectAdminHealthSnapshot(cfg: AdminHealthConfig): Promise<AdminHealthSnapshot> {
  const env = cfg.env ?? process.env;
  const appRoot = cfg.appRoot ?? process.cwd();
  const nowFn = cfg.now ?? (() => new Date());
  const nowDate = nowFn();
  const startedAt = cfg.startedAt ?? nowDate;
  const probeLocal = cfg.probeLocalHealth ?? defaultProbeLocalHealth;
  const telegramApiBaseUrl = (env.TELEGRAM_API_BASE_URL ?? "").trim() || "https://api.telegram.org";
  const probeTg = cfg.probeTelegramWebhook ?? ((tok: string) => defaultProbeTelegramWebhook(tok, telegramApiBaseUrl));

  const deployedSha = readDeployedSha(appRoot);
  const deskPort = Number(env.DESK_PORT || env.PORT || "8787") || 8787;
  const wahaBridgePort = Number(env.WAHA_BRIDGE_PORT || env.WEBHOOK_PORT || "8789") || 8789;
  const telegramPort = Number(env.TELEGRAM_WEBHOOK_PORT || "8790") || 8790;
  const whatsappTransport: "waha" | "meta" = (env.WHATSAPP_TRANSPORT ?? "").trim().toLowerCase() === "meta" ? "meta" : "waha";
  const telegramEnabled = parseBoolFlag(env.TELEGRAM_ENABLED);
  const intakeEnabled = parseIntakeConversationEnabled(env.INTAKE_CONVERSATION_ENABLED);
  const telegramBotToken = typeof env.TELEGRAM_BOT_TOKEN === "string" ? env.TELEGRAM_BOT_TOKEN.trim() : "";
  const metaConfigured = Boolean(
    env.META_WABA_ID?.trim() && env.META_PHONE_NUMBER_ID?.trim() && env.META_ACCESS_TOKEN?.trim(),
  );

  // 1. PostgreSQL read-only ping
  let pgStatus: "ok" | "error" = "error";
  let pgLatencyMs: number | null = null;
  const pgStart = Date.now();
  try {
    await sql`SELECT 1`.execute(cfg.db);
    pgStatus = "ok";
    pgLatencyMs = Math.max(0, Date.now() - pgStart);
  } catch {
    pgStatus = "error";
    pgLatencyMs = null;
  }

  // 2. Migrations state (read-only to_regclass checks against migrations/*.up.sql)
  const applied: string[] = [];
  const pending: string[] = [];
  const diskMigrations = new Set<string>();
  try {
    const migDir = join(appRoot, "migrations");
    if (existsSync(migDir)) {
      for (const f of readdirSync(migDir)) {
        if (f.endsWith(".up.sql")) diskMigrations.add(f.replace(/\.up\.sql$/, ""));
      }
    }
  } catch {
    // Fallback to known canonical list below
  }
  const checks =
    diskMigrations.size > 0
      ? MIGRATION_TABLE_CHECKS.filter((m) => diskMigrations.has(m.id))
      : MIGRATION_TABLE_CHECKS;

  if (pgStatus === "ok") {
    for (const m of checks) {
      let allPresent = true;
      for (const tbl of m.tables) {
        const res = await sql<{ exists: boolean }>`
          SELECT to_regclass(${tbl}) IS NOT NULL AS exists
        `.execute(cfg.db);
        if (!res.rows[0]?.exists) {
          allPresent = false;
          break;
        }
      }
      if (allPresent && m.columns && m.columns.length > 0) {
        for (const col of m.columns) {
          const colRes = await sql<{ exists: boolean }>`
            SELECT EXISTS (
              SELECT 1
              FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = ${col.table}
                AND column_name = ${col.column}
            ) AS exists
          `.execute(cfg.db);
          if (!colRes.rows[0]?.exists) {
            allPresent = false;
            break;
          }
        }
      }
      if (allPresent && m.faqSeedUpdatedBy) {
        const seedRes = await sql<{ exists: boolean }>`
          SELECT EXISTS (
            SELECT 1 FROM faq_cards WHERE updated_by = ${m.faqSeedUpdatedBy}
          ) AS exists
        `.execute(cfg.db);
        if (!seedRes.rows[0]?.exists) {
          allPresent = false;
        }
      }
      if (allPresent) applied.push(m.id);
      else pending.push(m.id);
    }
  } else {
    for (const m of checks) pending.push(m.id);
  }

  // 3. Bot automation status (strictly read-only SELECT, never DDL/INSERT)
  let bot: AdminHealthSnapshot["bot"] = { status: "unavailable", automation_enabled: null, updated_at: null };
  if (pgStatus === "ok") {
    try {
      const hasCtrl = await sql<{ exists: boolean }>`
        SELECT to_regclass('public.persistence_controls') IS NOT NULL AS exists
      `.execute(cfg.db);
      if (hasCtrl.rows[0]?.exists) {
        const ctrlRes = await sql<{ automation_enabled: boolean; updated_at: string }>`
          SELECT automation_enabled, updated_at::text AS updated_at
          FROM persistence_controls
          WHERE environment = ${cfg.environment}
          LIMIT 1
        `.execute(cfg.db);
        const row = ctrlRes.rows[0];
        if (row) {
          bot = {
            status: row.automation_enabled ? "on" : "paused",
            automation_enabled: Boolean(row.automation_enabled),
            updated_at: row.updated_at,
          };
        } else {
          // Fail closed when no control row is written yet (matches controls.ts read semantics without writing).
          bot = { status: "paused", automation_enabled: false, updated_at: null };
        }
      }
    } catch {
      bot = { status: "unavailable", automation_enabled: null, updated_at: null };
    }
  }

  // 4. FAQ sync state (strictly read-only SELECT against faq_cards)
  let faqSync: AdminHealthSnapshot["faq_sync"] = {
    table_present: false,
    environment: cfg.environment,
    total_cards: 0,
    servable_cards: 0,
    approved_cards: 0,
    draft_cards: 0,
    retired_cards: 0,
    conflicts_count: 0,
    expiring_within_30d_count: 0,
    expired_cards_count: 0,
    synthetic_cards_count: 0,
    by_environment: { local: 0, staging: 0 },
  };
  if (pgStatus === "ok") {
    try {
      const hasFaq = await sql<{ exists: boolean }>`
        SELECT to_regclass('public.faq_cards') IS NOT NULL AS exists
      `.execute(cfg.db);
      if (hasFaq.rows[0]?.exists) {
        const envCounts = await sql<{ environment: string; cnt: string }>`
          SELECT environment, COUNT(*)::text AS cnt
          FROM faq_cards
          WHERE is_current = true
          GROUP BY environment
        `.execute(cfg.db);
        const byEnv = { local: 0, staging: 0 };
        for (const r of envCounts.rows) {
          if (r.environment === "local") byEnv.local = Number(r.cnt);
          if (r.environment === "staging") byEnv.staging = Number(r.cnt);
        }

        const curRows = await sql<{
          card_id: string;
          version: number;
          status: string;
          intent: string;
          locale: string;
          text: string;
          approved_by: string | null;
          effective_from: string;
          review_by: string;
          synthetic: boolean;
        }>`
          SELECT
            card_id, version, status, intent, locale, text, approved_by,
            effective_from::text AS effective_from,
            review_by::text AS review_by,
            synthetic
          FROM faq_cards
          WHERE environment = ${cfg.environment} AND is_current = true
        `.execute(cfg.db);

        let approvedCards = 0;
        let draftCards = 0;
        let retiredCards = 0;
        let expiringWithin30d = 0;
        let expiredCards = 0;
        let syntheticCards = 0;
        const approvedPairs = new Map<string, number>();
        for (const r of curRows.rows) {
          if (r.synthetic) syntheticCards += 1;
          if (r.status === "approved") {
            approvedCards += 1;
            const k = `${r.intent}\n${r.locale}`;
            approvedPairs.set(k, (approvedPairs.get(k) ?? 0) + 1);
            const exp = getFaqExpiryStatus(r, nowDate, 30);
            if (exp.status === "expiring_soon") expiringWithin30d += 1;
            else if (exp.status === "expired") expiredCards += 1;
          } else if (r.status === "draft") {
            draftCards += 1;
          } else if (r.status === "retired") {
            retiredCards += 1;
          }
        }
        let conflictsCount = 0;
        for (const cnt of approvedPairs.values()) {
          if (cnt > 1) conflictsCount += 1;
        }
        let servableCards = 0;
        for (const r of curRows.rows) {
          if (r.status !== "approved") continue;
          if ((approvedPairs.get(`${r.intent}\n${r.locale}`) ?? 0) > 1) continue;
          const elig = evaluateFaqCardEligibility(
            { ...r, version: Number(r.version), environment: cfg.environment, is_current: true },
            { now: nowDate, environment: cfg.environment, requireSynthetic: false },
          );
          if (elig.eligible) servableCards += 1;
        }
        faqSync = {
          table_present: true,
          environment: cfg.environment,
          total_cards: curRows.rows.length,
          servable_cards: servableCards,
          approved_cards: approvedCards,
          draft_cards: draftCards,
          retired_cards: retiredCards,
          conflicts_count: conflictsCount,
          expiring_within_30d_count: expiringWithin30d,
          expired_cards_count: expiredCards,
          synthetic_cards_count: syntheticCards,
          by_environment: byEnv,
        };
      }
    } catch {
      // Leave default table_present=false summary on query error
    }
  }

  // 5. Recent errors & dispatch queue depth / lag against real frozen schema (persistence_effects JOIN persistence_events).
  // Fail loud: any DB or query failure surfaces status = "unavailable" with null counts — never silent 0/0.
  let outboxErrorsStatus: "ok" | "unavailable" = "unavailable";
  let failedOutboxCount: number | null = null;
  let failedByChannel: DeadLetterChannelSplit | null = null;
  let unknownOutboxCount: number | null = null;
  let botOnlyUnknownCount: number | null = null;
  let pendingQueueDepth: number | null = null;
  let oldestPendingLagSeconds: number | null = null;
  let lastFailedAt: string | null = null;
  if (pgStatus === "ok") {
    try {
      const hasTables = await sql<{ eff_exists: boolean; ev_exists: boolean; pce_exists: boolean }>`
        SELECT
          to_regclass('public.persistence_effects') IS NOT NULL AS eff_exists,
          to_regclass('public.persistence_events') IS NOT NULL AS ev_exists,
          to_regclass('public.persistence_case_events') IS NOT NULL AS pce_exists
      `.execute(cfg.db);
      if (hasTables.rows[0]?.eff_exists && hasTables.rows[0]?.ev_exists) {
        const effRes = await sql<{
          state: string;
          channel: "telegram" | "whatsapp";
          is_human: boolean;
          cnt: string;
          last_at: string | null;
          oldest_created_at: string | null;
        }>`
          SELECT
            e.envelope->>'state' AS state,
            CASE WHEN ev.conversation_id LIKE 'conv_tg_%' THEN 'telegram' ELSE 'whatsapp' END AS channel,
            (COALESCE(e.envelope->>'kind', '') = 'human') AS is_human,
            COUNT(*)::text AS cnt,
            MAX(COALESCE(e.envelope->'history'->-1->>'at', e.envelope->>'created_at')) AS last_at,
            MIN(e.envelope->>'created_at') AS oldest_created_at
          FROM persistence_effects e
          JOIN persistence_events ev ON ev.event_id = e.event_id
          WHERE ev.environment = ${cfg.environment}
            AND e.kind = 'reply'
            AND e.envelope->>'state' IN ('pending', 'failed', 'unknown')
          GROUP BY 1, 2, 3
        `.execute(cfg.db);
        let failed = 0;
        let failedTg = 0;
        let failedWa = 0;
        let unknown = 0;
        let unknownNonHuman = 0;
        let pending = 0;
        let oldestPendingIso: string | null = null;
        for (const r of effRes.rows) {
          const n = Number(r.cnt);
          if (r.state === "failed") {
            failed += n;
            if (r.channel === "telegram") failedTg += n;
            else failedWa += n;
            if (r.last_at && (!lastFailedAt || r.last_at > lastFailedAt)) lastFailedAt = r.last_at;
          } else if (r.state === "unknown") {
            unknown += n;
            if (!r.is_human) unknownNonHuman += n;
            if (r.last_at && (!lastFailedAt || r.last_at > lastFailedAt)) lastFailedAt = r.last_at;
          } else if (r.state === "pending") {
            pending += n;
            if (r.oldest_created_at && (!oldestPendingIso || r.oldest_created_at < oldestPendingIso)) {
              oldestPendingIso = r.oldest_created_at;
            }
          }
        }
        let botOnlyUnk = 0;
        if (unknownNonHuman > 0) {
          if (hasTables.rows[0]?.pce_exists) {
            const boRes = await sql<{ cnt: string }>`
              SELECT COUNT(*)::text AS cnt
              FROM persistence_effects e
              JOIN persistence_events ev ON ev.event_id = e.event_id
              LEFT JOIN persistence_case_events pce ON pce.event_id = e.event_id
              WHERE ev.environment = ${cfg.environment}
                AND e.kind = 'reply'
                AND e.envelope->>'state' = 'unknown'
                AND COALESCE(e.envelope->>'kind', '') <> 'human'
                AND pce.case_id IS NULL
            `.execute(cfg.db);
            botOnlyUnk = Number(boRes.rows[0]?.cnt ?? "0");
          } else {
            botOnlyUnk = unknownNonHuman;
          }
        }
        outboxErrorsStatus = "ok";
        failedOutboxCount = failed;
        failedByChannel = { telegram: failedTg, whatsapp: failedWa };
        unknownOutboxCount = unknown;
        botOnlyUnknownCount = botOnlyUnk;
        pendingQueueDepth = pending;
        if (pending > 0 && oldestPendingIso) {
          const parsedOldest = Date.parse(oldestPendingIso);
          oldestPendingLagSeconds = Number.isFinite(parsedOldest)
            ? Math.max(0, Math.floor((nowDate.getTime() - parsedOldest) / 1000))
            : 0;
        } else {
          oldestPendingLagSeconds = 0;
        }
      }
    } catch {
      outboxErrorsStatus = "unavailable";
      failedOutboxCount = null;
      failedByChannel = null;
      unknownOutboxCount = null;
      botOnlyUnknownCount = null;
      pendingQueueDepth = null;
      oldestPendingLagSeconds = null;
      lastFailedAt = null;
    }
  }

  let envDispatchIntervalMs = DEFAULT_DISPATCH_INTERVAL_MS;
  try {
    envDispatchIntervalMs = parseDispatchIntervalMs(env.DISPATCH_INTERVAL_MS);
  } catch {
    envDispatchIntervalMs = DEFAULT_DISPATCH_INTERVAL_MS;
  }
  const timerSnap = cfg.dispatchTimerTelemetry?.snapshot();

  const secretTokens = telegramBotToken ? [telegramBotToken] : [];

  // 6. Local service probes & Telegram getWebhookInfo (parallel, bounded timeouts)
  const [tgLocal, wahaLocal, tgWebhookInfoRaw] = await Promise.all([
    telegramEnabled
      ? probeLocal(`http://127.0.0.1:${telegramPort}/health`)
      : Promise.resolve<LocalServiceProbeResult | null>(null),
    whatsappTransport === "waha"
      ? probeLocal(`http://127.0.0.1:${wahaBridgePort}/health`)
      : Promise.resolve<LocalServiceProbeResult | null>(null),
    telegramEnabled
      ? telegramBotToken
        ? probeTg(telegramBotToken)
        : Promise.resolve<TelegramWebhookProbeResult>({
            status: "unconfigured",
            url_configured: false,
            url_host: null,
            url_path: null,
            pending_update_count: null,
            has_last_error: false,
            last_error_date: null,
            last_error_message: null,
          })
      : Promise.resolve<TelegramWebhookProbeResult>({
          status: "disabled",
          url_configured: false,
          url_host: null,
          url_path: null,
          pending_update_count: null,
          has_last_error: false,
          last_error_date: null,
          last_error_message: null,
        }),
  ]);

  // Final defense-in-depth scrub on EVERY string returned from Telegram webhook probe
  // (covers custom/injected probes as well as defaultProbeTelegramWebhook).
  const tgWebhookInfo: TelegramWebhookProbeResult = {
    ...tgWebhookInfoRaw,
    url_host: scrubSecretTokens(tgWebhookInfoRaw.url_host, secretTokens),
    url_path: scrubWebhookPath(tgWebhookInfoRaw.url_path, secretTokens),
    last_error_message: scrubSecretTokens(tgWebhookInfoRaw.last_error_message, secretTokens),
  };

  const intakeStats: AdminIntakeHealthStats =
    pgStatus === "ok"
      ? await getAdminIntakeHealthStats(cfg.db, cfg.environment, intakeEnabled)
      : {
          enabled: intakeEnabled,
          table_present: false,
          active_sessions: 0,
          completed_total: 0,
          timed_out_total: 0,
          stopped_by_takeover_total: 0,
          stopped_by_worker_total: 0,
          preempted_total: 0,
        };

  // Aggregate read-only conversation & case counts (strictly zero PII / zero message text).
  let conversationsOverview: AdminHealthSnapshot["conversations_overview"] = {
    status: "unavailable",
    total_conversations: null,
    bot_only_conversations: null,
    auto_conversations: null,
    human_conversations: null,
    failed_reply_conversations: null,
    cases_total: null,
    cases_by_state: null,
  };
  if (pgStatus === "ok") {
    try {
      const [convAgg, caseAgg] = await Promise.all([
        sql<{
          total_conversations: string;
          bot_only_conversations: string;
          auto_conversations: string;
          human_conversations: string;
          failed_reply_conversations: string;
        }>`
          SELECT
            COUNT(*)::text AS total_conversations,
            COUNT(*) FILTER (
              WHERE NOT EXISTS (
                SELECT 1 FROM persistence_cases pc
                WHERE pc.conversation_id = c.conversation_id
                  AND pc.environment = c.environment
                  AND pc.inbox_id = c.inbox_id
              )
            )::text AS bot_only_conversations,
            COUNT(*) FILTER (WHERE c.automation_state = 'auto')::text AS auto_conversations,
            COUNT(*) FILTER (WHERE c.automation_state = 'human')::text AS human_conversations,
            COUNT(*) FILTER (
              WHERE EXISTS (
                SELECT 1
                FROM persistence_effects pe
                JOIN persistence_events ev ON ev.event_id = pe.event_id
                WHERE ev.conversation_id = c.conversation_id
                  AND ev.environment = c.environment
                  AND ev.inbox_id = c.inbox_id
                  AND pe.kind = 'reply'
                  AND pe.envelope->>'state' = 'failed'
              )
            )::text AS failed_reply_conversations
          FROM persistence_conversations c
          WHERE c.environment = ${cfg.environment}
        `.execute(cfg.db),
        sql<{ state: string; cnt: string }>`
          SELECT state, COUNT(*)::text AS cnt
          FROM persistence_cases
          WHERE environment = ${cfg.environment}
          GROUP BY state
        `.execute(cfg.db),
      ]);
      const cRow = convAgg.rows[0];
      const byState = { open: 0, claimed: 0, waiting: 0, resolved: 0 };
      let casesTotal = 0;
      for (const r of caseAgg.rows) {
        const n = Number(r.cnt);
        casesTotal += n;
        if (r.state === "open") byState.open = n;
        else if (r.state === "claimed") byState.claimed = n;
        else if (r.state === "waiting") byState.waiting = n;
        else if (r.state === "resolved") byState.resolved = n;
      }
      conversationsOverview = {
        status: "ok",
        total_conversations: Number(cRow?.total_conversations ?? 0),
        bot_only_conversations: Number(cRow?.bot_only_conversations ?? 0),
        auto_conversations: Number(cRow?.auto_conversations ?? 0),
        human_conversations: Number(cRow?.human_conversations ?? 0),
        failed_reply_conversations: Number(cRow?.failed_reply_conversations ?? 0),
        cases_total: casesTotal,
        cases_by_state: byState,
      };
    } catch {
      conversationsOverview = {
        status: "unavailable",
        total_conversations: null,
        bot_only_conversations: null,
        auto_conversations: null,
        human_conversations: null,
        failed_reply_conversations: null,
        cases_total: null,
        cases_by_state: null,
      };
    }
  }

  const classifierSnap = cfg.classifierTelemetry
    ? cfg.classifierTelemetry.snapshot()
    : resolveClassifierHealthFromEnv(env);
  const bridgeSnap = cfg.llmBridge ? cfg.llmBridge.snapshot(nowDate) : null;
  const llmStatus: LlmStatusPanelSnapshot =
    pgStatus === "ok"
      ? await loadLlmStatusPanelSnapshot(cfg.db, {
          environment: cfg.environment,
          classifier: classifierSnap,
          bridge: bridgeSnap,
        })
      : computeLlmStatusMetrics([], classifierSnap, { tablePresent: false, bridge: bridgeSnap });

  return {
    checked_at: nowDate.toISOString(),
    read_only: true,
    deploy: {
      deployed_sha: deployedSha,
      deployed_sha_short: deployedSha ? deployedSha.slice(0, 7) : null,
      environment: cfg.environment,
      node_version: process.version,
      uptime_seconds: Math.max(0, Math.floor((nowDate.getTime() - startedAt.getTime()) / 1000)),
    },
    services: {
      desk: { status: "ok", port: deskPort },
      postgres: { status: pgStatus, latency_ms: pgLatencyMs },
      telegram_webhook: telegramEnabled
        ? {
            status: tgLocal?.ok ? "ok" : "error",
            http_status: tgLocal?.http_status ?? null,
            adapter: tgLocal?.adapter ?? null,
          }
        : { status: "disabled", http_status: null, adapter: null },
      waha_bridge:
        whatsappTransport === "waha"
          ? {
              status: wahaLocal?.ok ? "ok" : "error",
              http_status: wahaLocal?.http_status ?? null,
              adapter: wahaLocal?.adapter ?? null,
            }
          : { status: "inactive", http_status: null, adapter: null },
    },
    telegram_webhook_info: tgWebhookInfo,
    transports: {
      whatsapp_transport: whatsappTransport,
      telegram_enabled: telegramEnabled,
      telegram_bot_username: sanitizeBotUsername(env.TELEGRAM_BOT_USERNAME),
      meta_configured: metaConfigured,
    },
    migrations: {
      total: checks.length,
      applied_count: applied.length,
      pending_count: pending.length,
      applied,
      pending,
    },
    bot,
    classifier: classifierSnap,
    llm_status: llmStatus,
    intake: intakeStats,
    dispatch: {
      status: outboxErrorsStatus,
      timer_running: timerSnap?.timer_running ?? false,
      interval_ms: timerSnap?.interval_ms ?? envDispatchIntervalMs,
      pending_queue_depth: pendingQueueDepth,
      oldest_pending_lag_seconds: oldestPendingLagSeconds,
      dead_letter_failed_count: failedOutboxCount,
      dead_letter_by_channel: failedByChannel,
      unknown_count: unknownOutboxCount,
      bot_only_unknown_count: botOnlyUnknownCount,
      ticks_total: timerSnap?.ticks_total ?? 0,
      skipped_overlaps_total: timerSnap?.skipped_overlaps_total ?? 0,
      last_tick_at: timerSnap?.last_tick_at ?? null,
      last_tick_duration_ms: timerSnap?.last_tick_duration_ms ?? null,
      last_error: timerSnap?.last_error ?? null,
    },
    faq_sync: faqSync,
    recent_errors: {
      status: outboxErrorsStatus,
      failed_outbox_count: failedOutboxCount,
      failed_by_channel: failedByChannel,
      unknown_outbox_count: unknownOutboxCount,
      last_failed_at: lastFailedAt,
      telegram_last_error: tgWebhookInfo.last_error_message,
    },
    conversations_overview: conversationsOverview,
    references: {
      repo_url: "https://github.com/lukevforstman/worker-desk",
      actions_url: "https://github.com/lukevforstman/worker-desk/actions",
      pulls_url: "https://github.com/lukevforstman/worker-desk/pulls",
      logs_url: sanitizePublicUrl(env.ADMIN_LOGS_URL, secretTokens),
      not_collected_in_container: ["sibling_docker_containers", "container_logs", "remote_main_sha"],
    },
  };
}

/**
 * Lightweight, strictly non-secret, zero-PII operational status for Staff Desk (/api/cases).
 * Never exposes tokens, raw URLs, admin-only metadata, or restricted queue details.
 */
export async function collectDeskRuntimeStatus(cfg: {
  db: Kysely<PersistenceDatabase>;
  environment: Environment;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  classifierTelemetry?: ClassifierTelemetry;
  dispatchTimerTelemetry?: DispatchTimerTelemetry;
  llmBridge?: LlmBridgeHub | null;
  probeTelegramWebhook?: (botToken: string) => Promise<TelegramWebhookProbeResult>;
}): Promise<DeskRuntimeStatus> {
  const env = cfg.env ?? process.env;
  const clsSnap = cfg.classifierTelemetry ? cfg.classifierTelemetry.snapshot() : resolveClassifierHealthFromEnv(env);
  const intakeEnabled = parseIntakeConversationEnabled(env.INTAKE_CONVERSATION_ENABLED);
  const telegramEnabled = parseBoolFlag(env.TELEGRAM_ENABLED);
  const telegramBotToken = typeof env.TELEGRAM_BOT_TOKEN === "string" ? env.TELEGRAM_BOT_TOKEN.trim() : "";
  const telegramApiBaseUrl = (env.TELEGRAM_API_BASE_URL ?? "").trim() || "https://api.telegram.org";
  const probeTg = cfg.probeTelegramWebhook ?? ((tok: string) => defaultProbeTelegramWebhook(tok, telegramApiBaseUrl));

  let webhook: DeskRuntimeStatus["webhook"];
  if (!telegramEnabled) {
    webhook = { status: "disabled", pending_update_count: null, has_error: false };
  } else if (!telegramBotToken) {
    webhook = { status: "unconfigured", pending_update_count: null, has_error: false };
  } else {
    try {
      const wh = await probeTg(telegramBotToken);
      webhook = {
        status: wh.status === "ok" && wh.url_configured && !wh.has_last_error ? "ok" : wh.status === "disabled" || wh.status === "unconfigured" ? wh.status : "error",
        pending_update_count: wh.pending_update_count,
        has_error: wh.has_last_error || wh.status === "error",
      };
    } catch {
      webhook = { status: "error", pending_update_count: null, has_error: true };
    }
  }

  let dispatchStatus: "ok" | "warn" | "unavailable" = "unavailable";
  let pendingCount: number | null = null;
  let deadLetterTelegram: number | null = null;
  let deadLetterWhatsapp: number | null = null;
  let deskUnknownCount: number | null = null;
  let deskBotOnlyUnknownCount: number | null = null;
  const timerSnap = cfg.dispatchTimerTelemetry?.snapshot();
  try {
    const effRes = await sql<{
      state: string;
      channel: "telegram" | "whatsapp";
      is_human: boolean;
      cnt: string;
    }>`
      SELECT
        e.envelope->>'state' AS state,
        CASE WHEN ev.conversation_id LIKE 'conv_tg_%' THEN 'telegram' ELSE 'whatsapp' END AS channel,
        (COALESCE(e.envelope->>'kind', '') = 'human') AS is_human,
        COUNT(*)::text AS cnt
      FROM persistence_effects e
      JOIN persistence_events ev ON ev.event_id = e.event_id
      WHERE ev.environment = ${cfg.environment}
        AND e.kind = 'reply'
        AND e.envelope->>'state' IN ('pending', 'failed', 'unknown')
      GROUP BY 1, 2, 3
    `.execute(cfg.db);
    let pend = 0;
    let tgFail = 0;
    let waFail = 0;
    let unk = 0;
    let unkNonHuman = 0;
    for (const r of effRes.rows) {
      const n = Number(r.cnt);
      if (r.state === "pending") pend += n;
      else if (r.state === "unknown") {
        unk += n;
        if (!r.is_human) unkNonHuman += n;
      } else if (r.state === "failed") {
        if (r.channel === "telegram") tgFail += n;
        else waFail += n;
      }
    }
    let botOnlyUnk = 0;
    if (unkNonHuman > 0) {
      const pceProbe = await sql<{ exists: boolean }>`
        SELECT to_regclass('public.persistence_case_events') IS NOT NULL AS exists
      `.execute(cfg.db);
      if (pceProbe.rows[0]?.exists) {
        const boRes = await sql<{ cnt: string }>`
          SELECT COUNT(*)::text AS cnt
          FROM persistence_effects e
          JOIN persistence_events ev ON ev.event_id = e.event_id
          LEFT JOIN persistence_case_events pce ON pce.event_id = e.event_id
          WHERE ev.environment = ${cfg.environment}
            AND e.kind = 'reply'
            AND e.envelope->>'state' = 'unknown'
            AND COALESCE(e.envelope->>'kind', '') <> 'human'
            AND pce.case_id IS NULL
        `.execute(cfg.db);
        botOnlyUnk = Number(boRes.rows[0]?.cnt ?? "0");
      } else {
        botOnlyUnk = unkNonHuman;
      }
    }
    pendingCount = pend;
    deadLetterTelegram = tgFail;
    deadLetterWhatsapp = waFail;
    deskUnknownCount = unk;
    deskBotOnlyUnknownCount = botOnlyUnk;
    dispatchStatus = timerSnap?.last_error || tgFail > 0 || unk > 0 ? "warn" : "ok";
  } catch {
    dispatchStatus = "unavailable";
  }

  const bridgeSnap = cfg.llmBridge ? cfg.llmBridge.snapshot((cfg.now ?? (() => new Date()))()) : null;
  const llmHealth: LlmHealthDotState =
    clsSnap.mode === "off"
      ? "off"
      : bridgeSnap && bridgeSnap.configured && !bridgeSnap.online
        ? "error"
        : clsSnap.last_error
          ? "error"
          : clsSnap.fallback_total > 0
            ? "warn"
            : "ok";

  return {
    classifier_mode: clsSnap.mode,
    llm_health: llmHealth,
    intake_enabled: intakeEnabled,
    webhook,
    dispatch: {
      status: dispatchStatus,
      timer_running: timerSnap?.timer_running ?? false,
      pending_count: pendingCount,
      dead_letter_telegram: deadLetterTelegram,
      dead_letter_whatsapp: deadLetterWhatsapp,
      unknown_count: deskUnknownCount,
      bot_only_unknown_count: deskBotOnlyUnknownCount,
    },
  };
}
