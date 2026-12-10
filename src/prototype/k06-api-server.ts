// K06 Staff Dashboard Interactive Prototype — Local Operational API & Static Host
// SYNTHETIC DATA ONLY — Disposable PostgreSQL 18.7, Real Stage 1 Backend (S1–S4).
// Reuses:
//   - createWebhookHttpServer + createStage1MetaIngress (signed Meta webhook HTTP)
//   - dispatchPendingReplies + simulated OutboundSender
//   - claimCaseWithTakeover (S3), transitionCase (S2), handbackConversationToAuto (S4)
//   - Server-side RBAC filtering for restricted payroll/safety queues based on staff persona
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  FIXTURES,
  PHONE_NUMBER_ID,
  WABA,
  config as adapterConfig,
  fixture as metaFixture,
  sign,
} from "../adapter/meta/test-support.ts";
import {
  ControlError,
  getAutomationControl,
  isWithin24hReplyWindow,
  setAutomationEnabled,
} from "../core/cases/controls.ts";
import { HandbackError, handbackConversationToAuto } from "../core/cases/handback.ts";
import { CaseLifecycleError, transitionCase, type CaseActorScope } from "../core/cases/lifecycle.ts";
import { claimCaseWithTakeover } from "../core/cases/takeover.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type CaseQueue,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createWebhookHttpServer } from "../integration/http-webhook.ts";
import {
  applyDeliveryStatus,
  dispatchPendingReplies,
  type OutboundSendRequest,
} from "../integration/outbound-dispatch.ts";
import {
  SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
  createStage1MetaIngress,
} from "../integration/stage1-pipeline.ts";

const PORT = Number(process.env.PORT ?? "8791");
const VERIFY_TOKEN = `synth-k06-${randomBytes(8).toString("hex")}`;
const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const distDir = fileURLToPath(new URL("../../apps/staff-dashboard/dist", import.meta.url));

const cards = JSON.parse(
  readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

const inbox = {
  environment: "local" as const,
  inbox_id: "synthetic-inbox-one",
  provider_account_id: WABA,
  phone_number_id: PHONE_NUMBER_ID,
};

interface StaffPersona {
  actor: string;
  name: string;
  role_en: string;
  role_nl: string;
  allowedQueues: CaseQueue[];
}

const STAFF_PERSONAS: Record<string, StaffPersona> = {
  "staff-joost": {
    actor: "staff-joost",
    name: "Joost van Dijk",
    role_en: "Operations & Payroll Lead",
    role_nl: "Teamleider Operatie & Salaris",
    allowedQueues: ["payroll", "operations", "intake", "safety"],
  },
  "staff-elvijs": {
    actor: "staff-elvijs",
    name: "Elvijs Bērziņš",
    role_en: "Intake Coordinator (No Payroll)",
    role_nl: "Intake Coördinator (Geen Salaris)",
    allowedQueues: ["intake", "operations"],
  },
};

const SYNTHETIC_WORKERS: Array<{
  key: string;
  name: string;
  locale: "en" | "nl";
  site: string;
  shift: string;
  bsuid: string;
  waId: string;
}> = [
  {
    key: "tomasz",
    name: "Tomasz Kowalski (Synthetic)",
    locale: "en",
    site: "Bleskensgraaf Logistics Hub A",
    shift: "Day shift · 07:00–15:30",
    bsuid: "BSUID-SYNTH-WORKER-001",
    waId: "31600000001",
  },
  {
    key: "elena",
    name: "Elena Marin (Synthetic)",
    locale: "en",
    site: "Gorinchem Packaging Site",
    shift: "Early shift · 06:00–14:30",
    bsuid: "BSUID-SYNTH-WORKER-009",
    waId: "31600000009",
  },
  {
    key: "marek",
    name: "Marek Wiśniewski (Synthetic)",
    locale: "nl",
    site: "Alblasserdam Cold Store",
    shift: "Late shift · 14:30–23:00",
    bsuid: "BSUID-SYNTH-WORKER-003",
    waId: "31600000003",
  },
];

class K06Postgres extends PostgreSqlContainer {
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

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function resolvePersona(req: IncomingMessage): StaffPersona {
  const header = typeof req.headers["x-staff-actor"] === "string" ? req.headers["x-staff-actor"] : "staff-joost";
  return STAFF_PERSONAS[header] ?? STAFF_PERSONAS["staff-joost"]!;
}

function buildSyntheticPayload(
  preset: string,
  seq: number,
  workerKey?: string,
): { label: string; bodyText: string; restricted: boolean; payload: Record<string, unknown> } {
  const presets: Record<
    string,
    { file: string; label: string; overrideBody?: string; restricted: boolean; defaultWorker: string }
  > = {
    payslip: {
      file: FIXTURES.payslip,
      label: "FAQ: Payslip question",
      restricted: false,
      defaultWorker: "tomasz",
    },
    missing_hours: {
      file: FIXTURES.missingHours,
      label: "Payroll Dispute (SUP-02)",
      restricted: true,
      defaultWorker: "tomasz",
    },
    safety: {
      file: FIXTURES.safety,
      label: "Urgent Safety (SUP-12)",
      restricted: true,
      defaultWorker: "tomasz",
    },
    pickup: {
      file: FIXTURES.pickup,
      label: "Missed Pickup (SUP-04)",
      restricted: false,
      defaultWorker: "elena",
    },
    human: {
      file: FIXTURES.payslip,
      label: "Human Handoff (SUP-10)",
      overrideBody: "I want to speak to a human coordinator please.",
      restricted: false,
      defaultWorker: "tomasz",
    },
  };

  const chosen = presets[preset] ?? presets.payslip!;
  const cloned = JSON.parse(JSON.stringify(metaFixture(chosen.file))) as {
    entry: Array<{
      changes: Array<{
        value: {
          contacts?: Array<{ wa_id?: string; user_id?: string; profile?: { name?: string } }>;
          messages: Array<{ id: string; from?: string; from_user_id?: string; timestamp: string; text?: { body: string } }>;
        };
      }>;
    }>;
  };

  const val = cloned.entry[0]!.changes[0]!.value;
  const msg = val.messages[0]!;
  msg.id = `wamid.SYNTH-K06-${preset.toUpperCase()}-${seq}`;
  msg.timestamp = String(Math.floor(Date.now() / 1000));
  if (chosen.overrideBody && msg.text) {
    msg.text.body = chosen.overrideBody;
  }

  // Optional worker override (e.g. Marek)
  if (workerKey && workerKey !== chosen.defaultWorker) {
    const w = SYNTHETIC_WORKERS.find((item) => item.key === workerKey);
    if (w) {
      if (msg.from_user_id !== undefined) msg.from_user_id = w.bsuid;
      if (msg.from !== undefined) msg.from = w.waId;
      if (val.contacts?.[0]) {
        if (val.contacts[0].user_id !== undefined) val.contacts[0].user_id = w.bsuid;
        if (val.contacts[0].wa_id !== undefined) val.contacts[0].wa_id = w.waId;
      }
    }
  }

  return {
    label: chosen.label,
    bodyText: msg.text?.body ?? "(attachment)",
    restricted: chosen.restricted,
    payload: cloned as unknown as Record<string, unknown>,
  };
}

async function main() {
  const disposable = new K06Postgres()
    .withDatabase("worker_desk_k06")
    .withUsername("k06_demo")
    .withPassword(randomBytes(24).toString("hex"));

  let container: StartedPostgreSqlContainer | undefined;
  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }

  const db = openPersistenceDatabase({
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 8,
  });

  // Prototype-only ephemeral transcript + simulated staff reply store (real PostgreSQL stores redacted events only).
  const inboundTranscripts = new Map<string, { body: string; restricted: boolean; at: string; workerName: string }>();
  const simulatedStaffReplies = new Map<
    string,
    Array<{ id: string; actor: string; actorName: string; text: string; kind: "reply" | "note"; at: string }>
  >();
  const workerMetaByConv = new Map<
    string,
    { name: string; locale: "en" | "nl"; site: string; shift: string }
  >();

  let messageSeq = 1;
  let outboundSeq = 1;
  let lastSignedPayload: { label: string; bodyText: string; restricted: boolean; payload: Record<string, unknown> } | null = null;
  let pendingInboundMeta: { body: string; restricted: boolean; workerKey: string } | null = null;

  const ingress = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: true, locale: "en" }),
    firstContactDisclosureText: SYNTHETIC_FIRST_CONTACT_DISCLOSURE_TEXT,
    statusSink: async (obs) => {
      await applyDeliveryStatus(db, obs);
    },
    onReceipt: (receipt) => {
      if (receipt.status === "committed" && pendingInboundMeta) {
        const w = SYNTHETIC_WORKERS.find((item) => item.key === pendingInboundMeta!.workerKey) ?? SYNTHETIC_WORKERS[0]!;
        workerMetaByConv.set(receipt.conversation_id, {
          name: w.name,
          locale: w.locale,
          site: w.site,
          shift: w.shift,
        });
        inboundTranscripts.set(receipt.event_id, {
          body: pendingInboundMeta.body,
          restricted: pendingInboundMeta.restricted,
          at: new Date().toISOString(),
          workerName: w.name,
        });
      }
    },
  });

  const webhookServer: Server = createWebhookHttpServer({ verifyToken: VERIFY_TOKEN, ingress });
  await new Promise<void>((resolve) => webhookServer.listen(0, "127.0.0.1", resolve));
  const webhookUrl = `http://127.0.0.1:${(webhookServer.address() as AddressInfo).port}/webhook`;

  async function postSigned(item: { bodyText: string; restricted: boolean; payload: Record<string, unknown> }, workerKey: string) {
    pendingInboundMeta = { body: item.bodyText, restricted: item.restricted, workerKey };
    try {
      const rawBody = Buffer.from(JSON.stringify(item.payload), "utf8");
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": sign(rawBody) },
        body: rawBody,
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    } finally {
      pendingInboundMeta = null;
    }
  }

  async function resetSchema(seedDemo: boolean) {
    await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
    await migrateSlice1(db, "up");
    await migrateStage1Lifecycle(db, "up");
    await db.insertInto("persistence_inboxes").values(inbox).execute();
    inboundTranscripts.clear();
    simulatedStaffReplies.clear();
    workerMetaByConv.clear();
    lastSignedPayload = null;
    messageSeq = 1;
    outboundSeq = 1;

    if (seedDemo) {
      // Seed 3 realistic synthetic conversations through the REAL signed HTTP webhook:
      // 1. Marek: FAQ answered automatically (dispatched -> ACCEPTED)
      const marekFaq = buildSyntheticPayload("payslip", messageSeq++, "marek");
      await postSigned(marekFaq, "marek");
      await dispatchPendingReplies(db, async () => ({
        ok: true,
        provider_message_id: `wamid.SYNTH-OUT-${outboundSeq++}`,
      }));

      // 2. Elena: Missed pickup SUP-04 (open, operations queue)
      const elenaPickup = buildSyntheticPayload("pickup", messageSeq++, "elena");
      await postSigned(elenaPickup, "elena");

      // 3. Tomasz: Pending FAQ + Payroll Dispute SUP-02 (open, restricted payroll queue, pending ack)
      const tomaszFaq = buildSyntheticPayload("payslip", messageSeq++, "tomasz");
      await postSigned(tomaszFaq, "tomasz");
      const tomaszPayroll = buildSyntheticPayload("missing_hours", messageSeq++, "tomasz");
      await postSigned(tomaszPayroll, "tomasz");
      lastSignedPayload = tomaszPayroll;
    }
  }

  await resetSchema(true);

  const apiServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
      const path = url.pathname;
      const persona = resolvePersona(req);
      const actorScope: CaseActorScope = {
        environment: "local",
        inbox_id: inbox.inbox_id,
        actor: persona.actor,
        allowedQueues: persona.allowedQueues,
      };

      if (req.method === "GET" && path === "/api/workspace") {
        const conversations = await db.selectFrom("persistence_conversations").selectAll().execute();
        const allCases = await db.selectFrom("persistence_cases").selectAll().orderBy("created_at", "desc").execute();
        const events = await db.selectFrom("persistence_events").selectAll().execute();
        const repliesRes = await sql<{
          effect_id: string;
          event_id: string;
          conversation_id: string;
          envelope: Record<string, unknown>;
          decision_text: string | null;
        }>`
          SELECT e.effect_id, e.event_id, ev.conversation_id, e.envelope,
                 (d.envelope->>'text') AS decision_text
          FROM persistence_effects e
          JOIN persistence_events ev ON ev.event_id = e.event_id
          JOIN persistence_decisions d ON d.event_id = e.event_id
          WHERE e.kind = 'reply'
          ORDER BY e.event_id ASC
        `.execute(db);
        const audits = await db
          .selectFrom("persistence_audit_log")
          .selectAll()
          .orderBy("at", "desc")
          .limit(40)
          .execute();

        // Server-side RBAC enforcement: filter restricted cases not in persona.allowedQueues!
        const visibleCases = allCases.filter((c) => persona.allowedQueues.includes(c.queue));
        const restrictedHiddenCount = allCases.length - visibleCases.length;

        const convSummaries = conversations.map((conv) => {
          const convCases = visibleCases.filter((c) => c.conversation_id === conv.conversation_id);
          const hiddenConvCases = allCases.filter(
            (c) => c.conversation_id === conv.conversation_id && !persona.allowedQueues.includes(c.queue),
          ).length;
          const convEvents = events.filter((e) => e.conversation_id === conv.conversation_id);
          const convReplies = repliesRes.rows.filter((r) => r.conversation_id === conv.conversation_id);
          const staffMsgs = simulatedStaffReplies.get(conv.conversation_id) ?? [];
          const meta = workerMetaByConv.get(conv.conversation_id) ?? {
            name: `Synthetic Worker (${conv.worker_ref.slice(0, 8)})`,
            locale: "en" as const,
            site: "Bleskensgraaf Logistics",
            shift: "Day shift",
          };

          const timeline: Array<{
            id: string;
            type: "worker" | "reply" | "staff_simulated" | "note_simulated" | "audit";
            at: string;
            title: string;
            body: string;
            badge?: string;
            simulated?: boolean;
            redacted?: boolean;
          }> = [];

          for (const ev of convEvents) {
            const env = ev.envelope as Record<string, unknown>;
            const tr = inboundTranscripts.get(ev.event_id);
            const isRestrictedAndForbidden = Boolean(tr?.restricted && !persona.allowedQueues.includes("payroll"));
            timeline.push({
              id: `ev-${ev.event_id}`,
              type: "worker",
              at: typeof env.received_at === "string" ? env.received_at : new Date().toISOString(),
              title: meta.name,
              body: isRestrictedAndForbidden
                ? "[Restricted payroll/safety message — access controlled server-side]"
                : tr?.body ?? "[Redacted synthetic inbound message]",
              redacted: isRestrictedAndForbidden,
            });
          }

          for (const r of convReplies) {
            const env = r.envelope;
            timeline.push({
              id: `rep-${r.effect_id}`,
              type: "reply",
              at: typeof env.created_at === "string" ? env.created_at : new Date().toISOString(),
              title: env.kind === "acknowledgment" ? "Automated Acknowledgment" : "Approved FAQ Reply",
              body: r.decision_text ?? "(no text)",
              badge: String(env.state ?? "pending"),
            });
          }

          for (const sm of staffMsgs) {
            timeline.push({
              id: sm.id,
              type: sm.kind === "note" ? "note_simulated" : "staff_simulated",
              at: sm.at,
              title: sm.kind === "note" ? `${sm.actorName} (Internal Note)` : sm.actorName,
              body: sm.text,
              badge: sm.kind === "note" ? "internal_note" : "simulated",
              simulated: true,
            });
          }

          // Include redacted conversation/case audit milestones inline in timeline
          const convCaseIds = new Set(convCases.map((c) => c.case_id));
          for (const a of audits) {
            const belongs =
              (a.entity_kind === "conversation" && a.entity_id === conv.conversation_id) ||
              (a.entity_kind === "case" && convCaseIds.has(a.entity_id));
            if (belongs) {
              timeline.push({
                id: `aud-${a.audit_id}`,
                type: "audit",
                at: a.at instanceof Date ? a.at.toISOString() : String(a.at),
                title: a.actor,
                body: `${a.action.replace(/_/g, " ")} (rev ${a.revision ?? 0})`,
              });
            }
          }

          timeline.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

          const within24h = isWithin24hReplyWindow(conv.last_inbound_at, new Date());

          return {
            conversation_id: conv.conversation_id,
            worker_ref: conv.worker_ref,
            worker: meta,
            automation_state: conv.automation_state,
            automation_version: conv.automation_version,
            first_contact_disclosed_at: conv.first_contact_disclosed_at,
            last_inbound_at: conv.last_inbound_at,
            within_24h_window: within24h,
            cases: convCases,
            hidden_restricted_cases: hiddenConvCases,
            pending_replies_count: convReplies.filter((r) => r.envelope.state === "pending").length,
            timeline,
          };
        });

        // Sort conversations by operational priority: urgent/restricted open cases first, then newest activity
        convSummaries.sort((a, b) => {
          const score = (c: (typeof convSummaries)[number]) => {
            if (c.cases.some((k) => k.state !== "resolved" && k.severity === "urgent")) return 4;
            if (c.cases.some((k) => k.state !== "resolved" && k.visibility === "restricted")) return 3;
            if (c.cases.some((k) => k.state !== "resolved")) return 2;
            return 1;
          };
          const diff = score(b) - score(a);
          if (diff !== 0) return diff;
          const tA = a.last_inbound_at ? new Date(a.last_inbound_at).getTime() : 0;
          const tB = b.last_inbound_at ? new Date(b.last_inbound_at).getTime() : 0;
          return tB - tA;
        });

        const automationControl = await getAutomationControl(db, "local");

        sendJson(res, 200, {
          persona,
          personas: Object.values(STAFF_PERSONAS),
          automation_control: automationControl,
          stats: {
            events_total: events.length,
            conversations_total: conversations.length,
            cases_visible: visibleCases.length,
            cases_restricted_hidden: restrictedHiddenCount,
            replies_total: repliesRes.rows.length,
            replies_pending: repliesRes.rows.filter((r) => r.envelope.state === "pending").length,
          },
          has_last_payload: Boolean(lastSignedPayload),
          last_payload_label: lastSignedPayload?.label ?? null,
          conversations: convSummaries,
          audits,
        });
        return;
      }

      if (req.method === "POST" && path === "/api/devtools/simulate-inbound") {
        const body = await readJsonBody(req);
        const replay = body.replay === true;
        if (replay) {
          if (!lastSignedPayload) {
            sendJson(res, 400, { error: "no_previous_payload" });
            return;
          }
          const result = await postSigned(lastSignedPayload, "tomasz");
          sendJson(res, 200, { ok: true, replay: true, label: lastSignedPayload.label, webhook: result });
          return;
        }
        const preset = typeof body.preset === "string" ? body.preset : "payslip";
        const workerKey = typeof body.worker === "string" ? body.worker : preset === "pickup" ? "elena" : "tomasz";
        const built = buildSyntheticPayload(preset, messageSeq++, workerKey);
        lastSignedPayload = built;
        const result = await postSigned(built, workerKey);
        sendJson(res, 200, { ok: true, replay: false, label: built.label, webhook: result });
        return;
      }

      if (req.method === "POST" && path === "/api/devtools/dispatch") {
        const sent: Array<{ kind: string; text: string; provider_message_id: string }> = [];
        const summary = await dispatchPendingReplies(db, async (reqOut: OutboundSendRequest) => {
          const pmid = `wamid.SYNTH-OUT-${outboundSeq++}`;
          sent.push({ kind: reqOut.kind, text: reqOut.text, provider_message_id: pmid });
          return { ok: true, provider_message_id: pmid };
        });
        sendJson(res, 200, { ok: true, summary, sent });
        return;
      }

      if (req.method === "POST" && path === "/api/controls/automation") {
        if (!persona.allowedQueues.includes("payroll")) {
          sendJson(res, 403, { error: "forbidden", message: "Only Operations & Payroll Lead may toggle the global kill switch." });
          return;
        }
        const body = await readJsonBody(req);
        const result = await setAutomationEnabled(db, {
          environment: "local",
          automation_enabled: body.automation_enabled === true,
          expected_version: Number(body.expected_version),
          actor: persona.actor,
          at: new Date().toISOString(),
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      if (req.method === "POST" && path === "/api/devtools/expire-window") {
        const body = await readJsonBody(req);
        const convId = typeof body.conversation_id === "string" ? body.conversation_id : "";
        if (!convId) {
          sendJson(res, 400, { error: "missing_conversation_id" });
          return;
        }
        await sql`
          UPDATE persistence_conversations
          SET last_inbound_at = NOW() - interval '25 hours'
          WHERE conversation_id = ${convId}
        `.execute(db);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && path === "/api/devtools/reset") {
        const body = await readJsonBody(req);
        await resetSchema(body.seed !== false);
        sendJson(res, 200, { ok: true });
        return;
      }

      const staffReplyMatch = path.match(/^\/api\/conversations\/([^/]+)\/staff-reply$/);
      if (req.method === "POST" && staffReplyMatch) {
        const convId = decodeURIComponent(staffReplyMatch[1]!);
        const body = await readJsonBody(req);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        const kind = body.kind === "note" ? "note" : "reply";
        if (!text) {
          sendJson(res, 400, { error: "empty_message" });
          return;
        }
        if (kind === "reply") {
          const conv = await db
            .selectFrom("persistence_conversations")
            .select(["automation_state", "last_inbound_at"])
            .where("conversation_id", "=", convId)
            .executeTakeFirst();
          if (!conv || conv.automation_state !== "human") {
            sendJson(res, 409, { error: "takeover_required", message: "Claim a case to enter HUMAN mode before replying." });
            return;
          }
          if (!isWithin24hReplyWindow(conv.last_inbound_at, new Date())) {
            sendJson(res, 409, { error: "window_expired", message: "24-hour WhatsApp reply window expired. Use an approved template or internal note." });
            return;
          }
        }
        const list = simulatedStaffReplies.get(convId) ?? [];
        list.push({
          id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          actor: persona.actor,
          actorName: persona.name,
          text,
          kind,
          at: new Date().toISOString(),
        });
        simulatedStaffReplies.set(convId, list);
        sendJson(res, 200, { ok: true, simulated: true, kind });
        return;
      }

      const caseClaimMatch = path.match(/^\/api\/cases\/([^/]+)\/claim$/);
      if (req.method === "POST" && caseClaimMatch) {
        const body = await readJsonBody(req);
        const result = await claimCaseWithTakeover(db, {
          case_id: caseClaimMatch[1]!,
          expected_version: Number(body.expected_version),
          scope: actorScope,
          at: new Date().toISOString(),
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      const caseActionMatch = path.match(/^\/api\/cases\/([^/]+)\/(wait|resolve|reopen)$/);
      if (req.method === "POST" && caseActionMatch) {
        const body = await readJsonBody(req);
        const caseId = caseActionMatch[1]!;
        const action = caseActionMatch[2] as "wait" | "resolve" | "reopen";
        const nowIso = new Date().toISOString();
        const expectedVersion = Number(body.expected_version);
        const result =
          action === "wait"
            ? await transitionCase(db, {
                kind: "wait",
                case_id: caseId,
                expected_version: expectedVersion,
                next_update_due: new Date(Date.now() + 2 * 3600_000).toISOString(),
                scope: actorScope,
                at: nowIso,
              })
            : action === "resolve"
              ? await transitionCase(db, {
                  kind: "resolve",
                  case_id: caseId,
                  expected_version: expectedVersion,
                  outcome: { code: "action_completed", confirmed_by: persona.actor, confirmed_at: nowIso },
                  scope: actorScope,
                  at: nowIso,
                })
              : await transitionCase(db, {
                  kind: "reopen",
                  case_id: caseId,
                  expected_version: expectedVersion,
                  reason: "Operator reopened case for follow-up",
                  scope: actorScope,
                  at: nowIso,
                });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      const handbackMatch = path.match(/^\/api\/conversations\/([^/]+)\/handback$/);
      if (req.method === "POST" && handbackMatch) {
        const body = await readJsonBody(req);
        const result = await handbackConversationToAuto(db, {
          conversation_id: decodeURIComponent(handbackMatch[1]!),
          expected_automation_version: Number(body.expected_automation_version),
          scope: { environment: "local", inbox_id: inbox.inbox_id, actor: persona.actor },
          at: new Date().toISOString(),
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      // Serve built React + Vite SPA static files from apps/staff-dashboard/dist
      const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
      const safePath = normalize(join(distDir, rel));
      if (safePath.startsWith(distDir) && existsSync(safePath)) {
        const ext = extname(safePath);
        res.writeHead(200, { "content-type": MIME[ext] ?? "application/octet-stream" });
        res.end(readFileSync(safePath));
        return;
      }
      const fallback = join(distDir, "index.html");
      if (existsSync(fallback)) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(fallback));
        return;
      }

      sendJson(res, 404, { error: "Not found (run npm run build in apps/staff-dashboard)" });
    } catch (err) {
      if (err instanceof HandbackError || err instanceof ControlError) {
        sendJson(res, 409, { error: err.code, message: err.message });
        return;
      }
      if (err instanceof CaseLifecycleError) {
        const status = err.reason === "forbidden" ? 403 : 409;
        sendJson(res, status, { error: err.reason, message: err.message });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal error" });
    }
  });

  await new Promise<void>((resolve) => apiServer.listen(PORT, "127.0.0.1", resolve));
  console.log(`K06_STAFF_DASHBOARD_READY http://127.0.0.1:${PORT} (PostgreSQL 18.7 disposable, synthetic only)`);

  const shutdown = async () => {
    apiServer.close();
    webhookServer.close();
    await db.destroy();
    if (container) {
      await container.stop({ remove: true, removeVolumes: true });
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
