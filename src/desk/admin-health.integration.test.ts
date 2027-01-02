// Admin Dashboard Step 3 — Auth Gate, Read-Only Health API & UI Integration Tests
// Real disposable PostgreSQL 18.7 + live Desk HTTP server + real desk/admin/admin.js sandbox.
// Proves:
//   1. Staff accounts (including joost with canManageKillSwitch: true) have role "staff" and are
//      hard-blocked (403) from /admin, /admin/*, /api/admin/health with ZERO admin content shown.
//   2. When DESK_ADMIN_USERNAME / DESK_ADMIN_PASSWORD are unset (or collide with staff), NO admin
//      account exists and /admin + /api/admin/health deny everyone (403) — no default/fallback ever.
//   3. Admin login succeeds ONLY with exact env credentials, renders live health cards from
//      PostgreSQL + local probes + getWebhookInfo without leaking tokens/secrets/raw IDs.
//   4. Strictly read-only: non-GET on /api/admin/* returns 405, admin cannot mutate staff routes (403),
//      and desk/admin/admin.js issues ONLY GET requests (zero POST/PUT/PATCH/DELETE).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  migrateCaseIntakeSessions,
  migrateClarifyingIntakePrecase,
  migrateClassifierPrecisionAndPpeIntake,
  migrateCleanSyntheticFaqPrefix,
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  migrateLlmUnderstandingTraces,
  migrateMetaCloudRoutes,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTelegramRoutes,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import { resolveClassifierRuntimeFromEnv } from "../core/ai/classifier-runtime.ts";
import { createLocalQwenDaemon } from "../core/ai/local-qwen-daemon.ts";
import { listRoutingFaqCards } from "../core/cases/faq-store.ts";
import { createStage1InboundSink } from "../integration/stage1-pipeline.ts";
import { collectAdminHealthSnapshot, sanitizePublicUrl } from "./admin-health.ts";
import { createDeskServer } from "./desk-server.ts";
import { ensureDeskTables, loadDeskAdminCredentials, STAFF_DIRECTORY } from "./desk-store.ts";

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

const TEST_ADMIN_USER = "ops-admin-test";
const TEST_ADMIN_PASS = "SynthAdminPass-99!";
const TEST_STAGING_STAFF_PASSWORDS = {
  joost: "SynthStaffJoost-42!",
  elvijs: "SynthStaffElvijs-42!",
  dorine: "SynthStaffDorine-42!",
} as const;
const TEST_STAGING_STAFF_ENV = {
  DESK_STAFF_PASSWORD_JOOST: TEST_STAGING_STAFF_PASSWORDS.joost,
  DESK_STAFF_PASSWORD_ELVIJS: TEST_STAGING_STAFF_PASSWORDS.elvijs,
  DESK_STAFF_PASSWORD_DORINE: TEST_STAGING_STAFF_PASSWORDS.dorine,
} as const;
const TEST_BOT_TOKEN_SENTINEL = "123456:SYNTH_BOT_TOKEN_NEVER_LEAK";
const REPO_ROOT = resolve(new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

before(async () => {
  container = await new PostgreSqlContainer("postgres:18.7-alpine").start();
  db = openPersistenceDatabase({ connectionString: container.getConnectionUri() });
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await migrateTriageTaskDeskV1(db, "up");
  await migrateMetaCloudRoutes(db, "up");
  await migrateFaqCards(db, "up");
  await migrateTelegramRoutes(db, "up");
  await ensureDeskTables(db);
});

after(async () => {
  if (db) await db.destroy();
  if (container) {
    await container.stop();
    console.log("Disposable Admin Health PostgreSQL container removed.");
  }
});

async function loginCookie(baseUrl: string, username: string, password: string): Promise<{ status: number; cookie: string; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, cookie, json };
}

test("Role model & env-only admin loader: existing staff are role='staff', unset/partial/colliding env disables admin completely", () => {
  assert.equal(STAFF_DIRECTORY.joost?.role, "staff");
  assert.equal(STAFF_DIRECTORY.joost?.canManageKillSwitch, true);
  assert.equal(STAFF_DIRECTORY.elvijs?.role, "staff");
  assert.equal(STAFF_DIRECTORY.dorine?.role, "staff");

  // Unset or partial env -> null (no default/fallback ever)
  assert.equal(loadDeskAdminCredentials({}), null);
  assert.equal(loadDeskAdminCredentials({ DESK_ADMIN_USERNAME: TEST_ADMIN_USER }), null);
  assert.equal(loadDeskAdminCredentials({ DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS }), null);
  assert.equal(loadDeskAdminCredentials({ DESK_ADMIN_USERNAME: "   ", DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS }), null);
  assert.equal(loadDeskAdminCredentials({ DESK_ADMIN_USERNAME: TEST_ADMIN_USER, DESK_ADMIN_PASSWORD: "   " }), null);

  // Staff collision rejected (never elevates joost/elvijs/dorine to admin)
  assert.equal(loadDeskAdminCredentials({ DESK_ADMIN_USERNAME: "joost", DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS }), null);
  assert.equal(loadDeskAdminCredentials({ DESK_ADMIN_USERNAME: "ELVIJS", DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS }), null);

  // Valid separate env credentials -> role "admin", zero staff queues, no kill-switch write privilege
  const loaded = loadDeskAdminCredentials({
    DESK_ADMIN_USERNAME: ` ${TEST_ADMIN_USER.toUpperCase()} `,
    DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS,
  });
  assert.ok(loaded);
  assert.equal(loaded.account.username, TEST_ADMIN_USER);
  assert.equal(loaded.account.role, "admin");
  assert.equal(loaded.account.canManageKillSwitch, false);
  assert.deepEqual(loaded.account.allowedQueues, []);
});

test("No admin access when env credentials are unset: admin login denied and /admin + /api/admin/health return 403 to everyone", async () => {
  assert.ok(db);
  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: "synthetic-inbox-admin-off",
    staticDir: join(REPO_ROOT, "desk"),
    appRoot: REPO_ROOT,
    env: { ...TEST_STAGING_STAFF_ENV }, // Admin env vars explicitly unset
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // Nobody can log in as admin
    const badAdmin = await loginCookie(baseUrl, TEST_ADMIN_USER, TEST_ADMIN_PASS);
    assert.equal(badAdmin.status, 401);
    const defaultAttempt = await loginCookie(baseUrl, "admin", "admin");
    assert.equal(defaultAttempt.status, 401);

    // Unauthenticated blocked 403 on /admin and /api/admin/health
    const unauthPage = await fetch(`${baseUrl}/admin`);
    assert.equal(unauthPage.status, 403);
    const unauthHtml = await unauthPage.text();
    assert.equal(unauthHtml.includes("admGrid"), false);
    assert.equal(unauthHtml.includes("/admin/admin.js"), false);

    const unauthApi = await fetch(`${baseUrl}/api/admin/health`);
    assert.equal(unauthApi.status, 403);

    // Staff joost also blocked 403
    const joost = await loginCookie(baseUrl, "joost", TEST_STAGING_STAFF_PASSWORDS.joost);
    assert.equal(joost.status, 200);
    assert.equal((joost.json.staff as { role: string }).role, "staff");

    const joostPage = await fetch(`${baseUrl}/admin`, { headers: { cookie: joost.cookie } });
    assert.equal(joostPage.status, 403);
    const joostApi = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: joost.cookie } });
    assert.equal(joostApi.status, 403);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Staff-blocked proof + env admin login + live health cards + read-only proof (HTTP & real desk/admin/admin.js)", async () => {
  assert.ok(db);
  const fakeAppRoot = mkdtempSync(join(tmpdir(), "wd-admin-health-"));
  const fakeSha = "89f8fbbe5a237393f493c829425ae5dd56e22242";
  writeFileSync(join(fakeAppRoot, ".deployed-sha"), `${fakeSha}\n`, "utf8");

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: "synthetic-inbox-admin-on",
    staticDir: join(REPO_ROOT, "desk"),
    appRoot: fakeAppRoot,
    env: {
      ...TEST_STAGING_STAFF_ENV,
      DESK_ADMIN_USERNAME: TEST_ADMIN_USER,
      DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS,
      TELEGRAM_ENABLED: "true",
      TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN_SENTINEL,
      TELEGRAM_BOT_USERNAME: "Techtalent4u_bot",
      WHATSAPP_TRANSPORT: "waha",
      PORT: "8787",
      WAHA_BRIDGE_PORT: "8789",
      TELEGRAM_WEBHOOK_PORT: "8790",
    },
    adminHealthProbes: {
      probeLocalHealth: async (url) => {
        if (url.includes(":8790/health")) return { ok: true, http_status: 200, adapter: "telegram_live_test_period" };
        if (url.includes(":8789/health")) return { ok: true, http_status: 200, adapter: "waha_demo_only" };
        return { ok: false, http_status: 500, adapter: null };
      },
      probeTelegramWebhook: async () => ({
        status: "ok",
        url_configured: true,
        url_host: "staging.example.invalid",
        url_path: "/webhooks/telegram",
        pending_update_count: 0,
        has_last_error: false,
        last_error_date: null,
        last_error_message: null,
      }),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Unauthenticated cannot see admin API or admin JS/CSS; /admin returns login-only gate with zero health content
    assert.equal((await fetch(`${baseUrl}/api/admin/health`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/admin/admin.js`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/admin/admin.css`)).status, 401);
    const unauthAdmin = await fetch(`${baseUrl}/admin`);
    assert.equal(unauthAdmin.status, 200);
    const unauthAdminHtml = await unauthAdmin.text();
    assert.equal(unauthAdminHtml.includes("admLoginForm"), true);
    assert.equal(unauthAdminHtml.includes("admGrid"), false);
    assert.equal(unauthAdminHtml.includes("/admin/admin.js"), false);

    // 2. Staff-blocked proof: joost (even with canManageKillSwitch: true) gets 403 everywhere on /admin* and /api/admin/*
    const joost = await loginCookie(baseUrl, "joost", TEST_STAGING_STAFF_PASSWORDS.joost);
    assert.equal(joost.status, 200);
    assert.equal((joost.json.staff as { role: string; canManageKillSwitch: boolean }).role, "staff");
    assert.equal((joost.json.staff as { canManageKillSwitch: boolean }).canManageKillSwitch, true);

    for (const blockedPath of [
      "/admin",
      "/admin/",
      "/admin/admin.js",
      "/admin/admin.css",
      "/admin/index.html",
      "/%61dmin/admin.js",
      "/api/admin/health",
    ]) {
      const r = await fetch(`${baseUrl}${blockedPath}`, { headers: { cookie: joost.cookie } });
      assert.equal(r.status, 403, `Expected joost blocked 403 on ${blockedPath}`);
      const txt = await r.text();
      assert.equal(txt.includes("admGrid"), false, `No admin content may leak to staff on ${blockedPath}`);
      assert.equal(txt.includes("deployed_sha"), false, `No health JSON may leak to staff on ${blockedPath}`);
      assert.equal(txt.includes(TEST_BOT_TOKEN_SENTINEL), false);
    }

    // 3. Admin login rejects wrong password (including case mismatch) and succeeds ONLY with exact env credentials
    assert.equal((await loginCookie(baseUrl, TEST_ADMIN_USER, TEST_ADMIN_PASS.toLowerCase())).status, 401);
    assert.equal((await loginCookie(baseUrl, TEST_ADMIN_USER, TEST_ADMIN_USER)).status, 401);
    const admin = await loginCookie(baseUrl, TEST_ADMIN_USER, TEST_ADMIN_PASS);
    assert.equal(admin.status, 200);
    assert.equal((admin.json.staff as { role: string }).role, "admin");
    assert.equal(JSON.stringify(admin.json).includes(TEST_ADMIN_PASS), false, "Admin password must never appear in login response");

    // 4. Admin can fetch /admin HTML, /admin/admin.js, /admin/admin.css, and GET /api/admin/health
    const adminPageRes = await fetch(`${baseUrl}/admin`, { headers: { cookie: admin.cookie } });
    assert.equal(adminPageRes.status, 200);
    const adminPageHtml = await adminPageRes.text();
    assert.equal(adminPageHtml.includes('id="admGrid"'), true);
    assert.equal(adminPageHtml.includes("/admin/admin.js"), true);
    assert.equal(adminPageHtml.includes('id="admDeskLink"'), true);
    assert.equal(adminPageHtml.includes('action="/admin/logout"'), true);
    assert.equal(adminPageHtml.includes('id="admLogoutBtn"'), true);

    const adminJsRes = await fetch(`${baseUrl}/admin/admin.js`, { headers: { cookie: admin.cookie } });
    assert.equal(adminJsRes.status, 200);
    const adminJs = await adminJsRes.text();
    assert.equal((await fetch(`${baseUrl}/admin/admin.css`, { headers: { cookie: admin.cookie } })).status, 200);

    const healthRes = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } });
    assert.equal(healthRes.status, 200);
    const healthRaw = await healthRes.text();
    assert.equal(healthRaw.includes(TEST_BOT_TOKEN_SENTINEL), false, "Bot token must NEVER appear in health response");
    assert.equal(healthRaw.includes(TEST_ADMIN_PASS), false, "Admin password must NEVER appear in health response");

    const health = JSON.parse(healthRaw) as {
      read_only: boolean;
      deploy: { deployed_sha: string; deployed_sha_short: string; environment: string };
      services: {
        desk: { status: string };
        postgres: { status: string; latency_ms: number };
        telegram_webhook: { status: string; http_status: number };
        waha_bridge: { status: string; http_status: number };
      };
      telegram_webhook_info: { status: string; url_configured: boolean; pending_update_count: number; has_last_error: boolean };
      migrations: { applied_count: number; pending_count: number };
      bot: { status: string };
      faq_sync: { table_present: boolean; by_environment: { local: number; staging: number } };
      recent_errors: { status: string; failed_outbox_count: number | null; unknown_outbox_count: number | null };
    };
    assert.equal(health.read_only, true);
    assert.equal(health.deploy.deployed_sha, fakeSha);
    assert.equal(health.deploy.deployed_sha_short, "89f8fbb");
    assert.equal(health.deploy.environment, "staging");
    assert.equal(health.services.desk.status, "ok");
    assert.equal(health.services.postgres.status, "ok");
    assert.equal(typeof health.services.postgres.latency_ms, "number");
    assert.equal(health.services.telegram_webhook.status, "ok");
    assert.equal(health.services.waha_bridge.status, "ok");
    assert.equal(health.telegram_webhook_info.status, "ok");
    assert.equal(health.telegram_webhook_info.url_configured, true);
    assert.equal(health.telegram_webhook_info.pending_update_count, 0);
    assert.equal(health.telegram_webhook_info.has_last_error, false);
    assert.equal(health.migrations.applied_count, 6);
    assert.equal(health.migrations.pending_count, 7);
    assert.equal(health.bot.status, "paused");
    assert.equal(health.faq_sync.table_present, true);
    assert.equal(health.faq_sync.by_environment.local, 4);
    assert.equal(health.faq_sync.by_environment.staging, 0);
    assert.equal(health.recent_errors.status, "ok");
    assert.equal(health.recent_errors.failed_outbox_count, 0);
    assert.equal(health.recent_errors.unknown_outbox_count, 0);

    // 5. Server-side read-only enforcement: non-GET on /api/admin/health -> 405; admin blocked 403 on staff routes
    for (const method of ["POST", "PUT", "DELETE"]) {
      const mRes = await fetch(`${baseUrl}/api/admin/health`, { method, headers: { cookie: admin.cookie } });
      assert.equal(mRes.status, 405, `Expected 405 for ${method} /api/admin/health`);
    }
    assert.equal((await fetch(`${baseUrl}/api/cases`, { headers: { cookie: admin.cookie } })).status, 403);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/controls/automation`, {
          method: "POST",
          headers: { cookie: admin.cookie, "content-type": "application/json" },
          body: JSON.stringify({ automation_enabled: false, expected_version: 1 }),
        })
      ).status,
      403,
    );

    // 6. Real desk/admin/admin.js UI render & read-only proof (issues ONLY GET, renders all 9 cards in EN & NL)
    assert.equal(/\b(?:POST|PUT|PATCH|DELETE)\b/.test(adminJs), false, "admin.js must contain zero mutating HTTP methods");

    const methodsCalled: Array<{ url: string; method: string }> = [];
    const pendingFetches: Array<Promise<unknown>> = [];
    type MockEl = {
      textContent: string;
      innerHTML: string;
      hidden: boolean;
      dataset: Record<string, string>;
      onclick?: () => void;
      setAttribute: (k: string, v: string) => void;
    };
    const elements = new Map<string, MockEl>();
    const mkEl = (dataset: Record<string, string> = {}): MockEl => ({
      textContent: "",
      innerHTML: "",
      hidden: false,
      dataset,
      setAttribute() {},
    });
    const getEl = (sel: string) => {
      if (!elements.has(sel)) elements.set(sel, mkEl());
      return elements.get(sel)!;
    };
    const langEn = mkEl({ lang: "en" });
    const langNl = mkEl({ lang: "nl" });

    vm.runInNewContext(
      adminJs,
      {
        document: {
          documentElement: { lang: "en" },
          querySelector: (sel: string) => getEl(sel),
          querySelectorAll: (sel: string) => (sel === "[data-lang]" ? [langEn, langNl] : []),
        },
        fetch: (url: string, init?: { method?: string }) => {
          const method = (init?.method ?? "GET").toUpperCase();
          methodsCalled.push({ url, method });
          assert.equal(method, "GET", `Admin page must issue ONLY GET requests, got ${method}`);
          const p = (async () => {
            const r = await fetch(`${baseUrl}${url}`, { method, headers: { cookie: admin.cookie } });
            const body = await r.json();
            return { ok: r.ok, status: r.status, async json() { return body; } };
          })();
          pendingFetches.push(p);
          return p;
        },
        Date,
        Promise,
        Number,
        String,
        Boolean,
        Math,
        Error,
      },
      { filename: "desk/admin/admin.js" },
    );

    await Promise.all(pendingFetches);
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));

    const gridEn = getEl("#admGrid").innerHTML;
    for (const cardId of ["deploy", "services", "webhook", "transports", "migrations", "bot", "faq", "errors", "references"]) {
      assert.equal(gridEn.includes(`data-card="${cardId}"`), true, `Expected health card '${cardId}' in EN`);
    }
    assert.equal(gridEn.includes("89f8fbb"), true, "Expected deployed short SHA on deploy card");
    assert.equal(gridEn.includes("staging.example.invalid/webhooks/telegram"), true);
    assert.equal(gridEn.includes("6 / 14"), true);
    assert.equal(gridEn.includes("local: 4 · staging: 0"), true);
    assert.equal(gridEn.includes(TEST_BOT_TOKEN_SENTINEL), false);
    assert.equal(gridEn.includes(TEST_ADMIN_PASS), false);
    assert.equal(gridEn.includes("<form"), false, "Read-only admin page must contain no forms");

    // Switch to NL and trigger Refresh — still strictly GET only
    langNl.onclick?.();
    const gridNl = getEl("#admGrid").innerHTML;
    assert.equal(gridNl.includes("Uitrol &amp; Runtime"), true);
    assert.equal(gridNl.includes("Databasemigraties"), true);
    assert.equal(getEl("#admHeading").textContent, "Systeemstatus");

    getEl("#admRefreshBtn").onclick?.();
    await Promise.all(pendingFetches);
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));

    assert.equal(methodsCalled.length, 2);
    assert.equal(methodsCalled.every((c) => c.method === "GET" && c.url === "/api/admin/health"), true);

    // Confirm zero DB writes occurred to persistence_controls
    const ctrlRows = await sql<{ cnt: string }>`SELECT COUNT(*)::text AS cnt FROM persistence_controls`.execute(db);
    assert.equal(Number(ctrlRows.rows[0]?.cnt ?? 0), 0, "Read-only health check must not insert rows into persistence_controls");

    // 7. POST /admin/logout clears admin session and redirects 303 -> /admin; GET is 405; staff is 403
    assert.equal((await fetch(`${baseUrl}/admin/logout`, { headers: { cookie: admin.cookie }, redirect: "manual" })).status, 405);
    assert.equal(
      (await fetch(`${baseUrl}/admin/logout`, { method: "POST", headers: { cookie: joost.cookie }, redirect: "manual" })).status,
      403,
    );
    const logoutRes = await fetch(`${baseUrl}/admin/logout`, {
      method: "POST",
      headers: { cookie: admin.cookie },
      redirect: "manual",
    });
    assert.equal(logoutRes.status, 303);
    assert.equal(logoutRes.headers.get("location"), "/admin");
    assert.match(logoutRes.headers.get("set-cookie") ?? "", /Max-Age=0/);
    assert.equal((await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } })).status, 401);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(fakeAppRoot, { recursive: true, force: true });
  }
});

test("Codex Blocker 1 & 2 probes: bot token redacted everywhere (with/without bot prefix, URL path & error) and ADMIN_LOGS_URL strips query/hash/userinfo", async () => {
  assert.ok(db);

  // Unit assertions for Blocker 2 (sanitizePublicUrl)
  assert.equal(
    sanitizePublicUrl("https://logs.example.com/worker-desk/app?access_token=SECRET_LOG_TOKEN_42#top"),
    "https://logs.example.com/worker-desk/app",
  );
  assert.equal(sanitizePublicUrl("https://user:pass@logs.example.com/worker-desk"), null);
  assert.equal(sanitizePublicUrl("https://user@logs.example.com/worker-desk"), null);
  assert.equal(sanitizePublicUrl("javascript:alert(1)"), null);

  const syntheticToken = "555123456:AA_SYNTH_TOKEN_XYZ_98765";
  const syntheticTokenLowerPct = syntheticToken.replace(":", "%3a");
  const syntheticTokenUpperPct = syntheticToken.replace(":", "%3A");
  const otherUnprefixedToken = "999888777:BB_OTHER_UNPREFIXED_TOK";
  const otherLowerPct = otherUnprefixedToken.replace(":", "%3a");
  let mode: "prefixed" | "unprefixed" | "pct_lower_prefixed" | "pct_lower_unprefixed" = "prefixed";

  // Real local mock Telegram Bot API HTTP server exercising real defaultProbeTelegramWebhook
  const mockTgApi: Server = createServer((_req, res) => {
    const body =
      mode === "prefixed"
        ? {
            ok: true,
            result: {
              url: `https://desk.example.invalid/webhooks/bot${syntheticToken}/tg?token=${syntheticToken}`,
              pending_update_count: 2,
              last_error_date: 1765760000,
              last_error_message: `Webhook failed at /bot${syntheticToken} (raw ${syntheticToken})`,
            },
          }
        : mode === "unprefixed"
          ? {
              ok: true,
              result: {
                url: `https://desk.example.invalid/webhooks/${syntheticToken}/tg`,
                pending_update_count: 1,
                last_error_date: 1765760100,
                last_error_message: `Unprefixed token ${syntheticToken} and ${otherUnprefixedToken}`,
              },
            }
          : mode === "pct_lower_prefixed"
            ? {
                ok: true,
                result: {
                  url: `https://desk.example.invalid/webhooks/bot${syntheticTokenLowerPct}/tg`,
                  pending_update_count: 1,
                  last_error_date: 1765760200,
                  last_error_message: `Lowercase pct error /bot${syntheticTokenLowerPct} and /bot${syntheticTokenUpperPct}`,
                },
              }
            : {
                ok: true,
                result: {
                  url: `https://desk.example.invalid/webhooks/${syntheticTokenLowerPct}/tg`,
                  pending_update_count: 1,
                  last_error_date: 1765760300,
                  last_error_message: `Unprefixed lowercase pct ${syntheticTokenLowerPct} and ${otherLowerPct}`,
                },
              };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => mockTgApi.listen(0, "127.0.0.1", r));
  const tgApiBase = `http://127.0.0.1:${(mockTgApi.address() as AddressInfo).port}`;

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: "synthetic-inbox-b12",
    staticDir: join(REPO_ROOT, "desk"),
    appRoot: REPO_ROOT,
    env: {
      DESK_ADMIN_USERNAME: TEST_ADMIN_USER,
      DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS,
      TELEGRAM_ENABLED: "true",
      TELEGRAM_BOT_TOKEN: syntheticToken,
      TELEGRAM_API_BASE_URL: tgApiBase,
      WHATSAPP_TRANSPORT: "waha",
      ADMIN_LOGS_URL: "https://logs.example.com/ops/worker-desk?access_token=SECRET_LOG_TOKEN_42#live",
    },
    adminHealthProbes: {
      probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "ok" }),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const admin = await loginCookie(baseUrl, TEST_ADMIN_USER, TEST_ADMIN_PASS);
    assert.equal(admin.status, 200);

    // Case A: webhook URL with "bot<token>" prefix + query + error with token
    mode = "prefixed";
    const resA = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } });
    assert.equal(resA.status, 200);
    const rawA = await resA.text();
    assert.equal(rawA.includes(syntheticToken), false, "Prefixed bot token must NEVER appear anywhere in JSON response");
    assert.equal(rawA.includes("access_token"), false, "ADMIN_LOGS_URL query param name must NEVER appear in JSON response");
    assert.equal(rawA.includes("SECRET_LOG_TOKEN_42"), false, "ADMIN_LOGS_URL query param value must NEVER appear in JSON response");
    const jsonA = JSON.parse(rawA) as {
      telegram_webhook_info: { url_path: string | null; last_error_message: string | null };
      references: { logs_url: string | null };
    };
    assert.equal(jsonA.telegram_webhook_info.url_path, "[redacted]");
    assert.equal(jsonA.references.logs_url, "https://logs.example.com/ops/worker-desk");

    // Case B: webhook URL WITHOUT "bot" prefix + error with both actual token and another unprefixed token-shaped string
    mode = "unprefixed";
    const resB = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } });
    assert.equal(resB.status, 200);
    const rawB = await resB.text();
    assert.equal(rawB.includes(syntheticToken), false, "Unprefixed bot token must NEVER appear anywhere in JSON response");
    assert.equal(rawB.includes(otherUnprefixedToken), false, "Other unprefixed token-shaped strings must NEVER appear in JSON response");
    const jsonB = JSON.parse(rawB) as {
      telegram_webhook_info: { url_path: string | null; last_error_message: string | null };
    };
    assert.equal(jsonB.telegram_webhook_info.url_path, "[redacted]");
    assert.ok(jsonB.telegram_webhook_info.last_error_message?.includes("[redacted]"));

    // Case C (Round 2 blocker): lowercase %3a WITH bot prefix in webhook URL + error text
    mode = "pct_lower_prefixed";
    const resC = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } });
    assert.equal(resC.status, 200);
    const rawC = await resC.text();
    assert.equal(rawC.includes(syntheticToken), false, "Literal token must not appear");
    assert.equal(rawC.includes(syntheticTokenLowerPct), false, "Lowercase %3a token with bot prefix must NEVER appear in JSON response");
    assert.equal(rawC.includes(syntheticTokenUpperPct), false, "Uppercase %3A token must NEVER appear in JSON response");
    assert.equal(rawC.includes("AA_SYNTH_TOKEN_XYZ_98765"), false, "Token secret tail must NEVER appear in JSON response");
    const jsonC = JSON.parse(rawC) as {
      telegram_webhook_info: { url_path: string | null; last_error_message: string | null };
    };
    assert.equal(jsonC.telegram_webhook_info.url_path, "[redacted]");
    assert.ok(jsonC.telegram_webhook_info.last_error_message?.includes("[redacted]"));

    // Case D (Round 2 blocker): lowercase %3a WITHOUT bot prefix in webhook URL + error text
    mode = "pct_lower_unprefixed";
    const resD = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } });
    assert.equal(resD.status, 200);
    const rawD = await resD.text();
    assert.equal(rawD.includes(syntheticTokenLowerPct), false, "Unprefixed lowercase %3a token must NEVER appear in JSON response");
    assert.equal(rawD.includes(otherLowerPct), false, "Other unprefixed lowercase %3a token-shaped string must NEVER appear in JSON response");
    assert.equal(rawD.includes("AA_SYNTH_TOKEN_XYZ_98765"), false, "Token secret tail must NEVER appear in JSON response");
    assert.equal(rawD.includes("BB_OTHER_UNPREFIXED_TOK"), false, "Other token secret tail must NEVER appear in JSON response");
    const jsonD = JSON.parse(rawD) as {
      telegram_webhook_info: { url_path: string | null; last_error_message: string | null };
    };
    assert.equal(jsonD.telegram_webhook_info.url_path, "[redacted]");
    assert.ok(jsonD.telegram_webhook_info.last_error_message?.includes("[redacted]"));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => mockTgApi.close(() => r()));
  }
});

test("Codex Blocker 3 probe: seeded 1 failed + 1 unknown reply read as 1/1 from frozen persistence_effects schema, and query failure surfaces as unavailable (never 0/0)", async () => {
  assert.ok(db);

  // Seed 1 failed, 1 unknown, and 1 accepted reply in real frozen schema (persistence_inboxes -> conversations -> events -> decisions -> effects)
  const inboxId = "inbox-b3-probe";
  const convId = "conv_b3_probe_01";
  const workerRef = "worker:synth_b3_01";
  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: inboxId,
      phone_number_id: "900000000000333",
      provider_account_id: "900000000000334",
    })
    .onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing())
    .execute();
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: convId,
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: workerRef,
    })
    .onConflict((oc) => oc.column("conversation_id").doNothing())
    .execute();

  async function seedReplyEffect(state: "failed" | "unknown" | "accepted", atIso: string): Promise<void> {
    const eventId = randomUUID();
    const actionId = randomUUID();
    const replyId = randomUUID();
    await db!
      .insertInto("persistence_events")
      .values({
        event_id: eventId,
        dedupe_key: `b3-probe:${state}:${eventId}`,
        environment: "staging",
        inbox_id: inboxId,
        worker_ref: workerRef,
        conversation_id: convId,
        envelope: JSON.stringify({ kind: "staff_reply_trigger", received_at: atIso }),
      })
      .execute();
    await db!
      .insertInto("persistence_decisions")
      .values({
        action_id: actionId,
        event_id: eventId,
        envelope: JSON.stringify({ action_id: actionId, kind: "reply", text: "Synthetic probe" }),
      })
      .execute();
    await db!
      .insertInto("persistence_effects")
      .values({
        event_id: eventId,
        action_id: actionId,
        kind: "reply",
        effect_id: replyId,
        idempotency_key: `b3-reply:${replyId}`,
        envelope: JSON.stringify({
          reply_id: replyId,
          idempotency_key: `b3-reply:${replyId}`,
          conversation_id: convId,
          source_event_id: eventId,
          case_id: null,
          kind: "human",
          faq: null,
          actor: "staff-joost",
          state,
          provider_message_id: null,
          retry_of: null,
          error_code: state === "failed" ? 502 : null,
          history: [{ state, source: "provider_response", at: atIso }],
          created_at: atIso,
          action_id: actionId,
        }),
      })
      .execute();
  }

  await seedReplyEffect("failed", "2026-12-15T01:10:00.000Z");
  await seedReplyEffect("unknown", "2026-12-15T01:25:00.000Z");
  await seedReplyEffect("accepted", "2026-12-15T01:30:00.000Z");

  // 1. Live snapshot must read exact 1 failed + 1 unknown (NOT 0/0!)
  const snap = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    appRoot: REPO_ROOT,
    env: { TELEGRAM_ENABLED: "false", WHATSAPP_TRANSPORT: "waha" },
    probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "waha_demo_only" }),
  });
  assert.equal(snap.recent_errors.status, "ok");
  assert.equal(snap.recent_errors.failed_outbox_count, 1, "Must count 1 failed reply in persistence_effects");
  assert.equal(snap.recent_errors.unknown_outbox_count, 1, "Must count 1 unknown reply in persistence_effects");
  assert.equal(snap.recent_errors.last_failed_at, "2026-12-15T01:25:00.000Z");

  // 2. Failing outbox query MUST surface status === "unavailable" with null counts (NEVER silent 0/0!)
  const realExec = db.getExecutor();
  const wrappedExec = new Proxy(realExec, {
    get(target, prop) {
      if (prop === "executeQuery") {
        return (compiledQuery: { sql: string }) => {
          if (compiledQuery.sql.includes("FROM persistence_effects")) {
            return Promise.reject(new Error("simulated outbox query failure"));
          }
          return target.executeQuery(compiledQuery as never);
        };
      }
      const val = Reflect.get(target, prop, target);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  const failingOutboxDb = {
    getExecutor: () => wrappedExec,
  } as unknown as NonNullable<typeof db>;

  const failedSnap = await collectAdminHealthSnapshot({
    db: failingOutboxDb,
    environment: "staging",
    appRoot: REPO_ROOT,
    env: { TELEGRAM_ENABLED: "false", WHATSAPP_TRANSPORT: "waha" },
    probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "waha_demo_only" }),
  });
  assert.equal(failedSnap.services.postgres.status, "ok");
  assert.equal(failedSnap.recent_errors.status, "unavailable", "Outbox query failure must surface loudly as unavailable");
  assert.equal(failedSnap.recent_errors.failed_outbox_count, null, "Must never return silent 0 on query failure");
  assert.equal(failedSnap.recent_errors.unknown_outbox_count, null, "Must never return silent 0 on query failure");
});

test("Slice 3: migrations 0001-0010 probe, per-channel dead-letter split (Telegram vs WhatsApp/WAHA), and Staff Desk runtime_status on GET /api/cases", async () => {
  assert.ok(db);

  // 1. Apply migrations 0007-0014 so all 14 migrations are present in PostgreSQL
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateFaqCardsV2(db, "up");
  await migrateCaseIntakeSessions(db, "up");
  await migrateLlmUnderstandingTraces(db, "up");
  await migrateCleanSyntheticFaqPrefix(db, "up");
  await migrateClarifyingIntakePrecase(db, "up");
  await migrateClassifierPrecisionAndPpeIntake(db, "up");

  // 2. Seed 1 failed Telegram reply (conv_tg_*) and 1 failed WhatsApp/WAHA reply (conv_waha_*)
  const inboxId = "inbox-b3-probe";
  const tgConvId = "conv_tg_slice3_01";
  const waConvId = "conv_waha_slice3_01";
  for (const [convId, workerRef] of [
    [tgConvId, "worker:synth_tg_s3"],
    [waConvId, "worker:synth_wa_s3"],
  ] as const) {
    await db
      .insertInto("persistence_conversations")
      .values({
        conversation_id: convId,
        environment: "staging",
        inbox_id: inboxId,
        worker_ref: workerRef,
      })
      .onConflict((oc) => oc.column("conversation_id").doNothing())
      .execute();

    const eventId = randomUUID();
    const actionId = randomUUID();
    const replyId = randomUUID();
    const atIso = convId === tgConvId ? "2026-12-20T09:10:00.000Z" : "2026-12-20T09:15:00.000Z";
    await db
      .insertInto("persistence_events")
      .values({
        event_id: eventId,
        dedupe_key: `slice3:${convId}:${eventId}`,
        environment: "staging",
        inbox_id: inboxId,
        worker_ref: workerRef,
        conversation_id: convId,
        envelope: JSON.stringify({ kind: "staff_reply_trigger", received_at: atIso }),
      })
      .execute();
    await db
      .insertInto("persistence_decisions")
      .values({
        action_id: actionId,
        event_id: eventId,
        envelope: JSON.stringify({ action_id: actionId, kind: "reply", text: "Synthetic Slice 3 probe" }),
      })
      .execute();
    await db
      .insertInto("persistence_effects")
      .values({
        event_id: eventId,
        action_id: actionId,
        kind: "reply",
        effect_id: replyId,
        idempotency_key: `slice3-reply:${replyId}`,
        envelope: JSON.stringify({
          reply_id: replyId,
          idempotency_key: `slice3-reply:${replyId}`,
          conversation_id: convId,
          source_event_id: eventId,
          case_id: null,
          kind: "human",
          faq: null,
          actor: "staff-joost",
          state: "failed",
          provider_message_id: null,
          retry_of: null,
          error_code: 502,
          history: [{ state: "failed", source: "provider_response", at: atIso }],
          created_at: atIso,
          action_id: actionId,
        }),
      })
      .execute();
  }

  // 3. Admin health snapshot reports 10/10 applied (0001-0010) and exact Telegram vs WhatsApp/WAHA dead-letter split
  // Note: prior Blocker 3 test seeded 1 failed non-tg reply (conv_b3_probe_01), so WhatsApp total = 2, Telegram = 1.
  const snap = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    appRoot: REPO_ROOT,
    env: { TELEGRAM_ENABLED: "true", TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN_SENTINEL, WHATSAPP_TRANSPORT: "waha" },
    probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "ok" }),
    probeTelegramWebhook: async () => ({
      status: "ok",
      url_configured: true,
      url_host: "staging.example.invalid",
      url_path: "/webhooks/telegram",
      pending_update_count: 0,
      has_last_error: false,
      last_error_date: null,
      last_error_message: null,
    }),
  });
  assert.equal(snap.migrations.total, 14);
  assert.equal(snap.migrations.applied_count, 14);
  assert.equal(snap.migrations.pending_count, 0);
  assert.equal(snap.migrations.applied.includes("0007_faq_cards_staging_seed"), true);
  assert.equal(snap.migrations.applied.includes("0008_faq_cards_staging_approved_seed"), true);
  assert.equal(snap.migrations.applied.includes("0009_faq_cards_v2"), true);
  assert.equal(snap.migrations.applied.includes("0010_case_intake_sessions"), true);
  assert.equal(snap.migrations.applied.includes("0011_llm_understanding_traces"), true);
  assert.equal(snap.migrations.applied.includes("0012_clean_synthetic_faq_prefix"), true);
  assert.equal(snap.migrations.applied.includes("0013_clarifying_intake_precase"), true);
  assert.equal(snap.migrations.applied.includes("0014_classifier_precision_and_ppe_intake"), true);
  assert.deepEqual(snap.dispatch.dead_letter_by_channel, { telegram: 1, whatsapp: 2 });
  assert.deepEqual(snap.recent_errors.failed_by_channel, { telegram: 1, whatsapp: 2 });
  assert.equal(snap.recent_errors.failed_outbox_count, 3);
  assert.equal(snap.recent_errors.unknown_outbox_count, 1);

  // 4. Staff GET /api/cases returns lightweight zero-PII runtime_status without leaking bot token
  let tgProbeCount = 0;
  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId,
    staticDir: join(REPO_ROOT, "desk"),
    appRoot: REPO_ROOT,
    env: {
      ...TEST_STAGING_STAFF_ENV,
      DESK_ADMIN_USERNAME: TEST_ADMIN_USER,
      DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS,
      CLASSIFIER_MODE: "shadow",
      INTAKE_CONVERSATION_ENABLED: "false",
      TELEGRAM_ENABLED: "true",
      TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN_SENTINEL,
      WHATSAPP_TRANSPORT: "waha",
    },
    adminHealthProbes: {
      probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "ok" }),
      probeTelegramWebhook: async () => {
        tgProbeCount += 1;
        return {
          status: "ok",
          url_configured: true,
          url_host: "staging.example.invalid",
          url_path: "/webhooks/telegram",
          pending_update_count: 0,
          has_last_error: false,
          last_error_date: null,
          last_error_message: null,
        };
      },
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const joost = await loginCookie(baseUrl, "joost", TEST_STAGING_STAFF_PASSWORDS.joost);
    assert.equal(joost.status, 200);
    const casesRes1 = await fetch(`${baseUrl}/api/cases`, { headers: { cookie: joost.cookie } });
    assert.equal(casesRes1.status, 200);
    const raw1 = await casesRes1.text();
    assert.equal(raw1.includes(TEST_BOT_TOKEN_SENTINEL), false, "Bot token must never leak in /api/cases");
    assert.equal(raw1.includes(TEST_ADMIN_PASS), false, "Admin password must never leak in /api/cases");
    const body1 = JSON.parse(raw1) as {
      runtime_status: {
        classifier_mode: string;
        intake_enabled: boolean;
        webhook: { status: string; pending_update_count: number | null; has_error: boolean };
        dispatch: { status: string; dead_letter_telegram: number | null; dead_letter_whatsapp: number | null };
      };
    };
    assert.equal(body1.runtime_status.classifier_mode, "shadow");
    assert.equal(body1.runtime_status.intake_enabled, false);
    assert.equal(body1.runtime_status.webhook.status, "ok");
    assert.equal(body1.runtime_status.webhook.pending_update_count, 0);
    assert.equal(body1.runtime_status.webhook.has_error, false);
    assert.equal(body1.runtime_status.dispatch.status, "warn");
    assert.equal(body1.runtime_status.dispatch.dead_letter_telegram, 1);
    assert.equal(body1.runtime_status.dispatch.dead_letter_whatsapp, 2);

    // Second immediate /api/cases poll reuses the 30s cached Telegram webhook probe
    const casesRes2 = await fetch(`${baseUrl}/api/cases`, { headers: { cookie: joost.cookie } });
    assert.equal(casesRes2.status, 200);
    assert.equal(tgProbeCount, 1, "Telegram webhook probe should be cached across rapid Staff Desk polls");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Slice 4: all conversations (incl bot-only/failed FAQ), Admin read-only Chat Mirror + Bot/LLM trace + aggregate counts, I7/I8 RBAC, and staff Escalate + I4 suppression", async () => {
  assert.ok(db);

  const inboxId = "inbox-b3-probe";
  const botConvId = "conv_tg_s4_botonly";
  const welfareConvId = "conv_tg_s4_welfare";
  const payrollConvId = "conv_tg_s4_payroll";

  // Seed 3 conversations: bot-only (failed FAQ + pending FAQ for I4 check), restricted_welfare, payroll
  for (const [convId, workerRef, atIso] of [
    [botConvId, "worker:synth_s4_botonly", "2026-12-26T15:26:49.000Z"],
    [welfareConvId, "worker:synth_s4_welfare", "2026-12-26T15:30:00.000Z"],
    [payrollConvId, "worker:synth_s4_payroll", "2026-12-26T15:35:00.000Z"],
  ] as const) {
    await db
      .insertInto("persistence_conversations")
      .values({
        conversation_id: convId,
        environment: "staging",
        inbox_id: inboxId,
        worker_ref: workerRef,
        automation_state: "auto",
        last_inbound_at: atIso,
      })
      .onConflict((oc) => oc.column("conversation_id").doNothing())
      .execute();
  }

  // Bot-only conversation: inbound + transcript + rules answer_faq decision + failed FAQ reply + pending FAQ reply
  const botEvId = randomUUID();
  const botActId = randomUUID();
  const botFailReplyId = randomUUID();
  const botPendEvId = randomUUID();
  const botPendActId = randomUUID();
  const botPendReplyId = randomUUID();
  const botTextRef = `text_ref:s4:${botEvId}`;

  await sql`
    INSERT INTO desk_transcripts (text_ref, conversation_id, environment, body, created_at)
    VALUES (${botTextRef}, ${botConvId}, 'staging', 'Where can I download my synthetic payslip?', '2026-12-26T15:26:49.000Z')
    ON CONFLICT (text_ref) DO NOTHING
  `.execute(db);
  await db
    .insertInto("persistence_events")
    .values({
      event_id: botEvId,
      dedupe_key: `s4:${botEvId}`,
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: "worker:synth_s4_botonly",
      conversation_id: botConvId,
      envelope: JSON.stringify({
        text_ref: botTextRef,
        message_type: "text",
        attachment_present: false,
        provider_timestamp: "2026-12-26T15:26:49.000Z",
        received_at: "2026-12-26T15:26:49.000Z",
      }),
    })
    .execute();
  await db
    .insertInto("persistence_decisions")
    .values({
      action_id: botActId,
      event_id: botEvId,
      envelope: JSON.stringify({
        action_id: botActId,
        kind: "answer_faq",
        source: "rules",
        sup_id: "SUP-01",
        faq: { card_id: "FAQ-PAYSLIP-LOCATION", locale: "en", version: 1 },
        validation: { result: "accepted" },
        text: "You can download synthetic payslips in the worker portal.",
      }),
    })
    .execute();
  await db
    .insertInto("persistence_effects")
    .values({
      event_id: botEvId,
      action_id: botActId,
      kind: "reply",
      effect_id: botFailReplyId,
      idempotency_key: `s4-fail:${botFailReplyId}`,
      envelope: JSON.stringify({
        reply_id: botFailReplyId,
        conversation_id: botConvId,
        source_event_id: botEvId,
        case_id: null,
        kind: "faq",
        faq: { card_id: "FAQ-PAYSLIP-LOCATION", locale: "en", version: 1 },
        actor: "system",
        state: "failed",
        error_code: 400,
        created_at: "2026-12-26T15:26:49.700Z",
        history: [{ state: "failed", source: "provider_response", at: "2026-12-26T15:26:49.700Z" }],
      }),
    })
    .execute();

  // Pending FAQ reply on the same bot-only conversation (must be suppressed on staff escalate per I4!)
  await db
    .insertInto("persistence_events")
    .values({
      event_id: botPendEvId,
      dedupe_key: `s4:${botPendEvId}`,
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: "worker:synth_s4_botonly",
      conversation_id: botConvId,
      envelope: JSON.stringify({
        message_type: "text",
        attachment_present: false,
        provider_timestamp: "2026-12-26T15:27:00.000Z",
        received_at: "2026-12-26T15:27:00.000Z",
      }),
    })
    .execute();
  await db
    .insertInto("persistence_decisions")
    .values({
      action_id: botPendActId,
      event_id: botPendEvId,
      envelope: JSON.stringify({
        action_id: botPendActId,
        kind: "answer_faq",
        source: "model",
        sup_id: "SUP-01",
        faq: { card_id: "FAQ-PAY-DAY", locale: "en", version: 1 },
        validation: { result: "accepted" },
        text: "Synthetic pending FAQ reply.",
      }),
    })
    .execute();
  await db
    .insertInto("persistence_effects")
    .values({
      event_id: botPendEvId,
      action_id: botPendActId,
      kind: "reply",
      effect_id: botPendReplyId,
      idempotency_key: `s4-pend:${botPendReplyId}`,
      envelope: JSON.stringify({
        reply_id: botPendReplyId,
        conversation_id: botConvId,
        source_event_id: botPendEvId,
        case_id: null,
        kind: "faq",
        faq: { card_id: "FAQ-PAY-DAY", locale: "en", version: 1 },
        actor: "system",
        state: "pending",
        created_at: "2026-12-26T15:27:01.000Z",
        history: [{ state: "pending", source: "rules", at: "2026-12-26T15:27:01.000Z" }],
      }),
    })
    .execute();
  await db
    .insertInto("llm_understanding_traces")
    .values({
      trace_id: randomUUID(),
      event_id: botPendEvId,
      conversation_id: botConvId,
      case_id: null,
      environment: "staging",
      mode: "shadow",
      stage: "initial",
      provider: "ollama",
      model: "qwen3:8b",
      msg_type: "faq_question",
      topic: "pay",
      card_id: "FAQ-PAY-DAY",
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "matched_approved_card",
      applied: false,
      final_outcome: "shadow:accepted_faq",
      error_code: null,
      latency_ms: 488,
      created_at: "2026-12-26T15:27:00.800Z",
    })
    .execute();

  // Seed restricted_welfare and payroll conversations with restricted cases + transcripts
  for (const [convId, workerRef, queue, supId, secretText] of [
    [welfareConvId, "worker:synth_s4_welfare", "restricted_welfare", "SUP-08", "SYNTH_RESTRICTED_WELFARE_SECRET_TEXT"],
    [payrollConvId, "worker:synth_s4_payroll", "payroll", "SUP-02", "SYNTH_RESTRICTED_PAYROLL_SECRET_TEXT"],
  ] as const) {
    const cid = randomUUID();
    const eid = randomUUID();
    const aid = randomUUID();
    const tref = `text_ref:s4:${eid}`;
    await sql`
      INSERT INTO desk_transcripts (text_ref, conversation_id, environment, body, created_at)
      VALUES (${tref}, ${convId}, 'staging', ${secretText}, '2026-12-26T15:35:00.000Z')
      ON CONFLICT (text_ref) DO NOTHING
    `.execute(db);
    await db
      .insertInto("persistence_events")
      .values({
        event_id: eid,
        dedupe_key: `s4:${eid}`,
        environment: "staging",
        inbox_id: inboxId,
        worker_ref: workerRef,
        conversation_id: convId,
        envelope: JSON.stringify({ text_ref: tref, message_type: "text", attachment_present: false, received_at: "2026-12-26T15:35:00.000Z" }),
      })
      .execute();
    await db
      .insertInto("persistence_decisions")
      .values({
        action_id: aid,
        event_id: eid,
        envelope: JSON.stringify({ action_id: aid, kind: "create_case", source: "rules", queue, sup_id: supId, validation: { result: "accepted" } }),
      })
      .execute();
    await db
      .insertInto("persistence_cases")
      .values({
        case_id: cid,
        conversation_id: convId,
        environment: "staging",
        inbox_id: inboxId,
        worker_ref: workerRef,
        sup_id: supId,
        queue,
        visibility: "restricted",
        severity: "routine",
        state: "open",
        assignee: null,
        version: 1,
        next_update_due: null,
        reopen_count: 0,
        envelope: JSON.stringify({ case_id: cid, history: [] }),
        created_at: "2026-12-26T15:35:00.000Z",
        updated_at: "2026-12-26T15:35:00.000Z",
      })
      .execute();
    await db
      .insertInto("persistence_case_events")
      .values({
        event_id: eid,
        case_id: cid,
        action_id: aid,
        conversation_id: convId,
        environment: "staging",
        inbox_id: inboxId,
        worker_ref: workerRef,
        created_at: "2026-12-26T15:35:00.000Z",
      })
      .execute();
  }

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId,
    staticDir: join(REPO_ROOT, "desk"),
    appRoot: REPO_ROOT,
    env: {
      ...TEST_STAGING_STAFF_ENV,
      DESK_ADMIN_USERNAME: TEST_ADMIN_USER,
      DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS,
      TELEGRAM_ENABLED: "true",
      TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN_SENTINEL,
      WHATSAPP_TRANSPORT: "waha",
    },
    adminHealthProbes: {
      probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "ok" }),
      probeTelegramWebhook: async () => ({
        status: "ok",
        url_configured: true,
        url_host: "staging.example.invalid",
        url_path: "/webhooks/telegram",
        pending_update_count: 0,
        has_last_error: false,
        last_error_date: null,
        last_error_message: null,
      }),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const admin = await loginCookie(baseUrl, TEST_ADMIN_USER, TEST_ADMIN_PASS);
    const joost = await loginCookie(baseUrl, "joost", TEST_STAGING_STAFF_PASSWORDS.joost);
    const elvijs = await loginCookie(baseUrl, "elvijs", TEST_STAGING_STAFF_PASSWORDS.elvijs);
    const dorine = await loginCookie(baseUrl, "dorine", TEST_STAGING_STAFF_PASSWORDS.dorine);
    assert.equal(admin.status, 200);
    assert.equal(joost.status, 200);
    assert.equal(elvijs.status, 200);
    assert.equal(dorine.status, 200);

    // 1. Admin health aggregate counts (zero PII / zero worker text)
    const healthRes = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } });
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.equal(healthText.includes("SYNTH_RESTRICTED_WELFARE_SECRET_TEXT"), false);
    assert.equal(healthText.includes("SYNTH_RESTRICTED_PAYROLL_SECRET_TEXT"), false);
    assert.equal(healthText.includes(TEST_BOT_TOKEN_SENTINEL), false);
    const healthJson = JSON.parse(healthText) as {
      conversations_overview: {
        status: string;
        total_conversations: number;
        bot_only_conversations: number;
        failed_reply_conversations: number;
        cases_total: number;
        cases_by_state: { open: number; claimed: number; waiting: number; resolved: number };
      };
    };
    assert.equal(healthJson.conversations_overview.status, "ok");
    assert.ok(healthJson.conversations_overview.total_conversations >= 3);
    assert.ok(healthJson.conversations_overview.bot_only_conversations >= 1);
    assert.ok(healthJson.conversations_overview.failed_reply_conversations >= 1);
    assert.ok(healthJson.conversations_overview.cases_total >= 2);
    assert.ok(healthJson.conversations_overview.cases_by_state.open >= 2);

    // 2. Admin read-only Chat Mirror endpoints: auth & method guards
    assert.equal((await fetch(`${baseUrl}/api/admin/conversations`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/admin/conversations`, { headers: { cookie: joost.cookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/admin/conversations`, { method: "POST", headers: { cookie: admin.cookie } })).status, 405);

    const admListRes = await fetch(`${baseUrl}/api/admin/conversations`, { headers: { cookie: admin.cookie } });
    assert.equal(admListRes.status, 200);
    const admListText = await admListRes.text();
    assert.equal(admListText.includes(TEST_BOT_TOKEN_SENTINEL), false);
    assert.equal(admListText.includes("SYNTH_RESTRICTED_WELFARE_SECRET_TEXT"), false, "I7: restricted preview must be scrubbed from admin shared list");
    assert.equal(admListText.includes("SYNTH_RESTRICTED_PAYROLL_SECRET_TEXT"), false, "I7: restricted preview must be scrubbed from admin shared list");
    const admList = JSON.parse(admListText) as {
      read_only: boolean;
      conversations: Array<{
        conversation_id: string;
        bot_only: boolean;
        has_failed_reply: boolean;
        restricted: boolean;
        preview: string | null;
        latest_faq_card_id: string | null;
      }>;
    };
    assert.equal(admList.read_only, true);
    const admBotItem = admList.conversations.find((c) => c.conversation_id === botConvId);
    assert.ok(admBotItem, "Bot-only failed FAQ conversation must appear in Admin Chat Mirror");
    assert.equal(admBotItem.bot_only, true);
    assert.equal(admBotItem.has_failed_reply, true);
    const admWelfareItem = admList.conversations.find((c) => c.conversation_id === welfareConvId);
    assert.ok(admWelfareItem);
    assert.equal(admWelfareItem.restricted, true);
    assert.equal(admWelfareItem.preview, null);

    // Admin detail includes exact timeline + Bot/LLM decision_trace + T3B-02 redacted understanding trace
    const admDetRes = await fetch(`${baseUrl}/api/admin/conversations/${botConvId}`, { headers: { cookie: admin.cookie } });
    assert.equal(admDetRes.status, 200);
    const admDet = (await admDetRes.json()) as {
      read_only: boolean;
      timeline: Array<{ kind: string; faq_card_id?: string | null; error_code?: string | null }>;
      decision_trace: Array<{
        kind: string;
        source: string;
        faq_card_id: string | null;
        error_code: string | null;
        understanding?: {
          mode: string;
          model: string;
          msg_type: string | null;
          topic: string | null;
          card_id: string | null;
          reason_code: string | null;
          latency_ms: number;
        } | null;
      }>;
    };
    assert.equal(admDet.read_only, true);
    assert.equal(admDet.timeline.some((m) => m.kind === "faq" && m.faq_card_id === "FAQ-PAYSLIP-LOCATION" && m.error_code === "400"), true);
    assert.equal(admDet.decision_trace.some((t) => t.kind === "answer_faq" && t.source === "rules" && t.faq_card_id === "FAQ-PAYSLIP-LOCATION"), true);
    const modelTrace = admDet.decision_trace.find((t) => t.kind === "answer_faq" && t.source === "model" && t.faq_card_id === "FAQ-PAY-DAY");
    assert.ok(modelTrace, "Model decision trace must be returned");
    assert.equal(modelTrace.understanding?.mode, "shadow");
    assert.equal(modelTrace.understanding?.model, "qwen3:8b");
    assert.equal(modelTrace.understanding?.reason_code, "matched_approved_card");
    assert.equal(modelTrace.understanding?.latency_ms, 488);

    // Staff detail (/api/conversations/:id) also exposes structured understanding trace for authorized staff
    const staffDetRes = await fetch(`${baseUrl}/api/conversations/${botConvId}`, { headers: { cookie: joost.cookie } });
    assert.equal(staffDetRes.status, 200);
    const staffDet = (await staffDetRes.json()) as {
      decision_trace: Array<{ faq_card_id: string | null; understanding?: { mode: string; reason_code: string | null } | null }>;
    };
    assert.equal(
      staffDet.decision_trace.some(
        (t) => t.faq_card_id === "FAQ-PAY-DAY" && t.understanding?.mode === "shadow" && t.understanding?.reason_code === "matched_approved_card",
      ),
      true,
      "Staff Desk /api/conversations/:id must return structured understanding trace",
    );
    // Admin read-only enforcement on conversation detail (POST -> 405)
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/conversations/${botConvId}`, { method: "POST", headers: { cookie: admin.cookie } })).status,
      405,
    );

    // 3. Strict I7/I8 RBAC on Staff /api/conversations
    const elvijsList = (await (await fetch(`${baseUrl}/api/conversations`, { headers: { cookie: elvijs.cookie } })).json()) as {
      conversations: Array<{ conversation_id: string }>;
    };
    assert.equal(elvijsList.conversations.some((c) => c.conversation_id === botConvId), true, "elvijs sees bot-only conversation");
    assert.equal(elvijsList.conversations.some((c) => c.conversation_id === welfareConvId), false, "I7: elvijs must NOT see restricted_welfare");
    assert.equal(elvijsList.conversations.some((c) => c.conversation_id === payrollConvId), false, "I7: elvijs must NOT see payroll");
    assert.equal((await fetch(`${baseUrl}/api/conversations/${welfareConvId}`, { headers: { cookie: elvijs.cookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/conversations/${payrollConvId}`, { headers: { cookie: elvijs.cookie } })).status, 403);

    const joostList = (await (await fetch(`${baseUrl}/api/conversations`, { headers: { cookie: joost.cookie } })).json()) as {
      conversations: Array<{ conversation_id: string }>;
    };
    assert.equal(joostList.conversations.some((c) => c.conversation_id === payrollConvId), true, "joost sees payroll");
    assert.equal(joostList.conversations.some((c) => c.conversation_id === welfareConvId), false, "I7: joost must NOT see restricted_welfare");
    assert.equal((await fetch(`${baseUrl}/api/conversations/${welfareConvId}`, { headers: { cookie: joost.cookie } })).status, 403);

    const dorineList = (await (await fetch(`${baseUrl}/api/conversations`, { headers: { cookie: dorine.cookie } })).json()) as {
      conversations: Array<{ conversation_id: string }>;
    };
    assert.equal(dorineList.conversations.some((c) => c.conversation_id === welfareConvId), true, "dorine sees restricted_welfare");
    assert.equal(dorineList.conversations.some((c) => c.conversation_id === payrollConvId), false, "I7: dorine must NOT see payroll");
    assert.equal((await fetch(`${baseUrl}/api/conversations/${payrollConvId}`, { headers: { cookie: dorine.cookie } })).status, 403);

    // 4. Staff Escalate path + I4 Takeover wins (suppresses pending FAQ reply & moves auto -> human)
    const badEsc = await fetch(`${baseUrl}/api/conversations/${botConvId}/escalate`, {
      method: "POST",
      headers: { cookie: elvijs.cookie, "content-type": "application/json" },
      body: JSON.stringify({ queue: "payroll" }),
    });
    assert.equal(badEsc.status, 403, "I7: elvijs cannot escalate into unauthorized payroll queue");

    const escRes = await fetch(`${baseUrl}/api/conversations/${botConvId}/escalate`, {
      method: "POST",
      headers: { cookie: joost.cookie, "content-type": "application/json" },
      body: JSON.stringify({ queue: "intake", reason: "Failed FAQ delivery — manual follow-up" }),
    });
    assert.equal(escRes.status, 200);
    const escJson = (await escRes.json()) as {
      ok: boolean;
      case_id: string;
      queue: string;
      state: string;
      automation_state: string;
      suppressed_replies: number;
    };
    assert.equal(escJson.ok, true);
    assert.equal(escJson.queue, "intake");
    assert.equal(escJson.state, "claimed");
    assert.equal(escJson.automation_state, "human");
    assert.equal(escJson.suppressed_replies, 1, "I4: pending FAQ reply must be suppressed atomically on escalate");

    // Duplicate escalate refused cleanly with 409 open_case_exists
    const dupEsc = await fetch(`${baseUrl}/api/conversations/${botConvId}/escalate`, {
      method: "POST",
      headers: { cookie: joost.cookie, "content-type": "application/json" },
      body: JSON.stringify({ queue: "intake" }),
    });
    assert.equal(dupEsc.status, 409);
    assert.equal(((await dupEsc.json()) as { error: string }).error, "open_case_exists");

    // Resulting case is open/claimed in Staff Desk GET /api/cases/:id
    const caseDetRes = await fetch(`${baseUrl}/api/cases/${encodeURIComponent(escJson.case_id)}`, {
      headers: { cookie: joost.cookie },
    });
    assert.equal(caseDetRes.status, 200);
    const caseDet = (await caseDetRes.json()) as { case: { state: string; assignee: string }; conversation: { automation_state: string } };
    assert.equal(caseDet.case.state, "claimed");
    assert.equal(caseDet.case.assignee, "staff-joost");
    assert.equal(caseDet.conversation.automation_state, "human");

    // 5. LLM Status Panel API & I7/I8 RBAC parity (GET /api/llm-status + GET /api/admin/health llm_status)
    const payCaseRow = await db
      .selectFrom("persistence_cases")
      .select(["case_id"])
      .where("conversation_id", "=", payrollConvId)
      .executeTakeFirstOrThrow();
    const welCaseRow = await db
      .selectFrom("persistence_cases")
      .select(["case_id"])
      .where("conversation_id", "=", welfareConvId)
      .executeTakeFirstOrThrow();
    const payEvRow = await db
      .selectFrom("persistence_events")
      .select(["event_id"])
      .where("conversation_id", "=", payrollConvId)
      .executeTakeFirstOrThrow();
    const welEvRow = await db
      .selectFrom("persistence_events")
      .select(["event_id"])
      .where("conversation_id", "=", welfareConvId)
      .executeTakeFirstOrThrow();

    // Seed 2 restricted-queue traces (payroll SUP-02 + restricted_welfare SUP-08 timeout)
    await db
      .insertInto("llm_understanding_traces")
      .values([
        {
          trace_id: randomUUID(),
          event_id: payEvRow.event_id,
          conversation_id: payrollConvId,
          case_id: payCaseRow.case_id,
          environment: "staging",
          mode: "on",
          stage: "initial",
          provider: "ollama",
          model: "qwen3:8b",
          msg_type: "complaint",
          topic: "pay",
          card_id: null,
          needs_intake: false,
          intake_question_id: null,
          language: "en",
          risk_flags: ["pay_dispute"],
          reason_code: "personal_dispute_or_request",
          applied: true,
          final_outcome: "classified_case:complaint",
          error_code: null,
          latency_ms: 510,
          created_at: "2026-12-26T15:36:00.000Z",
        },
        {
          trace_id: randomUUID(),
          event_id: welEvRow.event_id,
          conversation_id: welfareConvId,
          case_id: welCaseRow.case_id,
          environment: "staging",
          mode: "on",
          stage: "initial",
          provider: "ollama",
          model: "qwen3:8b",
          msg_type: null,
          topic: null,
          card_id: null,
          needs_intake: false,
          intake_question_id: null,
          language: null,
          risk_flags: [],
          reason_code: null,
          applied: false,
          final_outcome: "fallback_intake:timeout",
          error_code: "timeout",
          latency_ms: 8000,
          created_at: "2026-12-26T15:37:00.000Z",
        },
      ])
      .execute();

    // Auth boundaries: unauth -> 401; admin on staff /api/llm-status -> 403; staff on /api/admin/health -> 403
    assert.equal((await fetch(`${baseUrl}/api/llm-status`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: admin.cookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: elvijs.cookie } })).status, 403);

    type LlmSnapResp = {
      mode: string;
      health: string;
      traces_total: number;
      latency_avg_ms: number | null;
      latency_p95_ms: number | null;
      errors_total: number;
      timeouts_total: number;
      card_hit_pct: number | null;
      human_fallback_pct: number | null;
      recent_actions: Array<{ card_id: string | null; sup_id: string | null; error_code: string | null }>;
    };

    // I7 Staff RBAC: elvijs (intake+ops) sees bot-only/intake trace ONLY — ZERO SUP-02 payroll & ZERO SUP-08 welfare
    const elvijsLlmRes = await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: elvijs.cookie } });
    assert.equal(elvijsLlmRes.status, 200);
    const elvijsLlmText = await elvijsLlmRes.text();
    assert.equal(elvijsLlmText.includes("synthetic payslip"), false, "Zero worker text in /api/llm-status");
    const elvijsLlm = JSON.parse(elvijsLlmText) as LlmSnapResp;
    assert.equal(elvijsLlm.mode, "off");
    assert.equal(elvijsLlm.health, "off");
    assert.equal(elvijsLlm.recent_actions.some((a) => a.sup_id === "SUP-02"), false, "I7: elvijs must NOT see payroll trace");
    assert.equal(elvijsLlm.recent_actions.some((a) => a.sup_id === "SUP-08"), false, "I7: elvijs must NOT see welfare trace");
    assert.equal(elvijsLlm.recent_actions.some((a) => a.card_id === "FAQ-PAY-DAY"), true, "elvijs sees bot-only FAQ trace");

    // I7 Staff RBAC: joost (has payroll, not welfare) sees SUP-02 payroll, ZERO SUP-08 welfare
    const joostLlm = (await (await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: joost.cookie } })).json()) as LlmSnapResp;
    assert.equal(joostLlm.recent_actions.some((a) => a.sup_id === "SUP-02"), true, "joost sees payroll trace");
    assert.equal(joostLlm.recent_actions.some((a) => a.sup_id === "SUP-08"), false, "I7: joost must NOT see welfare trace");

    // I7 Staff RBAC: dorine (has welfare, not payroll) sees SUP-08 welfare timeout, ZERO SUP-02 payroll
    const dorineLlm = (await (await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: dorine.cookie } })).json()) as LlmSnapResp;
    assert.equal(dorineLlm.recent_actions.some((a) => a.sup_id === "SUP-08"), true, "dorine sees welfare trace");
    assert.equal(dorineLlm.recent_actions.some((a) => a.sup_id === "SUP-02"), false, "I7: dorine must NOT see payroll trace");
    assert.equal(dorineLlm.timeouts_total >= 1, true);

    // Admin read-only GET /api/admin/health includes full redacted llm_status metrics + zero worker text
    const adminHealthRes2 = await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: admin.cookie } });
    assert.equal(adminHealthRes2.status, 200);
    const adminHealthText2 = await adminHealthRes2.text();
    assert.equal(adminHealthText2.includes("synthetic payslip"), false, "Zero worker text in admin llm_status");
    const adminHealth2 = JSON.parse(adminHealthText2) as { llm_status: LlmSnapResp };
    assert.equal(adminHealth2.llm_status.mode, "off");
    assert.equal(adminHealth2.llm_status.traces_total >= 3, true);
    assert.equal(typeof adminHealth2.llm_status.latency_avg_ms, "number");
    assert.equal(typeof adminHealth2.llm_status.latency_p95_ms, "number");
    assert.equal(adminHealth2.llm_status.timeouts_total >= 1, true);
    assert.equal(adminHealth2.llm_status.recent_actions.some((a) => a.sup_id === "SUP-02"), true);
    assert.equal(adminHealth2.llm_status.recent_actions.some((a) => a.sup_id === "SUP-08"), true);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Local PC Qwen shadow bridge: HTTP Bearer auth/RBAC isolation, heartbeat stale, claim/result idempotency, zero reply change, applied=false trace, zero PII", async () => {
  assert.ok(db);

  const BRIDGE_TOKEN = "synth-integration-bridge-token-9876543210";
  const SECRET_MSG = "when will my cash land in my bank account synth991122";
  let nowMs = Date.parse("2026-12-28T03:10:00.000Z");
  const clock = () => new Date(nowMs);

  const bridgeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    WORKER_DESK_ENV: "staging",
    CLASSIFIER_MODE: "shadow",
    MODEL_PROVIDER: "local_bridge",
    OLLAMA_MODEL: "qwen3:8b",
    LLM_BRIDGE_TOKEN: BRIDGE_TOKEN,
    LLM_BRIDGE_HEARTBEAT_TTL_MS: "30000",
    LLM_BRIDGE_JOB_TIMEOUT_MS: "5000",
    DESK_ADMIN_USERNAME: TEST_ADMIN_USER,
    DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS,
    DESK_STAFF_PASSWORD_ELVIJS: "elvijs-bridge-pass-9",
  };

  const rt = resolveClassifierRuntimeFromEnv(bridgeEnv, { now: clock });
  assert.equal(rt.mode, "shadow");
  assert.ok(rt.provider !== null);
  assert.ok(rt.bridgeHub !== null);

  const bridgeInboxId = "inbox-bridge-shadow-test";
  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: bridgeInboxId,
      provider_account_id: "900000000000001",
      phone_number_id: "900000000000002",
    })
    .onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing())
    .execute();
  await db
    .insertInto("persistence_controls")
    .values({
      environment: "staging",
      automation_enabled: true,
      version: 1,
      updated_by: "test:bridge",
      updated_at: clock().toISOString(),
    })
    .onConflict((oc) => oc.column("environment").doUpdateSet({ automation_enabled: true }))
    .execute();

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: bridgeInboxId,
    env: bridgeEnv,
    now: clock,
    classifierTelemetry: rt.telemetry,
    llmBridge: rt.bridgeHub,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const login = async (username: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(r.status, 200);
      return (r.headers.get("set-cookie") ?? "").split(";")[0]!;
    };
    const adminCookie = await login(TEST_ADMIN_USER, TEST_ADMIN_PASS);
    const elvijsCookie = await login("elvijs", "elvijs-bridge-pass-9");

    // 1. Auth & RBAC isolation
    assert.equal((await fetch(`${baseUrl}/api/llm-bridge/heartbeat`, { method: "POST", body: "{}" })).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/llm-bridge/heartbeat`, {
        method: "POST",
        headers: { authorization: "Bearer wrong-token-0000000000", "content-type": "application/json" },
        body: "{}",
      })).status,
      401,
    );
    // Staff & Admin cookies are NOT accepted on /api/llm-bridge/*
    assert.equal(
      (await fetch(`${baseUrl}/api/llm-bridge/heartbeat`, { method: "POST", headers: { cookie: elvijsCookie }, body: "{}" })).status,
      401,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/llm-bridge/heartbeat`, { method: "POST", headers: { cookie: adminCookie }, body: "{}" })).status,
      401,
    );
    // Bridge Bearer token is NOT accepted on Staff or Admin APIs
    assert.equal(
      (await fetch(`${baseUrl}/api/cases`, { headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } })).status,
      401,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/health`, { headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } })).status,
      401,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/llm-status`, { headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } })).status,
      401,
    );
    // Non-POST on bridge route -> 405
    assert.equal(
      (await fetch(`${baseUrl}/api/llm-bridge/heartbeat`, {
        method: "GET",
        headers: { authorization: `Bearer ${BRIDGE_TOKEN}` },
      })).status,
      405,
    );

    // 2. Before heartbeat: panel reports bridge offline
    const beforeSnap = (await (await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: elvijsCookie } })).json()) as {
      health: string;
      bridge: { configured: boolean; online: boolean; status: string } | null;
    };
    assert.equal(beforeSnap.bridge?.configured, true);
    assert.equal(beforeSnap.bridge?.online, false);
    assert.equal(beforeSnap.bridge?.status, "offline");
    assert.equal(beforeSnap.health, "error");

    // 3. Daemon sends heartbeat -> panel reports PC Online
    const daemon = createLocalQwenDaemon({
      bridgeBaseUrl: baseUrl,
      bridgeToken: BRIDGE_TOKEN,
      workerId: "luke-pc",
      ollamaBaseUrl: "http://127.0.0.1:11434",
      ollamaModel: "qwen3:8b",
      ollamaTimeoutMs: 4000,
      pollIntervalMs: 500,
      heartbeatIntervalMs: 10_000,
      probeOllama: async () => true,
      ollamaProvider: {
        name: "ollama:qwen3:8b",
        async classify() {
          return {
            type: "faq_question",
            topic: "pay",
            card_id: "FAQ-PAY-DAY",
            needs_intake: false,
            intake_question_id: null,
            language: "en",
            risk_flags: [],
            reason_code: "matched_approved_card",
            confidence: 0.94,
          };
        },
      },
    });
    const hb = await daemon.sendHeartbeat();
    assert.deepEqual(hb, { ok: true, ollamaOk: true });

    const onlineSnap = (await (await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: elvijsCookie } })).json()) as {
      bridge: { online: boolean; status: string; worker_id: string | null; last_heartbeat_at: string | null } | null;
    };
    assert.equal(onlineSnap.bridge?.online, true);
    assert.equal(onlineSnap.bridge?.status, "online");
    assert.equal(onlineSnap.bridge?.worker_id, "luke-pc");
    assert.ok(onlineSnap.bridge?.last_heartbeat_at);

    // 4. End-to-end shadow inbound through stage1-pipeline: worker reply unchanged + trace applied=false
    const cards = await listRoutingFaqCards(db, "staging");
    const sink = createStage1InboundSink({
      db,
      cards,
      resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
      classifier: {
        mode: "shadow",
        provider: rt.provider,
        telemetry: rt.telemetry,
      },
      now: clock,
    });

    const eventId = randomUUID();
    const convId = `conv_tg_bridge_${eventId.slice(0, 8)}`;
    const providerMessageId = `wamid.BRIDGE_${eventId}`;
    const sinkPromise = sink({
      event: {
        event_id: eventId,
        dedupe_key: `staging:900000000000002:${providerMessageId}`,
        environment: "staging",
        inbox_id: bridgeInboxId,
        provider: "meta_cloud_api",
        provider_account_id: "900000000000001",
        provider_message_id: providerMessageId,
        signature_verified: true,
        worker_ref: `worker:bridge_${eventId.slice(0, 8)}`,
        conversation_id: convId,
        message_type: "text",
        attachment_present: false,
        text_ref: `text_ref:bridge:${eventId}`,
        locale_hint: "en",
        provider_timestamp: clock().toISOString(),
        received_at: clock().toISOString(),
      },
      transcript: {
        text_ref: `text_ref:bridge:${eventId}`,
        body: SECRET_MSG,
      },
    });

    // Poll daemon over live HTTP until the enqueued job is claimed & completed (bounded max 20 ticks).
    let tick: { processed: boolean; jobId: string | null; outcome: string } = { processed: false, jobId: null, outcome: "idle" };
    for (let i = 0; i < 20; i++) {
      tick = await daemon.pollOnce();
      if (tick.processed) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const receipt = await sinkPromise;
    assert.equal(tick.processed, true);
    assert.equal(tick.outcome, "ok");
    assert.ok(receipt !== null);
    assert.equal(receipt.status, "committed");

    // Verify worker reply is 100% UNCHANGED (normal SUP-11 human case + hold ack, ZERO FAQ reply!)
    const effects = await db
      .selectFrom("persistence_effects")
      .selectAll()
      .where("event_id", "=", eventId)
      .execute();
    const replyEffects = effects.filter((e) => e.kind === "reply");
    const caseEffects = effects.filter((e) => e.kind === "case");
    assert.equal(caseEffects.length, 1, "Shadow mode must keep normal SUP-11 human case");
    assert.equal(replyEffects.length, 1, "Shadow mode must send normal hold notice only");
    const rawReplyEnv = replyEffects[0]!.envelope;
    const replyEnv = (typeof rawReplyEnv === "string" ? JSON.parse(rawReplyEnv) : rawReplyEnv) as { kind: string };
    assert.equal(replyEnv.kind, "acknowledgment", "Shadow mode must NEVER change worker reply to FAQ");

    // Verify persisted redacted trace has mode=shadow, card_id=FAQ-PAY-DAY, applied=false
    const traces = await db
      .selectFrom("llm_understanding_traces")
      .selectAll()
      .where("event_id", "=", eventId)
      .execute();
    assert.equal(traces.length, 1);
    assert.equal(traces[0]!.mode, "shadow");
    assert.equal(traces[0]!.card_id, "FAQ-PAY-DAY");
    assert.equal(traces[0]!.applied, false);
    assert.equal(JSON.stringify(traces[0]).includes(SECRET_MSG), false, "Zero worker text in trace");

    // Verify HTTP result idempotency & claim_mismatch
    assert.ok(tick.jobId);
    const mismatchRes = await fetch(`${baseUrl}/api/llm-bridge/jobs/result`, {
      method: "POST",
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ job_id: tick.jobId, claim_id: "wrong-claim", ok: true }),
    });
    assert.equal(mismatchRes.status, 409);

    // 5. Advance clock past heartbeat TTL -> panel flips back to PC Offline; zero token or worker text leaked
    nowMs += 35_000;
    const adminText = await (await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: adminCookie } })).text();
    assert.equal(adminText.includes(BRIDGE_TOKEN), false, "Bridge token must NEVER appear in /api/admin/health");
    assert.equal(adminText.includes(SECRET_MSG), false, "Worker text must NEVER appear in /api/admin/health");
    const adminJson = JSON.parse(adminText) as { llm_status: { health: string; bridge: { online: boolean; status: string } } };
    assert.equal(adminJson.llm_status.bridge.online, false);
    assert.equal(adminJson.llm_status.bridge.status, "offline");
    assert.equal(adminJson.llm_status.health, "error");
  } finally {
    rt.bridgeHub.close();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Local PC Qwen bridge CLASSIFIER_MODE=on: messy FAQ applied=true, offline/timeout/bad JSON fail-closed, restricted topics never FAQ, RBAC/panel ON, zero PII/token/IP leaks", async () => {
  assert.ok(db);

  const BRIDGE_TOKEN = "synth-on-mode-bridge-token-abcdef0123456789";
  const PIN_IP_SENTINEL = "203.0.113.10";
  const SECRET_MESSY_PAY = "when will my cash land in my bank account synth778899";
  const SECRET_OFFLINE_MSG = "where can i check my weekly schedule synth445566";
  let nowMs = Date.parse("2026-12-28T05:30:00.000Z");
  const clock = () => new Date(nowMs);

  const onEnv: NodeJS.ProcessEnv = {
    ...process.env,
    WORKER_DESK_ENV: "staging",
    CLASSIFIER_MODE: "on",
    MODEL_PROVIDER: "local_bridge",
    OLLAMA_MODEL: "qwen3:8b",
    LLM_BRIDGE_TOKEN: BRIDGE_TOKEN,
    LLM_BRIDGE_HEARTBEAT_TTL_MS: "30000",
    LLM_BRIDGE_JOB_TIMEOUT_MS: "1000",
    INTAKE_CONVERSATION_ENABLED: "false",
    DESK_ADMIN_USERNAME: TEST_ADMIN_USER,
    DESK_ADMIN_PASSWORD: TEST_ADMIN_PASS,
    DESK_STAFF_PASSWORD_ELVIJS: "elvijs-on-pass-9",
  };

  const rt = resolveClassifierRuntimeFromEnv(onEnv, { now: clock });
  assert.equal(rt.mode, "on");
  assert.ok(rt.provider !== null);
  assert.ok(rt.bridgeHub !== null);

  const onInboxId = "inbox-bridge-on-test";
  const onPhoneNumberId = "900000000000099";
  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: onInboxId,
      provider_account_id: "900000000000001",
      phone_number_id: onPhoneNumberId,
    })
    .onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing())
    .execute();
  await db
    .insertInto("persistence_controls")
    .values({
      environment: "staging",
      automation_enabled: true,
      version: 1,
      updated_by: "test:bridge-on",
      updated_at: clock().toISOString(),
    })
    .onConflict((oc) => oc.column("environment").doUpdateSet({ automation_enabled: true }))
    .execute();

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: onInboxId,
    env: onEnv,
    now: clock,
    classifierTelemetry: rt.telemetry,
    llmBridge: rt.bridgeHub,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const cards = await listRoutingFaqCards(db, "staging");
  const expectedPayCard = cards.find((c) => c.card_id === "FAQ-PAY-DAY" && c.locale === "en" && c.status === "approved");
  assert.ok(expectedPayCard, "Staging must have approved English FAQ-PAY-DAY card");

  const classifierEvents: Array<Record<string, unknown>> = [];
  const sink = createStage1InboundSink({
    db,
    cards,
    intakeEnabled: false,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    classifier: {
      mode: "on",
      provider: rt.provider,
      telemetry: rt.telemetry,
      onClassifierEvent: (ev) => classifierEvents.push({ ...ev }),
    },
    now: clock,
  });

  const makeInbound = (body: string, localeHint = "en") => {
    const eventId = randomUUID();
    const providerMessageId = `wamid.ON_${eventId}`;
    return {
      eventId,
      input: {
        event: {
          event_id: eventId,
          dedupe_key: `staging:${onPhoneNumberId}:${providerMessageId}`,
          environment: "staging" as const,
          inbox_id: onInboxId,
          provider: "meta_cloud_api" as const,
          provider_account_id: "900000000000001",
          provider_message_id: providerMessageId,
          signature_verified: true as const,
          worker_ref: `worker:on_${eventId.slice(0, 8)}`,
          conversation_id: `conv_tg_on_${eventId.slice(0, 8)}`,
          message_type: "text" as const,
          attachment_present: false,
          text_ref: `text_ref:on:${eventId}`,
          locale_hint: localeHint,
          provider_timestamp: clock().toISOString(),
          received_at: clock().toISOString(),
        },
        transcript: { text_ref: `text_ref:on:${eventId}`, body },
      },
    };
  };

  try {
    const login = async (username: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(r.status, 200);
      return (r.headers.get("set-cookie") ?? "").split(";")[0]!;
    };
    const adminCookie = await login(TEST_ADMIN_USER, TEST_ADMIN_PASS);
    const elvijsCookie = await login("elvijs", "elvijs-on-pass-9");

    const daemon = createLocalQwenDaemon({
      bridgeBaseUrl: baseUrl,
      bridgeToken: BRIDGE_TOKEN,
      workerId: "luke-pc",
      ollamaBaseUrl: "http://127.0.0.1:11434",
      ollamaModel: "qwen3:8b",
      ollamaTimeoutMs: 4000,
      pollIntervalMs: 250,
      heartbeatIntervalMs: 10_000,
      probeOllama: async () => true,
      ollamaProvider: {
        name: "ollama:qwen3:8b",
        async classify() {
          return {
            type: "faq_question",
            topic: "pay",
            card_id: "FAQ-PAY-DAY",
            needs_intake: false,
            intake_question_id: null,
            language: "en",
            risk_flags: [],
            reason_code: "matched_approved_card",
            confidence: 0.94,
          };
        },
      },
    });
    assert.deepEqual(await daemon.sendHeartbeat(), { ok: true, ollamaOk: true });

    // 1. CLASSIFIER_MODE=on messy FAQ -> verbatim approved FAQ-PAY-DAY reply, 0 cases, trace applied=true
    const m1 = makeInbound(SECRET_MESSY_PAY);
    const p1 = sink(m1.input);
    let tick1: { processed: boolean; outcome: string } = { processed: false, outcome: "idle" };
    for (let i = 0; i < 20; i++) {
      tick1 = await daemon.pollOnce();
      if (tick1.processed) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const r1 = await p1;
    assert.equal(tick1.processed, true);
    assert.ok(r1 !== null && r1.status === "committed");

    const eff1 = await db.selectFrom("persistence_effects").selectAll().where("event_id", "=", m1.eventId).execute();
    assert.equal(eff1.filter((e) => e.kind === "case").length, 0, "ON approved FAQ must open 0 human cases");
    const faqReplies1 = eff1.filter((e) => e.kind === "reply");
    assert.equal(faqReplies1.length, 1);
    const faqEnv1 = (typeof faqReplies1[0]!.envelope === "string"
      ? JSON.parse(faqReplies1[0]!.envelope)
      : faqReplies1[0]!.envelope) as { kind: string; faq?: { card_id?: string } };
    assert.equal(faqEnv1.kind, "faq");
    assert.equal(faqEnv1.faq?.card_id, "FAQ-PAY-DAY");

    const dec1 = await db.selectFrom("persistence_decisions").selectAll().where("event_id", "=", m1.eventId).executeTakeFirst();
    const decEnv1 = (typeof dec1!.envelope === "string" ? JSON.parse(dec1!.envelope) : dec1!.envelope) as { text?: string };
    assert.equal(decEnv1.text, expectedPayCard.text, "Reply text must be verbatim DB-approved card text");

    const tr1 = await db.selectFrom("llm_understanding_traces").selectAll().where("event_id", "=", m1.eventId).executeTakeFirst();
    assert.ok(tr1);
    assert.equal(tr1.mode, "on");
    assert.equal(tr1.card_id, "FAQ-PAY-DAY");
    assert.equal(tr1.applied, true);
    assert.equal(tr1.error_code, null);

    // 2. Restricted topics NEVER serve FAQ and NEVER enqueue a bridge job (deterministic rules first!)
    for (const [label, text, localeHint, expectedSup] of [
      ["safety/112", "someone fell off the forklift and is bleeding", "en", "SUP-12"],
      ["sick leave", "I am sick with fever and cannot come to work", "en", "SUP-08"],
      ["pay complaint", "my salary is wrong, 200 euro missing from my pay", "en", "SUP-02"],
      ["human request", "I want to talk to a human coordinator please", "en", "SUP-10"],
      ["sensitive PII", "my bsn is 123456789 when do I get paid", "en", "SUP-11"],
      ["non-English", "wanneer krijg ik mijn salaris betaald", "nl", "SUP-11"],
    ] as const) {
      const m = makeInbound(text, localeHint);
      const rec = await sink(m.input);
      assert.ok(rec !== null && rec.status === "committed", label);
      assert.equal(rt.bridgeHub.snapshot(clock()).pending_jobs, 0, `${label}: must NEVER enqueue bridge job`);
      const restrictedEffects: Array<{ kind: string; envelope: unknown }> = await db
        .selectFrom("persistence_effects")
        .select(["kind", "envelope"])
        .where("event_id", "=", m.eventId)
        .execute();
      const faqCount = restrictedEffects.filter((row: { kind: string; envelope: unknown }) => {
        if (row.kind !== "reply") return false;
        const envObj = (typeof row.envelope === "string" ? JSON.parse(row.envelope) : row.envelope) as { kind?: string };
        return envObj.kind === "faq";
      }).length;
      assert.equal(faqCount, 0, `${label}: restricted topic must NEVER serve FAQ`);
      const cRow = await db.selectFrom("persistence_cases").selectAll().where("conversation_id", "=", m.input.event.conversation_id).executeTakeFirst();
      assert.equal(cRow?.sup_id, expectedSup, `${label}: must route to ${expectedSup}`);
    }

    // 3. Bad JSON / unlisted card_id -> fail closed to SUP-11 human case + hold ack, 0 FAQ, trace applied=false + bad_shape
    const mBad = makeInbound("how do i check my holiday balance this week");
    const pBad = sink(mBad.input);
    let claimedBad: { job_id: string; claim_id: string } | null = null;
    for (let i = 0; i < 20; i++) {
      const cRes = await fetch(`${baseUrl}/api/llm-bridge/jobs/claim`, {
        method: "POST",
        headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ worker_id: "luke-pc", model: "qwen3:8b", ollama_ok: true }),
      });
      const cJson = (await cRes.json()) as { job: { job_id: string; claim_id: string } | null };
      if (cJson.job) {
        claimedBad = cJson.job;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(claimedBad !== null);
    await fetch(`${baseUrl}/api/llm-bridge/jobs/result`, {
      method: "POST",
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({
        job_id: claimedBad.job_id,
        claim_id: claimedBad.claim_id,
        ok: true,
        classification: { type: "faq_question", card_id: "FAQ-INVENTED-CARD", free_text: "invented answer" },
      }),
    });
    const rBad = await pBad;
    assert.ok(rBad !== null && rBad.status === "committed");
    const effBad = await db.selectFrom("persistence_effects").selectAll().where("event_id", "=", mBad.eventId).execute();
    assert.equal(effBad.filter((e) => e.kind === "case").length, 1);
    const badReplyEnv = (typeof effBad.find((e) => e.kind === "reply")!.envelope === "string"
      ? JSON.parse(String(effBad.find((e) => e.kind === "reply")!.envelope))
      : effBad.find((e) => e.kind === "reply")!.envelope) as { kind: string };
    assert.equal(badReplyEnv.kind, "acknowledgment", "Bad JSON must fail closed to hold notice, never FAQ");
    const trBad = await db.selectFrom("llm_understanding_traces").selectAll().where("event_id", "=", mBad.eventId).executeTakeFirst();
    assert.equal(trBad?.applied, false);
    assert.equal(trBad?.error_code, "bad_shape");

    // 4. Timeout (PC online, no daemon claims job within 1000ms) -> fail closed to SUP-11 + hold ack, trace timeout
    const mTo = makeInbound("where can I find my weekly work timesheet");
    const rTo = await sink(mTo.input);
    assert.ok(rTo !== null && rTo.status === "committed");
    const trTo = await db.selectFrom("llm_understanding_traces").selectAll().where("event_id", "=", mTo.eventId).executeTakeFirst();
    assert.equal(trTo?.applied, false);
    assert.equal(trTo?.error_code, "timeout");
    const cTo = await db.selectFrom("persistence_cases").selectAll().where("conversation_id", "=", mTo.input.event.conversation_id).executeTakeFirst();
    assert.equal(cTo?.sup_id, "SUP-11");

    // 5. Panel ON + RBAC + zero worker text / token / IP leaks while PC Online
    const staffOnRaw = await (await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: elvijsCookie } })).text();
    const adminOnRaw = await (await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: adminCookie } })).text();
    for (const blob of [staffOnRaw, adminOnRaw, JSON.stringify(classifierEvents)]) {
      assert.equal(blob.includes(BRIDGE_TOKEN), false, "Bridge token must never leak");
      assert.equal(blob.includes(SECRET_MESSY_PAY), false, "Worker text must never leak");
      assert.equal(blob.includes(PIN_IP_SENTINEL), false, "IP must never leak");
    }
    const staffOn = JSON.parse(staffOnRaw) as { mode: string; bridge: { online: boolean; status: string }; recent_actions: Array<{ applied: boolean; card_id: string | null }> };
    const adminOn = JSON.parse(adminOnRaw) as { llm_status: { mode: string; bridge: { online: boolean } } };
    assert.equal(staffOn.mode, "on");
    assert.equal(staffOn.bridge.online, true);
    assert.equal(staffOn.recent_actions.some((a) => a.card_id === "FAQ-PAY-DAY" && a.applied === true), true);
    assert.equal(adminOn.llm_status.mode, "on");
    assert.equal(adminOn.llm_status.bridge.online, true);
    // RBAC unchanged
    assert.equal((await fetch(`${baseUrl}/api/llm-status`, { headers: { cookie: adminCookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/admin/health`, { headers: { cookie: elvijsCookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/cases`, { headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } })).status, 401);

    // 6. PC offline (advance clock past 30s TTL) -> immediate fail-closed SUP-11 + hold ack, trace model_offline
    nowMs += 35_000;
    const offlineStart = Date.now();
    const mOff = makeInbound(SECRET_OFFLINE_MSG);
    const rOff = await sink(mOff.input);
    const offlineElapsed = Date.now() - offlineStart;
    assert.ok(rOff !== null && rOff.status === "committed");
    assert.ok(offlineElapsed < 800, `PC offline must fail closed immediately without waiting for timeout (took ${offlineElapsed}ms)`);
    const trOff = await db.selectFrom("llm_understanding_traces").selectAll().where("event_id", "=", mOff.eventId).executeTakeFirst();
    assert.equal(trOff?.mode, "on");
    assert.equal(trOff?.applied, false);
    assert.equal(trOff?.error_code, "model_offline");
    assert.equal(JSON.stringify(trOff).includes(SECRET_OFFLINE_MSG), false, "Zero worker text in offline trace");
    const cOff = await db.selectFrom("persistence_cases").selectAll().where("conversation_id", "=", mOff.input.event.conversation_id).executeTakeFirst();
    assert.equal(cOff?.sup_id, "SUP-11");
  } finally {
    rt.bridgeHub.close();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Spec 006 Slice 6A (T003): Migration 0014 up -> down -> up reversibility, hasPrecisionTraceColumns guard, and 14/14 admin-health probe", async () => {
  assert.ok(db);
  const {
    buildLlmUnderstandingTraceRecord,
    hasPrecisionTraceColumns,
    insertLlmUnderstandingTraceInTx,
  } = await import("../core/ai/understanding-trace-store.ts");

  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateFaqCardsV2(db, "up");
  await migrateCaseIntakeSessions(db, "up");
  await migrateLlmUnderstandingTraces(db, "up");
  await migrateCleanSyntheticFaqPrefix(db, "up");
  await migrateClarifyingIntakePrecase(db, "up");

  // 1. Pre-0014 state (roll back 0014 first): admin-health reports 0014 pending, hasPrecisionTraceColumns=false, and trace insert degrades safely
  await migrateClassifierPrecisionAndPpeIntake(db, "down");
  const preSnap = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    appRoot: REPO_ROOT,
    env: { WORKER_DESK_ENV: "staging" },
  });
  assert.equal(preSnap.migrations.pending.includes("0014_classifier_precision_and_ppe_intake"), true, "0014 must report pending before apply");
  assert.equal(preSnap.migrations.applied_count, 13);
  assert.equal(preSnap.migrations.total, 14);
  assert.equal(await hasPrecisionTraceColumns(db), false);

  const preConvId = "conv_tg_m14_pre";
  const preEvId = randomUUID();
  await db.insertInto("persistence_inboxes").values({
    environment: "staging",
    inbox_id: "inbox-m14",
    provider_account_id: "900000000000001",
    phone_number_id: "900000000000002",
  }).onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing()).execute();
  await db.insertInto("persistence_conversations").values({
    conversation_id: preConvId,
    environment: "staging",
    inbox_id: "inbox-m14",
    worker_ref: "worker:m14_pre",
    automation_state: "auto",
    automation_version: 0,
    last_inbound_at: "2027-01-01T21:00:00.000Z",
  }).onConflict((oc) => oc.column("conversation_id").doNothing()).execute();
  await db.insertInto("persistence_events").values({
    event_id: preEvId,
    environment: "staging",
    inbox_id: "inbox-m14",
    worker_ref: "worker:m14_pre",
    conversation_id: preConvId,
    dedupe_key: `staging:inbox-m14:m14-pre-${preEvId}`,
    envelope: JSON.stringify({ event_id: preEvId }),
  }).execute();

  const preTrace = buildLlmUnderstandingTraceRecord({
    traceId: randomUUID(),
    eventId: preEvId,
    conversationId: preConvId,
    caseId: null,
    environment: "staging",
    mode: "on",
    stage: "initial",
    provider: "ollama",
    model: "qwen3:8b",
    classification: {
      type: "unknown",
      topic: "ppe",
      card_id: null,
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "low_confidence",
      confidence: 0.62,
    },
    applied: false,
    finalOutcome: "veto:low_confidence",
    errorCode: null,
    latencyMs: 250,
    createdAt: "2027-01-01T21:00:01.000Z",
  });
  await db.transaction().execute(async (trx) => {
    await insertLlmUnderstandingTraceInTx(trx, preTrace);
  });

  // 2. Apply 0014 UP -> 14/14 applied, hasPrecisionTraceColumns=true, insert ppe/low_confidence/confidence/correction_detected rows
  await migrateClassifierPrecisionAndPpeIntake(db, "up");
  assert.equal(await hasPrecisionTraceColumns(db), true);
  const upSnap = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    appRoot: REPO_ROOT,
    env: { WORKER_DESK_ENV: "staging" },
  });
  assert.equal(upSnap.migrations.applied_count, 14);
  assert.equal(upSnap.migrations.total, 14);
  assert.equal(upSnap.migrations.pending_count, 0);
  assert.equal(upSnap.migrations.applied.includes("0014_classifier_precision_and_ppe_intake"), true);
  assert.equal(typeof upSnap.dispatch.bot_only_unknown_count, "number");

  const upEvId = randomUUID();
  await db.insertInto("persistence_events").values({
    event_id: upEvId,
    environment: "staging",
    inbox_id: "inbox-m14",
    worker_ref: "worker:m14_pre",
    conversation_id: preConvId,
    dedupe_key: `staging:inbox-m14:m14-up-${upEvId}`,
    envelope: JSON.stringify({ event_id: upEvId }),
  }).execute();
  const upTrace = buildLlmUnderstandingTraceRecord({
    traceId: randomUUID(),
    eventId: upEvId,
    conversationId: preConvId,
    caseId: null,
    environment: "staging",
    mode: "on",
    stage: "initial",
    provider: "ollama",
    model: "qwen3:8b",
    classification: {
      type: "unknown",
      topic: "ppe",
      card_id: null,
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "topic_card_mismatch",
      confidence: 0.91,
    },
    correctionDetected: true,
    applied: false,
    finalOutcome: "veto:topic_card_mismatch",
    errorCode: null,
    latencyMs: 300,
    createdAt: "2027-01-01T21:01:00.000Z",
  });
  await db.transaction().execute(async (trx) => {
    await insertLlmUnderstandingTraceInTx(trx, upTrace);
  });

  // Also verify case_intake_sessions accepts topic='ppe' and 'contract'
  const ppeSessId = randomUUID();
  await db.insertInto("case_intake_sessions").values({
    session_id: ppeSessId,
    case_id: null,
    conversation_id: preConvId,
    environment: "staging",
    topic: "ppe",
    card_id: "INTAKE-PPE-V1",
    mode: "clarify_for_faq",
    resolved_faq_card_id: null,
    initial_text_redacted: "",
    status: "active",
    current_step: 1,
    max_steps: 1,
    last_prompt_event_id: upEvId,
    expires_at: "2027-01-01T21:16:00.000Z",
    created_at: "2027-01-01T21:01:00.000Z",
    updated_at: "2027-01-01T21:01:00.000Z",
  }).execute();

  // 3. Roll back 0014 DOWN -> normalizes ppe/topic_card_mismatch rows safely, 0014 pending, hasPrecisionTraceColumns=false
  await migrateClassifierPrecisionAndPpeIntake(db, "down");
  assert.equal(await hasPrecisionTraceColumns(db), false);
  const downSnap = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    appRoot: REPO_ROOT,
    env: { WORKER_DESK_ENV: "staging" },
  });
  assert.equal(downSnap.migrations.pending.includes("0014_classifier_precision_and_ppe_intake"), true);
  assert.equal(downSnap.migrations.applied_count, 13);

  // 4. Re-apply 0014 UP -> 14/14 applied again cleanly
  await migrateClassifierPrecisionAndPpeIntake(db, "up");
  assert.equal(await hasPrecisionTraceColumns(db), true);
  const reUpSnap = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    appRoot: REPO_ROOT,
    env: { WORKER_DESK_ENV: "staging" },
  });
  assert.equal(reUpSnap.migrations.applied_count, 14);
  assert.equal(reUpSnap.migrations.total, 14);
  assert.equal(reUpSnap.migrations.pending_count, 0);
});
