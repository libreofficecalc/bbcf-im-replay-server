-- Undo of 006 only (match times in UTC): the new code must not be running (it writes UTC times).
-- 006 (match times in UTC): every match time back to the recorder's clock, then the columns go.
UPDATE replay_metadata SET datetime_ = datetime_recorder WHERE datetime_recorder IS NOT NULL;
DROP TABLE IF EXISTS recorder_tz;
ALTER TABLE replay_metadata DROP COLUMN IF EXISTS datetime_recorder, DROP COLUMN IF EXISTS recorder_tz;
