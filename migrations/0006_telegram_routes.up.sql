-- Migration 0006: Protected Telegram DEMO transport routing table (additive, reversible).
-- DEMO ONLY — swaps out when client Meta WhatsApp portfolio is ready.
-- Frozen contracts and migrations 0001-0004 remain completely untouched.
-- Core tables store ONLY keyed-HMAC opaque worker_ref and conversation_id;
-- raw Telegram chat_id and user_id live exclusively here with PUBLIC revoked.

CREATE TABLE IF NOT EXISTS desk_telegram_routes (
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    inbox_id text NOT NULL,
    worker_ref text NOT NULL,
    conversation_id text NOT NULL,
    telegram_chat_id text NOT NULL CHECK (telegram_chat_id ~ '^[1-9][0-9]{0,19}$'),
    telegram_user_id text NOT NULL CHECK (telegram_user_id ~ '^[1-9][0-9]{0,19}$'),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY (environment, inbox_id, worker_ref)
);

CREATE INDEX IF NOT EXISTS desk_telegram_routes_conv_idx
    ON desk_telegram_routes (environment, inbox_id, conversation_id);

REVOKE ALL ON TABLE desk_telegram_routes FROM PUBLIC;
