-- Reversible rollback for Migration 0006: drop protected Telegram LIVE (test period) tables.
DROP TABLE IF EXISTS desk_telegram_updates;
DROP TABLE IF EXISTS desk_telegram_routes;
