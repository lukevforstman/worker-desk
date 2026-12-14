// Approved FAQ Sync & Editor Integration Tests (real disposable PostgreSQL 18.7).
// Verifies Migration 0005 up/down/reapply + exact synthetic fixture seed parity and all required guards:
//   (a) draft card is never served
//   (b) retired card is never served
//   (c) approve without approved_by / policy_owner is rejected (no save)
//   (d) approved edit bumps version by +1 and keeps old version in history (never overwritten in place)
//   (e) seeded housing A/B conflict is flagged on first load, neither is auto-served, conflict blocks approve
//   (f) GDPR minimisation rejects synthetic BSN-like, IBAN-like, DOB, address, diagnosis, payslip doc, ID copy & sick nature/cause
//   (g) schema-invalid JSON import is rejected whole (0 partial rows)
//   (h) valid JSON import lands ONLY as draft (approved_by = null, never auto-approved, never served)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import { createDeskServer } from "../../desk/desk-server.ts";
import {
  migrateFaqCards,
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../persistence/database.ts";
import {
  FaqStoreError,
  getApprovedFaqAnswer,
  getFaqCardHistory,
  importFaqCardsJson,
  listFaqCards,
  listServableApprovedFaqs,
  updateFaqCard,
  validateFaqGdpr,
  type FaqCardContract,
} from "./faq-store.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const fixtureCards = JSON.parse(
  readFileSync(new URL("../../../fixtures/faq-cards.json", import.meta.url), "utf8"),
) as FaqCardContract[];

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class FaqStorePostgres extends PostgreSqlContainer {
  createdId?: string;
  constructor() {
    super("postgres:18.7-alpine");
    this.hostConfig.PortBindings = {
      ...this.hostConfig.PortBindings,
      "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }],
    };
    this.withTmpFs({ [dataPath]: "rw,noexec,nosuid,size=256m" }).withAutoCleanup(false).withStartupTimeout(50000);
  }
  protected async containerCreated(id: string) {
    this.createdId = id;
  }
}

async function resetDb() {
  assert.ok(db);
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await migrateTriageTaskDeskV1(db, "up");
  await migrateFaqCards(db, "up");
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new FaqStorePostgres()
    .withDatabase("worker_desk_faq_store")
    .withUsername("faq_test")
    .withPassword(randomBytes(24).toString("hex"));

  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }

  db = openPersistenceDatabase({
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 6,
  });
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable FAQ store PostgreSQL container removed.");
    }
  }
});

test("Migration 0005 up/down/reapply + exact 4-card synthetic seed parity with fixtures/faq-cards.json + housing A/B conflict flagged on first load (e)", async () => {
  assert.ok(db);
  await resetDb();

  // Reversible down -> gone -> up -> seeded cleanly
  await migrateFaqCards(db, "down");
  const afterDown = await sql<{ exists: boolean }>`
    SELECT to_regclass('public.faq_cards') IS NOT NULL AS exists
  `.execute(db);
  assert.equal(afterDown.rows[0]?.exists, false);

  await migrateFaqCards(db, "up");
  const listed = await listFaqCards(db, "local");
  assert.equal(listed.total_count, 4);
  assert.equal(listed.cards.every((c) => c.synthetic === true), true, "All seeded cards must keep synthetic=true");

  // Seed parity with fixtures/faq-cards.json (neither housing card deleted or altered)
  for (const fx of fixtureCards) {
    const match = listed.cards.find((c) => c.card_id === fx.card_id && c.locale === fx.locale);
    assert.ok(match, `Seeded card missing: ${fx.card_id} (${fx.locale})`);
    assert.equal(match.text, fx.text);
    assert.equal(match.status, fx.status);
    assert.equal(match.version, fx.version);
    assert.equal(match.intent, fx.intent);
    assert.equal(match.policy_owner, fx.policy_owner);
    assert.equal(match.approved_by, fx.approved_by);
    assert.equal(match.review_by, fx.review_by);
    assert.equal(match.fallback_queue, fx.fallback_queue);
    assert.equal(match.synthetic, true);
  }

  // (e) Exact housing A/B conflict flagged on first load; neither card auto-served
  assert.deepEqual(listed.conflicts, [
    {
      environment: "local",
      intent: "housing_checkin_time",
      locale: "en",
      card_ids: ["FAQ-HOUSING-CHECKIN-A", "FAQ-HOUSING-CHECKIN-B"],
    },
  ]);
  const cardA = listed.cards.find((c) => c.card_id === "FAQ-HOUSING-CHECKIN-A")!;
  const cardB = listed.cards.find((c) => c.card_id === "FAQ-HOUSING-CHECKIN-B")!;
  assert.equal(cardA.conflict, true);
  assert.deepEqual(cardA.conflicting_card_ids, ["FAQ-HOUSING-CHECKIN-B"]);
  assert.equal(cardB.conflict, true);
  assert.deepEqual(cardB.conflicting_card_ids, ["FAQ-HOUSING-CHECKIN-A"]);

  const serveHousing = await getApprovedFaqAnswer(db, {
    environment: "local",
    intent: "housing_checkin_time",
    locale: "en",
  });
  assert.deepEqual(serveHousing, {
    outcome: "conflict",
    card: null,
    conflicting_card_ids: ["FAQ-HOUSING-CHECKIN-A", "FAQ-HOUSING-CHECKIN-B"],
  });

  // Only the single non-conflicting approved card (FAQ-PAYSLIP-LOCATION en) is servable
  const servable = await listServableApprovedFaqs(db, "local");
  assert.deepEqual(
    servable.map((c) => `${c.card_id}:${c.locale}`),
    ["FAQ-PAYSLIP-LOCATION:en"],
  );

  // Attempting to edit & save -A as approved while -B is still approved is BLOCKED (409 faq_conflict)
  await assert.rejects(
    async () =>
      updateFaqCard(db!, {
        environment: "local",
        card_id: "FAQ-HOUSING-CHECKIN-A",
        locale: "en",
        actor: "staff-joost",
        text: "[SYNTHETIC] Attempted edit during active conflict.",
        status: "approved",
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "faq_conflict" && err.httpStatus === 409,
  );

  // Retiring -B resolves the conflict (preserving -B v1 in history), making -A servable, and blocks re-approving -B
  const retiredB = await updateFaqCard(db, {
    environment: "local",
    card_id: "FAQ-HOUSING-CHECKIN-B",
    locale: "en",
    actor: "staff-joost",
    status: "retired",
  });
  assert.equal(retiredB.version, 2);
  assert.equal(retiredB.status, "retired");
  const afterResolve = await getApprovedFaqAnswer(db, {
    environment: "local",
    intent: "housing_checkin_time",
    locale: "en",
  });
  assert.equal(afterResolve.outcome, "served");
  assert.equal(afterResolve.card?.card_id, "FAQ-HOUSING-CHECKIN-A");
  await assert.rejects(
    async () =>
      updateFaqCard(db!, {
        environment: "local",
        card_id: "FAQ-HOUSING-CHECKIN-B",
        locale: "en",
        actor: "staff-joost",
        status: "approved",
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: "SYNTH-OWNER-OPS",
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "faq_conflict" && err.httpStatus === 409,
  );
});

test("Approved-only serving (a, b), approval owner guard (c), and version bump preserving history (d)", async () => {
  assert.ok(db);
  await resetDb();

  // (a) Draft card (FAQ-PAYSLIP-LOCATION lv) is NEVER served
  const serveDraft = await getApprovedFaqAnswer(db, {
    environment: "local",
    intent: "payslip_location",
    locale: "lv",
  });
  assert.deepEqual(serveDraft, { outcome: "none", card: null });

  // (c) Approving without approved_by or without policy_owner is rejected with no save
  await assert.rejects(
    async () =>
      updateFaqCard(db!, {
        environment: "local",
        card_id: "FAQ-PAYSLIP-LOCATION",
        locale: "lv",
        actor: "staff-joost",
        status: "approved",
        policy_owner: "SYNTH-OWNER-PAYROLL",
        approved_by: null,
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "approval_metadata_required" && err.httpStatus === 400,
  );
  await assert.rejects(
    async () =>
      updateFaqCard(db!, {
        environment: "local",
        card_id: "FAQ-PAYSLIP-LOCATION",
        locale: "lv",
        actor: "staff-joost",
        status: "approved",
        policy_owner: "   ",
        approved_by: "SYNTH-APPROVER",
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "approval_metadata_required" && err.httpStatus === 400,
  );
  // Confirm draft card was NOT modified after rejected approvals
  const lvHistAfterReject = await getFaqCardHistory(db, {
    environment: "local",
    card_id: "FAQ-PAYSLIP-LOCATION",
    locale: "lv",
  });
  assert.equal(lvHistAfterReject.length, 1);
  assert.equal(lvHistAfterReject[0]?.status, "draft");

  // Approve draft -> approved with BOTH policy_owner and approved_by set -> version bumps v1 -> v2, v1 preserved
  const approvedLv = await updateFaqCard(db, {
    environment: "local",
    card_id: "FAQ-PAYSLIP-LOCATION",
    locale: "lv",
    actor: "staff-joost",
    text: "[SYNTHETIC] Algas lapina ir pieejama darbinieku portala.",
    status: "approved",
    policy_owner: "SYNTH-OWNER-PAYROLL",
    approved_by: "SYNTH-OWNER-PAYROLL",
  });
  assert.equal(approvedLv.version, 2);
  assert.equal(approvedLv.status, "approved");

  // (d) Approved edit on FAQ-PAYSLIP-LOCATION (en) bumps version v1 -> v2 and keeps v1 intact in history
  const originalEnText = fixtureCards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "en")!.text;
  const editedEn = await updateFaqCard(db, {
    environment: "local",
    card_id: "FAQ-PAYSLIP-LOCATION",
    locale: "en",
    actor: "staff-joost",
    text: "[SYNTHETIC v2] Payslips are in the worker portal under Documents. Reply HELP for support.",
    status: "approved",
  });
  assert.equal(editedEn.version, 2);
  const enHistory = await getFaqCardHistory(db, {
    environment: "local",
    card_id: "FAQ-PAYSLIP-LOCATION",
    locale: "en",
  });
  assert.equal(enHistory.length, 2);
  assert.equal(enHistory[0]?.version, 2);
  assert.equal(enHistory[0]?.is_current, true);
  assert.equal(enHistory[1]?.version, 1);
  assert.equal(enHistory[1]?.is_current, false);
  assert.equal(enHistory[1]?.text, originalEnText, "Old v1 text must NEVER be overwritten in place");

  // (b) Retiring an approved card bumps version and stops serving it completely
  const retiredEn = await updateFaqCard(db, {
    environment: "local",
    card_id: "FAQ-PAYSLIP-LOCATION",
    locale: "en",
    actor: "staff-joost",
    status: "retired",
  });
  assert.equal(retiredEn.version, 3);
  assert.equal(retiredEn.status, "retired");
  const serveRetired = await getApprovedFaqAnswer(db, {
    environment: "local",
    intent: "payslip_location",
    locale: "en",
  });
  assert.deepEqual(serveRetired, { outcome: "none", card: null });
  const servableAfterRetire = await listServableApprovedFaqs(db, "local");
  assert.equal(
    servableAfterRetire.some((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "en"),
    false,
    "Retired card must never appear in servable approved answers",
  );
});

test("GDPR minimisation guard rejects impossible BSN/IBAN/DOB placeholders, exact address, diagnosis, payslip doc, ID copy & sick nature/cause (f)", async () => {
  assert.ok(db);
  await resetDb();

  const checksumInvalidNineDigits = "9".repeat(8) + "1";
  const forbiddenSamples: Array<[string, string]> = [
    ["BSN-like placeholder", "[SYNTHETIC] Please send INVALID-BSN to payroll."],
    ["BSN-like 9 digits (runtime checksum-invalid)", `[SYNTHETIC] Please send ${checksumInvalidNineDigits} to payroll.`],
    ["BSN keyword", "[SYNTHETIC] Reply with your BSN number here."],
    ["IBAN-like impossible placeholder", "[SYNTHETIC] Transfer to XX00INVALID directly."],
    ["IBAN keyword", "[SYNTHETIC] Send your IBAN in WhatsApp chat."],
    ["DOB reference", "[SYNTHETIC] Reply with your date of birth to confirm."],
    ["DOB impossible 19xx pattern", "[SYNTHETIC] Placeholder 1900-13-99 rejected."],
    ["Exact address postcode", "[SYNTHETIC] Meet at 1234 AB office."],
    ["Exact street address", "[SYNTHETIC] Go to Teststraat 42 right away."],
    ["Medical diagnosis", "[SYNTHETIC] Tell us your diagnosis before calling sick."],
    ["Payslip document upload", "[SYNTHETIC] Please upload your payslip document in chat."],
    ["ID copy reference", "[SYNTHETIC] Send a passport copy on WhatsApp."],
  ];

  for (const [label, badText] of forbiddenSamples) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: badText,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
      `Expected GDPR rejection for [${label}]`,
    );
  }

  // Sick card (SUP-04) must also reject nature/cause wording
  await importFaqCardsJson(db, {
    environment: "local",
    actor: "staff-joost",
    rawJson: [
      {
        card_id: "FAQ-SICK-REPORTING",
        sup_id: "SUP-04",
        intent: "sick_report_steps",
        version: 1,
        locale: "en",
        status: "draft",
        environment: "local",
        text: "[SYNTHETIC] Report absence before your shift starts so planning can arrange cover.",
        aliases: ["how do i call in sick"],
        policy_owner: "SYNTH-OWNER-OPS",
        approved_by: null,
        source_ref: "notion:03#SUP-04 (synthetic)",
        effective_from: "2026-12-08",
        review_by: "2027-03-08",
        fallback_queue: "operations",
        synthetic: true,
      },
    ],
  });
  await assert.rejects(
    async () =>
      updateFaqCard(db!, {
        environment: "local",
        card_id: "FAQ-SICK-REPORTING",
        locale: "en",
        actor: "staff-joost",
        text: "[SYNTHETIC] Please explain why are you sick and the cause of sickness.",
        status: "draft",
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
  );

  // Verify lv card text remained untouched after all rejected GDPR saves
  const lv = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv");
  assert.equal(lv?.text, "[SYNTHETIC DRAFT] Latvian wording not approved.");
});

test("Codex probe 1: post-1999 DOB rejected 400 with no write", async () => {
  assert.ok(db);
  await resetDb();
  const beforeCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  for (const sample of [
    "[SYNTHETIC] Impossible post-1999 ISO date 2005-13-99.",
    "[SYNTHETIC] Impossible post-1999 hyphen date 99-13-2005.",
    "[SYNTHETIC] Impossible post-1999 slash date 99/13/2005.",
    "[SYNTHETIC] Impossible post-1999 dot date 99.13.2005.",
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }
  const afterCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
  assert.equal(afterCard.version, beforeCard.version);
});

test("Codex probe 2: number-first address rejected 400 with no write", async () => {
  assert.ok(db);
  await resetDb();
  const beforeCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  for (const sample of [
    "[SYNTHETIC] Collect keys at 42 Teststraat.",
    "[SYNTHETIC] Visit 42 Example Street for badge pickup.",
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }
  const afterCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
});

test("Codex probe 3: named diagnosis rejected 400 with no write", async () => {
  assert.ok(db);
  await resetDb();
  const beforeCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  for (const sample of [
    "[SYNTHETIC] Do not message I have appendicitis here.",
    "[SYNTHETIC] Worker diagnosed with sciatica.",
    "[SYNTHETIC] Reply if suffering from vertigo.",
    "[SYNTHETIC] Note when I suffer from tinnitus.",
    "[SYNTHETIC] Meld niet: ik heb last van een hernia.",
    "[SYNTHETIC] Gediagnosticeerd met longontsteking.",
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }
  const afterCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
});

test("Codex probe 4: payslip photo request rejected 400 with no write", async () => {
  assert.ok(db);
  await resetDb();
  const beforeCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  for (const sample of [
    "[SYNTHETIC] Reply with a photo of your payslip.",
    "[SYNTHETIC] Send a picture of your payslip so we can check.",
    "[SYNTHETIC] Stuur een foto van je loonstrook in deze chat.",
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }
  const afterCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
});

test("Codex probe 5: ID photo request rejected 400 with no write", async () => {
  assert.ok(db);
  await resetDb();
  const beforeCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  for (const sample of [
    "[SYNTHETIC] Reply with a photo of your passport.",
    "[SYNTHETIC] Please send a picture of your ID to verify.",
    "[SYNTHETIC] Upload a scan of your identity document here.",
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }
  const afterCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
});

test("Codex probe 6: sick-cause request on a non-sick card rejected 400 with no write", async () => {
  assert.ok(db);
  await resetDb();
  // FAQ-PAYSLIP-LOCATION (SUP-01, payslip_location) is NOT a sick card — rule must still reject!
  const beforeCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  for (const sample of [
    "[SYNTHETIC] Tell us what made you unwell before we process payroll.",
    "[SYNTHETIC] Please describe what is wrong with you.",
    "[SYNTHETIC] Explain why are you sick in this message.",
    "[SYNTHETIC] State what illness do you have.",
    "[SYNTHETIC] Geef de oorzaak van de ziekte en wat heb je door.",
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }
  const afterCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
});

test("Codex probe 7: BSN-shaped policy_owner (plus approved_by, intent, card_id) rejected 400 with no write on save and import", async () => {
  assert.ok(db);
  await resetDb();
  const beforeCard = (await listFaqCards(db, "local")).cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  const checksumInvalidNineDigits = "9".repeat(8) + "1";

  // Reject BSN placeholder, number-shaped owner, and IBAN placeholder in policy_owner & approved_by on save
  for (const badOwner of ["INVALID-BSN", checksumInvalidNineDigits, "999999", "XX00INVALID"]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          policy_owner: badOwner,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
      `Expected policy_owner rejection for [${badOwner}]`,
    );
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          approved_by: badOwner,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
      `Expected approved_by rejection for [${badOwner}]`,
    );
  }

  // Reject GDPR violations in policy_owner, intent, and card_id on import too (whole-file reject, 0 rows)
  const baseImportCard: FaqCardContract = {
    card_id: "FAQ-IMPORT-PROBE",
    sup_id: "SUP-01",
    intent: "portal_login_help",
    version: 1,
    locale: "en",
    status: "draft",
    environment: "local",
    text: "[SYNTHETIC] Use the worker portal link to reset your password.",
    aliases: ["reset portal login"],
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: null,
    source_ref: "notion:export#probe (synthetic)",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    fallback_queue: "operations",
    synthetic: true,
  };
  for (const mutated of [
    { ...baseImportCard, policy_owner: "INVALID-BSN" },
    { ...baseImportCard, intent: "collect_iban_details" },
    { ...baseImportCard, card_id: "FAQ-BSN-UPLOAD" },
  ]) {
    await assert.rejects(
      async () =>
        importFaqCardsJson(db!, {
          environment: "local",
          actor: "staff-joost",
          rawJson: JSON.stringify([mutated]),
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }

  const listed = await listFaqCards(db, "local");
  const afterCard = listed.cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.policy_owner, beforeCard.policy_owner);
  assert.equal(afterCard.approved_by, beforeCard.approved_by);
  assert.equal(listed.total_count, 4, "Rejected imports must write zero rows");
});

test("Manual JSON import (Notion sync v1): rejects invalid file whole (g) and imports valid file ONLY as draft (h) + Staff Desk HTTP routes", async () => {
  assert.ok(db);
  await resetDb();

  const validCardA: FaqCardContract = {
    card_id: "FAQ-SHIFT-SCHEDULE",
    sup_id: "SUP-03",
    intent: "shift_schedule_lookup",
    version: 1,
    locale: "en",
    status: "approved", // Deliberately marked approved in JSON — MUST be forced to draft on import!
    environment: "local",
    text: "[SYNTHETIC] Shift schedules are published weekly in the planning portal.",
    aliases: ["where is my schedule"],
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: "SYNTH-OWNER-OPS",
    source_ref: "notion:export#SUP-03 (synthetic)",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    fallback_queue: "operations",
    synthetic: true,
  };

  // (g) Whole-file rejection when ANY card fails frozen contracts/faq-card.schema.json
  const brokenCard = { ...validCardA, card_id: "not-a-valid-card-id" };
  await assert.rejects(
    async () =>
      importFaqCardsJson(db!, {
        environment: "local",
        actor: "staff-joost",
        rawJson: JSON.stringify([validCardA, brokenCard]),
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "import_validation_failed" && err.httpStatus === 400,
  );
  // Zero partial rows: validCardA must NOT have been inserted
  const afterBadImport = await listFaqCards(db, "local");
  assert.equal(afterBadImport.cards.some((c) => c.card_id === "FAQ-SHIFT-SCHEDULE"), false);

  // (h) Valid JSON import lands ONLY as draft (approved_by = null, never auto-approved, never served)
  const server = createDeskServer({ db, environment: "local", inboxId: "synthetic-inbox-one" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // Unauthenticated request rejected 401
    const unauth = await fetch(`${baseUrl}/api/faqs`);
    assert.equal(unauth.status, 401);

    // Login as joost
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    // Import via HTTP POST /api/faqs/import
    const impRes = await fetch(`${baseUrl}/api/faqs/import`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ raw_json: JSON.stringify([validCardA]) }),
    });
    assert.equal(impRes.status, 200);
    const impJson = (await impRes.json()) as { ok: boolean; count: number; imported: FaqCardContract[] };
    assert.equal(impJson.ok, true);
    assert.equal(impJson.count, 1);
    assert.equal(impJson.imported[0]?.status, "draft", "Imported card MUST land as draft");
    assert.equal(impJson.imported[0]?.approved_by, null, "Imported card MUST clear approved_by");

    // Verify imported draft card is NEVER served via /api/faqs/serve
    const serveRes = await fetch(`${baseUrl}/api/faqs/serve?intent=shift_schedule_lookup&locale=en`, {
      headers: { cookie },
    });
    assert.equal(serveRes.status, 200);
    assert.deepEqual(await serveRes.json(), { outcome: "none", card: null });

    // Verify GET /api/faqs flags housing A/B conflict over HTTP
    const listRes = await fetch(`${baseUrl}/api/faqs`, { headers: { cookie } });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { conflicts: Array<{ intent: string; card_ids: string[] }> };
    assert.equal(listJson.conflicts.length, 1);
    assert.deepEqual(listJson.conflicts[0]?.card_ids, ["FAQ-HOUSING-CHECKIN-A", "FAQ-HOUSING-CHECKIN-B"]);

    // Verify PUT /api/faqs rejects approval without approved_by over HTTP (400)
    const badApprove = await fetch(`${baseUrl}/api/faqs/FAQ-SHIFT-SCHEDULE/en`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "approved", policy_owner: "SYNTH-OWNER-OPS", approved_by: null }),
    });
    assert.equal(badApprove.status, 400);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

function toFullWidthAscii(ascii: string): string {
  return [...ascii]
    .map((ch) => {
      const code = ch.charCodeAt(0);
      if (code === 0x20) return "\u3000";
      if (code >= 0x21 && code <= 0x7e) return String.fromCharCode(code + 0xfee0);
      return ch;
    })
    .join("");
}

test("Codex Round 2 Blocker 1: PUT /api/faqs rejects BSN-shaped or schema-invalid intent and card_id with 400 and zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const server = createDeskServer({ db, environment: "local", inboxId: "synthetic-inbox-one" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    const beforeCard = (await listFaqCards(db, "local")).cards.find(
      (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
    )!;
    const checksumInvalidNineDigits = "9".repeat(8) + "1";

    const invalidPayloads: Array<[string, Record<string, unknown>, string]> = [
      ["BSN keyword in intent", { intent: "collect_invalid_bsn", text: "[SYNTHETIC] Must not save 1" }, "gdpr_violation"],
      ["BSN-shaped digits in intent", { intent: checksumInvalidNineDigits, text: "[SYNTHETIC] Must not save 2" }, "gdpr_violation"],
      ["empty intent", { intent: "   ", text: "[SYNTHETIC] Must not save 3" }, "invalid_intent"],
      ["BSN keyword in card_id", { card_id: "FAQ-INVALID-BSN", text: "[SYNTHETIC] Must not save 4" }, "gdpr_violation"],
      ["BSN-shaped digits in card_id", { card_id: checksumInvalidNineDigits, text: "[SYNTHETIC] Must not save 5" }, "gdpr_violation"],
      ["schema-invalid card_id", { card_id: "not_a_valid_card", text: "[SYNTHETIC] Must not save 6" }, "invalid_card_id"],
      ["mismatched card_id", { card_id: "FAQ-OTHER-CARD", text: "[SYNTHETIC] Must not save 7" }, "invalid_card_id"],
    ];

    for (const [label, body, expectedCode] of invalidPayloads) {
      const res = await fetch(`${baseUrl}/api/faqs/FAQ-PAYSLIP-LOCATION/lv`, {
        method: "PUT",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `Expected 400 for [${label}]`);
      const json = (await res.json()) as { error: string };
      assert.equal(json.error, expectedCode, `Unexpected error code for [${label}]`);
    }

    const afterCard = (await listFaqCards(db, "local")).cards.find(
      (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
    )!;
    assert.equal(afterCard.text, beforeCard.text, "Stored text must remain unchanged after rejected PUTs");
    assert.equal(afterCard.intent, beforeCard.intent);
    assert.equal(afterCard.version, beforeCard.version);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Codex Round 2 Blocker 2: full-width digits and letters in alias/text/owner rejected 400 after NFKC normalisation, zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const beforeCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  const fullWidthInvalidNineDigits = toFullWidthAscii("9".repeat(8) + "1");
  const fullWidthInvalidIban = toFullWidthAscii("XX00INVALID");
  const fullWidthBsnKeyword = toFullWidthAscii("BSN");

  // Full-width BSN-shaped digits and full-width IBAN/BSN placeholders in aliases
  for (const badAlias of [
    `send ${fullWidthInvalidNineDigits}`,
    `account ${fullWidthInvalidIban}`,
    `share ${fullWidthBsnKeyword}`,
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          aliases: [badAlias],
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }

  // Full-width number-shaped policy_owner
  await assert.rejects(
    async () =>
      updateFaqCard(db!, {
        environment: "local",
        card_id: "FAQ-PAYSLIP-LOCATION",
        locale: "lv",
        actor: "staff-joost",
        policy_owner: toFullWidthAscii("999999"),
        status: "draft",
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
  );

  const afterCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  assert.deepEqual(afterCard.aliases, beforeCard.aliases);
  assert.equal(afterCard.policy_owner, beforeCard.policy_owner);
  assert.equal(afterCard.text, beforeCard.text);
});

test("Codex Round 2 Blocker 3: multiline payslip, ID, diagnosis, and sick-cause requests rejected 400 with zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const beforeCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;

  for (const sample of [
    "[SYNTHETIC] Please send a photo\nof your payslip.",
    "[SYNTHETIC] Stuur een foto\r\nvan je loonstrook.",
    "[SYNTHETIC] Please send a picture\nof your ID.",
    "[SYNTHETIC] Reply with a photo\nof your passport.",
    "[SYNTHETIC] Worker wrote I have\nappendicitis.",
    "[SYNTHETIC] Tell us what made you\nunwell.",
  ]) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
    );
  }

  const afterCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  assert.equal(afterCard.text, beforeCard.text);
  assert.equal(afterCard.version, beforeCard.version);
});

test("Codex Round 2 Blocker 4: import batch with DOB-shaped source_ref rejects whole batch 400 gdpr_violation, zero rows written for both cards", async () => {
  assert.ok(db);
  await resetDb();

  const validCompanion: FaqCardContract = {
    card_id: "FAQ-VALID-COMPANION",
    sup_id: "SUP-03",
    intent: "shift_times_check",
    version: 1,
    locale: "en",
    status: "draft",
    environment: "local",
    text: "[SYNTHETIC] Check your weekly shift times in the worker portal.",
    aliases: ["when is my shift"],
    policy_owner: "SYNTH-OWNER-OPS",
    approved_by: null,
    source_ref: "notion:03#SUP-03 (synthetic)",
    effective_from: "2026-12-08",
    review_by: "2027-03-08",
    fallback_queue: "operations",
    synthetic: true,
  };

  const badSourceRefCard: FaqCardContract = {
    ...validCompanion,
    card_id: "FAQ-BAD-SOURCEREF",
    intent: "shift_location_check",
    source_ref: "notion:03#2005-13-99",
  };

  await assert.rejects(
    async () =>
      importFaqCardsJson(db!, {
        environment: "local",
        actor: "staff-joost",
        rawJson: JSON.stringify([validCompanion, badSourceRefCard]),
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
  );

  // Also test full-width impossible DOB in source_ref
  await assert.rejects(
    async () =>
      importFaqCardsJson(db!, {
        environment: "local",
        actor: "staff-joost",
        rawJson: JSON.stringify([
          validCompanion,
          { ...badSourceRefCard, source_ref: `notion:03#${toFullWidthAscii("2005-13-99")}` },
        ]),
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
  );

  // Verify ZERO rows written for BOTH the valid companion card and the failing card
  const listed = await listFaqCards(db, "local");
  assert.equal(listed.total_count, 4);
  assert.equal(listed.cards.some((c) => c.card_id === "FAQ-VALID-COMPANION"), false);
  assert.equal(listed.cards.some((c) => c.card_id === "FAQ-BAD-SOURCEREF"), false);
});

function toScriptDigits(asciiDigits: string, zeroCodePoint: number): string {
  return [...asciiDigits]
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x30 && code <= 0x39 ? String.fromCodePoint(zeroCodePoint + (code - 0x30)) : ch;
    })
    .join("");
}

test("Codex Round 3 Blocker 1: Arabic-Indic, Extended Arabic-Indic, Devanagari, and Thai BSN-shaped digits rejected 400 with zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const beforeCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  const invalidDigits = "9".repeat(8) + "1";
  const scriptSamples: Array<[string, string]> = [
    ["Arabic-Indic U+0660", toScriptDigits(invalidDigits, 0x0660)],
    ["Extended Arabic-Indic U+06F0", toScriptDigits(invalidDigits, 0x06f0)],
    ["Devanagari U+0966", toScriptDigits(invalidDigits, 0x0966)],
    ["Thai U+0E50", toScriptDigits(invalidDigits, 0x0e50)],
  ];

  for (const [label, encodedDigits] of scriptSamples) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: `[SYNTHETIC] Reply with ${encodedDigits} to payroll.`,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
      `Expected 400 gdpr_violation in text for [${label}]`,
    );
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          policy_owner: encodedDigits,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
      `Expected 400 gdpr_violation in policy_owner for [${label}]`,
    );
  }

  // Also prove Arabic-Indic digits in source_ref reject import batch cleanly with zero writes
  await assert.rejects(
    async () =>
      importFaqCardsJson(db!, {
        environment: "local",
        actor: "staff-joost",
        rawJson: JSON.stringify([
          {
            card_id: "FAQ-ND-IMPORT",
            sup_id: "SUP-01",
            intent: "portal_help",
            version: 1,
            locale: "en",
            status: "draft",
            environment: "local",
            text: "[SYNTHETIC] Portal login guidance.",
            aliases: ["portal help"],
            policy_owner: "SYNTH-OWNER-OPS",
            approved_by: null,
            source_ref: `notion:03#${toScriptDigits(invalidDigits, 0x0660)}`,
            effective_from: "2026-12-08",
            review_by: "2027-03-08",
            fallback_queue: "operations",
            synthetic: true,
          },
        ]),
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
  );

  const listed = await listFaqCards(db, "local");
  const afterCard = listed.cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
  assert.equal(afterCard.policy_owner, beforeCard.policy_owner);
  assert.equal(listed.total_count, 4);
});

test("Codex Round 3 Blocker 2: spelled-out month birth dates in EN and NL rejected 400 with zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const beforeCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  const day = String(10 + 2);
  const year = String(2000 + 5);
  const oldYear = String(1900 + 88);
  const arabicDay = toScriptDigits(day, 0x0660);
  const arabicYear = toScriptDigits(year, 0x0660);

  const spelledMonthSamples: Array<[string, string]> = [
    ["EN Day Month Year", `[SYNTHETIC] Verify ${day} January ${year} in profile.`],
    ["EN Month Day, Year", `[SYNTHETIC] Verify January ${day}, ${year} in profile.`],
    ["EN abbreviated month + born", `[SYNTHETIC] Worker born ${day} Jan ${oldYear}.`],
    ["EN born on Month Day, Year", `[SYNTHETIC] Worker born on October ${day}, ${year}.`],
    ["NL Day Month Year", `[SYNTHETIC] Controleer ${day} januari ${year} in het portaal.`],
    ["NL abbreviated mrt", `[SYNTHETIC] Bevestig ${day} mrt ${year} voor toegang.`],
    ["NL abbreviated okt + geboren op", `[SYNTHETIC] Medewerker geboren op ${day} okt ${oldYear}.`],
    ["Arabic-Indic digits + NL month", `[SYNTHETIC] Datum ${arabicDay} januari ${arabicYear}.`],
  ];

  for (const [label, sample] of spelledMonthSamples) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
      `Expected 400 gdpr_violation for [${label}]`,
    );
  }

  // Also reject spelled-out month DOB in imported source_ref with zero writes
  await assert.rejects(
    async () =>
      importFaqCardsJson(db!, {
        environment: "local",
        actor: "staff-joost",
        rawJson: JSON.stringify([
          {
            card_id: "FAQ-MONTH-DOB-IMPORT",
            sup_id: "SUP-01",
            intent: "portal_help",
            version: 1,
            locale: "en",
            status: "draft",
            environment: "local",
            text: "[SYNTHETIC] Portal login guidance.",
            aliases: ["portal help"],
            policy_owner: "SYNTH-OWNER-OPS",
            approved_by: null,
            source_ref: `notion:03#${day} januari ${year}`,
            effective_from: "2026-12-08",
            review_by: "2027-03-08",
            fallback_queue: "operations",
            synthetic: true,
          },
        ]),
      }),
    (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
  );

  const listed = await listFaqCards(db, "local");
  const afterCard = listed.cards.find((c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv")!;
  assert.equal(afterCard.text, beforeCard.text);
  assert.equal(afterCard.version, beforeCard.version);
  assert.equal(listed.total_count, 4);
});

test("Codex Residual 1 probe: ordinal dates with no label (e.g. Nth of Month YYYY, EN/NL) rejected 400 with zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const beforeCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  const y90 = String(1900 + 90);
  const y01 = String(2000 + 1);
  const y85 = String(1900 + 85);
  const y99 = String(1900 + 99);
  const y95 = String(1900 + 95);

  const ordinalSamples: Array<[string, string]> = [
    ["3rd of October YYYY", `[SYNTHETIC] Reference 3rd of October ${y90}.`],
    ["1st of January YYYY", `[SYNTHETIC] Reference 1st of January ${y01}.`],
    ["22nd of May, YYYY", `[SYNTHETIC] Reference 22nd of May, ${y85}.`],
    ["31st of December YYYY", `[SYNTHETIC] Reference 31st of December ${y99}.`],
    ["4th of juli YYYY", `[SYNTHETIC] Referentie 4th of juli ${y95}.`],
    ["NL 3e van oktober YYYY", `[SYNTHETIC] Referentie 3e van oktober ${y90}.`],
    ["EN October the 3rd, YYYY", `[SYNTHETIC] Reference October the 3rd, ${y90}.`],
  ];

  for (const [label, sample] of ordinalSamples) {
    await assert.rejects(
      async () =>
        updateFaqCard(db!, {
          environment: "local",
          card_id: "FAQ-PAYSLIP-LOCATION",
          locale: "lv",
          actor: "staff-joost",
          text: sample,
          status: "draft",
        }),
      (err: unknown) => err instanceof FaqStoreError && err.code === "gdpr_violation" && err.httpStatus === 400,
      `Expected 400 gdpr_violation for [${label}]`,
    );
  }

  const afterCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  assert.equal(afterCard.text, beforeCard.text);
  assert.equal(afterCard.version, beforeCard.version);
});

test("Codex Residual 2 probe: prohibited value in locale field rejected 400 gdpr_violation in validateFaqGdpr and PUT /api/faqs with zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const beforeCard = (await listFaqCards(db, "local")).cards.find(
    (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
  )!;
  const bsnPlaceholder = "9".repeat(9);
  const arabicBsnPlaceholder = toScriptDigits(bsnPlaceholder, 0x0660);

  // 1. Direct validateFaqGdpr rejects prohibited values in locale with field === "locale"
  for (const badLocale of [bsnPlaceholder, arabicBsnPlaceholder, `3rd of October ${1900 + 90}`, "diagnosis"]) {
    assert.throws(
      () =>
        validateFaqGdpr({
          card_id: "FAQ-LOCALE-CHECK",
          sup_id: "SUP-01",
          intent: "payslip_location",
          locale: badLocale,
          text: "[SYNTHETIC] Safe portal help.",
        }),
      (err: unknown) =>
        err instanceof FaqStoreError &&
        err.code === "gdpr_violation" &&
        err.httpStatus === 400 &&
        err.details?.field === "locale",
    );
  }

  // 2. HTTP PUT /api/faqs/:cardId/:locale rejects prohibited locale in request body with 400 and zero writes
  const server = createDeskServer({ db, environment: "local", inboxId: "synthetic-inbox-one" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    const putRes = await fetch(`${baseUrl}/api/faqs/FAQ-PAYSLIP-LOCATION/lv`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        locale: bsnPlaceholder,
        text: "[SYNTHETIC] Should NOT be saved when locale violates GDPR.",
        status: "draft",
      }),
    });
    assert.equal(putRes.status, 400);
    const putJson = (await putRes.json()) as { error: string; field?: string };
    assert.equal(putJson.error, "gdpr_violation");
    assert.equal(putJson.field, "locale");

    const afterCard = (await listFaqCards(db, "local")).cards.find(
      (c) => c.card_id === "FAQ-PAYSLIP-LOCATION" && c.locale === "lv",
    )!;
    assert.equal(afterCard.text, beforeCard.text);
    assert.equal(afterCard.version, beforeCard.version);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("Codex pre-lookup GDPR & no-echo probe: PUT unknown BSN-shaped locale/cardId rejects 400 gdpr_violation before DB read with zero echo and zero writes", async () => {
  assert.ok(db);
  await resetDb();

  const bsnPlaceholder = "9".repeat(9);
  const beforeList = await listFaqCards(db, "local");

  // 1. Direct pre-lookup proof: db MUST NOT be touched at all before GDPR rejects URL :locale or :cardId
  let dbTouched = false;
  const poisonDb = new Proxy(
    {},
    {
      get() {
        dbTouched = true;
        throw new Error("DB must not be queried before GDPR guard runs");
      },
    },
  ) as unknown as NonNullable<typeof db>;

  await assert.rejects(
    async () =>
      updateFaqCard(poisonDb, {
        environment: "local",
        card_id: "FAQ-PAYSLIP-LOCATION",
        locale: bsnPlaceholder,
        actor: "staff-joost",
        text: "[SYNTHETIC] Safe text.",
        status: "draft",
      }),
    (err: unknown) =>
      err instanceof FaqStoreError &&
      err.code === "gdpr_violation" &&
      err.httpStatus === 400 &&
      err.details?.field === "locale" &&
      !err.message.includes(bsnPlaceholder),
  );
  assert.equal(dbTouched, false, "updateFaqCard must reject prohibited URL :locale before any DB read");

  // 2. HTTP PUT /api/faqs/:cardId/:locale with unknown BSN-shaped :locale and :cardId -> 400 gdpr_violation, zero echo, zero writes
  const server = createDeskServer({ db, environment: "local", inboxId: "synthetic-inbox-one" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "joost", password: "joost" }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    // Unknown locale with BSN-shaped value
    const putBadLocale = await fetch(`${baseUrl}/api/faqs/FAQ-PAYSLIP-LOCATION/${bsnPlaceholder}`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ text: "[SYNTHETIC] Should never write.", status: "draft" }),
    });
    assert.equal(putBadLocale.status, 400);
    const badLocaleRaw = await putBadLocale.text();
    assert.equal(badLocaleRaw.includes(bsnPlaceholder), false, "400 gdpr_violation response must NEVER echo the prohibited locale value");
    const badLocaleJson = JSON.parse(badLocaleRaw) as { error: string; field?: string };
    assert.equal(badLocaleJson.error, "gdpr_violation");
    assert.equal(badLocaleJson.field, "locale");

    // Unknown card_id with BSN-shaped value
    const badCardId = `FAQ-${bsnPlaceholder}`;
    const putBadCardId = await fetch(`${baseUrl}/api/faqs/${badCardId}/en`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ text: "[SYNTHETIC] Should never write.", status: "draft" }),
    });
    assert.equal(putBadCardId.status, 400);
    const badCardIdRaw = await putBadCardId.text();
    assert.equal(badCardIdRaw.includes(bsnPlaceholder), false, "400 gdpr_violation response must NEVER echo the prohibited card_id value");
    const badCardIdJson = JSON.parse(badCardIdRaw) as { error: string; field?: string };
    assert.equal(badCardIdJson.error, "gdpr_violation");
    assert.equal(badCardIdJson.field, "card_id");

    // Clean unknown locale -> 404 not_found without echoing URL parameters
    const putMissing = await fetch(`${baseUrl}/api/faqs/FAQ-PAYSLIP-LOCATION/zz`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ text: "[SYNTHETIC] Missing card.", status: "draft" }),
    });
    assert.equal(putMissing.status, 404);
    const missingRaw = await putMissing.text();
    assert.equal(missingRaw.includes("FAQ-PAYSLIP-LOCATION"), false, "404 response must not echo raw URL card_id");
    assert.equal(missingRaw.includes("(zz)"), false, "404 response must not echo raw URL locale");

    // POST /api/faqs/import duplicate cards with prohibited locale -> 400 gdpr_violation, zero echo of prohibited value, zero writes
    const dupCard: FaqCardContract = {
      card_id: "FAQ-DUP-ECHO-PROBE",
      sup_id: "SUP-01",
      intent: "portal_help",
      version: 1,
      locale: bsnPlaceholder,
      status: "draft",
      environment: "local",
      text: "[SYNTHETIC] Portal guidance.",
      aliases: ["portal help"],
      policy_owner: "SYNTH-OWNER-OPS",
      approved_by: null,
      source_ref: "notion:export#dup-probe",
      effective_from: "2026-12-08",
      review_by: "2027-03-08",
      fallback_queue: "operations",
      synthetic: true,
    };
    const impRes = await fetch(`${baseUrl}/api/faqs/import`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw_json: JSON.stringify([dupCard, dupCard]) }),
    });
    assert.equal(impRes.status, 400);
    const impRaw = await impRes.text();
    assert.equal(impRaw.includes(bsnPlaceholder), false, "Import 400 response must NEVER echo prohibited locale/card_id");
    const impJson = JSON.parse(impRaw) as { error: string };
    assert.equal(impJson.error, "gdpr_violation");

    // Verify zero writes to DB
    const afterList = await listFaqCards(db, "local");
    assert.equal(afterList.total_count, beforeList.total_count);
    assert.deepEqual(
      afterList.cards.map((c) => [c.card_id, c.locale, c.version, c.text]),
      beforeList.cards.map((c) => [c.card_id, c.locale, c.version, c.text]),
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
