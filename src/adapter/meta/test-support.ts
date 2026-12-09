// Test-only helpers for the ENG-01 adapter suite. Fictional data and generated signing material only.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { MetaAdapterConfig } from "./config.ts";
import { createMetaIngress, type InboundSinkInput, type IngressDiagnostic, type MetaIngressDeps } from "./ingress.ts";
import type { DeliveryObservation } from "./normalize.ts";
import type { DurableReceipt } from "./receipt.ts";

const root = join(import.meta.dirname, "..", "..", "..");
type Json = Record<string, any>;

export const APP_SECRET = randomBytes(32).toString("hex");
export const WORKER_SALT = randomBytes(16).toString("hex");
export const WABA = "900000000000001";
export const PHONE_NUMBER_ID = "100000000000001";
export const SECOND_PHONE_NUMBER_ID = "100000000000002";
export const OUT_OF_SCOPE_PHONE_NUMBER_ID = "100000000000999";

export function fixture(name: string): Json {
  return JSON.parse(readFileSync(join(root, "fixtures", "meta", name), "utf8")) as Json;
}

export const FIXTURES = {
  payslip: "01-inbound-payslip-question.json",
  missingHours: "02-inbound-missing-hours.json",
  batch: "03-inbound-batch-two-workers.json",
  sent: "04-status-sent.json",
  delivered: "05-status-delivered.json",
  failed: "06-status-failed.json",
  image: "07-inbound-image-attachment.json",
  language: "08-inbound-unsupported-language.json",
  pickup: "09-inbound-pickup-missed.json",
  safety: "10-inbound-safety.json",
  wrongInbox: "11-inbound-wrong-phone-number-id.json",
  unlisted: "12-inbound-unlisted-sender.json",
  accountError: "13-account-level-error.json",
} as const;

export function config(overrides: Partial<MetaAdapterConfig> = {}): MetaAdapterConfig {
  return {
    environment: "local",
    appSecret: APP_SECRET,
    workerRefSalt: WORKER_SALT,
    wabaAllowlist: [WABA],
    inboxes: [
      { phoneNumberId: PHONE_NUMBER_ID, inboxId: "synthetic-inbox-one" },
      { phoneNumberId: SECOND_PHONE_NUMBER_ID, inboxId: "synthetic-inbox-two" },
    ],
    ...overrides,
  };
}

export const stagingConfig = (overrides: Partial<MetaAdapterConfig> = {}) =>
  config({ environment: "staging", stagingBsuidAllowlist: ["SYNTH-BSUID-W1", "SYNTH-BSUID-W2"], ...overrides });

export function sign(body: Uint8Array, secret = APP_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function signed(payload: unknown, secret = APP_SECRET) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return { rawBody, signatureHeader: sign(rawBody, secret) };
}

/** Builds a messages change with n synthetic messages and m statuses for one scope. */
export function syntheticChange(messages: number, statuses: number, prefix: string, phoneNumberId = PHONE_NUMBER_ID): Json {
  return {
    field: "messages",
    value: {
      messaging_product: "whatsapp",
      metadata: { display_phone_number: "15550000000", phone_number_id: phoneNumberId },
      messages: Array.from({ length: messages }, (_, i) => ({
        from: "15550000101",
        from_user_id: "SYNTH-BSUID-W1",
        id: `wamid.SYNTH-${prefix}-M${i}`,
        timestamp: "1765206000",
        type: "text",
        text: { body: `Synthetic question ${i}` },
      })),
      statuses: Array.from({ length: statuses }, (_, i) => ({
        id: `wamid.SYNTH-${prefix}-S${i}`,
        status: "delivered",
        timestamp: "1765206005",
        recipient_id: "15550000101",
        recipient_user_id: "SYNTH-BSUID-W1",
      })),
    },
  };
}

export const envelope = (...changes: Json[]) => ({ object: "whatsapp_business_account", entry: [{ id: WABA, changes }] });

/**
 * Fixture durable store: the first delivery of a canonical key commits and later
 * deliveries replay the original IDs. It stands in for the core; it is not durable.
 */
export class FixtureStore {
  readonly rows = new Map<string, DurableReceipt>();
  readonly inbound: InboundSinkInput[] = [];
  readonly statuses: DeliveryObservation[] = [];
  readonly diagnostics: IngressDiagnostic[] = [];
  /** Optional override for one call: return a value or throw. */
  nextInbound: ((input: InboundSinkInput, stored: DurableReceipt) => unknown) | null = null;
  failStatusSink = false;

  receipt(input: InboundSinkInput): DurableReceipt {
    const existing = this.rows.get(input.event.dedupe_key);
    if (existing) return { ...existing, status: "replay" };
    const event = input.event;
    const created: DurableReceipt = {
      status: "committed",
      dedupe_key: event.dedupe_key,
      environment: event.environment,
      inbox_id: event.inbox_id,
      worker_ref: event.worker_ref,
      conversation_id: event.conversation_id,
      event_id: event.event_id,
      action_id: randomUUID(),
      effect: event.attachment_present ? { kind: "case", id: `case-${randomUUID()}` } : { kind: "reply", id: randomUUID() },
    };
    return created;
  }

  deps(extra: Partial<MetaIngressDeps> = {}): MetaIngressDeps {
    return {
      inboundSink: async (input) => {
        this.inbound.push(input);
        const receipt = this.receipt(input);
        const override = this.nextInbound;
        if (override) {
          this.nextInbound = null;
          return override(input, receipt);
        }
        if (receipt.status === "committed") this.rows.set(receipt.dedupe_key, receipt);
        return receipt;
      },
      statusSink: async (observation) => {
        if (this.failStatusSink) throw new Error("synthetic status sink failure");
        this.statuses.push(observation);
      },
      diagnostics: (diagnostic) => this.diagnostics.push(diagnostic),
      ...extra,
    };
  }

  handler(adapterConfig: MetaAdapterConfig = config(), extra: Partial<MetaIngressDeps> = {}) {
    return createMetaIngress(adapterConfig, this.deps(extra));
  }

  get sinkCalls(): number {
    return this.inbound.length + this.statuses.length;
  }
}

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
export function inboundEventValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const schema = JSON.parse(readFileSync(join(root, "contracts", "inbound-event.schema.json"), "utf8")) as object;
  return ajv.compile(schema);
}
