-- Reversible rollback for Migration 0004 (Meta Cloud API protected routing & provider ID tables).
DROP TABLE IF EXISTS desk_meta_message_ids;
DROP TABLE IF EXISTS desk_meta_routes;
