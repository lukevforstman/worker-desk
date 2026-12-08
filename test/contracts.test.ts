// ENG-00 contract tests: schemas compile, synthetic fixtures match their contracts.
// No network, no secrets, no real data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const root = join(import.meta.dirname, '..');
const readJson = (p: string): unknown => JSON.parse(readFileSync(join(root, p), 'utf8'));

const schemaNames = ['inbound-event', 'conversation', 'case', 'reply', 'faq-card', 'action'] as const;

function makeAjv(): Ajv2020 {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  for (const name of schemaNames) ajv.addSchema(readJson(`contracts/${name}.schema.json`) as object);
  return ajv;
}

const id = (name: string) => `https://worker-desk.invalid/contracts/${name}.schema.json`;

test('every contract schema compiles in strict mode', () => {
  const ajv = makeAjv();
  for (const name of schemaNames) assert.ok(ajv.getSchema(id(name)), `${name} did not compile`);
});

test('synthetic FAQ cards validate against faq-card schema', () => {
  const validate = makeAjv().getSchema(id('faq-card'));
  assert.ok(validate);
  const cards = readJson('fixtures/faq-cards.json') as unknown[];
  assert.ok(cards.length > 0);
  for (const card of cards) assert.ok(validate(card), JSON.stringify(validate.errors));
});

test('FAQ fixtures contain exactly one approved payslip card and a conflicting approved pair', () => {
  type Card = { card_id: string; intent: string; locale: string; status: string; synthetic: boolean };
  const cards = readJson('fixtures/faq-cards.json') as Card[];
  assert.ok(cards.every((c) => c.synthetic), 'all fixture cards must be synthetic');
  const approved = (intent: string, locale: string) =>
    cards.filter((c) => c.intent === intent && c.locale === locale && c.status === 'approved');
  assert.equal(approved('payslip_location', 'en').length, 1);
  assert.equal(approved('payslip_location', 'lv').length, 0);
  assert.equal(approved('housing_checkin_time', 'en').length, 2);
});

test('approved card without approver is rejected', () => {
  const validate = makeAjv().getSchema(id('faq-card'));
  assert.ok(validate);
  const cards = readJson('fixtures/faq-cards.json') as Record<string, unknown>[];
  const bad = { ...cards[0], approved_by: null };
  assert.equal(validate(bad), false);
});

test('resolved case without outcome is rejected', () => {
  const validate = makeAjv().getSchema(id('case'));
  assert.ok(validate);
  const now = '2026-12-08T10:00:00Z';
  const base = {
    case_id: 'C-1', conversation_id: 'CV-1',
    source_event_ids: ['00000000-0000-4000-8000-000000000001'],
    sup_id: 'SUP-02', queue: 'payroll', visibility: 'restricted', severity: 'routine',
    assignee: 'staff-1', version: 3, next_update_due: null, reopen_count: 0,
    history: [{ from: 'none', to: 'open', actor: 'system', at: now }], created_at: now,
  };
  assert.equal(validate({ ...base, state: 'resolved', outcome: null }), false);
  assert.equal(validate({ ...base, state: 'resolved', outcome: { code: 'answered', confirmed_by: 'staff-1', confirmed_at: now } }), true);
});

// Meta webhook fixtures: shape checks against Meta's documented `messages` webhook.
type Value = { metadata?: { phone_number_id?: string }; messages?: unknown[]; statuses?: unknown[]; errors?: unknown[] };
type Payload = { object: string; entry: { id: string; changes: { field: string; value: Value }[] }[] };

const metaDir = join(root, 'fixtures/meta');
const metaFiles = readdirSync(metaDir).filter((f) => f.endsWith('.json')).sort();

test('there are Meta fixtures for inbound, status and non-input cases', () => {
  assert.ok(metaFiles.length >= 13, `expected at least 13 fixtures, found ${metaFiles.length}`);
});

for (const file of metaFiles) {
  test(`Meta fixture ${file} has the documented envelope and synthetic ids`, () => {
    const raw = readFileSync(join(metaDir, file), 'utf8');
    const p = JSON.parse(raw) as Payload;
    assert.equal(p.object, 'whatsapp_business_account');
    assert.ok(p.entry.length > 0);
    for (const e of p.entry) {
      for (const c of e.changes) {
        assert.equal(c.field, 'messages');
        const v = c.value;
        const kinds = [v.messages, v.statuses, v.errors].filter((x) => Array.isArray(x)).length;
        assert.equal(kinds, 1, 'each change carries exactly one of messages, statuses, errors');
      }
    }
    // Synthetic only: fake 555 numbers, SYNTH ids, no real-looking wamids.
    for (const m of raw.matchAll(/"wamid\.([^"]+)"/g)) assert.match(m[1] ?? '', /^SYNTH-/);
    for (const m of raw.matchAll(/"(?:from|wa_id|recipient_id)":\s*"(\d+)"/g)) assert.match(m[1] ?? '', /^1555/);
  });
}

test('synthetic action fixtures validate against action schema', () => {
  const validate = makeAjv().getSchema(id('action'));
  assert.ok(validate);
  const actions = readJson('fixtures/actions.json') as unknown[];
  assert.ok(actions.length >= 4);
  for (const a of actions) assert.ok(validate(a), JSON.stringify(validate.errors));
});

test('action contract rejects unsafe or incomplete proposals', () => {
  const validate = makeAjv().getSchema(id('action'));
  assert.ok(validate);
  const [faq, , followUp, safety] = readJson('fixtures/actions.json') as Record<string, unknown>[];
  // a model may never propose the safety route
  assert.equal(validate({ ...safety, source: 'model', model: { provider: 'fixed-test', name: 'x' } }), false);
  // a model proposal must say which model
  const { model: _m, ...noModel } = followUp as Record<string, unknown> & { model: unknown };
  assert.equal(validate(noModel), false);
  // an FAQ answer must cite its card
  const { faq_ref: _f, ...noRef } = faq as Record<string, unknown> & { faq_ref: unknown };
  assert.equal(validate(noRef), false);
  // unknown kinds are rejected
  assert.equal(validate({ ...faq, kind: 'decide_pay' }), false);
});
