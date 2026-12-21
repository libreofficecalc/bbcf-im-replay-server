-- Indexes for searches the 9.0.1 filter audit found too slow (2026-12-21). Undo: undo_015.sql.
-- Online: InnoDB adds them without locking the table (ALGORITHM=INPLACE), about a minute each on
-- the local copy (1.6 M replays).
--   idx_levels2   the right side's rank on its own (idx_levels starts with the left side's):
--                 "right side Ruler+" with a rare filter read the whole table.
--   idx_matchup_upload  character against character in upload order, the Replays page's
--                 default sort (idx_matchup is in match-date order): 5 s limit on a cold cache.
--   idx_round_time  a rare round timer on its own (idx_rules starts with rounds to win):
--                 "No timer" / "60 s" took 4.3-4.7 s of the 5 s limit.
ALTER TABLE replay_metadata
  ADD INDEX IF NOT EXISTS idx_levels2 (p2_level, p1_level),
  ADD INDEX IF NOT EXISTS idx_matchup_upload (p1_toon, p2_toon, upload_datetime_, filename),
  ADD INDEX IF NOT EXISTS idx_round_time (round_time, upload_datetime_),
  ALGORITHM=INPLACE, LOCK=NONE;
