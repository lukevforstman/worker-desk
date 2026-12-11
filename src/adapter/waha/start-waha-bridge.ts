// WD-2 (demo only — NOT production): Runnable WAHA -> Worker Desk PostgreSQL intake & reply bridge.
// Connects to PostgreSQL via DATABASE_URL, ensures migrations 0001 + 0002 + desk + waha tables,
// receives WAHA webhooks at POST /webhooks/waha (commit before HTTP 200), and dispatches pending
// replies back via WAHA POST /api/sendText. Never logs tokens, secrets, or raw phone numbers.
import { readFileSync } from "node:fs";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type Environment,
} from "../../core/persistence/database.ts";
import type { RoutingCard } from "../../core/routing/route.ts";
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

const cards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as RoutingCard[];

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

  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await ensureDeskTables(db);
  await ensureWahaRoutesTable(db);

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
    resolveContext: () => ({
      locale: "en",
      automation: "auto",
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

void main();
