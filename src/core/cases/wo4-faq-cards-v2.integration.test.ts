// WO-4 Real PostgreSQL Integration Tests — Migration 0009 (FAQ cards v2), staggered future review_by,
// expiry warning state in admin & moderator desk, expired card -> human case + notice, D1 FAQ-WELCOME,
// D3 English-only, D4 unsupported promises removed, eval card set = live DB set, synthetic sign-off gate.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql, type Kysely } from "kysely";
import type { MetaAdapterConfig } from "../../adapter/meta/config.ts";
import { collectAdminHealthSnapshot } from "../../desk/admin-health.ts";
import { createDeskServer } from "../../desk/desk-server.ts";
import { ensureDeskTables } from "../../desk/desk-store.ts";
import { dispatchPendingReplies, type OutboundSendRequest } from "../../integration/outbound-dispatch.ts";
import { createStage1MetaIngress } from "../../integration/stage1-pipeline.ts";
import {
  migrateCleanSyntheticFaqPrefix,
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  migrateMetaCloudRoutes,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTelegramRoutes,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../persistence/database.ts";
import {
  ENGLISH_ONLY_NOTICE_TEXT,
  FAQ_WELCOME_CARD_TEXT,
  NEW_CASE_NOTICE_TEXT,
} from "../policy/policy-engine.ts";
import { setAutomationEnabled } from "./controls.ts";
import {
  FaqStoreError,
  importFaqCardsJson,
  listFaqCards,
  listRoutingFaqCards,
  updateFaqCard,
  validateFaqGdpr,
  type FaqCardContract,
} from "./faq-store.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const faqCardSchema = JSON.parse(
  readFileSync(new URL("../../../contracts/faq-card.schema.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateFaqCardSchema = ajv.compile(faqCardSchema);

const metaConfig: MetaAdapterConfig = {
  environment: "staging",
  appSecret: "synth-wo4-meta-secret",
  workerRefSalt: "synth-wo4-meta-salt",
  wabaAllowlist: ["900000000000001"],
  inboxes: [{ phoneNumberId: "900000000000002", inboxId: "inbox-wo4-staging" }],
  stagingBsuidAllowlist: ["BSUID-WO4-1", "BSUID-WO4-2", "BSUID-WO4-3", "BSUID-WO4-4", "BSUID-WO4-5"],
};

let container: StartedPostgreSqlContainer | undefined;
let db: Kysely<PersistenceDatabase>;

class Wo4Postgres extends PostgreSqlContainer {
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

function signedMeta(payload: unknown): { rawBody: Buffer; signatureHeader: string } {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  const digest = createHmac("sha256", metaConfig.appSecret).update(rawBody).digest("hex");
  return { rawBody, signatureHeader: `sha256=${digest}` };
}

function makeTextPayload(wamid: string, bsuid: string, body: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "900000000000001",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "31600000000",
                phone_number_id: "900000000000002",
              },
              contacts: [{ user_id: bsuid, profile: { name: "Synthetic Worker" } }],
              messages: [
                {
                  id: wamid,
                  from: "31600000099",
                  from_user_id: bsuid,
                  timestamp: "1766750400",
                  type: "text",
                  text: { body },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function resetDb(apply0009 = true): Promise<void> {
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await migrateTriageTaskDeskV1(db, "up");
  await migrateMetaCloudRoutes(db, "up");
  await migrateFaqCards(db, "up");
  await migrateTelegramRoutes(db, "up");
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  if (apply0009) {
    await migrateFaqCardsV2(db, "up");
  }
  await ensureDeskTables(db);
  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: "inbox-wo4-staging",
      provider_account_id: "900000000000001",
      phone_number_id: "900000000000002",
    })
    .execute();
  await setAutomationEnabled(db, {
    environment: "staging",
    automation_enabled: true,
    expected_version: 0,
    actor: "staff-joost",
    at: "2026-12-26T11:50:00.000Z",
  });
}

async function loginAs(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new Wo4Postgres()
    .withDatabase("worker_desk_wo4")
    .withUsername("wo4_fixture")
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
      console.log("Disposable WO-4 PostgreSQL container removed.");
    }
  }
});

test("WO-4 PG 1, 3, 4: Migration 0009 idempotent + reversible, removes unsupported promises in v2, seeds FAQ-WELCOME, staggers review_by < 2027-03-08, preserves local", async () => {
  await resetDb(false); // 0001..0008
  const baseNow = new Date("2026-12-26T12:00:00.000Z");

  const before = await listFaqCards(db, "staging", { now: baseNow });
  assert.equal(before.total_count, 34);
  const localBefore = await listFaqCards(db, "local", { now: baseNow });
  assert.equal(localBefore.total_count, 4);

  // Apply 0009 up
  await migrateFaqCardsV2(db, "up");
  const after = await listFaqCards(db, "staging", { now: baseNow });
  assert.equal(after.total_count, 35, "34 v2 staging cards + 1 FAQ-WELCOME");
  assert.equal(after.servable_count, 35);
  assert.equal(after.conflicts.length, 0);

  // Idempotent re-run of 0009 up
  await migrateFaqCardsV2(db, "up");
  const reapplied = await listFaqCards(db, "staging", { now: baseNow });
  assert.equal(reapplied.total_count, 35);
  assert.equal(reapplied.servable_count, 35);

  // Every card valid under frozen schema + GDPR + synthetic:true + future staggered review_by < 2027-03-08
  const reviewDates = new Set<string>();
  for (const c of after.cards) {
    assert.equal(c.environment, "staging");
    assert.equal(c.status, "approved");
    assert.equal(c.synthetic, true);
    assert.ok(c.review_by > "2026-12-26" && c.review_by < "2027-03-08", `Bad review_by ${c.review_by} on ${c.card_id}/${c.locale}`);
    reviewDates.add(c.review_by);

    const contractPayload: FaqCardContract = {
      card_id: c.card_id,
      sup_id: c.sup_id,
      intent: c.intent,
      version: c.version,
      locale: c.locale,
      status: c.status,
      environment: c.environment,
      text: c.text,
      aliases: c.aliases,
      policy_owner: c.policy_owner,
      approved_by: c.approved_by,
      source_ref: c.source_ref,
      effective_from: c.effective_from,
      review_by: c.review_by,
      fallback_queue: c.fallback_queue,
      synthetic: c.synthetic,
    };
    assert.equal(validateFaqCardSchema(contractPayload), true, `${c.card_id}/${c.locale}: ${JSON.stringify(validateFaqCardSchema.errors)}`);
    validateFaqGdpr(c);

    // Unsupported promises MUST NOT exist in any current card
    assert.equal(c.text.includes("Shall I ask them to confirm for your job?"), false);
    assert.equal(c.text.includes("I can ask a colleague to check"), false);
  }
  assert.ok(reviewDates.size >= 8, `Expected staggered review_by dates across topics, got ${reviewDates.size}`);

  // FAQ-WELCOME exact D1 disclosure + zero BSN
  const welcome = after.cards.find((c) => c.card_id === "FAQ-WELCOME" && c.locale === "en");
  assert.ok(welcome);
  assert.equal(welcome.intent, "welcome");
  assert.equal(welcome.text, FAQ_WELCOME_CARD_TEXT);
  assert.equal(/\bbsn\b/i.test(welcome.text), false);

  // Version 1 preserved in history (never overwritten in place)
  const firstDayEn = after.cards.find((c) => c.card_id === "FAQ-FIRST-DAY" && c.locale === "en")!;
  assert.equal(firstDayEn.version, 2);
  assert.equal(firstDayEn.history_count, 2);

  // Reversible down restores exact 34 v1 staging cards and leaves local untouched
  await migrateFaqCardsV2(db, "down");
  const afterDown = await listFaqCards(db, "staging", { now: baseNow });
  assert.equal(afterDown.total_count, 34);
  assert.equal(afterDown.servable_count, 34);
  assert.equal(afterDown.cards.some((c) => c.card_id === "FAQ-WELCOME"), false);
  assert.equal(afterDown.cards.every((c) => c.version === 1), true);
  assert.equal((await listFaqCards(db, "local", { now: baseNow })).total_count, 4);

  // Reapply up
  await migrateFaqCardsV2(db, "up");
  assert.equal((await listFaqCards(db, "staging", { now: baseNow })).total_count, 35);
});

test("WO-4 PG 2: expiry warning visible in admin health & moderator Desk before expiry; expired card never served -> human case + notice", async () => {
  await resetDb(true);

  // A. On 2027-01-20 (within 30 days of 2027-02-01..2027-02-18 cards): expiring_within_30d > 0, expired === 0
  const warnNow = new Date("2027-01-20T12:00:00.000Z");
  const adminWarn = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    now: () => warnNow,
    env: { TELEGRAM_ENABLED: "false", WHATSAPP_TRANSPORT: "waha" },
    probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "waha_demo_only" }),
  });
  assert.ok(adminWarn.faq_sync.expiring_within_30d_count > 0, "Admin health must report cards expiring within 30 days");
  assert.equal(adminWarn.faq_sync.expired_cards_count, 0);
  assert.equal(adminWarn.faq_sync.synthetic_cards_count, 35);

  const deskWarn = await listFaqCards(db, "staging", { now: warnNow });
  assert.ok(deskWarn.expiring_soon_count > 0, "Moderator /api/faqs must report expiring_soon_count");
  assert.equal(deskWarn.expired_count, 0);
  assert.equal(deskWarn.cards.find((c) => c.card_id === "FAQ-WELCOME")?.expiry_status, "expiring_soon");

  // B. Verify admin.js renders expiry warning in EN and NL (read-only GET only)
  const adminJs = readFileSync(new URL("../../../desk/admin/admin.js", import.meta.url), "utf8");
  const els = new Map<string, { textContent: string; innerHTML: string; hidden: boolean; dataset: Record<string, string>; onclick?: () => void; setAttribute: () => void }>();
  const mk = (dataset: Record<string, string> = {}) => ({ textContent: "", innerHTML: "", hidden: false, dataset, setAttribute() {} });
  const getEl = (s: string) => { if (!els.has(s)) els.set(s, mk()); return els.get(s)!; };
  const pending: Array<Promise<unknown>> = [];
  vm.runInNewContext(adminJs, {
    document: { documentElement: { lang: "en" }, querySelector: getEl, querySelectorAll: () => [] },
    fetch: () => {
      const p = Promise.resolve({ ok: true, status: 200, json: async () => adminWarn });
      pending.push(p);
      return p;
    },
    Date, Promise, Number, String, Boolean, Math, Error,
  });
  await Promise.all(pending);
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(getEl("#admGrid").innerHTML.includes("Expiring within 30 days"), "Admin UI must show 30-day expiry warning row");

  // C. On 2027-02-06: FAQ-WELCOME (review_by 2027-02-01) and FAQ-PAY-DAY (review_by 2027-02-05) are EXPIRED!
  //    They MUST NOT be served by routing or /api/faqs/serve -> open human case + worker notice!
  const expiredNow = new Date("2027-02-06T12:00:00.000Z");
  const adminExp = await collectAdminHealthSnapshot({
    db,
    environment: "staging",
    now: () => expiredNow,
    env: { TELEGRAM_ENABLED: "false", WHATSAPP_TRANSPORT: "waha" },
    probeLocalHealth: async () => ({ ok: true, http_status: 200, adapter: "waha_demo_only" }),
  });
  assert.equal(adminExp.faq_sync.expired_cards_count, 5, "FAQ-WELCOME (1) + FAQ-PAY-DAY (4) must be counted as expired");
  assert.equal(adminExp.faq_sync.servable_cards, 30);

  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: () => expiredNow,
  });
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO4-EXP-1", "BSUID-WO4-1", "when do we get paid"))),
    { status: 200, outcome: "processed" },
  );
  const cases = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.equal(cases.length, 1, "Expired FAQ card must open a human case instead of serving");
  assert.equal(cases[0]!.queue, "payroll");

  const sent: OutboundSendRequest[] = [];
  const disp = await dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: "wamid.WO4-EXP-OUT-1" };
    },
    { now: () => expiredNow },
  );
  assert.equal(disp.accepted, 1);
  assert.equal(sent[0]!.kind, "acknowledgment");
  assert.equal(sent[0]!.text, NEW_CASE_NOTICE_TEXT);
});

test("WO-4 PG 4, 5, 6, 7: FAQ-WELCOME serves EN greeting, non-EN opens human + English-only notice, conflict fails closed, eval IDs match live DB, policy sign-off blocks non-synthetic/unapproved", async () => {
  await resetDb(true);
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");

  // 1. Live staging DB cards cover 100% of eval rows' answer:FAQ-* card IDs (zero 7-card drift)
  const liveCards = await listRoutingFaqCards(db, "staging");
  const liveEnglishIds = new Set(liveCards.filter((c) => c.locale === "en" && c.status === "approved").map((c) => c.card_id));
  const evalJson = JSON.parse(
    readFileSync(new URL("../ai/qwen-eval-rows.json", import.meta.url), "utf8"),
  ) as { cards?: unknown; rows: Array<{ id: string; accept: string[] }> };
  assert.equal("cards" in evalJson, false);
  for (const row of evalJson.rows) {
    for (const acc of row.accept) {
      if (acc.startsWith("answer:")) {
        const cid = acc.slice("answer:".length);
        assert.equal(liveEnglishIds.has(cid), true, `Eval row ${row.id} card ${cid} missing from live staging DB`);
      }
    }
  }

  // 2. Everyday aliases & FAQ-WELCOME serve in English; non-English goes to human + exact English-only notice
  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: [],
    loadCards: (env) => listRoutingFaqCards(db, env),
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO4-WEL-1", "BSUID-WO4-1", "hello"))),
    { status: 200, outcome: "processed" },
  );
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO4-PAY-1", "BSUID-WO4-2", "when do we get paid"))),
    { status: 200, outcome: "processed" },
  );
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO4-NL-1", "BSUID-WO4-3", "Wanneer krijg ik mijn salaris?"))),
    { status: 200, outcome: "processed" },
  );

  const sentByKey = new Map<string, OutboundSendRequest>();
  let seq = 0;
  const disp = await dispatchPendingReplies(
    db,
    async (req) => {
      sentByKey.set(req.idempotency_key, req);
      return { ok: true, provider_message_id: `wamid.WO4-OUT-${++seq}` };
    },
    { now: fixedNow },
  );
  assert.equal(disp.accepted, 3);
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO4-WEL-1:faq")?.text, FAQ_WELCOME_CARD_TEXT);
  assert.ok(sentByKey.get("staging:900000000000002:wamid.WO4-PAY-1:faq")?.text.includes("every week or every four weeks"));
  assert.equal(sentByKey.get("staging:900000000000002:wamid.WO4-NL-1:acknowledgment")?.text, ENGLISH_ONLY_NOTICE_TEXT);

  // 3. Conflict / duplicate approved cards fail closed to human case + notice
  await importFaqCardsJson(db, {
    environment: "staging",
    actor: "staff-joost",
    rawJson: [
      {
        card_id: "FAQ-PAY-DAY-DUP",
        sup_id: "SUP-01",
        intent: "pay_day",
        version: 1,
        locale: "en",
        status: "draft",
        environment: "staging",
        text: "Conflicting pay day wording for duplicate guard probe.",
        aliases: ["when do we get paid"],
        policy_owner: "SYNTH-OWNER-PAYROLL",
        approved_by: null,
        source_ref: "wo-4-conflict-probe (synthetic)",
        effective_from: "2026-12-08",
        review_by: "2027-02-05",
        fallback_queue: "payroll",
        synthetic: true,
      },
    ],
  });
  // Trying to approve a conflicting second card via editor is blocked by conflict guard
  await assert.rejects(
    updateFaqCard(db, {
      environment: "staging",
      card_id: "FAQ-PAY-DAY-DUP",
      locale: "en",
      actor: "staff-joost",
      status: "approved",
      policy_owner: "SYNTH-OWNER-PAYROLL",
      approved_by: "SYNTH-OWNER-PAYROLL",
    }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "faq_conflict" && err.httpStatus === 409,
  );

  // Trying to approve a draft card WITHOUT policy_owner/approved_by is blocked by policy sign-off gate
  await assert.rejects(
    updateFaqCard(db, {
      environment: "staging",
      card_id: "FAQ-PAY-DAY-DUP",
      locale: "en",
      actor: "staff-joost",
      status: "approved",
      policy_owner: "",
      approved_by: "",
    }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "approval_metadata_required" && err.httpStatus === 400,
  );

  // Force a direct DB conflict pair -> live routing MUST fail closed to human case (never auto-pick)
  await sql`
    UPDATE faq_cards
    SET status = 'approved', approved_by = 'SYNTH-OWNER-PAYROLL'
    WHERE environment = 'staging' AND card_id = 'FAQ-PAY-DAY-DUP' AND locale = 'en'
  `.execute(db);

  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO4-CONF-1", "BSUID-WO4-4", "when do we get paid"))),
    { status: 200, outcome: "processed" },
  );
  const casesAfterConflict = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.equal(casesAfterConflict.length, 2, "Conflicting approved cards must fail closed to human case (1 NL + 1 conflict)");

  // 4. Desk HTTP /api/faqs exposes synthetic=true + expiry_status on every card
  const deskServer = createDeskServer({
    db,
    environment: "staging",
    inboxId: "inbox-wo4-staging",
    now: fixedNow,
    env: { DESK_STAFF_PASSWORD_JOOST: "synth-wo4-joost-pass" },
  });
  await new Promise<void>((r) => deskServer.listen(0, "127.0.0.1", r));
  const deskUrl = `http://127.0.0.1:${(deskServer.address() as AddressInfo).port}`;
  try {
    const cookie = await loginAs(deskUrl, "joost", "synth-wo4-joost-pass");
    const res = await fetch(`${deskUrl}/api/faqs`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      expiring_soon_count: number;
      expired_count: number;
      conflicts: unknown[];
      cards: Array<{ synthetic: boolean; expiry_status: string }>;
    };
    assert.equal(body.conflicts.length, 1);
    assert.equal(body.cards.every((c) => c.synthetic === true), true);
    assert.equal(body.cards.every((c) => typeof c.expiry_status === "string"), true);
  } finally {
    await new Promise<void>((r) => deskServer.close(() => r()));
  }
});

test("SPEC-003-3C-A PG: Migration 0012 is idempotent & reversible and removes literal [SYNTHETIC] from current approved cards while keeping synthetic=true and v2 history", async () => {
  await resetDb(true); // 0001..0009

  const preClean = await sql<{ card_id: string; locale: string }>`
    SELECT card_id, locale
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND status = 'approved'
      AND text ILIKE '%[SYNTHETIC]%'
    ORDER BY card_id, locale
  `.execute(db);
  assert.equal(preClean.rows.length, 4, "Expected 4 seeded v2 cards with literal [SYNTHETIC] before 0012");

  // Up -> up (idempotent)
  await migrateCleanSyntheticFaqPrefix(db, "up");
  await migrateCleanSyntheticFaqPrefix(db, "up");

  const currentCount = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging' AND is_current = true
  `.execute(db);
  assert.equal(Number(currentCount.rows[0]?.cnt ?? "0"), 35);

  const remainingPrefix = await sql<{ card_id: string; locale: string }>`
    SELECT card_id, locale
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND status = 'approved'
      AND text ILIKE '%[SYNTHETIC]%'
  `.execute(db);
  assert.deepEqual(remainingPrefix.rows, [], "0 current approved staging cards may contain literal [SYNTHETIC]");

  const cleanedV3 = await sql<{ card_id: string; locale: string; version: number; synthetic: boolean; text: string }>`
    SELECT card_id, locale, version, synthetic, text
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND (
        (card_id = 'FAQ-PAYSLIP-LOCATION' AND locale IN ('en', 'lv'))
        OR (card_id = 'FAQ-HOUSING-CHECKIN' AND locale IN ('en', 'nl'))
      )
    ORDER BY card_id, locale
  `.execute(db);
  assert.equal(cleanedV3.rows.length, 4);
  for (const row of cleanedV3.rows) {
    assert.equal(row.version, 3);
    assert.equal(row.synthetic, true);
    assert.equal(/\[SYNTHETIC\]/i.test(row.text), false);
  }

  const v2History = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging'
      AND version = 2
      AND is_current = false
      AND (
        (card_id = 'FAQ-PAYSLIP-LOCATION' AND locale IN ('en', 'lv'))
        OR (card_id = 'FAQ-HOUSING-CHECKIN' AND locale IN ('en', 'nl'))
      )
  `.execute(db);
  assert.equal(Number(v2History.rows[0]?.cnt ?? "0"), 4);

  // Reversible down restores v2 current rows, then up reapplies cleanly
  await migrateCleanSyntheticFaqPrefix(db, "down");
  const afterDown = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND version = 2
      AND text ILIKE '%[SYNTHETIC]%'
  `.execute(db);
  assert.equal(Number(afterDown.rows[0]?.cnt ?? "0"), 4);

  await migrateCleanSyntheticFaqPrefix(db, "up");
  const afterReapply = await sql<{ cnt: string }>`
    SELECT COUNT(*)::text AS cnt
    FROM faq_cards
    WHERE environment = 'staging'
      AND is_current = true
      AND status = 'approved'
      AND text ILIKE '%[SYNTHETIC]%'
  `.execute(db);
  assert.equal(Number(afterReapply.rows[0]?.cnt ?? "0"), 0);
});
