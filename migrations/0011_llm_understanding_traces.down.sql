-- Migration 0011 down: drop llm_understanding_traces table cleanly (additive rollback).
DROP INDEX IF EXISTS idx_llm_understanding_traces_env_time;
DROP INDEX IF EXISTS idx_llm_understanding_traces_event;
DROP INDEX IF EXISTS idx_llm_understanding_traces_conv_time;
DROP TABLE IF EXISTS llm_understanding_traces;
