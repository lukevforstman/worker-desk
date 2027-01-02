# Specification Quality Checklist: Unified Inbox & Moderator/Admin Desk UX Overhaul (`/inbox` + Read-Only `/admin`)

**Purpose**: Validate specification completeness and quality before proceeding to planning (`/speckit-plan`) and independent `ENG-04` review
**Created**: 2026-12-28
**Last Validated**: 2027-01-02 (Rebased on `main` `5b7521fe168f8a73acad13cc9ea615e622c0daa2`)
**Feature**: [specs/005-unified-inbox/spec.md](../spec.md)

## Content Quality

- [x] Focused on operator and admin value, workflow clarity, and zero-risk rollout safety
- [x] Written clearly for both non-technical stakeholders (Executive Summary, User Stories, Storyboard, Operator Journeys, Success Criteria) and engineering reviewers (Verified `5b7521f` API/Actions/RBAC/Gaps Inventory & Delivery Slices `5A`–`5C`)
- [x] All mandatory `spec-template` sections completed (`Clarifications`, `User Scenarios & Testing`, `Requirements`, `Key Entities`, `Success Criteria`, `Assumptions`)
- [x] Synthetic data only — zero real worker text, tokens, phone numbers, live hostnames, or VPS IPs (`A17` compliant)

## Requirement Completeness

- [x] Zero `[NEEDS CLARIFICATION]` markers remain; Session 2027-01-02 clarifications reconcile all `baac1db → 5b7521f` drift against Luke's locked decisions
- [x] Requirements (`FR-001`–`FR-025`) are testable and unambiguous
- [x] Success criteria (`SC-001`–`SC-008`) are measurable and technology-agnostic
- [x] All acceptance scenarios are defined across P1–P3 user stories (including Read-Only `/admin` UX overhaul and Scoped FAQ Gaps) and end-to-end operator journeys (Journeys A–F)
- [x] Edge cases are explicitly identified (409 conflict on claim/approve, `I4` takeover race, PR #87 hidden restricted open-case handback guard, kill switch OFF, `SUP-08` RBAC deep-link guard, `/admin` isolation, WhatsApp 24h expired, Telegram opt-out, staff + bot-only `unknown` delivery reconcile, AI bridge offline, mid-session flag rollback)
- [x] Scope is clearly bounded (parallel `/inbox` + upgraded read-only `/admin` behind default-OFF `UNIFIED_INBOX_ENABLED`; zero classifier, intake, Telegram reply-keyboard, WhatsApp, or frozen contract changes)
- [x] Dependencies, existing APIs, RBAC matrix, and minimal additive gaps (`GAP-01`–`GAP-06`) are verified directly against `5b7521fe168f8a73acad13cc9ea615e622c0daa2`

## Feature Readiness

- [x] All functional requirements map cleanly to Easy (`5A`) → Medium (`5B`) → Hard (`5C`) independently shippable slices
- [x] Honest AI certainty handling verified against migration `0014`: combines deterministic plain-English Certainty Tiers with real persisted veto-only `confidence` (`NULL` displayed as `—`, zero fabricated percentages, zero safety bypass)
- [x] Conversation/case truth aligned with `5b7521f`: `Needs staff · Bot paused`, `Solved` filter/badge, `visible_open_case_count`/`hidden_open_case_count` handback, `GET /api/faqs/gaps` `I7` RBAC, and bot-only `unknown` reconcile
- [x] Screenshots & Storyboard verification plan (`SB-01`–`SB-10`) covers Desktop (`1440x900`), Tablet (`1024x768`), Phone (`390x844`), EN/NL, light/dark themes, and read-only `/admin`
- [x] Zero feature code modified — Spec + Plan documentation PR only

## Notes

- Validation pass 2/2 (post-rebase onto `5b7521fe168f8a73acad13cc9ea615e622c0daa2` and `/speckit-clarify` Session 2027-01-02): 15/15 items passing with zero unresolved blockers. Ready for `/speckit-plan` and independent `ENG-04` review.
