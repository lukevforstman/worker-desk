import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import { migrateSlice1, openPersistenceDatabase } from "../persistence/database.ts";
import { persistInbound } from "../persistence/persist.ts";
import { assertFixtureEnvelopes, effectId, localInbox } from "../persistence/slice-1-fixtures.ts";
import { routeInbound } from "./route.ts";
import { routingFixture } from "./routing-fixtures.ts";

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
const tables = ["persistence_events", "persistence_decisions", "persistence_effects"] as const;
const dataPath = "/var/lib/postgresql";
let container: StartedPostgreSqlContainer | undefined;
let writer: ReturnType<typeof openPersistenceDatabase> | undefined;
let reader: ReturnType<typeof openPersistenceDatabase> | undefined;

class RoutingPostgres extends PostgreSqlContainer {
  createdId?: string;
  constructor() {
    super("postgres:18.7-alpine");
    this.hostConfig.PortBindings = { ...this.hostConfig.PortBindings, "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }] };
    this.withTmpFs({ [dataPath]: "rw,noexec,nosuid,size=256m" }).withAutoCleanup(false).withStartupTimeout(50000);
  }
  protected async containerCreated(id: string) { this.createdId = id; }
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));
  const disposable = new RoutingPostgres().withDatabase("worker_desk_routing")
    .withUsername("routing_fixture").withPassword(randomBytes(32).toString("hex"));
  try {
    container = await disposable.start();
  } catch (error) {
    if (disposable.createdId && docker("ps", "-aq", "--filter", `id=${disposable.createdId}`)) {
      docker("rm", "--force", "--volumes", disposable.createdId);
    }
    throw error;
  }
  const id = container.getId();
  const mounts = JSON.parse(docker("inspect", "--format", "{{json .Mounts}}", id)) as
    Array<{ Type: string; Destination: string }> | null;
  assert.ok((mounts ?? []).every((m) => m.Type === "tmpfs" && m.Destination === dataPath));
  assert.ok(Object.hasOwn(JSON.parse(docker("inspect", "--format", "{{json .HostConfig.Tmpfs}}", id)), dataPath));
  const bindings = JSON.parse(docker("inspect", "--format", "{{json .NetworkSettings.Ports}}", id)) as
    Record<string, Array<{ HostIp: string }>>;
  const port = bindings["5432/tcp"];
  assert.ok(port?.length && port.every((b) => b.HostIp === "127.0.0.1"));
  const imageId = docker("inspect", "--format", "{{.Image}}", id);
  console.log(`Disposable routing PostgreSQL, loopback and tmpfs: ${docker("image", "inspect", "--format", "{{join .RepoDigests \",\"}}", imageId)}`);
  const config = { host: "127.0.0.1", port: container.getMappedPort(5432), user: container.getUsername(),
    password: container.getPassword(), database: container.getDatabase(), max: 1, connectionTimeoutMillis: 5000,
    statement_timeout: 15000 };
  writer = openPersistenceDatabase(config);
  reader = openPersistenceDatabase(config);
  await migrateSlice1(writer, "up");
  await writer.insertInto("persistence_inboxes").values(localInbox).execute();
  const backend = async (db: ReturnType<typeof openPersistenceDatabase>) =>
    (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db)).rows[0]?.pid;
  assert.notEqual(await backend(writer), await backend(reader));
});

after(async () => {
  try {
    await Promise.all([writer?.destroy(), reader?.destroy()]);
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable routing PostgreSQL container removed.");
    }
  }
});

for (const [fixtureName, expectedEffect] of [["faq", "reply"], ["payroll", "case"]] as const) {
  test(`A3c/A3f routed ${expectedEffect} commits then replays original IDs`, async () => {
    assert.ok(writer && reader);
    const observer = reader;
    const result = routeInbound(routingFixture(fixtureName));
    assert.equal(result.kind, "persistable");
    const input = result.input;
    assert.equal(input.effect.kind, expectedEffect);
    assertFixtureEnvelopes(input);
    const counts = () => Promise.all(tables.map(async (table) => {
      const row = await observer.selectFrom(table).select(({ fn }) => fn.countAll<number>().as("count"))
        .executeTakeFirstOrThrow();
      return Number(row.count);
    }));
    const before = await counts();
    const receipt = await persistInbound(writer, input);
    assert.deepEqual(receipt, { status: "committed", event_id: input.event.event_id,
      action_id: input.decision.action_id, effect: { kind: expectedEffect, id: effectId(input) } });
    const snapshot = () => Promise.all(tables.map((table) =>
      observer.selectFrom(table).selectAll().where("event_id", "=", receipt.event_id).execute()));
    const rows = await snapshot();
    assert.deepEqual(await counts(), before.map((count) => count + 1));
    assert.deepEqual(rows.map((group) => group.map((row) => row.envelope)), [
      [input.event], [input.decision], [input.effect.value],
    ]);

    const repeat = routeInbound(routingFixture(fixtureName));
    assert.equal(repeat.kind, "persistable");
    assert.equal(repeat.input.event.dedupe_key, input.event.dedupe_key);
    assert.notEqual(repeat.input.event.event_id, receipt.event_id);
    assert.notEqual(repeat.input.decision.action_id, receipt.action_id);
    assert.notEqual(effectId(repeat.input), receipt.effect.id);
    assert.deepEqual(await persistInbound(writer, repeat.input), { ...receipt, status: "replay" });
    assert.deepEqual(await counts(), before.map((count) => count + 1));
    assert.deepEqual(await snapshot(), rows);
    for (const table of tables) {
      assert.equal((await reader.selectFrom(table).selectAll().where("event_id", "=", repeat.input.event.event_id).execute()).length, 0);
    }
  });
}

test("A5e/A6 decision-only results bypass persistence", async () => {
  assert.ok(reader);
  const db = reader;
  const snapshot = () => Promise.all(tables.map((table) => db.selectFrom(table).selectAll().orderBy("event_id").execute()));
  const before = await snapshot();
  for (const input of [routingFixture("safety"), routingFixture("faq", { transcript: "I want to talk to a person" })]) {
    const result = routeInbound(input);
    assert.equal(result.kind, "decision_only");
    assert.deepEqual(Object.keys(result).sort(), ["decision", "kind"]);
  }
  assert.deepEqual(await snapshot(), before);
});

test("I8 durable intake fallback omits sensitive input", async () => {
  assert.ok(writer && reader);
  const specimen = "NL00 TEST 0000 0000 00";
  const input = routingFixture("locale", { transcript: `Fictional request ${specimen}` });
  const result = routeInbound(input);
  assert.equal(result.kind, "persistable");
  assert.equal(result.input.decision.case?.sup_id, "SUP-11");
  const receipt = await persistInbound(writer, result.input);
  for (const table of tables) {
    const [row] = await reader.selectFrom(table).select("envelope").where("event_id", "=", receipt.event_id).execute();
    assert.ok(row);
    assert.ok(!JSON.stringify(row.envelope).includes(specimen), "sensitive data stored");
  }
});
