-- Reversible rollback for Migration 0008: remove ONLY the 30 synthetic staging seed rows.
-- Leaves all 'local' rows, the 4 Migration 0007 staging rows, and any operator-authored or edited rows untouched.
DELETE FROM faq_cards
WHERE environment = 'staging'
  AND updated_by = 'seed:migration-0008-staging'
  AND synthetic = true
  AND version = 1
  AND (card_id, locale) IN (
    ('FAQ-PAY-DAY', 'en'), ('FAQ-PAY-DAY', 'nl'), ('FAQ-PAY-DAY', 'pl'), ('FAQ-PAY-DAY', 'ro'),
    ('FAQ-VAKANTIEGELD', 'en'), ('FAQ-VAKANTIEGELD', 'nl'), ('FAQ-VAKANTIEGELD', 'pl'), ('FAQ-VAKANTIEGELD', 'ro'),
    ('FAQ-LOONHEFFINGSKORTING', 'en'), ('FAQ-LOONHEFFINGSKORTING', 'nl'), ('FAQ-LOONHEFFINGSKORTING', 'pl'), ('FAQ-LOONHEFFINGSKORTING', 'ro'),
    ('FAQ-RESERVERINGEN', 'en'), ('FAQ-RESERVERINGEN', 'nl'), ('FAQ-RESERVERINGEN', 'pl'), ('FAQ-RESERVERINGEN', 'ro'),
    ('FAQ-FIRST-DAY', 'en'), ('FAQ-FIRST-DAY', 'nl'), ('FAQ-FIRST-DAY', 'pl'), ('FAQ-FIRST-DAY', 'ro'),
    ('FAQ-BSN', 'en'), ('FAQ-BSN', 'nl'), ('FAQ-BSN', 'pl'), ('FAQ-BSN', 'ro'),
    ('FAQ-PAYSLIP-LOCATION', 'nl'), ('FAQ-PAYSLIP-LOCATION', 'pl'), ('FAQ-PAYSLIP-LOCATION', 'ro'),
    ('FAQ-HOUSING-CHECKIN', 'lv'), ('FAQ-HOUSING-CHECKIN', 'pl'), ('FAQ-HOUSING-CHECKIN', 'ro')
  );
