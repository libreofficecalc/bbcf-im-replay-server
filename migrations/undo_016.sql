-- Undo 016: the index only.
ALTER TABLE replay_metadata DROP INDEX IF EXISTS idx_stage;
