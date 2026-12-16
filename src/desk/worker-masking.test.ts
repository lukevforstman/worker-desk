// Pure unit tests for Fix 1 worker masking helpers (desk-store.ts).
// Verifies zero leaks of "Worker worker", "+31 6 **** rker", "Telegram (opaque)",
// unmasked raw phones, over-exposed masked strings, and non-ASCII letter tails.
import assert from "node:assert/strict";
import test from "node:test";
import {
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

test("defaultWorkerProfile and sanitizeWorkerProfile never emit 'Worker worker', '+31 6 **** rker', or 'Telegram (opaque)'", () => {
  const fallback = defaultWorkerProfile("worker:waha_a1008eb73e7adaaafa534a0e", "staging", "en");
  assert.equal(fallback.display_name, "Worker");
  assert.equal(fallback.masked_phone, "");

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

  assert.equal(sanitizeWorkerDisplayName("Worker ··aque"), "Worker");
  assert.equal(sanitizeWorkerDisplayName("Worker ··rker"), "Worker");
  assert.equal(sanitizeWorkerDisplayName("worker:tg_e84c948d0c891cebd52ab171"), "Worker");
});
