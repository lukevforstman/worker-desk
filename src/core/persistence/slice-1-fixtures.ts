import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { EffectKind, Inbox } from "./database.ts";
import type { NormalizedEvent, PersistInput } from "./persist.ts";

type Message = { id: string; from_user_id: string; timestamp: string; type: "text" };
type Source = { entry: Array<{ id: string; changes: Array<{
  value: { metadata: { phone_number_id: string }; messages: Message[] };
}> }> };
type Card = { card_id: string; version: number; locale: string; environment: string;
  status: string; synthetic: boolean; text: string };

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8"));
}

function readSource(file: string, index = 0) {
  const entry = (readJson(`fixtures/meta/${file}.json`) as Source).entry[0];
  const value = entry?.changes[0]?.value;
  const message = value?.messages[index];
  assert.ok(entry && value && message && message.from_user_id.startsWith("SYNTH-"));
  return { accountId: entry.id, phoneId: value.metadata.phone_number_id, message };
}

const faqSource = readSource("01-inbound-payslip-question");
const caseSource = readSource("02-inbound-missing-hours");
const batchedWorker = readSource("03-inbound-batch-two-workers", 1);
export const outOfScopePhone = (readJson("fixtures/meta/11-inbound-wrong-phone-number-id.json") as Source)
  .entry[0]?.changes[0]?.value.metadata.phone_number_id;

export const localInbox: Inbox = { environment: "local", inbox_id: "synthetic-inbox-one",
  phone_number_id: faqSource.phoneId, provider_account_id: faqSource.accountId };
export const secondInbox: Inbox = { ...localInbox, inbox_id: "synthetic-inbox-two", phone_number_id: "100000000000002" };
export const stagingInbox: Inbox = { ...localInbox, environment: "staging" };
assert.equal(outOfScopePhone, "100000000000999");
assert.notEqual(secondInbox.phone_number_id, outOfScopePhone);

const faqCard = (readJson("fixtures/faq-cards.json") as Card[]).find((card) =>
  card.card_id === "FAQ-PAYSLIP-LOCATION" && card.version === 1 && card.locale === "en" &&
  card.environment === "local" && card.status === "approved" && card.synthetic);
assert.ok(faqCard);
export const faqText = faqCard.text;
export const faqRef = { card_id: faqCard.card_id, version: faqCard.version, locale: faqCard.locale };

const ajv = new Ajv2020({ allErrors: true, strict: true });
(addFormatsModule as unknown as (instance: Ajv2020) => Ajv2020)(ajv);
for (const name of ["inbound-event", "action", "case", "reply"]) {
  ajv.addSchema(readJson(`contracts/${name}.schema.json`) as object);
}

export function fixture(kind: EffectKind, options: {
  inbox?: Inbox; secondWorker?: boolean; messageId?: string;
} = {}): PersistInput {
  const inbox = options.inbox ?? localInbox;
  assert.ok(inbox.environment === "local" || kind === "case");
  const { message } = options.secondWorker ? batchedWorker : kind === "case" ? caseSource : faqSource;
  const versionTime = new Date(Number(message.timestamp) * 1000).toISOString();
  const workerRef = createHash("sha256").update(`slice-1-fictional-salt:${message.from_user_id}`).digest("hex");
  const providerId = options.messageId ?? message.id;
  const event: NormalizedEvent = {
    event_id: randomUUID(), dedupe_key: `${inbox.environment}:${inbox.phone_number_id}:${providerId}`,
    environment: inbox.environment, provider: "meta_cloud_api", provider_account_id: inbox.provider_account_id,
    inbox_id: inbox.inbox_id, provider_message_id: providerId, worker_ref: workerRef,
    conversation_id: `${inbox.environment}:${inbox.inbox_id}:${workerRef}`, message_type: message.type,
    attachment_present: false, text_ref: null, locale_hint: "en", provider_timestamp: versionTime,
    received_at: versionTime, signature_verified: true,
  };
  return freshDelivery(event, kind);
}

export function freshDelivery(original: NormalizedEvent, kind: EffectKind): PersistInput {
  const event = { ...original, event_id: randomUUID() };
  const time = String(event.received_at);
  const common = { conversation_id: event.conversation_id };
  const decision = { ...common, action_id: randomUUID(), event_id: event.event_id, source: "rules" as const,
    validation: { result: "accepted" as const, reasons: [] }, created_at: time };
  const caseDetails = { sup_id: "SUP-02", queue: "payroll", severity: "routine" };
  const input: PersistInput = kind === "case" ? {
    event, decision: { ...decision, kind: "create_case", case: { ...caseDetails, summary: "Fictional payroll issue" } },
    effect: { kind, value: { ...common, ...caseDetails, case_id: randomUUID(), source_event_ids: [event.event_id],
      visibility: "restricted", state: "open", assignee: null, version: 0, next_update_due: null, outcome: null,
      reopen_count: 0, history: [{ from: "none", to: "open", actor: "system", at: time }], created_at: time } },
  } : {
    event, decision: { ...decision, kind: "answer_faq", faq_ref: faqRef, text: faqText },
    effect: { kind, value: { ...common, reply_id: randomUUID(), idempotency_key: `${event.dedupe_key}:faq`,
      source_event_id: event.event_id, action_id: decision.action_id, kind: "faq", faq: faqRef, actor: "system",
      state: "pending", provider_message_id: null, history: [{ state: "pending", at: time, source: "core" }],
      created_at: time } },
  };
  assertFixtureEnvelopes(input);
  return input;
}

export function assertFixtureEnvelopes(input: PersistInput): void {
  for (const [schema, value] of [["inbound-event", input.event], ["action", input.decision],
    [input.effect.kind, input.effect.value]] as const) {
    const validate = ajv.getSchema(`https://worker-desk.invalid/contracts/${schema}.schema.json`);
    assert.ok(validate?.(value), `Invalid synthetic ${schema} fixture: ${ajv.errorsText(validate?.errors ?? [])}`);
  }
}

export function effectId(input: PersistInput): string {
  return input.effect.kind === "case" ? input.effect.value.case_id : input.effect.value.reply_id;
}
