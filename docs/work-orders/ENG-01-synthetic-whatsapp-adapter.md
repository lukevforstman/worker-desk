# ENG-01 proposed work order · Synthetic WhatsApp adapter

**PROPOSED.** Control Room assessment and Luke's authorization are pending. Verified planning baseline `94531e4f0470f60f8e72628c9d812472257ec5e9` includes the accepted Slice 1. At dispatch, pin the approved main SHA and name one exclusive ENG-01 executor and an independent reviewer.

**Proposed branch** `eng-01/synthetic-whatsapp-adapter`. Own `src/adapter/meta/`, its colocated tests, `docs/runbooks/provider-*.md` if needed and the assignment receipt. Use [shared fixtures](../../fixtures/meta/), [frozen contracts](../../contracts/states.md#1-ingress-classification-adapter-eng-01) and [K02](../requirements.md) read-only. ENG-00 owns manifests, CI and shared fixtures. [ADR-001](../adr/ADR-001-own-core-official-transport.md) and [ADR-003](../adr/ADR-003-stack-hosting-login.md) govern the transport seam.

## Deliverable

Exercise the ingress handler in process with fictional Meta-shaped fixtures. Verify the raw-body `X-Hub-Signature-256` HMAC before parsing, with constant-time comparison and test-generated signing material. Missing, malformed, invalid or altered signatures must return non-200 and invoke neither sink. Process supported entry changes independently and apply the configured environment, WABA and phone-number allowlist and the staging sender gate. Derive a salted opaque `worker_ref` only from a nonblank string BSUID (`from_user_id`). A missing or malformed BSUID makes an otherwise eligible worker message invalid, even if a phone number is present. Use an environment/inbox/worker-scoped conversation and the canonical `<environment>:<phone_number_id>:<wamid>` key. Set `signature_verified` only after successful verification. Keep transcript content outside the normalized event and use its nullable `text_ref` for protected fixture text.

### Batch and receipt behavior

Preflight the signed POST before calling either sink. For the proposed fixture limit, count message and status candidates across all supported changes of one POST. Accept up to 1,000 candidates and reject 1,001 or more with a redacted non-200. Reject a malformed batch envelope or malformed in-scope candidate with non-200 and zero sink calls, including a batch containing valid siblings. Ignore validly signed out-of-scope account, inbox or staging sender candidates. An otherwise valid unauthorized-only POST returns 200 with zero sink calls. Eligible siblings of ignored candidates still require a valid durable receipt.

Use an injected async inbound sink. A valid receipt identifies a committed or durable replay outcome for the canonical key and the same environment, inbox, worker and conversation. Require UUID event and decision IDs and a supported effect kind (`case` or `reply`) with an ID valid for its frozen envelope. A fresh delivery's committed event ID must match its input event ID. A valid replay may return original persisted IDs. Treat an absent receipt, malformed identifiers, unsupported outcome (including decision-only), or mismatched key or scope as failure. The receipt metadata describes the local adapter seam. The frozen envelopes and the accepted Slice 1 persistence interface remain the inputs for a separately tested composition.

Process eligible candidates in deterministic input order. Return HTTP 200 only after every eligible worker event has a valid durable receipt and other eligible sink work succeeds. On the first sink error or invalid receipt, return a redacted non-200 and stop processing later candidates. Earlier commits remain durable. A retry of the original batch retains the original canonical keys, replays earlier commits without duplicate work, and can complete remaining events. A corrected malformed payload still uses the original keys for the same events. Fixture doubles exercise acknowledgment and failure behavior without providing durable integrated acceptance.

Send status observations only to a separate scoped sink keyed by the outbound provider message ID. Matching and state advancement belong to the core. Statuses create no work. Ignore unsupported fields, account errors and out-of-scope events with redacted classifications. Keep message text, raw bodies, phone numbers, BSUIDs and signing material out of diagnostics.

## Proposed verification

| Scope | Measurable fixture evidence |
| --- | --- |
| SUP-01/SUP-02 · A3a and A3g adapter portions | Fixture 03 emits two separate worker conversations. Scoped fixture variants prove distinct environment and inbox keys and stable identity for a fixed BSUID in a scope. |
| A3b adapter portion | Replay 01 and 03 with unchanged canonical dedupe keys. Hold the final receipt and prove that HTTP 200 waits. A later sink failure returns non-200 and a retry recognizes the durable replay receipt. |
| A5a adapter portion | Fixture 07 emits attachment metadata without raw media or download. |
| A5d adapter portion | Fixtures 04–06 dispatch only delivery observations, such as a scoped unmatched status. Fixture 13 emits a redacted non-input classification and invokes neither sink. Cover mixed message and status changes. |
| A8a–c | Use valid signatures on wrong-account, wrong-inbox and unlisted-sender fixtures (including 11 and 12). Assert zero sink calls for unauthorized-only input. In mixed scope, commit only eligible siblings before returning 200. Missing, malformed, wrong and body-tampered signatures return non-200 with zero sink calls. |
| Worker identity and batch preflight · I9 and frozen §1 | Remove, blank and give a non-string value to `from_user_id`, including a variant with a phone number present. Assert non-200 and zero sink calls. Exercise the 1,000/1,001 limit across changes and a partly malformed in-scope batch alongside valid siblings. |
| Receipt failure and retry · I2 | Test absent and malformed receipts, mismatched key and scope, and an unusable or decision-only outcome. Require non-200 and no later sink calls. Test failure after an earlier commit, followed by a retry with a valid original-ID replay receipt and newly committed remaining work. |
| Normalization | Eligible messages from 01–03 and 07–10 validate against the frozen event contract. Exercise entry/change scope gates independently. |

Run `git diff --check`, `npm run check`, `npm test`, `npm run test:baseline`, `npm run test:integration` and `node --test "src/adapter/meta/**/*.test.ts"`. Verify explicit test discovery and arrange any needed shared CI registration through ENG-00. Record seam results separately from durable integrated acceptance and phone evidence. Use the frozen rules for handling statuses, errors and acknowledgment. Stop on a contract or ownership conflict.

**Authorization limits:** Fixture execution is local. Live accounts, numbers, webhooks, provider calls, sending, media downloads, paid tooling and deployment require separate owner authorization. An authorized fixture adapter can proceed independently of Slice 2 within the roadmap staffing and ownership rules.
