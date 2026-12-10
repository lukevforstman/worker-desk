// Test-only child-process probe for genuine OS process termination and restart
// verification (A7a restart before dispatch, and SIGKILL interruption during sending).
import { openPersistenceDatabase } from "../core/persistence/database.ts";
import { dispatchPendingReplies } from "./outbound-dispatch.ts";

const mode = process.argv[2];
const providerMsgId = process.argv[3] ?? "wamid.SYNTH-OUT-0001";

const db = openPersistenceDatabase({
  host: process.env.PROBE_PG_HOST ?? "127.0.0.1",
  port: Number(process.env.PROBE_PG_PORT),
  user: process.env.PROBE_PG_USER ?? "webhook_fixture",
  password: process.env.PROBE_PG_PASSWORD ?? "",
  database: process.env.PROBE_PG_DATABASE ?? "worker_desk_webhook",
  max: 2,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
});

const fixedNow = () => new Date("2026-12-10T12:05:00Z");

async function main() {
  if (mode === "dispatch") {
    const report = await dispatchPendingReplies(
      db,
      async () => ({ ok: true, provider_message_id: providerMsgId }),
      { now: fixedNow },
    );
    process.stdout.write(JSON.stringify(report) + "\n");
    await db.destroy();
    return;
  }

  if (mode === "hang-sending") {
    await dispatchPendingReplies(
      db,
      async () => {
        process.stdout.write("SENDING_STARTED\n");
        // Hang indefinitely until the parent terminates this OS process.
        await new Promise<never>(() => {});
        return { ok: true, provider_message_id: providerMsgId };
      },
      { now: fixedNow, maxBatch: 1 },
    );
    return;
  }

  if (mode === "recover-only") {
    const report = await dispatchPendingReplies(
      db,
      async () => {
        throw new Error("Should not resend unknown reply during recovery");
      },
      { now: fixedNow },
    );
    process.stdout.write(JSON.stringify(report) + "\n");
    await db.destroy();
    return;
  }

  throw new Error(`Unknown probe mode: ${String(mode)}`);
}

main().catch(async (err) => {
  process.stderr.write(String(err) + "\n");
  await db.destroy().catch(() => {});
  process.exit(1);
});
