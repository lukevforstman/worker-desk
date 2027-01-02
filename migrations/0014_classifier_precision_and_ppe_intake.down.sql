-- Reversible rollback for Migration 0014 (Spec 006 Slice 6A).
-- Normalizes newly introduced enum values before restoring 0011/0013 CHECK constraints and dropping additive columns.

UPDATE llm_understanding_traces
SET topic = 'other'
WHERE topic = 'ppe';

UPDATE llm_understanding_traces
SET reason_code = 'no_matching_card'
WHERE reason_code IN ('low_confidence', 'topic_card_mismatch', 'correction_detected');

UPDATE case_intake_sessions
SET topic = 'general'
WHERE topic IN ('ppe', 'contract');

ALTER TABLE case_intake_sessions
    DROP CONSTRAINT IF EXISTS case_intake_sessions_topic_check;

ALTER TABLE case_intake_sessions
    ADD CONSTRAINT case_intake_sessions_topic_check
        CHECK (topic IN ('pay', 'housing', 'transport', 'schedule', 'general'));

ALTER TABLE llm_understanding_traces
    DROP CONSTRAINT IF EXISTS llm_understanding_traces_reason_code_check;

ALTER TABLE llm_understanding_traces
    ADD CONSTRAINT llm_understanding_traces_reason_code_check
        CHECK (
            reason_code IS NULL OR reason_code IN (
                'matched_approved_card', 'no_matching_card', 'ambiguous_intent_needs_intake',
                'personal_dispute_or_request', 'safety_escalation', 'sick_privacy_escalation',
                'human_requested', 'non_english_escalation', 'attachment_escalation',
                'pii_escalation', 'greeting_only', 'prompt_injection_blocked', 'out_of_scope_topic'
            )
        );

ALTER TABLE llm_understanding_traces
    DROP CONSTRAINT IF EXISTS llm_understanding_traces_topic_check;

ALTER TABLE llm_understanding_traces
    ADD CONSTRAINT llm_understanding_traces_topic_check
        CHECK (
            topic IS NULL OR topic IN (
                'pay', 'housing', 'transport', 'sick', 'safety', 'onboarding',
                'bsn', 'greeting', 'human_handoff', 'contract', 'schedule', 'other'
            )
        );

ALTER TABLE llm_understanding_traces
    DROP COLUMN IF EXISTS correction_detected,
    DROP COLUMN IF EXISTS confidence;
