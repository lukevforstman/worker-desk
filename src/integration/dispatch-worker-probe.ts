// Test-only child-process probe for genuine OS process termination and restart
// verification (A7a intake-process kill before dispatch, and SIGKILL during sending).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { config as adapterConfig } from "../adapter/meta/test-support.ts";
import { openPersistenceDatabase } from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createWebhookHttpServer } from "./http-webhook.ts";
import { createIntegratedMetaIngress } from "./inbound-pipeline.ts";
import { dispatchPendingReplies } from "./outbound-dispatch.ts";

const mode = process.argv[2];
const arg3 = process.argv[3] ?? "wamid.SYNTH-OUT-0001";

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
  if (mode === "serve-webhook") {
    const appSecret = process.env.PROBE_APP_SECRET ?? "";
    const verifyToken = process.env.PROBE_VERIFY_TOKEN ?? "probe-verify";
    const cards = JSON.parse(
      readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8"),
    ) as RoutingCard[];
    const ingress = createIntegratedMetaIngress(adapterConfig({ appSecret }), {
      db,
      cards,
      resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
      now: fixedNow,
      newEventId: randomUUID,
      nextId: randomUUID,
    });
    const server = createWebhookHttpServer({ verifyToken, ingress });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    process.stdout.write(`LISTENING http://127.0.0.1:${addr.port}\n`);
    await new Promise<never>(() => {});
    return;
  }

  if (mode === "dispatch") {
    const report = await dispatchPendingReplies(
      db,
      async () => ({ ok: true, provider_message_id: arg3 }),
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
        await new Promise<never>(() => {});
        return { ok: true, provider_message_id: arg3 };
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
