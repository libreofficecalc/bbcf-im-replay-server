-- Undo 013: put the old code back first (it does not know the column), then this.
DROP TABLE IF EXISTS im_version_days;
ALTER TABLE replay_metadata DROP COLUMN IF EXISTS im_version;
