-- W6/W8: response versions and edit branches. Production only (tests load schema.sql).
-- Not idempotent: ALTER TABLE ADD COLUMN fails if re-run. Apply once, one statement per request.
ALTER TABLE messages ADD COLUMN parent_id TEXT;
ALTER TABLE messages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN picked_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_msg_conv_parent ON messages(conversation_id, parent_id);
-- Existing chats are linear: each message's parent is the message before it.
UPDATE messages SET parent_id = COALESCE((SELECT p.id FROM messages p WHERE p.conversation_id = messages.conversation_id AND (p.created_at < messages.created_at OR (p.created_at = messages.created_at AND p.rowid < messages.rowid)) ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1), '') WHERE parent_id IS NULL;
