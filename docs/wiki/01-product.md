# 01 Product

**One sentence:** a worker sends a WhatsApp message and gets either an approved answer or a case that a real person claims, answers and closes.

**Who it's for:** staffing agencies with many international workers, starting with a generic demo. Client-specific content (their FAQ, teams, urgent route) is added only after a client says yes.

## Users

| Role | Does |
| --- | --- |
| Worker | Writes on WhatsApp. No app, no login. Can always write "human". |
| Operator | Signs in to the desk, claims a case, replies, adds internal notes, closes with an outcome. |
| Queue lead | Same, plus reassign within their queue. |
| FAQ approver | Approves answer versions per language. |
| Admin | Invites staff, sets roles, kill switch. |

## First version (stage 1)

- Inbound message → fixed rules → approved FAQ answer **or** a case in a role-based queue.
- Desk: Unassigned, Mine, Waiting, Resolved. Claim, reply, note, resolve, reopen.
- Desktop first; on a phone staff can open, claim, reply and close.
- Worker-facing text English only; desk in English and Dutch.
- Browser notifications to the assigned or on-duty person, with no private details.

## Stage 2

A swappable model (local Qwen through Ollama first) **suggests** an FAQ answer, one short follow-up question, or a case. Code validates every suggestion. Safety and "human" bypass the model.

## Never build

Scoring or ranking workers, emotion or health inference, monitoring behaviour, AI deciding pay, shifts, contracts or discipline, asking for BSN or bank numbers in chat, using an agency's existing or private WhatsApp numbers, bulk or marketing messages.

## Future ideas

See Notion page 14 "Client toolbox" (appointments with Confirm buttons, reminders, lookups, translation in the desk, topic dashboard, worker web page).
