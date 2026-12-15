-- Reversible rollback for Migration 0009: removes only the FAQ improvement queue table and its index.
DROP INDEX IF EXISTS idx_faq_improvement_queue_review;
DROP TABLE IF EXISTS faq_improvement_queue;
