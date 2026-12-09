# ENG-02 Slice 2 · Fixture review and implementation preflight

**Status:** HOLD for independent fixture confirmation and Control Room readiness. **VERIFIED candidate base:** PR #10 merged at `a6ce4c973223b88e3708a18b9a12b37205a8d459`, matching the approved tree. Check the [ENG-00 baseline record](2026-12-09-ENG-00-phase-2-dispatch.md) before release. If main advances, the readiness decision must name the newly verified SHA.

**REPORTED ownership:** Codex is Luke's conditional exclusive ENG-02 executor. The independent reviewer is unassigned. Luke must confirm a separate reviewer and that reviewer must confirm this fixture package. Codex remains ENG-00 for preparation until an explicit sequential handoff. **Branch** `eng-02/slice-2-fixed-routing`. Own `src/core/routing/`, its colocated tests, and an assignment receipt. Shared fixtures, contracts, manifests, migrations and CI are read-only for this assignment. [Approved work order](../../docs/work-orders/ENG-02-slice-2-fixed-routing.md)

## Fixture defaults for independent review

- **PROPOSED inputs:** Use the existing synthetic Meta fixtures for reference metadata. Build frozen normalized events in process. Read each fixture's provider message ID, account and phone-number ID for the canonical key and the configured inbox mapping. Keep `text_ref: null` and supply text only to the fixture harness. Use fixed fictional scoped worker/conversation references and deterministic fixture UUIDs. Use already-normalized inputs so ENG-02 can run without ENG-01.
- **PROPOSED defaults:** Use the `local` inbox, established `auto` conversation, locale `en`, and clock `2026-12-10T12:00:00Z` unless a row varies them. Use [the frozen envelopes](../../contracts/states.md) and [fixture FAQ cards](../../fixtures/faq-cards.json). Review a fixed Unicode normalization, case-folding and punctuation-to-space rule with word-bounded alias matching. Collect distinct intents before selecting a card. Payroll cases are restricted and routine. General intake fallback uses the existing SUP-11 synthetic uncertainty route, routine severity and a fixed redacted summary. Control Room and the independent reviewer must confirm these fixture defaults.

## Proposed fixture recipes

| Scope and source | Inputs and expected result |
| --- | --- |
| SUP-01 · A1 core | [01](../../fixtures/meta/01-inbound-payslip-question.json) on the default conversation returns one `answer_faq` and one matching pending FAQ reply intent. Read FAQ-PAYSLIP-LOCATION v1/en text and reference verbatim from the card. Require matching event, decision, effect and FAQ references. |
| SUP-02 · A2 routing | [02](../../fixtures/meta/02-inbound-missing-hours.json) returns one `create_case` and a matching open SUP-02 restricted payroll case, using a fixed summary such as “Fictional payroll issue.” The result has no acknowledgment effect. |
| A5a · Attachment | [07](../../fixtures/meta/07-inbound-image-attachment.json) is an image with a caption. Add the FAQ phrase as a caption variant. Return one SUP-11 intake case, retain only the attachment indicator and required event metadata, and do not fetch media or create a reply. |
| SUP-01 · A5b unsupported locale | [08](../../fixtures/meta/08-inbound-unsupported-language.json) with locale `lv`. Add a variant using the draft card's exact alias, `algas lapiņa`. Require a human case with no FAQ, including when a draft card matches. Use SUP-11 intake for unresolved intent and the restricted SUP-01 payroll fallback for the known intent. |
| SUP-05 · A5c same-intent card conflict | Put “When can I get into the house?” in a normalized text variant. Keep both approved housing cards. Require one SUP-05 operations case, no FAQ, and the same result with card order reversed. |
| I5 · Distinct intent conflict | Combine the payslip and housing aliases in either sentence order. Keep only one approved housing card for this test so distinct-intent handling is isolated. Require one SUP-11 intake case and no FAQ. A separate input with two payslip aliases still yields one FAQ. |
| I5 · UTC date boundaries | On 01, compare `2026-12-07T23:59:59.999Z` (fallback), `2026-12-08T00:00:00.000Z` (FAQ), `2027-03-08T23:59:59.999Z` (FAQ) and `2027-03-09T00:00:00.000Z` (fallback). Use the same card and fixed input. Test impossible and inverted dates with a fictional card copy. |
| I5 · Eligibility guards and A1a boundary | Use 01 with a draft card, retired card, wrong environment, unsupported locale, unknown context, or `human` conversation. Also use first contact with the current card, which lacks disclosure. Each variant creates zero FAQ effects. First-contact wording and its integration require separate approval. |
| I8 and frozen §6 · Identifier protection | Run each specimen separately with 01: BSN-shaped `123456780` (invalid checksum), bank-account-shaped `NL00 TEST 0000 0000 00` (invalid check digits), and synthetic document-shaped `ZZ0000000`. Place it in the harness transcript, an otherwise eligible candidate FAQ text, and a candidate case summary in separate cases. Require a safe redacted fallback with no leaked specimen or raw transcript in the action, effect, durable rows, diagnostics or test output. Recheck safety and human-request priority on contaminated transcript variants. |
| SUP-10 · A5e human request | Add “I want to talk to a person” to 01. Require exactly one `handoff_human` rules decision. No effect, persistence call, durable receipt or processing acknowledgment. |
| SUP-12 · A6 safety | [10](../../fixtures/meta/10-inbound-safety.json) plus the payslip alias requires exactly one `safety_route` rules decision. No effect, persistence call, durable receipt or processing acknowledgment. |
| SUP-12 · A6 simultaneous safety and human request | Combine “Someone is hurt at work, it's not safe here”, “I want to talk to a person”, and the payslip alias. Run both orders of the first two clauses. Require exactly one `safety_route` decision with no FAQ or separate handoff decision and no persistence or acknowledgment. |
| SUP-04 · A9 routing portion | [09](../../fixtures/meta/09-inbound-pickup-missed.json) returns one matching SUP-04 operations case with `time_sensitive` severity. Use `2026-12-10T12:15:00Z` as a fixture-only next-update time for review. Staff closure and real response promises are outside this slice. |
| A3c/A3f seam · Real PostgreSQL | Route 01 and 02 separately through the accepted `persistInbound` entry point on disposable PostgreSQL using migration 0001. Check one committed event, decision and matching effect with an independent connection and receipt IDs. Replay each canonical key with fresh IDs and assert the committed IDs and unchanged row counts. Assert no call or write for the decision-only rows above. |

**VERIFIED priority basis:** [Frozen I6 and §6](../../contracts/states.md#5-invariants-the-tests-in-eng-02-and-eng-04-must-prove-these) put urgent safety ahead of an explicit human request in the fixed checks and ahead of ordinary routing. [K02](../../docs/requirements.md) keeps both ahead of FAQ. The combined-trigger outcome above is a proposed test expectation. The independent reviewer must confirm it before dispatch.

## Verification plan and stop conditions

The approved repository already pins Node 24, Kysely, pg, Ajv and PostgreSQL test tooling. Reuse the accepted persistence entry point and migration without widening them. Use a disposable loopback test database with disposable storage and cleanup. The main integration path still runs the Slice 1 suite. Use explicit future test discovery under the owned path:

```text
git diff --check
npm run check
npm test
npm run test:baseline
npm run test:integration
node --test src/core/routing/routing.test.ts
node --test src/core/routing/routing.integration.test.ts
```

ENG-00 owns any necessary shared CI registration after real tests exist. Confirm discovered route and PostgreSQL test counts, fail on missing cases, and require zero skips. Record actual fixture results separately from integrated Stage 1 acceptance. Slice 1's alternate runtime acceptance procedure does not carry forward.

**Stop before feature edits** until main is rechecked, the independent reviewer confirms these exact recipes and Control Room releases the pinned base. Report any schema mismatch, privacy concern or ownership conflict. Case-plus-acknowledgment, safety/handoff persistence, dispatch, sending, lifecycle commands, Stage 2 models, real data and live services require separate authorization.
