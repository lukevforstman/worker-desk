-- Migration 0009: Spec v3 Qwen Stage 2 durable classification queue & non-PII abstain metrics.
-- Additive & reversible — applied migrations 0001-0008 and frozen contracts/ are untouched.
-- Public access revoked on both tables. Zero raw worker transcripts stored here (text_ref stays in protected store).

CREATE TABLE IF NOT EXISTS ai_classification_jobs (
    job_id uuid PRIMARY KEY,
    event_id uuid NOT NULL UNIQUE REFERENCES persistence_events(event_id) ON DELETE CASCADE,
    conversation_id text NOT NULL,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    inbox_id text NOT NULL,
    worker_ref text NOT NULL,
    text_ref text NULL,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'leased', 'completed', 'abstained', 'expired')),
    lease_token text NULL,
    leased_by text NULL,
    leased_at timestamptz NULL,
    lease_expires_at timestamptz NULL,
    decision_outcome text NULL,
    abstain_reason text NULL,
    cited_card_id text NULL,
    result_case_id text NULL,
    result_reply_id text NULL,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    completed_at timestamptz NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_jobs_env_status_created
    ON ai_classification_jobs (environment, status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_ai_jobs_lease_expiry
    ON ai_classification_jobs (environment, status, lease_expires_at ASC)
    WHERE status = 'leased';

CREATE TABLE IF NOT EXISTS ai_abstain_metrics (
    event_id uuid PRIMARY KEY REFERENCES persistence_events(event_id) ON DELETE CASCADE,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    outcome text NOT NULL,
    reason text NOT NULL,
    detected_language text NULL,
    sup_id text NULL,
    recorded_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_abstain_metrics_env_reason
    ON ai_abstain_metrics (environment, reason, recorded_at DESC);

REVOKE ALL ON TABLE ai_classification_jobs FROM PUBLIC;
REVOKE ALL ON TABLE ai_abstain_metrics FROM PUBLIC;
