-- Undo 015: the three indexes only.
ALTER TABLE replay_metadata DROP INDEX IF EXISTS idx_levels2, DROP INDEX IF EXISTS idx_matchup_upload, DROP INDEX IF EXISTS idx_round_time;
