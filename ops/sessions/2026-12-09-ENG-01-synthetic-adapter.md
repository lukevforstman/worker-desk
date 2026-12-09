# Session receipt · ENG-01 synthetic WhatsApp adapter

- **Ticket / agent / time:** ENG-01 synthetic adapter / Claude Code (exclusive ENG-01 executor) / 2026-12-09, about 14:15–15:00 CET (Europe/Amsterdam). SUP-01 and SUP-02 fixture inputs. Adapter portions of A3a, A3b, A3g, A5a, A5d and A8a–c, plus I2 and I9.
- **Repository + branch + SHAs + dirty?:** `lukevforstman/worker-desk`, branch `eng-01/synthetic-whatsapp-adapter`. Base `0008533ad35d0cf20ab6b115adda65afeb0301bd`. Tested implementation commit `c92ceed1f0913df4a28d11e2d1a60ba7862a3be7`. The working tree was clean apart from this receipt.
- **Release (VERIFIED):** [ENG-00 pinned release](https://github.com/lukevforstman/worker-desk/pull/12#issuecomment-7551851815) on base `0008533`. [ENG-04 fixture PASS and Control Room readiness](https://github.com/lukevforstman/worker-desk/pull/12#issuecomment-7551637546). [Luke's designation](https://github.com/lukevforstman/worker-desk/pull/12#issuecomment-7537774028) also approves `META_STAGING_BSUID_ALLOWLIST` and fail-closed staging admission. Main CI on `0008533` was green.
- **Sources read:** `AGENTS.md`, `STATE.md`, the [work order](../../docs/work-orders/ENG-01-synthetic-whatsapp-adapter.md), the [preflight](2026-12-09-ENG-01-synthetic-adapter-preflight.md), [K02](../../docs/requirements.md), frozen `contracts/` (inbound-event, reply, case, conversation, states §1, §5 and §6), fixtures `fixtures/meta/01–13`, the [ENG-02 Slice 2 work order](../../docs/work-orders/ENG-02-slice-2-fixed-routing.md) (receipt boundary only), `src/core/persistence/persist.ts` (`PersistReceipt` shape, read-only), and Notion page 13 (owner decision record, Phase 2 entry, read 2026-12-09).
- **Approved scope:** `src/adapter/meta/`, colocated tests and this receipt. No provider runbook was needed, because there is no live setup. No manifest, CI, fixture, contract, `.env.example` or core edits.

## Change plan followed

DELETE `src/adapter/meta/.gitkeep`. CREATE `config.ts` (injected config, fail-closed staging admission), `signature.ts` (raw-body HMAC, constant-time compare), `normalize.ts` (envelope preflight, scope gates, BSUID identity, frozen event and status observation), `receipt.ts` (durable receipt validation), `ingress.ts` (handler), `test-support.ts` (fixture store, signing and ajv helpers, test-only) and `ingress.test.ts`. CREATE this receipt.

## Behaviour

| Rule | Implementation |
| --- | --- |
| Signature | `X-Hub-Signature-256: sha256=<64 hex>` over the exact raw bytes, checked with `timingSafeEqual` before parsing. A missing, malformed, wrong, tampered or repeated header returns 401 and calls neither sink. |
| Batch preflight | The whole body is parsed and normalized before any sink call. Message and status candidates from every `messages` change count toward the limit, including out-of-scope ones. 1,000 is accepted and 1,001 returns 413. A malformed envelope or malformed in-scope candidate returns 400, even when valid siblings are present. |
| Scope | `entry.id` must be on the WABA allowlist and `metadata.phone_number_id` must map to a configured inbox. Otherwise the candidates are ignored as `out_of_scope` without deeper validation. A POST with only unauthorized candidates returns 200 with no sink calls. |
| Staging sender gate | In `staging`, only exact BSUIDs in the injected allowlist are admitted. An absent or empty list, or any blank or non-string entry, admits nobody. There is no phone-number fallback. The gate does not apply in `local`. |
| Identity | `worker_ref` = HMAC-SHA256(salt, BSUID) in hex. A missing, blank or non-string `from_user_id` makes the POST invalid, even when `from` holds a phone number. `conversation_id` = `conv-` plus a hash of environment, inbox and `worker_ref`. |
| Event | Frozen inbound-event v1.0. `dedupe_key` is `<environment>:<phone_number_id>:<wamid>`. `event_id` is a fresh UUID for each delivery. `text_ref` is `transcript:<dedupe_key>`, and the body and any media caption travel beside the event as `transcript`. Media is never fetched, and media IDs are dropped. `locale_hint` is null. |
| Receipt | The inbound sink must return `{status: committed or replay, dedupe_key, environment, inbox_id, worker_ref, conversation_id, event_id, action_id, effect: {kind: case or reply, id}}` matching the input. Event and action IDs must be UUIDs. A reply ID must be a UUID, and a case ID must be a non-blank string. `committed` must echo the input `event_id`, while `replay` may return the original. Anything else counts as failure. |
| Order and failure | Candidates are processed in input order: by change, then messages before statuses. The first sink error, invalid receipt or status sink error returns 500 and stops. Earlier commits stay, and a retry uses the same canonical keys. |
| Statuses | `{environment, inbox_id, provider_message_id, status, provider_timestamp, error_code}` goes only to the status sink. Recipient phone and BSUID are dropped. Fixture 13, unsupported fields and changes with no candidates count as `non_input`. |
| Diagnostics | One line per request: outcome, HTTP status, counts, ignored counts and the failed candidate index. It holds no text, identities, wamids, raw body, error messages or signing material. |

## Commands run + real results (Node v24.23.0, npm 11.21.3)

| Command | Result |
| --- | --- |
| `npm ci --ignore-scripts --no-audit --no-fund --engine-strict` | PASS, 195 packages, no lockfile change |
| `git diff --cached --check` | PASS |
| `npm run check` | PASS |
| `npm test` | PASS 21/21, 0 skipped, 0 todo |
| `npm run test:baseline` | PASS 15/15, 0 skipped, 0 todo |
| `node --test "src/adapter/meta/**/*.test.ts"` | PASS 31/31, 0 skipped, 0 todo, about 240 ms |
| `npm run test:integration` | BLOCKED locally, exit 1, 9/9 failed with `Could not find a working container runtime strategy`. This cloud container has no Docker. Control Room accepted that PostgreSQL regression evidence comes from PR CI. ENG-01 changes no core or migration file. |

**VERIFIED mutation check:** I applied eight deliberate faults one at a time to a scratch copy, then restored the files. The faults were: accept every receipt, bypass the signature check, remove the staging gate, stop awaiting the sink, allow 1,001 candidates, fall back to the phone number for identity, skip the committed `event_id` check, and continue after a sink failure. Each one failed at least one adapter test.

## What the fixture sink proves, and what it does not

- **Proves (VERIFIED, handler boundary):** signature, scope and staging gates. Identity and frozen normalization, checked against the contract with strict ajv for fixtures 01–03 and 07–10. Batch preflight with zero sink calls on rejection. HTTP 200 waits for the last valid receipt. Invalid receipts fail. Stop-on-failure and retry keep the original canonical keys. Statuses stay separate. Diagnostics are redacted. No network imports.
- **Does not prove:** durable integrated acceptance. `FixtureStore` is in memory. It shows that the adapter accepts a replay receipt, but it does not show that the core produces one. These items still need the real adapter-to-core connection:
  1. A composition layer that calls routing (Slice 2) and persistence (Slice 1). It must add the adapter scope fields (`dedupe_key`, `environment`, `inbox_id`, `worker_ref`, `conversation_id`) to `PersistReceipt`, or map them, and store the transcript under `text_ref`.
  2. **Integration gap, decided by Luke on 2026-12-09 at 14:22 CET (REPORTED):** Slice 2 currently makes `safety_route` and `handoff_human` decision-only. Luke approved saving safety and human-handoff cases durably before confirming receipt, and a repeated message keeps one case. ENG-00 prepares the work order for his review. That work is outside this PR. The adapter already accepts a durable `case` receipt, so no adapter change is expected. Until that work order lands, the adapter returns 500 for these paths when composed.
  3. Status matching and state advancement in the core, including unmatched or out-of-order statuses.
  4. An HTTP server, raw-body capture, and the webhook GET challenge (`META_VERIFY_TOKEN`), which are not in this order.
  5. Runtime registration of `META_APP_SECRET`, `WORKER_REF_SALT`, the allowlists and `META_STAGING_BSUID_ALLOWLIST`, which belongs to ENG-00.

## Still unverified

- PostgreSQL regression on this branch until PR CI runs. The adapter suite is not in CI yet: `npm test` does not discover `src/adapter/meta/**`, and adding it to CI is an ENG-00 handoff.
- The real Meta payload variants beyond the synthetic fixtures. The behaviour against live Meta is UNKNOWN by design.
- I checked the Node 24 download only against the nodejs.org SHA-256 list, not its GPG signature.

## Scope issues or conflicts found

None in owned paths. The decision-only safety and handoff gap above is a cross-track integration issue, not an adapter change.

## Owner decision needed

None open for this PR. Luke decided on 2026-12-09 (14:22 CET) that safety and human-handoff cases are saved before receipt is confirmed, with one case per repeated message. ENG-00 prepares that work order for his review.

## Independent reviewer / review revision and status

ENG-04 (separate ChatGPT session) for independent testing, and ENG-00 for integration review. Pending at the implementation commit above.

## Next owner + next smallest step

ENG-00: prepare the safety and handoff durable-case work order for Luke's review, do the integration review, and register `node --test "src/adapter/meta/**/*.test.ts"` in CI. ENG-04: rerun the listed commands from a clean checkout at the PR head. Luke: merge decision.

## Proposed STATE.md update (for the authorized writer)

ENG-01 synthetic adapter implemented on `eng-01/synthetic-whatsapp-adapter` (draft PR). Adapter tests pass 31/31 locally on Node 24. It waits on ENG-00 integration review, and ENG-04 independent testing. Luke approved durable safety and handoff cases, and ENG-00 prepares that work order.
