# Specification Quality Checklist: Spec 006 — Classifier Precision, Correction Recovery, Topic Intake & FAQ Gap Capture

**Purpose**: Validate specification completeness and quality before proceeding to planning (`/speckit-plan`)
**Created**: 2026-12-28
**Updated**: 2027-01-01 (Blocker resolution pass following independent audit + Luke decisions `S06-DEC-01`..`S06-DEC-03`)
**Feature**: [specs/006-classifier-precision-intake-gaps/spec.md](../spec.md)

## Content Quality

- [x] Grounded in verified codebase truth on `baac1dbcebecae35b92db0bfdf11e5a994cf95ae` and reported 07:31 CET (`06:31 UTC`) live staging incident with zero worker text, tokens, raw IDs, live hostnames, or VPS IPs (`A17` compliant)
- [x] Luke's explicit 2027-01-01 owner decisions recorded (`S06-DEC-01` veto-only confidence override of Spec 003, `S06-DEC-02` `OD-2` pre-case max 1 Q preserved, `S06-DEC-03` `OD-3` narrowly amended for case-already-open approved operational topic cards max 3 Qs)
- [x] All mandatory `spec-template` sections completed (`Owner Decisions`, `User Scenarios & Testing`, `Requirements`, `Key Entities`, `Delivery Slices`, `Acceptance Criteria & Eval Gate`, `Success Criteria`, `Assumptions`)
- [x] Synthetic examples only throughout

## Audit Blocker Closure

- [x] **Blocker 1 (PC Bridge Protocol):** 8-field → 9-field (`confidence`) + optional opaque `recent_faq_context`, `v1`/`v2` protocol negotiation, explicit PC-daemon-first rollout order, and fail-closed `old daemon/new VPS` & `new daemon/old VPS` behavior (zero `100% bad_shape` lockout) specified (`FR-005`, Edge Cases)
- [x] **Blocker 2 (Intake Coexistence):** Pre-case `clarify_for_faq` (`OD-2`, `case_id=null`, max 1 Q) vs narrowed operational `post_case_triage` (`OD-3` amended, case opened before Q1, max 3 Qs, `CLASSIFIER_MODE=on` allowed), `decision-gate.ts` precedence, `SUP-06`, `CLASSIFIER_TOPICS` `+ "ppe"`, per-`(card_id, step)` `telegram-buttons.ts` mapping, and timeout/double-text/`I4`/kill-switch behavior specified (`FR-012`, `FR-013`)
- [x] **Blocker 3 (Bot-Only `unknown`):** Staff Desk Board `unknown_replies` + `POST /api/replies/:id/reconcile` cover both `desk_staff_replies` and bot-only `persistence_effects` (`case_id IS NULL`), `unknown_count` + `bot_only_unknown_count` exposed in runtime status, redacted diagnostic categories strictly outside frozen `reply.schema.json` envelope, alert clearable by operator (`FR-007`)
- [x] **Blocker 4 (Migration `0014` Full DDL):** `confidence` + `correction_detected`, all 3 `CHECK` updates (`llm_understanding_traces.topic` `+ 'ppe'`, `llm_understanding_traces.reason_code` `+ 'low_confidence', 'topic_card_mismatch'`, `case_intake_sessions.topic` `+ 'ppe', 'contract'`), existing-row safety, and reversible `down.sql` path specified (`FR-002`)
- [x] **Blocker 5 (Wrong-Card / Silence Holes + `FR-015` RBAC + Eval):** Explicit PPE/work-gear guard/topic blocking `FAQ-FIRST-DAY` misrouting, non-hardcoded intent/registry Topic-to-Card Lock, 5-minute correction window covering `pending`/`sending`/`accepted`/`sent`/`delivered`/`read`/`unknown` FAQs (excluding `suppressed`/`failed` and `callback_solved` with `to_regclass` guard), pinned `decision-gate.ts` precedence, `FR-015` `I7` RBAC for `case_id IS NULL` (`sick`/`restricted_welfare` excluded, `pay` → `payroll`, null-case → `intake`), and eval gates `E-01` (PPE), `E-07` (multi-turn correction), & `E-09` (confidence calibration) specified

## Feature Readiness

- [x] Slices `6A`, `6B`, and `6C` map cleanly to small, independently testable, reversible PRs with safe rollback flags (`CLASSIFIER_MODE=off`, `INTAKE_CONVERSATION_ENABLED=false`)
- [x] Zero feature code, migrations, contracts, flags, plan, or tasks modified — docs-only Spec Kit PR #83

## Notes

- All 5 audit blockers + `FR-015` RBAC + eval gates closed in spec text. Ready for independent re-review of exact new PR #83 HEAD and Luke approval before `/speckit-plan`.
