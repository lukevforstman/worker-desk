// Pure unit tests for Fix 1 worker masking & provenance helpers (worker-masking.ts / desk-store.ts).
// Verifies zero leaks of "Worker worker", "+31 6 **** rker", "Telegram (opaque)",
// legacy numeric-tail fabricated masks, Telegram fake phone masks, unmasked raw phones,
// over-exposed masked strings, and non-ASCII letter tails, plus idempotent backfill provenance.
import assert from "node:assert/strict";
import test from "node:test";
import {
  backfillWorkerProfileMasks,
  classifyMaskedPhoneRejection,
  defaultWorkerProfile,
  isGenuineMaskedPhone,
  legacyDefaultMaskedPhone,
  sanitizeMaskedPhone,
  sanitizeWorkerDisplayName,
  sanitizeWorkerProfile,
} from "./desk-store.ts";

test("isGenuineMaskedPhone & sanitizeMaskedPhone allow only genuine masked phones and reject corrupt/opaque/raw/provenance-fake values", () => {
  for (const good of ["+31 6 **** 0001", "+31 6 **** 4821", "+31 6 •••• 1234", "**** 1234", "+48 *** 89"]) {
    assert.equal(isGenuineMaskedPhone(good), true, `Expected genuine masked phone: ${good}`);
    assert.equal(sanitizeMaskedPhone(good), good);
  }

  for (const bad of [
    "",
    "   ",
    "Telegram (opaque)",
    "WhatsApp (opaque)",
    "+31 6 **** rker",
    "+31 6 **** aque",
    "+31 6 **** ąęść",
    "+31600009999",
    "0612345678",
    "+31 6 12345678 **** 99",
    "+31 6 12 34 ** 56 78",
    "+31 6 **** 12345",
  ]) {
    assert.equal(isGenuineMaskedPhone(bad), false, `Expected rejected phone value: ${bad}`);
    assert.equal(sanitizeMaskedPhone(bad), "", `Expected empty sanitized phone for: ${bad}`);
  }

  // Provenance check 1: legacy defaultWorkerProfile numeric-tail fake masks MUST be rejected
  assert.equal(legacyDefaultMaskedPhone("wk1234"), "+31 6 **** 1234");
  assert.equal(legacyDefaultMaskedPhone("123456"), "+31 6 **** 3456");
  assert.equal(legacyDefaultMaskedPhone("u0042"), "+31 6 **** 0042");
  assert.equal(classifyMaskedPhoneRejection("+31 6 **** 1234", { workerRef: "wk1234" }), "legacy_fabricated_mask");
  assert.equal(sanitizeMaskedPhone("+31 6 **** 1234", { workerRef: "wk1234" }), "");
  assert.equal(classifyMaskedPhoneRejection("+31 6 **** 3456", { workerRef: "123456" }), "legacy_fabricated_mask");
  assert.equal(sanitizeMaskedPhone("+31 6 **** 3456", { workerRef: "123456" }), "");
  assert.equal(classifyMaskedPhoneRejection("+31 6 **** 0042", { workerRef: "u0042" }), "legacy_fabricated_mask");
  assert.equal(sanitizeMaskedPhone("+31 6 **** 0042", { workerRef: "u0042" }), "");

  // Same masked phone string on an unrelated WhatsApp ref is STILL accepted as genuine
  assert.equal(classifyMaskedPhoneRejection("+31 6 **** 1234", { workerRef: "worker:waha_aabbccddeeff", channel: "WhatsApp" }), null);
  assert.equal(sanitizeMaskedPhone("+31 6 **** 1234", { workerRef: "worker:waha_aabbccddeeff", channel: "WhatsApp" }), "+31 6 **** 1234");

  // Provenance check 2: Telegram opaque refs & Telegram channel NEVER accept any phone mask
  assert.equal(
    classifyMaskedPhoneRejection("+31 6 **** 4821", { workerRef: "worker:tg_e84c948d0c891cebd52ab171" }),
    "opaque_channel_phone",
  );
  assert.equal(sanitizeMaskedPhone("+31 6 **** 4821", { workerRef: "worker:tg_e84c948d0c891cebd52ab171" }), "");
  assert.equal(
    classifyMaskedPhoneRejection("+31 6 **** 4821", { workerRef: "opaque_non_prefix_ref", channel: "Telegram" }),
    "opaque_channel_phone",
  );
  assert.equal(sanitizeMaskedPhone("+31 6 **** 4821", { workerRef: "opaque_non_prefix_ref", channel: "Telegram" }), "");
});

test("defaultWorkerProfile and sanitizeWorkerProfile cover waha, telegram, phone, legacy-numeric-fake, and empty shapes", () => {
  // 1. WAHA fallback (no worker_profiles row)
  const wahaFallback = defaultWorkerProfile("worker:waha_a1008eb73e7adaaafa534a0e", "staging", "en");
  assert.equal(wahaFallback.display_name, "Worker");
  assert.equal(wahaFallback.masked_phone, "");

  // 2. Telegram legacy row + Telegram row carrying fake numeric mask
  const legacyTg = sanitizeWorkerProfile({
    worker_ref: "worker:tg_e84c948d0c891cebd52ab171",
    environment: "staging",
    display_name: "Worker 2AB171",
    language: "en",
    masked_phone: "Telegram (opaque)",
    site_code: null,
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  });
  assert.equal(legacyTg.display_name, "Worker");
  assert.equal(legacyTg.masked_phone, "");

  const fakePhoneTg = sanitizeWorkerProfile({
    worker_ref: "worker:tg_f6f5a8bbfcb9ca563acf72d6",
    environment: "staging",
    display_name: "Worker CF72D6",
    language: "en",
    masked_phone: "+31 6 **** 4821",
    site_code: null,
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  });
  assert.equal(fakePhoneTg.display_name, "Worker");
  assert.equal(fakePhoneTg.masked_phone, "");

  // 3. Corrupt WAHA row ("Worker worker" + "+31 6 **** rker") and numeric-tail legacy defaultWorkerProfile row
  const legacyCorrupt = sanitizeWorkerProfile({
    worker_ref: "worker:waha_a1008eb73e7adaaafa534a0e",
    environment: "staging",
    display_name: "Worker worker",
    language: "en",
    masked_phone: "+31 6 **** rker",
    site_code: null,
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  });
  assert.equal(legacyCorrupt.display_name, "Worker");
  assert.equal(legacyCorrupt.masked_phone, "");

  const legacyNumericFake = sanitizeWorkerProfile({
    worker_ref: "wk1234",
    environment: "staging",
    display_name: "Worker wk1234",
    language: "en",
    masked_phone: "+31 6 **** 1234",
    site_code: null,
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  });
  assert.equal(legacyNumericFake.display_name, "Worker");
  assert.equal(legacyNumericFake.masked_phone, "");

  // 4. Genuine masked phone + real worker name preserved intact
  const namedGood = sanitizeWorkerProfile({
    worker_ref: "worker:waha_99887766554433221100aabb",
    environment: "staging",
    display_name: "Marek Kowalski",
    language: "pl",
    masked_phone: "+31 6 **** 4821",
    site_code: "SITE-01",
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  });
  assert.equal(namedGood.display_name, "Marek Kowalski");
  assert.equal(namedGood.masked_phone, "+31 6 **** 4821");

  // 5. Empty profile (blank display_name, blank masked_phone, blank ref)
  const emptyProfile = sanitizeWorkerProfile({
    worker_ref: "",
    environment: "staging",
    display_name: "",
    language: "en",
    masked_phone: "",
    site_code: null,
    pickup_code: null,
    housing_code: null,
    opt_in_status: "opted_in",
  });
  assert.equal(emptyProfile.display_name, "Worker");
  assert.equal(emptyProfile.masked_phone, "");

  const emptyDefault = defaultWorkerProfile("", "staging", "en");
  assert.equal(emptyDefault.display_name, "Worker");
  assert.equal(emptyDefault.masked_phone, "");

  // Display-name sanitization rejects legacy ref/slice/tag names while keeping real names
  for (const [badName, ref] of [
    ["", undefined],
    ["   ", undefined],
    ["Worker worker", "worker:waha_a1008e"],
    ["Worker wk_12345", "wk_12345"],
    ["Worker wk1234", "wk1234"],
    ["Worker tg_e84c948d", "worker:tg_e84c948d"],
    ["Worker waha_a1008e", "worker:waha_a1008e"],
    ["Worker 2AB171", "worker:tg_e84c948d0c891cebd52ab171"],
    ["Worker ··aque", undefined],
    ["Worker ··rker", undefined],
    ["Worker #A9BF3C12", undefined],
    ["Worker #A9BF3C12D4E5F607", undefined],
    ["Medewerker #A9BF3C12D4E5F607", undefined],
    ["Medewerker worker", undefined],
    ["worker:tg_e84c948d0c891cebd52ab171", undefined],
  ] as const) {
    assert.equal(sanitizeWorkerDisplayName(badName, ref), "Worker", `Expected fallback for "${badName}"`);
  }
  assert.equal(sanitizeWorkerDisplayName("Marek Kowalski", "worker:waha_9988"), "Marek Kowalski");
  assert.equal(sanitizeWorkerDisplayName("Jan de Vries", "worker:waha_9988"), "Jan de Vries");
});

test("backfillWorkerProfileMasks idempotently cleans legacy/provenance-fake rows, reports provenance reasons, and leaves genuine/empty rows untouched", async () => {
  type Row = { worker_ref: string; display_name: string; masked_phone: string };
  const rows: Row[] = [
    { worker_ref: "worker:waha_01", display_name: "Worker worker", masked_phone: "+31 6 **** rker" },
    { worker_ref: "worker:tg_01", display_name: "Worker 2AB171", masked_phone: "Telegram (opaque)" },
    { worker_ref: "tg_conv_only_ref", display_name: "Worker", masked_phone: "+31 6 **** 4821" },
    { worker_ref: "wk1234", display_name: "Worker wk1234", masked_phone: "+31 6 **** 1234" },
    { worker_ref: "worker:waha_raw", display_name: "Worker", masked_phone: "+31600009999" },
    { worker_ref: "worker:phone_01", display_name: "Marek Kowalski", masked_phone: "+31 6 **** 4821" },
    { worker_ref: "worker:empty_01", display_name: "Worker", masked_phone: "" },
  ];

  // Use Kysely's real DummyDriver + PostgresAdapter so sql`` compiles cleanly without a live DB
  const { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } = await import("kysely");
  const updates: Array<{ nextName: string; nextPhone: string; ref: string }> = [];
  class InMemoryBackfillDriver extends DummyDriver {
    override async acquireConnection() {
      return {
        async executeQuery(compiledQuery: { sql: string; parameters: readonly unknown[] }) {
          if (compiledQuery.sql.includes("to_regclass")) {
            return { rows: [{ has_profiles: true, has_conversations: true, has_tg_routes: false }] as never[] };
          }
          if (compiledQuery.sql.includes("FROM persistence_conversations")) {
            return { rows: [{ worker_ref: "tg_conv_only_ref" }] as never[] };
          }
          if (compiledQuery.sql.includes('from "worker_profiles"')) {
            return { rows: rows.map((r) => ({ ...r })) as never[] };
          }
          if (compiledQuery.sql.includes("UPDATE worker_profiles")) {
            const [nextName, nextPhone, ref] = compiledQuery.parameters as [string, string, string];
            updates.push({ nextName, nextPhone, ref });
            const target = rows.find((r) => r.worker_ref === ref);
            if (target) {
              target.display_name = nextName;
              target.masked_phone = nextPhone;
            }
            return { rows: [] };
          }
          return { rows: [] };
        },
        async *streamQuery() {
          throw new Error("not implemented");
        },
      };
    }
  }

  const db = new Kysely({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new InMemoryBackfillDriver(),
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });

  const first = await backfillWorkerProfileMasks(db as never);
  assert.equal(first.checked, 7);
  assert.equal(first.updated, 5, "First backfill pass must clean all 5 legacy/opaque/raw rows");
  assert.deepEqual(first.reasons, {
    opaque_channel_phone: 2, // worker:tg_01 + tg_conv_only_ref (via conv_tg_% provenance)
    legacy_fabricated_mask: 2, // worker:waha_01 (+31 6 **** rker) + wk1234 (+31 6 **** 1234)
    invalid_or_raw_phone: 1, // worker:waha_raw (+31600009999)
    legacy_default_name: 3, // worker:waha_01 + worker:tg_01 + wk1234
  });
  assert.deepEqual(
    rows.map((r) => [r.worker_ref, r.display_name, r.masked_phone]),
    [
      ["worker:waha_01", "Worker", ""],
      ["worker:tg_01", "Worker", ""],
      ["tg_conv_only_ref", "Worker", ""],
      ["wk1234", "Worker", ""],
      ["worker:waha_raw", "Worker", ""],
      ["worker:phone_01", "Marek Kowalski", "+31 6 **** 4821"],
      ["worker:empty_01", "Worker", ""],
    ],
  );
  assert.equal(updates.length, 5);

  const second = await backfillWorkerProfileMasks(db as never);
  assert.equal(second.checked, 7);
  assert.equal(second.updated, 0, "Second backfill pass must be a strict idempotent no-op");
  assert.deepEqual(second.reasons, {
    opaque_channel_phone: 0,
    legacy_fabricated_mask: 0,
    invalid_or_raw_phone: 0,
    legacy_default_name: 0,
  });
  await db.destroy();
});
