-- Reversible rollback for Migration 0012 (SPEC-003-3C-A, OD-4).
-- Removes ONLY v3 rows inserted by migration 0012 and restores seeded v2 rows as current
-- when no operator-authored version >= 3 exists.

DELETE FROM faq_cards
WHERE environment = 'staging'
  AND version = 3
  AND updated_by = 'seed:migration-0012-clean-synthetic-prefix';

UPDATE faq_cards AS f2
SET is_current = true
WHERE f2.environment = 'staging'
  AND f2.version = 2
  AND f2.is_current = false
  AND f2.synthetic = true
  AND f2.updated_by = 'seed:migration-0009-staging'
  AND (
      (f2.card_id = 'FAQ-PAYSLIP-LOCATION' AND f2.locale IN ('en', 'lv'))
      OR (f2.card_id = 'FAQ-HOUSING-CHECKIN' AND f2.locale IN ('en', 'nl'))
  )
  AND NOT EXISTS (
      SELECT 1
      FROM faq_cards AS higher
      WHERE higher.environment = f2.environment
        AND higher.card_id = f2.card_id
        AND higher.locale = f2.locale
        AND higher.is_current = true
  );
