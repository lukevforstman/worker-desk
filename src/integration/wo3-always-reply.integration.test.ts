// WO-3 Real PostgreSQL Integration Tests — Always reply, no silence.
// Verifies on real disposable PostgreSQL 18.7 (synthetic fixtures only, zero skips):
//   1. Unknown question -> SUP-11 human case + 1 pending D1 notice (honest, no invented SLA);
//      second message joining same open case creates NO second notice; replay creates NO second notice.
//   2. Accident -> SUP-12 urgent case + 1 pending reply with kind='safety', idempotency_key='<dedupe>:safety',
//      text starting with 'Call 112', strictly compliant with frozen contracts/reply.schema.json & action.schema.json.
//   3. Complaint / pay / housing -> human case + notice, zero FAQ reply.
//   4. Sick report -> SUP-08 restricted_welfare case + SICK_CASE_NOTICE_TEXT, zero diagnosis stored.
//   5. Non-English -> human case + exact approved ENGLISH_ONLY_NOTICE_TEXT.
//   6. Attachment -> SUP-11 case + ATTACHMENT_NOTICE_TEXT.
//   7. FAQ exact match -> approved card text ONLY, zero extra invented text.
//   8. Kill switch OFF -> case saved, automatic replies held (including safety); re-enable dispatches
//      ONLY already-queued replies once with zero duplicates.
//   9. First-contact disclosure automation line present ONCE on fresh conversation (case notice or FAQ),
//      not repeated on second message, and never pushes 'Call 112' off the front of a safety reply.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { sql, type Kysely } from "kysely";
import type { MetaAdapterConfig } from "../adapter/meta/config.ts";
import { setAutomationEnabled } from "../core/cases/controls.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../core/persistence/database.ts";
import {
  ATTACHMENT_NOTICE_TEXT,
  ENGLISH_ONLY_NOTICE_TEXT,
  FIXED_SICK_CASE_SUMMARY,
  NEW_CASE_NOTICE_TEXT,
  REDACTED_HEALTH_TRANSCRIPT_TEXT,
  SAFETY_112_NOTICE_TEXT,
  SICK_CASE_NOTICE_TEXT,
  SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
  SYNTHETIC_PAYROLL_ACK_TEXT,
} from "../core/policy/policy-engine.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { ensureDeskTables, storeProtectedTranscript } from "../desk/desk-store.ts";
import { dispatchPendingReplies, type OutboundSendRequest } from "./outbound-dispatch.ts";
import { createStage1MetaIngress } from "./stage1-pipeline.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const CARDS = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

const ajv = new Ajv2020({ strict: true, allErrors: true });
const addFormats = addFormatsModule as unknown as (a: Ajv2020) => void;
addFormats(ajv);
const validateReply = ajv.compile(
  JSON.parse(readFileSync(new URL("../../contracts/reply.schema.json", import.meta.url), "utf8")),
);
const validateAction = ajv.compile(
  JSON.parse(readFileSync(new URL("../../contracts/action.schema.json", import.meta.url), "utf8")),
);

const metaConfig: MetaAdapterConfig = {
  environment: "local",
  appSecret: "synth-wo3-meta-secret",
  workerRefSalt: "synth-wo3-meta-salt",
  wabaAllowlist: ["900000000000001"],
  inboxes: [{ phoneNumberId: "900000000000002", inboxId: "inbox-wo3-local" }],
};

let container: StartedPostgreSqlContainer | undefined;
let db: Kysely<PersistenceDatabase>;

class Wo3Postgres extends PostgreSqlContainer {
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

function makeImagePayload(wamid: string, bsuid: string) {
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
                  type: "image",
                  image: { id: "synth-media-id-1", mime_type: "image/jpeg" },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function resetDb(automationEnabled = true): Promise<void> {
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await ensureDeskTables(db);
  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "local",
      inbox_id: "inbox-wo3-local",
      provider_account_id: "900000000000001",
      phone_number_id: "900000000000002",
    })
    .execute();
  if (automationEnabled) {
    await setAutomationEnabled(db, {
      environment: "local",
      automation_enabled: true,
      expected_version: 0,
      actor: "staff-joost",
      at: "2026-12-26T11:50:00.000Z",
    });
  }
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new Wo3Postgres()
    .withDatabase("worker_desk_wo3")
    .withUsername("wo3_fixture")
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
    max: 4,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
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
      console.log("Disposable WO-3 PostgreSQL container removed.");
    }
  }
});

test("WO-3 PG 1: unknown question gets 1 pending notice; second message joining same case and replay create NO second notice", async () => {
  await resetDb(true);
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");
  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: CARDS,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  const msg1 = makeTextPayload("wamid.WO3-UNK-1", "BSUID-UNK-1", "Is there parking at the warehouse?");
  assert.deepEqual(await handle(signedMeta(msg1)), { status: 200, outcome: "processed" });

  // Replay of msg1 -> zero second notice
  assert.deepEqual(await handle(signedMeta(msg1)), { status: 200, outcome: "processed" });

  // Second distinct unknown message in same conversation -> converges onto open SUP-11 case, zero second notice
  const msg2 = makeTextPayload("wamid.WO3-UNK-2", "BSUID-UNK-1", "Also is there a bicycle shed?");
  assert.deepEqual(await handle(signedMeta(msg2)), { status: 200, outcome: "processed" });

  const cases = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.equal(cases.length, 1);
  assert.equal(cases[0]!.sup_id, "SUP-11");

  const replyEffects = await db.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  assert.equal(replyEffects.length, 1, "Exactly one notice per new case (converged & replayed messages create 0 extra)");
  const env = replyEffects[0]!.envelope as Record<string, unknown>;
  assert.equal(validateReply(env), true, `reply schema: ${JSON.stringify(validateReply.errors)}`);
  assert.equal("text" in env, false, "Frozen reply.schema.json forbids text on reply envelope");
  assert.equal(env.kind, "acknowledgment");

  const sent: OutboundSendRequest[] = [];
  const disp = await dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: "wamid.WO3-OUT-UNK-1" };
    },
    { now: fixedNow },
  );
  assert.deepEqual(disp, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
  assert.equal(sent[0]!.text, NEW_CASE_NOTICE_TEXT);
});

test("WO-3 PG 2: accident creates SUP-12 urgent case + kind='safety' reply starting with 'Call 112'", async () => {
  await resetDb(true);
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");
  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: CARDS,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  const payload = makeTextPayload("wamid.WO3-SAFE-1", "BSUID-SAFE-1", "Someone fell from the ladder and is bleeding");
  assert.deepEqual(await handle(signedMeta(payload)), { status: 200, outcome: "processed" });

  const [kase] = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.ok(kase);
  assert.equal(kase.sup_id, "SUP-12");
  assert.equal(kase.queue, "safety");
  assert.equal(kase.severity, "urgent");

  const [decisionRow] = await db.selectFrom("persistence_decisions").selectAll().execute();
  assert.equal(validateAction(decisionRow!.envelope), true, `action schema: ${JSON.stringify(validateAction.errors)}`);

  const [replyRow] = await db.selectFrom("persistence_effects").selectAll().where("kind", "=", "reply").execute();
  assert.ok(replyRow, "SUP-12 accident must create a pending safety reply");
  const replyEnv = replyRow.envelope as Record<string, unknown>;
  assert.equal(validateReply(replyEnv), true, `reply schema: ${JSON.stringify(validateReply.errors)}`);
  assert.equal(replyEnv.kind, "safety");
  assert.equal(replyEnv.idempotency_key, "local:900000000000002:wamid.WO3-SAFE-1:safety");
  assert.equal("text" in replyEnv, false);

  const sent: OutboundSendRequest[] = [];
  const disp = await dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: "wamid.WO3-OUT-SAFE-1" };
    },
    { now: fixedNow },
  );
  assert.deepEqual(disp, { recovered: 0, attempted: 1, accepted: 1, failed: 0, unknown: 0 });
  assert.equal(sent[0]!.kind, "safety");
  assert.equal(sent[0]!.text, SAFETY_112_NOTICE_TEXT);
  assert.ok(sent[0]!.text.startsWith("Call 112"));
});

test("WO-3 PG 3–7: complaint/pay/housing, sick (zero diagnosis), non-English, attachment, and exact FAQ match", async () => {
  await resetDb(true);
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");
  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: CARDS,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  // 3. Pay dispute, housing problem, complaint -> cases + notices, zero FAQ
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-PAY-1", "BSUID-W3-PAY", "My holiday pay is wrong, 200 euro missing"))),
    { status: 200, outcome: "processed" },
  );
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-HSG-1", "BSUID-W3-HSG", "Nobody gave me the house key and check-in time was 3 hours ago"))),
    { status: 200, outcome: "processed" },
  );
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-CMP-1", "BSUID-W3-CMP", "I want to file a complaint about my supervisor"))),
    { status: 200, outcome: "processed" },
  );

  // 4. Sick report -> SUP-08 restricted + SICK_CASE_NOTICE_TEXT, zero diagnosis stored
  const sickBody = "I am sick with fever and cannot come tomorrow";
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-SICK-1", "BSUID-W3-SICK", sickBody))),
    { status: 200, outcome: "processed" },
  );
  const sickEvent = await db
    .selectFrom("persistence_events")
    .selectAll()
    .where("dedupe_key", "=", "local:900000000000002:wamid.WO3-SICK-1")
    .executeTakeFirstOrThrow();
  await storeProtectedTranscript(db, {
    text_ref: String((sickEvent.envelope as Record<string, unknown>).text_ref),
    conversation_id: sickEvent.conversation_id,
    environment: "local",
    body: sickBody,
    created_at: fixedNow().toISOString(),
  });
  const storedSickTr = await sql<{ body: string }>`
    SELECT body FROM desk_transcripts WHERE conversation_id = ${sickEvent.conversation_id}
  `.execute(db);
  assert.equal(storedSickTr.rows[0]?.body, REDACTED_HEALTH_TRANSCRIPT_TEXT);
  assert.equal(storedSickTr.rows[0]?.body.includes("fever"), false);

  // 5. Non-English -> human case + exact ENGLISH_ONLY_NOTICE_TEXT
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-NL-1", "BSUID-W3-NL", "Wanneer krijg ik mijn salaris?"))),
    { status: 200, outcome: "processed" },
  );

  // 6. Attachment -> SUP-11 + ATTACHMENT_NOTICE_TEXT.en
  assert.deepEqual(
    await handle(signedMeta(makeImagePayload("wamid.WO3-ATT-1", "BSUID-W3-ATT"))),
    { status: 200, outcome: "processed" },
  );

  // 7. Exact FAQ match -> approved card text ONLY, zero extra invented text, zero case
  const payslipCard = CARDS.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "en")!;
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-FAQ-1", "BSUID-W3-FAQ", "Where can I get my payslip?"))),
    { status: 200, outcome: "processed" },
  );

  const cases = await db.selectFrom("persistence_cases").selectAll().execute();
  assert.equal(cases.length, 6, "Exactly 6 cases (pay, housing, complaint, sick, non-English, attachment); 0 for FAQ");
  const sickCase = cases.find((c) => c.sup_id === "SUP-08");
  assert.ok(sickCase && sickCase.queue === "restricted_welfare" && sickCase.visibility === "restricted");
  const sickDec = await db
    .selectFrom("persistence_decisions")
    .select(["envelope"])
    .where("event_id", "=", sickEvent.event_id)
    .executeTakeFirstOrThrow();
  assert.ok(JSON.stringify(sickDec.envelope).includes(FIXED_SICK_CASE_SUMMARY));
  assert.equal(JSON.stringify(sickDec.envelope).includes("fever"), false);

  const sentByKey = new Map<string, OutboundSendRequest>();
  let seq = 0;
  const disp = await dispatchPendingReplies(
    db,
    async (req) => {
      sentByKey.set(req.idempotency_key, req);
      return { ok: true, provider_message_id: `wamid.WO3-MIX-${++seq}` };
    },
    { now: fixedNow },
  );
  assert.deepEqual(disp, { recovered: 0, attempted: 7, accepted: 7, failed: 0, unknown: 0 });
  assert.equal(sentByKey.get("local:900000000000002:wamid.WO3-PAY-1:acknowledgment")?.text, SYNTHETIC_PAYROLL_ACK_TEXT);
  assert.equal(sentByKey.get("local:900000000000002:wamid.WO3-HSG-1:acknowledgment")?.text, NEW_CASE_NOTICE_TEXT);
  assert.equal(sentByKey.get("local:900000000000002:wamid.WO3-CMP-1:acknowledgment")?.text, NEW_CASE_NOTICE_TEXT);
  assert.equal(sentByKey.get("local:900000000000002:wamid.WO3-SICK-1:acknowledgment")?.text, SICK_CASE_NOTICE_TEXT);
  assert.equal(sentByKey.get("local:900000000000002:wamid.WO3-NL-1:acknowledgment")?.text, ENGLISH_ONLY_NOTICE_TEXT);
  assert.equal(sentByKey.get("local:900000000000002:wamid.WO3-ATT-1:acknowledgment")?.text, ATTACHMENT_NOTICE_TEXT.en);
  assert.equal(sentByKey.get("local:900000000000002:wamid.WO3-FAQ-1:faq")?.text, payslipCard.text);
});

test("WO-3 PG 8: kill switch OFF saves cases, holds all automatic replies (including safety), and re-enable dispatches queued reply once with zero duplicates", async () => {
  await resetDb(true);
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");
  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: CARDS,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
    now: fixedNow,
  });

  // Queue 1 safety reply + 1 new-case notice while automation is ON
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-KS-SAFE-1", "BSUID-KS-1", "I had an accident at work"))),
    { status: 200, outcome: "processed" },
  );
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-KS-UNK-1", "BSUID-KS-2", "Is there parking at the warehouse?"))),
    { status: 200, outcome: "processed" },
  );

  // Switch kill switch OFF BEFORE dispatch
  await setAutomationEnabled(db, {
    environment: "local",
    automation_enabled: false,
    expected_version: 1,
    actor: "staff-joost",
    at: "2026-12-26T12:01:00.000Z",
  });

  // New safety + unknown messages while OFF still save cases, create 0 new automatic replies
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-KS-OFF-SAFE", "BSUID-KS-3", "A forklift hit me"))),
    { status: 200, outcome: "processed" },
  );
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-KS-OFF-UNK", "BSUID-KS-4", "Where do I return my locker key?"))),
    { status: 200, outcome: "processed" },
  );
  assert.equal((await db.selectFrom("persistence_cases").selectAll().execute()).length, 4);

  // Dispatcher MUST send 0 while kill switch is OFF (both safety and acknowledgment held)
  const offReport = await dispatchPendingReplies(
    db,
    async () => {
      assert.fail("No automatic reply (including safety) may dispatch while kill switch is OFF");
    },
    { now: fixedNow },
  );
  assert.deepEqual(offReport, { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 });

  // Re-enable kill switch -> ONLY the 2 replies queued while ON dispatch, each ONCE, zero duplicates
  await setAutomationEnabled(db, {
    environment: "local",
    automation_enabled: true,
    expected_version: 2,
    actor: "staff-joost",
    at: "2026-12-26T12:02:00.000Z",
  });
  const sentOn: OutboundSendRequest[] = [];
  const onReport1 = await dispatchPendingReplies(
    db,
    async (req) => {
      sentOn.push(req);
      return { ok: true, provider_message_id: `wamid.WO3-KS-OUT-${sentOn.length}` };
    },
    { now: fixedNow },
  );
  assert.deepEqual(onReport1, { recovered: 0, attempted: 2, accepted: 2, failed: 0, unknown: 0 });
  assert.deepEqual(sentOn.map((r) => r.kind).sort(), ["acknowledgment", "safety"]);

  // Second dispatch pass sends 0 duplicates
  const onReport2 = await dispatchPendingReplies(
    db,
    async () => {
      assert.fail("Must never send duplicate notice after re-enable");
    },
    { now: fixedNow },
  );
  assert.deepEqual(onReport2, { recovered: 0, attempted: 0, accepted: 0, failed: 0, unknown: 0 });
});

test("WO-3 PG 9: first-contact automation disclosure prepended once on first case notice, never repeated on second message, and never displaces 'Call 112' on safety", async () => {
  await resetDb(true);
  const fixedNow = () => new Date("2026-12-26T12:00:00.000Z");
  const handle = createStage1MetaIngress(metaConfig, {
    db,
    cards: CARDS,
    resolveContext: () => ({ automation: "auto", firstContact: true, locale: "en" }),
    firstContactDisclosureText: SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
    now: fixedNow,
  });

  // 1. Fresh conversation starts with unknown question -> case notice gets disclosure prepended ONCE
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-FC-1", "BSUID-FC-1", "Is there parking at the warehouse?"))),
    { status: 200, outcome: "processed" },
  );
  // 2. Second message in same conversation is an approved FAQ -> disclosure MUST NOT repeat
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-FC-2", "BSUID-FC-1", "Where can I get my payslip?"))),
    { status: 200, outcome: "processed" },
  );
  // 3. Separate fresh conversation starts with an urgent accident -> reply MUST STILL start with 'Call 112'
  assert.deepEqual(
    await handle(signedMeta(makeTextPayload("wamid.WO3-FC-SAFE", "BSUID-FC-2", "I had an accident at work"))),
    { status: 200, outcome: "processed" },
  );

  const sent: OutboundSendRequest[] = [];
  const disp = await dispatchPendingReplies(
    db,
    async (req) => {
      sent.push(req);
      return { ok: true, provider_message_id: `wamid.WO3-FC-OUT-${sent.length}` };
    },
    { now: fixedNow },
  );
  assert.deepEqual(disp, { recovered: 0, attempted: 3, accepted: 3, failed: 0, unknown: 0 });

  const ackReply = sent.find((r) => r.idempotency_key.includes("WO3-FC-1"))!;
  const faqReply = sent.find((r) => r.idempotency_key.includes("WO3-FC-2"))!;
  const safeReply = sent.find((r) => r.idempotency_key.includes("WO3-FC-SAFE"))!;

  assert.ok(ackReply.text.startsWith(SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT));
  assert.ok(ackReply.text.includes(NEW_CASE_NOTICE_TEXT));
  assert.equal(faqReply.text.includes(SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT), false, "Disclosure must NOT repeat on second message");
  assert.ok(safeReply.text.startsWith("Call 112"), "Safety reply must always lead with Call 112");

  const fcAudits = await db
    .selectFrom("persistence_audit_log")
    .selectAll()
    .where("action", "=", "first_contact_disclosed")
    .execute();
  assert.equal(fcAudits.length, 1);
});
