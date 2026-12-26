-- Reversible rollback for Migration 0010 (drops ONLY the two additive intake tables).
-- Existing cases, conversations, effects, FAQ cards, and migrations 0001-0009 stay untouched.

DROP TABLE IF EXISTS case_intake_answers;
DROP TABLE IF EXISTS case_intake_sessions;
