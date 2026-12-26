// Fix 1 — Worker masking & opaque contact display regression probes (real disposable PostgreSQL 18.7).
// Proves:
//   1. Backend (desk-store.ts): fallback profile for worker:waha_* never fabricates "Worker worker"
//      or "+31 6 **** rker"; legacy DB rows carrying "Telegram (opaque)", "+31 6 **** rker", or raw
//      unmasked phone digits are sanitized on read; genuine masked phones ("+31 6 **** 4821") are preserved.
//   2. Frontend (real desk/desk.js): never renders "Worker ··aque", "Worker ··rker", "Telegram (opaque)",
//      or "+31 6 **** rker"; gives distinct deterministic #XXXX tags to separate Telegram/WhatsApp opaque
//      workers; shows "Channel" ("Kanaal" in NL) + localized privacy label (not "Phone") for opaque channels
//      while keeping "Phone" ("Telefoon") for genuine masked phone numbers; works in both EN and NL.
//   3. Backfill (backfillWorkerProfileMasks): idempotently cleans existing legacy DB rows without touching
//      genuine masked phones or real names.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import vm from "node:vm";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "kysely";
import {
  migrateSlice1,
  migrateStage1Lifecycle,
  migrateTriageTaskDeskV1,
  openPersistenceDatabase,
} from "../core/persistence/database.ts";
import { createDeskServer } from "./desk-server.ts";
import { backfillWorkerProfileMasks, ensureDeskTables, upsertWorkerProfile } from "./desk-store.ts";

const dataPath = "/var/lib/postgresql";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim();

let container: StartedPostgreSqlContainer | undefined;
let db: ReturnType<typeof openPersistenceDatabase> | undefined;

class MaskingPostgres extends PostgreSqlContainer {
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

const TEST_STAGING_JOOST_PASS = "synth-masking-joost-pass";

async function loginAsJoost(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "joost", password: TEST_STAGING_JOOST_PASS }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}

async function seedCase(params: {
  inboxId: string;
  caseId: string;
  conversationId: string;
  workerRef: string;
  queue: "intake" | "payroll";
  supId: string;
  state: "open" | "claimed";
  assignee: string | null;
  profile?: { displayName: string; maskedPhone: string };
}) {
  assert.ok(db);
  const nowIso = "2026-12-16T10:00:00.000Z";
  const eventId = randomUUID();
  const actionId = randomUUID();
  const dedupeKey = `staging:900000000000201:wamid.${params.caseId}`;

  await db
    .insertInto("persistence_conversations")
    .values({
      conversation_id: params.conversationId,
      environment: "staging",
      inbox_id: params.inboxId,
      worker_ref: params.workerRef,
      automation_state: params.state === "claimed" ? "human" : "auto",
      last_inbound_at: nowIso,
    })
    .onConflict((oc) => oc.doNothing())
    .execute();

  await db
    .insertInto("persistence_events")
    .values({
      event_id: eventId,
      dedupe_key: dedupeKey,
      environment: "staging",
      inbox_id: params.inboxId,
      worker_ref: params.workerRef,
      conversation_id: params.conversationId,
      envelope: JSON.stringify({
        event_id: eventId,
        dedupe_key: dedupeKey,
        environment: "staging",
        inbox_id: params.inboxId,
        provider: "meta_cloud_api",
        provider_account_id: "900000000000101",
        provider_message_id: `wamid.${params.caseId}`,
        signature_verified: true,
        worker_ref: params.workerRef,
        conversation_id: params.conversationId,
        message_type: "text",
        attachment_present: false,
        text_ref: null,
        locale_hint: "en",
        provider_timestamp: nowIso,
        received_at: nowIso,
      }),
    })
    .execute();

  await db
    .insertInto("persistence_decisions")
    .values({
      action_id: actionId,
      event_id: eventId,
      envelope: JSON.stringify({
        action_id: actionId,
        event_id: eventId,
        conversation_id: params.conversationId,
        kind: "create_case",
        source: "rules",
        created_at: nowIso,
      }),
    })
    .execute();

  await db
    .insertInto("persistence_cases")
    .values({
      case_id: params.caseId,
      conversation_id: params.conversationId,
      environment: "staging",
      inbox_id: params.inboxId,
      worker_ref: params.workerRef,
      sup_id: params.supId,
      queue: params.queue,
      visibility: params.queue === "payroll" ? "restricted" : "queue",
      severity: "routine",
      state: params.state,
      assignee: params.assignee,
      version: 1,
      next_update_due: null,
      reopen_count: 0,
      envelope: JSON.stringify({
        case_id: params.caseId,
        conversation_id: params.conversationId,
        source_event_ids: [eventId],
        sup_id: params.supId,
        queue: params.queue,
        severity: "routine",
        visibility: params.queue === "payroll" ? "restricted" : "queue",
        state: params.state,
        assignee: params.assignee,
        version: 1,
        next_update_due: null,
        outcome: null,
        reopen_count: 0,
        history: [{ from: "none", to: params.state, actor: params.assignee ?? "system", at: nowIso }],
        created_at: nowIso,
      }),
      created_at: nowIso,
      updated_at: nowIso,
    })
    .execute();

  await db
    .insertInto("persistence_case_events")
    .values({
      event_id: eventId,
      case_id: params.caseId,
      action_id: actionId,
      conversation_id: params.conversationId,
      environment: "staging",
      inbox_id: params.inboxId,
      worker_ref: params.workerRef,
      created_at: nowIso,
    })
    .execute();

  if (params.profile) {
    await db
      .insertInto("worker_profiles")
      .values({
        worker_ref: params.workerRef,
        environment: "staging",
        display_name: params.profile.displayName,
        language: "en",
        masked_phone: params.profile.maskedPhone,
        site_code: null,
        pickup_code: null,
        housing_code: null,
        opt_in_status: "opted_in",
        updated_at: nowIso,
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}

before(async () => {
  const endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}", docker("context", "show"));
  const local = /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/;
  assert.ok(local.test(endpoint) && (!process.env.DOCKER_HOST || local.test(process.env.DOCKER_HOST)));

  const disposable = new MaskingPostgres()
    .withDatabase("worker_desk_masking")
    .withUsername("masking_test")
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

  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
  await migrateSlice1(db, "up");
  await migrateStage1Lifecycle(db, "up");
  await migrateTriageTaskDeskV1(db, "up");
  await ensureDeskTables(db);
});

after(async () => {
  try {
    await db?.destroy();
  } finally {
    if (container) {
      const id = container.getId();
      await container.stop({ remove: true, removeVolumes: true });
      assert.equal(docker("ps", "-aq", "--filter", `id=${id}`), "");
      console.log("Disposable masking PostgreSQL container removed.");
    }
  }
});

test("Backend masking: fallback profile and legacy DB rows never emit 'Worker worker', '+31 6 **** rker', 'Telegram (opaque)', or raw phone digits", async () => {
  assert.ok(db);
  const inboxId = "inbox-masking-probe";
  await db
    .insertInto("persistence_inboxes")
    .values({
      environment: "staging",
      inbox_id: inboxId,
      provider_account_id: "900000000000101",
      phone_number_id: "900000000000201",
    })
    .execute();

  const wahaFallbackCaseId = "11111111-1111-4111-8111-111111111101";
  const tgCase1Id = "11111111-1111-4111-8111-111111111102";
  const tgCase2Id = "11111111-1111-4111-8111-111111111103";
  const realPhoneCaseId = "11111111-1111-4111-8111-111111111104";
  const rawLeakCaseId = "11111111-1111-4111-8111-111111111105";
  const emptyProfileCaseId = "11111111-1111-4111-8111-111111111106";
  const legacyNumFakeCaseId = "11111111-1111-4111-8111-111111111107";
  const tgConvFakePhoneCaseId = "11111111-1111-4111-8111-111111111108";

  // 1. Exact VPS Case 1 shape: WhatsApp worker with NO worker_profiles row
  await seedCase({
    inboxId,
    caseId: wahaFallbackCaseId,
    conversationId: "conv_waha_fallback_01",
    workerRef: "worker:waha_a1008eb73e7adaaafa534a0e",
    queue: "payroll",
    supId: "SUP-02",
    state: "claimed",
    assignee: "staff-joost",
  });
  // 2. Exact VPS Case 2 shape: Telegram legacy row carrying "Telegram (opaque)"
  await seedCase({
    inboxId,
    caseId: tgCase1Id,
    conversationId: "conv_tg_54c8716e96f79e3e6918f54e",
    workerRef: "worker:tg_e84c948d0c891cebd52ab171",
    queue: "intake",
    supId: "SUP-11",
    state: "claimed",
    assignee: "staff-joost",
    profile: { displayName: "Worker 2AB171", maskedPhone: "Telegram (opaque)" },
  });
  // 3. Exact VPS Case 3 shape: second distinct Telegram worker carrying "Telegram (opaque)"
  await seedCase({
    inboxId,
    caseId: tgCase2Id,
    conversationId: "conv_tg_99a11223344556677889900a",
    workerRef: "worker:tg_f6f5a8bbfcb9ca563acf72d6",
    queue: "intake",
    supId: "SUP-11",
    state: "open",
    assignee: null,
    profile: { displayName: "Worker CF72D6", maskedPhone: "Telegram (opaque)" },
  });
  // 4. Genuine masked phone with real named worker
  await seedCase({
    inboxId,
    caseId: realPhoneCaseId,
    conversationId: "conv_wa_real_phone_04",
    workerRef: "worker:waha_99887766554433221100aabb",
    queue: "intake",
    supId: "SUP-11",
    state: "open",
    assignee: null,
    profile: { displayName: "Marek Kowalski", maskedPhone: "+31 6 **** 4821" },
  });
  // 5. Corrupt row with unmasked synthetic phone digits — must never leak raw phone through API
  const rawSyntheticPhone = "+31600009999";
  await seedCase({
    inboxId,
    caseId: rawLeakCaseId,
    conversationId: "conv_wa_raw_phone_05",
    workerRef: "worker:waha_11223344556677889900ccdd",
    queue: "intake",
    supId: "SUP-11",
    state: "open",
    assignee: null,
    profile: { displayName: "Worker worker", maskedPhone: rawSyntheticPhone },
  });
  // 6. Empty profile row (blank display_name and blank masked_phone)
  await seedCase({
    inboxId,
    caseId: emptyProfileCaseId,
    conversationId: "conv_tg_empty_06",
    workerRef: "worker:tg_00000000000000000000eeee",
    queue: "intake",
    supId: "SUP-11",
    state: "open",
    assignee: null,
    profile: { displayName: "", maskedPhone: "" },
  });
  // 7. Legacy defaultWorkerProfile numeric-tail fake mask (worker_ref="wk1234" -> "+31 6 **** 1234")
  await seedCase({
    inboxId,
    caseId: legacyNumFakeCaseId,
    conversationId: "conv_wa_legacy_num_07",
    workerRef: "wk1234",
    queue: "intake",
    supId: "SUP-11",
    state: "open",
    assignee: null,
    profile: { displayName: "Worker wk1234", maskedPhone: "+31 6 **** 1234" },
  });
  // 8. Non-prefixed worker_ref linked to a conv_tg_* conversation carrying a fake masked phone
  await seedCase({
    inboxId,
    caseId: tgConvFakePhoneCaseId,
    conversationId: "conv_tg_non_prefixed_08",
    workerRef: "opaque_tg_worker_08",
    queue: "intake",
    supId: "SUP-11",
    state: "open",
    assignee: null,
    profile: { displayName: "Worker", maskedPhone: "+31 6 **** 4821" },
  });

  const server = createDeskServer({
    db,
    environment: "staging",
    inboxId,
    env: { DESK_STAFF_PASSWORD_JOOST: TEST_STAGING_JOOST_PASS },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const cookie = await loginAsJoost(baseUrl);
    const listRes = await fetch(`${baseUrl}/api/cases`, { headers: { cookie } });
    assert.equal(listRes.status, 200);
    const listRaw = await listRes.text();
    const listJson = JSON.parse(listRaw) as {
      cases: Array<{
        case_id: string;
        worker_profile: { display_name: string; masked_phone: string };
      }>;
    };

    // Zero broken mask / jargon / raw phone leaks across the entire list response
    assert.equal(listRaw.includes("Worker worker"), false, "API list must never return 'Worker worker'");
    assert.equal(listRaw.includes("**** rker"), false, "API list must never return '+31 6 **** rker'");
    assert.equal(listRaw.includes("··rker"), false, "API list must never return '··rker'");
    assert.equal(listRaw.includes("Telegram (opaque)"), false, "API list must never return raw 'Telegram (opaque)'");
    assert.equal(listRaw.includes(rawSyntheticPhone), false, "API list must never return unmasked raw phone digits");

    const byId = new Map(listJson.cases.map((c) => [c.case_id, c]));
    assert.equal(byId.get(wahaFallbackCaseId)?.worker_profile.masked_phone, "");
    assert.equal(byId.get(tgCase1Id)?.worker_profile.masked_phone, "");
    assert.equal(byId.get(tgCase2Id)?.worker_profile.masked_phone, "");
    assert.equal(byId.get(realPhoneCaseId)?.worker_profile.display_name, "Marek Kowalski");
    assert.equal(byId.get(realPhoneCaseId)?.worker_profile.masked_phone, "+31 6 **** 4821");
    assert.equal(byId.get(rawLeakCaseId)?.worker_profile.masked_phone, "");
    assert.equal(byId.get(legacyNumFakeCaseId)?.worker_profile.display_name, "Worker");
    assert.equal(byId.get(legacyNumFakeCaseId)?.worker_profile.masked_phone, "");
    assert.equal(byId.get(tgConvFakePhoneCaseId)?.worker_profile.masked_phone, "");

    // Verify GET /api/cases/:id sanitizes identically on detail view + timeline actor
    for (const id of [wahaFallbackCaseId, tgCase1Id, tgCase2Id, rawLeakCaseId]) {
      const detRes = await fetch(`${baseUrl}/api/cases/${id}`, { headers: { cookie } });
      assert.equal(detRes.status, 200);
      const detRaw = await detRes.text();
      assert.equal(detRaw.includes("Worker worker"), false, `Detail ${id} must never emit 'Worker worker'`);
      assert.equal(detRaw.includes("**** rker"), false, `Detail ${id} must never emit '**** rker'`);
      assert.equal(detRaw.includes("··rker"), false, `Detail ${id} must never emit '··rker'`);
      assert.equal(detRaw.includes("Telegram (opaque)"), false, `Detail ${id} must never emit 'Telegram (opaque)'`);
      assert.equal(detRaw.includes(rawSyntheticPhone), false, `Detail ${id} must never emit raw phone digits`);
    }

    // Real desk/desk.js UI render test (EN + NL) directly against the live staging server
    const deskJs = readFileSync(new URL("../../desk/desk.js", import.meta.url), "utf8");

    async function renderDesk(lang: "en" | "nl") {
      type El = {
        id?: string;
        innerHTML: string;
        textContent: string;
        value: string;
        placeholder: string;
        hidden: boolean;
        disabled: boolean;
        dataset: Record<string, string>;
        attrs: Record<string, string>;
        classes: Set<string>;
        classList: {
          add: (...c: string[]) => void;
          remove: (...c: string[]) => void;
          toggle: (c: string, f?: boolean) => void;
        };
        setAttribute: (k: string, v: string) => void;
        removeAttribute: (k: string) => void;
        focus: () => void;
        onclick?: (e?: unknown) => void;
        oninput?: (e?: unknown) => void;
        onchange?: (e?: unknown) => void;
        onsubmit?: (e?: unknown) => void;
      };
      const elements = new Map<string, El>();
      const listeners = new Map<string, Array<(e: unknown) => void>>();
      const makeEl = (id?: string, dataset: Record<string, string> = {}): El => {
        const classes = new Set<string>();
        const attrs: Record<string, string> = {};
        return {
          id, innerHTML: "", textContent: "", value: "", placeholder: "", hidden: false, disabled: false,
          dataset, attrs, classes,
          classList: {
            add: (...c) => c.forEach((x) => classes.add(x)),
            remove: (...c) => c.forEach((x) => classes.delete(x)),
            toggle: (c, f) => (f === true ? classes.add(c) : f === false ? classes.delete(c) : classes.has(c) ? classes.delete(c) : classes.add(c)),
          },
          setAttribute: (k, v) => { attrs[k] = v; },
          removeAttribute: (k) => { delete attrs[k]; },
          focus: () => {},
        };
      };
      const getOrCreate = (sel: string): El => {
        if (!elements.has(sel)) elements.set(sel, makeEl(sel.startsWith("#") ? sel.slice(1) : undefined));
        return elements.get(sel)!;
      };
      const pendingFetches: Array<Promise<unknown>> = [];
      const storage = new Map<string, string>([["dk_lang", lang]]);
      const langBtnEn = makeEl(undefined, { lang: "en" });
      const langBtnNl = makeEl(undefined, { lang: "nl" });

      vm.runInNewContext(deskJs, {
        window: {
          matchMedia: () => ({ matches: false }),
          location: { pathname: "/", hash: "", href: `${baseUrl}/` },
          addEventListener: () => {},
          confirm: () => false,
        },
        document: {
          documentElement: { lang, dataset: {} },
          activeElement: null,
          querySelector: (sel: string) => (sel === "#dkReconBtn" || sel === "#dkBoardWrap" ? null : getOrCreate(sel)),
          querySelectorAll: (sel: string) => (sel === "[data-lang]" ? [langBtnEn, langBtnNl] : []),
          addEventListener: (ev: string, fn: (e: unknown) => void) => {
            const arr = listeners.get(ev) ?? [];
            arr.push(fn);
            listeners.set(ev, arr);
          },
        },
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, String(v)),
        },
        fetch: (u: string, opts: RequestInit = {}) => {
          const target = u.startsWith("http") ? u : `${baseUrl}${u}`;
          const headers = new Headers(opts.headers as HeadersInit | undefined);
          headers.set("cookie", cookie);
          const p = fetch(target, { ...opts, headers });
          pendingFetches.push(p);
          return p;
        },
        confirm: () => false,
        crypto: globalThis.crypto,
        setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {},
        URL, URLSearchParams, encodeURIComponent, decodeURIComponent, Date, Math, JSON, Number, String, Boolean, Array, Object, Map, Set, RegExp, Error, Promise, console,
      });

      const flush = async () => {
        for (let i = 0; i < 8; i += 1) {
          await Promise.all(pendingFetches.splice(0));
          await new Promise((r) => setTimeout(r, 30));
        }
      };
      await flush();

      if (lang === "nl") {
        langBtnNl.onclick?.();
        await flush();
      }

      const openCase = async (caseId: string) => {
        getOrCreate("#dkList").onclick?.({
          target: {
            closest: (sel: string) => (sel === "[data-id]" ? { dataset: { id: caseId } } : null),
          },
          preventDefault: () => {},
        });
        await flush();
        return getOrCreate("#dkCase").innerHTML;
      };

      return {
        getListHtml: () => getOrCreate("#dkList").innerHTML,
        openCase,
      };
    }

    // EN check
    const en = await renderDesk("en");
    const enBoard = en.getListHtml();
    assert.equal(enBoard.includes("··aque"), false, "Board must NEVER show '··aque'");
    assert.equal(enBoard.includes("··rker"), false, "Board must NEVER show '··rker'");
    assert.equal(enBoard.includes("Worker worker"), false, "Board must NEVER show 'Worker worker'");
    assert.equal(enBoard.includes("+31 6 **** rker"), false, "Board must NEVER show '+31 6 **** rker'");
    assert.equal(enBoard.includes("Telegram (opaque)"), false, "Board must NEVER show 'Telegram (opaque)'");
    assert.equal(enBoard.includes(rawSyntheticPhone), false, "Board must NEVER show raw phone");
    assert.equal(enBoard.includes("Marek Kowalski"), true, "Named worker stays intact");

    // Extract rendered names for the two distinct Telegram cases and the WhatsApp fallback case
    const cardNameFor = (html: string, id: string): string => {
      const idx = html.indexOf(`data-id="${id}"`);
      assert.notEqual(idx, -1, `Card ${id} missing from board`);
      const slice = html.slice(idx, idx + 800);
      const m = slice.match(/<b class="dk-card-name">([^<]+)<\/b>/);
      assert.ok(m, `Card name <b> missing for ${id}`);
      return m[1]!.trim();
    };
    const tg1NameEn = cardNameFor(enBoard, tgCase1Id);
    const tg2NameEn = cardNameFor(enBoard, tgCase2Id);
    const wa1NameEn = cardNameFor(enBoard, wahaFallbackCaseId);
    const legacyNumNameEn = cardNameFor(enBoard, legacyNumFakeCaseId);
    const tgConvFakeNameEn = cardNameFor(enBoard, tgConvFakePhoneCaseId);

    assert.match(tg1NameEn, /^Worker #[0-9A-F]{16,}$/, `Expected 16+ hex Worker tag for Telegram 1, got "${tg1NameEn}"`);
    assert.match(tg2NameEn, /^Worker #[0-9A-F]{16,}$/, `Expected 16+ hex Worker tag for Telegram 2, got "${tg2NameEn}"`);
    assert.match(wa1NameEn, /^Worker #[0-9A-F]{16,}$/, `Expected 16+ hex Worker tag for WhatsApp fallback, got "${wa1NameEn}"`);
    assert.match(legacyNumNameEn, /^Worker #[0-9A-F]{16,}$/, `Expected 16+ hex Worker tag for legacy numeric fake, got "${legacyNumNameEn}"`);
    assert.match(tgConvFakeNameEn, /^Worker #[0-9A-F]{16,}$/, `Expected 16+ hex Worker tag for conv_tg fake phone, got "${tgConvFakeNameEn}"`);
    assert.equal(new Set([tg1NameEn, tg2NameEn, wa1NameEn, legacyNumNameEn, tgConvFakeNameEn]).size, 5, "All 5 distinct workers must have distinct 16+ hex board names");

    // Open Telegram case -> Channel label (NOT Phone) + "Telegram (ID hidden)", zero "Telegram (opaque)"
    const tgDetailEn = await en.openCase(tgCase1Id);
    assert.equal(tgDetailEn.includes("<dt>Channel</dt><dd>Telegram (ID hidden)</dd>"), true, `Expected Channel/Telegram (ID hidden) in EN, got: ${tgDetailEn.slice(0, 600)}`);
    assert.equal(tgDetailEn.includes("<dt>Phone</dt>"), false, "Opaque Telegram case must NOT use Phone label");
    assert.equal(tgDetailEn.includes("Telegram (opaque)"), false);
    assert.equal(tgDetailEn.includes(tg1NameEn), true, "Opened case must show the exact same worker label as the board card");

    // Open WhatsApp opaque fallback case -> Channel label (NOT Phone) + "WhatsApp (number hidden)"
    const waDetailEn = await en.openCase(wahaFallbackCaseId);
    assert.equal(waDetailEn.includes("<dt>Channel</dt><dd>WhatsApp (number hidden)</dd>"), true);
    assert.equal(waDetailEn.includes("<dt>Phone</dt>"), false, "Opaque WhatsApp fallback case must NOT use Phone label");
    assert.equal(waDetailEn.includes("··rker"), false);
    assert.equal(waDetailEn.includes("**** rker"), false);

    // Open empty profile case -> Channel label (NOT Phone) + "Telegram (ID hidden)"
    const emptyDetailEn = await en.openCase(emptyProfileCaseId);
    assert.equal(emptyDetailEn.includes("<dt>Channel</dt><dd>Telegram (ID hidden)</dd>"), true);
    assert.equal(emptyDetailEn.includes("<dt>Phone</dt>"), false);

    // Open genuine masked phone case -> Phone label + "+31 6 **** 4821"
    const realPhoneDetailEn = await en.openCase(realPhoneCaseId);
    assert.equal(realPhoneDetailEn.includes("<dt>Phone</dt><dd>+31 6 **** 4821</dd>"), true);

    // NL check
    const nl = await renderDesk("nl");
    const nlBoard = nl.getListHtml();
    assert.equal(nlBoard.includes("··aque"), false);
    assert.equal(nlBoard.includes("··rker"), false);
    const tg1NameNl = cardNameFor(nlBoard, tgCase1Id);
    const tg2NameNl = cardNameFor(nlBoard, tgCase2Id);
    assert.match(tg1NameNl, /^Medewerker #[0-9A-F]{16,}$/, `Expected 16+ hex Medewerker tag in NL, got "${tg1NameNl}"`);
    assert.notEqual(tg1NameNl, tg2NameNl);

    const tgDetailNl = await nl.openCase(tgCase1Id);
    assert.equal(tgDetailNl.includes("<dt>Kanaal</dt><dd>Telegram (ID afgeschermd)</dd>"), true);
    assert.equal(tgDetailNl.includes("<dt>Telefoon</dt>"), false);

    const waDetailNl = await nl.openCase(wahaFallbackCaseId);
    assert.equal(waDetailNl.includes("<dt>Kanaal</dt><dd>WhatsApp (nummer afgeschermd)</dd>"), true);
    assert.equal(waDetailNl.includes("<dt>Telefoon</dt>"), false);

    const emptyDetailNl = await nl.openCase(emptyProfileCaseId);
    assert.equal(emptyDetailNl.includes("<dt>Kanaal</dt><dd>Telegram (ID afgeschermd)</dd>"), true);
    assert.equal(emptyDetailNl.includes("<dt>Telefoon</dt>"), false);

    const realPhoneDetailNl = await nl.openCase(realPhoneCaseId);
    assert.equal(realPhoneDetailNl.includes("<dt>Telefoon</dt><dd>+31 6 **** 4821</dd>"), true);

    // Backfill existing legacy rows in PostgreSQL and prove provenance reasons, idempotency, and preservation of genuine row
    const firstBackfill = await backfillWorkerProfileMasks(db);
    assert.equal(firstBackfill.checked, 7);
    assert.equal(firstBackfill.updated, 6, "Backfill must clean all 6 legacy/opaque/raw/empty rows while preserving Marek Kowalski");
    assert.deepEqual(firstBackfill.reasons, {
      opaque_channel_phone: 3, // tgCase1 + tgCase2 + tgConvFakePhone (via conv_tg_% provenance)
      legacy_fabricated_mask: 1, // wk1234 (+31 6 **** 1234)
      invalid_or_raw_phone: 1, // rawLeakCase (+31600009999)
      legacy_default_name: 5, // tgCase1 + tgCase2 + rawLeakCase + emptyProfile + wk1234
    });
    const secondBackfill = await backfillWorkerProfileMasks(db);
    assert.equal(secondBackfill.updated, 0, "Second backfill run must be idempotent (0 rows updated)");
    assert.deepEqual(secondBackfill.reasons, {
      opaque_channel_phone: 0,
      legacy_fabricated_mask: 0,
      invalid_or_raw_phone: 0,
      legacy_default_name: 0,
    });

    // Write-time provenance enforcement: upsertWorkerProfile must never persist a Telegram or legacy fake mask
    const upsertedTg = await upsertWorkerProfile(db, {
      worker_ref: "worker:tg_write_guard_09",
      environment: "staging",
      display_name: "Worker ARD_09",
      language: "en",
      masked_phone: "+31 6 **** 4821",
      site_code: null,
      pickup_code: null,
      housing_code: null,
      opt_in_status: "opted_in",
    });
    assert.equal(upsertedTg.display_name, "Worker");
    assert.equal(upsertedTg.masked_phone, "");

    const cleanedRows = await db
      .selectFrom("worker_profiles")
      .select(["worker_ref", "display_name", "masked_phone"])
      .execute();
    const cleanedByRef = new Map(cleanedRows.map((r) => [r.worker_ref, r]));
    assert.equal(cleanedByRef.get("worker:tg_e84c948d0c891cebd52ab171")?.display_name, "Worker");
    assert.equal(cleanedByRef.get("worker:tg_e84c948d0c891cebd52ab171")?.masked_phone, "");
    assert.equal(cleanedByRef.get("worker:waha_11223344556677889900ccdd")?.display_name, "Worker");
    assert.equal(cleanedByRef.get("worker:waha_11223344556677889900ccdd")?.masked_phone, "");
    assert.equal(cleanedByRef.get("worker:waha_99887766554433221100aabb")?.display_name, "Marek Kowalski");
    assert.equal(cleanedByRef.get("worker:waha_99887766554433221100aabb")?.masked_phone, "+31 6 **** 4821");
    assert.equal(cleanedByRef.get("worker:tg_00000000000000000000eeee")?.display_name, "Worker");
    assert.equal(cleanedByRef.get("worker:tg_00000000000000000000eeee")?.masked_phone, "");
    assert.equal(cleanedByRef.get("wk1234")?.display_name, "Worker");
    assert.equal(cleanedByRef.get("wk1234")?.masked_phone, "");
    assert.equal(cleanedByRef.get("opaque_tg_worker_08")?.masked_phone, "");
    assert.equal(cleanedByRef.get("worker:tg_write_guard_09")?.display_name, "Worker");
    assert.equal(cleanedByRef.get("worker:tg_write_guard_09")?.masked_phone, "");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
