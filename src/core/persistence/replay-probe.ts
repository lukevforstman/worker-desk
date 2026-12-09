import { readFileSync } from "node:fs";
import { sql } from "kysely";
import { openPersistenceDatabase } from "./database.ts";
import { persistInbound } from "./persist.ts";
import type { PersistInput } from "./persist.ts";

// Each invocation starts a fresh Node process and opens an independent pool.
const input = JSON.parse(readFileSync(0, "utf8")) as PersistInput;
const db = openPersistenceDatabase({ max: 1 });
try {
  const backend = await sql<{ pid: number }>`select pg_backend_pid() AS pid`.execute(db);
  const result = await persistInbound(db, input);
  const receipt = process.argv[2] === "--discard-receipt" ? undefined : result;
  process.stdout.write(JSON.stringify({ process: process.pid, backend: backend.rows[0]?.pid, result: receipt }));
} finally {
  await db.destroy();
}
