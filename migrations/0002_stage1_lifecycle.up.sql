-- Migration 0002 (Stage 1 lifecycle, convergence, multi-effect ack, kill switch & 24h window)
-- Approved design: Migration 0002 Rev 3.
-- Preserves frozen case lifecycle rules: fails closed if pre-existing duplicate open cases exist.

DO $$
DECLARE
    dup_groups integer;
BEGIN
    SELECT count(*) INTO dup_groups
    FROM (
        SELECT ev.conversation_id, e.envelope->>'sup_id' AS sup_id
        FROM persistence_effects e
        JOIN persistence_events ev ON ev.event_id = e.event_id
        WHERE e.kind = 'case'
          AND e.envelope->>'state' <> 'resolved'
        GROUP BY ev.conversation_id, e.envelope->>'sup_id'
        HAVING count(*) > 1
    ) dups;

    IF dup_groups > 0 THEN
        RAISE EXCEPTION
            'Migration 0002 aborted: % open duplicate (conversation_id, sup_id) group(s) require explicit human operator resolution before enabling convergence index',
            dup_groups;
    END IF;
END $$;

ALTER TABLE persistence_conversations
    ADD COLUMN automation_state text NOT NULL DEFAULT 'auto'
        CHECK (automation_state IN ('auto', 'human')),
    ADD COLUMN automation_version integer NOT NULL DEFAULT 0
        CHECK (automation_version >= 0),
    ADD COLUMN first_contact_disclosed_at timestamptz NULL,
    ADD COLUMN last_inbound_at timestamptz NULL;

ALTER TABLE persistence_events
    ADD CONSTRAINT persistence_events_scope_key
        UNIQUE (event_id, conversation_id, environment, inbox_id, worker_ref);

ALTER TABLE persistence_effects
    DROP CONSTRAINT persistence_effects_pkey,
    ADD CONSTRAINT persistence_effects_pkey PRIMARY KEY (event_id, kind);

CREATE TABLE persistence_cases (
    case_id text PRIMARY KEY,
    conversation_id text NOT NULL,
    environment text NOT NULL,
    inbox_id text NOT NULL,
    worker_ref text NOT NULL,
    sup_id text NOT NULL CHECK (sup_id ~ '^SUP-(0[1-9]|1[0-3])$'),
    queue text NOT NULL CHECK (queue IN ('intake', 'operations', 'payroll', 'safety', 'restricted_welfare')),
    visibility text NOT NULL CHECK (visibility IN ('queue', 'restricted')),
    severity text NOT NULL CHECK (severity IN ('routine', 'time_sensitive', 'urgent')),
    state text NOT NULL CHECK (state IN ('open', 'claimed', 'waiting', 'resolved')),
    assignee text NULL,
    version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
    next_update_due timestamptz NULL,
    reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
    envelope jsonb NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CHECK ((state IN ('claimed', 'waiting')) = (assignee IS NOT NULL)),
    CHECK ((state = 'resolved') = (envelope->'outcome' IS NOT NULL AND jsonb_typeof(envelope->'outcome') = 'object')),
    UNIQUE (case_id, conversation_id, environment, inbox_id, worker_ref),
    FOREIGN KEY (conversation_id, environment, inbox_id, worker_ref)
        REFERENCES persistence_conversations (conversation_id, environment, inbox_id, worker_ref)
);

CREATE TABLE persistence_case_events (
    event_id uuid PRIMARY KEY,
    case_id text NOT NULL,
    conversation_id text NOT NULL,
    environment text NOT NULL,
    inbox_id text NOT NULL,
    worker_ref text NOT NULL,
    action_id uuid NOT NULL,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (event_id, action_id)
        REFERENCES persistence_decisions (event_id, action_id),
    FOREIGN KEY (event_id, conversation_id, environment, inbox_id, worker_ref)
        REFERENCES persistence_events (event_id, conversation_id, environment, inbox_id, worker_ref),
    FOREIGN KEY (case_id, conversation_id, environment, inbox_id, worker_ref)
        REFERENCES persistence_cases (case_id, conversation_id, environment, inbox_id, worker_ref)
);

CREATE INDEX idx_case_events_case
    ON persistence_case_events (case_id, created_at);

-- Deterministic backfill of existing 0001 case effects into persistence_cases and persistence_case_events.
INSERT INTO persistence_cases (
    case_id,
    conversation_id,
    environment,
    inbox_id,
    worker_ref,
    sup_id,
    queue,
    visibility,
    severity,
    state,
    assignee,
    version,
    next_update_due,
    reopen_count,
    envelope,
    created_at,
    updated_at
)
SELECT
    e.effect_id,
    ev.conversation_id,
    ev.environment,
    ev.inbox_id,
    ev.worker_ref,
    e.envelope->>'sup_id',
    e.envelope->>'queue',
    e.envelope->>'visibility',
    e.envelope->>'severity',
    e.envelope->>'state',
    NULLIF(e.envelope->>'assignee', ''),
    COALESCE((e.envelope->>'version')::integer, 0),
    NULLIF(e.envelope->>'next_update_due', '')::timestamptz,
    COALESCE((e.envelope->>'reopen_count')::integer, 0),
    e.envelope,
    (e.envelope->>'created_at')::timestamptz,
    (e.envelope->>'created_at')::timestamptz
FROM persistence_effects e
JOIN persistence_events ev ON ev.event_id = e.event_id
WHERE e.kind = 'case';

INSERT INTO persistence_case_events (
    event_id,
    case_id,
    conversation_id,
    environment,
    inbox_id,
    worker_ref,
    action_id,
    created_at
)
SELECT
    e.event_id,
    e.effect_id,
    ev.conversation_id,
    ev.environment,
    ev.inbox_id,
    ev.worker_ref,
    e.action_id,
    (e.envelope->>'created_at')::timestamptz
FROM persistence_effects e
JOIN persistence_events ev ON ev.event_id = e.event_id
WHERE e.kind = 'case';

CREATE UNIQUE INDEX idx_cases_open_convergence
    ON persistence_cases (conversation_id, sup_id)
    WHERE state <> 'resolved';

CREATE INDEX idx_cases_queue_state
    ON persistence_cases (environment, queue, state, next_update_due);

CREATE TABLE persistence_controls (
    environment text PRIMARY KEY CHECK (environment IN ('local', 'staging')),
    automation_enabled boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE TABLE persistence_audit_log (
    audit_id uuid PRIMARY KEY,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    entity_kind text NOT NULL CHECK (entity_kind IN ('conversation', 'case', 'reply', 'control')),
    entity_id text NOT NULL,
    action text NOT NULL,
    actor text NOT NULL,
    revision integer NULL,
    at timestamptz NOT NULL
);
