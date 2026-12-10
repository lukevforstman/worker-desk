-- Rollback Migration 0002 (fail-closed preflight checks protect all non-reconstructible state)

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM persistence_effects GROUP BY event_id HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Cannot rollback 0002: multi-effect events exist in persistence_effects';
    END IF;

    IF EXISTS (
        SELECT 1 FROM persistence_case_events GROUP BY case_id HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Cannot rollback 0002: converged multi-event cases exist in persistence_case_events';
    END IF;

    IF EXISTS (
        SELECT 1 FROM persistence_cases
        WHERE version > 0
           OR state <> 'open'
           OR assignee IS NOT NULL
           OR reopen_count > 0
           OR next_update_due IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Cannot rollback 0002: progressed case lifecycle state exists in persistence_cases';
    END IF;

    IF EXISTS (
        SELECT 1 FROM persistence_conversations
        WHERE automation_state <> 'auto'
           OR automation_version > 0
    ) THEN
        RAISE EXCEPTION 'Cannot rollback 0002: non-default conversation automation state exists';
    END IF;

    IF EXISTS (
        SELECT 1 FROM persistence_conversations
        WHERE first_contact_disclosed_at IS NOT NULL
           OR last_inbound_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Cannot rollback 0002: first-contact or last-inbound timestamps exist';
    END IF;

    IF EXISTS (SELECT 1 FROM persistence_controls) THEN
        RAISE EXCEPTION 'Cannot rollback 0002: control settings exist in persistence_controls';
    END IF;

    IF EXISTS (SELECT 1 FROM persistence_audit_log) THEN
        RAISE EXCEPTION 'Cannot rollback 0002: audit records exist in persistence_audit_log';
    END IF;
END $$;

DROP TABLE persistence_audit_log;
DROP TABLE persistence_controls;
DROP TABLE persistence_case_events;
DROP TABLE persistence_cases;

ALTER TABLE persistence_events
    DROP CONSTRAINT persistence_events_scope_key;

ALTER TABLE persistence_effects
    DROP CONSTRAINT persistence_effects_pkey,
    ADD CONSTRAINT persistence_effects_pkey PRIMARY KEY (event_id);

ALTER TABLE persistence_conversations
    DROP COLUMN last_inbound_at,
    DROP COLUMN first_contact_disclosed_at,
    DROP COLUMN automation_version,
    DROP COLUMN automation_state;
