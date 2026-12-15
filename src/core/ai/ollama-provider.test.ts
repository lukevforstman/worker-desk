// OllamaProvider against a local fake HTTP server: no Ollama needed in CI. Fictional data only.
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
import { MalformedModelOutputError, type ModelProposalInput } from "./model-provider.ts";

const WORKER_TEXT = "fictional: where is my payslip please";
const input: ModelProposalInput = {
  raw_worker_text: WORKER_TEXT,
  approved_english_cards: [{ card_id: "FAQ-PAYSLIP-LOCATION", version: 1, intent: "payslip_location", canonical_english_text: "[SYNTHETIC] In the portal." }],
  supported_languages: ["en", "nl", "pl", "ro", "bg", "uk"],
};
const good = {
  detected_language: "en", canonical_english_intent: "payslip_location", proposed_tool: "answer_faq", confidence: 0.9,
  cited_card_id: "FAQ-PAYSLIP-LOCATION", case_sup_id: null, case_english_summary: null, worker_reply_localized: "It is in the portal.",
};

async function withServer(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void, run: (url: string) => Promise<void>) {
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
  res.end(JSON.stringify({ message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content) } }));
};

test("Ollama provider: sends a deterministic, schema-constrained, thinking-off request and accepts a well-formed proposal", async () => {
  let seen: Record<string, unknown> = {};
  let path = "";
  await withServer((req, res, body) => { path = req.url ?? ""; seen = JSON.parse(body); reply(res, good); }, async (url) => {
    const logs: OllamaLogEntry[] = [];
    const p = createOllamaProvider({ baseUrl: url, model: "qwen3:8b", log: (e) => logs.push(e) });
    const out = await p.propose(input);
    assert.deepEqual(out, good);
    assert.equal(p.name, "ollama:qwen3:8b");
    assert.equal(path, "/api/chat");
    assert.equal(seen.stream, false);
    assert.equal(seen.think, false);
    assert.deepEqual(seen.options, { temperature: 0, seed: 7 });
    assert.equal((seen.format as { type: string }).type, "object");
    const user = JSON.parse((seen.messages as Array<{ role: string; content: string }>)[1]!.content);
    assert.equal(user.worker_message_untrusted, WORKER_TEXT);
    assert.equal(logs.length, 1);
    assert.deepEqual(Object.keys(logs[0]!).sort(), ["latency_ms", "model", "outcome", "provider"]);
    assert.equal(logs[0]!.outcome, "ok");
  });
});

test("Ollama provider: malformed, extra, missing or out-of-range output throws MalformedModelOutputError (never a proposal)", async () => {
  const bad: unknown[] = [
    "not json at all",
    { ...good, extra_field: "x" },
    (() => { const { confidence: _c, ...rest } = good; return rest; })(),
    { ...good, confidence: 1.5 },
    { ...good, confidence: "high" },
    { ...good, worker_reply_localized: "x".repeat(1001) },
    { ...good, case_english_summary: "x".repeat(281) },
    [good],
  ];
  for (const content of bad) {
    await withServer((_req, res) => reply(res, content), async (url) => {
      const logs: OllamaLogEntry[] = [];
      await assert.rejects(
        createOllamaProvider({ baseUrl: url, model: "qwen3:8b", log: (e) => logs.push(e) }).propose(input),
        MalformedModelOutputError,
        JSON.stringify(content).slice(0, 60),
      );
      assert.ok(["bad_json", "bad_shape"].includes(logs[0]!.outcome));
    });
  }
});

test("Ollama provider: HTTP error, timeout and unreachable server fail closed (null)", async () => {
  await withServer((_req, res) => { res.writeHead(500); res.end("boom"); }, async (url) => {
    const logs: OllamaLogEntry[] = [];
    assert.equal(await createOllamaProvider({ baseUrl: url, model: "m", log: (e) => logs.push(e) }).propose(input), null);
    assert.equal(logs[0]!.outcome, "http_error");
  });
  await withServer(() => { /* never answers */ }, async (url) => {
    const logs: OllamaLogEntry[] = [];
    assert.equal(await createOllamaProvider({ baseUrl: url, model: "m", timeoutMs: 150, log: (e) => logs.push(e) }).propose(input), null);
    assert.equal(logs[0]!.outcome, "timeout");
  });
  const logs: OllamaLogEntry[] = [];
  assert.equal(await createOllamaProvider({ baseUrl: "http://127.0.0.1:9", model: "m", timeoutMs: 2000, log: (e) => logs.push(e) }).propose(input), null);
  assert.ok(["network_error", "timeout"].includes(logs[0]!.outcome));
});

test("Ollama provider: local-only — non-loopback URLs and credentials are refused", () => {
  for (const ok of ["http://127.0.0.1:11434", "http://localhost:11434", "http://[::1]:11434"]) assert.ok(assertLoopbackUrl(ok));
  for (const bad of ["http://10.0.0.5:11434", "https://ollama.example.com", "http://2.24.145.11:11434", "http://user:pw@127.0.0.1:11434", "file:///etc/passwd", "nonsense"]) {
    assert.throws(() => assertLoopbackUrl(bad), OllamaConfigError, bad);
    assert.throws(() => createOllamaProvider({ baseUrl: bad, model: "m" }), OllamaConfigError, bad);
  }
  assert.equal(ollamaConfigFromEnv({ MODEL_PROVIDER: "fixed-test" }), null);
  assert.deepEqual(ollamaConfigFromEnv({ MODEL_PROVIDER: "ollama" }), { baseUrl: "http://127.0.0.1:11434", model: "qwen3:8b", timeoutMs: 8000 });
  assert.throws(() => ollamaConfigFromEnv({ MODEL_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://192.168.1.20:11434" }), OllamaConfigError);
});

test("Ollama provider: never writes worker text, prompt or reply to the console", async () => {
  const lines: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) console[k] = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    await withServer((_req, res) => reply(res, good), async (url) => {
      await createOllamaProvider({ baseUrl: url, model: "m" }).propose(input);
    });
    await withServer((_req, res) => reply(res, "garbage"), async (url) => {
      await assert.rejects(createOllamaProvider({ baseUrl: url, model: "m" }).propose(input), MalformedModelOutputError);
    });
  } finally {
    Object.assign(console, orig);
  }
  assert.equal(lines.some((l) => l.includes("payslip") || l.includes("portal")), false);
});

test("Ollama provider: never follows a redirect — 301/302/303/307/308 make a case and forward nothing", async () => {
  const { evaluateWithModelGuardrails } = await import("./model-provider.ts");
  // Server B stands in for any other host: it must never receive a request, so no worker text can leave.
  let bHits = 0;
  let bBody = "";
  await withServer((_req, res, body) => { bHits += 1; bBody += body; reply(res, good); }, async (bUrl) => {
    for (const status of [301, 302, 303, 307, 308]) {
      await withServer((_req, res) => { res.writeHead(status, { location: `${bUrl}/api/chat` }); res.end(); }, async (aUrl) => {
        const logs: OllamaLogEntry[] = [];
        const provider = createOllamaProvider({ baseUrl: aUrl, model: "qwen3:8b", log: (e) => logs.push(e) });
        assert.equal(await provider.propose(input), null, `status ${status}`);
        assert.equal(logs[0]!.outcome, "redirect", `status ${status}`);
        const decision = await evaluateWithModelGuardrails(
          { raw_worker_text: WORKER_TEXT, automation: "auto", kill_switch_enabled: true, approved_english_cards: [] },
          provider,
        );
        assert.equal(decision.outcome, "fallback_intake", `status ${status}: a redirect becomes a case`);
      });
    }
  });
  assert.equal(bHits, 0, "The redirect target received a request");
  assert.equal(bBody.includes("payslip"), false, "Worker text was forwarded");
});
