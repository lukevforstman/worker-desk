-- Reversible rollback for Migration 0013 (SPEC-003-3C-B Ponytail).
-- Removes pre-case clarifying rows (case_id IS NULL), downgrades 'schedule' topic to 'general',
-- drops additive columns/constraints, and restores case_id NOT NULL.

DELETE FROM case_intake_sessions
WHERE case_id IS NULL;

UPDATE case_intake_sessions
SET topic = 'general'
WHERE topic = 'schedule';

ALTER TABLE case_intake_sessions
    DROP CONSTRAINT IF EXISTS case_intake_sessions_mode_case_id_check;

ALTER TABLE case_intake_sessions
    DROP CONSTRAINT IF EXISTS case_intake_sessions_topic_check;

ALTER TABLE case_intake_sessions
    ADD CONSTRAINT case_intake_sessions_topic_check
        CHECK (topic IN ('pay', 'housing', 'transport', 'general'));

ALTER TABLE case_intake_sessions
    DROP COLUMN IF EXISTS initial_text_redacted,
    DROP COLUMN IF EXISTS resolved_faq_card_id,
    DROP COLUMN IF EXISTS mode;

ALTER TABLE case_intake_sessions
    ALTER COLUMN case_id SET NOT NULL;
