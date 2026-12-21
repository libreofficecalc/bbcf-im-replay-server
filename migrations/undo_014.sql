-- Undo 014: the two indexes only.
ALTER TABLE replay_metadata DROP INDEX IF EXISTS idx_rules, DROP INDEX IF EXISTS idx_netplay_stage;
