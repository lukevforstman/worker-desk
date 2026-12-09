# ENG-02 proposed work order · Slice 2 fixed routing

**PROPOSED.** Control Room assessment and Luke's authorization are pending. Verified planning baseline `94531e4f0470f60f8e72628c9d812472257ec5e9` includes the accepted Slice 1. At dispatch, pin the approved main SHA and name one exclusive ENG-02 executor and an independent reviewer.

**Proposed branch** `eng-02/slice-2-fixed-routing`. Own `src/core/routing/`, its colocated tests and the assignment receipt. Use shared fixtures and contracts read-only. ENG-00 owns manifests, CI and any separately approved shared fixture changes.

Inputs are [K02](../requirements.md), [ADR-002](../adr/ADR-002-staged-assistant-swappable-model.md), [frozen states and actions](../../contracts/states.md#6-proposed-actions-and-validation-stage-1-rules-stage-2-model), [approved synthetic FAQ cards](../../fixtures/faq-cards.json), and [acceptance scenarios](../../acceptance/acceptance-checklist.md).

## Deliverable

Build a deterministic decision function over the frozen inbound event, an in-memory fictional transcript supplied by the harness, trusted conversation automation and first-contact state, synthetic FAQ cards, a fixed UTC clock and deterministic test IDs. Keep transcript text out of event envelopes, decisions, case summaries, errors and logs. Output a frozen rules action linked to the event and conversation. Produce a matching Slice 1 effect for `answer_faq` or `create_case`, with exactly one effect and its existing reference constraints. Keep `safety_route` and `handoff_human` as decision-only outputs pending a separately authorized persistence path.

Check safety and explicit requests for a person before FAQ matching. Attachments go to intake without fetching media. Deny automatic FAQ on human-controlled conversations, unsupported locale and absent eligibility context. Use a documented fixture-derived alias map and select one current approved card for the intent, supported English locale and environment. Test date edges with the supplied clock. Use the exact versioned text and reference. No match or conflicting eligible matches fall back to the applicable human queue. Use redacted fixed summaries.

The existing FAQ-PAYSLIP-LOCATION v1/en fixture lacks first-contact disclosure. Use that card for A1 with an established synthetic conversation. A1a remains gated on approved disclosure-bearing wording and an authorized integration path. A first-contact fixture lacking that wording must produce no automatic FAQ.

## Proposed verification

| Scope | Measurable fixture evidence |
| --- | --- |
| SUP-01 · A1 core portion | Fixture 01 produces one accepted action and pending FAQ effect with the exact fixture text and card reference. Assert zero FAQ effects for draft, retired, stale, future-effective, wrong-environment, unknown-locale, human-state and missing-context variants. |
| SUP-02 · A2 routing portion | Fixture 02 produces one matching restricted payroll case action/effect. Acknowledgment, repeated-issue convergence and human closure are later work. |
| A5a–b | Fixtures 07 and 08 produce human cases with no media fetch or unauthorized FAQ. |
| SUP-05 · A5c | Both approved housing cards matching the same input produce one operations case with no FAQ. |
| SUP-10 · A5e decision portion | An explicit synthetic request for a person with a matching FAQ trigger produces `handoff_human` without requiring an explanation. |
| SUP-12 · A6 decision portion | Fixture 10 with a competing FAQ trigger produces urgent `safety_route` and no FAQ. |
| SUP-04 · A9 routing portion | Fixture 09 produces a time-sensitive operations case decision. Use a reviewed fictional deadline recipe. Staff outcome and closure are later work. |

Run `git diff --check`, `npm run check`, `npm test`, `npm run test:baseline`, `npm run test:integration` and `node --test "src/core/routing/**/*.test.ts"`. Verify test discovery explicitly and arrange any necessary CI registration through ENG-00 after real tests exist. Report route coverage as partial against the reviewed SHA. Preserve A3c–g and migration tests. ENG-04 owns integrated acceptance.

**Dispatch and stop conditions:** Luke authorizes the order, Control Room confirms readiness and the independent reviewer confirms the fixture recipes, including eligibility dates and synthetic fallback ownership. Use Slice 1's accepted boundary without widening it. Case lifecycle, staff handback, provider integration, dispatch, kill-switch and reply-window enforcement, Stage 2 models and real policy are outside this order. Stop on a contract or ownership conflict.
