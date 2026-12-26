// WD-2 (demo only — NOT production): Runnable WAHA -> Worker Desk PostgreSQL intake & reply bridge.
// Connects to PostgreSQL via DATABASE_URL, ensures migrations 0001 + 0002 + desk + waha tables,
// receives WAHA webhooks at POST /webhooks/waha (commit before HTTP 200), and dispatches pending
// replies back via WAHA POST /api/sendText. Never logs tokens, secrets, or raw phone numbers.
import { pathToFileURL } from "node:url";
import { sql } from "kysely";
import { isAutomationEnabled } from "../../core/cases/controls.ts";
import { ensureFaqCardsTable, listRoutingFaqCards } from "../../core/cases/faq-store.ts";
import {
  migrateFaqCardsStagingSeed,
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type Environment,
} from "../../core/persistence/database.ts";
import { ensureDeskTables, storeProtectedTranscript } from "../../desk/desk-store.ts";
import { dispatchPendingReplies } from "../../integration/outbound-dispatch.ts";
import { createStage1InboundSink } from "../../integration/stage1-pipeline.ts";
import { createWahaIngress } from "./waha-ingress.ts";
import { createWahaOutboundSender } from "./waha-outbound.ts";
import { createWahaWebhookHttpServer } from "./waha-server.ts";
import {
  ensureWahaRoutesTable,
  getWahaChatId,
  saveWahaChatRoute,
  saveWahaProviderMessageId,
} from "./waha-store.ts";

function requiredEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

async function main(): Promise<void> {
  const databaseUrl = requiredEnv("DATABASE_URL");
  const webhookSecret = requiredEnv("WAHA_WEBHOOK_SECRET");
  const workerRefSalt = requiredEnv("WAHA_WORKER_REF_SALT");
  const wahaBaseUrl = process.env.WAHA_BASE_URL?.trim() || "http://dt4-waha:3000";
  const wahaApiKey = process.env.WAHA_API_KEY?.trim() || "";
  const wahaSession = process.env.WAHA_SESSION?.trim() || "default";
  const port = Number(process.env.WAHA_BRIDGE_PORT || "8789");
  const host = process.env.WAHA_BRIDGE_HOST?.trim() || "0.0.0.0";

  const rawEnv = process.env.WORKER_DESK_ENV?.trim() || "staging";
  const environment: Environment = rawEnv === "local" ? "local" : "staging";
  const inboxId = process.env.WORKER_DESK_INBOX_ID?.trim() || "inbox-waha-demo";
  const providerAccountId = process.env.WORKER_DESK_PROVIDER_ACCOUNT_ID?.trim() || "900000000000001";
  const phoneNumberId = process.env.WORKER_DESK_PHONE_NUMBER_ID?.trim() || "900000000000002";

  const db = openPersistenceDatabase({ connectionString: databaseUrl });

  const slice1Check = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.persistence_inboxes') IS NOT NULL AS exists
  `.execute(db);
  if (!slice1Check.rows[0]?.exists) {
    await migrateSlice1(db, "up");
  }
  const s2Check = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.persistence_cases') IS NOT NULL AS exists
  `.execute(db);
  if (!s2Check.rows[0]?.exists) {
    await migrateStage1Lifecycle(db, "up");
  }
  await ensureDeskTables(db);
  await ensureFaqCardsTable(db);
  await migrateFaqCardsStagingSeed(db, "up");
  await ensureWahaRoutesTable(db);

  const loadCards = (env: Environment) => listRoutingFaqCards(db, env);
  const cards = await loadCards(environment);

  await db
    .insertInto("persistence_inboxes")
    .values({
      environment,
      inbox_id: inboxId,
      provider_account_id: providerAccountId,
      phone_number_id: phoneNumberId,
    })
    .onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing())
    .execute();

  const wahaSender = createWahaOutboundSender({
    baseUrl: wahaBaseUrl,
    apiKey: wahaApiKey,
    session: wahaSession,
    providerIdSalt: workerRefSalt,
    resolveChatId: (workerRef) => getWahaChatId(db, workerRef),
    onProviderMessageId: (mapping) => saveWahaProviderMessageId(db, mapping),
  });

  const inboundSink = createStage1InboundSink({
    db,
    cards,
    loadCards,
    resolveContext: async (event) => ({
      locale: "en",
      automation: (await isAutomationEnabled(db, event.environment)) ? "auto" : "human",
      firstContact: false,
    }),
  });

  const ingress = createWahaIngress(
    {
      environment,
      inboxId,
      providerAccountId,
      phoneNumberId,
      session: wahaSession,
      webhookSecret,
      workerRefSalt,
    },
    {
      inboundSink,
      onChatRoute: async (route) => {
        await saveWahaChatRoute(db, route);
      },
      onTranscript: async ({ event, transcript }) => {
        if (event.text_ref) {
          await storeProtectedTranscript(db, {
            text_ref: event.text_ref,
            conversation_id: event.conversation_id,
            environment: event.environment,
            body: transcript.body,
          });
        }
        void dispatchPendingReplies(db, wahaSender).catch(() => {});
      },
    },
  );

  const server = createWahaWebhookHttpServer({ ingress });
  server.listen(port, host, () => {
    console.log(`[waha-bridge] listening on http://${host}:${port}/webhooks/waha (demo only)`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((err) => {
    console.error("[waha-bridge] fatal startup error:", err instanceof Error ? err.message : "unknown");
    process.exit(1);
  });
}
