# ENG-01 · Synthetic WhatsApp adapter preflight

**Status:** HOLD for exclusive executor designation, independent review and Control Room readiness. **VERIFIED candidate base:** PR #10 merged at `a6ce4c973223b88e3708a18b9a12b37205a8d459`. Recheck main and CI at dispatch, including any intervening [ENG-04 checklist closeout](https://github.com/lukevforstman/worker-desk/pull/11).

**PROPOSED designation:** One dedicated Claude Code session as exclusive ENG-01 executor. Luke must confirm the named session, executor acknowledgment and an independent reviewer. Codex is conditionally assigned to ENG-02. With one available feature executor, ENG-02 starts first. With two exclusive feature executors and both releases, run in parallel using fictional fixtures.

**Branch** `eng-01/synthetic-whatsapp-adapter`. Own `src/adapter/meta/`, colocated tests, any applicable `docs/runbooks/provider-*.md` and an assignment receipt. Shared manifests, CI, fixtures and contracts stay with ENG-00. [Approved work order](../../docs/work-orders/ENG-01-synthetic-whatsapp-adapter.md)

## Required inputs and evidence

| Scope | Readiness evidence to prepare |
| --- | --- |
| SUP-01/SUP-02, fixtures 01–03 and 07–10 · A3a/A3g and A5a adapter portions | Frozen normalized envelopes, distinct scoped conversations and stable canonical keys. Reject a missing, blank or malformed BSUID even with a phone number present. Preserve attachment metadata without fetching media. |
| Fixtures 11–12 and signed variants · A8a–c | Use test-generated HMAC signing material. Wrong account, inbox or staging sender produces no unauthorized sink work. Missing, invalid or altered raw-body signatures produce non-200 before either sink. |
| Fixtures 04–06 and 13 plus mixed changes · A5d adapter portion | Statuses go only to a scoped delivery sink. Non-input changes produce redacted classifications with no worker events or replies. |
| Batch boundaries · Frozen §1 and I9 | Test 1,000 and 1,001 message/status candidates across supported changes, and a malformed in-scope candidate next to valid siblings. Require zero sink calls on failed preflight. |
| Replay and sink failures · A3b and I2 | Hold the final valid receipt and prove acknowledgment waits. Reject missing, malformed, wrong-key, wrong-scope and decision-only receipts. Return non-200 at first failure, preserve earlier commits and replay using the original keys. |

Use the approved raw-body, scope, BSUID, batch, receipt and retry rules in the work order. Inbound and delivery fixture sinks are injected in process. Durable composition with real routing and storage, and status matching, require separately verified integration. A fixture sink pass establishes the handler boundary.

## Test discovery and release

Use the locked Node 24 and schema-validation tooling. Run `git diff --check`, `npm run check`, `npm test`, `npm run test:baseline`, `npm run test:integration` and `node --test "src/adapter/meta/**/*.test.ts"`. The existing repository glob and Slice 1 integration command do not discover owned adapter tests. Verify observed adapter test counts and zero skips. Hand any shared CI registration sequentially to ENG-00 after real adapter tests exist.

**Stop before feature edits** until verified main is pinned, Luke confirms the executor and independent reviewer, the fixture and sink boundary are reviewed, and Control Room confirms readiness. Stop on a contract or ownership conflict. Live transport, outbound requests, real identities, account/webhook setup, dependencies, contract edits, spending and deployment are outside this order.
