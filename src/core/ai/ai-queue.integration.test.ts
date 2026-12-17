// Real disposable PostgreSQL 18.7 integration suite for Spec v3 Qwen Brain Connection:
//   - Migration 0009 up / down / reapply + REVOKE ALL FROM PUBLIC check
//   - End-to-end persistent outbound PC Ollama worker (runSinglePcWorkerCycle -> signed HTTP -> desk-server -> PostgreSQL)
//   - Verbatim approved FAQ card reply (0 cases, ignores malicious model prose)
//   - Non-English input -> exact English-only notice + human case + non-PII ai_abstain_metrics row
//   - SUP-08 sick leave -> restricted_welfare (visibility='restricted', private)
//   - 15s PC offline failover sweeper + late submission rejected 409 without overwriting human case
//   - Mid-flight human takeover suppresses automatic FAQ reply
//   - Strict auth isolation: staff cookie rejected on /api/ai-worker/*; worker HMAC rejected on /api/cases & /api/admin/*
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  migrateAiClassificationJobs,
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import { createDeskServer } from "../../desk/desk-server.ts";
import { ensureDeskTables, storeProtectedTranscript } from "../../desk/desk-store.ts";
import {
  enqueueAiClassificationJob,
  sweepExpiredAiClassificationJobs,
} from "./ai-queue-store.ts";
import { signAiWorkerRequest } from "./ai-worker-auth.ts";
import { ENGLISH_ONLY_NOTICE_TEXT } from "./knowledge-pack.ts";
import type { ModelProposal, ModelProvider } from "./model-provider.ts";
import { runSinglePcWorkerCycle } from "./pc-ollama-worker.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class AiQueuePostgres extends PostgreSqlContainer {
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

async function seedInboundEvent(params: {
  inboxId: string;
  conversationId: string;
  workerRef: string;
  body: string;
  nowIso: string;
  automationState?: "auto" | "human";
}): Promise<{ eventId: string; textRef: string }> {
  assert.ok(db);
  const eventId = randomUUID();
  const textRef = `tr_${eventId}`;
  const dedupeKey = `staging:900000000000201:wamid.${eventId}`;

  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: params.conversationId,
      environment: "staging",
      inbox_id: params.inboxId,
      worker_ref: params.workerRef,
      automation_state: params.automationState ?? "auto",
      last_inbound_at: params.nowIso,
    })
    .onConflict((oc) => oc.doNothing())
    .execute();

  await storeProtectedTranscript(db, {
    text_ref: textRef,
    conversation_id: params.conversationId,
    environment: "staging",
    body: params.body,
    created_at: params.nowIso,
  });

  await db
    .insertInto("persistence_events")
    .values({
      event_id: eventId,
      dedupe_key: dedupeKey,
      environment: "staging",
      inbox_id: params.inboxId,
      worker_ref: params.workerRef,
      conversation_id: params.conversationId,
      envelope: JSON.stringify({
        event_id: eventId,
        dedupe_key: dedupeKey,
        environment: "staging",
        inbox_id: params.inboxId,
        provider: "meta_cloud_api",
        provider_account_id: "900000000000101",
        provider_message_id: `wamid.${eventId}`,
        signature_verified: true,
        worker_ref: params.workerRef,
        conversation_id: params.conversationId,
        message_type: "text",
        attachment_present: false,
        text_ref: textRef,
        locale_hint: "en",
        provider_timestamp: params.nowIso,
        received_at: params.nowIso,
      }),
    })
    .execute();

  return { eventId, textRef };
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new AiQueuePostgres()
    .withDatabase("worker_desk_ai_queue")
    .withUsername("ai_queue_test")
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

  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await migrateTriageTaskDeskV1(db, "up");
  await ensureDeskTables(db);
  await migrateFaqCards(db, "up");
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateAiClassificationJobs(db, "up");
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable AI queue PostgreSQL container removed.");
    }
  }
});

test("Migration 0009 applies, rolls down, reapplies cleanly and revokes PUBLIC access", async () => {
  assert.ok(db);
  await migrateAiClassificationJobs(db, "down");
  const gone = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.ai_classification_jobs') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(gone.rows[0]?.exists, false);

  await migrateAiClassificationJobs(db, "up");
  const back = await sql<{ jobs: boolean; metrics: boolean }>`
    SELECT
      to_regclass('public.ai_classification_jobs') IS NOT NULL AS jobs,
      to_regclass('public.ai_abstain_metrics') IS NOT NULL AS metrics
  `.execute(db);
  assert.equal(back.rows[0]?.jobs, true);
  assert.equal(back.rows[0]?.metrics, true);

  const pubPriv = await sql<{ jobs_priv: boolean; metrics_priv: boolean }>`
    SELECT
      has_table_privilege('public', 'public.ai_classification_jobs', 'SELECT') AS jobs_priv,
      has_table_privilege('public', 'public.ai_abstain_metrics', 'SELECT') AS metrics_priv
  `.execute(db);
  assert.equal(pubPriv.rows[0]?.jobs_priv, false, "PUBLIC SELECT on ai_classification_jobs must be revoked");
  assert.equal(pubPriv.rows[0]?.metrics_priv, false, "PUBLIC SELECT on ai_abstain_metrics must be revoked");
});

test("End-to-end persistent outbound PC Ollama worker: FAQ verbatim, non-EN notice+case, SUP-08 sick private, 15s offline sweeper, takeover suppression, and auth isolation", async () => {
  assert.ok(db);
  const inboxId = "inbox-ai-queue-e2e";
  const nowBase = new Date("2026-12-17T12:00:00.000Z");
  let currentNow = nowBase;

  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: inboxId,
      provider_account_id: "900000000000101",
      phone_number_id: "900000000000201",
    })
    .execute();

  const workerCreds = {
    workerId: "luke-pc-ollama-01",
    secret: "synth_ai_worker_hmac_secret_32bytes_ok",
  };

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId,
    now: () => currentNow,
    env: {
      AI_WORKER_ID: workerCreds.workerId,
      AI_WORKER_SECRET: workerCreds.secret,
      DESK_ADMIN_USERNAME: "admin_test",
      DESK_ADMIN_PASSWORD: "admin_test_password",
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 0. Idle poll returns 204 when queue empty
    const idleCycle = await runSinglePcWorkerCycle({
      vpsBaseUrl: baseUrl,
      creds: workerCreds,
      now: () => currentNow,
      providerOverride: { name: "mock-ollama", propose: async () => null },
    });
    assert.deepEqual(idleCycle, { kind: "idle" });

    // 1. Approved EN FAQ match -> verbatim approved card reply, 0 cases created (even if model puts malicious prose in worker_reply_localized!)
    const faqEv = await seedInboundEvent({
      inboxId,
      conversationId: "conv_tg_ai_faq_01",
      workerRef: "worker:tg_ai_faq_01",
      body: "wher is my payslipp",
      nowIso: currentNow.toISOString(),
    });
    await enqueueAiClassificationJob(db, {
      event_id: faqEv.eventId,
      conversation_id: "conv_tg_ai_faq_01",
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: "worker:tg_ai_faq_01",
      text_ref: faqEv.textRef,
      created_at: currentNow.toISOString(),
    });

    const faqProvider: ModelProvider = {
      name: "ollama:qwen3:8b",
      async propose(): Promise<ModelProposal> {
        return {
          detected_language: "en",
          canonical_english_intent: "payslip_location",
          proposed_tool: "answer_faq",
          confidence: 0.94,
          cited_card_id: "FAQ-PAYSLIP-LOCATION",
          case_sup_id: null,
          case_english_summary: null,
          worker_reply_localized: "INJECTED http://evil.example €500",
        };
      },
    };
    const faqRes = await runSinglePcWorkerCycle({
      vpsBaseUrl: baseUrl,
      creds: workerCreds,
      now: () => currentNow,
      providerOverride: faqProvider,
    });
    assert.equal(faqRes.kind, "processed");
    assert.equal(faqRes.vps_status, 200);
    assert.equal(faqRes.vps_outcome, "answer_faq");

    const faqCases = await db
      .selectFrom("persistence_cases")
      .selectAll()
      .where("conversation_id", "=", "conv_tg_ai_faq_01")
      .execute();
    assert.equal(faqCases.length, 0, "Approved FAQ match must create 0 cases");
    const faqDecision = await db
      .selectFrom("persistence_decisions")
      .select(["envelope"])
      .where("event_id", "=", faqEv.eventId)
      .executeTakeFirstOrThrow();
    const faqDecEnv = faqDecision.envelope as { text?: string; faq_ref?: { card_id?: string } };
    assert.equal(faqDecEnv.faq_ref?.card_id, "FAQ-PAYSLIP-LOCATION");
    assert.equal(faqDecEnv.text?.includes("evil.example"), false, "Must send verbatim approved card text, never LLM prose");
    assert.equal(faqDecEnv.text?.includes("Documents"), true);

    // 2. Non-English message (NL) -> EXACT English-only notice + human case + non-PII ai_abstain_metrics
    const nlEv = await seedInboundEvent({
      inboxId,
      conversationId: "conv_tg_ai_nl_02",
      workerRef: "worker:tg_ai_nl_02",
      body: "waar vind ik mijn loonstrook?",
      nowIso: currentNow.toISOString(),
    });
    await enqueueAiClassificationJob(db, {
      event_id: nlEv.eventId,
      conversation_id: "conv_tg_ai_nl_02",
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: "worker:tg_ai_nl_02",
      text_ref: nlEv.textRef,
      created_at: currentNow.toISOString(),
    });
    const nlRes = await runSinglePcWorkerCycle({
      vpsBaseUrl: baseUrl,
      creds: workerCreds,
      now: () => currentNow,
      providerOverride: {
        name: "ollama:qwen3:8b",
        async propose(): Promise<ModelProposal> {
          return {
            detected_language: "nl",
            canonical_english_intent: "payslip_location",
            proposed_tool: "answer_faq",
            confidence: 0.96,
            cited_card_id: "FAQ-PAYSLIP-LOCATION",
            case_sup_id: "SUP-01",
            case_english_summary: "Dutch payslip location request.",
            worker_reply_localized: "",
          };
        },
      },
    });
    assert.equal(nlRes.kind, "processed");
    assert.equal(nlRes.vps_outcome, "english_only_notice_and_case");
    const nlDecision = await db
      .selectFrom("persistence_decisions")
      .select(["envelope"])
      .where("event_id", "=", nlEv.eventId)
      .executeTakeFirstOrThrow();
    assert.equal((nlDecision.envelope as { text?: string }).text, ENGLISH_ONLY_NOTICE_TEXT);
    const nlMetric = await db
      .selectFrom("ai_abstain_metrics")
      .selectAll()
      .where("event_id", "=", nlEv.eventId)
      .executeTakeFirstOrThrow();
    assert.equal(nlMetric.outcome, "english_only_notice_and_case");
    assert.equal(nlMetric.detected_language, "nl");

    // 3. SUP-08 sick leave -> restricted_welfare (visibility='restricted', private)
    const sickEv = await seedInboundEvent({
      inboxId,
      conversationId: "conv_tg_ai_sick_03",
      workerRef: "worker:tg_ai_sick_03",
      body: "I am sick today and cannot work my shift",
      nowIso: currentNow.toISOString(),
    });
    await enqueueAiClassificationJob(db, {
      event_id: sickEv.eventId,
      conversation_id: "conv_tg_ai_sick_03",
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: "worker:tg_ai_sick_03",
      text_ref: sickEv.textRef,
      created_at: currentNow.toISOString(),
    });
    const sickRes = await runSinglePcWorkerCycle({
      vpsBaseUrl: baseUrl,
      creds: workerCreds,
      now: () => currentNow,
      providerOverride: {
        name: "ollama:qwen3:8b",
        async propose(): Promise<ModelProposal> {
          return {
            detected_language: "en",
            canonical_english_intent: "sick_leave_report",
            proposed_tool: "create_case",
            confidence: 0.91,
            cited_card_id: null,
            case_sup_id: "SUP-08",
            case_english_summary: "Worker reported unable to work shift today.",
            worker_reply_localized: "",
          };
        },
      },
    });
    assert.equal(sickRes.kind, "processed");
    assert.equal(sickRes.vps_outcome, "create_case");
    const sickCase = await db
      .selectFrom("persistence_cases")
      .selectAll()
      .where("conversation_id", "=", "conv_tg_ai_sick_03")
      .executeTakeFirstOrThrow();
    assert.equal(sickCase.sup_id, "SUP-08");
    assert.equal(sickCase.queue, "restricted_welfare");
    assert.equal(sickCase.visibility, "restricted");

    // 4. 15s PC offline failover sweeper + late worker result returns 409 without overwriting human case
    const offlineEv = await seedInboundEvent({
      inboxId,
      conversationId: "conv_tg_ai_offline_04",
      workerRef: "worker:tg_ai_offline_04",
      body: "where is my payslip",
      nowIso: currentNow.toISOString(),
    });
    const { job_id: offlineJobId } = await enqueueAiClassificationJob(db, {
      event_id: offlineEv.eventId,
      conversation_id: "conv_tg_ai_offline_04",
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: "worker:tg_ai_offline_04",
      text_ref: offlineEv.textRef,
      created_at: currentNow.toISOString(),
    });

    // Lease the job, then advance clock by 16s to simulate PC going offline mid-inference
    const leaseBody = JSON.stringify({ model: "qwen3:8b" });
    const leaseRes = await fetch(`${baseUrl}/api/ai-worker/lease`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signAiWorkerRequest({ creds: workerCreds, method: "POST", pathname: "/api/ai-worker/lease", rawBody: leaseBody, now: currentNow }),
      },
      body: leaseBody,
    });
    assert.equal(leaseRes.status, 200);
    const { job: leasedOffline } = (await leaseRes.json()) as { job: { job_id: string; lease_token: string } };
    assert.equal(leasedOffline.job_id, offlineJobId);

    currentNow = new Date(currentNow.getTime() + 16_000);
    const swept = await sweepExpiredAiClassificationJobs(db, { environment: "staging", now: currentNow });
    assert.equal(swept.expired, 1);
    assert.equal(swept.case_ids.length, 1);

    // Late PC result submission -> 409 lease_expired_or_mismatch
    const lateBody = JSON.stringify({
      job_id: offlineJobId,
      lease_token: leasedOffline.lease_token,
      proposal: {
        detected_language: "en",
        canonical_english_intent: "payslip_location",
        proposed_tool: "answer_faq",
        confidence: 0.99,
        cited_card_id: "FAQ-PAYSLIP-LOCATION",
        case_sup_id: null,
        case_english_summary: null,
        worker_reply_localized: "",
      },
    });
    const lateRes = await fetch(`${baseUrl}/api/ai-worker/result`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signAiWorkerRequest({ creds: workerCreds, method: "POST", pathname: "/api/ai-worker/result", rawBody: lateBody, now: currentNow }),
      },
      body: lateBody,
    });
    assert.equal(lateRes.status, 409, "Late PC result after 15s expiry must be rejected 409");

    // 5. Mid-flight human takeover suppresses automatic FAQ reply
    const takeoverEv = await seedInboundEvent({
      inboxId,
      conversationId: "conv_tg_ai_takeover_05",
      workerRef: "worker:tg_ai_takeover_05",
      body: "where is my payslip",
      nowIso: currentNow.toISOString(),
      automationState: "human",
    });
    await enqueueAiClassificationJob(db, {
      event_id: takeoverEv.eventId,
      conversation_id: "conv_tg_ai_takeover_05",
      environment: "staging",
      inbox_id: inboxId,
      worker_ref: "worker:tg_ai_takeover_05",
      text_ref: takeoverEv.textRef,
      created_at: currentNow.toISOString(),
    });
    const takeoverRes = await runSinglePcWorkerCycle({
      vpsBaseUrl: baseUrl,
      creds: workerCreds,
      now: () => currentNow,
      providerOverride: faqProvider,
    });
    assert.equal(takeoverRes.kind, "processed");
    assert.equal(takeoverRes.vps_outcome, "suppressed_by_takeover_or_kill_switch");

    // 6. Strict Auth Isolation: Staff cookie rejected on /api/ai-worker/*; worker HMAC rejected on /api/cases & /api/admin/health
    const staffLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    const staffCookie = (staffLogin.headers.get("set-cookie") ?? "").split(";")[0]!;
    const staffToWorker = await fetch(`${baseUrl}/api/ai-worker/lease`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: staffCookie },
      body: "{}",
    });
    assert.equal(staffToWorker.status, 401, "Staff cookie must NEVER access /api/ai-worker/*");

    const workerToCases = await fetch(`${baseUrl}/api/cases`, {
      method: "GET",
      headers: signAiWorkerRequest({ creds: workerCreds, method: "GET", pathname: "/api/cases", rawBody: "", now: currentNow }),
    });
    assert.equal(workerToCases.status, 401, "AI worker HMAC must NEVER access /api/cases");

    const workerToAdmin = await fetch(`${baseUrl}/api/admin/health`, {
      method: "GET",
      headers: signAiWorkerRequest({ creds: workerCreds, method: "GET", pathname: "/api/admin/health", rawBody: "", now: currentNow }),
    });
    assert.equal(workerToAdmin.status, 401, "AI worker HMAC must NEVER access /api/admin/health");

    // Invalid UUID job_id -> 400 invalid_job_id
    const badUuidBody = JSON.stringify({ job_id: "not-a-uuid", lease_token: "abc", proposal: null });
    const badUuidRes = await fetch(`${baseUrl}/api/ai-worker/result`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signAiWorkerRequest({ creds: workerCreds, method: "POST", pathname: "/api/ai-worker/result", rawBody: badUuidBody, now: currentNow }),
      },
      body: badUuidBody,
    });
    assert.equal(badUuidRes.status, 400);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
