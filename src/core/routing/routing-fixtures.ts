import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture } from "../persistence/slice-1-fixtures.ts";
import type { routeInbound, RoutingCard } from "./route.ts";

type Input = Parameters<typeof routeInbound>[0];
type Payload = { entry: Array<{ id: string; changes: Array<{ value: {
  metadata: { phone_number_id: string };
  messages: Array<{ id: string; type: string; timestamp: string; text?: { body: string }; image?: { caption: string } }>;
} }> }> };
const meta = {
  faq: "01-inbound-payslip-question",
  payroll: "02-inbound-missing-hours",
  image: "07-inbound-image-attachment",
  locale: "08-inbound-unsupported-language",
  pickup: "09-inbound-pickup-missed",
  safety: "10-inbound-safety",
} as const;
export const cards = JSON.parse(readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8")) as RoutingCard[];
let sequence = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;

export function routingFixture(name: keyof typeof meta, override: Partial<Omit<Input, "event">> = {}): Input {
  const file = new URL(`../../../fixtures/meta/${meta[name]}.json`, import.meta.url);
  const [entry] = (JSON.parse(readFileSync(file, "utf8")) as Payload).entry;
  const value = entry?.changes[0]?.value;
  const message = value?.messages[0];
  assert.ok(entry && value && message);
  const { event } = fixture(name === "payroll" ? "case" : "reply");
  const providerTime = new Date(Number(message.timestamp) * 1000).toISOString();
  return {
    event: { ...event, event_id: nextId(), provider_account_id: entry.id, provider_message_id: message.id,
      dedupe_key: `local:${value.metadata.phone_number_id}:${message.id}`, message_type: message.type,
      attachment_present: message.type === "image", locale_hint: name === "locale" ? "lv" : "en",
      provider_timestamp: providerTime, received_at: providerTime, text_ref: null },
    transcript: message.text?.body ?? message.image?.caption ?? "",
    cards,
    context: { automation: "auto", firstContact: false, locale: name === "locale" ? "lv" : "en" },
    now: new Date("2026-12-10T12:00:00Z"),
    nextId,
    ...override,
  };
}
