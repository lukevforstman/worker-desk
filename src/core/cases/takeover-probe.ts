// Test-only OS child-process probe verifying S3 takeover persistence across restart.
import { openPersistenceDatabase } from "../persistence/database.ts";

const conversationId = process.argv[2];
if (!conversationId) throw new Error("Missing conversationId");
const convId: string = conversationId;

const db = openPersistenceDatabase({
  host: process.env.PROBE_PG_HOST ?? "127.0.0.1",
  port: Number(process.env.PROBE_PG_PORT),
  user: process.env.PROBE_PG_USER ?? "s3_fixture",
  password: process.env.PROBE_PG_PASSWORD ?? "",
  database: process.env.PROBE_PG_DATABASE ?? "worker_desk_s3",
  max: 1,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
});

async function main() {
  const [conv] = await db
    .selectFrom("persistence_conversations")
    .selectAll()
    .where("conversation_id", "=", convId)
    .execute();
  const cases = await db
    .selectFrom("persistence_cases")
    .selectAll()
    .where("conversation_id", "=", convId)
    .execute();
  const replies = await db
    .selectFrom("persistence_effects")
    .selectAll()
    .where("kind", "=", "reply")
    .execute();
  const audits = await db
    .selectFrom("persistence_audit_log")
    .selectAll()
    .orderBy("at", "asc")
    .execute();

  process.stdout.write(JSON.stringify({ conv, cases, replies, audits }) + "\n");
  await db.destroy();
}

main().catch(async (err) => {
  process.stderr.write(String(err) + "\n");
  await db.destroy().catch(() => {});
  process.exit(1);
});
