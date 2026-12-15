-- Migration 0007: Staging synthetic FAQ cards seed (4 approved non-conflicting cards).
-- Additive only — applied migrations 0001-0006 and the 'local' seed are untouched.
-- Seeds the same synthetic FAQ topics as the local fixtures (payslip_location, housing_checkin_time)
-- with environment = 'staging', status = 'approved', and synthetic = true so staging serves 4 of 4.

INSERT INTO faq_cards (
    environment, card_id, sup_id, intent, version, locale, status, text, aliases,
    policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
    synthetic, is_current, updated_by
)
VALUES
    (
        'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 1, 'en', 'approved',
        '[SYNTHETIC] You can find your payslips in the worker portal under ''Documents''. If you can''t log in, reply ''HELP'' and a colleague will contact you.',
        ARRAY['where can i get my payslip', 'where is my payslip', 'payslip download'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:03#SUP-01 (synthetic staging seed)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0007-staging'
    ),
    (
        'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 1, 'lv', 'approved',
        '[SYNTHETIC] Algas lapiņas var atrast darbinieku portālā sadaļā ''Dokumenti''. Ja nevari pieslēgties, atbildi ''HELP'' un kolēģis sazināsies ar tevi.',
        ARRAY['algas lapiņa', 'kur atrast algas lapiņu'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:03#SUP-01 (synthetic staging seed)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0007-staging'
    ),
    (
        'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 1, 'en', 'approved',
        '[SYNTHETIC] Check-in timing for housing is listed in your arrival instructions. If you need help with arrival timing, reply ''HELP'' and operations will assist.',
        ARRAY['when can i get into the house', 'housing check in time', 'check-in time'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:03#SUP-05 (synthetic staging seed)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0007-staging'
    ),
    (
        'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 1, 'nl', 'approved',
        '[SYNTHETIC] De inchecktijd voor huisvesting staat in je aankomstinstructies. Heb je hulp nodig met je aankomsttijd, antwoord dan ''HELP'' en een collega neemt contact op.',
        ARRAY['wanneer kan ik de woning in', 'inchecktijd huisvesting'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:03#SUP-05 (synthetic staging seed)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0007-staging'
    )
ON CONFLICT DO NOTHING;
