// WO-5 real PostgreSQL integration test: proves live staging DB cards (migrations 0005-0009)
// match parseStagingCardsFromMigration0009() byte-for-byte, produce the exact closed 8-card English
// classifier list (excluding FAQ-WELCOME, draft, retired, expired, non-EN), and cover 100% of qwen-eval-rows.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql, type Kysely } from "kysely";
import {
  migrateFaqCards,
  migrateFaqCardsStagingApprovedSeed,
  migrateFaqCardsStagingSeed,
  migrateFaqCardsV2,
  openPersistenceDatabase,
  type PersistenceDatabase,
} from "../persistence/database.ts";
import { listRoutingFaqCards } from "./faq-store.ts";
import { selectEligibleClassifierCards } from "../ai/model-provider.ts";
import {
  evaluateRowFixedRulesFirst,
  loadLiveStagingEvalCards,
  parseStagingCardsFromMigration0009,
  type EvalRow,
} from "../ai/qwen-eval.ts";

let container: StartedPostgreSqlContainer | undefined;
let db: Kysely<PersistenceDatabase>;
let connectionString = "";

before(async () => {
  const externalUrl = process.env.DATABASE_URL?.trim();
  if (externalUrl) {
    connectionString = externalUrl;
  } else {
    container = await new PostgreSqlContainer("postgres:18.7-alpine").start();
    connectionString = container.getConnectionUri();
  }
  db = openPersistenceDatabase({ connectionString });
  await sql`DROP TABLE IF EXISTS faq_cards CASCADE`.execute(db);
  await migrateFaqCards(db, "up");
  await migrateFaqCardsStagingSeed(db, "up");
  await migrateFaqCardsStagingApprovedSeed(db, "up");
  await migrateFaqCardsV2(db, "up");
});

after(async () => {
  await db?.destroy();
  if (container) await container.stop();
});

test("WO-5 PG: live DB staging cards match migration-0009 parser byte-for-byte and build exact closed 8-card English classifier list", async () => {
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = connectionString;
  try {
    const { cards: fromDb } = await loadLiveStagingEvalCards("db");
    const fromDirect = await listRoutingFaqCards(db, "staging");
    const fromSql = parseStagingCardsFromMigration0009();

    assert.equal(fromDb.length, 35);
    assert.equal(fromDirect.length, 35);
    assert.equal(fromSql.length, 35);

    const normalize = (list: typeof fromDb) =>
      [...list]
        .sort((a, b) => `${a.card_id}:${a.locale}`.localeCompare(`${b.card_id}:${b.locale}`))
        .map((c) => ({
          card_id: c.card_id,
          locale: c.locale,
          version: c.version,
          intent: c.intent,
          status: c.status,
          text: c.text,
          aliases: c.aliases,
          effective_from: c.effective_from,
          review_by: c.review_by,
          synthetic: c.synthetic,
        }));

    assert.deepEqual(normalize(fromDb), normalize(fromDirect));
    assert.deepEqual(normalize(fromSql), normalize(fromDb));

    // Closed eligible English classifier card list excludes FAQ-WELCOME and non-EN cards
    const fixedNow = new Date("2026-12-26T12:00:00.000Z");
    const closed = selectEligibleClassifierCards(fromDb, { now: fixedNow, environment: "staging" });
    assert.deepEqual(
      closed.map((c) => c.card_id).sort(),
      [
        "FAQ-BSN",
        "FAQ-FIRST-DAY",
        "FAQ-HOUSING-CHECKIN",
        "FAQ-LOONHEFFINGSKORTING",
        "FAQ-PAY-DAY",
        "FAQ-PAYSLIP-LOCATION",
        "FAQ-RESERVERINGEN",
        "FAQ-VAKANTIEGELD",
      ],
    );

    // Every answer:FAQ-* expected card in qwen-eval-rows.json exists in live DB
    const evalJson = JSON.parse(
      readFileSync(new URL("../ai/qwen-eval-rows.json", import.meta.url), "utf8"),
    ) as { rows: EvalRow[] };
    const dbEnglishIds = new Set(fromDb.filter((c) => c.locale === "en" && c.status === "approved").map((c) => c.card_id));
    for (const row of evalJson.rows) {
      for (const acc of row.accept) {
        if (acc.startsWith("answer:")) {
          const cid = acc.slice("answer:".length);
          assert.equal(dbEnglishIds.has(cid), true, `Eval row ${row.id} references ${cid} missing from live DB`);
        }
      }
    }

    // Fixed-rules-first check on live DB cards: exact alias, greeting, safety, sick, non-EN, and attachment make 0 model calls
    let calls = 0;
    const spyProvider = {
      name: "pg-spy",
      async classify() {
        calls += 1;
        return null;
      },
    };
    const zeroCallIds = ["Q-01", "Q-03", "G-01", "A-01", "S-01", "NE-01", "AT-01", "B-01", "B-02", "B-03", "X-02"];
    for (const id of zeroCallIds) {
      const row = evalJson.rows.find((r) => r.id === id);
      assert.ok(row, `Missing eval row ${id}`);
      const r = await evaluateRowFixedRulesFirst(row, fromDb, spyProvider, fixedNow);
      assert.equal(r.modelCalled, false, `Row ${id} must be handled by fixed rules with 0 model calls`);
      assert.equal(row.accept.includes(r.actual), true, `Row ${id} expected ${row.accept.join("|")} got ${r.actual}`);
    }
    assert.equal(calls, 0);
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
});
