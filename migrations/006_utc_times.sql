-- Match times in UTC (2026-12-05).
--
-- A replay file stores when the match was played as the recorder's own wall clock, with no time
-- zone: a match played at 09:00 in Japan and one at 09:00 in Argentina both say 09:00, and the
-- database showed matches "tomorrow" (15% of all replays are later than their own upload).
--
-- From now on replay_metadata.datetime_ is the match time in UTC whenever the recorder's offset
-- is known; the recorder's clock is kept in datetime_recorder and the offset in recorder_tz
-- (minutes east of UTC). recorder_tz NULL = offset unknown: datetime_ is then still the
-- recorder's clock (as every row was before). The uploader (every mod version) is unchanged:
-- the server works the offset out (app.py utc_match_time, tools/backfill_utc.py).
--
-- recorder_tz (table): each recorder's last known offset, for replays uploaded long after
-- their match (old replays sent in bulk), where the upload time says nothing about the zone.
ALTER TABLE replay_metadata
  ADD COLUMN IF NOT EXISTS datetime_recorder DATETIME NULL,
  ADD COLUMN IF NOT EXISTS recorder_tz SMALLINT NULL,
  ALGORITHM=INSTANT;

CREATE TABLE IF NOT EXISTS recorder_tz (
  recorder_steamid64 BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  tz SMALLINT NOT NULL,
  updated DATETIME NOT NULL
) ENGINE=InnoDB;
