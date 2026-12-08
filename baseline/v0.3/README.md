# Flextalent4U worker-support pilot
Runnable, local synthetic prototype. No dependencies beyond Node.js 22.13+ (tested on Node 24).
Extract the ZIP, open a terminal in the folder, run `node server.mjs`, and open http://127.0.0.1:8787. Run `node --test` to reproduce the acceptance checks. Stop with Ctrl+C. Synthetic cases now persist in synthetic-pilot.sqlite. Stop the app before deleting that file to reset the demo; do not enter real information or expose this server to the Internet.

## What to show
1. Click FAQ example, then Run message. The demonstration answer appears and there is no case.
2. Click Payroll example, then Run message. A Payroll case appears; claim it and review the draft, then tick outcome confirmed to close it.
3. Try “Fire at the house”, “I need help with my transport”, or an unclear question to see separate routing.
FAQ text is demonstration copy, not Flextalent4U policy. The router is deterministic, not an LLM; examples are not a guarantee of multilingual or sensitive-content detection. The local SQLite queue stores no incoming text or attachment contents. Only FAQ reply copy is localized in this prototype; escalation copy is English.

## Official WhatsApp pilot: remaining gate
This build includes an offline Chatwoot-shaped fixture route and SQLite receipts. It does not integrate or send to WhatsApp, Chatwoot, n8n or any payroll system. Do not expose this local server or turn its demo routes into production webhooks.
- Obtain the user's approval for the dedicated pilot number, named staff testers and isolated deployment. Do not migrate the main number, buy a number, invite testers or send messages under the local-build approval.
- In an isolated environment, connect the pilot number to a dedicated Chatwoot inbox through Meta's official WhatsApp integration. Use authenticated, TLS-protected endpoints, keep credentials outside the repo, and avoid using the agency's current queue.
- Use n8n to normalize inbound Chatwoot messages to a stable provider message ID, language, and attachment flag, ignoring outgoing, private and delivery-status events. Use a durable, unique message ID before any reply or case write. Keep raw text and attachments out of workflow execution logs. Route urgent/restricted items straight to an approved human route. Only audited pilot FAQs can use automatic responses; pay disputes create an assigned task with a human-reviewed draft. Never read or calculate pay.
- Verify with allowed tester phones: approved FAQ reply is received once; disputed hours create exactly one assigned case; human can take over, reply and confirm closure; replay, ambiguity, attachment, timeout and urgent path are tested. Stop the pilot by disabling outbound and the pilot webhook; leave existing infrastructure untouched.

## Process basis
Historical Elcruit Department infrastructure and Service Desk Playbook guide the office routing. Actual team owners, support hours and emergency route must be confirmed. Official channel setup: https://www.chatwoot.com/hc/user-guide/articles/1791465157-2-choose-how-to-connect-whats_app
