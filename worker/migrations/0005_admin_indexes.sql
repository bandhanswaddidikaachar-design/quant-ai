-- Quanti AI: indexes for the admin stats aggregates (GET /api/admin/stats).
-- Apply manually: wrangler d1 execute <db> --remote --file=worker/migrations/0005_admin_indexes.sql
-- messages(created_at): last-24h count and the 14-day per-day histogram (existing index leads with conversation_id).
-- users(created_at): new users in the last 24h / 7d.
-- sessions(created_at): active users from recent sign-ins.
CREATE INDEX IF NOT EXISTS idx_msg_created ON messages(created_at);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at);
