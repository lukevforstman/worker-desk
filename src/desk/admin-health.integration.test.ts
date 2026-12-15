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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  migrateFaqCards,
  migrateMetaCloudRoutes,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTelegramRoutes,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import { createDeskServer } from "./desk-server.ts";
import { ensureDeskTables, loadDeskAdminCredentials, STAFF_DIRECTORY } from "./desk-store.ts";

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

const TEST_ADMIN_USER = "ops-admin-test";
const TEST_ADMIN_PASS = "SynthAdminPass-99!";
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
    env: {}, // Explicitly unset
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
    const joost = await loginCookie(baseUrl, "joost", "joost");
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
        url_host: "desk.2-24-145-11.sslip.io",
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
    const joost = await loginCookie(baseUrl, "joost", "joost");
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
      recent_errors: { failed_outbox_count: number; unknown_outbox_count: number };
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
    assert.equal(health.migrations.pending_count, 0);
    assert.equal(health.bot.status, "on");
    assert.equal(health.faq_sync.table_present, true);
    assert.equal(health.faq_sync.by_environment.local, 4);
    assert.equal(health.faq_sync.by_environment.staging, 0);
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
    assert.equal(gridEn.includes("desk.2-24-145-11.sslip.io/webhooks/telegram"), true);
    assert.equal(gridEn.includes("6 / 6"), true);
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
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(fakeAppRoot, { recursive: true, force: true });
  }
});
