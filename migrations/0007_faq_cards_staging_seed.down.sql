-- Reversible rollback for Migration 0007: remove only the 4 synthetic staging seed rows.
-- Leaves all 'local' rows and any operator-authored or edited staging rows untouched.
DELETE FROM faq_cards
WHERE environment = 'staging'
  AND updated_by = 'seed:migration-0007-staging'
  AND synthetic = true
  AND version = 1
  AND (card_id, locale) IN (
    ('FAQ-PAYSLIP-LOCATION', 'en'),
    ('FAQ-PAYSLIP-LOCATION', 'lv'),
    ('FAQ-HOUSING-CHECKIN', 'en'),
    ('FAQ-HOUSING-CHECKIN', 'nl')
  );
