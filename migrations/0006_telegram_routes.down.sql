-- Reversible rollback for Migration 0006: drop protected Telegram DEMO routing table.
DROP TABLE IF EXISTS desk_telegram_routes;
