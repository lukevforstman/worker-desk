-- Migration 0013: Pre-case clarifying intake sessions (SPEC-003-3C-B Ponytail, OD-1..OD-3).
-- Strictly additive & reversible; applied migrations 0001-0012 and frozen contracts are untouched.
-- 1. Allows case_id NULL while mode = 'clarify_for_faq' is active (FAQ match -> 0 cases; escalation/timeout
--    opens exactly 1 scoped case and links case_id). Keeps case_id NOT NULL for 'post_case_triage'.
-- 2. Adds mode, resolved_faq_card_id, and initial_text_redacted (preserves Turn 1 redacted context for Turn 2).
-- 3. Widens topic check to include 'schedule' (INTAKE-CLARIFY-SCHEDULE-V1).

ALTER TABLE case_intake_sessions
    ALTER COLUMN case_id DROP NOT NULL;

ALTER TABLE case_intake_sessions
    ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'post_case_triage'
        CHECK (mode IN ('post_case_triage', 'clarify_for_faq')),
    ADD COLUMN IF NOT EXISTS resolved_faq_card_id TEXT NULL,
    ADD COLUMN IF NOT EXISTS initial_text_redacted TEXT NOT NULL DEFAULT '';

ALTER TABLE case_intake_sessions
    DROP CONSTRAINT IF EXISTS case_intake_sessions_topic_check;

ALTER TABLE case_intake_sessions
    ADD CONSTRAINT case_intake_sessions_topic_check
        CHECK (topic IN ('pay', 'housing', 'transport', 'schedule', 'general'));

ALTER TABLE case_intake_sessions
    DROP CONSTRAINT IF EXISTS case_intake_sessions_mode_case_id_check;

ALTER TABLE case_intake_sessions
    ADD CONSTRAINT case_intake_sessions_mode_case_id_check
        CHECK (mode = 'clarify_for_faq' OR case_id IS NOT NULL);
