-- W7: thumbs up/down per assistant message with an optional reason. Production only (tests load schema.sql).
-- Not idempotent: ALTER TABLE ADD COLUMN fails if re-run. Apply once, one statement per request.
-- Stored on the message row, so every existing delete path (chat, clear all, account) removes it too.
ALTER TABLE messages ADD COLUMN feedback INTEGER;
ALTER TABLE messages ADD COLUMN feedback_reason TEXT;
ALTER TABLE messages ADD COLUMN feedback_at INTEGER;
