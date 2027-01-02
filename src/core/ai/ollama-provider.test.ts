// OllamaProvider against a local fake HTTP server: no Ollama needed in CI. Synthetic data only.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  assertLoopbackUrl,
  createOllamaProvider,
  ollamaConfigFromEnv,
  OllamaConfigError,
  type OllamaLogEntry,
} from "./ollama-provider.ts";
import type { ModelClassifierInput } from "./model-provider.ts";

const WORKER_TEXT = "fictional: where can i view my wage slip online";
const input: ModelClassifierInput = {
  raw_worker_text: WORKER_TEXT,
  approved_english_cards: [
    {
      card_id: "FAQ-PAYSLIP-LOCATION",
      intent: "payslip_location",
      text: "[SYNTHETIC] In the portal.",
      aliases: ["where is my payslip"],
    },
  ],
};
const good = {
  type: "faq_question",
  topic: "pay",
  card_id: "FAQ-PAYSLIP-LOCATION",
  needs_intake: false,
  intake_question_id: null,
  language: "en",
  risk_flags: [],
  reason_code: "matched_approved_card",
  confidence: 0.94,
};

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  run: (url: string) => Promise<void>,
) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const reply = (res: ServerResponse, content: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content) },
    }),
  );
};

test("Ollama provider: sends a deterministic, closed-list schema-constrained, thinking-off request and accepts strict classification", async () => {
  let seen: Record<string, unknown> = {};
  let path = "";
  await withServer(
    (req, res, body) => {
      path = req.url ?? "";
      seen = JSON.parse(body);
      reply(res, good);
    },
    async (url) => {
      const logs: OllamaLogEntry[] = [];
      const p = createOllamaProvider({ baseUrl: url, model: "qwen3:8b", log: (e) => logs.push(e) });
      const out = await p.classify(input);
      assert.deepEqual(out, good);
      assert.equal(p.name, "ollama:qwen3:8b");
      assert.equal(path, "/api/chat");
      assert.equal(seen.stream, false);
      assert.equal(seen.think, false);
      assert.deepEqual(seen.options, { temperature: 0, seed: 7, num_predict: 180 });
      const fmt = seen.format as {
        type: string;
        additionalProperties: boolean;
        required: string[];
        properties: { card_id: { enum: Array<string | null> } };
      };
      assert.equal(fmt.type, "object");
      assert.equal(fmt.additionalProperties, false);
      assert.deepEqual(fmt.required, [
        "type",
        "topic",
        "card_id",
        "needs_intake",
        "intake_question_id",
        "language",
        "risk_flags",
        "reason_code",
        "confidence",
      ]);
      assert.deepEqual(fmt.properties.card_id.enum, ["FAQ-PAYSLIP-LOCATION", null]);
      const user = JSON.parse((seen.messages as Array<{ role: string; content: string }>)[1]!.content);
      assert.equal(user.worker_message, WORKER_TEXT);
      assert.equal(logs.length, 1);
      assert.deepEqual(Object.keys(logs[0]!).sort(), ["latency_ms", "model", "outcome", "provider"]);
      assert.equal(logs[0]!.outcome, "ok");
    },
  );
});

test("Ollama provider: malformed, extra, missing, unlisted card_id, or free-text output fails closed (null)", async () => {
  const bad: unknown[] = [
    "not json at all",
    { ...good, extra_field: "x" },
    { ...good, confidence: 1.5 },
    { ...good, confidence: -0.1 },
    { ...good, confidence: "0.9" },
    { ...good, confidence: null },
    { ...good, worker_reply_localized: "Check your email." },
    { ...good, card_id: "FAQ-NOT-IN-CLOSED-LIST" },
    { ...good, type: "invalid_type", card_id: null },
    { ...good, topic: "invalid_topic", card_id: null },
    { type: "faq_question", card_id: null },
    [good],
  ];
  for (const content of bad) {
    await withServer((_req, res) => reply(res, content), async (url) => {
      const logs: OllamaLogEntry[] = [];
      const out = await createOllamaProvider({ baseUrl: url, model: "qwen3:8b", log: (e) => logs.push(e) }).classify(input);
      assert.equal(out, null, JSON.stringify(content).slice(0, 60));
      assert.ok(["bad_json", "bad_shape"].includes(logs[0]!.outcome));
    });
  }
});

test("Ollama provider: HTTP error, timeout and unreachable server fail closed (null)", async () => {
  await withServer((_req, res) => {
    res.writeHead(500);
    res.end("boom");
  }, async (url) => {
    const logs: OllamaLogEntry[] = [];
    assert.equal(await createOllamaProvider({ baseUrl: url, model: "m", log: (e) => logs.push(e) }).classify(input), null);
    assert.equal(logs[0]!.outcome, "http_error");
  });
  await withServer(() => {
    /* never answers */
  }, async (url) => {
    const logs: OllamaLogEntry[] = [];
    assert.equal(
      await createOllamaProvider({ baseUrl: url, model: "m", timeoutMs: 150, log: (e) => logs.push(e) }).classify(input),
      null,
    );
    assert.equal(logs[0]!.outcome, "timeout");
  });
  const logs: OllamaLogEntry[] = [];
  assert.equal(
    await createOllamaProvider({ baseUrl: "http://127.0.0.1:9", model: "m", timeoutMs: 2000, log: (e) => logs.push(e) }).classify(input),
    null,
  );
  assert.ok(["network_error", "timeout"].includes(logs[0]!.outcome));
});

test("Ollama provider: local-only — non-loopback URLs and credentials are refused", () => {
  for (const ok of ["http://127.0.0.1:11434", "http://localhost:11434", "http://[::1]:11434"]) {
    assert.ok(assertLoopbackUrl(ok));
  }
  for (const bad of [
    "http://10.0.0.5:11434",
    "https://ollama.example.com",
    "http://203.0.113.10:11434",
    "http://user:pw@127.0.0.1:11434",
    "file:///etc/passwd",
    "nonsense",
  ]) {
    assert.throws(() => assertLoopbackUrl(bad), OllamaConfigError, bad);
    assert.throws(() => createOllamaProvider({ baseUrl: bad, model: "m" }), OllamaConfigError, bad);
  }
  assert.equal(ollamaConfigFromEnv({ MODEL_PROVIDER: "fixed-test" }), null);
  assert.deepEqual(ollamaConfigFromEnv({ MODEL_PROVIDER: "ollama" }), {
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen3:8b",
    timeoutMs: 8000,
  });
  assert.throws(
    () => ollamaConfigFromEnv({ MODEL_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://192.168.1.20:11434" }),
    OllamaConfigError,
  );
});

test("Ollama provider: never writes worker text, prompt or reply to the console", async () => {
  const lines: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
    console[k] = (...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    };
  }
  try {
    await withServer((_req, res) => reply(res, good), async (url) => {
      await createOllamaProvider({ baseUrl: url, model: "m" }).classify(input);
    });
    await withServer((_req, res) => reply(res, "garbage"), async (url) => {
      await createOllamaProvider({ baseUrl: url, model: "m" }).classify(input);
    });
  } finally {
    Object.assign(console, orig);
  }
  assert.equal(lines.some((l) => l.includes("wage slip") || l.includes("portal")), false);
});

test("Ollama provider: never follows a redirect — 301/302/303/307/308 make a case and forward nothing", async () => {
  const { evaluateWithModelGuardrails } = await import("./model-provider.ts");
  let bHits = 0;
  let bBody = "";
  await withServer(
    (_req, res, body) => {
      bHits += 1;
      bBody += body;
      reply(res, good);
    },
    async (bUrl) => {
      for (const status of [301, 302, 303, 307, 308]) {
        await withServer(
          (_req, res) => {
            res.writeHead(status, { location: `${bUrl}/api/chat` });
            res.end();
          },
          async (aUrl) => {
            const logs: OllamaLogEntry[] = [];
            const provider = createOllamaProvider({ baseUrl: aUrl, model: "qwen3:8b", log: (e) => logs.push(e) });
            assert.equal(await provider.classify(input), null, `status ${status}`);
            assert.equal(logs[0]!.outcome, "redirect", `status ${status}`);
            const decision = await evaluateWithModelGuardrails(
              { raw_worker_text: WORKER_TEXT, automation: "auto", kill_switch_enabled: true, approved_english_cards: [] },
              provider,
            );
            assert.equal(decision.outcome, "fallback_intake", `status ${status}: a redirect becomes a case`);
          },
        );
      }
    },
  );
  assert.equal(bHits, 0, "The redirect target received a request");
  assert.equal(bBody.includes("wage slip"), false, "Worker text was forwarded");
});

test("Spec 006 Slice 6A (T009): dynamic protocolVersion 1 (8-field) vs 2 (9-field) switches schema and validation cleanly", async () => {
  const seenRequired: string[][] = [];
  let activeProto: 1 | 2 = 1;
  const goodV1 = {
    type: "faq_question",
    topic: "pay",
    card_id: "FAQ-PAYSLIP-LOCATION",
    needs_intake: false,
    intake_question_id: null,
    language: "en",
    risk_flags: [],
    reason_code: "matched_approved_card",
  };
  await withServer(
    (_req, res, body) => {
      const parsed = JSON.parse(body) as { format: { required: string[] } };
      seenRequired.push(parsed.format.required);
      reply(res, activeProto === 1 ? goodV1 : good);
    },
    async (url) => {
      const provider = createOllamaProvider({
        baseUrl: url,
        model: "qwen3:8b",
        getProtocolVersion: () => activeProto,
      });

      const outV1 = await provider.classify(input);
      assert.ok(outV1 !== null, "v1 protocol must accept valid 8-field Ollama response");
      assert.equal(outV1.card_id, "FAQ-PAYSLIP-LOCATION");
      assert.equal(outV1.confidence, 0, "v1 parsed classification defaults confidence fail-closed to 0");
      assert.equal(seenRequired[0]!.includes("confidence"), false, "v1 schema must NOT request confidence");

      activeProto = 2;
      const outV2 = await provider.classify(input);
      assert.deepEqual(outV2, good);
      assert.equal(seenRequired[1]!.includes("confidence"), true, "v2 schema MUST request confidence");
    },
  );
});

test("Spec 006 Slice 6A (B1): v1 schema and SYSTEM_PROMPT_V1 strictly exclude v2-only ppe/low_confidence/topic_card_mismatch/correction_detected", async () => {
  const { buildClassifierJsonSchema, SYSTEM_PROMPT_V1 } = await import("./ollama-provider.ts");
  const v1Schema = buildClassifierJsonSchema(["FAQ-PAYSLIP-LOCATION"], 1);
  const v2Schema = buildClassifierJsonSchema(["FAQ-PAYSLIP-LOCATION"], 2);

  assert.equal(v1Schema.required.includes("confidence"), false);
  assert.equal(v1Schema.properties.topic.enum.includes("ppe"), false, "v1 schema must exclude ppe topic");
  assert.equal(v1Schema.properties.topic.enum.includes("other"), true, "v1 schema must retain other topic");
  for (const v2OnlyReason of ["low_confidence", "topic_card_mismatch", "correction_detected"]) {
    assert.equal(
      v1Schema.properties.reason_code.enum.includes(v2OnlyReason),
      false,
      `v1 schema must exclude v2-only reason_code '${v2OnlyReason}'`,
    );
    assert.equal(
      v2Schema.properties.reason_code.enum.includes(v2OnlyReason),
      true,
      `v2 schema must include '${v2OnlyReason}'`,
    );
    assert.equal(SYSTEM_PROMPT_V1.includes(v2OnlyReason), false, `SYSTEM_PROMPT_V1 must not mention '${v2OnlyReason}'`);
  }
  assert.equal(SYSTEM_PROMPT_V1.includes("topic='ppe'"), false, "SYSTEM_PROMPT_V1 must not instruct topic='ppe'");
  assert.equal(SYSTEM_PROMPT_V1.includes("topic='other'"), true, "SYSTEM_PROMPT_V1 must map PPE to topic='other'");

  // v1 provider rejects v2-only topic='ppe' or reason_code='low_confidence' cleanly (bad_shape -> null)
  for (const badV1 of [
    {
      type: "personal_case",
      topic: "ppe",
      card_id: null,
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "no_matching_card",
    },
    {
      type: "unknown",
      topic: "other",
      card_id: null,
      needs_intake: false,
      intake_question_id: null,
      language: "en",
      risk_flags: [],
      reason_code: "low_confidence",
    },
  ]) {
    await withServer((_req, res) => reply(res, badV1), async (url) => {
      const logs: OllamaLogEntry[] = [];
      const out = await createOllamaProvider({ baseUrl: url, model: "qwen3:8b", protocolVersion: 1, log: (e) => logs.push(e) }).classify(input);
      assert.equal(out, null);
      assert.equal(logs[0]!.outcome, "bad_shape");
    });
  }
});
