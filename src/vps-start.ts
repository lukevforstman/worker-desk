// Committed Worker Desk runtime launcher (Staff Desk :8787 + WhatsApp webhook server :8789).
// Supports WHATSAPP_TRANSPORT=meta|waha (defaults to 'waha' for existing demo .env compatibility).
// - meta: Official Meta WhatsApp Cloud API (raw-body X-Hub-Signature-256 webhook, protected
//         desk_meta_routes table with PUBLIC revoked, forward-only statusSink delivery ticks,
//         Graph API text + approved utility template outbound senders).
// - waha: Demo-only WAHA prototype bridge (preserved intact until Meta cutover).
// Zero secrets, tokens, or raw phone numbers are ever logged.
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql, type Kysely } from "kysely";
import type { MetaAdapterConfig } from "./adapter/meta/config.ts";
import {
  createMetaOutboundSender,
  createMetaTemplateSender,
} from "./adapter/meta/meta-outbound.ts";
import {
  ensureMetaRoutesTable,
  extractMetaRoutesFromVerifiedWebhook,
  getMetaWaId,
  getOpaqueMetaProviderMessageId,
  saveMetaProviderMessageId,
  saveMetaWaRoute,
} from "./adapter/meta/meta-store.ts";
import { verifySignature } from "./adapter/meta/signature.ts";
import { loadTelegramConfigFromEnv, parseTelegramEnabled } from "./adapter/telegram/config.ts";
import {
  buildTelegramReplyMarkupForOutbound,
  formatTelegramWorkerMessage,
} from "./adapter/telegram/telegram-buttons.ts";
import {
  TELEGRAM_DISCLOSURE_TEXT,
  type TelegramInboundRateLimiter,
} from "./adapter/telegram/telegram-ingress.ts";
import {
  TelegramConversationLock,
  createTelegramCallbackResponder,
  createTelegramOptOutConfirmationSender,
  createTelegramOutboundSender,
  type TelegramOutboundRateLimiter,
} from "./adapter/telegram/telegram-outbound.ts";
import { createTelegramWebhookHttpServer } from "./adapter/telegram/telegram-server.ts";
import {
  claimTelegramDisclosureForSend,
  completeTelegramDisclosureClaim,
  ensureTelegramRoutesTable,
  getTelegramAutomationControlState,
  getTelegramCallbackFreshnessState,
  getTelegramChatId,
  getTelegramConversationStatusSummary,
  getTelegramRouteState,
  getTelegramUpdateReceipt,
  hasTelegramCallbackDedupeReceipt,
  isTelegramWorkerOptedOut,
  listPendingTelegramDisclosures,
  markTelegramDisclosed,
  markTelegramDisclosureDelivered,
  markTelegramOptedOut,
  recordTelegramCallbackReceipt,
  recordTelegramStartContact,
  recordTelegramStartUpdateReceipt,
  recordTelegramUpdateReceipt,
  saveTelegramRoute,
} from "./adapter/telegram/telegram-store.ts";
import { createWahaIngress } from "./adapter/waha/waha-ingress.ts";
import { createWahaOutboundSender } from "./adapter/waha/waha-outbound.ts";
import { createWahaWebhookHttpServer } from "./adapter/waha/waha-server.ts";
import {
  ensureWahaRoutesTable,
  getWahaChatId,
  saveWahaChatRoute,
  saveWahaProviderMessageId,
} from "./adapter/waha/waha-store.ts";
import {
  resolveClassifierRuntimeFromEnv,
  type ClassifierTelemetry,
} from "./core/ai/classifier-runtime.ts";
import type { LlmBridgeHub } from "./core/ai/remote-bridge.ts";
import { isAutomationEnabled } from "./core/cases/controls.ts";
import {
  cancelPrecaseClarifySessionForConversation,
  getActiveIntakeSessionForConversation,
} from "./core/intake/intake-store.ts";
import { ensureFaqCardsTable, listRoutingFaqCards } from "./core/cases/faq-store.ts";
import type { CaseIntakeCheckpoint } from "./core/cases/lifecycle.ts";
import { parseIntakeConversationEnabled } from "./core/intake/intake-cards.ts";
import {
  migrateCaseIntakeSessions,
  migrateClarifyingIntakePrecase,
  migrateClassifierPrecisionAndPpeIntake,
  migrateCleanSyntheticFaqPrefix,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  migrateLlmUnderstandingTraces,
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
  type Environment,
  type PersistenceDatabase,
} from "./core/persistence/database.ts";
import type { RoutingCard } from "./core/routing/route.ts";
import { createDeskServer } from "./desk/desk-server.ts";
import { ensureDeskTables, storeProtectedTranscript } from "./desk/desk-store.ts";
import {
  createDispatchTimer,
  parseDispatchIntervalMs,
  type DispatchChannelTarget,
  type DispatchTimerController,
  type DispatchTimerTelemetry,
} from "./integration/dispatch-timer.ts";
import { createWebhookHttpServer } from "./integration/http-webhook.ts";
import { applyDeliveryStatus, dispatchPendingReplies, type OutboundSender } from "./integration/outbound-dispatch.ts";
import {
  createStage1InboundSink,
  createStage1MetaIngress,
  createStage1TelegramIngress,
  type FaqIntakeCheckpoint,
  type Stage1ClassifierOption,
} from "./integration/stage1-pipeline.ts";

export { parseTelegramEnabled };

export type WhatsAppTransport = "meta" | "waha";

export function parseWhatsAppTransport(raw: string | undefined): WhatsAppTransport {
  const normalized = (raw ?? "waha").trim().toLowerCase();
  if (normalized === "meta" || normalized === "waha") {
    return normalized;
  }
  throw new Error("Invalid WHATSAPP_TRANSPORT (expected 'meta' or 'waha')");
}

function requiredEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required env var: ${name}`);
  return val;
}

export interface MetaRuntimeOptions {
  db: Kysely<PersistenceDatabase>;
  cards: readonly RoutingCard[];
  loadCards?: (environment: Environment) => Promise<readonly RoutingCard[]>;
  environment: Environment;
  inboxId: string;
  wabaId: string;
  phoneNumberId: string;
  appSecret: string;
  verifyToken: string;
  accessToken: string;
  workerRefSalt: string;
  stagingBsuidAllowlist?: readonly string[];
  graphApiVersion?: string;
  graphBaseUrl?: string;
  timeoutMs?: number;
  webhookPath?: string;
  staticDir?: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  /** Optional Telegram LIVE (test period) outbound sender routed for conv_tg_* conversations when TELEGRAM_ENABLED=true. */
  telegramSender?: OutboundSender;
  /** Optional Stage 2 classifier config (WO-6, default OFF). */
  classifier?: Stage1ClassifierOption;
  /** Optional Spec Kit 001 worker intake conversation flag (default false = OFF per ID-8). */
  intakeEnabled?: boolean;
  /** Optional read-only classifier telemetry for GET /api/admin/health. */
  classifierTelemetry?: ClassifierTelemetry;
  /** Optional outbound-polled local PC Qwen shadow bridge hub. */
  llmBridge?: LlmBridgeHub | null;
  /** Optional read-only outbound dispatch timer telemetry for GET /api/admin/health (WO-7). */
  dispatchTimerTelemetry?: DispatchTimerTelemetry;
}

export interface TelegramLiveRuntimeOptions {
  db: Kysely<PersistenceDatabase>;
  cards: readonly RoutingCard[];
  loadCards?: (environment: Environment) => Promise<readonly RoutingCard[]>;
  classifier?: Stage1ClassifierOption;
  intakeEnabled?: boolean;
  environment: Environment;
  inboxId: string;
  providerAccountId: string;
  phoneNumberId: string;
  botToken: string;
  webhookSecret: string;
  workerRefSalt: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
  webhookPath?: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  inboundRateLimiter?: TelegramInboundRateLimiter;
  outboundRateLimiter?: TelegramOutboundRateLimiter;
  conversationLock?: TelegramConversationLock;
  caseCheckpoint?: CaseIntakeCheckpoint;
  faqCheckpoint?: FaqIntakeCheckpoint;
  callbackTtlSeconds?: number;
  onRateLimited?: (info: { workerRef: string; cooldownSeconds: number }) => void;
}

/**
 * Retries any durably recorded Telegram first-contact disclosures whose network send failed,
 * claiming each row atomically ONCE via claimTelegramDisclosureForSend before sending so
 * concurrent recovery runs and webhook replays can never deliver a duplicate disclosure.
 */
export async function retryPendingTelegramDisclosures(
  db: Kysely<PersistenceDatabase>,
  telegramSender: OutboundSender,
  options: { environment?: Environment; inboxId?: string; now?: () => Date } = {},
): Promise<{ attempted: number; delivered: number; failed: number }> {
  const now = options.now ?? (() => new Date());
  const pending = await listPendingTelegramDisclosures(db, {
    environment: options.environment,
    inboxId: options.inboxId,
  });
  let attempted = 0;
  let delivered = 0;
  let failed = 0;
  for (const item of pending) {
    // Atomic conditional row claim: ONLY the winning claimer sends; losers do nothing.
    const claim = await claimTelegramDisclosureForSend(db, {
      environment: item.environment,
      inboxId: item.inboxId,
      workerRef: item.workerRef,
      at: now().toISOString(),
    });
    if (!claim) {
      continue;
    }
    attempted += 1;
    let outcome: "delivered" | "failed" | "unknown";
    try {
      const res = await telegramSender({
        reply_id: randomUUID(),
        idempotency_key: claim.idempotencyKey,
        conversation_id: claim.conversationId,
        environment: claim.environment,
        inbox_id: claim.inboxId,
        worker_ref: claim.workerRef,
        kind: "acknowledgment",
        text: TELEGRAM_DISCLOSURE_TEXT[claim.language],
      });
      outcome = res.ok ? "delivered" : "failed";
    } catch {
      outcome = "unknown";
    }
    await completeTelegramDisclosureClaim(db, {
      environment: claim.environment,
      inboxId: claim.inboxId,
      workerRef: claim.workerRef,
      claimId: claim.claimId,
      outcome,
      at: now().toISOString(),
    });
    if (outcome === "delivered") {
      delivered += 1;
    } else {
      failed += 1;
    }
  }
  if (delivered > 0) {
    await dispatchPendingReplies(db, telegramSender, { now, channel: "telegram" });
  }
  return { attempted, delivered, failed };
}

/**
 * Builds the Telegram LIVE (test period) webhook server + OutboundSender.
 * Wires through Stage 1 routeInbound (same FAQ match as Meta: first FAQ gets answer, zero cases)
 * and shares ONE per-conversation lock between ingress STOP and outbound final check-and-send.
 * Both Telegram and WhatsApp feed the same Staff Desk; zero allowlist in code.
 */
export function buildTelegramLiveComponents(options: TelegramLiveRuntimeOptions): {
  telegramServer: Server;
  telegramSender: OutboundSender;
  retryPendingDisclosures: () => Promise<{ attempted: number; delivered: number; failed: number }>;
  syncBotMenuCommands: () => Promise<boolean>;
} {
  const now = options.now ?? (() => new Date());
  const conversationLock = options.conversationLock ?? new TelegramConversationLock();
  const callbackResponder = createTelegramCallbackResponder({
    botToken: options.botToken,
    apiBaseUrl: options.apiBaseUrl,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
  });
  const sharedOutboundConfig = {
    botToken: options.botToken,
    apiBaseUrl: options.apiBaseUrl,
    timeoutMs: options.timeoutMs,
    conversationLock,
    rateLimiter: options.outboundRateLimiter,
    fetchImpl: options.fetchImpl,
    resolveChatId: (lookup: { environment: Environment; inboxId: string; workerRef: string; conversationId: string }) =>
      getTelegramChatId(options.db, lookup),
    isOptedOut: (lookup: { environment: Environment; inboxId: string; workerRef: string; conversationId: string }) =>
      isTelegramWorkerOptedOut(options.db, lookup),
  };
  const telegramSender = createTelegramOutboundSender({
    ...sharedOutboundConfig,
    replyMarkupForReply: (req) =>
      buildTelegramReplyMarkupForOutbound({
        kind: req.kind,
        idempotencyKey: req.idempotency_key,
        text: req.text,
        faqCardId: req.faq_card_id,
      }),
    formatMessage: (req) =>
      formatTelegramWorkerMessage({
        kind: req.kind,
        idempotencyKey: req.idempotency_key,
        text: req.text,
        faqCardId: req.faq_card_id,
      }),
  });
  const telegramOptOutSender = createTelegramOptOutConfirmationSender({
    ...sharedOutboundConfig,
    rateLimiter: undefined,
  });

  const ingress = createStage1TelegramIngress(
    {
      environment: options.environment,
      inboxId: options.inboxId,
      providerAccountId: options.providerAccountId,
      phoneNumberId: options.phoneNumberId,
      botToken: options.botToken,
      webhookSecret: options.webhookSecret,
      workerRefSalt: options.workerRefSalt,
      apiBaseUrl: options.apiBaseUrl,
      timeoutMs: options.timeoutMs,
    },
    {
      db: options.db,
      cards: options.cards,
      loadCards: options.loadCards,
      classifier: options.classifier,
      intakeEnabled: options.intakeEnabled,
      now,
      caseCheckpoint: options.caseCheckpoint,
      faqCheckpoint: options.faqCheckpoint,
      conversationLock,
      resolveContext: async (event) => ({
        locale: "en",
        automation: (await isAutomationEnabled(options.db, event.environment)) ? "auto" : "human",
        firstContact: false,
      }),
      rateLimiter: options.inboundRateLimiter,
      onRateLimited: options.onRateLimited,
      onTelegramRoute: async (route) => {
        await saveTelegramRoute(options.db, route);
      },
      getRouteState: (lookup) => getTelegramRouteState(options.db, lookup),
      onRecordStartContact: (input) => recordTelegramStartContact(options.db, input),
      onRecordStartUpdate: (input) => recordTelegramStartUpdateReceipt(options.db, input),
      onMarkDisclosed: (input) => markTelegramDisclosed(options.db, input),
      claimDisclosureForSend: (input) => claimTelegramDisclosureForSend(options.db, input),
      completeDisclosureClaim: (input) => completeTelegramDisclosureClaim(options.db, input),
      onMarkDisclosureDelivered: (input) => markTelegramDisclosureDelivered(options.db, input),
      onMarkOptedOut: (input) => markTelegramOptedOut(options.db, input),
      getUpdateReceipt: (lookup) => getTelegramUpdateReceipt(options.db, lookup),
      recordUpdateReceipt: (input) => recordTelegramUpdateReceipt(options.db, input),
      callbackTtlSeconds: options.callbackTtlSeconds,
      hasCallbackDedupeReceipt: (lookup) => hasTelegramCallbackDedupeReceipt(options.db, lookup),
      recordCallbackReceipt: (input) => recordTelegramCallbackReceipt(options.db, input),
      getAutomationControlState: (lookup) => getTelegramAutomationControlState(options.db, lookup),
      getCallbackFreshnessState: (lookup) => getTelegramCallbackFreshnessState(options.db, lookup),
      cancelPrecaseClarifySession: (input) => cancelPrecaseClarifySessionForConversation(options.db, input),
      hasActiveClarifySession: async ({ conversationId }) => {
        const active = await getActiveIntakeSessionForConversation(options.db, conversationId);
        return Boolean(active && active.session.mode === "clarify_for_faq");
      },
      getConversationStatusSummary: (lookup) => getTelegramConversationStatusSummary(options.db, lookup),
      answerCallbackQuery: (input) => callbackResponder.answerCallbackQuery(input),
      clearInlineKeyboard: (input) => callbackResponder.clearInlineKeyboard(input),
      editMessageSelected: (input) => callbackResponder.editMessageSelected(input),
      sendBotNotice: async (notice) => {
        const sender = notice.noticeKind === "optout" ? telegramOptOutSender : telegramSender;
        const result = await sender({
          reply_id: randomUUID(),
          idempotency_key: notice.idempotencyKey,
          conversation_id: notice.conversationId,
          environment: notice.environment,
          inbox_id: notice.inboxId,
          worker_ref: notice.workerRef,
          kind: "acknowledgment",
          text: notice.text,
        });
        return result.ok;
      },
      onBeforeCommit: async (trx, { event, input, transcriptRedactionOverride }) => {
        if (event.text_ref && input.transcript) {
          await storeProtectedTranscript(trx as unknown as Kysely<PersistenceDatabase>, {
            text_ref: event.text_ref,
            conversation_id: event.conversation_id,
            environment: event.environment,
            body: input.transcript.body,
            redactionOverride: transcriptRedactionOverride,
          });
        }
      },
      onStoreTranscript: async ({ event, transcript }) => {
        if (event.text_ref) {
          await storeProtectedTranscript(options.db, {
            text_ref: event.text_ref,
            conversation_id: event.conversation_id,
            environment: event.environment,
            body: transcript.body,
          });
        }
      },
      onTranscript: async ({ disclosureDelivered }) => {
        if (disclosureDelivered) {
          await dispatchPendingReplies(options.db, telegramSender, { now, channel: "telegram" }).catch(() => {});
        }
      },
    },
  );

  const telegramServer = createTelegramWebhookHttpServer({
    ingress,
    webhookPath: options.webhookPath ?? "/webhooks/telegram",
  });

  const retryPendingDisclosures = () =>
    retryPendingTelegramDisclosures(options.db, telegramSender, {
      environment: options.environment,
      inboxId: options.inboxId,
      now,
    });

  return {
    telegramServer,
    telegramSender,
    retryPendingDisclosures,
    syncBotMenuCommands: () => callbackResponder.syncBotMenuCommands(),
  };
}

function routeOutboundByConversation(
  primarySender: OutboundSender,
  telegramSender?: OutboundSender,
): OutboundSender {
  if (!telegramSender) return primarySender;
  return (req) => (req.conversation_id.startsWith("conv_tg_") ? telegramSender(req) : primarySender(req));
}

/**
 * Builds the official Meta Cloud API HTTP runtime (Staff Desk + Meta webhook server)
 * with protected desk_meta_routes persistence, forward-only statusSink delivery ticks,
 * and Graph API text + approved utility template outbound senders.
 */
export function buildMetaTransportRuntime(options: MetaRuntimeOptions): {
  deskServer: Server;
  webhookServer: Server;
  metaOutboundSender: OutboundSender;
} {
  const now = options.now ?? (() => new Date());
  const metaConfig: MetaAdapterConfig = {
    environment: options.environment,
    appSecret: options.appSecret,
    workerRefSalt: options.workerRefSalt,
    wabaAllowlist: [options.wabaId],
    inboxes: [{ phoneNumberId: options.phoneNumberId, inboxId: options.inboxId }],
    ...(options.environment === "staging"
      ? { stagingBsuidAllowlist: options.stagingBsuidAllowlist ?? [] }
      : {}),
  };

  const outboundConfig = {
    phoneNumberId: options.phoneNumberId,
    accessToken: options.accessToken,
    providerIdSalt: options.workerRefSalt,
    graphApiVersion: options.graphApiVersion,
    graphBaseUrl: options.graphBaseUrl,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    resolveWaId: (lookup: { workerRef: string; environment: Environment; inboxId: string }) =>
      getMetaWaId(options.db, lookup),
    onProviderMessageId: (mapping: Parameters<typeof saveMetaProviderMessageId>[1]) =>
      saveMetaProviderMessageId(options.db, mapping),
  };
  const metaOutboundSender = createMetaOutboundSender(outboundConfig);
  const metaTemplateSender = createMetaTemplateSender(outboundConfig);

  const stage1MetaIngress = createStage1MetaIngress(metaConfig, {
    db: options.db,
    cards: options.cards,
    loadCards: options.loadCards,
    classifier: options.classifier,
    intakeEnabled: options.intakeEnabled,
    now,
    resolveContext: async (event) => ({
      locale: "en",
      automation: (await isAutomationEnabled(options.db, event.environment)) ? "auto" : "human",
      firstContact: false,
    }),
    onBeforeCommit: async (trx, { event, input, transcriptRedactionOverride }) => {
      if (event.text_ref && input.transcript) {
        await storeProtectedTranscript(trx as unknown as Kysely<PersistenceDatabase>, {
          text_ref: event.text_ref,
          conversation_id: event.conversation_id,
          environment: event.environment,
          body: input.transcript.body,
          redactionOverride: transcriptRedactionOverride,
        });
      }
    },
    statusSink: async (observation) => {
      // Translate incoming raw Meta wamid -> opaque core HMAC token via protected desk_meta_message_ids.
      const opaqueId = await getOpaqueMetaProviderMessageId(options.db, {
        environment: observation.environment,
        inboxId: observation.inbox_id,
        rawProviderMessageId: observation.provider_message_id,
      });
      if (!opaqueId) {
        return;
      }
      await applyDeliveryStatus(
        options.db,
        { ...observation, provider_message_id: opaqueId },
        { now },
      );
    },
  });

  // Wrap Meta ingress so verified webhook payloads store protected (worker_ref -> wa_id)
  // routes in desk_meta_routes and store protected transcripts without ever putting raw phones in core.
  const webhookServer = createWebhookHttpServer({
    verifyToken: options.verifyToken,
    webhookPath: options.webhookPath ?? "/webhooks/whatsapp",
    ingress: async (request) => {
      const response = await stage1MetaIngress(request);
      if (response.status === 200 && verifySignature(request.rawBody, request.signatureHeader, options.appSecret)) {
        const routes = extractMetaRoutesFromVerifiedWebhook(request.rawBody, metaConfig);
        for (const route of routes) {
          await saveMetaWaRoute(options.db, route);
        }
        void dispatchPendingReplies(options.db, metaOutboundSender, { now, channel: "whatsapp" }).catch(() => {});
      }
      return response;
    },
  });

  const deskServer = createDeskServer({
    db: options.db,
    environment: options.environment,
    inboxId: options.inboxId,
    staticDir: options.staticDir,
    now,
    outboundSender: routeOutboundByConversation(metaOutboundSender, options.telegramSender),
    templateSender: metaTemplateSender,
    classifierTelemetry: options.classifierTelemetry ?? options.classifier?.telemetry,
    llmBridge: options.llmBridge,
    dispatchTimerTelemetry: options.dispatchTimerTelemetry,
  });

  return { deskServer, webhookServer, metaOutboundSender };
}

async function ensureAllBaseMigrations(db: Kysely<PersistenceDatabase>): Promise<void> {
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
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateFaqCardsV2(db, "up");
  await migrateCaseIntakeSessions(db, "up");
  await migrateLlmUnderstandingTraces(db, "up");
  await migrateCleanSyntheticFaqPrefix(db, "up");
  await migrateClarifyingIntakePrecase(db, "up");
  await migrateClassifierPrecisionAndPpeIntake(db, "up");
}

async function main(): Promise<void> {
  const transport = parseWhatsAppTransport(process.env.WHATSAPP_TRANSPORT);
  const telegramEnabled = parseTelegramEnabled(process.env.TELEGRAM_ENABLED);
  const intakeEnabled = parseIntakeConversationEnabled(process.env.INTAKE_CONVERSATION_ENABLED);
  const databaseUrl = requiredEnv("DATABASE_URL");
  const deskPort = Number(process.env.DESK_PORT || "8787");
  const webhookPort = Number(process.env.WAHA_BRIDGE_PORT || process.env.WEBHOOK_PORT || "8789");
  const rawEnv = process.env.WORKER_DESK_ENV?.trim() || "staging";
  const environment: Environment = rawEnv === "local" ? "local" : "staging";
  const staticDir = resolve(process.cwd(), "desk");

  const db = openPersistenceDatabase({ connectionString: databaseUrl });
  await ensureAllBaseMigrations(db);
  const loadCards = (env: Environment) => listRoutingFaqCards(db, env);
  const cards = await loadCards(environment);

  // WO-6: Stage 2 classifier defaults strictly OFF unless CLASSIFIER_MODE=shadow|on + MODEL_PROVIDER=ollama (loopback only).
  const classifierRuntime = resolveClassifierRuntimeFromEnv(process.env);
  const dispatchIntervalMs = parseDispatchIntervalMs(process.env.DISPATCH_INTERVAL_MS);
  const registerShutdown = (timer: DispatchTimerController) => {
    let shuttingDown = false;
    const onSignal = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      classifierRuntime.bridgeHub?.close();
      void timer.stop().finally(() => {
        process.exit(0);
      });
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
  };
  const classifierOption: Stage1ClassifierOption | undefined =
    classifierRuntime.mode !== "off" && classifierRuntime.provider
      ? {
          mode: classifierRuntime.mode,
          provider: classifierRuntime.provider,
          minConfidence: classifierRuntime.minConfidence,
          telemetry: classifierRuntime.telemetry,
          onClassifierEvent: (ev) => {
            console.log(
              `[classifier] mode=${ev.mode} provider=${ev.provider} model=${ev.model ?? "none"} outcome=${ev.outcome} latency_ms=${ev.latency_ms} applied=${ev.applied} error=${ev.error_code ?? "none"}`,
            );
          },
        }
      : undefined;

  if (transport === "meta") {
    await ensureMetaRoutesTable(db);
    const inboxId = process.env.WORKER_DESK_INBOX_ID?.trim() || "inbox-meta-cloud";
    const wabaId = requiredEnv("META_WABA_ID");
    const phoneNumberId = requiredEnv("META_PHONE_NUMBER_ID");
    const appSecret = requiredEnv("META_APP_SECRET");
    const verifyToken = requiredEnv("META_VERIFY_TOKEN");
    const accessToken = requiredEnv("META_ACCESS_TOKEN");
    const workerRefSalt = requiredEnv("META_WORKER_REF_SALT");
    const allowlistRaw = process.env.META_STAGING_BSUID_ALLOWLIST?.trim() || "";
    const stagingBsuidAllowlist = allowlistRaw
      ? allowlistRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : [];

    await db
      .insertInto("persistence_inboxes")
      .values({
        environment,
        inbox_id: inboxId,
        provider_account_id: wabaId,
        phone_number_id: phoneNumberId,
      })
      .onConflict((oc) => oc.columns(["environment", "inbox_id"]).doNothing())
      .execute();

    let telegramServer: Server | undefined;
    let telegramSender: OutboundSender | undefined;
    let telegramRetryDisclosures: (() => Promise<{ attempted: number; delivered: number; failed: number }>) | undefined;
    let telegramPort = 8790;
    let telegramPath = "/webhooks/telegram";
    if (telegramEnabled) {
      await ensureTelegramRoutesTable(db);
      const tgCfg = loadTelegramConfigFromEnv(process.env, {
        environment,
        inboxId,
        providerAccountId: wabaId,
        phoneNumberId,
      });
      telegramPort = tgCfg.webhookPort;
      telegramPath = tgCfg.webhookPath;
      const tgBuilt = buildTelegramLiveComponents({
        db,
        cards,
        loadCards,
        classifier: classifierOption,
        intakeEnabled,
        environment,
        inboxId,
        providerAccountId: wabaId,
        phoneNumberId,
        botToken: tgCfg.botToken,
        webhookSecret: tgCfg.webhookSecret,
        workerRefSalt: tgCfg.workerRefSalt,
        apiBaseUrl: tgCfg.apiBaseUrl,
        timeoutMs: tgCfg.timeoutMs,
        webhookPath: tgCfg.webhookPath,
      });
      telegramServer = tgBuilt.telegramServer;
      telegramSender = tgBuilt.telegramSender;
      telegramRetryDisclosures = tgBuilt.retryPendingDisclosures;
    }

    const metaDispatchChannels: DispatchChannelTarget[] = [];
    const dispatchTimer = createDispatchTimer({
      intervalMs: dispatchIntervalMs,
      db,
      channels: metaDispatchChannels,
      retryPendingDisclosures: telegramRetryDisclosures,
    });

    const { deskServer, webhookServer, metaOutboundSender } = buildMetaTransportRuntime({
      db,
      cards,
      loadCards,
      classifier: classifierOption,
      intakeEnabled,
      classifierTelemetry: classifierRuntime.telemetry,
      llmBridge: classifierRuntime.bridgeHub,
      dispatchTimerTelemetry: dispatchTimer.telemetry,
      environment,
      inboxId,
      wabaId,
      phoneNumberId,
      appSecret,
      verifyToken,
      accessToken,
      workerRefSalt,
      stagingBsuidAllowlist,
      graphApiVersion: process.env.META_GRAPH_API_VERSION?.trim() || "v21.0",
      graphBaseUrl: process.env.META_GRAPH_BASE_URL?.trim() || "https://graph.facebook.com",
      webhookPath: process.env.META_WEBHOOK_PATH?.trim() || "/webhooks/whatsapp",
      staticDir,
      telegramSender,
    });

    metaDispatchChannels.push({ channel: "whatsapp", sender: metaOutboundSender });
    if (telegramSender) {
      metaDispatchChannels.push({ channel: "telegram", sender: telegramSender });
    }
    dispatchTimer.start();
    registerShutdown(dispatchTimer);

    deskServer.listen(deskPort, "0.0.0.0", () => {
      console.log(`[vps] Staff Desk listening on 0.0.0.0:${deskPort} (env=${environment}, transport=meta, telegram_live=${telegramEnabled}, intake_enabled=${intakeEnabled}, dispatch_interval_ms=${dispatchIntervalMs})`);
    });
    webhookServer.listen(webhookPort, "0.0.0.0", () => {
      console.log(`[vps] Meta Cloud webhook listening on 0.0.0.0:${webhookPort} (env=${environment})`);
    });
    if (telegramServer) {
      telegramServer.listen(telegramPort, "0.0.0.0", () => {
        console.log(`[vps] Telegram LIVE (test period) webhook listening on 0.0.0.0:${telegramPort}${telegramPath}`);
      });
    }
    return;
  }

  // Demo-only WAHA transport (preserved intact for backward compatibility).
  await ensureWahaRoutesTable(db);
  await sql`REVOKE ALL ON TABLE desk_waha_routes, desk_waha_message_ids FROM PUBLIC`.execute(db);

  const webhookSecret = requiredEnv("WAHA_WEBHOOK_SECRET");
  const workerRefSalt = requiredEnv("WAHA_WORKER_REF_SALT");
  const wahaBaseUrl = requiredEnv("WAHA_BASE_URL");
  const wahaApiKey = requiredEnv("WAHA_API_KEY");
  const wahaSession = process.env.WAHA_SESSION?.trim() || "default";
  const inboxId = process.env.WORKER_DESK_INBOX_ID?.trim() || "inbox-waha-demo";
  const providerAccountId = process.env.WORKER_DESK_PROVIDER_ACCOUNT_ID?.trim() || "900000000000001";
  const phoneNumberId = process.env.WORKER_DESK_PHONE_NUMBER_ID?.trim() || "900000000000002";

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
    classifier: classifierOption,
    intakeEnabled,
    resolveContext: async (event) => ({
      locale: "en",
      automation: (await isAutomationEnabled(db, event.environment)) ? "auto" : "human",
      firstContact: false,
    }),
    onBeforeCommit: async (trx, { event, input, transcriptRedactionOverride }) => {
      if (event.text_ref && input.transcript) {
        await storeProtectedTranscript(trx as unknown as Kysely<PersistenceDatabase>, {
          text_ref: event.text_ref,
          conversation_id: event.conversation_id,
          environment: event.environment,
          body: input.transcript.body,
          redactionOverride: transcriptRedactionOverride,
        });
      }
    },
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
        void dispatchPendingReplies(db, wahaSender, { channel: "whatsapp" }).catch(() => {});
      },
    },
  );

  let telegramServer: Server | undefined;
  let telegramSender: OutboundSender | undefined;
  let telegramRetryDisclosures: (() => Promise<{ attempted: number; delivered: number; failed: number }>) | undefined;
  let telegramPort = 8790;
  let telegramPath = "/webhooks/telegram";
  if (telegramEnabled) {
    await ensureTelegramRoutesTable(db);
    const tgCfg = loadTelegramConfigFromEnv(process.env, {
      environment,
      inboxId,
      providerAccountId,
      phoneNumberId,
    });
    telegramPort = tgCfg.webhookPort;
    telegramPath = tgCfg.webhookPath;
    const tgBuilt = buildTelegramLiveComponents({
      db,
      cards,
      loadCards,
      classifier: classifierOption,
      intakeEnabled,
      environment,
      inboxId,
      providerAccountId,
      phoneNumberId,
      botToken: tgCfg.botToken,
      webhookSecret: tgCfg.webhookSecret,
      workerRefSalt: tgCfg.workerRefSalt,
      apiBaseUrl: tgCfg.apiBaseUrl,
      timeoutMs: tgCfg.timeoutMs,
      webhookPath: tgCfg.webhookPath,
    });
    telegramServer = tgBuilt.telegramServer;
    telegramSender = tgBuilt.telegramSender;
    telegramRetryDisclosures = tgBuilt.retryPendingDisclosures;
    void tgBuilt.syncBotMenuCommands().catch(() => {});
  }

  const wahaDispatchChannels: DispatchChannelTarget[] = [{ channel: "whatsapp", sender: wahaSender }];
  if (telegramSender) {
    wahaDispatchChannels.push({ channel: "telegram", sender: telegramSender });
  }
  const dispatchTimer = createDispatchTimer({
    intervalMs: dispatchIntervalMs,
    db,
    channels: wahaDispatchChannels,
    retryPendingDisclosures: telegramRetryDisclosures,
  });
  dispatchTimer.start();
  registerShutdown(dispatchTimer);

  const deskServer = createDeskServer({
    db,
    environment,
    inboxId,
    staticDir,
    outboundSender: routeOutboundByConversation(wahaSender, telegramSender),
    classifierTelemetry: classifierRuntime.telemetry,
    llmBridge: classifierRuntime.bridgeHub,
    dispatchTimerTelemetry: dispatchTimer.telemetry,
  });
  const wahaServer = createWahaWebhookHttpServer({ ingress });

  deskServer.listen(deskPort, "0.0.0.0", () => {
    console.log(`[vps] Staff Desk listening on 0.0.0.0:${deskPort} (env=${environment}, transport=waha, telegram_live=${telegramEnabled}, intake_enabled=${intakeEnabled}, dispatch_interval_ms=${dispatchIntervalMs})`);
  });
  wahaServer.listen(webhookPort, "0.0.0.0", () => {
    console.log(`[vps] WAHA webhook bridge listening on 0.0.0.0:${webhookPort}/webhooks/waha (demo only)`);
  });
  if (telegramServer) {
    telegramServer.listen(telegramPort, "0.0.0.0", () => {
      console.log(`[vps] Telegram LIVE (test period) webhook listening on 0.0.0.0:${telegramPort}${telegramPath}`);
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((err) => {
    console.error("[vps] fatal startup error:", err instanceof Error ? err.message : "unknown");
    process.exit(1);
  });
}
