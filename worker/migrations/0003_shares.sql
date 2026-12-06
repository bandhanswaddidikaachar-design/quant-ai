-- Quanti AI: public read-only share links for conversations.
-- Apply manually: wrangler d1 execute <db> --remote --file=worker/migrations/0003_shares.sql
-- Only the sha256 of the share token is stored; the raw token lives in the URL alone.
CREATE TABLE IF NOT EXISTS shares (
  token_hash TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_shares_conv ON shares(conversation_id);
CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);
