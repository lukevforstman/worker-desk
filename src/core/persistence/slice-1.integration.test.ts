import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import type { PoolConfig } from "pg";
import { migrateSlice1, openPersistenceDatabase } from "./database.ts";
import { PersistenceRejected, persistInbound } from "./persist.ts";
import type { PersistInput, PersistReceipt } from "./persist.ts";
import { effectId, faqRef, faqText, fixture, freshDelivery, localInbox, outOfScopePhone, secondInbox,
  stagingInbox } from "./slice-1-fixtures.ts";

const kinds = ["case", "reply"] as const;
const tables = ["persistence_conversations", "persistence_events", "persistence_decisions", "persistence_effects"] as const;
const image = "postgres:18.7-alpine";
const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();
let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase>;
let config: PoolConfig;

class FixturePostgres extends PostgreSqlContainer {
  createdId?: string;
  constructor() {
    super(image);
    this.hostConfig.PortBindings = { ...this.hostConfig.PortBindings, "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }] };
    this.withTmpFs({ [dataPath]: "rw,noexec,nosuid,size=256m" }).withAutoCleanup(false).withStartupTimeout(50000);
  }
  protected async containerCreated(id: string): Promise<void> {
    this.createdId = id;
  }
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)),
    "Fixture suite requires a local Docker socket");
  const disposable = new FixturePostgres().withDatabase("worker_desk_slice1").withUsername("slice1_fixture")
    .withPassword(randomBytes(32).toString("hex"));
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
  const published = bindings["5432/tcp"];
  assert.ok(published?.length && published.every((b) => b.HostIp === "127.0.0.1"));
  const imageId = docker("inspect", "--format", "{{.Image}}", id);
  const digests = JSON.parse(docker("image", "inspect", "--format", "{{json .RepoDigests}}", imageId)) as string[];
  assert.ok(digests.length > 0);
  console.log(`Disposable PostgreSQL, loopback and tmpfs only: ${digests.join(", ")}`);
  config = { host: "127.0.0.1", port: container.getMappedPort(5432), user: container.getUsername(),
    password: container.getPassword(), database: container.getDatabase(), max: 1, connectionTimeoutMillis: 5000 };
  db = openPersistenceDatabase(config);
});

after(async () => {
  try {
    if (db) await db.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable PostgreSQL container removed.");
    }
  }
});

test("migration 0001 applies, rolls down and reapplies on PostgreSQL", async () => {
  const schema = await sql<{ version: string }>`select current_setting('server_version') as version`.execute(db);
  assert.match(schema.rows[0]?.version ?? "", /^18\.7(?:\s|$)/);
  const names = ["persistence_inboxes", ...tables];
  const inspect = async () => (await sql<{ table_name: string }>`
    SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()
  `.execute(db)).rows.map((row) => row.table_name).filter((name) => names.includes(name)).sort();
  assert.deepEqual(await inspect(), []);
  await migrateSlice1(db, "up");
  assert.deepEqual(await inspect(), [...names].sort());
  await migrateSlice1(db, "down");
  assert.deepEqual(await inspect(), []);
  await migrateSlice1(db, "up");
  assert.deepEqual(await inspect(), [...names].sort());
});

async function reset(): Promise<void> {
  await sql`TRUNCATE persistence_inboxes CASCADE`.execute(db);
  await db.insertInto("persistence_inboxes").values([localInbox, secondInbox, stagingInbox]).execute();
}

async function snapshot() {
  const rows = await Promise.all(tables.map((table) => db.selectFrom(table).selectAll().execute()));
  return rows.map((table) => table.map((row) => JSON.stringify(row)).sort());
}

function receipt(input: PersistInput, status: PersistReceipt["status"]): PersistReceipt {
  return { status, event_id: input.event.event_id, action_id: input.decision.action_id,
    effect: { kind: input.effect.kind, id: effectId(input) } };
}

function assertFreshIds(original: PersistInput, duplicate: PersistInput): void {
  assert.equal(duplicate.event.dedupe_key, original.event.dedupe_key);
  assert.notEqual(duplicate.event.event_id, original.event.event_id);
  assert.notEqual(duplicate.decision.action_id, original.decision.action_id);
  assert.notEqual(effectId(duplicate), effectId(original));
}

async function assertSingleResult(input: PersistInput): Promise<void> {
  assert.deepEqual((await snapshot()).map((rows) => rows.length), [1, 1, 1, 1]);
  const event = await db.selectFrom("persistence_events").selectAll().executeTakeFirstOrThrow();
  const decision = await db.selectFrom("persistence_decisions").selectAll().executeTakeFirstOrThrow();
  const effect = await db.selectFrom("persistence_effects").selectAll().executeTakeFirstOrThrow();
  assert.deepEqual(event.envelope, input.event);
  assert.deepEqual(decision.envelope, input.decision);
  assert.equal(decision.event_id, event.event_id);
  assert.deepEqual(effect.envelope, input.effect.value);
  assert.equal(effect.event_id, event.event_id);
  assert.equal(effect.action_id, decision.action_id);
  assert.equal(effect.effect_id, effectId(input));
}

test("A3c — one atomic case or reply result becomes visible only after commit", async () => {
  for (const kind of kinds) {
    await reset();
    const input = fixture(kind);
    if (kind === "reply") {
      assert.equal(input.decision.text, faqText);
      assert.deepEqual(input.decision.faq_ref, faqRef);
    }
    const writer = openPersistenceDatabase(config);
    try {
      const result = await persistInbound(writer, input, async (stage) => {
        if (stage === "after_effect") assert.deepEqual(await snapshot(), [[], [], [], []]);
      });
      assert.deepEqual(result, receipt(input, "committed"));
      await assertSingleResult(input);
    } finally {
      await writer.destroy();
    }
  }
});

test("A3d — all six injected failures roll back and one clean retry commits", async () => {
  for (const kind of kinds) {
    for (const fault of ["after_event", "after_decision", "after_effect"] as const) {
      await reset();
      const input = fixture(kind);
      let faultReached = false;
      await assert.rejects(persistInbound(db, input, (stage) => {
        if (stage === fault) {
          faultReached = true;
          throw new Error("Fictional checkpoint fault");
        }
      }), PersistenceRejected);
      assert.ok(faultReached, `${kind} ${fault} was not exercised`);
      assert.deepEqual(await snapshot(), [[], [], [], []]);
      assert.deepEqual(await persistInbound(db, input), receipt(input, "committed"));
      assert.deepEqual(await persistInbound(db, freshDelivery(input.event, kind)), receipt(input, "replay"));
      await assertSingleResult(input);
    }
  }
});

test("A3e — independent connections race fresh IDs on one canonical key", async () => {
  for (const kind of kinds) {
    await reset();
    const first = fixture(kind);
    const second = freshDelivery(first.event, kind);
    assertFreshIds(first, second);
    const { conversation_id, inbox_id, worker_ref, environment } = first.event;
    await db.insertInto("persistence_conversations").values({ conversation_id, inbox_id, worker_ref, environment }).execute();
    const left = openPersistenceDatabase(config);
    const right = openPersistenceDatabase(config);
    let release: () => void = () => {};
    let abort: (error: Error) => void = () => {};
    const gate = new Promise<void>((resolve, reject) => { release = resolve; abort = reject; });
    let arrivals = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const contend = async (stage: string) => {
      if (stage !== "before_event") return;
      if (++arrivals === 1) timer = setTimeout(() => abort(new Error("Persistence contenders did not reach the barrier")), 8000);
      else release();
      await gate;
    };
    try {
      const backend = async (pool: typeof db) => (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(pool)).rows[0]?.pid;
      assert.notEqual(await backend(left), await backend(right));
      const pair = await Promise.allSettled([persistInbound(left, first, contend), persistInbound(right, second, contend)]);
      const [a, b] = pair;
      assert.ok(a.status === "fulfilled" && b.status === "fulfilled", "Both contenders must succeed");
      assert.equal(arrivals, 2);
      const winner = a.value.status === "committed" ? first : second;
      const result = a.value.status === "committed" ? [a.value, b.value] : [b.value, a.value];
      assert.deepEqual(result, [receipt(winner, "committed"), receipt(winner, "replay")]);
      await assertSingleResult(winner);
    } finally {
      clearTimeout(timer);
      await Promise.all([left.destroy(), right.destroy()]);
    }
  }
});

async function runChild(input: PersistInput, discard = false) {
  const child = spawn(process.execPath,
    [fileURLToPath(new URL("./replay-probe.ts", import.meta.url)), ...(discard ? ["--discard-receipt"] : [])],
    { windowsHide: true, timeout: 10000, env: { ...process.env, PGHOST: config.host, PGPORT: String(config.port),
      PGUSER: config.user, PGPASSWORD: String(config.password), PGDATABASE: config.database, PGSSLMODE: "disable" },
      stdio: ["pipe", "pipe", "ignore"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  const closed = once(child, "close");
  child.stdin.end(JSON.stringify(input));
  const [code] = await closed;
  assert.equal(code, 0, "Isolated fixture process failed");
  return JSON.parse(output) as { process: number; backend: number; result?: PersistReceipt };
}

test("A3f — lost receipt replays original IDs across a new process and pool", async () => {
  for (const kind of kinds) {
    await reset();
    const input = fixture(kind);
    const firstProcess = await runChild(input, true);
    assert.equal(firstProcess.result, undefined);
    await assertSingleResult(input);
    const alternate = freshDelivery(input.event, kind === "case" ? "reply" : "case");
    assertFreshIds(input, alternate);
    const secondProcess = await runChild(alternate);
    assert.notEqual(secondProcess.process, firstProcess.process);
    assert.notEqual(secondProcess.backend, firstProcess.backend);
    assert.deepEqual(secondProcess.result, receipt(input, "replay"));
    await assertSingleResult(input);
  }
});

test("A3g — scope changes are independent and mismatched references reveal and write nothing", async () => {
  await reset();
  const first = fixture("case");
  const inSecondInbox = fixture("case", { inbox: secondInbox, messageId: first.event.provider_message_id });
  const inStaging = fixture("case", { inbox: stagingInbox, messageId: first.event.provider_message_id });
  const secondWorker = fixture("case", { secondWorker: true });
  const reply = fixture("reply");
  for (const input of [first, inSecondInbox, inStaging, secondWorker, reply]) {
    assert.deepEqual(await persistInbound(db, input), receipt(input, "committed"));
    assert.deepEqual(await persistInbound(db, freshDelivery(input.event, input.effect.kind)), receipt(input, "replay"));
  }

  const before = await snapshot();
  const crossScope = fixture("case", { inbox: secondInbox, messageId: "wamid.SYNTH-CROSS-SCOPE" });
  const rejected: Array<[string, PersistInput, (input: PersistInput) => void]> = [
    ["worker mismatch", first, ({ event }) => { event.worker_ref = secondWorker.event.worker_ref; }],
    ["inbox mismatch", first, ({ event }) => { event.inbox_id = secondInbox.inbox_id; }],
    ["environment mismatch", first, ({ event }) => { event.environment = "staging"; }],
    ["account mismatch", first, ({ event }) => { event.provider_account_id = "synthetic-other-account"; }],
    ["out-of-scope phone", first, ({ event }) => {
      event.dedupe_key = `local:${outOfScopePhone}:${event.provider_message_id}`;
    }],
    ["cross-scope conversation", crossScope, ({ event, decision, effect }) => {
      event.conversation_id = decision.conversation_id = effect.value.conversation_id = first.event.conversation_id;
    }],
    ["cross-scope case source", crossScope, ({ effect }) => {
      if (effect.kind === "case") effect.value.source_event_ids.push(inStaging.event.event_id);
    }],
    ["reply source", reply, ({ effect }) => { if (effect.kind === "reply") effect.value.source_event_id = first.event.event_id; }],
    ["reply action", reply, ({ effect }) => { if (effect.kind === "reply") effect.value.action_id = first.decision.action_id; }],
    ["action event", first, ({ decision }) => { decision.event_id = randomUUID(); }],
    ["action conversation", first, ({ decision }) => { decision.conversation_id = secondWorker.event.conversation_id; }],
  ];
  for (const [label, original, mutate] of rejected) {
    const input = freshDelivery(original.event, original.effect.kind);
    mutate(input);
    await assert.rejects(persistInbound(db, input), (error) => {
      assert.ok(error instanceof PersistenceRejected, label);
      const expected = /^(reply |action )/.test(label) ? "references" : "scope";
      assert.equal(error.message, `Inbound persistence rejected (${expected})`, label);
      assert.deepEqual(Object.keys(error), ["name"]);
      assert.equal(error.cause, undefined);
      return true;
    }, label);
    assert.deepEqual(await snapshot(), before, label);
  }
});
