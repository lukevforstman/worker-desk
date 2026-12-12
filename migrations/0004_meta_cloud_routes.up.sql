-- Migration 0004: Protected Meta WhatsApp Cloud API recipient routing table (additive only).
-- Frozen contracts and migrations 0001–0003 remain completely untouched.
-- Core tables (persistence_events, persistence_cases, persistence_effects, persistence_audit_log)
-- store only opaque worker_ref / conversation_id tokens; raw wa_id digits live exclusively here
-- with PUBLIC access revoked.

CREATE TABLE IF NOT EXISTS desk_meta_routes (
    worker_ref text NOT NULL,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    inbox_id text NOT NULL,
    conversation_id text NOT NULL,
    wa_id text NOT NULL CHECK (wa_id ~ '^[0-9]{7,20}$'),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY (environment, inbox_id, worker_ref)
);

CREATE INDEX IF NOT EXISTS desk_meta_routes_conv_idx
    ON desk_meta_routes (environment, inbox_id, conversation_id);

REVOKE ALL ON TABLE desk_meta_routes FROM PUBLIC;
