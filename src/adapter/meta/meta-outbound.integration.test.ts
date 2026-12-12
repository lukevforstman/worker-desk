// Official Meta WhatsApp Cloud API Outbound Adapter & Runtime Integration Tests (real PostgreSQL 18.7).
// Verifies:
//   1. Migration 0004 up/down/reapply + REVOKE ALL FROM PUBLIC on desk_meta_routes
//   2. Strict wamid validation, malformed/null/array/control-char 2xx -> retryable 'failed' (never fabricated, never 'unknown'),
//      Graph API non-2xx error codes, and timeout -> 'unknown' (redacted error, no auto-resend)
//   3. Full WHATSAPP_TRANSPORT=meta HTTP runtime (GET verify challenge, signed POST intake, zero raw phone/token in core,
//      staff double-send idempotency, and forward-only statusSink delivery ticks sent -> delivered -> read, late failed ignored)
//   4. Template dispatch guard: approved=false stays hard 403 (0 Graph API calls); approved=true dispatches utility template
//      through Graph API even outside 24h window with frozen reply.schema.json validation + double-send idempotency
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql } from "kysely";
import {
  migrateMetaCloudRoutes,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../../core/persistence/database.ts";
import type { RoutingCard } from "../../core/routing/route.ts";
import { ensureDeskTables } from "../../desk/desk-store.ts";
import { dispatchPendingReplies } from "../../integration/outbound-dispatch.ts";
import { buildMetaTransportRuntime, parseWhatsAppTransport } from "../../vps-start.ts";
import {
  createMetaOutboundSender,
  createMetaTemplateSender,
  isValidMetaWamid,
} from "./meta-outbound.ts";
import { ensureMetaRoutesTable, getMetaWaId, saveMetaWaRoute } from "./meta-store.ts";
import {
  APP_SECRET,
  FIXTURES,
  PHONE_NUMBER_ID,
  WABA,
  WORKER_SALT,
  fixture as metaFixture,
  sign,
} from "./test-support.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const cards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];
const replySchema = JSON.parse(
  readFileSync(new URL("../../../contracts/reply.schema.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateReplyContract = ajv.compile(replySchema);

const SYNTH_ACCESS_TOKEN = "EAAG-SYNTHETIC-META-TOKEN-NEVER-LEAK-99999";
const SYNTH_VERIFY_TOKEN = "synthetic-meta-verify-token-v1";
const inbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class MetaOutboundPostgres extends PostgreSqlContainer {
  createdId?: string;
  constructor() {
    super("postgres:18.7-alpine");
    this.hostConfig.PortBindings = {
      ...this.hostConfig.PortBindings,
      "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }],
    };
    this.withTmpFs({ [dataPath]: "rw,noexec,nosuid,size=256m" }).withAutoCleanup(false).withStartupTimeout(50000);
  }
  protected async containerCreated(id: string) {
    this.createdId = id;
  }
}

async function resetDb() {
  assert.ok(db);
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await migrateTriageTaskDeskV1(db, "up");
  await migrateMetaCloudRoutes(db, "up");
  await ensureDeskTables(db);
  await ensureMetaRoutesTable(db);
  await db.insertInto("persistence_inboxes").values(inbox).execute();
}

async function apiReq(
  baseUrl: string,
  path: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json, cookie: setCookie ? setCookie.split(";")[0] : undefined };
}

async function startMockGraphServer(
  handler: (req: {
    url: string;
    method: string;
    auth: string | undefined;
    body: Record<string, unknown>;
  }) => Promise<{ status: number; rawBody?: string; json?: unknown; delayMs?: number }>,
): Promise<{ baseUrl: string; server: Server; requests: Array<{ url: string; auth: string | undefined; body: Record<string, unknown> }> }> {
  const requests: Array<{ url: string; auth: string | undefined; body: Record<string, unknown> }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
    const entry = { url: req.url ?? "", auth: req.headers.authorization, body };
    requests.push(entry);
    const reply = await handler({ ...entry, method: req.method ?? "POST" });
    if (reply.delayMs) {
      await new Promise((r) => setTimeout(r, reply.delayMs));
    }
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(reply.rawBody !== undefined ? reply.rawBody : JSON.stringify(reply.json ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { baseUrl, server, requests };
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new MetaOutboundPostgres()
    .withDatabase("worker_desk_meta_outbound")
    .withUsername("meta_out_test")
    .withPassword(randomBytes(24).toString("hex"));

  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }

  db = openPersistenceDatabase({
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 6,
  });
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable Meta Cloud outbound PostgreSQL container removed.");
    }
  }
});

test("Meta Cloud API: Migration 0004 up/down/reapply + REVOKE ALL FROM PUBLIC + transport parser", async () => {
  assert.ok(db);
  await resetDb();

  assert.equal(parseWhatsAppTransport(undefined), "waha");
  assert.equal(parseWhatsAppTransport("waha"), "waha");
  assert.equal(parseWhatsAppTransport("META"), "meta");
  assert.throws(() => parseWhatsAppTransport("invalid_engine"), /Invalid WHATSAPP_TRANSPORT/);

  // Reversible down -> gone -> up -> exists with PUBLIC revoked
  await migrateMetaCloudRoutes(db, "down");
  const afterDown = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.desk_meta_routes') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(afterDown.rows[0]?.exists, false);

  await migrateMetaCloudRoutes(db, "up");
  const privs = await sql<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }>`
    SELECT
      has_table_privilege('public', 'desk_meta_routes', 'SELECT') AS sel,
      has_table_privilege('public', 'desk_meta_routes', 'INSERT') AS ins,
      has_table_privilege('public', 'desk_meta_routes', 'UPDATE') AS upd,
      has_table_privilege('public', 'desk_meta_routes', 'DELETE') AS del
  `.execute(db);
  assert.deepEqual(privs.rows[0], { sel: false, ins: false, upd: false, del: false });

  // Scoped route save + lookup; invalid non-digit wa_id rejected
  await saveMetaWaRoute(db, {
    workerRef: "opaque-worker-ref-1",
    environment: "local",
    inboxId: inbox.inbox_id,
    conversationId: "conv-meta-1",
    waId: "31600000111",
  });
  assert.equal(
    await getMetaWaId(db, { workerRef: "opaque-worker-ref-1", environment: "local", inboxId: inbox.inbox_id }),
    "31600000111",
  );
  // Cross-environment lookup returns undefined
  assert.equal(
    await getMetaWaId(db, { workerRef: "opaque-worker-ref-1", environment: "staging", inboxId: inbox.inbox_id }),
    undefined,
  );
  await assert.rejects(
    async () =>
      saveMetaWaRoute(db!, {
        workerRef: "opaque-worker-ref-2",
        environment: "local",
        inboxId: inbox.inbox_id,
        conversationId: "conv-meta-2",
        waId: "+31600000111@c.us",
      }),
    /meta_invalid_wa_id/,
  );
});

test("Meta Cloud API outbound: strict wamid validation, malformed 2xx -> failed (502), non-2xx -> failed, timeout -> unknown", async () => {
  assert.ok(db);
  await resetDb();

  // Unit matrix for strict wamid validation
  assert.equal(isValidMetaWamid("wamid.HBgLMzE2MDAwMDAxMTIVAgARGBI5", "31600000111"), true);
  for (const bad of [
    "",
    "   ",
    "wamid.",
    "wamid.   ",
    "wamid.abc def",
    "wamid.abc\u0000def",
    "wamid.abc\ndef",
    "wamid.abc\u007fdef",
    "HBgLMzE2MDAwMDAxMTI=",
    "wamid.31600000111_raw_phone_leak",
    "wamid.true_31600000111@c.us_01",
    null,
    12345,
  ]) {
    assert.equal(isValidMetaWamid(bad, "31600000111"), false, `Expected invalid wamid: ${JSON.stringify(bad)}`);
  }

  let nextMockResponse: { status: number; rawBody?: string; json?: unknown; delayMs?: number } = {
    status: 200,
    json: { messaging_product: "whatsapp", messages: [{ id: "wamid.META_OK_001" }] },
  };
  const mockGraph = await startMockGraphServer(async () => nextMockResponse);

  try {
    const sender = createMetaOutboundSender({
      phoneNumberId: PHONE_NUMBER_ID,
      accessToken: SYNTH_ACCESS_TOKEN,
      graphApiVersion: "v21.0",
      graphBaseUrl: mockGraph.baseUrl,
      timeoutMs: 80,
      resolveWaId: async () => "31600000111",
    });

    const baseReq = {
      reply_id: randomUUID(),
      idempotency_key: "idem-meta-matrix",
      conversation_id: "conv-matrix",
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "opaque-worker-matrix",
      kind: "human",
      text: "Synthetic reply body",
    };

    // 1. Valid Graph API 200 response -> accepted with exact wamid
    const okRes = await sender(baseReq);
    assert.deepEqual(okRes, { ok: true, provider_message_id: "wamid.META_OK_001" });
    assert.equal(mockGraph.requests[0]?.url, `/v21.0/${PHONE_NUMBER_ID}/messages`);
    assert.equal(mockGraph.requests[0]?.auth, `Bearer ${SYNTH_ACCESS_TOKEN}`);
    assert.deepEqual(mockGraph.requests[0]?.body, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "31600000111",
      type: "text",
      text: { preview_url: false, body: "Synthetic reply body" },
    });

    // 2. Malformed / null / array / invalid JSON / control-char / blank / missing wamid 2xx -> ok:false 502 (NEVER throws!)
    const malformedCases: Array<[string, { status: number; rawBody?: string; json?: unknown }]> = [
      ["2xx JSON null", { status: 200, rawBody: "null" }],
      ["2xx JSON array", { status: 200, rawBody: "[]" }],
      ["2xx JSON string", { status: 200, rawBody: '"ok"' }],
      ["2xx unparseable JSON", { status: 200, rawBody: "<html>ok</html>" }],
      ["2xx missing messages", { status: 200, json: { messaging_product: "whatsapp" } }],
      ["2xx empty messages", { status: 200, json: { messages: [] } }],
      ["2xx blank id", { status: 200, json: { messages: [{ id: "   " }] } }],
      ["2xx control-char id", { status: 200, json: { messages: [{ id: "wamid.\u0007\u001f" }] } }],
      ["2xx whitespace id", { status: 200, json: { messages: [{ id: "wamid.bad id" }] } }],
      ["2xx non-wamid id", { status: 200, json: { messages: [{ id: "3EB0C767D097B7" }] } }],
      ["2xx phone-bearing id", { status: 200, json: { messages: [{ id: "wamid.31600000111_leak" }] } }],
    ];
    for (const [label, resp] of malformedCases) {
      nextMockResponse = resp;
      const r = await sender(baseReq);
      assert.deepEqual(r, { ok: false, error_code: 502 }, label);
    }

    // 3. Non-2xx Graph API error returns Meta error code (e.g. 131047 24h window expired)
    nextMockResponse = { status: 400, json: { error: { code: 131047, message: "Re-engagement message" } } };
    assert.deepEqual(await sender(baseReq), { ok: false, error_code: 131047 });

    // 3b. Defense-in-depth: direct createMetaTemplateSender call refuses approved:false with 403 (0 network calls)
    const directTplSender = createMetaTemplateSender({
      phoneNumberId: PHONE_NUMBER_ID,
      accessToken: SYNTH_ACCESS_TOKEN,
      graphApiVersion: "v21.0",
      graphBaseUrl: mockGraph.baseUrl,
      resolveWaId: async () => "31600000111",
    });
    const reqCountBefore = mockGraph.requests.length;
    const directBlocked = await directTplSender({
      reply_id: randomUUID(),
      idempotency_key: "idem-direct-unapproved",
      conversation_id: "conv-matrix",
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: "opaque-worker-matrix",
      template_name: "worker_case_followup_en",
      language: "en",
      category: "utility",
      approved: false,
    });
    assert.deepEqual(directBlocked, { ok: false, error_code: 403 });
    assert.equal(mockGraph.requests.length, reqCountBefore);

    // 4. Timeout -> throws redacted transport error (zero token or phone leak) -> core marks 'unknown'
    nextMockResponse = { status: 200, delayMs: 250, json: { messages: [{ id: "wamid.TOO_LATE" }] } };
    await assert.rejects(
      async () => sender(baseReq),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "meta_outbound_transport_error");
        assert.equal(err.message.includes(SYNTH_ACCESS_TOKEN), false);
        assert.equal(err.message.includes("31600000111"), false);
        return true;
      },
    );

    // Prove timeout lands in 'unknown' via dispatchPendingReplies on real PostgreSQL (no auto-resend)
    const evId = randomUUID();
    const actId = randomUUID();
    const repId = randomUUID();
    await db
      .insertInto("persistence_conversations")
      .values({
        conversation_id: "conv-timeout-1",
        environment: "local",
        inbox_id: inbox.inbox_id,
        worker_ref: "opaque-worker-timeout",
        automation_state: "human",
        automation_version: 1,
        last_inbound_at: "2026-12-12T12:00:00.000Z",
      })
      .execute();
    await db
      .insertInto("persistence_events")
      .values({
        event_id: evId,
        environment: "local",
        inbox_id: inbox.inbox_id,
        worker_ref: "opaque-worker-timeout",
        conversation_id: "conv-timeout-1",
        dedupe_key: `local:${inbox.inbox_id}:timeout:${evId}`,
        envelope: JSON.stringify({ event_id: evId, kind: "staff_reply_trigger" }),
      })
      .execute();
    await db
      .insertInto("persistence_decisions")
      .values({
        action_id: actId,
        event_id: evId,
        envelope: JSON.stringify({ action_id: actId, event_id: evId, text: "Checking now" }),
      })
      .execute();
    await db
      .insertInto("persistence_effects")
      .values({
        event_id: evId,
        action_id: actId,
        kind: "reply",
        effect_id: repId,
        idempotency_key: `staff_reply:${repId}`,
        envelope: JSON.stringify({
          reply_id: repId,
          idempotency_key: `staff_reply:${repId}`,
          conversation_id: "conv-timeout-1",
          case_id: "case-timeout-1",
          kind: "human",
          faq: null,
          actor: "staff-joost",
          state: "pending",
          provider_message_id: null,
          history: [{ state: "pending", source: "staff", at: "2026-12-12T12:00:00.000Z" }],
          created_at: "2026-12-12T12:00:00.000Z",
        }),
      })
      .execute();

    const report = await dispatchPendingReplies(db, sender, {
      now: () => new Date("2026-12-12T12:01:00.000Z"),
    });
    assert.equal(report.unknown, 1);
    const stored = await db
      .selectFrom("persistence_effects")
      .select(["envelope"])
      .where("event_id", "=", evId)
      .where("kind", "=", "reply")
      .executeTakeFirstOrThrow();
    const env = stored.envelope as Record<string, unknown>;
    assert.equal(env.state, "unknown");
    assert.equal(env.provider_message_id, null);
    assert.equal(validateReplyContract(env), true, `Reply envelope violated frozen schema: ${JSON.stringify(validateReplyContract.errors)}`);
  } finally {
    await new Promise<void>((r) => mockGraph.server.close(() => r()));
  }
});

test("Meta Cloud API full E2E runtime: webhook verify, signed intake, PII isolation, double-send idempotency, forward-only status ticks, and template guard", async () => {
  assert.ok(db);
  await resetDb();

  let currentNow = new Date("2026-12-12T12:00:00.000Z");
  let wamidCounter = 0;
  const mockGraph = await startMockGraphServer(async (req) => {
    wamidCounter += 1;
    if (req.body.type === "template") {
      return {
        status: 200,
        json: { messaging_product: "whatsapp", messages: [{ id: `wamid.META_TPL_${wamidCounter}` }] },
      };
    }
    return {
      status: 200,
      json: { messaging_product: "whatsapp", messages: [{ id: `wamid.META_TXT_${wamidCounter}` }] },
    };
  });

  const { deskServer, webhookServer } = buildMetaTransportRuntime({
    db,
    cards,
    environment: "local",
    inboxId: inbox.inbox_id,
    wabaId: WABA,
    phoneNumberId: PHONE_NUMBER_ID,
    appSecret: APP_SECRET,
    verifyToken: SYNTH_VERIFY_TOKEN,
    accessToken: SYNTH_ACCESS_TOKEN,
    workerRefSalt: WORKER_SALT,
    graphApiVersion: "v21.0",
    graphBaseUrl: mockGraph.baseUrl,
    webhookPath: "/webhooks/whatsapp",
    now: () => currentNow,
  });

  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => webhookServer.listen(0, "127.0.0.1", r));
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;
  const hookUrl = `http://127.0.0.1:${(webhookServer.address() as AddressInfo).port}`;

  try {
    // 1. GET webhook verification challenge (bad token 403, valid token 200 echoing challenge)
    const badVerify = await fetch(
      `${hookUrl}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=ch-123`,
    );
    assert.equal(badVerify.status, 403);
    const okVerify = await fetch(
      `${hookUrl}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${SYNTH_VERIFY_TOKEN}&hub.challenge=ch-123`,
    );
    assert.equal(okVerify.status, 200);
    assert.equal(await okVerify.text(), "ch-123");

    // 2. Bad HMAC POST -> 401 and zero routes/cases created
    const inboundPayload = metaFixture(FIXTURES.missingHours);
    const rawBody = Buffer.from(JSON.stringify(inboundPayload), "utf8");
    const badPost = await fetch(`${hookUrl}/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=deadbeef" },
      body: rawBody,
    });
    assert.equal(badPost.status, 401);
    assert.equal((await db.selectFrom("desk_meta_routes").selectAll().execute()).length, 0);

    // 3. Signed Meta POST -> 200, creates restricted payroll case + protected desk_meta_routes row
    const okPost = await fetch(`${hookUrl}/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(rawBody) },
      body: rawBody,
    });
    assert.equal(okPost.status, 200);
    // Allow background ack dispatch to settle
    await new Promise((r) => setTimeout(r, 80));

    const [payrollCase] = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.ok(payrollCase && payrollCase.queue === "payroll");

    // Protected route holds wa_id "15550000101" scoped to opaque worker_ref
    const routeWaId = await getMetaWaId(db, {
      workerRef: payrollCase.worker_ref,
      environment: "local",
      inboxId: inbox.inbox_id,
    });
    assert.equal(routeWaId, "15550000101");

    // 4. Staff login, claim case, and send staff reply TWICE with same idempotency_key (double-send protection)
    const joost = (await apiReq(deskUrl, "/api/auth/login", { method: "POST", body: { username: "joost", password: "joost" } })).cookie!;
    assert.equal(
      (await apiReq(deskUrl, `/api/cases/${payrollCase.case_id}/claim`, {
        method: "POST",
        cookie: joost,
        body: { expected_version: 0 },
      })).status,
      200,
    );

    const callsBeforeStaffReply = mockGraph.requests.length;
    const idemKey = `meta-idem-${randomUUID()}`;
    const r1 = await apiReq(deskUrl, `/api/cases/${payrollCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "We are reviewing your missing hours now.", idempotency_key: idemKey },
    });
    const r2 = await apiReq(deskUrl, `/api/cases/${payrollCase.case_id}/replies`, {
      method: "POST",
      cookie: joost,
      body: { body: "We are reviewing your missing hours now.", idempotency_key: idemKey },
    });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const rep1 = r1.json.reply as { reply_id: string; state: string; provider_message_id: string; deduplicated: boolean };
    const rep2 = r2.json.reply as { reply_id: string; state: string; provider_message_id: string; deduplicated: boolean };
    assert.equal(rep1.reply_id, rep2.reply_id);
    assert.equal(rep1.state, "accepted");
    assert.ok(rep1.provider_message_id.startsWith("wamid.META_TXT_"));
    assert.equal(rep1.deduplicated, false);
    assert.equal(rep2.deduplicated, true);
    assert.equal(mockGraph.requests.length - callsBeforeStaffReply, 1, "Double-send must call Graph API only once");

    // 5. Forward-only statusSink delivery ticks via signed Meta status webhooks (sent -> delivered -> read; late failed ignored)
    const postStatus = async (status: string, tsSec: string, errorCode?: number) => {
      const payload = {
        object: "whatsapp_business_account",
        entry: [
          {
            id: WABA,
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { display_phone_number: "15550000999", phone_number_id: PHONE_NUMBER_ID },
                  statuses: [
                    {
                      id: rep1.provider_message_id,
                      status,
                      timestamp: tsSec,
                      recipient_id: "15550000101",
                      ...(errorCode ? { errors: [{ code: errorCode, title: "Late failure" }] } : {}),
                    },
                  ],
                },
              },
            ],
          },
        ],
      };
      const bytes = Buffer.from(JSON.stringify(payload), "utf8");
      const res = await fetch(`${hookUrl}/webhooks/whatsapp`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": sign(bytes) },
        body: bytes,
      });
      assert.equal(res.status, 200);
    };

    const getOutboxState = async (replyId: string) => {
      const row = await db!
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("effect_id", "=", replyId)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow();
      return row.envelope as Record<string, unknown>;
    };

    await postStatus("sent", "1765540900");
    assert.equal((await getOutboxState(rep1.reply_id)).state, "sent");
    await postStatus("delivered", "1765540920");
    assert.equal((await getOutboxState(rep1.reply_id)).state, "delivered");
    await postStatus("read", "1765540940");
    assert.equal((await getOutboxState(rep1.reply_id)).state, "read");
    // Late 'failed' MUST NEVER downgrade 'read'
    await postStatus("failed", "1765540960", 131026);
    const finalStaffEnv = await getOutboxState(rep1.reply_id);
    assert.equal(finalStaffEnv.state, "read");
    assert.equal(validateReplyContract(finalStaffEnv), true);

    // 6. Template guard: approved=false stays hard 403 (0 Graph API calls)
    currentNow = new Date("2026-12-13T14:00:00.000Z"); // >24h later -> window closed
    const callsBeforeUnapproved = mockGraph.requests.length;
    const unapprovedRes = await apiReq(deskUrl, `/api/cases/${payrollCase.case_id}/template-replies`, {
      method: "POST",
      cookie: joost,
      body: { template_id: "tpl_followup_en" },
    });
    assert.equal(unapprovedRes.status, 403);
    assert.equal(unapprovedRes.json.error, "template_unapproved");
    assert.equal(mockGraph.requests.length, callsBeforeUnapproved, "Unapproved template must never call Graph API");

    // 7. Approve tpl_followup_en -> dispatches via Graph API even outside 24h window + frozen schema valid + idempotent!
    await db
      .updateTable("whatsapp_templates")
      .set({ approved: true, approved_by: "luke" })
      .where("template_id", "=", "tpl_followup_en")
      .execute();

    const tplIdemKey = `tpl-idem-${randomUUID()}`;
    const tpl1 = await apiReq(deskUrl, `/api/cases/${payrollCase.case_id}/template-replies`, {
      method: "POST",
      cookie: joost,
      body: { template_id: "tpl_followup_en", idempotency_key: tplIdemKey },
    });
    const tpl2 = await apiReq(deskUrl, `/api/cases/${payrollCase.case_id}/template-replies`, {
      method: "POST",
      cookie: joost,
      body: { template_id: "tpl_followup_en", idempotency_key: tplIdemKey },
    });
    assert.equal(tpl1.status, 200);
    assert.equal(tpl2.status, 200);
    assert.equal(tpl1.json.state, "accepted");
    assert.equal(tpl1.json.reply_id, tpl2.json.reply_id);
    assert.equal(tpl1.json.deduplicated, false);
    assert.equal(tpl2.json.deduplicated, true);
    assert.equal(mockGraph.requests.length - callsBeforeUnapproved, 1, "Approved template double-send must call Graph API once");
    assert.deepEqual(mockGraph.requests[mockGraph.requests.length - 1]?.body, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "15550000101",
      type: "template",
      template: { name: "worker_case_followup_en", language: { code: "en" } },
    });

    const tplOutboxEnv = await getOutboxState(String(tpl1.json.reply_id));
    assert.equal(tplOutboxEnv.kind, "follow_up");
    assert.equal(tplOutboxEnv.state, "accepted");
    assert.equal(
      validateReplyContract(tplOutboxEnv),
      true,
      `Template reply envelope violated frozen schema: ${JSON.stringify(validateReplyContract.errors)}`,
    );

    // 8. PII & Secret Isolation Proof: raw phone "15550000101" and access token MUST NEVER appear in any core table!
    const coreTables = [
      "persistence_events",
      "persistence_conversations",
      "persistence_decisions",
      "persistence_effects",
      "persistence_cases",
      "persistence_audit_log",
      "case_events",
      "desk_staff_replies",
    ];
    for (const table of coreTables) {
      const dump = await sql<{ row_text: string }>`
        SELECT row_to_json(t)::text AS row_text FROM ${sql.table(table)} t
      `.execute(db);
      for (const r of dump.rows) {
        assert.equal(r.row_text.includes("15550000101"), false, `Raw phone leaked in ${table}`);
        assert.equal(r.row_text.includes(SYNTH_ACCESS_TOKEN), false, `Access token leaked in ${table}`);
      }
    }
  } finally {
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => webhookServer.close(() => r()));
    await new Promise<void>((r) => mockGraph.server.close(() => r()));
  }
});
