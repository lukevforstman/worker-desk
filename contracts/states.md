# ENG-00 contract: states, ownership and invariants (DRAFT, not frozen)

Schemas in this folder: `inbound-event`, `conversation`, `case`, `reply`, `faq-card` (`*.schema.json`, JSON Schema 2020-12).
Nothing here is frozen until Luke approves it at ENG-00 contract review. After freeze, changes go through the integrator only.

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
| `auto` | Approved FAQ replies may be created for new events. |
| `human` | A person has claimed a case in this conversation. New automatic replies are **not** created, and pending ones are moved to `suppressed`. Acknowledgments and safety routing still happen. |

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
| `suppressed` | Cancelled before send because a takeover was recorded (FAQ only) | terminal |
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
- **I4 Takeover wins:** a claim committed before the send boundary moves pending FAQ replies to `suppressed`. A reply that already left is recorded honestly, never "recalled".
- **I5 Approved only:** an automatic answer needs exactly one `approved` FAQ card for the intent, locale and environment. Zero, two, an expired card or an unsupported locale routes to a human.
- **I6 Safety first:** SUP-12 bypasses FAQ and normal queue ordering and uses the verified urgent route.
- **I7 Scope isolation:** operators see only their queues' cases. Restricted queues (payroll, welfare) show no detail in alerts or shared lists.
- **I8 Minimal data:** events hold a `text_ref` into protected transcript storage, not the body. Logs hold no message text, phone numbers, BSUIDs or tokens.
- **I9 Worker identity:** key on Meta's BSUID (`from_user_id`), stored as a salted hash in `worker_ref`. Do not key on the phone number.

## 6. File ownership after freeze (from page 04)

| Area | Owner |
| --- | --- |
| repo root, `contracts/`, `adr/`, merge queue | ENG-00 integrator |
| `src/adapter/meta/`, its tests, provider runbook | ENG-01 |
| `src/core/` (routing, cases, outbox, FAQ policy), `migrations/` | ENG-02 |
| `desk/`, browser tests, UI copy | ENG-03 |
| `e2e/`, staging runbook, receipts | ENG-04 (no feature code) |
