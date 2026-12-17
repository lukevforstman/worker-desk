// Official Meta WhatsApp Cloud API Outbound Adapter & Runtime Integration Tests (real PostgreSQL 18.7).
// Verifies:
//   1. Migration 0004 up/down/reapply + REVOKE ALL FROM PUBLIC on desk_meta_routes & desk_meta_message_ids
//   2. Blocker 1 (PII / phone-bearing wamid isolation): strict wamid syntax + containsPhoneOrReversiblePhone
//      detector (recipient raw, different fictional phone, grouped digits, base64, hex) + mandatory
//      irreversible keyed-HMAC opaque token (wamid.meta_out_<32hex>) handed to core while raw wamid stays
//      exclusively in protected desk_meta_message_ids (PUBLIC revoked); malformed/control/null 2xx -> 502
//      with zero mapping rows.
//   3. Blocker 2 (end-to-end deadline): timeout covers BOTH headers AND body read; immediate 200 headers
//      followed by delayed body past timeoutMs aborts cleanly, lands in 'unknown' with provider_message_id
//      null, writes zero desk_meta_message_ids rows, and performs zero auto-resend.
//   4. Full WHATSAPP_TRANSPORT=meta HTTP runtime (GET verify challenge, signed POST intake, zero raw/encoded
//      phone or token across all 8 core tables, double-send idempotency, raw-wamid statusSink translation
//      for forward-only sent -> delivered -> read & late failed ignored, approved=false 403 vs approved=true
//      utility template dispatch + delayed-body timeout -> unknown).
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
  containsPhoneOrReversiblePhone,
  createMetaOutboundSender,
  createMetaTemplateSender,
  deriveOpaqueMetaProviderMessageId,
  isOpaqueCoreMetaWamid,
  isSafeCoreMetaWamid,
  isValidMetaWamid,
} from "./meta-outbound.ts";
import {
  ensureMetaRoutesTable,
  getMetaWaId,
  getOpaqueMetaProviderMessageId,
  saveMetaProviderMessageId,
  saveMetaWaRoute,
} from "./meta-store.ts";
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
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-12T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-12T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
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

type MockGraphReply = {
  status: number;
  rawBody?: string;
  json?: unknown;
  /** Delay BEFORE sending response headers. */
  delayMs?: number;
  /** Flush response headers immediately, then delay BEFORE sending the response body. */
  bodyDelayMs?: number;
};

async function startMockGraphServer(
  handler: (req: {
    url: string;
    method: string;
    auth: string | undefined;
    body: Record<string, unknown>;
  }) => Promise<MockGraphReply>,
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
    if (reply.bodyDelayMs) {
      res.flushHeaders();
      await new Promise((r) => setTimeout(r, reply.bodyDelayMs));
      if (res.writableEnded || res.destroyed) return;
    }
    res.end(reply.rawBody !== undefined ? reply.rawBody : JSON.stringify(reply.json ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { baseUrl, server, requests };
}

async function seedPendingReply(conversationId: string, workerRef: string, text: string) {
  assert.ok(db);
  const evId = randomUUID();
  const actId = randomUUID();
  const repId = randomUUID();
  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: conversationId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      automation_state: "human",
      automation_version: 1,
      last_inbound_at: "2026-12-12T12:00:00.000Z",
    })
    .onConflict((oc) => oc.column("conversation_id").doNothing())
    .execute();
  await db
    .insertInto("persistence_events")
    .values({
      event_id: evId,
      environment: "local",
      inbox_id: inbox.inbox_id,
      worker_ref: workerRef,
      conversation_id: conversationId,
      dedupe_key: `local:${inbox.inbox_id}:seed:${evId}`,
      envelope: JSON.stringify({ event_id: evId, kind: "staff_reply_trigger" }),
    })
    .execute();
  await db
    .insertInto("persistence_decisions")
    .values({
      action_id: actId,
      event_id: evId,
      envelope: JSON.stringify({ action_id: actId, event_id: evId, text }),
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
        conversation_id: conversationId,
        case_id: `case-${repId.slice(0, 8)}`,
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
  return { evId, actId, repId };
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

test("Meta Cloud API: Migration 0004 up/down/reapply + REVOKE ALL FROM PUBLIC on both protected tables + transport parser", async () => {
  assert.ok(db);
  await resetDb();

  assert.equal(parseWhatsAppTransport(undefined), "waha");
  assert.equal(parseWhatsAppTransport("waha"), "waha");
  assert.equal(parseWhatsAppTransport("META"), "meta");
  assert.throws(() => parseWhatsAppTransport("invalid_engine"), /Invalid WHATSAPP_TRANSPORT/);

  // Reversible down -> both protected tables gone -> up -> both recreated with PUBLIC revoked
  await migrateMetaCloudRoutes(db, "down");
  const afterDown = await sql<{ routes_exists: boolean; ids_exists: boolean }>`
    SELECT
      to_regclass('public.desk_meta_routes') IS NOT NULL AS routes_exists,
      to_regclass('public.desk_meta_message_ids') IS NOT NULL AS ids_exists
  `.execute(db);
  assert.deepEqual(afterDown.rows[0], { routes_exists: false, ids_exists: false });

  await migrateMetaCloudRoutes(db, "up");
  for (const tbl of ["desk_meta_routes", "desk_meta_message_ids"] as const) {
    const privs = await sql<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }>`
      SELECT
        has_table_privilege('public', ${tbl}, 'SELECT') AS sel,
        has_table_privilege('public', ${tbl}, 'INSERT') AS ins,
        has_table_privilege('public', ${tbl}, 'UPDATE') AS upd,
        has_table_privilege('public', ${tbl}, 'DELETE') AS del
    `.execute(db);
    assert.deepEqual(privs.rows[0], { sel: false, ins: false, upd: false, del: false }, `PUBLIC must be revoked on ${tbl}`);
  }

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

  // Scoped opaque <-> raw provider message ID mapping
  const rawWamid = "wamid.HBgLMTU1NTAwMDAxMDFWAgARGBI5";
  const opaqueId = deriveOpaqueMetaProviderMessageId(rawWamid, WORKER_SALT);
  await saveMetaProviderMessageId(db, {
    environment: "local",
    inboxId: inbox.inbox_id,
    opaqueProviderMessageId: opaqueId,
    rawProviderMessageId: rawWamid,
    replyId: randomUUID(),
    conversationId: "conv-meta-1",
  });
  assert.equal(
    await getOpaqueMetaProviderMessageId(db, {
      environment: "local",
      inboxId: inbox.inbox_id,
      rawProviderMessageId: rawWamid,
    }),
    opaqueId,
  );
  assert.equal(
    await getOpaqueMetaProviderMessageId(db, {
      environment: "staging",
      inboxId: inbox.inbox_id,
      rawProviderMessageId: rawWamid,
    }),
    undefined,
  );
});

test("Meta Cloud API outbound: Blocker 1 (phone-bearing wamid -> opaque HMAC in core, zero PII) & Blocker 2 (delayed body past deadline -> unknown, zero auto-resend)", async () => {
  assert.ok(db);
  await resetDb();

  // --- BLOCKER 1 UNIT MATRIX: raw, different fictional phone, grouped digits, base64, hex ---
  const phoneBearingProbes: Array<[string, string]> = [
    ["recipient raw phone", "wamid.31600000111_raw_phone_leak"],
    ["different fictional phone", "wamid.31699998888_other_phone"],
    ["grouped digits hyphens", "wamid.1555-000-0101"],
    ["grouped digits underscores", "wamid.316_000_00111"],
    ["grouped digits dots", "wamid.316.000.00111"],
    ["grouped digits plus", "wamid.1555+000+0101"],
    ["recipient base64 (Meta shape)", "wamid.HBgLMTU1NTAwMDAxMDFWAgARGBI5"],
    ["recipient base64 offset", "wamid.a-MTU1NTAwMDAxMDE"],
    ["recipient hex even", "wamid.3135353530303030313031"],
    ["recipient hex odd offset", "wamid.f3135353530303030313031"],
  ];
  for (const [label, candidate] of phoneBearingProbes) {
    assert.equal(
      containsPhoneOrReversiblePhone(candidate, "31600000111"),
      true,
      `Expected phone/encoding detector to catch [${label}]: ${candidate}`,
    );
    assert.equal(
      isSafeCoreMetaWamid(candidate, "31600000111"),
      false,
      `Expected core safety gate to reject raw [${label}]: ${candidate}`,
    );
  }
  // Structural bad syntax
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
    "wamid.true_31600000111@c.us_01",
    "wamid.true_31600000111@s.whatsapp.net_01",
    null,
    12345,
  ]) {
    assert.equal(isValidMetaWamid(bad), false, `Expected invalid wamid syntax: ${JSON.stringify(bad)}`);
    assert.equal(isSafeCoreMetaWamid(bad), false);
  }

  let nextMockResponse: MockGraphReply = {
    status: 200,
    json: { messaging_product: "whatsapp", messages: [{ id: "wamid.META_OK_001" }] },
  };
  const mockGraph = await startMockGraphServer(async () => nextMockResponse);

  try {
    const sender = createMetaOutboundSender({
      phoneNumberId: PHONE_NUMBER_ID,
      accessToken: SYNTH_ACCESS_TOKEN,
      providerIdSalt: WORKER_SALT,
      graphApiVersion: "v21.0",
      graphBaseUrl: mockGraph.baseUrl,
      timeoutMs: 80,
      resolveWaId: async () => "31600000111",
      onProviderMessageId: (mapping) => saveMetaProviderMessageId(db!, mapping),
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

    // 1. Valid Graph API 200 response -> accepted with opaque keyed-HMAC token (never raw wamid)
    const expectedOkOpaque = deriveOpaqueMetaProviderMessageId("wamid.META_OK_001", WORKER_SALT);
    assert.equal(isOpaqueCoreMetaWamid(expectedOkOpaque), true);
    assert.equal(isSafeCoreMetaWamid(expectedOkOpaque), true);
    const okRes = await sender(baseReq);
    assert.deepEqual(okRes, { ok: true, provider_message_id: expectedOkOpaque });
    assert.equal(mockGraph.requests[0]?.url, `/v21.0/${PHONE_NUMBER_ID}/messages`);
    assert.equal(mockGraph.requests[0]?.auth, `Bearer ${SYNTH_ACCESS_TOKEN}`);
    assert.deepEqual(mockGraph.requests[0]?.body, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "31600000111",
      type: "text",
      text: { preview_url: false, body: "Synthetic reply body" },
    });

    // 2. BLOCKER 1 LIVE PG PROBES: phone-bearing wamids (different phone, encoded base64/hex, grouped digits)
    //    must NEVER be stored raw in persistence_effects; core gets ONLY irreversible HMAC token; raw stays ONLY in desk_meta_message_ids.
    const livePhoneWamids: Array<[string, string, string]> = [
      ["different fictional phone", "wamid.31699998888_other", "31699998888"],
      ["recipient base64 encoded", "wamid.HBgLMTU1NTAwMDAxMDFWAgARGBI5", "MTU1NTAwMDAxMDE"],
      ["recipient hex encoded", "wamid.3135353530303030313031", "3135353530303030313031"],
      ["grouped digits", "wamid.1555-000-0101", "1555-000-0101"],
    ];
    for (const [label, rawWamid, forbiddenSubstr] of livePhoneWamids) {
      nextMockResponse = { status: 200, json: { messaging_product: "whatsapp", messages: [{ id: rawWamid }] } };
      const { evId } = await seedPendingReply(`conv-b1-${evSlug(label)}`, `worker-b1-${evSlug(label)}`, `Probe: ${label}`);
      const disp = await dispatchPendingReplies(db, sender, { now: () => new Date("2026-12-12T12:01:00.000Z") });
      assert.equal(disp.accepted, 1, label);

      const stored = await db
        .selectFrom("persistence_effects")
        .select(["envelope"])
        .where("event_id", "=", evId)
        .where("kind", "=", "reply")
        .executeTakeFirstOrThrow();
      const env = stored.envelope as Record<string, unknown>;
      const expectedOpaque = deriveOpaqueMetaProviderMessageId(rawWamid, WORKER_SALT);
      assert.equal(env.state, "accepted", label);
      assert.equal(env.provider_message_id, expectedOpaque, label);
      assert.equal(isOpaqueCoreMetaWamid(env.provider_message_id), true, label);
      assert.equal(JSON.stringify(env).includes(forbiddenSubstr), false, `Core leaked ${label} substring`);
      assert.equal(JSON.stringify(env).includes(rawWamid), false, `Core stored raw wamid for ${label}`);
      assert.equal(validateReplyContract(env), true, `${label}: ${JSON.stringify(validateReplyContract.errors)}`);

      // Protected desk_meta_message_ids holds the exact raw -> opaque reverse lookup
      const mapped = await getOpaqueMetaProviderMessageId(db, {
        environment: "local",
        inboxId: inbox.inbox_id,
        rawProviderMessageId: rawWamid,
      });
      assert.equal(mapped, expectedOpaque, `Protected mapping missing for ${label}`);
    }

    // 3. Malformed / null / array / invalid JSON / control-char / blank / JID / missing wamid 2xx -> ok:false 502 (NEVER throws, ZERO mapping rows!)
    const mappingCountBeforeMalformed = (await db.selectFrom("desk_meta_message_ids").selectAll().execute()).length;
    const malformedCases: Array<[string, MockGraphReply]> = [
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
      ["2xx jid-bearing id", { status: 200, json: { messages: [{ id: "wamid.true_31600000111@c.us_01" }] } }],
    ];
    for (const [label, resp] of malformedCases) {
      nextMockResponse = resp;
      const r = await sender(baseReq);
      assert.deepEqual(r, { ok: false, error_code: 502 }, label);
    }
    const mappingCountAfterMalformed = (await db.selectFrom("desk_meta_message_ids").selectAll().execute()).length;
    assert.equal(mappingCountAfterMalformed, mappingCountBeforeMalformed, "Malformed 2xx responses must write 0 mapping rows");

    // 4. Non-2xx Graph API error returns Meta error code (e.g. 131047 24h window expired)
    nextMockResponse = { status: 400, json: { error: { code: 131047, message: "Re-engagement message" } } };
    assert.deepEqual(await sender(baseReq), { ok: false, error_code: 131047 });

    // 4b. Defense-in-depth: direct createMetaTemplateSender call refuses approved:false with 403 (0 network calls)
    const directTplSender = createMetaTemplateSender({
      phoneNumberId: PHONE_NUMBER_ID,
      accessToken: SYNTH_ACCESS_TOKEN,
      providerIdSalt: WORKER_SALT,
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

    // 5a. Pre-header timeout -> throws redacted transport error -> core marks 'unknown', zero auto-resend
    nextMockResponse = { status: 200, delayMs: 250, json: { messages: [{ id: "wamid.TOO_LATE_HEADERS" }] } };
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

    // 5b. BLOCKER 2 PROBE: HTTP 200 headers flushed IMMEDIATELY (t=0), response body delayed 250ms (> timeoutMs=80)!
    //     Must abort across body read, throw redacted transport error, land in 'unknown' with provider_message_id=null,
    //     write ZERO desk_meta_message_ids rows, and perform ZERO auto-resend on subsequent dispatch!
    const mappingCountBeforeDelayedBody = (await db.selectFrom("desk_meta_message_ids").selectAll().execute()).length;
    nextMockResponse = {
      status: 200,
      bodyDelayMs: 250,
      json: { messaging_product: "whatsapp", messages: [{ id: "wamid.DELAYED_BODY_MUST_ABORT" }] },
    };
    const { evId: delayedEvId } = await seedPendingReply("conv-timeout-body-1", "opaque-worker-timeout-body", "Delayed body probe");

    const delayedReport = await dispatchPendingReplies(db, sender, {
      now: () => new Date("2026-12-12T12:02:00.000Z"),
    });
    assert.equal(delayedReport.unknown, 1, "Delayed body past deadline must land in unknown");
    assert.equal(delayedReport.accepted, 0, "Delayed body past deadline must NEVER be accepted");

    const delayedStored = await db
      .selectFrom("persistence_effects")
      .select(["envelope"])
      .where("event_id", "=", delayedEvId)
      .where("kind", "=", "reply")
      .executeTakeFirstOrThrow();
    const delayedEnv = delayedStored.envelope as Record<string, unknown>;
    assert.equal(delayedEnv.state, "unknown");
    assert.equal(delayedEnv.provider_message_id, null);
    assert.equal(validateReplyContract(delayedEnv), true, `Delayed-body envelope violated frozen schema: ${JSON.stringify(validateReplyContract.errors)}`);

    // Wait past the server's 250ms body delay to prove no late write or mapping row ever materializes
    await new Promise((r) => setTimeout(r, 300));
    const mappingCountAfterDelayedBody = (await db.selectFrom("desk_meta_message_ids").selectAll().execute()).length;
    assert.equal(mappingCountAfterDelayedBody, mappingCountBeforeDelayedBody, "Aborted delayed body must write 0 mapping rows");

    // Second dispatch run MUST perform ZERO auto-resend for the 'unknown' reply!
    const graphReqsBeforeSecondDispatch = mockGraph.requests.length;
    const secondRun = await dispatchPendingReplies(db, sender, {
      now: () => new Date("2026-12-12T12:03:00.000Z"),
    });
    assert.equal(secondRun.attempted, 0, "Unknown reply must NEVER be auto-resent");
    assert.equal(mockGraph.requests.length, graphReqsBeforeSecondDispatch, "Zero outbound HTTP calls on unknown reply");
  } finally {
    await new Promise<void>((r) => mockGraph.server.close(() => r()));
  }
});

function evSlug(label: string): string {
  return label.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
}

test("Meta Cloud API full E2E runtime: webhook verify, signed intake, opaque HMAC + zero PII in all 8 core tables, double-send idempotency, raw-wamid statusSink translation, and template guard + delayed-body timeout", async () => {
  assert.ok(db);
  await resetDb();

  let currentNow = new Date("2026-12-12T12:00:00.000Z");
  const RAW_ACK_WAMID = "wamid.31699998888_ack_other"; // different fictional phone
  const RAW_STAFF_WAMID = "wamid.HBgLMTU1NTAwMDAxMDFWAgARGBI5"; // real Meta shape: base64 of recipient 15550000101
  const RAW_TPL_WAMID = "wamid.1555-000-0101_tpl"; // grouped digits
  let textCount = 0;
  let tplCount = 0;
  let delayNextTemplateBody = false;

  const mockGraph = await startMockGraphServer(async (req) => {
    if (req.body.type === "template") {
      tplCount += 1;
      if (delayNextTemplateBody) {
        delayNextTemplateBody = false;
        return {
          status: 200,
          bodyDelayMs: 250,
          json: { messaging_product: "whatsapp", messages: [{ id: "wamid.TPL_DELAYED_BODY_ABORT" }] },
        };
      }
      return {
        status: 200,
        json: { messaging_product: "whatsapp", messages: [{ id: RAW_TPL_WAMID }] },
      };
    }
    textCount += 1;
    const rawId = textCount === 1 ? RAW_ACK_WAMID : RAW_STAFF_WAMID;
    return {
      status: 200,
      json: { messaging_product: "whatsapp", messages: [{ id: rawId }] },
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
    timeoutMs: 80,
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

    // 3. Signed Meta POST -> 200, creates restricted payroll case + protected desk_meta_routes row + ack with opaque HMAC ID
    const okPost = await fetch(`${hookUrl}/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(rawBody) },
      body: rawBody,
    });
    assert.equal(okPost.status, 200);
    await new Promise((r) => setTimeout(r, 80));

    const [payrollCase] = await db.selectFrom("persistence_cases").selectAll().execute();
    assert.ok(payrollCase && payrollCase.queue === "payroll");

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
    const expectedStaffOpaque = deriveOpaqueMetaProviderMessageId(RAW_STAFF_WAMID, WORKER_SALT);
    assert.equal(rep1.reply_id, rep2.reply_id);
    assert.equal(rep1.state, "accepted");
    assert.equal(rep1.provider_message_id, expectedStaffOpaque, "Staff reply must store opaque HMAC token, never raw base64 wamid");
    assert.equal(isOpaqueCoreMetaWamid(rep1.provider_message_id), true);
    assert.equal(rep1.deduplicated, false);
    assert.equal(rep2.deduplicated, true);
    assert.equal(mockGraph.requests.length - callsBeforeStaffReply, 1, "Double-send must call Graph API only once");

    // 5. Forward-only statusSink delivery ticks via signed Meta status webhooks carrying the RAW base64 wamid!
    //    Proves statusSink resolves raw -> opaque via protected desk_meta_message_ids and advances sent -> delivered -> read (late failed ignored).
    const postStatus = async (rawProviderId: string, status: string, tsSec: string, errorCode?: number) => {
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
                      id: rawProviderId,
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

    await postStatus(RAW_STAFF_WAMID, "sent", "1765540900");
    assert.equal((await getOutboxState(rep1.reply_id)).state, "sent");
    await postStatus(RAW_STAFF_WAMID, "delivered", "1765540920");
    assert.equal((await getOutboxState(rep1.reply_id)).state, "delivered");
    await postStatus(RAW_STAFF_WAMID, "read", "1765540940");
    assert.equal((await getOutboxState(rep1.reply_id)).state, "read");
    // Late 'failed' MUST NEVER downgrade 'read'
    await postStatus(RAW_STAFF_WAMID, "failed", "1765540960", 131026);
    const finalStaffEnv = await getOutboxState(rep1.reply_id);
    assert.equal(finalStaffEnv.state, "read");
    assert.equal(finalStaffEnv.provider_message_id, expectedStaffOpaque);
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

    // 7. Approve tpl_followup_en -> dispatches via Graph API even outside 24h window + opaque HMAC ID + frozen schema valid + idempotent!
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
    const expectedTplOpaque = deriveOpaqueMetaProviderMessageId(RAW_TPL_WAMID, WORKER_SALT);
    assert.equal(tpl1.status, 200);
    assert.equal(tpl2.status, 200);
    assert.equal(tpl1.json.state, "accepted");
    assert.equal(tpl1.json.provider_message_id, expectedTplOpaque);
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
    assert.equal(tplOutboxEnv.provider_message_id, expectedTplOpaque);
    assert.equal(
      validateReplyContract(tplOutboxEnv),
      true,
      `Template reply envelope violated frozen schema: ${JSON.stringify(validateReplyContract.errors)}`,
    );

    // 7b. Delayed-body timeout on approved template -> state 'unknown', provider_message_id null, 0 extra mapping rows
    const mappingsBeforeDelayedTpl = (await db.selectFrom("desk_meta_message_ids").selectAll().execute()).length;
    delayNextTemplateBody = true;
    const delayedTpl = await apiReq(deskUrl, `/api/cases/${payrollCase.case_id}/template-replies`, {
      method: "POST",
      cookie: joost,
      body: { template_id: "tpl_followup_en", idempotency_key: `tpl-delayed-${randomUUID()}` },
    });
    assert.equal(delayedTpl.status, 200);
    assert.equal(delayedTpl.json.state, "unknown");
    assert.equal(delayedTpl.json.provider_message_id, null);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(
      (await db.selectFrom("desk_meta_message_ids").selectAll().execute()).length,
      mappingsBeforeDelayedTpl,
      "Delayed-body aborted template must write 0 mapping rows",
    );

    // 8. FULL PII & SECRET ISOLATION PROOF across ALL 8 core tables:
    //    Zero raw recipient phone, zero different fictional phone, zero grouped digits, zero base64/hex phone, zero access token!
    const forbiddenCoreStrings = [
      "15550000101",
      "31699998888",
      "1555-000-0101",
      "MTU1NTAwMDAxMDE",
      "3135353530303030313031",
      RAW_ACK_WAMID,
      RAW_STAFF_WAMID,
      RAW_TPL_WAMID,
      SYNTH_ACCESS_TOKEN,
    ];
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
        for (const forbidden of forbiddenCoreStrings) {
          assert.equal(
            r.row_text.includes(forbidden),
            false,
            `Forbidden PII/raw-wamid/token [${forbidden}] leaked in core table ${table}`,
          );
        }
      }
    }
    assert.equal(tplCount, 2);
  } finally {
    await new Promise<void>((r) => deskServer.close(() => r()));
    await new Promise<void>((r) => webhookServer.close(() => r()));
    await new Promise<void>((r) => mockGraph.server.close(() => r()));
  }
});
