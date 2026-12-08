# 04 Glossary

| Word | Meaning here |
| --- | --- |
| Action | One proposed next step for a message (answer, follow-up, case, handoff, safety). Code validates it. `contracts/action.schema.json` |
| BSN | Dutch citizen service number. Never asked, stored or sent to a model. |
| BSUID | Meta's business-scoped user ID (`from_user_id`). We store only a salted hash: `worker_ref`. |
| Case | One issue that needs a person. Belongs to one queue and, once claimed, one operator. |
| Claim / takeover | An operator takes a case. The conversation switches to `human`; pending automatic replies are suppressed. |
| Dedupe key | `environment:phone_number_id:wamid`. The same message never creates work twice. |
| FAQ card | One approved answer version in one language, with owner and review date. |
| Kill switch | Setting that stops all automatic replies; manual replies keep working. |
| Outbox | Table of outgoing messages with states. Nothing is sent except through it. |
| Queue | A role-based team inbox (intake, operations, payroll, safety, restricted welfare). |
| SUP-01…13 | The support types from Notion page 03 (payslip, pay dispute, pickup, safety…). |
| Template | A WhatsApp message Meta pre-approved; needed after the 24-hour window. |
| 24-hour window | Free-text replies are allowed only within 24 hours of the worker's last message. |
| `text_ref` | Pointer to message text in the protected transcripts table, so text never sits in logs. |
| wamid | Meta's ID for one WhatsApp message. |
