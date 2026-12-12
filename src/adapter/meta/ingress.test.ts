// ENG-01 synthetic adapter tests: in-process handler with an injected fixture sink.
// A pass proves the adapter boundary only, not durable integrated acceptance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AdapterConfigError } from "./config.ts";
import { signatureHeader } from "./signature.ts";
import {
  APP_SECRET, FIXTURES, FixtureStore, OUT_OF_SCOPE_PHONE_NUMBER_ID, SECOND_PHONE_NUMBER_ID, WORKER_SALT, config, envelope,
  fixture, inboundEventValidator, sign, signed, stagingConfig, syntheticChange,
} from "./test-support.ts";
import { createMetaIngress } from "./ingress.ts";

const clone = <T>(value: T): T => structuredClone(value);
const firstChange = (payload: any) => payload.entry[0].changes[0];
const firstMessage = (payload: any) => firstChange(payload).value.messages[0];

// ---------------------------------------------------------------- signature (A8c)

test("A8c — missing, malformed, wrong and tampered signatures return 401 before either sink", async () => {
  const payload = fixture(FIXTURES.payslip);
  const { rawBody, signatureHeader: valid } = signed(payload);
  const tampered = Buffer.from(rawBody.toString("utf8").replace("payslip", "paysliq"), "utf8");
  const cases: [string, Uint8Array, string | undefined][] = [
    ["missing", rawBody, undefined],
    ["no prefix", rawBody, valid.slice("sha256=".length)],
    ["wrong algorithm", rawBody, valid.replace("sha256=", "sha1=")],
    ["short digest", rawBody, valid.slice(0, -2)],
    ["non-hex digest", rawBody, `sha256=${"z".repeat(64)}`],
    ["wrong secret", rawBody, sign(rawBody, "a-different-generated-secret")],
    ["body altered after signing", tampered, valid],
    ["empty body with body signature", Buffer.alloc(0), valid],
  ];
  for (const [label, body, header] of cases) {
    const store = new FixtureStore();
    const response = await store.handler()({ rawBody: body, signatureHeader: header });
    assert.deepEqual(response, { status: 401, outcome: "invalid_signature" }, label);
    assert.equal(store.sinkCalls, 0, label);
  }

  const store = new FixtureStore();
  assert.equal((await store.handler()({ rawBody, signatureHeader: valid })).status, 200);
  assert.equal(store.inbound.length, 1);
});

test("signature header lookup is case-insensitive and rejects repeated headers", () => {
  assert.equal(signatureHeader({ "X-Hub-Signature-256": "sha256=ab" }), "sha256=ab");
  assert.equal(signatureHeader({ "x-hub-signature-256": "sha256=ab" }), "sha256=ab");
  assert.equal(signatureHeader({ "x-hub-signature-256": ["sha256=ab", "sha256=cd"] }), undefined);
  assert.equal(signatureHeader({ "X-Hub-Signature-256": "a", "x-hub-signature-256": "b" }), undefined);
  assert.equal(signatureHeader({}), undefined);
});

test("a signature is verified over raw bytes, so re-serialised JSON does not pass", async () => {
  const payload = fixture(FIXTURES.payslip);
  const pretty = Buffer.from(JSON.stringify(payload, null, 2), "utf8");
  const compactSignature = signed(payload).signatureHeader;
  const store = new FixtureStore();
  assert.equal((await store.handler()({ rawBody: pretty, signatureHeader: compactSignature })).status, 401);
  assert.equal((await store.handler()({ rawBody: pretty, signatureHeader: sign(pretty) })).status, 200);
});

// ---------------------------------------------------------------- normalization

test("eligible messages from fixtures 01–03 and 07–10 validate against the frozen inbound-event contract", async () => {
  const validate = inboundEventValidator();
  const store = new FixtureStore();
  const handle = store.handler();
  for (const name of [FIXTURES.payslip, FIXTURES.missingHours, FIXTURES.batch, FIXTURES.image, FIXTURES.language, FIXTURES.pickup, FIXTURES.safety]) {
    assert.equal((await handle(signed(fixture(name)))).status, 200, name);
  }
  assert.equal(store.inbound.length, 8);
  for (const { event } of store.inbound) {
    assert.ok(validate(event), JSON.stringify(validate.errors));
    assert.equal(event.signature_verified, true);
    assert.match(event.dedupe_key, /^local:100000000000001:wamid\.SYNTH-IN-\d{4}$/);
    assert.equal(event.dedupe_key, `local:100000000000001:${event.provider_message_id}`);
    assert.equal(event.inbox_id, "synthetic-inbox-one");
    assert.equal(event.provider_account_id, "900000000000001");
  }
});

test("transcript text stays outside the event and is referenced by text_ref", async () => {
  const store = new FixtureStore();
  await store.handler()(signed(fixture(FIXTURES.payslip)));
  const [{ event, transcript }] = store.inbound as [typeof store.inbound[number]];
  assert.deepEqual(transcript, { text_ref: `transcript:${event.dedupe_key}`, body: "Where can I get my payslip?" });
  assert.equal(event.text_ref, transcript?.text_ref);
  const serialised = JSON.stringify(event);
  for (const secret of ["payslip?", "SYNTH-BSUID-W1", "15550000101", "Synthetic Worker One", WORKER_SALT]) {
    assert.ok(!serialised.includes(secret), `event leaked ${secret}`);
  }
});

test("A5a — fixture 07 emits attachment metadata without media identifiers or a download", async () => {
  const store = new FixtureStore();
  const response = await store.handler()(signed(fixture(FIXTURES.image)));
  assert.equal(response.status, 200);
  const [{ event, transcript }] = store.inbound as [typeof store.inbound[number]];
  assert.equal(event.message_type, "image");
  assert.equal(event.attachment_present, true);
  assert.equal(transcript?.body, "see this");
  assert.ok(!JSON.stringify(store.inbound).includes("SYNTH-MEDIA-0001"));
});

test("A3a — fixture 03 yields two workers with separate references and conversations, in input order", async () => {
  const store = new FixtureStore();
  assert.equal((await store.handler()(signed(fixture(FIXTURES.batch)))).status, 200);
  const [w1, w2] = store.inbound.map(({ event }) => event);
  assert.ok(w1 && w2);
  assert.equal(w1.provider_message_id, "wamid.SYNTH-IN-0003");
  assert.equal(w2.provider_message_id, "wamid.SYNTH-IN-0004");
  assert.notEqual(w1.worker_ref, w2.worker_ref);
  assert.notEqual(w1.conversation_id, w2.conversation_id);
  assert.notEqual(w1.event_id, w2.event_id);
});

test("I9 — worker identity is a stable salted BSUID reference within one scope", async () => {
  const store = new FixtureStore();
  const handle = store.handler();
  await handle(signed(fixture(FIXTURES.payslip)));
  await handle(signed(fixture(FIXTURES.missingHours)));
  const [a, b] = store.inbound.map(({ event }) => event);
  assert.ok(a && b);
  assert.equal(a.worker_ref, b.worker_ref);
  assert.equal(a.conversation_id, b.conversation_id);
  assert.match(a.worker_ref, /^[0-9a-f]{64}$/);

  // Same BSUID with a different phone number keeps the same identity.
  const otherPhone = fixture(FIXTURES.payslip);
  firstMessage(otherPhone).from = "15550000777";
  firstChange(otherPhone).value.contacts[0].wa_id = "15550000777";
  await handle(signed(otherPhone));
  assert.equal(store.inbound[2]?.event.worker_ref, a.worker_ref);

  // A different salt yields a different reference.
  const salted = new FixtureStore();
  await salted.handler(config({ workerRefSalt: "another-generated-salt" }))(signed(fixture(FIXTURES.payslip)));
  assert.notEqual(salted.inbound[0]?.event.worker_ref, a.worker_ref);
});

test("A3g — environment and inbox each change the canonical key and conversation independently", async () => {
  const local = new FixtureStore();
  await local.handler()(signed(fixture(FIXTURES.payslip)));

  const staging = new FixtureStore();
  await staging.handler(stagingConfig())(signed(fixture(FIXTURES.payslip)));

  const secondInbox = new FixtureStore();
  const payload = fixture(FIXTURES.payslip);
  firstChange(payload).value.metadata.phone_number_id = SECOND_PHONE_NUMBER_ID;
  await secondInbox.handler()(signed(payload));

  const [l, s, i] = [local, staging, secondInbox].map((store) => store.inbound[0]?.event);
  assert.ok(l && s && i);
  assert.equal(l.dedupe_key, "local:100000000000001:wamid.SYNTH-IN-0001");
  assert.equal(s.dedupe_key, "staging:100000000000001:wamid.SYNTH-IN-0001");
  assert.equal(i.dedupe_key, "local:100000000000002:wamid.SYNTH-IN-0001");
  assert.equal(s.environment, "staging");
  assert.equal(i.inbox_id, "synthetic-inbox-two");
  assert.equal(new Set([l.conversation_id, s.conversation_id, i.conversation_id]).size, 3);
  assert.equal(new Set([l.worker_ref, s.worker_ref, i.worker_ref]).size, 1);
});

// ---------------------------------------------------------------- scope gates (A8a, A8b)

test("A8a — wrong inbox (fixture 11) and wrong account are ignored with 200 and no sink calls", async () => {
  const wrongAccount = fixture(FIXTURES.payslip);
  wrongAccount.entry[0].id = "900000000000999";
  const statusWrongInbox = fixture(FIXTURES.sent);
  firstChange(statusWrongInbox).value.metadata.phone_number_id = OUT_OF_SCOPE_PHONE_NUMBER_ID;
  for (const [label, payload] of [["fixture 11", fixture(FIXTURES.wrongInbox)], ["wrong WABA", wrongAccount], ["status, wrong inbox", statusWrongInbox]] as const) {
    const store = new FixtureStore();
    assert.deepEqual(await store.handler()(signed(payload)), { status: 200, outcome: "processed" }, label);
    assert.equal(store.sinkCalls, 0, label);
    assert.equal(store.diagnostics[0]?.ignored.out_of_scope, 1, label);
  }
});

test("A8a — out-of-scope candidates are not validated, so a malformed one is still only ignored", async () => {
  const payload = fixture(FIXTURES.wrongInbox);
  delete firstMessage(payload).from_user_id;
  const store = new FixtureStore();
  assert.equal((await store.handler()(signed(payload))).status, 200);
  assert.equal(store.sinkCalls, 0);
});

test("A8b — staging admits only exact allowlisted BSUIDs; fixture 12 is ignored", async () => {
  const store = new FixtureStore();
  const handle = store.handler(stagingConfig());
  assert.deepEqual(await handle(signed(fixture(FIXTURES.unlisted))), { status: 200, outcome: "processed" });
  assert.equal(store.sinkCalls, 0);
  assert.equal(store.diagnostics[0]?.ignored.staging_sender_not_admitted, 1);

  assert.equal((await handle(signed(fixture(FIXTURES.payslip)))).status, 200);
  assert.equal(store.inbound.length, 1);
});

test("staging admission fails closed for absent, empty or unusable allowlists and inexact entries", async () => {
  const lists: [string, unknown[] | undefined][] = [
    ["absent", undefined],
    ["empty", []],
    ["blank entry", ["SYNTH-BSUID-W1", " "]],
    ["non-string entry", ["SYNTH-BSUID-W1", 42]],
    ["phone number instead of BSUID", ["15550000101"]],
    ["trailing space", ["SYNTH-BSUID-W1 "]],
    ["different case", ["synth-bsuid-w1"]],
  ];
  for (const [label, list] of lists) {
    const store = new FixtureStore();
    const response = await store.handler(stagingConfig({ stagingBsuidAllowlist: list }))(signed(fixture(FIXTURES.payslip)));
    assert.equal(response.status, 200, label);
    assert.equal(store.sinkCalls, 0, label);
    assert.equal(store.diagnostics[0]?.ignored.staging_sender_not_admitted, 1, label);
  }
});

test("the staging sender gate does not apply to the local environment", async () => {
  const store = new FixtureStore();
  assert.equal((await store.handler()(signed(fixture(FIXTURES.unlisted)))).status, 200);
  assert.equal(store.inbound.length, 1);
});

test("A8a/A8b mixed scope — only eligible siblings reach the sink, and 200 follows their receipts", async () => {
  const payload = envelope(
    firstChange(fixture(FIXTURES.wrongInbox)),
    firstChange(fixture(FIXTURES.batch)),
    firstChange(fixture(FIXTURES.unlisted)),
  );
  const store = new FixtureStore();
  const response = await store.handler(stagingConfig({ stagingBsuidAllowlist: ["SYNTH-BSUID-W2"] }))(signed(payload));
  assert.equal(response.status, 200);
  assert.deepEqual(store.inbound.map(({ event }) => event.provider_message_id), ["wamid.SYNTH-IN-0004"]);
  assert.deepEqual(store.diagnostics[0]?.ignored, { out_of_scope: 1, staging_sender_not_admitted: 2, non_input: 0 });
});

// ---------------------------------------------------------------- BSUID and batch preflight

test("I9 — a missing, blank or non-string BSUID rejects the POST even with a phone number present", async () => {
  const mutations: [string, (message: any) => void][] = [
    ["removed", (m) => delete m.from_user_id],
    ["blank", (m) => (m.from_user_id = "   ")],
    ["empty", (m) => (m.from_user_id = "")],
    ["number", (m) => (m.from_user_id = 15550000101)],
    ["object", (m) => (m.from_user_id = { id: "SYNTH-BSUID-W1" })],
  ];
  for (const environment of ["local", "staging"] as const) {
    for (const [label, mutate] of mutations) {
      const payload = fixture(FIXTURES.batch);
      mutate(firstChange(payload).value.messages[1]);
      assert.equal(firstChange(payload).value.messages[1].from, "15550000102");
      const store = new FixtureStore();
      const handle = store.handler(environment === "staging" ? stagingConfig() : config());
      assert.deepEqual(await handle(signed(payload)), { status: 400, outcome: "malformed_candidate" }, `${environment} ${label}`);
      assert.equal(store.sinkCalls, 0, `${environment} ${label}: valid sibling must not reach the sink`);
    }
  }
});

test("batch preflight accepts 1,000 candidates across changes and rejects 1,001 with no sink calls", async () => {
  const atLimit = envelope(syntheticChange(600, 0, "A"), syntheticChange(0, 300, "B"), syntheticChange(50, 50, "C", SECOND_PHONE_NUMBER_ID));
  const store = new FixtureStore();
  assert.equal((await store.handler()(signed(atLimit))).status, 200);
  assert.equal(store.inbound.length, 650);
  assert.equal(store.statuses.length, 350);

  const overLimit = envelope(syntheticChange(600, 0, "A"), syntheticChange(0, 300, "B"), syntheticChange(50, 51, "C", SECOND_PHONE_NUMBER_ID));
  const rejected = new FixtureStore();
  assert.deepEqual(await rejected.handler()(signed(overLimit)), { status: 413, outcome: "batch_too_large" });
  assert.equal(rejected.sinkCalls, 0);

  // Out-of-scope candidates count toward the per-POST limit.
  const mixed = envelope(syntheticChange(1000, 0, "D"), syntheticChange(1, 0, "E", OUT_OF_SCOPE_PHONE_NUMBER_ID));
  const mixedStore = new FixtureStore();
  assert.equal((await mixedStore.handler()(signed(mixed))).status, 413);
  assert.equal(mixedStore.sinkCalls, 0);
});

test("a malformed in-scope candidate next to valid siblings rejects the whole POST before any sink call", async () => {
  const mutations: [string, (payload: any) => void][] = [
    ["missing message id", (p) => delete firstChange(p).value.messages[1].id],
    ["non-wamid message id", (p) => (firstChange(p).value.messages[1].id = "SYNTH-IN-0004")],
    ["bad timestamp", (p) => (firstChange(p).value.messages[1].timestamp = "yesterday")],
    ["missing type", (p) => delete firstChange(p).value.messages[1].type],
    ["text without body", (p) => (firstChange(p).value.messages[1].text = {})],
    ["message not an object", (p) => (firstChange(p).value.messages[1] = "hello")],
    ["malformed status sibling", (p) => (firstChange(p).value.statuses = [{ id: "wamid.SYNTH-OUT-9", timestamp: "1" }])],
  ];
  for (const [label, mutate] of mutations) {
    const payload = fixture(FIXTURES.batch);
    mutate(payload);
    const store = new FixtureStore();
    assert.deepEqual(await store.handler()(signed(payload)), { status: 400, outcome: "malformed_candidate" }, label);
    assert.equal(store.sinkCalls, 0, label);
  }
});

test("a malformed batch envelope returns 400 with no sink calls", async () => {
  const valid = fixture(FIXTURES.payslip);
  const bodies: [string, Buffer][] = [
    ["not JSON", Buffer.from("{not json", "utf8")],
    ["wrong object", Buffer.from(JSON.stringify({ ...valid, object: "page" }))],
    ["entry not array", Buffer.from(JSON.stringify({ ...valid, entry: {} }))],
    ["entry without id", Buffer.from(JSON.stringify({ object: valid.object, entry: [{ changes: [] }] }))],
    ["changes not array", Buffer.from(JSON.stringify({ object: valid.object, entry: [{ id: "900000000000001", changes: {} }] }))],
    ["missing metadata", Buffer.from(JSON.stringify(envelope({ field: "messages", value: { messages: [] } })))],
    ["messages not array", Buffer.from(JSON.stringify(envelope({ field: "messages", value: { metadata: { phone_number_id: "100000000000001" }, messages: {} } })))],
    ["JSON array", Buffer.from("[]")],
  ];
  for (const [label, rawBody] of bodies) {
    const store = new FixtureStore();
    assert.deepEqual(await store.handler()({ rawBody, signatureHeader: sign(rawBody) }), { status: 400, outcome: "malformed_envelope" }, label);
    assert.equal(store.sinkCalls, 0, label);
  }
});

// ---------------------------------------------------------------- durable receipt and retry (I2, A3b)

test("I2 — HTTP 200 waits for the final valid durable receipt", async () => {
  const store = new FixtureStore();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const deps = store.deps();
  const handle = createMetaIngress(config(), {
    ...deps,
    inboundSink: async (input) => {
      if (input.event.provider_message_id === "wamid.SYNTH-IN-0004") await gate;
      return deps.inboundSink(input);
    },
  });
  let settled = false;
  const pending = handle(signed(fixture(FIXTURES.batch))).then((response) => {
    settled = true;
    return response;
  });
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "acknowledged before the final receipt");
  assert.equal(store.rows.size, 1);
  release();
  assert.deepEqual(await pending, { status: 200, outcome: "processed" });
  assert.equal(store.rows.size, 2);
});

test("I2 — absent, malformed, unsupported, decision-only and mismatched receipts fail and stop later candidates", async () => {
  const invalid: [string, (receipt: any, input: any) => unknown][] = [
    ["absent", () => undefined],
    ["null", () => null],
    ["string", () => "ok"],
    ["unsupported status", (r) => ({ ...r, status: "pending" })],
    ["decision-only", (r) => ({ ...r, effect: undefined })],
    ["unsupported effect kind", (r) => ({ ...r, effect: { kind: "task", id: r.effect.id } })],
    ["reply id not a UUID", (r) => ({ ...r, effect: { kind: "reply", id: "reply-1" } })],
    ["blank case id", (r) => ({ ...r, effect: { kind: "case", id: " " } })],
    ["malformed event id", (r) => ({ ...r, event_id: "event-1" })],
    ["malformed action id", (r) => ({ ...r, action_id: 7 })],
    ["mismatched dedupe key", (r) => ({ ...r, dedupe_key: r.dedupe_key.replace("local", "staging") })],
    ["mismatched environment", (r) => ({ ...r, environment: "staging" })],
    ["mismatched inbox", (r) => ({ ...r, inbox_id: "synthetic-inbox-two" })],
    ["mismatched worker", (r) => ({ ...r, worker_ref: "0".repeat(64) })],
    ["mismatched conversation", (r) => ({ ...r, conversation_id: "conv-other" })],
    ["committed with a different event id", (r) => ({ ...r, event_id: "00000000-0000-4000-8000-000000000000" })],
  ];
  for (const [label, mutate] of invalid) {
    const store = new FixtureStore();
    store.nextInbound = (input, receipt) => mutate(clone(receipt), input);
    const response = await store.handler()(signed(fixture(FIXTURES.batch)));
    assert.deepEqual(response, { status: 500, outcome: "invalid_receipt" }, label);
    assert.equal(store.inbound.length, 1, `${label}: later candidate must not be processed`);
    assert.equal(store.diagnostics[0]?.failed_candidate_index, 0, label);
  }
});

test("a sink error returns 500 and stops; earlier commits stay and a retry replays them with original keys", async () => {
  const store = new FixtureStore();
  const handle = store.handler();
  const payload = signed(fixture(FIXTURES.batch));

  let calls = 0;
  const deps = store.deps();
  const failing = createMetaIngress(config(), {
    ...deps,
    inboundSink: async (input) => {
      calls += 1;
      if (calls === 2) throw new Error("synthetic storage failure with SYNTH-BSUID-W2 and salary text");
      return deps.inboundSink(input);
    },
  });
  assert.deepEqual(await failing(payload), { status: 500, outcome: "sink_failure" });
  assert.equal(store.rows.size, 1);
  const firstAttempt = store.inbound.map(({ event }) => event);
  const original = store.rows.get(firstAttempt[0]!.dedupe_key)!;

  assert.deepEqual(await handle(payload), { status: 200, outcome: "processed" });
  const retry = store.inbound.slice(1).map(({ event }) => event);
  assert.deepEqual(retry.map((event) => event.dedupe_key), ["local:100000000000001:wamid.SYNTH-IN-0003", "local:100000000000001:wamid.SYNTH-IN-0004"]);
  assert.equal(retry[0]?.dedupe_key, firstAttempt[0]?.dedupe_key);
  assert.notEqual(retry[0]?.event_id, original.event_id, "a redelivery carries a fresh event id");
  assert.equal(store.rows.get(retry[0]!.dedupe_key), original, "the replay keeps the original IDs");
  assert.equal(store.rows.size, 2);
});

test("a corrected malformed payload keeps the original canonical keys for the same events", async () => {
  const broken = fixture(FIXTURES.batch);
  delete firstChange(broken).value.messages[1].from_user_id;
  const store = new FixtureStore();
  const handle = store.handler();
  assert.equal((await handle(signed(broken))).status, 400);
  assert.equal((await handle(signed(fixture(FIXTURES.batch)))).status, 200);
  assert.deepEqual(store.inbound.map(({ event }) => event.dedupe_key), [
    "local:100000000000001:wamid.SYNTH-IN-0003", "local:100000000000001:wamid.SYNTH-IN-0004",
  ]);
});

test("A3b — replaying fixtures 01 and 03 keeps canonical keys and accepts replay receipts", async () => {
  const store = new FixtureStore();
  const handle = store.handler();
  for (const name of [FIXTURES.payslip, FIXTURES.batch]) {
    const payload = signed(fixture(name));
    assert.equal((await handle(payload)).status, 200);
    const before = new Map(store.rows);
    assert.equal((await handle(payload)).status, 200);
    assert.deepEqual(store.rows, before);
  }
  assert.equal(store.rows.size, 3);
  assert.equal(store.inbound.length, 6);
  const keys = store.inbound.map(({ event }) => event.dedupe_key);
  assert.deepEqual(keys.slice(0, 1), keys.slice(1, 2));
  assert.deepEqual(keys.slice(2, 4), keys.slice(4, 6));
});

// ---------------------------------------------------------------- statuses and non-input (A5d)

test("A5d — fixtures 04–06 reach only the status sink, keyed by the outbound message id", async () => {
  const store = new FixtureStore();
  const handle = store.handler();
  for (const name of [FIXTURES.sent, FIXTURES.delivered, FIXTURES.failed]) assert.equal((await handle(signed(fixture(name)))).status, 200);
  assert.equal(store.inbound.length, 0);
  assert.deepEqual(store.statuses.map((s) => [s.provider_message_id, s.status, s.error_code]), [
    ["wamid.SYNTH-OUT-0001", "sent", null],
    ["wamid.SYNTH-OUT-0001", "delivered", null],
    ["wamid.SYNTH-OUT-0002", "failed", 131047],
  ]);
  for (const status of store.statuses) {
    assert.deepEqual(Object.keys(status).sort(), ["environment", "error_code", "inbox_id", "provider_message_id", "provider_timestamp", "status"]);
    assert.equal(status.inbox_id, "synthetic-inbox-one");
  }
  assert.ok(!JSON.stringify(store.statuses).includes("15550000101"));
  assert.ok(!JSON.stringify(store.statuses).includes("SYNTH-BSUID"));
});

test("A5d — fixture 13 and unsupported fields are redacted non-input with no sink calls", async () => {
  const unsupportedField = envelope({ field: "account_update", value: { event: "SYNTHETIC" } });
  for (const [label, payload] of [["fixture 13", fixture(FIXTURES.accountError)], ["unsupported field", unsupportedField]] as const) {
    const store = new FixtureStore();
    assert.deepEqual(await store.handler()(signed(payload)), { status: 200, outcome: "processed" }, label);
    assert.equal(store.sinkCalls, 0, label);
    assert.equal(store.diagnostics[0]?.ignored.non_input, 1, label);
  }
});

test("A5d — mixed message and status changes are dispatched in input order to separate sinks", async () => {
  const order: string[] = [];
  const store = new FixtureStore();
  const deps = store.deps();
  const handle = createMetaIngress(config(), {
    ...deps,
    inboundSink: async (input) => (order.push(`message:${input.event.provider_message_id}`), deps.inboundSink(input)),
    statusSink: async (status) => (order.push(`status:${status.provider_message_id}`), deps.statusSink(status)),
  });
  const payload = envelope(firstChange(fixture(FIXTURES.sent)), firstChange(fixture(FIXTURES.payslip)), firstChange(fixture(FIXTURES.accountError)));
  assert.equal((await handle(signed(payload))).status, 200);
  assert.deepEqual(order, ["status:wamid.SYNTH-OUT-0001", "message:wamid.SYNTH-IN-0001"]);
  assert.equal(store.diagnostics[0]?.ignored.non_input, 1);
});

test("a status sink failure returns 500 and stops later candidates", async () => {
  const store = new FixtureStore();
  store.failStatusSink = true;
  const payload = envelope(firstChange(fixture(FIXTURES.sent)), firstChange(fixture(FIXTURES.payslip)));
  assert.deepEqual(await store.handler()(signed(payload)), { status: 500, outcome: "status_sink_failure" });
  assert.equal(store.inbound.length, 0);
});

// ---------------------------------------------------------------- diagnostics, config and isolation

test("diagnostics carry classifications and counts only, never text, identities or signing material", async () => {
  const store = new FixtureStore();
  const handle = store.handler(stagingConfig());
  const failing = createMetaIngress(stagingConfig(), {
    ...store.deps(),
    inboundSink: async () => {
      throw new Error("synthetic failure: Where can I get my payslip? SYNTH-BSUID-W1 15550000101");
    },
  });
  const raw = signed(fixture(FIXTURES.payslip));
  await handle(raw);
  await failing(raw);
  await handle({ rawBody: raw.rawBody, signatureHeader: sign(raw.rawBody, "wrong") });
  await handle(signed(fixture(FIXTURES.unlisted)));
  await handle(signed(fixture(FIXTURES.accountError)));
  await handle(signed(fixture(FIXTURES.failed)));
  await handle(signed({ object: "whatsapp_business_account", entry: "Where can I get my payslip?" }));
  assert.equal(store.diagnostics.length, 7);
  const text = JSON.stringify(store.diagnostics);
  for (const forbidden of ["payslip", "SYNTH-BSUID", "1555", "wamid.", "Synthetic Worker", "SYNTHETIC", APP_SECRET, WORKER_SALT, raw.signatureHeader]) {
    assert.ok(!text.includes(forbidden), `diagnostics leaked ${forbidden}`);
  }
  assert.deepEqual(store.diagnostics.map((d) => [d.outcome, d.http_status]), [
    ["processed", 200], ["sink_failure", 500], ["invalid_signature", 401], ["processed", 200],
    ["processed", 200], ["processed", 200], ["malformed_envelope", 400],
  ]);
});

test("invalid adapter configuration is refused at construction", () => {
  const store = new FixtureStore();
  for (const overrides of [
    { appSecret: "" }, { appSecret: "  " }, { workerRefSalt: "" },
    { inboxes: [{ phoneNumberId: "+15550000000", inboxId: "x" }] },
    { inboxes: [{ phoneNumberId: "1", inboxId: "x" }, { phoneNumberId: "1", inboxId: "y" }] },
    { inboxes: [{ phoneNumberId: "1", inboxId: "" }] },
    { wabaAllowlist: [""] },
    { environment: "production" as never },
  ]) {
    assert.throws(() => store.handler(config(overrides)), AdapterConfigError, JSON.stringify(overrides));
  }
});

test("adapter source makes no network calls and imports only node:crypto and local modules", () => {
  const dir = import.meta.dirname;
  // Ingress-only modules remain strictly offline/network-free; outbound & store modules live separately.
  const ingressFiles = ["config.ts", "ingress.ts", "normalize.ts", "receipt.ts", "signature.ts"];
  for (const file of ingressFiles) {
    const source = readFileSync(join(dir, file), "utf8");
    for (const [, specifier] of source.matchAll(/from "([^"]+)"/g)) {
      assert.ok(specifier === "node:crypto" || specifier!.startsWith("./"), `${file} imports ${specifier}`);
    }
    assert.ok(!/\bfetch\(|node:https?|node:net|XMLHttpRequest/.test(source), `${file} has a network call`);
  }
});
