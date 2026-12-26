// RED-first tests for reality-audit-blockers-a01-a02-a06-a17:
//   - A01: Fail-closed env-backed staff auth in staging (zero username===password fallback),
//          explicit local-only fallback, zero username hints in desk/index.html
//   - A17: Zero live staging wildcard-DNS host or VPS IPv4 in tracked public repo files
//   - A18: Login per-IP failure rate-limit / backoff helper returning retryAfterSeconds
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createLoginRateLimiter } from "./desk-server.ts";
import { loadDeskStaffPasswords, verifyDeskStaffLogin } from "./desk-store.ts";

test("A01: staging staff auth is strictly env-backed and fail-closed (rejects username===password and missing env)", () => {
  // 1. Missing env passwords in staging -> ALL staff accounts fail closed
  const emptyMap = loadDeskStaffPasswords({});
  assert.equal(verifyDeskStaffLogin("joost", "joost", "staging", emptyMap), null);
  assert.equal(verifyDeskStaffLogin("elvijs", "elvijs", "staging", emptyMap), null);
  assert.equal(verifyDeskStaffLogin("dorine", "dorine", "staging", emptyMap), null);

  // 2. Blank/whitespace-only env passwords -> fail closed
  const blankMap = loadDeskStaffPasswords({
    DESK_STAFF_PASSWORD_JOOST: "   ",
    DESK_STAFF_PASSWORD_ELVIJS: "",
    DESK_STAFF_PASSWORD_DORINE: "\t\n",
  });
  assert.equal(verifyDeskStaffLogin("joost", "   ", "staging", blankMap), null);
  assert.equal(verifyDeskStaffLogin("joost", "joost", "staging", blankMap), null);

  // 3. Configured env passwords -> reject username===password & wrong password, accept exact env password
  const envMap = loadDeskStaffPasswords({
    DESK_STAFF_PASSWORD_JOOST: "Synth-Joost-Secret-91!",
    DESK_STAFF_PASSWORD_ELVIJS: "Synth-Elvijs-Secret-92!",
    DESK_STAFF_PASSWORD_DORINE: "Synth-Dorine-Secret-93!",
  });
  assert.equal(verifyDeskStaffLogin("joost", "joost", "staging", envMap), null);
  assert.equal(verifyDeskStaffLogin("elvijs", "elvijs", "staging", envMap), null);
  assert.equal(verifyDeskStaffLogin("dorine", "dorine", "staging", envMap), null);
  assert.equal(verifyDeskStaffLogin("joost", "synth-joost-secret-91!", "staging", envMap), null, "Staging env password match must be case-sensitive");

  const okJoost = verifyDeskStaffLogin("joost", "Synth-Joost-Secret-91!", "staging", envMap);
  assert.equal(okJoost?.actor, "staff-joost");
  assert.equal(okJoost?.role, "staff");
  assert.equal(verifyDeskStaffLogin("elvijs", "Synth-Elvijs-Secret-92!", "staging", envMap)?.actor, "staff-elvijs");
  assert.equal(verifyDeskStaffLogin("dorine", "Synth-Dorine-Secret-93!", "staging", envMap)?.actor, "staff-dorine");

  // 4. Local-only dev fallback when env password unset; env password still overrides when set
  assert.equal(verifyDeskStaffLogin("joost", "joost", "local", emptyMap)?.actor, "staff-joost");
  assert.equal(verifyDeskStaffLogin("joost", "joost", "local", envMap), null, "Explicit env password overrides local fallback");
  assert.equal(verifyDeskStaffLogin("joost", "Synth-Joost-Secret-91!", "local", envMap)?.actor, "staff-joost");
});

test("A01: desk/index.html login form exposes zero staff username hints", () => {
  const html = readFileSync(new URL("../../desk/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /\bjoost\b/i, "Login HTML must not hint staff username joost");
  assert.doesNotMatch(html, /\belvijs\b/i, "Login HTML must not hint staff username elvijs");
  assert.doesNotMatch(html, /\bdorine\b/i, "Login HTML must not hint staff username dorine");
});

test("A17: tracked public repository files contain zero live staging host or real VPS IPv4", () => {
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const badHost = new RegExp(
    [
      ["sslip", "io"].join("\\."),
      [2, 24, 145, 11].join("-"),
      [2, 24, 145, 11].join("\\."),
    ].join("|"),
    "i",
  );
  const hits: string[] = [];
  for (const file of tracked) {
    if (/\.(png|jpg|webp|ico|woff2?)$/i.test(file)) continue;
    const text = readFileSync(file, "utf8");
    if (badHost.test(text)) hits.push(file);
  }
  assert.deepEqual(hits, [], `Tracked public files must not contain live staging host or VPS IP: ${hits.join(", ")}`);
});

test("A18: login rate limiter applies per-IP backoff after repeated failed attempts and clears on success", () => {
  let nowMs = Date.parse("2026-12-26T22:00:00.000Z");
  const limiter = createLoginRateLimiter({ maxFailures: 5, baseBackoffMs: 30_000, maxBackoffMs: 300_000 });

  for (let i = 0; i < 4; i += 1) {
    assert.equal(limiter.check("203.0.113.10", nowMs).allowed, true);
    limiter.recordFailure("203.0.113.10", nowMs);
  }
  // 5th failure triggers 30s backoff
  limiter.recordFailure("203.0.113.10", nowMs);
  const blocked = limiter.check("203.0.113.10", nowMs);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 30);

  // Separate IP is unaffected
  assert.equal(limiter.check("203.0.113.11", nowMs).allowed, true);

  // Still blocked at +15s; unblocked at +30s
  assert.equal(limiter.check("203.0.113.10", nowMs + 15_000).allowed, false);
  nowMs += 30_000;
  assert.equal(limiter.check("203.0.113.10", nowMs).allowed, true);

  // Another failure doubles backoff to 60s
  limiter.recordFailure("203.0.113.10", nowMs);
  const blocked2 = limiter.check("203.0.113.10", nowMs);
  assert.equal(blocked2.allowed, false);
  assert.equal(blocked2.retryAfterSeconds, 60);

  // Success after backoff resets failure counter
  nowMs += 60_000;
  limiter.recordSuccess("203.0.113.10");
  limiter.recordFailure("203.0.113.10", nowMs);
  assert.equal(limiter.check("203.0.113.10", nowMs).allowed, true);
});
