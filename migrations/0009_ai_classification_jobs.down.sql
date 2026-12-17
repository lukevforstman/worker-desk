-- Rollback Migration 0009: Drop Spec v3 Qwen classification queue & non-PII abstain metrics.
-- Leaves applied migrations 0001-0008 untouched.

DROP TABLE IF EXISTS ai_abstain_metrics;
DROP TABLE IF EXISTS ai_classification_jobs;
