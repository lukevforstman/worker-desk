# What to prove before Flextalent4U sees it

## Scope and evidence
Sources are the historical Elcruit Service Desk Playbook, the reconciled FAQ, Worker support triage, and the Human Resource / Worker Space expansion notes. Those documents describe candidate issues and design ideas, not current policy, volume, live staffing responsibilities or approved replies. Most valuable first pairing: the same payslip topic, once as a generic request and once as an actual dispute. Use role queues rather than names. Track operations, complaints, and safety as distinct paths. Phone calls are a separate channel; an unverified or missed call must not be presented as a handled case.

| Situation | Pilot treatment |
| --- | --- |
| Where do I find my payslip? | One synthetic, versioned FAQ card. Worker information only; never retrieve a payslip. |
| Pay missing or wrong | Payroll case and a draft acknowledgment; never calculate, promise, or alter pay. |
| Pickup missed / housing issue | Operations case; do not promise a ride or accommodation. |
| Need leave / report sick | Human route only. No diagnosis or medical follow-up in the bot. |
| Unfair treatment, attachment, or identity data | Restricted human review, no attachments or original text stored by this demo. |
| Immediate safety concern | Urgent lane; don't make anyone wait for an FAQ. Real urgent route and staffing require verification. |

## Knowledge base and release gate
For a real FAQ card record: ID, intent and scope, agency owner, source policy and revision, approved wording per language, effective/review date, permitted channels, and when to hand off. Draft, missing-language, expired or conflicting answers must not be used. This demo enforces a synthetic-only status and refuses ambiguous cards. It does not implement a production expiry, access, retention, or approval UI.

Design reference: [GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng), especially purpose limitation/minimization, security and controller/processor obligations; [EU AI Act](https://eur-lex.europa.eu/eli/reg/2024/1689/oj/eng), including transparency under Article 50 where applicable and separate intended-use classification for employment functions. Before real data: agency privacy owner reviews basis, roles, subprocessors, access, retention and whether DPIA is needed. No candidate ranking, recruitment decisions or compliance claims in this pilot. The prototype itself deliberately uses no LLM or external services.

## Staging acceptance and production separation
Private staging first: expand synthetic cases, verify the browser desk, prove concurrent input and replay, and show a human takeover. If a phone delivery test is needed before the meeting, use a dedicated official test inbox and authorized tester accounts only. No agency number migration, account purchase, live rollout, external messages, client data, production hosting changes, or client outreach without the appropriate authorization. Chatwoot ingress and n8n integration are not implemented or tested here. Build the actual integration, verify per-conversation ordering, durable idempotency, operator access, restart recovery, and a real delivery receipt in staging before promising a phone demo. Do not expose this prototype to the Internet.
