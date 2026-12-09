CREATE TABLE persistence_inboxes (
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    inbox_id text NOT NULL,
    phone_number_id text NOT NULL CHECK (phone_number_id ~ '^[0-9]+$'),
    provider_account_id text NOT NULL,
    PRIMARY KEY (environment, inbox_id),
    UNIQUE (environment, phone_number_id)
);

CREATE TABLE persistence_conversations (
    conversation_id text PRIMARY KEY,
    environment text NOT NULL,
    inbox_id text NOT NULL,
    worker_ref text NOT NULL,
    FOREIGN KEY (environment, inbox_id) REFERENCES persistence_inboxes,
    UNIQUE (conversation_id, environment, inbox_id, worker_ref)
);

CREATE TABLE persistence_events (
    event_id uuid PRIMARY KEY,
    dedupe_key text NOT NULL UNIQUE,
    environment text NOT NULL,
    inbox_id text NOT NULL,
    worker_ref text NOT NULL,
    conversation_id text NOT NULL,
    envelope jsonb NOT NULL,
    FOREIGN KEY (conversation_id, environment, inbox_id, worker_ref)
        REFERENCES persistence_conversations (conversation_id, environment, inbox_id, worker_ref)
);

CREATE TABLE persistence_decisions (
    action_id uuid PRIMARY KEY,
    event_id uuid NOT NULL UNIQUE REFERENCES persistence_events,
    envelope jsonb NOT NULL,
    UNIQUE (event_id, action_id)
);

CREATE TABLE persistence_effects (
    event_id uuid PRIMARY KEY,
    action_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('case', 'reply')),
    effect_id text NOT NULL,
    idempotency_key text UNIQUE,
    envelope jsonb NOT NULL,
    FOREIGN KEY (event_id, action_id) REFERENCES persistence_decisions (event_id, action_id),
    UNIQUE (kind, effect_id),
    CHECK ((kind = 'reply') = (idempotency_key IS NOT NULL))
);
