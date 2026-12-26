-- Migration 0011: Durable redacted LLM message-understanding traces (Spec 003 Slice 3B).
-- Additive & reversible only — applied migrations 0001-0010 are immutable and untouched.
-- PRIVACY GUARANTEE: Stores strictly closed enum values, card/question IDs, and millisecond timings.
-- ZERO raw worker text, ZERO prompts, ZERO model free text, ZERO phone numbers/BSUIDs/BSN/IBAN/secrets.

CREATE TABLE IF NOT EXISTS llm_understanding_traces (
    trace_id UUID PRIMARY KEY,
    event_id UUID NOT NULL REFERENCES persistence_events(event_id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES persistence_conversations(conversation_id) ON DELETE CASCADE,
    case_id TEXT NULL REFERENCES persistence_cases(case_id) ON DELETE SET NULL,
    environment TEXT NOT NULL CHECK (environment IN ('local', 'staging', 'production')),
    mode TEXT NOT NULL CHECK (mode IN ('shadow', 'on')),
    stage TEXT NOT NULL DEFAULT 'initial' CHECK (stage IN ('initial', 'post_intake_recheck')),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    msg_type TEXT NULL CHECK (
        msg_type IS NULL OR msg_type IN (
            'faq_question', 'complaint', 'sick', 'accident',
            'human_request', 'attachment', 'unknown', 'greeting', 'personal_case'
        )
    ),
    topic TEXT NULL CHECK (
        topic IS NULL OR topic IN (
            'pay', 'housing', 'transport', 'sick', 'safety', 'onboarding',
            'bsn', 'greeting', 'human_handoff', 'contract', 'schedule', 'other'
        )
    ),
    card_id TEXT NULL,
    needs_intake BOOLEAN NOT NULL DEFAULT false,
    intake_question_id TEXT NULL,
    language TEXT NULL CHECK (
        language IS NULL OR language IN ('en', 'nl', 'pl', 'ro', 'lv', 'other', 'unknown')
    ),
    risk_flags TEXT[] NOT NULL DEFAULT '{}',
    reason_code TEXT NULL CHECK (
        reason_code IS NULL OR reason_code IN (
            'matched_approved_card', 'no_matching_card', 'ambiguous_intent_needs_intake',
            'personal_dispute_or_request', 'safety_escalation', 'sick_privacy_escalation',
            'human_requested', 'non_english_escalation', 'attachment_escalation',
            'pii_escalation', 'greeting_only', 'prompt_injection_blocked', 'out_of_scope_topic'
        )
    ),
    applied BOOLEAN NOT NULL DEFAULT false,
    final_outcome TEXT NOT NULL,
    error_code TEXT NULL,
    latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
    created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_llm_understanding_traces_conv_time
    ON llm_understanding_traces (conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_llm_understanding_traces_event
    ON llm_understanding_traces (event_id);

CREATE INDEX IF NOT EXISTS idx_llm_understanding_traces_env_time
    ON llm_understanding_traces (environment, created_at DESC);
