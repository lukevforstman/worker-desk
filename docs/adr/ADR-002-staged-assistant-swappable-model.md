# ADR-002: Staged assistant with a swappable model; code decides

- **Status:** Accepted 2026-12-08 by Luke (answers 1, 4 and 5)
- **Ticket:** ENG-00 (contract), ENG-02 (implementation)
- **Related:** ADR-001, `contracts/action.schema.json`, `contracts/states.md` section 6

## Context

Luke wants an assistant that can find answers, ask a short follow-up, and create tasks. He also wants a working, safe flow first, no paid AI service now, and the option to use his own Qwen model through Ollama. The EU AI Act and GDPR rule out letting a model decide about pay, shifts, contracts or worker scores.

## Decision

1. **Stage 1 (build now):** fixed flow only. Inbound message → fixed rules → approved FAQ answer or a case in a role-based queue → staff claim, human reply, close. One staff desk with role-based queues.
2. **Stage 2 (after stage 1 passes its acceptance tests):** a model may *suggest* one `action`: `answer_faq`, `ask_follow_up` or `create_case`. Code validates every suggestion (states.md section 6). Rejected suggestions become a case for a person.
3. **Never through the model:** safety words, explicit requests for a person, signature and scope checks, dedupe and the kill switch run first as fixed rules. The model never closes cases, never sends templates or bulk messages, and never decides pay, shifts, contracts or worker scores.
4. **Swappable model behind one interface** (`ModelProvider.suggest(event, context) → action`):
   - `fixed-test`: canned responses, used by all automated tests;
   - `ollama`: Luke's local Qwen, evaluated with fictional cases only.
   No paid API or Bedrock setup now.
5. **Model offline or slow:** time out quickly and fall back to the rules result or an intake case. The desk and human handoff work without the model.
6. **Learning loop without auto-change:** unanswered and rejected questions are logged per topic for review. A separate research step may draft FAQ improvements, but the live FAQ changes only when a person approves a new card version.
7. **Languages:** worker-facing text is English only in the first WhatsApp test. The staff desk is English and Dutch.
8. **Before any hosted model sees real messages:** verify EU processing and no-training terms, and add it to the privacy checklist (Notion page 12).

## Consequences

- `action` is a frozen contract now, so stage 2 needs no schema change.
- Running Qwen on the VPS needs a speed and memory check first. If it fails, stage 2 stays local or uses another provider after Luke approves it.
- Worker-facing disclosure ("you are talking to an automated assistant, write 'human' for a person") is in the first message from stage 1 on.
