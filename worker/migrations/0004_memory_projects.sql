-- Quanti AI: projects (chat folders with shared instructions) and saved memories.
-- Apply manually: wrangler d1 execute <db> --remote --file=worker/migrations/0004_memory_projects.sql
-- The memory on/off toggle lives in users.settings JSON (key "memoryEnabled"); no users column is added.
--
-- NOT IDEMPOTENT: the ALTER TABLE below fails with "duplicate column name: project_id" if it was
-- already applied. Check first:
--   wrangler d1 execute <db> --remote --command "SELECT COUNT(*) AS n FROM pragma_table_info('conversations') WHERE name = 'project_id'"
-- If that returns 1, apply only the CREATE statements (they are idempotent).
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, created_at);

-- The worker also clears project_id explicitly when a project is deleted, so behavior does not
-- depend on foreign-key enforcement being on.
ALTER TABLE conversations ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_conv_project ON conversations(user_id, project_id);
