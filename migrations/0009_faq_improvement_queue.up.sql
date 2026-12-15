-- Migration 0009: FAQ improvement queue (Qwen fallback spec v2 §1).
-- When Qwen cannot match exactly one approved card, the worker's question lands here for the FAQ policy owner:
-- question (verbatim), language, date, near-miss card if any, and why no card was sent.
-- Additive only: one new table, no change to existing tables. Not applied at startup until live routing is approved.
-- Erasing a case also erases its improvement entries (ON DELETE CASCADE), so the copied question goes with it.

CREATE TABLE IF NOT EXISTS faq_improvement_queue (
    entry_id uuid PRIMARY KEY,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    conversation_id text NOT NULL,
    source_event_id text NOT NULL,
    case_id text NULL REFERENCES persistence_cases (case_id) ON DELETE CASCADE,
    question text NOT NULL CHECK (char_length(btrim(question)) BETWEEN 1 AND 4096),
    language text NOT NULL CHECK (language ~ '^[a-z]{2}$' OR language = 'unknown'),
    near_miss_card_id text NULL CHECK (near_miss_card_id ~ '^FAQ-[A-Z0-9-]+$'),
    reason text NOT NULL CHECK (reason IN (
        'no_card_match', 'conflict', 'draft_language', 'no_card_in_language',
        'second_clarification', 'rejected_model_output'
    )),
    created_at timestamptz NOT NULL DEFAULT NOW(),
    -- One entry per inbound message: a replayed event never adds a second entry.
    UNIQUE (environment, source_event_id)
);

CREATE INDEX IF NOT EXISTS idx_faq_improvement_queue_review
    ON faq_improvement_queue (environment, created_at DESC);
