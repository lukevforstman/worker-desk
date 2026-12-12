-- Migration 0004: Protected Meta WhatsApp Cloud API routing & provider ID tables (additive only).
-- Frozen contracts and migrations 0001–0003 remain completely untouched.
-- Core tables (persistence_events, persistence_cases, persistence_effects, persistence_audit_log,
-- desk_staff_replies) store ONLY opaque worker_ref, conversation_id, and keyed-HMAC provider IDs;
-- raw wa_id digits and raw Meta provider message IDs live exclusively here with PUBLIC revoked.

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

CREATE TABLE IF NOT EXISTS desk_meta_message_ids (
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    inbox_id text NOT NULL,
    opaque_provider_message_id text NOT NULL,
    raw_provider_message_id text NOT NULL,
    reply_id text NOT NULL,
    conversation_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY (environment, inbox_id, opaque_provider_message_id),
    UNIQUE (environment, inbox_id, raw_provider_message_id)
);

REVOKE ALL ON TABLE desk_meta_routes, desk_meta_message_ids FROM PUBLIC;
