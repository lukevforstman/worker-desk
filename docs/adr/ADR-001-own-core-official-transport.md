# ADR-001: Own a thin worker-support core on Meta's official Cloud API

- **Status:** Accepted 2026-12-08 by Luke (answers 1 and 2). Point 5 "no LLM in the critical path" is refined by ADR-002: a model may only suggest actions in stage 2, and code validates them.
- **Date:** 2026-12-08
- **Ticket:** ENG-00
- **Sources:** Notion pages 02 (architecture), 03 (routing), 04 (build sprint, current brief of 8 Dec 2026), 05 (root instructions)

## Context

Flextalent4U workers need one place to ask routine questions and get either an approved answer or a human who takes ownership. v0.3 (Node + SQLite, 15 local checks passed) proved replay keys, restart persistence, takeover suppression and safety priority against fictional Chatwoot-shaped fixtures only. It has never seen a real provider event. Luke reported an unresolved "Failed to fetch" error running it locally.

Earlier plans made Chatwoot (and then n8n) a required step. The 8 December brief in page 04 replaces that ordering.

## Decision

1. **Transport:** reuse Meta's official WhatsApp Cloud API with a sanctioned test identity. We own only a thin adapter: callback verification, signature check, normalization to the internal event, send, and status mapping. No WhatsApp Web, QR sessions, history sync, private-session mirroring, or registration of the agency's main line.
2. **Core:** build one small TypeScript/Node service that owns durable intake, conversation and case state, the FAQ policy decision, and the outbox. Staging store is PostgreSQL. SQLite stays as the local reference only.
3. **Staff desk:** one React/TypeScript desk, built only after the core state tests pass. Lists: unassigned, mine, resolved.
4. **Staff identity:** reuse a standard identity provider or supported framework with role scoping. We do not build credentials, password reset or phone-based staff auth. The provider is chosen after staging placement and account ownership are known.
5. **Optional, not prerequisites:** Chatwoot and DeskcommCRM are benchmarks. n8n may later automate peripheral notifications but never holds authority or the only copy of state. There is no LLM in the critical path. FAQ lookup is versioned and deterministic.
6. **Systems of record:** the repo holds code, contracts, migrations and tests. Notion holds decisions, ticket status and sanitized receipts, and never live cases. Flexhub stays authoritative for pay and employment records. We make no Flexhub writes.

## Consequences

- We carry the cost of a small inbox UI and auth integration, in exchange for no second source of truth and full control over replay, takeover and send-uncertainty behavior.
- The adapter must handle Meta specifics. These include retries for up to 7 days (which require deduplication), batched entries, status events that share the same `messages` field, and business-scoped user IDs (BSUIDs, `from_user_id`), which Meta says integrations should key on instead of phone numbers.
- Reuse is reconsidered only if a timeboxed, isolated benchmark shows Chatwoot (or another option) covers the real assigned-issue flow, suppression, scope, archive and recovery without private sessions or a second store. If so, this ADR and the work packages are updated **before** implementation branches diverge. We do not build both stacks.

## Out of scope (v1)

Sales/demo work, agency main-number migration, personal or client data, bulk or scheduled sends, calls, candidate or attendance scoring, multi-client product, a new CRM, payroll changes, Flexhub writes, ASTRA rebuild, and LLMs in the critical path.

## Open items that could change this ADR

- Which agent is the single ENG-00 integrator (Luke's choice).
- Private repo or local folder (Luke's choice).
- Staging placement and identity provider (later, Luke approves).
- Whether the Meta test identity's onboarding imposes constraints we have not seen (verified only in ENG-01).
