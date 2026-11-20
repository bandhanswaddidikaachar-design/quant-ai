-- QuantAI (Quanty OS) Isolated PostgreSQL Schema (ADR-001)
-- Covers: Hermes Tenant-Isolated Memories & Skills, OpenClaw Heartbeats, Fail-Closed Consent Cards
CREATE SCHEMA IF NOT EXISTS quant_ai;

CREATE TABLE IF NOT EXISTS quant_ai.hermes_memories (
  memory_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  category TEXT NOT NULL,
  topic_key TEXT,
  content TEXT NOT NULL,
  importance DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  superseded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_memories_owner ON quant_ai.hermes_memories(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS quant_ai.hermes_skills (
  skill_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  triggers_json JSONB NOT NULL,
  steps_json JSONB NOT NULL,
  success_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quant_ai.consent_cards (
  approval_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  server_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  arguments_json JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'EXPIRED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_consent_owner_status ON quant_ai.consent_cards(owner_id, status);
