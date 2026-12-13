-- Undo 008_upload_index.sql.
ALTER TABLE replay_metadata DROP KEY IF EXISTS idx_upload;
