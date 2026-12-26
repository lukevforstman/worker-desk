# K02 · Approved Stage 1 requirements

**REPORTED owner decision, 2026-12-08 (Europe/Amsterdam):** Luke approved the submitted K02 Stage 1 requirements, including kill-switch behavior and the A9/A10 reconciliation. His original conditional implementation authorization covered [Slice 1](work-orders/ENG-02-slice-1-persistence.md) after the documented readiness gate.

**VERIFIED, 2026-12-09:** ENG-02 Slice 1 persistence merged at `94531e4f0470f60f8e72628c9d812472257ec5e9`. Migration apply/down/reapply and A3c–g passed. The closure receipt records independent review, Luke's exact-SHA approval and his runtime acceptance exception for Slice 1. The remaining Stage 1 requirements await their own implementation and integrated acceptance. [Slice 1 closure receipt](../ops/sessions/2026-12-09-ENG-00-slice-1-closure.md)

Sources: [Notion K02](https://app.notion.com/p/43085cf96b7e81c0a41bf1cabc505069), [SUP register](https://app.notion.com/p/43085cf96b7e81379d4fcdd5c4a83891), [owner decisions](https://app.notion.com/p/43085cf96b7e815da620ffb9e98c2c51), [ADR-001](adr/ADR-001-own-core-official-transport.md), [ADR-002](adr/ADR-002-staged-assistant-swappable-model.md), [ADR-003](adr/ADR-003-stack-hosting-login.md), and the [frozen v1.0 contracts](../contracts/states.md).

## Stage 1

Use fixed rules and fictional data. A worker gets exactly one eligible approved FAQ answer or a case for a person. Staff use one role-scoped desk. Worker-facing test text is English and the staff desk is English and Dutch. The desk is desktop-first and supports opening, claiming, replying to, and resolving a case on a phone. Stage 1 uses no AI. Stage 2 model suggestions follow a separate acceptance gate.

The [acceptance checklist](../acceptance/acceptance-checklist.md) assigns **A9 to missed pickup** and **A10 to the 24-hour reply window**. A historical Notion reference to A9 for the window maps to A10. The approved requirements and the acceptance scenarios describe expected behavior. Execution evidence must be recorded separately.

| Area | Approved requirement | Acceptance |
| --- | --- | --- |
| Ingress and identity | Validate provider signatures and configured test scope at the adapter. Separate worker messages from delivery and non-input events. Represent a worker by a salted BSUID hash. Restrict each conversation to its authorized environment and inbox. | A3a, A3g, A5d, A8a–c |
| Durable intake | Commit the event, decision, and resulting case or reply intent as one PostgreSQL transaction before acknowledging success to ingress. Enforce uniqueness for `environment:phone_number_id:wamid` and outbound idempotency keys in the database. Duplicate and concurrent arrivals return the stored result. A rolled-back attempt stays retryable. Replay remains durable across process restarts. | A3b–g, A7a |
| FAQ, escalation and first contact | Use exactly one current, approved card for the intent, language and environment, with its approved wording. Missing, stale, conflicting or unsupported answers go to a person. Attachments go to intake without a media download. Requests for a person and safety concerns take priority over FAQ selection. The approved first-contact FAQ or acknowledgment discloses automation and explains how to ask for a person without an extra outbound reply. | A1, A1a, A2, A5a–c, A5e, A6 |
| Case ownership and desk | Each case has one queue and, after claim, one assignee. Repeated inputs for the same conversation and SUP converge on one open case. Use transactional guards and version checks for competing claims and state changes. Show scoped Unassigned, Mine, Waiting and Resolved lists. An authorized assignee can reply, record a separate internal note, wait and resolve with a confirmed human outcome. Retain history and allow authorized reopening. | A2, A2a, A3a, A4a, A8d, A9 |
| Takeover and handback | A claim committed before the send boundary suppresses pending FAQ replies and prevents new automatic FAQ replies while the conversation is in `human`. Fixed acknowledgments and safety routing remain subject to the send controls below. The conversation remains in `human` after closing the last case and after restart. Only an authorized, explicit handback can restore `auto` after all cases are resolved. Validate permission, current revision and eligibility transactionally, including concurrent reopen. Record one durable transition with actor and time. Suppressed replies stay terminal. | A4, A4a–d |
| Outbox and recovery | Use one durable outbox. Distinguish provider acceptance from observed delivery or read. Preserve pending intents across restart. A timeout or crash at the send boundary becomes `unknown` and requires reconciliation. An authorized manual retry of a known failure creates a new intent linked by `retry_of`. Delivery statuses only advance the matching reply. | A5d, A7a–c |
| Kill switch | A committed off state blocks automatic dispatch, including fixed acknowledgment and safety replies, and survives restart. Continue durable intake, safety case routing and otherwise-authorized manual replies. Recheck the switch and applicable send guards at the send boundary. Revalidate held work before release. Never automatically resend `unknown` or revive suppressed replies. | A4, A7d |
| Reply window | Display the 24-hour service window. Block a free-form send at or after expiry, including work queued before expiry. Only later valid inbound activity can advance the window. Replays and delivery updates cannot extend it. Templates are outside Stage 1 fixture scope. | A10 |
| Staff authentication and recovery | Use built-in, invite-only login with authenticator-app MFA. Enforce queue and action permissions on the server. Account recovery requires verified staff identity and an authorized audit trail. Revoke the lost factor and active sessions, require a fresh authenticator before access, and preserve the staff member's assigned roles. | A8d–g |
| Privacy, alerts and audit | Protect transcript text and reference it by `text_ref`. Keep text, phone numbers, BSUIDs and credentials out of logs and shared evidence. Avoid requesting sensitive identifiers, bank or health data, or identity documents. Restrict payroll and welfare cases. Browser notices go only to assigned or on-duty staff without case details. Audit material actions with actor and time. | A2, A4b–d, A5a, A7, A8d, A8f–g |

Record timing from commit to case visibility when those checks exist. The earlier five-second desk target remains a historical proposal. No response-time promise or readiness pass follows from fixture timing.

## Support coverage

The routes below apply to fixtures. Real queue ownership and content approval remain open.

| SUP | Stage 1 fixture behavior | Acceptance reference |
| --- | --- | --- |
| SUP-01 | Approved payslip-location card. Access trouble goes to payroll. | A1, A1a |
| SUP-02 | Missing or disputed pay goes to one restricted payroll case with an acknowledgment and confirmed human closure. | A2, A2a, A3, A4 |
| SUP-03 | Approved generic glossary or payroll case for a personal question. | A1/A5 pattern |
| SUP-04 | Time-sensitive operations case with a synthetic internal next-update timer. | A9 |
| SUP-05 | Operations case for missing or conflicting housing information. | A5c |
| SUP-06 | Approved first-day or PPE checklist, or operations case. | A1/A5 pattern |
| SUP-07 | Approved signpost or operations case. Booking and identifier collection remain outside the fixture. | A1/A5 pattern |
| SUP-08 | Restricted sickness and welfare case (`restricted_welfare`, private, zero medical diagnosis stored). Immediate danger takes the safety route (`SUP-12`). | A2/A6/A8d pattern |
| SUP-09 | Leave, shift and contract requests go to a person for a decision. | A2/A8d pattern |
| SUP-10 | Explicit request for a human (`handoff_human` to `intake`). Accept a request for a person without requiring an explanation. | A5e |
| SUP-11 | Defer dedicated shop and transit answers. Uncertain requests follow intake fallback. | A5 pattern |
| SUP-12 | Urgent safety case before ordinary routing, with the approved synthetic safety message when sending is permitted. | A6, A7d |
| SUP-13 | Defer progression and recognition. Stage 1 makes no scoring or promotion decisions. | Out of Stage 1 |

## Open policy and historical decisions

**UNKNOWN:** Agency queue owners and backups, external response promises, real emergency contacts and coverage, and retention periods remain unresolved. Fixtures use fictional operators, neutral acknowledgments, synthetic safety routing without real contact, and purge on reset. A fixture result cannot establish an external service promise or retention period.

Historical Notion notes retain the earlier AI-first, single-queue and wider language proposals. The approved Stage 1 scope above uses fixed rules, role-based queues, English worker text and an EN/NL staff desk. Closure without an explicit handback never resumes automation. Live WhatsApp, real worker data, paid services, deployment and VPS changes remain outside this authorization.
