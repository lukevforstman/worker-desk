# ENG-01 proposed work order · Synthetic WhatsApp adapter

**PROPOSED.** Control Room assessment and Luke's authorization are pending. Verified planning baseline `94531e4f0470f60f8e72628c9d812472257ec5e9` includes the accepted Slice 1. At dispatch, pin the approved main SHA and name one exclusive ENG-01 executor and an independent reviewer.

**Proposed branch** `eng-01/synthetic-whatsapp-adapter`. Own `src/adapter/meta/`, its colocated tests, `docs/runbooks/provider-*.md` if needed and the assignment receipt. Use [shared fixtures](../../fixtures/meta/), [frozen contracts](../../contracts/states.md#1-ingress-classification-adapter-eng-01) and [K02](../requirements.md) read-only. ENG-00 owns manifests, CI and shared fixtures. [ADR-001](../adr/ADR-001-own-core-official-transport.md) and [ADR-003](../adr/ADR-003-stack-hosting-login.md) govern the transport seam.

## Deliverable

Exercise the ingress handler in process with fictional Meta-shaped fixtures. Verify the raw-body `X-Hub-Signature-256` HMAC before parsing, with constant-time comparison and test-generated signing material. Missing, malformed, invalid or altered signatures must return non-200 and invoke neither sink. Process supported entry changes independently and apply the configured environment, WABA and phone-number allowlist and the staging sender gate. Derive a salted opaque `worker_ref`, an environment/inbox/worker-scoped conversation and the canonical `<environment>:<phone_number_id>:<wamid>` key. Set `signature_verified` only after successful verification. Keep transcript content outside the normalized event and use its nullable `text_ref` for protected fixture text.

Use an injected async inbound sink that resolves only with a committed or durable replay outcome. Return HTTP 200 after all eligible events have completed. A later write failure in a batch returns non-200 and earlier committed events remain available for replay. Slice 1 takes a supplied decision and effect, so composition with routing and durable storage requires a later integration test. The adapter fixture sink exercises the acknowledgment boundary.

Send status observations only to a separate scoped sink keyed by the outbound provider message ID. Matching and state advancement belong to the core. Statuses create no work. Ignore unsupported fields, account errors and out-of-scope events with redacted classifications. Keep message text, raw bodies, phone numbers, BSUIDs and signing material out of diagnostics.

## Proposed verification

| Scope | Measurable fixture evidence |
| --- | --- |
| SUP-01/SUP-02 · A3a and A3g adapter portions | Fixture 03 emits two separate worker conversations. Scoped fixture variants prove distinct environment and inbox keys and stable identity for a fixed BSUID in a scope. |
| A3b adapter portion | Replay 01 and 03 with unchanged canonical dedupe keys. Hold the final receipt and prove that HTTP 200 waits. A later sink failure returns non-200 and a retry recognizes the durable replay receipt. |
| A5a adapter portion | Fixture 07 emits attachment metadata without raw media or download. |
| A5d adapter portion | Fixtures 04–06 dispatch only delivery observations, such as a scoped unmatched status. Fixture 13 emits a redacted non-input classification and invokes neither sink. Cover mixed message and status changes. |
| A8a–c | Fixtures 11 and 12 produce zero work for wrong inbox and an unlisted staging sender. Missing, malformed, wrong and body-tampered signatures return non-200 with zero sink calls. |
| Normalization | Eligible messages from 01–03 and 07–10 validate against the frozen event contract. Exercise entry/change scope gates independently and the frozen batch limit. |

Run `git diff --check`, `npm run check`, `npm test`, `npm run test:baseline`, `npm run test:integration` and `node --test "src/adapter/meta/**/*.test.ts"`. Verify explicit test discovery and arrange any needed shared CI registration through ENG-00. Record seam results separately from durable integrated acceptance and phone evidence. Use the frozen rules for handling statuses, errors and acknowledgment. Stop on a contract or ownership conflict.

**Authorization limits:** Fixture execution is local. Live accounts, numbers, webhooks, provider calls, sending, media downloads, paid tooling and deployment require separate owner authorization. An authorized fixture adapter can proceed independently of Slice 2 within the roadmap staffing and ownership rules.
