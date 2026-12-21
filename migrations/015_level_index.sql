-- The other side's rank (9.0.1, 2026-12-21). With no player or character picked, the Replays
-- page's rank boxes mean "one of the players" and "the other one", either way round
-- (api_v2.replays), so a search reads p2_level as often as p1_level. idx_levels starts with
-- p1_level only: "a Ruler on either side" plus a rare filter (local versus, no timer, a stage)
-- read the whole table and ran into the 5 s statement limit. With this one both halves of the
-- OR are index range reads (locally: 5 s -> 0.1 s).
-- Undo: undo_015.sql. Online: InnoDB adds it without locking the table (ALGORITHM=INPLACE),
-- about a minute on the local copy (1.6 M replays).
ALTER TABLE replay_metadata
  ADD INDEX IF NOT EXISTS idx_levels2 (p2_level, p1_level),
  ALGORITHM=INPLACE, LOCK=NONE;
