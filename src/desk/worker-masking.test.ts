// Pure unit tests for Fix 1 worker masking helpers (desk-store.ts).
// Verifies zero leaks of "Worker worker", "+31 6 **** rker", "Telegram (opaque)",
// unmasked raw phones, over-exposed masked strings, and non-ASCII letter tails.
import assert from "node:assert/strict";
import test from "node:test";
import {
  backfillWorkerProfileMasks,
  defaultWorkerProfile,
  isGenuineMaskedPhone,
  sanitizeMaskedPhone,
  sanitizeWorkerDisplayName,
  sanitizeWorkerProfile,
} from "./desk-store.ts";

test("isGenuineMaskedPhone & sanitizeMaskedPhone allow only genuine masked phones and reject corrupt/opaque/raw values", () => {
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
});

test("defaultWorkerProfile and sanitizeWorkerProfile cover waha, telegram, phone, and empty shapes with zero broken masks", () => {
  // 1. WAHA fallback (no worker_profiles row)
  const wahaFallback = defaultWorkerProfile("worker:waha_a1008eb73e7adaaafa534a0e", "staging", "en");
  assert.equal(wahaFallback.display_name, "Worker");
  assert.equal(wahaFallback.masked_phone, "");

  // 2. Telegram legacy row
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

  // 3. Corrupt WAHA row ("Worker worker" + "+31 6 **** rker")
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

  // Display-name sanitization rejects legacy ref/slice names while keeping real names
  for (const badName of [
    "",
    "   ",
    "Worker worker",
    "Worker wk_12345",
    "Worker tg_e84c948d",
    "Worker waha_a1008e",
    "Worker 2AB171",
    "Worker ··aque",
    "Worker ··rker",
    "Medewerker worker",
    "worker:tg_e84c948d0c891cebd52ab171",
  ]) {
    assert.equal(sanitizeWorkerDisplayName(badName), "Worker", `Expected fallback for "${badName}"`);
  }
  assert.equal(sanitizeWorkerDisplayName("Marek Kowalski"), "Marek Kowalski");
  assert.equal(sanitizeWorkerDisplayName("Jan de Vries"), "Jan de Vries");
});

test("backfillWorkerProfileMasks idempotently cleans legacy waha/telegram/raw rows and leaves genuine/empty rows untouched", async () => {
  type Row = { worker_ref: string; display_name: string; masked_phone: string };
  const rows: Row[] = [
    { worker_ref: "worker:waha_01", display_name: "Worker worker", masked_phone: "+31 6 **** rker" },
    { worker_ref: "worker:tg_01", display_name: "Worker 2AB171", masked_phone: "Telegram (opaque)" },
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
            return { rows: [{ exists: true }] as never[] };
          }
          if (compiledQuery.sql.includes("from \"worker_profiles\"")) {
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
  assert.equal(first.updated, 3, "First backfill pass must clean the 3 corrupt/legacy/raw rows");
  assert.deepEqual(
    rows.map((r) => [r.worker_ref, r.display_name, r.masked_phone]),
    [
      ["worker:waha_01", "Worker", ""],
      ["worker:tg_01", "Worker", ""],
      ["worker:waha_raw", "Worker", ""],
      ["worker:phone_01", "Marek Kowalski", "+31 6 **** 4821"],
      ["worker:empty_01", "Worker", ""],
    ],
  );
  assert.equal(updates.length, 3);

  const second = await backfillWorkerProfileMasks(db as never);
  assert.equal(second.updated, 0, "Second backfill pass must be a strict idempotent no-op");
  await db.destroy();
});
