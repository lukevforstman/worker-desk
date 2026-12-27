-- Migration 0012: Clarifying intake mode columns & clean synthetic card prefix (Spec 003 Slice 3C).
-- Additive & reversible only — applied migrations 0001-0011 and frozen contracts are untouched.
-- 1. Adds mode ('post_case_triage' | 'clarify_for_faq') and resolved_faq_card_id to case_intake_sessions,
--    and widens topic check to allow 'schedule' (for INTAKE-CLARIFY-SCHEDULE-V1).
-- 2. Publishes clean version 3 rows (demoting seeded v2 rows to is_current = false, preserving history
--    and keeping synthetic = true) for FAQ-PAYSLIP-LOCATION (en/lv) and FAQ-HOUSING-CHECKIN (en/nl)
--    without the literal bracketed synthetic prefix in worker-facing card bodies.

ALTER TABLE case_intake_sessions
    ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'post_case_triage'
        CHECK (mode IN ('post_case_triage', 'clarify_for_faq')),
    ADD COLUMN IF NOT EXISTS resolved_faq_card_id TEXT NULL;

ALTER TABLE case_intake_sessions
    DROP CONSTRAINT IF EXISTS case_intake_sessions_topic_check;

ALTER TABLE case_intake_sessions
    ADD CONSTRAINT case_intake_sessions_topic_check
        CHECK (topic IN ('pay', 'housing', 'transport', 'schedule', 'general'));

-- Step 1: Demote seeded v2 rows to history (is_current = false) unless an operator already
-- published a non-0012 version >= 3 for that (environment, card_id, locale).
UPDATE faq_cards AS f2
SET is_current = false
WHERE f2.environment = 'staging'
  AND f2.version = 2
  AND f2.is_current = true
  AND f2.synthetic = true
  AND f2.updated_by = 'seed:migration-0009-staging'
  AND (
      (f2.card_id = 'FAQ-PAYSLIP-LOCATION' AND f2.locale IN ('en', 'lv'))
      OR (f2.card_id = 'FAQ-HOUSING-CHECKIN' AND f2.locale IN ('en', 'nl'))
  )
  AND NOT EXISTS (
      SELECT 1
      FROM faq_cards AS f3
      WHERE f3.environment = f2.environment
        AND f3.card_id = f2.card_id
        AND f3.locale = f2.locale
        AND f3.version >= 3
        AND f3.updated_by <> 'seed:migration-0012-clean-synthetic-prefix'
  );

-- Step 2: Insert clean v3 staging rows idempotently, preserving synthetic = true and v1/v2 history.
INSERT INTO faq_cards (
    environment, card_id, sup_id, intent, version, locale, status, text, aliases,
    policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
    synthetic, is_current, updated_by
)
SELECT
    v.environment, v.card_id, v.sup_id, v.intent, v.version, v.locale, v.status, v.text, v.aliases,
    v.policy_owner, v.approved_by, v.source_ref, v.effective_from::date, v.review_by::date, v.fallback_queue,
    v.synthetic, v.is_current, v.updated_by
FROM (
    VALUES
        (
            'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 3, 'en', 'approved',
            'You can find your payslips in the worker portal under ''Documents''. If you can''t log in, reply ''HELP'' and a colleague will contact you.',
            ARRAY['where can i get my payslip', 'where is my payslip', 'how can i see my payslip', 'payslip download'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-10', 'payroll',
            true, true, 'seed:migration-0012-clean-synthetic-prefix'
        ),
        (
            'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 3, 'lv', 'approved',
            'Algas lapiņas var atrast darbinieku portālā sadaļā ''Dokumenti''. Ja nevari pieslēgties, atbildi ''HELP'' un kolēģis sazināsies ar tevi.',
            ARRAY['algas lapiņa', 'kur atrast algas lapiņu'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-10', 'payroll',
            true, true, 'seed:migration-0012-clean-synthetic-prefix'
        ),
        (
            'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 3, 'en', 'approved',
            'Check-in timing for housing is listed in your arrival instructions. If you need help with arrival timing, reply ''HELP'' and operations will assist.',
            ARRAY['when can i get into the house', 'housing check in time', 'check-in time'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-06', 'operations',
            true, true, 'seed:migration-0012-clean-synthetic-prefix'
        ),
        (
            'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 3, 'nl', 'approved',
            'De inchecktijd voor huisvesting staat in je aankomstinstructies. Heb je hulp nodig met je aankomsttijd, antwoord dan ''HELP'' en een collega neemt contact op.',
            ARRAY['wanneer kan ik de woning in', 'inchecktijd huisvesting'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-06', 'operations',
            true, true, 'seed:migration-0012-clean-synthetic-prefix'
        )
) AS v(
    environment, card_id, sup_id, intent, version, locale, status, text, aliases,
    policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
    synthetic, is_current, updated_by
)
WHERE NOT EXISTS (
    SELECT 1
    FROM faq_cards AS existing
    WHERE existing.environment = v.environment
      AND existing.card_id = v.card_id
      AND existing.locale = v.locale
      AND (existing.version = v.version OR existing.is_current = true)
)
ON CONFLICT DO NOTHING;
