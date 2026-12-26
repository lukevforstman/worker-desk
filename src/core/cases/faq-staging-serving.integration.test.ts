// Staging FAQ Seed & Environment-Scoped Serving Integration Tests (real disposable PostgreSQL 18.7).
// Verifies Migration 0007 (staging seed) + DB-backed environment-scoped serving:
//   1. Migration 0007 up/down/reapply + idempotency: seeds exact 4 approved synthetic staging cards
//      (valid under frozen contracts/faq-card.schema.json + GDPR guard), leaves 'local' seed untouched.
//   2. HTTP /api/faqs & /api/faqs/serve: staging returns total=4 / servable=4 / conflicts=0 (staging only);
//      local still returns its own 4 cards (total=4 / servable=1 / conflicts=1); zero cross-env leakage.
//   3. Inbound routing via createStage1InboundSink + listRoutingFaqCards: staging serves approved
//      staging FAQs (payslip + housing) with 0 cases; local stays isolated and fails closed on housing conflict.
//   4. Real Desk FAQ screen (desk/desk.js against live staging server): renders "4 of 4 live" and 4 cards.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql } from "kysely";
import { signWahaPayload } from "../../adapter/waha/waha-ingress.ts";
import { createDeskServer } from "../../desk/desk-server.ts";
import { createStage1InboundSink } from "../../integration/stage1-pipeline.ts";
import {
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import { containsSensitiveIdentifier } from "../routing/route.ts";
import {
  FaqStoreError,
  getApprovedFaqAnswer,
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

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class FaqStagingPostgres extends PostgreSqlContainer {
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

async function resetDb(applyStagingSeed = true) {
  assert.ok(db);
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await migrateTriageTaskDeskV1(db, "up");
  await migrateFaqCards(db, "up");
  if (applyStagingSeed) {
    await migrateFaqCardsStagingSeed(db, "up");
  }
  await sql`
    INSERT INTO persistence_controls (environment, automation_enabled, version, updated_by, updated_at)
    VALUES ('local', true, 0, 'test-setup', '2026-12-10T00:00:00Z'), ('staging', true, 0, 'test-setup', '2026-12-10T00:00:00Z')
    ON CONFLICT (environment) DO NOTHING
  `.execute(db);
}

const TEST_STAGING_JOOST_PASS = "synth-faq-staging-joost-pass";

async function loginAsJoost(baseUrl: string, password: string = TEST_STAGING_JOOST_PASS): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "joost", password }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new FaqStagingPostgres()
    .withDatabase("worker_desk_faq_staging")
    .withUsername("faq_staging_test")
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
      console.log("Disposable FAQ staging PostgreSQL container removed.");
    }
  }
});

test("Migration 0007 seeds exact 4 approved staging FAQ cards, validates schema + GDPR, is idempotent/reversible, and keeps local seed untouched", async () => {
  assert.ok(db);
  await resetDb(false);

  // Before 0007: staging has 0 cards, local has its 4 fixture cards (1 servable, 1 conflict)
  const stagingBefore = await listFaqCards(db, "staging");
  assert.equal(stagingBefore.total_count, 0);
  assert.equal(stagingBefore.servable_count, 0);
  const localBefore = await listFaqCards(db, "local");
  assert.equal(localBefore.total_count, 4);
  assert.equal(localBefore.servable_count, 1);
  assert.equal(localBefore.conflicts.length, 1);

  // Apply Migration 0007
  await migrateFaqCardsStagingSeed(db, "up");
  const stagingAfter = await listFaqCards(db, "staging");
  assert.equal(stagingAfter.total_count, 4);
  assert.equal(stagingAfter.servable_count, 4);
  assert.equal(stagingAfter.conflicts.length, 0);

  const expectedKeys = [
    "FAQ-HOUSING-CHECKIN:en:housing_checkin_time",
    "FAQ-HOUSING-CHECKIN:nl:housing_checkin_time",
    "FAQ-PAYSLIP-LOCATION:en:payslip_location",
    "FAQ-PAYSLIP-LOCATION:lv:payslip_location",
  ];
  assert.deepEqual(
    stagingAfter.cards.map((c) => `${c.card_id}:${c.locale}:${c.intent}`).sort(),
    expectedKeys,
  );

  for (const card of stagingAfter.cards) {
    assert.equal(card.environment, "staging");
    assert.equal(card.status, "approved");
    assert.equal(card.synthetic, true);
    assert.equal(card.conflict, false);
    assert.ok(card.policy_owner && card.policy_owner.trim().length > 0);
    assert.ok(card.approved_by && card.approved_by.trim().length > 0);

    // Every seeded staging card must conform strictly to frozen contracts/faq-card.schema.json and GDPR guard
    const contractPayload: FaqCardContract = {
      card_id: card.card_id,
      sup_id: card.sup_id,
      intent: card.intent,
      version: card.version,
      locale: card.locale,
      status: card.status,
      environment: card.environment,
      text: card.text,
      aliases: card.aliases,
      policy_owner: card.policy_owner,
      approved_by: card.approved_by,
      source_ref: card.source_ref,
      effective_from: card.effective_from,
      review_by: card.review_by,
      fallback_queue: card.fallback_queue,
      synthetic: card.synthetic,
    };
    assert.equal(
      validateFaqCardSchema(contractPayload),
      true,
      `Staging seed card ${card.card_id}/${card.locale} failed schema: ${JSON.stringify(validateFaqCardSchema.errors)}`,
    );
    validateFaqGdpr(card);
  }

  // Idempotent re-run of 0007 up
  await migrateFaqCardsStagingSeed(db, "up");
  const stagingReapplied = await listFaqCards(db, "staging");
  assert.equal(stagingReapplied.total_count, 4);
  assert.equal(stagingReapplied.servable_count, 4);

  // Local seed completely untouched
  const localAfterUp = await listFaqCards(db, "local");
  assert.equal(localAfterUp.total_count, 4);
  assert.equal(localAfterUp.servable_count, 1);
  assert.equal(localAfterUp.conflicts.length, 1);
  assert.deepEqual(
    localAfterUp.cards.map((c) => [c.card_id, c.locale, c.status, c.environment]),
    localBefore.cards.map((c) => [c.card_id, c.locale, c.status, c.environment]),
  );

  // Rollback 0007 down removes ONLY the 4 staging seed rows (preserves operator cards and all local rows)
  await importFaqCardsJson(db, {
    environment: "staging",
    actor: "staff-joost",
    rawJson: [
      {
        card_id: "FAQ-STAGING-CUSTOM",
        sup_id: "SUP-01",
        intent: "custom_staging_draft",
        version: 1,
        locale: "en",
        status: "draft",
        environment: "staging",
        text: "[SYNTHETIC] Operator staging draft preserved across rollback.",
        aliases: ["custom staging draft"],
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: null,
        source_ref: "notion:03#custom (synthetic)",
        effective_from: "2026-12-08",
        review_by: "2027-03-08",
        fallback_queue: "operations",
        synthetic: true,
      },
    ],
  });
  await migrateFaqCardsStagingSeed(db, "down");
  const stagingAfterDown = await listFaqCards(db, "staging");
  assert.equal(stagingAfterDown.total_count, 1);
  assert.equal(stagingAfterDown.cards[0]?.card_id, "FAQ-STAGING-CUSTOM");
  const localAfterDown = await listFaqCards(db, "local");
  assert.equal(localAfterDown.total_count, 4);

  // Re-apply 0007 up cleanly restores the 4 approved staging cards alongside the operator card
  await migrateFaqCardsStagingSeed(db, "up");
  const stagingRestored = await listFaqCards(db, "staging");
  assert.equal(stagingRestored.total_count, 5);
  assert.equal(stagingRestored.servable_count, 4);
});

test("HTTP /api/faqs and /api/faqs/serve enforce strict environment isolation (staging 4/4 vs local 1/4, zero cross-env leakage) and preserve GDPR/approval guards", async () => {
  assert.ok(db);
  await resetDb(true);

  const stagingServer = createDeskServer({
    db,
    environment: "staging",
    inboxId: "synthetic-inbox-staging",
    env: { DESK_STAFF_PASSWORD_JOOST: TEST_STAGING_JOOST_PASS },
  });
  const localServer = createDeskServer({ db, environment: "local", inboxId: "synthetic-inbox-local" });
  await Promise.all([
    new Promise<void>((r) => stagingServer.listen(0, "127.0.0.1", r)),
    new Promise<void>((r) => localServer.listen(0, "127.0.0.1", r)),
  ]);
  const stagingUrl = `http://127.0.0.1:${(stagingServer.address() as AddressInfo).port}`;
  const localUrl = `http://127.0.0.1:${(localServer.address() as AddressInfo).port}`;

  try {
    const [stagingCookie, localCookie] = await Promise.all([
      loginAsJoost(stagingUrl, TEST_STAGING_JOOST_PASS),
      loginAsJoost(localUrl, "joost"),
    ]);

    // 1. Staging /api/faqs -> total 4, servable 4, conflicts 0, all environment='staging'
    const stRes = await fetch(`${stagingUrl}/api/faqs`, { headers: { cookie: stagingCookie } });
    assert.equal(stRes.status, 200);
    const stJson = (await stRes.json()) as {
      total_count: number;
      servable_count: number;
      conflicts: unknown[];
      cards: Array<{ card_id: string; locale: string; environment: string; status: string; intent: string }>;
    };
    assert.equal(stJson.total_count, 4);
    assert.equal(stJson.servable_count, 4);
    assert.equal(stJson.conflicts.length, 0);
    assert.equal(stJson.cards.length, 4);
    assert.equal(stJson.cards.every((c) => c.environment === "staging" && c.status === "approved"), true);

    // Query param spoofing (?environment=local) cannot leak local cards into staging
    const stSpoofRes = await fetch(`${stagingUrl}/api/faqs?environment=local`, { headers: { cookie: stagingCookie } });
    assert.equal(stSpoofRes.status, 200);
    const stSpoofJson = (await stSpoofRes.json()) as typeof stJson;
    assert.equal(stSpoofJson.total_count, 4);
    assert.equal(stSpoofJson.servable_count, 4);
    assert.equal(stSpoofJson.cards.every((c) => c.environment === "staging"), true);

    // All 4 staging cards serve via /api/faqs/serve
    for (const [intent, locale, expectedCardId] of [
      ["payslip_location", "en", "FAQ-PAYSLIP-LOCATION"],
      ["payslip_location", "lv", "FAQ-PAYSLIP-LOCATION"],
      ["housing_checkin_time", "en", "FAQ-HOUSING-CHECKIN"],
      ["housing_checkin_time", "nl", "FAQ-HOUSING-CHECKIN"],
    ] as const) {
      const serveRes = await fetch(
        `${stagingUrl}/api/faqs/serve?intent=${encodeURIComponent(intent)}&locale=${encodeURIComponent(locale)}`,
        { headers: { cookie: stagingCookie } },
      );
      assert.equal(serveRes.status, 200);
      const serveJson = (await serveRes.json()) as { outcome: string; card: { card_id: string; environment: string } | null };
      assert.equal(serveJson.outcome, "served", `Expected staging serve for ${intent}/${locale}`);
      assert.equal(serveJson.card?.card_id, expectedCardId);
      assert.equal(serveJson.card?.environment, "staging");
    }

    // 2. Local /api/faqs -> total 4, servable 1, conflicts 1, all environment='local' (zero staging leakage)
    const locRes = await fetch(`${localUrl}/api/faqs`, { headers: { cookie: localCookie } });
    assert.equal(locRes.status, 200);
    const locJson = (await locRes.json()) as typeof stJson;
    assert.equal(locJson.total_count, 4);
    assert.equal(locJson.servable_count, 1);
    assert.equal(locJson.conflicts.length, 1);
    assert.equal(locJson.cards.every((c) => c.environment === "local"), true);
    assert.equal(locJson.cards.some((c) => c.card_id === "FAQ-HOUSING-CHECKIN"), false);

    // Query param spoofing (?environment=staging) cannot leak staging cards into local
    const locSpoofRes = await fetch(`${localUrl}/api/faqs?environment=staging`, { headers: { cookie: localCookie } });
    assert.equal(locSpoofRes.status, 200);
    const locSpoofJson = (await locSpoofRes.json()) as typeof stJson;
    assert.equal(locSpoofJson.cards.every((c) => c.environment === "local"), true);

    // Local /api/faqs/serve stays completely isolated from staging
    const locHousingNl = await getApprovedFaqAnswer(db, { environment: "local", intent: "housing_checkin_time", locale: "nl" });
    assert.deepEqual(locHousingNl, { outcome: "none", card: null });
    const locHousingEn = await getApprovedFaqAnswer(db, { environment: "local", intent: "housing_checkin_time", locale: "en" });
    assert.equal(locHousingEn.outcome, "conflict");
    const locPayslipLv = await getApprovedFaqAnswer(db, { environment: "local", intent: "payslip_location", locale: "lv" });
    assert.deepEqual(locPayslipLv, { outcome: "none", card: null });

    // 3. Approval & GDPR guards remain strictly enforced in staging
    const badGdpr = await fetch(`${stagingUrl}/api/faqs/FAQ-PAYSLIP-LOCATION/en`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: stagingCookie },
      body: JSON.stringify({ text: "[SYNTHETIC] Please send your BSN number here.", status: "approved" }),
    });
    assert.equal(badGdpr.status, 400);
    assert.equal(((await badGdpr.json()) as { error: string }).error, "gdpr_violation");

    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "staging",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "en",
          actor: "staff-joost",
          status: "approved",
          policy_owner: "SYNTH-OWNER-PAYROLL",
          approved_by: null,
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "approval_metadata_required" && err.httpStatus === 400,
    );
  } finally {
    await Promise.all([
      new Promise<void>((r) => stagingServer.close(() => r())),
      new Promise<void>((r) => localServer.close(() => r())),
    ]);
  }
});

test("Inbound routing with DB-backed listRoutingFaqCards serves staging FAQs with 0 cases and keeps local isolated", async () => {
  assert.ok(db);
  await resetDb(true);

  const inboxStaging = "inbox-faq-staging";
  const inboxLocal = "inbox-faq-local";
  await db
    .insertInto("persistence_inboxes")
    .values([
      {
        environment: "staging",
        inbox_id: inboxStaging,
        provider_account_id: "900000000000101",
        phone_number_id: "900000000000201",
      },
      {
        environment: "local",
        inbox_id: inboxLocal,
        provider_account_id: "900000000000102",
        phone_number_id: "900000000000202",
      },
    ])
    .execute();

  const fixedNow = new Date("2026-12-15T10:00:00.000Z");
  const sink = createStage1InboundSink({
    db,
    cards: [], // Proves loadCards reads live environment-scoped DB cards instead of static local JSON
    loadCards: (env) => listRoutingFaqCards(db!, env),
    now: () => fixedNow,
    resolveContext: () => ({ locale: "en", automation: "auto", firstContact: false }),
  });

  // 1. Staging payslip FAQ -> answer_faq reply, 0 cases
  const stPayslipReceipt = await sink({
    event: {
      event_id: randomUUID(),
      dedupe_key: "staging:900000000000201:wamid.synth_st_payslip_1",
      environment: "staging",
      inbox_id: inboxStaging,
      provider: "meta_cloud_api",
      provider_account_id: "900000000000101",
      provider_message_id: "wamid.synth_st_payslip_1",
      signature_verified: true,
      worker_ref: "worker:synth_st_1",
      conversation_id: "conv_synth_st_1",
      message_type: "text",
      attachment_present: false,
      text_ref: "text:synth_st_1",
      locale_hint: "en",
      provider_timestamp: fixedNow.toISOString(),
      received_at: fixedNow.toISOString(),
    },
    transcript: { body: "where can i get my payslip", text_ref: "text:synth_st_1" },
  });
  assert.ok(stPayslipReceipt);
  assert.equal(stPayslipReceipt.effect.kind, "reply");

  // 2. Staging housing FAQ -> answer_faq reply (FAQ-HOUSING-CHECKIN), 0 cases
  const stHousingReceipt = await sink({
    event: {
      event_id: randomUUID(),
      dedupe_key: "staging:900000000000201:wamid.synth_st_housing_1",
      environment: "staging",
      inbox_id: inboxStaging,
      provider: "meta_cloud_api",
      provider_account_id: "900000000000101",
      provider_message_id: "wamid.synth_st_housing_1",
      signature_verified: true,
      worker_ref: "worker:synth_st_2",
      conversation_id: "conv_synth_st_2",
      message_type: "text",
      attachment_present: false,
      text_ref: "text:synth_st_2",
      locale_hint: "en",
      provider_timestamp: fixedNow.toISOString(),
      received_at: fixedNow.toISOString(),
    },
    transcript: { body: "when can i get into the house", text_ref: "text:synth_st_2" },
  });
  assert.ok(stHousingReceipt);
  assert.equal(stHousingReceipt.effect.kind, "reply");

  const stCases = await db
    .selectFrom("persistence_cases")
    .select(["case_id"])
    .where("environment", "=", "staging")
    .execute();
  assert.equal(stCases.length, 0, "Staging FAQ answers must create 0 cases");

  const stDecisions = await db
    .selectFrom("persistence_decisions")
    .select(["envelope"])
    .where("action_id", "in", [stPayslipReceipt.action_id, stHousingReceipt.action_id])
    .execute();
  const servedCardIds = stDecisions
    .map((d) => (d.envelope as { faq_ref?: { card_id?: string } }).faq_ref?.card_id ?? "")
    .sort();
  assert.deepEqual(servedCardIds, ["FAQ-HOUSING-CHECKIN", "FAQ-PAYSLIP-LOCATION"]);

  // 3. Local housing question STILL fails closed to a case because local's A/B conflict is untouched
  //    and staging's non-conflicting FAQ-HOUSING-CHECKIN must NEVER leak into local
  const locHousingReceipt = await sink({
    event: {
      event_id: randomUUID(),
      dedupe_key: "local:900000000000202:wamid.synth_loc_housing_1",
      environment: "local",
      inbox_id: inboxLocal,
      provider: "meta_cloud_api",
      provider_account_id: "900000000000102",
      provider_message_id: "wamid.synth_loc_housing_1",
      signature_verified: true,
      worker_ref: "worker:synth_loc_1",
      conversation_id: "conv_synth_loc_1",
      message_type: "text",
      attachment_present: false,
      text_ref: "text:synth_loc_1",
      locale_hint: "en",
      provider_timestamp: fixedNow.toISOString(),
      received_at: fixedNow.toISOString(),
    },
    transcript: { body: "when can i get into the house", text_ref: "text:synth_loc_1" },
  });
  assert.ok(locHousingReceipt);
  assert.equal(locHousingReceipt.effect.kind, "case", "Local must stay isolated from staging and fail closed on housing A/B conflict");
});

test("Real Desk FAQ screen (desk/desk.js) renders 4 of 4 live cards against live staging Desk server", async () => {
  assert.ok(db);
  await resetDb(true);

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId: "synthetic-inbox-staging-ui",
    env: { DESK_STAFF_PASSWORD_JOOST: TEST_STAGING_JOOST_PASS },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const cookie = await loginAsJoost(baseUrl);
    const deskJs = readFileSync(new URL("../../../desk/desk.js", import.meta.url), "utf8");

    type El = {
      id?: string;
      innerHTML: string;
      textContent: string;
      value: string;
      placeholder: string;
      hidden: boolean;
      disabled: boolean;
      dataset: Record<string, string>;
      attrs: Record<string, string>;
      classes: Set<string>;
      classList: {
        add: (...c: string[]) => void;
        remove: (...c: string[]) => void;
        toggle: (c: string, force?: boolean) => void;
      };
      setAttribute: (k: string, v: string) => void;
      removeAttribute: (k: string) => void;
      focus: () => void;
      onclick?: (e?: unknown) => void;
      oninput?: (e?: unknown) => void;
      onchange?: (e?: unknown) => void;
      onsubmit?: (e?: unknown) => void;
    };

    const elements = new Map<string, El>();
    const makeEl = (id?: string, dataset: Record<string, string> = {}): El => {
      const classes = new Set<string>();
      const attrs: Record<string, string> = {};
      return {
        id,
        innerHTML: "",
        textContent: "",
        value: "",
        placeholder: "",
        hidden: false,
        disabled: false,
        dataset,
        attrs,
        classes,
        classList: {
          add(...cls: string[]) {
            for (const c of cls) classes.add(c);
          },
          remove(...cls: string[]) {
            for (const c of cls) classes.delete(c);
          },
          toggle(cls: string, force?: boolean) {
            if (force === true) classes.add(cls);
            else if (force === false) classes.delete(cls);
            else if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          },
        },
        setAttribute(k, v) {
          attrs[k] = v;
        },
        removeAttribute(k) {
          delete attrs[k];
        },
        focus() {},
      };
    };
    const getOrCreate = (sel: string): El => {
      const existing = elements.get(sel);
      if (existing) return existing;
      const el = makeEl(sel.startsWith("#") ? sel.slice(1) : undefined);
      elements.set(sel, el);
      return el;
    };

    const pendingFetches: Array<Promise<unknown>> = [];
    const storage = new Map<string, string>([["dk_lang", "en"]]);
    const documentStub = {
      documentElement: { lang: "en", dataset: {} as Record<string, string> },
      activeElement: null,
      querySelector: (sel: string) => (sel === "#dkReconBtn" || sel === "#dkBoardWrap" ? null : getOrCreate(sel)),
      querySelectorAll: () => [],
      addEventListener: () => {},
    };

    const sandbox: Record<string, unknown> = {
      window: {
        location: { hash: "#faqs", href: `${baseUrl}/#faqs` },
        addEventListener: () => {},
        confirm: () => false,
      },
      document: documentStub,
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, String(v));
        },
      },
      fetch: (url: string, opts: RequestInit = {}) => {
        const target = url.startsWith("http") ? url : `${baseUrl}${url}`;
        const headers = new Headers(opts.headers as HeadersInit | undefined);
        headers.set("cookie", cookie);
        const p = fetch(target, { ...opts, headers });
        pendingFetches.push(p);
        return p;
      },
      setInterval: () => 0,
      clearInterval: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
      URL,
      URLSearchParams,
      encodeURIComponent,
      decodeURIComponent,
      Date,
      Math,
      JSON,
      Array,
      Object,
      Map,
      Set,
      Promise,
      console,
    };

    vm.runInNewContext(deskJs, sandbox);

    // Wait for boot + /api/faqs network round-trip + DOM render
    for (let i = 0; i < 8; i += 1) {
      await Promise.all(pendingFetches.splice(0));
      await new Promise((r) => setTimeout(r, 30));
    }

    const listHtml = getOrCreate("#dkList").innerHTML;
    assert.equal(listHtml.includes("4 of 4 live"), true, `Expected Desk FAQ screen to show '4 of 4 live', got: ${listHtml.slice(0, 400)}`);
    assert.equal(listHtml.includes("dkFaqConflictBanner"), false, "Staging FAQ screen must show 0 conflicts");
    const rowKeys = [...listHtml.matchAll(/data-faq-key="([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(rowKeys, [
      "FAQ-HOUSING-CHECKIN::en",
      "FAQ-HOUSING-CHECKIN::nl",
      "FAQ-PAYSLIP-LOCATION::en",
      "FAQ-PAYSLIP-LOCATION::lv",
    ]);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

async function getFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = createNetServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForOutput(child: ChildProcess, pattern: string, timeoutMs = 15_000): Promise<void> {
  let out = "";
  let errOut = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for "${pattern}". stdout=${out} stderr=${errOut}`));
    }, timeoutMs);
    const onStdout = (chunk: Buffer | string) => {
      out += chunk.toString();
      if (out.includes(pattern)) {
        cleanup();
        resolve();
      }
    };
    const onStderr = (chunk: Buffer | string) => {
      errOut += chunk.toString();
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`Process exited early (${code}) before "${pattern}". stdout=${out} stderr=${errOut}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout?.off("data", onStdout);
      child.stderr?.off("data", onStderr);
      child.off("exit", onExit);
    };
    child.stdout?.on("data", onStdout);
    child.stderr?.on("data", onStderr);
    child.once("exit", onExit);
  });
}

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

test("Blocker 1 / Migration 0008 fresh-DB probe: fresh empty PostgreSQL + staging launcher (src/vps-start.ts) returns 34 total / 34 servable / 0 conflicts from /api/faqs with zero manual migrations", async () => {
  assert.ok(db && container);
  // Completely empty database — ZERO tables, ZERO manual migrations
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);

  const deskPort = await getFreePort();
  const bridgePort = await getFreePort();
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const launcherPath = fileURLToPath(new URL("../../vps-start.ts", import.meta.url));

  const child = spawn(process.execPath, [launcherPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      DATABASE_URL: container.getConnectionUri(),
      WORKER_DESK_ENV: "staging",
      DESK_PORT: String(deskPort),
      WAHA_BRIDGE_PORT: String(bridgePort),
      WHATSAPP_TRANSPORT: "waha",
      TELEGRAM_ENABLED: "false",
      WAHA_WEBHOOK_SECRET: "synth-launcher-webhook-secret",
      WAHA_WORKER_REF_SALT: "synth-launcher-worker-ref-salt",
      WAHA_BASE_URL: "http://127.0.0.1:1",
      WAHA_API_KEY: "synth-launcher-api-key",
      DESK_STAFF_PASSWORD_JOOST: TEST_STAGING_JOOST_PASS,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForOutput(child, `Staff Desk listening on 0.0.0.0:${deskPort}`);
    const baseUrl = `http://127.0.0.1:${deskPort}`;
    const cookie = await loginAsJoost(baseUrl);

    const faqRes = await fetch(`${baseUrl}/api/faqs`, { headers: { cookie } });
    assert.equal(faqRes.status, 200);
    const faqJson = (await faqRes.json()) as {
      total_count: number;
      servable_count: number;
      conflicts: unknown[];
      cards: Array<{ card_id: string; locale: string; environment: string; status: string; synthetic: boolean }>;
    };
    assert.equal(faqJson.total_count, 35, "Fresh DB staging launcher must seed & serve 35 total FAQs (34 v2 + FAQ-WELCOME)");
    assert.equal(faqJson.servable_count, 35, "Fresh DB staging launcher must seed & serve 35 servable FAQs");
    assert.equal(faqJson.conflicts.length, 0);
    assert.equal(faqJson.cards.every((c) => c.environment === "staging" && c.status === "approved" && c.synthetic === true), true);
  } finally {
    await stopChild(child);
  }
});

test("Blocker 2 probe: standalone WAHA bridge (src/adapter/waha/start-waha-bridge.ts) in staging answers housing question with FAQ reply and 0 cases", async () => {
  assert.ok(db && container);
  await resetDb(true);

  const sentPayloads: Array<{ chatId?: string; text?: string }> = [];
  const mockWaha = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/api/sendText") {
        sentPayloads.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as { chatId?: string; text?: string });
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "wamid_synth_waha_bridge_housing_1" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => mockWaha.listen(0, "127.0.0.1", r));
  const mockWahaUrl = `http://127.0.0.1:${(mockWaha.address() as AddressInfo).port}`;

  const bridgePort = await getFreePort();
  const webhookSecret = "synth-standalone-bridge-secret";
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const bridgePath = fileURLToPath(new URL("../../adapter/waha/start-waha-bridge.ts", import.meta.url));

  const child = spawn(process.execPath, [bridgePath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      DATABASE_URL: container.getConnectionUri(),
      WORKER_DESK_ENV: "staging",
      WAHA_BRIDGE_HOST: "127.0.0.1",
      WAHA_BRIDGE_PORT: String(bridgePort),
      WAHA_WEBHOOK_SECRET: webhookSecret,
      WAHA_WORKER_REF_SALT: "synth-standalone-bridge-salt",
      WAHA_BASE_URL: mockWahaUrl,
      WAHA_API_KEY: "synth-standalone-bridge-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForOutput(child, `listening on http://127.0.0.1:${bridgePort}/webhooks/waha`);

    const rawBody = Buffer.from(
      JSON.stringify({
        event: "message",
        session: "default",
        payload: {
          id: "false_31600000999@c.us_HOUSING_STAGING_1",
          from: "31600000999@c.us",
          fromMe: false,
          timestamp: Math.floor(Date.now() / 1000),
          body: "when can i get into the house",
        },
      }),
      "utf8",
    );

    const res = await fetch(`http://127.0.0.1:${bridgePort}/webhooks/waha`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-hmac": signWahaPayload(rawBody, webhookSecret),
        "x-webhook-hmac-algorithm": "sha512",
      },
      body: rawBody,
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      outcome: string;
      action_id: string;
      effect: { kind: string; id: string };
    };
    assert.equal(json.outcome, "committed");
    assert.equal(json.effect.kind, "reply", "Housing question in staging bridge must produce an FAQ reply, not a case");

    // Verify 0 cases created in PostgreSQL and decision cites FAQ-HOUSING-CHECKIN
    const stagingCases = await db
      .selectFrom("persistence_cases")
      .select(["case_id"])
      .where("environment", "=", "staging")
      .execute();
    assert.equal(stagingCases.length, 0, "Standalone WAHA bridge housing FAQ must create 0 cases");

    const decision = await db
      .selectFrom("persistence_decisions")
      .select(["envelope"])
      .where("action_id", "=", json.action_id)
      .executeTakeFirstOrThrow();
    const env = decision.envelope as { kind?: string; faq_ref?: { card_id?: string; locale?: string }; text?: string };
    assert.equal(env.kind, "answer_faq");
    assert.equal(env.faq_ref?.card_id, "FAQ-HOUSING-CHECKIN");
    assert.equal(env.faq_ref?.locale, "en");

    // Wait briefly for async dispatchPendingReplies -> mock WAHA POST /api/sendText
    for (let i = 0; i < 20 && sentPayloads.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(sentPayloads.length, 1, "Mock WAHA should receive exactly 1 outbound FAQ reply");
    assert.equal(sentPayloads[0]?.text, env.text);
  } finally {
    await stopChild(child);
    await new Promise<void>((r) => mockWaha.close(() => r()));
  }
});

const MIGRATION_0008_EXPECTED: ReadonlyArray<{
  card_id: string;
  sup_id: string;
  intent: string;
  locale: string;
  policy_owner: string;
  fallback_queue: string;
  text: string;
  aliases: readonly string[];
}> = [
  // 1. FAQ-PAY-DAY (4 locales)
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    intent: "pay_day",
    locale: "en",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Most agencies pay every week or every four weeks, a few days after the work period ends. Your contract or the worker portal shows your exact pay day.",
    aliases: ["when do I get paid", "pay day", "when is payday"],
  },
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    intent: "pay_day",
    locale: "nl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "De meeste bureaus betalen elke week of elke vier weken, een paar dagen na afloop van de werkperiode. Je contract of het werknemersportaal laat je exacte betaaldag zien.",
    aliases: ["wanneer word ik betaald", "betaaldag", "wanneer is de betaaldag"],
  },
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    intent: "pay_day",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Większość agencji wypłaca wynagrodzenie co tydzień lub co cztery tygodnie, kilka dni po zakończeniu okresu pracy. Dokładny dzień wypłaty znajdziesz w umowie lub w portalu pracownika.",
    aliases: ["kiedy dostanę wypłatę", "dzień wypłaty"],
  },
  {
    card_id: "FAQ-PAY-DAY",
    sup_id: "SUP-01",
    intent: "pay_day",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Majoritatea agențiilor plătesc săptămânal sau o dată la patru săptămâni, la câteva zile după încheierea perioadei de lucru. Ziua exactă a plății o găsești în contract sau în portalul angajatului.",
    aliases: ["când primesc salariul", "ziua plății"],
  },
  // 2. FAQ-VAKANTIEGELD (4 locales)
  {
    card_id: "FAQ-VAKANTIEGELD",
    sup_id: "SUP-03",
    intent: "vakantiegeld",
    locale: "en",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Holiday allowance. In the Netherlands it is at least 8% of your gross wage. Some agencies pay it once a year, others add it to every payslip or save it up. Your payslip shows how your agency does it.",
    aliases: ["vakantiegeld", "holiday allowance", "holiday pay"],
  },
  {
    card_id: "FAQ-VAKANTIEGELD",
    sup_id: "SUP-03",
    intent: "vakantiegeld",
    locale: "nl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Vakantiegeld. In Nederland is het minimaal 8% van je brutoloon. Sommige bureaus betalen het één keer per jaar, andere voegen het toe aan elke loonstrook of sparen het op. Je loonstrook laat zien hoe jouw bureau het doet.",
    aliases: ["vakantiegeld", "vakantie-uitkering"],
  },
  {
    card_id: "FAQ-VAKANTIEGELD",
    sup_id: "SUP-03",
    intent: "vakantiegeld",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Dodatek urlopowy. W Holandii wynosi co najmniej 8% wynagrodzenia brutto. Niektóre agencje wypłacają go raz w roku, inne dodają go do każdej wypłaty lub odkładają. Twoja wypłata pokazuje, jak robi to Twoja agencja.",
    aliases: ["dodatek urlopowy", "vakantiegeld"],
  },
  {
    card_id: "FAQ-VAKANTIEGELD",
    sup_id: "SUP-03",
    intent: "vakantiegeld",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Indemnizația de concediu. În Țările de Jos este de cel puțin 8% din salariul brut. Unele agenții o plătesc o dată pe an, altele o adaugă la fiecare fluturaș de salariu sau o pun deoparte. Fluturașul tău arată cum procedează agenția ta.",
    aliases: ["indemnizație de concediu", "vakantiegeld"],
  },
  // 3. FAQ-LOONHEFFINGSKORTING (4 locales)
  {
    card_id: "FAQ-LOONHEFFINGSKORTING",
    sup_id: "SUP-03",
    intent: "loonheffingskorting",
    locale: "en",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "A tax discount on your wage. You can only use it with one employer or benefit at a time. If you're unsure whether it's set correctly, I can ask a colleague to check.",
    aliases: ["loonheffingskorting", "tax discount", "wage tax credit"],
  },
  {
    card_id: "FAQ-LOONHEFFINGSKORTING",
    sup_id: "SUP-03",
    intent: "loonheffingskorting",
    locale: "nl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Een korting op de belasting over je loon. Je kunt deze maar bij één werkgever of uitkering tegelijk gebruiken. Als je niet zeker weet of dit goed staat ingesteld, kan ik een collega vragen om dit te controleren.",
    aliases: ["loonheffingskorting", "korting loonheffing"],
  },
  {
    card_id: "FAQ-LOONHEFFINGSKORTING",
    sup_id: "SUP-03",
    intent: "loonheffingskorting",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Ulga podatkowa od wynagrodzenia. Można z niej korzystać tylko u jednego pracodawcy lub przy jednym świadczeniu jednocześnie. Jeśli nie masz pewności, czy jest ustawiona prawidłowo, mogę poprosić kolegę o sprawdzenie.",
    aliases: ["ulga podatkowa", "loonheffingskorting"],
  },
  {
    card_id: "FAQ-LOONHEFFINGSKORTING",
    sup_id: "SUP-03",
    intent: "loonheffingskorting",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "O reducere de impozit pe salariu. O poți folosi la un singur angajator sau pentru o singură prestație odată. Dacă nu ești sigur că este setată corect, pot ruga un coleg să verifice.",
    aliases: ["reducere de impozit", "loonheffingskorting"],
  },
  // 4. FAQ-RESERVERINGEN (4 locales)
  {
    card_id: "FAQ-RESERVERINGEN",
    sup_id: "SUP-03",
    intent: "reserveringen",
    locale: "en",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Money the agency saves up for you, for example holiday hours or holiday allowance. It's paid out later according to your contract.",
    aliases: ["reserveringen", "reservations", "saved up money on payslip"],
  },
  {
    card_id: "FAQ-RESERVERINGEN",
    sup_id: "SUP-03",
    intent: "reserveringen",
    locale: "nl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Geld dat het bureau voor je opspaart, bijvoorbeeld vakantie-uren of vakantiegeld. Het wordt later uitbetaald volgens je contract.",
    aliases: ["reserveringen", "opgespaard geld loonstrook"],
  },
  {
    card_id: "FAQ-RESERVERINGEN",
    sup_id: "SUP-03",
    intent: "reserveringen",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Pieniądze, które agencja odkłada dla Ciebie, na przykład godziny urlopowe lub dodatek urlopowy. Są wypłacane później, zgodnie z umową.",
    aliases: ["reserveringen", "odłożone pieniądze"],
  },
  {
    card_id: "FAQ-RESERVERINGEN",
    sup_id: "SUP-03",
    intent: "reserveringen",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Bani pe care agenția îi pune deoparte pentru tine, de exemplu ore de concediu sau indemnizație de concediu. Sunt plătiți mai târziu, conform contractului.",
    aliases: ["reserveringen", "bani puși deoparte"],
  },
  // 5. FAQ-FIRST-DAY (4 locales)
  {
    card_id: "FAQ-FIRST-DAY",
    sup_id: "SUP-06",
    intent: "first_day_checklist",
    locale: "en",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Usually: your ID, safety shoes if the job needs them, and comfortable work clothes. Your coordinator tells you what the client provides. Shall I ask them to confirm for your job?",
    aliases: ["what to bring first day", "first day checklist", "what do I need first day"],
  },
  {
    card_id: "FAQ-FIRST-DAY",
    sup_id: "SUP-06",
    intent: "first_day_checklist",
    locale: "nl",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Meestal: je ID, veiligheidsschoenen als de baan die nodig heeft, en comfortabele werkkleding. Je coördinator vertelt je wat de klant verstrekt. Zal ik hen vragen dit te bevestigen voor jouw baan?",
    aliases: ["wat meenemen eerste dag", "eerste werkdag checklist"],
  },
  {
    card_id: "FAQ-FIRST-DAY",
    sup_id: "SUP-06",
    intent: "first_day_checklist",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Zazwyczaj: dowód tożsamości, buty ochronne, jeśli praca ich wymaga, oraz wygodne ubranie robocze. Koordynator powie Ci, co zapewnia klient. Czy mam poprosić o potwierdzenie dla Twojej pracy?",
    aliases: ["co zabrać pierwszego dnia", "pierwszy dzień pracy"],
  },
  {
    card_id: "FAQ-FIRST-DAY",
    sup_id: "SUP-06",
    intent: "first_day_checklist",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "De obicei: actul de identitate, încălțăminte de protecție dacă jobul o cere și haine de lucru confortabile. Coordonatorul îți spune ce oferă clientul. Să îi rog să confirme pentru jobul tău?",
    aliases: ["ce să aduc în prima zi", "prima zi de lucru"],
  },
  // 6. FAQ-BSN (4 locales)
  {
    card_id: "FAQ-BSN",
    sup_id: "SUP-07",
    intent: "bsn_info",
    locale: "en",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat.",
    aliases: ["what is BSN", "how to get BSN", "burgerservicenummer"],
  },
  {
    card_id: "FAQ-BSN",
    sup_id: "SUP-07",
    intent: "bsn_info",
    locale: "nl",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Je BSN is je burgerservicenummer. Je krijgt het wanneer je je inschrijft bij de gemeente, of bij een RNI-loket voor een kort verblijf. Je bureau helpt meestal met het maken van de afspraak. Stuur je BSN nooit in deze chat.",
    aliases: ["wat is BSN", "hoe krijg ik een BSN", "burgerservicenummer"],
  },
  {
    card_id: "FAQ-BSN",
    sup_id: "SUP-07",
    intent: "bsn_info",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "BSN to Twój holenderski numer identyfikacyjny obywatela. Otrzymasz go przy rejestracji w gminie (gemeente) lub w punkcie RNI w przypadku krótkich pobytów. Agencja zazwyczaj pomaga umówić wizytę. Nigdy nie wysyłaj swojego BSN na tym czacie.",
    aliases: ["co to jest BSN", "jak uzyskać BSN"],
  },
  {
    card_id: "FAQ-BSN",
    sup_id: "SUP-07",
    intent: "bsn_info",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "BSN este numărul tău olandez de identificare cetățenească. Îl primești când te înregistrezi la primărie (gemeente) sau la un ghișeu RNI pentru șederi scurte. Agenția te ajută de obicei să faci programarea. Nu trimite niciodată BSN-ul în acest chat.",
    aliases: ["ce este BSN", "cum obțin BSN"],
  },
  // 7. Locale extensions — FAQ-PAYSLIP-LOCATION (nl, pl, ro)
  {
    card_id: "FAQ-PAYSLIP-LOCATION",
    sup_id: "SUP-01",
    intent: "payslip_location",
    locale: "nl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Je vindt je loonstroken in het werknemersportaal onder 'Documenten'. Als je niet kunt inloggen, antwoord 'HELP' en een collega neemt contact met je op.",
    aliases: ["waar vind ik mijn loonstrook", "loonstrook downloaden"],
  },
  {
    card_id: "FAQ-PAYSLIP-LOCATION",
    sup_id: "SUP-01",
    intent: "payslip_location",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Swoje paski płac znajdziesz w portalu pracownika w sekcji 'Dokumenty'. Jeśli nie możesz się zalogować, odpowiedz 'HELP', a kolega skontaktuje się z Tobą.",
    aliases: ["gdzie znajdę pasek płac", "pobierz pasek płac"],
  },
  {
    card_id: "FAQ-PAYSLIP-LOCATION",
    sup_id: "SUP-01",
    intent: "payslip_location",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    fallback_queue: "payroll",
    text: "Îți găsești fluturașii de salariu în portalul angajatului, la secțiunea 'Documente'. Dacă nu te poți autentifica, răspunde 'HELP' și un coleg te va contacta.",
    aliases: ["unde îmi găsesc fluturașul de salariu", "descarcă fluturașul"],
  },
  // 8. Locale extensions — FAQ-HOUSING-CHECKIN (lv, pl, ro)
  {
    card_id: "FAQ-HOUSING-CHECKIN",
    sup_id: "SUP-05",
    intent: "housing_checkin_time",
    locale: "lv",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Laiks, kad varēsi iekļūt mājoklī, ir norādīts tavos ierašanās norādījumos. Ja nepieciešama palīdzība ar ierašanās laiku, atbildi 'HELP', un operāciju komanda palīdzēs.",
    aliases: ["kad varu iekļūt mājoklī", "ierašanās laiks"],
  },
  {
    card_id: "FAQ-HOUSING-CHECKIN",
    sup_id: "SUP-05",
    intent: "housing_checkin_time",
    locale: "pl",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Godzina zameldowania w mieszkaniu jest podana w Twoich instrukcjach przyjazdu. Jeśli potrzebujesz pomocy z godziną przyjazdu, odpowiedz 'HELP', a dział operacyjny pomoże.",
    aliases: ["kiedy mogę wejść do mieszkania", "godzina zameldowania"],
  },
  {
    card_id: "FAQ-HOUSING-CHECKIN",
    sup_id: "SUP-05",
    intent: "housing_checkin_time",
    locale: "ro",
    policy_owner: "SYNTH-OWNER-OPS",
    fallback_queue: "operations",
    text: "Ora check-in-ului pentru locuință este trecută în instrucțiunile tale de sosire. Dacă ai nevoie de ajutor cu ora sosirii, răspunde 'HELP' și echipa de operațiuni te va ajuta.",
    aliases: ["când pot intra în locuință", "ora check-in-ului"],
  },
];

test("Migration 0008 seeds exact 30 approved staging FAQ cards (34 total / 34 servable / 0 conflicts), matches approved draft v1 verbatim, passes frozen schema, is idempotent/reversible, and keeps local untouched", async () => {
  assert.ok(db);
  await resetDb(true); // 0001..0005 + 0007

  assert.equal(MIGRATION_0008_EXPECTED.length, 30);

  const stagingBefore = await listFaqCards(db, "staging");
  assert.equal(stagingBefore.total_count, 4);
  assert.equal(stagingBefore.servable_count, 4);
  const localBefore = await listFaqCards(db, "local");
  assert.equal(localBefore.total_count, 4);
  assert.equal(localBefore.servable_count, 1);
  assert.equal(localBefore.conflicts.length, 1);

  // Apply Migration 0008
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  const stagingAfter = await listFaqCards(db, "staging");
  assert.equal(stagingAfter.total_count, 34);
  assert.equal(stagingAfter.servable_count, 34);
  assert.equal(stagingAfter.conflicts.length, 0);

  for (const exp of MIGRATION_0008_EXPECTED) {
    const found = stagingAfter.cards.find((c) => c.card_id === exp.card_id && c.locale === exp.locale);
    assert.ok(found, `Missing Migration 0008 card ${exp.card_id}/${exp.locale}`);
    assert.equal(found.environment, "staging");
    assert.equal(found.status, "approved");
    assert.equal(found.synthetic, true);
    assert.equal(found.sup_id, exp.sup_id);
    assert.equal(found.intent, exp.intent);
    assert.equal(found.policy_owner, exp.policy_owner);
    assert.equal(found.approved_by, exp.policy_owner);
    assert.equal(found.fallback_queue, exp.fallback_queue);
    assert.equal(found.text, exp.text, `Text mismatch on ${exp.card_id}/${exp.locale}`);
    assert.deepEqual(found.aliases, exp.aliases, `Aliases mismatch on ${exp.card_id}/${exp.locale}`);
    assert.equal(found.updated_by, "seed:migration-0008-staging");
    assert.equal(found.source_ref.includes("synthetic demo staging — NOT client policy"), true);
    assert.equal(containsSensitiveIdentifier(found.text), false, `Sensitive identifier detected on ${exp.card_id}/${exp.locale}`);

    const contractPayload: FaqCardContract = {
      card_id: found.card_id,
      sup_id: found.sup_id,
      intent: found.intent,
      version: found.version,
      locale: found.locale,
      status: found.status,
      environment: found.environment,
      text: found.text,
      aliases: found.aliases,
      policy_owner: found.policy_owner,
      approved_by: found.approved_by,
      source_ref: found.source_ref,
      effective_from: found.effective_from,
      review_by: found.review_by,
      fallback_queue: found.fallback_queue,
      synthetic: found.synthetic,
    };
    assert.equal(
      validateFaqCardSchema(contractPayload),
      true,
      `Card ${exp.card_id}/${exp.locale} failed frozen schema: ${JSON.stringify(validateFaqCardSchema.errors)}`,
    );
  }

  // Idempotent re-run of 0008 up
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  const stagingReapplied = await listFaqCards(db, "staging");
  assert.equal(stagingReapplied.total_count, 34);
  assert.equal(stagingReapplied.servable_count, 34);
  assert.equal(stagingReapplied.conflicts.length, 0);

  // Local seed completely untouched (4 total / 1 servable / 1 conflict)
  const localAfterUp = await listFaqCards(db, "local");
  assert.equal(localAfterUp.total_count, 4);
  assert.equal(localAfterUp.servable_count, 1);
  assert.equal(localAfterUp.conflicts.length, 1);
  assert.deepEqual(
    localAfterUp.cards.map((c) => [c.card_id, c.locale, c.status, c.environment]),
    localBefore.cards.map((c) => [c.card_id, c.locale, c.status, c.environment]),
  );

  // Reversible down removes ONLY the 30 Migration 0008 rows (preserves 0007 rows, operator rows, and local rows)
  await importFaqCardsJson(db, {
    environment: "staging",
    actor: "staff-joost",
    rawJson: [
      {
        card_id: "FAQ-OP-PRESERVED-0008",
        sup_id: "SUP-01",
        intent: "operator_preserved_0008",
        version: 1,
        locale: "en",
        status: "draft",
        environment: "staging",
        text: "[SYNTHETIC] Operator staging draft preserved across migration 0008 rollback.",
        aliases: ["operator preserved"],
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: null,
        source_ref: "notion:03#custom (synthetic)",
        effective_from: "2026-12-08",
        review_by: "2027-03-08",
        fallback_queue: "operations",
        synthetic: true,
      },
    ],
  });

  await migrateFaqCardsStagingApprovedSeed(db, "down");
  const stagingAfterDown = await listFaqCards(db, "staging");
  assert.equal(stagingAfterDown.total_count, 5, "Down must leave 4 migration-0007 rows + 1 operator card");
  assert.equal(stagingAfterDown.servable_count, 4);
  assert.equal(stagingAfterDown.cards.some((c) => c.updated_by === "seed:migration-0008-staging"), false);
  assert.equal(stagingAfterDown.cards.some((c) => c.card_id === "FAQ-OP-PRESERVED-0008"), true);

  const localAfterDown = await listFaqCards(db, "local");
  assert.equal(localAfterDown.total_count, 4);
  assert.equal(localAfterDown.servable_count, 1);

  // Re-apply 0008 up restores all 30 rows cleanly
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  const stagingRestored = await listFaqCards(db, "staging");
  assert.equal(stagingRestored.total_count, 35);
  assert.equal(stagingRestored.servable_count, 34);
  assert.equal(stagingRestored.conflicts.length, 0);
});

test("Migration 0008 HTTP /api/faqs and /api/faqs/serve serve all 34 staging cards (every new intent x locale + extensions) with zero cross-environment leakage", async () => {
  assert.ok(db);
  await resetDb(true);
  await migrateFaqCardsStagingApprovedSeed(db, "up");

  const stagingServer = createDeskServer({
    db,
    environment: "staging",
    inboxId: "synthetic-inbox-staging-0008",
    env: { DESK_STAFF_PASSWORD_JOOST: TEST_STAGING_JOOST_PASS },
  });
  const localServer = createDeskServer({ db, environment: "local", inboxId: "synthetic-inbox-local-0008" });
  await Promise.all([
    new Promise<void>((r) => stagingServer.listen(0, "127.0.0.1", r)),
    new Promise<void>((r) => localServer.listen(0, "127.0.0.1", r)),
  ]);
  const stagingUrl = `http://127.0.0.1:${(stagingServer.address() as AddressInfo).port}`;
  const localUrl = `http://127.0.0.1:${(localServer.address() as AddressInfo).port}`;

  try {
    const [stagingCookie, localCookie] = await Promise.all([
      loginAsJoost(stagingUrl, TEST_STAGING_JOOST_PASS),
      loginAsJoost(localUrl, "joost"),
    ]);

    // 1. Staging /api/faqs -> 34 total / 34 servable / 0 conflicts, staging only
    const stRes = await fetch(`${stagingUrl}/api/faqs`, { headers: { cookie: stagingCookie } });
    assert.equal(stRes.status, 200);
    const stJson = (await stRes.json()) as {
      total_count: number;
      servable_count: number;
      conflicts: unknown[];
      cards: Array<{ card_id: string; locale: string; environment: string; status: string }>;
    };
    assert.equal(stJson.total_count, 34);
    assert.equal(stJson.servable_count, 34);
    assert.equal(stJson.conflicts.length, 0);
    assert.equal(stJson.cards.every((c) => c.environment === "staging" && c.status === "approved"), true);

    // Query param spoof (?environment=local) still returns ONLY staging cards
    const stSpoof = await fetch(`${stagingUrl}/api/faqs?environment=local`, { headers: { cookie: stagingCookie } });
    assert.equal(stSpoof.status, 200);
    const stSpoofJson = (await stSpoof.json()) as typeof stJson;
    assert.equal(stSpoofJson.total_count, 34);
    assert.equal(stSpoofJson.cards.every((c) => c.environment === "staging"), true);

    // Every single one of the 30 new cards serves cleanly in staging via /api/faqs/serve
    for (const exp of MIGRATION_0008_EXPECTED) {
      const serveRes = await fetch(
        `${stagingUrl}/api/faqs/serve?intent=${encodeURIComponent(exp.intent)}&locale=${encodeURIComponent(exp.locale)}`,
        { headers: { cookie: stagingCookie } },
      );
      assert.equal(serveRes.status, 200);
      const serveJson = (await serveRes.json()) as {
        outcome: string;
        card: { card_id: string; locale: string; environment: string; text: string } | null;
      };
      assert.equal(serveJson.outcome, "served", `Expected staging serve for ${exp.intent}/${exp.locale}`);
      assert.equal(serveJson.card?.card_id, exp.card_id);
      assert.equal(serveJson.card?.locale, exp.locale);
      assert.equal(serveJson.card?.environment, "staging");
      assert.equal(serveJson.card?.text, exp.text);
    }

    // 2. Local /api/faqs -> untouched 4 total / 1 servable / 1 conflict, local only
    const locRes = await fetch(`${localUrl}/api/faqs`, { headers: { cookie: localCookie } });
    assert.equal(locRes.status, 200);
    const locJson = (await locRes.json()) as typeof stJson;
    assert.equal(locJson.total_count, 4);
    assert.equal(locJson.servable_count, 1);
    assert.equal(locJson.conflicts.length, 1);
    assert.equal(locJson.cards.every((c) => c.environment === "local"), true);

    // Zero cross-environment leakage: none of the 6 new staging intents or locale extensions serve in local
    for (const [intent, locale] of [
      ["pay_day", "en"],
      ["vakantiegeld", "en"],
      ["loonheffingskorting", "en"],
      ["reserveringen", "en"],
      ["first_day_checklist", "en"],
      ["bsn_info", "en"],
      ["payslip_location", "nl"],
      ["housing_checkin_time", "lv"],
    ] as const) {
      const locServeRes = await fetch(
        `${localUrl}/api/faqs/serve?intent=${encodeURIComponent(intent)}&locale=${encodeURIComponent(locale)}`,
        { headers: { cookie: localCookie } },
      );
      assert.equal(locServeRes.status, 200);
      const locServeJson = (await locServeRes.json()) as { outcome: string; card: unknown };
      assert.deepEqual(
        locServeJson,
        { outcome: "none", card: null },
        `Staging card ${intent}/${locale} must NEVER leak into local`,
      );
    }
  } finally {
    await Promise.all([
      new Promise<void>((r) => stagingServer.close(() => r())),
      new Promise<void>((r) => localServer.close(() => r())),
    ]);
  }
});
