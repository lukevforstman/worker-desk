-- Migration 0006: Protected Telegram LIVE (test period) routing & update dedup tables (additive, reversible).
-- LIVE — test period (both Telegram and WhatsApp feed the same Staff Desk).
-- Frozen contracts and migrations 0001-0004 remain completely untouched.
-- Core tables store ONLY keyed-HMAC opaque worker_ref and conversation_id;
-- raw Telegram chat_id and user_id live exclusively in desk_telegram_routes with PUBLIC revoked.

CREATE TABLE IF NOT EXISTS desk_telegram_routes (
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    inbox_id text NOT NULL,
    worker_ref text NOT NULL,
    conversation_id text NOT NULL,
    telegram_chat_id text NOT NULL CHECK (telegram_chat_id ~ '^[1-9][0-9]{0,19}$'),
    telegram_user_id text NOT NULL CHECK (telegram_user_id ~ '^[1-9][0-9]{0,19}$'),
    disclosed_at timestamptz NULL,
    disclosure_delivered_at timestamptz NULL,
    disclosure_locale text NULL CHECK (disclosure_locale IS NULL OR disclosure_locale IN ('en', 'nl')),
    disclosure_notice_key text NULL,
    disclosure_state text NULL CHECK (disclosure_state IS NULL OR disclosure_state IN ('pending', 'sending', 'delivered', 'unknown')),
    disclosure_claim_id text NULL,
    opted_out_at timestamptz NULL,
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY (environment, inbox_id, worker_ref)
);

CREATE INDEX IF NOT EXISTS desk_telegram_routes_conv_idx
    ON desk_telegram_routes (environment, inbox_id, conversation_id);

CREATE TABLE IF NOT EXISTS desk_telegram_updates (
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    inbox_id text NOT NULL,
    update_id bigint NOT NULL CHECK (update_id > 0),
    dedupe_key text NOT NULL,
    worker_ref text NOT NULL,
    conversation_id text NOT NULL,
    event_id text NOT NULL,
    action_id text NOT NULL,
    effect_kind text NOT NULL,
    effect_id text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY (environment, inbox_id, update_id)
);

REVOKE ALL ON TABLE desk_telegram_routes, desk_telegram_updates FROM PUBLIC;
