-- Migration 0014: Classifier Precision (veto-only confidence, correction_detected, PPE/contract topics & reason codes).
-- Strictly additive & reversible; applied migrations 0001-0013 and frozen contracts are untouched.
-- Preserves all existing rows safely (confidence NULL, correction_detected false) with ZERO raw worker text.

ALTER TABLE llm_understanding_traces
    ADD COLUMN IF NOT EXISTS confidence NUMERIC(4,3) NULL
        CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
    ADD COLUMN IF NOT EXISTS correction_detected BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE llm_understanding_traces
    DROP CONSTRAINT IF EXISTS llm_understanding_traces_topic_check;

ALTER TABLE llm_understanding_traces
    ADD CONSTRAINT llm_understanding_traces_topic_check
        CHECK (
            topic IS NULL OR topic IN (
                'pay', 'housing', 'transport', 'sick', 'safety', 'onboarding',
                'bsn', 'greeting', 'human_handoff', 'contract', 'schedule', 'ppe', 'other'
            )
        );

ALTER TABLE llm_understanding_traces
    DROP CONSTRAINT IF EXISTS llm_understanding_traces_reason_code_check;

ALTER TABLE llm_understanding_traces
    ADD CONSTRAINT llm_understanding_traces_reason_code_check
        CHECK (
            reason_code IS NULL OR reason_code IN (
                'matched_approved_card', 'no_matching_card', 'ambiguous_intent_needs_intake',
                'personal_dispute_or_request', 'safety_escalation', 'sick_privacy_escalation',
                'human_requested', 'non_english_escalation', 'attachment_escalation',
                'pii_escalation', 'greeting_only', 'prompt_injection_blocked', 'out_of_scope_topic',
                'low_confidence', 'topic_card_mismatch', 'correction_detected'
            )
        );

ALTER TABLE case_intake_sessions
    DROP CONSTRAINT IF EXISTS case_intake_sessions_topic_check;

ALTER TABLE case_intake_sessions
    ADD CONSTRAINT case_intake_sessions_topic_check
        CHECK (topic IN ('pay', 'housing', 'transport', 'schedule', 'ppe', 'contract', 'general'));
