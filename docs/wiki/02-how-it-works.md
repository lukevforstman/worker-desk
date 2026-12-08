# 02 How it works

## Message flow (stage 1)

```mermaid
flowchart TD
  W[Worker WhatsApp message] --> M[Meta Cloud API webhook]
  M --> G{Signature ok and our test number?}
  G -- no --> X[Reject or ignore, log without content]
  G -- yes --> T{Message or status?}
  T -- status --> U[Update reply: sent, delivered, read, failed]
  T -- message --> D{Seen this wamid before?}
  D -- yes --> R0[200, nothing new]
  D -- no --> S[(One transaction: event + action + reply intent or case)]
  S --> OK[200 to Meta]
  S --> F{Fixed checks}
  F -- safety words --> SF[safety_route: urgent case + call-112 text]
  F -- human --> H[handoff_human: case]
  F -- else --> RR{Rules router}
  RR -- one approved FAQ card, conversation auto --> FAQ[Outbox: FAQ reply]
  RR -- otherwise --> C[Case in a role-based queue + acknowledgment]
  C --> DK[Desk: Unassigned]
  DK --> CL[Claim → conversation becomes human, pending FAQ suppressed]
  CL --> HR[Human reply through the outbox]
  HR --> RS[Outcome + resolve]
```

Stage 2 adds one box after the fixed checks: the model proposes an `action`, code validates it, and anything rejected becomes a case. See `contracts/states.md` section 6.

## States (full detail in `contracts/states.md`)

- **Conversation:** `auto` → `human` on first claim.
- **Case:** open → claimed → waiting → resolved, plus reopen. Resolve needs an outcome written by a person.
- **Reply (outbox):** pending → sending → accepted → sent → delivered → read, or suppressed, failed, unknown. Unknown is never resent automatically.

## Invariants I1–I9 (tests must prove them)

Dedupe on `env:phone_number_id:wamid` · record before ack · one owner per case · takeover beats a pending FAQ reply · approved answers only · safety first · scope isolation per queue · minimal data (`text_ref`, no text in logs) · workers keyed on a salted hash of Meta's business-scoped user ID.

## Timers

Outbox worker loop · next-update overdue alert · 24-hour window indicator · daily retention clean-up.
