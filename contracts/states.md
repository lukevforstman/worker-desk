# ENG-00 contract: states, ownership and invariants (FROZEN v1.0)

Schemas in this folder: `inbound-event`, `conversation`, `case`, `reply`, `faq-card`, `action` (`*.schema.json`, JSON Schema 2020-12).

**Frozen 2026-12-08** after Luke's answers 1 and 2 (approve the staged flow; freeze the shared message, case, FAQ and action contracts). From now on only the ENG-00 integrator changes these files, through a PR that bumps the version and says why. Details that are still unknown are listed in section 7, not invented.

Mapping to Luke's wording: "message" = `inbound-event` + `reply`; "case" = `case` + `conversation`; "FAQ" = `faq-card`; "action" = `action`.
## 1. Ingress classification (adapter, ENG-01)

For every POST from Meta:

1. Verify `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the app secret, constant-time compare). On failure, return non-200, record nothing, take no action.
2. Check `object == "whatsapp_business_account"`. Each `entry[].changes[]` with `field == "messages"` is examined separately (batches of up to 1,000).
3. Scope gate: `entry.id` (WABA) and `value.metadata.phone_number_id` must be on the environment's allowlist. Otherwise the result is `ignored:out_of_scope`. A body-supplied tenant is never trusted.
4. `value.messages[]`: each one becomes an **inbound event** (worker input).
5. `value.statuses[]`: each one becomes a **delivery update** for an existing reply (matched on `statuses.id` = our sent `wamid`). It never creates work.
6. Anything else (account errors, echoes, unknown fields) results in `ignored:non_input` and a redacted log line.
7. Return 200 only after every inbound event and its decision are committed (see invariant I2).

## 2. Conversation automation state

| State | Meaning |
| --- | --- |
| `auto` | Approved FAQ and rules-originated intake `follow_up` replies may be created for new events. |
| `human` | A person has claimed a case in this conversation. New automatic replies (`faq`, `follow_up`) are **not** created, and pending ones are moved to `suppressed`. Acknowledgments and safety routing still happen. |

`auto → human` happens on the first claim. `human → auto` happens only when every case in the conversation is resolved and a staff member explicitly hands back. In v1 a conversation stays `human` until then.

## 3. Case lifecycle

```
open ──claim──▶ claimed ──wait──▶ waiting
  ▲              │  ▲                │
  │           release └──resume──────┘
  │              │
  │           resolve (outcome required)
  │              ▼
  └──reopen── resolved
```

| From | To | Who | Guard |
| --- | --- | --- | --- |
| open | claimed | operator in the case's queue | `expected_version` matches (optimistic lock) |
| claimed | open | assignee or queue lead | reason required |
| claimed | waiting | assignee | `next_update_due` set |
| waiting | claimed | assignee | none |
| claimed, waiting | resolved | assignee | `outcome` with `confirmed_by` and `confirmed_at`. A bot reply never resolves. |
| resolved | open | system (renewed issue in the same conversation) or staff | reason required, `reopen_count += 1` |

Every transition appends `{from, to, actor, at, reason}` to `history`. Read state is separate from resolution.

## 4. Reply (outbox) lifecycle

| State | Meaning | Next |
| --- | --- | --- |
| `pending` | Intent recorded, not handed to the provider yet | `sending`, `suppressed` |
| `suppressed` | Cancelled before send because a takeover was recorded (`faq` and `follow_up` only) | terminal |
| `sending` | Send call in flight | `accepted`, `failed`, `unknown` |
| `accepted` | Provider returned a `wamid` | `sent`, `delivered`, `read`, `failed` |
| `sent` / `delivered` / `read` | Observed from status webhooks only | forward only |
| `failed` | Provider rejected the send, or a `failed` status arrived | manual retry creates a **new** reply with `retry_of` |
| `unknown` | Timeout or crash while `sending` | reconciliation only. **Never auto-resend.** |

Automatic replies are never shown as delivered without a status event.

## 5. Invariants (the tests in ENG-02 and ENG-04 must prove these)

- **I1 Dedupe:** `dedupe_key = <environment>:<phone_number_id>:<wamid>` is unique. A replay produces no new case, no new reply and the same decision.
- **I2 Record before ack:** the event, its decision and any reply intent commit in one transaction before HTTP 200.
- **I3 One owner:** a case belongs to exactly one queue, and after claim to exactly one person.
- **I4 Takeover wins:** a claim committed before the send boundary moves pending `faq` and `follow_up` replies to `suppressed`. A reply that already left is recorded honestly, never "recalled".
- **I5 Approved only:** an automatic answer needs exactly one `approved` FAQ card for the intent, locale and environment. Zero, two, an expired card or an unsupported locale routes to a human.
- **I6 Safety first:** SUP-12 bypasses FAQ and normal queue ordering and uses the verified urgent route.
- **I7 Scope isolation:** operators see only their queues' cases. Restricted queues (payroll, welfare) show no detail in alerts or shared lists.
- **I8 Minimal data:** events hold a `text_ref` into protected transcript storage, not the body. Logs hold no message text, phone numbers, BSUIDs or tokens.
- **I9 Worker identity:** key on Meta's BSUID (`from_user_id`), stored as a salted hash in `worker_ref`. Do not key on the phone number.

## 6. Proposed actions and validation (stage 1 rules, stage 2 model)

Every inbound worker message produces exactly one `action` record before anything is sent or opened.

Order for each inbound event:

1. Fixed checks, never skipped and never sent to a model: signature and scope (section 1), dedupe (I1), the kill switch, safety words (`safety_route`, I6) and an explicit request for a person (`handoff_human`).
2. Stage 1 (now): the fixed rules router proposes `answer_faq`, `create_case` or `handoff_human`.
3. Stage 2 (after the fixed flow works, ADR-002): a swappable model may propose `answer_faq`, `ask_follow_up` or `create_case`. A model can never propose `safety_route`.
4. Code validates the proposal and sets `validation.result`:
   - `answer_faq` needs exactly one approved card for the intent, locale and environment (I5), and `text` must be that card's approved text in v1. The conversation must be `auto` (I4).
   - `ask_follow_up` is stage 2 only for model proposals: at most one open follow-up per conversation, max 1000 characters, inside the 24-hour window, conversation `auto`. Per Luke decision `ID-6` (2026-12-26), approved static intake cards may emit rules-originated `follow_up` replies on Turn 2+ (Turn 1 uses combined `acknowledgment`), subject to the same limits (at most one open follow-up per conversation, max 1000 characters, conversation `auto`, suppressed on takeover).
   - `create_case` needs a known queue and SUP ID; a second open case for the same conversation and SUP is merged, not duplicated.
   - Any text with a BSN, bank account or ID-number pattern is rejected.
   - A model proposal about pay, shifts, contracts or worker scores is rejected and becomes `create_case` in the right queue for a person.
5. Rejected or invalid proposal, model timeout or model offline: fall back to `create_case` in `intake` (or the rules result). The desk and human handoff never depend on the model.
6. Accepted actions create the reply intent (outbox) and/or case in the same transaction as the event (I2).

The action log is reviewable: unanswered or rejected questions are counted per topic for FAQ review. Nothing changes the live FAQ without a person approving a new card version.

## 7. Open items (recorded, not invented)

| Item | Owner | Effect until decided |
| --- | --- | --- |
| Real FAQ policy owner and approvers | Client (later) | Only `synthetic: true` cards exist |
| Real teams, hours, duty backup per queue | Client (later) | Queues exist as roles; the demo uses one receiver per queue |
| Real urgent route and contact | Client (later) | `safety_route` creates an urgent case plus a fixed "call 112" text |
| Retention periods | Privacy owner (later) | Synthetic data only, purge on reset |
| Worker languages beyond English | Luke | Worker-facing text is `en` only; desk UI is `en` and `nl` |
| Model choice and VPS capacity | Luke, after the speed and memory check | Stage 2 uses the `fixed-test` provider in tests |
| Billing name for trial accounts | Luke | No paid services |
| Meta test identity | Luke (ENG-01, later) | Fixtures only |

## 8. File ownership after freeze (from page 04)

| Area | Owner |
| --- | --- |
| repo root, `contracts/`, `adr/`, merge queue | ENG-00 integrator |
| `src/adapter/meta/`, its tests, provider runbook | ENG-01 |
| `src/core/` (routing, cases, outbox, FAQ policy), `migrations/` | ENG-02 |
| `desk/`, browser tests, UI copy | ENG-03 |
| `e2e/`, staging runbook, receipts | ENG-04 (no feature code) |
