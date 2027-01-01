# Specification Quality Checklist: Spec 006 — Classifier Precision, Correction Recovery, Topic Intake & FAQ Gap Capture

**Purpose**: Validate specification completeness and quality before proceeding to planning (`/speckit-plan`)
**Created**: 2026-12-28
**Updated**: 2027-01-02 (P1–P5 live-phone acceptance/eval addendum; preserving all 4 ENG-04 fixes & `S06-DEC-01`..`S06-DEC-04`)
**Feature**: [specs/006-classifier-precision-intake-gaps/spec.md](../spec.md)

## Content Quality

- [x] Grounded in verified codebase truth on `baac1dbcebecae35b92db0bfdf11e5a994cf95ae` and reported 07:31 CET (`06:31 UTC`) live staging incident with zero worker text, tokens, raw IDs, live hostnames, or VPS IPs (`A17` compliant)
- [x] Luke's explicit 2027-01-01 owner decisions recorded (`S06-DEC-01` veto-only confidence override of Spec 003, `S06-DEC-02` `OD-2` pre-case max 1 Q preserved, `S06-DEC-03` `OD-3` narrowly amended for case-already-open approved non-welfare/non-medical operational topic cards max 3 Qs, `S06-DEC-04` `llm_understanding_traces` writes only when `CLASSIFIER_MODE` is `shadow`/`on`)
- [x] All mandatory `spec-template` sections completed (`Owner Decisions`, `User Scenarios & Testing`, `Requirements`, `Key Entities`, `Delivery Slices`, `Acceptance Criteria & Eval Gate`, `Success Criteria`, `Assumptions`)
- [x] Synthetic examples only throughout

## Audit Blocker Closure

- [x] **Blocker 1 (PC Bridge Protocol):** 8-field → 9-field (`confidence`) + optional opaque `recent_faq_context`, `v1`/`v2` protocol negotiation, explicit PC-daemon-first rollout order, and fail-closed `old daemon/new VPS` & `new daemon/old VPS` behavior (zero `100% bad_shape` lockout) specified (`FR-005`, Edge Cases)
- [x] **Blocker 2 (Intake Coexistence):** Pre-case `clarify_for_faq` (`OD-2`, `case_id=null`, max 1 Q) vs narrowed operational `post_case_triage` (`OD-3` amended, case opened before Q1, max 3 Qs, `CLASSIFIER_MODE=on` allowed), `decision-gate.ts` precedence, `SUP-06`, `CLASSIFIER_TOPICS` `+ "ppe"`, per-`(card_id, step)` `telegram-buttons.ts` mapping, and timeout/double-text/`I4`/kill-switch behavior specified (`FR-012`, `FR-013`)
- [x] **Blocker 3 (Bot-Only & Case-Linked Bot `unknown`):** Staff Desk Board `unknown_replies` (`loadScopedDeskState`) + `POST /api/replies/:id/reconcile` cover `desk_staff_replies` and `persistence_effects` joined via `persistence_case_events` → `persistence_cases.queue` (case-linked follows `pc.queue` RBAC; only `pce.case_id IS NULL` is bot-only `intake`-gated), preview from `persistence_decisions.envelope->>'text'`, `^wamid\.` enforced on `accepted`, `unknown_count` + `bot_only_unknown_count` exposed in runtime status, redacted diagnostic categories strictly outside frozen `reply.schema.json` envelope (`FR-007`)
- [x] **Blocker 4 (Migration `0014` Full DDL + Health Probe + Startup):** `confidence` + `correction_detected`, all 3 `CHECK` updates (`llm_understanding_traces.topic` `+ 'ppe'`, `llm_understanding_traces.reason_code` `+ 'low_confidence', 'topic_card_mismatch', 'correction_detected'`, `case_intake_sessions.topic` `+ 'ppe', 'contract'`), `admin-health.ts` `MIGRATION_TABLE_CHECKS` `information_schema.columns` probe for `confidence` (never reporting applied when `0014` unapplied), `vps-start.ts` `ensureAllBaseMigrations()` wiring, and reversible `down.sql` path (`FR-002`)
- [x] **Blocker 5 (Wrong-Card / Silence / `FR-011` / `FR-015` / Eval):** Explicit PPE/work-gear guard/topic blocking `FAQ-FIRST-DAY`, intent/registry Topic-to-Card Lock requiring explicit registry entry before auto-serve + `/faqs` staff warning for unregistered intents (`FR-004`), 5-min correction window covering `pending`/`sending`/`accepted`/`sent`/`delivered`/`read`/`unknown` FAQs (excluding `suppressed`/`failed` and `callback_solved`), `FR-011` `CLASSIFIER_MODE` trace write rules (`off` = 0 trace rows; `shadow` never alters worker reply; `provider='rules'`/`model='deterministic_correction'`/`reason_code='correction_detected'`), `FR-015` `I7` RBAC resolving case via `COALESCE(t.case_id, pce.case_id)` + `COALESCE(pc.queue, ...) IN allowedQueues` (incl. `safety`, excluding `sick`/`restricted_welfare`, `pay` → `payroll`, unlinked → `intake`), and eval gates `E-01`, `E-07`, `E-09`

- [x] **Live Phone Addendum (`P1`–`P5`, 2027-01-01):**
  - `P1` (`FR-018`, `E-01`, `E-09`): Ambiguous salary/pay questions (`"Where is my salary?"`) clarify (`INTAKE-CLARIFY-PAY-V1`) or escalate to human (`SUP-02`/`SUP-11`) before guessing `FAQ-PAY-DAY`, with pinned eval rows;
  - `P2` (`FR-019`, `E-10`): Expired (`> 15 min`) or superseded `Solved`/`Human` buttons fail closed with clear approved worker ack, cleared markup, and `0` state corruption / duplicate cases;
  - `P3` (`FR-020`, `E-10`): Minimal Desk status badge shows `Needs staff` / `Bot paused` (never `Bot answering`) on unclaimed human handoff cases or paused bot (zero Spec 005 redesign);
  - `P4` (`FR-021`, `E-10`): Minimal Desk visibility shows worker `Solved` outcome + timestamp in thread and `Solved` filter chip + count reusing `desk_telegram_updates` within `I7` RBAC;
  - `P5` (`FR-022`, `E-11`): Head-to-head `temp=0` 3-run A/B eval of custom `worker-desk-qwen` vs base `qwen3:8b` on exact 9-field schema (wrong-card, unknown, latency, consistency) required before any bridge model swap + explicit Luke approval

## Feature Readiness

- [x] Slices `6A`, `6B`, and `6C` map cleanly to small, independently testable, reversible PRs with safe rollback flags (`CLASSIFIER_MODE=off`, `INTAKE_CONVERSATION_ENABLED=false`)
- [x] Zero feature code, migrations, contracts, flags, plan, or tasks modified — docs-only Spec Kit PR #83

## Notes

- All 5 audit blockers + ENG-04 4-point precision fixes + `S06-DEC-01`..`S06-DEC-04` + live-phone findings `P1`–`P5` closed in spec text. Ready for fresh ENG-04 delta re-check on exact new PR #83 HEAD and Luke approval before `/speckit-plan`.
