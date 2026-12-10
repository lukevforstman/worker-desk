// Test-only child-process probe for genuine OS process restart verification of
// Stage 1 case lifecycle history, preserved prior resolution outcomes, and audit log.
import { openPersistenceDatabase } from "../persistence/database.ts";

const rawCaseId = process.argv[2];
if (!rawCaseId) throw new Error("Missing caseId argument");
const caseId: string = rawCaseId;

const db = openPersistenceDatabase({
  host: process.env.PROBE_PG_HOST ?? "127.0.0.1",
  port: Number(process.env.PROBE_PG_PORT),
  user: process.env.PROBE_PG_USER ?? "s2_integ_fixture",
  password: process.env.PROBE_PG_PASSWORD ?? "",
  database: process.env.PROBE_PG_DATABASE ?? "worker_desk_s2_integ",
  max: 1,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
});

async function main() {
  const [caseRow] = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("case_id", "=", caseId)
    .execute();
  const auditRows = await db
    .selectFrom("persistence_audit_log")
    .selectAll()
    .where("entity_id", "=", caseId)
    .orderBy("revision", "asc")
    .execute();
  const linkRows = await db
    .selectFrom("persistence_case_events")
    .selectAll()
    .where("case_id", "=", caseId)
    .execute();

  process.stdout.write(JSON.stringify({ caseRow, auditRows, linkRows }) + "\n");
  await db.destroy();
}

main().catch(async (err) => {
  process.stderr.write(String(err) + "\n");
  await db.destroy().catch(() => {});
  process.exit(1);
});
