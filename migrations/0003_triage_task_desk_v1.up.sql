-- Migration 0003: Triage & Task Desk v1 (additive only — frozen 0001/0002 tables untouched).
-- Adds:
--   1. case_triage_meta (priority, due_at, next_action, waiting_on/since, summary, language, tags<=12, intake_form)
--   2. case_events (append-only audit trail protected by PostgreSQL immutability trigger)
--   3. case_tasks (follow-up / snooze tasks surfacing in Mine due today & Task Desk)
--   4. worker_profiles (synthetic worker context: masked phone, codes, language, opt-in; no BSN/IBAN/ID)
--   5. whatsapp_templates (placeholder utility templates EN/NL/PL/RO, all approved = false until policy sign-off)
--   6. staff_case_presence (active case viewers for collision warning)

CREATE TABLE IF NOT EXISTS case_triage_meta (
    case_id text PRIMARY KEY REFERENCES persistence_cases(case_id) ON DELETE CASCADE,
    category text NOT NULL DEFAULT 'intake'
        CHECK (category IN ('pay', 'sick', 'transport', 'housing', 'contract', 'safety', 'intake')),
    priority text NOT NULL DEFAULT 'normal'
        CHECK (priority IN ('urgent', 'high', 'normal', 'low')),
    due_at timestamptz NULL,
    next_action_text text NOT NULL DEFAULT '',
    next_action_type text NOT NULL DEFAULT 'review'
        CHECK (next_action_type IN ('review', 'call', 'reply', 'escalate', 'follow_up', 'verify_docs', 'cover_shift')),
    waiting_on text NOT NULL DEFAULT 'none'
        CHECK (waiting_on IN ('worker', 'internal', 'none')),
    waiting_since timestamptz NULL,
    summary text NOT NULL DEFAULT '',
    language text NOT NULL DEFAULT 'en'
        CHECK (language IN ('en', 'nl', 'pl', 'ro', 'other')),
    tags text[] NOT NULL DEFAULT '{}'
        CHECK (cardinality(tags) <= 12),
    intake_form jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS case_triage_meta_priority_due_idx
    ON case_triage_meta (priority, due_at);

CREATE INDEX IF NOT EXISTS case_triage_meta_category_idx
    ON case_triage_meta (category);

CREATE TABLE IF NOT EXISTS case_events (
    event_id uuid PRIMARY KEY,
    case_id text NOT NULL REFERENCES persistence_cases(case_id) ON DELETE CASCADE,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    actor text NOT NULL,
    event_type text NOT NULL,
    changes jsonb NOT NULL DEFAULT '{}'::jsonb,
    reason text NULL,
    created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS case_events_case_created_idx
    ON case_events (case_id, created_at ASC);

CREATE OR REPLACE FUNCTION prevent_case_events_mutation()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'case_events is append-only; UPDATE and DELETE are forbidden';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS case_events_append_only ON case_events;
CREATE TRIGGER case_events_append_only
    BEFORE UPDATE OR DELETE ON case_events
    FOR EACH ROW
    EXECUTE FUNCTION prevent_case_events_mutation();

CREATE TABLE IF NOT EXISTS case_tasks (
    task_id uuid PRIMARY KEY,
    case_id text NOT NULL REFERENCES persistence_cases(case_id) ON DELETE CASCADE,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    assignee text NOT NULL,
    title text NOT NULL,
    due_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'snoozed', 'done')),
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS case_tasks_assignee_due_idx
    ON case_tasks (assignee, status, due_at);

CREATE INDEX IF NOT EXISTS case_tasks_case_idx
    ON case_tasks (case_id, due_at);

CREATE TABLE IF NOT EXISTS worker_profiles (
    worker_ref text PRIMARY KEY,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    display_name text NOT NULL,
    language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'nl', 'pl', 'ro', 'other')),
    masked_phone text NOT NULL,
    site_code text NULL,
    pickup_code text NULL,
    housing_code text NULL,
    opt_in_status text NOT NULL DEFAULT 'opted_in' CHECK (opt_in_status IN ('opted_in', 'pending', 'opted_out')),
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS whatsapp_templates (
    template_id text PRIMARY KEY,
    template_name text NOT NULL,
    category text NOT NULL CHECK (category IN ('utility')),
    language text NOT NULL CHECK (language IN ('en', 'nl', 'pl', 'ro')),
    body_preview text NOT NULL,
    approved boolean NOT NULL DEFAULT false,
    approved_by text NULL,
    updated_at timestamptz NOT NULL DEFAULT NOW()
);

-- Seed placeholder utility templates in EN/NL/PL/RO, ALL strictly UNAPPROVED (approved = false).
INSERT INTO whatsapp_templates (template_id, template_name, category, language, body_preview, approved, approved_by)
VALUES
    ('tpl_followup_en', 'worker_case_followup_en', 'utility', 'en', '[UNAPPROVED PLACEHOLDER] Hello, we have an update on your Worker Desk case. Reply here to continue.', false, NULL),
    ('tpl_followup_nl', 'worker_case_followup_nl', 'utility', 'nl', '[UNAPPROVED PLACEHOLDER] Hallo, we hebben een update over je melding bij Worker Desk. Antwoord hier om verder te gaan.', false, NULL),
    ('tpl_followup_pl', 'worker_case_followup_pl', 'utility', 'pl', '[UNAPPROVED PLACEHOLDER] Czesc, mamy aktualizacje w Twojej sprawie w Worker Desk. Odpisz tutaj, aby kontynuowac.', false, NULL),
    ('tpl_followup_ro', 'worker_case_followup_ro', 'utility', 'ro', '[UNAPPROVED PLACEHOLDER] Salut, avem o actualizare pentru cazul tau Worker Desk. Raspunde aici pentru a continua.', false, NULL)
ON CONFLICT (template_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS staff_case_presence (
    case_id text NOT NULL REFERENCES persistence_cases(case_id) ON DELETE CASCADE,
    actor text NOT NULL,
    display_name text NOT NULL,
    last_seen_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY (case_id, actor)
);
