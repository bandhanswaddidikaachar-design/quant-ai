-- Quanty: Connectors Hub (QuantMail first). Idempotent; apply one statement at a time.
-- connector_tokens: one row per user per connector. The pasted key is stored only as AES-GCM
-- ciphertext under a per-user key derived (HKDF-SHA-256) from the CONNECTOR_KEK Worker secret,
-- with "<user_id>|<connector>" as additional data, so a row copied to another user fails to decrypt.
CREATE TABLE IF NOT EXISTS connector_tokens (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connector TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  hint TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_at INTEGER,
  PRIMARY KEY (user_id, connector)
);

-- tool_actions: write actions (e.g. send mail) waiting for an explicit user confirmation.
CREATE TABLE IF NOT EXISTS tool_actions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT,
  connector TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  result TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tool_actions_user ON tool_actions(user_id, status, created_at);

-- connector_audit: what the assistant did with a connector on the user's behalf. Never stores keys.
CREATE TABLE IF NOT EXISTS connector_audit (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connector TEXT NOT NULL,
  action TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_connector_audit_user ON connector_audit(user_id, created_at);
