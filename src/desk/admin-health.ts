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
import type { Environment, PersistenceDatabase } from "../core/persistence/database.ts";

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
  faq_sync: {
    table_present: boolean;
    environment: Environment;
    total_cards: number;
    servable_cards: number;
    approved_cards: number;
    draft_cards: number;
    retired_cards: number;
    conflicts_count: number;
    by_environment: { local: number; staging: number };
  };
  recent_errors: {
    failed_outbox_count: number;
    unknown_outbox_count: number;
    last_failed_at: string | null;
    telegram_last_error: string | null;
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
}

const MIGRATION_TABLE_CHECKS: ReadonlyArray<{ id: string; tables: readonly string[] }> = [
  { id: "0001_slice_1_persistence", tables: ["public.persistence_inboxes", "public.persistence_events"] },
  { id: "0002_stage1_lifecycle", tables: ["public.persistence_cases", "public.persistence_case_events", "public.persistence_audit_log"] },
  { id: "0003_triage_task_desk_v1", tables: ["public.case_triage_meta", "public.case_events", "public.whatsapp_templates"] },
  { id: "0004_meta_cloud_routes", tables: ["public.desk_meta_routes", "public.desk_meta_message_ids"] },
  { id: "0005_faq_cards", tables: ["public.faq_cards"] },
  { id: "0006_telegram_routes", tables: ["public.desk_telegram_routes", "public.desk_telegram_updates"] },
];

const SHA_HEX_RE = /^[0-9a-f]{7,40}$/i;
const TOKEN_REDACT_RE = /bot\d+:[A-Za-z0-9_-]+/g;

function sanitizeErrorText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(TOKEN_REDACT_RE, "bot[redacted]").trim();
  return cleaned ? cleaned.slice(0, 240) : null;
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

function sanitizePublicUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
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

async function defaultProbeTelegramWebhook(botToken: string): Promise<TelegramWebhookProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, {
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
        urlHost = parsed.host;
        urlPath = parsed.pathname;
      } catch {
        urlHost = null;
        urlPath = null;
      }
    }
    const lastErrMsg = sanitizeErrorText(r.last_error_message);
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
  const probeTg = cfg.probeTelegramWebhook ?? defaultProbeTelegramWebhook;

  const deployedSha = readDeployedSha(appRoot);
  const deskPort = Number(env.DESK_PORT || env.PORT || "8787") || 8787;
  const wahaBridgePort = Number(env.WAHA_BRIDGE_PORT || env.WEBHOOK_PORT || "8789") || 8789;
  const telegramPort = Number(env.TELEGRAM_WEBHOOK_PORT || "8790") || 8790;
  const whatsappTransport: "waha" | "meta" = (env.WHATSAPP_TRANSPORT ?? "").trim().toLowerCase() === "meta" ? "meta" : "waha";
  const telegramEnabled = parseBoolFlag(env.TELEGRAM_ENABLED);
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
          // Default when no control row written yet is enabled (matches controls.ts read semantics without writing).
          bot = { status: "on", automation_enabled: true, updated_at: null };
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

        const curRows = await sql<{ status: string; intent: string; locale: string }>`
          SELECT status, intent, locale
          FROM faq_cards
          WHERE environment = ${cfg.environment} AND is_current = true
        `.execute(cfg.db);

        let approvedCards = 0;
        let draftCards = 0;
        let retiredCards = 0;
        const approvedPairs = new Map<string, number>();
        for (const r of curRows.rows) {
          if (r.status === "approved") {
            approvedCards += 1;
            const k = `${r.intent}\n${r.locale}`;
            approvedPairs.set(k, (approvedPairs.get(k) ?? 0) + 1);
          } else if (r.status === "draft") {
            draftCards += 1;
          } else if (r.status === "retired") {
            retiredCards += 1;
          }
        }
        let conflictsCount = 0;
        let servableCards = 0;
        for (const cnt of approvedPairs.values()) {
          if (cnt > 1) conflictsCount += 1;
          else servableCards += 1;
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
          by_environment: byEnv,
        };
      }
    } catch {
      // Leave default table_present=false summary on query error
    }
  }

  // 5. Recent errors (counts & timestamp only — ZERO bodies, ZERO IDs, ZERO PII)
  let failedOutboxCount = 0;
  let unknownOutboxCount = 0;
  let lastFailedAt: string | null = null;
  if (pgStatus === "ok") {
    try {
      const hasEff = await sql<{ exists: boolean }>`
        SELECT to_regclass('public.persistence_effects') IS NOT NULL AS exists
      `.execute(cfg.db);
      if (hasEff.rows[0]?.exists) {
        const effRes = await sql<{ state: string; cnt: string; last_at: string | null }>`
          SELECT state, COUNT(*)::text AS cnt, MAX(updated_at)::text AS last_at
          FROM persistence_effects
          WHERE environment = ${cfg.environment}
            AND effect_kind = 'reply'
            AND state IN ('failed', 'unknown')
          GROUP BY state
        `.execute(cfg.db);
        for (const r of effRes.rows) {
          if (r.state === "failed") {
            failedOutboxCount = Number(r.cnt);
            if (r.last_at && (!lastFailedAt || r.last_at > lastFailedAt)) lastFailedAt = r.last_at;
          } else if (r.state === "unknown") {
            unknownOutboxCount = Number(r.cnt);
            if (r.last_at && (!lastFailedAt || r.last_at > lastFailedAt)) lastFailedAt = r.last_at;
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 6. Local service probes & Telegram getWebhookInfo (parallel, bounded timeouts)
  const [tgLocal, wahaLocal, tgWebhookInfo] = await Promise.all([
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
    faq_sync: faqSync,
    recent_errors: {
      failed_outbox_count: failedOutboxCount,
      unknown_outbox_count: unknownOutboxCount,
      last_failed_at: lastFailedAt,
      telegram_last_error: tgWebhookInfo.last_error_message,
    },
    references: {
      repo_url: "https://github.com/lukevforstman/worker-desk",
      actions_url: "https://github.com/lukevforstman/worker-desk/actions",
      pulls_url: "https://github.com/lukevforstman/worker-desk/pulls",
      logs_url: sanitizePublicUrl(env.ADMIN_LOGS_URL),
      not_collected_in_container: ["sibling_docker_containers", "container_logs", "remote_main_sha"],
    },
  };
}
