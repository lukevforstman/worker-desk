// Local ENG-03 Staff Desk launcher backed by real disposable PostgreSQL 18.7 (synthetic data only).
// Run: node src/desk/start-desk.ts -> opens http://127.0.0.1:8792 (login: joost/joost, elvijs/elvijs, dorine/dorine)
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import {
  FIXTURES,
  PHONE_NUMBER_ID,
  WABA,
  config as adapterConfig,
  fixture as metaFixture,
  sign,
} from "../adapter/meta/test-support.ts";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import type { RoutingCard } from "../core/routing/route.ts";
import { createStage1MetaIngress } from "../integration/stage1-pipeline.ts";
import { createDeskServer } from "./desk-server.ts";
import { ensureDeskTables, storeProtectedTranscript } from "./desk-store.ts";

const PORT = Number(process.env.PORT ?? "8792");
const dataPath = "/var/lib/postgresql";
const staticDir = fileURLToPath(new URL("../../desk", import.meta.url));
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const cards = JSON.parse(readFileSync(new URL("../../fixtures/faq-cards.json", import.meta.url), "utf8")) as RoutingCard[];

class LocalDeskPostgres extends PostgreSqlContainer {
  createdId?: string;
  constructor() {
    super("postgres:18.7-alpine");
    this.hostConfig.PortBindings = { ...this.hostConfig.PortBindings, "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }] };
    this.withTmpFs({ [dataPath]: "rw,noexec,nosuid,size=256m" }).withAutoCleanup(false).withStartupTimeout(50000);
  }
  protected async containerCreated(id: string) { this.createdId = id; }
}

function signed(payload: unknown) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return { signatureHeader: sign(rawBody), rawBody };
}

async function main() {
  const disposable = new LocalDeskPostgres()
    .withDatabase("worker_desk_eng03_local")
    .withUsername("eng03_local")
    .withPassword(randomBytes(24).toString("hex"));
  let container;
  try {
    container = await disposable.start();
  } catch (err) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw err;
  }

  const db = openPersistenceDatabase({
    host: "127.0.0.1",
    port: container.getMappedPort(5432),
    user: container.getUsername(),
    password: container.getPassword(),
    database: container.getDatabase(),
    max: 6,
  });

  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await ensureDeskTables(db);
  await db.insertInto("persistence_inboxes").values({
    environment: "local",
    inbox_id: "synthetic-inbox-one",
    provider_account_id: WABA,
    phone_number_id: PHONE_NUMBER_ID,
  }).execute();

  // Seed synthetic cases via real Stage 1 ingress
  const handle = createStage1MetaIngress(adapterConfig(), {
    db,
    cards,
    resolveContext: () => ({ automation: "auto", firstContact: false, locale: "en" }),
  });
  await handle(signed(metaFixture(FIXTURES.payslip)));
  await handle(signed(metaFixture(FIXTURES.missingHours)));
  await handle(signed(metaFixture(FIXTURES.pickup)));
  await handle(signed(metaFixture(FIXTURES.safety)));

  const evs = await db.selectFrom("persistence_events").selectAll().execute();
  for (const ev of evs) {
    const ref = String((ev.envelope as Record<string, unknown>).text_ref);
    await storeProtectedTranscript(db, {
      text_ref: ref,
      conversation_id: ev.conversation_id,
      environment: ev.environment,
      body: `[Synthetic protected transcript for ${ev.conversation_id.slice(0, 14)}]`,
    });
  }

  const server = createDeskServer({ db, environment: "local", inboxId: "synthetic-inbox-one", staticDir });
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  console.log(`ENG03_STAFF_DESK_READY http://127.0.0.1:${PORT} (Stage 1 simple login enabled; fixture credentials omitted from logs)`);

  const shutdown = async () => {
    server.close();
    await db.destroy();
    await container.stop({ remove: true, removeVolumes: true });
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
