-- A stage on its own (9.0.1, 2026-12-21): idx_netplay_stage starts with online/local, so a
-- search for one stage with neither set read the whole table and ran into the 5 s limit (it
-- did before 9.0.1 too). api_v2 starts from this index when a stage is the only narrow filter.
-- Undo: undo_016.sql. Online (ALGORITHM=INPLACE), seconds on the server.
ALTER TABLE replay_metadata
  ADD INDEX IF NOT EXISTS idx_stage (stage, upload_datetime_),
  ALGORITHM=INPLACE, LOCK=NONE;
