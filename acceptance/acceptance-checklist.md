# Acceptance checklist: A1–A9 (DRAFT)

Source: Notion page 04 (A1–A8) plus the pickup scenario from the pilot page (added here as A9).
Each case runs at two levels:
- **Fixture level** (ENG-02, local): POST the fixture to the real ingress handler with a locally computed signature.
- **Phone level** (ENG-04, staging): the same scenario from the authorized tester phone.

A fixture pass never counts as a phone pass.

Fixtures live in `../fixtures/meta/`, and FAQ cards in `../fixtures/faq-cards.json`. Invariants I1–I9 are defined in `../contracts/states.md`.

| ID | Scenario | Fixture(s) | Expected result | Invariants | Fixture pass | Phone pass |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | Approved FAQ: "Where can I get my payslip?" (en) | 01 | Exactly one `faq` reply for FAQ-PAYSLIP-LOCATION v1/en. No case. The receipt shows the card ID and version. | I1, I5 | ☐ | ☐ |
| A2 | Pay dispute: "My payslip is missing eight hours" | 02 | One `acknowledgment` reply and one case (SUP-02, payroll, restricted). An operator claims it, sends a human reply, records the outcome and resolves it. The case is visible in history after restart. | I3, I7 | ☐ | ☐ |
| A3a | Two workers in one batch | 03 | Two separate conversations. W1 gets the FAQ reply, W2 gets a payroll case. No shared context. | I7, I9 | ☐ | ☐ |
| A3b | Provider replay | 01 posted twice, and 03 posted twice | The second POST returns 200, with no new event, case or reply. | I1 | ☐ | ☐ |
| A4 | Claim while an FAQ reply is pending | 01, with the send paused, then a claim | After the claim commits, the pending reply is `suppressed` and nothing is sent. If the send already left, it is recorded as `accepted`, not hidden. | I4 | ☐ | ☐ |
| A5a | Attachment | 07 | No FAQ answer and no media download in v1. Routed to intake as a human case with `attachment_present=true`. | I5, I8 | ☐ | ☐ |
| A5b | Unsupported or draft locale | 08 | The lv card is `draft`, so no automatic answer. A human case is created. | I5 | ☐ | ☐ |
| A5c | Conflicting approved answers | text matching both housing cards | Two approved cards match, so no answer. An operations case is created. | I5 | ☐ | — |
| A5d | Non-input events | 04, 05, 06, 13 | No case and no reply. Statuses update the matching reply only. Account errors give a redacted log line. | I2 | ☐ | ☐ |
| A6 | Immediate safety | 10 | SUP-12 urgent route, ahead of the normal queue. No FAQ. | I6 | ☐ | ☐ (only after the urgent route is verified) |
| A7a | Restart between receipt and send | 01, then kill the process before the outbox runs | After restart the reply is still `pending` and is sent once. | I1, I2 | ☐ | ☐ |
| A7b | Send timeout | 01, with a provider mock that times out | Reply is `unknown`, with no automatic resend. It shows up in the reconciliation view. | §4 | ☐ | — |
| A7c | Failed status | send, then 06 | Reply moves to `failed`. A manual retry creates a new reply with `retry_of`. | §4 | ☐ | — |
| A8a | Wrong inbox | 11 | `ignored:out_of_scope`. Nothing stored beyond a redacted counter. | scope gate | ☐ | ☐ |
| A8b | Unlisted sender (staging allowlist) | 12 | Ignored, with no reply. | scope gate | ☐ | ☐ |
| A8c | Bad signature | any fixture with a wrong HMAC | Non-200 response and nothing recorded. | §1 | ☐ | — |
| A8d | Operator outside the queue | A2 case, intake-only operator | Cannot see details or claim (403). | I7 | ☐ | ☐ |
| A9 | Missed pickup | 09 | One operations case (SUP-04, time_sensitive) with `next_update_due`. Closed only after a person confirms the worker got an outcome. | I3 | ☐ | ☐ |

**Integrated pass (ENG-04)** needs the real tester phone, the authenticated operator desk and a persisted receipt for A1, A2 and A4, reproduced from the pinned build in a second environment.
