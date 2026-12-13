-- Quanti Hands Companion (persona, paired devices, autonomous goals, approvals).
-- 100% idempotent (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS).
-- Apply one statement at a time on production D1 before uploading the new Worker.

CREATE TABLE IF NOT EXISTS hands_persona (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL DEFAULT 'Quanty',
  role_prompt TEXT NOT NULL DEFAULT '',
  voice_id TEXT NOT NULL DEFAULT 'warm',
  proactive_mode INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hands_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  pairing_code TEXT,
  status TEXT NOT NULL,
  allowed_packages_json TEXT NOT NULL DEFAULT '[]',
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hands_devices_user ON hands_devices(user_id, created_at);

CREATE TABLE IF NOT EXISTS hands_goals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  schedule TEXT,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hands_goals_user ON hands_goals(user_id, created_at);

CREATE TABLE IF NOT EXISTS hands_approvals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT,
  action_kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_hands_approvals_user ON hands_approvals(user_id, status, created_at);
