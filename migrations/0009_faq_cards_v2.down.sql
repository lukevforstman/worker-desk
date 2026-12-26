-- Rollback Migration 0009: Remove ONLY the Migration 0009 synthetic staging seed rows
-- (FAQ-WELCOME + v2 staging cards) and restore v1 staging seed rows to is_current = true.
-- Leaves local cards, operator-edited cards, and migrations 0001-0008 untouched.

DELETE FROM faq_cards
WHERE environment = 'staging'
  AND synthetic = true
  AND updated_by = 'seed:migration-0009-staging';

UPDATE faq_cards AS f1
SET is_current = true
WHERE f1.environment = 'staging'
  AND f1.version = 1
  AND f1.synthetic = true
  AND f1.updated_by IN ('seed:migration-0007-staging', 'seed:migration-0008-staging')
  AND NOT EXISTS (
      SELECT 1
      FROM faq_cards AS f2
      WHERE f2.environment = f1.environment
        AND f2.card_id = f1.card_id
        AND f2.locale = f1.locale
        AND f2.is_current = true
  );
