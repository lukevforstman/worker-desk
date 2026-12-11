-- Migration 0003 down: cleanly reverts Triage & Task Desk v1 additive tables.
DROP TABLE IF EXISTS staff_case_presence;
DROP TABLE IF EXISTS whatsapp_templates;
DROP TABLE IF EXISTS worker_profiles;
DROP TABLE IF EXISTS case_tasks;
DROP TRIGGER IF EXISTS case_events_append_only ON case_events;
DROP FUNCTION IF EXISTS prevent_case_events_mutation();
DROP TABLE IF EXISTS case_events;
DROP TABLE IF EXISTS case_triage_meta;
