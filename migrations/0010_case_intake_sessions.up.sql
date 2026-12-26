-- Migration 0010: Structured Worker Intake Conversation tables (Spec Kit 001).
-- Strictly additive & reversible; migrations 0001-0009 remain immutable.
-- Enforces at most 1 intake session per case (UNIQUE case_id), at most 1 active
-- intake session per conversation (partial unique index), and idempotent answers
-- per inbound event (UNIQUE source_event_id).

CREATE TABLE IF NOT EXISTS case_intake_sessions (
  session_id uuid PRIMARY KEY,
  case_id uuid NOT NULL UNIQUE REFERENCES persistence_cases(case_id) ON DELETE CASCADE,
  conversation_id text NOT NULL REFERENCES persistence_conversations(conversation_id),
  environment text NOT NULL CHECK (environment IN ('local', 'staging')),
  topic text NOT NULL CHECK (topic IN ('pay', 'housing', 'transport', 'general')),
  card_id text NOT NULL,
  status text NOT NULL CHECK (status IN (
    'active',
    'completed',
    'timed_out',
    'stopped_by_takeover',
    'stopped_by_worker',
    'preempted_by_policy'
  )),
  current_step integer NOT NULL CHECK (current_step >= 1 AND current_step <= 3),
  max_steps integer NOT NULL CHECK (max_steps >= 1 AND max_steps <= 3 AND current_step <= max_steps),
  last_prompt_event_id uuid,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS case_intake_sessions_one_active_per_conv_idx
  ON case_intake_sessions (conversation_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS case_intake_sessions_active_expiry_idx
  ON case_intake_sessions (expires_at)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS case_intake_answers (
  answer_id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES case_intake_sessions(session_id) ON DELETE CASCADE,
  step integer NOT NULL CHECK (step >= 1 AND step <= 3),
  question_key text NOT NULL,
  answer_redacted text NOT NULL,
  redacted boolean NOT NULL DEFAULT false,
  source_event_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS case_intake_answers_session_step_idx
  ON case_intake_answers (session_id, step, created_at);
