-- Migration 0005: Approved FAQ cards store (versioned history + synthetic fixture seed).
-- Additive only — frozen migrations 0001-0004 untouched.
-- Seeds exact 4 synthetic cards from fixtures/faq-cards.json (including the intentional
-- housing_checkin_time/en conflict pair FAQ-HOUSING-CHECKIN-A & -B, synthetic = true).

CREATE TABLE IF NOT EXISTS faq_cards (
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    card_id text NOT NULL CHECK (card_id ~ '^FAQ-[A-Z0-9-]+$'),
    sup_id text NOT NULL CHECK (sup_id ~ '^SUP-(0[1-9]|1[0-3])$'),
    intent text NOT NULL CHECK (length(btrim(intent)) > 0),
    version integer NOT NULL CHECK (version >= 1),
    locale text NOT NULL CHECK (length(btrim(locale)) > 0),
    status text NOT NULL CHECK (status IN ('draft', 'approved', 'retired')),
    text text NOT NULL CHECK (length(text) <= 1024),
    aliases text[] NOT NULL DEFAULT '{}',
    policy_owner text NULL,
    approved_by text NULL,
    source_ref text NOT NULL,
    effective_from date NOT NULL,
    review_by date NOT NULL,
    fallback_queue text NOT NULL
        CHECK (fallback_queue IN ('intake', 'operations', 'payroll', 'safety', 'restricted_welfare')),
    synthetic boolean NOT NULL DEFAULT true,
    is_current boolean NOT NULL DEFAULT true,
    updated_by text NOT NULL DEFAULT 'seed',
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    PRIMARY KEY (environment, card_id, locale, version),
    CONSTRAINT faq_cards_approved_requires_owners CHECK (
        status <> 'approved'
        OR (
            policy_owner IS NOT NULL AND length(btrim(policy_owner)) > 0
            AND approved_by IS NOT NULL AND length(btrim(approved_by)) > 0
        )
    )
);

-- At most one current version per (environment, card_id, locale).
-- Deliberately NO unique constraint on approved (environment, intent, locale) so the seeded
-- housing A/B conflict can be stored, flagged in the editor, and fail-closed on serve.
CREATE UNIQUE INDEX IF NOT EXISTS faq_cards_one_current_idx
    ON faq_cards (environment, card_id, locale)
    WHERE is_current = true;

CREATE INDEX IF NOT EXISTS faq_cards_lookup_idx
    ON faq_cards (environment, intent, locale, status)
    WHERE is_current = true;

-- Seed from fixtures/faq-cards.json (exact synthetic values; synthetic = true).
INSERT INTO faq_cards (
    environment, card_id, sup_id, intent, version, locale, status, text, aliases,
    policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
    synthetic, is_current, updated_by
)
VALUES
    (
        'local', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 1, 'en', 'approved',
        '[SYNTHETIC] You can find your payslips in the worker portal under ''Documents''. If you can''t log in, reply ''HELP'' and a colleague will contact you.',
        ARRAY['where can i get my payslip', 'where is my payslip', 'payslip download'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:03#SUP-01 (synthetic example only)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:fixtures/faq-cards.json'
    ),
    (
        'local', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 1, 'lv', 'draft',
        '[SYNTHETIC DRAFT] Latvian wording not approved.',
        ARRAY['algas lapiņa'],
        'SYNTH-OWNER-PAYROLL', NULL,
        'notion:03#SUP-01 (synthetic example only)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:fixtures/faq-cards.json'
    ),
    (
        'local', 'FAQ-HOUSING-CHECKIN-A', 'SUP-05', 'housing_checkin_time', 1, 'en', 'approved',
        '[SYNTHETIC CONFLICT A] Check-in is from 14:00.',
        ARRAY['when can i get into the house'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:03 reconciled FAQ conflict (synthetic)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:fixtures/faq-cards.json'
    ),
    (
        'local', 'FAQ-HOUSING-CHECKIN-B', 'SUP-05', 'housing_checkin_time', 1, 'en', 'approved',
        '[SYNTHETIC CONFLICT B] Check-in is from 17:00.',
        ARRAY['when can i get into the house'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:03 reconciled FAQ conflict (synthetic)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:fixtures/faq-cards.json'
    )
ON CONFLICT (environment, card_id, locale, version) DO NOTHING;
