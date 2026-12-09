# Stage 1 acceptance checklist · A1–A10

Source: [approved K02](../docs/requirements.md) and [Notion page 04](https://app.notion.com/p/43085cf96b7e81f29ab5fb0eb6ae88d0). A9 remains missed pickup. A10 is the 24-hour reply window, which older Notion text called A9.

- **Core fixture level:** ENG-02 tests normalized synthetic events with local PostgreSQL. [Slice 1](../docs/work-orders/ENG-02-slice-1-persistence.md) is independent of ENG-01 and live Meta services.
- **Adapter fixture level:** ENG-01 tests locally signed fictional provider fixtures against its ingress handler. ENG-03 owns staff access and desk checks. ENG-04 independently verifies integrated fixture behavior.
- **Phone level:** ENG-04 needs a separately authorized tester and test identity. Fixture results are distinct from phone evidence.

All unchecked boxes and `Pending` statuses require execution evidence. Historical IDs and their scenarios are retained.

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

Existing cases are assigned to ENG-01 for A8a–c and adapter portions of A3/A5d, ENG-02 for core routing and persistence behavior, and ENG-03 for desk and staff access behavior in A2/A8d. ENG-04 owns the independent integrated acceptance verdict.

## Slice 1 persistence

The fixture coverage and checkpoint boundaries are defined in the [work order](../docs/work-orders/ENG-02-slice-1-persistence.md#acceptance-and-fixture-coverage). ENG-02 owns the suite. A reviewer independent of the author runs it at the exact candidate SHA.

**ENG-04 acceptance · PASS.** Reviewed implementation `145307f59d2baf3e49cfcc69452b5bb0997f1356` and merged main `94531e4f0470f60f8e72628c9d812472257ec5e9` have identical file contents. Migration 0001 applied, rolled down and reapplied on disposable PostgreSQL. A3c–g passed. Main CI recorded 29 passing PostgreSQL results, zero failures, skips or todos, and removal of the disposable container. [Transferred independent acceptance and owner exception](https://github.com/lukevforstman/worker-desk/pull/9#issuecomment-7535163557) · [Merged-main PostgreSQL evidence](https://github.com/lukevforstman/worker-desk/actions/runs/48192484992/job/147923633795#step:9:1)

**Runtime exception for Slice 1 only.** Independent local reproduction was unavailable. Luke accepted independent source-code inspection and independently verified GitHub PostgreSQL runtime evidence for this slice. The usual independent execution requirement applies to subsequent slices.

| ID | Scenario | Expected result | Owner | Status |
| --- | --- | --- | --- | --- |
| A3c | Atomic normalized intake | Each valid fixture commits one event, one decision and its single supplied case or pending reply intent. Success is returned only after commit. | ENG-02 | PASS |
| A3d | Forced rollback and retry | Failure after the event, decision or effect write and before commit leaves zero new rows for the attempt. A later retry commits exactly one complete result. | ENG-02 | PASS |
| A3e | Concurrent duplicate | Two independent DB connections race on the same canonical key. Exactly one complete result exists and both callers resolve to its IDs. | ENG-02 | PASS |
| A3f | Durable replay after restart | Reopen the core with a new process and DB pool after a committed result, including a simulated lost receipt. Replay returns the original IDs and outcome without adding rows. | ENG-02 | PASS |
| A3g | Worker, environment and inbox isolation | Two workers stay separate. Reusing the same provider message ID in a different environment or configured inbox resolves only to that scope. A mismatched worker or scope reference cannot retrieve or attach another scope's result. | ENG-02 | PASS |

## Additional Stage 1 scenarios

These scenarios retain their IDs for work orders and review. Their implementation is outside Slice 1.

| ID | Scenario | Expected result | Owner | Status |
| --- | --- | --- | --- | --- |
| A1a | First-contact disclosure | Approved first FAQ or case acknowledgment uses the exact approved English wording with disclosure and a way to ask for a person. Exactly one reply intent is created for the message. | ENG-02, ENG-04 verifies | Pending |
| A2a | Concurrent inputs for the same issue | Two distinct inbound events for the same conversation and SUP converge on one open case. Exactly one queue owns it. | ENG-02, ENG-04 verifies | Pending |
| A4a | Competing claims | Concurrent claims with the same expected revision produce one assignee, one case transition and one takeover. | ENG-02, ENG-04 verifies | Pending |
| A4b | No implicit or unauthorized handback | A resolved case alone or a restart leaves automation in `human`. Reject handback with unresolved cases, a stale revision, or missing permission. | ENG-02, ENG-04 verifies | Pending |
| A4c | Authorized handback | With all cases resolved, an explicit authorized handback records one actor/time transition. Only future eligible input can create an FAQ reply. Suppressed work and replay stay inert. | ENG-02, ENG-04 verifies | Pending |
| A4d | Reopen and repeated handback races | A reopen that commits before the eligibility check prevents handback. Repeating a completed handback produces no second transition. | ENG-02, ENG-04 verifies | Pending |
| A5e | Explicit human request | A synthetic request for private help or a person bypasses FAQ, requires no explanation, and routes the fixture to authorized staff without details in shared alerts. | ENG-02 and ENG-03, ENG-04 verifies | Pending |
| A7d | Durable kill switch | A committed off state beats automatic dispatch and survives restart. Durable intake and safety case routing continue. An otherwise-eligible staff reply remains possible. Re-enable rechecks eligibility and leaves `unknown` and suppressed intents unsent. | ENG-02, ENG-04 verifies | Pending |
| A8e | Invite and MFA | Reject uninvited staff and password-only access. An invited staff member gains only their assigned access after authenticator MFA. | ENG-03, ENG-04 verifies | Pending |
| A8f | Authentication recovery | Deny unverified or unauthorized recovery. An approved recovery revokes the old factor and sessions, requires re-enrollment, preserves roles, and leaves a redacted audit trail. | ENG-03, ENG-04 verifies | Pending |
| A8g | Queue scope and notices | Unauthorized staff cannot list, read or mutate restricted cases. Browser notices reach only assigned or on-duty staff without case details. | ENG-03 and ENG-02, ENG-04 verifies | Pending |
| A10 | 24-hour reply window | A fixed clock proves eligibility before expiry and blocks free-form dispatch at and after it, including previously queued intents. Later valid inbound can advance the window. Replay and status events do not. | ENG-02 and ENG-03, ENG-04 verifies | Pending |

**Integrated phone pass (ENG-04)** requires separate authorization, the authenticated operator desk, and persisted evidence for A1, A2 and A4 reproduced from the pinned build in a second environment.
